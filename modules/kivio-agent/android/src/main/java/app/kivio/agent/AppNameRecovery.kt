package app.kivio.agent

import org.json.JSONObject

/** Resolve literal application names before asking for keyboard input.
 * Only a local identity check may change a read target. Model suggestions
 * can populate a picker but never choose a different app or change the task. */
internal class AppNameRecovery {
  private var alternatives=emptyList<String>()
  private var recovered:GoalPlan?=null
  private var labels=emptyList<String>()

  fun bind(prompt:String,plan:GoalPlan):String{
    if(plan!==recovered || labels.isEmpty())return prompt
    return prompt+" "+labels.joinToString("、")
  }

  fun resolve(prompt:String,plan:GoalPlan,alreadyBound:(String)->Boolean,confirmed:(String)->String?,
              candidates:(List<String>)->Map<String,List<String>>,suggest:(String)->List<String>):GoalPlan{
    if(plan.tail!=null || plan.continues || plan.steps.isEmpty() || plan.steps.any{
        it.tool!="phone" || it.value!="inspect" || it.lookup!=null || it.objective.isBlank()
      })return plan
    // Restore a user-supplied qualifier before asking whether the shorter
    // label already resolves. A matching suffix alone proves no identity.
    val named=plan.steps.map{step->
      val full=AgentContext.qualifiedApps(prompt,step.target).singleOrNull()
      if(full==null)step else step.copy(target=full)
    }
    if(named.distinct().size!=named.size ||
       named.map{it.target.lowercase()}.distinct().size!=plan.steps.map{it.target.lowercase()}.distinct().size)return plan
    val requested=if(named==plan.steps)plan else plan.copy(steps=named)
    val missing=named.map{it.target}.distinct().filterNot(alreadyBound)
    if(missing.isEmpty() || missing.size>5 || missing.any{
        !AgentContext.namedApp(prompt,it) || !MessageChannel.validLabel(it) || !LookupTarget.accepts(it) ||
          MessageChannel.from(it)!=null
      })return requested
    val local=missing.associateWith(confirmed)
    val first=missing.firstOrNull{local[it]==null}
    if(first!=null){
      // One small spelling request at most. No app inventory is sent.
      val choices=candidates(listOf(first))[first].orEmpty()
      alternatives=choices.ifEmpty{suggest(first)}.filter{MessageChannel.validLabel(it) &&
        MessageChannel.from(it)==null}.distinctBy{it.lowercase()}.take(5)
    }
    val steps=named.map{step->local[step.target]?.let{step.copy(target=it)}?:step}
    if(steps==named)return requested
    if(steps.map{it.target.lowercase()}.distinct().size!=plan.steps.map{it.target.lowercase()}.distinct().size ||
       steps.distinct().size!=steps.size){alternatives=emptyList();return plan}
    labels=local.values.filterNotNull().distinct()
    return plan.copy(steps=steps).also{recovered=it}
  }

  fun question(gap:TaskHelp,english:Boolean):TaskHelp{
    if(alternatives.isEmpty())return gap
    val items=(gap.choices.map{it.name}+alternatives).distinctBy{it.lowercase()}.take(5)
    return TaskHelp.appChoice(if(english)"Which app should I use?" else "用哪个应用继续？",items,english)
  }

  companion object {
    const val RULE="""手机上没有精确匹配这个应用名。仅推断同一应用在桌面上可能采用的本地化名称、原名、常用拼写。不要替换品牌、推荐其他应用或改变任务。只返回 {"tool":"find_apps","apps":["名称"]}，最多五个，不确定返回空数组。"""
    fun request(name:String,locale:String)=JSONObject().put("name",name).put("locale",locale).toString()
  }
}
