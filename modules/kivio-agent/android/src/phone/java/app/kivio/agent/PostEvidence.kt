package app.kivio.agent

import java.time.LocalDate
import java.time.ZonedDateTime

/** Narrow the receipts for requests about published content. The model
 * chooses the route and interprets the text. A selected tab, a query echo
 * or a profile card alone can never substantiate a post. */
internal object PostEvidence {
  const val GUIDE="要求 postBody 时，核实目标帖文的作者和具体正文，引用对应 ref。围绕公开目标拟词，可翻译、换相关关键词或用平台支持的搜索语法。勿在搜索词里夹带私人信息。只见建议可用提供的搜索键提交一次。postDate 要求同帖发布时间，答复附该时间，仅称查到的最新一条。postVersion 要求该产品帖文明确给出版本号，答复须与引文一致。无日期时只能说该帖提到了什么版本，不据此断言最新。日期、功能介绍和其他产品的版本都不算。账号、搜索词、链接、广告、推荐和回复不能代替原帖。没查到时结合上一步结果和现有控件选不同路径，例如换词、切换排序或滚动。尚有可核实的路径就继续。登录或受限请交还。"
  // Identify the type of evidence needed, never a product, topic or query.
  // The inspect objective may identify the medium even if the user didn't.
  private val publication=Regex("""帖子|帖文|贴文|推文|博文|正文|原帖|发言|声明|公告|说了|公开动态|动态内容|\b(?:posts?|tweets?|announcements?|statements?)\b|投稿内容""",RegexOption.IGNORE_CASE)
  private val content=Regex("""更新|改动|新功能|新特性|新版本|发布了|\b(?:releases?|updates?|changelog|changes?|what['’]s new)\b|アップデート|更新内容|새로운 기능""",RegexOption.IGNORE_CASE)
  private val counts=Regex("""几条|多少条|帖文数|帖子数|粉丝数|数量|\b(?:how many|count|number of)\b""",RegexOption.IGNORE_CASE)
  private val metadata=Regex("""https?://\S+|@[a-z0-9_]+|\b\d+[hdms]\b|[0-9]+(?:分钟|小时|天)前""",RegexOption.IGNORE_CASE)
  private val unavailable=Regex("""^(@|#)\S+$|^(?:search (?:for|results)|go to|no (?:matches|results)|loading|try again)\b|^(?:搜索[ “「]|查找|前往|没有找到|未找到|未搜到|暂无|没有匹配|你可能|加载中)|\b(?:followers?|following|verified account|who to follow|people you may know)\b|粉丝|已关注|关注者""",RegexOption.IGNORE_CASE)
  private val unrelated=Regex("""(?:^|[ ·•,，|])(?:广告|推广|赞助|推荐广告|ad|promoted|sponsored|advertisement)(?:$|[ ·•,，:：|])|(?:正在)?回复\s*[@：:]|回覆\s*@|\b(?:replying to|in reply to)\b""",RegexOption.IGNORE_CASE)
  private val relative=Regex("""刚刚|昨天|今天|\b(?:just now|yesterday)\b|(?<![\da-z_.])(\d{1,6})\s*(秒前|分钟前|小时前|天前|日前|周前|个月前|月前|年前|(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago\b|(?:mo|[hdmswy])(?![a-z\d]))""",RegexOption.IGNORE_CASE)
  // Some UIs omit 前 in the author header. Never search for a bare
  // duration inside prose, a translated body or an unrelated row.
  private val compactAge=Regex("""(\d{1,6})\s*(小时|分钟|秒|天)""")
  private fun ageField(value:String)=relative.matchEntire(value)?:compactAge.matchEntire(value)
  private fun ageIn(raw:String):MatchResult? {
    ageField(raw)?.let{return it}
    val parts=raw.split('·','•')
    val fields=parts.map(String::trim)
    val index=fields.indices.singleOrNull{ageField(fields[it])!=null}?:return null
    if(compactAge.matches(fields[index]) &&
      (index<1 || !handle.matches(fields[index-1]) || fields.count{handle.containsMatchIn(it)}!=1))return null
    val offset=parts.take(index).sumOf{it.length+1}
    return relative.find(raw,offset)?.takeIf{it.value==fields[index]}?:
      compactAge.find(raw,offset)?.takeIf{it.value==fields[index]}
  }
  // Age labels truncate smaller units. Compare the entire interval, never
  // a made-up minute or the age of a previously observed card.
  fun relativeAgeBounds(posted:String):LongRange?{
    val age=ageField(posted)?:return null
    val amount=age.groupValues[1].toLongOrNull()?:return null
    val unit=age.groupValues[2].lowercase()
    val seconds=when{
      unit.startsWith("h") || '时' in unit->3600L
      unit=="m" || unit.startsWith("minute") || '分' in unit->60L
      unit.startsWith("s") || '秒' in unit->1L
      else->return null
    }
    if(amount*seconds>30*86400L)return null
    return amount*seconds until (amount+1)*seconds
  }
  // Keep the actual UI label on the receipt. Only the current observation
  // may add a calendar-day hint. Elapsed hours cross zone transitions.
  fun localPostDate(posted:String,now:ZonedDateTime):String?{
    if(posted=="今天")return now.toLocalDate().toString()
    if(posted=="昨天" || posted.equals("yesterday",true))return now.toLocalDate().minusDays(1).toString()
    val age=relativeAgeBounds(posted)?:return null
    val youngest=now.minusSeconds(age.first).toLocalDate()
    val oldest=now.minusSeconds(age.last+1).toLocalDate()
    return youngest.toString().takeIf{youngest==oldest}
  }
  private val numericDate=Regex("""(?<![\d.])(?:(20\d{2}|\d{2}(?=\s*年))\s*[-年/]\s*)?(\d{1,2})\s*[-月/]\s*(\d{1,2})(?:\s*日)?(?!\d|\.\d)""")
  private val monthDate=Regex("""\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:(?:,\s*|\s+)(20\d{2}))?\b""",RegexOption.IGNORE_CASE)
  private val labels=Regex("""\b(?:browser|team|official|app|changelog|notes|updates?|releases?|news)\b|官方|浏览器|更新日志|更新内容""",RegexOption.IGNORE_CASE)
  private val incomplete=Regex("""(?:未|没|无法|不能|只[有看得拿找]|仅[有看得拿找]).{0,12}(?:正文|帖子内容|原文|链接|标题|实际更新内容)|\b(?:only (?:links|titles|snippets)|(?:couldn['’]t|unable to|can['’]t|could not) (?:read|access|verify|find) (?:the )?(?:post|content|updates?))\b""",RegexOption.IGNORE_CASE)
  // Empty-state banners can contain the entire query including a date.
  // A model can also cite an earlier card while reporting a failed search.
  // Match the leading report, not a product change describing a search bug.
  private val noResult=Regex(
    """^(?:我?(?:暂时|目前|仍然|暂|还|尚|仍)?(?:(?:没(?:有)?|未|无法)(?:找|搜(?:索)?|查(?:询)?|看)到|(?:找|搜|查|看)不到|""" +
    """(?:没(?:有)?|无)(?:关于[^，。！？\n]{1,64}的|匹配的?|相关的?)?(?:搜索结果|结果|帖子|帖文|推文|更新内容|匹配项))""" +
    """|(?:no (?:matching |relevant |search )?(?:results?|matches|posts?|tweets?|updates?)|""" +
    """your search.{1,100}(?:returned no|did not return any) results?|""" +
    """(?:i |we )?(?:couldn['’]t|could not|can['’]t|cannot|didn['’]t|did not) find (?:any |the )?(?:matching |relevant )?(?:posts?|tweets?|updates?|results?))\b)""",RegexOption.IGNORE_CASE)
  fun requested(app:TargetApp,goal:String)=TaskRouter.knownHandler("social",app) &&
    ((publication.containsMatchIn(goal) || content.containsMatchIn(goal)) && !counts.containsMatchIn(goal) ||
      ReleaseEvidence.needsVersion(goal))
  fun objective(app:TargetApp,objective:String,request:String):String {
    if(request.length !in 1..320)return objective
    if(requested(app,request))return request
    // Keep the user's topic and freshness constraint when the model selects
    // a public-post read. The marker cannot supply a new name or a query.
    return if(app.packageId=="com.twitter.android" && publication.containsMatchIn(objective) &&
      !counts.containsMatchIn(request) && PostExcerpt.publicRequest(request))"$request（公开帖子）" else objective
  }
  fun incomplete(answer:String)=incomplete.containsMatchIn(answer) || noResult.containsMatchIn(answer.trimStart())

  // A release label can answer "which version?" yet say nothing about
  // what changed. Keep it visible in the card, but don't mark that question
  // answered. Any additional prose is left for the model to interpret.
  private val timing=Regex("""什么时候|发布(?:时间|日期)|\b(?:release date|when)\b""",RegexOption.IGNORE_CASE)
  private val releaseLabel=Regex(
    """\b(?:v|ver|version|build|released|updated|to|is|was|has|been|just|now|new|available|out)\b|""" +
    """版本[号號]?|新版|(?:正式|现已|已)?(?:发布|推出|上线|更新|升级)(?:了|到|至)?|版""",RegexOption.IGNORE_CASE)
  private fun onlyReleaseLabel(text:String,goal:String):Boolean{
    if(!ReleaseEvidence.wantsChanges(goal.replace(timing," ")))return false
    val versions=ReleaseEvidence.versions(text)
    if(versions.isEmpty())return false
    val rest=versions.sortedByDescending{it.length}.fold(text){line,v->line.replace(v," ",true)}
      .replace(metadata," ").replace(relative," ").replace(numericDate," ").replace(monthDate," ")
      .replace(labels," ").replace(releaseLabel," ").trim{!it.isLetterOrDigit()}
    return rest.isEmpty() || goal.contains(rest,true)
  }
  fun prose(text:String,goal:String)=prose(text,goal,ReleaseEvidence.needsVersion(goal)) &&
    !onlyReleaseLabel(text,goal)
  private fun prose(text:String,goal:String,version:Boolean):Boolean {
    val line=text.trim()
    if(line.isEmpty() || line.contains("[号码已隐藏]") || unavailable.containsMatchIn(line) || noResult.containsMatchIn(line) || unrelated.containsMatchIn(line) ||
       PublicWeb.looksRestricted(line) || goal.contains(line,true))return false
    val clean=line.replace(metadata," ").replace(relative," ")
    val subject=clean.replace(labels," ").trim{!it.isLetterOrDigit()}
    if(subject.isBlank() || goal.contains(subject,true))return false
    // A short release tag can be the complete answer when its card also
    // identifies the product. The same-card topic and date checks still apply.
    if(version)return !ReleaseEvidence.incomplete(clean,goal)
    val letters=clean.filter{it.isLetter()}
    return letters.length>=10 || letters.count{it in '一'..'龥'}>=5
  }

  // An excerpt is for display only. It must have its own timestamp field
  // and pass the normal non-version prose checks, never the receipt path.
  fun excerptText(line:String,card:String,goal:String)=!unrelated.containsMatchIn(card) &&
    !unavailable.containsMatchIn(card) && !incomplete(line) && prose(line,goal,false)
  fun excerptTime(fields:List<String>,index:Int,today:LocalDate):String? {
    val field=fields.singleOrNull{ageField(it)!=null || numericDate.matches(it) || monthDate.matches(it)}
    if(field==null || field!=fields.getOrNull(index))return null
    if(compactAge.matches(field) && !handle.matches(fields.getOrNull(index-1).orEmpty()))return null
    return stamp(field,today)?.takeIf{it.isNotBlank()}
  }

  // Empty means there was no timestamp. Null means a visible timestamp
  // rules out this post. A stale card must never become an undated one.
  private fun stamp(raw:String,today:LocalDate):String? {
    // A date in the body may refer to an event or an older rule. Only a
    // separate header/footer field can date a publication. A positioned
    // detail view resolves its own header and footer before calling us.
    val dates=if(numericDate.containsMatchIn(raw) || monthDate.containsMatchIn(raw))
      raw.split('·','•').mapNotNull(::timeField).filter{ageField(it)==null}
    else emptyList()
    val age=ageIn(raw)
    if(dates.size>1 || dates.isNotEmpty() && age!=null)return null
    val field=dates.firstOrNull().orEmpty()
    val numeric=numericDate.matchEntire(field)
    val first=numeric?:monthDate.matchEntire(field)?:age?:return ""
    if(first===age){
      val amount=first.groupValues[1].toLongOrNull()?:return first.value
      val unit=first.groupValues[2].lowercase()
      val recent=when{
        unit.startsWith("mo") || '月' in unit->today.minusMonths(amount)>=today.minusDays(30)
        unit.startsWith("y") || '年' in unit->amount==0L
        unit.startsWith("w") || '周' in unit->amount*7<=30
        unit.startsWith("h") || '时' in unit->amount<=30*24
        unit.startsWith("m") || '分' in unit->amount<=30*24*60
        unit.startsWith("s") || '秒' in unit->amount<=30*24*60*60
        else->amount<=30
      }
      return first.value.takeIf{recent}
    }
    fun date(year:String,month:Int,day:Int):String? {
      val dayOfPost=try{LocalDate.of(year.toIntOrNull()?:today.year,month,day)}
        catch(_:java.time.DateTimeException){return null}
      val actual=if(year.isEmpty() && dayOfPost>today)dayOfPost.minusYears(1) else dayOfPost
      return actual.takeIf{it<=today && it>=today.minusDays(30)}?.toString()
    }
    if(first===numeric){
      val (_,year,month,day)=first.groupValues
      return date(if(year.length==2)"20$year" else year,month.toInt(),day.toInt())
    }
    val (_,month,day,year)=first.groupValues
    val number=java.time.Month.values().indexOfFirst{m->m.name.startsWith(month,true)}+1
    return date(year,number,day.toInt())
  }

  fun passages(page:ObservedPage,goal:String,visual:String="")=evidence(page,goal,visual).keys.toList()
  data class Source(val posted:String,val author:String="")
  // Larger, independently retained references need the whole public body
  // and its own byline. A clipped label or a search result is not a key.
  fun bound(text:String,source:Source)=text.length in 2..2048 &&
    source.author.isNotBlank() && source.posted.isNotBlank() &&
    "[号码已隐藏]" !in text && ScreenPrivacy.scrub(text)==text && !PublicWeb.privateScope(text)

  fun confirmed(goal:String,before:ObservedPage,now:ObservedPage,visual:String=""):Map<String,Source>{
    val first=sources(before,goal,visual)
    if(before===now)return first
    val second=sources(now,goal,visual)
    return first.filter{(text,source)->second[text]==source &&
      (source.author.isBlank() || source.author.startsWith('@') ||
        clippedByline(before,text)==clippedByline(now,text))}
  }
  private val handle=Regex("""(?<![\w@])@[\w]{1,32}\b""")
  private val clippedHandle=Regex("""@[a-zA-Z0-9_]{1,32}(?:…+|\.{3})""")
  private fun clippedByline(page:ObservedPage,body:String)=page.rows.singleOrNull{body in it}
    ?.takeWhile{it!=body}
  // An ellipsis is not part of a verified username. Only a complete,
  // explicitly requested display name can own this one visible card.
  // Never borrow it for a profile, a search selector or a neighbouring row.
  private fun namedCard(page:ObservedPage,goal:String,body:String,topic:PublicWeb.Topic):Source?{
    if('@' in goal || PostAuthor.selector.containsMatchIn(goal) ||
        !PostExcerpt.publicHeaders(page) || !PostNavigation.readable(page))return null
    val row=page.rows.singleOrNull{body in it}?:return null
    if(row.any{it !in page.text} || row.sumOf{word->word.count{it=='@'}}!=1)return null
    val header=row.takeWhile{it!=body}.flatMap{it.split('·','•')}.map{it.trim()}
    val name=header.firstOrNull()?:return null
    if(header.size !in 2..3 || name.length !in 2..80 || '…' in name || "..." in name ||
       PostAttempts.requestedTerm(name,page.app,goal)==null)return null
    val short=clippedHandle.find(header[1])?.takeIf{it.range.first==0}?:return null
    if(page.rows.any{other->other!==row && other.firstOrNull()==name &&
        other.any{field->'@' in field && !field.startsWith(short.value)}})return null
    val rest=header[1].drop(short.value.length)
    val age=if(header.size==3 && rest.isEmpty())header[2]
      else if(header.size==2 && rest.firstOrNull()?.isWhitespace()==true)rest.trim() else return null
    if(ageField(age)==null || row.dropWhile{it!=body}.any{timeField(it)!=null} ||
       !topic.matches(row.joinToString(" · ")) || ui.matches(body))return null
    return stamp(age,LocalDate.now())?.takeIf{it.isNotBlank()}?.let{Source(it,name)}
  }
  private val clock=Regex("""(?i)(?:上午|下午)?\s*\d{1,2}[:：]\d{2}(?:\s*[ap]m)?""")
  private val views=Regex("""(?i)\d[\d.,]*\s*[kmb万亿]?\s*(?:次浏览|次查看|views?)""")
  private val ui=Regex("""(?i)(?:翻译(?:帖子|推文|原文)?|查看原文|显示原文|.*(?:提供翻译|翻译自.+)|translate(?: post| tweet)?|translated (?:by|from).*|show original|show more|查看更多|相关推荐|为你推荐|相关帖子)""")
  private fun timeField(text:String):String? {
    val rest=text.replace(clock,"").replace(views,"").trim{it.isWhitespace() || it in "·•,，|"}
    return rest.takeIf{ageField(it)!=null || numericDate.matches(it) || monthDate.matches(it)}
  }

  // Identify a detail view for a named Back button. This accepts a reply
  // as a place to leave, never as evidence for the original publication.
  fun hasByline(page:ObservedPage):Boolean{
    val lines=page.positions.filter{it.text in page.text && it.top<it.bottom && it.left<it.right}
    if(lines.none{handle.containsMatchIn(it.text)})return false
    if(lines.any{timeField(it.text)!=null})return true
    // A long post may push the date below the viewport. A standalone
    // author and a body below it can identify a place to leave, never a
    // dated source. The receipt path below still requires the timestamp.
    val author=lines.singleOrNull{handle.matches(it.text.trim())}?:return false
    return lines.any{it.top>=author.bottom && it.left<author.right && it.right>author.left &&
      it.text !in page.headings && !ui.matches(it.text) && !handle.containsMatchIn(it.text) && prose(it.text,"",false)}
  }
  // A sentence may credit a collaborator. Keep a bare handle, another
  // byline, a timestamp, or an ambiguous mention as a hard boundary.
  private val joinedSubject=Regex("""^(?:和|与|及|以及|跟|、|and\b|&\s)""",RegexOption.IGNORE_CASE)
  private fun attributedSentence(text:String,topic:PublicWeb.Topic):Boolean {
    val mention=handle.findAll(text).singleOrNull()?:return false
    val before=text.take(mention.range.first).trim()
    if(before.isNotEmpty() && before.last() !in "？。！?!." ||
      unrelated.containsMatchIn(text) || ageIn(text)!=null ||
      numericDate.containsMatchIn(text) || monthDate.containsMatchIn(text) ||
      text.contains('·') || text.contains('•'))return false
    val rest=text.drop(mention.range.last+1).trimStart()
    return joinedSubject.containsMatchIn(rest) && topic.mentions(rest) &&
      rest.any{it in "，。！？,.;!?"} && prose(rest,"",false)
  }
  // A detail view can present author, body, translation and timestamp as
  // separate sibling views. Only use positioned labels in one contiguous
  // block, bounded by a single author and a distinct publication field.
  private fun detail(page:ObservedPage,goal:String,topic:PublicWeb.Topic,today:LocalDate?):Map<String,Source>{
    if(page.positions.isEmpty() || page.nodes.any{it.kind=="search"} || !PostNavigation.readable(page))return emptyMap()
    val lines=page.positions.filter{it.text in page.text && it.top<it.bottom && it.left<it.right}
      .distinct().sortedWith(compareBy({it.top},{it.left}))
    val start=lines.indexOfFirst{handle.containsMatchIn(it.text)}
    if(start<0)return emptyMap()
    val author=lines[start]
    val account=handle.findAll(author.text).singleOrNull()?:return emptyMap()
    if(account.range.first>40 || author.text.take(account.range.first).any{it in "。!?！？"})return emptyMap()
    val suffix=author.text.drop(account.range.last+1).trim{it.isWhitespace() || it in "·•,，|"}
    val inline=timeField(suffix)
    if(suffix.isNotEmpty() && inline==null)return emptyMap()
    val block=lines.drop(start+1).take(18).takeWhile{
      !handle.containsMatchIn(it.text) || attributedSentence(it.text,topic)
    }
    val times=block.mapIndexedNotNull{i,line->timeField(line.text)?.let{i to it}}
    val footer=times.firstOrNull{it.first>0 && ageField(it.second)==null}
    val header=inline?.let{-1 to it}?:times.firstOrNull{it.first==0}
    val (index,field)=footer?:header?:return emptyMap()
    if(footer==null && (block.size>6 || times.size!=(if(inline==null)1 else 0) || lines.size!=start+1+block.size))return emptyMap()
    val content=if(footer!=null)block.take(index) else block.drop(index+1)
    val credits=content.filter{handle.containsMatchIn(it.text)}
    if(credits.isNotEmpty()){
      val credit=credits.singleOrNull()?:return emptyMap()
      if(footer==null || credit.top<author.bottom || credit.bottom>block[index].top ||
        credit.right<=author.left || credit.left>=author.right ||
        page.rows.count{row->row.any{it==author.text || it==credit.text || it==block[index].text}}>1)return emptyMap()
    }
    if((lines.take(start+1)+content).any{unrelated.containsMatchIn(it.text)})return emptyMap()
    val date=stamp(field,today?:LocalDate.now())?:return emptyMap()
    if(header!=null && stamp(header.second,today?:LocalDate.now())==null)return emptyMap()
    val buttons=page.nodes.filter{it.role in setOf("Button","ImageButton","Tab")}.map{it.label}.toSet()
    val out=linkedMapOf<String,Source>()
    for(line in content){
      val text=line.text
      if(text in page.headings || text in buttons || ui.matches(text) || timeField(text)!=null ||
          line.right<=author.left || line.left>=author.right || line.top<author.bottom ||
          footer!=null && line.bottom>block[index].top || !prose(text,goal) ||
          !topic.matches(text,account.value.drop(1)))continue
      val labels=setOf(author.text,text,block.getOrNull(index)?.text)
      if(page.rows.count{row->row.any{it in labels}}>1)continue
      out[text]=Source(date,account.value)
    }
    return out
  }

  /** A timestamp or author in a different card must never certify this
   * one. A flat page with no tree can prove a date only within one line. */
  fun evidence(page:ObservedPage,goal:String,visual:String="")=sources(page,goal,visual).mapValues{it.value.posted}
  fun sources(page:ObservedPage,goal:String,visual:String="",survey:Boolean=false):Map<String,Source> {
    if(page.blocked || page.hasDraft || page.searchFeedback!=SearchFeedback.UNKNOWN)return emptyMap()
    val controls=page.nodes.filter{it.kind=="search" || it.kind=="tap" && (!it.inCollection ||
      it.role in setOf("Button","ImageButton","Tab"))}
    val exclude=(page.headings+controls.flatMap{it.label.split(" · ")+it.label+it.context}).map{it.trim().lowercase()}.toSet()
    // On some platforms a feed card is a single clickable view. Only
    // original visible lines count, never the combined button caption.
    val cards=page.nodes.filter{it.inCollection && it.kind=="tap" && it !in controls}
    // A parent may carry the only ad marker. Its hidden words can veto a
    // child as evidence, but cannot supply a missing author, topic or date.
    val excluded=(page.rows+cards.map{it.label.split(" · ")}).filter{row->
      unrelated.containsMatchIn(row.joinToString(" · "))
    }.flatten().toSet()
    val rows=page.rows.filter{row->row.all{it in page.text}} +
      cards.map{it.label.split(" · ").filter{word->word in page.text}}
    val extra=if(visual.isBlank() || ScreenPrivacy.shouldHideImage(page))emptyList()
      else visual.lineSequence().take(96).toList()
    val dated=PublicWeb.latest(goal)
    val today=if(PublicWeb.requiresCurrent(goal))LocalDate.now() else null
    val topic=PublicWeb.Topic(goal)
    val out=linkedMapOf<String,Source>()
    out.putAll(detail(page,goal,topic,today).filterKeys{it !in excluded})
    val suspect=page.text.any{unrelated.containsMatchIn(it)}
    for(line in (page.text+extra).distinct()){
      if(line in excluded || line.trim().lowercase() in exclude || !prose(line,goal))continue
      val cards=rows.filter{line in it}
      if(cards.isEmpty() && suspect)continue
      val contexts=cards.map{it.joinToString(" · ")}.ifEmpty{listOf(line)}
      if(contexts.any{unrelated.containsMatchIn(it)})continue
      if(contexts.any{clippedHandle.containsMatchIn(it)}){
        out.remove(line)
        if(!survey && contexts.none{it.count{c->c=='@'}>1})
          namedCard(page,goal,line,topic)?.let{out[line]=it}
        continue
      }
      // A first-person experience can name the subject without repeating
      // its category. Only a survey with a separate relevance review may
      // consider such a candidate. Exact post/date lookups remain strict.
      val relevant=contexts.filter{topic.matches(it) || survey && topic.mentions(line)}
      if(relevant.isEmpty())continue
      // Explicit latest-post searches need a timestamp. For a version
      // question, preserve an undated quotation but exclude known old posts.
      val times=if(today==null)emptyList() else relevant.map{stamp(it,today)}.filter{it!=""}.distinct()
      if(times.size>1 || null in times || dated && times.isEmpty())continue
      val owners=relevant.flatMap{handle.findAll(it).map{match->match.value}}.distinct()
      // A request for multiple posts need not say "latest". Keep a
      // verifiable byline even when recency is not a selection criterion.
      val posted=if(today==null && !survey && owners.size==1)
        relevant.map{stamp(it,LocalDate.now())}.distinct().singleOrNull()
      else times.singleOrNull()
      if(line !in out)out[line]=Source(posted.orEmpty(),owners.singleOrNull().orEmpty())
    }
    return out
  }
}
