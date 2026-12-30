package app.kivio.agent

import org.json.JSONObject
import org.json.JSONTokener

/** Planning has no side effects. A model availability error and a broken
 * contract need different recovery. Never display arbitrary server text. */
internal open class PlanFailure(val kind:String):Exception(kind) {
  // A transport interruption before the first public proposal carries no
  // decision to expand the tools and no invalid arguments to repair.
  class InterruptedWeb:PlanFailure("network")
  // The answer already has an owner. A broken connection is not a
  // request to generate a plan, switch profiles or widen the tool set.
  class InterruptedAnswer(kind:String,private val reconnect:(()->Boolean)?):PlanFailure(kind){
    fun resume()=!Thread.currentThread().isInterrupted && reconnect?.invoke()==true
  }
  val canFallback get()=this !is InterruptedAnswer && kind !in setOf("cancelled","locked","plan_auth","plan_limit","plan_region")
  val canRepair get()=kind=="empty" || kind=="format"
  fun describe(english:Boolean, link:()->ModelLink={ModelLink.UNKNOWN}):String {
    ModelLink.describe(kind,0,english,link)?.let {
      if(this is InterruptedAnswer)return it+if(english)"." else "。"
      return if(english)"$it. No actions were run." else "$it。尚未执行。"
    }
    val (zh,en)=when(kind){
      "cancelled"->return if(english)"Stopped before execution." else "任务已停止，尚未执行。"
      "locked"->"请解锁手机后重试。" to "Unlock your phone and try again."
      "plan_auth"->"请在模型管理中重新登录 ChatGPT。" to "Sign in to ChatGPT again under Manage models."
      "plan_region"->"OpenAI 暂不支持在当前地区使用此服务。" to "OpenAI does not support this request in the current region."
      "plan_limit"->"ChatGPT 额度受限，请在 ChatGPT 设置里查看用量。" to "Check your plan usage in ChatGPT settings."
      "auth"->"模型鉴权失败，请检查密钥和模型访问权限。" to "Check the API key and model access."
      "limit"->"模型额度不足或请求过快，请检查额度或稍后重试。" to "Check your model quota or retry after the rate limit resets."
      "model"->"未找到模型或接口，请核对服务地址和模型名。" to "Check the endpoint and model name."
      "service"->"模型服务暂时不可用，请稍后再试或切换模型。" to "The model service is unavailable. Try later or switch models."
      "context"->"输入超过模型上下文，请缩短指令。" to "The input exceeds the model context. Shorten your request."
      "empty"->"没有收到操作步骤。" to "I received no plan."
      "web_format"->"没有得到可执行的网页查询，本轮未能核实资料。" to "I couldn't form a valid web query to verify the information."
      "sources"->"未能规划所需来源的独立查证，请重试。" to "I couldn’t plan independent checks for the requested sources. Please retry."
      "format"->"这次没能生成有效的操作步骤。" to "I couldn’t verify the proposed steps."
      "request"->"模型服务未接受规划请求，请检查接口与模型是否兼容。" to "The planning request failed. Check endpoint compatibility."
      else->"规划中断，请重新尝试。" to "Planning stopped. Try again."
    }
    return if(english)"$en No actions were run." else zh+"尚未执行。"
  }

}

/** Per-turn receipt of the route actually attempted. A same-model repair
 * or reconnect is not a model switch. Do not export profile identifiers. */
internal class PlanUsage {
  var role=""
    private set
  var fallback=""
    private set

  fun direct(rule:Boolean){
    role=if(rule)"rule" else "decision"
  }
  fun model(id:String,chat:String,classifierFailed:Boolean){
    if(id==chat && (role=="decision" || classifierFailed))fallback="chat"
    role=if(id==chat)"chat" else "decision"
  }
  fun isolated(){fallback="no_tools"}
}

internal object PlanWire {
    // The native text planner returns a fixed code in error. Sessions may
    // instead return a translated error with a separate machine-readable
    // errorKind. Never match fragments of a model or provider message.
    fun failure(response:JSONObject):String {
      val code=response.optString("error")
      val kind=response.optString("errorKind").ifBlank{code}
      val status=response.optInt("status")
      if(response.optBoolean("planAccount") && kind in setOf("auth","limit","region"))return "plan_"+kind
      if(kind in setOf("cancelled","stopped","revoked") ||
        code in setOf("cancelled","后台任务已变更","已停止后台任务","已停止，本轮未加入模型上下文。"))return "cancelled"
      if(kind=="locked" || code=="locked")return "locked"
      if(status==401 || status==403 || kind=="auth")return "auth"
      if(status==429 || kind=="limit")return "limit"
      if(status==413 || kind=="context")return "context"
      if(kind=="idle_timeout")return kind
      if(status==408 || kind=="timeout")return "timeout"
      if(kind=="network" || kind=="connection")return "network"
      if(kind=="service")return "service"
      if(kind=="truncated" || kind=="protocol")return kind
      if((response.optString("errorKind") in setOf("tools_unsupported","unsupported_tools") ||
          response.opt("toolsUnsupported")==true && response.optString("errorKind") in setOf("","invalid")) &&
        status in setOf(0,400,404,415,422,501))return "tools_unsupported"
      return when {
        status==404 || kind=="model"->"model"
        status==501 && kind=="invalid"->"request"
        status in 500..599->"service"
        kind=="invalid" || kind=="request"->"request"
        kind=="empty"->"empty"
        else->"runtime"
      }
    }

    fun answer(response:JSONObject):String {
      if(response.has("error") || !response.isNull("errorKind"))throw PlanFailure(failure(response))
      return (response.opt("content") as? String)?.takeIf{it.isNotBlank()}?:throw PlanFailure("empty")
    }

    // Count the wire shape only. Never log raw model output or attempt to
    // extract an executable object from surrounding prose.
    fun modelObject(raw:String):JSONObject? {
      val obj=try{envelope(raw) as? JSONObject}
        catch(_:org.json.JSONException){null}
        catch(_:IllegalArgumentException){null}
      if(obj==null)when(raw.firstOrNull{!it.isWhitespace()}){
        '<','\u0060'->AgentTiming.WIRE_MARKUP
        '{','['->AgentTiming.WIRE_JSON
        else->AgentTiming.WIRE_TEXT
      }.mark()
      return obj
    }

    // Parse one envelope only. JSONObject(String) alone accepts a second
    // object or unrelated instructions after the first object on Android.
    fun envelope(raw:String):Any {
      require(raw.length<=25_000)
      var s=raw.trim().removePrefix("\uFEFF").trim()
      if(s.startsWith("```")){
        require(s.length>=6 && s.endsWith("```"))
        s=s.substring(3,s.length-3).trim()
        if(s.startsWith("json",ignoreCase=true))s=s.substring(4).trim()
      }
      require(s.length in 2..24576 && s.first() in "{[")
      val parser=JSONTokener(s)
      val value=parser.nextValue()
      require(parser.nextClean()=='\u0000')
      return value
    }

    // The chat effort governs the final answer. Routine dispatch uses the
    // lowest supported reasoning effort with reasoning still enabled.
    fun provider(profile:JSONObject):JSONObject{
      val supported=Efforts.resolve(profile)
      val low=supported.values.firstOrNull{it.equals("low",true)}?:return profile
      if(profile.optString("effort") in setOf("none","minimal","low"))return profile
      return JSONObject(profile.toString()).put("effort",low).put("nested_effort",supported.nested)
    }
}
