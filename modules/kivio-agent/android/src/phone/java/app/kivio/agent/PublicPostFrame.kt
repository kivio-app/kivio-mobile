package app.kivio.agent

/** A protected number might be a public ID or a private account. Never try
 * to tell them apart. Discard that entire visual channel. A different,
 * independently public native tree may still support a read-only lookup. */
internal object PublicPostFrame {
  private val protected=Regex(
    """私信|私聊|收件箱|草稿|仅关注者|受保护|私密|密码|登录|登入|注册|验证身份|安全验证|解锁|授权|支付|付款|银行卡|卡号|身份证|手机号|密钥|令牌|""" +
    """\b(?:drafts?|dm|inbox|chats?|protected|followers only|password|otp|verification code|captcha|login|sign up|unlock|authorize|identity|credit card|card number|payment|checkout|credentials?|api.?key)\b""",
    RegexOption.IGNORE_CASE)
  private val publicSections=setOf("for you","following","home","explore","trending","search","search x","posts","post",
    "推荐","为你推荐","关注","正在关注","首页","主页","探索","发现","趋势","搜索","搜索 x","搜索x","帖子","推文","帖文")
  private val contact=Regex("""[\w.+-]+@[\w.-]+\.|(?:\d[ ()+-]*){9,}""")

  private fun privateText(value:String)=PublicWeb.looksRestricted(value) || protected.containsMatchIn(value) ||
    PublicWeb.privateScope(value) || ScreenPrivacy.sensitiveCaption.containsMatchIn(value)
  private fun privateSection(page:ObservedPage):Boolean{
    fun restricted(title:String)=VisibleNavigation.messageSection(title) || privateText(title)
    return page.blocked || page.headings.any(::restricted) || page.selectedTabs.any(::restricted) ||
      page.nodes.any{it.selected && !it.inCollection && restricted(it.label)}
  }

  // Distinguish an idle navigation tab from the active title. A lone
  // Search button, an app package or a post-like phrase cannot prove scope.
  fun native(page:ObservedPage,goal:String):Boolean {
    if(page.window<0 || page.idleReply || !PostExcerpt.scoped(page,goal))return false
    fun idleTab(node:Control)=!node.selected && !node.inCollection && node.kind=="tap" &&
      node.role=="Tab" && VisibleNavigation.messageSection(node.label)
    val tabs=page.nodes.filter(::idleTab).map{it.label}.toSet()
    fun unsafe(value:String)=value.isNotBlank() && (ScreenPrivacy.scrub(value)!=value ||
      contact.containsMatchIn(value) || privateText(value))
    if(page.headings.any(::unsafe) || page.selectedTabs.any(::unsafe) ||
      page.text.any{it !in tabs && unsafe(it)} || page.positions.any{it.text !in tabs && unsafe(it.text)} ||
      page.rows.any{row->row.any(::unsafe)} || page.nodes.any{node->
        !idleTab(node) && (unsafe(node.label) || unsafe(node.key)) ||
          listOf(node.title,node.detail,node.section,node.context,node.imeSearch).any(::unsafe)
      })return false
    val fields=page.nodes.filter{it.kind=="search"}
    if(fields.size>1 || fields.any{!PostResultPage.editField(it) || it.imeSearch.isNotEmpty()})return false
    if(PostExcerpt.results(page,goal))return true
    if(fields.any{it.context.isNotEmpty()})return false
    val sections=page.headings+page.selectedTabs+page.nodes.filter{it.selected && !it.inCollection}.map{it.label}
    return sections.any{it.trim().lowercase() in publicSections} &&
      (fields.isNotEmpty() || page.nodes.any{VisibleNavigation.searchEntry(page.app,it)} || PostEvidence.hasByline(page))
  }

  class Retry {
    private var attempted=false
    // The budget belongs to one reader, never to a process, app or user.
    @Synchronized fun begin(page:ObservedPage,goal:String?):Boolean{
      if(attempted || goal==null || !native(page,goal))return false
      attempted=true
      return true
    }
  }

  class View(val blocked:FrameProtection?,val reading:ScreenReading?,val nativeOnly:Boolean=false,
             private val requested:Boolean=false){
    fun <T> image(frame:T?)=frame?.takeIf{requested && blocked==null && !nativeOnly && reading?.privateImage!=true}
  }

  /** A recheck can clear the hold for a fresh native observation. It never
   * supplies a screenshot or OCR to the planner. Unknown scope fails closed. */
  fun inspect(page:ObservedPage,goal:String?,reading:ScreenReading?,image:Boolean,recheck:Boolean=false):View {
    val block=FrameProtection.block(reading,image,recheck)
    if(block==FrameProtection.CAPTION || block==FrameProtection.UNAVAILABLE)return View(block,null)
    if(goal!=null && privateSection(page))return View(FrameProtection.CAPTION,null)
    if(goal!=null && image && reading?.complete!=true)return View(FrameProtection.UNAVAILABLE,null)
    if(goal!=null && (reading?.privateImage==true || recheck)){
      if(reading?.complete!=true || reading.lines.size>320 || !native(page,goal) ||
        reading.lines.any{privateText(it.text)})return View(block?:if(recheck)FrameProtection.UNAVAILABLE else FrameProtection.IMAGE,null)
      return View(null,null,nativeOnly=true)
    }
    return if(block!=null || recheck)View(block,null) else View(null,reading,requested=image)
  }
}
