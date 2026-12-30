package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal data class Preset(val id:String, val name:String, val url:String)
internal val presets = listOf(
  Preset("openai","OpenAI","https://api.openai.com/v1"),
  Preset("deepseek","DeepSeek","https://api.deepseek.com/v1"),
  Preset("qwen","阿里云百炼 · 通义千问","https://dashscope.aliyuncs.com/compatible-mode/v1"),
  Preset("openrouter","OpenRouter","https://openrouter.ai/api/v1"),
  // Same Chat Completions endpoints as the desktop preset chooser. Templates
  // prefill a new group only. No credentials or models travel between groups.
  Preset("moonshot","Moonshot","https://api.moonshot.cn/v1"),
  Preset("moonshot-intl","Moonshot Intl","https://api.moonshot.ai/v1"),
  Preset("glm","GLM","https://open.bigmodel.cn/api/paas/v4"),
  Preset("dashscope-intl","DashScope Intl","https://dashscope-intl.aliyuncs.com/compatible-mode/v1"),
  Preset("minimax","MiniMax","https://api.minimaxi.com/v1"),
  Preset("doubao","Doubao","https://ark.cn-beijing.volces.com/api/v3"),
  Preset("mimo","Xiaomi MiMo","https://api.xiaomimimo.com/v1"),
  Preset("kimi-coding","Kimi for Coding","https://api.kimi.com/coding/v1"),
  Preset("glm-coding","GLM Coding Plan","https://open.bigmodel.cn/api/coding/paas/v4"),
  Preset("mimo-plan","Xiaomi Token Plan","https://token-plan-cn.xiaomimimo.com/v1"),
  Preset("longcat","LongCat","https://api.longcat.chat/openai/v1"),
  Preset("tokenhub","Tencent TokenHub","https://tokenhub.tencentmaas.com/v1"),
  Preset("tokenhub-intl","Tencent TokenHub Intl","https://tokenhub-intl.tencentcloudmaas.com/v1"),
  Preset("siliconflow","SiliconFlow","https://api.siliconflow.cn/v1"),
  Preset("siliconflow-intl","SiliconFlow Intl","https://api.siliconflow.com/v1"),
  Preset("groq","Groq","https://api.groq.com/openai/v1"),
  Preset("stepfun","StepFun","https://api.stepfun.com/v1")
)
internal fun providerPresets() = JSONArray().apply {
  for(p in presets) put(JSONObject().put("id",p.id).put("name",p.name).put("url",p.url))
}

internal fun modelIdValid(id:String) = id.length in 1..160 && id.none { it.isWhitespace() || it.isISOControl() }
internal const val routerBase="https://openrouter.ai/api/v1"
internal data class ModelCatalog(val ids:List<String>,val efforts:Map<String,Efforts>,
  val voices:Map<String,List<String>> = emptyMap(),val windows:Map<String,Int> = emptyMap())
internal fun modelListUrl(endpoint:String,out:Boolean?):URL{
  val base=endpoint.removeSuffix(completionPath)
  val path=when{
    base!=routerBase || out==null -> "/models"
    out -> "/audio/speech/models"
    else -> "/audio/transcriptions/models"
  }
  return URL(base+path)
}

internal fun parseSpeechCatalog(raw:String,out:Boolean):ModelCatalog {
  val items=JSONObject(raw).getJSONArray("data")
  val ids=linkedSetOf<String>()
  val voices=mutableMapOf<String,List<String>>()
  fun values(options:JSONObject?,field:String):List<String>{
    val array=options?.optJSONObject(field)?.optJSONArray("values")?:return emptyList()
    return (0 until array.length()).mapNotNull{(array.opt(it) as? String)?.trim()?.takeIf { s->
      s.length in 1..150 && s.none(Char::isISOControl)
    }}.distinct()
  }
  for(i in 0 until items.length()){
    val item=items.optJSONObject(i)?:continue
    val id=(item.opt("id") as? String)?.trim()?:continue
    if(!modelIdValid(id))continue
    val modes=item.optJSONArray("output_modalities")
    if(modes!=null && modes.length()>0){
      val mode=(0 until modes.length()).mapNotNull{modes.optJSONObject(it)}
        .find{it.optString("type")==if(out)"speech" else "transcription"}?:continue
      val params=mode.optJSONObject("supported_parameters")
      if(out){
        val formats=values(params,"response_format")
        if(formats.isNotEmpty() && "pcm" !in formats)continue
        val names=values(params,"voice")
        if(names.isNotEmpty())voices[id]=names
      }
    }
    ids.add(id)
  }
  return ModelCatalog(ids.toList(),emptyMap(),voices)
}
internal fun parseCatalog(raw:String,openRouter:Boolean=false):ModelCatalog {
  val root=JSONObject(raw)
  val data=root.optJSONArray("data")?:root.getJSONArray("models")
  val ids=sortedSetOf<String>()
  val efforts=mutableMapOf<String,Efforts>()
  val windows=mutableMapOf<String,Int>()
  for(i in 0 until data.length()) {
    val item=data.optJSONObject(i) ?: continue
    if(item.optBoolean("hidden") || item.opt("visible")==false ||
       item.optString("visibility").lowercase() in setOf("hidden","disabled","unavailable"))continue
    val id=sequenceOf(item.opt("id"),item.opt("slug")).filterIsInstance<String>()
      .map(String::trim).firstOrNull(::modelIdValid)?:continue
    if(!modelIdValid(id)) continue
    ids.add(id)
    Efforts.catalog(item,openRouter)?.let { efforts[id]=it }
    DialogueArchive.declared(item)?.let { windows[id]=it }
  }
  return ModelCatalog(ids.toList(),efforts,windows=windows)
}
internal fun apiKey(input:String,url:String,previous:JSONObject?):String? {
  val value=input.trim().ifEmpty {
    if(previous?.optString("endpoint")==url) previous.optString("key") else ""
  }
  return value.takeIf { it.isNotEmpty() && it.all { c -> c.code in 33..126 } }
}

internal class CatalogError(val reason:String,val english:String):Exception()

/** A user-initiated probe lists models without sending a chat or following a redirect with a key. */
internal fun fetchModels(endpoint:String,key:String,connect:(HttpsURLConnection)->Unit)=fetchModels(endpoint,key,connect,"")
internal fun fetchModels(endpoint:String,key:String,connect:(HttpsURLConnection)->Unit,protocol:String,out:Boolean?=null):ModelCatalog {
  val url=modelListUrl(endpoint,out)
  val http=url.openConnection() as HttpsURLConnection
  try {
    connect(http)
    http.instanceFollowRedirects=false
    http.useCaches=false
    http.connectTimeout=9000
    http.readTimeout=14000
    http.setRequestProperty("Authorization",(if(protocol=="deepgram")"Token " else "Bearer ")+key)
    http.setRequestProperty("Accept","application/json")
    when(val code=http.responseCode) {
      200 -> Unit
      401,403 -> throw CatalogError("无法授权，请检查密钥与服务地址","Check the API key and provider URL.")
      404,405 -> throw CatalogError("服务没有提供模型列表，请在「模型」页手动添加 ID","Model list unavailable. Enter an ID in Models.")
      429 -> throw CatalogError("请求过于频繁，请稍后再试","Too many requests. Try again later.")
      in 300..399 -> throw CatalogError("接口发生跳转，请填写最终的 HTTPS 地址","This URL redirects. Enter the final HTTPS URL.")
      else -> throw CatalogError("服务响应异常（HTTP $code），请检查地址或手动添加模型","HTTP $code. Check the URL or enter a model ID.")
    }
    val buffer=ByteArrayOutputStream()
    http.inputStream.use { input ->
      val bytes=ByteArray(8192)
      while(true) {
        val n=input.read(bytes)
        if(n<0) break
        if(buffer.size()+n>4*1024*1024) throw CatalogError("模型列表过大，请手动添加模型","Model list too large. Enter a model ID.")
        buffer.write(bytes,0,n)
      }
    }
    if(out!=null && endpoint.removeSuffix(completionPath)==routerBase)return parseSpeechCatalog(buffer.toString("UTF-8"),out)
    if(protocol=="deepgram"){
      val response=JSONObject(buffer.toString("UTF-8"))
      val ids=sortedSetOf<String>()
      for(keyName in when(out){true->listOf("tts");false->listOf("stt");null->listOf("stt","tts")}){
        val models=response.optJSONArray(keyName)?:continue
        for(i in 0 until models.length()){
          val entry=models.optJSONObject(i)?:continue
          val name=entry.optString("canonical_name").ifBlank{entry.optString("name")}
          if(modelIdValid(name))ids.add(name)
        }
      }
      return ModelCatalog(ids.toList(),emptyMap())
    }
    return parseCatalog(buffer.toString("UTF-8"), url.host.equals("openrouter.ai",true))
  } finally { http.disconnect() }
}
