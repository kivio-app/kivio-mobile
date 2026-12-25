package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.IdentityHashMap

class ChartObservationTest {
  private val parent=Control(1,"","ScrollView","page",false,"100 200 700 1000","down")
  private val strip=Control(2,"","HorizontalScrollView","series",false,"100 300 700 600","right")
  private val page=ObservedPage("example.read",7,listOf(parent,strip),emptyList(),viewport=listOf(100,200,700,1000))
  private val ticks=(0..4).map{i->ScreenLine((10+i).toString()+":00",120+i*120,550,200+i*120,580)}
  private val points=(0..4).map{i->
    val y=if(i%2==0)420 else 380
    ScreenLine((i-2).toString()+"°",140+i*120,y,180+i*120,y+24)
  }
  private fun region(reading:ScreenReading,seen:ObservedPage=page)=
    ScrollRegion.describe(seen,seen.nodes,reading).getJSONObject(0)

  @Test fun showContentAndFingerDirectionsAndRetainTheEnclosingPage(){
    val actions=listOf(strip,strip.copy(id=3,kind="left"),parent,parent.copy(id=4,kind="up"),
      strip.copy(id=5,kind="tap"))
    val controls=ScreenReading.controls(actions)
    for((index,direction) in listOf("left","right","up","down").withIndex()){
      assertEquals(actions[index].kind,controls.getJSONObject(index).getString("kind"))
      assertEquals(direction,controls.getJSONObject(index).getString("finger"))
    }
    assertFalse(controls.getJSONObject(4).has("finger"))
    val otherParent=parent.copy(id=99,bounds="100 200 200 260")
    val many=(2..10).map{n->strip.copy(id=n,key="strip$n",bounds="100 ${n*60+100} 700 ${n*60+150}")}
    val nodes=listOf(otherParent)+many+parent
    val areas=ScrollRegion.describe(page.copy(nodes=nodes),nodes)
    assertEquals(6,areas.length())
    assertEquals("y",areas.getJSONObject(5).getString("axis"))
    assertEquals(1,areas.getJSONObject(5).getJSONObject("directions").getInt("down"))
    assertFalse(areas.getJSONObject(0).getJSONObject("directions").has("left"))
    assertTrue(areas.toString().length<=850)
  }

  @Test fun elementBoundsRestoreACombinedScaleWithoutChangingTheOriginalObservation(){
    val row=ScreenLine(ticks.joinToString(" "){it.text},120,550,680,580)
    val parts=checkNotNull(ChartObservation.split(row,ticks.reversed()))
    assertEquals(ticks,parts)
    val elements=IdentityHashMap<ScreenLine,List<ScreenLine>>().apply{put(row,parts)}
    val reading=ScreenReading(600,800,points+row,elements=elements)
    val area=region(reading)
    val aligned=area.getJSONArray("alignedX")
    assertEquals(5,aligned.length())
    assertEquals("""[160,"-2°","10:00"]""",aligned.getJSONArray(0).toString())
    assertEquals("""[640,"2°","14:00"]""",aligned.getJSONArray(4).toString())
    assertFalse(area.has("columns"))
    val state=JSONObject()
    ScreenReading.attach(state,page,reading)
    assertEquals(row.text,state.getJSONArray("ocr").getJSONArray(5).getString(0))
    assertEquals(6,state.getJSONArray("ocr").length())
    assertFalse(region(reading.copy(lines=points+row.copy())).has("alignedX"))
    assertFalse(page.changedSince(page,Decision("scroll",strip.id)))
    assertTrue(ScrollRegion.columns(page,strip).isEmpty())
  }

  @Test fun nativeTicksAndMatchingOcrAppearOnceAndStayOutsideNativeHistory(){
    val seen=page.copy(text=ticks.map{it.text},positions=ticks)
    val area=region(ScreenReading(600,800,points+ticks),seen)
    assertEquals(5,area.getJSONArray("alignedX").length())
    assertEquals("""[280,"-1°","11:00"]""",area.getJSONArray("alignedX").getJSONArray(1).toString())
    assertEquals(ticks.map{listOf(it.text)},ScrollRegion.columns(seen,strip))
    assertFalse(area.getJSONArray("columns").toString().contains("°"))
  }

  @Test fun isolatedCalloutAndFixedAxisLabelsDoNotReadTheCurve(){
    val bubble=ScreenLine("20点 多云 3°",325,320,475,356)
    val axisEnds=listOf(points.first(),points.last())
    val area=region(ScreenReading(600,800,ticks+axisEnds+bubble))
    assertEquals(bubble.text,area.getJSONArray("ocrSample").getJSONArray(0).getString(0))
    assertFalse(area.has("alignedX"))
    assertFalse(region(ScreenReading(600,800,ticks)).has("alignedX"))
    assertFalse(region(ScreenReading(600,800,ticks+axisEnds+points[2])).has("alignedX"))
    assertFalse(region(ScreenReading(600,800,ticks+points.take(2))).has("alignedX"))
    assertNull(ChartObservation.split(bubble,listOf(ScreenLine("20点",325,320,364,356),
      ScreenLine("多云",390,320,428,356),ScreenLine("3°",450,320,475,356))))
  }

  @Test fun rejectConflictingOverlappingOrClippedCellsAndNeverFillMissingValues(){
    val conflict=points[1].copy(text="99°")
    val cells=ticks+points.dropLast(1)+conflict
    val area=region(ScreenReading(600,800,cells))
    val aligned=area.getJSONArray("alignedX")
    assertEquals(3,aligned.length())
    assertFalse(aligned.toString().contains("11:00"))
    assertFalse(aligned.toString().contains("14:00"))
    val other=strip.copy(id=3,key="sibling",bounds="179 320 700 530")
    val overlap=page.copy(nodes=page.nodes+other)
    val areas=ScrollRegion.describe(overlap,overlap.nodes,ScreenReading(600,800,ticks+points))
    assertFalse(areas.toString().contains("alignedX"))
    assertFalse(areas.toString().contains("°"))
    val clipped=points.map{it.copy(top=290)}
    assertFalse(region(ScreenReading(600,800,ticks+clipped)).has("alignedX"))
  }

  @Test fun invalidFragmentsAndPrivateOrIncompleteFramesCannotProduceColumns(){
    val row=ScreenLine(ticks.joinToString(" "){it.text},120,550,680,580)
    assertNull(ChartObservation.split(row,ticks.dropLast(1)))
    assertNull(ChartObservation.split(row,ticks.dropLast(1)+ticks.last().copy(left=555)))
    assertNull(ChartObservation.split(row,ticks.dropLast(1)+ticks.last().copy(right=681)))
    assertNull(ChartObservation.split(row.copy(text="4111 1111 1111 1111"),ticks))
    val reading=ScreenReading(600,800,ticks+points)
    for(frame in listOf(reading.copy(complete=false),reading.copy(width=320),
        reading.copy(lines=reading.lines+ScreenLine("验证码",110,750,220,806)),
        reading.copy(lines=reading.lines+ScreenLine("4111111111111111",110,750,220,806)))){
      assertFalse(region(frame).has("alignedX"))
      assertFalse(region(frame).has("ocrSample"))
    }
    for(unsafe in listOf(page.copy(blocked=true),page.copy(hasDraft=true),page.copy(hasEditor=true))){
      assertFalse(region(reading,unsafe).has("alignedX"))
    }
  }
}
