package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class TaskPolicyTest {
  private val fresh=TaskSetup(true,false,false,"absent",false,false)

  @Test fun requestOnlyTheNextMissingPermission() {
    assertEquals(SetupStep.UNSUPPORTED, fresh.copy(supported=false).step)
    assertEquals(SetupStep.GET_SERVICE, fresh.step)
    assertEquals(SetupStep.START_SERVICE, fresh.copy(service="stopped").step)
    assertEquals(SetupStep.LINK, fresh.copy(service="ready").step)
    val linked=fresh.copy(service="authorized")
    assertEquals(SetupStep.CONTROLS, linked.step)
    assertEquals(SetupStep.RECONNECT, linked.copy(controlsEnabled=true).step)
    assertEquals(SetupStep.READY, linked.copy(controlsEnabled=true,controls=true,notifications=true).step)
    assertEquals(SetupStep.NOTIFICATIONS, linked.copy(controls=true).step)
    assertEquals(SetupStep.READY, linked.copy(controls=true, notifications=true).step)
  }

  @Test fun useExistingAuthorizationBeforeRequestingAnother() {
    val rooted=fresh.copy(rootAvailable=true,controls=true,notifications=true)
    assertEquals(SetupStep.ROOT, rooted.step)
    assertEquals(SetupStep.READY, rooted.copy(rootConfigured=true).step)
    assertEquals(SetupStep.LINK, rooted.copy(service="ready").step)
    val linked=rooted.copy(service="authorized")
    assertFalse(linked.useRoot)
    assertEquals(SetupStep.READY, linked.step)
  }

  @Test fun systemHostRequiresHandshakeAndRetainsTheControlAndNotificationChecks(){
    val available=fresh.copy(systemDisplay=true)
    assertEquals("",fresh.availableMode)
    assertEquals("lsposed",available.availableMode)
    assertEquals(SetupStep.CONTROLS,available.step)
    assertEquals(SetupStep.NOTIFICATIONS,available.copy(controls=true).step)
    assertEquals(SetupStep.READY,available.copy(controls=true,notifications=true).step)
    assertEquals("root",fresh.copy(service="authorized",rootConfigured=true).availableMode)
    assertEquals("root",fresh.copy(rootConfigured=true).availableMode)
  }
  @Test fun foregroundControlsDoNotDependOnPrivilegedBackendsOrNotificationPermission(){
    for(service in listOf("absent","ready","stopped","authorized")){
      val current=fresh.copy(service=service,controls=true,rootAvailable=true,systemDisplay=true)
      assertEquals("lsposed",current.availableMode)
      assertEquals("root",current.copy(rootConfigured=true).availableMode)
      assertEquals(SetupStep.NOTIFICATIONS,current.step)
      assertEquals(SetupStep.READY,current.visibleStep)
      assertEquals(SetupStep.READY,current.copy(supported=false,systemDisplay=false).visibleStep)
      assertEquals(SetupStep.RECONNECT,current.copy(controls=false,controlsEnabled=true).visibleStep)
    }
  }
  @Test fun shellDoesNotOverrideAnExistingRootReceiptEvenWhenSuIsHidden(){
    for(service in listOf("absent","stopped","ready","authorized")){
      for(visible in listOf(false,true)){
        val existing=fresh.copy(rootConfigured=true,rootAvailable=visible,service=service,controls=true,notifications=true)
        assertEquals(SetupStep.READY,existing.step)
        assertEquals("root",existing.mode)
        assertEquals("root",existing.copy(systemDisplay=true).availableMode)
        assertEquals(SetupStep.CONTROLS,existing.copy(controls=false).step)
        assertEquals(SetupStep.NOTIFICATIONS,existing.copy(notifications=false).step)
      }
    }
    assertEquals("shizuku",fresh.copy(rootAvailable=true,service="authorized").availableMode)
  }
  @Test fun aLateFrameworkHandshakeOrVerifiedRootWinsBeforeTheLeaseOnly(){
    assertEquals("root",DisplayAuthority.beforeLease("shizuku",true,true,true))
    assertEquals("lsposed",DisplayAuthority.beforeLease("shizuku",true,false,true))
    assertEquals("root",DisplayAuthority.beforeLease("shizuku",false,true,true))
    assertEquals("root",DisplayAuthority.beforeLease("lsposed",false,true,false))
    assertNull(DisplayAuthority.beforeLease("lsposed",false,false,true))
    assertNull(DisplayAuthority.beforeLease("root",false,false,true))
    assertNull(DisplayAuthority.beforeLease("shizuku",false,false,false))
    assertNull(DisplayAuthority.beforeLease("unknown",true,true,true))
    assertEquals("adb",DisplayAuthority.beforeLease("adb",true,true,true))
    assertTrue(DisplayAuthority.recoverFramework("root",-1,-1,false,true))
    assertFalse(DisplayAuthority.recoverFramework("root",122,-1,false,true))
    assertFalse(DisplayAuthority.recoverFramework("root",-1,3,false,true))
    assertFalse(DisplayAuthority.recoverFramework("root",-1,-1,true,true))
    assertFalse(DisplayAuthority.recoverFramework("root",-1,-1,false,false))
    assertFalse(DisplayAuthority.recoverFramework("lsposed",-1,-1,false,true))
    assertFalse(DisplayAuthority.recoverFramework("shizuku",-1,-1,false,true))
    assertFalse(DisplayAuthority.allows("root",2000))
  }
  @Test fun leaseOwnerCannotBeSwappedAcrossBackends(){
    val uids=listOf(0,1000,2000,10001,101000,-1)
    fun allowed(mode:String)=uids.filter{DisplayAuthority.allows(mode,it)}
    assertEquals(listOf(1000),allowed("lsposed"))
    assertEquals(listOf(0),allowed("root"))
    assertEquals(listOf(0,2000),allowed("shizuku"))
    assertEquals(listOf(2000),allowed("adb"))
    assertTrue(allowed("").isEmpty())
  }

  @Test fun displayActionsUseOnlyTheServiceThatOwnsTheLease(){
    for(mode in listOf("root","adb"))
      assertTrue(DisplayAuthority.serviceAvailable(mode,{error("unrelated")},{error("unrelated")}))
    assertFalse(DisplayAuthority.serviceAvailable("unknown",{true},{true}))
    for(mode in listOf("lsposed","shizuku")){
      var connected=true
      fun live()=DisplayAuthority.serviceAvailable(mode,
        {check(mode=="lsposed");connected},{check(mode=="shizuku");connected})
      assertTrue(live())
      assertEquals(DisplayTasks.STALE,DisplayAuthority.lockState(3,::live){connected=false;true})
      assertFalse(live())
      assertEquals(DisplayTasks.STALE,DisplayAuthority.lockState(3,::live){error("disconnected")})
    }
  }

  @Test fun consentIsBoundToTheTaskAndProfile() {
    val grant=TaskConsent()
    grant.allow("one",false)
    assertTrue(grant.text("one"))
    assertFalse(grant.images("one"))
    assertFalse(grant.text("another"))
    grant.allow("one",true)
    assertTrue(grant.images("one"))
    assertFalse(grant.images("another"))
    grant.clear()
    assertFalse(grant.text("one"))
    assertFalse(grant.images("one"))
  }

  @Test fun withdrawingAccessDoesNotTurnLocalControlIntoAnAuthorizationPrompt(){
    fun change(id:String,pending:Boolean,text:Boolean=false,summary:String="")=
      DisplayRevocation.resolve(id,"reader",summary,pending,text)
    assertEquals(DisplayRevocation.LOCAL,change("reader",false))
    assertEquals(DisplayRevocation.LOCAL,change("reader",false,true))
    assertEquals(DisplayRevocation.LOCAL,change("other",true))
    assertEquals(DisplayRevocation.PAUSE,change("reader",true,true))
    assertEquals(DisplayRevocation.ASK,change("reader",true))
  }

  @Test fun summaryStopsUsingEitherProviderAfterRevocationEvenWhilePaused(){
    fun change(id:String,pending:Boolean)=DisplayRevocation.resolve(id,"reader","chat",pending,true)
    for(pending in listOf(true,false)){
      assertEquals(DisplayRevocation.KEEP_RESULT,change("chat",pending))
      assertEquals(DisplayRevocation.KEEP_RESULT,change("reader",pending))
      assertEquals(DisplayRevocation.LOCAL,change("other",pending))
    }
  }

  @Test fun hideLongNumbersWithoutHidingClockValues() {
    val page=ObservedPage("clock",1,emptyList(),listOf("行程 14:30"))
    assertFalse(ScreenPrivacy.shouldHideImage(page))
    assertTrue(ScreenPrivacy.shouldHideImage(page.copy(blocked=true)))
    for(number in listOf("6222 1111 2222 3333","12345678901234567X","1234-1234-1234-1234")) {
      val message="行程 14:30 · $number"
      assertEquals("行程 14:30 · [号码已隐藏]",ScreenPrivacy.scrub(message))
      assertTrue(ScreenPrivacy.shouldHideImage(page.copy(text=listOf(message))))
    }
  }
}
