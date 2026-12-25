package app.kivio.agent

/**
 * Per-invocation only. Never persists audio, transcripts, app names or replies.
 * Scheduling and audio ownership are separate from agent/tool decisions.
 */
internal class LiveTurn(now:Long) {
  private var activity=now
  private var nextListen=now
  private var silence=0
  private var lastProgress=Long.MIN_VALUE
  private var stage=""
  private var output=""
  private var audibleUntil=0L
  private var playing=false
  var paused=false
    private set
  // Quiet rooms stop recording. An explicit pause also mutes replies.
  var muted=false
    private set

  fun touch(now:Long){
    activity=now
    silence=0
    paused=false
    muted=false
    nextListen=now
  }
  fun pause(){paused=true;muted=true}
  fun silence(now:Long){
    if(++silence>=3 || now-activity>=IDLE)paused=true
    nextListen=now+if(silence==1)530L else 1400L
  }
  fun canListen(now:Long,overlap:Boolean):Boolean {
    if(!playing && now-activity>=IDLE)paused=true
    return !paused && now>=nextListen && (overlap || !playing && now>=audibleUntil)
  }
  fun speak(line:String,now:Long){
    output=normalize(line)
    playing=true
    audibleUntil=now+35_000
  }
  fun finished(now:Long){
    playing=false
    audibleUntil=now+420
    activity=now
    nextListen=maxOf(nextListen,now+120)
  }
  fun interrupted(now:Long){
    playing=false
    audibleUntil=now
    touch(now)
  }
  // An ASR hypothesis that repeats the speaker must not submit a second turn.
  // This is an audio echo check. It never classifies intent or selects a tool.
  fun echo(text:String,now:Long):Boolean{
    if(output.isEmpty() || !playing && now>audibleUntil+1200)return false
    val heard=normalize(text)
    if(heard.isEmpty())return true
    if(heard in output)return true
    // A correction may quote our entire short answer and then add new words.
    if(output in heard || heard.length>output.length+2)return false
    val n=minOf(heard.length,output.length)
    if(n<4)return false
    val short=if(heard.length<=output.length)heard else output
    val long=if(short===heard)output else heard
    var hits=0
    for(i in 0 until n-1)if(short.substring(i,i+2) in long)hits++
    return hits*100>=(n-1)*68
  }
  fun report(id:String,now:Long):Boolean{
    if(id.isBlank() || id==stage || playing || paused)return false
    if(lastProgress!=Long.MIN_VALUE && now-lastProgress<12_000)return false
    lastProgress=now
    stage=id
    return true
  }
  companion object {
    private const val IDLE=45_000L
    private fun normalize(line:String)=line.take(520).filter{it.isLetterOrDigit()}.lowercase()
    // Read the result of a verified calculator action without repeating
    // receipt captions, and pronounce operators rather than relying on TTS.
    private val equation=Regex("""(-?[0-9.]+)([×÷+\-])(-?[0-9.]+) = (-?[0-9.]+)""")
    fun result(reply:OverlayReply):String{
      val text=prose(reply.raw)
      val verified=reply.complete==true && reply.receipts.any{it.kind=="calculate" && it.state=="done"}
      val head=if(!verified)text else text.lines().joinToString("。"){row->
        val main=row.substringBefore(" · 已在 ")
        if(equation.matches(main) && row.endsWith(" 核对"))main else row
      }
      val answer=shorten(head+"\n"+prose(reply.after),248)
      if(answer.isNotBlank())return answer
      // For a chart-only answer, speak the same point and units shown by
      // the card. Do not send the underlying JSON or tool records to speech.
      val card=reply.visual?:return ""
      if(!card.numeric)return shorten(card.title,248)
      val index=reply.selected.index.takeIf{it in card.items.indices}?:card.focus
      return shorten(card.title+" "+card.items[index].label+" "+card.label(index),248)
    }
    fun spoken(text:String,english:Boolean):String=equation.replace(text){m->
      val (a,op,b,answer)=m.destructured
      val sign=when(op){
        "×"->if(english)"times" else "乘以"
        "÷"->if(english)"divided by" else "除以"
        "+"->if(english)"plus" else "加"
        else->if(english)"minus" else "减"
      }
      listOf(a,sign,b,if(english)"equals" else "等于",answer).joinToString(" ")
    }
    // Exclude entire code/table blocks before the length limit. A long failed
    // card, including one fenced with tildes, must not displace its conclusion.
    private fun prose(raw:String)=ReplyBlocks.split(raw).filterIsInstance<ReplyBlocks.Text>().joinToString("\n"){it.body}
    fun excerpt(raw:String,limit:Int=248)=shorten(prose(raw),limit)
    private fun shorten(raw:String,limit:Int):String{
      val clean=raw.take(1800)
        .replace(Regex("(?s)\u0060\u0060\u0060.*?(?:\u0060\u0060\u0060|$)")," ")
        .replace(Regex("!?\\[([^\\]]{0,180})]\\([^)]*\\)"),"$1")
        .replace(Regex("https?://\\S+")," ")
        .replace(Regex("(?m)^\\s*\\|.*$")," ")
        .replace(Regex("[*_#>\u0060~]+"),"")
        .replace(Regex("\\s+")," ").trim()
      if(clean.length<=limit)return clean
      val end=clean.take(limit).indexOfLast{it in "。！？.!?…"}
      return clean.take(if(end>=limit/3)end+1 else limit).trimEnd{it.isWhitespace() || it.isHighSurrogate()}
    }
  }
}
