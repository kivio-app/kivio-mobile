package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class SystemDisplayTest {
  @Test fun inFlightNotificationsCoalesceWithoutDroppingTheLastUpdate(){
    val queue=SystemDisplayModule.Probes()
    assertTrue(queue.offer())
    assertFalse(queue.offer())
    assertTrue(queue.next())
    repeat(4){assertFalse(queue.offer())}
    assertTrue(queue.next())
    assertFalse(queue.next())
    assertTrue(queue.offer())
    assertTrue(queue.next())
    assertFalse(queue.next())
  }

  @Test fun expiryAppliesToBothChallengeRotationAndAcceptance(){
    val link=DisplayBinding<String,Any>("module")
    val first=checkNotNull(link.challenge(10))
    assertFalse(link.matches(first,9))
    assertNull(link.challenge(5009))
    assertTrue(link.matches(first,5009))
    assertFalse(link.accept(first,5010,Any()))
    val next=checkNotNull(link.challenge(5010))
    link.failed(first)
    assertFalse(link.accept(first,5011,Any()))
    assertTrue(link.accept(next,5011,Any()))
    assertFalse(link.accept(next,5012,Any()))
    assertNull(link.challenge(12000))
  }

  @Test fun aClosedServiceCannotPublishOrInvalidateItsReplacement(){
    val old=DisplayBinding<String,Any>("module")
    val stale=checkNotNull(old.challenge(1))
    old.clear(close=true)
    assertNull(old.challenge(2))
    assertFalse(old.accept(stale,2,Any()))
    assertFalse(old.scoped)
    val link=DisplayBinding<String,Any>("module")
    val first=Any()
    assertTrue(link.accept(checkNotNull(link.challenge(3)),4,first))
    assertSame(first,link.clear())
    assertFalse(link.scoped)
    val replacement=Any()
    assertTrue(link.accept(checkNotNull(link.challenge(5)),6,replacement))
    link.lost(first)
    assertSame(replacement,link.host)
    link.lost(replacement)
    assertNull(link.host)
    assertNotNull(link.challenge(7))
  }

  @Test fun onlyTheCurrentLostWorkerMayTriggerOneBoundedScopeRecheck(){
    val link=DisplayBinding<String,Any>("module")
    val old=Any()
    val newer=Any()
    val checks=mutableListOf<String>()
    fun verify(service:String){
      assertFalse(Thread.holdsLock(link))
      assertNull(link.host)
      checks+=service
    }
    assertTrue(link.accept(checkNotNull(link.challenge(0)),1,old))
    link.disconnected(old,2,::verify)
    assertEquals(listOf("module"),checks)
    assertTrue(link.accept(checkNotNull(link.challenge(3)),4,newer))
    link.disconnected(old,5,::verify)
    assertSame(newer,link.host)
    link.disconnected(newer,6,::verify)
    assertNull(link.host)
    assertEquals(1,checks.size)
    assertTrue(link.accept(checkNotNull(link.challenge(10)),11,newer))
    link.disconnected(newer,5002,::verify)
    assertEquals(2,checks.size)
    assertTrue(link.accept(checkNotNull(link.challenge(5003)),5004,newer))
    link.clear(close=true)
    link.disconnected(newer,12000,::verify)
    assertEquals(2,checks.size)
  }

  @Test fun aBusyWorkerCanFinishItsLastHeartbeatBeforeTheNextLease(){
    val tickets=mutableListOf<String>()
    var now=0L
    var accepted=0
    assertTrue(SystemDisplay.requestLease("one",{true},{
      tickets.add(it)
      if(now<400L)SystemDisplayModule.BUSY else SystemDisplayModule.ACCEPTED.also{accepted++}
    },{now},{now+=it}))
    assertTrue(tickets.size>1 && tickets.all{it=="one"})
    assertEquals(1,accepted)
    assertTrue(now in 400L..900L)
  }

  @Test fun aCachedWorkerCannotReceiveAnotherLeaseAfterScopeLoss(){
    for(failed in listOf(false,true)){
      val link=DisplayBinding<String,Any>("module")
      val worker=Any()
      assertTrue(link.accept(checkNotNull(link.challenge(1)),2,worker))
      val retired=mutableListOf<Any>()
      assertTrue(link.checkScope(worker,{it=="module"},{retired.add(it)}))
      assertFalse(link.checkScope(worker,{if(failed)error("disconnected") else false},{retired.add(it)}))
      assertEquals(listOf(worker),retired)
      assertFalse(link.scoped)
      assertNull(link.host)
      assertFalse(link.checkScope(worker,{error("stale")},{fail()}))
    }
  }

  @Test fun aDelayedScopeResultCannotAffectANewWorker(){
    for(granted in listOf(false,true)){
      val link=DisplayBinding<String,Any>("module")
      val old=Any()
      val fresh=Any()
      assertTrue(link.accept(checkNotNull(link.challenge(1)),2,old))
      assertFalse(link.checkScope(old,{
        assertFalse(Thread.holdsLock(link))
        link.lost(old)
        assertTrue(link.accept(checkNotNull(link.challenge(3)),4,fresh))
        granted
      },{fail()}))
      assertSame(fresh,link.host)
      assertTrue(link.scoped)
    }
  }

  @Test fun missingUnknownOrLostRepliesNeverRetry(){
    for(result in listOf(0,-1,37,null)){
      var attempts=0
      assertFalse(SystemDisplay.requestLease("one",{true},{
        attempts++
        result?:error("lost reply")
      },{0L},{fail()}))
      assertEquals(1,attempts)
    }
  }

  @Test fun cancellationRebindingAndTimeoutStopEvenAnExplicitBusyRetry(){
    for(reason in listOf("cancel","rebind","timeout","busy")){
      val link=DisplayBinding<String,Any>("module")
      val worker=Any()
      assertTrue(link.accept(checkNotNull(link.challenge(0)),0,worker))
      var live=true
      var attempts=0
      var now=0L
      assertFalse(SystemDisplay.requestLease("one",{live && link.host===worker},{
        attempts++
        SystemDisplayModule.BUSY
      },{now},{
        now+=it
        when(reason){
          "cancel"->live=false
          "rebind"->link.clear(close=true)
          "timeout"->now+=1000
          else->Unit
        }
      }))
      if(reason=="busy")assertTrue(attempts in 2..5 && now<=900)
      else assertEquals(1,attempts)
    }
  }
}
