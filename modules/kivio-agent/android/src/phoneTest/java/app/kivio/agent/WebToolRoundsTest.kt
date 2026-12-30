package app.kivio.agent

import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class WebToolRoundsTest {
  private fun workers(test:(ExecutorService)->Unit){
    val pool=Executors.newFixedThreadPool(4){Thread(it).apply{isDaemon=true}}
    try{test(pool)}finally{pool.shutdownNow()}
  }
  private fun <T> Future<T>.await():T=get(3,TimeUnit.SECONDS)

  @Test fun orderedBatchesKeepIndicesAcrossMissingRepliesAndRetiredWorkers()=workers{pool->
    val seen=mutableListOf<List<Int>>()
    val rounds=WebToolRounds(3){input->
      seen.add(input.keys.toList())
      input.filterKeys{it!=1}.mapValues{"answer "+it.value} + (99 to "unrequested")
    }
    val jobs=listOf(2,1,0).map{index->pool.submit<List<String>>{
      try{
        List(index+1){turn->rounds.submit(index,"$index/$turn")}
      }finally{rounds.done(index)}
    }}
    assertEquals(listOf("answer 2/0","answer 2/1","answer 2/2"),jobs[0].await())
    assertEquals(listOf("",""),jobs[1].await())
    assertEquals(listOf("answer 0/0"),jobs[2].await())
    assertEquals(listOf(listOf(0,1,2),listOf(1,2),listOf(2)),seen)
  }

  @Test fun retiringBeforeSubmissionCanCompleteAnOutstandingBatch()=workers{pool->
    val rounds=WebToolRounds(2){input->assertEquals(mapOf(1 to "ready"),input);input}
    val job=pool.submit<String>{rounds.submit(1,"ready")}
    rounds.done(0)
    rounds.done(0)
    assertEquals("ready",job.await())
  }

  @Test fun aFailedCallReachesEveryWorkerAndCannotLeakIntoTheNextRound()=workers{pool->
    val failure=IOException("unavailable")
    var calls=0
    val rounds=WebToolRounds(2){input->if(++calls==1)throw failure else input}
    val jobs=(0..1).map{index->pool.submit<String>{
      assertSame(failure,runCatching{rounds.submit(index,"first")}.exceptionOrNull())
      rounds.submit(index,"second $index")
    }}
    assertEquals(listOf("second 0","second 1"),jobs.map{it.await()})
    assertEquals(2,calls)
  }

  @Test fun cancellingAnIncompleteRoundDoesNotRunIt()=workers{pool->
    val rounds=WebToolRounds(3){error("incomplete round")}
    val started=CountDownLatch(2)
    val jobs=(0..1).map{index->pool.submit<Throwable?>{
      started.countDown()
      runCatching{rounds.submit(index,"ready")}.exceptionOrNull()
    }}
    assertTrue(started.await(3,TimeUnit.SECONDS))
    rounds.cancel()
    for(job in jobs)assertTrue(job.await() is CancellationException)
    assertThrows(CancellationException::class.java){rounds.submit(2,"late")}
  }

  @Test fun cancellationReleasesWaitersWhileTheModelIsStillRunning()=workers{pool->
    val entered=CountDownLatch(1)
    val release=CountDownLatch(1)
    val finished=CountDownLatch(1)
    val rounds=WebToolRounds(2){input->
      entered.countDown()
      release.await()
      input
    }
    val jobs=(0..1).map{index->pool.submit<Throwable?>{
      try{runCatching{rounds.submit(index,"ready")}.exceptionOrNull()}
      finally{finished.countDown()}
    }}
    try{
      assertTrue(entered.await(3,TimeUnit.SECONDS))
      pool.submit{rounds.cancel()}.await()
      assertTrue(finished.await(3,TimeUnit.SECONDS))
    }finally{release.countDown()}
    for(job in jobs)assertTrue(job.await() is CancellationException)
  }
}
