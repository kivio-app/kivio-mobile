package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** A short, task-local record of observations and their outcomes. Never put
 * screenshots, credentials or executable tokens in a future model turn. */
internal class PageProgress(private val readOwner:Any?=null,private var retries:Retries=Retries()) {
  /** One allowance per run, including failed observations, no-effect
   * navigation and rejected proposals. A normal action never spends it. */
  class Retries {
    @Volatile var left=AgentContext.MAX_REPLANS
      private set
    @Synchronized fun take():Boolean{
      if(left==0)return false
      left--
      return true
    }
  }
  fun retry()=retries.take()
  val scrollFocus=ScrollFocus()
  val points=StripReadings()
  fun rejectionMessage(english:Boolean)=if(retries.left==0)limit(english)
    else if(english)"No usable action was found on this page. The rejected action was not executed."
    else "重新核对后仍未找到本页可用的操作，未执行被拒绝的建议。"
  // Only syntactically unusable proposals are repairable. A rejected
  // permission, unsafe input, transport failure or actual action is not.
  enum class Issue(val hint:String){
    FORMAT("invalid response, return one JSON decision"),
    TARGET("invalid id, choose a current control or app"),
    KIND("action does not match the control kind"),
    EDITOR("field unavailable, do not overwrite it. Check current navigation or read the results"),
    QUERY("query already tried or outside the public topic. Reassess the results and choose a different topical query or route")
  }
  class Rejected(val issue:Issue):IllegalArgumentException(issue.name)

  private val history=ArrayDeque<JSONObject>()
  private var pending:JSONObject?=null
  private var failures=0
  private var navigationCorrection=false
  @Synchronized fun correctingNavigation()=navigationCorrection
  private var horizontalRoute=false
  private var offeredSimpleScroll=false
  @Synchronized fun simpleScroll()=navigationCorrection && horizontalRoute && offeredSimpleScroll
  private val rejectedThisTurn=mutableSetOf<Issue>()
  private val repaired=mutableSetOf<Pair<Issue,Int?>>()
  private val alternativeOffered=mutableSetOf<Pair<Issue,Int?>>()
  private var reconsidered=false
  private val replansLeft get()=retries.left
  // Compare the available routes and evidence, ignoring ephemeral node IDs.
  // A changed page can warrant another plan even without a tap in between.
  private var observation:Int?=null
  private var considered:Int?=null
  private var waited:Int?=null
  private var returnAvailable=false
  private var returnSuggested=false
  private var searchCorrection=false
  private var readRoute=false
  private var explore=false
  private var suggested=false
  // Retain no executable IDs across observations. Failed routes have already
  // been removed by options/liveOptions in the caller.
  @Synchronized fun readOptions(state:JSONObject,nodes:List<Control>){
    explore=nodes.isNotEmpty()
    if(explore && suggested)state.put("readOptions",JSONArray(nodes.take(12).map{it.id}))
  }
  @Synchronized fun missingRoute(reason:Any?,text:String)=explore && (reason==null || reason=="user") &&
    missingEntry.containsMatchIn(text) && !userInput.containsMatchIn(text) &&
    !PublicWeb.looksRestricted(text) && !ScreenPrivacy.sensitiveCaption.containsMatchIn(text)
  // A nonempty tree can still be missing the one target the task needs.
  // Spend one replan on different evidence before asking for help. Never
  // replay this path on the same observation, or after a picture was seen.
  private var requestedFrame=false
  @Synchronized fun recoverWithImage(d:Decision,canLook:Boolean):Boolean{
    if(!canLook || !readOnly || !imageAvailable || requestedFrame || lastImage!=null ||
        d.type!="ask" || d.reason !in setOf(CONTROL_GAP,NOT_FOUND) || needsUser(d.value) || !retry())return false
    requestedFrame=true
    replaceProposal("ask","No action was taken. Inspect the current image for a different route. Keep the original goal.")
    return true
  }
  private var imageAvailable=false
  private var readOnly=false
  private var reconsideredThisTurn=false
  @Synchronized fun observeOptions(page:ObservedPage,nodes:List<Control>,canLook:Boolean,publicPost:Boolean=false,
                                  canReturn:Boolean=false,canRead:Boolean=false,readOnlyPage:Boolean=false){
    rejectedThisTurn.clear()
    reconsideredThisTurn=false
    returnAvailable=canReturn
    readRoute=canReturn || canRead
    readOnly=readOnlyPage
    horizontalRoute=readOnly && !publicPost && canRead && VisibleNavigation.horizontalRead(page) &&
      !ScreenPrivacy.shouldHideImage(page) && nodes.any{it.horizontalScroll && it.navigationSafe(page.app)}
    imageAvailable=readOnly && canLook && lastImage==null
    if(!publicPost){
      routes=emptySet()
      alternatives=emptySet()
    }
    if(canReturn){
      routes=routes+SearchRoute.RETURN
      alternatives=alternatives+SearchRoute.RETURN
      feedback=page.searchFeedback
    }
    observation=listOf(page.app,page.window,page.headings,page.selectedTabs,page.searchFeedback,
      nodes.map{identity(it).hashCode()}.sorted(),page.text,canLook).hashCode()
  }
  @Synchronized fun anotherPage()=PageProgress(readOwner,retries)
  @Synchronized fun waitMiss():Boolean{
    val key=observation?:return false
    if(key==waited || !retry())return false
    waited=key
    replaceProposal("wait","No new content after waiting. Recheck the available controls and choose another route.")
    return true
  }
  private var lastImage:ByteArray?=null
  private var publicEdit=false
  // Availability is a set, never an action ranking. A newly offered route
  // matters even if the previously available ones are still on screen.
  private enum class SearchRoute(val option:String){
    RETURN("back"),EVIDENCE("evidence"),APP("appSearch"),SUBMIT("submit search"),READ("openPost"),
    MORE("scroll"),REOPEN("editSearch"),ENTRY("searchEntry"),QUERY("typeQuery"),SORT("sort")
  }
  private val backHint="The offered back action is also available. Check the evidence and choose a route from the current observation."
  private fun hint(options:Set<SearchRoute>):String?=when{
    options.isEmpty()->null
    SearchRoute.EVIDENCE in options->"Review current evidence. If it answers the request, use done with matching step and ref."
    options.singleOrNull()==SearchRoute.RETURN->backHint
    else->"Available alternatives: "+options.map{it.option}.sorted().joinToString(", ")+
      ". Check current controls, searchProgress and recovery. Choose by the evidence gap, not list order."
  }
  private data class Review(val routes:Set<SearchRoute>,val feedback:SearchFeedback,val image:Boolean,val hint:String?,val leads:Int)
  private var routes=emptySet<SearchRoute>()
  private var alternatives=emptySet<SearchRoute>()
  private var leadState=0
  private var feedback=SearchFeedback.UNKNOWN
  private var reviewed:Review?=null
  val posts=PostNavigation()
  var appSearch=PostSearchLink()
    private set
  @Volatile var clarification:JSONObject?=null
  @Volatile var versionHint:PostSupplement.Hint?=null
  @Volatile var postQuery:String?=null
  var searches=PostAttempts()
    private set
  // Deduplicate for the whole task. Only a short recent tail is sent to the model.
  private val triedQueries=mutableSetOf<String>()
  // Cache only vetoes, never an approval. The same unsupported submission
  // cannot consume another semantic review without new text or sources.
  private val declined=linkedMapOf<Int,String>()
  @Synchronized fun rejection(key:Int)=declined[key]
  @Synchronized fun rejectedAnswer(key:Int,gap:String){
    if(gap !in setOf("irrelevant","promotion","duplicate","narrow","unsupported"))return
    if(declined.size>=8)declined.remove(declined.keys.first())
    declined[key]=gap
  }
  private val recentQueries=ArrayDeque<String>()
  // Node numbers are allocated anew on each read. A renumbered control is
  // still the same failed route, and the old number can now belong to another.
  private data class Miss(val app:String,val window:Int,val page:Int,val control:Control)
  private val ineffective=mutableSetOf<Miss>()
  private val exhaustedScrolls=mutableSetOf<Int>()
  private val missedScrolls=mutableSetOf<Int>()
  private var horizontalWindow:PageDispatch.HorizontalWindow?=null
  private var horizontalMisses=0
  @Synchronized fun acceptsRetry(page:ObservedPage):Boolean{
    val window=horizontalWindow?:return true
    if(!window.accepts(page))return false
    horizontalWindow=null
    return true
  }
  private val results=ResultProgress()
  private data class Strip(val app:String,val window:Int,val viewport:List<Int>,val tabs:Set<String>,
                           val headings:Set<String>,val bounds:String,val role:String,val key:String)
  private fun strip(page:ObservedPage,node:Control)=Strip(page.app,page.window,page.viewport,page.selectedTabs,
    page.headings,node.bounds,node.role,node.key)
  private var lastStrip:Strip?=null
  private val priorColumns=ArrayDeque<List<String>>()
  private val reversal=StripReversal()
  // A proposal isn't a move. Carry only the text already offered on this
  // exact strip, after native progress, never the old id or image positions.
  private data class Sample(val owner:Any,val direction:String,val amount:ScrollAmount,val labels:List<String>)
  private var proposal:Sample?=null
  private val samples=ArrayDeque<Sample>()
  private fun area(state:JSONObject,ids:Set<Int>):JSONObject?{
    val areas=state.optJSONArray("scrollAreas")?:return null
    return (0 until areas.length()).map{areas.getJSONObject(it)}.singleOrNull{area->
      val group=area.getJSONArray("ids")
      area.optString("axis")=="x" && (0 until group.length()).any{group.getInt(it) in ids}
    }
  }
  @Synchronized fun beforeScroll(state:JSONObject,page:ObservedPage,id:Int,amount:ScrollAmount){
    proposal=null
    if(!VisibleNavigation.horizontalRead(page) || ScreenPrivacy.shouldHideImage(page))return
    val node=page.nodes.singleOrNull{it.id==id && it.horizontalScroll}?:return
    val owner=page.nativeStrips.singleOrNull{it.key==node.key && it.bounds==node.bounds}?:return
    val row=area(state,setOf(id))?:return
    if(!row.optBoolean("noNativeText"))return
    val list=row.optJSONArray("ocrSample")?:return
    val labels=(0 until list.length()).mapNotNull{i->list.optJSONArray(i)?.optString(0)}
      .filter{it.length in 1..28 && it.any(Char::isDigit) && it.none(Char::isISOControl) &&
        !ScreenPrivacy.sensitiveCaption.containsMatchIn(it) && ScreenPrivacy.scrub(it)==it}.distinct().take(4)
    if(labels.isNotEmpty())proposal=Sample(owner.token,node.kind,amount,labels)
  }
  private fun clearColumns(){
    proposal=null
    samples.clear()
    lastStrip=null
    priorColumns.clear()
    reversal.clear()
  }
  private fun rememberColumns(before:ObservedPage,step:Decision,after:ObservedPage){
    val pendingSample=proposal
    proposal=null
    val node=before.nodes.singleOrNull{it.id==step.id && it.horizontalScroll}
    if(step.type!="scroll" || node==null || !after.sameReadSurface(before) ||
       !VisibleNavigation.horizontalRead(after))return clearColumns()
    val scope=strip(before,node)
    if(scope!=lastStrip)clearColumns()
    lastStrip=scope
    reversal.observe(before,node,after,step.amount)
    if(pendingSample!=null && pendingSample.direction==node.kind && pendingSample.amount==step.amount &&
       before.nativeStrips.singleOrNull{it.key==node.key && it.bounds==node.bounds}?.token===pendingSample.owner &&
       !ScreenPrivacy.shouldHideImage(after) && ScrollRegion.detectMove(before,after,node)){
      if(samples.size>=4)samples.removeFirst()
      samples.addLast(pendingSample)
    }
    for(column in ScrollRegion.columns(before,node)){
      if(column !in priorColumns)priorColumns.addLast(column)
    }
    while(priorColumns.size>32 || priorColumns.sumOf{it.sumOf(String::length)+it.size*3}>960)
      priorColumns.removeFirst()
  }
  @Synchronized fun includeColumns(state:JSONObject,page:ObservedPage){
    val scope=lastStrip?:return
    val nodes=page.nodes.filter{it.horizontalScroll && strip(page,it)==scope}
    if(!VisibleNavigation.horizontalRead(page) || nodes.isEmpty() || ScreenPrivacy.shouldHideImage(page))return clearColumns()
    if(samples.isNotEmpty()){
      val current=area(state,nodes.mapTo(mutableSetOf()){it.id})
      if(current?.optBoolean("noNativeText")==true){
        val groups=state.getJSONArray("scrollAreas")
        val index=(0 until groups.length()).single{groups.getJSONObject(it)===current}
        val history=JSONArray()
        for(entry in samples.reversed()){
          val row=JSONObject().put("before",entry.direction).put("amount",entry.amount.name.lowercase())
            .put("labels",JSONArray(entry.labels))
          if(history.toString().length+row.toString().length>480)break
          history.put(row)
        }
        if(history.length()>0)state.put("priorSamples",JSONObject().put("area",index+1).put("recentFirst",history))
      }
    }
    reversal.include(state,page,nodes)
    if(priorColumns.isNotEmpty()){
      state.put("priorColumns",JSONArray(priorColumns.toList()))
      val current=area(state,nodes.mapTo(mutableSetOf()){it.id})?:return
      val groups=state.getJSONArray("scrollAreas")
      state.put("priorColumnsArea",(0 until groups.length()).single{groups.getJSONObject(it)===current}+1)
    }
  }
  private fun identity(node:Control)=node.copy(id=0,bounds="",context="",imeSearch=if(node.kind=="search")"" else node.imeSearch)
  private fun shape(page:ObservedPage)=listOf(page.selectedTabs,page.headings,triedQueries.size,
    page.nodes.map{identity(it).hashCode()}.sorted()).hashCode()

  // Only a continuation of this exact read inherits receipts.
  // A new request with identical text or the next objective has a new owner.
  @Synchronized fun afterPause(owner:Any)=PageProgress(owner).also{next->
    if(readOwner===owner){
      next.retries=retries
      next.searches=searches.receipts()
      next.appSearch=appSearch.receipts()
      next.triedQueries.addAll(triedQueries)
    }
  }

  @Synchronized fun clear(){
    points.clear()
    history.clear()
    posts.clear()
    appSearch=PostSearchLink()
    searches=PostAttempts()
    versionHint=null
    postQuery=null
    clarification=null
    ineffective.clear()
    exhaustedScrolls.clear()
    missedScrolls.clear()
    horizontalWindow=null
    horizontalMisses=0
    clearColumns()
    results.clear()
    retries=Retries()
    observation=null
    triedQueries.clear()
    declined.clear()
    recentQueries.clear()
    resetAttempt()
  }
  val navigation=NavigationHint()
  private fun resetAttempt(keepNavigation:Boolean=false){
    if(!keepNavigation)navigation.clear()
    scrollFocus.reset()
    pending=null
    navigationCorrection=false
    horizontalRoute=false
    offeredSimpleScroll=false
    failures=0
    repaired.clear()
    alternativeOffered.clear()
    rejectedThisTurn.clear()
    considered=null
    waited=null
    reconsidered=false
    reconsideredThisTurn=false
    returnAvailable=false
    returnSuggested=false
    searchCorrection=false
    readRoute=false
    explore=false
    suggested=false
    requestedFrame=false
    readOnly=false
    imageAvailable=false
    lastImage=null
    publicEdit=false
    reviewed=null
    routes=emptySet()
    alternatives=emptySet()
    leadState=0
    feedback=SearchFeedback.UNKNOWN
  }
  // Keep one small, unresolved outcome across waits and image requests.
  // Only observed progress can close it. Never retain a rejected input,
  // screen coordinates or an old element number as a future target.
  private fun failed(message:String,target:String="",app:String=""){
    navigation.clear()
    pending?.remove("unresolved")
    val record=JSONObject().put("step",message).put("unresolved",true)
    if(target.isNotBlank())record.put("target",ScreenPrivacy.scrub(target).take(60))
    if(app.isNotBlank())record.put("current",app)
    if(++failures>1)record.put("failures",failures)
    if(history.size>=3)history.removeFirst()
    history.addLast(record)
    pending=record
    navigationCorrection=false
  }
  @Synchronized fun discarded(step:Decision){
    step.visual?.let{return discarded(it.step)}
    navigation.clear()
    points.discard()
    proposal=null
    if(step.type !in setOf("tap","scroll","type","open","done","back","search"))return
    reversal.clear()
    publicEdit=false
    if(history.lastOrNull()?.optString("step")=="planned "+step.type)history.removeLast()
    failed("page changed before "+step.type+", not executed")
  }
  // A transient refusal gets a fresh observation. A repeated refusal
  // retires that direction on that content only, without crediting a move.
  @Synchronized fun retryDispatch(step:Decision,page:ObservedPage?):Boolean{
    val horizontal=step.type=="scroll" && page?.nodes?.singleOrNull{it.id==step.id}?.horizontalScroll==true
    val window=if(horizontal && page!=null){
      val owner=PageDispatch.HorizontalWindow(page)
      if(horizontalMisses>=3 || !owner.accepts(page))return false
      owner
    }else null
    val route=page?.let{VisibleNavigation.readScroll(it,step)}
    if(route!=null && route in exhaustedScrolls || !retry())return false
    horizontalWindow=window
    if(window!=null)horizontalMisses++
    discarded(step)
    if(route!=null){
      val direction=page.nodes.single{it.id==step.id}.kind
      val repeated=!missedScrolls.add(route)
      if(repeated)exhaustedScrolls.add(route)
      pending?.put("step","scroll $direction not executed. "+if(repeated)
        "This direction is unavailable here. Choose another route or read the available evidence."
        else if(step.smallScroll)"The short swipe was unavailable. Check the new controls and consider a native page scroll or a different route."
        else "Check the new controls, axis and distance before choosing a route.")
    }
    return true
  }
  @Synchronized fun progressed(before:ObservedPage,step:Decision,after:ObservedPage,confirmedRead:Boolean=false){
    val next=confirmedRead && navigation.observed(before,step,after)
    progress(step,next)
    points.moved(before,step,after)
    rememberColumns(before,step,after)
    if(step.type=="tap"){
      results.observed(before,step,after)
      if(results.options(after).size<after.nodes.size)
        failed("Changing the selection added no new results. Read a source, scroll, or refine the query.")
    }
  }
  @Synchronized fun progressed(step:Decision)=progress(step,false)
  private fun progress(step:Decision,keepNavigation:Boolean){
    if(step.type=="scroll" || step.type=="tap" || step.type=="open")horizontalMisses=0
    if(step.type!="scroll")points.clear()
    if(step.type!="scroll")reversal.clear()
    if(step.type!="tap")results.clear()
    pending?.remove("unresolved")
    if(publicEdit && step.type=="type" && step.value.length in 1..120 &&
        ScreenPrivacy.scrub(step.value)==step.value && triedQueries.add(PublicQuery.attemptKey(step.value))){
      if(recentQueries.size>=6)recentQueries.removeFirst()
      recentQueries.addLast(step.value)
    }
    resetAttempt(keepNavigation)
    history.lastOrNull()?.takeIf{it.optString("step")=="planned "+step.type}
      ?.put("step","observed change after "+step.type)
  }

  @Synchronized fun tried(value:String)=PublicQuery.attemptKey(value) in triedQueries || appSearch.attempted(value)
  // A confirmed edit without a submit control isn't a dispatched query.
  // Allow the exact text via a different, verified route once. Never reuse
  // a submitted term, an uncertain attempt or a previously launched link.
  @Synchronized fun canSearch(page:ObservedPage,goal:String,value:String)=
    appSearch.permits(page,goal,value) && !searches.tried(value) && (!tried(value) || appSearch.unsent(value))
  @JvmOverloads @Synchronized fun searchMiss(uncertain:Boolean=false):Boolean{
    if(!retry())return false
    val status=if(uncertain)"search attempt unconfirmed" else "search submitted once"
    replaceProposal("tap","$status, no new result. Change the query or route, do not submit it again")
    return true
  }
  @Synchronized fun visualMiss():Boolean{
    if(!retry())return false
    replaceProposal("tap","Visual navigation attempted once. No change verified. Check other routes, do not repeat.")
    return true
  }

  /** An empty public search field after a settled read permits a different
   * proposal, not another write of the same text. A populated or replaced
   * field never grants editing rights through this recovery path. */
  @Synchronized fun editMiss(before:ObservedPage,step:Decision,now:ObservedPage,goal:String,enteredId:Int?):Boolean{
    if(step.type!="type" || !publicEdit || replansLeft==0 || !PostNavigation.safe(before) ||
       !PostNavigation.safe(now) || before.app!=now.app || before.window!=now.window ||
       !PublicQuery.supports(now.app,goal) || !PublicQuery.allowed(now.app,goal,step.value))return false
    val field=before.nodes.singleOrNull{it.kind=="search"}?:return false
    val current=now.nodes.singleOrNull{it.kind=="search"}?:return false
    if(field.id!=step.id || current.id!=enteredId || field.context.isNotEmpty() || current.context.isNotEmpty() ||
       !PostResultPage.editField(field) || !PostResultPage.editField(current) ||
       field.key!=current.key || field.role!=current.role || !triedQueries.add(PublicQuery.attemptKey(step.value)))return false
    if(!retry())return false
    publicEdit=false
    replaceProposal("type","search text not confirmed. Choose a different query or another route, do not repeat the edit")
    pending?.put("unconfirmedQuery",step.value)
    return true
  }

  // Request a new observation, not a replay of an old action. Rejection
  // hints are a closed vocabulary, never the raw response or bad input.
  @Synchronized fun repair(error:Throwable?):Boolean{
    val issue=(error as? Rejected)?.issue?:return false
    if(!rejectedThisTurn.add(issue))return false
    val key=issue to observation
    val navigationIssue=readOnly && issue in setOf(Issue.FORMAT,Issue.KIND,Issue.TARGET)
    // Once the regular correction failed, change the response format
    // once for this read. Only the next observation can provide choices.
    val simplify=navigationIssue && horizontalRoute && navigationCorrection && !offeredSimpleScroll
    val hint=when{
      simplify->"Choose a current scroll option by its exact key or use another available route."
      horizontalRoute && offeredSimpleScroll && navigationIssue->return false
      repaired.add(key)->issue.hint
      else->{
        val next=hint(alternatives)?:return false
        if(!alternativeOffered.add(key))return false
        next
      }
    }
    if(!retry())return false
    if(simplify)offeredSimpleScroll=true
    failed("proposal not executed: "+hint)
    navigationCorrection=navigationIssue
    return true
  }

  // A reply with an actual source permits one more look at a question the
  // user just answered. It does not authorize an action, login or grant.
  fun revisit(state:JSONObject,reason:Any?,value:String):Boolean{
    val last=state.optJSONObject("clarification")?:return false
    if(reason!=null && reason!=NOT_FOUND && reason!="user")return false
    if(reason=="user" && !sameQuestion(last,value))return false
    val evidence=state.optJSONArray("evidence")?:return false
    return (0 until evidence.length()).any{evidence.getJSONObject(it).optInt("step")==last.optInt("step")}
  }
  private fun sameQuestion(last:JSONObject,value:String)=value.isNotBlank() &&
    ScreenPrivacy.scrub(value.trim().take(140))==last.optString("question")
  @Synchronized fun answeredAgain(step:Decision)=step.type=="ask" && step.reason==REVISIT &&
    reconsidered && clarification?.let{sameQuestion(it,step.value)}==true
  // Never infer authorization from the question or the user's free text.
  @Synchronized fun reconsider(ask:Decision):Boolean{
    if(ask.reason==CONTROL_GAP && !explore)return false
    if(ask.type!="ask" || ask.reason !in setOf(CONTROL_GAP,NOT_FOUND,REVISIT,PostNavigation.GAP,PostNavigation.UNCLEAR) ||
       replansLeft==0)return false
    val suggest=(ask.reason==NOT_FOUND || ask.reason==CONTROL_GAP) && explore
    if(suggest && suggested)return false
    val current=if(ask.reason==PostNavigation.GAP)Review(routes,feedback,lastImage!=null,versionHint?.version,leadState) else null
    // An image can answer a question about layout without finding the post.
    // Replan on that new observation or new search feedback. Repeating the
    // same question on the same observation cannot manufacture progress.
    val onlyReturn=current?.routes?.singleOrNull()==SearchRoute.RETURN
    // A fresh model response can still confuse a direct lookup with a tap.
    // Correct that specific mismatch once, only while the route is live.
    // Never synthesize an action or reuse text from a handoff as its query.
    val correctSearch=current!=null && reviewed==current && !reconsideredThisTurn && !searchCorrection &&
      (SearchRoute.APP in alternatives || SearchRoute.QUERY in alternatives) &&
      feedback!=SearchFeedback.LOADING && PostNavigation.missingControl(ask.value)
    val offerReturn=current!=null && reviewed==current && !onlyReturn &&
      !correctSearch && returnAvailable && !returnSuggested && !reconsideredThisTurn && feedback!=SearchFeedback.LOADING
    if(reconsidered && !offerReturn && !correctSearch){
      if(ask.reason==NOT_FOUND || ask.reason==CONTROL_GAP){
        if(observation==null || observation==considered)return false
      }else if(reviewed==null || reviewed==current ||
        current?.routes.isNullOrEmpty() && !(current?.image==true && reviewed?.image==false && imageAvailable))return false
    }
    if(!retry())return false
    considered=observation
    reviewed=current
    reconsidered=true
    reconsideredThisTurn=true
    if(correctSearch)searchCorrection=true
    if(suggest)suggested=true
    if(offerReturn || onlyReturn)returnSuggested=true
    val hint=when(ask.reason){
      REVISIT->"Check the user's reply against the original goal and cited observations. Do not repeat an answered question or assume extra requirements. If still blocked ask only for the missing detail."
      PostNavigation.UNCLEAR->"Missing ask.reason. Check current evidence and controls. Choose a new route or specify not_found, auth, restricted or user."
      PostNavigation.GAP->if(correctSearch){
        if(SearchRoute.APP in alternatives)"appSearch is a direct read in the requested source. It needs no control id. Choose search with your own public query, or another verified route."
        else "The current searchProgress.typeQuery identifies a writable search field. Check the current controls before choosing a new action."
      }else if(offerReturn)backHint
        else if(feedback==SearchFeedback.LOADING)"Search results are loading. Observe the settled page before deciding."
        else hint(routes)?:"Post evidence missing. Reconsider current controls, recovery and allowed image before reporting not_found."
      else->if(suggest)"No detail here. Check current readOptions against the goal for a different route before asking."
        else "evidence missing, try another available route before asking"
    }
    replaceProposal("ask",hint)
    return true
  }

  @Synchronized fun returnMiss():Boolean{
    if(!retry())return false
    replaceProposal("back","no verified return to the search page, do not repeat back")
    return true
  }
  @Synchronized fun appSearchMiss():Boolean{
    appSearch.missed()
    if(!retry())return false
    replaceProposal("search","X did not confirm this search. Check the current page and use another route or a different query")
    return true
  }

  // Use the already encoded JPEG, without keeping any pixels. A failed
  // network request does not consume this observation.
  fun fingerprint(jpeg:ByteArray):ByteArray=MessageDigest.getInstance("SHA-256").digest(jpeg)
  @Synchronized fun seenImage(hash:ByteArray)=lastImage?.contentEquals(hash)==true
  @Synchronized fun answeredImage(hash:ByteArray){
    if(readOnly && !seenImage(hash))imageAvailable=true
    lastImage=hash.copyOf()
  }

  /** Only offer a new route when a passive navigation action had no
   * observable effect. Never replay an edit on a timeout. */
  @Synchronized fun unchanged(before:ObservedPage,step:Decision,now:ObservedPage,submitted:VisibleQuery?=null):Boolean{
    points.discard()
    reversal.clear()
    if(step.type !in setOf("tap","scroll") || before.blocked || now.blocked ||
      before.hasDraft || now.hasDraft || before.hasEditor || now.hasEditor ||
      now.nodes.any{it.kind=="search" && it.context.isNotEmpty() && (submitted?.spent!=true || !submitted.matches(now,it))} ||
      now.changedSince(before,step))return false
    val target=before.nodes.singleOrNull{it.id==step.id}?:return false
    // A banner can change while the chosen list stays put. Retire only
    // that list, direction and content, never its sibling or reverse route.
    if(step.type=="scroll" && target.scrollDirection && now.sameReadSurface(before) &&
        before.positions.isNotEmpty() && now.positions.isNotEmpty()){
      val current=now.nodes.singleOrNull{it.copy(id=target.id)==target}
      val route=VisibleNavigation.readScroll(before,target)
      if(route!=null && current!=null){
        val here=VisibleNavigation.readScroll(now,current)
        if(here!=null)return stalledScroll(here)
      }
    }
    if(!now.unchangedExceptIds(before))return false
    val key=identity(target)
    if(!(target.kind=="tap" || target.scrollDirection) || !target.navigationSafe(now.app) ||
      now.nodes.count{identity(it)==key}!=1 || replansLeft==0 ||
      !ineffective.add(Miss(now.app,now.window,shape(now),key)))return false
    if(!retry())return false
    // Replace the proposed step, including its potentially long duplicate
    // observation, with a short outcome. Never discard a contact identity.
    history.lastOrNull()?.let{last->
      if(!last.has("contactRows") && last.optString("step")=="planned "+step.type &&
        last.optString("target")==ScreenPrivacy.scrub(target.label))history.removeLast()
    }
    val name=target.label.ifBlank{target.key.ifBlank{target.kind}}
    failed("no visible change after "+step.type,name,now.app)
    return true
  }
  // The reduced tree in AgentPlanner cannot establish a transition.
  @Synchronized fun liveOptions(page:ObservedPage):List<Control>{
    val offered=results.options(page)
    if(exhaustedScrolls.isEmpty())return offered
    return offered.filterNot{VisibleNavigation.readScroll(page,it)?.let(exhaustedScrolls::contains)==true}
  }
  // The loop guard refused this proposal before dispatch. Retire only
  // this direction on the same content, never a whole list or application.
  @Synchronized fun stalledScroll(key:Int):Boolean {
    if(replansLeft==0 || !exhaustedScrolls.add(key))return false
    if(!retry())return false
    replaceProposal("scroll","Repeated scroll found no new content. Read the available evidence or choose a different route.")
    return true
  }
  @Synchronized fun options(page:ObservedPage)=if(ineffective.isEmpty())page.nodes else {
    val key=shape(page)
    page.nodes.filterNot{Miss(page.app,page.window,key,identity(it)) in ineffective}
  }
  /** The feed behind a search tab can refresh without ever exposing an
   * editor. When the loop detector rejects that same tab, retire only
   * this control on this layout. Other search inputs and routes survive. */
  @Synchronized fun stalledEntry(page:ObservedPage,step:Decision,goal:String):Boolean {
    if(step.type!="tap" || !PostNavigation.safe(page) || !PublicQuery.supports(page.app,goal) ||
       page.nodes.any{it.kind=="search" || it.imeSearch.isNotEmpty()} ||
       replansLeft==0)return false
    val node=page.nodes.singleOrNull{it.id==step.id}?:return false
    if(!VisibleNavigation.searchEntry(page.app,node) || !node.navigationSafe(page.app))return false
    val key=identity(node)
    if(!ineffective.add(Miss(page.app,page.window,shape(page),key)))return false
    if(!retry())return false
    replaceProposal("tap","Repeated search entry did not reveal an editor. Use another available route, never ask the user to perform the search")
    return true
  }
  private fun replaceProposal(type:String,note:String){
    if(history.lastOrNull()?.optString("step")=="planned "+type)history.removeLast()
    failed(note)
  }
  // A verification miss counts against the shared budget. Two unsupported
  // answers may end a dead end, but cannot exhaust a still-live route.
  @Synchronized fun inconclusive(review:TaskEvidence.Review):Boolean{
    if(review.missing.isEmpty() || !review.retry && !readRoute && !imageAvailable)return false
    return inconclusive(review.missing)
  }
  @Synchronized fun inconclusive(missing:List<Int> = emptyList()):Boolean{
    if(!retry())return false
    val steps=if(missing.isEmpty())"" else " for steps "+missing.joinToString(",")
    val hint=when{
      readRoute->hint(alternatives)?:"Choose another available read action before reporting completion again."
      imageAvailable->"Recheck the current text and authorized image. Only cite matching evidence."
      else->"find matching evidence or another route"
    }
    replaceProposal("done","result not verified"+steps+", "+hint)
    return true
  }
  @Synchronized fun add(state:JSONObject,step:String,target:String=""){
    proposal=null
    publicEdit=step=="planned type" && state.optBoolean("publicSearch")
    val snapshot=JSONObject().put("step",step).put("target",ScreenPrivacy.scrub(target).take(140))
    // Full structured identity evidence stays available for the contact
    // review. Ordinary navigation needs only the recent, relevant facts.
    val contact=state.has("contactRows") || state.has("selected") || state.has("contactPage")
    var budget=(if(contact)6400 else 1100)-snapshot.toString().length
    for(k in listOf("query","contactRows","selected","header","headerLines","rememberedRow",
        "current","contactPage","visibleText","ocr","size","windowBounds","labels","controls","inspect")){
      if(!state.has(k))continue
      if(!contact && k in setOf("controls","labels","size","windowBounds","inspect"))continue
      val value=state.get(k)
      val compact=if(!contact && value is String)value.take(if(k=="visibleText")600 else 220) else value
      val cost=k.length+4+if(compact is String)JSONObject.quote(compact).length else compact.toString().length
      if(cost<=budget){
        snapshot.put(k,compact)
        budget-=cost
      }
    }
    if(history.lastOrNull()?.toString()==snapshot.toString())return
    if(history.size>=3)history.removeFirst()
    history.addLast(snapshot)
  }
  @Synchronized fun include(state:JSONObject){
    if(state.optBoolean("publicSearch") && recentQueries.isNotEmpty())state.put("triedQueries",JSONArray(recentQueries))
    if(replansLeft<AgentContext.MAX_REPLANS)state.put("replansLeft",replansLeft)
    val issue=pending
    val records=if(issue!=null && history.none{it===issue})listOf(issue)+history.toList().takeLast(2) else history
    if(records.isNotEmpty())state.put("pastPages",JSONArray(records.map{record->
      val copy=JSONObject(record.toString())
      if(!state.optBoolean("publicSearch"))copy.remove("unconfirmedQuery")
      for(field in listOf("visibleText","ocr","labels","controls","inspect")){
        if(state.has(field) && copy.has(field) && state.opt(field).toString()==copy.opt(field).toString())copy.remove(field)
      }
      copy
    }))
  }

  // Controls here are the *offered* controls for this observation. Retain
  // route categories and a local comparison hash, never a reusable id or action.
  @JvmOverloads @Synchronized fun includeSearch(state:JSONObject,page:ObservedPage,goal:String,nodes:List<Control>,
                                               foreground:Boolean=false,needsEvidence:Boolean=true){
    routes=emptySet()
    alternatives=emptySet()
    leadState=0
    feedback=page.searchFeedback
    val progress=searches.feedback(page,goal)?:return
    val taps=nodes.filter{it.kind=="tap" && !it.selected && it.navigationSafe(page.app)}
    val submissions=taps.filter{VisibleNavigation.searchAction(it.imeSearch) || it.title=="Submit search"}
    val reopen=taps.singleOrNull{it.title=="Edit search"}
    val field=nodes.singleOrNull{it.kind=="search"}?.takeIf{!it.inCollection && it.context.isEmpty()}
    val entry=if(submissions.isEmpty() && reopen==null && field==null && feedback!=SearchFeedback.LOADING &&
       nodes.none{it.kind=="search"} && PostExcerpt.scoped(page,goal))
      taps.singleOrNull{VisibleNavigation.searchEntry(page.app,it) && VisibleNavigation.permits(page,it,goal)}
    else null
    val sorts=taps.filter{VisibleNavigation.resultTab(it,page.app)}
    val scrolls=nodes.filter{it.scrollDirection && !it.horizontalScroll && it.navigationSafe(page.app)}
    val cards=PostExcerpt.cards(page,goal)
    val earlier=searches.previous(page,goal,cards)
    val leads=cards.map{it.lead}
    // Renumbering or reordering controls is not progress. A new direction,
    // visible sort option or submit route changes what the model can try.
    leadState=31*(leads+earlier).map{it.author to it.text}.toSet().hashCode()+
      (sorts+scrolls+submissions).map{identity(it).hashCode()}.sorted().hashCode()
    val results=cards.any{it.control!=null} && PostExcerpt.results(page,goal)
    val open=cards.mapNotNull{it.control}.filter{it in taps && (results || it.section==PostExcerpt.RESULT_CARD)}
    val link=!foreground && feedback!=SearchFeedback.LOADING && appSearch.available(page,goal)
    if(link)progress.put("appSearch",true)
    // A prior tool call is a lead, never an automatically generated query.
    if(needsEvidence && (field!=null || link) && submissions.isEmpty() && feedback!=SearchFeedback.LOADING &&
        !progress.has("enteredOnly") && PostExcerpt.scoped(page,goal)){
      postQuery?.takeIf{term->
        !tried(term) && !searches.tried(term) &&
          appSearch.unconfirmed(goal).none{PublicQuery.key(it)==PublicQuery.key(term)} &&
          PostSearchLink.valid(page,goal,term) && (!link || appSearch.permits(page,goal,term))
      }?.let{progress.put("queryOption",it)}
    }
    if(!foreground)appSearch.unconfirmed(goal).takeIf{it.isNotEmpty()}?.let{progress.put("unconfirmedLinks",JSONArray(it))}
    if(cards.isNotEmpty())progress.put("visiblePosts",JSONArray(cards.map{card->
      card.lead.summary().apply{card.control?.takeIf{it in open}?.let{put("openPost",it.id)}}
    }))
    if(earlier.isNotEmpty())progress.put("priorPosts",JSONArray(earlier.map{it.summary()}))
    fun offer(name:String,node:Control?){if(node!=null)progress.put(name,node.id)}
    offer("editSearch",reopen)
    offer("searchEntry",entry)
    offer("typeQuery",field)
    fun choices(single:String,multiple:String,items:List<Control>){
      if(items.size>1)progress.put(multiple,JSONArray(items.map{it.id}))
      else offer(single,items.singleOrNull())
    }
    choices("submitSearch","submitOptions",submissions)
    choices("changeSort","sortOptions",sorts)
    choices("moreResults","scrollOptions",scrolls)
    if(feedback!=SearchFeedback.LOADING)routes=buildSet{
      if(submissions.isNotEmpty())add(SearchRoute.SUBMIT)
      if(open.isNotEmpty())add(SearchRoute.READ)
      if(link)add(SearchRoute.APP)
      if(reopen!=null)add(SearchRoute.REOPEN)
      if(field!=null)add(SearchRoute.QUERY)
      if(entry!=null)add(SearchRoute.ENTRY)
      if(sorts.isNotEmpty())add(SearchRoute.SORT)
      if(scrolls.isNotEmpty())add(SearchRoute.MORE)
    }
    alternatives=if(needsEvidence)routes else setOf(SearchRoute.EVIDENCE)
    if(reviewed!=null && routes.isNotEmpty()){
      progress.put("replan",true)
      if(lastImage!=null)state.put("allowImage",false)
    }
    state.put("searchProgress",progress)
  }
  companion object {
    private val missingEntry=Regex("""(?i)(?:没有|无可用|未找到|看不到|找不到|未发现|无法|\b(?:no|missing|cannot)\b).{0,36}(?:入口|详情页|控件|\b(?:entry|details?|control|button)\b)""")
    private val userInput=Regex("""(?i)登录|注册|权限|授权|隐私|密码|验证|接管|解锁|账号|账户|选择|同意|确认|哪|是否|提供|补充|[?？]|\b(?:login|log in|sign in|access|permission|grant|private|restricted|password|verify|choose|confirm|which|unlock|provide|take over)\b""")
    fun limit(english:Boolean)=if(english)"The automatic retry limit was reached. The result is still unverified."
      else "已用完本次任务的自动重试次数，结果仍未核实。"
    const val NOT_FOUND="not_found"
    const val CONTROL_GAP="missing_control"
    private val missingControl=Regex("""(?i)(?:没有|无可用|未找到|未提供|看不到|找不到|未发现|缺少|无法|不可用|\b(?:no|missing|cannot|can't|unable to|could not)\b).{0,48}(?:入口|按钮|控件|输入框|搜索框|搜索栏|可点击|可操作|可输入|\b(?:entry|controls?|buttons?|search (?:bar|box|field)|input field|clickable|tappable)\b)|(?:入口|控件|搜索框|输入框|按钮|search (?:bar|box|field)).{0,18}(?:不可用|未显示|无法点击|不可点击|不可见|不存在|not available|not visible)""")
    private fun needsUser(text:String)=userInput.containsMatchIn(text) || PublicWeb.looksRestricted(text) ||
      ScreenPrivacy.sensitiveCaption.containsMatchIn(text)
    fun controlGap(reason:Any?,text:String):Boolean{
      if(reason!=null && reason !in setOf(CONTROL_GAP,NOT_FOUND,"user"))return false
      if(needsUser(text))return false
      return reason==CONTROL_GAP || missingControl.containsMatchIn(text)
    }
    const val REVISIT="read_reply"
    const val GUIDE="""clock 是手机读取的当地时间，用它理解相对日期，不代替资料自身的日期。结合目标、已有依据和 pastPages 判断还缺什么。replansLeft 表示剩余纠错机会，不必用尽。编号仅限当前页。unresolved 表示尚未解决，not executed 表示尚未执行，no visible change 表示已操作但没看到变化。每次从当前 controls、已有证据和授权工具自行选择能补上缺口的一步。对照前后观察判断效果，保留已完成部分。无进展时换方法，不重复无效动作，不要求用户代查。sameImage 表示已看过相同画面，本轮只提供文字。若仅缺页面证据，先换入口、核对其他证据或按授权看图。仍未找到时才返回 {"type":"ask","reason":"not_found","value":"已核实和仍缺的依据"}。不要输出思维过程。"""
  }
}
