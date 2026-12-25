package app.kivio.agent

import org.json.JSONObject

/** Recovery capabilities for one live, read-only public post lookup. No
 * account, editor text, screenshot, or previous action ID is a capability.
 * A physical display can only use a named, current in-app navigation node. */
internal class PostNavigation {
  private var childWindow:Int?=null
  private var usedBack=false

  @Synchronized fun clear(){
    childWindow=null
    usedBack=false
  }

  /** A search result opened a distinct screen, after which the search
   * controls disappeared. A wait, a model proposal, and an unconfirmed tap
   * never create a parent. A discarded or switched window invalidates it. */
  @Synchronized fun observed(before:ObservedPage,action:Decision,after:ObservedPage,ownSearch:Boolean){
    if(action.type=="scroll" && before.window==after.window && safe(after))return
    childWindow=null
    if(!ownSearch || usedBack || action.type!="tap" || before.app!=after.app || !safe(before) || !safe(after) ||
      before.window==after.window || after.nodes.any{it.kind=="search"} ||
      before.nodes.none{it.kind=="search" && !it.inCollection && it.context.isNotBlank()})return
    val target=before.nodes.singleOrNull{it.id==action.id}?:return
    if(target.kind!="tap" || target.selected || target.imeSearch.isNotBlank() ||
       target.label.isBlank() || !target.navigationSafe(before.app) || isBack(target))return
    childWindow=after.window
  }

  @Synchronized fun canReturn(page:ObservedPage)=!usedBack && childWindow==page.window && safe(page) &&
    page.nodes.none{it.kind=="search" || backLabel(it)}

  @Synchronized fun consume(page:ObservedPage):Boolean{
    if(!canReturn(page))return false
    usedBack=true
    childWindow=null
    return true
  }

  data class Routes(val button:Int?,val virtual:Boolean) {
    fun describe()=JSONObject().apply{
      if(button!=null)put("backControl",button)
      if(virtual)put("returnToSearch",true)
    }

    fun back():Decision?=when{
      button!=null->Decision("tap",button)
      virtual->Decision("back")
      else->null
    }
  }

  fun routes(page:ObservedPage,nodes:List<Control>,foreground:Boolean):Routes?{
    if(!safe(page) || nodes.any{it.kind=="search" || it.imeSearch.isNotBlank()})return null
    val button=nodes.singleOrNull{isBack(it) && VisibleNavigation.permits(page,it,"")}?.id
    return Routes(button,!foreground && button==null && canReturn(page))
  }

  companion object {
    const val GAP="post_not_found"
    const val UNCLEAR="clarify_post_gap"
    const val GUIDE="""公开查帖以用户原话和 requirements 为准。apps.objective 仅供参考。查版本时不要自行限定官方账号，未要求 postDate 时也不强求发布时间。核对产品、作者和正文，有版本但无时间时只报告该帖提到的版本，不断言最新。各来源分别核对，网页不能代替帖文。
先区分用户授权的查阅与禁止的互动。保留指定来源、作者及时间范围，禁止点赞、转发、评论、关注或修改内容。没有输入框也要检查 searchProgress 及当前 controls。结合主题、页面、triedQueries 和上次结果选能获得新信息的动作，例如应用内检索、点搜索入口、切换排序、翻页、返回后换词。文字不足且 allowImage 时可用 look。控件操作只用当前编号，避免重复无效路径。仅有 recovery.backControl 或 recovery.returnToSearch 为 true 时可用 {"type":"back"} 返回再观察。
ask 必须带 reason。需要登录用 auth，权限、隐私或受限用 restricted，确实需要用户决定或补充信息用 user。仅在查找路径耗尽且缺证据时用 not_found，value 说明已核实和仍缺的内容，不要求用户指定搜索位置。"""

    /** An omitted reason allows one clarification on a new observation.
     * Neither a second omission nor an unknown reason authorizes a lookup. */
    fun question(raw:Any?)=when{
      raw==null || raw===JSONObject.NULL || raw is String && raw.isBlank()->UNCLEAR
      raw==PageProgress.NOT_FOUND->GAP
      else->""
    }
    // "No search input, please take over" describes missing navigation.
    // An actual user choice, sign-in, private page or grant stays a handoff.
    // The text is never used as a query or as permission to take any action.
    private val editor=Regex("""搜索框|搜寻框|搜索栏|输入控件|搜索入口|搜索控件|搜索按钮|搜索位置|\b(?:search|input) (?:box|field|control|bar|button|entry)\b""",RegexOption.IGNORE_CASE)
    private val absent=Regex("""不可用|没有|未(?:找到|发现|识别|显示)|无法|找不到|看不到|不能|不支持|\b(?:missing|unavailable|no|cannot|can['’]t|couldn['’]t|not (?:find|available|visible))\b""",RegexOption.IGNORE_CASE)
    private val missingId=Regex("""控件\s*(?:编号|标识|ID)|\b(?:control|field|input|element)\s+(?:number|id|identifier)\b""",RegexOption.IGNORE_CASE)
    private val decision=Regex("""登录|注册|权限|授权|隐私|受限|密码|验证|解锁|账号|账户|选择|同意|确认|哪[个种家条]|是否|[?？]|\b(?:login|log in|sign in|account|access|permission|grant|private|restricted|password|verify|choose|confirm|which|unlock)\b""",RegexOption.IGNORE_CASE)
    fun missingControl(value:String)=editor.containsMatchIn(value) && absent.containsMatchIn(value) &&
      !decision.containsMatchIn(value) && !PublicWeb.looksRestricted(value) &&
      !ScreenPrivacy.sensitiveCaption.containsMatchIn(value)
    fun question(raw:Any?,value:String,offered:List<Control>):String {
      if(raw=="user" && missingControl(value)){
        val current=offered.singleOrNull{it.kind=="search"}
        if(offered.none{it.kind=="search" || it.imeSearch.isNotEmpty()} ||
           missingId.containsMatchIn(value) && current!=null && !current.inCollection && current.context.isEmpty())return GAP
      }
      return question(raw)
    }
    private val protected=Regex("""^(?:login|log in|sign in|sign up|verify identity|allow access|authorize|unlock|captcha|登录|登入|注册|验证身份|安全验证|授权|允许|解锁)$""",RegexOption.IGNORE_CASE)
    private fun backLabel(node:Control)=NavigationGoal.names("返回").any{node.label.trim().equals(it,true)}
    fun isBack(node:Control)=node.kind=="tap" && !node.inCollection && !node.selected && backLabel(node)
    fun supports(page:ObservedPage)=page.app=="com.twitter.android"
    fun safe(page:ObservedPage)=supports(page) && !page.hasEditor && readable(page)
    private val replyHint=Regex("""(?i)(?:(?:post|write|add|leave) (?:your |a )?reply|reply|(?:发布|写下|撰写|添加|发表|输入)?(?:你的|您的)?回[复覆])(?:…|\.{3})?""")
    private val replyKeys=setOf("reply","reply_box","reply_input","reply_editor","reply_text","reply_composer")
    fun idleReply(role:String,key:String,focused:Boolean,empty:Boolean,hints:List<CharSequence>):Boolean{
      if(focused || !empty || role !in setOf("EditText","View") ||
        !NavigationGoal.safe(key) || key.contains("message",true) || key.contains("chat",true))return false
      val names=hints.map{it.toString().trim()}.filter{it.isNotEmpty()}
      return if(names.isEmpty())key in replyKeys else names.all(replyHint::matches)
    }
    // This exception grants no input, no new activity, no scroll and no
    // system Back. Only the unique, currently named in-app Back is offered.
    fun idleDetail(page:ObservedPage,goal:String)=supports(page) && page.hasEditor && page.idleReply &&
      readable(page) && PostExcerpt.publicRequest(goal) && PostExcerpt.publicDetail(page) &&
      page.searchFeedback==SearchFeedback.UNKNOWN && page.nodes.none{it.kind=="search" || it.imeSearch.isNotEmpty()}
    fun detailBack(page:ObservedPage,goal:String):Control?{
      if(!idleDetail(page,goal) || !PostEvidence.hasByline(page))return null
      return page.nodes.singleOrNull(::backLabel)?.takeIf{isBack(it) && it.context.isEmpty() &&
        it.role in setOf("ImageButton","Button","View","TextView") &&
        it.navigationSafe(page.app) && VisibleNavigation.permits(page,it,goal)}
    }
    fun editorRoute(before:ObservedPage,now:ObservedPage,step:Decision,goal:String):Boolean{
      if(!supports(before) || !before.hasEditor && !before.hasDraft && !now.hasEditor && !now.hasDraft)return true
      val button=detailBack(before,goal)?:return false
      return step.type=="tap" && step.id==button.id && before.window==now.window && before.app==now.app &&
        detailBack(now,goal)==button
    }
    // An empty reply editor does not obscure the published text. It never
    // grants permission to fill or submit the editor.
    fun readable(page:ObservedPage):Boolean {
      if(page.blocked || page.hasDraft ||
        ScreenPrivacy.shouldHideImage(page))return false
      fun restricted(text:String)=protected.matches(text.trim()) || PublicWeb.looksRestricted(text) ||
        ScreenPrivacy.sensitiveCaption.containsMatchIn(text)
      return page.text.none(::restricted) && page.nodes.none{restricted(it.label)}
    }
  }
}
