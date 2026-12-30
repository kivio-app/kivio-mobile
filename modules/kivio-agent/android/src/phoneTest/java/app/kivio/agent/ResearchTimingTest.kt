package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ResearchTimingTest {
  private val kinds=listOf("network","service","request","context","timeout","idle_timeout","empty","format","auth",
    "limit","model","runtime","truncated","protocol","tools_unsupported","other")

  @Test fun everyCallFailureHasADistinctFixedStage(){
    val stages=kinds.map{AgentTiming.researchFailure(it)}
    assertEquals(kinds.map{"SEARCH_CALL_"+it.uppercase()},stages.map{it.name})
    assertEquals(kinds.size,stages.toSet().size)
  }

  @Test fun unknownInputCannotBecomeATimingLabelOrMatchPartOfAKnownCode(){
    for(value in listOf(null,""," ","NETWORK"," network","service unavailable","network\nrequest",
        "https://provider.invalid/timeout","SEARCH_NATIVE_ACTION","auth: synthetic detail")){
      assertEquals(AgentTiming.SEARCH_CALL_OTHER,AgentTiming.researchFailure(value))
    }
  }

  @Test fun sessionAndCallStagesDoNotChangeExistingRunCounts(){
    val session=listOf(AgentTiming.SEARCH_SESSION_START,AgentTiming.SEARCH_SESSION_RESUME,
      AgentTiming.SEARCH_SESSION_FALLBACK,AgentTiming.SEARCH_NATIVE_ACTION,AgentTiming.SEARCH_NATIVE_TEXT,
      AgentTiming.SEARCH_SESSION_RESET)
    val calls=kinds.map{AgentTiming.researchFailure(it)}
    assertTrue(session.intersect(calls.toSet()).isEmpty())
    fun summary(extra:List<AgentTiming>):String?{
      val sample=RunSample{0L}
      sample.event(AgentTiming.PLAN_CHAT)
      sample.event(AgentTiming.ANSWER)
      sample.event(AgentTiming.RETRY)
      for(stage in extra)sample.event(stage,100L)
      return sample.end(RunSample.End.PARTIAL)
    }
    assertEquals(summary(emptyList()),summary(session+calls))
  }
}
