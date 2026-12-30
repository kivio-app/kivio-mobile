package app.kivio.agent

import org.json.JSONObject

/** One model-selected lookup. An Android search is an alternative to typing
 * the same name. Opening the app or dispatching the query proves no result. */
internal class LookupProgress {
  var visitSample:ObservedPage?=null
  private var issued:SearchSubject?=null
  private var owner:SearchSubject?=null
  private var serial=0L
  @Volatile private var active:LookupTurn?=null
  private val outcomes=ArrayDeque<JSONObject>()
  private fun record(step:String,status:String,issue:PageProgress.Issue?=null){
    if(outcomes.size>=AgentContext.MAX_REPLANS)outcomes.removeFirst()
    outcomes.addLast(JSONObject().put("observationId",serial).put("tool",step).put("result",status)
      .apply{if(issue!=null)put("executed",false).put("code",issue.name).put("reason",issue.hint)})
  }
  private var routes:LookupRoutes?=null
  private var verifiedParent=false
  private var query:String?=null
  private var switched=false
  private var directOffered=false
  private var unavailable:Gap?=null

  // Retrying a failed observation never replays a gesture. One fresh
  // observation is sufficient for the same unavailable service and page.
  @Synchronized fun retryModel(turn:LookupTurn,page:ObservedPage):Boolean {
    if(active!==turn || !turn.target.owns(page.app))return false
    val current=gap(page,turn.target.name)
    if(unavailable==current)return false
    unavailable=current
    record("observe","model_unavailable")
    return true
  }
  private data class Gap(val app:String,val window:Int,val tabs:Set<String>,val query:String?,
                         val result:SearchFeedback,val matching:Boolean)
  private val gaps=mutableSetOf<Gap>()
  private val reviews=mutableSetOf<Gap>()
  private val broadened=mutableSetOf<Gap>()
  private var checkingUntil=0L
  private var scrolls=0
  private var scansWithoutLead=0
  private var phase:Pair<String,Int>?=null
  private var tried=false
  private var observed=false
  private var failures=0

  // One observation can fail in different layers. Changing the error code
  // must not restart the whole retry budget on an unchanged app lookup.
  fun retryObservation():Boolean=++failures<=2

  // Terminal failure only, called when the normal retry budget runs out.
  // A later page can contain an editor. Never inspect it or re-authorize it.
  fun exhaustedRead(page:ObservedPage,goal:String):Boolean {
    val binding=issued?:return false
    return !binding.playback && binding.matches(page.app,goal,binding.name) &&
      observed && checkingUntil==0L && page.window>=0 && !page.blocked && !page.idleReply &&
      page.searchFeedback!=SearchFeedback.LOADING
  }

  // One inspection of one native window. Some apps restore a results page
  // with an unlabelled field showing the old query. The field and list must
  // share a search panel and the list must actually be below the field.
  class Results {
    private var field=-1
    private var bottom=0
    private var parents=IntArray(0)
    private data class ListBox(val root:Int,val parent:Int,val top:Int)
    private val lists=mutableListOf<ListBox>()
    fun editor(container:Int,edge:Int,focused:Boolean,inList:Boolean,input:Int,path:IntArray=IntArray(0)){
      if(edge<=0 || focused || inList || input!=0 && !SearchOpening.plainText(input))return
      field=container
      bottom=edge
      if(container==0 && input==0)parents=path
    }
    fun list(container:Int,top:Int,parent:Int=0){
      lists.add(ListBox(container,parent,top))
    }
    fun passive(editors:Int):Boolean {
      if(editors!=1 || field<0)return false
      // Android may flatten layout-only nodes. In that case the immediate
      // parent of the tagged search list must enclose the anonymous editor.
      // Window root alone, unrelated panes or competing lists cannot qualify.
      val list=lists.singleOrNull()?:return false
      return list.root==field && list.top>=bottom &&
        (field>0 || list.parent>1 && list.parent in parents)
    }
  }

  fun offer(page:ObservedPage):Boolean {
    if(tried || page.window<0 || page.blocked || page.idleReply || page.lookupEcho!=null)return false
    if(page.hasEditor || page.hasDraft)return page.hasEditor && page.hasDraft && page.passiveSearchResults &&
      page.nodes.none{it.kind=="search"} && page.nodes.any{it.inCollection}
    return page.nodes.none{it.kind=="search" && it.context.isNotEmpty()}
  }

  fun dispatch(binding:SearchSubject,page:ObservedPage,goal:String,value:String,now:Long,start:()->Boolean):Boolean {
    if(!offer(page) || owner?.sameRequest(binding)==false || !binding.matches(page.app,goal,value))return false
    tried=true
    if(!start()){record("search","unavailable");return false}
    sent(binding,value,now)
    return true
  }

  private fun sent(binding:SearchSubject,value:String,now:Long){
    active=null
    record("search",if(switched)"alternate_sent" else "sent")
    owner=binding
    issued=binding
    routes=LookupRoutes(binding,value)
    query=value
    observed=false
    scrolls=0
    scansWithoutLead=0
    failures=0
    checkingUntil=now+3500
  }

  fun echo(app:String,goal:String,value:String)=value.takeIf{
    it==query && issued?.let{request->request.matches(app,goal,request.name)}==true
  }

  // A result belongs to the active query, not merely to an app in which
  // results were seen earlier. Never retry across a focus or panel change.
  private fun result(page:ObservedPage):Boolean {
    val term=query?:return false
    return page.lookupEcho==term && readable(page) &&
      (page.searchFeedback==SearchFeedback.EMPTY || observed && page.nodes.any{it.inCollection})
  }

  private fun readable(page:ObservedPage)=checkingUntil==0L && issued?.owns(page.app)==true &&
    (page.lookupEcho==null || page.lookupEcho==query) && safeView(page)
  private fun safeView(page:ObservedPage)=page.window>=0 &&
    !page.hasEditor && !page.hasDraft && !page.blocked && !page.idleReply &&
    page.searchFeedback!=SearchFeedback.LOADING && !ScreenPrivacy.shouldHideImage(page) &&
    page.text.none(ScreenPrivacy.sensitiveCaption::containsMatchIn)

  private fun sameResults(before:ObservedPage,now:ObservedPage)=
    before.window==now.window && before.app==now.app && before.viewport==now.viewport &&
      before.selectedTabs==now.selectedTabs && before.searchFeedback==now.searchFeedback &&
      result(before) && result(now)

  // A possible match should get a closer look. Loose matching can veto a
  // retry, but can never authorize a click or attest to a result.
  fun clue(page:ObservedPage,name:String):Boolean {
    val key=PublicQuery.attemptKey(name)
    fun related(value:String)=PublicQuery.attemptKey(value).contains(key)
    // ClickService puts editable text only in lookupEcho. The very same
    // string in a passive label is a new lead, still subject to TaskEvidence.
    return page.text.any(::related) || page.detailLabels.any(::related) ||
      page.entries.any(::related) || page.headings.any(::related) ||
      page.nodes.any{it.inCollection && it.kind!="search" && related(it.label)} ||
      page.rows.any{row->row.any(::related)}
  }

  // Compare two live observations across a model inspection or a browse.
  // A different set of unrelated items still has the same missing target.
  // A sparse tree is inconclusive and may need visual inspection.
  fun stableMiss(before:ObservedPage,now:ObservedPage,goal:String):Boolean {
    val binding=issued?:return false
    if(!binding.matches(now.app,goal,binding.name) || !sameResults(before,now))return false
    fun absent(page:ObservedPage)=!clue(page,binding.name) &&
      (page.searchFeedback==SearchFeedback.EMPTY || page.nodes.any{it.inCollection && it.label.isNotBlank()})
    return absent(before) && absent(now)
  }

  // A missing result doesn't invalidate a model-selected route. This only
  // defers fallback. Normal live dispatch and evidence checks still apply.
  fun stalled(before:ObservedPage,now:ObservedPage,goal:String,d:Decision?):Boolean {
    if(!stableMiss(before,now,goal))return false
    val walk=routes?:return true
    return when(d?.type){
      "scroll"->!walk.advances(before,now)
      "tap"->before.nodes.singleOrNull{it.id==d.id}?.let{it in now.nodes && walk.untried(now,it)}!=true
      else->true
    }
  }

  fun reconsider(before:ObservedPage,now:ObservedPage,goal:String,menu:List<Control>)=
    stableMiss(before,now,goal) && routes?.hasLead(now,menu.filter{it in before.nodes && it in now.nodes})==true &&
      reviews.add(gap(now,issued!!.name))

  // One grounded index is available to the model. No free-form typing.
  private fun branch(page:ObservedPage)=observed && readable(page) &&
    routes?.onBranch(page)==true && page.nodes.none{it.kind=="search" && it.context.isNotEmpty()}

  fun nextQuery(page:ObservedPage,goal:String):String? {
    val binding=issued?:return null
    if(switched || verifiedParent || query!=binding.name || !binding.matches(page.app,goal,binding.name) ||
        !(result(page) || branch(page)) || clue(page,binding.name))return null
    return binding.alternate()
  }

  // A verified transition off the list can preserve the option in the
  // same window. An unrelated app surface never inherits it.
  private fun retryScope(before:ObservedPage,now:ObservedPage)=sameResults(before,now) ||
    branch(before) && branch(now) && before.window==now.window && before.viewport==now.viewport &&
      before.selectedTabs==now.selectedTabs && now.unchangedExceptIds(before)

  fun pick(page:ObservedPage,goal:String,proposal:JSONObject):Decision? {
    val value=nextQuery(page,goal)?:return null
    if(proposal.opt("type")!="search" || proposal.keys().asSequence().any{it!="type" && it!="value"} ||
        proposal.has("value") && proposal.opt("value")!=value)return null
    return Decision("search",value=value,reason="lookup")
  }
  fun selected(before:ObservedPage,now:ObservedPage,goal:String,d:Decision)=
    d.type=="search" && d.reason=="lookup" && d.value.isNotBlank() && nextQuery(before,goal)==d.value &&
      nextQuery(now,goal)==d.value && retryScope(before,now)

  // Consume the route before crossing the OS boundary.
  fun retryQuery(binding:SearchSubject,goal:String,before:ObservedPage,now:ObservedPage,
                 at:Long,start:(String)->Boolean):Boolean {
    if(switched || verifiedParent || issued?.sameRequest(binding)!=true || query!=binding.name ||
       !binding.matches(now.app,goal,binding.name) || !retryScope(before,now))return false
    val value=binding.alternate()?:return false
    switched=true
    if(!start(value)){record("search","unavailable");return false}
    sent(binding,value,at)
    return true
  }

  // Report the parent only after two independent native reads. It cannot
  // serve as proof for the child or imply an exhaustive negative result.
  fun noteDetail(before:ObservedPage,now:ObservedPage,goal:String){
    val binding=issued?:return
    val parent=binding.creator?:return
    if(verifiedParent || !binding.matches(now.app,goal,binding.name) || !branch(before) ||
        !branch(now) || before.window!=now.window || before.viewport!=now.viewport)return
    fun hasParent(p:ObservedPage)=p.text.any{it.equals(parent,true)} &&
      p.entries.none{it.equals(parent,true)} && (p.headings+p.detailLabels).any{it.equals(parent,true)}
    if(hasParent(before) && hasParent(now)){
      verifiedParent=true
      AgentTiming.LOOKUP_PARENT.mark()
    }
  }

  fun scopeNote(english:Boolean):String? {
    val binding=issued?:return null
    if(binding.playback)return null
    val term=query?:return null
    return when {
      verifiedParent->if(english)"Checked the detail page for “${binding.creator}”." else "已查阅「${binding.creator}」的详情页。"
      observed && switched && term!=binding.name->if(english)"Also checked results for “$term”." else "也查过「$term」的搜索结果。"
      else->null
    }
  }

  private fun gap(p:ObservedPage,name:String)=Gap(p.app,p.window,p.selectedTabs,p.lookupEcho,p.searchFeedback,clue(p,name))

  // Share a missing result across decision types. Changing a recommendation,
  // timer, spinner or model error on the same page doesn't resolve the gap.
  fun allowReview(page:ObservedPage,name:String,before:ObservedPage?=null):Boolean {
    if(page.searchFeedback==SearchFeedback.LOADING)return true
    val gap=gap(page,name)
    // The model has already inspected the alternate result. Don't spend a
    // second review on that same absence. A changed tab or new match counts.
    if(before!=null && !gap.matching && query!=null && query!=name && issued?.name==name &&
        gap.query==query && checkingUntil==0L && (observed || gap.result==SearchFeedback.EMPTY) &&
        gap(before,name)==gap)return false
    return gaps.add(gap)
  }

  fun settling(page:ObservedPage,goal:String,now:Long):Boolean {
    // The deadline ends polling, not observation. A cold-started app can
    // render its first list while the model is already inspecting the page.
    if(issued==null || observed)return false
    if(page.blocked || page.hasDraft || page.hasEditor || page.idleReply){checkingUntil=0L;return false}
    if(page.lookupEcho?.let{echo(page.app,goal,it)}!=null && page.searchFeedback!=SearchFeedback.LOADING &&
       (page.searchFeedback==SearchFeedback.EMPTY || page.nodes.any{it.inCollection})){
      observed=true
      if(checkingUntil==0L)AgentTiming.APP_SEARCH_LATE.mark()
      AgentTiming.APP_SEARCH_RESULTS.mark()
    }
    if(!observed && now<checkingUntil)return true
    checkingUntil=0L
    return false
  }

  // A changing feed is not evidence of progress toward a specific lookup.
  // Limit repeated browsing in one window, not reading a document or survey.
  fun moved(before:ObservedPage,step:Decision,after:ObservedPage,confirmedRead:Boolean=false){
    active=null
    unavailable=null
    val free=owner?.let{issued==null && it.owns(before.app) && it.owns(after.app)}==true
    if(observed && readable(before) && readable(after) || free && safeView(before) && safeView(after)){
      routes?.moved(before,step,after,confirmedRead)
      record(step.type,routes?.lastOutcome()?:"unknown")
    }else routes?.leave()
    if(before.app!=after.app || before.window!=after.window || before.selectedTabs!=after.selectedTabs ||
       before.lookupEcho!=after.lookupEcho || before.hasEditor!=after.hasEditor)failures=0
    // A new feed card alone cannot renew an endless browse. A newly
    // discovered target, parent or category can justify a different route.
    if(step.type=="scroll"){
      val labels=before.nodes.mapTo(hashSetOf()){it.label}
      if(routes?.hasLead(after,after.nodes.filterNot{it.label in labels})==true)
        scansWithoutLead=0
      else scansWithoutLead++
    }
    val window=after.app to after.window
    if(step.type!="scroll" || before.app!=after.app || before.window!=after.window ||
        before.selectedTabs!=after.selectedTabs || before.lookupEcho!=after.lookupEcho){
      scrolls=0
    }else scrolls=if(phase==window)scrolls+1 else 1
    phase=window
  }
  fun alternatives(page:ObservedPage)=phase==(page.app to page.window) &&
    (scansWithoutLead>=AgentContext.MAX_REPLANS || scrolls>=2 && routes?.advanced(page)!=true)
  fun align(page:ObservedPage,goal:String,binding:SearchSubject,menu:List<Control>):List<Control>{
    if(binding.playback || issued?.sameRequest(binding)!=true ||
        !binding.matches(page.app,goal,binding.name) || !result(page))return menu
    return routes?.align(page,menu)?:menu
  }
  /** One menu drives prompting, response parsing and live dispatch. */
  @Synchronized fun offerTurn(binding:SearchSubject,goal:String,page:ObservedPage,menu:List<Control>,
                               foreground:Boolean=false,initialSearch:Boolean=false,
                               fullMenu:Boolean=false):LookupTurn? {
    active=null
    if(!binding.matches(page.app,goal,binding.name) || page.window<0 || page.blocked ||
       page.hasEditor || page.hasDraft || page.idleReply || owner?.sameRequest(binding)==false)return null
    owner=binding
    // Foreground and manual-search results share the identity projection.
    // Only a search issued by this task can authorize OS Back or a new intent.
    val walk=routes?:LookupRoutes(binding,null).also{routes=it}
    val controls=if(!binding.playback && safeView(page) && (issued==null || branch(page)))
      walk.align(page,menu) else align(page,goal,binding,menu)
    val explore=walk.exploration(page,menu,controls,fullMenu || gap(page,binding.name) in broadened)
    val back=if(!foreground && canReturn(page,goal)){
      val named=controls.filter(PostNavigation::isBack)
      when{
        named.size==1->PostNavigation.Routes(named.single().id,false)
        named.isEmpty() && page.nodes.none(PostNavigation::isBack)->PostNavigation.Routes(null,true)
        else->null
      }
    }else null
    val first=initialSearch && !foreground && issued==null && offer(page) && safeView(page)
    val alternate=if(foreground)null else if(first)binding.name else nextQuery(page,goal)
    if(back!=null)AgentTiming.LOOKUP_RETURN_AVAILABLE.mark()
    return LookupTurn(binding,page,controls,explore,alternate,back,receipt(page,controls+explore),++serial,first)
      .also{active=it}
  }

  // Fulfil the model's explicit detail tool without asking it to choose
  // the same identity twice. Never infer a detail visit from a plain search.
  // Ambiguity, a manual list, and a changed result all return to the model.
  @Synchronized fun detail(turn:LookupTurn,page:ObservedPage,goal:String):Decision? {
    val binding=issued?:return null
    val walk=routes?:return null
    if(directOffered || active!==turn || !binding.openDetail || binding.playback ||
       binding.creator!=null || query!=binding.name || !result(page) ||
       !turn.current(binding,goal,page,page))return null
    val hit=page.nodes.singleOrNull{it.inCollection && it.kind=="tap" &&
      it.title.ifBlank{it.label.substringBefore(" · ")}.trim().equals(binding.name,true)}?:return null
    if(hit !in turn.controls || hit.fileZone.isNotEmpty() || hit.imeSearch.isNotEmpty() ||
       hit.role !in setOf("View","ViewGroup","LinearLayout","RelativeLayout","FrameLayout") ||
       hit.title.isBlank() || hit.detail.isBlank() || !hit.label.startsWith(hit.title+" · ") ||
       !walk.untried(page,hit))return null
    directOffered=true
    AgentTiming.LOOKUP_DIRECT.mark()
    return Decision("tap",hit.id)
  }

  @Synchronized fun claim(turn:LookupTurn,binding:SearchSubject?,goal:String,before:ObservedPage,
                          now:ObservedPage,step:Decision):Boolean {
    if(active!==turn)return false
    active=null
    if(!turn.current(binding,goal,before,now)){
      record("observation","stale",PageProgress.Issue.TARGET)
      return false
    }
    if(!turn.permits(step)){
      record("observation","not_offered",PageProgress.Issue.KIND)
      return false
    }
    return true
  }

  fun canReturn(page:ObservedPage,goal:String):Boolean {
    val target=issued?:return false
    return target.matches(page.app,goal,target.name) && branch(page) && routes?.canReturn(page)==true
  }
  fun consumeReturn(page:ObservedPage,goal:String)=canReturn(page,goal) && routes?.consumeReturn(page)==true

  @Synchronized fun invalidateTurn(){
    active=null
    routes?.leave()
  }
  enum class GapReason { REJECTED, MISSING_EVIDENCE, NOT_FOUND, CLARIFICATION }
  enum class Recovery { REVIEW, LOOK, EXHAUSTED }
  // Reasons share a single evidence gap. A rejected action never becomes
  // permission to send an alternate query, tap another row or re-run a tool.
  @Synchronized fun recover(turn:LookupTurn,page:ObservedPage,goal:String,reason:GapReason,
                            canLook:Boolean,hasEvidence:Boolean):Recovery {
    if(!turn.target.matches(page.app,goal,turn.target.name) || active!==turn ||
       page.blocked || page.hasEditor || page.hasDraft || page.idleReply)return Recovery.EXHAUSTED
    active=null
    record("review",reason.name.lowercase(),turn.rejection)
    val key=gap(page,turn.target.name)
    // A malformed call did not examine the candidate. It must not by
    // itself authorize a neighbouring row as an alternative.
    if(reason==GapReason.NOT_FOUND || reason==GapReason.MISSING_EVIDENCE)broadened.add(key)
    if((turn.hasRoute() || hasEvidence) && reviews.add(key))return Recovery.REVIEW
    if(canLook && allowReview(page,turn.target.name))return Recovery.LOOK
    return Recovery.EXHAUSTED
  }

  fun receipt(page:ObservedPage,menu:List<Control> = page.nodes):JSONObject? {
    if(owner==null && !tried && !alternatives(page))return null
    val shown=issued?.takeIf{result(page)}
    val walk=routes?.takeIf{observed && readable(page) && (shown!=null || it.onBranch(page)) ||
      issued==null && owner?.owns(page.app)==true && safeView(page)}
    return JSONObject().put("observation",when{
      page.searchFeedback==SearchFeedback.LOADING->"loading"
      shown!=null && page.searchFeedback==SearchFeedback.EMPTY->"empty_results"
      page.nodes.isEmpty() && page.text.isEmpty()->"unknown"
      else->"available"
    }).put("search",when{
      shown!=null && page.searchFeedback==SearchFeedback.EMPTY->"no results, change route"
      shown!=null->"results visible"
      walk!=null && issued!=null->"opened another view, verify here"
      issued!=null->"sent, no confirmed result"
      tried->"unavailable"
      else->"not attempted"
    }).put("scrolls",scrolls).put("alternateQuery",query?.takeIf{switched && it!=issued?.name})
      .put("targetVisible",(shown?:owner?.takeIf{walk!=null})?.let{clue(page,it.name)})
      .apply{
        if(outcomes.isNotEmpty())put("results",org.json.JSONArray(outcomes.toList()))
        walk?.annotate(this,page,menu)
      }
  }
}
