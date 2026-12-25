package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class PreviewHintTest {
  private val target=PreviewBox(120f,80f,310f,200f)

  @Test fun focusingDoesNotClaimATouchAndDispatchDoesNotClaimSuccess(){
    val note=PreviewNote()
    note.update(PreviewHint.LOCATING)
    note.point(target,false)
    assertEquals(target,note.target)
    assertFalse(note.sent)
    assertEquals("正在看图定位",note.label(false))
    note.point(target,true)
    note.update(PreviewHint.CHECKING)
    note.point(null,false)
    assertTrue(note.sent)
    assertEquals("操作已派发",note.label(false))
    assertEquals("Input dispatched",note.label(true))
    note.clearMark()
    assertNull(note.target)
    assertEquals("正在核对画面",note.label(false))
  }

  @Test fun aNewStepOrAMissingReceiptCannotRetainTheOldTarget(){
    val note=PreviewNote()
    note.update(PreviewHint.SEARCHING)
    note.point(target,false)
    note.update(PreviewHint.SEARCH_OPENING)
    assertNull(note.target)
    note.point(target,true,true)
    assertEquals("滑动已派发",note.label(false))
    note.point(null,true)
    assertNull(note.target)
    assertFalse(note.sent)
    note.point(target,true)
    note.update(PreviewHint.RESULTS)
    assertNull(note.target)
    assertEquals("Checking results",note.label(true))
    note.update(null)
    assertEquals("",note.label(false))
  }

  @Test fun warningsAndMissingFramesNeverAcceptALateMarker(){
    for(next in listOf(PreviewHint.NO_CONTROLS,PreviewHint.NEED_HELP,PreviewHint.UNCONFIRMED,null)){
      val note=PreviewNote()
      note.update(PreviewHint.ENTERING)
      note.point(target,true)
      note.update(next)
      for(accepted in listOf(true,false)){
        note.point(target,accepted)
        assertNull(note.target)
        assertFalse(note.sent)
        assertEquals(next?.label(true,true).orEmpty(),note.label(true,true))
      }
    }
  }

  @Test fun marksFollowTheFittedImageAcrossNarrowAndWidePreviews(){
    val spec=DisplaySpec(1080,1920,420)
    val middle=PreviewBox(270f,480f,810f,1440f)
    assertEquals(PreviewBox(115f,80f,205f,240f),middle.project(spec,320,320))
    assertEquals(PreviewBox(45f,160f,135f,320f),middle.project(spec,180,480))
    assertEquals(PreviewBox(0f,0f,45f,80f),PreviewBox(-1f,-2f,270f,480f).project(spec,180,320))
    assertNull(PreviewBox(1100f,0f,1200f,80f).project(spec,180,320))
    assertNull(PreviewBox(30f,10f,30f,20f).project(spec,180,320))
    assertNull(middle.project(spec,0,0))
  }

  @Test fun theCaptionLeavesTargetsUncoveredAtEveryEdge(){
    for(x in listOf(0f,50f,104f))for(y in listOf(0f,40f,90f,202f)){
      val target=PreviewBox(x,y,x+40f,y+28f)
      val box=checkNotNull(target.beside(144f,230f,108f,26f,8f))
      assertTrue(box.left>=8 && box.top>=8 && box.right<=136 && box.bottom<=222)
      assertTrue(box.bottom<=target.top-8 || box.top>=target.bottom+8)
    }
    val tall=PreviewBox(0f,0f,36f,240f)
    assertEquals(44f,checkNotNull(tall.beside(180f,240f,120f,28f,8f)).left)
    assertNull(tall.beside(112f,240f,120f,28f,8f))
    assertNull(PreviewBox(0f,0f,160f,250f).beside(160f,250f,96f,28f,8f))
  }
}
