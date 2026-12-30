package app.kivio.agent

import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject

/** Opt-in diagnostics only. IDs are process counters, unrelated to chats or
 * provider call IDs. No arguments, exception text or targets reach the log. */
internal class CallTiming(private val emit:(String)->Unit,private val now:()->Long={System.nanoTime()/1_000_000L}) {
  enum class Kind { CHAT, PLAN, RESEARCH, WEB, CONTROL, LEARNING, BRIEF,
    SEARCH_WEB, READ_SOURCE, INVALID, FIND_APPS, READ_SKILL, READ_MEMORY, SEARCH_CONTEXT,
    DISCOVER, OPEN_PAGES, OPEN_COPY, RELEASES, TAP, SCROLL, TYPE, BACK }
  enum class Result { RETURNED, REJECTED, UNCONFIRMED, REUSED, CANCELLED, FAILED }
  private val run=next.incrementAndGet()
  private val sequence=AtomicLong()
  private val sdk=AtomicLong()
  private val grouped=AtomicLong()
  private val rejected=AtomicLong()

  inner class Call(kind:Kind) {
    private val label="CALL run=$run id=${sequence.incrementAndGet()} kind=${kind.name}"
    private val started=now()
    private var complete=false
    init{emit("$label state=START")}
    @Synchronized fun issued(){
      if(!complete)emit("$label state=ISSUED queueMs=${(now()-started).coerceAtLeast(0)}")
    }
    @Synchronized fun finish(state:Result,issue:String?=null){
      if(complete)return
      complete=true
      when(state){
        Result.REUSED->grouped.incrementAndGet()
        Result.REJECTED->rejected.incrementAndGet()
        else->Unit
      }
      val reason=if(issue==null)"" else " reason="+(issue.takeIf{it in reasons}?:"OTHER")
      emit("$label state=${state.name} ms=${(now()-started).coerceAtLeast(0)}$reason")
    }
  }

  // One entry into the native SDK. Provider-internal HTTP attempts and
  // account checks are not deduced from the duration of a planning stage.
  fun native(kind:Kind,send:()->String):String{
    sdk.incrementAndGet()
    return track(kind,{wire->
      val response=runCatching{JSONObject(wire)}.getOrNull()
      when{
        response==null->Result.UNCONFIRMED to null
        !response.isNull("error") || !response.isNull("errorKind")->
          Result.FAILED to AgentTiming.researchFailure(response.optString("errorKind")).name
        else->Result.RETURNED to null
      }
    },send)
  }

  fun <T> track(kind:Kind,outcome:(T)->Pair<Result,String?>,work:()->T):T{
    val call=Call(kind)
    val value=try{work()}catch(e:Throwable){
      call.finish(if(e is CancellationException)Result.CANCELLED else Result.FAILED)
      throw e
    }
    val (state,why)=outcome(value)
    call.finish(state,why)
    return value
  }

  // Time the actual lookup separately from a proposed call. A lookup can
  // serve several requests or run before the first tool proposal.
  fun pages(pages:List<PublicPage>):Pair<Result,String?>{
    val issue=pages.firstNotNullOfOrNull{PublicLookup.Failure.from(it)?:it.readIssues.values.firstOrNull()}
    val result=when{
      pages.any{it.requestBlocked}->Result.REJECTED
      pages.any{it.hits.isNotEmpty()}->Result.RETURNED
      issue!=null->Result.FAILED
      else->Result.UNCONFIRMED
    }
    return result to issue?.name
  }

  fun summary()=if(sequence.get()==0L)"" else " run=$run sdkCalls=$sdk reused=$grouped rejected=$rejected"

  private companion object {
    val next=AtomicLong()
    val reasons by lazy {
      (PublicLookup.Failure.entries.map{it.name}+WebTools.Rejection.entries.map{it.name}+
        AgentTiming.entries.filter{it.name.startsWith("SEARCH_CALL_")}.map{it.name}+
        PublicWeb.PrivacyIssue.entries.map{"PRIVATE_"+it.name}+
        listOf("NO_CHANGE","STALE_CONTENT","BLOCKED")).toSet()
    }
  }
}
