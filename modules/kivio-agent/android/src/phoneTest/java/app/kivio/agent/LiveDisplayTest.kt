package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LiveDisplayTest {
  private fun stage() = JSONObject("""{"key":"a","display":"live","app":"Calculator","step":12,
    "detail":"message preview","goals":[{"state":"done","goal":"private request"},{"state":"active"}]}""")
  @Test fun onlyTheSameActiveTaskCanExposePreview() {
    assertNull(LiveDisplay.from(null,"running",stage()))
    assertNull(LiveDisplay.from("b","running",stage()))
    assertNull(LiveDisplay.from("a","running",null))
    assertNull(LiveDisplay.from("a","permission",stage()))
    assertNull(LiveDisplay.from("a","running",stage().put("display","done")))
    assertNull(LiveDisplay.from("a","running",stage().put("display","unknown")))
    assertNull(LiveDisplay.from("a","finished",stage()))
  }

  @Test fun previewUpdatesOnlyTheLiveCaptionAndNeverBecomesASpokenResult() {
    val plain=LiveDisplay.from("a","running",stage())!!
    for(hint in PreviewHint.entries){
      val live=LiveDisplay.from("a","running",stage().put("previewCaption",hint.name))!!
      for(english in listOf(false,true)){
        assertEquals(hint.label(english),live.caption(english))
        assertEquals(plain.report(english),live.report(english))
        assertEquals(plain.spokenProgress(english,3000L),live.spokenProgress(english,3000L))
      }
    }
    val uncertain=LiveDisplay.from("a","running",stage().put("previewCaption","UNCONFIRMED"))!!
    assertEquals("操作结果未核实",uncertain.caption(false))
    assertEquals("Result unconfirmed",uncertain.caption(true))
  }

  @Test fun captionsCannotSurviveAChangeOfTaskOrAnUnavailableFrame() {
    val live=stage().put("previewCaption","LOCATING")
    assertNull(LiveDisplay.from("old","running",live))
    assertNull(LiveDisplay.from("a","finished",live))
    assertNull(LiveDisplay.from("a","permission",live))
    assertEquals("副屏已暂停",LiveDisplay.from("a","paused",live)!!.caption(false))
    assertEquals("Preview hidden",LiveDisplay.from("a","running",
      live.put("protectedPage",true))!!.caption(true))
    for(phase in listOf("opening","creating","planning")){
      val current=stage().put("display",phase)
      val before=LiveDisplay.from("a","running",current)!!
      assertEquals(before,LiveDisplay.from("a","running",current.put("previewCaption","LOCATING")))
    }
    for(flag in listOf("moving","messaging","handoff","choosingContact","ready")){
      val current=stage().put(flag,flag!="ready").put("previewCaption","SEARCHING")
      assertEquals("2/2 · Calculator",LiveDisplay.from("a","running",current)!!.caption(false))
    }
  }

  @Test fun theNextSnapshotReplacesOrWithdrawsOnlyKnownCaptions() {
    val stage=stage().put("previewCaption","CHECKING")
    fun snapshot()=LiveDisplay.from("a","running",stage)!!
    assertEquals("正在核对画面",snapshot().caption(false))
    stage.put("previewCaption","RESULTS")
    assertEquals("正在核对搜索结果",snapshot().caption(false))
    for(value in listOf("private query","CHECKING\n","Done",JSONObject.NULL,42)){
      stage.put("previewCaption",value)
      assertEquals("2/2 · Calculator",snapshot().caption(false))
      assertFalse(snapshot().toString().contains("private query"))
    }
    stage.remove("previewCaption")
    assertEquals("2/2 · Calculator",snapshot().caption(true))
  }

  @Test fun neverPublishPageTextGoalsOrAnUnverifiedResult() {
    val display = LiveDisplay.from("a","running",stage())!!
    assertEquals("2/2 · Calculator",display.caption(false))
    assertEquals("On task 2 of 2",display.report(true))
    assertFalse(display.toString().contains("private request"))
    assertFalse(display.toString().contains("message preview"))
    val open = LiveDisplay.from("a","running",stage().put("display","opening"))!!
    assertEquals("正在打开 Calculator",open.caption(false))
    assertNull(open.report(true))
    val creating = LiveDisplay.from("a","running",stage().put("display","creating"))!!
    assertEquals("Starting display",creating.caption(true))
    assertNull(creating.report(false))
  }

  @Test fun protectedOrPausedDisplayNeverSpeaksOrRevealsItsApp() {
    for (status in listOf("running","paused")) {
      val hidden = LiveDisplay.from("a",status,stage().put("protectedPage",true))!!
      assertEquals("预览已隐藏",hidden.caption(false))
      assertEquals("Preview hidden",hidden.caption(true))
      assertFalse(hidden.toString().contains("Calculator"))
      assertNull(hidden.report(false))
    }
    val paused = LiveDisplay.from("a","paused",stage())!!
    assertEquals("副屏已暂停",paused.caption(false))
    assertNull(paused.report(true))
  }

  @Test fun aSingleAppCanReportOnceWithoutReadingScreenDetails() {
    val single = stage().apply { remove("goals"); put("app","Calculator\n") }
    val item = LiveDisplay.from("a","running",single)!!
    assertEquals("正在操作 Calculator",item.caption(false))
    assertEquals("Using Calculator in the background",item.report(true))
    assertEquals(12,item.steps)
    val turn = LiveTurn(0L)
    assertTrue(turn.report(item.report(false)!!,3000L))
    assertFalse(turn.report(item.report(false)!!,20000L))
  }
}
