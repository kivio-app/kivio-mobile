package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ListSwipeTest {
  private val area=listOf(44,135,1000,1688)
  private val viewport=listOf(0,80,1080,1920)
  private val down=Control(7,"","View","catalog",false,area.joinToString(" "),"down",listSlop=24)
  private val page=ObservedPage("sample.catalog",12,listOf(down),listOf("A","B"),viewport=viewport)
  private val stack=ScrollGeometry(44,135,1000,1688).apply{
    add(50,135,850,415)
    add(50,421,950,990)
    add(50,1000,990,1688)
  }

  @Test fun aFlagAloneDoesNotPromoteACarouselControlOrAmbiguousLayout(){
    val none=ScrollGeometry(44,135,1000,1688)
    val row=ScrollGeometry(44,135,1000,1688).apply{
      add(50,135,380,415)
      add(430,135,790,415)
    }
    val axis=ScrollGeometry.collection(null,null,false)
    fun offered(geometry:ScrollGeometry,role:String="View",axes:ScrollGeometry.Axes=axis)=
      ListSwipe.offered(true,emptySet(),geometry,axes,role)
    assertTrue(offered(stack))
    assertTrue(offered(none,"ScrollView"))
    assertTrue(offered(none,"RecyclerView",ScrollGeometry.collection(32,1,true)))
    assertFalse(offered(none))
    assertFalse(offered(row))
    assertFalse(offered(stack,"ViewPager"))
    assertFalse(offered(stack,"HorizontalScrollView"))
    assertFalse(offered(stack,"View",ScrollGeometry.collection(1,32,false)))
    assertFalse(ListSwipe.offered(false,emptySet(),stack,axis,"View"))
    for(action in VisibleScroll.entries){
      assertFalse(ListSwipe.offered(true,setOf(action),stack,axis,"View"))
    }
  }

  @Test fun aPageAndAShortGestureAlwaysRevealTheRequestedDirectionInsideTheRegion(){
    for(view in listOf(viewport,listOf(0,0,1344,2389),listOf(0,0,1280,720))){
      val box=if(view[3]<800)listOf(100,125,600,580) else area
      val forward=checkNotNull(ListSwipe.path(box,view,"down",false,16))
      val reverse=checkNotNull(ListSwipe.path(box,view,"up",false,16))
      val small=checkNotNull(ListSwipe.path(box,view,"down",true,16))
      assertEquals(forward.start,reverse.end)
      assertEquals(forward.end,reverse.start)
      assertEquals(forward.x,reverse.x)
      assertTrue(forward.start-forward.end<=(box[3]-box[1])/2)
      assertTrue(forward.end>box[1] && forward.end<small.end && small.end<small.start &&
        small.start<forward.start && forward.start<box[3])
      assertTrue(forward.x>box[0] && forward.x<box[2])
    }
    assertNull(ListSwipe.path(area,viewport,"right",false,4))
    assertNull(ListSwipe.path(area,listOf(80,0,1300,2400),"down",false,4))
    assertNull(ListSwipe.path(listOf(0,80,800,110),viewport,"down",true,40))
    assertNull(ListSwipe.path(listOf(-10,80,800,1750),viewport,"down",false,4))
    assertNull(ListSwipe.path(area,listOf(0,0,0),"up",false,4))
  }

  @Test fun onlyTheOfferedSafeReadCanUseTheGestureRegardlessOfTheApplication(){
    val feed=down.copy(role="RecyclerView",key="timeline")
    val news=page.copy(app="sample.news",nodes=listOf(feed))
    assertNotNull(ListSwipe.resolve(news,feed))
    assertNotNull(ListSwipe.resolve(page,down))
    assertTrue(ScreenReading.controls(page.nodes,page).getJSONObject(0).getBoolean("smallScroll"))
    for(p in listOf(page.copy(window=-1),page.copy(hasEditor=true),page.copy(hasDraft=true),
      page.copy(blocked=true),page.copy(nodes=listOf(down,down)),page.copy(nodes=listOf(down.copy(id=12))),
      page.copy(searchFeedback=SearchFeedback.LOADING),page.copy(viewport=listOf(0,0,500,700)))){
      assertNull(ListSwipe.resolve(p,down))
    }
    for(other in listOf(down.copy(listSlop=null),down.copy(kind="tap"),down.copy(role="SeekBar"),
      down.copy(bounds="invalid"),down.copy(kind="left"))){
      assertNull(ListSwipe.resolve(page.copy(nodes=listOf(other)),other))
    }
  }

  @Test fun aShortMoveMustClearTheSameTouchThresholdAtOfferAndDispatch(){
    val short=down.copy(bounds="44 135 1000 295")
    val small=page.copy(nodes=listOf(short))
    assertNotNull(ListSwipe.resolve(small,short))
    assertNull(ListSwipe.resolve(small,short,true))
    assertFalse(ScreenReading.controls(small.nodes,small).getJSONObject(0).has("smallScroll"))
    val lowDensity=short.copy(listSlop=8)
    assertTrue(lowDensity.canScrollSmall(small.copy(nodes=listOf(lowDensity))))
    assertFalse(lowDensity.canScrollSmall(small))
  }

  @Test fun oneLargeRowCanChangeWithoutEnoughGeometryToProveMotion(){
    val query=Control(9,"Search","EditText","query",false,"0 80 900 132","search",context="forest")
    val up=down.copy(id=12,kind="up")
    val first=page.copy(nodes=listOf(query,down,up),text=listOf("Old result"),
      positions=listOf(ScreenLine("Old result",50,259,910,1024)))
    val next=page.copy(nodes=listOf(down.copy(id=17),up),text=listOf("New result"),
      positions=listOf(ScreenLine("New result",50,843,920,1340)))
    val move=Decision("scroll",down.id)
    assertFalse(next.changedSince(first,move))
    val progress=PageProgress()
    assertTrue(progress.reobserveScroll(first,move,next))
    assertFalse(progress.reobserveScroll(first,move,next))
    assertEquals(next.nodes,progress.liveOptions(next))
    assertEquals(listOf(query,up),progress.liveOptions(first))
    assertTrue(progress.reobserveScroll(next,Decision("scroll",17),next))
    assertEquals(listOf(up),progress.liveOptions(next))
  }

  @Test fun unconfirmedReadCannotAdoptAnotherAppWindowEditorOrDispatch(){
    val move=Decision("scroll",down.id)
    val field=Control(9,"Search","EditText","query",false,"0 80 900 132","search",context="someone else")
    for(now in listOf(page.copy(app="other"),page.copy(window=16),page.copy(hasDraft=true),
        page.copy(hasEditor=true),page.copy(blocked=true),page.copy(nodes=listOf(down,field))))
      assertFalse(PageProgress().reobserveScroll(page,move,now))
    val progress=PageProgress()
    assertFalse(progress.reobserveScroll(page,Decision("tap",down.id),page))
    assertFalse(progress.reobserveScroll(page,Decision("scroll",191),page))
    assertFalse(progress.reobserveScroll(page.copy(blocked=true),move,page))
    while(progress.retry()){}
    assertFalse(progress.reobserveScroll(page,move,page))
  }

  @Test fun aDispatchIsNotMovementAndOnlyTheStalledDirectionRetires(){
    val up=down.copy(id=11,kind="up")
    val both=page.copy(nodes=listOf(down,up))
    assertFalse(ScrollRegion.detectMove(both,both,down))
    assertFalse(ScrollRegion.detectMove(both,both.copy(window=19,text=listOf("C","D")),down))
    val changedBanner=both.copy(text=listOf("A new headline"))
    assertFalse(ScrollRegion.detectMove(both,changedBanner,down))
    assertEquals(VisibleNavigation.readScroll(both,down),VisibleNavigation.readScroll(changedBanner,down))
    val progress=PageProgress()
    val key=checkNotNull(VisibleNavigation.readScroll(both,down))
    assertTrue(progress.stalledScroll(key))
    assertEquals(listOf(up),progress.liveOptions(both))
    val next=both.copy(text=listOf("New title","Another article"),
      positions=listOf(ScreenLine("New title",50,210,810,285),ScreenLine("Another article",50,431,810,490)))
    assertEquals(next.nodes,progress.liveOptions(next))
  }
}
