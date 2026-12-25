package app.kivio.agent

/** The model can interpret an authorized observation. Dispatch and the
 * single-use send capability remain bound to the current local session. */
internal class ContactTransfer(draft:MessageRequest, private val phonetic:(String)->String){
  var draft=draft
    private set
  // AccessibilityNodeInfo compares source and window IDs across fresh reads.
  // Expose only equality here, never a previously captured action target.
  class Source(private val node:Any){
    fun area()=node as? ContactArea.Binding
    override fun equals(other:Any?)=other is Source && node==other.node
    override fun hashCode()=node.hashCode()
  }
  data class Contact(val name:String,val description:String="",val top:Int=0,val source:Source?=null,
                     val visual:Boolean=false,val recent:Boolean=false)
  data class Destination(val name:String,val bounds:String,val source:Source)
  data class Page(
    val window:Int,val searchButton:Boolean=false,val searchText:String?=null,
    val contacts:List<Contact> = emptyList(),val title:String?=null,
    val editor:String?=null,val openChat:Boolean=false,val send:Boolean=false,
    val outgoing:Int=0,val failed:Boolean=false,val backToList:Boolean=false,
    val field:Source?=null,val submit:Source?=null,val unreadableContacts:Boolean=false,
    val headerIssue:ChatHeader.Issue=ChatHeader.Issue.MISSING,val imageTitle:Boolean=false,
    val headerLines:List<ScreenLine> = emptyList(),
    val destinations:List<Destination> = emptyList(),val returnSource:Source?=null,
    val searchHint:SearchHint=SearchHint.UNKNOWN,val searchFeedback:SearchFeedback=SearchFeedback.UNKNOWN,
    val entrySource:Source?=null,val directorySource:Source?=null,
    val outgoingCurrent:Boolean=true,val outgoingPending:Boolean=false,
    val timeline:ReceiptTrack?=null
  ){
    // The presence of a different accessible person does not imply that
    // every row in this list exposes its text to accessibility.
    fun missingContact(wanted:String)=contacts.none{it.visual} && (unreadableContacts ||
      contacts.none{ContactIdentity.displayKey(it.name)==ContactIdentity.displayKey(wanted)})

    // Ignore only sub-row movement after dispatch. Identity, editor, status
    // and direction, along with the full set of rows, must still agree.
    fun sameReceiptPage(other:Page?)=this==other || other?.timeline!=null && timeline!=null &&
      timeline.sameSnapshot(other.timeline) && copy(timeline=other.timeline)==other
  }
  companion object {
    // Each limit bounds observations, never attempts to repeat an action.
    private const val RENDER_LIMIT=21
  }
  enum class Job{ WAIT, RETURN, INSPECT, BACK, SEARCH, QUERY, CONTACT, CHAT, WRITE, SEND, REVIEW, DONE, STOP, DIRECTORY, GUIDE }
  data class Command(val job:Job,val index:Int=0,val text:String=""){
    var contactSource:Source?=null
      private set
    fun bind(contact:Contact)=apply{check(job==Job.CONTACT);contactSource=contact.source}
  }
  private enum class State{ START, QUERY, RESULTS, OPEN, DETAIL, RESTORE, EDIT, VERIFY, CLOSED }
  private var phase=State.START
  private var query=draft.recipient
  private var names=NameEvidence(query,phonetic)
  val requestedName get()=names.heard
  var updatedByUser=false
    private set
  // A survey may only collect rows. It has no path to CONTACT/WRITE/SEND
  // until a single live result has been bound on the selected display.
  var surveying=draft.searchApps.isNotEmpty()
    private set
  var automatic:Contact?=null
    private set
  val incomplete get()=offered?.unreadableContacts==true || ambiguous || hiddenMatches ||
    refresh?.let{it!=ContactRefresh.EMPTY}==true
  private var hiddenMatches=false
  val unreadable get()=offered?.unreadableContacts==true
  val searchTerm get()=query
  // The survey owns this previously executed query. It may be an alias
  // chosen from context rather than one of the local readings.
  fun resumeSearch(term:String):Boolean{
    if(!surveying || phase!=State.START || term.length>48 || !LookupTarget.accepts(term))return false
    query=term
    return true
  }
  fun finishSurvey(){
    require(surveying && reviewing && !sent)
    surveying=false
    draft=draft.copy(searchApps=emptyList())
  }
  // A correction on the combined picker starts a fresh survey in the
  // current app first. Only that app's own live field can be revised in
  // place. It will be checked again before the new query is entered.
  fun revisedSurvey(words:String):ContactTransfer?{
    val literal=replacement(words)?:return null
    if(!surveying || sent || draft.channel !in draft.searchApps || !LookupTarget.accepts(literal) ||
      !MessageRequest.validDraft(literal,draft.content))return null
    val channels=listOf(draft.channel)+(draft.searchApps-draft.channel)
    val revised=draft.copy(recipient=literal,dictated=false,detail="",fromMemory=false,
      searchApps=channels,check=draft.check?:MessageCheck())
    val fresh=ContactTransfer(revised,phonetic)
    fresh.requireUpdatedChoice()
    if(phase==State.RESULTS && reviewing && issued && field!=null && offered!=null){
      fresh.phase=State.RESULTS
      fresh.query=query
      fresh.searchWindow=searchWindow
      fresh.field=field
      fresh.issued=true
      fresh.inputHint=inputHint
      fresh.offered=offered
      fresh.correction=literal
    }
    return fresh
  }
  // A switch between apps carries the user's corrected intent, never a
  // node, a row number, an old prompt, or permission to send.
  fun requireUpdatedChoice(){
    require(phase==State.START && !sent)
    updatedByUser=true
    previous=null
    forceChoice=true
  }
  private var searchWindow=-1
  private var field:Source?=null
  var inputHint=SearchHint.UNKNOWN
    private set
  private val searchWait=SearchFeedback.Wait()
  var searchFeedback:String?=null
    private set
  private var issued=false
  private fun begin(page:Page):Command{
    searchWindow=page.window
    field=page.field
    inputHint=page.searchHint
    issued=page.searchText==""
    return if(issued)issue(State.RESULTS,Job.QUERY,text=query) else issue(State.RESULTS,Job.WAIT)
  }
  private var selected:Contact?=null
  private var last:Page?=null
  private var repeats=0
  private var attempts=0
  private var sawCandidate=false
  val hasSearchHit get()=sawCandidate
  private var sawUnreadable=false
  private val transition=ContactTransition()
  private fun Page.identities()=contacts.map{it.name to it.description}
  private fun unchangedRows(page:Page)=updatedByUser && transition.unchanged(requestedName,page.identities())
  fun recycled(row:Contact)=updatedByUser && transition.recycled(requestedName,row.name,row.description)
  private var sawPrevious=false
  private val changing get()=sawCandidate || sawUnreadable || sawPrevious
  val readingDetail get()=phase==State.DETAIL
  fun assessmentFailure(error:Throwable?,attempt:Int):String{
    val stage=when{
      readingDetail->"查看资料"
      verifyingTitle->"核对聊天对象"
      else->"核对搜索结果"
    }
    val reason=(error as? DecisionError)?.message?:"模型未能完成页面判断"
    return "$stage · $reason"+if(attempt>0)"，已重试 $attempt 次" else ""
  }
  val verifyingTitle get()=phase==State.OPEN || phase==State.EDIT || phase==State.VERIFY || phase==State.RESTORE || readingDetail
  val progress=PageProgress()
  private val inspected=mutableSetOf<Source>()
  private var origin:Page?=null
  private var finding:ContactReasoning.Answer?=null
  private var waited=false
  private var clarify:Page?=null
  // A model vote can open one personal result. It can never approve a
  // send. That decision belongs to the user on the verified destination.
  private var confirmTitle:Page?=null
  private var confirmedTitle=false
  val confirmingTitle get()=confirmTitle?.title
  private var restart:String?=null
  private var returningQuery:String?=null
  private var rechecking=false
  var reselecting=false
    private set
  val checkingAgain get()=clarify!=null
  val canReturn get()=clarify?.backToList==true
  fun available(page:Page):Set<Int>{
    if(phase!=State.OPEN || page.editor!="" || inspected.size>=3)return emptySet()
    return page.destinations.indices.filter{page.destinations[it].source !in inspected}.map{it+1}.toSet()
  }
  fun reconsider(index:Int,words:String?):Boolean{
    if(clarify==null || !reviewing)return false
    val target=if(words==null)query else replacement(words)?:return false
    if(words==null && index==0)rechecking=true
    else if(canReturn && (index==1 || words!=null)){
      reselecting=words==null
      restart=target
    }
    else return false
    return true
  }
  fun confirmDestination(index:Int,words:String?):Boolean{
    val current=confirmTitle?:return false
    if(!reviewing || phase!=State.OPEN || sent || current.editor!="" || current.field==null)return false
    if(words==null && index==0){
      confirmedTitle=true
      return true
    }
    if(!current.backToList || words==null && index!=1)return false
    val target=if(words==null)query else replacement(words)?:return false
    confirmTitle=null
    clarify=current
    reselecting=words==null
    restart=target
    return true
  }
  fun inspectImage(page:Page):Boolean=when(phase){
    State.RESULTS->page.searchText==query && page.window==searchWindow && page.field==field &&
      page.unreadableContacts && (attempts>=1 || offered!=null)
    State.OPEN,State.RESTORE->page.editor=="" && page.title==null && attempts>=1
    State.EDIT,State.VERIFY->page.editor!=null && page.title==null
    else->false
  }
  val searchEvent get()=names.searchEvent(query)
  val pronunciation get()=names.contactQueries.drop(1)
  val availableSpellings get()=if(remainingSearches==0 || !issued)emptyList() else
    inputHint.options(names.contactQueries,searchHistory)
  val remainingSearches get()=(3-searchHistory.size).coerceAtLeast(0)
  private var priorImage=false
  val resultRecovery=ContactResultRecovery()
  val resultReader=ContactResultReader()
  // Do not confuse an accessible edit box with an accessible result list.
  // Take a second observation after the query echo, then inspect the rows
  // before giving up, shortening a name, or asking the user to read again.
  fun inspectResults(page:Page):Boolean=phase==State.RESULTS && !sent && selected==null &&
    field!=null && page.field==field && page.window==searchWindow && page.searchText==query &&
    query.isNotBlank() && page.editor==null && page.title==null && !page.openChat && !page.send &&
    page.searchFeedback==SearchFeedback.UNKNOWN && page.missingContact(requestedName) &&
    !page.failed && !retryPending && correction==null && !reviewing &&
    (attempts>=1 || offered?.contacts?.any{it.visual}==true)
  fun needsVisualReview(values:List<ContactVisualRows.Read>)=values.none{
    ContactIdentity.displayKey(it.name)==ContactIdentity.displayKey(requestedName)
  }
  /** A visible person may simply be unrelated. Give the model the
   * remaining evidence-backed ways to search, not authority to pick a
   * person. A correction, a plausible match or a partial list wins. */
  fun visualRetry(sample:ContactResultReader.Evidence):ContactLocator.Retry?{
    val page=sample.stamp.page
    if(!inspectResults(page) || !issued || !draft.dictated || updatedByUser || draft.fromMemory ||
        draft.detail.isNotBlank() || surveying || needsSpelling || offered!=null || assessment!=null ||
        forceChoice || refreshed || readOnlyRetry || reselecting || changing || page.unreadableContacts ||
        sample.proposed!=null || query!=searchHistory.last() || query !in names.contactQueries)return null
    val options=availableSpellings
    if(options.isEmpty() || pronunciation.size!=2)return null
    val visual=sample.labels.map{it.name to it.detail}+sample.areas.map{it.name.text to ""}
    if(visual.isEmpty())return null
    val people=visual+page.identities()
    val target=ContactIdentity.displayKey(requestedName)
    fun plausible(value:String)=ContactIdentity.displayKey(value).contains(target,true) ||
      names.contactCandidate(value,query)
    if(people.any{(name,detail)-> !ContactArea.validName(name) || plausible(name) ||
        detail.isNotBlank() && plausible(detail)})return null
    // The target could be visible but unbound to its owner. Do not treat
    // other, easier-to-read contacts as evidence against it.
    if(ContactLocator(sample.stamp.area,sample.reading,sample.stamp.headings).lines.any{
        ContactArea.validName(it.text) && plausible(it.text)})return null
    return ContactLocator.Retry(requestedName,searchHistory.toList(),inputHint,pronunciation,options,
      people.size,sample.checkedImage)
  }
  private var composerTitle:String?=null
  private var composerIssue=ChatHeader.Issue.MISSING
  private var composerLines:List<ScreenLine> = emptyList()
  private var uniqueLabel=false
  val selectedRow get()=selected
  val searchHistory=linkedSetOf(draft.recipient)
  private var assessment:Pair<Page,ContactReasoning.Answer>?=null
  fun forgetAssessment(){assessment=null}
  fun assessed(page:Page,answer:ContactReasoning.Answer){assessment=page to answer}
  private var changedResults=0
  private var openMisses=0
  private var awaitingListAfterMiss=false
  // A recent conversation is navigation evidence only, not a friend search
  // result. One failed or rejected shortcut retires it for the whole request.
  private var recentWindow:Int?=null
  private fun recentIndex(page:Page):Int?{
    if(phase!=State.START || recentWindow!=null || entry.started || forceChoice || updatedByUser ||
      surveying || needsSpelling || draft.fromMemory || draft.detail.isNotBlank() || issued || sent ||
      draft.channel!=MessageChannel.QQ || page.directorySource==null || page.unreadableContacts ||
      page.field!=null || page.failed || page.contacts.isEmpty() ||
      page.contacts.any{!it.recent || it.visual || it.description.isNotEmpty()})return null
    return RecentConversation.unique(page.contacts.map{it.name},names)?.takeIf{page.contacts[it].source!=null}
  }
  // Nothing was written. Request a new observation of our original
  // search, retiring the previous decision and all of its pixels. This
  // never replays an unacknowledged click or retypes a query.
  fun openingMiss(job:Job):Boolean{
    if(job!=Job.CONTACT || phase!=State.OPEN || selected==null || sent ||
        detailOpened || confirmTitle!=null || clarify!=null || openMisses>=1)return false
    if(selected?.recent==true){
      selected=null
      issue(State.START,Job.WAIT)
      return true
    }
    if(!issued || field==null)return false
    openMisses++
    awaitingListAfterMiss=true
    selected=null
    choice=null
    spellingRow=null
    spellingBody=null
    automatic=null
    offered=null
    offeredIndices=emptyList()
    refreshed=true
    forceChoice=true
    resultReader.clear()
    resultRecovery.restart()
    searchWait.start(SearchFeedback.UNKNOWN)
    issue(State.RESULTS,Job.WAIT)
    return true
  }
  /** The app may populate or reorder the rows during a model round trip.
   * Discard the entire old observation. Never carry its proposed action to
   * the new tree, even when the same index and title are still visible. */
  fun reobserveSearch(before:Page,now:Page):Boolean{
    fun ours(p:Page)=p.window==searchWindow && p.field==field && p.searchText==query &&
      p.editor==null && p.title==null && !p.send && !p.openChat
    val blank=now.window==searchWindow && now.searchText==null && now.field==null && now.editor==null &&
      now.title==null && !now.send && !now.openChat && now.contacts.isEmpty()
    if(phase!=State.RESULTS || !issued || field==null || sent || offered!=null ||
        clarify!=null || before!=last || !ours(before) || !ours(now) && !blank || changedResults>=3)return false
    changedResults++
    // A response arriving after a reorder has no authority. Any new
    // match must be checked against the fresh list, even if it looks unique.
    forceChoice=true
    refreshed=true
    assessment=null
    last=null
    repeats=0
    attempts=0
    searchWait.start(before.searchFeedback)
    return true
  }
  // If the app itself has ruled out the query and allows at most one
  // untried reading, there is no ranking decision. Never short-circuit a
  // competing clue, a user correction, or the review of an actual row.
  private fun resolvedEmpty(page:Page):Boolean {
    if(page.searchFeedback!=SearchFeedback.EMPTY || page.contacts.isNotEmpty() || page.unreadableContacts ||
        field==null || !issued || changing || forceChoice || reselecting)return false
    if(remainingSearches==0)return true
    return draft.dictated && draft.detail.isBlank() && !draft.fromMemory && draft.check==null &&
      inputHint.constrained && availableSpellings.size<=1
  }
  private fun usefulQuery(page:Page,value:String):Boolean{
    if(!issued || remainingSearches==0 || page.unreadableContacts || changing ||
      page.editor!=null || page.searchFeedback==SearchFeedback.LOADING)return false
    val key=SearchHint.queryKey(value)
    if(key.isBlank() || searchHistory.any{SearchHint.queryKey(it)==key})return false
    val options=availableSpellings
    if(pronunciation.any{SearchHint.queryKey(it)==key})return options.any{SearchHint.queryKey(it)==key}
    val supported=draft.detail.isNotBlank() && SearchHint.queryKey(draft.detail)==key ||
      page.contacts.any{SearchHint.queryKey(it.name)==key || SearchHint.queryKey(it.description)==key}
    if(supported)return true
    if(inputHint.constrained)return false
    // Preserve a useful short alias. Cutting an uncorroborated single
    // character out of a dictated name loses the remaining sound evidence.
    return !((draft.dictated || updatedByUser) && key.length==1 && key in SearchHint.queryKey(requestedName))
  }
  fun needsAssessment(page:Page):Boolean{
    if(assessment?.first==page || sent || offered!=null || clarify!=null || confirmTitle!=null)return false
    if(phase==State.OPEN && selected?.recent==true)return false
    if(phase==State.OPEN && selected?.visual==true && page.title!=null)return false
    // The visual pass has already read these exact rows. An image-derived
    // identity needs a person to confirm it, never another automatic pick.
    if(phase==State.RESULTS && page.contacts.any{it.visual} && resultReader.readAttempted)return false
    // A second full-screen judgement cannot recover a missing row. Only
    // consult the search planner if it can choose a useful alternative.
    if(phase==State.RESULTS && page.contacts.isEmpty() && resultReader.readAttempted &&
        (page.unreadableContacts || resultReader.unboundPerson ||
          updatedByUser || remainingSearches==0 || !draft.dictated && draft.detail.isBlank()))return false
    return when(phase){
      State.RESULTS->changedResults<3 && !readOnlyRetry && !(reselecting && page.contacts.isNotEmpty()) &&
        page.window==searchWindow && page.field==field && page.searchText==query &&
        page==last && repeats>=1 && page.searchFeedback!=SearchFeedback.LOADING && !unchangedRows(page) &&
        // A saved name supplied on the picker still requires a new user
        // choice. A literal match can be shown without a second cloud turn.
        !(updatedByUser && page.contacts.any{it.name==requestedName}) &&
        (page.contacts.isNotEmpty() || !sawPrevious && !sawCandidate && (!sawUnreadable || page.unreadableContacts) &&
          searchWait.ready(page.searchFeedback,attempts+1,repeats+2) && !resolvedEmpty(page))
      State.DETAIL->page.editor==null && page.searchText==null && page.returnSource!=null && page==last
      State.OPEN->(page.editor=="" || page.openChat && page.editor==null) &&
        (page.headerIssue!=ChatHeader.Issue.CONFLICT || page.headerLines.isNotEmpty()) &&
        (page.title!=null || attempts>=2)
      else->false
    }
  }
  private var prior=0
  private var beforeWrite:ReceiptTrack?=null
  private var beforeSend:ReceiptTrack?=null
  val receipt=ContactReceipt()
  val checkingReceipt get()=phase==State.VERIFY
  val readingReceipt get()=phase==State.EDIT || checkingReceipt
  var verifiedSend=false
    private set
  // Opening the keyboard can crop older rows at the top. A lower visible
  // count is safe only if the same history area genuinely contracted.
  private fun sameHistory(page:Page):Boolean {
    if(page.outgoing==prior)return true
    if(page.outgoing>prior)return false
    val old=beforeWrite?:return false
    val now=page.timeline?:return false
    return now.area[3]<old.area[3] && ReceiptTrack.compatible(old.area,now.area) &&
      old.matches.size==prior && now.matches.size==page.outgoing &&
      old.matches.take(prior-page.outgoing).all{it[1]<old.area[1]+old.area[3]-now.area[3]}
  }
  private fun nativeReceipt(page:Page):Boolean {
    if(!page.outgoingCurrent || page.outgoingPending || page.outgoing==0)return false
    val previous=beforeSend
    val current=page.timeline
    return if(previous!=null && current!=null)current.appendedTo(previous) else page.outgoing>prior
  }
  // Called after a read-only WAIT. Once SEND has been issued the only
  // continuation is another observation of this very same conversation.
  fun receiptRead(page:Page,region:List<Int>):ContactReceipt.Read?{
    // The model may already have resolved the toolbar from several
    // fragments. Bind the exact same header and composer that allowed
    // WRITE, including their coordinates, even without a single title.
    val boundFragments=composerTitle==null && composerIssue==ChatHeader.Issue.CONFLICT &&
      composerLines.isNotEmpty() && selected?.visual==false
    if(page!=last || page.field==null || !sameComposer(page) || page.searchText!=null || page.openChat ||
        !boundFragments && (page.title.isNullOrBlank() || page.headerIssue==ChatHeader.Issue.CONFLICT))return null
    return when(phase){
      State.EDIT->if(!sent && page.send && page.editor==draft.content && sameHistory(page))
        receipt.plan(false,region,attempts) else null
      // Native text can arrive before a separately drawn failure icon.
      // Inspect the first fresh frame even when the tree already matches.
      State.VERIFY->if(sent && !page.outgoingPending && page.editor=="")
        receipt.plan(true,region,attempts) else null
      else->null
    }
  }
  private var composerWindow=-1
  private fun sameComposer(page:Page)=!page.failed && sameConversation(page)
  private fun sameConversation(page:Page)=page.headerIssue==composerIssue &&
    page.window==composerWindow && page.title==composerTitle && page.imageTitle==priorImage &&
    page.headerLines==composerLines && (page.editor==null || page.field==field)
  // A new tree can arrive before the first post-action frame. Wait without
  // issuing another action, and never accept a conflict or a different field.
  private fun waitingForFrame(page:Page)=priorImage && page.window==composerWindow && page.field==field &&
    !page.failed && page.title==null && page.headerIssue==ChatHeader.Issue.MISSING && attempts<5
  private var detailOpened=false
  private var returned=false
  private var entry=ContactEntryRecovery()
  private val entering get()=phase==State.START || phase==State.QUERY
  val awaitingEntry get()=entering && entry.guided && !sent && selected==null
  val canGuideEntry get()=awaitingEntry && !issued && !surveying && field==null
  // A failed reread retires that route. Never replay a stale command, an
  // edit, a choice or a send, even if the system callback was inconclusive.
  fun navigationMiss(job:Job):Boolean{
    if(!entering || sent || selected!=null || !entry.navigationMiss(job))return false
    issue(State.START,Job.WAIT)
    return true
  }
  fun resumeEntry(){
    if(!awaitingEntry)return
    entry.resume()
    issue(State.START,Job.WAIT)
  }
  // The foreground user can reveal the list if the app paints its own
  // back icon without exposing a safe action. Never try a global back.
  val waitingForList get()=phase==State.START && draft.surface=="visible" &&
    last?.editor=="" && attempts>=4
  // A successful tap may close the search window before a chat window
  // becomes focused. Only a bounded, read-only wait is permitted here.
  val awaitingNavigation get()=entering && (returned || entry.started || entry.guided) ||
    phase==State.OPEN && selected!=null && !sent && !reviewing && !confirmedTitle &&
      confirmTitle==null && clarify==null && !detailOpened
  fun waitingForSearch(window:Int)=phase==State.RESULTS && issued && !sent &&
    field!=null && window==searchWindow
  fun collecting(window:Int?)=surveying && !reviewing && selected==null && !sent && when(phase){
    State.START,State.QUERY->true
    State.RESULTS->window==null || window==searchWindow
    else->false
  }
  private var offered:Page?=null
  private var choice:Int?=null
  private var spellingRow:Int?=null
  private var spellingBody:String?=null
  val spellingFor get()=spellingRow?.let{offered?.contacts?.getOrNull(it)}
  val needsSpelling get()=draft.check?.spelling!=null
  var refreshed=false
    private set
  private var refreshCount=0
  var sent=false
    private set
  private var correction:String?=null
  var refresh:ContactRefresh?=null
    private set
  private var retryPending=false
  private var readOnlyRetry=false
  private var forceChoice=false
  private var offeredIndices=listOf<Int>()
  var previous:((List<Contact>)->Int?)?=null
  // A historical match is scoped to an app and an exact name + remark.
  // Live evidence can veto it, including a qualifier on this request.
  // null means no prior choice, -1 means do not trust the old identity.
  fun rememberedRow(rows:List<Contact>):Int? {
    if(updatedByUser || rows.isEmpty())return null
    val index=previous?.invoke(rows)?:return null
    val current=rows.getOrNull(index)?:return -1
    if(current.visual || current.recent || current.source==null || current.description.isBlank() ||
        draft.detail.isNotBlank() && current.description!=draft.detail)return -1
    val name=ContactIdentity.displayKey(current.name)
    val detail=ContactIdentity.displayKey(current.description)
    if(rows.indices.any{i->i!=index && (rows[i].source==current.source ||
      ContactIdentity.displayKey(rows[i].name)==name && ContactIdentity.displayKey(rows[i].description)==detail)})return -1
    return index
  }
  var ambiguous=false
    private set
  val userPick get()=selected?.takeIf{choice!=null}
  val verifiedContact get()=selected?.takeIf{!it.visual && !it.recent && verifiedSend && (choice!=null ||
    (it.name==requestedName && query==requestedName && it.source!=null && it.description.isNotBlank()))}
  val reviewing get()=if(confirmTitle!=null)!confirmedTitle else if(checkingAgain)restart==null && !rechecking else
    offered!=null && !retryPending && correction==null && if(spellingRow!=null)spellingBody==null else choice==null
  val candidates get()=offered?.let{p->offeredIndices.map{p.contacts[it]}}.orEmpty()
  fun retryResults():Boolean{
    if(refresh==null || !reviewing || surveying || phase!=State.RESULTS || !issued || field==null || sent)return false
    retryPending=true
    return true
  }
  private fun startReread(page:Page):Command{
    resultRecovery.restart()
    resultReader.clear()
    retryPending=false
    readOnlyRetry=true
    refresh=null
    offered=null
    refreshed=true
    changedResults=0
    searchWait.start(page.searchFeedback)
    return issue(State.RESULTS,Job.WAIT)
  }
  private fun replacement(words:String)=ContactAnswer.name(words)?.takeIf{MessageRequest.validDraft(it,draft.content)}
  fun correct(words:String):Boolean{
    if(surveying || phase!=State.RESULTS || !reviewing || spellingRow!=null || !issued)return false
    correction=replacement(words)?:return false
    return true
  }
  val name get()=selected?.name.orEmpty()
  // Only the very first launch may offer a different display. No search,
  // row choice, editor access or uncertain send can be replayed this way.
  fun beforeLookup()=phase==State.START && attempts==0 && recentWindow==null && !awaitingNavigation && !sent && draft.surface=="background"
  fun select(index:Int):Boolean{
    if(surveying || phase!=State.RESULTS || !reviewing || spellingRow!=null || index !in candidates.indices)return false
    choice=offeredIndices[index]
    return true
  }
  fun spell(index:Int,body:String?):Boolean{
    val match=draft.check?.spelling?:return false
    if(surveying || phase!=State.RESULTS || !reviewing || spellingRow==null)return false
    val text=when {
      body!=null->body
      index==0->match.alternate
      index==1->draft.content
      else->return false
    }
    if(!MessageRequest.validDraft(requestedName,text))return false
    spellingBody=text
    return true
  }
  fun stop(reason:String):Command {
    phase=State.CLOSED
    resultReader.clear()
    progress.clear()
    clarify=null
    confirmTitle=null
    confirmedTitle=false
    offered=null
    return Command(Job.STOP,text=reason)
  }
  private fun issue(next:State,job:Job,index:Int=0,text:String=""):Command{
    assessment=null
    if(job==Job.QUERY){
      resultRecovery.restart()
      resultReader.clear()
      refresh=null
      changedResults=0
      searchFeedback=null
      searchWait.start(last?.searchFeedback?:SearchFeedback.UNKNOWN)
      searchHistory.add(text)
      sawCandidate=false
      sawUnreadable=false
      sawPrevious=false
    }
    last=null
    repeats=0
    attempts=0
    phase=next
    return Command(job,index,text)
  }
  private fun waitFor(reason:String,limit:Int=9)=if(attempts>=limit)stop(reason) else Command(Job.WAIT)
  private fun choose(i:Int,page:Page):Command{
    val entry=page.contacts[i]
    if(needsSpelling){
      if(spellingRow==null){
        offered=page
        spellingRow=i
        return Command(Job.REVIEW)
      }
      if(spellingRow!=i)return stop("好友列表已变化")
      val body=spellingBody?:return Command(Job.REVIEW)
      draft=draft.copy(content=body)
    }
    if(!MessageRequest.validDraft(entry.name,draft.content))return stop("无法核对好友名称")
    selected=entry
    confirmedTitle=false
    confirmTitle=null
    reselecting=false
    inspected.clear()
    waited=false
    val key=ContactIdentity.displayKey(entry.name)
    uniqueLabel=!page.unreadableContacts && page.contacts.count{ContactIdentity.displayKey(it.name)==key}==1
    offered=null
    return issue(State.OPEN,Job.CONTACT,i).bind(entry)
  }

  private fun offerRows(page:Page,proposed:List<Int>,reason:ContactRefresh?=null):Command{
    // A partially refreshed list may contain both the old homophone and
    // the new literal. Keep actual row indices while dropping stale rows.
    val ids=proposed.filterNot{recycled(page.contacts[it])}
    if(ids.size<proposed.size)sawPrevious=true
    if(ids.isEmpty() && issued && field!=null){
      refresh=reason?:when{
        page.unreadableContacts->ContactRefresh.UNREADABLE
        changing->ContactRefresh.CHANGED
        page.searchFeedback==SearchFeedback.EMPTY->ContactRefresh.EMPTY
        else->ContactRefresh.BLANK
      }
      choice=null
      automatic=null
      spellingRow=null
      spellingBody=null
      assessment=null
      forceChoice=true
    }
    offeredIndices=NameEvidence.distinguishable(ids,page.contacts.indices){i->page.contacts[i].let{it.name to it.description}}
    hiddenMatches=offeredIndices.size!=ids.size
    ambiguous=ids.isNotEmpty() && offeredIndices.isEmpty()
    offered=page
    attempts=0
    return Command(Job.REVIEW)
  }

  // A retry card is strictly a read. It cannot select a row, write a
  // search term, restore the previous choice or approve a message.
  private fun retryCard(page:Page,issue:ContactRefresh):Command{
    if(!issued || field==null)return stop("搜索结果暂时无法核实，已保留原搜索内容")
    return offerRows(page,emptyList(),issue)
  }
  private fun settle(page:Page,issue:ContactRefresh,limit:Int=RENDER_LIMIT):Command=
    if(attempts>=limit)retryCard(page,issue) else Command(Job.WAIT)

  // History may rank a result. If it conflicts with today's row (or was
  // disabled after suggesting the app), neither reader can assume consent.
  private fun memoryConsistent(entry:Contact):Boolean{
    val prior=rememberedRow(listOf(entry)) ?: return !draft.fromMemory
    return prior==0 && issued && field!=null
  }

  /** Only an explicit replacement starts a new lookup. An alternate spelling
   * or a request to revisit a list still belongs to the same person. */
  private fun replaceTarget(literal:String){
    resultReader.clear()
    resultRecovery.restart()
    names=NameEvidence(literal,phonetic)
    updatedByUser=true
    draft=draft.copy(recipient=literal,dictated=false,detail="",fromMemory=false)
    openMisses=0
    awaitingListAfterMiss=false
    previous=null
    selected=null
    choice=null
    automatic=null
    confirmTitle=null
    confirmedTitle=false
    spellingRow=null
    spellingBody=null
    refresh=null
    readOnlyRetry=false
    changedResults=0
    sawPrevious=false
    sawCandidate=false
    sawUnreadable=false
    searchFeedback=null
    refreshed=false
    refreshCount=0
    ambiguous=false
    hiddenMatches=false
    offeredIndices=emptyList()
    inspected.clear()
    detailOpened=false
    origin=null
    finding=null
    assessment=null
    transition.clear()
    progress.clear()
    searchHistory.clear()
    searchHistory.add(literal)
    waited=false
  }

  // The model can recognize a nickname, a remark or a visual distinction.
  // A row number alone cannot resolve an otherwise indistinguishable list.
  private fun evaluatePick(page:Page,pick:Int):Command{
    val row=page.contacts[pick]
    if(recycled(row))return offerRows(page,page.contacts.indices.filter{names.contactCandidate(page.contacts[it].name,query)})
    val label=ContactIdentity.displayKey(row.name)
    val match=names.contactRank(row.name,requestedName)
    val spoken=match==NameEvidence.Match.SOUND
    val target=ContactIdentity.displayKey(requestedName)
    val detail=ContactIdentity.displayKey(draft.detail)
    fun supports(i:Int,clue:String):Boolean{
      val candidate=page.contacts[i]
      return clue.isNotBlank() && (ContactIdentity.displayKey(candidate.description).contains(clue,true) ||
        ContactIdentity.displayKey(candidate.name).contains(clue,true))
    }
    // A model may understand a nickname. If it selected an unrelated row
    // despite a visible match, or ignored an explicit qualifier, keep the
    // competing rows available to the user instead of binding the wrong one.
    val unsupported=match==NameEvidence.Match.NONE && !supports(pick,target)
    if(unsupported || detail.isNotBlank() && !supports(pick,detail)){
      val alternatives=page.contacts.indices.filter{i->
        i==pick || names.contactCandidate(page.contacts[i].name,requestedName) || supports(i,target) || supports(i,detail)
      }
      return offerRows(page,alternatives)
    }
    // Dictation can coincidentally spell a different visible person's name
    // exactly. Keep their equally plausible alternatives in the comparison.
    val compareAlternatives=spoken || draft.dictated
    val peers=page.contacts.indices.filter{
      val other=page.contacts[it].name
      ContactIdentity.displayKey(other)==label || compareAlternatives && names.contactCandidate(other,requestedName)
    }
    if(peers.size>1 || spoken){
      // A shared name, or a similar sound alone, doesn't distinguish a
      // person. A separate, visible clue must single out the proposed row.
      val supported=peers.singleOrNull{i->if(detail.isNotBlank())supports(i,detail)
        else target.isNotBlank() && ContactIdentity.displayKey(page.contacts[i].description).contains(target,true)}
      if(supported!=pick)return offerRows(page,peers)
    }
    if(forceChoice || draft.check!=null && !needsSpelling || row.visual ||
      page.unreadableContacts || !memoryConsistent(row))return offerRows(page,peers)
    if(!surveying)return choose(pick,page)
    if(!needsSpelling)automatic=row
    return offerRows(page,listOf(pick))
  }

  fun next(page:Page):Command {
    if(phase==State.CLOSED)return Command(Job.STOP)
    val opinion=assessment?.takeIf{it.first==page}?.second
    if(opinion==null)assessment=null
    attempts++
    val unchanged=if(phase==State.VERIFY)page.sameReceiptPage(last) else page==last
    repeats=if(unchanged)repeats+1 else 0
    last=page
    if(opinion?.type=="wait" && !waited){
      waited=true
      assessment=null
      return Command(Job.WAIT)
    }
    when(phase){
      State.START,State.QUERY->{
        // Opening the app can restore an existing conversation. Even if its title
        // matches, establish the recipient from the friend list. Never leave
        // a non-empty editor and never traverse generic Android Back.
        if(page.editor!=null){
          if(page.editor.isNotEmpty())return stop("聊天框里已有草稿，已保留")
          // The old conversation is not a delivery target. A verified
          // navigation control and empty composer suffice to leave it, even
          // when the title is custom drawn or includes additional labels.
          if(phase==State.START && !entry.started && page.backToList && (page.returnSource!=null && page.field!=null || !page.title.isNullOrBlank()) &&
            page.searchText==null && !page.openChat && !returned && repeats>=1){
            returned=true
            entry.leavingChat()
            return issue(State.START,Job.RETURN)
          }
          return entryHelp(attempts>=12)
        }
        if(page.send || page.openChat || page.title!=null)return entryHelp(attempts>=12)
        if(page.searchText!=null){
          // Returning from a chat can restore our prior query. Only replace
          // that exact text in the same field that received it originally.
          val prior=returningQuery
          returningQuery=null
          if(prior!=null && prior!=query && page.searchText==prior && page.window==searchWindow &&
            field!=null && field==page.field){
            transition.remember(page.identities())
            return issue(State.RESULTS,Job.QUERY,text=query)
          }
          if(page.searchText.isNotEmpty() && page.searchText!=query)return stop("搜索框已有内容，已保留")
          return begin(page)
        }
        recentIndex(page)?.let{i->
          recentWindow=page.window
          searchHistory.clear()
          return choose(i,page)
        }
        return when(val route=entry.route(page,attempts,repeats)){
          Job.SEARCH,Job.DIRECTORY->issue(State.QUERY,route)
          else->entryHelp(attempts>=12 && !(page.directorySource!=null && repeats==0 && attempts<15))
        }
      }
      State.RESULTS->{
        if(awaitingListAfterMiss){
          if(page.window!=searchWindow || page.field!=field || page.searchText!=query ||
              page.openChat || page.send || page.editor!=null || page.title!=null)
            return stop("打开后页面有变化，无法继续使用原联系人结果")
          awaitingListAfterMiss=false
        }
        if(page.window!=searchWindow)return stop("好友搜索窗口已变化")
        if(page.searchText!=null && page.field!=field)return stop("好友搜索框已变化，已保留原内容")
        if(page.editor!=null || page.title!=null || page.send || page.openChat)
          return stop("已离开好友搜索页面，没有继续输入")
        if(page.searchText==null){
          if(!waitingForSearch(page.window) || page.field!=null || page.contacts.isNotEmpty())
            return waitFor("暂时无法核对${draft.app}搜索框，已保留原内容")
          if(retryPending)return startReread(page)
          // An empty tree during redraw cannot confirm a previous pick,
          // a miss or a different search. Keep the task on this display.
          if(correction!=null)return waitFor("未能核实原搜索框，没有输入新名字",RENDER_LIMIT)
          if(offered!=null){
            choice=null
            spellingRow=null
            spellingBody=null
            offered=null
            offeredIndices=emptyList()
          }
          forceChoice=true
          refreshed=true
          return settle(page,ContactRefresh.MISSING_FIELD,12)
        }
        val offer=offered
        if(offer!=null){
          if(retryPending){
            if(!issued || field==null || page.searchText!=query)return stop("搜索框已有内容，已保留")
            return startReread(page)
          }
          correction?.let{
            correction=null
            reselecting=false
            // A fresh literal only updates our own search. Reordering the
            // results invalidates a row selection, not a new search term.
            if(!issued || page.searchText!=query)return stop("搜索框已有内容，已保留")
            query=it
            replaceTarget(query)
            if(page.searchText!=query)transition.remember(offer.identities()+page.identities())
            forceChoice=true
            offered=null
            return if(page.searchText==query)issue(State.RESULTS,Job.WAIT) else issue(State.RESULTS,Job.QUERY,text=query)
          }
          if(page!=offer){
            // A stale row can never be clicked. Rebuild a picker only on our
            // own unchanged search, and require a fresh explicit selection.
            if(!issued || field==null || page.searchText!=query || page.title!=offer.title)
              return stop("好友列表已变化，请重新选择")
            if(++refreshCount>2)return retryCard(page,ContactRefresh.CHANGED)
            choice=null
            spellingRow=null
            spellingBody=null
            offered=null
            offeredIndices=emptyList()
            refreshed=true
            forceChoice=true
            return issue(State.RESULTS,Job.WAIT)
          }
          return (spellingRow?:choice)?.let{choose(it,page)}?:Command(Job.REVIEW)
        }
        if(page.searchText!=query)return waitFor("${draft.app} 没有显示指定搜索结果")
        searchWait.observe(page.searchFeedback)
        if(page.searchFeedback==SearchFeedback.LOADING)return settle(page,ContactRefresh.LOADING)
        if(unchangedRows(page)){
          sawPrevious=true
          return settle(page,ContactRefresh.CHANGED,12)
        }
        if(page.unreadableContacts)sawUnreadable=true
        // A request to see the list again is already a decision. Use the
        // current rows after the transition settles. Do not ask for a new
        // spelling, use a stale target, or silently pick the last result.
        if(reselecting && page.contacts.isNotEmpty()){
          if(repeats<2)return settle(page,ContactRefresh.CHANGED)
          return offerRows(page,page.contacts.indices.toList())
        }
        if(opinion!=null){
          // Returned IDs address this specific observation, never screen coordinates.
          if(opinion.type=="unusable"){
            // An invalid answer cannot select a person. Only an independent
            // empty result can justify a local expansion of our own query.
            if(issued && field!=null && page.contacts.isEmpty() && page.searchFeedback==SearchFeedback.EMPTY &&
                searchWait.ready(page.searchFeedback,attempts,repeats+1) && !sawCandidate && !sawUnreadable &&
                !forceChoice && !reselecting && draft.detail.isBlank() && !draft.fromMemory){
              availableSpellings.firstOrNull()?.let{
                query=it
                return issue(State.RESULTS,Job.QUERY,text=it)
              }
            }
            return offerRows(page,page.contacts.indices.toList())
          }
          if(opinion.type=="search"){
            if(usefulQuery(page,opinion.value)){
              query=opinion.value
              return issue(State.RESULTS,Job.QUERY,text=query)
            }
            // A rejected spelling is not a successful search. A single
            // supported form may still be usable with unambiguous evidence.
            if(resolvedEmpty(page))availableSpellings.singleOrNull()?.let{
              query=it
              return issue(State.RESULTS,Job.QUERY,text=it)
            }
            if(searchFeedback==null && issued && remainingSearches>0 && page.contacts.isEmpty() &&
                !page.unreadableContacts && !sawCandidate && !sawUnreadable && availableSpellings.isNotEmpty()){
              searchFeedback="上次建议没有执行。搜索词重复、与搜索框限制冲突或丢失了线索。请依据剩余读音或明确备注重新选择。"
              assessment=null
              return Command(Job.WAIT)
            }
          }
          val pick=opinion.indices.singleOrNull()?.takeIf{opinion.type=="choose"}
          if(pick!=null)return evaluatePick(page,pick)
          // "Unknown" is only an observation. A confirmed miss with an
          // unused, supported reading still has a reversible search step.
          if(opinion.type=="unknown" && issued && field!=null && !changing && !forceChoice &&
              !updatedByUser && draft.dictated && draft.detail.isBlank() && !draft.fromMemory &&
              page.searchFeedback==SearchFeedback.EMPTY && page.contacts.isEmpty() &&
              searchWait.ready(page.searchFeedback,attempts,repeats+1)){
            availableSpellings.firstOrNull()?.let{
              query=it
              return issue(State.RESULTS,Job.QUERY,text=it)
            }
          }
          return offerRows(page,opinion.indices.ifEmpty{page.contacts.indices.toList()})
        }
        // Keep the real row index through ranking. One exact name alongside
        // plausible alternatives is still a decision for the user.
        val matches=page.contacts.indices.filter{i->
          val name=page.contacts[i].name
          !recycled(page.contacts[i]) && MessageRequest.validDraft(name,draft.content) && names.contactCandidate(name,query)
        }
        if(page.contacts.any{it.visual}){
          // The result reader already compared a fresh frame and all owners.
          // Older row-only reads still need three stable observations.
          if(!resultReader.readAttempted && repeats<2)return settle(page,ContactRefresh.CHANGED)
          // A failed OCR reading can change one glyph of a correctly typed
          // name. Keep other visible, verified friend rows in the picker.
          val people=page.contacts.indices.filter{!recycled(page.contacts[it]) &&
            MessageRequest.validDraft(page.contacts[it].name,draft.content)}
          if(people.isNotEmpty()){
            // A unique, visible literal supported by the model may be
            // opened to verify the actual title. Phonetics, alternate
            // spellings and competing rows stay in the chooser.
            val id=matches.singleOrNull()
            if(id!=null && !surveying && issued && field!=null && !needsSpelling &&
                !reselecting && !refreshed && !readOnlyRetry && query==requestedName &&
                !draft.fromMemory && draft.detail.isBlank() && requestedName.length>=2 &&
                resultReader.proposed(page.contacts[id]) && memoryConsistent(page.contacts[id]) &&
                names.contactRank(page.contacts[id].name,query) in setOf(NameEvidence.Match.EXACT,NameEvidence.Match.FORM))
              return choose(id,page)
            forceChoice=true
            return offerRows(page,matches+(people-matches.toSet()))
          }
        }
        // Do not dismiss a late or briefly visible hit as an empty lookup.
        // A disappearing row is never actionable. Only current rows can be picked.
        if(matches.isNotEmpty())sawCandidate=true
        if(repeats<2)return settle(page,ContactRefresh.CHANGED)
        fun matchesDetail(i:Int)=draft.detail.isNotEmpty() && page.contacts[i].description==draft.detail
        // Treat a literal name + full remark as a single identity only on
        // our own stable search. Missing labels, duplicate rows, aliases and
        // phonetic matches still require the user. Never use row order.
        val index=matches.singleOrNull() ?: if(issued && field!=null && draft.detail.isNotBlank() &&
          matches.all{i->page.contacts[i].let{it.name==draft.recipient && it.source!=null && it.description.isNotBlank()}} &&
          matches.map{page.contacts[it].source}.distinct().size==matches.size){
          matches.singleOrNull(::matchesDetail)
        }else null
        automatic=null
        if(!forceChoice && !page.unreadableContacts && index!=null && query==draft.recipient && (draft.check==null || needsSpelling)){
          val unique=page.contacts[index]
          if(!unique.visual && unique.name==draft.recipient && (draft.detail.isEmpty() || matchesDetail(index))){
            if(memoryConsistent(unique)){
              if(!surveying)return choose(index,page)
              if(matches.size==1 && !needsSpelling)automatic=unique
            }
          }
        }
        if(matches.isEmpty()){
          if(!searchWait.ready(page.searchFeedback,attempts,repeats+1))return Command(Job.WAIT)
          if(changing && !page.unreadableContacts)return settle(page,ContactRefresh.CHANGED,12)
          if(page.unreadableContacts)return retryCard(page,ContactRefresh.UNREADABLE)
          // Local search or a single supported option on a confirmed miss.
          // Losing model access never revives an earlier spelling.
          val follow=if(updatedByUser || readOnlyRetry || changedResults>=3 ||
            resultReader.foundText && !draft.dictated && page.searchFeedback!=SearchFeedback.EMPTY ||
            resultReader.unboundPerson)null else availableSpellings.firstOrNull()
          if(issued && follow!=null && follow.length<=48){
            query=follow
            return issue(State.RESULTS,Job.QUERY,text=query)
          }
          if(!issued)return stop("已有搜索内容，已保留")
          if(field!=null)return retryCard(page,if(page.searchFeedback==SearchFeedback.EMPTY)
            ContactRefresh.EMPTY else ContactRefresh.BLANK)
        }
        // Allow a new literal name, never a row index, when the user
        // could not distinguish the matches from the review card.
        // Never distinguish two identical choices by their screen coordinates.
        // Truncate only after checking every visible match for duplicates.
        // Only re-order actual rows. A detail cannot promote a homophone to
        // an exact match, suppress a duplicate or select a row on its own.
        val ranked=matches.sortedWith(compareBy<Int>{names.contactRank(page.contacts[it].name,query)}
          .thenByDescending{matchesDetail(it)})
        val offerResult=offerRows(page,ranked)
        return if(ambiguous && !issued)stop("已有搜索内容，已保留") else offerResult
      }
      State.DETAIL->{
        if(page.editor!=null || page.searchText!=null || page.returnSource==null)
          return waitFor("未能安全打开补充信息")
        if(opinion==null)return waitFor("正在等待补充信息",RENDER_LIMIT)
        finding=opinion
        return issue(State.RESTORE,Job.BACK)
      }
      State.RESTORE->{
        if(page.editor==null)return waitFor("未能返回原来的会话")
        if(page!=origin){
          if(page.editor!="" || page.window!=origin?.window || page.field!=origin?.field)
            return stop("返回后会话已变化")
          return waitFor("未能重新核实刚才的会话")
        }
        origin=null
        phase=State.OPEN
        finding?.takeIf{it.type=="same" || it.type=="different"}?.let{assessed(page,it)}
        finding=null
        return Command(Job.WAIT)
      }
      State.OPEN->{
        val recent=selected?.recent==true
        if(recent && page.window==recentWindow && page.directorySource!=null && page.editor==null &&
          page.title==null && page.searchText==null && !page.send && !page.openChat && confirmTitle==null && clarify==null){
          if(attempts<4)return Command(Job.WAIT)
          if(openingMiss(Job.CONTACT))return Command(Job.WAIT)
        }
        if(page.searchText==query && page.field==field && page.window==searchWindow &&
            page.editor==null && !page.openChat && page.title==null && !page.send &&
            clarify==null && confirmTitle==null && !detailOpened){
          if(attempts<4 || repeats<2)return waitFor("等待好友页面切换",RENDER_LIMIT)
          if(openingMiss(Job.CONTACT))return Command(Job.WAIT)
          return stop("打开好友后仍停在搜索页，未进入单聊")
        }
        val approval=confirmTitle
        if(approval!=null){
          if(page!=approval)return stop("确认期间聊天对象或输入框已变化，未写入消息")
          if(!confirmedTitle)return Command(Job.REVIEW)
        }
        val review=clarify
        if(review!=null){
          if(page!=review)return stop("会话已变化，请重新核对")
          if(reviewing)return Command(Job.REVIEW)
          clarify=null
          assessment=null
          if(rechecking){
            rechecking=false
            return issue(State.OPEN,Job.WAIT)
          }
          if(!page.backToList || page.editor!="")return stop("无法返回好友列表")
          returned=true
          returningQuery=query.takeIf{!reselecting && issued && field!=null}
          query=restart?:return stop("没有新的查找目标")
          entry=ContactEntryRecovery()
          entry.leavingChat()
          restart=null
          forceChoice=true
          selected=null
          choice=null
          spellingRow=null
          spellingBody=null
          if(!reselecting)replaceTarget(query)
          return issue(State.START,Job.RETURN)
        }
        if(recent){
          // Neither the visible row nor a model vote permits a write. The
          // fresh chat must show its full selected label or the exact original
          // name. Another prefix with the same suffix is a different target.
          val actual=page.title
          val known=actual!=null && ContactArea.validName(actual) && !ChatHeader.blocked(actual) &&
            (ContactIdentity.displayKey(actual)==ContactIdentity.displayKey(name) ||
              ContactIdentity.displayKey(actual)==ContactIdentity.displayKey(requestedName))
          if(page.openChat || page.searchText!=null || page.failed || page.outgoingPending ||
            page.send || !page.editor.isNullOrEmpty())return stop("当前会话有变化，未写入消息")
          if(actual==null && page.headerIssue!=ChatHeader.Issue.CONFLICT && attempts<6)return Command(Job.WAIT)
          if(!known || page.headerIssue==ChatHeader.Issue.CONFLICT){
            if(page.editor=="" && page.backToList && page.returnSource!=null && page.field!=null){
              selected=null
              returned=true
              entry.leavingChat()
              return issue(State.START,Job.RETURN)
            }
            return stop("会话标题与所选联系人不符，未写入消息")
          }
        }
        if(opinion?.type=="inspect"){
          val id=opinion.indices.single()+1
          if(id !in available(page))return stop("页面入口已变化")
          origin=page
          inspected.add(page.destinations[id-1].source)
          return issue(State.DETAIL,Job.INSPECT,id-1)
        }
        if(opinion?.type=="different")return stop("模型判断当前聊天与所选联系人不符")
        // A visual selection never grants authority to write into an
        // unidentified composer, even if the model replies "same".
        if(selected?.visual==true && page.title==null){
          if(page.headerIssue==ChatHeader.Issue.CONFLICT || attempts>=6){
            if(page.editor=="" && page.backToList){clarify=page;return Command(Job.REVIEW)}
            return stop("未核实到所选好友的单聊标题，消息已保留")
          }
          return Command(Job.WAIT)
        }
        // An alias can legitimately differ from the selected name. A
        // visible title the user just rejected is stronger counterevidence
        // than a model's "same", even if the two names sound identical.
        val rejected=updatedByUser && opinion?.type=="same" && when{
          page.title!=null->transition.rejectedTitle(requestedName,name,page.title)
          else->page.headerLines.any{transition.rejectedTitle(requestedName,name,it.text)}
        }
        if(opinion!=null && (opinion.type!="same" || rejected)){
          if(page.editor!="" || page.headerIssue==ChatHeader.Issue.CONFLICT && page.headerLines.isEmpty())
            return stop("无法确认当前聊天对象")
          clarify=page
          return Command(Job.REVIEW)
        }
        if(page.title==null && (opinion?.type!="same" || page.headerLines.isEmpty())){
          val reason=when{
            page.headerIssue==ChatHeader.Issue.CONFLICT->"聊天顶部有多个姓名或群聊标记，无法确认是所选好友"
            page.headerIssue==ChatHeader.Issue.UNREADABLE->"本机识别未能读清聊天标题"
            page.editor==null->"未看到能核对的单聊标题和消息输入框"
            else->"找到了输入框，但无法定位可核对的单聊标题"
          }
          return waitFor(reason,RENDER_LIMIT)
        }
        val visual=selected?.visual==true
        val exactTitle=page.title!=null && ContactIdentity.displayKey(page.title)==ContactIdentity.displayKey(name)
        val relatedTitle=visual && page.title!=null && requestedName.length>=2 &&
          ContactIdentity.displayKey(page.title).contains(ContactIdentity.displayKey(requestedName),true) &&
          ContactIdentity.displayKey(name).contains(ContactIdentity.displayKey(requestedName),true) &&
          !transition.rejectedTitle(requestedName,name,page.title)
        if(visual && (page.headerIssue==ChatHeader.Issue.CONFLICT || page.title==null ||
            !ContactArea.validName(page.title) || ChatHeader.blocked(page.title) || !exactTitle && !relatedTitle)){
          if(page.editor=="" && page.backToList){clarify=page;return Command(Job.REVIEW)}
          return stop("实际聊天标题与所选好友不符，消息已保留")
        }
        if(!recent && !visual && opinion?.type!="same" && page.title!=null && page.title!=name && (!uniqueLabel || ContactIdentity.displayKey(page.title)!=ContactIdentity.displayKey(name))){
          // Some profile transitions briefly restore the previous thread.
          // Observe only. Even a match must still stabilize before writing.
          if(detailOpened && page.editor=="")return waitFor("${draft.app} 当前聊天对象与所选好友不一致",9)
          if(page.imageTitle)return stop("从画面读到的聊天标题与所选好友不一致")
          return stop("${draft.app} 当前聊天对象与所选好友不一致")
        }
        if(page.openChat && page.editor==null && !detailOpened){
          detailOpened=true
          return issue(State.OPEN,Job.CHAT)
        }
        if(page.editor==null)return waitFor("未找到聊天输入框",RENDER_LIMIT)
        if(page.editor.isNotEmpty())return stop("聊天框里已有草稿，已保留")
        if(repeats<1)return waitFor("${draft.app} 会话不稳定",RENDER_LIMIT)
        if(recent || visual && (choice==null || !exactTitle)){
          if(page.field==null || page.failed || page.openChat)return stop("无法核对当前单聊的输入框")
          if(approval==null){confirmTitle=page;return Command(Job.REVIEW)}
          confirmTitle=null
          confirmedTitle=false
        }
        if(page.failed || page.outgoingPending)return stop("当前聊天有未发送的消息，已保留原文")
        composerTitle=page.title
        composerIssue=page.headerIssue
        composerLines=page.headerLines
        priorImage=page.imageTitle
        composerWindow=page.window
        field=page.field
        prior=page.outgoing
        beforeWrite=page.timeline
        return issue(State.EDIT,Job.WRITE,text=draft.content)
      }
      State.EDIT->{
        if(waitingForFrame(page))return Command(Job.WAIT)
        if(!sameComposer(page))return stop("${draft.app} 会话已变化")
        if(page.editor.isNullOrEmpty())return waitFor("未能核对已填入的正文",RENDER_LIMIT)
        if(page.editor!=draft.content || !sameHistory(page) || page.outgoingPending)return stop("消息或会话内容发生了变化")
        if(!page.send || repeats<1 || receipt.retryBefore(attempts))return waitFor("未能核对发送按钮",RENDER_LIMIT)
        // Consume before clicking. No retry is allowed, even on a failed
        // binder callback, process death, timeout or missing receipt.
        beforeSend=page.timeline
        sent=true
        return issue(State.VERIFY,Job.SEND)
      }
      State.VERIFY->{
        if(waitingForFrame(page))return Command(Job.WAIT)
        // A transient layout pass can remove the chat toolbar or the
        // empty field. Never use an absent field or a changed title as proof.
        if(page.window==composerWindow && !page.failed && page.searchText==null && !page.openChat &&
            !page.send && page.headerIssue!=ChatHeader.Issue.CONFLICT && field!=null &&
            (page.title==null && page.field==field && page.editor=="" ||
             page.title==composerTitle && page.editor==null && page.field==null) && attempts<5)
          return Command(Job.WAIT)
        if(!sameConversation(page) || page.searchText!=null || page.openChat || receipt.blocked)
          return stop("未能核对 ${draft.app} 的发送结果")
        if(page.failed){
          if(page.field==field && page.editor!=null)receipt.note(page)
          return stop("未能核对 ${draft.app} 的发送结果")
        }
        receipt.note(page)
        // A history row can reappear when the IME collapses. It must also
        // be the newest outgoing bubble, with no unresolved send indicator.
        if(page.editor=="" && !page.outgoingPending && !receipt.pending && repeats>=1 && (nativeReceipt(page) || receipt.confirmed)){
          verifiedSend=true
          return issue(State.CLOSED,Job.DONE)
        }
        if(!page.editor.isNullOrEmpty() && page.editor!=draft.content)return stop("输入框已有新内容，未再次发送")
        return waitFor("尚未看到新消息",12)
      }
      State.CLOSED->return Command(Job.STOP)
    }
  }

  private fun entryHelp(due:Boolean):Command{
    if(!due && !entry.guided)return Command(Job.WAIT)
    entry.guide()
    // Another person may have navigated in the meantime. Never let an
    // exact match alone authorize delivery after this hand-off.
    forceChoice=true
    return Command(Job.GUIDE)
  }
}
