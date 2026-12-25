package app.kivio.agent

import app.kivio.agent.ChatGptAccounts.Failure
import java.math.BigInteger
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.RSAPublicKeySpec
import java.time.Instant
import java.util.Base64
import java.util.concurrent.TimeUnit
import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Public-client Sign in with ChatGPT. No model/provider URLs, browser cookies
 * or user-supplied keys are used by the authorization transport. */
internal class ChatGptOAuth(transport:OkHttpClient=OkHttpClient()){
  private val http=transport.newBuilder().followRedirects(false).followSslRedirects(false)
    .authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
    .cookieJar(CookieJar.NO_COOKIES).cache(null).retryOnConnectionFailure(false)
    .connectTimeout(10,TimeUnit.SECONDS).callTimeout(20,TimeUnit.SECONDS).build()

  // Authorization codes and rotating refresh tokens cannot be replayed by
  // OkHttp (including an HTTP 503 Retry-After: 0 response).
  private class SingleUse(private val form:FormBody):RequestBody(){
    override fun contentType()=form.contentType()
    override fun contentLength()=form.contentLength()
    override fun writeTo(sink:BufferedSink)=form.writeTo(sink)
    override fun isOneShot()=true
  }

  data class Reply(val status:Int,val value:JSONObject,val issuerTime:Long?=null)
  private fun request(url:HttpUrl,login:ChatGptLogin?=null,form:FormBody?=null,
                      empty:Boolean=false):Reply{
    val request=Request.Builder().url(url).header("Accept","application/json")
      .apply{if(form!=null)post(SingleUse(form))}.build()
    val call=http.newCall(request)
    try{
      login?.watch{call.cancel()}
      return call.execute().use{reply->
        val status=reply.code
        if(!empty && regionDenied(reply))throw Failure("region")
        if(empty || status !in listOf(200,400,401))return@use Reply(status,JSONObject())
        val source=reply.body?.source()?:throw Failure("network")
        if(source.request(512L*1024+1))throw Failure("network")
        // Only the direct HTTPS token response can calibrate identity
        // receipt time. Never trust a timestamp in the JSON body.
        val server=if(url==TOKEN && status==200)reply.headers.getDate("Date")?.time?.div(1000L) else null
        Reply(status,JSONObject(source.readUtf8()),server)
      }
    }catch(e:Failure){
      login?.check()
      throw e
    }catch(_:Exception){
      login?.check()
      throw Failure("network")
    }finally{login?.watch(null)}
  }

  private fun endpoint(name:String,login:ChatGptLogin?=null):HttpUrl{
    val (status,config)=request((ISSUER+"/.well-known/openid-configuration").toHttpUrl(),login)
    if(status!=200 || config.opt("issuer")!=ISSUER)throw Failure("network")
    val target=runCatching{config.getString(name).toHttpUrl()}.getOrNull()?:throw Failure("network")
    if(!target.isHttps || target.host!="auth.openai.com" || target.port!=443 ||
      target.username.isNotEmpty() || target.password.isNotEmpty() || target.fragment!=null ||
      target.query!=null)throw Failure("network")
    return target
  }

  private fun error(reply:JSONObject)=reply.optJSONObject("error")?.optString("code")?:reply.optString("error")
  fun exchange(login:ChatGptLogin,attempt:ChatGptCallback,code:ChatGptCallback.Code):Reply?{
    val form=FormBody.Builder().add("grant_type","authorization_code")
      .add("code",code.value).add("code_verifier",attempt.verifier)
      .add("client_id",code.client).add("redirect_uri",attempt.redirect).add("resource",RESOURCE).build()
    val reply=request(TOKEN,login,form)
    val (status,value)=reply
    if(status==400 && error(value)=="invalid_grant")return null
    if(status!=200)throw Failure("network")
    return reply
  }
  fun refresh(client:String,token:String):Reply?{
    val form=FormBody.Builder().add("grant_type","refresh_token").add("client_id",client)
      .add("refresh_token",token).add("resource",RESOURCE).build()
    val reply=request(TOKEN,form=form)
    val (status,value)=reply
    if(status in 400..401 && error(value) in unusable)return null
    if(status!=200)throw Failure("network")
    return reply
  }
  fun revoke(client:String,token:String):Boolean{
    if(token.isEmpty())return true
    val form=FormBody.Builder().add("client_id",client).add("token",token)
      .add("token_type_hint","refresh_token").build()
    repeat(2){attempt->
      if(attempt>0)try{Thread.sleep(500)}catch(_:InterruptedException){
        Thread.currentThread().interrupt()
        return false
      }
      try{
        val status=request(endpoint("revocation_endpoint"),form=form,empty=true).status
        if(status<500)return status==200
      }catch(_:Failure){/* Retry only the idempotent revocation. */}
    }
    return false
  }

  class Identity(val subject:String,val email:String?,val expires:Long)
  fun identity(token:String,client:String,nonce:String?,received:Long,login:ChatGptLogin?=null):Identity{
    val keys=endpoint("jwks_uri",login)
    val (status,jwks)=request(keys,login)
    if(status!=200)throw Failure("network")
    return verify(token,client,nonce,received,jwks)
  }

  companion object {
    const val ISSUER="https://auth.openai.com"
    const val RESOURCE="https://api.openai.com/v1"
    const val DIRECT="chatgpt.tokens.use.direct"
    const val REGION_CODE="unsupported_country_region_territory"
    // Only inspect bounded structured failures from the pinned issuer and
    // catalog. A generic 403, HTML or provider message is not a region code.
    fun regionDenied(reply:Response):Boolean {
      if(reply.code !in setOf(400,401,403,451) || reply.body==null)return false
      val sample=reply.peekBody(65537L)
      if(sample.contentLength()>65536L)return false
      val body=sample.string().trim()
      if(!body.startsWith('{'))return false
      val parser=JSONTokener(body)
      val value=try{parser.nextValue() as? JSONObject?:return false}
        catch(_:org.json.JSONException){return false}
      if(parser.nextClean()!='\u0000')return false
      val error=value.optJSONObject("error")
      return value.opt("error")==REGION_CODE || value.opt("code")==REGION_CODE ||
        value.opt("error_code")==REGION_CODE || error?.opt("code")==REGION_CODE ||
        error?.opt("type")==REGION_CODE
    }
    private val TOKEN=(ISSUER+"/api/accounts/oauth/token").toHttpUrl()
    private val unusable=setOf("invalid_grant","invalid_refresh_token","token_expired",
      "refresh_token_expired","refresh_token_invalidated","refresh_token_reused")
    private val decoder=Base64.getUrlDecoder()
    private fun JSONObject.required(name:String):String=(opt(name) as? String)
      ?.takeIf{it.length in 1..65536 && it.all{ch->ch in '!'..'~'}}?:throw Failure("identity")
    private fun JSONObject.integer(name:String):Long {
      val v=opt(name)
      if(v !is Long && v !is Int)throw Failure("identity")
      return (v as Number).toLong()
    }

    fun permitted(session:JSONObject?)=session?.optString("scope")?.split(' ')?.contains(DIRECT)==true
    fun grant(reply:Reply,previous:JSONObject?,now:Long):JSONObject{
      val session=grant(reply.value,previous,now)
      // Keep the access-token lifetime on the device clock. Only the
      // instant used for signed claims is corrected, within two minutes.
      reply.issuerTime?.takeIf{it in now-120..now+120}?.let{session.put("received",it)}
      return session
    }
    fun grant(reply:JSONObject,previous:JSONObject?,now:Long):JSONObject {
      val scope=if(reply.isNull("scope"))previous?.optString("scope") else reply.opt("scope") as? String
      if(scope==null || scope.length>4096)throw Failure("permission")
      val value=JSONObject().put("scope",scope).put("received",now)
      val renewable=previous!=null || "offline_access" in scope.split(' ')
      if(!reply.isNull("access_token") || permitted(value) || renewable){
        if(!reply.required("token_type").equals("Bearer",true))throw Failure("identity")
        val duration=reply.integer("expires_in")
        if(duration<=0 || duration>Long.MAX_VALUE-now)throw Failure("identity")
        value.put("access",reply.required("access_token")).put("expires",now+duration)
      }
      if(renewable || !reply.isNull("refresh_token"))value.put("refresh",reply.required("refresh_token"))
      val id=if(previous!=null && reply.isNull("id_token"))previous.required("idToken") else reply.required("id_token")
      value.put("idToken",id)
      if(previous!=null && reply.isNull("id_token") && previous.has("hintExpires"))
        value.put("hintExpires",previous.getLong("hintExpires"))
      if(!reply.isNull("earliest_refresh_at")){
        val text=reply.optString("earliest_refresh_at")
        val earliest=text.toLongOrNull()?:runCatching{Instant.parse(text).epochSecond}.getOrNull()
        if(earliest==null)throw Failure("identity")
        value.put("earliest",earliest)
      }
      return value
    }

    /** Only the discovery-published RSA verification keys are eligible. A
     * cryptographically valid token must also bind this exact registration. */
    fun verify(token:String,client:String,nonce:String?,received:Long,jwks:JSONObject):Identity{
      try {
        require(token.length in 1..65536)
        val parts=token.split('.',limit=4)
        require(parts.size==3)
        fun json(part:String)=JSONObject(String(decoder.decode(part),Charsets.UTF_8))
        val header=json(parts[0])
        require(header.opt("alg")=="RS256" && !header.has("crit"))
        val kid=if(header.has("kid"))header.required("kid") else null
        val keys=jwks.getJSONArray("keys")
        val key=(0 until keys.length()).mapNotNull{keys.optJSONObject(it)}.singleOrNull{k->
          val ops=k.optJSONArray("key_ops")
          k.opt("kty")=="RSA" && (kid==null || k.opt("kid")==kid) &&
            (!k.has("alg") || k.opt("alg")=="RS256") && (!k.has("use") || k.opt("use")=="sig") &&
            (!k.has("key_ops") || ops!=null && (0 until ops.length()).any{ops.opt(it)=="verify"})
        }?:throw Failure("network")
        val n=BigInteger(1,decoder.decode(key.required("n")))
        val e=BigInteger(1,decoder.decode(key.required("e")))
        require(n.bitLength() in 2048..8192 && n.testBit(0) && e.bitLength() in 2..32 && e.testBit(0))
        val public=KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(n,e))
        val signature=Signature.getInstance("SHA256withRSA")
        signature.initVerify(public)
        signature.update((parts[0]+"."+parts[1]).toByteArray(Charsets.US_ASCII))
        require(signature.verify(decoder.decode(parts[2])))
        val claims=json(parts[1])
        require(claims.opt("iss")==ISSUER)
        if(nonce!=null)require(claims.opt("nonce")==nonce)
        val audience=claims.get("aud")
        if(audience is JSONArray){
          val items=List(audience.length()){audience.get(it) as String}
          require(client in items && (items.size==1 || claims.has("azp")))
        }else require(audience==client)
        if(claims.has("azp"))require(claims.opt("azp")==client)
        val sub=claims.required("sub")
        if(claims.integer("exp")<=received ||
          claims.has("nbf") && claims.integer("nbf")>received+5 ||
          claims.has("iat") && claims.integer("iat")>received+5){
          throw Failure("identity",transientClock=true)
        }
        val email=(claims.opt("email") as? String)?.takeIf{
          it.length in 3..254 && '@' in it && it.all{ch->ch in '!'..'~'}
        }
        return Identity(sub,email,claims.integer("exp"))
      }catch(e:Failure){throw e}
      catch(_:Exception){throw Failure("identity")}
    }
  }
}
