package app.kivio.agent

import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import java.net.URLEncoder

/** A task-local, read-only search route. The model supplies a public term.
 * The installed app and Android supply the component, never the model or page. */
internal class PostSearchLink {
  enum class Route(private val prefix:String){
    NATIVE("twitter://search?query="),
    X("https://x.com/search?q="),
    TWITTER("https://twitter.com/search?q=");

    fun url(term:String)=prefix+URLEncoder.encode(term,"UTF-8").replace("+","%20")

    @Suppress("DEPRECATION")
    fun resolve(manager:PackageManager,term:String):Intent? {
      val intent=Intent(Intent.ACTION_VIEW,Uri.parse(url(term))).setPackage(PACKAGE)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val info=manager.resolveActivity(intent,PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?:return null
      if(info.packageName!=PACKAGE || !info.enabled || !info.exported || !info.applicationInfo.enabled ||
        !info.permission.isNullOrEmpty())return null
      return intent.setComponent(ComponentName(PACKAGE,info.name))
    }
  }

  private data class Offer(val window:Int,val goal:String,val route:Route,val unsent:Control?,
                           val author:PostAuthor?,val frame:PageFacts.Observation?)
  private data class Pending(val route:Route,val value:String,val goal:String,var reads:Int=0,
                             var header:Pair<Int,SearchFeedback>?=null)
  private var offered:Offer?=null
  private var pending:Pending?=null
  private val disabled=mutableSetOf<Route>()
  // One immutable record per issued lookup. A pause copies these facts but
  // never the old controls, display grant, settling counter or pending action.
  private enum class Stage { ISSUED, STARTED, FAILED, UNCONFIRMED, OBSERVED }
  private data class Receipt(val goal:String,val term:String,val stage:Stage)
  private val issued=linkedMapOf<String,Receipt>()
  private fun record(call:Pending,stage:Stage){
    issued[PublicQuery.key(call.value)]=Receipt(call.goal,call.value,stage)
  }
  private fun markMiss(call:Pending){
    record(call,if(issued[PublicQuery.key(call.value)]?.stage==Stage.STARTED)Stage.UNCONFIRMED else Stage.FAILED)
  }
  private var checked=false
  private var resolved=false
  private var displayBlocked=false
  val checking get()=pending!=null
  fun attempted(value:String)=issued.keys.any{PublicQuery.attemptKey(value)==PublicQuery.attemptKey(it)}

  // Keep the one-shot terms across a pause. The offer, pending launch,
  // display check and editor all have to be acquired again on the live page.
  fun receipts()=PostSearchLink().also{next->
    next.issued.putAll(issued)
    pending?.let(next::markMiss)
  }

  // Resolving an ACTION_VIEW filter only advertises a potential route.
  // Resolve again for the actual term before startActivity.
  fun prepare(page:ObservedPage,goal:String,available:(Route)->Boolean)=prepare(page,goal,null,available)
  fun prepare(page:ObservedPage,goal:String,owned:VisibleQuery?,available:(Route)->Boolean){
    offered=null
    if(pending!=null || issued.size>=4 || !inScope(page,goal))return
    // An editor populated by someone else still prevents a launch. For
    // our own unsent edit, allow a direct lookup if there is no verified
    // submission control. It cannot press a key or modify the editor.
    val unsent=if(!hasPendingField(page))null else {
      val field=page.nodes.singleOrNull{it.kind=="search"}?:return
      if(owned==null || owned.spent || !owned.matches(page,field) ||
         !PostResultPage.editField(field) || !validQuery(goal,field.context) ||
         field.imeSearch.isNotEmpty() || page.nodes.any{it.kind=="tap" &&
           VisibleNavigation.submitButton(page,Decision("tap",it.id))})return
      field
    }
    checked=true
    val route=Route.entries.firstOrNull{it !in disabled && available(it)}?:return
    resolved=true
    val author=if(unsent==null)PostAuthor.read(page,goal) else null
    offered=Offer(page.window,goal,route,unsent,author,page.observation.takeIf{author!=null})
  }
  fun available(page:ObservedPage,goal:String)=offered?.let{offer->
    offer.window==page.window && offer.goal==goal && inScope(page,goal) &&
      (if(offer.unsent==null)!hasPendingField(page)
       else page.nodes.none{it.kind=="search"} || page.nodes.singleOrNull{it.kind=="search"}==offer.unsent)
  }==true

  fun publicAuthor(page:ObservedPage,goal:String):String?{
    val author=offered?.author?:return null
    return author.handle.takeIf{available(page,goal) && PostAuthor.read(page,goal)==author}
  }
  private fun accepts(page:ObservedPage,goal:String,value:String):Boolean{
    val author=offered?.author
    if(author==null || !PostAuthor.selector.containsMatchIn(value))return validQuery(goal,value)
    return PostAuthor.read(page,goal)==author && validQuery(goal,value,author)
  }
  fun refusal(page:ObservedPage,goal:String,value:String):PublicQuery.Refusal?=when{
    !available(page,goal)->PublicQuery.Refusal.UNAVAILABLE
    PublicQuery.key(value)==PostResultPage.query(page)?.let(PublicQuery::key)->PublicQuery.Refusal.CURRENT
    attempted(value)->PublicQuery.Refusal.REPEATED
    !accepts(page,goal,value)->PublicQuery.Refusal.OUT_OF_SCOPE
    else->null
  }
  fun permits(page:ObservedPage,goal:String,value:String)=refusal(page,goal,value)==null
  fun unsent(value:String)=offered?.unsent?.context==value

  fun take(page:ObservedPage,goal:String,value:String):Route? {
    if(!permits(page,goal,value))return null
    val offer=offered?:return null
    if(offer.author?.matches(value)==true && offer.frame===page.observation)return null
    // Planning hides non-actionable editors. Dispatch uses only the raw
    // live observation and must match the editor checked above.
    if(offer.unsent!=null && page.nodes.singleOrNull{it.kind=="search"}!=offer.unsent)return null
    val route=offer.route
    offered=null
    pending=Pending(route,value,goal).also{record(it,Stage.ISSUED)}
    return route
  }

  fun missed(){
    val active=pending?:return
    disabled.add(active.route)
    markMiss(active)
    pending=null
  }
  fun unavailable(){
    // Replanning may still use the original display's visible controls.
    // No URI was issued and no attempted query is recorded.
    offered=null
    displayBlocked=true
    disabled.addAll(Route.entries)
  }
  // A model proposal, a resolved intent and a successful startActivity
  // have different meanings. Only the last may match a delayed header.
  fun started(){
    val active=pending?:return
    record(active,Stage.STARTED)
  }

  // Late arrivals use exactly the same inert title, tab and editor checks
  // as the first observations. Never turn a matching body into a receipt.
  fun delayed(before:ObservedPage,page:ObservedPage,goal:String):String? {
    if(before.app!=page.app || before.window!=page.window || before.searchFeedback!=page.searchFeedback ||
       !PostExcerpt.scoped(before,goal) || !PostExcerpt.scoped(page,goal))return null
    val entry=issued.values.singleOrNull{r->r.stage==Stage.UNCONFIRMED && r.goal==goal &&
      PostResultPage.matches(page,r.term) && PostResultPage.matches(before,r.term)
    }?:return null
    issued[PublicQuery.key(entry.term)]=entry.copy(stage=Stage.OBSERVED)
    return entry.term
  }
  fun status(goal:String,english:Boolean):String?{
    val current=issued.values.filter{it.goal==goal}
    val sent=current.filter{it.stage==Stage.UNCONFIRMED}.map{it.term}.takeLast(2)
    if(sent.isNotEmpty()){
      val terms=sent.joinToString(if(english)" and " else "、"){if(english)"“$it”" else "「$it」"}
      return if(english)"Requested $terms in X but couldn't verify the results page."
        else "已请求 X 搜索$terms，未核实到对应结果页。"
    }
    return when {
      current.any{it.stage==Stage.OBSERVED || it.stage==Stage.STARTED} -> null
      displayBlocked -> if(english)"Could not confirm X was only on the secondary display." else "未能确认 X 仅在副屏运行，未启动应用内搜索。"
      current.isNotEmpty() -> if(english)"Could not launch the search in X." else "未能在 X 中启动搜索。"
      resolved -> if(english)"An X search route was available but no search was launched." else "X 有可用搜索入口，但未发起搜索。"
      checked -> if(english)"No supported X search link was found." else "未找到当前 X 支持的搜索链接。"
      else -> null
    }
  }
  // A changing feed has no bearing on a query sent directly to the
  // validated package. Recheck both trees, the display and task at dispatch.
  fun current(before:ObservedPage,now:ObservedPage,goal:String,step:Decision)=step.type=="search" &&
    before.app==now.app && before.window==now.window && before.selectedTabs==now.selectedTabs &&
    before.headings==now.headings && before.nodes.filter{it.kind=="search"}==now.nodes.filter{it.kind=="search"} &&
    before.searchFeedback==now.searchFeedback && permits(before,goal,step.value) && permits(now,goal,step.value)
  fun unconfirmed(goal:String)=issued.values.filter{
    it.goal==goal && (it.stage==Stage.UNCONFIRMED || it.stage==Stage.FAILED)
  }.map{it.term}

  /** An editor echo is neither a result nor permission to change text.
   * An actual launch, exact term and two matching native editor observations
   * may expose the app's named search key after the ordinary settle period. */
  data class Landing(val window:Int,val goal:String,val field:Control,val button:Control){
    fun matches(page:ObservedPage,request:String)=page.window==window && request==goal &&
      inScope(page,request) && PostResultPage.submitTarget(page,field)==button
  }
  fun landing(page:ObservedPage,goal:String):Landing?{
    val active=pending?:return null
    if(active.goal!=goal || active.header!=null || !inScope(page,goal) ||
       issued[PublicQuery.key(active.value)]?.stage!=Stage.STARTED)return null
    val field=page.nodes.singleOrNull{it.kind=="search"}?:return null
    if(field.context!=active.value)return null
    return Landing(page.window,goal,field,PostResultPage.submitTarget(page,field)?:return null)
  }
  fun finishLanding(page:ObservedPage,goal:String,offer:Landing):Boolean{
    if((pending?.reads?:0)<5 || landing(page,goal)!=offer)return false
    pending=null
    return true
  }

  /** Two fresh trees, same live window, same specific query and same result
   * status. Neither an edit echo nor an Android launch is a search receipt. */
  fun observe(page:ObservedPage,goal:String):String? {
    val action=pending?:return null
    // A real search often echoes its term before the tabs appear. A
    // populated field blocks new launches, but permit a passive settle.
    if(goal!=action.goal || !PostExcerpt.scoped(page,goal)){missed();return null}
    val now=if(PostResultPage.matches(page,action.value))
      page.window to page.searchFeedback else null
    if(now!=null && now==action.header){
      record(action,Stage.OBSERVED)
      pending=null
      return action.value
    }
    action.header=now
    if(++action.reads>=6 && (now==null || action.reads>=7))missed()
    return null
  }

  companion object {
    private const val PACKAGE="com.twitter.android"
    const val GUIDE="""searchProgress.appSearch 为 true 时，可直接在当前副屏应用内查帖，返回 {"type":"search","value":"公开搜索词"}，无需输入框、控件编号或网址。若 enteredOnly 已填未提交且没有 submitSearch，可用此入口查同一词。根据当前页面、已读内容和仍缺的依据，决定继续阅读、换路径或换词检索。请求发出后看实际结果页。"""
    private val nonQuery=Regex("""[&=?？!！。；;\\/%]|(?:^|\s)(?:url|site|inurl|to):|(?:\b[a-z0-9-]+\.)+[a-z]{2,}\b""",RegexOption.IGNORE_CASE)
    private fun validQuery(goal:String,value:String,author:PostAuthor?=null)=value.trim()==value && value!=goal &&
      RunTrace.validQuery("X",value) && !nonQuery.containsMatchIn(value) &&
      !ScreenPrivacy.sensitiveCaption.containsMatchIn(value) &&
      (if(author!=null && PostAuthor.selector.containsMatchIn(value))author.matches(value) &&
        PublicQuery.safeRecoveryText(value)
       else PublicQuery.allowed(PACKAGE,goal,value) && PublicWeb.Topic(PostExcerpt.lookupScope(goal)).mentions(value))
    private fun inScope(page:ObservedPage,goal:String)=page.app==PACKAGE && page.window>=0 &&
      !goal.contains("site:",true) && PostExcerpt.scoped(page,goal) && PublicWeb.Topic(PostExcerpt.lookupScope(goal)).hasTerms
    private fun hasPendingField(page:ObservedPage)=page.nodes.any{it.kind=="search" && it.context.isNotBlank()} &&
      PostResultPage.query(page)==null
    fun eligible(page:ObservedPage,goal:String)=inScope(page,goal) && !hasPendingField(page)
    fun valid(page:ObservedPage,goal:String,value:String)=eligible(page,goal) &&
      validQuery(goal,value,PostAuthor.read(page,goal))
  }
}
