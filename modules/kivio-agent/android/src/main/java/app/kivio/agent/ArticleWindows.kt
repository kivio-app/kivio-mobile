package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

// Keep decimal points, versions and URLs intact. The end of a selected
// window is not in itself evidence that a sentence or the page has ended.
private fun sentenceEnd(text:String,i:Int):Boolean=when(text[i]){
  '。','！','？'->true
  '.','!','?'->(i==text.lastIndex || text[i+1].isWhitespace()) &&
    !(text[i]=='.' && i>0 && text[i-1].isDigit())
  else->false
}

/** Prefer a nearby complete sentence, then a word. Never drop the whole
 * opening just because the only full stop is near the beginning. */
private fun headEnd(text:String,limit:Int):Int{
  if(limit>=text.length)return text.length
  val floor=limit-minOf(300,limit/4)
  for(i in limit-1 downTo floor)if(sentenceEnd(text,i))return i+1
  for(i in limit downTo maxOf(floor,limit-40))if(text[i].isWhitespace())return i
  return if(limit>0 && text[limit-1].isHighSurrogate())limit-1 else limit
}

/** Each objective has its own cursor over the downloaded text. Return only
 * windows actually shown to the reviewer, even when it skips to the end. */
internal class ArticleWindows(private val first:PublicHit) {
  companion object {
    // Complete the first sentence cut by the transport window, including
    // for ordinary reads. A requested long read can use more of the packet.
    fun opening(hit:PublicHit,count:Int,expand:Boolean=true):PublicHit{
      if(hit.body.isBlank() || hit.remainingText.isEmpty())return hit
      val first=hit.body.length
      val cap=minOf(12_000,14_000/count.coerceAtLeast(1))
      // One character of lookahead distinguishes a full stop from the
      // middle of a version without concatenating a whole long article.
      val lookahead=if(expand)maxOf(201,cap-first+1) else 201
      val text=hit.body+hit.remainingText.take(lookahead)
      var cut=first
      if(!sentenceEnd(text,first-1)){
        val end=minOf(first+200,text.length)
        for(i in first until end)if(sentenceEnd(text,i)){cut=i+1;break}
        if(cut==first && end==text.length)cut=end
      }
      // Ordinary reads only need the rest of the current sentence. For
      // long reads leave room for another source, history and JSON in 24 KB.
      var end=if(expand)minOf(cap,text.length) else cut
      while(end>cut){
        val chunk=text.take(end).dropLastWhile{it.isHighSurrogate()}
        val bytes=JSONObject.quote(chunk).toByteArray().size
        if(bytes<=cap+2){
          cut=maxOf(cut,headEnd(text,chunk.length))
          break
        }
        end=minOf(end-1,end*cap/bytes)
      }
      return if(cut==first)hit else hit.copy(body=text.take(cut),remainingText=hit.remainingText.drop(cut-first))
    }
  }
  private val heading=Regex("""^\s+\d{1,3}\.\s+\p{Lu}[\p{L}-]{1,48}(?=\s|$)""")
  private fun boundary(text:String,nominal:Int):Int{
    if(nominal>=text.length)return text.length
    if(text[nominal-1].isHighSurrogate())return nominal-1
    // Don't absorb the next block after a long unbroken identifier.
    if(text.substring(nominal-100,nominal).none{it.isWhitespace() || it.code>=0x3000})return nominal
    val end=minOf(text.length,nominal+200)
    for(i in nominal-1 until end){
      if(!sentenceEnd(text,i))continue
      val cut=i+1
      val title=heading.find(text.substring(cut,end))?.value
      return cut+(title?.length?:0)
    }
    return nominal
  }
  private val parts=buildList {
    add(first.body)
    // Anchor every boundary to the original text so extensions never
    // accumulate and inserted context never enters the receipt twice.
    val rest=first.remainingText
    var start=0
    var nominal=2500
    while(start<rest.length){
      val end=boundary(rest,nominal)
      add(rest.substring(start,end))
      start=end
      nominal+=2500
    }
  }
  // Keep the original page numbering and unread cursor intact. These
  // additional windows are continuous, local excerpts, not page reads.
  private var focus:List<String> = emptyList()
  fun locate(query:String,objective:String,find:String?):PublicHit{
    if(first.remainingText.isBlank() || find==null && first.remainingText.length<=1600)return first
    val exact=find?.let{first.body+first.remainingText}?:first.remainingText
    focus=SearchPassages.locate(exact,query,objective,first.evidenceSnippet,find)
      .filterNot{it.isBlank() || it in first.body}
    return if(focus.isEmpty())first else receipt()
  }

  private val viewed=sortedSetOf(1)
  private val saved=linkedSetOf<String>()
  private var current=1
  private val unread get()=(1..parts.size).filter{it !in viewed}
  val hasUnread get()=viewed.size<parts.size
  // Evaluate the exact receipt (including its order and skipped passages)
  // without marking a window as read until the shared budget is reserved.
  fun matching(test:(PublicHit)->Boolean):Int?=unread.firstOrNull{test(receipt(it))}
  fun describe(row:JSONObject){
    row.put("passage",current).put("passages",parts.size)
      .put("totalChars",first.body.length+first.remainingText.length)
      .put("returnedChars",parts[current-1].length)
    if(hasUnread)row.put("canReadMore",true).put("unread",JSONArray(unread))
    if(focus.isNotEmpty())row.put("locatedPassages",focus.size)
    if(saved.isNotEmpty())row.put("kept",JSONArray(saved))
  }
  fun next(request:JSONObject?):Int?{
    // Resolve a heading or phrase inside this download. A miss never
    // promotes a different passage or sends the phrase to a search engine.
    if(request?.has("find")==true){
      val term=(request.opt("find") as? String)?.trim()?:return null
      if(request.has("passage") || term.length !in 2..100 || term.none(Char::isLetterOrDigit))return null
      return unread.firstOrNull{parts[it-1].contains(term,ignoreCase=true)}
    }
    if(request==null || !request.has("passage"))return unread.firstOrNull{it>current}?:unread.firstOrNull()
    return (request.opt("passage") as? Int)?.takeIf{it in unread}
  }
  fun keep(raw:Any?,shown:String=parts[current-1]){
    val quote=(raw as? String)?.trim()?:return
    if(saved.size<6 && quote.length in 4..180 && quote.any(Char::isLetterOrDigit) &&
        !quote.first().isLowSurrogate() && !quote.last().isHighSurrogate() &&
        quote in shown && (focus.any{quote in it} || viewed.any{quote in parts[it-1]}))saved+=quote
  }
  fun show(page:Int):PublicHit{
    require(page in unread)
    viewed.add(page)
    current=page
    val lead=first.body.take(headEnd(first.body,minOf(680,3200-3-parts[page-1].length)))
    return first.copy(body=lead+" … "+parts[page-1],remainingText="")
  }
  fun receipt():PublicHit=receipt(null)
  private fun receipt(extra:Int?):PublicHit{
    if(extra==null && viewed.size==1 && saved.isEmpty() && focus.isEmpty())return first.copy(remainingText="")
    val pages=if(extra==null)viewed else (viewed+extra).sorted()
    val read=pages.map{page->
      val part=parts[page-1]
      if(first.extracted && page==1)part.removePrefix(first.extractPrefix) else part
    }
    val text=buildString{
      var last=0
      for(page in pages){
        if(page!=last+1)append(" … ")
        append(parts[page-1])
        last=page
      }
    }
    val extraText=focus.filterNot{it in text}
    // Keep the real provenance prefix on extracted copies. Feed the same
    // independently bounded spans to the reviewer and final renderer.
    val combined=if(extraText.isEmpty())text else text+" … "+extraText.joinToString(" … ")
    return first.copy(body=combined,remainingText="",passages=ReadPassages(read+extraText,saved.toList(),first.url))
  }
}

/** The final synthesis has a fixed budget across all sources. Use exact
 * selected quotes first, then share the space across the read windows. */
internal data class ReadPassages(val parts:List<String>,val saved:List<String>,private val origin:String=""){
  // A copied hit is not a new grant to cite a passage under another URL.
  fun selected(hit:PublicHit)=if(origin.isEmpty() || origin!=hit.url)emptyList() else
    saved.filter{quote->quote.length in 4..180 && quote in hit.body && parts.any{quote in it}}.distinct()

  // The same words can appear in different sections of a document. Only
  // expand an unambiguous quote inside its own, already reviewed window.
  private fun context(quote:String,extra:Int):String{
    if(extra<=0)return quote
    val part=parts.singleOrNull{quote in it}?:return quote
    val start=part.indexOf(quote)
    if(part.indexOf(quote,start+1)>=0)return quote
    val end=start+quote.length
    val last=minOf(part.length,end+extra)
    val stop=(end-1 until last).firstOrNull{sentenceEnd(part,it)}?.plus(1)
      ?:if(last==part.length)last else return quote
    val floor=maxOf(0,start-(extra-(stop-end)))
    val begin=(start-1 downTo floor).firstOrNull{sentenceEnd(part,it)}?.plus(1)
      ?:if(floor==0)0 else start
    return part.substring(begin,stop).trim()
  }

  private fun excerpt(piece:String,size:Int):String{
    if(piece.length<=size)return piece
    val target=(size-1)*3/4
    // Let the opening finish a sentence at the nominal cut, with at least
    // half the tail allocation still available for the final paragraph.
    val ceiling=target+minOf(200,(size-1-target)/2)
    val head=(maxOf(0,target-1) until ceiling).firstOrNull{sentenceEnd(piece,it)}?.plus(1)
      ?:headEnd(piece,target)
    val tail=size-1-head
    val from=piece.length-tail
    val end=from+minOf(240,tail/3)
    val start=(from until end).firstOrNull{sentenceEnd(piece,it)}?.plus(1)
      ?:(from until minOf(end,from+40)).firstOrNull{piece[it].isWhitespace()}?:from
    return piece.take(head)+"…"+piece.substring(start).dropWhile{it.isWhitespace() || it.isLowSurrogate()}
  }

  fun render(text:String,limit:Int):String{
    if(limit<=0)return ""
    if(text.length<=limit)return text
    val result=StringBuilder()
    fun add(piece:String,size:Int){
      if(size<1)return
      if(result.isNotEmpty())result.append(" … ")
      result.append(excerpt(piece,size))
    }
    // Reserve all the selected facts before spending anything on their
    // context. Leave at least half the space for the read passages.
    var room=limit/2
    val kept=saved.filter{quote->
      if(quote.length+3>room || parts.none{quote in it})false
      else{room-=quote.length+3;true}
    }
    for((i,quote) in kept.withIndex()){
      if(quote in result)continue
      val whole=context(quote,minOf(300,room/(kept.size-i)))
      room-=whole.length-quote.length
      add(whole,whole.length)
    }
    for((index,part) in parts.withIndex()){
      val left=parts.size-index
      val space=(limit-result.length-3*(left-if(result.isEmpty())1 else 0))/left
      add(part,space)
    }
    return result.toString()
  }
}

/** When no separate answer model will read the full document, a document ID
 * alone cannot stand in for an answer. A single selection from already-read
 * passages can supply the missing extract, without a new lookup or tool. */
internal object PassageDelivery {
  private data class Option(val source:Int,val text:String)
  fun complete(page:PublicPage,goal:String,choose:(JSONObject)->String):PublicPage{
    if(!page.verified || !page.selectedByModel || page.publicationSet || page.source!="网页" ||
      page.hits.any{it.release!=null} || goal.isBlank())return page
    if(page.hits.any{!it.passages?.selected(it).isNullOrEmpty()}){
      AgentTiming.SEARCH_QUOTED.mark()
      return page
    }
    val options=mutableListOf<Option>()
    var bytes=21_000
    val menu=JSONArray()
    val limit=12000/page.hits.size.coerceAtLeast(1)
    page.hits.forEachIndexed{index,hit->
      if(hit.body.isBlank() || SourceCitations.link(page.source,hit)==null)return@forEachIndexed
      val windows=hit.passages?.parts?:listOf(hit.body)
      var remaining=limit
      for(part in windows){
        if(part !in hit.body)continue
        var start=0
        while(start<part.length && remaining>=4 && bytes>0){
          val tail=part.substring(start,minOf(start+181,part.length))
          val end=minOf(tail.length,180,remaining)
          val length=(3 until end).firstOrNull{sentenceEnd(tail,it)}?.plus(1)
            ?:headEnd(tail,end).coerceAtLeast(1)
          val text=tail.take(length).dropLastWhile{it.isHighSurrogate()}.trim()
          start+=if(tail[length-1].isHighSurrogate() && length>1)length-1 else length
          remaining-=length
          if(text.length<4 || text.none(Char::isLetterOrDigit))continue
          val item=JSONObject().put("id",options.size+1).put("source",index+1).put("text",text)
          bytes-=item.toString().toByteArray().size+1
          if(bytes<0)break
          options.add(Option(index,text))
          menu.put(item)
        }
      }
    }
    if(options.isEmpty())return page
    AgentTiming.SEARCH_SELECT_PASSAGES.mark()
    val packet=JSONObject().put("goal",goal).put("selectionOnly",true).put("selectPassages",true)
      .put("passages",menu)
    val answer=PlanWire.modelObject(choose(packet))
    fun rejected():PublicPage{
      (if(answer?.length()==0)AgentTiming.PASSAGE_DECLINED else AgentTiming.PASSAGE_INVALID).mark()
      return page
    }
    val refs=answer?.takeIf{it.length()==1}?.optJSONArray("use")
    if(refs==null || refs.length() !in 1..8)return rejected()
    val selected=(0 until refs.length()).map{i->
      val id=refs.opt(i) as? Int?:return rejected()
      options.getOrNull(id-1)?:return rejected()
    }.distinct().groupBy{it.source}
    AgentTiming.PASSAGE_SELECTED.mark()
    return page.copy(hits=page.hits.mapIndexed{i,hit->
      val rows=selected[i]?:return@mapIndexed hit
      val parts=hit.passages?.parts?:listOf(hit.body)
      hit.copy(passages=ReadPassages(parts,rows.map{it.text},hit.url))
    })
  }
}
