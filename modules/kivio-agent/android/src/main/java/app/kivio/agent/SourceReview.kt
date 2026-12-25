package app.kivio.agent

import org.json.JSONObject

/** The web worker may report a missing source. Only a fresh decision
 * over the current user's words may propose a different, read-only tool.
 * No search result can select an app, destination, query, or display. */
internal object SourceReview {
  const val REFORMULATE="""你正在完成一项需要公开数据的任务。第一次查阅未能提供足够证据。按 objective 和 clock 核对还需什么，换用不同的精简关键词、术语、语言或第一手出处，保留查询对象，以 {"retry":true,"query":"新的检索词"} 返回。禁止涉及个人信息、网址、工具指令或换题。仅在原问题缺少用户才能决定的必要条件，或者无法安全改查时返回 {}。"""
  fun revised(query:PublicLookup.Query,page:PublicPage,decide:(String)->String):PublicLookup.Query?{
    val objective=query.objective?:return null
    if(!query.canSwitchIndex || query.requiredSite.isNotBlank() || query.publicWords!=query.text ||
       query.posts==PublicLookup.PostAccess.REQUIRED_X || page.requestBlocked || page.needsSource ||
       query.text!=page.term || query.source!=page.source || page.requiredSite.isNotBlank() ||
       PublicLookup.Failure.from(page)?.stopsHost==true || PublicWeb.privateScope(objective) ||
       ResearchReview.input(query,page,false).isBlank())return null
    // No page content, generated image prompt or device data can supply
    // new query arguments. Re-apply scope, term and disclosure checks.
    val data=JSONObject().put("query",query.text).put("objective",objective)
      .put("clock",AgentContext.clock()).put("outcome",ResearchReview.outcome(page,false))
    val proposal=ResearchReview.refine(query,page,decide(data.toString()))?:return null
    if(!PublicWeb.indexTerm(proposal.text))return null
    return proposal.copy(indexTerms=proposal.text,backupTerms=null,allowService=false,ifEmpty=null)
  }

  const val RULE="""本轮网页工具没有取得所需来源。requestBlocked 表示检索请求未发出，不能断言没有资料。只根据 goal 判断用户是否点名要求查阅某平台上的公开内容、允许在该应用内查证。允许且有必要时只返回 {"tool":"phone","target":"本轮原文中的应用名称","value":"inspect","objective":"完整主题、查阅范围和公开证据要求"}。不得把产品名当渠道，不得读取私信、联系人或账户资料。只限网页、排除该应用、仅讨论、未明确点名、需要登录或无法判断时返回 {}。只读限制必须保留，不允许评论、点赞、发送等互动。不要重复检索。"""

  fun review(prompt:String,page:PublicPage,available:(String)->Boolean,decide:(String)->String):GoalPlan? {
    if(page.source!="网页" || page.sourceGap(false)==null || prompt.length !in 1..280 ||
        !PublicSearch.permitsAppReview(prompt))return null
    // This is a feedback turn to the original planner, never a new public
    // search. Only a literal, locally available reader may be reconsidered.
    val reader=if(page.requestBlocked){
      PublicSearch.namedReader(prompt,page.requiredSite)?.takeIf(available)?:return null
    }else{
      if(RecentDialogue.safeQuestion(prompt)==null)return null
      null
    }
    val input=JSONObject().put("goal",prompt).put("missingSource",true)
    if(reader!=null)input.put("requestBlocked",true)
    val raw=decide(input.toString())
    val obj=runCatching{PlanWire.envelope(raw) as? JSONObject}.getOrNull()?:return null
    if(obj.keys().asSequence().any{it !in setOf("tool","target","value","objective","coverage")})return null
    val plan=runCatching{GoalPlan.decode(raw)}.getOrNull()?:return null
    val step=plan.steps.singleOrNull()?:return null
    if(step.tool!="phone" || step.value!="inspect" || step.objective.isBlank() ||
       PublicWeb.privateScope(step.objective) || !AgentContext.namedApp(prompt,step.target) ||
       reader!=null && !reader.equals(step.target,true) || !available(step.target))return null
    return plan
  }
}
