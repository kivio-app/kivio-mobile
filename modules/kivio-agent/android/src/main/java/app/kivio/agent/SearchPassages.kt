package app.kivio.agent

/** One verbatim window of an index excerpt. Offsets always refer to the
 * original text, even when case folding changes the length of a word. */
internal object SearchPassages {
  // The transport budget applies to the entire response, not to each line.
  private const val SOURCE_LIMIT=512_000

  private fun bounded(text:String):String{
    if(text.length<=SOURCE_LIMIT)return text
    return text.take(if(text[SOURCE_LIMIT-1].isHighSurrogate())SOURCE_LIMIT-1 else SOURCE_LIMIT)
  }

  private fun source(hit:PublicHit,preview:String):String{
    val parts=hit.indexExcerpts
    if(parts.isEmpty())return bounded(preview)
    if(parts.size==1)return bounded(parts.first())
    // Avoid building an unbounded concatenation before applying the cap.
    val result=StringBuilder()
    for(part in parts){
      if(result.isNotEmpty())result.append(' ')
      result.append(part,0,minOf(part.length,SOURCE_LIMIT-result.length))
      if(result.length==SOURCE_LIMIT)break
    }
    if(result.lastOrNull()?.isHighSurrogate()==true)result.setLength(result.length-1)
    return result.toString()
  }

  private fun stamp(raw:String,preview:String,limit:Int,reserve:Int)=
    if(limit>=13+reserve && raw!=preview && preview.length>=13 && preview.substring(10,13)==" · " &&
      preview.startsWith(raw.take(24).replace('\n',' '),13))preview.take(13) else ""

  private fun receipt(hit:PublicHit,preview:String,text:String)=
    hit.copy(snippet=hit.snippet.removeSuffix(preview)+text,indexExcerpts=emptyList())

  // Keep a receipt's identity and evidence class. A model can only cite
  // the window it saw, never the rest of this index response.
  fun focus(hit:PublicHit,query:String,objective:String,limit:Int=900):PublicHit{
    if(hit.body.isNotBlank())return hit
    val preview=hit.evidenceSnippet
    if(hit.indexExcerpts.isEmpty() && preview.length<=minOf(limit,SOURCE_LIMIT))return hit
    val raw=source(hit,preview)
    val stamp=stamp(raw,preview,limit,1)
    return receipt(hit,preview,stamp+select(raw,query,objective,limit-stamp.length))
  }

  /** Search only the cached index text. No approximate match or fallback
   * to an unrelated opening when the requested literal is absent. */
  fun find(hit:PublicHit,term:String,limit:Int=900):PublicHit?{
    if(hit.body.isNotBlank() || limit<=0 || term.length>SOURCE_LIMIT)return null
    val needle=term.trim().replace('\n',' ')
    if(needle.isEmpty() || needle.length>limit || needle.first().isLowSurrogate() ||
        needle.last().isHighSurrogate())return null
    val preview=hit.evidenceSnippet
    val raw=source(hit,preview)
    val start=literal(raw,needle)
    if(start<0)return null
    val stamp=stamp(raw,preview,limit,needle.length)
    val text=window(raw,limit-stamp.length,start,start+needle.length)
    return receipt(hit,preview,stamp+text)
  }

  // KMP keeps a long, nearly matching run linear. Do not lowercase the
  // source as this can shift UTF-16 offsets relative to the quoted text.
  private fun literal(text:String,needle:String):Int{
    if(needle.length>text.length)return -1
    val prefix=IntArray(needle.length)
    var matched=0
    fun accept(c:Char){
      while(matched>0 && !needle[matched].equals(c,true))matched=prefix[matched-1]
      if(needle[matched].equals(c,true))matched++
    }
    for(i in 1 until needle.length){
      accept(needle[i])
      prefix[i]=matched
    }
    matched=0
    for(i in text.indices){
      // The same paragraph boundary is a space in the display preview.
      accept(if(text[i]=='\n')' ' else text[i])
      if(matched==needle.length)return i+1-matched
    }
    return -1
  }

  private val words=java.util.regex.Pattern.compile("""[\p{Lo}\p{M}]++|[\p{Lu}\p{Ll}\p{Lt}\p{N}]++(?:[._-][\p{Lu}\p{Ll}\p{Lt}\p{N}]++)*+""")

  // Keep identifiers and versions intact. For runs of uncased letters,
  // overlapping pairs allow matches even when words have no spaces.
  private inline fun terms(text:String,visit:(String,Int,Int)->Unit){
    val match=words.matcher(text)
    while(match.find()){
      var start=match.start()
      val end=match.end()
      if(Character.getType(text.codePointAt(start))==Character.OTHER_LETTER.toInt()){
        var next=text.offsetByCodePoints(start,1)
        while(next<end){
          val stop=text.offsetByCodePoints(next,1)
          visit(text.substring(start,stop),start,stop)
          start=next
          next=stop
        }
      }else if(end-start in 2..128)visit(match.group().lowercase(),start,end)
    }
  }

  private class Term(val weight:Int){
    var count=0
    // Reward distinct terms. Repeating a heading cannot dominate a page.
    fun points()=when(count){1->4*weight;2,3->weight;else->0}
  }
  private class Hit(val start:Int,val term:Term)

  fun select(text:String,query:String,objective:String,limit:Int=900):String{
    if(limit<=0)return ""
    val raw=bounded(text)
    if(raw.length<=limit)return raw
    val wanted=HashMap<String,Term>()
    for(input in listOf(query,objective)){
      terms(input.take(768)){key,_,_->wanted.getOrPut(key){Term(key.length.coerceAtMost(12))}}
    }
    val hits=ArrayDeque<Hit>()
    var first=0
    var last=0
    var best=0
    var score=0
    // Score a narrower span so the surrounding explanation still fits.
    val span=limit-2*(limit/5)
    if(wanted.isNotEmpty())terms(raw){key,start,end->
      val term=wanted[key]?:return@terms
      if(end-start>limit)return@terms
      while(hits.isNotEmpty() && end-hits.first().start>span){
        val old=hits.removeFirst().term
        score-=old.points()
        old.count--
      }
      hits.addLast(Hit(start,term))
      term.count++
      score+=term.points()
      if(score>best){
        first=hits.first().start
        last=end
        best=score
      }
    }
    return window(raw,limit,first,last)
  }

  // A search preview can point into a long article. Match in the
  // downloaded article only. Neither the preview nor a local find string
  // supplies any text for the answer.
  fun locate(text:String,query:String,objective:String,hint:String,find:String?=null):List<String>{
    if(text.isBlank())return emptyList()
    val limit=1600
    if(find!=null){
      if(find.length !in 2..100 || find.none(Char::isLetterOrDigit))return emptyList()
      val start=literal(text,find)
      return if(start<0)emptyList() else listOf(window(text,limit,start,start+find.length))
    }
    val wanted=HashMap<String,Int>()
    fun add(key:String,weight:Int){
      wanted[key]=maxOf(wanted[key]?:0,weight)
    }
    fun tokens(input:String,accept:(String,Int)->Unit){
      terms(input){key,start,end->
        accept(key,start)
        if(end-start<3)return@terms
        var from=start
        for(i in start until end){
          val split=input[i] in "._-"
          if(split || i>start && input[i].isUpperCase() && input[i-1].isLowerCase()){
            if(i-from>=2)accept(input.substring(from,i).lowercase(),from)
            from=if(split)i+1 else i
          }
        }
        if(from!=start && end-from>=2)accept(input.substring(from,end).lowercase(),from)
      }
    }
    for((input,scale) in listOf(query to 4,objective to 3,hint to 1)){
      tokens(input.take(900)){key,_->add(key,scale*key.length.coerceAtMost(12))}
    }
    // Cap the benefit of repeated terms and discount words spread
    // throughout the document. Compare compact spans, not whole pages.
    val freq=HashMap<String,Int>()
    val found=ArrayList<Pair<Int,String>>()
    tokens(text){key,start->
      if(key in wanted){
        freq[key]=(freq[key]?:0)+1
        found+=start to key
      }
    }
    if(found.isEmpty())return emptyList()
    val scores=freq.mapValues{(term,n)->wanted.getValue(term)*kotlin.math.ln(1.0+text.length.toDouble()/n)}
    val count=HashMap<String,Int>()
    var left=0
    var score=0.0
    data class Span(val start:Int,val end:Int,val score:Double)
    val choices=mutableMapOf<Int,Span>()
    fun update(word:String,delta:Int){
      val n=count[word]?:0
      fun boost(k:Int)=when(k){0->0.0;1->1.0;2->1.4;else->1.6}
      count[word]=n+delta
      score+=(boost(n+delta)-boost(n))*scores.getValue(word)
    }
    for((start,word) in found){
      val end=minOf(text.length,start+word.length)
      while(left<found.size && end-found[left].first>limit/2)update(found[left++].second,-1)
      update(word,1)
      val startAt=found[left].first
      val bucket=start/limit
      if(score>(choices[bucket]?.score?:0.0)+1e-6)choices[bucket]=Span(startAt,end,score)
    }
    val selected=mutableListOf<String>()
    val centers=mutableListOf<Int>()
    for(candidate in choices.values.sortedByDescending{it.score}){
      val center=(candidate.start+candidate.end)/2
      if(centers.any{kotlin.math.abs(it-center)<limit})continue
      val span=window(text,limit,candidate.start,candidate.end)
      if(span !in selected){
        selected+=span
        centers+=center
      }
      if(selected.size==2)break
    }
    return selected
  }

  private fun boundary(text:String,i:Int)=i==0 || when(text[i-1]){
    '。','！','？','\n'->true
    '.','!','?'->i==text.length || text[i].isWhitespace()
    else->false
  }

  private fun window(text:String,limit:Int,first:Int,last:Int):String{
    if(text.length<=limit)return text
    val nominal=((first+last-limit)/2).coerceIn(0,text.length-limit)
    val tail=text.length-limit
    // Finish a nearly complete ending only if the matching sentence and
    // the sentence introducing it both still fit after the shift.
    val finish=tail-nominal in 1..minOf(12,limit/10) &&
      (first downTo tail).asSequence().filter{boundary(text,it)}.take(2).count()==2
    val center=if(finish)tail else nominal
    // At the end of a document prefer a shorter window over cutting
    // off the sentence immediately following the final matched term.
    val floor=if(center==tail)center else maxOf(0,last-limit,center-limit/5)
    val ceiling=minOf(first,center+limit/5)
    val start=(floor..ceiling).asSequence().filter{boundary(text,it)}.minByOrNull{kotlin.math.abs(it-center)}
      ?:(center..minOf(ceiling,center+32)).firstOrNull{text[it].isWhitespace()}
      ?:if(text[center].isLowSurrogate())center+1 else center
    val cap=minOf(start+limit,text.length)
    val low=maxOf(last,cap-limit/4)
    val end=if(cap==text.length)cap else (cap downTo low).firstOrNull{boundary(text,it)}
      ?:(cap downTo maxOf(low,cap-32)).firstOrNull{text[it].isWhitespace()}
      ?:if(text[cap-1].isHighSurrogate())cap-1 else cap
    return text.substring(start,end).trim()
  }
}
