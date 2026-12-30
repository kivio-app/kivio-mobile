package app.kivio.agent

import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/** This directory is for ChatGPT plan usage only. The API-key model
 * catalogue, image tools, speech services and search bindings never see it. */
internal class ChatGptCatalog(client:OkHttpClient=OkHttpClient()){
  data class Model(val slug:String,val name:String,val efforts:Efforts?=null,val window:Int?=null)
  class Failure(val kind:String):Exception(kind)
  private val http=client.newBuilder().retryOnConnectionFailure(false)
    .followRedirects(false).followSslRedirects(false).cookieJar(CookieJar.NO_COOKIES)
    .authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE).cache(null)
    .callTimeout(22,TimeUnit.SECONDS).build()

  fun fetch(bearer:String):List<Model>{
    if(bearer.isBlank() || bearer.any{it.code !in 33..126})throw Failure("auth")
    val request=Request.Builder().url(MODELS).header("Authorization","Bearer $bearer")
      .header("Accept","application/json").build()
    return http.newCall(request).execute().use{response->
      if(ChatGptOAuth.regionDenied(response))throw Failure("region")
      when(response.code){
        200->Unit
        401->throw Failure("auth")
        403->throw Failure("permission")
        429->throw Failure("limit")
        in 500..599->throw Failure("network")
        else->throw Failure("error")
      }
      val body=response.body?:throw Failure("error")
      val stream=body.source()
      if(body.contentLength()>MAX || stream.request(MAX+1))throw Failure("error")
      decode(JSONObject(stream.readUtf8()))
    }
  }

  companion object {
    const val MODELS="https://api.openai.com/v1/models"
    const val RESPONSES="https://api.openai.com/v1/responses"
    const val USAGE="https://chatgpt.com/settings/usage"
    const val ACCOUNT="chatgptAccount"
    private const val MAX=4L*1024*1024
    private val slugPattern=Regex("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}")
    fun decode(response:JSONObject):List<Model>{
      val rows=response.optJSONArray("models")?:throw Failure("error")
      val unique=linkedMapOf<String,Model>()
      for(i in 0 until rows.length()){
        val item=rows.optJSONObject(i)?:continue
        if(item.opt("visibility")!="list")continue
        val slug=item.opt("slug") as? String?:continue
        if(!slugPattern.matches(slug) || !ModelUse.canChat(slug) || slug in unique)continue
        val name=(item.opt("display_name") as? String)?.trim()?.takeIf{
          it.length in 1..160 && it.none{c->c.isISOControl() || Character.getType(c)==Character.FORMAT.toInt()}
        }?:slug
        unique[slug]=Model(slug,name,Efforts.catalog(item,false),DialogueArchive.declared(item))
        if(unique.size>=256)break
      }
      return unique.values.toList()
    }
    fun publicList(models:List<Model>)=JSONArray().apply{
      for(model in models)put(JSONObject().put("slug",model.slug).put("name",model.name))
    }

    // IDs are stable across a normal sign-out and reauthorization, and
    // scoped to an opaque, verified local registration, not an email.
    fun profileId(account:String,model:String):String{
      require(account.isNotBlank() && slugPattern.matches(model) && ModelUse.canChat(model))
      return UUID.nameUUIDFromBytes("chatgpt/$account/$model".toByteArray()).toString()
    }

    fun profile(account:String,label:String,model:Model):JSONObject{
      val id=profileId(account,model.slug)
      return JSONObject().put("id",id).put("service",account).put(ACCOUNT,account)
        .put("name",label).put("endpoint",RESPONSES).put("key","")
        .put("model",model.slug).put("efforts",model.efforts?.encode()).put("contextWindowTokens",model.window)
    }

    // Validate both the pinned endpoint and the live native profile before
    // requesting a credential. Never mutate a saved profile or SDK envelope.
    fun valid(profile:JSONObject,bound:JSONObject?):Boolean{
      val account=profile.opt(ACCOUNT) as? String?:return false
      val model=profile.opt("model") as? String?:return false
      if(account.isBlank() || !slugPattern.matches(model) || !ModelUse.canChat(model))return false
      return profile.opt("id")==profileId(account,model) && profile.opt("service")==account &&
        profile.opt("endpoint")==RESPONSES && profile.opt("key")=="" && bound!=null &&
        listOf("id","service",ACCOUNT,"model","endpoint","key").all{profile.opt(it)==bound.opt(it)}
    }
  }
}

/** Resolve a short-lived credential only at a native inference boundary.
 * SDK snapshots and the public settings view hold no OAuth secrets. */
internal class ChatGptInference(
  private val profile:(String)->JSONObject?,
  private val access:(String)->String,
  private val english:()->Boolean
){
  private val limited=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  fun limited(account:String)=account in limited
  fun clear(account:String){limited.remove(account)}

  fun dispatch(raw:String,send:(String)->String):String {
    if(!raw.contains(ChatGptCatalog.ACCOUNT) && !raw.contains("\"chatgpt\""))return send(raw)
    val data=JSONObject(raw)
    val source=data.optJSONObject("provider")?:return send(raw)
    if(!source.has(ChatGptCatalog.ACCOUNT) && !source.has("chatgpt"))return send(raw)
    val id=source.optString("id")
    val account=source.optString(ChatGptCatalog.ACCOUNT)
    fun error(kind:String):String{
      val en=english()
      val text=when(kind){
        "region"->if(en)"OpenAI does not support this request in the current region." else "OpenAI 暂不支持在当前地区使用此服务。"
        "network"->if(en)"Unable to reach ChatGPT. Check your connection." else "无法连接 ChatGPT，请检查网络。"
        "limit"->if(en)"ChatGPT usage limit reached. Check usage in ChatGPT settings." else "ChatGPT 额度受限，请在 ChatGPT 设置里查看用量。"
        else->if(en)"Sign in to ChatGPT again under Manage models." else "请在模型管理中重新登录 ChatGPT。"
      }
      return JSONObject().put("error",text).put("errorKind",kind).put("planAccount",true).toString()
    }
    if(!ChatGptCatalog.valid(source,profile(id)))return error("auth")
    val token=try{access(account)}catch(e:ChatGptAccounts.Failure){
      return error(when(e.code){
        "region"->"region"
        "network","timeout"->"network"
        else->"auth"
      })
    }catch(_:Exception){return error("auth")}
    if(token.isBlank() || !ChatGptCatalog.valid(source,profile(id)))return error("auth")
    val wire=JSONObject().put("id",id).put("endpoint",ChatGptCatalog.RESPONSES).put("chatgpt",true)
      .put("key",token).put("model",source.getString("model"))
      .put("effort",source.opt("effort") as? String)
    val reply=send(data.put("provider",wire).toString())
    val parsed=runCatching{JSONObject(reply)}.getOrNull()?:return reply
    when(PlanWire.failure(parsed)){
      "auth"->return error("auth")
      "limit"->{limited.add(account);return error("limit")}
    }
    if(!parsed.has("error"))limited.remove(account)
    return reply
  }
}
