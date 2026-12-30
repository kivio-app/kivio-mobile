package app.kivio.agent

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BackgroundLearningTest {
  private val host=Any()
  private val queue=BackgroundLearning(host,2)
  private fun CountDownLatch.awaitWork()=assertTrue("background operation timed out",await(5,TimeUnit.SECONDS))
  private fun drain(){
    val done=CountDownLatch(1)
    assertTrue(queue.submit(queue.stamp,{true},{Unit},{Unit},{_,_->done.countDown()}))
    done.awaitWork()
  }

  @Test fun aBusyTurnDefersPublicationButRevocationAndExplicitEditsStillWin(){
    for(scenario in listOf("idle","revoked","edited")){
      val published=AtomicInteger()
      var busy=true
      var current=true
      assertTrue(queue.submitWhenIdle(queue.stamp,{current},{busy},{1},{it},{_,_->published.incrementAndGet()}))
      drain()
      assertEquals(0,published.get())
      synchronized(host){
        if(scenario=="revoked")queue.invalidate()
        if(scenario=="edited")current=false
        busy=false
        queue.resume()
        queue.resume()
      }
      drain()
      assertEquals(scenario,if(scenario=="idle")1 else 0,published.get())
    }
  }

  @Test fun resumingWithAFullWorkerQueueKeepsDeferredResultsInOrder(){
    val published=mutableListOf<Int>()
    val started=CountDownLatch(1)
    val release=CountDownLatch(1)
    val processed=CountDownLatch(2)
    var busy=true
    repeat(2){n->
      assertTrue(queue.submitWhenIdle(queue.stamp,{true},{busy},{n},{it},{_,value->published.add(value)}))
    }
    try{
      // This job starts only once both publications have been deferred.
      assertTrue(queue.submit(queue.stamp,{true},{Unit},{
        started.countDown()
        release.awaitWork()
      },{_,_->}))
      started.awaitWork()
      repeat(2){
        assertTrue(queue.submit(queue.stamp,{true},{Unit},{Unit},{_,_->processed.countDown()}))
      }
      synchronized(host){
        busy=false
        queue.resume()
        queue.resume()
        assertTrue(published.isEmpty())
      }
    }finally{release.countDown()}
    processed.awaitWork()
    drain()
    assertEquals(listOf(0,1),published)
  }

  @Test fun delayedWorkHoldsNeitherTheHostMonitorNorTheReplyThread(){
    val started=CountDownLatch(1)
    val release=CountDownLatch(1)
    val worker=AtomicReference<Thread>()
    val caller=Thread.currentThread()
    val wrote=AtomicInteger()
    try{
      synchronized(host){
        assertTrue(queue.submit(queue.stamp,{true},{1},{
          worker.set(Thread.currentThread())
          started.countDown()
          release.awaitWork()
          it
        },{_,_->wrote.incrementAndGet()}))
      }
      started.awaitWork()
      assertNotSame(caller,worker.get())
      synchronized(host){
        assertEquals(1L,release.count)
        assertEquals(0,wrote.get())
        queue.invalidate()
      }
    }finally{release.countDown()}
    drain()
    assertEquals(0,wrote.get())
  }

  @Test fun consecutiveVerifiedRunsReadTheLatestBookAndEmitJustOneTemplate(){
    val done=CountDownLatch(3)
    var raw=MobileSkills.empty().toString()
    val ticket=queue.stamp
    val methods=listOf("battery","storage")
    synchronized(host){
      repeat(3){
        assertTrue(queue.submit(ticket,{true},{raw},{before->
          MobileSkills.learn(JSONObject(before),methods)?.toString()
        },{before,next->
          assertEquals(raw,before)
          raw=next
          done.countDown()
        }))
      }
    }
    done.awaitWork()
    val book=JSONObject(raw)
    assertEquals(3,book.getJSONArray("patterns").getJSONObject(0).getInt("count"))
    assertEquals(1,book.getJSONArray("custom").length())
    assertNotNull(MobileSkills.reusable(book,methods))
    assertFalse(raw.contains("recordId"))
  }

  @Test fun withdrawingAnInFlightFailurePreservesThePreviouslyVerifiedMethod(){
    val scope="""["profile","","project"]"""
    val plan=GoalPlan(listOf(GoalStep("phone","Exhibit","inspect","查看开放时间")))
    val method=MobileSkills.recipe(plan)
    fun session(book:JSONObject)=checkNotNull(AppReading.prepare(book,plan,"lookup.hours","demo.exhibit",1L){"a".repeat(64)})
    var book=checkNotNull(MobileSkills.learningBook(null,scope))
    repeat(2){index->
      val route=session(book)
      route.step("scroll_down")
      book=checkNotNull(MobileSkills.learn(book,method))
      assertTrue(route.record(book,"completed-$index",true))
    }
    val route=session(book)
    checkNotNull(route.offer(book,emptyMap())).selected("scroll_down",4)
    route.step("scroll_down")
    assertTrue(route.followed)
    val prepared=CountDownLatch(1)
    val release=CountDownLatch(1)
    try{
      assertTrue(queue.submit(queue.stamp,{true},{book.toString()},{raw->
        val copy=JSONObject(raw)
        if(route.record(copy,"incomplete",false))prepared.countDown()
        release.awaitWork()
        copy
      },{_,next->book=next}))
      prepared.awaitWork()
      queue.invalidate()
    }finally{release.countDown()}
    drain()
    assertTrue(AppReading.ready(book))
    assertNotNull(session(book).hint(book))
  }

  @Test fun changedOwnerOrConsentAndInvalidTicketsCannotWrite(){
    var allowed=true
    val writes=AtomicInteger()
    val starts=AtomicInteger()
    val old=queue.stamp
    queue.invalidate()
    assertTrue(queue.submit(old,{true},{starts.incrementAndGet()},{it},{_,_->writes.incrementAndGet()}))
    assertTrue(queue.submit(queue.stamp,{allowed},{1},{
      synchronized(host){allowed=false}
      it
    },{_,_->writes.incrementAndGet()}))
    drain()
    assertEquals(0,starts.get())
    assertEquals(0,writes.get())
  }

  @Test fun noInlineExecutionOnOverflowAndFailuresDoNotPoisonTheQueue(){
    val started=CountDownLatch(1)
    val release=CountDownLatch(1)
    val processed=CountDownLatch(2)
    val leaked=AtomicInteger()
    try{
      assertTrue(queue.submit(queue.stamp,{true},{1},{
        started.countDown()
        release.awaitWork()
        if(it==1)error("optional hint failed")
        it
      },{_,_->leaked.incrementAndGet()}))
      started.awaitWork()
      repeat(2){
        assertTrue(queue.submit(queue.stamp,{true},{1},{it},{_,_->processed.countDown()}))
      }
      assertFalse(queue.submit(queue.stamp,{true},{1},{leaked.incrementAndGet()},{_,_->leaked.incrementAndGet()}))
    }finally{release.countDown()}
    processed.awaitWork()
    assertEquals(0,leaked.get())
  }
}
