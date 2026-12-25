package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class DisplayLossTest {
  @Test fun reconnectDoesNotReportTheWrongDisplayOrRetrySideEffects(){
    assertEquals(DisplayLoss.DISABLED,DisplayLoss.controls(false,true))
    assertEquals(DisplayLoss.REBOUND,DisplayLoss.controls(true,true))
    assertEquals(DisplayLoss.DISCONNECTED,DisplayLoss.controls(true,false))
    for(loss in DisplayLoss.entries){
      assertFalse(loss.mayRetry(false,false))
      assertFalse(loss.mayRetry(true,true))
      assertNotEquals(loss.message(true),loss.message(false))
    }
    assertTrue(DisplayLoss.REBOUND.mayRetry(true,false))
    assertTrue(DisplayLoss.DISPLAY.mayRetry(true,false))
    assertFalse(DisplayLoss.OWNER.mayRetry(true,false))
    assertFalse(DisplayLoss.DISABLED.mayRetry(true,false))
  }

  @Test fun nativeQuotesUseBothObservationsAndNeverSuppressTheMissingImageCheck(){
    val page=ObservedPage("example",1,emptyList(),listOf("Confirmed entry"))
    val claim=TaskEvidence.Claim(1,"entry")
    assertFalse(NativeRead.needsImageCheck(page,page,listOf(claim)))
    assertTrue(NativeRead.needsImageCheck(page,page.copy(text=emptyList()),listOf(claim)))
    assertTrue(NativeRead.needsImageCheck(page,page,listOf(claim,claim.copy(quote="elsewhere"))))
    assertFalse(NativeRead.needsImageCheck(page,page,listOf(claim.copy(page=1,quote="prior"))))
  }
}
