package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** A proposed evidence requirement cannot select or grant a capability.
 * Only already planned, locally eligible public reads can enter this pass. */
internal object PublicScope {
  const val RULE="""
应用内查阅的结构 {"tool":"phone","target":"用户点名的应用原名","value":"inspect","objective":"本步主题、限制与核验标准"}。仅 phone 的应用内公开查阅另加 coverage，查特定公告、原帖、事实或单个例子用 "single"，综合独立反馈、群体观点或趋势用 "survey"。按最终问题判断。关键词不放 lookup。其他操作和精确条目 lookup 省略 coverage。"""
  const val REVIEW="""只判断已安排的公开查阅需要什么依据。goal 是用户的完整问题，reads 为待判断的步骤。${RULE} 返回 {"coverage":["survey","single"]}，按 reads 顺序每项一个值。不要回答问题或提出任何操作。"""
  fun resolve(plan:GoalPlan,goal:String,eligible:(String)->Boolean,decide:(String)->String):GoalPlan{
    if(plan.subject?.playback==true)return plan
    val pending=plan.steps.withIndex().filter{(_,step)->
      step.tool=="phone" && step.value=="inspect" && step.lookup==null && step.coverage.isBlank() &&
        step.objective.isNotBlank() && eligible(step.target)
    }
    if(pending.isEmpty() || pending.size>5 || RecentDialogue.safeQuestion(goal)==null)return plan
    val input=JSONObject().put("goal",goal).put("reads",JSONArray(pending.map{it.value.objective}))
    val reply=decide(input.toString())
    val obj=runCatching{PlanWire.envelope(reply) as? JSONObject}.getOrNull()?:return plan
    val modes=obj.optJSONArray("coverage")?:return plan
    if(obj.length()!=1 || modes.length()!=pending.size)return plan
    val steps=plan.steps.toMutableList()
    pending.forEachIndexed{i,(at,step)->
      val mode=modes.optString(i).takeIf{it=="single" || it=="survey"}?:return plan
      steps[at]=step.copy(coverage=mode)
    }
    return plan.copy(steps=steps)
  }
}
