package app.kivio.agent

import app.kivio.agent.RouteNotes.Way
import org.json.JSONArray
import org.json.JSONObject

/** Structured destinations and their visible evidence are shared. Foreground
 * routing and consent remain separate from the isolated display. */
internal data class OnScreenGoal(
  val app:TargetApp, val destination:String, val title:String, val calculation:CalculatorGoal?=null, val objective:String="",val lookup:LookupTarget?=null,
  val coverage:String=""
){
  val inspect get()=destination=="inspect"
  val caption get()=if(destination=="open")app.title else app.title+" · "+title
  // Translated display names must never change the navigation keys or the
  // words used to verify that the requested page is actually on screen.
  fun caption(english:Boolean):String {
    if(!english || destination=="open")return caption
    val label=when(destination){
      "up"->"Scroll up"
      "down"->"Scroll down"
      "inspect"->"Read screen"
      "worldclock"->"World clock"
      "calculate"->title
      else->destination.replaceFirstChar{it.uppercaseChar()}
    }
    return app.title+" · "+label
  }
  // Only pre-bound, named destinations can be independent of a previous
  // step. Reading a window or scrolling it needs the intended prior state.
  fun independentOf(previous:TargetApp)=app.packageId!=previous.packageId &&
    (destination=="open" || pages.values.any{destination in it})
  private fun navigation(page:ObservedPage)=page.nodes.filter { node->
    node.kind=="tap" && NavigationGoal.names(title).any(node::matches) &&
      (destination !in documents || node.fileZone=="roots" || node.fileZone=="filter")
  }
  private fun arrived(page:ObservedPage):Boolean {
    if(destination !in documents)return page.contains(title)
    val items=navigation(page)
    return items.any{it.selected} || items.isEmpty() &&
      NavigationGoal.names(title).any{name->page.headings.any{it.equals(name,true)}}
  }

  fun verified(page:ObservedPage,submitted:Boolean,scrolled:Boolean):String? {
    if(page.app!=app.packageId || page.blocked)return null
    if(calculation!=null)return if(calculation.verified(page,submitted))calculation.summary else null
    if(destination=="open")return "已打开 "+app.title
    if(destination=="up"||destination=="down")return if(scrolled)"已"+title else null
    if(destination=="stopwatch"){
      val facts=PageFacts.state(page)
      if(facts.isNotEmpty())return facts.joinToString("，")
    }
    if(!arrived(page))return null
    return "已打开"+title
  }

  fun next(page:ObservedPage,submitted:Boolean,drawer:Boolean):Decision? {
    if(page.app!=app.packageId || page.blocked || submitted)return null
    if(calculation!=null)return calculation.next(page)
    if(destination=="open")return null
    if(destination=="up" || destination=="down"){
      val node=page.nodes.singleOrNull{it.kind==destination}?:return null
      return Decision("scroll",node.id)
    }
    if(arrived(page))return null
    return options(page).firstOrNull{!drawer || it.way!=Way.DRAWER}?.decision
  }

  data class Option(val way:Way,val decision:Decision)
  // Enumerate only currently available, exact alternatives for this same
  // destination. The drawer can cover the underlying content-type filters.
  fun options(page:ObservedPage):List<Option> {
    if(page.app!=app.packageId || page.blocked || arrived(page) ||
      calculation!=null || destination in scroll || destination=="open" || inspect)return emptyList()
    val candidates=navigation(page)
    if(destination !in documents){
      if(page.selectedTabs.size>1)return emptyList()
      val tab=candidates.singleOrNull()?.takeIf{!it.selected && (!it.inCollection || it.clockTab) &&
        NavigationGoal.safe(it.label+" "+it.key)}?:return emptyList()
      return listOf(Option(Way.TAB,Decision("tap",tab.id,reason="page")))
    }
    if(page.hasEditor || page.hasDraft || page.nodes.any{it.kind=="search"})return emptyList()
    val roots=page.nodes.any{it.fileZone=="roots"}
    return buildList {
      fun offer(control:Control?,way:Way){
        if(control==null || !VisibleNavigation.permits(page,control,""))return
        add(Option(way,Decision("tap",control.id,reason=if(way==Way.DRAWER)"drawer" else "page")))
      }
      if(roots){
        offer(candidates.singleOrNull{it.fileZone=="roots"},Way.ROOT)
      }else if(candidates.size<=1){
        offer(candidates.singleOrNull{it.fileZone=="filter"},Way.FILTER)
        offer(page.nodes.singleOrNull{it.kind=="tap" && it.fileZone=="drawer" &&
          NavigationGoal.names("菜单").any(it::matches)},Way.DRAWER)
      }
    }
  }

  fun selectedBy(page:ObservedPage,way:Way):Boolean {
    val controls=navigation(page)
    if(controls.isEmpty())return arrived(page)
    val selected=controls.singleOrNull{it.selected}?:return false
    return when(way){
      Way.FILTER->selected.fileZone=="filter"
      Way.DRAWER,Way.ROOT->selected.fileZone=="roots"
      Way.TAB,Way.SHOW->destination !in documents && (!selected.inCollection || selected.clockTab)
    }
  }

  companion object {
    private val documents=DevicePages.documents
    private val pages=DevicePages.titles
    private val scroll=mapOf("up" to "上翻一屏","down" to "下翻一屏")

    // Only bind a page ID already chosen by the planner for this exact
    // capability. Never infer a destination from a prompt, title or a file.
    fun isolatedPage(step:GoalStep,app:TargetApp):OnScreenGoal? {
      if(step.tool!="phone" || step.surface=="visible")return null
      val capability=step.target.lowercase()
      val id=step.value.lowercase()
      val title=pages[capability]?.get(id)?:return null
      if(!TaskRouter.knownHandler(capability,app))return null
      return OnScreenGoal(app,id,title)
    }

    // Resolve the entire plan before the first launch. An unsupported tail
    // must not leave the user in an unrelated app after a partial execution.
    fun resolve(plan:GoalPlan,apps:List<TargetApp>,prompt:String,allowReader:Boolean=false):List<OnScreenGoal>? {
      // Independent public reads belong to the host. Keep the relative order
      // of all app reads and reject a mixed plan containing any other action.
      val steps=plan.steps.filterNot{it.tool=="search" && it.surface.isEmpty()}
      if(!TaskRouter.accepts(prompt) || steps.isEmpty() ||
          steps.any{it.surface=="background" || it.tool !in GoalPlan.phoneTools})return null
      if(steps.size!=plan.steps.size && steps.any{it.tool!="phone" || it.value!="inspect" || it.lookup!=null})return null
      return steps.mapIndexed { i,step->
        val app=TaskRouter.bind(if(step.tool=="calculate")"calculator" else step.target,apps,prompt)?:return null
        when(step.tool){
          "calculate"->{
            val calc=CalculatorGoal.formula(step.value)?:return null
            if(app.packageId !in CalculatorGoal.packages)return null
            OnScreenGoal(app,"calculate",calc.formula,calc)
          }
          "open"->{
            if(i!=steps.lastIndex)return null
            OnScreenGoal(app,"open",app.title)
          }
          "phone"->{
            val id=step.value.lowercase()
            if(id=="inspect"){
              if(!allowReader || step.objective.isBlank() || step.lookup?.grounded(prompt)==false)return null
              return@mapIndexed OnScreenGoal(app,id,"查阅",objective=step.objective,lookup=step.lookup,coverage=step.coverage)
            }
            val title=if(id in scroll && step.surface=="visible")scroll[id] else pages[step.target]?.get(id)
            OnScreenGoal(app,id,title?:return null)
          }
          else->return null
        }
      }
    }
  }
}

/** Both displays can show progress, but only PhoneHost joins the results.
 * End the display lease immediately, including on a failed app launch.
 * This object is confined to the main looper. */
internal class DeviceResearch(initial:TaskSources) {
  var sources=initial
    private set
  private var child=initial.research
  val parallel=child!=null
  val interrupted get()=child?.cancelled==true
  fun postHint(packageId:String)=child?.postHint(packageId)
  fun postQuery(packageId:String)=child?.postQuery(packageId)
  fun requestPostFallback(packageId:String)=child?.requestPostFallback(packageId)==true
  private var refresh:(()->Unit)?=null

  fun observe(update:()->Unit) {
    val run=child?:return
    refresh=update
    run.observe(::accept)
  }

  private fun accept(value:TaskSources) {
    if(child==null)return
    sources=value
    val update=refresh
    refresh=null
    update?.invoke()
  }

  // A delayed callback must retain neither a Service nor its UI. An already
  // completed branch is also returned, so the host can join it exactly once.
  fun detach(cancel:Boolean=false):TaskResearch? {
    val run=child?:return null
    child=null
    refresh=null
    if(cancel)run.cancel()
    sources=run.current
    return run
  }

  companion object {
    // A launch may fail before TaskRouter can bind a TargetApp. Keep each
    // intended app read pending, even if all public results were verified.
    fun pendingSteps(steps:List<GoalStep>)=JSONArray(steps.filter{
      it.tool=="phone" && it.value=="inspect" && it.lookup==null
    }.map{
      JSONObject().put("app",it.target.take(80)).put("goal",it.objective.trim().take(320)).put("state","pending")
    })
  }
}

/** Only an optional numeric search hint can cross to the app planner.
 * Public results cannot satisfy an app read, even when a later read stops. */
internal class VisibleResults(private val goals:List<OnScreenGoal>,initial:TaskSources=TaskSources.NONE) {
  val research=DeviceResearch(initial)
  private val sources get()=research.sources
  private val results=mutableListOf<OnScreenStage.Outcome.Done>()
  val size get()=results.size
  val deviceComplete get()=results.size==goals.size && results.all{it.verified}
  val complete get()=deviceComplete && sources.verified
  val progress get()=if(sources.size>0)
    "${results.count{it.verified}+sources.count}/${goals.size+sources.size}"
  else if(goals.size==1)"" else "${size+1}/${goals.size}"

  fun add(text:String,verified:Boolean=true){results.add(OnScreenStage.Outcome.Done(text,verified))}

  fun deviceText(reason:String?)=(results.map{it.text}+listOfNotNull(reason)).joinToString("\n")
  fun report(reason:String?,english:Boolean)=sources.report(deviceText(reason),english)

  fun deviceSteps()=JSONArray(goals.mapIndexed{i,goal->
    JSONObject().put("app",goal.app.title.take(80)).put("goal",goal.objective.trim().take(320))
      .put("state",if(results.getOrNull(i)?.verified==true)"done" else "pending")
  })
  fun steps(english:Boolean):JSONArray?=if(sources==TaskSources.NONE)null else sources.steps(deviceSteps(),english)
}
