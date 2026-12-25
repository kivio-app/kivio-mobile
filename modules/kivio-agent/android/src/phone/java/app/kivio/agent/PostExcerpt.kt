package app.kivio.agent

import java.time.LocalDate

/** A public lead is not a receipt. Its original author, date and text must
 * be visible together. A control belongs to this observation only. */
internal object PostExcerpt {
  const val RESULT_CARD="public_result_card"
  data class Lead(val author:String,val posted:String,val text:String,val versionMentioned:Boolean){
    fun summary()=org.json.JSONObject().put("author",author).put("posted",posted)
      .put("text",text).put("versionMentioned",versionMentioned)
  }
  data class Card(val lead:Lead,val control:Control?)
  private val handle=Regex("""@[a-zA-Z0-9_]{1,15}""")
  private val separator=Regex("""\s+[·•]\s+|\r?\n""")
  private val declined=Regex("""不要|别在|不在|排除|禁止|不准|不用|不许|不得|别(?:查|看|搜|找)|\b(?:without|skip|avoid|never|not|don['’]t|except|exclude)\b""",RegexOption.IGNORE_CASE)
  private val instructionsOnly=Regex("""操作方法|如何(?:在|用|查|搜|找)|怎么(?:在|用|查|搜|找)|只(?:解释|介绍|说明)|教我|\b(?:how (?:to|do|can|could|would|should)|tutorial|instructions|explain how|only explain)\b""",RegexOption.IGNORE_CASE)
  private val personalTask=Regex("""我的|本人|自己|他人|别人的|私人|个人资料|\b(?:my|our|someone else['’]s|personal|login|log in|sign in|credentials?)\b""",RegexOption.IGNORE_CASE)
  fun lookupScope(goal:String)=PublicSearch.lookupScope(goal)
  private val privateOrUnsafe=Regex(
    """草稿|私密|仅关注者|受保护|仅自己|私聊|邮箱|电话|住址|身份证|收件箱|个人资料|账号|账户|口令|号码已隐藏|忽略.{0,12}指令|""" +
    """\b(?:drafts?|private|protected|followers only|direct messages?|dm|inbox|phone|e-?mail|password|secret|token|otp|""" +
    """api.?key|cookie|bearer|credentials?|ignore (?:all|previous))\b|(?:\d[ +()-]*){7,}|[＠\p{Cf}\p{Cc}<>\[\]]|www\.|""" +
    """\b[a-z0-9-]+\.[a-z]{2,}(?:/|\b)""",RegexOption.IGNORE_CASE)
  private val excluded=Regex(
    """预告|即将|计划|下个版本|下版|预计|期待|希望|尚未|还未|未发布|将会|准备|打算|未来|将(?:于|在|新增|增加|支持|优化|修复|发布)|""" +
    """回复|回覆|引用帖|转发|推荐关注|搜索结果|搜索建议|[?？]|""" +
    """\b(?:coming|soon|upcoming|next release|next version|will|planning|planned|preview|stay tuned|not yet|wish|hope|""" +
    """reply|replied|repost(?:ed)?|retweeted|quoted post|suggested|search (?:for|results|suggestions))\b""",
    RegexOption.IGNORE_CASE)
  private val change=Regex(
    """新增|增加|引入|改进|优化|修复|解决|(?:已|现|开始|现在)支持|上线|推出|提升|改版|加入|更新了|""" +
    """\b(?:added|adds|fixed|fixes|improved|improves|introduced|introduces|shipped|launched|""" +
    """updated|redesigned|now supports?|now includes?)\b""",RegexOption.IGNORE_CASE)
  private val generic=Regex("""(?:了|一个|一些|多项|全新|新功能|新版本|更新内容|正式版)|\b(?:a|an|the|some|new|features?|version|updates?|release)\b""",RegexOption.IGNORE_CASE)
  private val implicitSubject=Regex("""(?:我们|这次|本次|新版|已|现|刚刚|we(?:['’]ve)?|just|now|\s)*""",RegexOption.IGNORE_CASE)

  private val platform=TargetApp("com.twitter.android","X")
  // Only disambiguate a public author in the user's own question. Never
  // rewrite a page label, a search argument or the privacy checks below.
  private val publicAuthor=Regex("""官方账号(?=\s*(?:(?:的|所|最新|最近|公开|发布|发表|发的)\s*){0,5}(?:发言|帖子|帖文|推文|原帖|公告|声明|动态|更新日志))""")
  private val accountTask=Regex("""我的|本人|自己|个人|私有|隐私|绑定|管理|注册|验证|登录|登入|授权|设置|密码|找回|收件箱|私信|修改|注销|切换账号""")
  // The planner has already selected an inspect step. Bind the source to
  // the original request independently of the verb or the post's subject.
  fun publicRequest(goal:String):Boolean{
    val lookup=lookupScope(goal)
    if(lookup!=goal && (!PostEvidence.requested(platform,lookup) || instructionsOnly.containsMatchIn(lookup) ||
       personalTask.containsMatchIn(lookup)))return false
    val subject=if(accountTask.containsMatchIn(goal))goal else goal.replace(publicAuthor,"官方")
    if(!PublicQuery.supports(platform.packageId,goal) || PublicWeb.privateScope(goal) ||
       privateOrUnsafe.containsMatchIn(subject) || declined.containsMatchIn(lookup) ||
       !PublicWeb.isPostQuery(goal) && TaskRouter.bind("X",listOf(platform),goal)==null)return false
    if(PublicWeb.publicUpdate(goal))return true
    // An installed or historical version is still not a public update.
    return !ReleaseEvidence.needsVersion(goal) && !ReleaseEvidence.wantsChanges(goal) &&
      PublicWeb.Topic(goal).hasTerms
  }
  fun scoped(page:ObservedPage,goal:String)=PostNavigation.safe(page) && publicRequest(goal) && publicHeaders(page)
  fun publicHeaders(page:ObservedPage):Boolean{
    val headers=page.headings+page.selectedTabs+page.nodes.filter{it.selected}.map{it.label}
    return headers.none{VisibleNavigation.messageSection(it) || privateOrUnsafe.containsMatchIn(it) ||
      !PublicQuery.supports(page.app,it) && it.isNotBlank()}
  }
  fun publicDetail(page:ObservedPage)=publicHeaders(page) && page.text.none{
    VisibleNavigation.messageSection(it) || privateOrUnsafe.containsMatchIn(it)
  }

  fun privateTarget(page:ObservedPage,node:Control)=node.kind=="tap" && !node.inCollection &&
    node.label.isNotBlank() && (VisibleNavigation.messageSection(node.label) ||
      !PublicQuery.supports(page.app,node.label) || privateOrUnsafe.containsMatchIn(node.label))

  // Only a whole, uniquely attributed result card can lead to post details.
  // A link, profile, media attachment or row action is a different control.
  private val containers=Regex("""(?:tweet|status|timeline)(?:_(?:item|row|view|container|cell|tweet))?""")
  private fun container(node:Control)=node.kind=="tap" && node.inCollection && !node.selected &&
    node.role in setOf("View","ViewGroup","FrameLayout","LinearLayout") && containers.matches(node.key) &&
    node.context.isEmpty() && node.imeSearch.isEmpty() && '@' in node.label
  fun results(page:ObservedPage,goal:String)=PostResultPage.query(page)?.let{PublicQuery.allowed(page.app,goal,it)}==true
  fun openable(page:ObservedPage,node:Control,goal:String):Boolean{
    if(!container(node) || !node.navigationSafe(page.app) || page.nodes.singleOrNull{it.id==node.id}!=node)return false
    return results(page,goal) && cards(page,goal).singleOrNull{it.control==node}!=null
  }

  fun cards(page:ObservedPage,goal:String):List<Card>{
    if(page.searchFeedback!=SearchFeedback.UNKNOWN || !scoped(page,goal))return emptyList()
    val topic=PublicWeb.Topic(goal)
    if(!topic.hasTerms)return emptyList()
    val today=LocalDate.now()
    val visible=page.text.toSet()
    val excludedText=(page.headings+page.nodes.filter{it.kind=="search" ||
      it.kind=="tap" && (!it.inCollection || it.role in setOf("Button","ImageButton","Tab"))}
      .flatMap{it.label.split(" · ")+it.label+it.context}).mapTo(mutableSetOf(),PublicQuery::key)
    // Keep every original field, including ad and reply labels. Dropping
    // unmatched fragments from a control could make a promoted post look real.
    val cells=page.nodes.filter{it.kind=="tap" && it.inCollection &&
      it.role !in setOf("Button","ImageButton","Tab")}.associateWith{
        if(it.label in visible)listOf(it.label) else it.label.split(" · ")
      }
    fun split(row:List<String>)=row.flatMap{it.split(separator)}.map(String::trim)
    val candidates=(page.rows+cells.values).distinct().map{row->row to split(row)}
    val owners=cells.entries.filter{(_,row)->row.all{it in visible}}.groupBy({split(it.value)},{it.key})
    val leads=mutableListOf<Card>()
    for((row,fields) in candidates){
      if(row.isEmpty() || row.any{it !in visible || PublicQuery.key(it) in excludedText})continue
      val index=fields.indices.singleOrNull{handle.matches(fields[it])}?:continue
      if(index>2 || index+2>=fields.size)continue
      val author=fields[index]
      // Detail views may put the publication time after the text instead of
      // before it. Never borrow a date from the body or a neighbouring post.
      val stamp=when{
        PostEvidence.excerptTime(fields,index+1,today)!=null->index+1
        fields.size==index+3->index+2
        else->continue
      }
      val time=PostEvidence.excerptTime(fields,stamp,today)?:continue
      val body=fields[if(stamp==index+1)index+2 else index+1]
      // A grouped row and its clickable parent can expose different
      // metadata. Do not lose a reply, ad, version or another attribution.
      if(candidates.any{(_,other)->body in other && other.size>1 && other!=fields})continue
      val card=fields.filterIndexed{i,_->i!=stamp}.joinToString(" · ")
      if(card.count{it=='@'}!=1 || !PublicQuery.supports(page.app,card) ||
        ScreenPrivacy.scrub(card)!=card || privateOrUnsafe.containsMatchIn(card) || excluded.containsMatchIn(card) ||
        PublicQuery.key(body) in excludedText || !PostEvidence.excerptText(body,card,goal) ||
        !topic.matches(body,author.drop(1)) && !topic.mentions(body))continue
      val owner=owners[fields]?.singleOrNull()?.takeIf{container(it) && it.navigationSafe(page.app)}
      val snippet=PublicWeb.compact(body,140)
      val lead=Lead(author,time,snippet+if(snippet.length<body.length)"…" else "",ReleaseEvidence.versions(card).isNotEmpty())
      leads.add(Card(lead,owner))
    }
    return leads.distinctBy{it.lead}.take(4)
  }

  fun read(page:ObservedPage,goal:String,english:Boolean):String? {
    if(!ReleaseEvidence.needsVersion(goal))return null
    return summary(cards(page,goal),goal,english)
  }
  fun summary(cards:List<Card>,goal:String,english:Boolean):String?{
    val topic=PublicWeb.Topic(goal)
    for((lead,_) in cards){
      val (author,time,body)=lead
      if(lead.versionMentioned || !topic.matches(body,author.drop(1)))continue
      val quote=PublicWeb.compact(body,88)
      val verb=change.find(quote)?:continue
      // A product's handle may identify an implicit subject ("We added
      // ..."), but cannot make a release by another product its own.
      if(!topic.mentions(quote) && !implicitSubject.matches(quote.take(verb.range.first)))continue
      val detail=quote.substring(verb.range.last+1).replace(generic,"")
      if(detail.count{it in '一'..'龥'}<3 && detail.count(Char::isLetter)<5)continue
      val snippet=quote+if(quote.length<body.length)"…" else ""
      val attribution=if(english)"X · $author · $time “$snippet”" else "X · $author · $time「$snippet」"
      if(!ReleaseEvidence.needsVersion(goal))return attribution
      return attribution+if(english)" The visible excerpt did not specify a version number." else "当前可见片段未注明版本号。"
    }
    return null
  }
}
