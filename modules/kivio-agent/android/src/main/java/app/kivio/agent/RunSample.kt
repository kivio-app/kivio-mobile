package app.kivio.agent

/** Opt-in, process-local measurements. Never keep a turn, identifier, text or target here.
 * -1 means the milestone was not observed, including when polling skipped the first delta. */
internal class RunSample(emit:(String)->Unit={},private val now:()->Long={System.nanoTime()/1_000_000L}) {
  val calls=CallTiming(emit,now)
  enum class End { ANSWER, PARTIAL, HANDOFF, QUESTION, ERROR, CANCELLED, REVISED, RELEASED, PENDING }
  private val start=now()
  private var firstText=-1L
  private var firstAction=-1L
  private var firstEvidence=-1L
  private var choices=0
  private var plans=0
  private var answers=0
  private var retries=0
  private var waiting=0L
  private var pausedAt=-1L
  private var paused=0L
  private var closed=false
  // The opening call precedes research. Preserve one local measurement
  // across planning, dispatch and delivery without storing its arguments.
  private var opening:CallTiming.Call?=null
  @Synchronized fun proposedSearch(){
    if(closed)return
    finishSearch(CallTiming.Result.UNCONFIRMED)
    opening=calls.Call(CallTiming.Kind.SEARCH_WEB)
  }
  @Synchronized fun dispatchSearch(){opening?.issued()}
  @Synchronized fun receivedSearch(pages:List<PublicPage>){
    if(opening==null)return
    val (result,issue)=calls.pages(pages)
    finishSearch(result,issue)
  }
  @Synchronized fun finishSearch(result:CallTiming.Result,issue:String?=null){
    opening?.finish(result,issue)
    opening=null
  }
  // Start at the OS dispatch receipt. Only a matching observation may
  // close this interval, regardless of later OCR and planner events.
  private val pending=mutableMapOf<String,CallTiming.Call>()
  @Synchronized fun dispatched(id:String,type:String,accepted:Boolean,stale:Boolean){
    if(closed || id.isEmpty())return
    val kind=when(type){
      "tap"->CallTiming.Kind.TAP
      "type"->CallTiming.Kind.TYPE
      "scroll"->CallTiming.Kind.SCROLL
      "back"->CallTiming.Kind.BACK
      else->return
    }
    val call=calls.Call(kind)
    if(accepted)pending[id]=call
    else call.finish(CallTiming.Result.REJECTED,if(stale)"STALE_CONTENT" else "BLOCKED")
  }
  @Synchronized fun observed(id:String,changed:Boolean?){
    val call=pending.remove(id)?:return
    if(changed==true)call.finish(CallTiming.Result.RETURNED)
    else call.finish(CallTiming.Result.UNCONFIRMED,if(changed==false)"NO_CHANGE" else null)
  }
  private fun elapsed()=(now()-start).coerceAtLeast(0)
  @Synchronized fun text(){if(firstText<0)firstText=elapsed()}
  @Synchronized fun action(){if(firstAction<0)firstAction=elapsed()}
  @Synchronized fun evidence(){if(firstEvidence<0)firstEvidence=elapsed()}
  @Synchronized fun pause(value:Boolean){
    if(value && pausedAt<0)pausedAt=elapsed()
    if(!value && pausedAt>=0){paused+=elapsed()-pausedAt;pausedAt=-1}
  }
  @Synchronized fun event(stage:AgentTiming,ms:Long=0){
    when(stage){
      AgentTiming.CHOICE->choices++
      AgentTiming.PLAN_CHAT,AgentTiming.PLAN_AUX->plans++
      AgentTiming.ANSWER->answers++
      AgentTiming.RETRY->retries++
      AgentTiming.DISPLAY,AgentTiming.FOREGROUND_IDLE->waiting+=ms.coerceAtLeast(0)
      else->Unit
    }
  }
  @Synchronized fun end(status:End):String? {
    if(closed)return null
    closed=true
    finishSearch(when(status){
      End.CANCELLED,End.REVISED->CallTiming.Result.CANCELLED
      End.ERROR->CallTiming.Result.FAILED
      else->CallTiming.Result.UNCONFIRMED
    })
    pending.values.forEach{it.finish(CallTiming.Result.UNCONFIRMED)}
    pending.clear()
    pause(false)
    return "RUN ${status.name} totalMs=${elapsed()} firstTextMs=$firstText firstActionMs=$firstAction " +
      "firstEvidenceMs=$firstEvidence selector=$choices plan=$plans answer=$answers " +
      "extraDecisions=${(choices+plans-1).coerceAtLeast(0)} retries=$retries waitMs=$waiting pausedMs=$paused"+calls.summary()
  }
}
