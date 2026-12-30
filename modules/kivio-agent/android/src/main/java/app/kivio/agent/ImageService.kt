package app.kivio.agent

import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.CRC32
import javax.net.ssl.SSLHandshakeException
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** One approved image proposal on a worker thread. The caller owns
 * the selected profile and the single authorised, re-encoded PNG file. */
internal class ImageService(transport:OkHttpClient=shared){
  data class Result(val images:List<ByteArray>,val usage:JSONObject?=null)
  class Failure(val code:String):Exception(code)

  companion object {
    private const val IMAGE_BYTES=8*1024*1024
    private const val ENCODED_BYTES=((IMAGE_BYTES+2)/3)*4
    private val sizes=setOf("1024x1024","1536x1024","1024x1536")
    private val current=setOf("gpt-image-2","gpt-image-2.6-sunburst","gpt-image-2.6-flare")
    private val compatible=current+setOf("gpt-image-2.5-flare","gpt-image-2.5-sunburst",
      "gpt-image-1","gpt-image-1-mini","gpt-image-1.5")
    private val segment=Regex("[A-Za-z0-9_][A-Za-z0-9_.-]*")
    private val shared by lazy{OkHttpClient()}

    // Namespaced third-party IDs stay intact on the wire. Never turn an
    // unavailable model into an implicit substitution on the paid path.
    fun supports(model:String)=model.length in 1..160 && model.substringAfterLast('/') in compatible &&
      model.split('/').all{segment.matches(it)}

    private fun chat(endpoint:String):HttpUrl?{
      val raw=completionEndpoint(endpoint)?:return null
      val url=raw.toHttpUrlOrNull()?:return null
      if(!url.isHttps || !url.encodedPath.endsWith(completionPath) ||
          url.encodedPath!=java.net.URI(raw).rawPath || '%' in url.encodedPath)return null
      return url
    }
    fun supports(model:String,endpoint:String):Boolean{
      val host=chat(endpoint)?.host?.trimEnd('.')?:return false
      return if(host=="api.openai.com" || host.endsWith(".api.openai.com"))model in current
        else supports(model)
    }

    // Independent prompts are committed in their approved order, one file at
    // a time. Never attribute a single request's token total to both images.
    fun record(art:JSONObject,saved:JSONArray,usage:JSONObject?,more:Boolean){
      check(art.optString("status")=="running" && !art.has("ticket"))
      val separate=ArtPlan.separate(art)
      val earlier=art.optJSONArray("images")
      check(earlier==null || separate && earlier.length()==1)
      check(more==(separate && earlier==null))
      check(saved.length()==if(separate)1 else art.getInt("count"))
      val all=if(earlier==null)saved else JSONArray().put(earlier.getJSONObject(0)).put(saved.getJSONObject(0))
      val summed=if(earlier==null)usage else {
        val first=art.optJSONObject("usage")
        art.put("usageByImage",JSONArray().put(first?:JSONObject.NULL).put(usage?:JSONObject.NULL))
        JSONObject().apply{
          for(key in listOf("total_tokens","input_tokens","output_tokens","prompt_tokens","completion_tokens")){
            val a=first?.optLong(key,-1)?:-1
            val b=usage?.optLong(key,-1)?:-1
            if(a>=0 && b>=0 && a<=Long.MAX_VALUE-b)put(key,a+b)
          }
        }.takeIf{it.length()>0}
      }
      art.put("images",all).put("usage",summed).put("status",if(more)"running" else "done")
    }
  }

  private val http=transport.newBuilder().followRedirects(false).followSslRedirects(false)
    .retryOnConnectionFailure(false).authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
    .cookieJar(CookieJar.NO_COOKIES).cache(null).connectTimeout(15,TimeUnit.SECONDS)
    .writeTimeout(60,TimeUnit.SECONDS).readTimeout(180,TimeUnit.SECONDS).callTimeout(240,TimeUnit.SECONDS).build()
  private val started=AtomicBoolean(false)
  @Volatile private var stopped=false
  @Volatile private var active:Call?=null
  fun cancel(){
    stopped=true
    active?.cancel()
  }
  private fun checkLive(){
    if(stopped || Thread.currentThread().isInterrupted)throw Failure("cancelled")
  }

  // OkHttp can otherwise replay a POST on e.g. HTTP 503 Retry-After: 0
  // even when retryOnConnectionFailure is disabled.
  private class PaidBody(private val body:RequestBody):RequestBody(){
    override fun contentType()=body.contentType()
    override fun contentLength()=body.contentLength()
    override fun isOneShot()=true
    override fun writeTo(sink:BufferedSink)=body.writeTo(sink)
  }

  fun run(provider:JSONObject,prompt:String,size:String,count:Int,reference:File?):Result{
    checkLive()
    if(!started.compareAndSet(false,true))throw Failure("unknown")
    return send(provider,prompt,size,count,reference)
  }

  // 'n' requests variants of one prompt. Only an explicitly reviewed
  // second prompt permits another POST, after the first result is durable.
  fun runApproved(provider:JSONObject,request:JSONObject,reference:File?,allowed:()->Boolean,save:(Result,Boolean)->Unit){
    checkLive()
    if(!started.compareAndSet(false,true))throw Failure("unknown")
    if(request.opt("status")!="running" || request.has("ticket") || request.has("images") ||
       request.opt("model")!=provider.opt("model") || request.opt("profile")!=provider.opt("id") ||
       request.has("reference")!=(reference!=null))throw Failure("input")
    if(reference!=null){
      val id=request.optJSONObject("reference")?.opt("id") as? String
      if(id.isNullOrBlank() || reference.name!="$id.png")throw Failure("reference")
    }
    val separate=ArtPlan.separate(request)
    if(request.has("secondPrompt") && !separate)throw Failure("input")
    val count=if(separate)1 else request.getInt("count")
    val size=request.getString("size")
    val prompts=if(separate)listOf(request.getString("prompt"),request.getString("secondPrompt"))
      else listOf(request.getString("prompt"))
    var firstInput:ByteArray?=null
    for((index,prompt) in prompts.withIndex()){
      checkLive()
      if(!allowed())throw Failure("cancelled")
      val result=send(provider,prompt,size,count,reference){bytes->
        // Revalidate before the second POST without retaining a second full PNG.
        if(separate){
          val digest=MessageDigest.getInstance("SHA-256").digest(bytes)
          if(index==0)firstInput=digest else if(!digest.contentEquals(firstInput))throw Failure("reference")
        }
      }
      checkLive()
      save(result,index<prompts.lastIndex)
    }
  }

  private fun send(provider:JSONObject,prompt:String,size:String,count:Int,reference:File?,
                   verifyInput:(ByteArray)->Unit={}):Result{
    checkLive()
    if(provider.has(ChatGptCatalog.ACCOUNT))throw Failure("config")
    val endpoint=provider.opt("endpoint") as? String?:throw Failure("config")
    val url=chat(endpoint)?.takeIf{endpoint.endsWith(completionPath)}?:throw Failure("config")
    val key=provider.opt("key") as? String?:throw Failure("config")
    if(key.length !in 1..4096 || key.any{it !in '!'..'~'})throw Failure("config")
    val model=provider.opt("model") as? String?:throw Failure("model")
    if(!supports(model,endpoint))throw Failure("model")
    if(prompt.isBlank() || prompt.length>32000 || '\u0000' in prompt || count !in 1..2 || size !in sizes)
      throw Failure("input")
    val body=if(reference==null){
      JSONObject().put("model",model).put("prompt",prompt).put("size",size).put("n",count)
        .put("quality","auto").put("output_format","png").toString()
        .toRequestBody("application/json; charset=utf-8".toMediaType())
    }else{
      val image=referenceBytes(reference)
      verifyInput(image)
      MultipartBody.Builder().setType(MultipartBody.FORM)
        .addFormDataPart("model",model).addFormDataPart("prompt",prompt)
        .addFormDataPart("size",size).addFormDataPart("n",count.toString())
        .addFormDataPart("quality","auto").addFormDataPart("output_format","png")
        .addFormDataPart("image","reference.png",image.toRequestBody("image/png".toMediaType())).build()
    }
    val path=url.encodedPath.removeSuffix(completionPath)+if(reference==null)"/images/generations" else "/images/edits"
    val request=Request.Builder().url(url.newBuilder().encodedPath(path).build())
      .header("Authorization","Bearer $key").header("Accept","application/json").post(PaidBody(body)).build()
    val call=http.newCall(request)
    active=call
    try{
      checkLive()
      return call.execute().use{parse(it,size,count)}.also{checkLive()}
    }catch(e:Failure){
      checkLive()
      throw e
    }catch(e:IOException){
      checkLive()
      throw Failure(when(e){
        is InterruptedIOException->"timeout"
        is UnknownHostException,is ConnectException,is SSLHandshakeException->"network"
        else->"unknown"
      })
    }catch(_:Exception){
      checkLive()
      throw Failure("unknown")
    }finally{active=null}
  }

  private fun referenceBytes(file:File):ByteArray{
    try{
      val length=file.length()
      if(!file.isFile || length<=0)throw Failure("reference")
      if(length>IMAGE_BYTES)throw Failure("too_large")
      // Validate and submit one snapshot, never reopen a mutable pathname.
      val bytes=ByteArray(length.toInt())
      DataInputStream(file.inputStream()).use{
        it.readFully(bytes)
        if(it.read()!=-1)throw Failure("reference")
      }
      if(!png(bytes,null))throw Failure("reference")
      return bytes
    }catch(e:Failure){throw e}
    catch(_:Exception){throw Failure("reference")}
  }

  // Keep the JSON and each decoded image bounded, including chunked or
  // compressed bodies. Unknown fields and error text never reach the UI.
  private fun parse(response:Response,size:String,count:Int):Result{
    checkLive()
    val status=response.code
    when(status){
      in 300..399->throw Failure("redirect")
      202,409->throw Failure("unknown")
      408,504->throw Failure("timeout")
      401->throw Failure("auth")
      402,429->throw Failure("limit")
      413->throw Failure("too_large")
    }
    val success=response.isSuccessful
    val fallback=when(status){
      403->"auth"
      in 400..499,501->"unsupported"
      else->"unknown"
    }
    val body=response.body?:throw Failure(if(success)"empty" else fallback)
    val limit=if(success)count*ENCODED_BYTES+128*1024L else 16384L
    val source=body.source()
    if(body.contentLength()>limit || source.request(limit+1))throw Failure(if(success)"too_large" else fallback)
    checkLive()
    val mime=body.contentType()
    val root=readEnvelope(source,success,fallback)
    if(success && mime!=null && (mime.type!="application" || mime.subtype!="json" && !mime.subtype.endsWith("+json")))
      throw Failure("invalid")
    checkResult(root,if(success)null else fallback)
    // Some compatible providers use images[] or camel-case b64Json. Never
    // replace a malformed primary field with a second, conflicting payload.
    val field=if(root.isNull("data"))"images" else "data"
    val rows=root.optJSONArray(field)?:throw Failure(if(root.isNull(field))"empty" else "invalid")
    if(rows.length()==0)throw Failure("empty")
    if(rows.length()!=count)throw Failure(if(rows.length()<count)"partial" else "invalid")
    val images=List(count){index->
      checkLive()
      val row=rows.optJSONObject(index)?:throw Failure("invalid")
      checkResult(row)
      val key=if(row.isNull("b64_json"))"b64Json" else "b64_json"
      val data=row.opt(key)
      if(data !is String && !row.isNull(key))throw Failure("invalid")
      // Release the ~21 MB UTF-16 JSON string slot as soon as each image decodes.
      row.remove(key)
      val base64=(data as? String)?.trim()
      if(base64.isNullOrEmpty())throw Failure(if(!row.isNull("url"))"url" else "empty")
      if(base64.length>ENCODED_BYTES)throw Failure("too_large")
      val bytes=try{Base64.getDecoder().decode(base64)}catch(_:IllegalArgumentException){throw Failure("invalid")}
      if(bytes.size>IMAGE_BYTES)throw Failure("too_large")
      if(!png(bytes,size))throw Failure("invalid")
      bytes
    }
    return Result(images,root.optJSONObject("usage")?.let(::usage))
  }

  private fun readEnvelope(source:okio.BufferedSource,success:Boolean,fallback:String):JSONObject{
    val text=source.readUtf8()
    if(text.isBlank())throw Failure(if(success)"empty" else fallback)
    return envelope(text)?:throw Failure(if(success)"invalid" else fallback)
  }

  // A gateway may return a structured error at HTTP 200 or in a batch
  // item. Only local codes cross the boundary, never a provider's message.
  private fun checkResult(value:JSONObject,fallback:String?=null){
    val error=value.optJSONObject("error")
    val kinds=listOf(error?.opt("code"),error?.opt("type"),value.opt("error") as? String,value.opt("code"))
    when{
      !value.isNull("refusal") || value.opt("finish_reason")=="content_filter" ||
        kinds.any{it=="content_policy_violation" || it=="moderation_blocked" || it=="safety_violations" ||
          it=="content_filter" || it=="image_generation_user_error"}->throw Failure("refused")
      kinds.any{it=="insufficient_quota" || it=="rate_limit_exceeded" || it=="billing_hard_limit_reached"}->throw Failure("limit")
      "invalid_api_key" in kinds->throw Failure("auth")
      "model_not_found" in kinds->throw Failure("model")
      fallback!=null->throw Failure(fallback)
      !value.isNull("error")->throw Failure("unknown")
    }
    when(value.opt("status")){
      "in_progress","queued","pending","processing","failed","cancelled","canceled","incomplete"->throw Failure("unknown")
    }
  }

  // The large byte allowance is for image strings. Cap nesting and
  // structural tokens before Android's recursive JSON parser allocates
  // arrays, numbers or objects. JSONTokener still checks the envelope.
  private fun envelope(text:String):JSONObject?{
    var depth=0
    var tokens=0
    var quoted=false
    var escaped=false
    var outside=0
    for(c in text){
      if(c=='\u0000')return null
      if(quoted){
        if(escaped)escaped=false else if(c=='\\')escaped=true else if(c=='"')quoted=false
      }else{
        if(++outside>131072)return null
        when(c){
          '"'->quoted=true
          '[','{'->if(++depth>12)return null
          ']','}'->if(--depth<0)return null
          ',',':'->if(++tokens>1024)return null
          '\''->return null
        }
      }
    }
    if(quoted || depth!=0)return null
    return try{
      val parser=JSONTokener(text)
      val value=parser.nextValue()
      if(value !is JSONObject || parser.nextClean()!='\u0000')null else value
    }catch(_:Exception){null}
  }

  private fun usage(raw:JSONObject):JSONObject?{
    fun tokens(source:JSONObject,vararg keys:String):JSONObject?{
      val out=JSONObject()
      for(key in keys){
        val n=source.opt(key)
        if(n is Int && n>=0 || n is Long && n>=0)out.put(key,n)
      }
      return out.takeIf{it.length()>0}
    }
    val out=tokens(raw,"input_tokens","output_tokens","total_tokens","prompt_tokens","completion_tokens")?:JSONObject()
    for(key in listOf("input_tokens_details","output_tokens_details")){
      raw.optJSONObject(key)?.let{tokens(it,"image_tokens","text_tokens","cached_tokens")}?.let{out.put(key,it)}
    }
    return out.takeIf{it.length()>0}
  }

  // Check the PNG envelope and dimensions before handing bytes to the
  // device decoder. The store must still decode pixels before committing.
  private fun png(bytes:ByteArray,size:String?):Boolean{
    val data=ByteBuffer.wrap(bytes)
    if(bytes.size<57 || data.long!=0x89504e470d0a1a0aUL.toLong())return false
    var hasData=false
    val crc=CRC32()
    while(data.remaining()>=12){
      checkLive()
      val length=data.int
      if(length<0 || length>data.remaining()-8)return false
      val start=data.position()
      val type=data.int
      if(start==12){
        if(type!=0x49484452 || length!=13)return false // IHDR
        val width=data.int
        val height=data.int
        if(width !in 1..4096 || height !in 1..4096 || width*height>8_000_000 ||
          size!=null && size!=width.toString()+"x"+height)return false
      }else when(type){
        0x49484452,0x6163544c->return false // Duplicate header or animated PNG.
        0x49444154->if(length>0)hasData=true
      }
      crc.reset()
      crc.update(bytes,start,length+4)
      data.position(start+length+4)
      if(crc.value.toInt()!=data.int)return false
      if(type==0x49454e44)return hasData && length==0 && !data.hasRemaining()
    }
    return false
  }
}
