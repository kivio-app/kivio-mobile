package app.kivio.agent

/** Keep an entire source link or omit it. A cut URL in a model prompt looks
 * like a citation but can point to a completely different document. */
internal data class PublicHit @JvmOverloads constructor(
  val label: String,
  val url: String,
  val snippet: String = "",
  val body: String = "",
  // Normalized from the source's explicit current release or release API.
  // The same version must occur in body, never just in a discovery snippet.
  val currentVersion: String? = null,
  // Only set from the validated repository, API tag and UTC timestamp.
  val release: Release? = null,
  // Only a checked, newest-first product changelog can select its first
  // heading. This is weaker than an explicit current release declaration.
  val listedVersion: String? = null,
  val extracted:Boolean=false,
  // Request-local continuation. Not part of the receipt, search terms or
  // chat transcript. Only a reviewer can request another bounded window.
  val remainingText:String="",
  val passages:ReadPassages?=null,
  val sourceTruncated:Boolean=false,
  val publication:ReleaseDates.Heading?=null,
  // Request-local search previews. Never article text, a receipt or a continuation.
  @Transient val indexExcerpts:List<String> = emptyList(),
  // Actual loss at the index or during filtering, independent of display
  // length and the separate sourceTruncated flag on fetched article text.
  @Transient val indexTruncated:Boolean=false
) {
  // Kotlin's generated data-class string would include the entire local cache.
  override fun toString()="PublicHit(label=$label, url=$url)"
  // Keep the transport label intact for the matching extraction adapter.
  // Strip exactly one provider tag. The article itself can have the same
  // word in its title, or contain a middle dot in the original text.
  val evidenceTitle get()=when{
    label.startsWith("Parallel · ")->label.removePrefix("Parallel · ")
    label.startsWith("Exa · ")->label.removePrefix("Exa · ")
    else->label
  }
  val evidenceSnippet get()=snippet.removePrefix("Exa 摘要 · ")
  val subjectText get()=evidenceTitle+" "+body.ifBlank{evidenceSnippet}.let{if(extracted)it.removePrefix(extractPrefix) else it}
  val extractPrefix get()=if(body.startsWith(ParallelWeb.PREFIX))ParallelWeb.PREFIX else ExaDocument.PREFIX
  data class Release @JvmOverloads constructor(
    val project:String,val date:String,val platforms:Set<String> = emptySet(),val notes:String="",
    val prerelease:Boolean?=null
  )
}

/** A bare name inquiry has a single subject. Do not infer an identity
 * from a rank, a category, or the reviewer's decision to read an article.
 * Used only to withhold unsupported claims, never to prove a match. */
internal object PublicName {
  private val question=Regex("""(?i)^(?:请问\s*)?(?:你(?:知道|了解|听说过|认识)|介绍(?:一下)?|what (?:is|are) |who (?:is|are) |(?:do you know|have you heard of|tell me about) )\s*[「“"]?([\p{L}\p{N} ·.'-]{3,40}?)[」”"]?(?:吗|么|呢)?[?？。!！]?$""")
  private val clause=Regex("""(?i)和|以及|还是|怎么|如何|什么|哪里|多少|为什么|是否|的(?:时间|价格|天气)|\b(?:and|or|vs|how|why|when|where|which|the|of|to)\b""")
  fun key(text:String)=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC)
    .lowercase().filter(Char::isLetterOrDigit)
  // Match a normalized multiword name in the original token boundaries.
  // Do not treat the middle of a longer word as an independent subject.
  fun mentions(content:String,normalized:String):Boolean {
    if(normalized.isBlank())return false
    val source=java.text.Normalizer.normalize(content,java.text.Normalizer.Form.NFKC).lowercase()
    val clean=StringBuilder()
    val boundaries=mutableSetOf(0)
    var previous:Character.UnicodeScript?=null
    for(c in source){
      val script=Character.UnicodeScript.of(c.code)
      if(!c.isLetterOrDigit() || script!=previous || Character.isIdeographic(c.code))boundaries.add(clean.length)
      if(c.isLetterOrDigit())clean.append(c)
      previous=script
    }
    boundaries.add(clean.length)
    var i=clean.indexOf(normalized)
    while(i>=0){
      if(i in boundaries && i+normalized.length in boundaries)return true
      i=clean.indexOf(normalized,i+1)
    }
    return false
  }
  fun subject(prompt:String):String? {
    if(prompt.length>64 || GoalCoverage.fields(prompt).isNotEmpty())return null
    val name=question.matchEntire(prompt.trim())?.groupValues?.get(1)?:return null
    if(name.split(' ').size>5 || clause.containsMatchIn(name))return null
    return key(name).takeIf{it.length in 3..32}
  }

  // A restatement may lack a question mark. Require the public term to
  // occur in the correction itself. Do not turn other follow-ups into a
  // name inquiry merely because the previous turn discussed an entity.
  private val correction=Regex("""(?i)^(?:就是|我指的是|我说的是|指的是|说的是|I (?:mean|meant) )[\p{L}\p{N} ·.'「」“”"-]{2,52}[。.!！]?$""")
  private val extra=Regex("""官网|官方|原文|出处|来源|核实|查证|对比|介绍一下.*的|最近|最新|详情|资料|分别|以及|还有|\b(?:official|source|verify|compare|latest|recent|details)\b""",RegexOption.IGNORE_CASE)
  fun inquiry(prompt:String,term:String):String? {
    if(prompt.length>64 || extra.containsMatchIn(prompt) || GoalCoverage.fields(prompt).isNotEmpty())return null
    subject(prompt)?.let{return it}
    val name=key(term)
    // Articles and prepositions can belong to a supplied proper name.
    // Preserve the check for additional subjects outside that name.
    val at=prompt.indexOf(term,ignoreCase=true)
    val rest=if(at<0)prompt else prompt.removeRange(at,at+term.length)
    return name.takeIf{it.length in 3..32 && correction.matches(prompt.trim()) &&
      !clause.containsMatchIn(rest) && it in key(prompt)}
  }

  fun pronunciation(name:String):String? {
    if(name.length !in 3..40 || name.none{it in '\u4e00'..'\u9fff'})return null
    return NameSounds.romanize(name).takeIf{it.isNotBlank()}
  }

  // A search can return a longer official name instead of the user's
  // informal name followed by a category. Keep a few title clues even
  // when no receipt qualifies for selection. Never use these fragments
  // as a match for facts, source IDs or inferred tool permissions.
  fun titleHints(name:String,alternate:String?,titles:Sequence<String>):List<String>{
    val keys=listOfNotNull(name,alternate?.let(::key)).distinct().filter{it.length in 3..48}
    if(keys.isEmpty())return emptyList()
    val stem=alternate?.substringBeforeLast(' ',"")?.let(::key)?.takeIf{
      it.length>=6 && it.length*2>=key(alternate).length
    }
    val prefixes=keys.mapNotNull{word->
      val minimum=if(word.first() in '\u4e00'..'\u9fff')3 else 6
      val size=maxOf(minimum,(word.length*3+4)/5)
      word.take(size).takeIf{size<word.length}
    }+listOfNotNull(stem)
    val sounds=prefixes.mapNotNull(::pronunciation).filter{it.length>=6}
    return titles.take(16).filter{"://" !in it && '@' !in it && '＠' !in it}
      .map{ResearchReview.publicExtract(it,112)}.filter{it.isNotBlank() && !PublicWeb.privateScope(it)}
      .distinct().filter{title->
        val text=key(title)
        keys.any{it in text || closeTitle(it,title)} || prefixes.any{it in text} ||
          sounds.isNotEmpty() && NameSounds.romanize(text).let{sound->sounds.any{it in sound}}
      }.take(4).toList()
  }

  // Filter a small, normalized title window, never rank or confirm a
  // result from this comparison. Allow one spelling edit or transposition.
  fun closeTitle(name:String,title:String):Boolean {
    if(name.length !in 3..32)return false
    val text=key(title.take(160))
    if(name in text)return true
    for(start in 0..text.length-maxOf(3,name.length-1)){
      var i=0
      while(i<name.length && start+i<text.length && name[i]==text[start+i])i++
      if(i==name.length)return true
      fun matches(a:Int,b:Int)=text.regionMatches(start+b,name,a,name.length-a)
      if(matches(i+1,i+1) || matches(i,i+1) || name.length>3 && matches(i+1,i))return true
      if(i+1<name.length && start+i+1<text.length && name[i]==text[start+i+1] &&
          name[i+1]==text[start+i] && matches(i+2,i+2))return true
    }
    return false
  }
}

// A rejected proposal may contain private text. Never include its terms or site.
internal fun blockedSearchMessage(rejection:WebRejection?,english:Boolean)=when(rejection){
  WebRejection.SCOPE->if(english)"The web search was outside the allowed scope and was not sent."
    else "这次网页检索超出了允许的范围，未发出请求。"
  WebRejection.SITE->if(english)"The site filter was invalid or did not match the requested site. The search was not sent."
    else "站点筛选条件无效或与指定站点不符，未发出请求。"
  WebRejection.TERMS->if(english)"The search terms could not be used for a public search. The request was not sent."
    else "检索词不符合公开检索要求，未发出请求。"
  null->if(english)"The web search was not sent." else "未发出网页检索请求。"
}

internal data class PublicPage @JvmOverloads constructor(
  val source: String,
  val term: String,
  val hits: List<PublicHit> = emptyList(),
  val unavailable: String = "",
  // Only the local publication verifier can mark a collection of
  // distinct channels. Raw pages containing conflicting numbers cannot.
  val publicationSet:Boolean=false,
  // A display-only comparison. Never used by render(), public research,
  // an app planner or model evidence.
  val installedVersion:String="",
  // A reviewed selection can span languages and terms. The host validates
  // its IDs against this turn, never re-ranks it by keyword overlap.
  val selectedByModel:Boolean=false,
  private val support:Map<String,String> = emptyMap(),
  // Request-local diagnostics for the research planner. A successful
  // sibling must not erase why a selected document was unavailable.
  val readIssues:Map<String,PublicLookup.Failure> = emptyMap(),
  val requiredSite:String="",val needsSource:Boolean=false,val requestBlocked:Boolean=false,
  // Transient research state. None of these can grant a read, prove the
  // user's intent, supply a citation or enter the persisted public facts.
  val candidateName:String?=null,val reviewClosed:Boolean=false,
  val nameHints:List<String> = emptyList(),
  // Negative field diagnostics only. These carry neither a value nor a
  // source, and cannot grant verification, a citation or future access.
  val disputedFields:Set<GoalCoverage.Field> = emptySet(),
  // Read-only candidates for a joint selection and answer, never receipts.
  val reviewSnippets:Boolean=false,
  val rejection:WebRejection?=null
) {
  private val inScope get()=!requestBlocked && !needsSource && (requiredSite.isEmpty() ||
    selectedByModel && hits.all{PublicSearch.matchesSite(requiredSite,it.url)})
  // Check the user's words again after review. An alternate query may
  // have a different term. Its results can suggest a spelling or alias,
  // but the successful read does not establish what the user meant.
  fun unresolvedIdentity(prompt:String,originalTerm:String=term):Boolean {
    if(source!="网页" || !inScope || requiredSite.isNotEmpty() || publicationSet)return false
    val name=PublicName.subject(prompt)?:return false
    if(reviewClosed && (candidateName!=null || hits.isEmpty()))return hits.none{PublicName.mentions(it.subjectText,name)}
    if(hits.isEmpty())return false
    if(!PublicName.closeTitle(name,originalTerm))return false
    return hits.none{PublicName.mentions(it.subjectText,name)}
  }
  // Reduce an identification to the actual selected excerpts. An unrelated
  // source cannot invalidate another source's support. A title-only match
  // remains provisional even if the reviewer selected a verbatim quote.
  fun inquiryEvidence():PublicPage{
    if(!reviewClosed || !answerSupported || requiredSite.isNotBlank() || publicationSet)return this
    val name=candidateName?.takeIf{it.length in 2..64 && PublicWeb.indexTerm(it)}?:return this
    val key=PublicName.key(name).takeIf{it.length>=2}?:return this
    val quotes=hits.map{hit->hit.copy(snippet=support.getValue(hit.url))}
    val anchored=quotes.filter{key in PublicName.key(it.evidenceSnippet)}
    if(anchored.isNotEmpty())return copy(hits=anchored,support=support.filterKeys{url->anchored.any{it.url==url}})
    val paired=quotes.filter{key in PublicName.key(it.evidenceTitle)}
    if(paired.isEmpty())return this
    return copy(hits=paired,selectedByModel=false,support=emptyMap(),reviewSnippets=true)
  }

  // A selected passage can describe a candidate without proving the
  // user's intent. A heading, URL or unselected snippet cannot do this.
  fun supportedCandidate():String? {
    if(!selectedByModel || !reviewClosed || source!="网页" || requiredSite.isNotBlank() ||
        !verified && !answerSupported)return null
    val name=candidateName?.takeIf{it.length in 2..64 && PublicWeb.indexTerm(it)}?:return null
    val key=PublicName.key(name).takeIf{it.length>=2}?:return null
    return name.takeIf{hits.all{hit->
      val passage=if(hit.body.isBlank())support[hit.url].orEmpty()
        else if(hit.extracted)hit.body.removePrefix(hit.extractPrefix) else hit.body
      key in PublicName.key(passage)
    }}
  }
  // Limited to a short literal lookup. Never apply a fuzzy filter to a
  // scoped source, a selected alias, a release comparison or a long task.
  fun unmatchedName(goal:String):Boolean {
    if(source!="网页" || hits.size<2 || selectedByModel || verified ||
       requestBlocked || needsSource || requiredSite.isNotBlank() ||
       goal.length>64 || term.length>40 || GoalCoverage.fields(goal).isNotEmpty() ||
       term.any{!it.isLetter() && !it.isWhitespace() && it !in "-·."})return false
    val name=PublicName.key(term)
    if(name.length !in 3..32 || name !in PublicName.key(goal))return false
    val parts=term.split(Regex("""\s+""")).map(PublicName::key).filter{it.isNotBlank()}
    return hits.none{hit->
      val text=PublicName.key(hit.subjectText)
      name in text || parts.all{text.contains(it)}
    }
  }

  fun sourceGap(english:Boolean):String?{
    if(requestBlocked)return blockedSearchMessage(rejection,english)
    if(needsSource && requiredSite.isBlank())return if(english)
      "I couldn't verify the requested information from the available sources." else "现有公开资料不足以核实你问的内容。"
    if(requiredSite.isBlank() || verified || answerSupported)return null
    return if(english)"I couldn't verify the requested information on $requiredSite."
      else "尚未在 $requiredSite 找到能核实所问内容的资料。"
  }
  /** A grounded answer from a complete excerpt is distinct from reading
   * the original. A copied page must retain all matching receipts. */
  val answerSupported get()=inScope && source=="网页" && selectedByModel && !hasReadableContent &&
    unavailable.isBlank() && hits.isNotEmpty() && hits.all{hit->
      support[hit.url]?.let{quote->quote.length in 4..600 && quote.any(Char::isLetterOrDigit) &&
        PublicWeb.compact(hit.evidenceSnippet,900).contains(quote)}==true
    }
  // A search engine result is discovery evidence, not a read receipt.
  // Structured providers return the requested fields through their APIs.
  val hasReadableContent get()=hits.isNotEmpty() && (source!="网页" || hits.any{it.body.isNotBlank()})
  val verified get()=inScope && unavailable.isBlank() && hasReadableContent
  // The reader has observations, but the tool loop made no selection.
  // These remain unverified even after a reply uses them. Only the answer
  // for the current question can be accepted, never a new persistent fact.
  val awaitingSelection get()=source=="网页" && reviewClosed && !selectedByModel && inScope &&
    requiredSite.isBlank() && !publicationSet && candidateName==null && nameHints.isEmpty() &&
    disputedFields.isEmpty() && hasReadableContent &&
    PublicLookup.Failure.from(this)==PublicLookup.Failure.DOCUMENT_UNVERIFIED
  // Keep the network diagnosis in the trace. The answer needs to know
  // which evidence exists and whether it supports all of the claims.
  fun forAnswer():PublicPage{
    sourceGap(false)?.let{return copy(hits=emptyList(),unavailable=it,readIssues=emptyMap())}
    val evidence=if(readIssues.isEmpty())this else copy(readIssues=emptyMap())
    val failure=PublicLookup.Failure.from(this)?:return evidence
    // A review that stopped without a selection says nothing about which
    // facts the original contains. Leave that judgement to the reader.
    // Keep discovery previews in the source card, outside the body budget.
    if(source=="网页" && failure==PublicLookup.Failure.DOCUMENT_UNVERIFIED && hasReadableContent)
      return evidence.copy(hits=hits.filter{it.body.isNotBlank()},unavailable="仅依据已读段落逐项作答，缺少所问事实时说明")
    return evidence.copy(unavailable=when{
      hits.isEmpty()->"没有可用的公开资料"
      hasReadableContent->"原文未能证实全部内容"
      else->""
    })
  }
  val reason get()=unavailable.ifBlank{when {
    hits.isEmpty()->"未找到公开结果"
    hits.any{it.snippet.isNotBlank()}->"只取到搜索摘要，尚未核实正文"
    else->"只找到链接，尚未核实正文"
  }}
  fun render(limit: Int) = render(limit,false)
  fun render(limit: Int,english:Boolean): String {
    if (limit <= 0) return ""
    sourceGap(english)?.let{return clipEvidence(it,limit)}
    val name=if(english && source=="网页")"Web" else source
    val issue=PublicLookup.Failure.message(unavailable,english)
    val title = "$name · $term"+if(hits.isNotEmpty() && issue.isNotBlank())" · $issue" else ""
    if (hits.isEmpty()) return clipEvidence("$title · " + issue.ifBlank { if(english)"No results" else "未查到结果" }, limit)
    val out = StringBuilder(title)
    val distinct = hits.sortedByDescending{it.body.isNotBlank()}.distinctBy { it.url }
    for ((index, hit) in distinct.withIndex()) {
      val left = limit - out.length
      val space = left - 3 - hit.url.length
      if (space < minOf(16, hit.label.length)) continue
      // Reserve all remaining citations, then share the text budget. A
      // short source returns its unused space to subsequent documents.
      val bodies=distinct.drop(index).takeWhile{it.body.isNotBlank()}
      val short=if(bodies.size>1){
        val room=left-bodies.sumOf{it.url.length+3}
        if(room>=bodies.size*32)room/bodies.size else minOf(space,160)
      }else if(index==0 && distinct.size>1 && space>280)maxOf(160,space/2) else space
      val text=when{
        source!="网页" && !publicationSet->hit.label
        hit.body.isNotBlank()->{
          val prefix=when{
            hit.extracted->if(english)"Page text via "+hit.extractPrefix.substringBefore(' ')+" (possibly cached) · " else hit.extractPrefix
            english->"Original · "
            else->"已读原文 · "
          }
          val content=if(hit.extracted)hit.body.removePrefix(hit.extractPrefix) else hit.body
          val spans=hit.passages?:ReadPassages(listOf(content),emptyList())
          val cut=if(!hit.sourceTruncated)"" else if(english)"Truncated · " else "内容已截断 · "
          prefix+cut+spans.render(content,short-prefix.length-cut.length)
        }
        hit.snippet.isNotBlank()->(if(english)"Search snippet only · " else "仅搜索摘要 · ")+hit.evidenceTitle+"\n"+hit.evidenceSnippet
        else->(if(english)"Title only · " else "仅标题 · ")+hit.evidenceTitle
      }
      out.append("\n\n").append(clipEvidence(text, short)).append('\n').append(hit.url)
    }
    return if (out.length == title.length) clipEvidence(title+if(english)" · Insufficient space" else " · 篇幅不足，未附原文", limit) else out.toString()
  }
}

// Hosted public evidence is bounded in UTF-8 bytes. Keep space for the
// timestamp and provenance note. Reallocate before rendering, never cut
// the resulting string through a quote, a code point or a citation.
internal fun hostedEvidence(render:(Int)->String):String{
  var limit=24_000
  while(true){
    val text=render(limit)
    val bytes=text.toByteArray().size
    if(bytes<=32_000)return text
    limit=minOf(limit-1,limit*32_000/bytes)
  }
}

private fun clipEvidence(text: String, limit: Int): String {
  if (limit <= 0) return ""
  if (text.length <= limit) return text
  var end = limit - 1
  if (end > 0 && text[end - 1].isHighSurrogate()) end--
  return text.take(end) + "…"
}

/** Share the existing context budget across all observations in plan order.
 * Allocate short observations first and redistribute their unused allowance. */
internal class GoalEvidence(private val goal:String="") {
  private val sections = mutableListOf<(Int) -> String>()
  private val publicPages = mutableListOf<PublicPage>()
  private val publicGoals = mutableMapOf<PublicPage,String>()
  private val other = mutableListOf<String>()
  fun pages() = publicPages.toList()
  fun assessmentPages()=ReleaseTargets.assessment(goal,publicPages)
  private var checked:GoalCoverage?=null
  fun coverage()=checked?:GoalCoverage.public(goal,assessmentPages()).also{checked=it}
  val multiplePublicOnly get()=publicPages.size>1 && other.isEmpty() && publicPages.all{it.source=="网页"}
  // Searches are attempts, not a checklist invented by the planner.
  // An unsuccessful alternative may be superseded only by an explicit
  // final judgement backed by this turn's verified public material.
  fun mayRecoverSearch()=multiplePublicOnly && publicPages.any{it.verified && it.selectedByModel} &&
    publicPages.all{it.requiredSite.isBlank() && !it.publicationSet && it.disputedFields.isEmpty()} &&
    publicPages.filterNot{it.verified || it.answerSupported}.let{failed->
      failed.isNotEmpty() && failed.all{miss->
        miss.hits.isEmpty() && publicPages.any{source->
          source.verified && source.selectedByModel && publicGoals[source]==publicGoals[miss]
        }
      }
    } && coverage().checks.isEmpty()

  val onlyBlockedSearch get()=other.isEmpty() && publicPages.isNotEmpty() &&
    publicPages.all{it.source=="网页" && it.requestBlocked && it.hits.isEmpty()}
  // Selection and wire IDs always belong to the real document. Only the
  // local checklist can expand it into separately remembered objectives.
  fun publicProgress():List<PublicPage>{
    if(other.isNotEmpty() || publicPages.isEmpty() || publicPages.any{it.source!="网页" || it.requestBlocked})
      return emptyList()
    return assessmentPages().takeIf{it.size in 2..5}.orEmpty()
  }
  fun shortOther() = clipEvidence(other.joinToString("\n\n"), 520)
  private val failures = linkedSetOf<PublicPage>()
  private val links = linkedMapOf<String, String>()
  var hasFacts = false
    private set
  var hasExcerpts = false
    private set
  fun add(value: String) {
    if (value.isBlank()) return
    other.add(value)
    sections.add { limit -> clipEvidence(value, limit) }
    hasFacts = true
  }
  fun add(page:PublicPage)=add(page,null)
  fun add(page: PublicPage,objective:String?) {
    checked=null
    if(!objective.isNullOrBlank())publicGoals[page]=objective
    if(page.sourceGap(false)!=null){
      val missing=page.forAnswer()
      if(!objective.isNullOrBlank())publicGoals[missing]=objective
      publicPages.add(missing)
      sections.add(missing::render)
      failures.add(missing)
      return
    }
    publicPages.add(page)
    val material=page.forAnswer()
    if(objective.isNullOrBlank() || page.source!="网页")sections.add(material::render)
    else sections.add{limit->
      // Keep the question in the observations, next to its own URL(s).
      // Never turn an objective into a claim or put it in system instructions.
      val heading="待核对问题 · "+objective.take(160)+"\n"
      if(limit<heading.length+256)material.render(limit)
      else heading+material.render(limit-heading.length)
    }
    if(page.hits.any{it.snippet.isNotBlank()} || page.hasReadableContent && !page.verified)hasExcerpts=true
    if(page.hasReadableContent)hasFacts=true
    if (page.answerSupported)return
    if (!page.verified) {
      failures.add(page)
      return
    }
    // No arbitrary web result or model-provided URL becomes an app intent.
    for (hit in page.hits) {
      val label = when {
        page.source in setOf("GitHub", "GitHub 仓库", "GitHub Release") &&
          hit.url.startsWith("https://github.com/") ->
          if (page.source == "GitHub Release") "发布页" else "GitHub"
        page.source == "Hacker News" && news.matches(hit.url) -> "讨论"
        page.source.substringBefore("（") in setOf("Wikipedia", "维基百科") && wiki.matches(hit.url) -> "词条"
        else -> continue
      }
      links[hit.url] = label
    }
  }
  fun isEmpty() = sections.isEmpty()
  fun isNotEmpty() = sections.isNotEmpty()
  fun shortcuts() = links.toMap()
  fun answer(text:String,english:Boolean):String{
    if(publicPages.none{p->p.hits.any{it.body.isBlank() && it.snippet.isNotBlank()}})return text
    if(publicPages.any{it.hasReadableContent})
      return SourceCitations.annotate(text,ClaimSources(publicPages,english,goal))
    return snippetAnswer(text,english)
  }
  fun missing(answer: String = ""): String = failures.mapNotNull { page ->
    if(page.requestBlocked)return@mapNotNull page.sourceGap(false)
    val exact = page.source == "GitHub Release" || page.source == "GitHub 仓库"
    if (exact && page.term.isNotBlank() && answer.contains(page.term, ignoreCase = true)) return@mapNotNull null
    val label = if ((exact || page.source=="网页" && publicPages.size>1) && page.term.isNotBlank()) page.term else page.source
    label + "（" + page.reason + "）"
  }.distinct().joinToString("、")

  companion object {
    private val previewLabel=Regex("""(?:仅|只)?(?:依据|根据|据|来自|见|有|参考|基于|取自|以下均据)(?:搜索|检索|网页)?(?:摘要|片段)|(?:搜索|检索|网页)摘要(?:显示|提到|指出|中|所示|为|，|[：:])|(?:based on|from|according to|only|in) (?:the |a )?(?:search )?(?:snippets?|previews?)\b|(?:search )?snippets? (?:only|show|say)""",RegexOption.IGNORE_CASE)
    private val snippetLabel=Regex("""(?:搜索|检索|网页)摘要""")
    private val explicitPreview=Regex(snippetLabel.pattern+"""(?=[）)】\s。；，、]|$)""")
    fun disclosed(text:String)=previewLabel.containsMatchIn(text) || explicitPreview.containsMatchIn(text)
    // For a snippet-only answer the source label is sufficient for display,
    // regardless of the verb that follows it. This is not a coverage receipt.
    fun snippetAnswer(text:String,english:Boolean):String{
      if(text.isBlank() || disclosed(text) || snippetLabel.containsMatchIn(text))return text
      return (if(english)"Based on search snippets, " else "依据搜索摘要，")+text
    }
    private val news = Regex("""https://news\.ycombinator\.com/item\?id=[1-9][0-9]*""")
    private val wiki = Regex("""https://(en|zh)\.wikipedia\.org/\?curid=[1-9][0-9]*""")
  }
  fun render(limit: Int): String {
    if (sections.isEmpty() || limit <= 0) return ""
    val result = Array(sections.size) { "" }
    var remaining = limit - 2 * (sections.size - 1)
    val sizes = sections.map { it(limit).length }
    for ((used, index) in sections.indices.sortedBy { sizes[it] }.withIndex()) {
      val share = (remaining / (sections.size - used)).coerceAtLeast(0)
      result[index] = sections[index](share)
      remaining -= result[index].length
    }
    return result.filter { it.isNotEmpty() }.joinToString("\n\n")
  }
}
