package app.kivio.agent

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Best effort learning only. The host holds its monitor while issuing or
 * revoking tickets. Never run overflow work on the reply thread. */
internal class BackgroundLearning(private val host:Any,private val capacity:Int=16) {
  private val worker=ThreadPoolExecutor(1,1,30,TimeUnit.SECONDS,ArrayBlockingQueue(capacity),{task->
    Thread(task,"kivio-learning").apply{isDaemon=true;priority=Thread.MIN_PRIORITY}
  },ThreadPoolExecutor.AbortPolicy()).apply{allowCoreThreadTimeOut(true)}
  var stamp=0L
    private set

  private val deferred=ArrayDeque<Runnable>()
  @Volatile private var resumeRequested=false

  // Host transitions and the defer decision use the same monitor. A busy
  // reply must not silently discard a valid hint, or publish it over an edit.
  fun resume()=synchronized(host){
    if(!resumeRequested && deferred.isNotEmpty()){
      resumeRequested=true
      try{worker.execute(::publishDeferred)}catch(_:RejectedExecutionException){
        // The queue is full. Its worker checks the same signal on exit.
      }
    }
  }

  private fun publishDeferred(){
    if(!resumeRequested)return
    val ready=synchronized(host){
      resumeRequested=false
      deferred.toList().also{deferred.clear()}
    }
    // Recheck each ticket and the host between writes. A new busy period
    // can defer an entry again without spinning on that same entry.
    ready.forEach{it.run()}
  }

  fun invalidate()=synchronized(host){
    stamp++
    worker.queue.clear()
    deferred.clear()
    resumeRequested=false
  }

  // Take the snapshot at dequeue time. Two completed workflows can be
  // submitted against the same revision and should both count, in order.
  fun <I:Any,O:Any> submit(ticket:Long,current:()->Boolean,snapshot:()->I?,
                           prepare:(I)->O?,publish:(I,O)->Unit):Boolean =
    submitWhenIdle(ticket,current,{false},snapshot,prepare,publish)

  fun <I:Any,O:Any> submitWhenIdle(ticket:Long,current:()->Boolean,busy:()->Boolean,snapshot:()->I?,
    prepare:(I)->O?,publish:(I,O)->Unit):Boolean {
    return try{
      worker.execute {
        try{
          val before=synchronized(host){if(ticket==stamp && current())snapshot() else null}?:return@execute
          val after=prepare(before)?:return@execute
          val commit=object:Runnable{
            override fun run(){
              try{
                synchronized(host){
                  if(ticket!=stamp || !current())return
                  if(!busy())publish(before,after)
                  else if(deferred.size<capacity)deferred.addLast(this)
                }
              }catch(_:Exception){ /* optional publication */ }
            }
          }
          commit.run()
        }catch(_:Exception){
          // A failed optional observation must not affect the saved answer
          // or prevent subsequent observations from being processed.
        }finally{publishDeferred()}
      }
      true
    }catch(_:RejectedExecutionException){false}
  }
}
