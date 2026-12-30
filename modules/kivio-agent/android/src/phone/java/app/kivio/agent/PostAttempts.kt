package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Public app searches for this step only. An accepted edit, an explicit
 * submission and a visible result page can occur independently. A result
 * page can inform replanning but never authorizes editing or proves a post. */
internal class PostAttempts {
  private data class Edit(val window:Int,val value:String,val goal:String,val attempted:Boolean=false)
  private data class Attempt(val value:String,val submitted:Boolean,val result:Boolean,val app:String,val goal:String,
                             val empty:Boolean=false,val leads:Set<Int> = emptySet(),val observedLink:Boolean=false){
    fun matches(app:String,goal:String)=this.app==app && this.goal==goal
  }
  private var typed:Edit?=null
  private val terms=linkedMapOf<String,Attempt>()
  private var excerpt:String?=null
  private val earlier=linkedSetOf<PostExcerpt.Lead>()
  private var leadGoal:String?=null
  @Volatile var submittedCount=0
    private set
  val observedTerms:List<String>
    @Synchronized get()=terms.values.map{it.value}

  // Copy immutable submission/result receipts, never the editor, a draft,
  // page excerpts or future controls. Old callbacks keep their own copy.
  @Synchronized fun receipts()=PostAttempts().also{next->
    for((key,attempt) in terms)next.terms[key]=attempt.copy(empty=false,leads=emptySet())
    next.submittedCount=submittedCount
  }

  private fun remember(value:String,submitted:Boolean,app:String,goal:String,observedLink:Boolean=false){
    val key=PublicQuery.key(value)
    val prior=terms[key]?.takeIf{it.matches(app,goal)}
    if(!submitted && prior!=null){
      terms[key]=prior.copy(result=true,observedLink=observedLink || prior.observedLink)
      return
    }
    terms.remove(key)
    if(terms.size>=6)terms.remove(terms.keys.first())
    terms[key]=Attempt(value,submitted,!submitted || prior?.result==true,app,goal,
      observedLink=observedLink || prior?.observedLink==true)
  }

  private fun verified(app:String,goal:String)=terms.values.filter{
    // An exact, independently observed app result survives the loss of
    // the originating page. It records an attempt, never a new permission.
    it.matches(app,goal) && (it.submitted || it.result) && (it.observedLink || PublicQuery.allowed(app,goal,it.value))
  }

  // A submission followed by the matching results is one query. Merely
  // entering text or tapping a suggestion cannot increase coverage.
  @Synchronized fun distinctQueries(app:String,goal:String):List<String>{
    if(!PublicQuery.supports(app,goal))return emptyList()
    return verified(app,goal).map{it.value}.distinctBy(PublicQuery::attemptKey)
  }

  companion object {
    // Return the user's own spelling. A topical substring in a longer
    // saved search, or part of a longer product name, is insufficient.
    fun requestedTerm(term:String,app:String,goal:String):String? {
      if(!PublicQuery.supports(app,goal) || !PublicQuery.allowed(app,goal,term) ||
         ScreenPrivacy.sensitiveCaption.containsMatchIn(term))return null
      val query=term.trim()
      if(!PublicWeb.Topic(goal).mentions(query))return null
      return Regex("(?<![a-z0-9_])"+Regex.escape(query)+"(?![a-z0-9_])",RegexOption.IGNORE_CASE)
        .find(goal)?.value
    }
  }

  @Synchronized fun observe(page:ObservedPage,goal:String,english:Boolean,before:ObservedPage,
                            link:PostSearchLink?=null,confirmed:(String)->Unit={}){
    if(leadGoal!=null && goal!=leadGoal){
      earlier.clear()
      excerpt=null
      leadGoal=null
    }
    if(page.window!=before.window || page.app!=before.app || !PostNavigation.supports(page) ||
       !PublicQuery.supports(page.app,goal))return
    // Match individual leads, never a position in a changing feed. Reusing
    // a lead for planning grants neither a reference nor an action.
    var leads=emptySet<Int>()
    if(PostExcerpt.scoped(before,goal)){
      val current=PostExcerpt.cards(page,goal)
      if(current.isNotEmpty()){
        val previous=PostExcerpt.cards(before,goal).map{it.lead}.toSet()
        val stable=current.filter{it.lead in previous}
        // Compare only for a planning hint. A changing relative time on
        // the same short excerpt does not make another independent source.
        leads=stable.map{(it.lead.author.lowercase() to it.lead.text).hashCode()}.toSet()
        leadGoal=goal
        for(card in stable){
          earlier.add(card.lead)
          if(earlier.size>3)earlier.remove(earlier.first())
        }
        // The optional release-specific fallback isn't a general answer.
        // For other subjects keep leads with the planner until verified.
        if(excerpt==null && page.text==before.text && page.rows==before.rows && PublicWeb.publicUpdate(goal))
          excerpt=PostExcerpt.summary(stable,goal,english)
      }
    }
    // An existing results page may have been reached by a suggestion, an
    // image-guided tap or an earlier visit. Verify the query in both live
    // trees, since editor values aren't in the page's ordinary text list.
    val late=link?.delayed(before,page,goal)
    val current=late?:PostResultPage.query(page)?:return
    val key=PublicQuery.key(current)
    if(late==null && key!=PublicQuery.key(PostResultPage.query(before)?:return))return
    val value=terms[key]?.takeIf{it.matches(page.app,goal)}?.value?:
      typed?.takeIf{it.goal==goal && PublicQuery.key(it.value)==key}?.value?:late?:requestedTerm(current,page.app,goal)?:return
    remember(value,false,page.app,goal,observedLink=late!=null)
    val attempt=terms.getValue(key)
    val empty=page.searchFeedback==SearchFeedback.EMPTY && before.searchFeedback==SearchFeedback.EMPTY &&
      page.selectedTabs==before.selectedTabs && PostExcerpt.publicHeaders(before) && PostExcerpt.publicHeaders(page)
    terms[key]=attempt.copy(empty=empty,leads=(attempt.leads+leads).toList().takeLast(12).toSet())
    if(late!=null && !attempt.submitted)confirmed(late)
  }

  // Only task-owned inputs and revalidated public results. An editor echo
  // and a submitted search are not evidence that a post was found.
  @Synchronized fun feedback(page:ObservedPage,goal:String):JSONObject? {
    if(!PostNavigation.safe(page) || !PublicQuery.supports(page.app,goal))return null
    val allowed=verified(page.app,goal)
    val queries=allowed.map{it.value}.distinctBy(PublicQuery::attemptKey)
    return JSONObject().put("feedback",page.searchFeedback.name).apply{
      fun include(name:String,values:List<String>){if(values.isNotEmpty())put(name,JSONArray(values))}
      put("distinctQueryCount",queries.size)
      include("termHints",PublicQuery.termHints(page.app,goal,queries))
      include("observedTerms",allowed.filter{it.result}.map{it.value})
      include("submittedTerms",allowed.filter{it.submitted}.map{it.value})
      include("emptyTerms",allowed.filter{it.empty}.takeLast(2).map{it.value})
      // Hashes can inform planning, never approve a source, suppress an
      // action, or leave this task. A new lead clears the overlap hint.
      val prior=mutableSetOf<Int>()
      val same=allowed.distinctBy{PublicQuery.attemptKey(it.value)}.filter{attempt->
        val repeated=!attempt.empty && attempt.leads.isNotEmpty() && prior.containsAll(attempt.leads)
        prior.addAll(attempt.leads)
        repeated
      }
      include("sameLeadTerms",same.takeLast(2).map{it.value})
      typed?.takeIf{it.goal==goal && it.window==page.window && PublicQuery.key(it.value) !in terms &&
        PublicQuery.allowed(page.app,goal,it.value)}?.let{
          put(if(it.attempted)"unconfirmedSearch" else "enteredOnly",it.value)
        }
    }
  }

  @Synchronized fun tried(value:String):Boolean{
    val key=PublicQuery.attemptKey(value)
    return terms.values.any{PublicQuery.attemptKey(it.value)==key} ||
      typed?.let{it.attempted && PublicQuery.attemptKey(it.value)==key}==true
  }

  // A populated editor has not yet submitted a search. Keep its display
  // receipt separate from both the submission and the eventual result.
  @Synchronized fun entered(landing:PostSearchLink.Landing){
    typed=Edit(landing.window,landing.field.context,landing.goal)
  }

  /** Accept only a matching pair of live app result headers. A link never
   * acquires an editor or increments the IME submission counter. */
  @Synchronized fun observeLink(link:PostSearchLink,page:ObservedPage,goal:String):String? {
    val term=link.observe(page,goal)?:return null
    typed=null
    remember(term,false,page.app,goal,observedLink=true)
    return term
  }

  // A previous observation can inform query planning, never provide an
  // element id, a new edit capability, or a reference for completion.
  @Synchronized fun previous(page:ObservedPage,goal:String,current:List<PostExcerpt.Card>)=
    if(earlier.isEmpty() || goal!=leadGoal || !PostExcerpt.scoped(page,goal))emptyList()
    else earlier.filterNot{lead->current.any{it.lead==lead}}.takeLast(2)

  // A missing Android callback spends the same one-shot search key, but
  // cannot count as a submission. A later result title can still prove a read.
  @Synchronized fun unconfirmed(page:ObservedPage,step:Decision,goal:String){
    val edit=matchingKey(page,step,goal)?:return
    typed=edit.copy(attempted=true)
  }
  private fun matchingKey(page:ObservedPage,step:Decision,goal:String):Edit? {
    val edit=typed?.takeIf{!it.attempted && it.goal==goal && it.window==page.window}?:return null
    if(step.type!="tap" || !PostNavigation.safe(page) || !PublicQuery.supports(page.app,goal) ||
       !PublicQuery.allowed(page.app,goal,edit.value))return null
    val field=page.nodes.singleOrNull{it.kind=="search"}?.takeUnless{it.inCollection}?:return null
    return edit.takeIf{field.context==it.value && (field.id==step.id && VisibleNavigation.searchAction(field.imeSearch) ||
      VisibleNavigation.submitButton(page,step))}
  }

  // Called only after the owner dispatched the validated native action.
  @Synchronized fun sent(page:ObservedPage,step:Decision,goal:String):String? {
    if(step.type=="type"){
      if(!PostNavigation.safe(page) || !PublicQuery.supports(page.app,goal))return null
      val field=page.nodes.singleOrNull{it.kind=="search"}?.takeUnless{it.inCollection}?:return null
      if(field.id!=step.id)return null
      typed=step.value.takeIf{PublicQuery.allowed(page.app,goal,it) &&
        ScreenPrivacy.scrub(it)==it && !ScreenPrivacy.sensitiveCaption.containsMatchIn(it)}?.let{Edit(page.window,it,goal)}
      return typed?.value
    }
    val edit=matchingKey(page,step,goal)?:return null
    val field=page.nodes.single{it.kind=="search"}
    val button=page.nodes.singleOrNull{it.id==step.id}?:return null
    if(PostResultPage.queryRow(page,button,field)){
      // An exact suggestion can also just complete the input. Wait for a
      // matching results header on two live trees before reporting it.
      typed=edit.copy(attempted=true)
      return null
    }
    val query=edit.value
    typed=null
    submittedCount++
    remember(query,true,page.app,goal)
    return query
  }

  @Synchronized fun report(english:Boolean,linkStatus:String?=null):String {
    fun quoted(submitted:Boolean)=terms.values.filter{it.submitted==submitted}.takeLast(2)
      .joinToString(if(english)" and " else "、"){(value,_)->if(english)"“$value”" else "「$value」"}
    val sent=quoted(true)
    val seen=quoted(false)
    val pending=typed?.value?.takeUnless{PublicQuery.key(it) in terms}
    val lines=mutableListOf<String>()
    if(sent.isNotEmpty())lines.add(if(english)"Searched for $sent." else "已搜索$sent。")
    if(seen.isNotEmpty())lines.add(if(english)"Saw the results page for $seen." else "已看到${seen}的搜索结果页。")
    if(pending!=null)lines.add(if(english)"Entered “$pending” but couldn't verify submission."
      else "已输入「$pending」，未确认提交搜索。")
    if(lines.isEmpty() && linkStatus!=null)lines.add(linkStatus)
    if(lines.isEmpty())lines.add(if(english)"I couldn't verify whether a search was submitted in the app."
      else "未能确认应用内是否提交了搜索。")
    val status="X · "+lines.joinToString(if(english)" " else "")
    return status+(excerpt?.let{"\n"+it}?:if(english)" No matching post was verified." else "尚未核实到符合要求的帖文。")
  }
}
