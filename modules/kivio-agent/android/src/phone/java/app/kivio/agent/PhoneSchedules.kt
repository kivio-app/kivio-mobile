package app.kivio.agent

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.util.AtomicFile
import java.io.File
import java.time.ZoneId
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/** Only one persistent wake-up. Android may batch it during idle periods.
 * Prompts, results, access tokens and provider URLs never go in job extras. */
internal object PhoneSchedules {
  private const val JOB=0x4B5619
  private const val CHANNEL="phone_schedules"
  private val io=Executors.newSingleThreadExecutor()
  private val runs=Executors.newSingleThreadExecutor()
  private val lock=Any()
  private var recovered=false
  @Volatile private var servicing:Batch?=null
  @Volatile private var active:ScheduledRead?=null
  internal class Batch {
    @Volatile var stopped=false
    @Volatile var current:ScheduledRead?=null
  }

  private class Store(context:Context) {
    private val file=AtomicFile(File(context.noBackupFilesDir,"schedules.json"))
    private val data=try { JSONArray(file.readFully().toString(Charsets.UTF_8)) }
      catch(e:java.io.FileNotFoundException){if(file.baseFile.exists())throw e else JSONArray()}
    val book=ScheduleBook(data)
    init {
      if(!recovered){
        if(book.recover())save()
        recovered=true
      }
    }
    fun save(){
      val bytes=data.toString().toByteArray()
      val output=file.startWrite()
      try{output.write(bytes);file.finishWrite(output)}
      catch(e:Exception){file.failWrite(output);throw e}
    }
  }

  private fun arm(context:Context,book:ScheduleBook,force:Boolean=false):Boolean {
    if(servicing!=null)return true
    val next=book.upcoming()
    val alarm=runCatching{ScheduleWake.schedule(context,next,force)}.getOrDefault(false)
    val backup=runCatching {
      val scheduler=context.getSystemService(JobScheduler::class.java)
      val pending=scheduler.getPendingJob(JOB)
      if(next==null){
        if(pending!=null)scheduler.cancel(JOB)
        return@runCatching true
      }
      if(!force && pending?.extras?.getLong("when")==next)return@runCatching true
      val delay=(next-System.currentTimeMillis()).coerceAtLeast(0L)
      val request=JobInfo.Builder(JOB,ComponentName(context,ScheduledRunService::class.java))
        .setExtras(PersistableBundle().apply{putLong("when",next)})
        .setPersisted(true).setMinimumLatency(delay+if(alarm)60000L else 0L).build()
      scheduler.schedule(request)==JobScheduler.RESULT_SUCCESS
    }.getOrDefault(false)
    return alarm || backup
  }

  /** Finish a short local read within the broadcast. Longer calls belong to
   * JobService so Android manages the network work and can ask it to stop. */
  fun wake(context:Context,done:()->Unit={}){
    io.execute{
      try{
        val local=synchronized(lock){
          if(active!=null || servicing!=null)return@synchronized null
          val store=Store(context)
          val book=store.book
          val now=System.currentTimeMillis()
          val at=book.upcoming()
          if(at==null || at>now){
            arm(context,book,true)
            return@synchronized null
          }
          if(book.nextKind()=="agent"){
            val scheduler=context.getSystemService(JobScheduler::class.java)
            val pending=scheduler.getPendingJob(JOB)
            if(pending?.extras?.getBoolean("urgent")!=true){
              val req=JobInfo.Builder(JOB,ComponentName(context,ScheduledRunService::class.java))
                .setExtras(PersistableBundle().apply{putLong("when",at);putBoolean("urgent",true)})
              if(android.os.Build.VERSION.SDK_INT>=31)req.setExpedited(true) else req.setOverrideDeadline(0)
              if(runCatching{scheduler.schedule(req.build())}.getOrNull()!=JobScheduler.RESULT_SUCCESS){
                // No expedited quota: retain (or restore) a regular job.
                val normal=JobInfo.Builder(JOB,ComponentName(context,ScheduledRunService::class.java))
                  .setPersisted(true).setExtras(PersistableBundle().apply{putLong("when",at)})
                scheduler.schedule(normal.build())
              }
            }
            return@synchronized null
          }
          val claim=book.claim(now,ZoneId.systemDefault())?:return@synchronized null
          store.save()
          ScheduledRead(context,claim).also{active=it}
        }
        if(local!=null)execute(context,local,true)
      }catch(_:Exception){ /* Keep the persisted backup. */ }
      finally{done()}
    }
  }

  fun resume(context:Context,zoneChanged:Boolean=false,force:Boolean=false,done:()->Unit={}) {
    io.execute{
      try{
        synchronized(lock){
          val store=Store(context)
          if(zoneChanged){
            store.book.rebase(System.currentTimeMillis(),ZoneId.systemDefault())
            store.save()
          }
          arm(context,store.book,force)
        }
      }catch(_:Exception){ /* Never replace an unreadable private file. The list exposes the error. */ }
      finally{done()}
    }
  }

  fun command(caller:Context,op:String,raw:String):String {
    // Open from the visible Activity so Back returns to this list even if the
    // system Settings app already owns a different task in Recents.
    val context=caller.applicationContext
    val body=JSONObject(raw)
    if(op=="exact" && android.os.Build.VERSION.SDK_INT>=31){
      val uri=android.net.Uri.fromParts("package",context.packageName,null)
      check(caller is android.app.Activity && !caller.isFinishing && !caller.isDestroyed)
      caller.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,uri))
    }
    val binding=if(op=="save" && body.optString("kind")=="agent"){
      val (chat,selector)=requireNotNull(ScheduledReads.sources(PhoneHost.get(context),body))
      require(chat.getString("model")==body.getString("model"))
      body.put("model",chat.getString("model"))
      ScheduledReads.binding(chat,selector)
    } else ""
    val now=System.currentTimeMillis()
    val zone=ZoneId.systemDefault()
    return synchronized(lock){
      val store=Store(context)
      val book=store.book
      when(op){
        "list","exact"->Unit
        "stop"->{
          val job=checkNotNull(active)
          check(job.claim.id==body.getString("id"))
          job.stop()
        }
        "run"->{
          check(active==null)
          val job=ScheduledRead(context,checkNotNull(book.claim(now,zone,body.getString("id"))))
          store.save()
          active=job
          runs.execute{execute(context,job,false)}
        }
        else->{
          book.command(op,body,now,zone,binding)
          store.save()
          if(op=="delete")context.getSystemService(NotificationManager::class.java).cancel("schedule-"+body.getString("id"),JOB)
        }
      }
      val armed=arm(context,book)
      JSONObject().put("items",book.view()).put("armed",armed).put("exact",ScheduleWake.exact(context)).toString()
    }
  }

  private fun execute(context:Context,job:ScheduledRead,notify:Boolean){
    val result=runCatching{job.execute()}.getOrElse{ ScheduleOutcome("failed",reason="execution") }
    synchronized(lock){
      val outcome=if(job.stopped)ScheduleOutcome("interrupted",reason="interrupted") else result
      try{
        val store=Store(context)
        if(store.book.complete(job.claim,outcome)){
          store.save()
          if(notify && !job.stopped)runCatching{report(context,job.claim,outcome)}
        }
        arm(context,store.book)
        if(servicing==null && (store.book.upcoming()?:Long.MAX_VALUE)<=System.currentTimeMillis())wake(context)
      }catch(_:Exception){recovered=false}
      finally{if(active===job)active=null}
    }
  }

  fun begin(context:Context,batch:Batch,done:()->Unit){
    servicing=batch
    runs.execute{
      try {
        // Yield to the OS between long jobs; missed repeats coalesce in claim().
        val end=android.os.SystemClock.elapsedRealtime()+150000L
        while(!batch.stopped && android.os.SystemClock.elapsedRealtime()<end){
          val job=synchronized(lock){
            if(batch.stopped || active!=null)return@synchronized null
            val store=Store(context)
            val claim=store.book.claim(System.currentTimeMillis(),ZoneId.systemDefault())?:return@synchronized null
            store.save()
            ScheduledRead(context,claim).also{active=it;batch.current=it}
          }?:break
          if(batch.stopped)job.stop()
          execute(context,job,true)
          batch.current=null
        }
      }catch(_:Exception){
        // A failed claim cannot be run. Leave the last complete file untouched.
        synchronized(lock){recovered=false}
      }finally{
        Handler(Looper.getMainLooper()).post{
          if(servicing===batch){
            servicing=null
            if(!batch.stopped)done()
            resume(context,force=true)
          }
        }
      }
    }
  }

  private fun report(context:Context,claim:ScheduleClaim,outcome:ScheduleOutcome) {
    val manager=context.getSystemService(NotificationManager::class.java)
    if(!manager.areNotificationsEnabled())return
    val en=context.englishUi()
    fun t(zh:String,other:String)=if(en)other else zh
    val title=t("定时任务","Schedules")
    manager.createNotificationChannel(NotificationChannel(CHANNEL,title,NotificationManager.IMPORTANCE_DEFAULT))
    val target=Intent(context,ScheduledResultActivity::class.java)
      .setData(android.net.Uri.fromParts("kivio-schedule",claim.id,null))
    val open=PendingIntent.getActivity(context,JOB,target,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val line=when{
      outcome.state=="review"->t("任务需要确认","Review required")
      outcome.state!="ok"->t("任务未完成，点按查看原因","Task incomplete. Tap for details.")
      claim.request.optString("kind")=="reminder"->claim.request.getString("prompt").take(140)
      claim.request.optString("kind")=="status"->t("手机状态已更新","Device status updated")
      else->t("任务已完成，点按查看结果","Task completed. Tap to view.")
    }
    val note=Notification.Builder(context,CHANNEL).setSmallIcon(R.drawable.kivio_status)
      .setContentTitle(title).setContentText(line).setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true).setContentIntent(open).build()
    manager.notify("schedule-"+claim.id,JOB,note)
  }
}

class ScheduledRunService:JobService() {
  private var work:PhoneSchedules.Batch?=null
  override fun onStartJob(params:JobParameters):Boolean{
    val batch=PhoneSchedules.Batch()
    work=batch
    PhoneSchedules.begin(applicationContext,batch){
      if(work===batch){work=null;jobFinished(params,false)}
    }
    return true
  }
  override fun onStopJob(params:JobParameters):Boolean{
    val batch=work?:return false
    work=null
    batch.stopped=true
    batch.current?.stop()
    return true
  }
}

class RescheduleReceiver:BroadcastReceiver(){
  override fun onReceive(context:Context,intent:Intent){
    if(intent.action==Intent.ACTION_MY_PACKAGE_REPLACED){
      runCatching{java.io.File(context.cacheDir,"phone-updates").deleteRecursively()}
      KivioVoiceService.checkBinding(context)
    }
    val result=goAsync()
    PhoneSchedules.resume(context.applicationContext,zoneChanged=intent.action==Intent.ACTION_TIMEZONE_CHANGED,
      force=true){result.finish()}
  }
}

class ScheduledResultActivity:Activity(){
  override fun onCreate(state:Bundle?){
    super.onCreate(state)
    try{Incoming.post(this,"",intent.data?.schemeSpecificPart.orEmpty(),"schedules")}finally{finish()}
  }
}
