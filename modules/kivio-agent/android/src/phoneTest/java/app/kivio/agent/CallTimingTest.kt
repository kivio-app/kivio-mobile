package app.kivio.agent

import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class CallTimingTest {
  @Test fun initialSearchKeepsOneIdUntilReceiptRejectionOrAbort(){
    val lines=mutableListOf<String>()
    val run=RunSample(emit={lines.add(it)})
    run.dispatchSearch()
    assertTrue(lines.isEmpty())
    run.proposedSearch()
    run.dispatchSearch()
    run.receivedSearch(emptyList())
    run.proposedSearch()
    run.finishSearch(CallTiming.Result.REJECTED,"CAPABILITY")
    run.proposedSearch()
    run.end(RunSample.End.CANCELLED)
    run.receivedSearch(emptyList())
    assertEquals(listOf("1:START","1:ISSUED","1:UNCONFIRMED","2:START","2:REJECTED","3:START","3:CANCELLED"),
      lines.map{it.substringAfter(" id=").substringBefore(" ")+":"+it.substringAfter("state=").substringBefore(" ")})
  }

  @Test fun noMeasurementOutsideTheRunAndNestedWorkRestoresItsOwner(){
    val rows=mutableListOf<String>()
    var now=40L
    val outer=RunSample(emit={rows.add(it)}){now}
    val inner=RunSample(emit={rows.add(it)}){now}
    assertNull(AgentTiming.calls())
    AgentTiming.measured(outer){
      val response="""{"content":"private-message"}"""
      assertSame(response,outer.calls.native(CallTiming.Kind.CHAT){now+=3;response})
      val cause=CancellationException("private-message")
      val failure=runCatching{
        AgentTiming.measured(inner){
          assertSame(inner.calls,AgentTiming.calls())
          inner.calls.native(CallTiming.Kind.PLAN){throw cause}
        }
      }.exceptionOrNull()
      assertSame(cause,failure)
      assertSame(outer.calls,AgentTiming.calls())
      assertFalse(AgentTiming.lookup(CallTiming.Kind.FIND_APPS){false})
      val rejected=outer.calls.Call(CallTiming.Kind.INVALID)
      rejected.finish(CallTiming.Result.REJECTED,"private-message")
      rejected.finish(CallTiming.Result.RETURNED)
    }
    assertNull(AgentTiming.calls())
    assertEquals(8,rows.size)
    assertEquals(4,rows.map{it.substringBefore(" state=")}.distinct().size)
    assertTrue(rows.any{"state=RETURNED ms=3" in it})
    assertTrue(rows.any{"state=CANCELLED" in it})
    assertTrue(rows.any{"reason=OTHER" in it})
    assertTrue(rows.none{"private-message" in it})
    assertTrue(outer.end(RunSample.End.ANSWER)!!.contains("sdkCalls=1 reused=0 rejected=2"))
    assertTrue(inner.end(RunSample.End.CANCELLED)!!.contains("sdkCalls=1 reused=0 rejected=0"))
  }

  @Test fun dispatchNeedsItsOwnObservationAndLogsNeitherTheIdentifierNorTheQuery(){
    val rows=mutableListOf<String>()
    var now=0L
    val sample=RunSample(emit={rows.add(it)}){now}
    sample.dispatched("private-id","scroll",true,false)
    now+=27
    sample.observed("unrelated",true)
    sample.observed("private-id",false)
    sample.dispatched("other-id","tap",false,true)
    sample.dispatched("lost-id","tap",true,false)
    val calls=sample.calls
    val blocked=PublicPage("web","private-query",requestBlocked=true)
    assertSame(blocked,calls.track(CallTiming.Kind.DISCOVER,{calls.pages(listOf(it))}){blocked})
    sample.end(RunSample.End.CANCELLED)
    sample.observed("lost-id",true)
    assertEquals(8,rows.size)
    assertEquals(2,rows.count{"state=REJECTED" in it})
    assertTrue(rows.any{"ms=27 reason=NO_CHANGE" in it})
    assertTrue(rows.any{"reason=STALE_CONTENT" in it})
    assertTrue(rows.none{"-id" in it || "private" in it || "state=RETURNED" in it})
  }

  @Test fun transportFailureDoesNotRevealReturnedText(){
    val rows=mutableListOf<String>()
    val calls=CallTiming({rows.add(it)})
    val answer="""{"errorKind":"auth","error":"secret-value"}"""
    assertSame(answer,calls.native(CallTiming.Kind.WEB){answer})
    assertTrue(rows.last().contains("state=FAILED"))
    assertTrue(rows.last().contains("reason=SEARCH_CALL_AUTH"))
    assertFalse(rows.last().contains("secret-value"))
    assertEquals("bad",calls.native(CallTiming.Kind.WEB){"bad"})
    assertTrue(rows.last().contains("state=UNCONFIRMED"))
  }

  @Test fun explicitReadFailureIsTerminalEvenWithoutHits(){
    val calls=CallTiming({})
    val page=PublicPage("网页","query")
    assertEquals(CallTiming.Result.UNCONFIRMED,calls.pages(listOf(page)).first)
    assertEquals(CallTiming.Result.REJECTED,calls.pages(listOf(page.copy(requestBlocked=true))).first)
    for(error in listOf(PublicLookup.Failure.TOO_LARGE,PublicLookup.Failure.DOCUMENT_TIMEOUT)){
      val failed=page.copy(unavailable=error.description)
      assertEquals(CallTiming.Result.FAILED to error.name,calls.pages(listOf(failed)))
      val hit=PublicHit("title","https://public.dev/item","text")
      assertEquals(CallTiming.Result.RETURNED,calls.pages(listOf(failed,page.copy(hits=listOf(hit)))).first)
    }
  }
}
