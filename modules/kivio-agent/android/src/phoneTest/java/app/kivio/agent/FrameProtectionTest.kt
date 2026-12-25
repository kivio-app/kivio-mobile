package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class FrameProtectionTest {
  private fun reading(vararg values:String)=ScreenReading(300,500,values.map{ScreenLine(it,10,40,280,95)})

  @Test fun captionProtectsTheEntireObservationIncludingTextOnlyCalls(){
    val original="演示信息流包含验证码示例"
    for(image in listOf(false,true)){
      val warning=FrameProtection.block(reading("normal",original,"4111111111111111"),image)
      assertEquals(FrameProtection.CAPTION,warning)
      for(english in listOf(true,false)){
        val message=checkNotNull(warning).message(english)
        assertFalse(message.contains(original) || message.contains("4111111111111111"))
      }
      assertEquals(FrameProtection.CAPTION,FrameProtection.block(reading("one-time password"),image))
      assertNull(FrameProtection.block(reading("public result"),image))
    }
  }

  @Test fun numbersStillAllowRedactedTextOnlyBeforeAnImageRequest(){
    val numbers=reading("4111111111111111")
    assertEquals("[号码已隐藏]",numbers.lines.first().data().getString(0))
    assertNull(FrameProtection.block(numbers,false))
    assertEquals(FrameProtection.IMAGE,FrameProtection.block(numbers,true))
    assertNull(FrameProtection.block(null,false))
    assertNotEquals(FrameProtection.CAPTION.message(false),FrameProtection.IMAGE.message(false))
  }

  @Test fun retryRequiresACompleteNewLocalCheck(){
    val clean=reading("public result")
    fun check(reading:ScreenReading?)=FrameProtection.block(reading,false,recheck=true)
    assertEquals(FrameProtection.UNAVAILABLE,check(null))
    assertEquals(FrameProtection.UNAVAILABLE,check(reading()))
    assertEquals(FrameProtection.UNAVAILABLE,check(reading("  ")))
    assertEquals(FrameProtection.UNAVAILABLE,check(clean.copy(complete=false)))
    assertEquals(FrameProtection.CAPTION,check(reading("passcode")))
    assertEquals(FrameProtection.IMAGE,check(reading("4111111111111111")))
    assertNull(check(clean))
  }
}
