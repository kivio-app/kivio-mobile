package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** One snapshot for the compact owner request and its reply. The SDK only
 * proposes work. The ordinary discovery, plan and permission checks still
 * receive the entire proposal, never a subset of its steps. */
internal class TurnOffer(turn:JSONObject) {
  enum class Read { WEB, DEVICE, DISCOVERY, MEMORY }

  private val controls=turn.optBoolean("appControl")
  private val apps=turn.optBoolean("canFindApps")
  private val methods=turn.optJSONArray("readableSkills")
  private val memory=turn.optJSONArray("memory")
  private val capabilities=turn.optJSONObject("capabilities")
  private val skills=turn.optJSONArray("skills")
  val context=JSONObject().put("clock",turn.opt("clock"))
    .put("memory",memory)
    .put("skills",skills?.takeIf{it.length()>0})
    .put("readableSkills",methods)
    .put("previousSources",turn.optJSONArray("previousSources")?.takeIf{controls})

  fun guide()=buildString {
    if(controls){
      append(PublicScope.RULE).append(AgentContext.APP_TARGET)
      append("\n独立网页和应用查阅可并列。设备资料不进入网页查询。").append(GoalPlan.SURFACE_GUIDE)
      append("\n可用功能 ID：").append(capabilities?.keys()?.asSequence()?.sorted()?.joinToString().orEmpty())
    }
    if(apps)append(AgentContext.DISCOVERY)
    if(methods!=null)append(AgentContext.SKILL_DISCOVERY)
    if(apps || methods!=null)append("\n查工具时也用 propose_tasks，steps 里只放这一个查询。")
    if(context.has("skills"))append("\nskills 仅供参考，可选顶层 skill 编号。方法不提供参数或授权。")
    if(memory!=null)append("\nmemory 仅为本轮可用的标题。如需读内容，用 {\"steps\":[{\"tool\":\"chat\",\"value\":\"read_memory\"}],\"recall\":[序号]}，最多三条。")
  }

  fun read(plan:JSONObject,steps:JSONArray):Read? {
    if(steps.length() !in 1..32)return null
    val only=steps.optJSONObject(0)?.takeIf{steps.length()==1}
    when(only?.opt("tool")){
      "find_apps"->return Read.DISCOVERY.takeIf{apps && plan.length()==1}
      "read_skill"->return Read.DISCOVERY.takeIf{plan.length()==1 && methods?.containsId(only.opt("id"))==true}
      "chat"->{
        val refs=plan.optJSONArray("recall")?:return null
        if(memory==null || plan.length()!=2 || only.length()!=2 || only.opt("value")!="read_memory" ||
            refs.length() !in 1..3 || (0 until refs.length()).any{!memory.containsId(refs.opt(it))})return null
        return Read.MEMORY
      }
    }
    if(plan.has("continues") && plan.opt("continues")!=false ||
        plan.has("skill") && skills?.containsId(plan.opt("skill"))!=true ||
        plan.keys().asSequence().any{it !in options})return null
    var device=false
    for(i in 0 until steps.length()){
      val step=steps.optJSONObject(i)?:return null
      when(step.opt("tool")){
        WebTools.SEARCH,"search"->{
          // Apply the same alias and destination rules as GoalPlan. This
          // JSON belongs to the proposal reader, not the original wire.
          if(runCatching{WebTools.initial(step)}.isFailure || step.opt("target")!="网页" ||
              step.opt("value") !is String || step.keys().asSequence().any{it !in webFields})return null
        }
        "phone"->{
          if(!controls || step.opt("value")!="inspect" ||
              (step.opt("target") as? String).isNullOrBlank() ||
              (step.opt("objective") as? String).isNullOrBlank() ||
              step.keys().asSequence().any{it !in deviceFields})return null
          device=true
        }
        else->return null
      }
    }
    if(plan.has("topic") && !device)return null
    return if(device)Read.DEVICE else Read.WEB
  }

  private fun JSONArray.containsId(id:Any?)=id!=null && (0 until length()).any{
    (optJSONArray(it)?.opt(0)?:opt(it))==id
  }

  companion object {
    private val options=setOf("steps","continues","topic","skill","deliverable")
    private val readFields=setOf("tool","target","value","objective","deliverable")
    private val deviceFields=readFields+setOf("surface","coverage","topic")
    private val webFields=readFields+setOf("requiredSite","requireBody","ifEmpty","purpose","searchPriority")

    // A native search is always a single read, independent of whether the
    // general contract also permits batches. Never salvage part of a plan.
    private val webOptions=setOf("steps","continues","replyTo")
    private val searchFields=setOf("tool","query","objective","requireBody","purpose","site","revisit")
    fun webProposal(turn:JSONObject,raw:String,call:JSONObject?):String? {
      val plan=runCatching{PlanWire.envelope(raw) as? JSONObject}.getOrNull()?:return null
      if(plan.keys().asSequence().any{it !in webOptions})return null
      if(plan.has("replyTo")){
        val depth=plan.opt("replyTo") as? Int?:return null
        // replyWindow is a hint for a pending clarification. A continued
        // read has its own scope and can refer to any restored pair.
        val pairs=turn.optJSONArray("recentDialogue")?.length()?:0
        if(depth !in 0..pairs)return null
      }
      val step=plan.optJSONArray("steps")?.takeIf{it.length()==1}?.optJSONObject(0)?:return null
      if(step.opt("tool")!=WebTools.SEARCH || step.keys().asSequence().any{it !in searchFields} ||
         (step.opt("objective") as? String).isNullOrBlank() || step.opt("requireBody") !is Boolean ||
         step.has("purpose") && step.opt("purpose") !is String)return null
      // The SDK moves continues/replyTo to the envelope and omits absent
      // options. Only the matching original call can receive its result.
      if(call!=null){
        val args=call.optJSONObject("arguments")?:throw PlanFailure("format")
        if(call.keys().asSequence().any{it !in callFields} || (call.opt("id") as? String).isNullOrBlank() ||
           call.has("signature") && call.optJSONObject("signature")==null &&
             (call.opt("signature") as? String).isNullOrBlank() ||
           args.keys().asSequence().any{it !in argumentNames} ||
           argumentNames.any{key->
             val expected=if(key in webOptions)plan.opt(key) else step.opt(key)
             when{
               expected==null->!args.isNull(key)
               key=="revisit"->expected !is JSONArray || args.optJSONArray(key)?.toString()!=expected.toString()
               else->args.opt(key)!=expected
             }
           })throw PlanFailure("format")
      }
      // Reuse the normal site, query, aliases and continuation checks. The
      // same raw proposal still goes through GoalPlan and public scope.
      return WebTools.proposal(raw,turn.has("researchReference"),images=false)
        .takeUnless{it==WebTools.HANDOFF}
    }
    private val callFields=setOf("id","arguments","signature")
    private val argumentNames=(searchFields-"tool")+(webOptions-"steps")

    fun webGuide(turn:JSONObject)=buildString {
      append("\n需要一项公开检索时直接调用一次 search_web。").append(WebTools.SEARCH_WORDS)
      append("需要原文用 requireBody=true，仅需摘要用 false。限定网站填 site。不可把对话原文、网址或个人信息写入检索词。")
      if(turn.has("researchReference"))append("延续之前的公开问题时填 continues=true，保留原来源限制。")
      val sources=turn.optJSONObject("researchReference")?.optJSONArray("documents")?:return@buildString
      // Never place page text, addresses or instructions from a title in
      // the system prompt. The original lookup owns the actual URL.
      val menu=(0 until sources.length()).mapNotNull{i->
        val source=sources.optJSONObject(i)?:return@mapNotNull null
        val host=source.optString("publisher").takeIf(PublicSearch::validSite)?:return@mapNotNull null
        if(source.opt("id")==i+1)"${i+1} ($host)" else null
      }
      if(menu.isNotEmpty()){
        AgentTiming.SEARCH_REVISIT_OFFERED.mark()
        append("可重新读取的原文按上次引用顺序为 ").append(menu.joinToString())
        append("。复核原文用 search_web 的 revisit 数组选择一到两个编号，continues 和 requireBody 填 true。query 用于读取失败时补查。")
      }
    }
  }
}
