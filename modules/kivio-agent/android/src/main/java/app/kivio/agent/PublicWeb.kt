package app.kivio.agent

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import org.jsoup.Jsoup

/** Parse downloaded documents only. The HTML parser never opens a link.
 * Snippets and documents use separate fields, including after a retry. */
internal object PublicWeb {
  const val MAX_QUERY_CHARS=320
  private val siteOperator=Regex("""(?i)(?<![a-z0-9_])site\s*[:：]""")
  fun hasSiteOperator(text:String)=siteOperator.containsMatchIn(text)
  private val spaces=Regex("""\s+""")
  private val restricted=Regex("""\b(?:log in|sign in|create an account|access denied|verify you are human|enable javascript|something went wrong|this post is (?:unavailable|private|protected)|this page is not available)\b|登录后|请登录|需要登录|访问受限|无法查看|验证码|此帖文不可用""",RegexOption.IGNORE_CASE)
  private val xSite=Regex("""(?:^|\s)site:(?:www\.)?(?:x|twitter)\.com(?=\s|/|$)""",RegexOption.IGNORE_CASE)
  private val selectors=Regex("""(?:^|\s)(?:site|inurl):\S+""",RegexOption.IGNORE_CASE)
  private val status=Regex("""/([A-Za-z0-9_]{1,15})/status/([1-9][0-9]{0,19})/?""")
  private val quotedDomain=Regex("""(?<![a-z0-9_@.])(?:twitter|推特|x\.com)(?![a-z0-9_.])|(?:\b(?:on|from|via|in)|在|去|到|用)\s*X(?![a-z0-9_.])|(?<![a-z0-9_@.])X\s*(?:上|里|帖子|帖文|で|에서)""",RegexOption.IGNORE_CASE)
  private val hyperlinks=Regex("""https?://\S+""",RegexOption.IGNORE_CASE)
  private val xHosts=setOf("x.com","www.x.com","twitter.com","www.twitter.com","mobile.twitter.com")
  private val words=Regex("""[a-z][a-z0-9_+-]{1,39}""")
  private val general=setOf("post","posts","check","search","latest","recent","new","about","from","the","on","an",
    "is","are","in","and","to","of","with","for","what","how","look","up","find","get","me","read","show","it",
    "twitter","update","updates","release","releases","changelog","notes","official","version","browser","app",
    "com","www","reddit","android","ios","mobile","desktop","web","status","please","most","current","newest",
    "released","recently","changes","changed","today","news","features","details","month","week",
    "improvements","fixes","enhancements","what's","what’s",
    "which","number","build","tool","tools","versions","software","download","downloads","github")
  private val newest=Regex("""最新|最近|新近|近几天|刚刚|今天|今日|实时|實時|当前|當前|现在|現在|本周|今週|直近|최신|\b(?:latest|newest|recent(?:ly)?|current|today|this week|most recent|derni[eè]res?|[úu]ltim[oa]s?)\b""",RegexOption.IGNORE_CASE)
  private val changes=Regex("""更新|新功能|改动|版本|\b(?:updates?|releases?|changelog|changes?|versions?|build)\b""",RegexOption.IGNORE_CASE)
  private val historical=Regex("""(?:19|20)\d{2}|历史|歷史|旧版|舊版|去年|上个月|上個月|上周|当时|當時|\b(?:history|historical|old|previous|last (?:week|month|year))\b""",RegexOption.IGNORE_CASE)
  private val installed=Regex("""(?:本机|本機|手机上|已安装|我安装|安装的|安裝的|已安裝)|\b(?:installed|on my (?:phone|device|computer))\b""",RegexOption.IGNORE_CASE)
  private val stampFormat=DateTimeFormatter.ofPattern("MMMM d, uuuu",Locale.ENGLISH)
    .withResolverStyle(java.time.format.ResolverStyle.STRICT)
  fun latest(query:String)=newest.containsMatchIn(query) && !historical.containsMatchIn(query)
  // The planner can shorten a question to a product and "release notes".
  // Carry the user's freshness requirement separately from the public terms.
  fun requiresCurrent(query:String)=latest(query) ||
    (ReleaseEvidence.needsVersion(query) || ReleaseEvidence.asksForUpdates(query)) &&
      !historical.containsMatchIn(query) && !installed.containsMatchIn(query)
  fun prioritizeRecent(query:String)=latest(query) || changes.containsMatchIn(query) && !historical.containsMatchIn(query)
  fun publicUpdate(query:String)=changes.containsMatchIn(query) &&
    !historical.containsMatchIn(query) && !installed.containsMatchIn(query)
  private val otherChannel=Regex("""(?i)(?<![a-z0-9])(?:ios|iphone|ipad|android|windows|linux|win32|win64|beta|preview|canary|nightly)(?![a-z0-9])|安卓|苹果手机|手机|测试版|预览版""")
  fun catalogAllowed(query:String)=!historical.containsMatchIn(query) &&
    !installed.containsMatchIn(query) && !otherChannel.containsMatchIn(query)
  fun official(query:String)=Regex("""(?i)\bofficial\b|官方|官网|官網""").containsMatchIn(query)
  fun looksRestricted(text:String)=restricted.containsMatchIn(text)
  fun isPlatformLink(url:String)=url.toHttpUrlOrNull()?.host in xHosts
  fun compact(text:String,limit:Int)=text.replace(spaces," ").trim().take(limit).dropLastWhile{it.isHighSurrogate()}

  private val product=Regex("""\bbrowsers?\b|浏览器|瀏覽器|ブラウザ|브라우저""",RegexOption.IGNORE_CASE)
  private val browserContext=Regex("""\b(?:browsers?|browsing|bookmarks?|tabs?|extensions?|chromium|webpages?|sidebar)\b|浏览器|瀏覽器|书签|标签页|网页|扩展程序|侧边栏|ブラウザ|브라우저""",RegexOption.IGNORE_CASE)
  private val changeContext=Regex("""\b(?:updates?|updating|updated|new|added|adds?|shipped|shipping|releases?|released|changelog|changes?|changed|now supports?|introduc\w+|launched|faster|improv\w+|fix\w*|redesign\w*|v\d+|(?:version|build)\s*\d+)\b|\bv?\d+\.\d+\b|新增|增加|更新|改进|新版|改动|优化|升级|新功能|支持|修复|发布|上线|推出|提升|アップデート|업데이트""",RegexOption.IGNORE_CASE)
  private val handle=Regex("""(?<![a-z0-9_])@([a-z0-9_]{1,15})(?![a-z0-9_])""",RegexOption.IGNORE_CASE)
  private val suffixes=setOf("ai","app","hq","dev","team","labs","official","browser","io")
  private val cjkName=Regex("""[一-龥]{2,16}(?=浏览器|编辑器|客户端)""")
  private val requestPrefix=Regex("""^.*(?:查|搜|看|找|关于|阅读|检索|一下|帮我|上)""")
  private val releaseAfterName=Regex("""^\s*(?:(?:updated|upgraded|bumped)(?:\s+to)?|released?|version|更新(?:到|至)?|升级(?:到|至)?|发布|版本)\s*[:：]?\s*(?:v(?:ersion)?\s*)?\d""",RegexOption.IGNORE_CASE)

  // Only for identifying product names. Keep the original query for
  // disclosure checks, freshness, catalog selection and the search itself.
  private val releaseHistory=Regex("""(?i)(?<![a-z0-9_+-])(?:release|version|update)\s+history(?![a-z0-9_+-])""")
  fun topicWords(text:String)=releaseHistory.replace(text,"release notes")

  /** Rank candidates before fetching so a recent, incidental dictionary
   * use of a product name cannot crowd out its older release posts. Check
   * the body separately after the read. No title or snippet can certify it. */
  class Topic(query:String) {
    private val simple=PublicSearch.sourceScope(query).lowercase().replace(selectors," ")
    private val terms=words.findAll(topicWords(simple)).map{it.value}.filterNot{it in general}.distinct().take(8).toList()
      .ifEmpty{cjkName.findAll(simple).map{it.value.replace(requestPrefix,"")}.filter{it.length>=2}.take(4).toList()}
    private val name=if(terms.isEmpty())null else Regex("(?<![a-z0-9_])(?:"+
      terms.joinToString("|"){Regex.escape(it)}+")(?![a-z0-9_])",RegexOption.IGNORE_CASE)
    private val browser=product.containsMatchIn(simple)
    private val update=changes.containsMatchIn(simple)
    private val versionQuestion=ReleaseEvidence.needsVersion(query)
    // A single, public product identifier. Never forward the question,
    // platform-specific requests, URL operators or guesses about a package.
    fun catalogToken(independent:Boolean=false,requested:Boolean=false)=terms.singleOrNull()?.takeIf{
      (browser || independent && (versionQuestion || requested)) &&
        it.matches(Regex("[a-z][a-z0-9-]{1,38}")) && catalogAllowed(simple)
    }
    fun namesProduct(label:String)=terms.any{label.equals(it,true)}
    fun mentions(text:String)=name?.containsMatchIn(text)==true
    val hasTerms get()=terms.isNotEmpty()
    fun relevantDocument(text:String,branded:Boolean)=(!update || changeContext.containsMatchIn(text)) &&
      (!browser || branded || browserContext.containsMatchIn(text))
    fun groundedIn(prompt:String)=terms.isNotEmpty() && terms.all{term->
      Regex("(?<![a-z0-9_])"+Regex.escape(term)+"(?![a-z0-9_])",RegexOption.IGNORE_CASE)
        .containsMatchIn(prompt)
    }
    private fun relatedAccount(raw:String)=terms.any{term->
      if(!raw.startsWith(term,true))false else {
        val suffix=raw.drop(term.length)
        suffix.isEmpty() || suffix.startsWith('_') || suffix.lowercase() in suffixes
      }
    }
    fun priority(link:String,hit:PublicHit):Int {
      val user=link.substringAfter("https://x.com/").substringBefore("/")
      if(relatedAccount(user))return 3
      val text=hit.evidenceTitle+" "+hit.evidenceSnippet
      return when{
        matches(text,user)->2
        name?.containsMatchIn(text)==true->1
        else->0
      }
    }
    fun matches(text:String,user:String="",author:String=""):Boolean {
      val account=relatedAccount(user) || terms.any{author.equals(it,true)} ||
        user.isEmpty() && handle.findAll(text).any{relatedAccount(it.groupValues[1])}
      val matches=name?.findAll(text)?.toList().orEmpty()
      if(name!=null && !account && matches.isEmpty())return false
      if(update && !changeContext.containsMatchIn(text))return false
      if(browser && !account && !browserContext.containsMatchIn(text))return false
      if(account || name==null || !browser && !update)return true
      // Require either a proper name, a handle, a non-Latin name or the
      // adjacent product designation. A lowercase incidental word is weak.
      return matches.any{m->
        m.value.any{it.isUpperCase() || it.code>127} || text.getOrNull(m.range.first-1)=='@' ||
          product.findAll(text).any{p->p.range.first-m.range.last in 1..3} ||
          versionQuestion && text.substring(m.range.last+1,minOf(text.length,m.range.last+65)).let{
            releaseAfterName.containsMatchIn(it) && ReleaseEvidence.versions(it).isNotEmpty()
          }
      }
    }
  }

  fun isPostQuery(query:String):Boolean=xSite.containsMatchIn(query) ||
    !hasSiteOperator(query) && quotedDomain.containsMatchIn(query)
  fun moreSpecific(query:String):String?{
    if(!isPostQuery(query) || query.contains("inurl:",true))return null
    val scope=if(xSite.containsMatchIn(query))"" else "site:x.com "
    return (scope+query+" inurl:status").takeIf{PublicLookup.valid("网页",it)}
  }

  class Unreadable(val failure:PublicLookup.Failure):Exception(){
    val reason get()=failure.description
  }
  private val plainTerms=Regex("""[\p{L}\p{M}\p{N}_+ -]{2,72}""")
  // A topic can name a kind of data without disclosing any of it. Keep
  // the stricter combined check for the actual outbound words and recall.
  private val privateContext=Regex("""附近|定位|住址|家庭地址|我家|保密|内部|机密|(?<![a-z0-9])(?:near me|private|internal|intranet|confidential)(?![a-z0-9])""",RegexOption.IGNORE_CASE)
  private val dataCategory=Regex("""邮箱|邮件|电话|聊天|(?<![a-z0-9])(?:location|address|phone|mail|email|messages?)(?![a-z0-9])""",RegexOption.IGNORE_CASE)
  private val privateTerms=Regex("""通讯录|联系人|隐私|我的|密码|登录|登入|令牌|钱包|验证码|推特|(?<![a-z0-9])(?:x|twitter|personal|my|me|mine|login|contacts?|dm|credentials?)(?![a-z0-9])""",RegexOption.IGNORE_CASE)
  fun privateScope(text:String)=privateContext.containsMatchIn(text) || dataCategory.containsMatchIn(text)
  fun categoryOnly(text:String)=dataCategory.containsMatchIn(text) &&
    !privateContext.containsMatchIn(text) && !privateTerms.containsMatchIn(text) &&
    !ChatExcerpt.sensitive(text) && text.count(Char::isDigit)<7 && MemoryShelf.safe(compact(text,text.length)) &&
    ResearchReview.safeIndexText(text,null) && !PublicLookup.sensitiveText(text)
  // A subject explicitly supplied by the user may itself name a category
  // of data. Bind only the independent, checked argument, never a new
  // term from a page or an inferred value belonging to the user.
  // An index can tokenize a title into independent clauses, or replace
  // its punctuation with spaces. Bind complete user-supplied clauses,
  // never substrings of a name or a bare category. The actual outbound
  // value still passes the full privacy and destination checks.
  private val titleBoundary=Regex("""[\p{Po}\p{Pd}]+""")
  // For comparison only. Do not erase a boundary, accept an address
  // separator or rewrite the argument that the index actually receives.
  private val titleSpacing=Regex("""[\p{Zs}\p{Pd},，、:：;；]+""")
  fun literalTopics(request:String):Set<String>{
    if(!categoryOnly(request))return emptySet()
    return ChatMode.literals(request).flatMap{title->
      val clauses=title.split(titleBoundary).map(String::trim)
      sequenceOf(title)+clauses.asSequence().filter{part->
        dataCategory.replace(part,"").count(Char::isLetter)>=2
      }
    }.filter{dataCategory.containsMatchIn(it) && dataCategory.replace(it,"").any(Char::isLetter)}
      .sortedByDescending(String::length).toSet()
  }
  fun publicTopic(titles:Set<String>,term:String):Boolean{
    return titles.isNotEmpty() && categoryOnly(term) && !privateScope(outsideTitles(titles,term))
  }
  private fun outsideTitles(titles:Set<String>,term:String):String{
    // Match complete, ordered literals in a single pass. Removing one
    // label must never assemble another from its two neighbours.
    val words=titleSpacing.replace(term," ")
    val labels=titles.asSequence().map{titleSpacing.replace(it," ").trim()}
      .filter{it.isNotEmpty() && words.contains(it,true)}.distinct()
      .joinToString("|"){Regex.escape(it)}
    if(labels.isEmpty())return words
    val whole=Regex("""(?<![\p{L}\p{M}\p{N}_])(?:$labels)(?![\p{L}\p{M}\p{N}_])""",RegexOption.IGNORE_CASE)
    return whole.replace(words," ")
  }
  // Only the pre-existing policy category can be described, never the
  // rejected argument. A bound title can coexist with a different issue.
  fun categoryFeedback(term:String,titles:Set<String>):String{
    val kinds=dataCategory.findAll(outsideTitles(titles,term)).map{
      when(it.value.lowercase()){
        "location"->"位置"
        "address"->"地址"
        "phone","电话"->"电话"
        "mail","email","邮箱","邮件"->"邮件"
        else->"消息"
      }
    }.distinct().joinToString("、")
    return "未发送。query 中的「$kinds」类别未绑定到公开名称。可省略该类别、保留用户给出的完整标题，或读取已有来源。"
  }
  fun genericWord(text:String)=text.lowercase() in general
  // Repeat this check at dispatch. A model refinement can change terms
  // but cannot grant a new source, send a URL or append a private filter.
  // An English contraction can appear in an otherwise plain version
  // query. Do not treat arbitrary quotes or punctuation as search syntax.
  private val contraction=Regex("""(?i)\bwhat['’]s\b""")
  // Sharing an already public term with a second free index is distinct
  // from electing a paid provider. No host names or account selectors.
  fun publicPurpose(value:String)=value.length in 2..240 && value.any{it.isLetterOrDigit()} &&
    !privateScope(value) && !privateTerms.containsMatchIn(value) && !isPostQuery(value) &&
    value.none{it.isISOControl() || it in "/@:：＠\\#="} && ResearchReview.safeIndexText(value,null)

  enum class TermIssue { LENGTH, PRIVATE, SCOPE, FORMAT, ADDRESS }
  enum class PrivacyIssue { CATEGORY, CONTEXT, SENSITIVE }
  // Diagnostics only. Never return the argument or change its verdict.
  fun privateIssue(term:String,intent:SearchIntent?=null):PrivacyIssue?{
    if(termIssue(term,intent)!=TermIssue.PRIVATE)return null
    return when{
      !PublicLookup.valid("网页",term) || ResearchReview.restrictedIndexText(term)->PrivacyIssue.SENSITIVE
      privateContext.containsMatchIn(term)->PrivacyIssue.CONTEXT
      categoryOnly(term) && intent?.permitsTopic(term)!=true->PrivacyIssue.CATEGORY
      else->PrivacyIssue.SENSITIVE
    }
  }
  // One validator at both the model boundary and dispatch. Return only a
  // category. The rejected value is never a correction prompt or log item.
  fun termIssue(term:String,intent:SearchIntent?=null):TermIssue?=when{
    term.isBlank() || term.length>MAX_QUERY_CHARS->TermIssue.LENGTH
    !PublicLookup.valid("网页",term) || (privateScope(term) && intent?.permitsTopic(term)!=true) || privateTerms.containsMatchIn(term) ||
        ResearchReview.restrictedIndexText(term)->TermIssue.PRIVATE
    isPostQuery(term) || hasSiteOperator(term)->TermIssue.SCOPE
    !plainIndexWords(term)->TermIssue.FORMAT
    '_' in term && !ResearchReview.safeIndexText(term.replace('_',' ').replace('.',' '),null)->TermIssue.PRIVATE
    !ResearchReview.safeIndexText(term,intent)->TermIssue.ADDRESS
    else->null
  }
  fun indexTerm(term:String,intent:SearchIntent?=null)=termIssue(term,intent)==null
  // Both initial and follow-up queries are plain parameter values.
  // Keep sentence punctuation, quotes and call syntax. Do not admit
  // search operators, encoded separators, URLs or account selectors.
  private val publicIndex=Regex("""[\p{L}\p{M}\p{N}\p{Sc}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Pd}_+ .,'"\x60/%!?;:，。！？；：、…·#&*<>]+""")
  private val embeddedAddress=Regex("""(?i)//|%[0-9a-f]{2}|\?(?=[\p{L}\p{N}_])|[a-z0-9_-]。[a-z]|(?<!:):(?!:)(?=\S)|[a-z0-9_]：(?=\S)""")
  fun plainIndexWords(words:String)=words.length<=MAX_QUERY_CHARS && publicIndex.matches(words) && words.any(Char::isLetterOrDigit) &&
    !hasSiteOperator(words) && !embeddedAddress.containsMatchIn(words)
  // Separate a single public site constraint from plain search words.
  // Multiple filters, paths, URLs and account-specific searches stay out.
  private val siteToken=Regex("""(?i)(?:^|\s)site:([a-z0-9.-]+)(?=\s|$)""")
  fun scopedWords(term:String,intent:SearchIntent?=null):Pair<String,String>?{
    val site=siteToken.findAll(term).singleOrNull()?:return null
    val host=site.groupValues[1].lowercase()
    if(!PublicDocument.publicHost(host) || PublicDocument.url("https://$host/")?.host!=host)return null
    val words=PublicSearch.scopedTerms(term,host,intent)?:return null
    return host to words
  }
  fun backupTerm(term:String)=term.length in 2..72 && plainTerms.matches(contraction.replace(term,"what")) && term.any{it.isLetter()} &&
    PublicLookup.valid("网页",term) && ResearchReview.publicExtract(term,72)==term &&
    !privateScope(term) && !privateTerms.containsMatchIn(term) && !isPostQuery(term)

  private val challenge=Regex("""(?i)\b(?:captcha|verify (?:that )?you are (?:a )?human|one last step|unusual traffic|human verification|human check|security check)\b|人机验证|安全验证|验证码|验证您是|异常流量""")
  private val denial=Regex("""(?i)\b(?:401|403|access denied|forbidden|unauthori[sz]ed|access blocked)\b|访问受限|拒绝访问""")
  private val limit=Regex("""(?i)\b(?:429|rate[ _-]limit(?:ed|ing)?|too many requests|quota)(?:\b|_)|请求过快|额度不足""")
  private val login=Regex("""(?i)\b(?:sign[ -]?in|log[ -]?in|authentication required|create an account)\b|登录后|请(?:先)?登录|需要登录""")
  private fun providerIssue(text:String,code:Int?,quota:PublicLookup.Failure)=when{
    challenge.containsMatchIn(text)->PublicLookup.Failure.CHALLENGE
    code==401 || code==403 || denial.containsMatchIn(text)->PublicLookup.Failure.BLOCKED
    code==429 || limit.containsMatchIn(text)->quota
    login.containsMatchIn(text)->PublicLookup.Failure.LOGIN_REQUIRED
    else->null
  }

  fun accessGate(text:String)=challenge.containsMatchIn(text) || denial.containsMatchIn(text) ||
    login.containsMatchIn(text) || text in setOf("登录","登入")

  // Only called for HTML without a parsed results list. An optional header
  // link to sign in is normal, including on an explicit no-results page.
  fun checkSearchMessage(doc:org.jsoup.nodes.Document,quota:PublicLookup.Failure){
    doc.select("script,style,template,[hidden],[aria-hidden=true]").remove()
    doc.select("header a,nav a,footer a,[role=navigation] a,#b_header a,#id_l").forEach{
      if(login.matches(it.text().trim()))it.remove()
    }
    val text=doc.title()+" "+doc.body().text().take(400)
    providerIssue(text,null,quota)?.let{throw Unreadable(it)}
    if(doc.selectFirst("input[type=password]")!=null || doc.title() in setOf("登录","登入"))
      throw Unreadable(PublicLookup.Failure.LOGIN_REQUIRED)
  }

  // Kivio SDK's Exa MCP search returns JSON-RPC over JSON or one SSE event.
  // Accept the SDK's structured records or complete formatted search blocks.
  // No free-form text, tool names, pagination instructions, or followups.
  fun exaParts(raw:String):org.json.JSONArray{
    fun invalid():Nothing=throw Unreadable(PublicLookup.Failure.UNRECOGNIZED_PAGE)
    if(raw.length !in 2..512000)invalid()
    val input=raw.trim().replace("\r\n","\n")
    if(input.startsWith("<")){
      val doc=Jsoup.parse(input)
      checkAccess(doc,PublicLookup.Failure.SEARCH_LIMIT)
      checkSearchMessage(doc,PublicLookup.Failure.SEARCH_LIMIT)
      invalid()
    }
    val data=if(input.startsWith("{"))input else {
      val lines=input.removePrefix("event: message\n").lines()
      lines.singleOrNull()?.takeIf{it.startsWith("data:")}?.removePrefix("data:")?.trim()?:invalid()
    }
    val packet=try{JSONObject(data)}catch(_:org.json.JSONException){invalid()}
    if(packet.opt("jsonrpc")!="2.0" || packet.opt("id")!=1)invalid()
    val result=packet.optJSONObject("result")
    if(packet.has("error") || result?.optBoolean("isError")==true){
      // Diagnose the error itself. The envelope may also include account
      // links or other metadata which do not describe the failure.
      val error=packet.optJSONObject("error")
      val message=(error?.opt("message") as? String) ?: (packet.opt("error") as? String)
        ?: result?.optJSONArray("content")?.let{parts->
          (0 until minOf(parts.length(),5)).mapNotNull{parts.optJSONObject(it)?.opt("text") as? String}
            .joinToString(" ")
        }.orEmpty()
      val data=error?.optJSONObject("data")
      val code=listOf(error?.optInt("code"),data?.optInt("status"),data?.optInt("statusCode"))
        .firstOrNull{it==401 || it==403 || it==429}
      throw Unreadable(providerIssue(message.take(2048),code,PublicLookup.Failure.SEARCH_LIMIT)
        ?:PublicLookup.Failure.BACKUP_UNAVAILABLE)
    }
    if(result==null)invalid()
    val parts=result.optJSONArray("content")?:invalid()
    if(parts.length() !in 1..5)invalid()
    return parts
  }
  private const val PREVIEW_ITEMS=6
  private const val PREVIEW_CHARS=1200
  class IndexPreview(val snippet:String="",val excerpts:List<String> = emptyList(),val truncated:Boolean=false)
  fun indexParts(items:org.json.JSONArray)=
    (0 until items.length()).asSequence().map{items.opt(it) as? String}

  fun indexTruncated(row:JSONObject)=row.opt("truncated")==true ||
    row.opt("source_truncated")==true || row.opt("sourceTruncated")==true

  // The transport already bounds the entire MCP response. Only cap the
  // display window here. Store paragraph boundaries in a single string so a
  // page with many short lines does not retain a separate object per line.
  fun indexPreview(parts:Sequence<String?>,truncated:Boolean):IndexPreview{
    var lost=truncated
    val text=StringBuilder()
    var visible=0
    outer@for((index,part) in parts.withIndex()){
      if(part==null){lost=true;continue}
      for(line in part.lineSequence()){
        val paragraph=line.replace(spaces," ").trim()
        if(paragraph.isEmpty())continue
        if(looksRestricted(paragraph) || accessGate(paragraph) ||
            paragraph.any{it.isISOControl() || it=='\uFFFD'}){
          // Suppress a gated preview. A later gate must also prevent all
          // following text from entering a locally selectable window.
          if(index<PREVIEW_ITEMS && text.length<PREVIEW_CHARS)return IndexPreview(truncated=true)
          lost=true
          break@outer
        }
        if(text.isNotEmpty())text.append('\n')
        text.append(paragraph)
        if(index<PREVIEW_ITEMS || visible==0)visible=text.length
      }
    }
    val snippet=text.substring(0,minOf(visible,PREVIEW_CHARS)).replace('\n',' ')
      .dropLastWhile{it.isHighSurrogate()}
    if(looksRestricted(snippet) || accessGate(snippet))return IndexPreview(truncated=true)
    return IndexPreview(snippet,if(text.length>snippet.length)listOf(text.toString()) else emptyList(),lost)
  }

  fun backupResults(raw:String):List<PublicHit>{
    fun invalid():Nothing=throw Unreadable(PublicLookup.Failure.UNRECOGNIZED_PAGE)
    val parts=exaParts(raw)
    val hits=linkedMapOf<String,PublicHit>()
    fun accept(title:String?,url:String?,parts:Sequence<String?>,published:String?,truncated:Boolean){
      val link=PublicDocument.url(url?:return)?:return
      if(link.host=="exa.ai" || link.host.endsWith(".exa.ai") || hits.size>=5)return
      val path=link.toString()
      if(path in hits)return
      val name=compact(title?:return,240)
      if(name.isBlank() || looksRestricted(name))return
      val preview=indexPreview(parts,truncated)
      val excerpt=preview.snippet
      val stamp=published?.take(10)?.let{try{LocalDate.parse(it).toString()}catch(_:DateTimeParseException){null}}
      val snippet=if(stamp==null || stamp in excerpt || excerpt.isEmpty())excerpt else "$stamp · $excerpt"
      hits[path]=PublicHit("Exa · $name",path,if(snippet.isBlank())"" else "Exa 摘要 · $snippet",
        indexExcerpts=preview.excerpts,indexTruncated=preview.truncated)
    }
    var recognized=false
    for(i in 0 until parts.length()){
      val part=parts.optJSONObject(i)?:invalid()
      if(part.opt("type")!="text")invalid()
      val value=(part.opt("text") as? String)?.trim()?.replace("\r\n","\n")?:invalid()
      if(value.startsWith("{")){
        val rows=try{JSONObject(value).optJSONArray("results")}catch(_:org.json.JSONException){null}?:invalid()
        if(rows.length()==0)recognized=true
        for(j in 0 until minOf(rows.length(),5)){
          val row=rows.optJSONObject(j)?:continue
          val title=row.opt("title") as? String?:continue
          val url=row.opt("url") as? String?:continue
          recognized=true
          val preview=row.optJSONArray("highlights")?.let(::indexParts)
            ?.takeIf{values->values.any{!it.isNullOrBlank()}}
            ?:sequenceOf(row.opt("summary") as? String,row.opt("text") as? String).filterNotNull().filter{it.isNotBlank()}.take(1)
          accept(title,url,preview,row.opt("publishedDate") as? String,indexTruncated(row))
        }
      }else for(block in value.split("\n\n---\n\n",limit=6).take(5)){
        val lines=block.split('\n',limit=6)
        if(lines.size<6 || !lines[0].startsWith("Title: ") || !lines[1].startsWith("URL: ") ||
           !lines[2].startsWith("Published: ") || !lines[3].startsWith("Author: ") ||
           lines[4] !in setOf("Highlights:","Text:"))continue
        recognized=true
        accept(lines[0].removePrefix("Title: "),lines[1].removePrefix("URL: "),sequenceOf(lines[5]),
          lines[2].removePrefix("Published: "),indexTruncated(part))
      }
    }
    if(!recognized)invalid()
    return hits.values.toList()
  }

  fun checkAccess(doc:org.jsoup.nodes.Document,quota:PublicLookup.Failure=PublicLookup.Failure.BLOCKED){
    if(doc.selectFirst("#challenge-form, #captcha-form, #b_captcha, #b_challenge, #captcha, .g-recaptcha, .h-captcha, .cf-turnstile, form[action*=captcha], iframe[src*=captcha], .anomaly-modal__modal, .anomaly-modal__puzzle, form[action*=anomaly.js]")!=null ||
       challenge.containsMatchIn(doc.title()+" "+doc.select("h1").text().take(200)))
      throw Unreadable(PublicLookup.Failure.CHALLENGE)
    if((listOf(doc.title())+doc.select("h1, .error-title, #error-title").eachText()).any{
      it.trim().lowercase(Locale.ROOT).removePrefix("429 ") in setOf("too many requests","rate limit exceeded","rate limited")
    })throw Unreadable(quota)
  }

  // A result can supply only two bounded public identifiers, never a
  // provider host, a remote URL to fetch, a redirect or a wrapper query.
  fun postLink(url:String):String?{
    val uri=url.toHttpUrlOrNull()?:return null
    if(!uri.isHttps || uri.port!=443 || uri.host !in xHosts || uri.username.isNotEmpty() ||
       uri.password.isNotEmpty())return null
    val path=status.matchEntire(uri.encodedPath)?:return null
    return "https://x.com/"+path.groupValues[1]+"/status/"+path.groupValues[2]
  }

  /** Numeric order helps rank candidates before the bounded read. Only
   * the provider's own date link can establish a publication date. */
  fun rank(link:String)=link.substringAfterLast('/').toLongOrNull()?:0L
  // Author names and the date are display metadata, never version evidence.
  data class Post(val text:String,val published:LocalDate?,val body:String)
  fun post(raw:String,link:String,query:String):Post?=post(raw,link,query){}

  // Count an actual read separately from its relevance. A valid public
  // document about something else cannot substantiate a release.
  fun post(raw:String,link:String,query:String,read:()->Unit):Post? =
    parsePost(raw,link,query,read)

  // For a model-selected source the host verifies the original post and
  // author. The research model judges its relevance across languages.
  fun originalPost(raw:String,link:String):Post?=parsePost(raw,link,null){}
  private fun parsePost(raw:String,link:String,query:String?,read:()->Unit):Post? {
    val response=JSONObject(raw)
    if(!link.equals(postLink(response.optString("url")),true))return null
    val handle=link.substringAfter("https://x.com/").substringBefore("/")
    if(!response.isNull("author_url")){
      val profile=response.optString("author_url").toHttpUrlOrNull()?:return null
      if(!profile.isHttps || profile.port!=443 || profile.host !in xHosts || profile.username.isNotEmpty() ||
         profile.password.isNotEmpty() || !profile.encodedPath.trimEnd('/').equals("/$handle",true))return null
    }
    val html=response.optString("html").takeIf{it.length in 1..48_000}?:return null
    val doc=Jsoup.parseBodyFragment(html)
    doc.select("script, style, iframe, [hidden], [aria-hidden=true]").remove()
    val block=doc.select("blockquote.twitter-tweet").singleOrNull()?:return null
    val body=compact(block.selectFirst("p")?.text().orEmpty(),1700)
    val prose=body.replace(hyperlinks," ")
    if(looksRestricted(prose) || prose.count{it.isLetterOrDigit()}<8)return null
    val author=compact(response.optString("author_name"),70)
    val stamp=block.select("a[href]").lastOrNull{it.closest("p")==null && link.equals(postLink(it.attr("href")),true)}
    val date=compact(stamp?.text().orEmpty(),50)
    val published=try{LocalDate.parse(date,stampFormat)}catch(_:DateTimeParseException){null}
    if(published!=null && published.isAfter(LocalDate.now(java.time.ZoneOffset.UTC).plusDays(1)))return null
    read()
    if(query!=null && !Topic(query).matches(prose,handle,author))return null
    val text=listOf(author,"@$handle",published?.toString()?:date,body).filter{it.isNotBlank()}.joinToString(" · ")
    return Post(text,published,body)
  }
}
