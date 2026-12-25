package app.kivio.agent

import android.app.*
import android.content.*
import android.os.*

/** Only the explicit stop action cancels a turn. Closing the assistant or an
 * activity only detaches its UI. Avoid including user text in notifications. */
class TalkService : Service() {
  companion object {
    private const val CHANNEL="kivio-turn"
    fun watch(c:Context){
      if(Build.VERSION.SDK_INT<26)return
      runCatching{
        if(c.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
          c.startForegroundService(Intent(c,TalkService::class.java))
      }
    }
  }
  private var watching=false
  private var latestId=0
  private val handler=Handler(Looper.getMainLooper())
  private val host get()=PhoneHost.get(this)
  override fun onBind(i:Intent?)=null
  override fun onStartCommand(i:Intent?,flags:Int,id:Int):Int{
    // Notification controls deliver another startId. Use the latest delivered id
    // for teardown, but never let an older control stop a different model turn.
    latestId=id
    if(i?.action=="stop"){
      host.stopTurn(i.getLongExtra("turn",-1))
      if(!host.running() || !watching)stopSelf(id)
      return START_NOT_STICKY
    }
    val expected=host.currentTurn()
    watching=true
    val nm=getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel(CHANNEL,"对话任务",NotificationManager.IMPORTANCE_LOW))
    val options=PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val cancel=Intent(this,TalkService::class.java).setAction("stop").putExtra("turn",expected)
    val stop=PendingIntent.getService(this,expected.hashCode(),cancel,options)
    val builder=Notification.Builder(this,CHANNEL).setContentTitle("Kivio · 正在思考")
      .setContentText("点按返回对话").addAction(Notification.Action.Builder(null,"停止",stop).build())
    // Ordinary chat completions are not promoted Live Updates.
    LiveStatus.apply(this,builder)
    packageManager.getLaunchIntentForPackage(packageName)?.let{builder.setContentIntent(PendingIntent.getActivity(this,49,it,options))}
    if(Build.VERSION.SDK_INT>=34)
      startForeground(3405,builder.build(),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    else startForeground(3405,builder.build())
    handler.removeCallbacksAndMessages(null)
    var last="思考中"
    var calls=0
    fun update(){
      if(expected<0 || host.currentTurn()!=expected){stopSelf(latestId);return}
      val current=runCatching{org.json.JSONObject(host.progress())}.getOrNull()
      val label=when{
        !current?.optString("stage").isNullOrBlank()->"规划中"
        !current?.optString("text").isNullOrBlank()->"回答中"
        (current?.optJSONArray("calls")?.length()?:0)>0->"执行中"
        else->"思考中"
      }
      val count=current?.optJSONArray("calls")?.length()?:0
      if(label!=last || count!=calls){
        last=label
        calls=count
        val detail=if(count>0)"已调用工具 $count 次 · 点按返回对话" else "点按返回对话"
        builder.setContentTitle("Kivio · "+last).setContentText(detail)
        runCatching{nm.notify(3405,builder.build())}
      }
      handler.postDelayed({update()},800L)
    }
    handler.postDelayed({update()},550L)
    return START_NOT_STICKY
  }
  override fun onDestroy(){watching=false;handler.removeCallbacksAndMessages(null);super.onDestroy()}
}
