package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Temporary, task-local receipts. An app being on the display proves only that it
 * opened. A model's summary cannot itself prove a separate operation in that app. */
internal class TaskEvidence(private val elapsed:()->Long={System.nanoTime()/1_000_000L}) {
  data class Item(val app:TargetApp, val objective:String, val opening:Boolean=false, val calculation:CalculatorGoal?=null,
                  val destination:OnScreenGoal?=null,val lookup:LookupTarget?=null,val coverage:String="",
                  val request:String=objective,val scope:String?=null){
    private val reading=!opening && calculation==null && destination==null && lookup==null
    val survey=reading && coverage=="survey" && PublicQuery.supports(app.packageId,objective) &&
      !PublicWeb.privateScope(objective)
    val postBody=reading && (survey || PostEvidence.requested(app,objective))
    val ordinary=reading && !postBody
    val postVersion=postBody && ReleaseEvidence.needsVersion(objective)
    fun brief():String{
      val text=ScreenPrivacy.scrub(objective.trim())
      if(text.length<=320)return text
      return text.take(127).dropLastWhile{it.isHighSurrogate()}+"…"+text.takeLast(192).dropWhile{it.isLowSurrogate()}
    }
  }
  data class Claim @JvmOverloads constructor(val step:Int,val quote:String,val page:Int?=null,val posted:String="",
      val observation:PageFacts.Observation?=null,val author:String="",val retained:Boolean=false,
      val switches:List<SwitchReading> = emptyList(),val needsText:Boolean=false)
  data class Review(val missing:List<Int>, val pending:TargetApp?, val retry:Boolean)
  private var items=emptyList<Item>()
  private var readTarget:SearchSubject?=null
  private var readings=ReadReceipts(items)
  // Structured switches have their own verifier, and do not compete for
  // ordinary rows such as a current value and its accompanying range.
  private fun competing(i:Int)=readings.scoped(i) && i !in switchNames &&
    items.indices.any{it!=i && items[it].ordinary && items[it].app==items[i].app && it !in switchNames}
  private val checked=mutableSetOf<Int>()
  private val cited=mutableSetOf<Pair<TargetApp,String>>()
  private data class PostQuote(val text:String,val unambiguous:Boolean,val keys:List<String> = listOf(text))
  private val postQuotes=mutableMapOf<Int,PostQuote>()
  private var publicSession:PublicReadSession?=null
  // Exact native bodies outlive the rolling page previews, only in this task.
  private val savedPosts=ArrayDeque<Claim>()
  private val recheckedDates=mutableSetOf<Int>()
  private val surveys=mutableMapOf<Int,PostSurvey>()
  val surveyPending get()=remaining.any{items[it].survey}
  fun surveyReport(english:Boolean):String?=if(!surveyPending)null else if(english)
    "There are too few verified independent sources to draw a conclusion."
    else "目前能核实的独立来源不足，还不能下结论。"
  private val entered=mutableSetOf<TargetApp>()
  private data class Receipt(val source:TaskMemory.Source, val facts:Set<String>, val records:List<String>,
                             val posts:Map<Int,Map<String,PostEvidence.Source>>,val postRecords:List<String>){
    fun evidence(i:Int,postBody:Boolean)=if(postBody)posts[i].orEmpty().keys else facts
  }
  private val seen=mutableMapOf<TargetApp,ArrayDeque<Receipt>>()
  // One live clarification, never a persisted memory. Neither the model's
  // question nor the user's answer is a source of verified page text.
  private data class ReadPage(val source:TaskMemory.Source,val records:List<String>,val at:Long,val goal:Item)
  private data class Question(val goal:Item,val text:String,val at:Long,val pages:List<ReadPage>,val reply:String="")
  private var lastRead:ReadPage?=null
  private var question:Question?=null
  private var previous=emptyList<Int>()
  private var attempts=0
  val size get()=items.size
  val count get()=checked.size
  val remaining get()=items.indices.filter{it !in checked}
  // Intermediate pages may satisfy a visit, never an answer. Two reads
  // must see the same detail within the live request before we advance.
  fun advanceVisit(binding:SearchSubject,before:ObservedPage,now:ObservedPage):SearchSubject? {
    val item=items.singleOrNull()?:return null
    if(binding!==readTarget || !binding.intermediate || item.app !in entered || checked.isNotEmpty() ||
       !binding.matches(item.app.packageId,item.request,binding.name) ||
       !binding.onDetail(before) || !binding.onDetail(now) || before.window!=now.window ||
       before.viewport!=now.viewport || before.selectedTabs!=now.selectedTabs)return null
    return binding.advance()?.also{readTarget=it}
  }

  fun targetGap()=readTarget?.takeIf{remaining.isNotEmpty()}?.let{
    "本轮查找「${it.name}」，当前依据未能核对该对象。请找对应结果并引用，搜索框文字不能证明已找到。"
  }
  fun unverified(english:Boolean):String {
    if(remaining.isNotEmpty())readTarget?.let{
      return if(english)"Could not verify “${it.name}” in this app." else "未能在应用内核实「${it.name}」对应的结果。"
    }
    val steps=remaining.joinToString(if(english)", " else "、"){(it+1).toString()}
    return when{
      steps.isEmpty()->if(english)"The task could not be verified." else "尚未核实任务结果。"
      english->"Verified $count of $size. Still unverified · $steps"
      else->"已核实 $count/$size 项，第 "+steps+" 项仍缺少可核对的依据。"
    }
  }
  // UI, assistant and saved receipt all use this evidence. An app opening is
  // not evidence that we read a requested message or verified a calculation.
  fun checklist(current:TargetApp?=null):JSONArray {
    val active=items.indices.firstOrNull{it !in checked && items[it].app==current}
    return JSONArray().apply{
      items.forEachIndexed{i,g->
        put(JSONObject().put("app",g.app.title.take(80))
          .put("goal",g.brief())
          .put("state",when(i){in checked->"done";active->"active";else->"pending"}))
      }
    }
  }
  /**
   * Presentation only. The immutable model checklist above still drives
   * completion. Split the calculator's known phases where we have receipts.
   * Never advance other goals based on the number of gestures or a timer.
   */
  fun displaySteps(current: TargetApp?, keypad: CalculatorProgress?, english: Boolean, visible: Boolean = false): JSONArray {
    val active = items.indices.firstOrNull { it !in checked && items[it].app == current }
    val result = JSONArray()
    fun t(zh: String, en: String) = if (english) en else zh
    items.forEachIndexed { index, entry ->
      val name = entry.app.title.take(80)
      val done = index in checked
      var running = index == active
      fun add(title: String, passed: Boolean) {
        val state = when {
          passed -> "done"
          running -> "active"
          else -> "pending"
        }
        if (!passed) running = false
        result.put(JSONObject().put("app", name).put("goal", title.take(320)).put("state", state))
      }
      val math = entry.calculation?.takeUnless { index in deferred }
      val open = t("打开 $name", "Open $name")
      if (math != null) {
        val formula = math.formula.replace("×", " × ").replace("÷", " ÷ ")
        val enteredHere = index == active && (visible || entry.app in entered)
        // Consecutive calculations share one app session. Report the
        // launch once instead of implying the app was repeatedly reopened.
        if (items.getOrNull(index - 1)?.app != entry.app) add(open, done || enteredHere)
        add(t("输入 $formula", "Enter $formula"),
          done || enteredHere && keypad?.goal === math && keypad.submitted)
        val verified = calculations[index]
        add(if (verified != null) t("已核对 $verified", "Verified $verified")
            else t("核对结果", "Verify result"), done)
      } else {
          add(if (entry.opening) open else entry.brief().ifBlank { name }, done)
      }
    }
    return result
  }

  val milestones get()=items.mapIndexed {i,s->
    (if(i in checked)"✓  " else "○  ")+s.app.title+
      (if(s.objective.isBlank())"" else "  ·  "+s.objective)
  }

  private val calculations=mutableMapOf<Int,String>()
  var playback:MediaPlayback?=null
    private set

  // Only the current turn's single app inspection can acquire this local
  // action. An ordinary quotation must never satisfy a playback request.
  fun bindPlayback(app:TargetApp,subject:DeviceSubject?,profile:String):Boolean {
    val item=items.singleOrNull()?:return false
    if(playback!=null || entered.isNotEmpty() || item.app!=app || item.opening || item.calculation!=null ||
       item.destination!=null || item.lookup!=null || item.postBody || item.survey || subject?.playback!=true ||
       SearchSubject.bind(subject,profile,item.request,app)==null)return false
    playback=MediaPlayback(app,subject)
    return true
  }
  fun verifyPlayback(app:TargetApp,page:ObservedPage,at:Long):Boolean {
    if(app !in entered || pendingIndex(app)!=0 || playback?.confirmed(page,at)!=true)return false
    checked.add(0)
    return true
  }
  private val pages=mutableMapOf<Int,String>()
  // Keep the user's matched names across a transient redraw. Only a completed
  // read owns values. Neither names nor values enter the reusable page history.
  private val switchNames=mutableMapOf<Int,Set<String>>()
  private val questions=mutableMapOf<Int,SwitchReading.Question>()
  private val switchAnswers=mutableMapOf<Int,List<Pair<String,Boolean>>>()
  // A mixed task may need to render the other verified steps locally too.
  private val excerpts=mutableMapOf<Int,String>()
  val hasSwitchAnswer get()=switchAnswers.isNotEmpty()
  private val deferred=mutableSetOf<Int>()
  private fun pendingIndex(app:TargetApp)=remaining.firstOrNull{items[it].app==app}
  private fun ordinaryRead(app:TargetApp)=pendingIndex(app)?.let{items[it]}?.takeIf{
    app in entered && !it.opening && it.lookup==null && it.calculation==null && it.destination==null && !it.postBody
  }
  // Only the current read or a destination already handed back by its
  // native adapter. Never use a frame for an action or another step.
  private fun canObserve(app:TargetApp,index:Int):Boolean {
    val item=items[index]
    return app in entered && index==pendingIndex(app) && !item.opening && !item.postBody &&
      item.lookup==null && item.calculation==null && (item.destination==null || index in deferred)
  }
  private fun readable(page:ObservedPage)=!page.hasEditor && !page.hasDraft && !ScreenPrivacy.shouldHideImage(page) &&
    page.text.none(ScreenPrivacy.sensitiveCaption::containsMatchIn)
  private fun fresh(at:Long)=elapsed()-at in 0..120_000L
  private fun readPage(goal:Item,before:ObservedPage,now:ObservedPage,common:Set<String>):ReadPage?{
    if(!readable(before) || !readable(now))return null
    // Keep only complete, stable lines seen both before and after inference.
    // No controls, ids, drafts, pixels or model-generated facts survive.
    val lines=records(before).filter{it.length in 2..160 && normal(it) in common && it.any(Char::isLetterOrDigit)}
      .take(16).toMutableList()
    while(lines.sumOf{it.length+1}>800)lines.removeAt(lines.lastIndex)
    if(lines.isEmpty())return null
    // A stable heading can identify the place or collection. It is context,
    // never sufficient on its own to verify a reading beneath it.
    val titles=before.headings.intersect(now.headings).filter{it.length in 1..80 && normal(it) in common}.take(2)
    val source=TaskMemory.Source(goal.app,(titles+lines).distinct().joinToString("\n"))
    return ReadPage(source,lines,elapsed(),goal)
  }
  fun askRead(app:TargetApp,before:ObservedPage,now:ObservedPage,text:String):Boolean{
    val previous=answer(app,now)?.pages.orEmpty().filter{fresh(it.at)}
    question=null
    val goal=ordinaryRead(app)?:return false
    if(text.isBlank() || !readable(before) || !readable(now) || before.app!=app.packageId ||
        now.app!=before.app || now.window!=before.window || now.selectedTabs!=before.selectedTabs)return false
    val visible=readPage(goal,before,now,facts(before).intersect(facts(now)))
    val earlier=lastRead?.takeIf{it.goal===goal && fresh(it.at)}
    question=Question(goal,ScreenPrivacy.scrub(text).take(140),elapsed(),
      (listOfNotNull(visible,earlier)+previous).distinctBy{it.source}.take(2))
    return true
  }
  fun clearQuestion(){question=null;lastRead=null}
  fun awaitingReply(app:TargetApp)=question?.let{it.goal===ordinaryRead(app) && it.reply.isEmpty()}==true
  private fun answer(app:TargetApp,page:ObservedPage):Question?{
    val live=question?:return null
    if(!fresh(live.at)){question=null;return null}
    return live.takeIf{it.reply.isNotBlank() && it.goal===ordinaryRead(app) && page.app==app.packageId && readable(page)}
  }
  fun guidedPages(app:TargetApp,page:ObservedPage,prior:List<TaskMemory.Source>):List<TaskMemory.Source>{
    val reply=answer(app,page)?:return prior
    val current=PageFacts.text(page)
    val pages=reply.pages.filter{fresh(it.at) && it.source.text!=current}.map{it.source}
    return (prior+pages).asReversed().distinct().take(4).asReversed()
  }
  fun clarification(app:TargetApp,page:ObservedPage,prior:List<TaskMemory.Source>):JSONObject?{
    val reply=answer(app,page)?:return null
    val pages=JSONArray()
    for(item in reply.pages){
      val index=prior.indexOf(item.source)
      if(index>=0 && fresh(item.at))pages.put(JSONObject().put("page",index+1).put("observedSecondsAgo",(elapsed()-item.at)/1000))
    }
    return JSONObject().put("step",checkNotNull(pendingIndex(app))+1).put("question",reply.text)
      .put("reply",reply.reply).put("priorObservations",pages)
  }
  private fun guidedRecords(index:Int,source:TaskMemory.Source,app:TargetApp,page:ObservedPage):List<String>{
    val reply=answer(app,page)?:return emptyList()
    if(items.getOrNull(index)!==reply.goal)return emptyList()
    return reply.pages.firstOrNull{it.source==source && fresh(it.at)}?.records.orEmpty()
  }
  fun awaitingPost(app:TargetApp)=pendingIndex(app)?.let{items[it].postBody}==true
  fun publicRead(app:TargetApp,goal:String):PublicReadSession?{
    val index=pendingIndex(app)?:return null
    val item=items[index]
    if(app !in entered || !item.postBody || item.survey || item.postVersion || playback!=null ||
       readTarget!=null || ReleaseEvidence.needsVersion(goal) || !PostExcerpt.publicRequest(goal))return null
    return publicSession?.takeIf{it.step==index+1 && it.goal==goal && it.objective==item.objective}
      ?:PublicReadSession(index+1,goal,item.objective).also{publicSession=it}
  }
  fun inspecting(app:TargetApp)=app in entered && (awaitingPost(app) || ordinaryRead(app)!=null)
  private val bound=mutableMapOf<Int,LookupRun>()
  fun bindLookup(run:LookupRun,page:ObservedPage):Boolean{
    val step=pendingIndex(run.app)?:return false
    if(items[step].lookup!=run.target || !run.valid(page))return false
    bound[step]=run
    return true
  }
  // A scoped read needs the current user's constraints, but not the
  // targets of other requests or the transcript of a previous lookup.
  fun readGoal(app:TargetApp,original:String):String{
    val i=pendingIndex(app)?:return original
    val step=items[i]
    return if(items.size>1 && bound[i]?.verified==true && step.lookup!=null)
      step.objective.takeIf{it.isNotBlank()}?:original else original
  }
  fun lookup(app:TargetApp):LookupTarget?=pendingIndex(app)?.let{items[it].lookup}
  fun located(app:TargetApp,target:LookupTarget,text:String):Boolean{
    val index=pendingIndex(app)?:return false
    if(!target.locate || target!=items[index].lookup || app !in entered || text.isBlank())return false
    checked.add(index)
    pages[index]=text
    return true
  }
  fun calculation(app:TargetApp):CalculatorGoal? {
    val index=pendingIndex(app)?:return null
    return items[index].calculation?.takeUnless{index in deferred}
  }
  // Some OEM calculators expose only a custom canvas. Hand that goal back
  // to normal observation without counting a computed answer as UI evidence.
  fun deferCalculation(app:TargetApp){
    pendingIndex(app)?.let{deferred.add(it)}
  }
  fun verifyCalculation(app:TargetApp,page:ObservedPage,submitted:Boolean):Boolean{
    if(app !in entered || page.app!=app.packageId)return false
    val index=pendingIndex(app)?:return false
    val goal=calculation(app)?:return false
    if(!goal.verified(page,submitted))return false
    checked.add(index)
    calculations[index]=goal.summary
    return true
  }
  fun verifyOutgoing(app:TargetApp,draft:MessageRequest){
    pendingIndex(app)?.takeIf{app.packageId==draft.packageId && app in entered}?.let{checked.add(it)}
  }
  fun destination(app:TargetApp):OnScreenGoal? {
    val index=remaining.firstOrNull()?:return null
    return items[index].destination?.takeIf{index !in deferred && it.app==app && items[index].app==app}
  }
  fun deferPage(app:TargetApp){
    if(destination(app)!=null)deferred.add(remaining.first())
  }
  fun verifyDial(app:TargetApp,fields:Map<String,Set<String>>):Boolean {
    if(app !in entered || destination(app)?.destination!="stopwatch")return false
    val value=PageFacts.dialSnapshot(app.packageId,fields)?:return false
    val index=remaining.first()
    pages[index]=value
    checked.add(index)
    return true
  }
  fun verifyPage(app:TargetApp,page:ObservedPage):Boolean{
    if(app !in entered || page.blocked || page.app!=app.packageId)return false
    val goal=destination(app)?:return false
    val result=if(goal.destination=="stopwatch"){
      PageFacts.state(page).ifEmpty{return false}.joinToString("，")
    }else goal.verified(page,false,false)?:return false
    val index=remaining.first()
    pages[index]=result
    checked.add(index)
    return true
  }
  // A narrower read has no route back to a removed application. Keep the
  // receipt of a retained, completed read under its new step number. Never
  // restart a calculation, lookup, post survey or other specialized task.
  fun restrict(apps:List<TargetApp>):Boolean{
    val keep=items.indices.filter{items[it].app in apps}
    if(keep.isEmpty())return false
    if(keep.size==items.size)return true
    if(items.any{it.opening || it.calculation!=null || it.destination!=null || it.lookup!=null || it.postBody})return false
    fun <T> MutableMap<Int,T>.renumber(){
      val retained=keep.map{get(it)}
      clear()
      retained.forEachIndexed{i,value->if(value!=null)put(i,value)}
    }
    val done=keep.indices.filter{keep[it] in checked}
    checked.clear()
    checked.addAll(done)
    questions.renumber()
    switchAnswers.renumber()
    excerpts.renumber()
    switchNames.renumber()
    items=keep.map{items[it]}
    readings=readings.revised(items)
    entered.retainAll(apps.toSet())
    cited.removeAll{it.first !in apps}
    seen.clear()
    clearQuestion()
    previous=emptyList()
    attempts=0
    return true
  }

  fun guide(app:TargetApp,text:String,subject:String=text):Boolean {
    val i=pendingIndex(app) ?: return false
    val old=items[i]
    val goal=guidedPrompt(old.objective,text)
    if(subject.isNotBlank())questions[i]=questions.getValue(i).guided(subject)
    val revised=Item(app,goal,lookup=old.lookup,coverage=old.coverage,request=old.request,scope=old.scope)
    items=items.toMutableList().also{it[i]=revised}
    readings=readings.revised(items)
    question=question?.takeIf{it.goal===old && it.reply.isEmpty() && fresh(it.at) && revised===ordinaryRead(app)}
      ?.copy(goal=revised,reply=ScreenPrivacy.scrub(text.trim()).take(1200))
    lastRead=null
    calculations.remove(i)
    pages.remove(i)
    // Adding a second subject doesn't erase the first if it scrolls away.
    // Carry just the requested names, and wait for a new observation.
    switchNames.remove(i)?.let{oldNames->
      entered.remove(app)
      val required=questions.getValue(i).retained(oldNames)
      if(required.isNotEmpty())switchNames[i]=required
    }
    switchAnswers.remove(i)
    excerpts.remove(i)
    postQuotes.remove(i)
    savedPosts.removeAll{it.step==i+1}
    recheckedDates.remove(i)
    surveys.remove(i)
    deferred.remove(i)
    previous=emptyList()
    attempts=0
    // The revised objective needs observation of the current screen. Prior
    // receipts for completed objectives remain available.
    seen.remove(app)
    return true
  }
  fun nextApp()=remaining.firstOrNull()?.let{items[it].app}
  // Returning to a previously visited app may create a fresh launcher activity.
  // Give the planner a chance to cite that app's saved result before reopening it.
  fun needsLaunch(app:TargetApp):Boolean =
    app !in entered || calculation(app)!=null || destination(app)!=null || seen[app].orEmpty().none{it.records.isNotEmpty()}
  fun resumeReview(){previous=emptyList();attempts=0}
  fun verifiedAnswer(value:String,english:Boolean):String{
    if(!hasSwitchAnswer && remaining.isEmpty() && items.all{it.ordinary} && !readings.faithful(value,excerpts)){
      return items.indices.joinToString("\n"){i->
        val task=items[i]
        val title=ScreenPrivacy.scrub(task.app.title)
        val heading=LocalPageRead.literal(title+" · "+task.brief())
        (i+1).toString()+". "+heading+"\n"+excerpts.getValue(i)
      }
    }
    if(!hasSwitchAnswer)return value
    return directResult(english)?:if(english)"Some readings could not be verified." else "部分读数未能核实。"
  }
  fun directResult(english:Boolean=false):String? {
    if(remaining.isNotEmpty() || items.isEmpty())return null
    if(items.indices.any{!items[it].opening && it !in calculations && it !in pages &&
        it !in switchAnswers && !(hasSwitchAnswer && it in excerpts)})return null
    return items.mapIndexed{i,item->
      val title=item.app.title
      val page=pages[i]?:excerpts[i].takeIf{hasSwitchAnswer}
      when {
        i in switchAnswers -> switchAnswers.getValue(i).joinToString("\n"){(name,on)->
          val value=if(english){if(on)"On" else "Off"}else if(on)"已开启" else "已关闭"
          (if(items.size>1)"$title · " else "")+"$name · $value"
        }+page?.let{"\n"+it}.orEmpty()
        item.opening -> if(english)"Opened and checked $title in the background." else "已在副屏打开 "+title+"。"
        page!=null && item.lookup?.locate==true -> page
        page!=null && item.lookup!=null -> if(items.size==1)page else
          listOf(title,bound[i]?.resolved.orEmpty().ifBlank{item.lookup.name}).distinct().joinToString(" · ")+"\n"+page
        page!=null && (item.destination==null || i in deferred) ->
          title+(if(english)" · Visible excerpts\n\n" else " · 页面摘录\n\n")+page
        else -> (page?:calculations.getValue(i))+(if(english)" · Verified in $title" else " · 已在 "+title+" 核对")
      }
    }.joinToString("\n")
  }

  @JvmOverloads fun start(goals:List<Item>,update:LocalConversation.Update?=null,target:SearchSubject?=null){
    clear()
    items=goals.toList()
    readTarget=target
    readings=ReadReceipts(items)
    val apps=items.map{it.app}.distinct()
    items.forEachIndexed{i,item->
      val parts=update?.parts?:listOf(item.request)
      val request=parts.drop(1).fold(SwitchReading.Question(parts.first())){q,extra->
        val subject=ReadScope.revise(apps,item.app,extra).subject
        if(subject.isBlank())q else q.guided(subject)
      }
      questions[i]=request.scoped(item.scope?:item.objective.takeIf{items.size>1})
    }
  }

  fun forgetPages(){
    publicSession=null
    readings.clear()
    clearQuestion();bound.clear();seen.clear();cited.clear();postQuotes.clear();recheckedDates.clear()
    surveys.clear();savedPosts.clear();pages.clear();switchNames.clear();switchAnswers.clear();excerpts.clear()
    checked.removeAll{!items[it].opening && it !in calculations}
  }

  fun clear(){
    publicSession=null
    clearQuestion()
    playback=null
    readTarget=null
    items=emptyList()
    readings=ReadReceipts(items)
    questions.clear()
    bound.clear()
    calculations.clear()
    switchNames.clear()
    switchAnswers.clear()
    excerpts.clear()
    pages.clear()
    deferred.clear()
    entered.clear()
    checked.clear()
    cited.clear()
    postQuotes.clear()
    savedPosts.clear()
    recheckedDates.clear()
    surveys.clear()
    seen.clear()
    previous=emptyList()
    attempts=0
  }

  /** Do not use an unselected tab, a search field, or an available action alone
   * as proof that the corresponding page was visited. Keep only already-authorized
   * text, never screenshots, raw window trees, or anything outside this scope. */
  private fun targetLabel(page:ObservedPage):String?{
    val name=readTarget?.name?:return null
    if(page.blocked || page.hasEditor || page.hasDraft)return null
    return page.detailLabels.firstOrNull{it in page.text && it.equals(name,true)}
  }

  private fun facts(page:ObservedPage, visual:String=""):Set<String>{
    val switches=page.switches.map{normal(it.label)}.toSet()
    val affordances=page.nodes.filter{it.kind=="search" || (!it.selected && it.kind=="tap")}
      .flatMap{it.label.split(" · ")+it.label}.plus(page.observation?.actions.orEmpty()).map(::normal).toSet()
    val records=PageFacts.records(page)
    val entries=(page.entries.intersect(page.text.toSet())+records).map(::normal).toSet()
    val selected=page.nodes.filter{it.selected && it.kind!="search"}.flatMap{it.label.split(" · ")}
    val extra=if(visual.isBlank() || ScreenPrivacy.shouldHideImage(page)) emptyList()
      else visual.lineSequence().take(96).toList()
    val label=targetLabel(page)?.let(::normal)
    // Rank the actual detail before unrelated collection rows consume the
    // frame budget. Keep the same exclusions for buttons and search echoes.
    val detail=if(readTarget==null)emptyList() else page.text.filter{it in page.detailLabels}
    return (detail+PageFacts.state(page)+records+page.text+page.headings+extra+selected).asSequence().map(::normal)
      .filter{it.isNotBlank() && it !in switches && (it !in affordances || it in entries || it==label) && !it.contains("[号码已隐藏]")}.take(196).toSet()
  }
  fun observe(app:TargetApp,page:ObservedPage){
    if(page.blocked || page.app!=app.packageId || items.none{it.app==app})return
    entered.add(app)
    items.forEachIndexed{i,it->if(it.app==app && it.opening)checked.add(i)}
    noteSwitches(app,page)
  }
  private fun noteSwitches(app:TargetApp,page:ObservedPage){
    if(page.switches.isEmpty())return
    for(i in remaining){
      val item=items[i]
      if(item.app!=app || item.lookup!=null || item.calculation!=null || item.postBody ||
          item.destination!=null && i !in deferred)continue
      val names=questions.getValue(i).names(page)
      if(names.isNotEmpty())switchNames[i]=switchNames[i].orEmpty()+names
    }
  }
  private fun switchClaim(app:TargetApp,index:Int,page:ObservedPage):Claim?{
    val named=switchNames[index]
    val names=named?:questions[index]?.discover(page)?.takeIf{it.isNotEmpty()}?:return null
    if(!canObserve(app,index) || !stableReadScope(app,page,page))return null
    val rows=SwitchReading.resolve(page,names)
    return if(rows.isEmpty())null else Claim(index+1,"",switches=rows,
      needsText=named!=null && SwitchReading.needsText(questions.getValue(index).text,names))
  }
  // Accessible result cards often have no list semantics (one multiline
  // TextView per item). Offer their own visible labels, never a search field
  // or an unselected button. Structured rows stay intact and take priority.
  private fun records(page:ObservedPage):List<String> {
    val structured=PageFacts.state(page)+PageFacts.records(page)
    val extra=page.text.filter{it !in page.entries && it !in page.headings &&
      it.isNotBlank() && it.length<=160 && !it.contains("[号码已隐藏]")}
    return (structured+extra).distinct().take(32)
  }
  private fun present(source:TaskMemory.Source,value:String):Boolean{
    // A single underlying TextView may contain several lines. The stored
    // fact must also match, so this cannot concatenate unrelated controls.
    val full=ScreenPrivacy.scrub(source.text).trim().replace(spaces," ").lowercase()
    return full.contains(normal(value))
  }
  // Only for the current ordinary app read. Never reuse a contact,
  // calculator, search editor, overlay, or a protected observation.
  fun stableReadScope(app:TargetApp,before:ObservedPage,now:ObservedPage):Boolean{
    if(ordinaryRead(app)==null || before.app!=app.packageId || !now.sameReadSurface(before))return false
    fun safe(page:ObservedPage)=readable(page) && page.nodes.none{it.kind=="search" ||
      it.imeSearch.isNotBlank() || ScreenPrivacy.sensitiveCaption.containsMatchIn(it.label)}
    return safe(before) && safe(now)
  }

  fun stableReadRoute(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision,request:String):Boolean{
    if(d.reason.isNotEmpty() || d.checks.isNotEmpty() || !stableReadScope(app,before,now) ||
      !now.stableNavigation(before,d))return false
    return VisibleNavigation.allowed(before,d,request) && VisibleNavigation.allowed(now,d,request)
  }

  // Only continue observing the live page or ask a question. Never accept a
  // receipt, reuse an image, acquire permission or dispatch a gesture here.
  fun stableReadControl(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision):Boolean{
    if(d.id!=-1 || d.checks.isNotEmpty())return false
    return when(d.type){
      "ask"->d.reason in setOf("",PageProgress.NOT_FOUND,PageProgress.CONTROL_GAP,PageProgress.REVISIT)
      "look","wait"->d.reason.isEmpty() && d.value.isEmpty()
      else->false
    } && stableReadScope(app,before,now)
  }

  // Loop accounting only. A rotating caption or a new node number cannot
  // buy another wait or image. Dispatch and evidence never use this hash.
  fun readLoopState(app:TargetApp,page:ObservedPage,d:Decision):Int{
    if(d.type !in setOf("look","wait") || !stableReadScope(app,page,page))return page.routeState(d)
    return listOf(page.app,page.window,page.viewport,page.headings,page.selectedTabs,page.searchFeedback,page.readAnchors()).hashCode()
  }

  fun readRetryHint(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision):String?=
    if(d.type=="done" && stableReadScope(app,before,now))
      "上次答复的依据未通过核实。忽略无关轮播，分别引用当前页里稳定的完整原文行或对应单条 ref，保留对象和时间。不要重复引用变化的整组 observation。"
    else null

  // Reference IDs are local to a single request. Compare actual records,
  // not their rank in the next short list, before and after inference.
  private inner class ReadComparison(val app:TargetApp,val before:ObservedPage,val now:ObservedPage){
    val step=checkNotNull(pendingIndex(app))+1
    private val common=facts(before).intersect(facts(now))
    private val short=records(before).take(10).intersect(records(now).take(10).toSet())
    private val complete=PageFacts.records(before).intersect(PageFacts.records(now).toSet())
    private fun positioned(page:ObservedPage,text:String)=text in page.text &&
      page.positions.singleOrNull{it.text==text}?.let{it.right>it.left && it.bottom>it.top}==true

    fun independent(claim:Claim):Boolean{
      val text=claim.quote
      if(claim.observation!=null || !matches(claim))return false
      fun passive(page:ObservedPage)=text !in page.headings && positioned(page,text) &&
        page.nodes.none{text==it.label || text in it.label.split(" · ")}
      return text in complete || passive(before) && passive(now)
    }

    fun matches(claim:Claim):Boolean{
      if(claim.step!=step || claim.page!=null)return false
      if(claim.switches.isNotEmpty()){
        if(claim!=switchClaim(app,step-1,before) || claim!=switchClaim(app,step-1,now))return false
        return claim.switches.all{row->
          before.positions.single{it.text==row.label}==now.positions.single{it.text==row.label}
        }
      }
      if(step-1 in switchNames && (claim.observation!=null || switchClaim(app,step-1,before)?.needsText!=true))return false
      claim.observation?.let{frame->
        return claim==Claim(step,"",observation=frame) && frame==PageFacts.observation(before) &&
          frame==PageFacts.observation(now)
      }
      val text=claim.quote
      if(claim!=Claim(step,text) || text.length !in 2..160 || text.none{it.isLetterOrDigit()} ||
          normal(text) !in common || (app to normal(text)) in cited || ScreenPrivacy.scrub(text)!=text)return false
      // A structured row supplies its own association. A free-standing
      // quote outside the offered list needs a unique visible location.
      if(text !in complete && text !in short && (text in before.headings || text in now.headings ||
          !positioned(before,text) || !positioned(now,text)))return false
      fun rows(page:ObservedPage)=page.rows.filter{text in it || it.joinToString(" · ")==text}
      val group=rows(before)
      val labels=group.flatten().toSet()+text
      return group.size<=1 && group==rows(now) && before.text.count{it==text}<=1 && now.text.count{it==text}<=1 &&
        before.positions.count{it.text==text}<=1 &&
        before.positions.filter{it.text in labels}==now.positions.filter{it.text in labels} &&
        before.readingRows.filter{text in it}==now.readingRows.filter{text in it}
    }
  }

  // The two existing settling samples can identify a changing panel before
  // the first model turn. Never offer a partial frame as an observation.
  // Keep other steps and previous pages in the same bounded request.
  fun plannerReferences(app:TargetApp,page:ObservedPage,prior:List<TaskMemory.Source>,sample:ObservedPage?):List<Claim>{
    val offered=references(app,page,prior)
    // The stable-sample shortcut reconstructs raw page records. Never
    // let it reintroduce an unrelated record removed by targetFacts.
    if(readTarget!=null || sample==null || pendingIndex(app) in switchNames ||
      offered.any{it.switches.isNotEmpty()} || !stableReadScope(app,sample,page))return offered
    val comparison=ReadComparison(app,sample,page)
    val (local,other)=offered.partition{it.step==comparison.step && it.page==null}
    val frames=local.filter{it.observation!=null && comparison.matches(it)}
    val stable=records(page).asSequence().map{Claim(comparison.step,it)}.filter(comparison::matches)
      .take(24-other.size-frames.size).toList()
    // A launch sample can also be a blank loading shell. Do not hide
    // newly arrived records when it had nothing in common with this page.
    return if(stable.isEmpty())offered else stable+frames+other
  }

  // Every cited record must survive, even when several share a step.
  // This permits revalidation only. accept() still owns the receipt.
  fun stableReadResult(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision):Boolean{
    if(d.type!="done" || d.reason.isNotEmpty() || d.value.isBlank() || d.checks.isEmpty() ||
       !stableReadScope(app,before,now))return false
    val comparison=ReadComparison(app,before,now)
    val index=comparison.step-1
    if(before.switches!=now.switches && !switchNames[index].orEmpty().containsAll(
        questions.getValue(index).names(now)))return false
    return d.checks.all(comparison::matches)
  }

  // A verbatim answer can itself be checked as a quote, independently
  // of OCR or a screenshot. Do not infer missing facts from a summary,
  // repair a bad citation or assign text to a guessed task.
  fun verbatimRead(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision):Decision?{
    if(d.type!="done" || d.id!=-1 || d.value.isBlank() || items.size!=1 ||
        d.reason!="vision" && (d.reason.isNotEmpty() || d.checks.isNotEmpty()) ||
        !stableReadScope(app,before,now))return null
    val claims=d.checks.ifEmpty{listOf(Claim(1,d.value))}
    if(claims.size !in 1..10 || claims.distinct().size!=claims.size ||
        listOf("\n","，",", ").none{sep->claims.joinToString(sep){it.quote}==d.value})return null
    val comparison=ReadComparison(app,before,now)
    return if(claims.all(comparison::independent))d.copy(reason="",checks=claims) else null
  }

  // With no evidence the open step cannot pass review. Ask for its
  // missing reference instead of reporting an unrelated page refresh.
  fun missingReadChecks(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision)=
    d.type=="done" && d.id==-1 && d.value.isNotBlank() && d.checks.isEmpty() &&
      d.reason in setOf("","vision") && stableReadScope(app,before,now)

  private fun posts(item:Item,page:ObservedPage,current:ObservedPage,visual:String=""):Map<String,PostEvidence.Source>{
    // Longer bodies require one of the exact references below. Never
    // let a short, model-supplied prefix stand in for one.
    return PostEvidence.confirmed(item.objective,page,current,visual)
      .filterKeys{it.length<=160}.mapKeys{normal(it.key)}
  }
  private fun postKey(body:String)=if(body.length>160)body else normal(body)
  private fun publicPair(first:ObservedPage,second:ObservedPage)=first.window>=0 &&
    first.window==second.window && first.app==second.app && first.selectedTabs==second.selectedTabs &&
    PostSurvey.readable(first) && PostSurvey.readable(second)
  // Bind every selected ref, not just the first one. A normalized prefix
  // (including a clipped page preview) cannot identify a publication.
  private fun verifyPosts(item:Item,before:ObservedPage,now:ObservedPage,selected:List<Claim>,
                          offered:List<Claim>):Boolean{
    if(!publicPair(before,now) || selected.distinct().size!=selected.size)return false
    val live=PostEvidence.confirmed(item.objective,before,now)
    return selected.all{claim->
      val source=PostEvidence.Source(claim.posted,claim.author)
      claim in offered && PostEvidence.bound(claim.quote,source) &&
        if(claim.retained || claim.page!=null)claim.copy(page=null,retained=true) in savedPosts
        else live[claim.quote]==source
    }
  }
  /** A counter or a newly numbered control can change while reading a
   * publication. Only reconsider a text-only done with verified references.
   * This never authorizes dispatch and never marks the step complete. */
  fun stablePostResult(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision):Boolean {
    if(d.type!="done" || d.reason.isNotEmpty() || d.value.isBlank() || app !in entered ||
       before.app!=app.packageId || before.app!=now.app || before.window!=now.window ||
       before.selectedTabs!=now.selectedTabs || before.hasEditor!=now.hasEditor ||
       before.headings!=now.headings || before.nodes.size!=now.nodes.size ||
       !PostNavigation.readable(before) || !PostNavigation.readable(now))return false
    val index=pendingIndex(app)?:return false
    val item=items[index]
    if(!item.postBody)return false
    fun identity(node:Control):Control {
      if(node.kind!="tap" || node.selected || node.imeSearch.isNotEmpty())return node.copy(id=0)
      return node.copy(id=0,label=node.label.replace(digits,"#"),title=node.title.replace(digits,"#"),
        detail=node.detail.replace(digits,"#"))
    }
    if(before.nodes.indices.any{identity(before.nodes[it])!=identity(now.nodes[it])})return false
    if(item.survey){
      val live=PostSurvey.samples(index+1,item.objective,before,now)
      return d.checks.isNotEmpty() && d.checks.all{it.step==index+1 &&
        (it in live || surveys[index]?.owns(it)==true)}
    }
    if(d.checks.any{it.retained || it.quote.length>160} || d.checks.size>1)
      return d.checks.all{it.step==index+1} &&
        verifyPosts(item,before,now,d.checks,references(app,before,emptyList()))
    val claim=d.checks.singleOrNull()?:return false
    if(claim.step!=index+1 || claim.page!=null || claim.observation!=null ||
       claim.author.isBlank() || claim.posted.isBlank() || claim.quote.isBlank())return false
    val expected=PostEvidence.Source(claim.posted,claim.author)
    return PostEvidence.sources(before,item.objective)[claim.quote]==expected &&
      PostEvidence.sources(now,item.objective)[claim.quote]==expected
  }
  fun record(app:TargetApp, page:ObservedPage, current:ObservedPage=page){
    if(page.blocked || current.blocked || page.app!=app.packageId || app !in entered ||
       page.window!=current.window || current.app!=page.app)return
    val words=facts(page).intersect(facts(current))
    retainSurveys(app,page,current)
    ordinaryRead(app)?.let{lastRead=readPage(it,page,current,words)}
    val posts=remaining.filter{items[it].app==app && items[it].postBody && !items[it].survey}.associateWith{i->
      val confirmed=PostEvidence.confirmed(items[i].objective,page,current)
      if(confirmed.isNotEmpty() && publicPair(page,current)){
        for((text,source) in confirmed){
          if(!PostEvidence.bound(text,source))continue
          val claim=Claim(i+1,text,posted=source.posted,author=source.author,retained=true)
          if(claim !in savedPosts)savedPosts.addLast(claim)
          while(savedPosts.size>12 || savedPosts.sumOf{it.quote.length}>12000)savedPosts.removeFirst()
        }
      }
      confirmed.filterKeys{it.length<=160}.mapKeys{normal(it.key)}
    }
    if(words.isEmpty() && posts.values.all{it.isEmpty()})return
    // Collection records join a card's labels for ordinary reading. A
    // publication ref must retain the exact body verified on both reads.
    val verifiedBodies=posts.values.flatMap{it.keys}.toSet()
    val postRecords=if(verifiedBodies.isEmpty())emptyList() else
      page.text.filter{normal(it) in verifiedBodies}.distinct().take(32)
    val entry=Receipt(TaskMemory.Source(app,PageFacts.text(page)),words,
      records(page).filter{normal(it) in words},posts,postRecords)
    val recent=seen.getOrPut(app){ArrayDeque()}
    if(recent.lastOrNull()!=entry)recent.addLast(entry)
    while(recent.size>4)recent.removeFirst()
  }

  /** Offer short IDs for visible compound results. IDs are scoped to exactly
   * one model request. Resolving one does not waive the live checks in accept. */
  fun references(app:TargetApp,page:ObservedPage,prior:List<TaskMemory.Source>):List<Claim>{
    if(page.app!=app.packageId || app !in entered || page.blocked)return emptyList()
    if(readTarget?.let{it.intermediate || it.openDetail && !it.onDetail(page)}==true)return emptyList()
    val out=mutableListOf<Claim>()
    val current=facts(page)
    val scope=readTarget?.let{targetFacts(it,page,current)}
    val surfaces=mutableMapOf<Pair<TargetApp,Int?>,ReadReceipts.Surface>()
    for(i in remaining) {
      val origin=items[i].app
      if(origin !in entered || items[i].opening || items[i].lookup!=null && bound[i]?.valid(page)!=true)continue
      if(items[i].survey){
        if(origin==app && PostSurvey.readable(page)){
          val live=PostSurvey.samples(i+1,items[i].objective,page)
          val offers=surveys[i]?.candidates(live)?:live
          val eligible=offers.filterNot{(origin to normal(it.quote)) in cited}
          out.addAll(PostSurvey.select(eligible,minOf(16,24-out.size)))
        }
        continue
      }
      fun add(value:String,n:Int?,allowed:Set<String>,source:PostEvidence.Source?=null){
        if(value.length !in 2..160 || value.none{it.isLetterOrDigit()} || out.size>=24)return
        val text=normal(value)
        if(text !in allowed || (origin to text) in cited || text.contains("[号码已隐藏]"))return
        if(competing(i) &&
            surfaces.getOrPut(origin to n){readings.Surface(origin,allowed)}.source(i,text)==null)return
        out.add(Claim(i+1,value,n,source?.posted.orEmpty(),author=source?.author.orEmpty()))
      }
      if(i in switchNames){
        if(origin==app && out.size<24)switchClaim(app,i,page)?.let{claim->
          out.add(claim)
          if(claim.needsText)for(value in records(page).take(10))add(value,null,current)
        }
        continue
      }
      if(origin==app){
        if(out.size<24 && pendingIndex(app)==i && ordinaryRead(app)!=null)
          switchClaim(app,i,page)?.let(out::add)
        if(items[i].postBody){
          val lines=PostEvidence.sources(page,items[i].objective)
          val allowed=lines.keys.map(::normal).toSet()
          for((value,source) in lines.entries.take(10)){
            if(value.length<=160)add(value,null,allowed,source)
            else if(out.size<24 && PostEvidence.bound(value,source) && PostSurvey.readable(page) &&
                (origin to value) !in cited)
              out.add(Claim(i+1,value,posted=source.posted,author=source.author))
          }
        }else {
          if(scope==null && !competing(i) && canObserve(app,i) && out.size<24)PageFacts.observation(page)?.let{
            out.add(Claim(i+1,"",observation=it))
          }
          val label=targetLabel(page)
          readTarget?.let{target->
            when{
              label!=null->AgentTiming.SUBJECT_VISIBLE
              page.text.any{it.contains(target.name,true)}->AgentTiming.SUBJECT_LABEL
              else->AgentTiming.SUBJECT_UNSEEN
            }.mark()
          }
          if(scope==null){
            for(value in records(page).take(10))add(value,null,current)
          }else{
            // Filter for ownership BEFORE limiting. Each ref still needs
            // the same independently observed fact on the second read.
            val lines=listOfNotNull(label)+page.text.filter{it in page.detailLabels}+
              PageFacts.state(page)+PageFacts.records(page)+page.text
            for(value in lines.distinctBy(::normal)){
              if(out.size>=24)break
              if(normal(value) in scope)add(value,null,current)
            }
          }
        }
      }
      // Include distinct earlier pages of the *same* app, too. The memory
      // reader already excludes identical pages. Each ID is bound to a page.
      if(items[i].lookup!=null || readTarget!=null)continue
      for((n,source) in prior.withIndex().toList().asReversed()){
        if(source.app!=origin)continue
        val receipt=seen[origin]?.lastOrNull{it.source==source}
        if(receipt==null){
          val lines=guidedRecords(i,source,app,page)
          val allowed=lines.map(::normal).toSet()
          for(value in lines.take(10))add(value,n+1,allowed)
          continue
        }
        val allowed=receipt.evidence(i,items[i].postBody)
        val values=if(items[i].postBody)receipt.postRecords else receipt.records
        for(value in values.filter{normal(it) in allowed}.take(10)){
          if(present(source,value))add(value,n+1,allowed,receipt.posts[i]?.get(normal(value)))
        }
      }
      if(items[i].postBody && origin==app && PostSurvey.readable(page)){
        for(saved in savedPosts.reversed()){
          if(out.size>=24)break
          if(saved.step==i+1 && saved.quote !in page.text && (origin to postKey(saved.quote)) !in cited &&
              out.none{it.step==saved.step && it.quote==saved.quote})out.add(saved)
        }
      }
    }
    return out.distinct()
  }

  /** Each requested object owns its receipt. A later tool response cannot
   * complete another person's step or overwrite an earlier checked result. */
  fun acceptLookup(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision,ocr:String=""):Boolean {
    val index=pendingIndex(app)?:return false
    val run=bound[index]?:return false
    if(d.type!="done" || d.value.isBlank() || d.checks.isEmpty() || !run.valid(before) || !run.valid(now) ||
      items[index].lookup?.locate!=false || app !in entered)return false
    if(before.readingRows!=now.readingRows)return false
    val common=facts(before,ocr).intersect(facts(now,ocr))
    val titles=(before.headings+now.headings).map(::normal)
    val claims=d.checks.map{normal(it.quote)}
    if(d.checks.any{it.step!=index+1 || it.page!=null} || claims.any{line->
        line.length !in 2..160 || line.none{it.isLetterOrDigit()} || line in titles ||
          line.contains("[号码已隐藏]") || common.none{it==line || (line.length>=3 && it.contains(line))}
      })return false
    checked.add(index)
    pages[index]=d.value.trim().take(420)
    return true
  }

  private fun retainSurveys(app:TargetApp,before:ObservedPage,now:ObservedPage){
    if(app !in entered || before.app!=app.packageId)return
    for(i in remaining)if(items[i].survey && items[i].app==app)
      surveys.getOrPut(i){PostSurvey()}.retain(PostSurvey.samples(i+1,items[i].objective,before,now))
  }

  // Spend one existing review opportunity if the only citation overlooks
  // a later same-author candidate. Keep both available to the next turn.
  // Never choose between them here or compare timestamps across pages.
  private fun compareDates(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision,
                           prior:List<TaskMemory.Source>):Set<Int>{
    if(d.type!="done" || d.value.isBlank() || d.reason.isNotEmpty() || attempts>=2 ||
        before.selectedTabs!=now.selectedTabs)return emptySet()
    val steps=d.checks.mapNotNull{claim->
      val i=claim.step-1
      val item=items.getOrNull(i)?:return@mapNotNull null
      claim.step.takeIf{i !in recheckedDates && i !in checked && item.app==app && item.postBody &&
        !item.survey && claim.page==null && !claim.retained && PublicWeb.latest(item.objective)}
    }.toSet()
    if(steps.isEmpty() || !PostNavigation.readable(before) || !PostNavigation.readable(now))return emptySet()
    val available=references(app,before,prior)
    val newer=PostRecency.newerRefs(available,steps)
    if(newer.isEmpty())return emptySet()
    val live=if(before===now)available else references(app,now,prior)
    return steps.filterTo(mutableSetOf()){step->
      val selected=d.checks.filter{it.step==step}.distinct().singleOrNull()?:return@filterTo false
      val i=available.indices.singleOrNull{index->
        val ref=available[index]
        ref.step==step && ref.page==null && (ref==selected || selected==Claim(step,ref.quote))
      }?:return@filterTo false
      available[i] in live && newer[i+1]?.any{available[it-1] in live}==true
    }
  }

  /** Navigation can collect material but only an explicit, reviewed answer
   * can close a survey. Commit all its references together after inference. */
  // A citation can be perfectly accurate for a different object. For a
  // resolved lookup, require the same identity on both observations, either
  // in a heading or in a result the decision actually cites. A query, an
  // old receipt, a generated answer or an action label cannot supply it.
  /** Use the same ownership check for the menu and the final receipt.
   * A header can anchor passive detail values, never a different card.
   * Every quoted fact must belong to this subject in BOTH native reads. */
  private fun targetFacts(target:SearchSubject,page:ObservedPage,available:Set<String>):Set<String>{
    if(page.blocked || page.hasEditor || page.hasDraft || page.idleReply ||
        page.searchFeedback==SearchFeedback.LOADING)return emptySet()
    val name=normal(target.name)
    fun token(value:String)=Regex("""(?<![\p{L}\p{N}_])"""+Regex.escape(value)+"""(?![\p{L}\p{N}_])""")
    val title=token(name)
    val creator=target.creator?.let{token(normal(it))}
    val headings=page.headings.map(::normal).toSet()
    val entries=page.entries.map(::normal).toSet()
    val fields=page.nodes.filter{it.kind=="search"}.flatMap{listOf(it.label,it.context)}.map(::normal).toSet()
    val echo=page.lookupEcho?.let(::normal)
    val cards=PageFacts.records(page).map(::normal).toSet()
    val detail=name in available && name !in entries &&
      (targetLabel(page)!=null || name in headings && name !in fields) &&
      (creator==null || (page.detailLabels+page.headings).any{
        it in page.text && normal(it) !in entries && creator.containsMatchIn(normal(it))
      })
    return available.filterTo(mutableSetOf()){line->
      when{
        line in cards || line in entries->title.containsMatchIn(line) &&
          (creator==null || creator.containsMatchIn(line)) && line!=echo && line !in fields
        detail && (line !in fields && line!=echo || line==name)->true
        line in fields || line==echo && line !in headings->false
        else->title.containsMatchIn(line) && (creator==null || creator.containsMatchIn(line))
      }
    }
  }

  private fun matchesTarget(app:TargetApp,before:ObservedPage,now:ObservedPage,claims:List<Claim>,visual:String=""):Boolean{
    val target=readTarget?:return true
    if(target.intermediate || target.openDetail && (!target.onDetail(before) || !target.onDetail(now)))return false
    val goal=items.singleOrNull()?:return false
    if(app!=goal.app || !target.matches(app.packageId,goal.request,target.name) ||
        before.app!=app.packageId || now.app!=before.app || before.window!=now.window ||
        before.selectedTabs!=now.selectedTabs || claims.isEmpty() ||
        claims.any{it.step!=1 || it.page!=null || it.retained || it.quote.isBlank()})return false
    val common=facts(before,visual).intersect(facts(now,visual))
    val owned=targetFacts(target,before,common).intersect(targetFacts(target,now,common))
    val verified=claims.all{claim->
      val quote=normal(claim.quote)
      quote.length>=2 && owned.any{it==quote || quote.length>=3 && it.contains(quote)}
    }
    if(verified && targetLabel(before)!=null && targetLabel(now)!=null)AgentTiming.SUBJECT_DETAIL.mark()
    return verified
  }

  fun acceptDecision(app:TargetApp,before:ObservedPage,now:ObservedPage,d:Decision,
                     prior:List<TaskMemory.Source> = emptyList(),visual:String="",points:StripReadings?=null){
    if(playback!=null || app !in entered || before.app!=app.packageId || now.app!=before.app ||
        before.window!=now.window || before.blocked || now.blocked)return
    if(readTarget!=null && (d.type!="done" || !matchesTarget(app,before,now,d.checks,visual)))return
    // A new requested control can finish loading during inference. Invalidate
    // the old reference even when the ordinary navigation nodes did not move.
    if(now.switches!=before.switches)noteSwitches(app,now)
    val index=pendingIndex(app)
    val read=publicSession
    if(index!=null && read!=null && read.step==index+1 && items[index].objective==read.objective &&
        items[index].postBody && !items[index].survey && !items[index].postVersion && d.type=="done"){
      read.consume(d,before,now)?.let{quotes->
        val keys=quotes.map(::postKey)
        if(keys.any{app to it in cited})return
        cited.addAll(keys.map{app to it})
        postQuotes[index]=PostQuote(quotes.joinToString("\n"),false,keys)
        if(items.size>1)excerpts[index]=quotes.joinToString("\n")
        checked.add(index)
        AgentTiming.PUBLIC_ACCEPT.mark()
        return
      }
    }
    if(index!=null && (index in switchNames || d.checks.any{it.switches.isNotEmpty()})){
      val ref=d.checks.singleOrNull{it.switches.isNotEmpty()}?:return
      val extra=d.checks.filter{it.switches.isEmpty()}
      if(d.type!="done" || d.value.isBlank() || index in switchNames && ref.needsText!=extra.isNotEmpty() ||
          extra.size>10 || !stableReadScope(app,before,now) || !d.checks.all(ReadComparison(app,before,now)::matches))return
      if(extra.isNotEmpty()){
        if(index in switchNames && !SwitchReading.covers(questions.getValue(index).text,switchNames.getValue(index),
            before.text,extra.map{it.quote}))return
        excerpts[index]=LocalPageRead.excerpt(extra)
      }
      AgentTiming.STATE_CITED.mark()
      switchAnswers[index]=ref.switches.map{it.label to checkNotNull(it.on)}
      checked.add(index)
      return
    }
    // A loading shell may expose only a name already in the question. It
    // can support an exact read, but not a new assertion about that name.
    val request=questions[index]?.takeIf{it.state && ordinaryRead(app)!=null}?.text
    if(request!=null && items.size==1 && d.type=="done" &&
       d.checks.any{it.page==null && it.quote.isNotBlank() && it.quote in before.text &&
         request.contains(it.quote,true) && !d.value.equals(it.quote,true)})return
    fun priorLines(claim:Claim):List<String>{
      val source=prior.getOrNull((claim.page?:return emptyList())-1)?:return emptyList()
      if(source.app!=app || !present(source,claim.quote))return emptyList()
      val receipt=seen[app]?.lastOrNull{it.source==source}?:return emptyList()
      return receipt.records.filter{normal(it) in receipt.facts && present(source,it) && it.contains(claim.quote)}
    }
    val selected=if(points?.active()==true && d.type=="done" && d.checks.any{it.page!=null})
      d.copy(checks=d.checks.filter{it.page==null || priorLines(it).isNotEmpty()}) else d
    // Filtering a stale page reference must never turn a cited answer
    // into an uncited native answer.
    if(d.checks.isNotEmpty() && selected.checks.isEmpty())return
    val series=points?.review(before,now,selected)
    if(series?.verified==true && d.type=="done" && pendingIndex(app)==series.step-1 &&
       stableReadScope(app,before,now) && series.goal==items[series.step-1].brief()){
      if(items.size>1)excerpts[series.step-1]=d.value
      checked.add(series.step-1)
    }
    // Both display loops collect earlier pages separately. A same-app
    // navigation can preserve a candidate without completing this read.
    if(d.checks.isNotEmpty()){
      // A valid citation on the way into a detail is not the answer.
      // Closing this read here also removes its horizontal actions from
      // both display loops before the detail can be inspected.
      val pending=if(d.type=="done" || d.type=="open")null else pendingIndex(app)?.takeIf{
        items[it].postBody || ordinaryRead(app)!=null
      }
      val compare=compareDates(app,before,now,d,prior)
      for(step in compare)recheckedDates.add(step-1)
      val strict=series?.takeIf{it.unstructured==null}
      val uncovered=if(strict!=null || d.type!="done" && d.type!="open")null else pendingIndex(app)?.let{i->
        val read=ordinaryRead(app)?:return@let null
        val live by lazy{
          val common=facts(before,visual).intersect(facts(now,visual))
          val image=visual.lineSequence().take(96).toList()
          val lines=records(before)+before.text+image
          val current=(now.text+records(now)+image).toSet()
          lines.filter{it.length<=400 && normal(it) in common && it in current}.distinct()
        }
        (i+1).takeIf{step->StripReadings.missingEvidence(read.objective,d,step,series?.unstructured){claim->
          when{
            claim.quote.isBlank() || claim.retained || claim.observation!=null->emptyList()
            claim.page!=null->priorLines(claim)
            else->live.filter{it.contains(claim.quote)}
          }
        }}
      }
      val claims=d.checks.filterNot{it.step==strict?.step || it.step==uncovered || it.step in compare ||
        pending!=null && it.step==pending+1}
      if(claims.isNotEmpty())accept(app,before,now,claims,prior,visual)
    }
    if(!surveyPending || !PostSurvey.readable(before) || !PostSurvey.readable(now))return
    if(d.type=="done" && d.value.isNotBlank() && d.reason!=LocalPageRead.EXCERPT){
      for(i in remaining){
        val item=items[i]
        if(!item.survey || item.app!=app)continue
        val bank=surveys.getOrPut(i){PostSurvey()}
        val review=d.surveys[i+1]
        val chosen=d.checks.filter{it.step==i+1}
        if(review==null || review.accepted!=chosen || !PostSurvey.independent(chosen) ||
            PostEvidence.incomplete(d.value)){
          bank.failed(review?.gap?.takeIf{it.isNotEmpty()}?:"independent_sources")
          continue
        }
        val live=PostSurvey.samples(i+1,item.objective,before,now)
        if(chosen.any{it !in live && !bank.owns(it) || (app to normal(it.quote)) in cited}){
          bank.failed("stale")
          continue
        }
        cited.addAll(chosen.map{app to normal(it.quote)})
        if(items.size>1)excerpts[i]=LocalPageRead.excerpt(chosen)
        checked.add(i)
        surveys.remove(i)
      }
    }
    retainSurveys(app,before,now)
  }

  /** A fact must be present on the same authorized app's actual screen. Revalidate
   * current text after model latency. Old pages only support prior observations. */
  fun accept(app:TargetApp, page:ObservedPage, current:ObservedPage, claims:List<Claim>,
             previousPages:List<TaskMemory.Source> = emptyList(), verifiedImageText:String=""){
    if(playback!=null || page.blocked || current.blocked || current.app!=app.packageId ||
       page.app!=current.app || page.window!=current.window || app !in entered)return
    if(!matchesTarget(app,page,current,claims,verifiedImageText))return
    if(page.switches!=current.switches)noteSwitches(app,current)
    // Passive text can change with an identical action tree. Do not let
    // the first surviving ref mark a step complete over another stale one.
    val changed=page.text!=current.text || page.positions!=current.positions || page.rows!=current.rows ||
      page.headings!=current.headings || page.selectedTabs!=current.selectedTabs || page.viewport!=current.viewport ||
      page.hasDraft!=current.hasDraft || page.hasEditor!=current.hasEditor ||
      page.readingRows!=current.readingRows || page.observation!=current.observation
    val staleStep=if(changed && verifiedImageText.isEmpty() && stableReadScope(app,page,page)){
      val comparison=ReadComparison(app,page,current)
      val sameSurface=stableReadScope(app,page,current)
      comparison.step.takeIf{step->claims.any{it.step==step && it.page==null && (!sameSurface || !comparison.matches(it))}}
    }else null
    val groups=claims.groupBy{it.step-1}.filter{(index,rows)->
      val item=items.getOrNull(index)
      item!=null && item.postBody && !item.survey &&
        rows.any{it.retained || it.quote.length>160 || rows.size>1 && it.author.isNotBlank()}
    }
    if(groups.isNotEmpty()){
      val offered=references(app,page,previousPages)
      for((index,rows) in groups){
        val item=items[index]
        if(item.app!=app || index in checked || !verifyPosts(item,page,current,rows,offered))continue
        val keys=rows.map{postKey(it.quote)}
        if(keys.any{app to it in cited})continue
        cited.addAll(keys.map{app to it})
        postQuotes[index]=PostQuote(rows.joinToString("\n"){it.quote},false,keys)
        if(items.size>1)excerpts[index]=LocalPageRead.excerpt(rows)
        checked.add(index)
      }
    }
    val common=facts(page,verifiedImageText).intersect(facts(current,verifiedImageText))
    for(claim in claims){
      if(claim.step==staleStep || claim.step-1 in groups)continue
      val index=claim.step-1
      val requirement=items.getOrNull(index)?:continue
      if(index in switchNames || claim.switches.isNotEmpty())continue
      if(requirement.survey || claim.retained || index in checked || requirement.app !in entered ||
          requirement.calculation!=null && index !in deferred)continue
      if(requirement.lookup!=null && (claim.page!=null || requirement.app!=app || index!=pendingIndex(app) ||
          requirement.lookup.locate || bound[index]?.valid(page)!=true || bound[index]?.valid(current)!=true))continue
      val frame=claim.observation
      if(frame!=null){
        // Only this turn's structured ref can claim the combination. Never
        // accept an action caption, a prior page or a partial match for it.
        if(!competing(index) && claim.page==null && claim.quote.isEmpty() && canObserve(app,index) &&
           page.selectedTabs==current.selectedTabs &&
           frame==PageFacts.observation(page) && frame==PageFacts.observation(current)){
          if(items.size>1)excerpts[index]=(frame.values+frame.selected).joinToString(" · ")
          checked.add(index)
        }
        continue
      }
      val text=normal(claim.quote)
      if(text.length !in 2..160 || text.none{it.isLetterOrDigit()} || text.contains("[号码已隐藏]"))continue
      if(requirement.postBody && !PostEvidence.prose(text,requirement.objective))continue
      if(requirement.postBody && claim.author.isNotBlank() && claim !in references(app,page,previousPages))continue
      if(requirement.app to text in cited || requirement.lookup!=null && text in page.headings.map(::normal))continue
      val evidence=when{
        claim.page!=null -> {
          val prior=previousPages.getOrNull(claim.page-1)?:continue
          if(prior.app!=requirement.app || !present(prior,text))continue
          val stored=seen[prior.app].orEmpty().asSequence().filter{it.source==prior}.flatMap{it.evidence(index,requirement.postBody).asSequence()}
          if(readable(current))stored+guidedRecords(index,prior,app,page).asSequence().map(::normal) else stored
        }
        requirement.app==app && requirement.postBody->
          posts(requirement,page,current,verifiedImageText).keys.asSequence()
        requirement.app==app -> common.asSequence()
        else -> seen[requirement.app].orEmpty().asSequence().flatMap{it.evidence(index,requirement.postBody).asSequence()}
      }
      val versions=if(requirement.postVersion)ReleaseEvidence.versions(text) else emptySet()
      val surface=if(competing(index))readings.Surface(requirement.app,evidence.toSet()) else null
      val row=if(surface==null)null else surface.source(index,text)?:continue
      if(row!=null || evidence.any{source->
          // A clipped quote such as 1.2 must never certify 1.2.4 or 1.20.
          source==text || text.length>=3 && source.contains(text) &&
            (!requirement.postVersion || versions.isNotEmpty() && ReleaseEvidence.versions(source).containsAll(versions))
        }){
        cited.add(requirement.app to text)
        if(items.size>1){
          val more=if(claim.page!=null || requirement.postBody || requirement.app!=app)emptyList() else
            claims.filter{it.step==claim.step && it==Claim(claim.step,it.quote) && normal(it.quote) in common}
          val selected=(listOf(claim)+more).distinct().take(10)
          val verified=if(surface==null)selected else {
            val rows=selected.mapNotNull{extra->surface.source(index,normal(extra.quote))?.let{extra to it}}
            readings.reserve(index,rows.mapTo(mutableSetOf()){it.second})
            rows.map{it.first}
          }
          excerpts[index]=LocalPageRead.excerpt(verified.map{it.copy(quote=ScreenPrivacy.scrub(it.quote))})
        }
        if(requirement.postBody){
          // A short or historical quote may be valid, but cannot justify a
          // special case in the version review. Keep no additional text.
          val unambiguous=items.size==1 && requirement.postVersion && claim.page==null &&
            requirement.app==app && PostNavigation.safe(page) && PostNavigation.safe(current) &&
            page.text==current.text && page.rows==current.rows && page.text.any{normal(it)==text} &&
            versions.size==1 && evidence.singleOrNull()==text
          postQuotes[index]=PostQuote(text,unambiguous)
        }
        checked.add(index)
      }
    }
  }

  // An extractive result contains several independent lines. The ordinary
  // claim loop proves a step with its first quote, which is insufficient
  // here. Verify the entire excerpt atomically after the model returns.
  fun acceptExcerpt(app:TargetApp,before:ObservedPage,current:ObservedPage,d:Decision):Boolean{
    if(playback!=null || d.reason!=LocalPageRead.EXCERPT || d.type!="done" || !current.stillApplies(before,d) ||
        app !in entered || current.app!=app.packageId || d.checks.size !in 1..10)return false
    if(!matchesTarget(app,before,current,d.checks))return false
    if(current.switches!=before.switches)noteSwitches(app,current)
    val index=pendingIndex(app)?:return false
    val item=items[index]
    if(index in switchNames || d.checks.any{it.switches.isNotEmpty()})return false
    if(item.lookup!=null && (bound[index]?.valid(before)!=true || bound[index]?.valid(current)!=true))return false
    if(item.survey || item.opening || item.calculation!=null || item.destination!=null && index !in deferred)return false
    if(d.checks.any{it.observation!=null} || d.checks.distinct().size!=d.checks.size)return false
    if(d.value!=LocalPageRead.excerpt(d.checks) && d.value!=LocalPageRead.excerpt(d.checks,true))return false
    val original=references(app,before,emptyList())
    val live=references(app,current,emptyList())
    if(d.checks.any{it.step!=index+1 || it.page!=null})return false
    if(original.filter{it in d.checks}!=d.checks || live.filter{it in d.checks}!=d.checks)return false
    if(competing(index)){
      val surface=readings.Surface(app,facts(before).intersect(facts(current)))
      readings.reserve(index,d.checks.map{surface.source(index,normal(it.quote))?:return false}.toSet())
    }
    checked.add(index)
    cited.addAll(d.checks.map{app to normal(it.quote)})
    pages[index]=d.value
    return true
  }

  @JvmOverloads fun review(answer:String=""):Review {
    if(answer.isNotBlank() && postQuotes.isNotEmpty()){
      val failed=PostEvidence.incomplete(answer)
      val stated=if(postQuotes.keys.any{items[it].postVersion})ReleaseEvidence.versions(answer) else emptySet()
      for((index,receipt) in postQuotes.toMap()){
        val quote=receipt.text
        val goal=items[index]
        val unsupported=if(!goal.postVersion)false else {
          val observed=ReleaseEvidence.versions(quote)
          val qualified=receipt.unambiguous && stated==observed &&
            PostQualification.matches(goal.objective,quote,answer,observed.single())
          stated.none{it in observed} || items.size==1 && !observed.containsAll(stated) ||
            !qualified && ReleaseEvidence.incomplete(answer,goal.objective)
        }
        if(failed || unsupported){
          // Leave unrelated steps intact and let the next observation cite
          // this same card again after correcting the answer.
          checked.remove(index)
          receipt.keys.forEach{cited.remove(goal.app to it)}
          postQuotes.remove(index)
        }
      }
    }
    val missing=GoalCoverage.device(items.size,checked).missing.map{it.index}
    if(missing!=previous){previous=missing;attempts=0}
    val pending=missing.firstOrNull{items[it].app !in entered}?.let{items[it].app}
    return Review(missing.map{it+1},pending,missing.isNotEmpty() && ++attempts<=2)
  }

  /** A different app can still own the missing step even if it opened
   * earlier. Offer a saved receipt once before returning to that app.
   * Never switch on the basis of an app proposed by the model, or repeat
   * a completed step. No new attempts are granted by switching apps. */
  fun recoveryApp(current:TargetApp,review:Review,offered:List<Claim>):TargetApp?{
    val unfinished=remaining
    if(!review.retry || current !in entered || unfinished.isEmpty() ||
        review.missing!=unfinished.map{it+1} || attempts !in 1..2)return null
    unfinished.firstOrNull{items[it].app !in entered}?.let{return items[it].app}
    if(unfinished.any{items[it].app==current})return null
    val first=unfinished.first()
    if(attempts==1 && offered.any{it.step==first+1 && it.page!=null})return null
    return items[first].app
  }

  /** A missing local OCR reader is different from a contradiction. Show a
   * model reading as provisional only when the same private frame is still
   * present and the request is a single read. Never score it or save a skill. */
  fun provisionalImage(reply:Decision,sameFrameWithoutReader:Boolean,english:Boolean):String?{
    val goal=items.singleOrNull()?:return null
    if(!sameFrameWithoutReader || switchNames.isNotEmpty() || checked.isNotEmpty() || reply.type!="done" || reply.reason!="vision" ||
       goal.app !in entered || goal.opening || goal.calculation!=null || goal.destination!=null || goal.postBody ||
       reply.checks.none{it.step==1 && it.page==null && it.quote.isNotBlank()} || reply.value.isBlank())return null
    val title=if(english)"Model reading · not verified on this phone" else "模型读图 · 本机未能核实"
    return title+"\n\n"+reply.value.trim().take(420)
  }

  /** Only send progress, the user's own goals and the bounded tool IDs. */
  fun requirements(scope:List<TargetApp>,focus:TargetApp?=null)=JSONArray().apply{
    items.forEachIndexed{i,it->
      val app=scope.indexOf(it.app)
      if(app>=0 && (focus==null || i==pendingIndex(focus)))put(JSONObject().put("step",i+1).put("app",app+1)
        .put("goal",it.brief())
        .put("checked",i in checked).put("openOnly",it.opening)
        .apply{if(it.postBody){
          put("postBody",true)
          if(it.survey){
            put("coverage","survey")
            surveys[i]?.describe(this)
          }
          if(it.postVersion)put("postVersion",true)
          if(PublicWeb.latest(it.objective))put("postDate",true)
          if(i in recheckedDates && i !in checked)put("recheckPostDate",true)
        }}
        .put("resolvedTarget",bound[i]?.takeIf{r->r.verified && i !in checked}?.let{r->
          JSONObject().put("name",ScreenPrivacy.scrub(r.resolved))
            .put("source",if(r.approvedIdentity!=null || r.wanted!=r.resolved)"user_choice" else "exact")
        })
        .put("verifiedCalculation",calculations[i]?.let(ScreenPrivacy::scrub))
        .put("verifiedPage",pages[i]?.let(ScreenPrivacy::scrub)))
    }
  }

  companion object {
    private val digits=Regex("""\d+""")
    private val spaces=Regex("\\s+")
    private fun normal(s:String)=ScreenPrivacy.scrub(s).trim().replace(spaces," ").take(400).lowercase()

    fun claims(data:JSONObject,refs:List<Claim> = emptyList()):List<Claim>{
      val a=data.optJSONArray("checks")?:return emptyList()
      val parsed=List(a.length().coerceAtMost(128)){i->
        val c=a.optJSONObject(i)?:return@List null
        val step=c.opt("step") as? Int?:return@List null
        if(c.has("ref")){
          val ref=c.opt("ref") as? Int?:return@List null
          val offered=refs.getOrNull(ref-1)?:return@List null
          if(offered.switches.isNotEmpty() && c.length()!=2)return emptyList()
          if(offered.observation!=null && (c.has("page") || c.has("quote")))return@List null
          if(step!=offered.step || c.has("page") && c.opt("page")!=offered.page ||
             c.has("quote") && c.opt("quote")!=offered.quote)return@List null
          return@List offered
        }
        val quote=c.opt("quote") as? String?:return@List null
        val page=if(c.has("page"))(c.opt("page") as? Int)?.takeIf{it in 1..4}?:return@List null else null
        if(step<=0 || quote.length !in 2..160)null else Claim(step,quote,page)
      }.filterNotNull()
      if(parsed.any{it.switches.isNotEmpty() || it.author.isNotBlank()} &&
          (parsed.size!=a.length() || parsed.distinct().size!=parsed.size))return emptyList()
      return parsed
    }
  }
}
