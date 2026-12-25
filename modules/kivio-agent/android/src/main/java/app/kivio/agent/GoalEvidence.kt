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
  val sourceTruncated:Boolean=false
) {
  // A provider badge belongs to the UI, never to the subject we match.
  val subjectText get()=label+" "+body.ifBlank{snippet.removePrefix("Exa 摘要 · ")}
  val extractPrefix get()=if(body.startsWith(ParallelWeb.PREFIX))ParallelWeb.PREFIX else ExaDocument.PREFIX
  data class Release @JvmOverloads constructor(
    val project:String,val date:String,val platforms:Set<String> = emptySet(),val notes:String="",
    val prerelease:Boolean?=null
  )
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
  val requiredSite:String="",val needsSource:Boolean=false,val requestBlocked:Boolean=false
) {
  private val inScope get()=!requestBlocked && !needsSource && (requiredSite.isEmpty() ||
    selectedByModel && hits.all{PublicSearch.matchesSite(requiredSite,it.url)})
  fun sourceGap(english:Boolean):String?{
    if(requestBlocked)return if(english)"The proposed web search did not meet the source restrictions and was not sent."
      else "这次网页检索不符合来源限制，未发出请求。"
    if(needsSource && requiredSite.isBlank())return if(english)
      "The retrieved material did not cover the required source." else "已查到的资料未覆盖所需来源。"
    if(requiredSite.isBlank() || verified || answerSupported)return null
    return if(english)"I couldn't verify the requested information on $requiredSite."
      else "尚未在 $requiredSite 找到能核实所问内容的资料。"
  }
  /** A grounded answer from a complete excerpt is distinct from reading
   * the original. A copied page must retain all matching receipts. */
  val answerSupported get()=inScope && source=="网页" && selectedByModel && !hasReadableContent &&
    unavailable.isBlank() && hits.isNotEmpty() && hits.all{hit->
      support[hit.url]?.let{quote->quote.length in 4..600 && quote.any(Char::isLetterOrDigit) &&
        PublicWeb.compact(hit.snippet.removePrefix("Exa 摘要 · "),900).contains(quote)}==true
    }
  // A search engine result is discovery evidence, not a read receipt.
  // Structured providers return the requested fields through their APIs.
  val hasReadableContent get()=hits.isNotEmpty() && (source!="网页" || hits.any{it.body.isNotBlank()})
  val verified get()=inScope && unavailable.isBlank() && hasReadableContent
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
          prefix+spans.render(content,short-prefix.length)
        }
        hit.snippet.isNotBlank()->(if(english)"Search snippet only · " else "仅搜索摘要 · ")+hit.label+"\n"+hit.snippet
        else->(if(english)"Title only · " else "仅标题 · ")+hit.label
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
internal class GoalEvidence {
  private val sections = mutableListOf<(Int) -> String>()
  private val publicPages = mutableListOf<PublicPage>()
  private val other = mutableListOf<String>()
  fun pages() = publicPages.toList()
  val multiplePublicOnly get()=publicPages.size>1 && other.isEmpty() && publicPages.all{it.source=="网页"}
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
  fun add(page: PublicPage) {
    if(page.sourceGap(false)!=null){
      val missing=page.forAnswer()
      publicPages.add(missing)
      sections.add(missing::render)
      failures.add(missing)
      return
    }
    publicPages.add(page)
    sections.add(page.forAnswer()::render)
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
    if(publicPages.isEmpty() || publicPages.any{it.hasReadableContent} ||
       publicPages.none{p->p.hits.any{it.snippet.isNotBlank()}})return text
    return snippetAnswer(text,english)
  }
  fun missing(answer: String = ""): String = failures.mapNotNull { page ->
    val exact = page.source == "GitHub Release" || page.source == "GitHub 仓库"
    if (exact && page.term.isNotBlank() && answer.contains(page.term, ignoreCase = true)) return@mapNotNull null
    val label = if (exact) page.term else page.source
    label + "（" + page.reason + "）"
  }.distinct().joinToString("、")

  companion object {
    private val previewLabel=Regex("摘要|检索片段|搜索片段|snippet|search preview",RegexOption.IGNORE_CASE)
    fun snippetAnswer(text:String,english:Boolean):String{
      if(text.isBlank() || previewLabel.containsMatchIn(text))return text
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
