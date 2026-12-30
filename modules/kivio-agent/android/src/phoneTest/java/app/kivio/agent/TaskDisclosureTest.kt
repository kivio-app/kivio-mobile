package app.kivio.agent

import android.view.accessibility.AccessibilityNodeInfo
import org.junit.Assert.*
import org.junit.Test

class TaskDisclosureTest {
  @Test fun theSameChevronTurnsAboutTheCentreAtOddAndEvenPixelSizes() {
    val points = mutableListOf<Pair<Int,Int>>()
    TaskDisclosure.draw { x, y, u, v ->
      points.add(x to y)
      points.add(u to v)
    }
    assertEquals(4, points.size)
    assertEquals(points[1], points[2])
    assertEquals(points.first().second, points.last().second)
    assertEquals(12, points[1].first)
    assertTrue(points[1].second > points.first().second)
    assertEquals(0f, TaskDisclosure.angle(false), 0f)
    assertEquals(180f, TaskDisclosure.angle(true), 0f)
    for (density in listOf(1f, 1.5f, 2f, 2.625f, 3f, 3.4f, 4f)) {
      fun px(dp:Int) = (dp*density + .5f).toInt()
      val inset = px(TaskDisclosure.INSET)
      val size = px(TaskDisclosure.SIZE)
      val width = 2*inset + size
      for (open in listOf(false, true)) {
        val sign = if (TaskDisclosure.angle(open) == 0f) 1 else -1
        val xs = points.map { width/2f + sign*(it.first-12)*size/24f }
        val ys = points.map { size/2f + sign*(it.second-12)*size/24f }
        assertEquals(xs.min(), width-xs.max(), .001f)
        assertEquals(ys.min(), size-ys.max(), .001f)
        assertEquals(open, ys[1] < ys.first())
      }
    }
    assertTrue(TaskDisclosure.TARGET >= 48)
  }

  @Test fun eachControlAnnouncesItsCurrentStateAndOffersTheOppositeAction() {
    val zh = { text:String, _:String -> text }
    val en = { _:String, text:String -> text }
    assertEquals(AccessibilityNodeInfo.ACTION_EXPAND, TaskDisclosure.action(false))
    assertEquals(AccessibilityNodeInfo.ACTION_COLLAPSE, TaskDisclosure.action(true))
    assertEquals("已收起", TaskDisclosure.state(false,zh))
    assertEquals("已展开", TaskDisclosure.state(true,zh))
    assertEquals("Collapsed", TaskDisclosure.state(false,en))
    assertEquals("Expanded", TaskDisclosure.state(true,en))
    assertEquals("展开步骤", TaskDisclosure.label(false,false,zh))
    assertEquals("收起步骤", TaskDisclosure.label(true,false,zh))
    assertEquals("展开操作记录", TaskDisclosure.label(false,true,zh))
    assertEquals("收起操作记录", TaskDisclosure.label(true,true,zh))
    assertEquals("Show steps", TaskDisclosure.label(false,false,en))
    assertEquals("Hide steps", TaskDisclosure.label(true,false,en))
    assertEquals("Show activity", TaskDisclosure.label(false,true,en))
    assertEquals("Hide activity", TaskDisclosure.label(true,true,en))
  }
}
