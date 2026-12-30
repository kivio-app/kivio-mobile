package app.kivio.agent

import org.json.JSONObject

/** A composer capability boundary. Never infer a mode change from user or model text. */
internal object ChatMode {
  // Keep the same scope when a single name can be answered directly or
  // after a lookup. This changes prose only, never the decision to search.
  fun identification(goal:String,term:String?=null,english:Boolean=false):String{
    val name=term?:PublicName.subject(goal)?:return ""
    if(PublicName.inquiry(goal,name)==null)return ""
    return if(english)
      "\nWhen introducing a subject, give the likely name and one reliable distinguishing feature. Qualify only genuine ambiguity. Stop there. Respect requests for detail."
    else "\n普通介绍说清最可能的名字和一个有把握的特点就结束，不邀请补充。确有歧义时只限定不确定的部分。用户要求更多时再展开。"
  }

  const val STYLE="用用户的语言先回答结论。简单问题直接说，多项内容分组，每个要点单独一行，用短段落或 Markdown 列表，避免整段加粗。解释操作、讨论、引用和草拟不等于请你执行。没有指定其他平台时，本机使用方法按 Android 通用步骤说明，不猜已安装的应用或当前画面。已能回答就结束，无需附加追问。"

  fun only(request:JSONObject,interactive:Boolean):Boolean {
    if(!request.has("chatOnly"))return false
    require(request.opt("chatOnly") is Boolean)
    if(!request.getBoolean("chatOnly"))return false
    require(interactive && !request.optBoolean("deviceOnly") && request.optString("skill").isBlank() &&
      request.optString("clientTurn").isBlank() && request.optString("ticket").isBlank() && !request.has("artReference"))
    return true
  }

  // A complete, explicit denial can only subtract capabilities for this
  // request. Never infer a task, grant a tool or set the persistent chat
  // isolation flag from message text. Do not scan history or attachments.
  private val noTools=Regex("""(?:^|[。！；，.,!;\n])\s*(?:请?(?:本轮|这次)?(?:不|不要|无需|禁止|别)(?:调用|使用|用)(?:任何|外部)?工具|(?:no|without|(?:do not|don['’]t) (?:use|call)(?: any)?) tools)\s*(?=[。！；，.,!;\n]|$)""",RegexOption.IGNORE_CASE)
  private val quoted=Regex("""“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|«[^»]*»|"[^"]*"|(?<![A-Za-z0-9])'[^']*'""")
  fun unquoted(prompt:String)=quoted.replace(prompt," ")
  private val literal=Regex("""《[^》]*》|`[^`]*`""")
  fun literals(prompt:String)=(quoted.findAll(prompt)+literal.findAll(prompt))
    .map{it.value.substring(1,it.value.length-1).trim()}.filter{it.isNotEmpty()}
  fun denyTools(prompt:String)=noTools.containsMatchIn(prompt) &&
    noTools.containsMatchIn(unquoted(literal.replace(prompt," ")))

  fun allowPlan(only:Boolean,revision:Boolean,document:String,deviceOnly:Boolean)=
    !only && !revision && document.isBlank() && !deviceOnly

  // A resolved text reply needs neither a second set of tool definitions
  // nor built-in web search. Preserve the original SDK history and role.
  fun plain(input:JSONObject):JSONObject? {
    if(input.has("dialogue") || input.has("recalled") || input.optBoolean("text_only"))return null
    val context=input.optJSONObject("context")?:return null
    if(context.optBoolean("observations") || !context.isNull("document") || context.optString("status").isNotBlank())return null
    return JSONObject(input.toString()).put("text_only",true).put("chat_only",true)
  }

  fun unplannedAnswer(input:JSONObject):JSONObject{
    // Fail closed if the packet has gained history, private observations
    // or another capability since the local recovery decision.
    require(!input.has("snapshot") && !input.has("imported") && !input.optBoolean("public_evidence"))
    return checkNotNull(plain(input)).put("instructions",input.optString("instructions")+
      "\n本轮没有执行任何操作或查阅网页。仅根据已有知识给出最可能的理解，说明不确定性，没有可靠判断时简短说明。不要让用户重试规划、提供更多线索或选择候选。")
  }

  // Only a connection failure or explicit transient gateway/service status.
  // Never replay tool calls, a client rejection, partial output or a snapshot.
  // The second request can only produce text, using the same provider/turn.
  fun earlyFailure(failure:JSONObject,elapsed:Long):Boolean {
    val retryable=when(failure.opt("errorKind")){
      "network","connection"->failure.isNull("status") || failure.opt("status")==0
      "service"->when(failure.opt("status")){502,503,504->true;else->false}
      else->false
    }
    return retryable && elapsed in 0L..12_000L && failure.has("error") &&
      failure.keys().asSequence().all{it in setOf("error","errorKind","status")}
  }
  // Both single- and multi-source composition operate on an immutable
  // public packet. Native citation preparation mutates its argument, so a
  // second attempt must start before the first set of markers was added.
  fun publicSummary(request:JSONObject,current:()->Boolean,reconnect:(()->Boolean)?,
                    send:(JSONObject)->JSONObject):JSONObject {
    require(request.opt("public_evidence")==true && request.opt("text_only")==true &&
      request.optJSONObject("context")?.opt("observations")==true && !request.has("dialogue") &&
      (request.optJSONArray("recalled")?.length()?:0)==0)
    return textReply(request,current,reconnect,send)
  }

  // Unverified hints can help resolve a reference, but are never observations.
  // The SDK treats them as transient user data with all tools disabled.
  fun discuss(request:JSONObject,current:()->Boolean,reconnect:(()->Boolean)?,
              send:(JSONObject)->JSONObject):JSONObject {
    val context=request.getJSONObject("context")
    require(request.opt("chat_only")==true && request.opt("text_only")==true &&
      !request.optBoolean("public_evidence") && !context.optBoolean("observations") &&
      context.optString("status").isBlank() && !request.has("dialogue") && !request.has("recalled"))
    return textReply(request,current,reconnect,send)
  }

  private fun textReply(request:JSONObject,current:()->Boolean,reconnect:(()->Boolean)?,
                        send:(JSONObject)->JSONObject):JSONObject {
    val saved=if(reconnect!=null)request.toString() else null
    val started=System.nanoTime()
    val first=send(request)
    val result=if(saved!=null && earlyFailure(first,(System.nanoTime()-started)/1_000_000) &&
        !Thread.currentThread().isInterrupted && current() && reconnect?.invoke()==true && current())
      send(JSONObject(saved)) else first
    validate(result)
    return result
  }
  fun recoverText(request:JSONObject,failure:JSONObject,elapsed:Long,
                  current:()->Boolean,infer:(JSONObject)->JSONObject):JSONObject{
    if(!earlyFailure(failure,elapsed) ||
       request.optJSONObject("provider")?.optString("id").isNullOrBlank() ||
       request.optString("prompt").isBlank())return failure
    val retry=plain(request)?:return failure
    if(!current())return failure
    val result=infer(retry)
    if(!current())return failure
    validate(result)
    return result
  }

  // The SDK enforces this at registration. Reject an incompatible bridge
  // response as well so no action, handoff or preview can escape to finish().
  fun validate(reply:JSONObject){
    if(reply.has("error"))return
    require(reply.optString("text").isNotBlank() && reply.optJSONArray("calls")?.length()==0)
    require(listOf("action","draft","messagePlan","devicePlan","researchPlan","setupPlan",
      "question","desktop","clientTurn","procedure","artReview").all{reply.isNull(it)})
  }
}
