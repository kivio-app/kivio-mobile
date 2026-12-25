package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ScrollGeometryTest {
  private fun container()=ScrollGeometry(40,100,640,260)
  private fun row()=container().apply{
    add(-100,100,190,260)
    add(205,100,405,260)
    add(420,100,695,260)
  }

  @Test fun nativeDimensionsWorkWhenOnlyOneItemIsVisible(){
    val single=container().apply{add(40,100,640,260)}
    assertEquals(ScrollGeometry.Axes(false,true,true),single.resolve(1,10,true))
    assertEquals(ScrollGeometry.Axes(true,false,false),single.resolve(10,1,false))
    for(dimensions in listOf(null to null,1 to 1,1 to -1,4 to 5))
      assertFalse(single.resolve(dimensions.first,dimensions.second,false)!!.horizontal)
  }

  @Test fun clippedDirectChildrenFormOneRowAndRespectWindowDirection(){
    for(rtl in listOf(false,true)){
      val panel=row().apply{
        add(0,0,600,50)
        add(100,260,610,280)
        add(100,120,100,240)
      }
      assertEquals(ScrollGeometry.Axes(false,true,rtl),panel.resolve(null,null,rtl))
      assertEquals(ScrollGeometry.Axes(false,true,rtl),panel.resolve(1,-1,rtl))
    }
  }

  @Test fun realColumnOrderBeatsTraversalAndLocale(){
    fun ordered(left:Int,middle:Int,right:Int)=container().apply{
      add(420,100,695,260,0,right)
      add(-100,100,190,260,0,left)
      add(205,100,405,260,0,middle)
    }
    assertTrue(ordered(5,4,3).resolve(1,10,false)!!.rtl)
    assertFalse(ordered(3,4,5).resolve(1,10,true)!!.rtl)
    assertNull(ordered(3,5,4).resolve(null,null,false))
    assertNull(ordered(3,3,4).resolve(null,null,true))
  }

  @Test fun verticalStacksGridsOverlapsAndCornerToolsAreNotHorizontalEvidence(){
    val stacked=container().apply{add(40,100,640,180);add(40,180,640,260)}
    val overlap=container().apply{add(40,100,360,260);add(320,100,640,260)}
    val labels=container().apply{add(40,100,120,130);add(130,100,220,130)}
    val diagonal=container().apply{add(40,100,300,170);add(310,165,640,260)}
    val twoRows=container().apply{add(40,100,300,260,0,1);add(320,100,640,260,1,2)}
    for(g in listOf(stacked,overlap,labels,diagonal,twoRows))
      assertNotEquals(true,g.resolve(null,null,false)?.horizontal)
    assertNull(stacked.resolve(1,12,false))
    assertFalse(row().resolve(2,4,false)!!.horizontal)
    assertFalse(row().resolve(4,1,false)!!.horizontal)
    assertNull(row().resolve(1,1,false))
  }

  // Accessibility exposes labels directly under one collection. Labels
  // within an item need not have equal widths or the same optional fields.
  private fun ScrollGeometry.stack(x:Int,index:Int?=null,row:Int?=null,dy:Int=0){
    add(x+8,106+dy,x+92,127+dy,row,index)
    add(x+24,143+dy,x+76,174+dy,row,index)
    add(x+4,218+dy,x+96,248+dy,row,index)
  }

  @Test fun oneNativeRowCanExposeSeparateBandsAndPartialEdgeItems(){
    val labels=container().apply{
      add(624,218,704,248)
      stack(340)
      stack(115,dy=3)
      add(130,181,178,199)
      stack(228)
      stack(458)
      add(-30,110,70,130)
    }
    for(rtl in listOf(false,true)){
      val axes=checkNotNull(labels.resolve(1,24,rtl))
      assertEquals(ScrollGeometry.Axes(false,true,rtl),axes)
      val legacy=setOf(VisibleScroll.FORWARD)
      fun action(kind:String)=VisibleScroll.choose(kind,"RecyclerView","",legacy,
        verticalCollection=axes.vertical,horizontalCollection=axes.horizontal,rtl=axes.rtl)
      assertEquals(VisibleScroll.FORWARD,action(if(rtl)"left" else "right"))
      assertNull(action(if(rtl)"right" else "left"))
      assertNull(action("down"))
    }
    assertNotEquals(true,labels.resolve(null,null,false)?.horizontal)
    assertNotEquals(true,labels.resolve(2,24,false)?.horizontal)
    assertNotEquals(true,labels.resolve(1,1,false)?.horizontal)
    assertNull(labels.resolve(1,3,false))
  }

  @Test fun itemIndicesGroupRepeatedLabelsAndDetermineThePhysicalOrder(){
    val indexed=container().apply{
      stack(315,3,0)
      stack(20,5,0)
      stack(160,4,0)
      stack(566,2,0)
    }
    assertEquals(ScrollGeometry.Axes(false,true,true),indexed.resolve(1,8,false))
    assertEquals(ScrollGeometry.Axes(false,true,true),indexed.resolve(null,null,false))
    val partial=container().apply{
      stack(64,0,0)
      stack(208)
      stack(420,2,0)
    }
    assertNull(partial.resolve(null,null,false))
    assertEquals(ScrollGeometry.Axes(false,true,false),partial.resolve(1,12,true))
    assertNull(container().apply{stack(64,0,0);stack(178,1,0)}.resolve(null,null,true))
  }

  @Test fun unknownRecyclerDimensionsNeedAFullWidthColumnTraversalNotJustAlignedRows(){
    // AndroidX 1.2, actual flattened labels. Only generic forward is exposed.
    fun panel()=ScrollGeometry(95,417,1249,816)
    fun ScrollGeometry.label(i:Int,y:Int){
      val x=196+163*i
      add(x,y,minOf(1249,x+118),y+69)
    }
    val replay=panel().apply{
      for(i in 0..6){
        label(i,417)
        if(i<=1)label(i,639)
        label(i,747)
      }
    }
    assertFalse(replay.resolve(-1,-1,false)!!.horizontal)
    for(rtl in listOf(true,false)){
      val actual=replay.resolve(-1,-1,rtl,legacyList=true)
      assertEquals(ScrollGeometry.Axes(false,true,rtl),actual)
    }
    assertFalse(replay.resolve(-1,1,false,true)!!.horizontal)
    assertFalse(replay.resolve(3,7,false,true)!!.horizontal)
    val grid=panel().apply{for(y in listOf(417,747))for(i in 0..6)label(i,y)}
    val narrow=panel().apply{for(i in 0..2){label(i,417);label(i,747)}}
    val short=panel().apply{for(i in 0..6){label(i,417);label(i,537)}}
    val conflict=panel().apply{
      add(196,417,314,486,0,1)
      label(0,747)
      for(i in 1..6){label(i,417);label(i,747)}
    }
    for(layout in listOf(grid,narrow,short,conflict))
      assertNotEquals(true,layout.resolve(-1,-1,false,legacyList=true)?.horizontal)
  }

  @Test fun recyclingCanMixOneFlattenedItemAndSeveralNewWrappersInTheSameFrame(){
    fun recycled(end:Int=816)=ScrollGeometry(95,417,1249,816).apply{
      // The offscreen item has an inverted clipped box.
      add(95,417,76,486)
      add(95,747,76,816)
      add(121,417,239,486)
      add(121,747,239,816)
      for(x in 284..1099 step 163)add(x,417,x+118,end)
    }
    assertEquals(ScrollGeometry.Axes(false,true,false),recycled().resolve(-1,-1,false,true))
    assertEquals(ScrollGeometry.Axes(false,true,true),recycled().resolve(1,24,true,true))
    assertNotEquals(true,recycled(486).resolve(-1,-1,false,true)?.horizontal)
    assertNotEquals(true,recycled().resolve(null,null,false)?.horizontal)
  }

  @Test fun stackedLabelsDoNotRescueAmbiguousGridsOrInconsistentIndices(){
    fun pair()=container().apply{stack(80,0,0);stack(250,1,0)}
    val bad=listOf(
      container().apply{stack(240)},
      container().apply{stack(80);stack(150)},
      container().apply{stack(80);stack(340,dy=45)},
      container().apply{stack(80,0,0);stack(340,1,1)},
      container().apply{stack(80,0,0);stack(340,0,0)},
      container().apply{stack(80,0,0);stack(210);stack(340,1,0)},
      container().apply{
        add(80,110,164,140)
        add(80,140,164,170)
        add(305,110,389,170)
        add(305,200,389,245)
      },
      pair().apply{add(90,181,165,205,0,1)},
      pair().apply{add(45,184,385,203)},
      pair().apply{add(192,110,230,158)},
      pair().apply{stack(455,9,0)}
    )
    for(panel in bad)assertNull(panel.resolve(1,9,false))
  }
}
