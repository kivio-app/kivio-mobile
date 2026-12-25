package app.kivio.agent

import android.app.Activity
import android.speech.tts.TextToSpeech
import com.google.mlkit.vision.common.InputImage
import android.content.Intent
import android.provider.OpenableColumns
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.nio.ByteBuffer
import kotlin.concurrent.thread

private const val PICK = 47051
private const val EXPORT = 47052
private const val IMAGE = 47053
private const val RESOURCES = 47054
private const val UPDATE_APK = 47055
private const val ART_INPUT = 47056

/** The browser temporarily covers the activity during an explicit sign-in.
 * Keep only the local callback alive, with a visible, cancellable lease.
 * No URL, identity, code or grant enters a notification or service intent. */
class ChatGptSignInService:android.app.Service(){
  internal class Lease(val owner:PhoneHost){
    val id=java.util.UUID.randomUUID().toString()
    @Volatile var cancelled=false
      private set
    fun cancel(){
      if(active!==this)return
      cancelled=true
      owner.cancelChatgpt()
    }
  }
  companion object {
    private const val CHANNEL="kivio-sign-in"
    @Volatile private var active:Lease?=null
    // Begin, release and notification controls are serialized on main.
    internal fun begin(activity:Activity,owner:PhoneHost):Lease?{
      if(active!=null)return null
      val lease=Lease(owner)
      active=lease
      runCatching{activity.startForegroundService(Intent(activity,ChatGptSignInService::class.java)
        .putExtra("signIn",lease.id))}
      return lease
    }
    internal fun release(context:android.content.Context,lease:Lease){
      if(active!==lease)return
      active=null
      runCatching{context.stopService(Intent(context,ChatGptSignInService::class.java))}
    }
  }
  private val main=android.os.Handler(android.os.Looper.getMainLooper())
  override fun onBind(intent:Intent?)=null
  private fun buildNote(lease:Lease?):android.app.Notification {
    val manager=getSystemService(android.app.NotificationManager::class.java)
    manager.createNotificationChannel(android.app.NotificationChannel(CHANNEL,"Kivio · ChatGPT",
      android.app.NotificationManager.IMPORTANCE_LOW))
    val options=android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
    val zh=resources.configuration.locales[0].language=="zh"
    val note=android.app.Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
      .setOngoing(true).setContentTitle(if(zh)"Kivio · 正在登录 ChatGPT" else "Kivio · Signing in to ChatGPT")
      .setContentText(if(zh)"在浏览器完成授权后，点按返回 Kivio" else "Finish in your browser, then tap to return to Kivio")
    if(lease!=null){
      val stop=android.app.PendingIntent.getService(this,lease.id.hashCode(),
        Intent(this,ChatGptSignInService::class.java).setAction("cancel").putExtra("signIn",lease.id),options)
      note.addAction(android.app.Notification.Action.Builder(null,if(zh)"取消" else "Cancel",stop).build())
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let{
      note.setContentIntent(android.app.PendingIntent.getActivity(this,3407,it,options))
    }
    return note.build()
  }
  private fun promote(note:android.app.Notification){
    if(android.os.Build.VERSION.SDK_INT>=34)startForeground(3407,note,
      android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    else startForeground(3407,note)
  }
  private fun retire(startId:Int){
    runCatching{
      promote(buildNote(null))
      stopForeground(STOP_FOREGROUND_REMOVE)
    }
    stopSelf(startId)
  }
  override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
    val lease=active
    if(lease==null){retire(startId);return START_NOT_STICKY}
    if(intent?.getStringExtra("signIn")!=lease.id)return START_NOT_STICKY
    if(intent.action=="cancel"){
      lease.cancel()
      retire(startId)
      return START_NOT_STICKY
    }
    try{
      promote(buildNote(lease))
      // Five minutes for the browser plus bounded network verification.
      main.postDelayed({if(active===lease){lease.cancel();retire(startId)}},390_000L)
    }catch(_:RuntimeException){retire(startId)}
    return START_NOT_STICKY
  }
  override fun onDestroy(){main.removeCallbacksAndMessages(null);super.onDestroy()}
}

class KivioAgentModule : Module() {
  private val host get() = PhoneHost.get(checkNotNull(appContext.reactContext))
  private val console = ConsoleLink()
  private val posture = WindowPosture({ sendEvent("onWindowFold", it) }) {
    sendEvent("onWindowImeHidden", android.os.Bundle())
  }
  private var voice: TextToSpeech? = null
  private var inputStream:WakeRecognizer?=null
  private var transcript:Promise?=null
  private var outputStream:StreamingVoice?=null
  // Android's RN Modal is a separate window. A menu action can reach this
  // bridge just before the dismiss commit returns focus to the activity.
  // Wait for that event once, still requiring a live focused window before
  // the read and again before accepting any result. Never retry a request.
  private fun reviewMemoryInWindow(payload:String,promise:Promise){
    val activity=appContext.currentActivity
    fun stale()=promise.resolve("{\"error\":\"stale\"}")
    if(activity==null){stale();return}
    val service=host
    fun valid()=!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
    fun begin(){
      if(!valid() || appContext.currentActivity!==activity){stale();return}
      service.reviewMemory(payload,::valid){result->promise.resolve(result)}
    }
    activity.runOnUiThread {
      val view=activity.window?.decorView
      if(view==null || !view.isAttachedToWindow || activity.isFinishing || activity.isDestroyed){
        stale()
      }else if(valid())begin()
      else {
        val observer=view.viewTreeObserver
        val wait=object : android.view.ViewTreeObserver.OnWindowFocusChangeListener, Runnable {
          private var ended=false
          override fun onWindowFocusChanged(hasFocus:Boolean){if(hasFocus)run()}
          override fun run(){
            if(ended)return
            ended=true
            view.removeCallbacks(this)
            if(observer.isAlive)observer.removeOnWindowFocusChangeListener(this)
            begin()
          }
        }
        observer.addOnWindowFocusChangeListener(wait)
        view.postDelayed(wait,440)
      }
    }
  }
  private fun cancelInput(){
    val previous=inputStream
    inputStream=null
    previous?.cancel()
    previous?.destroy()
    transcript?.resolve("")
    transcript=null
  }
  private var picker: Promise? = null
  private var artPicker: Promise? = null
  private val readingArt = java.util.concurrent.atomic.AtomicBoolean(false)
  private var loginOwner:ChatGptSignInService.Lease?=null
  private fun chatGptOperation(op:String,raw:String,promise:Promise){
    val activity=appContext.currentActivity
    fun ready()=activity!=null && appContext.currentActivity===activity && !activity.isFinishing &&
      !activity.isDestroyed && (activity as? LifecycleOwner)?.lifecycle?.currentState==Lifecycle.State.RESUMED
    if(activity==null || !ready()){
      promise.resolve("""{"status":"busy"}""")
      return
    }
    val owner=host
    val login=if(op=="login"){
      val lease=ChatGptSignInService.begin(activity,owner)
      if(lease==null){promise.resolve("""{"status":"busy"}""");return}
      loginOwner=lease
      lease
    }else null
    thread(name="kivio-chatgpt-account"){
      var opened=false
      val result=try{
        owner.chatgpt(op,raw){url->
          // No caller-supplied URLs. The system browser handles sign-in,
          // never a WebView or the embedded reading surface.
          require(url==ChatGptCatalog.USAGE || url.startsWith("https://auth.openai.com/api/accounts/authorize?"))
          // After invalid_grant the first browser still owns the foreground.
          // Wait off-main for the same activity. Never launch from background.
          val until=android.os.SystemClock.elapsedRealtime()+60_000L
          while(true){
            if(login?.cancelled==true)throw ChatGptAccounts.Failure("cancelled")
            val launch=java.util.concurrent.FutureTask<Boolean>{
              check(!activity.isFinishing && !activity.isDestroyed)
              if(!ready() || login?.cancelled==true)false else {
                activity.startActivity(Intent(Intent.ACTION_VIEW,android.net.Uri.parse(url))
                  .addCategory(Intent.CATEGORY_BROWSABLE))
                true
              }
            }
            activity.runOnUiThread(launch)
            val sent=try{launch.get(5,java.util.concurrent.TimeUnit.SECONDS)}
              finally{launch.cancel(false)}
            if(sent){opened=true;break}
            if(!opened || login==null)throw ChatGptAccounts.Failure("browser")
            if(android.os.SystemClock.elapsedRealtime()>=until)throw ChatGptAccounts.Failure("timeout")
            Thread.sleep(160)
          }
        }
      }catch(_:Exception){"""{"status":"error"}"""}
      finally{
        if(login!=null)activity.runOnUiThread {
          if(loginOwner===login)loginOwner=null
          ChatGptSignInService.release(activity.applicationContext,login)
        }
      }
      promise.resolve(result)
    }
  }
  private fun artStatus(status:String)=JSONObject().put("status",status).toString()
  private fun artOperation(op:String,raw:String,promise:Promise){
    val activity=appContext.currentActivity
    // The editor and lightbox are RN Modal windows. They own focus while
    // the activity is resumed. Billing still requires the focused chat.
    val resumed=(activity as? LifecycleOwner)?.lifecycle?.currentState==Lifecycle.State.RESUMED
    if(activity==null || activity.isDestroyed || activity.isFinishing ||
      op!="discard" && (!resumed || op=="confirm" && !activity.hasWindowFocus())){
      promise.resolve(artStatus("busy"))
      return
    }
    val data=runCatching{JSONObject(raw)}.getOrNull()
    if(data==null){promise.resolve(artStatus("failed"));return}
    val owner=host
    if(op=="pick"){
      if(artPicker!=null || picker!=null){promise.resolve(artStatus("busy"));return}
      artPicker=promise
      try{
        val intent=Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
          .setType("image/*").putExtra(Intent.EXTRA_LOCAL_ONLY,true)
        activity.startActivityForResult(intent,ART_INPUT)
      }catch(_:Exception){artPicker=null;promise.resolve(artStatus("unavailable"))}
      return
    }
    if(op=="share"){
      val ok=runCatching{owner.artAsset(data)?.let{(chat,id)->owner.images.share(activity,chat,id)}}.getOrNull()
      promise.resolve(artStatus(if(ok==true)"ok" else "failed"))
      return
    }
    if(op=="read"){
      // Resolve the opaque ID in the active chat. No path or URI from JS.
      val source=owner.artAsset(data)
      if(source==null){promise.resolve(artStatus("stale"));return}
      if(!readingArt.compareAndSet(false,true)){promise.resolve(artStatus("busy"));return}
      thread(name="kivio-image-ocr"){
        val bitmap=runCatching{
          val file=checkNotNull(owner.images.file(source.first,source.second))
          checkNotNull(android.graphics.BitmapFactory.decodeFile(file.path))
        }.getOrNull()
        if(bitmap==null){readingArt.set(false);promise.resolve(artStatus("failed"));return@thread}
        try{
          recognize(InputImage.fromBitmap(bitmap,0)){text->
            readingArt.set(false)
            bitmap.recycle()
            val status=when{
              text.isNullOrBlank()->artStatus("failed")
              owner.artAsset(data)!=source->artStatus("stale")
              else->JSONObject().put("status","ok").put("text",text.dropLastWhile{it.isHighSurrogate()}).toString()
            }
            promise.resolve(status)
          }
        }catch(_:Exception){readingArt.set(false);bitmap.recycle();promise.resolve(artStatus("failed"))}
      }
      return
    }
    thread(name="kivio-image-action"){
      val status=try{
        when(op){
          "discard"->{owner.images.discard("staging",data.getString("id"));"ok"}
          "save"->if(owner.artAsset(data)?.let{(chat,id)->owner.images.save(chat,id)}==true)"ok" else "failed"
          else->owner.art(op,data)
        }
      }catch(_:Exception){"failed"}
      promise.resolve(artStatus(status))
    }
  }
  private val phoneUpdates = PhoneUpdates()
  private var exportText: String? = null

  override fun definition() = ModuleDefinition {
    Name("KivioAgent")
    Events("onIncoming","onTranscript","onSpeechEnd","onWindowFold","onWindowImeHidden")
    Function("windowFold") { posture.snapshot }
    View(PhoneDockView::class) {
      Prop("dockPalette") { view, value:String -> view.palette(value) }
      Prop("dockMode") { view, value:Int -> view.mode=value }
      Prop("dockDrag") { view, value:Float -> view.drag=value }
      Prop("dockLeft") { view, value:Boolean -> view.fromLeft=value }
      Prop("dockReduced") { view, value:Boolean -> view.reduced=value }
      Prop("dockComposePressed") { view, value:Boolean -> view.composing=value }
    }
    View(PhoneLiquidView::class) {
      Name("PhoneLiquid")
      Prop("waterPalette") { view, value:String -> view.palette(value) }
      Prop("waterPosition") { view, value:Float -> view.fraction=value }
      Prop("waterHeld") { view, value:Boolean -> view.held=value }
      Prop("waterBurst") { view, value:Int -> view.burst=value }
      Prop("waterReduced") { view, value:Boolean -> view.reduced=value }
    }
    View(ComputerTerminal::class) {
      Name("ComputerTerminal")
      Events("onTerminal")
      Prop("gridFont") { view, value:Int -> view.font=value }
      Prop("guardWrapped") { view, value:Boolean -> view.windows=value }
      AsyncFunction("arm") { view:ComputerTerminal, ticket:Int -> view.arm(ticket) }
      AsyncFunction("output") { view:ComputerTerminal, data:String, reset:Boolean, cursor:Double ->
        view.output(data,reset,cursor)
      }
      AsyncFunction("command") { view:ComputerTerminal, name:String, value:String, epoch:Int ->
        view.command(name,value,epoch)
      }
      OnViewDestroys { view -> view.release() }
    }
    View(PhoneReviewView::class) {
      Name("PhoneReview")
      Events("onReview")
      Prop("reviewOwner"){view,chat:String->view.owner=chat}
      Prop("displayKey"){view,key:String->view.displayKey=key}
    }
    View(PhoneStageView::class) {
      Name("PhoneStage")
      Prop("stageTint") { view, value:Int -> view.palette(value) }
      Prop("stageReduced") { view, value:Boolean -> view.simplify(value) }
      Prop("stageStatus") { view, value:String -> view.stage(value) }
    }
    View(PhoneGoalRailView::class) {
      Name("PhoneGoalRail")
      Prop("goalColors") { view, colors:List<Int> -> view.colors(colors) }
      Prop("goalReduced") { view, value:Boolean -> view.simplify(value) }
    }
    View(PhoneBotPhotoView::class){
      Name("PhoneBotPhoto")
      Prop("portrait"){view,value:String->view.idOnDevice=value}
      Prop("play"){view,value:Int->view.play=value}
    }
    View(PhonePaperView::class) {
      Name("PhonePaper")
      Prop("paperInk") { view, value:Int -> view.tint(value) }
    }
    OnActivityEntersForeground {
      posture.follow(appContext.currentActivity)
      if (NativeAgent.available) appContext.reactContext?.let { KivioVoiceService.checkBinding(it) }
    }
    OnActivityEntersBackground { posture.follow(null);cancelInput() }
    OnCreate {
      if (NativeAgent.available) appContext.reactContext?.applicationContext?.let { PhoneSchedules.resume(it) }
      posture.follow(appContext.currentActivity)
      Incoming.listener = { sendEvent("onIncoming", android.os.Bundle()) } }
    OnDestroy {
      loginOwner?.cancel()
      loginOwner=null
      phoneUpdates.cancel()
      artPicker?.resolve(artStatus("cancelled"))
      artPicker=null
      picker?.resolve(null)
      picker=null
      exportText=null
      Incoming.listener = null
      posture.close()
      console.close()
      cancelInput()
      outputStream?.cancel()
      voice?.shutdown()
    }
    AsyncFunction("speechSettings"){out:Boolean,promise:Promise->
      VoiceOptions.choose(checkNotNull(appContext.currentActivity),out){promise.resolve(null)}
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("endDictation"){cancel:Boolean->
      if(cancel)cancelInput() else inputStream?.finish()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("streamDictation"){promise:Promise->
      val a=checkNotNull(appContext.currentActivity)
      check(a.hasWindowFocus() && a.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==0)
      cancelInput()
      outputStream?.cancel()
      outputStream=null
      voice?.stop()
      val route=speechEngine(a)
      check(route!=VoicePolicy.Engine.NONE)
      val capture=WakeRecognizer(a.applicationContext,route)
      inputStream=capture
      transcript=promise
      val main=android.os.Handler(android.os.Looper.getMainLooper())
      var timeout:Runnable?=null
      fun complete(value:String?){
        if(inputStream!==capture)return
        inputStream=null
        transcript=null
        timeout?.let{main.removeCallbacks(it)}
        capture.destroy()
        if(value==null)promise.reject("ERR_VOICE","听写暂不可用",null) else promise.resolve(value)
      }
      fun first(result:android.os.Bundle?)=result?.getStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
      runCatching{
        capture.setRecognitionListener(object:android.speech.RecognitionListener{
          override fun onReadyForSpeech(params:android.os.Bundle?)=Unit
          override fun onBeginningOfSpeech()=Unit
          override fun onRmsChanged(value:Float)=Unit
          override fun onBufferReceived(buffer:ByteArray?)=Unit
          override fun onEndOfSpeech()=Unit
          override fun onError(error:Int)=complete(null)
          override fun onResults(results:android.os.Bundle?)=complete(first(results))
          override fun onPartialResults(partial:android.os.Bundle?){
            if(inputStream!==capture)return
            val text=first(partial)?:return
            sendEvent("onTranscript",android.os.Bundle().apply{putString("text",text)})
          }
          override fun onEvent(type:Int,params:android.os.Bundle?)=Unit
        })
        timeout=Runnable{complete(null)}.also{main.postDelayed(it,60000)}
        capture.startListening(listenIntent(route==VoicePolicy.Engine.LOCAL,preferredSpeech(a)))
      }.onFailure{complete(null)}
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("incoming") { Incoming.take() }
    AsyncFunction("forgetScreen") { ticket:String ->
      android.os.Handler(android.os.Looper.getMainLooper()).post { WakeScreen.forget(ticket) }
      Unit
    }
    AsyncFunction("takeComputer") {
      try { host.takeComputer() } finally { WorkspaceArrival.ready() }
    }
    AsyncFunction("computerReceipt") { key:String,outcome:String -> host.computerReceipt(key,outcome) }
    AsyncFunction("powerDiagnostics") { promise: Promise ->
      val activity = checkNotNull(appContext.currentActivity)
      activity.runOnUiThread { showPowerDiagnostics(activity, promise) }
    }
    AsyncFunction("style") { json: String ->
      val style = JSONObject(json)
      val editor = checkNotNull(appContext.reactContext)
        .getSharedPreferences("workspace-style", android.content.Context.MODE_PRIVATE).edit()
      for (key in listOf("english","guide")) if(style.has(key))editor.putBoolean(key,style.optBoolean(key))
      val language=style.optString("language")
      if(language in setOf("system","zh","en"))editor.putString("language",language)
      else if(style.has("english"))editor.remove("language")
      for (key in listOf("bg", "ink", "faint", "line", "blue", "onBlue", "soft", "success", "card", "strong", "warning", "secondary")) {
        if(style.has(key))runCatching{android.graphics.Color.parseColor(style.getString(key))}.onSuccess{editor.putInt(key,it)}
      }
      editor.apply()
    }
    AsyncFunction("bot") { operation:String, data:String -> host.agent(operation,data) }
    AsyncFunction("choose") { id: String -> host.choose(id) }
    AsyncFunction("rename") { id: String, title: String -> host.title(id,title) }
    AsyncFunction("briefProfile") { host.briefProfile() }
    AsyncFunction("starterPrompts") { scope:String, input:String, promise:Promise ->
      val activity=appContext.currentActivity
      host.starterPrompts(scope,input,{
        activity!=null && !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
      }){result->promise.resolve(result)}
    }
    AsyncFunction("projectBrief") { scope:String, input:String, promise:Promise ->
      val activity = appContext.currentActivity
      host.projectBrief(scope, input, {
        activity != null && !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
      }) { result -> promise.resolve(result ?: "{}") }
    }
    AsyncFunction("phoneProjectBrief") { scope:String, input:String, manual:Boolean, promise:Promise ->
      val activity=appContext.currentActivity
      host.projectBrief(scope,input,{
        activity!=null && !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
      },manual){result->promise.resolve(result)}
    }
    AsyncFunction("reviewMemory") { payload:String, promise:Promise ->
      reviewMemoryInWindow(payload,promise)
    }
    AsyncFunction("reviewSkill") { payload:String, promise:Promise ->
      host.reviewSkill(payload){result->
        if(result==null)promise.reject("STALE","技能库已更新，请重新检查",null) else promise.resolve(result)
      }
    }
    AsyncFunction("pref") { name: String, value: String -> host.preference(name,value) }
    AsyncFunction("applications") { PhoneActions.applications(checkNotNull(appContext.reactContext)) }
    AsyncFunction("menuScope") {ConnectionPermission.menuScope(checkNotNull(appContext.reactContext))}
    AsyncFunction("requestMenuScope") { expected:List<String>, promise:Promise ->
      ConnectionPermission.requestMenuScope(checkNotNull(appContext.currentActivity),expected){promise.resolve(it)}
    }
    AsyncFunction("requestRoot") { ConnectionPermission.checkRoot(checkNotNull(appContext.reactContext)) }
    AsyncFunction("launchTurn") { token:String ->
      host.launchTurn(checkNotNull(appContext.currentActivity),token)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("perform") { kind: String, value: String ->
      PhoneActions.perform(checkNotNull(appContext.currentActivity),kind,value)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("console") { mode: String, command: String ->
      when(mode) {
        "open" -> console.open(checkNotNull(appContext.reactContext))
        "close" -> console.close()
        "write" -> console.send(command)
        "resize" -> console.resize(command)
      }
      if (mode == "read") console.read() else ""
    }
    AsyncFunction("speak") { text: String, promise: Promise ->
      val ctx = checkNotNull(appContext.reactContext)
      val activity = checkNotNull(appContext.currentActivity)
      activity.runOnUiThread {
        voice?.stop()
        outputStream?.cancel()
        outputStream=null
        if (text.isBlank()) { promise.resolve(null); return@runOnUiThread }
        if(VoiceOptions.selected(ctx,true).isNotBlank()){
          cancelInput()
          val playback=StreamingVoice(ctx)
          outputStream=playback
          playback.speak(text){ok->
            if(outputStream===playback){
              outputStream=null
              sendEvent("onSpeechEnd",android.os.Bundle().apply{putBoolean("ok",ok)})
            }
          }
          promise.resolve(null)
          return@runOnUiThread
        }
        fun play() {
          val result = voice?.speak(text.take(3900),TextToSpeech.QUEUE_FLUSH,null,"kivio")
          if (result == TextToSpeech.SUCCESS) promise.resolve(null)
          else promise.reject("ERR_VOICE","没有可用的朗读引擎",null)
        }
        if (voice != null) play() else voice = TextToSpeech(ctx) { status ->
          if (status == TextToSpeech.SUCCESS) play()
          else { voice?.shutdown(); voice = null; promise.reject("ERR_VOICE","朗读不可用",null) }
        }
      }
    }
    Function("available") { NativeAgent.available }
    AsyncFunction("updateLauncherActions") { linked:Boolean, stage:Int, chinese:Boolean ->
      val context = appContext.reactContext?.applicationContext
      if (context != null) LauncherActions.update(context,linked,stage,chinese)
    }
    AsyncFunction("view") { host.view() }
    AsyncFunction("effort") { id:String, value:String -> host.setEffort(id,value) }
    AsyncFunction("taskHistory") { host.taskHistory() }
    AsyncFunction("progress") { host.progress() }
    AsyncFunction("start") { request: String -> host.start(request) }
    AsyncFunction("followup") { op:String, raw:String -> host.followup(op,raw) }.runOnQueue(Queues.MAIN)
    AsyncFunction("stop") { host.stop() }
    AsyncFunction("stopCurrent") { record:String -> host.stopIfCurrent(record) }
    AsyncFunction("select") { id: String -> host.select(id) }
    AsyncFunction("chatExcerpt") { id:String, updated:Double -> host.chatExcerpt(id,updated) }
    AsyncFunction("schedule"){op:String,body:String->
      val caller = if (op == "exact") checkNotNull(appContext.currentActivity)
        else checkNotNull(appContext.reactContext).applicationContext
      PhoneSchedules.command(caller, op, body)
    }
    AsyncFunction("library"){op:String,body:String->host.library(op,body)}
    AsyncFunction("deleteChat") { id: String -> host.delete(id) }
    AsyncFunction("save") { name: String, text: String -> host.save(name, text) }
    AsyncFunction("open") { name: String -> host.open(name) }
    AsyncFunction("checkRuntime") { host.checkRuntime() }
    AsyncFunction("provision") { promise:Promise ->
      val context=checkNotNull(appContext.reactContext)
      thread(name="kivio-download"){
        try{LocalAssets.install(context,null);promise.resolve(null)}
        catch(e:Exception){promise.reject("ERR_RESOURCE","无法下载模型，请检查网络或导入本地文件",e)}
      }
    }
    AsyncFunction("taskStatus") {
      PhoneActions.taskStatus().put("researching",host.researching()).toString()
    }
    AsyncFunction("resourceProgress") {LocalAssets.progress}
    AsyncFunction("art"){op:String,raw:String,promise:Promise->artOperation(op,raw,promise)}.runOnQueue(Queues.MAIN)
    AsyncFunction("chatgpt"){op:String,raw:String,promise:Promise->chatGptOperation(op,raw,promise)}.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelChatgpt"){loginOwner?.cancel();Unit}.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneUpdate") { op:String, ticket:String, promise:Promise ->
      phoneUpdates.start(checkNotNull(appContext.currentActivity),op,ticket,UPDATE_APK){promise.resolve(it)}
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("document") { saved: String, promise: Promise ->
      val activity = checkNotNull(appContext.currentActivity)
      val image = saved == ":image"
      val resource=saved==":resource"
      val history=saved.startsWith(":chats:")
      activity.runOnUiThread {
        if (picker != null || artPicker != null) {
          promise.reject("ERR_PICKER", "已有文件操作", null)
          return@runOnUiThread
        }
        val text = try {
          when{
            saved.isEmpty() || image || resource->null
            history->host.exportChats(org.json.JSONArray(saved.removePrefix(":chats:")))
            else->host.open(saved)
          }
        } catch (e: Exception) {
          promise.reject("ERR_DOCUMENT", e.message ?: "无法读取导出内容", e)
          return@runOnUiThread
        }
        val intent = Intent(if (text == null) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE).setType(if (image) "image/*" else if (text == null) "*/*" else "text/markdown")
        if (text != null) intent.putExtra(Intent.EXTRA_TITLE, if(history)"Kivio 对话.md" else saved)
        exportText = text
        picker = promise
        try {
          activity.startActivityForResult(intent, if(resource) RESOURCES else if (image) IMAGE else if (text == null) PICK else EXPORT)
        } catch (_: Exception) {
          picker = null
          exportText = null
          promise.reject("ERR_PICKER", "无法打开系统文件选择器", null)
        }
      }
    }
    OnActivityResult { _, (code, result, intent) ->
      if(code==ART_INPUT){
        val pending=artPicker?:return@OnActivityResult
        artPicker=null
        val uri=intent?.data
        if(result!=Activity.RESULT_OK || uri==null)pending.resolve(artStatus("cancelled"))
        else{
          val owner=host
          thread(name="kivio-image-import"){
            val response=try{
              require(uri.scheme=="content")
              JSONObject().put("status","ok").put("image",owner.images.importImage(uri)).toString()
            }catch(_:Exception){artStatus("failed")}
            pending.resolve(response)
          }
        }
        return@OnActivityResult
      }
      if(code==UPDATE_APK){
        phoneUpdates.selected(if(result==Activity.RESULT_OK)intent?.data else null)
        return@OnActivityResult
      }
      if (code != PICK && code != EXPORT && code != IMAGE && code!=RESOURCES) return@OnActivityResult
      val promise = picker ?: return@OnActivityResult
      val text = exportText
      picker = null
      exportText = null
      val uri = intent?.data
      if (result != Activity.RESULT_OK || uri == null) {
        promise.resolve(null)
        return@OnActivityResult
      }
      val resolver = checkNotNull(appContext.reactContext).contentResolver
      thread(name = "kivio-document") {
        try {
          require(uri.scheme == "content")
          if(code==RESOURCES){
            LocalAssets.install(checkNotNull(appContext.reactContext),uri)
            promise.resolve("ready")
            return@thread
          }
          if (code == IMAGE) {
            val ctx = checkNotNull(appContext.reactContext)
            val limits = android.graphics.BitmapFactory.Options().also { it.inJustDecodeBounds = true }
            resolver.openInputStream(uri)?.use { android.graphics.BitmapFactory.decodeStream(it,null,limits) }
            require(limits.outWidth.toLong()*limits.outHeight in 1..16000000L)
            recognize(InputImage.fromFilePath(ctx,uri)) { recognized ->
              if (recognized.isNullOrBlank()) promise.reject("ERR_OCR","未识别到文字",null)
              else promise.resolve(JSONObject().put("name","截图文字").put("text",recognized).toString())
            }
          } else if (code == EXPORT) {
            val bytes = checkNotNull(text).toByteArray()
            checkNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
            promise.resolve("exported")
          } else {
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
              if (it.moveToFirst()) it.getString(0) else null
            } ?: "document.txt"
            val bytes = ByteArray(32769)
            var size = 0
            checkNotNull(resolver.openInputStream(uri)).use { stream ->
              while (size < bytes.size) {
                val n = stream.read(bytes, size, bytes.size - size)
                if (n < 0) break
                size += n
              }
            }
            require(size in 1..32768)
            val content = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, size)).toString()
            require(content.isNotBlank() && !content.contains('\u0000'))
            promise.resolve(JSONObject().put("name", name.take(128)).put("text", content).toString())
          }
        } catch (_: Exception) {
          promise.reject("ERR_DOCUMENT", "无法处理文件", null)
        }
      }
    }
    AsyncFunction("settings") { mode: String, promise: Promise ->
      val activity = checkNotNull(appContext.currentActivity)
      val phone = host
      activity.runOnUiThread {
        runCatching { showSettings(activity, phone, promise, mode) }
          .onFailure { promise.reject("ERR_SETTINGS", "无法打开模型配置", null) }
      }
    }
  }
}
