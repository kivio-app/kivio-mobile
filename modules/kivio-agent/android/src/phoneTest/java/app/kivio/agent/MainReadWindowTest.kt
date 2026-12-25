package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class MainReadWindowTest {
  private val screen=listOf(0,0,600,1200)
  private val article=ObservedPage("org.example.reader",17,emptyList(),listOf("An article"),viewport=screen)

  @Test fun onlyTwoPendingTicksCanSkipTheTreeAndReadyAlwaysReadsImmediately(){
    val watch=VisibleReadWatch()
    assertFalse(watch.pending(0,true))
    watch.observed(article,0)
    var full=0
    for(i in 1..12){
      val now=240L*i
      if(!watch.defer(now,true,17,screen,true)){
        full++
        watch.observed(article,now)
      }
    }
    assertEquals(4,full)
    assertTrue(watch.pending(2881,true))
    assertFalse(watch.defer(2881,false,17,screen,true))
    assertFalse(watch.pending(2882,true))
  }

  @Test fun watchdogCannotDelayTheFirstCheckAfterWindowOrFocusChanges(){
    val watch=VisibleReadWatch()
    fun resets(check:()->Boolean){
      watch.observed(article,1000)
      assertFalse(check())
      assertFalse(watch.pending(1200,true))
    }
    resets{watch.defer(1100,true,18,screen,true)}
    resets{watch.defer(1100,true,17,listOf(0,0,600,1100),true)}
    resets{watch.defer(1100,true,17,screen,false)}
    resets{watch.defer(1720,true,17,screen,true)}
    resets{watch.defer(999,true,17,screen,true)}
    resets{watch.invalidate();watch.pending(1100,true)}
    watch.observed(article,1000)
    repeat(2){assertTrue(watch.defer(1001,true,17,screen,true))}
    assertFalse(watch.defer(1001,true,17,screen,true))
  }

  @Test fun editorDraftBlockedAndMissingSurfacesNeverArmTheWatchdog(){
    val watch=VisibleReadWatch()
    val field=Control(1,"Search","EditText","query",false,"10 20 220 80","search")
    for(page in listOf(article.copy(hasDraft=true),article.copy(hasEditor=true),article.copy(blocked=true),
        article.copy(idleReply=true),article.copy(searchFeedback=SearchFeedback.LOADING),
        article.copy(nodes=listOf(field)),article.copy(nodes=listOf(field.copy(kind="tap",imeSearch="Search"))),
        article.copy(window=-1),article.copy(viewport=emptyList()),null)){
      watch.observed(article,10)
      watch.observed(page,20)
      assertFalse(watch.pending(30,true))
    }
  }
  private val reader=TargetApp("org.example.reader","阅读器")
  private val apps=listOf(reader,TargetApp("com.android.deskclock","Clock"))
  private val step=GoalStep("phone","阅读器","inspect",objective="查看第三页")
  private val goal=OnScreenGoal(reader,"inspect","查阅",objective=step.objective)
  private val ticket=SetupTicket("ticket","READY",100,"model","model","model","","sensitive",
    listOf(reader.packageId),"once")
  private val prior=PrimaryWindow(reader.packageId,17)
  private val basic=TaskSetup(true,false,false,"absent",true,false)
  private val root=basic.copy(rootConfigured=true,notifications=true)
  private val module=basic.copy(systemDisplay=true,notifications=true)
  private fun direct(setup:TaskSetup,plan:GoalPlan=GoalPlan(listOf(step)),primary:String?=reader.packageId,
                     preference:String="auto",grant:String="once")=
    DeviceRoute.direct("看看阅读器第三页",plan,apps,setup.step,setup.visibleStep,ScreenSharing("model",grant),
      preference,primaryApp=primary)

  @Test fun automaticSingleReadOffersTheCurrentAppWithIndependentConsentForAllThreeBackends(){
    for(setup in listOf(basic,root,module,root.copy(systemDisplay=true))){
      for(surface in listOf("","auto"))for(sharing in listOf("once","text","image","device")){
        val offer=checkNotNull(direct(setup,GoalPlan(listOf(step.copy(surface=surface))),grant=sharing))
        assertEquals("onScreen",offer.getJSONObject("action").getString("kind"))
        assertTrue(offer.getJSONObject("action").getBoolean("manual"))
        assertEquals("READY",offer.getString("setupStep"))
        assertEquals(sharing,offer.getString("sharing"))
        assertEquals(reader.packageId,offer.getJSONArray("visibleApps").getString(0))
        if(sharing=="once")assertTrue(offer.getString("text").contains("model"))
      }
    }
  }

  @Test fun anExistingWindowCannotMoveAnIsolatedTaskOrUnrelatedPlan(){
    for(setup in listOf(root,module)){
      assertNull(direct(setup,primary=null))
      assertNull(direct(setup,primary="other.app"))
      assertNull(direct(setup,preference="background"))
      assertNull(direct(setup,GoalPlan(listOf(step.copy(surface="background")))))
      assertNull(direct(setup,GoalPlan(listOf(step,step))))
      assertNull(direct(setup,GoalPlan(listOf(GoalStep("phone","clock","timers"))),apps[1].packageId))
    }
    val isolated=checkNotNull(direct(basic,preference="background"))
    assertFalse(isolated.has("visibleApps"))
    val disabled=checkNotNull(direct(module.copy(controls=false)))
    assertEquals("prepareTask",disabled.getJSONObject("action").getString("kind"))
    assertEquals("CONTROLS",disabled.getString("setupStep"))
  }

  @Test fun continuationNeedsOneReadyReadAndItsOriginalTicket(){
    val main=checkNotNull(MainReadWindow.bind(ticket,prior))
    assertTrue(main.matches(ticket,listOf(goal)))
    assertFalse(main.matches(ticket.copy(token="other"),listOf(goal)))
    assertFalse(main.matches(ticket,listOf(goal,goal)))
    assertFalse(main.matches(ticket,listOf(goal.copy(destination="open"))))
    assertFalse(main.matches(ticket,listOf(goal.copy(app=apps[1]))))
    assertNull(MainReadWindow.bind(ticket,null))
    assertNull(MainReadWindow.bind(ticket,prior.copy(id=-1)))
    assertNull(MainReadWindow.bind(ticket,prior.copy(app="other")))
    assertNull(MainReadWindow.bind(ticket.copy(step="RECONNECT"),prior))
    assertNull(MainReadWindow.bind(ticket.copy(sharing=""),prior))
    assertNull(MainReadWindow.bind(ticket.copy(visibleApps=listOf(prior.app,prior.app)),prior))
    assertNull(MainReadWindow.bind(ticket.copy(messagePackage=prior.app),prior))
  }

  @Test fun assistantMayLeaveButTheAppWindowAndAuthorizationMustStillMatch(){
    val main=checkNotNull(MainReadWindow.bind(ticket,prior))
    fun state(allowed:Boolean=true,active:String?=prior.app,id:Int?=17,focused:Int?=17,age:Long=80)=
      main.state(allowed,"kivio",active,id,focused,age)
    assertEquals(MainReadWindow.State.WAIT,state(active="kivio",id=84,focused=null))
    assertEquals(MainReadWindow.State.WAIT,state(active=null,id=null,focused=null))
    assertEquals(MainReadWindow.State.WAIT,state(focused=null))
    assertEquals(MainReadWindow.State.READ,state())
    assertEquals(MainReadWindow.State.STOP,state(allowed=false))
    assertEquals(MainReadWindow.State.STOP,state(active="other"))
    assertEquals(MainReadWindow.State.STOP,state(id=42))
    assertEquals(MainReadWindow.State.STOP,state(focused=83))
    assertEquals(MainReadWindow.State.STOP,state(age=1801))
    assertEquals(MainReadWindow.State.STOP,state(age=-1))
  }
}
