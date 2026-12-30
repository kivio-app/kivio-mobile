package app.kivio.agent

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/** Public evidence owned by the native adapter, never parsed out of generated prose.
 * Keep the answer and its code blocks unchanged for speech, copying and export. */
internal object SourceCitations {
  private val levels=listOf("unknown","title","snippet","body")
  private val news=Regex("""https://news\.ycombinator\.com/item\?id=[1-9][0-9]{0,17}""")
  private val wiki=Regex("""https://(?:zh|en)\.wikipedia\.org/\?curid=[1-9][0-9]{0,17}""")
  private val hidden=Regex("""[\p{Cf}\p{Cc}]|[<>@]|://|密码|验证码|密钥|私信|手机号|身份证|password|secret|token|authorization|bearer|api.?key|signature|session|(?:sk-|gh[pousr]_)[\w-]{12,}|\d{7,}""",RegexOption.IGNORE_CASE)
  private val privateSegment=Regex("""(?:^|/)(?:messages|inbox|private)(?:[/.;_-]|$)|\.(?:msi|sh|bat)/?$""",RegexOption.IGNORE_CASE)
  private val whitespace=Regex("""\s+""")
  private val host=Regex("""https://[A-Za-z0-9.-]+(?:[/?#].*)?""")

  private fun title(raw:String):String {
    if(raw.length>480 || hidden.containsMatchIn(raw))return ""
    return raw.trim().replace(whitespace," ").take(88).dropLastWhile{it.isHighSurrogate()}
  }

  private fun destination(source:String,raw:String):String?{
    if(raw.length !in 10..400 || !host.matches(raw) || raw.any{it.isWhitespace() || it=='\\' ||
        it.isISOControl() || Character.getType(it)==Character.FORMAT.toInt()})return null
    return when(source){
      "Hacker News"->raw.takeIf{news.matches(it)}
      "Wikipedia","维基百科"->raw.takeIf{wiki.matches(it)}
      "X","X (Web)"->raw.takeIf{it==PublicWeb.postLink(it)}
      "GitHub","GitHub 仓库","GitHub Release","GitHub Releases","网页","Web"->{
        if(source=="网页" || source=="Web"){
          if(raw==PublicWeb.postLink(raw))return raw
        }else if(!raw.startsWith("https://github.com/"))return null
        val url=PublicDocument.url(raw)?:return null
        if(url.toString()!=raw && url.toString()!=raw+"/")return null
        val path=url.pathSegments.joinToString("/")
        if("//" in path || privateSegment.containsMatchIn(path) ||
            path.any{it.isWhitespace() || it=='<' || it=='>' || it=='"' || Character.getType(it)==Character.FORMAT.toInt()})return null
        raw
      }
      else->null
    }
  }

  fun link(source:String,hit:PublicHit):JSONObject? {
    val url=destination(source,hit.url)?:return null
    val kind=when{
      hit.body.isNotBlank()->"body"
      hit.snippet.isNotBlank()->"snippet"
      source=="网页" || source=="Web"->"title"
      else->"unknown"
    }
    val heading=if(source=="网页" || source=="Web")hit.evidenceTitle else hit.label
    return JSONObject().put("url",url).put("label",title(heading)).put("kind",kind)
      .apply{if(hit.sourceTruncated && kind=="body")put("truncated",true)}
  }

  // This index exists for one inference only. Use the final evidence after
  // passage selection, intersected with this turn's own native search receipts.
  // The model need not reproduce a URL or determine the visible numbering.
  fun prepare(request:JSONObject,activity:JSONArray,pages:List<PublicPage>,coverage:GoalCoverage?=null):List<String>{
    val context=request.optJSONObject("context")?:return emptyList()
    if(!context.optBoolean("observations"))return emptyList()
    val document=context.optString("document")
    val available=pages.flatMap{it.forAnswer().hits}.mapTo(hashSetOf()){it.url}
    val receipts=recorded(activity)?.keys?.intersect(available).orEmpty()
    if(receipts.isEmpty())return emptyList()
    val urls=mutableListOf<String>()
    var extra=32768-document.toByteArray().size
    val labeled=document.lineSequence().joinToString("\n"){line->
      if(line !in receipts || extra<8 || (urls.size>=12 && line !in urls))line else {
        if(line !in urls)urls.add(line)
        val marker="[[S"+(urls.indexOf(line)+1)+"]] "
        extra-=marker.length
        marker+line
      }
    }
    if(urls.isNotEmpty()){
      context.put("document",labeled)
      val outcome=if(checkAnswer(pages))ANSWER_RULE else ""
      val scope=if(request.optBoolean("public_background"))"取自摘要的事实" else "每项事实"
      request.put("instructions",request.optString("instructions")+
        "\n按用户要求的长度和格式直接作答。"+scope+"紧跟直接支持它的 [[S数字]]，用网址行前的代号。不同对象分别标注，摘要注明依据。未核实的缺项没有引文。来源列表由界面展示。"+outcome+
        (coverage?.let{VerifiedFields.hints(it,urls)}?:""))
    }
    return urls
  }

  // A successful read or a valid citation alone says nothing about whether
  // the answer addresses the user's goal. Ask in the same response, and
  // validate it separately from citation layout. A model can put a
  // citation after a table or code example without losing the decision.
  const val ANSWER_RULE="\n最后单独一行标记整份答复的结果。用户所问各项及关键限制均已回答写 [[ANSWERED]]，否则写 [[PARTIAL]]。按最终答案判断，忽略中间失败或多余的查法。"
  private val outcome=Regex("""(?:^|\n)\s*\[\[(ANSWERED|PARTIAL)\]\]\s*$""")
  private fun verdict(text:String):MatchResult?{
    val end=outcome.find(text)?:return null
    var block=""
    for(line in text.take(end.range.first).lineSequence()){
      val boundary=fence.find(line)?.groupValues?.get(1)?:continue
      if(block.isEmpty())block=boundary
      else if(boundary.first()==block.first() && boundary.length>=block.length && line.trim()==boundary)block=""
    }
    return end.takeIf{block.isEmpty()}
  }
  // Recognize both terminal dispositions before parsing tool actions.
  // The caller still needs a body receipt. A partial answer is a signal
  // to look for missing evidence, never proof that the task succeeded.
  fun finalText(raw:String):String?{
    val text=raw.trim()
    if(text.startsWith("{") || verdict(text)==null)return null
    return text
  }
  // A conversational inference cannot contain a citation, a protocol
  // object, or a claim of completion. Checked sources use Delivery below.
  fun discussion(raw:String):String?{
    val text=finalText(raw)?:return null
    val end=verdict(text)?.takeIf{it.groupValues[1]=="PARTIAL"}?:return null
    val content=text.take(end.range.first).trim()
    return content.takeIf{it.length in 1..7000 && it.any(Char::isLetterOrDigit) &&
      "[[" !in it && "://" !in it && "](" !in it && !it.startsWith("[") &&
      "~~~kivio" !in it && "\u0000" !in it}
  }
  fun checkAnswer(pages:List<PublicPage>)=pages.any{it.source=="网页" && it.verified && !it.publicationSet} ||
    pages.singleOrNull()?.awaitingSelection==true
  private val marker=Regex("""\[\[[SA]([0-9]{1,6})\]\]""")
  private val incomplete=Regex("""\[\[(?:[SA][0-9]{0,6}\]?)?$""")
  private val fence=Regex("""^ {0,3}(\x60{3,}|~{3,})""")
  private val examples=Regex("""\x60+[^\x60\n]*\x60+|!?\[[^\]\n]{0,320}\]\([^)\n]{0,520}\)|\\\[\[[SA][0-9]+\]\]""")

  // Leave examples alone. Store normal Markdown autolinks for existing
  // copy/export, history and overlay readers. A plain [1] is never resolved.
  /** One immutable set of IDs for the current inference. Preview checks
   * never grant a final receipt and never carry over to the next turn. */
  class Delivery(private val urls:List<String>,private val pages:List<PublicPage>,
                 private val english:Boolean,private val prompt:String){
    private val warning=if(english)" (citation not verified)" else "（引用未核实）"
    private var prefix=""
    private var shown=""
    data class Answer(val text:String,val claims:ClaimSources,val addressed:Boolean,val sources:Set<String>,
                      val complete:Boolean?,val grounded:Boolean,val partialHandles:Set<Int> = emptySet())
    fun answer(text:String,finished:Boolean?=null):Answer{
      val claims=ClaimSources(pages,english,prompt)
      val end=verdict(text)
      val decision=end?.let{it.groupValues[1]=="ANSWERED"}
      val complete=if(finished==false || decision==false)false else finished?:decision
      val content=if(end==null)text else text.take(end.range.first).trimEnd()
      var legacy=false
      var body=false
      val sources=linkedSetOf<String>()
      // The legacy citation marker cannot settle an unselected read.
      val selecting=complete==true && pages.singleOrNull()?.awaitingSelection==true
      val frame=if(complete==null)Frame.UNMARKED else Frame.MARKED
      val grouped=complete==true && marker.findAll(content).take(65).count() in 2..64
      val rendered=render(content,urls,false,claims,true,warning,frame,grouped){url,answers->
        sources.add(url)
        if(pages.any{page->(page.verified || selecting) && page.hits.any{it.url==url && it.body.isNotBlank()}}){
          body=true
          legacy=legacy || answers
        }
      }
      val visible=if(!claims.rejected || rendered.any(Char::isLetterOrDigit))rendered
        else if(english)"The cited sources do not support that conclusion." else "所引资料无法支持这项结论。"
      val grounded=body && claims.cited && !claims.rejected && marker.replace(content,"").any(Char::isLetterOrDigit)
      // Report only handles actually checked by this renderer. A literal
      // example, missing reference or legacy label cannot count as a receipt.
      val partial=if(body && decision==true && complete==true && claims.hasCitedStatement && claims.rejected){
        val labels=marker.findAll(content).take(65).toList()
        if(labels.size in 2..64 && labels.size==claims.checkedMarkers &&
            labels.all{it.value.startsWith("[[S")} && "[[" !in marker.replace(content,""))
          labels.mapTo(linkedSetOf()){it.groupValues[1].toInt()} else emptySet()
      }else emptySet()
      return Answer(visible,claims,grounded && (complete?:legacy),sources,complete,grounded,partial)
    }
    fun finish(text:String):Pair<String,ClaimSources> = answer(text).let{it.text to it.claims}

    // Buffer only material waiting for its inline source. Never show an
    // unchecked numeric claim and then retract it on the completed frame.
    fun preview(raw:String):String{
      if(urls.isEmpty())return resolve(raw,emptyList(),preview=true)
      val end=marker.findAll(raw).take(64).lastOrNull()?.range?.last?:return ""
      val complete=raw.substring(0,end+1)
      if(complete!=prefix){
        val claims=ClaimSources(pages,english,prompt)
        val text=render(complete,urls,false,claims,true,warning){_,_->}
        shown=if(!claims.cited)"" else inline.replace(text,"").trim()
        prefix=complete
      }
      return shown
    }
  }

  fun resolve(text:String,urls:List<String>,preview:Boolean=false):String{
    return resolve(text,urls,preview,null)
  }
  // Evidence checks may normalize or shorten a clause. Display original
  // Markdown slices, never the text that was extracted for verification.
  private data class Mark(val at:Int,val end:Int,val replacement:String)
  private val sentence=Regex("""[。！？；!?;]|\.(?=\s)""")
  // Boundaries belong to the original document, not to abbreviations
  // or punctuation in a quotation. Never leave an opening quote behind.
  private val quotedSpan=Regex("""“[^”]*”|「[^」]*」|"[^"]*"|‘[^’]*’""")
  private fun cut(before:String):Int {
    val quotes=quotedSpan.findAll(before).map{it.range}.iterator()
    var quote=if(quotes.hasNext())quotes.next() else null
    var last=0
    for(boundary in sentence.findAll(before)){
      val at=boundary.range.first
      while(quote!=null && quote.last<at)quote=if(quotes.hasNext())quotes.next() else null
      if(quote?.contains(at)==true)continue
      if(before[at]=='.' && before.take(at).takeLastWhile(Char::isLetter).length in 1..4 &&
        before.substring(at+1).trimStart().firstOrNull()?.let{it.isDigit() || it.isUpperCase()}==true)continue
      last=at+1
    }
    return last
  }
  // A terminal answer is an independent message. Remove a rejected
  // reference, not the explanation or example to which it was attached.
  // Tables still use their cell-level validation. Literal pipes inside
  // inline code are not table separators.
  private enum class Frame { PREVIEW, UNMARKED, MARKED }
  private fun edited(line:String,marks:List<Mark>,warning:String,frame:Frame):String {
    val table=line.trimStart().startsWith('|') && examples.replace(line,"").count{it=='|'}>=2
    val out=StringBuilder()
    var previous=0
    var i=0
    while(i<marks.size){
      val start=i
      val first=marks[i]
      var end:Int
      val links=mutableListOf<String>()
      do {
        val mark=marks[i++]
        if(mark.replacement.startsWith('<'))links.add(mark.replacement)
        end=mark.end
      }while(i<marks.size && line.substring(end,marks[i].at).isBlank())
      val span=line.substring(previous,first.at)
      // Snippet answers can finish without a verdict. Keep a standalone
      // code example with a warning only on delivery. Never let a literal
      // embedded in a sentence rescue an unsupported numeric claim.
      val code=previous==0 && !table && span.any(Char::isLetter) && span.trimStart().startsWith('`') &&
        examples.matches(span.trim().trimEnd{it in ".,!?;。，！？；"}) &&
        line.substring(end).all{it.isWhitespace() || it in ".,!?;。，！？；"}
      val retain=frame==Frame.MARKED && (!table || examples.containsMatchIn(span)) ||
        frame==Frame.UNMARKED && code ||
        previous==0 && span.isBlank() && line.substring(end).isBlank()
      if(links.isNotEmpty()){
        out.append(span).append(links.joinToString(""))
        if(links.size<i-start && retain)out.append(warning)
      }else if(retain){
        out.append(span).append(warning)
      }else if(!code){
        val pipe=span.lastIndexOf('|')
        if(pipe>=0 && (line.trimStart().startsWith('|') || line.indexOf('|',end)>=0)){
          out.append(span.take(pipe+1))
          out.append(span.drop(pipe+1).takeWhile(Char::isWhitespace)).append('—')
        }else{
          // Punctuation following a previous citation belongs to it.
          val before=span.trimEnd().trimEnd{it in ".。!?！？;；"}
          val split=cut(before)
          out.append(span.take(split).trimEnd())
          while(end<line.length && line[end] in ".。!?！？;；，,")end++
          if(out.isEmpty())while(end<line.length && line[end].isWhitespace())end++
        }
      }
      previous=end
    }
    return out.append(line.substring(previous)).toString()
  }

  fun resolve(text:String,urls:List<String>,preview:Boolean,claims:ClaimSources?,editRejected:Boolean=false):String=
    render(text,urls,preview,claims,editRejected){_,_->}
  // Consider only a single terminal group. Leave other sentences, literal
  // examples, legacy markers and invalid IDs to the strict renderer below.
  private fun pruneGroup(line:String,urls:List<String>,claims:ClaimSources):String{
    if(line.length>640 || examples.containsMatchIn(line))return line
    val marks=marker.findAll(line).toList()
    if(marks.size<2 || marks.any{!it.value.startsWith("[[S") || it.groupValues[1].startsWith('0')} ||
        marks.zipWithNext().any{(a,b)->!line.substring(a.range.last+1,b.range.first).isBlank()})return line
    val suffix=line.substring(marks.last().range.last+1)
    if(suffix.trim() !in setOf("",".","。"))return line
    val prefix=line.take(marks.first().range.first)
    val links=marks.map{urls.getOrNull(it.groupValues[1].toInt()-1)?:return line}
    val keep=claims.supportedGroup(prefix,links)?:return line
    return prefix+marks.filterIndexed{i,_->links[i] in keep}.joinToString(""){it.value}+suffix
  }

  private fun render(text:String,urls:List<String>,preview:Boolean,claims:ClaimSources?,editRejected:Boolean,
                     warning:String="（引用未核实）",frame:Frame=Frame.PREVIEW,
                     grouped:Boolean=false,credited:(String,Boolean)->Unit):String{
    if("[[" !in text)return text
    var block=""
    var count=0
    val body=text.split('\n').joinToString("\n"){raw->
      val boundary=fence.find(raw)?.groupValues?.get(1)
      if(boundary!=null || block.isNotEmpty()){
        if(block.isEmpty())block=boundary.orEmpty()
        else if(boundary!=null && boundary.first()==block.first() && boundary.length>=block.length &&
          raw.trim()==boundary)block=""
        raw
      }else if("[[" !in raw || raw.startsWith("    ") || raw.startsWith('\t'))raw
      else {
        val line=if(grouped && claims!=null)pruneGroup(raw,urls,claims) else raw
        val skip=examples.findAll(line).map{it.range}.iterator()
        var next=if(skip.hasNext())skip.next() else null
        var rejectedEnd=-1
        var claimStart=0
        var citedEnd=0
        val edits=if(editRejected)mutableListOf<Mark>() else null
        val rendered=marker.replace(line){match->
          while(next!=null && next!!.last<match.range.first)next=if(skip.hasNext())skip.next() else null
          val number=match.groupValues[1]
          if(next?.contains(match.range.first)==true)return@replace match.value
          val replacement=when{
            preview->""
            number.startsWith('0') || count++>=64->claims?.invalid().orEmpty()
            else->urls.getOrNull(number.toInt()-1)?.let{url->
              if(claims==null){
                if(ClaimSources.requiresMaterial(line.take(match.range.first)))"" else "<$url>"
              }else{
                // Still validate each reference. Adjacent rejected markers
                // for one assertion need only one visible warning.
                // A sentence can end before its citation. Keep adjacent
                // references bound to that same claim until new prose starts.
                if(citedEnd>claimStart && marker.replace(line.substring(citedEnd,match.range.first),"")
                    .any(Char::isLetterOrDigit))claimStart=citedEnd
                val prefix=line.substring(claimStart,match.range.first).replace("[[A","[[S")
                val result=claims.citation(prefix,prefix.length,url)
                if(result.startsWith('<')){
                  if(prefix.trimEnd().lastOrNull()?.let{it in ".!?！？"}==true)citedEnd=match.range.last+1
                  credited(url,match.value.startsWith("[[A") &&
                    marker.replace(line.take(match.range.first),"").any(Char::isLetterOrDigit))
                  result
                }else {
                  val repeated=rejectedEnd>=0 && line.substring(rejectedEnd,match.range.first).isBlank()
                  rejectedEnd=match.range.last+1
                  if(repeated)"" else result
                }
              }
            }?:claims?.invalid().orEmpty()
          }
          edits?.add(Mark(match.range.first,match.range.last+1,replacement))
          replacement
        }
        if(edits!=null && edits.any{!it.replacement.startsWith('<')})edited(line,edits,warning,frame) else rendered
      }
    }
    return if(preview)body.replace(incomplete,"") else body
  }

  fun annotate(text:String,claims:ClaimSources):String{
    var block=""
    return text.split('\n').joinToString("\n"){line->
      val boundary=fence.find(line)?.groupValues?.get(1)
      if(boundary!=null || block.isNotEmpty()){
        if(block.isEmpty())block=boundary.orEmpty()
        else if(boundary!=null && boundary.first()==block.first() && boundary.length>=block.length &&
          line.trim()==boundary)block=""
        line
      }else if(line.startsWith("    ") || line.startsWith('\t') || examples.containsMatchIn(line))line
      else claims.annotate(line)
    }
  }

  // Call only on the turn receiving native receipts. A pending web task can
  // add evidence after the virtual display has finished or been released.
  fun attach(turn:JSONObject) {
    if(turn.optBoolean("privateResult") || turn.has("error")){
      turn.remove("citations")
      return
    }
    val sources=recorded(turn.optJSONArray("activity")?:return)?:return
    val answer=turn.optString("webResult")+"\n"+turn.optString("text")
    val ordered=sources.values.sortedBy{row->
      answer.indexOf(row.getString("url")).takeIf{it>=0}?:Int.MAX_VALUE
    }.take(12)
    turn.put("citations",JSONArray(ordered))
  }

  private fun recorded(activity:JSONArray):Map<String,JSONObject>? {
    val sources=linkedMapOf<String,JSONObject>()
    var recorded=false
    for(i in maxOf(0,activity.length()-40) until activity.length()){
      val event=activity.optJSONObject(i)?:continue
      if(event.optString("kind")!="search" || event.optString("state") !in setOf("done","failed","partial"))continue
      val links=event.optJSONArray("links")?:continue
      for(j in 0 until minOf(links.length(),4)){
        val item=links.optJSONObject(j)?:continue
        val level=item.optString("kind")
        if(level !in levels)continue // Pre-citation history retains its legacy rendering.
        recorded=true
        val url=destination(event.optString("target"),item.optString("url"))?:continue
        val old=sources[url]
        val label=title(item.optString("label"))
        if(old==null)sources[url]=JSONObject().put("url",url).put("title",label).put("kind",level)
        else{
          if(old.optString("title").isBlank() && label.isNotBlank())old.put("title",label)
          if(levels.indexOf(level)>levels.indexOf(old.optString("kind")))old.put("kind",level)
        }
        if(level=="body" && item.optBoolean("truncated"))sources[url]?.put("truncated",true)
      }
    }
    return sources.takeIf{recorded}
  }

  // A partial answer can identify a topic without proving any of its claims.
  // Match a short name in the visible reply AND a cited native result. Never
  // return a query, URL, snippet, uncited title or the model's surrounding prose.
  // Prefer a whole shared phrase over the first fragment of a heading.
  // Use complete words, never shortening an ambiguous substring to force a match.
  private val word=Regex("""[\p{L}\p{M}\p{N}]+(?:[.’'+-][\p{L}\p{M}\p{N}]+)*""")
  fun namesInQuestion(prompt:String,answer:String):List<String>{
    val question=prompt.take(128)
    // The answer can delimit a name that is joined to neighbouring text
    // in the question. Both directions still require exact visible spans.
    val both=sharedNames(question,answer.take(3000))+sharedNames(answer.take(128),question)
    return completeNames(both.mapNotNull{DeviceSubject.literal(question,it)}).take(6)
  }

  // A public answer can be incomplete because some other field is
  // missing. Keep the displayed wording separately from the evidence used
  // to support facts. Never lift query strings or snippets from the trace.
  fun discovery(turn:JSONObject,conversation:Boolean=false):String {
    val text=turn.opt("text") as? String?:return ""
    if(turn.optBoolean("privateResult") || turn.has("error") || turn.has("skill") ||
       turn.has("procedure") || turn.has("webResult"))return ""
    // Preserve the order of the displayed rows, including the end of a
    // long answer. The conversation window accounts for their size.
    return text.lineSequence().mapNotNull{raw->
      val visible=inline.replace(raw," ")
      val line=visible.trim()
      if(conversation && line.isEmpty())return@mapNotNull ""
      if(line.length !in 1..8000 || hidden.containsMatchIn(line))return@mapNotNull null
      val filtered=ResearchReview.publicExtract(line,line.length)
      if(!conversation)return@mapNotNull RecentDialogue.safeQuestion(filtered)
      // Preserve presentation and uncited explanations for the same
      // speaker, with no links, private values or permission to act.
      val safe=RecentDialogue.readText(filtered)?.takeUnless{it.redacted}?.value?:return@mapNotNull null
      if(safe==PublicWeb.compact(line,line.length))visible.trimEnd() else safe
    }.joinToString("\n").trimEnd()
  }

  // Independent public titles can corroborate a spelling even if the
  // answer did not cite a particular fact. This is a lookup candidate only.
  fun commonNames(turn:JSONObject,visible:String):List<String>{
    if(visible.isBlank())return emptyList()
    val links=recorded(turn.optJSONArray("activity")?:return emptyList())?:return emptyList()
    val found=linkedMapOf<String,MutableSet<String>>()
    for((url,link) in links.entries.take(12)){
      if(link.optString("kind")=="unknown")continue
      val site=PublicDocument.url(url)?.host?.removePrefix("www.")?:continue
      for(match in sharedNames(link.optString("title"),visible)){
        val name=DeviceSubject.literal(visible,match)?:continue
        found.getOrPut(name){mutableSetOf()}.add(site)
      }
    }
    return found.filterValues{it.size>=2}.keys.take(6)
  }

  // Only the labels shown by this reply's native source drawer. Never
  // reconstruct a name from a domain, a snippet or a search query.
  fun citedTitles(turn:JSONObject):List<String>{
    val activity=turn.optJSONArray("activity")?:return emptyList()
    val references=inline.findAll(turn.optString("text")).map{it.value.removeSurrounding("<",">")}.toSet()
    return recorded(activity).orEmpty().values.mapNotNull{link->
      if(link.optString("kind")!="body" || link.optString("url") !in references)return@mapNotNull null
      RecentDialogue.safeQuestion(link.optString("title"))
    }.distinct().take(6)
  }

  private fun sharedNames(title:String,prose:String):List<String> {
    val words=word.findAll(title).map{it.range}.toList()
    val matches=mutableListOf<String>()
    for(i in words.indices){
      for(j in words.lastIndex downTo i){
        val phrase=title.substring(words[i].first,words[j].last+1)
        if(phrase.length !in 2..64 || !prose.contains(phrase,true))continue
        if(i==j && words.size>1 && phrase.length<4)continue
        if(DeviceSubject.publicName(phrase) && prose.lineSequence().any{
            it.contains(phrase,true) && DeviceSubject.literal(it,phrase)!=null}){
          matches+=phrase
          break
        }
      }
    }
    return completeNames(matches)
  }

  // A contained word is part of the longer phrase, not another candidate.
  private fun completeNames(matches:List<String>)=
    matches.distinctBy{it.lowercase()}.filter{candidate->
      matches.none{it.length>candidate.length && it.contains(candidate,true)}
    }

  // Reuse what was shown to the user, never the fetched page or tool output.
  // A quoted row is not an independently checked fact or an action parameter.
  private val inline=Regex("""<https://[^<>\s]+>""")
  fun visibleRows(turn:JSONObject):List<String>{
    val links=recorded(turn.optJSONArray("activity")?:return emptyList())?:return emptyList()
    val body=links.filterValues{it.optString("kind")=="body"}.keys
    if(body.isEmpty())return emptyList()
    val lines=turn.optString("text").lineSequence().take(160).toList()
    fun table(line:String)=line.length<=640 && line.trim().let{it.startsWith('|') && it.endsWith('|') && it.count{ch->ch=='|'}>=3}
    // Retain a contiguous displayed table as a quotation. A link in a
    // neighbour does not verify this cell or turn it into tool evidence.
    val quoted=BooleanArray(lines.size)
    for((i,line) in lines.withIndex()){
      if(line.length>640 || inline.findAll(line).none{it.value.removeSurrounding("<",">") in body})continue
      val seen=quoted[i]
      quoted[i]=true
      if(!seen && table(line))for(direction in listOf(-1,1)){
        var j=i+direction
        while(j in lines.indices && table(lines[j])){
          quoted[j]=true
          j+=direction
        }
      }
    }
    return lines.mapIndexedNotNull{i,line->
      if(!quoted[i])return@mapIndexedNotNull null
      val text=inline.replace(line," ").trim().trim('|').trim()
      if(text.isEmpty() || text.length>320 || hidden.containsMatchIn(text))return@mapIndexedNotNull null
      // Redact addresses inside the citation column first. Rejecting the
      // entire row would also drop the visible subject and every value.
      RecentDialogue.safeQuestion(ResearchReview.publicExtract(text,text.length))?.takeIf{it.any(Char::isLetterOrDigit)}
    }.distinct().take(12)
  }
  data class Lead(val name:String,val fromBody:Boolean)
  fun publicNames(turn:JSONObject):List<Lead> {
    val answer=turn.opt("text") as? String?:return emptyList()
    val links=recorded(turn.optJSONArray("activity")?:return emptyList())?:return emptyList()
    val prose=inline.replace(answer," ").replace(Regex("""https?://[^\s<>]+""")," ")
    val nearby=mutableListOf<Lead>()
    val mentions=mutableListOf<Lead>()
    val grouped=mutableListOf<List<Lead>>()
    // Titles often contain several names. The user sees the introductory
    // sentence once, followed by a table with links in other rows. Preserve
    // a common name only when independent titles corroborate that sentence
    // and at least one cited page was read. Never pick a winner by rank.
    val opening=prose.lineSequence().firstOrNull{it.isNotBlank()}?.take(320).orEmpty()
    val support=mutableMapOf<String,MutableSet<String>>()
    val attributed=mutableSetOf<String>()
    for(link in links.values){
      val url=link.getString("url")
      if(link.optString("kind") !in setOf("snippet","body"))continue
      val labels=sharedNames(link.optString("title"),prose)
      val cited="<$url>" in answer
      val site=PublicDocument.url(url)?.host?.removePrefix("www.")?:continue
      for(phrase in labels){
        val name=DeviceSubject.literal(opening,phrase)?:continue
        support.getOrPut(name){mutableSetOf()}.add(site)
        if(cited && link.optString("kind")=="body")attributed.add(name)
      }
      if(!cited)continue
      // A heading may name both a work and its creator. All the literal
      // matches in one cited sentence can be offered to the owner, without
      // choosing one or merging unrelated links on different rows.
      if(labels.size>1 && link.optString("kind")=="body"){
        for(line in answer.lineSequence().filter{"<$url>" in it}){
          val matches=labels.mapNotNull{DeviceSubject.literal(line,it)}.distinctBy{it.lowercase()}
          if(matches.size in 2..6)grouped+=matches.map{Lead(it,true)}
        }
      }
      val label=labels.singleOrNull()?:continue
      // A title from a snippet can clarify conversation, but only a
      // matching inline reference to a read page can ground a new lookup.
      val visible=answer.lineSequence().filter{"<$url>" in it}.firstNotNullOfOrNull{DeviceSubject.literal(it,label)}
      if(visible!=null)nearby+=Lead(visible,link.optString("kind")=="body")
      else if(label in prose)mentions+=Lead(label,false)
    }
    // A coincidental heading elsewhere in a long answer must not compete
    // with an inline attribution. Equally grounded alternatives stay ambiguous.
    val common=attributed.filter{support.getValue(it).size>=2}
    // Several names can share the same cited introduction (e.g. publisher
    // and publication). Offer them together, never make the first a default.
    if(common.size in 1..4 && nearby.none{it.fromBody && it.name !in common})
      return common.map{Lead(it,true)}
    if(nearby.none{it.fromBody})grouped.singleOrNull()?.let{return it}
    val names=nearby.ifEmpty{mentions}
    if(names.distinctBy{it.name.lowercase()}.size!=1)return emptyList()
    return listOf(names.firstOrNull{it.fromBody}?:names.first())
  }

  fun shortcuts(turn:JSONObject):Map<String,String> {
    if(turn.optBoolean("privateResult") || turn.has("error"))return emptyMap()
    val rows=turn.optJSONArray("citations")?:return emptyMap()
    val result=linkedMapOf<String,String>()
    for(i in 0 until minOf(rows.length(),12)){
      val row=rows.optJSONObject(i)?:continue
      val raw=row.optString("url")
      val url=destination("网页",raw)?:raw.takeIf{news.matches(it) || wiki.matches(it)}?:continue
      val name=url.toHttpUrlOrNull()?.host?:continue
      result[url]="[${i+1}] $name"
    }
    return result
  }
}
