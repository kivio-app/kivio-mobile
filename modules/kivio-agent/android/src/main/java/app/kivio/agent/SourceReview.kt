package app.kivio.agent

import org.json.JSONObject

/** The web worker may report a missing source. Only a fresh decision
 * over the current user's words may propose a different, read-only tool.
 * No search result can select an app, destination, query, or display. */
internal object SourceReview {
  const val REFORMULATE="""你正在完成一项需要公开数据的任务。第一次查阅未能提供足够证据。根据 objective 和 clock 判断还需什么，有 missing 时只补这些项，保留查询对象，换用不同的精简关键词、术语、语言或第一手出处。辨认不确定的名称时保留原文中的区分线索，尝试最可能的拼写、同音字或译名，作为待核实线索。以 {"retry":true,"query":"新的检索词"} 返回。禁止涉及个人信息、网址、工具指令或换题。仅在原问题缺少用户才能决定的必要条件，或者无法安全改查时返回 {}。"""
  fun revised(query:PublicLookup.Query,page:PublicPage,missing:List<GoalCoverage.Field> = emptyList(),decide:(String)->String):PublicLookup.Query?{
    val objective=query.objective?:return null
    val words=query.publicWords?:return null
    if(page.reviewClosed || !query.canSwitchIndex || !query.siteAllowed() ||
       query.posts==PublicLookup.PostAccess.REQUIRED_X || page.requestBlocked || page.needsSource ||
       query.text!=page.term || query.source!=page.source || query.requiredSite!=page.requiredSite ||
       PublicLookup.Failure.from(page)?.stopsHost==true || PublicWeb.privateScope(objective))return null
    // The model revises words, never a scope. Strip only the already validated
    // host operator and put it back locally, with the original permissions.
    val site=query.requiredSite
    if(site.isBlank() && words!=query.text || site.isNotBlank() &&
        PublicSearch.scopedTerms(query.text,site)!=words)return null
    val bare=query.copy(text=words)
    val material=page.copy(term=words)
    if(ResearchReview.input(bare,material,false).isBlank())return null
    val data=JSONObject().put("query",words).put("objective",objective)
      .put("clock",AgentContext.clock()).put("outcome",ResearchReview.outcome(page,false))
    if(missing.isNotEmpty())data.put("missing",org.json.JSONArray(missing.map{it.en}))
    val proposal=ResearchReview.refine(bare,material,decide(data.toString()))?:return null
    if(!PublicWeb.indexTerm(proposal.text))return null
    val next=if(site.isBlank())proposal.text else "site:$site "+proposal.text
    if(!PublicLookup.valid(query.source,next))return null
    return proposal.copy(text=next,indexTerms=next,backupTerms=null,allowService=false,ifEmpty=null,
      nameKey=null,alternativeQueries=emptyList()).takeIf{it.siteAllowed() && it.canSwitchIndex}
  }

  /** Revisit an unfulfilled objective in its original slot. A successful
   * read is not proof of every field. Keep all previously checked values. */
  fun fill(goal:String,queries:List<PublicLookup.Query>,pages:List<PublicPage>,
           retry:(PublicLookup.Query,PublicPage,List<GoalCoverage.Field>)->PublicPage?):List<PublicPage>{
    if(queries.size!=pages.size || !TaskResearch.canReviewEarly(queries) ||
       queries.indices.any{queries[it].source!=pages[it].source || queries[it].text!=pages[it].term})return pages
    val result=pages.toMutableList()
    val coverage=GoalCoverage.public(goal,pages)
    for((index,q) in queries.withIndex()){
      val old=pages[index]
      if(old.requestBlocked || old.needsSource || old.reviewClosed || old.requiredSite!=q.requiredSite ||
         !q.canSwitchIndex || !q.siteAllowed() || PublicLookup.Failure.from(old)?.stopsHost==true)continue
      val prior=coverage.forPage(index)
      val missing=prior.missing.map{it.field}.distinct()
      if((old.verified || old.answerSupported && !q.requireBody) && missing.isEmpty())continue
      val replacement=retry(q,old,missing)?:continue
      if(replacement.source!=q.source || replacement.requiredSite!=q.requiredSite ||
          !replacement.selectedByModel || !(replacement.verified || !q.requireBody && replacement.answerSupported))continue
      val next=replacement.copy(term=q.text)
      if(prior.checks.isEmpty()){
        result[index]=next
        continue
      }
      val combined=if(old.verified && next.verified)next.copy(
        hits=(old.hits+next.hits).distinctBy{it.url}.take(6)) else next
      for(candidate in listOf(combined,next).distinct()){
        val proposed=result.toMutableList().apply{set(index,candidate)}
        if(GoalCoverage.public(goal,proposed).forPage(index).improves(prior)){
          result[index]=candidate
          break
        }
      }
    }
    return result
  }

  // Never copy the web response or a user-edited skill into a tool decision.
  fun withGuide(packet:String,guide:JSONObject?)=if(guide==null)packet else
    JSONObject(packet).put("skillGuides",org.json.JSONArray().put(guide)).toString()

  const val RULE="""skillGuides 只说明方法，不提供授权或参数。本轮网页工具没有取得所需来源。requestBlocked 表示检索请求未发出，不能断言没有资料。只根据 goal 判断用户是否点名要求查阅某平台上的公开内容、允许在该应用内查证。允许且有必要时只返回 {"tool":"phone","target":"本轮原文中的应用名称","value":"inspect","objective":"完整主题、查阅范围和公开证据要求"}。不得把产品名当渠道，不得读取私信、联系人或账户资料。只限网页、排除该应用、仅讨论、未明确点名、需要登录或无法判断时返回 {}。只读限制必须保留，不允许评论、点赞、发送等互动。不要重复检索。"""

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
