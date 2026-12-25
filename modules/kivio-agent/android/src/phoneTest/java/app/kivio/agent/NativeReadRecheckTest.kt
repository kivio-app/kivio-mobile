package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class NativeReadRecheckTest {
  private val tap=Control(1,"Details","Button","details",false,"0 0 500 110","tap")
  private val view=Control(2,"","ScrollView","list",false,"0 110 500 800","down")
  private fun list(start:Int=0):ObservedPage{
    val rows=(start..start+2).map{listOf("Room $it","${18+it} °C")}
    val values=rows.flatten()
    return ObservedPage("example.rooms",17,listOf(view),values,rows=rows,entries=values.toSet(),
      positions=values.mapIndexed{i,s->ScreenLine(s,10,120+i*80,200,195+i*80)},
      viewport=listOf(0,0,500,800))
  }
  private val page=list()
  private val home=page.copy(nodes=listOf(tap,view))
  private fun sent(before:ObservedPage=home,d:Decision=Decision("tap",1),result:PageDispatch=PageDispatch.ISSUED)=
    PageDispatch.Pending(before,d,result,0L)
  private fun schedule(pending:PageDispatch.Pending,after:ObservedPage)=
    NativeRead.Recheck.afterAction(pending,after,after.changedSince(pending.page,pending.step),240L)

  @Test fun verifiedTapAndScrollKeepTwoFreshObservations(){
    assertTrue(NativeRead.structured(page))
    val clicked=checkNotNull(schedule(sent(),page))
    assertEquals(350L,240L+clicked.delay)
    assertEquals(0L,clicked.remaining(page,list(),350L))
    assertEquals(0L,clicked.remaining(page,page.copy(nodes=listOf(view.copy(id=18))),355L))
    val next=list(3)
    val scrolled=checkNotNull(schedule(sent(page,Decision("scroll",2)),next))
    assertEquals(380L,240L+scrolled.delay)
    assertEquals(0L,scrolled.remaining(next,list(3),380L))
  }

  @Test fun unconfirmedActionOrUnreadyViewDoesNotAdvancePlanning(){
    assertNull(schedule(sent(result=PageDispatch.UNKNOWN),page))
    assertNull(schedule(sent(),home))
    assertNull(schedule(sent(d=Decision("type",1,"query")),page))
    assertNull(schedule(sent(),page.copy(window=19)))
    assertNull(schedule(sent(),page.copy(app="other.example")))
    assertNull(schedule(sent(),page.copy(viewport=emptyList())))
    for(pending in listOf(page.copy(hasEditor=true),page.copy(hasDraft=true),page.copy(blocked=true),
        page.copy(searchFeedback=SearchFeedback.LOADING),page.copy(positions=emptyList()),
        page.copy(nodes=listOf(tap.copy(kind="search"))),page.copy(text=page.text+"验证码"))){
      assertNull(schedule(sent(),pending))
      assertNull(NativeRead.Recheck.afterLaunch(pending,610L))
    }
  }

  @Test fun changedContentOrMomentumOnlyConsumesWhatRemainsOfTheOldInterval(){
    val early=checkNotNull(schedule(sent(),page))
    val moved=page.copy(positions=page.positions.map{it.copy(top=it.top+8,bottom=it.bottom+8)})
    for(different in listOf(moved,list(1),page.copy(window=8),page.copy(app="other.example"),
        page.copy(hasDraft=true),page.copy(blocked=true),page.copy(nodes=listOf(view.copy(bounds="0 100 500 720"))))){
      assertEquals(130L,early.remaining(page,different,350L))
      assertEquals(12L,early.remaining(page,different,468L))
      assertEquals(0L,early.remaining(page,different,480L))
    }
    assertEquals(130L,early.remaining(null,page,350L))
    assertEquals(240L,early.remaining(page,page,200L))
  }

  @Test fun displayLaunchKeepsTheFirstWindowCheckAndSkipsAnUnusableIntermediateTree(){
    val arrival=DisplayArrival()
    val first=370L
    assertEquals(610L,first+checkNotNull(arrival.launchDelay(first,false)))
    assertEquals(32L,arrival.launchDelay(578L,false))
    assertNull(arrival.launchDelay(610L,false))
    assertNull(arrival.launchDelay(850L,false))
    val early=checkNotNull(NativeRead.Recheck.afterLaunch(page,610L))
    assertEquals(750L,610L+early.delay)
    assertEquals(0L,early.remaining(page,list(),750L))
    assertEquals(240L,early.remaining(page,list(3),750L))
    assertEquals(108L,arrival.launchDelay(370L,true))
    assertEquals(165L,arrival.launchDelay(610L,true))
    assertNull(arrival.launchDelay(1250L,true))
  }
}
