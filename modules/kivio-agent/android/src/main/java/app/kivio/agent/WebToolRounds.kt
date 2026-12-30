package app.kivio.agent

import java.util.concurrent.CancellationException
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** One blocking caller per objective. Each caller retires its index in finally. */
internal class WebToolRounds(size:Int,private val run:(Map<Int,String>)->Map<Int,String>){
  private class Round {
    val observations=sortedMapOf<Int,String>()
    var running=false
    var result:Result<Map<Int,String>>?=null
  }
  private val lock=ReentrantLock()
  private val changed=lock.newCondition()
  private val active=(0 until size).toMutableSet()
  private var current=Round()
  private var cancelled=false

  private fun checkActive(index:Int){
    if(cancelled || index !in active)throw CancellationException()
  }

  fun submit(index:Int,observation:String):String{
    val batch=lock.withLock{
      checkActive(index)
      val round=current
      check(index !in round.observations)
      round.observations[index]=observation
      while(round.running || round.observations.size<active.size){
        try{changed.await()}catch(e:InterruptedException){
          done(index)
          Thread.currentThread().interrupt()
          throw CancellationException().apply{initCause(e)}
        }
        checkActive(index)
        round.result?.let{return it.getOrThrow()[index].orEmpty()}
      }
      round.running=true
      round
    }
    // The batch is sealed. Never hold the lock while the caller runs the
    // model, so cancellation can release the other workers immediately.
    val result=runCatching{run(batch.observations.toMap()).toMap()}
    lock.withLock{
      batch.result=result
      current=Round()
      changed.signalAll()
      checkActive(index)
    }
    return result.getOrThrow()[index].orEmpty()
  }

  fun done(index:Int)=lock.withLock{
    if(!active.remove(index))return@withLock
    if(!current.running)current.observations.remove(index)
    changed.signalAll()
  }

  fun cancel()=lock.withLock{
    cancelled=true
    changed.signalAll()
  }
}
