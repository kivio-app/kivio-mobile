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

  private data class Offer(val window:Int,val goal:String,val route:Route,val unsent:Control?)
  private data class Pending(val route:Route,val value:String,val goal:String,var reads:Int=0,
                             var header:Pair<Int,SearchFeedback>?=null)
  private var offered:Offer?=null
  private var pending:Pending?=null
  private val disabled=mutableSetOf<Route>()
  private val issued=linkedSetOf<String>()
  private val misses=linkedSetOf<String>()
  private val launched=linkedMapOf<String,String>()
  private var checked=false
  private var resolved=false
  private var displayBlocked=false
  val checking get()=pending!=null
  fun attempted(value:String)=issued.any{PublicQuery.attemptKey(value)==PublicQuery.attemptKey(it)}

  // Keep the one-shot terms across a pause. The offer, pending launch,
  // display check and editor all have to be acquired again on the live page.
  fun receipts()=PostSearchLink().also{next->
    next.issued.addAll(issued)
    next.misses.addAll(misses)
    next.launched.putAll(launched)
    pending?.let{next.misses.add(it.value)}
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
    offered=Offer(page.window,goal,route,unsent)
  }
  fun available(page:ObservedPage,goal:String)=offered?.let{offer->
    offer.window==page.window && offer.goal==goal && inScope(page,goal) &&
      (if(offer.unsent==null)!hasPendingField(page)
       else page.nodes.none{it.kind=="search"} || page.nodes.singleOrNull{it.kind=="search"}==offer.unsent)
  }==true

  fun permits(page:ObservedPage,goal:String,value:String)=available(page,goal) &&
    !attempted(value) && PublicQuery.key(value)!=PostResultPage.query(page)?.let(PublicQuery::key) &&
    validQuery(goal,value)
  fun unsent(value:String)=offered?.unsent?.context==value

  fun take(page:ObservedPage,goal:String,value:String):Route? {
    if(!permits(page,goal,value))return null
    val offer=offered?:return null
    // Planning hides non-actionable editors. Dispatch uses only the raw
    // live observation and must match the editor checked above.
    if(offer.unsent!=null && page.nodes.singleOrNull{it.kind=="search"}!=offer.unsent)return null
    val route=offer.route
    offered=null
    issued.add(PublicQuery.key(value))
    pending=Pending(route,value,goal)
    return route
  }

  fun missed(){
    val active=pending?:return
    disabled.add(active.route)
    misses.add(active.value)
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
    launched[PublicQuery.key(active.value)]=active.value
  }
  fun delayed(page:ObservedPage,goal:String,current:String)=launched[PublicQuery.key(current)]?.takeIf{
    it in misses && PostExcerpt.scoped(page,goal) && validQuery(goal,it)
  }
  fun status(goal:String,english:Boolean):String?{
    val sent=launched.values.filter{validQuery(goal,it) && it in misses}.takeLast(2)
    if(sent.isNotEmpty()){
      val terms=sent.joinToString(if(english)" and " else "、"){if(english)"“$it”" else "「$it」"}
      return if(english)"Requested $terms in X but couldn't verify the results page."
        else "已请求 X 搜索$terms，未核实到对应结果页。"
    }
    return when {
      displayBlocked -> if(english)"Could not confirm X was only on the secondary display." else "未能确认 X 仅在副屏运行，未启动应用内搜索。"
      issued.isNotEmpty() -> if(english)"Could not launch the search in X." else "未能在 X 中启动搜索。"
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
  fun unconfirmed(goal:String)=misses.filter{validQuery(goal,it)}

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
       launched[PublicQuery.key(active.value)]!=active.value)return null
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
      pending=null
      return action.value
    }
    action.header=now
    if(++action.reads>=6 && (now==null || action.reads>=7))missed()
    return null
  }

  companion object {
    private const val PACKAGE="com.twitter.android"
    const val GUIDE="""searchProgress.appSearch 为 true 时，可直接在当前副屏应用内查帖，返回 {"type":"search","value":"公开搜索词"}，无需输入框、控件编号或网址。需要新检索时优先使用此入口，避免反复点搜索标签、聚焦输入框或让用户代搜。若 enteredOnly 已填未提交且没有 submitSearch，可用此入口查同一词。结合主题和仍缺的依据选择词和搜索语法。保留用户给出的主题名。已有可核实的帖子先读原文。发起请求后看实际结果页，未核实前不声称已搜索。"""
    private val nonQuery=Regex("""[&=?？!！。；;\\/%]|(?:^|\s)(?:url|site|inurl|to):|(?:\b[a-z0-9-]+\.)+[a-z]{2,}\b""",RegexOption.IGNORE_CASE)
    private fun validQuery(goal:String,value:String)=value.trim()==value && value!=goal &&
      RunTrace.validQuery("X",value) && !nonQuery.containsMatchIn(value) &&
      !ScreenPrivacy.sensitiveCaption.containsMatchIn(value) && PublicQuery.allowed(PACKAGE,goal,value) &&
      PublicWeb.Topic(PostExcerpt.lookupScope(goal)).mentions(value)
    private fun inScope(page:ObservedPage,goal:String)=page.app==PACKAGE && page.window>=0 &&
      !goal.contains("site:",true) && PostExcerpt.scoped(page,goal) && PublicWeb.Topic(PostExcerpt.lookupScope(goal)).hasTerms
    private fun hasPendingField(page:ObservedPage)=page.nodes.any{it.kind=="search" && it.context.isNotBlank()} &&
      PostResultPage.query(page)==null
    fun eligible(page:ObservedPage,goal:String)=inScope(page,goal) && !hasPendingField(page)
    fun valid(page:ObservedPage,goal:String,value:String)=eligible(page,goal) && validQuery(goal,value)
  }
}
