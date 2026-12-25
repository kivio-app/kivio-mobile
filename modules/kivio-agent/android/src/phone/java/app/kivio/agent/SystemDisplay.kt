package app.kivio.agent

import android.os.Build
import android.os.IBinder
import android.os.Parcel
import android.os.SystemClock
import io.github.libxposed.service.XposedService
import java.util.UUID
import java.util.concurrent.Executors

/** One binding owns its pending challenge and its worker, even if the next
 * binding receives the same system Binder again. No IPC under this lock. */
internal class DisplayBinding<S:Any,H:Any>(val service:S) {
  private val probes=SystemDisplayModule.Probes()
  fun offerProbe()=probes.offer()
  fun nextProbe()=probes.next()
  private var closed=false
  private var pending:String?=null
  private var since=0L
  private var lastReconnect:Long?=null
  @Volatile var host:H?=null
    private set
  @Volatile var scoped=false
    private set

  @Synchronized fun clear(close:Boolean=false):H? {
    if(close)closed=true
    scoped=false
    pending=null
    return host.also{host=null}
  }
  @Synchronized fun challenge(now:Long):String? {
    if(closed)return null
    scoped=true
    if(host!=null || pending!=null && now-since in 0L until TTL)return null
    since=now
    return UUID.randomUUID().toString().also{pending=it}
  }
  @Synchronized fun matches(nonce:String,now:Long)=scoped && nonce==pending && now-since in 0L until TTL
  @Synchronized fun failed(nonce:String){if(nonce==pending)pending=null}
  @Synchronized fun accept(nonce:String,now:Long,worker:H):Boolean {
    if(!matches(nonce,now))return false
    pending=null
    host=worker
    return true
  }
  @Synchronized fun lost(worker:H){if(host===worker)host=null}
  // The module service can remain bound after losing just its display worker.
  // Recheck its scope once before suggesting another backend. Never retry a
  // lease, launch or gesture here, and never do IPC under the binding lock.
  fun disconnected(worker:H,now:Long,recheck:(S)->Unit){
    synchronized(this){
      if(host!==worker)return
      host=null
      if(closed || !scoped || lastReconnect?.let{now-it in 0L until TTL}==true)return
      lastReconnect=now
    }
    recheck(service)
  }
  // A live Binder is not proof the user still selected the system scope.
  // Read it on the display worker, outside the binding lock. A delayed
  // negative reply must never clear a newer host.
  fun checkScope(worker:H,approved:(S)->Boolean,release:(H)->Unit):Boolean {
    if(host!==worker || !scoped)return false
    val allowed=runCatching{approved(service)}.getOrDefault(false)
    synchronized(this){
      if(host!==worker || !scoped)return false
      if(allowed)return true
      clear()
    }
    release(worker)
    return false
  }
  private companion object { const val TTL=5000L }
}

internal object SystemDisplay {
  private val io = Executors.newSingleThreadExecutor { Thread(it,"display-connection").apply { isDaemon=true } }
  @Volatile private var binding:DisplayBinding<XposedService,Worker>?=null
  val connected get()=binding?.service
  val scoped get()=binding?.scoped==true
  val ready get()=binding?.let{it.scoped && it.host?.binder?.isBinderAlive==true}==true

  private class Worker(val binder:IBinder):IBinder.DeathRecipient {
    override fun binderDied(){binding?.disconnected(this,SystemClock.elapsedRealtime(),::probe)}
    fun unlink(){runCatching{binder.unlinkToDeath(this,0)}}
  }

  fun bind(service:XposedService){
    val retired=synchronized(this){
      if(connected===service)null else {
        val old=binding?.clear(close=true)
        binding=DisplayBinding(service)
        old
      }
    }
    retired?.unlink()
    probe(service)
  }
  fun unbind(service:XposedService):Boolean {
    val retired=synchronized(this){
      if(connected!==service)return false
      binding?.clear(close=true).also{binding=null}
    }
    retired?.unlink()
    return true
  }
  fun probe(service:XposedService){
    if(Build.VERSION.SDK_INT<34)return
    val link=binding?.takeIf{it.service===service}?:return
    if(!link.offerProbe())return
    io.execute {
      while(link.nextProbe()){
        if(link!==binding)return@execute
        val approved=runCatching{"system" in service.scope}.getOrDefault(false)
        if(!approved){link.clear()?.unlink();continue}
        link.host?.takeUnless{it.binder.isBinderAlive}?.let{link.lost(it)}
        val challenge=link.challenge(SystemClock.elapsedRealtime())?:continue
        val sent=runCatching { service.getRemotePreferences(SystemDisplayModule.GROUP).edit()
          .putString(SystemDisplayModule.KEY,challenge).commit() }.getOrDefault(false)
        if(!sent)link.failed(challenge)
      }
    }
  }

  fun accept(uid:Int,nonce:String?,binder:IBinder?):Boolean{
    val link=binding?:return false
    if(uid!=android.os.Process.SYSTEM_UID || nonce==null || binder==null || !binder.isBinderAlive ||
       !link.matches(nonce,SystemClock.elapsedRealtime()))return false
    val worker=Worker(binder)
    if(runCatching{binder.linkToDeath(worker,0)}.isFailure){link.failed(nonce);return false}
    if(!link.accept(nonce,SystemClock.elapsedRealtime(),worker) || !binder.isBinderAlive){
      link.lost(worker)
      worker.unlink()
      return false
    }
    return true
  }

  fun open(ticket:String,stillCurrent:()->Boolean):Boolean {
    val link=binding?:return false
    val worker=link.host?:return false
    val current={stillCurrent() && link===binding && link.scoped && link.host===worker && worker.binder.isBinderAlive}
    return requestLease(ticket,current,{ key ->
      if(link.checkScope(worker,{"system" in it.scope},Worker::unlink) && current())send(worker.binder,key) else 0
    })
  }

  private fun send(connection:IBinder,ticket:String):Int {
    val data=Parcel.obtain()
    val reply=Parcel.obtain()
    return try {
      data.writeInterfaceToken(SystemDisplayModule.INTERFACE)
      data.writeString(ticket)
      if(!connection.transact(IBinder.FIRST_CALL_TRANSACTION,data,reply,0) || reply.dataAvail()<4)return 0
      reply.readException()
      when(reply.dataAvail()){
        0->SystemDisplayModule.ACCEPTED // Earlier modules only wrote writeNoException().
        4->reply.readInt()
        else->0
      }
    } finally { data.recycle(); reply.recycle() }
  }

  // The previous lease can still be waiting for its 400 ms heartbeat.
  // Only an explicit BUSY means no worker received this ticket.
  internal fun requestLease(ticket:String,current:()->Boolean,send:(String)->Int,
                            now:()->Long=SystemClock::elapsedRealtime,wait:(Long)->Unit=Thread::sleep):Boolean {
    val start=now()
    try{
      for(delay in longArrayOf(0,80,160,240,240)){
        if(delay>0){
          if(!current() || now()-start+delay>900L)return false
          wait(delay)
        }
        if(!current() || now()-start !in 0L..900L)return false
        when(send(ticket)){
          SystemDisplayModule.ACCEPTED->return true
          SystemDisplayModule.BUSY->continue
          else->return false
        }
      }
    }catch(_:InterruptedException){Thread.currentThread().interrupt()}
    catch(_:Exception){return false}
    return false
  }
}
