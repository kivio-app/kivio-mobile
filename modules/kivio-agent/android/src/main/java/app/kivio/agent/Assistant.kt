package app.kivio.agent

import android.app.Activity
import android.app.assist.AssistStructure
import android.app.assist.AssistContent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.content.pm.PackageManager
import android.Manifest
import android.os.Bundle
import android.os.SystemClock
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.speech.RecognizerIntent
import android.view.View
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import org.json.JSONObject

internal object Incoming {
  @Volatile var listener: (() -> Unit)? = null
  private var value: String? = null
  private var deadline = 0L

  @Synchronized fun take(): String? {
    val content = value
    value = null
    return content.takeIf { SystemClock.elapsedRealtime() < deadline }
  }

  // Closing an unfinished setup sheet returns its unsent draft to the existing
  // chat. Do not reopen the activity, enqueue a task or override a share intent.
  @Synchronized fun restoreDraft(prompt:String) {
    if (prompt.isBlank() || (value!=null && SystemClock.elapsedRealtime()<deadline)) return
    value=JSONObject().put("text","").put("prompt",prompt.take(8000)).put("action","restore").toString()
    deadline=SystemClock.elapsedRealtime()+90000
    listener?.invoke()
  }

  @Synchronized fun post(context: Context, text: String, prompt: String, action: String = "", ticket:String = "",spoken:Boolean=false) {
    value = JSONObject().put("text",text.take(8000)).put("prompt",prompt).put("action",action).put("ticket",ticket)
      .put("spoken",spoken && action=="dictated").toString()
    deadline = SystemClock.elapsedRealtime() + 90000
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      val cold=listener==null
      if(action=="computer" && cold){
        val app=context.applicationContext as? android.app.Application
        val target=it.component
        if(app!=null && target!=null)WorkspaceArrival.begin(app,target)
      }
      it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      // The voice service can be warm even when the activity is absent.
      // Ask Android to keep the app mark on the launch surface in that case.
      if(cold && android.os.Build.VERSION.SDK_INT>=33){
        val options=android.app.ActivityOptions.makeBasic()
          .setSplashScreenStyle(android.window.SplashScreen.SPLASH_SCREEN_STYLE_ICON)
        context.startActivity(it,options.toBundle())
      }else context.startActivity(it)
    }
    listener?.invoke()
  }
}

class IncomingActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    if(intent.action==Intent.ACTION_ASSIST){
      runCatching{ startActivity(Intent(this,TryAssistantActivity::class.java)) }
      finish()
      return
    }
    try {
      val text = when (intent.action) {
        Intent.ACTION_PROCESS_TEXT -> intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)
        Intent.ACTION_SEND -> intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
        else -> null
      }?.toString().orEmpty()
      Incoming.post(this,text,if (text.isBlank()) "" else uiText("总结这段文字","Summarize this text"))
    } finally { finish() }
  }
}

private fun showId(args:Bundle?)=if(android.os.Build.VERSION.SDK_INT>=34)
  args?.getInt(VoiceInteractionSession.KEY_SHOW_SESSION_ID,-1)?:-1 else -1

class KivioVoiceService : VoiceInteractionService() {
  private val recovery=WakeRecovery()
  private val main=android.os.Handler(android.os.Looper.getMainLooper())
  override fun onPrepareToShowSession(args:Bundle,flags:Int){
    super.onPrepareToShowSession(args,flags)
    recovery.request(showId(args),args.getBoolean(RETRY),SystemClock.elapsedRealtime())
  }
  override fun onShowSessionFailed(args:Bundle){
    super.onShowSessionFailed(args)
    val ticket=recovery.failed(showId(args),SystemClock.elapsedRealtime())?:return
    main.postDelayed({
      val allowed=current===this && runCatching{
        isActiveService(this,android.content.ComponentName(this,KivioVoiceService::class.java)) &&
          getSystemService(android.os.PowerManager::class.java).isInteractive &&
          !getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked
      }.getOrDefault(false)
      if(recovery.claim(ticket,SystemClock.elapsedRealtime(),allowed)){
        // A retry restores the panel only. Never collect another app's later frame.
        runCatching{showSession(Bundle().apply{putBoolean(RETRY,true)},0)}
          .onFailure{recovery.missing()}
      }
    },160)
  }
  override fun onReady(){
    super.onReady()
    current=this
  }
  private fun detach(){
    main.removeCallbacksAndMessages(null)
    recovery.close(-1)
    if(current===this)current=null
  }
  override fun onShutdown(){detach();super.onShutdown()}
  override fun onDestroy(){detach();super.onDestroy()}
  companion object {
    private const val RETRY="app.kivio.voice.WINDOW_RETRY"
    @Volatile private var current:KivioVoiceService?=null
    fun windowState()=current?.recovery?.status(SystemClock.elapsedRealtime()).orEmpty()
    @Volatile var coveringPrimary=false
      private set
    fun sessionOpening(){coveringPrimary=true}
    fun sessionClosed(id:Int){coveringPrimary=false;current?.recovery?.close(id)}
    fun windowMissing(){current?.recovery?.missing()}
    @Volatile var lastDisplay=0L
      private set
    fun displayed(){lastDisplay=SystemClock.elapsedRealtime();current?.recovery?.visible()}
    fun ready()=current!=null
    fun presentReview(id:String):Boolean{
      val service=current?:return false
      if(!ReviewHub.available(id) || !PhoneActions.assistantEnabled(service))return false
      return runCatching{
        service.showSession(Bundle().apply{putString(ReviewHub.ID,id)},0)
        true
      }.getOrDefault(false)
    }
    private val reconnect=AssistantReconnect()
    private val binding=android.os.Handler(android.os.Looper.getMainLooper())
    fun checkBinding(context:Context){
      if(ready())return
      val app=context.applicationContext
      binding.postDelayed({if(!ready())requestBinding(app)},1800)
    }
    private fun requestBinding(app:Context)=runCatching{
      val component=android.content.ComponentName(app,KivioVoiceService::class.java)
      val pm=app.packageManager
      // Android's voice manager watches the active component for modification.
      // Both values keep the manifest-enabled service enabled. Never change
      // the assistant role, stop another service, or override a user disable.
      val mode=when(pm.getComponentEnabledSetting(component)){
        PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        else -> return@runCatching
      }
      if(!reconnect.request(SystemClock.elapsedRealtime(),PhoneActions.assistantEnabled(app),
          isActiveService(app,component),ready()))return@runCatching
      pm.setComponentEnabledSetting(component,mode,PackageManager.DONT_KILL_APP)
    }
    private var diagnostic=0
    @Volatile private var delivered=0L
    fun sessionShown(id:Int){delivered=SystemClock.elapsedRealtime();current?.recovery?.delivered(id,delivered)}
    // Package replacement can temporarily keep the role while Android rebinds the service.
    fun test(a:Activity)=a.runOnUiThread{
      val id=++diagnostic
      val now=SystemClock.elapsedRealtime()
      val decor=a.window.decorView
      fun pending()=id==diagnostic && !a.isFinishing && !a.isDestroyed && a.hasWindowFocus() &&
        lastDisplay<now && decor.isAttachedToWindow
      fun help(reason:String){
        if(!pending())return
        a.confirmSheet(a.uiText("重新连接系统助理","Reconnect the system assistant"),reason+a.uiText(" 请检查 Kivio 是否为默认数字助理。"," Check that Kivio is your default digital assistant."),a.uiText("打开设置","Open settings")){
          runCatching{a.startActivity(Intent(android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS))}
            .onFailure{runCatching{a.startActivity(Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))}}
        }
      }
      fun probe(){
        if(!pending())return
        val binder=current
        if(binder==null){
          val elapsed=SystemClock.elapsedRealtime()-now
          if(elapsed>=650 && elapsed<1300)requestBinding(a.applicationContext)
          if(elapsed<3800)decor.postDelayed({probe()},120)
          else help(a.uiText("系统还没有连接到 Kivio 服务。","Android has not connected to Kivio yet."))
          return
        }
        if(runCatching{binder.showSession(Bundle(),0)}.isFailure)help(a.uiText("系统未接受唤醒请求。","Android could not open the assistant."))
        else decor.postDelayed({
          help(if(delivered>=now)a.uiText("已收到唤醒请求，但窗口未显示。","Kivio received the request but its window did not appear.") else a.uiText("系统没有送达唤醒请求。","The request did not reach Kivio."))
        },2300)
      }
      probe()
    }
  }
}
class KivioSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistantSession(this)
}

// This is the system recognition entry point. Dictation in the composer uses
// the installed on-device recognizer directly, with the user's permission.
class KivioRecognition : RecognitionService() {
  private var recognizer: SpeechRecognizer? = null
  override fun onStartListening(intent: Intent, callback: Callback) {
    if (android.os.Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(this)) {
      callback.error(SpeechRecognizer.ERROR_CLIENT)
      return
    }
    recognizer?.destroy()
    recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(this).also { engine ->
      engine.setRecognitionListener(object : android.speech.RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = callback.readyForSpeech(params)
        override fun onBeginningOfSpeech() = callback.beginningOfSpeech()
        override fun onRmsChanged(value: Float) = callback.rmsChanged(value)
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = callback.endOfSpeech()
        override fun onError(error: Int) = callback.error(error)
        override fun onResults(results: Bundle?) = callback.results(results)
        override fun onPartialResults(results: Bundle?) = callback.partialResults(results)
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
      })
      engine.startListening(listenIntent(true,intent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE)))
    }
  }
  override fun onStopListening(callback: Callback) { recognizer?.stopListening() }
  override fun onCancel(callback: Callback) { recognizer?.cancel() }
  override fun onDestroy() { recognizer?.destroy(); super.onDestroy() }
}

internal fun recognize(image: InputImage, done: (String?) -> Unit) {
  val reader = runCatching{TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())}
    .getOrNull() ?: return done(null)
  runCatching{
    reader.process(image).addOnCompleteListener {
      reader.close()
      done(if (it.isSuccessful) it.result.text.take(8000) else null)
    }
  }.onFailure { reader.close(); done(null) }
}

@Suppress("DEPRECATION")
internal fun android.view.Window.transparentSystemBars(){
  clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION)
  addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
  navigationBarColor=android.graphics.Color.TRANSPARENT
  statusBarColor=android.graphics.Color.TRANSPARENT
  if(android.os.Build.VERSION.SDK_INT>=28)navigationBarDividerColor=android.graphics.Color.TRANSPARENT
  if(android.os.Build.VERSION.SDK_INT>=29){
    isNavigationBarContrastEnforced=false
    isStatusBarContrastEnforced=false
  }
  if(android.os.Build.VERSION.SDK_INT>=30)setDecorFitsSystemWindows(false)
  else decorView.systemUiVisibility=decorView.systemUiVisibility or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  decorView.requestApplyInsets()
}

private enum class WakeWindow { SHEET, FLOATING, PREVIEW, LAUNCH }

private class AssistantSession(context: Context) : VoiceInteractionSession(context) {
  private var previousInputFlags=0
  private var prompt:ReviewCard?=null
  private val reviewFlags=android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
    android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
    android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
  private var restoreFlags=0
  private fun closeReview(){
    val card=prompt?:return
    prompt=null
    card.onClosed=null
    card.active=false
    window?.window?.setFlags(restoreFlags,reviewFlags)
  }
  private fun review(id:String){
    if(!ReviewHub.available(id)){hide();return}
    val w=window?.window?:return
    restoreFlags=w.attributes.flags and reviewFlags
    w.setFlags(reviewFlags,reviewFlags)
    w.transparentSystemBars()
    val ui=SheetViews(context)
    val card=ReviewCard(context,1)
    val box=object:android.widget.FrameLayout(context){
      override fun onMeasure(widthMeasureSpec:Int,heightMeasureSpec:Int){
        val room=MeasureSpec.getSize(widthMeasureSpec)-paddingLeft-paddingRight-ui.px(30)
        card.layoutParams?.width=minOf(room.coerceAtLeast(1),ui.px(396))
        super.onMeasure(widthMeasureSpec,heightMeasureSpec)
      }
    }
    prompt=card
    card.onClosed={box.post{if(prompt===card)hide()}}
    card.onFocus={
      w.setFlags(android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,reviewFlags)
      box.requestApplyInsets()
    }
    val params=android.widget.FrameLayout.LayoutParams(-1,-2,android.view.Gravity.TOP or android.view.Gravity.CENTER_HORIZONTAL)
    params.topMargin=ui.px(44)
    box.setOnApplyWindowInsetsListener{v,insets->
      // Keep correction and action buttons above the keyboard after the
      // pass-through review becomes focusable, including across rotation.
      @Suppress("DEPRECATION")
      val inset=if(android.os.Build.VERSION.SDK_INT>=30){
        val safe=insets.getInsets(android.view.WindowInsets.Type.systemBars() or
          android.view.WindowInsets.Type.displayCutout() or android.view.WindowInsets.Type.ime())
        v.setPadding(safe.left,0,safe.right,safe.bottom)
        safe.top
      }else{
        v.setPadding(insets.systemWindowInsetLeft,0,insets.systemWindowInsetRight,insets.systemWindowInsetBottom)
        insets.systemWindowInsetTop
      }
      val wanted=if(v.resources.configuration.screenHeightDp in 1..440)inset+ui.px(4)
        else maxOf(inset,ui.px(24))+ui.px(9)
      if(params.topMargin!=wanted){params.topMargin=wanted;card.layoutParams=params}
      insets
    }
    box.addView(card,params)
    card.elevation=ui.px(7).toFloat()
    card.active=true
    setContentView(box)
    box.requestApplyInsets()
    box.post{if(prompt===card && !ReviewHub.available(id))hide()}
  }
  private var attachedOrb=false
  private val wake=WakeController(context,true,{hide()},inputMode={mode->
    window?.window?.let{w->
      // A pass-through touch region alone still steals the foreground app's IME.
      // A non-focusable panel normally floats over (and ignores) the keyboard.
      // Stay below the IME so the orb can use its real insets, even in landscape.
      val mask=android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
        android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
      if(!attachedOrb && mode!=WakeWindow.SHEET)previousInputFlags=w.attributes.flags and mask
      attachedOrb=mode!=WakeWindow.SHEET
      // Reviewing a task may take window focus but it isn't a request for
      // the IME. Keep the draft in the underlying app connected until the
      // user explicitly taps a text field in this window.
      val flags=when(mode){
        WakeWindow.FLOATING->mask
        WakeWindow.LAUNCH->android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
          android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
        WakeWindow.PREVIEW->android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
        WakeWindow.SHEET->previousInputFlags
      }
      w.setFlags(flags,mask)
      w.decorView.requestApplyInsets()
      w.decorView.requestLayout()
    }
  })
  override fun onComputeInsets(outInsets:Insets){
    super.onComputeInsets(outInsets)
    prompt?.let{card->
      val pos=IntArray(2)
      card.getLocationInWindow(pos)
      outInsets.touchableRegion.set(pos[0],pos[1],pos[0]+card.width,pos[1]+card.height)
      outInsets.touchableInsets=Insets.TOUCHABLE_INSETS_REGION
      return
    }
    if(wake.compactRegion(outInsets.touchableRegion))outInsets.touchableInsets=Insets.TOUCHABLE_INSETS_REGION
  }
  private var prepared=false
  private var attempt=-1
  override fun onPrepareShow(args:Bundle?,flags:Int) {
    super.onPrepareShow(args,flags)
    KivioVoiceService.sessionOpening()
    closeReview()
    if(args?.containsKey(ReviewHub.ID)==true){wake.release();prepared=false;return}
    wake.prepare()
    prepared=true
  }
  override fun onCreateContentView():View = wake.content()
  override fun onShow(args:Bundle?,flags:Int) {
    super.onShow(args,flags)
    KivioVoiceService.sessionOpening()
    args?.getString(ReviewHub.ID)?.let{review(it);return}
    closeReview()
    attempt=showId(args)
    KivioVoiceService.sessionShown(attempt)
    if(!prepared)wake.prepare()
    prepared=false
    if(!wake.hasContent() || wake.detached())setContentView(wake.content())
    window?.window?.transparentSystemBars()
    wake.show()
    wake.checkWindow {
      KivioVoiceService.windowMissing()
      // A live, user-invoked session may lack a visible window after a rebind.
      // Use the system's assistant activity path, never start one on boot or while locked.
      runCatching{startAssistantActivity(Intent(context,TryAssistantActivity::class.java))}
        .onSuccess{wake.release();hide()}
    }
  }
  override fun onHide(){closeReview();KivioVoiceService.sessionClosed(attempt);prepared=false;wake.release();super.onHide()}
  override fun onBackPressed(){if(prompt!=null)hide() else wake.back()}
  override fun onCloseSystemDialogs(){wake.release();hide()}
  override fun onDestroy(){closeReview();KivioVoiceService.sessionClosed(attempt);wake.release();super.onDestroy()}
  @Suppress("DEPRECATION")
  override fun onHandleAssist(data:Bundle?,structure:AssistStructure?,content:AssistContent?){
    if(prompt==null)wake.structure(structure)
  }
  override fun onHandleScreenshot(screenshot:Bitmap?){wake.image(screenshot)}
}

/** Same controller without the system's screen context. Also handles an explicit mic permission request. */
class TryAssistantActivity : Activity() {
  private val wake by lazy { WakeController(this,false,{finish()},{askMic()}) }
  private var asking=false
  private fun askMic(){
    if(asking)return
    asking=true
    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO),44)
  }
  override fun onCreate(state:Bundle?) {
    super.onCreate(state)
    val reviewOnly=intent.getBooleanExtra("reviewOnly",false)
    if(reviewOnly && !ReviewHub.pending()){finish();return}
    wake.prepare()
    window.transparentSystemBars()
    setContentView(wake.content())
    if(reviewOnly)wake.show(explicitReview=true)
    else if(state==null && intent.getBooleanExtra("ask",false))askMic() else wake.show()
  }
  override fun onRequestPermissionsResult(code:Int,p:Array<out String>,grants:IntArray) {
    super.onRequestPermissionsResult(code,p,grants)
    if(code!=44 || isFinishing || isDestroyed)return
    asking=false
    wake.show(grants.firstOrNull()==PackageManager.PERMISSION_GRANTED)
  }
  @Suppress("DEPRECATION")
  override fun onBackPressed(){wake.back()}
  override fun onStop(){if(!asking){wake.release();finish()};super.onStop()}
  override fun onDestroy(){wake.release();super.onDestroy()}
}

internal object VoicePolicy {
  enum class Engine { LOCAL, SYSTEM, STREAM, NONE }
  fun engine(local:Boolean, system:Boolean, optIn:Boolean)=when{
    system && optIn -> Engine.SYSTEM
    local -> Engine.LOCAL
    else -> Engine.NONE
  }
  fun canStart(enabled:Boolean,locked:Boolean,busy:Boolean,permitted:Boolean,engine:Engine)=
    enabled && !locked && !busy && permitted && engine!=Engine.NONE
  fun local(context:Context)=android.os.Build.VERSION.SDK_INT >= 31 &&
    runCatching{SpeechRecognizer.isOnDeviceRecognitionAvailable(context)}.getOrDefault(false)
  fun system(context:Context)=runCatching {
    val name=android.provider.Settings.Secure.getString(context.contentResolver,"voice_recognition_service")
    val target=android.content.ComponentName.unflattenFromString(name.orEmpty())
    target!=null && target.packageName!=context.packageName && SpeechRecognizer.isRecognitionAvailable(context)
  }.getOrDefault(false)
}

internal interface WakePreview {
  fun back()
  fun collapse()
  fun release()
}

private class WakeController(private val context:Context, private val systemSession:Boolean,
  private val hide:()->Unit, private val askMic:(()->Unit)?=null,
  private val inputMode:(WakeWindow)->Unit={}){
  private val main=android.os.Handler(android.os.Looper.getMainLooper())
  private val prefs get()=context.getSharedPreferences("kivio-device",0)
  private val host get()=PhoneHost.get(context)
  private val locked get()=context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked
  private val permitted get()=context.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED
  private fun engine()=speechEngine(context)
  private var version=0
  private var open=false
  private var transferred=false
  private var token=""
  private var answered=false
  private var submittedTurn=""
  private var mini:MiniDisplay?=null
  private var reading=false
  private var task=false
  private var taskId:String?=null
  private var taskStarted=0L
  private var pendingAction:(()->Unit)?=null
  private var rememberTask:String?=null
  private var wakeOffer:WakeScreenConsent.Offer?=null
  private var listening:WakeRecognizer?=null
  private var pendingSend:Runnable?=null
  private var panel:AssistantPanel?=null
  private var preview:WakePreview?=null
  private var working=false
  private var wakeBot=""
  private var conversation:WakeConversation.Window?=null
  private val style get()=context.getSharedPreferences("workspace-style",0)
  private fun t(zh:String,en:String)=context.uiText(zh,en)
  private val guideByDefault get()=style.getBoolean("guide",false)
  private var queued:PhoneHost.WakeQueue?=null
  // A spoken correction belongs to the turn that was visible when recording
  // started. If a queued turn replaces it, leave the text editable.
  private var spokenTarget:OverlayReply.Owner?=null
  private fun guideOwner()=queued?.takeIf{(working || task) && PhoneActions.taskPhase!="permission"}
    ?.let{OverlayReply.Owner(it.chat,it.record)}
  // Only an unchanged transcript carries hypotheses into this turn. Typing a
  // correction makes the literal typed text authoritative.
  private var transcript:Pair<String,List<String>>?=null
  private fun submitVoice(owner:OverlayReply.Owner?){
    cancelSend()
    if(owner!=null)updateWaiting()
    when{
      ReviewHub.pending() || reviewNeeded() || panel?.root?.isShown!=true->leaveLive()
      owner==null && !working && !task && !host.running()->submit()
      owner!=null && guideOwner()==owner->follow("guide")
      else->{
        // Preserve a correction if its owner has gone away. Don't send it
        // to another turn or leave a stale auto-send timer on the pill.
        leaveLive()
        panel?.status?.text=t("任务已变化，请确认后发送","Task changed. Review before sending.")
      }
    }
    spokenTarget=null
    update()
  }
  private var firstOwner:OverlayReply.Owner?=null
  private var queueHintUntil=0L
  private fun updateWaiting(){
    val state=host.wakeQueue(wakeBot,queued)
    if(firstOwner==null && state!=null)firstOwner=OverlayReply.Owner(state.chat,state.record)
    if(state!==queued)panel?.showWaiting(state?.entries)
    queued=state
  }
  private fun follow(op:String){
    val state=queued?:return
    val ui=panel?:return
    val liveGuide=op=="guide" && hands!=null && ui.root.isShown && spokenTarget!=null && spokenTarget==guideOwner()
    if(!open || locked || (!ui.root.hasWindowFocus() && !liveGuide))return
    val draft=op=="guide" || op=="queue"
    if(draft && words.isBlank())return
    val result=runCatching{host.wakeFollowup(state,op,if(draft)words else "",submittedTurn)}.getOrNull()
    if(draft && result!=null)ui.finishDraft()
    updateWaiting()
    queueHintUntil=SystemClock.elapsedRealtime()+1650
    val note=when(result){
      "guided","replanning"->t("已收到引导","Guidance received")
      "queued"->t("已排队","Queued")
      "removed"->t("已移除","Removed")
      "first"->t("下一条发送","Up next")
      else->t("任务已变化，请重试","Task changed, try again")
    }
    ui.status.text=note
    if(draft)hands?.guided(note)
    val epoch=version
    main.postDelayed({if(version==epoch && ui.status.text==note && SystemClock.elapsedRealtime()>=queueHintUntil)ui.status.text=""},1750)
    update()
  }
  private fun followSend(alternate:Boolean=false)=follow(if(guideByDefault!=alternate)"guide" else "queue")
  private var interacted=false
  private val words get()=panel?.editor?.text?.toString()?.trim().orEmpty()
  private var partial=""
  private var lastSpeech=0L
  private var timeout:Runnable?=null

  // Both modes own the same editor, task, permission prompts and turn identity.
  // The capsule only takes over presentation and audio scheduling.
  private var hands:LiveSession?=null
  private var mode=WakeWindow.SHEET
  private fun windowMode(next:WakeWindow){
    if(mode==next)return
    mode=next
    inputMode(next)
  }
  fun compactRegion(region:android.graphics.Region):Boolean{
    if(mode!=WakeWindow.FLOATING && mode!=WakeWindow.LAUNCH)return false
    val mode=hands?:return false
    mode.orb.region(region)
    mini?.includeRegion(region)
    return true
  }
  private fun reviewNeeded()=pendingAction!=null && (!task || rememberTask!=null || wakeOffer!=null)
  private fun startLive(){
    val ui=panel?:return
    if(!systemSession || !open || locked || hands!=null || preview!=null || reading || reviewNeeded() || ReviewHub.pending())return
    if(listening==null && words.isNotBlank() && pendingSend==null){
      ui.status.text=t("先发送或清空输入","Send or clear your draft")
      return
    }
    if(!permitted || engine()==VoicePolicy.Engine.NONE){listen(keepAnswer=true);return}
    interacted=true
    ui.dismissKeyboard()
    val mode=LiveSession(ui)
    hands=mode
    windowMode(WakeWindow.FLOATING)
    mode.start()
  }
  private fun leaveLive(restore:Boolean=true){
    val mode=hands?:return
    hands=null
    mode.end(restore)
    windowMode(WakeWindow.SHEET)
    if(restore)update()
  }
  private inner class LiveSession(private val ui:AssistantPanel){
    private fun now()=SystemClock.elapsedRealtime()
    private val turn=LiveTurn(now())
    private var caption=""
    private var captionUntil=0L
    var overlap=false
    private var inspecting:String?=null
    private var launching=false
    private var attempt=0
    val orb=AssistantOrb(ui,::toggle,{leaveLive()},::inspect,::dismiss)
    private fun display():LiveDisplay?=if(!task)null
      else LiveDisplay.from(taskId,PhoneActions.taskPhase,PhoneActions.currentStage())
    private fun english()=context.englishUi()
    private fun returnToOrb(){
      if(inspecting==null || hands!==this)return
      attempt++
      inspecting=null
      orb.pin(false)
      windowMode(WakeWindow.FLOATING)
      render()
    }
    fun back():Boolean{
      if(inspecting==null)return false
      preview?.back()?:returnToOrb()
      return true
    }

    // A floating capsule intentionally gives the underlying app keyboard
    // focus. Only a named, resolved launcher can request it back for a frame.
    // Recheck the real capsule, current turn and any in-flight correction.
    fun canContinue()=hands===this && !turn.paused && inspecting==null && !reading &&
      !working && !task && pendingSend==null && words.isBlank() && partial.isBlank() &&
      (listening==null || lastSpeech==0L) && !reviewNeeded() && !ReviewHub.pending()
    fun focusLauncher(decide:(Boolean)->Unit){
      if(!canContinue() || !orb.shown()){decide(false);return}
      val epoch=version
      val deadline=now()+750L
      launching=true
      stopListening()
      windowMode(WakeWindow.LAUNCH)
      fun checkFocus(){
        if(!open || epoch!=version || panel!==ui || locked)return
        val visible=launching && canContinue() && orb.shown() && mode==WakeWindow.LAUNCH &&
          context.getSystemService(android.os.PowerManager::class.java).isInteractive
        if(visible && !ui.root.hasWindowFocus() && now()<deadline){
          main.postDelayed(::checkFocus,16L)
          return
        }
        launching=false
        try{decide(visible && ui.root.hasWindowFocus())}
        finally{if(hands===this && mode==WakeWindow.LAUNCH)windowMode(WakeWindow.FLOATING)}
      }
      main.post(::checkFocus)
    }
    fun launchFeedback(message:String){
      if(!turn.paused && partial.isBlank() && !playback.speaking && !working && !task)speak(message)
      hint(message,3200)
      render()
    }

    // A pass-through VoiceInteractionSession has no window focus. Reclaim it
    // only for this explicit tap, and give it back when the preview closes.
    // Never transfer a late frame or approval into a different task.
    fun inspect(key:String){
      if(!open || locked || hands!==this)return
      if(inspecting!=null){
        preview?.collapse()?:returnToOrb()
        return
      }
      if(preview!=null || reviewNeeded() || display()?.key!=key)return
      val request=++attempt
      val until=now()+900L
      inspecting=key
      mini?.close();mini=null
      orb.pin(true)
      windowMode(WakeWindow.PREVIEW)
      fun present(){
        if(request!=attempt || hands!==this || inspecting!=key)return
        if(!open || locked || !ui.root.isShown || display()?.key!=key || reviewNeeded()){
          returnToOrb()
          return
        }
        if(!ui.root.hasWindowFocus() && now()<until){
          ui.root.postOnAnimation{present()}
          return
        }
        val next=if(ui.root.hasWindowFocus())AssistantTasks.preview(ui,key){
          if(request==attempt){
            preview=null
            returnToOrb()
          }
        } else null
        if(request!=attempt){next?.release();return}
        preview=next
        if(next==null){
          hint(t("暂时无法打开副屏","Cannot open display"))
          returnToOrb()
        }
      }
      ui.root.postOnAnimation{present()}
    }
    private val playback:WakePlayback=WakePlayback(context){ok->
      if(hands===this){
        turn.finished(now())
        if(!ok)hint(t("点击查看回答","Tap to read"),2400)
        render()
      }
    }
    private val loop=Runnable{tick()}
    private val focus=android.view.ViewTreeObserver.OnGlobalFocusChangeListener{_,next->
      if(hands===this && inspecting!=null && next is android.widget.EditText && next!==ui.editor){
        windowMode(WakeWindow.SHEET)
        // Typing in the task revision field is an explicit change of input
        // owner. A live correction must not race the edit or auto-submit.
        if(playback.speaking){playback.interrupt();turn.interrupted(now())}
        turn.pause()
        cancelSend()
        stopListening()
        hint(t("已暂停收音","Mic paused"))
        render()
      }
    }
    fun start(){
      orb.show()
      ui.root.viewTreeObserver.addOnGlobalFocusChangeListener(focus)
      playback.prepare()
      render()
      main.post(loop)
    }
    fun end(restore:Boolean){
      ui.root.viewTreeObserver.takeIf{it.isAlive}?.removeOnGlobalFocusChangeListener(focus)
      main.removeCallbacks(loop)
      if(inspecting!=null){
        attempt++
        inspecting=null
        preview?.release()
        preview=null
      }
      playback.release()
      orb.remove(restore)
    }
    private fun hint(message:String,ms:Long=1650){
      caption=message
      captionUntil=now()+ms
    }
    private fun toggle(){
      if(hands!==this || locked || !open)return
      when {
        launching->{launching=false;turn.pause()}
        playback.speaking->{
          playback.interrupt()
          turn.interrupted(now())
          hint(t("请说","Go ahead"),1200)
        }
        pendingSend!=null->{cancelSend();leaveLive();return}
        listening!=null->{
          stopListening()
          turn.pause()
          ui.status.text=""
          if(words.isNotBlank()){leaveLive();return}
        }
        else->{turn.touch(now());captionUntil=0L}
      }
      main.removeCallbacks(loop)
      tick()
    }
    fun ready(){
      if(playback.speaking && !overlap)stopListening()
      render()
    }
    fun voice(text:String):Boolean{
      if(text.isBlank() || turn.echo(text,now()))return false
      if(playback.speaking){
        if(!overlap)return false
        playback.interrupt()
        turn.interrupted(now())
      }
      turn.touch(now())
      captionUntil=0L
      return true
    }
    fun retry(recoverable:Boolean){
      if(words.isNotBlank()){leaveLive();return}
      if(recoverable){ui.status.text="";turn.silence(now())}
      else{turn.pause();hint(ui.status.text.toString(),4200)}
      render()
    }
    fun guided(label:String){
      if(words.isNotBlank()){leaveLive();return}
      hint(label)
      turn.touch(now())
      render()
    }
    private fun speak(text:String){
      if(hands!==this || !open || locked || turn.muted || pendingSend!=null || words.isNotBlank() ||
        !ui.root.isShown || text.isBlank() || reviewNeeded())return
      if(!overlap && listening!=null)stopListening()
      hint(text,2700)
      val spoken=LiveTurn.spoken(text,english())
      turn.speak(spoken,now())
      playback.say(spoken)
      render()
    }
    fun answer(reply:OverlayReply){
      // Let the monitor finish resolving launch requests and permission cards.
      main.post{
        if(hands!==this || launching || working || task || !open || locked || reviewNeeded())return@post
        if(pendingSend!=null || words.isNotBlank())return@post
        // A guide listener must never send a new question to a completed turn.
        if(listening!=null)stopListening()
        speak(LiveTurn.result(reply).ifBlank{t("结果已准备好，点开查看。","Your result is ready. Tap to view.")})
      }
    }
    private fun step()=display()?.caption(english())?:
      if(task)t("正在操作手机","Working on phone")else t("正在处理","Working")
    private fun render(){
      orb.display(display())
      val now=now()
      val hint=caption.takeIf{now<captionUntil}
      when{
        playback.speaking->orb.update(OrbMode.SPEAK,caption.ifBlank{t("正在朗读","Speaking")})
        pendingSend!=null->orb.update(OrbMode.SEND,words){t("即将发送","Sending")}
        turn.paused && (working || task)->orb.update(if(PhoneActions.taskPhase=="paused")OrbMode.WAIT else OrbMode.WORK,hint?:step())
        turn.paused->orb.update(OrbMode.WAIT,hint?:t("已暂停","Paused"))
        listening!=null->orb.update(OrbMode.LISTEN,partial){hint?:
          if(working || task)step() else if(ui.mark.active)t("正在听","Listening") else t("正在连接","Connecting")}
        working || task->orb.update(OrbMode.WORK,hint?:step())
        else->orb.update(OrbMode.WAIT,hint?:t("实时对话","Live voice"))
      }
    }
    private fun tick(){
      if(hands!==this || !open)return
      if(locked || !ui.root.isShown || !context.getSystemService(android.os.PowerManager::class.java).isInteractive){
        release()
        hide()
        return
      }
      if(!permitted || reviewNeeded()){stopListening();leaveLive();return}
      val now=now()
      if(launching){
        main.postDelayed(loop,120)
        return
      }
      if(pendingSend==null && !reading && words.isBlank()){
        val report=display()?.spokenProgress(english(),now-taskStarted)
        // Never interrupt a partial correction with a progress announcement.
        if(report!=null && partial.isBlank() && now-lastSpeech>1250 && turn.report(report,now))speak(report)
        if(listening==null && turn.canListen(now,overlap) && (!(working || task) || guideOwner()!=null)){
          listen(keepAnswer=true)
        }
      }else if(words.isNotBlank() && pendingSend==null && listening==null){
        leaveLive()
        return
      }
      if(hands===this){
        render()
        main.postDelayed(loop,if(turn.paused)460 else 180)
      }
    }
  }

  fun prepare(){
    release()
    transferred=false
    submittedTurn=""
    token=if(systemSession)WakeScreen.begin(context) else ""
    open=true
    reading=false
    working=false
    answered=false
    task=false
    taskId=null
    pendingAction=null
    rememberTask=null
    interacted=false
  }
  fun structure(structure:AssistStructure?){if(open) WakeScreen.structure(token,structure)}
  fun image(screenshot:Bitmap?){WakeScreen.image(if(open)token else "",screenshot)}
  fun hasContent()=panel!=null
  fun detached()=panel?.root?.parent==null
  fun checkWindow(rescue:()->Unit){
    val epoch=version
    val timeout=SystemClock.elapsedRealtime()+800
    fun inspect(){
      if(!open || epoch!=version)return
      if(panel?.shown()==true || hands!=null && panel?.root?.isShown==true)KivioVoiceService.displayed()
      else if(SystemClock.elapsedRealtime()<timeout)main.postDelayed({inspect()},90)
      else if(!locked && !interacted && !working && !task)rescue()
    }
    main.postDelayed({inspect()},70)
  }
  fun content():View {
    val ui=AssistantPanel(context,::dismiss)
    panel=ui
    ui.editor.apply{
      setOnEditorActionListener{_,action,_->
        if(action==android.view.inputmethod.EditorInfo.IME_ACTION_SEND){submit();true}else false
      }
      setOnFocusChangeListener{_,focused->
        if(focused){
          interacted=true
          cancelSend()
          spokenTarget=null
          stopListening()
          ui.status.text=""
          update()
        }
      }
      addTextChangedListener(object:android.text.TextWatcher{
        override fun afterTextChanged(s:android.text.Editable?){cancelSend();if(!task && !working)action();update()}
        override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int)=Unit
        override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int){
          if(transcript?.first!=s?.toString())transcript=null
        }
      })
    }
    ui.stage.root.setKivioClickListener{if(task)openDisplay()}
    ui.promote.setKivioClickListener{follow("promote")}
    ui.remove.setKivioClickListener{follow("remove")}
    ui.guideMic.setKivioClickListener{
      if(locked || !open)return@setKivioClickListener
      if(listening!=null){
        stopListening()
        ui.editor.setText("")
        ui.status.text=""
      }else if(guideOwner()!=null && words.isBlank())listen(keepAnswer=true)
    }
    ui.send.setOnLongClickListener{
      if(listening==null && queued!=null && (task || working) && words.isNotBlank()){
        followSend(true)
        true
      }else false
    }
    ui.onExpand={
      if(!locked && open){
        cancelSend()
        send("",words,if(words.isBlank())"reveal" else "dictated")
      }
    }
    ui.onDrag={
      interacted=true
      cancelSend()
    }
    ui.expand.setKivioClickListener{ui.onExpand()}
    ui.live.setKivioClickListener{startLive()}
    fun openRemoteBots(){
      if(locked || !open || working || task || reviewNeeded() || ReviewHub.pending())return
      interacted=true
      cancelSend()
      stopListening()
      ui.dismissKeyboard()
      ui.status.text=""
      send("",words,"bots")
    }
    ui.name.setKivioClickListener{openRemoteBots()}
    ui.mark.setKivioClickListener{if(systemSession)startLive() else openRemoteBots()}
    ui.action.setKivioClickListener{if(!locked && open)pendingAction?.invoke()}
    ui.remember.setKivioClickListener{
      wakeOffer?.let{approveScreen(it,true);return@setKivioClickListener}
      val key=rememberTask
      if(!locked && open && ui.root.hasWindowFocus() && key!=null && key==PhoneActions.taskKey &&
         PhoneActions.taskPhase=="permission"){
        AssistantTasks.command("remember",key)
        action()
      }
    }
    ui.send.setKivioClickListener{
      when{
        locked||!open->Unit
        listening!=null->{
          cancelSend()
          listening?.finish()
          ui.status.text=t("识别中…","Transcribing…")
        }
        words.isNotEmpty() && spokenTarget!=null->submitVoice(spokenTarget)
        (task || working) && words.isNotEmpty()->if(queued!=null)followSend()
        task->AssistantTasks.command("stop",taskId)
        working->queued?.let{host.stopIfCurrent(it.record)}
        words.isNotEmpty()->submit()
        else->listen()
      }
    }
    return ui.root
  }
  fun show(forceListen:Boolean=false,explicitReview:Boolean=false){
    val ui=panel?:return
    if(!open)return
    main.removeCallbacksAndMessages(null)
    stopListening()
    ui.editor.setText("")
    transcript=null
    ui.editor.isEnabled=!locked
    ui.clearReply()
    action()
    ui.send.visibility=if(locked)View.GONE else View.VISIBLE
    ui.mark.isEnabled=!locked
    ui.mark.contentDescription=if(locked)"Kivio" else if(systemSession)t("连续对话","Live conversation") else t("打开电脑上的 Bots","Open computer Bots")
    ui.live.visibility=if(systemSession && !locked)View.VISIBLE else View.GONE
    ui.expand.visibility=if(locked)View.GONE else View.VISIBLE
    val entry=if(locked)null else host.showWake(explicitReview)
    conversation=entry
    wakeBot=entry?.bot.orEmpty()
    ui.botShortcut(!locked && !host.running())
    ui.show()
    ui.status.text=if(locked)t("解锁后使用","Unlock to continue") else ""
    update()
    if(locked)return
    ui.review.active=true
    ui.review.returnToApp={
      if(open && panel===ui){release();hide()}
    }
    val invocation=version
    ui.review.onChange={
      if(open && version==invocation)main.post{if(open && version==invocation){answered=true;monitor()}}
    }
    task=PhoneActions.background!=null
    PhoneActions.displayEnded=onDisplayEnd
    PhoneActions.researchReady=onResearchReady
    taskStarted=SystemClock.elapsedRealtime()
    // Reattach only to work still in progress. A pending review owns its
    // own card and must not reveal the previous answer behind it.
    val resumed=entry?.resumed==true
    answered=resumed && !task && !ReviewHub.pending()
    monitor()
    if(explicitReview || ReviewHub.pending() || reviewNeeded() || (resumed && (working || task)))return
    val enabled=forceListen || prefs.getString("wakeVoice","1")!="0"
    if(!enabled || (working || task) && guideOwner()==null)return
    val owner=guideOwner()
    val epoch=version
    val deadline=SystemClock.elapsedRealtime()+2000
    fun startWhenVisible(){
      if(!open || epoch!=version || locked || interacted || ui.editor.isFocused || ReviewHub.pending() || reviewNeeded() || guideOwner()!=owner ||
          ((working || task) && owner==null) || listening!=null || words.isNotBlank())return
      // Cold launches and slow display transitions can miss the first animation frame.
      if(!ui.shown()){
        if(SystemClock.elapsedRealtime()<deadline){
          if(ui.root.isAttachedToWindow)ui.root.postOnAnimation{startWhenVisible()}
          else main.postDelayed({startWhenVisible()},16)
        }
        return
      }
      val engine=engine()
      when{
        !permitted->ui.status.text=t("点麦克风授权","Tap the mic to allow access")
        engine==VoicePolicy.Engine.NONE->ui.status.text=t("语音暂不可用","Voice unavailable")
        systemSession && !forceListen && prefs.getString("wakeLive","0")=="1" && (!resumed || owner!=null)->startLive()
        VoicePolicy.canStart(enabled,locked,host.running() && owner==null,permitted,engine)->
          listen(keepAnswer=resumed || owner!=null,route=engine)
      }
    }
    // Follow the first visible frame, without waiting for the sheet animation.
    main.post{startWhenVisible()}
  }
  fun back(){
    hands?.let{if(!it.back())leaveLive();return}
    preview?.let{it.back();return}
    if(panel?.output?.back()!=true)dismiss()
  }
  fun dismiss(){
    if(!open)return
    val compact=hands!=null
    release()
    if(compact){hide();return}
    val epoch=version
    panel?.leave{if(!open && version==epoch)hide()}?:hide()
  }
  fun release(){
    version++
    open=false
    conversation?.let{host.releaseWake(it)}
    conversation=null
    if (PhoneActions.displayEnded === onDisplayEnd) PhoneActions.displayEnded=null
    if (PhoneActions.researchReady === onResearchReady) PhoneActions.researchReady=null
    leaveLive(false)
    mini?.close();mini=null
    preview?.release()
    preview=null
    if(submittedTurn.isNotEmpty())host.dismissWake(submittedTurn)
    submittedTurn=""
    cancelSend()
    stopListening()
    main.removeCallbacksAndMessages(null)
    if(!transferred && token.isNotBlank())WakeScreen.forget(token)
    token=""
    panel?.editor?.setText("")
    panel?.review?.active=false
    panel?.clearReply()
    queued=null
    firstOwner=null
    queueHintUntil=0
    action()
  }
  private fun send(content:String,prompt:String,action:String=""){
    if(!open||locked)return
    if(action!="bots" && !bindBot())return
    transferred=action in listOf("voice","keyboard","dictated","submit") && WakeScreen.mode(context)=="auto"
    Incoming.post(context,content,prompt,action,if(transferred)token else "",transcript?.first==prompt)
    release()
    hide()
  }
  private fun update(){
    val ui=panel?:return
    ui.mark.busy=working || task
    ui.live.isEnabled=!locked && !reading && !reviewNeeded() && !ReviewHub.pending()
    ui.live.alpha=if(ui.live.isEnabled)1f else .4f
    val hint=when{
      locked->t("请先解锁手机","Unlock to continue")
      listening!=null->t("正在听…","Listening…")
      queued!=null && guideByDefault->t("引导当前任务…","Guide this task…")
      queued!=null->t("排队发送…","Queue a message…")
      else->t("想让我做什么？","Ask Kivio…")
    }
    if(ui.editor.hint!=hint)ui.editor.hint=hint
    ui.send.isEnabled=!reading && !locked
    ui.editor.isEnabled=!reading && !locked
    val voice=guideOwner()!=null && words.isEmpty()
    ui.guideMic.visibility=if(!locked && !reading && (voice || listening!=null))View.VISIBLE else View.GONE
    if(listening!=null)ui.guideMic.update("close",t("取消听写","Cancel dictation"))
    else ui.guideMic.update("mic",t("语音引导当前任务","Guide current task by voice"))
    when {
      listening!=null->ui.send.update("stop",t("结束听写","Finish dictation"),true)
      spokenTarget!=null && words.isNotEmpty()->ui.send.update("send",t("引导","Guide"),true)
      (working || task) && words.isNotEmpty()->{
        ui.send.isEnabled=queued!=null && !locked && !reading
        ui.send.update("send",if(guideByDefault)t("引导","Guide") else t("排队","Queue"),ui.send.isEnabled)
      }
      task->ui.send.update("stop",t("停止手机任务","Stop task"),true)
      working->ui.send.update("stop",t("停止回答","Stop response"),true)
      words.isNotEmpty()->ui.send.update("send",t("发送","Send"),true)
      else->ui.send.update("mic",t("开始语音输入","Start dictation"),true)
    }
  }
  private fun bindBot():Boolean {
    if(runCatching{host.openWake(conversation?:return false,wakeBot)}.getOrDefault(false))return true
    display(t("对话已变化，请重新唤醒。","Conversation changed. Reopen the assistant."))
    return false
  }
  private fun showResult(reply:OverlayReply){
    hands?.answer(reply)
    val items=host.wakeBatch(wakeBot,firstOwner,reply)
    if(items.size>1)panel?.answers(items){if(open && !locked)display(it)}
    else display(reply)
  }
  private fun display(text:String){
    panel?.resetResults()
    panel?.showReply(OverlayReply(text),{})
  }
  private fun display(reply:OverlayReply){
    val ui=panel?:return
    fun usable()=open && !locked && ui===panel && ui.root.hasWindowFocus() && !task && !working
    fun copy(value:String,label:String){
      if(!usable())return
      ui.status.text=runCatching{
        val clipboard=requireNotNull(context.getSystemService(android.content.ClipboardManager::class.java))
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText("Kivio",value))
        label
      }.getOrDefault(t("无法复制","Unable to copy"))
    }
    ui.output.reviewSkill={raw,done->
      if(usable())host.reviewSkill(raw){answer->main.post{done(if(usable())answer else null)}}
      else done(null)
    }
    ui.output.writeSkill={ticket,row,mode->
      if(usable())runCatching{host.saveTicket(ticket,row,mode)}.getOrNull() else null
    }
    ui.output.save={owner,state->usable() && runCatching{host.rememberView(owner,state)}.getOrDefault(false)}
    ui.showReply(reply.copy(stream=submittedTurn),{url->
      if(usable() && url in reply.sources){
        val page=Intent(Intent.ACTION_VIEW,android.net.Uri.parse(url))
          .addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching{context.startActivity(page)}
          .onSuccess{release();hide()}
          .onFailure{copy(url,t("链接已复制","Link copied"))}
      }
    },{copy(it,t("已复制回答","Answer copied"))})
  }
  private fun action(label:String="",rememberFor:String?=null,offer:WakeScreenConsent.Offer?=null,run:(()->Unit)?=null){
    pendingAction=run
    rememberTask=rememberFor
    wakeOffer=offer
    if(hands!=null && reviewNeeded()){
      cancelSend()
      stopListening()
      leaveLive()
    }
    panel?.actionRow(label,run!=null,rememberFor!=null || offer!=null)
    panel?.live?.let{button->
      button.isEnabled=!locked && !reading && !reviewNeeded() && !ReviewHub.pending()
      button.alpha=if(button.isEnabled)1f else .4f
    }
  }
  private fun approveScreen(offer:WakeScreenConsent.Offer,remember:Boolean){
    if(!open || locked || panel?.root?.hasWindowFocus()!=true || wakeOffer!==offer)return
    if(runCatching{host.shareWake(submittedTurn,offer,remember)}.getOrDefault(false)){
      action()
      display(t("正在读取唤醒画面…","Reading the screen…"))
    }else{
      action()
      display(t("画面或模型已变化，未发送。","The screen or model changed. Nothing was shared."))
    }
  }
  private fun openDisplay(){
    val key=taskId?:return
    if(!open || locked || panel?.root?.hasWindowFocus()!=true ||
        key!=PhoneActions.taskKey || PhoneActions.background==null)return
    val ui=panel?:return
    if(preview!=null)return
    interacted=true
    cancelSend()
    stopListening()
    ui.dismissKeyboard()
    mini?.close();mini=null
    preview=AssistantTasks.preview(ui,key){preview=null}
    if(preview==null)ui.status.text=t("暂时无法打开副屏","Cannot open display")
    update()
  }
  private fun AssistantPanel.dismissKeyboard(){
    val token=editor.windowToken
    editor.clearFocus()
    if(token!=null)context.getSystemService(android.view.inputmethod.InputMethodManager::class.java)
      ?.hideSoftInputFromWindow(token,0)
  }
  // Only a successfully accepted draft should leave typing mode. A voice
  // turn must never hide a keyboard belonging to an underlying app.
  private fun AssistantPanel.finishDraft(){
    if(editor.isFocused)dismissKeyboard()
    editor.setText("")
  }
  private fun question(q:String){
    if(!open||locked||working)return
    action()
    runCatching {
      val turn=java.util.UUID.randomUUID().toString()
      val hypotheses=transcript?.takeIf{it.first==q}?.second
      when(host.startQuestion(conversation?:return,wakeBot,q,token,turn,hypotheses)){
        WakeConversation.Start.ACCEPTED->Unit
        WakeConversation.Start.CHANGED->{
          leaveLive()
          display(t("对话已变化，未发送。请重新唤醒。","Conversation changed. Nothing sent. Reopen the assistant."))
          return
        }
        WakeConversation.Start.NO_MODEL->{
          display(t("请先选择可用的模型","Choose an available model first."))
          action(t("打开对话","Open chat")){send("",q,"dictated")}
          return
        }
      }
      transcript=null
      submittedTurn=turn
      firstOwner=null
      panel?.resetResults()
      token="" // The application worker now owns the expiring context.
      panel?.finishDraft()
      answered=true
      monitor()
    }.onFailure{display(t("模型暂不可用，请检查配置后再试。","Model unavailable. Check its settings and try again."))}
  }
  private val watchTurn=Runnable{monitor()}
  private val onResearchReady:(String,String)->Unit={chat,record->
    val window=conversation
    if(window!=null && open && !locked && !working && !task && !answered && listening==null){
      host.refreshWake(window,chat,record)?.let{display(it)}
    }
  }
  private val onDisplayEnd: (String,Boolean) -> Unit = { key,moved ->
    if (open && task && key==taskId) {
      main.removeCallbacks(watchTurn)
      // A handoff explicitly gives the screen to the user. Keep live voice,
      // an unfinished draft or a pending decision intact.
      if(moved && hands==null && pendingSend==null && listening==null &&
         panel?.editor?.text.isNullOrBlank() && !reviewNeeded())dismiss()
      else main.post(watchTurn)
    }
  }
  private fun monitor(){
    main.removeCallbacks(watchTurn)
    if(!open||locked)return
    updateWaiting()
    if(!task && answered && !host.running() && PhoneActions.background!=null){
      task=true
      taskId=null
      taskStarted=SystemClock.elapsedRealtime()
    }
    if(task){
      if(listening==null && pendingSend==null && SystemClock.elapsedRealtime()>=queueHintUntil)panel?.status?.text=""
      val progress=PhoneActions.background
      val key=PhoneActions.taskKey
      if(key!=null && taskId==null)taskId=key
      if(progress!=null && (key==taskId || key==null) && (key!=null || SystemClock.elapsedRealtime()-taskStarted<12000)){
        working=true
        panel?.name?.isEnabled=false
        val stage=PhoneActions.currentStage()
        if(preview==null && mode!=WakeWindow.PREVIEW && key!=null && key==taskId && stage!=null && mini?.same(key)!=true){
          mini?.close()
          mini=panel?.let { ui ->
            AssistantTasks.mini(ui.root,key,""){
              val session=hands
              if(session!=null)session.inspect(key) else openDisplay()
            }?.also { display ->
              display.inAssistant {
                systemSession && open && !locked && panel===ui && hands!=null &&
                  mode==WakeWindow.FLOATING && task && taskId==key && !reviewNeeded()
              }
            }
          }
        }else if(preview!=null || mode==WakeWindow.PREVIEW || key!=taskId){mini?.close();mini=null}
        val web=if(key==null)null else conversation?.let{host.wakeWeb(it,key)}
        if(stage!=null && key!=null && PhoneActions.taskPhase!="permission"){
          if(web==null)panel?.output?.visibility=View.GONE
          else panel?.output?.render(OverlayReply(web),{},null)
          panel?.stage?.show(stage,PhoneActions.taskPhase=="paused")
        }else display(if(web==null)progress else web+"\n\n"+progress)
        update()
        when{
          stage?.optBoolean("choosingContact")==true || stage?.optBoolean("handoff")==true->action()
          PhoneActions.taskPhase=="permission"->action(t("仅允许本次","Allow once"),key){AssistantTasks.command("allow",key)}
          PhoneActions.taskPhase=="paused"->action(if(stage?.optBoolean("protectedPage")==true)t("重新检查","Check again") else t("继续任务","Resume")){AssistantTasks.command("resume",key)}
          PhoneActions.taskPhase=="running"->if(key!=null)action(t("暂停任务","Pause")){AssistantTasks.command("pause",key)} else action()
          else->action()
        }
        main.postDelayed(watchTurn,300)
        return
      }
      mini?.close(true);mini=null
      task=false
      action()
      answered=false
      if(!host.running())showResult(host.takeWakeAnswer(wakeBot)?:OverlayReply(PhoneActions.lastTask?:t("任务状态已变化，请查看任务记录","Task changed. Check its activity.")))
    }
    working=host.running()
    panel?.name?.isEnabled=!working
    update()
    if(working){
      answered=true
      val offer=host.screenOffer(submittedTurn)
      if(offer!=null){
        display(offer.message)
        action(t("仅允许本次","Allow once"),offer=offer){approveScreen(offer,false)}
        main.postDelayed(watchTurn,240)
        return
      }
      if(wakeOffer!=null)action()
      val data=runCatching{JSONObject(host.progress())}.getOrNull()
      val body=data?.optString("text")?.ifBlank{null}
        ?:data?.optString("stage")?.ifBlank{null}?:t("正在处理…","Working…")
      val live=MobilePresentation.live(body)
      panel?.showReply(OverlayReply(live.body,visual=live.chart,after=live.suffix,
        selected=OverlayReply.stateFor(live.chart),receipts=data?.let{OverlayReply.entries(it,true,context.englishUi())}.orEmpty(),
        stream=submittedTurn),{})
      main.postDelayed(watchTurn,320)
    }else if(answered){
      if(wakeOffer!=null)action()
      answered=false
      showResult(host.takeWakeAnswer(wakeBot)?:host.lastAnswer())
      val turn=submittedTurn
      submittedTurn=""
      val visible=panel?.let{it.shown() && it.root.hasWindowFocus()}==true
      if(host.awaitingDesktop()){
        if(visible && host.allowWakeComputer(turn))send("","","computer")
        else action(t("查看电脑任务","View computer task")){send("","","computer")}
      }else conversation?.let{host.wakeAction(it)}?.let{cmd->
        val kind=cmd.optString("kind")
        if(kind==MessageRequest.KIND || ReviewHub.pending()){action();panel?.output?.visibility=View.GONE;return}
        val live=hands
        val app=live?.let{host.pendingWakeApp(turn,cmd)}
        fun launch(resume:Boolean=false){
          if(!open || locked || ReviewHub.pending() || panel?.root?.hasWindowFocus()!=true ||
            conversation?.let{host.wakeAction(it)}!==cmd)return
          action()
          if(kind=="prepareTask"){
            runCatching {
              context.startActivity(PhoneActions.setupIntent(context,cmd.getString("value"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.onSuccess{release();hide()}
             .onFailure{display(t("原任务已失效，请重新发送。","The task expired. Please try again."))}
            return
          }
          if(kind in setOf("phoneSetup","shizuku","notifications","accessibility")){
            send("","","phoneSetup")
            return
          }
          runCatching{
            val intent=PhoneActions.plannedIntent(context,kind,cmd.optString("value"))
            if(app!=null)check(app.matches(cmd) && intent.action==Intent.ACTION_MAIN &&
              intent.hasCategory(Intent.CATEGORY_LAUNCHER) && intent.component?.packageName==app.packageId && intent.data==null)
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          }.onSuccess{
            host.dispatched(cmd,app)
            if(app==null){release();hide()}
            else if(open && !locked && panel?.root?.isShown==true){
              val message=app.receipt(context.englishUi())
              display(message)
              if(resume && permitted && engine()!=VoicePolicy.Engine.NONE)startLive()
              hands?.launchFeedback(message)
            }
          }.onFailure{
            val message=when(kind){
              "alarm"->t("闹钟时间已过或时钟不可用，请重新说一次时间。","The alarm time has passed or Clock is unavailable. Try another time.")
              "background","onScreen"->t("手机任务无法启动，请在解锁后重试。","Couldn't start this task. Unlock and try again.")
              "app","visibleApp"->t("应用入口已变化，请检查桌面上的应用名称。","Check the app's launcher name and try again.")
              else->t("系统没有可打开此操作的应用。","No system app can handle this action.")
            }
            display(message)
            hands?.launchFeedback(message)
          }
        }
        fun decide(focused:Boolean){
          if(!open || locked || ReviewHub.pending() || conversation?.let{host.wakeAction(it)}!==cmd)return
          if(turn.isNotEmpty() && host.claimWakeLaunch(turn,cmd,focused)){launch();return}
          val resume=app!=null && live?.canContinue()==true
          val label=when(kind){
            "timer"->t("开始倒计时","Start timer")
            "alarm"->t("交给系统时钟","Set in Clock")
            "calendar"->t("打开日历","Open calendar")
            else->cmd.optString("label")
          }
          if(label==panel?.output?.text?.toString())panel?.output?.visibility=View.GONE
          action(label){launch(resume)}
        }
        if(app!=null && live!=null)live.focusLauncher{focused->
          decide(focused && host.pendingWakeApp(turn,cmd)===app)
        }else decide(visible && live==null)
      }
    }
  }
  private fun submit(){
    cancelSend()
    if(!open||locked||reading||listening!=null || ReviewHub.pending())return
    if(task || working){if(queued!=null)followSend();return}
    if(host.running())return
    val q=words
    panel?.status?.text=""
    if(q.isEmpty())return
    action()
    val always=prefs.getString("approval","sensitive")=="always"
    if(always)action(t("确认交给助手","Confirm request")){question(q)} else question(q)
  }
  private fun cancelSend(){
    pendingSend?.let{main.removeCallbacks(it);panel?.status?.text=""}
    pendingSend=null
  }
  private fun stopListening(){
    timeout?.let{main.removeCallbacks(it)}
    timeout=null
    val old=listening
    listening=null
    if(old!=null){
      runCatching{old.cancel()}
      runCatching{old.destroy()}
      if(SystemClock.elapsedRealtime()>=queueHintUntil)panel?.status?.text=""
    }
    panel?.mark?.active=false
    if(android.os.Build.VERSION.SDK_INT>=30)panel?.mark?.stateDescription=null
    hands?.orb?.quiet()
    partial=""
    spokenTarget=null
    update()
  }
  private fun listen(keepAnswer:Boolean=false,route:VoicePolicy.Engine=engine()){
    val ui=panel?:return
    val owner=guideOwner()
    if(locked||!open||listening!=null||((working||task) && owner==null)||reading)return
    if(!permitted){
      if(askMic!=null)return askMic.invoke()
      val intent=Intent(context,TryAssistantActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("ask",true)
      runCatching{context.startActivity(intent);release();hide()}.onFailure{ui.status.text=t("请先允许麦克风","Allow microphone access first")}
      return
    }
    if(route==VoicePolicy.Engine.NONE){
      display(t("请在「手机助手」检查语音服务，也可以直接打字。","Check voice services in Phone Assistant, or type a message."))
      return
    }
    if(hands==null){
      ui.dismissKeyboard()
    }
    if(!keepAnswer)ui.output.visibility=View.GONE
    ui.status.text=t("正在准备…","Getting ready…")
    val epoch=version
    runCatching{
      val live=hands
      val echo:((Boolean)->Unit)?=if(live==null)null else {ok->
        if(hands===live && version==epoch)live.overlap=ok
      }
      val engine=WakeRecognizer(context,route,echo)
      listening=engine
      // Some devices keep a voice session attached while the keyguard appears.
      fun checkVisible(){
        if(epoch!=version || listening!==engine)return
        if(locked || !ui.root.isShown){stopListening();return}
        main.postDelayed(::checkVisible,250)
      }
      main.postDelayed(::checkVisible,250)
      update()
      lastSpeech=0L
      engine.setRecognitionListener(object:android.speech.RecognitionListener{
        private fun active()=open && epoch==version && listening===engine && !locked
        private fun first(results:Bundle?)=results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
          ?.firstOrNull()?.trim()?.take(2000).orEmpty()
        override fun onReadyForSpeech(params:Bundle?){
          if(!active())return
          ui.status.text=if(owner!=null)t("正在听 · 引导当前任务","Listening · Guide")else t("正在听","Listening")
          ui.mark.active=true
          if(android.os.Build.VERSION.SDK_INT>=30)ui.mark.stateDescription=t("麦克风正在收音","Microphone on")
          hands?.ready()
        }
        override fun onBeginningOfSpeech(){if(active()){ui.mark.sample(recognized=true);hands?.orb?.voice(recognized=true);lastSpeech=SystemClock.elapsedRealtime();ui.status.text=if(owner!=null)t("正在听 · 引导当前任务","Listening · Guide")else t("正在听","Listening")}}
        override fun onRmsChanged(value:Float){if(active()){ui.mark.sample(value);hands?.orb?.voice(value);if(value>3.2f)lastSpeech=SystemClock.elapsedRealtime()}}
        override fun onBufferReceived(buffer:ByteArray?)=Unit
        override fun onEndOfSpeech(){if(active()) {ui.status.text=t("识别中…","Transcribing…");ui.mark.active=false;hands?.orb?.quiet()}}
        override fun onEvent(eventType:Int,params:Bundle?)=Unit
        override fun onPartialResults(results:Bundle?){
          if(!active())return
          val next=first(results)
          if(next.isNotBlank() && next!=partial && hands?.voice(next)!=false){
            ui.mark.sample(recognized=true)
            hands?.orb?.voice(recognized=true)
            lastSpeech=SystemClock.elapsedRealtime()
            partial=next
            ui.editor.setText(next)
            ui.editor.setSelection(next.length)
          }
        }
        override fun onError(error:Int){
          if(!active())return
          stopListening()
          val quiet=error==SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error==SpeechRecognizer.ERROR_NO_MATCH
          ui.status.text=when(error){
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS->t("请检查麦克风权限","Check microphone access")
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE->t("缺少语音包","Speech language unavailable")
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT,SpeechRecognizer.ERROR_NO_MATCH->if(live!=null)"" else t("没听清，再试一次","I didn't catch that. Try again.")
            SpeechRecognizer.ERROR_NETWORK->t("检查语音服务和网络","Check the speech service and network")
            else->t("语音暂不可用","Speech is unavailable")
          }
          hands?.retry(quiet)
        }
        override fun onResults(results:Bundle?){
          if(!active())return
          val q=first(results).takeUnless{hands?.voice(it)==false}.orEmpty()
          stopListening()
          ui.status.text=if(q.isBlank() && live==null)t("没听清，再试一次","I didn't catch that. Try again.") else ""
          if(q.isBlank()){hands?.retry(true);return}
          transcript=q to results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            .orEmpty().filter{it.trim()!=q}.take(2)
          spokenTarget=owner
          ui.editor.setText(q)
          ui.editor.setSelection(q.length)
          if(prefs.getString("wakeSend","1")!="0" && !ui.editor.isFocused){
            ui.status.text=if(owner!=null)t("即将引导 · 点文字修改","Guiding · Tap text to edit") else t("即将发送 · 点文字修改","Sending · Tap text to edit")
            pendingSend=Runnable{
              if(epoch==version && open && !locked && !ui.editor.isFocused && q==words)submitVoice(owner)
            }.also{main.postDelayed(it,WakeTiming.afterFinal(lastSpeech,SystemClock.elapsedRealtime(),live!=null,route==VoicePolicy.Engine.STREAM))}
          }else if(hands!=null)leaveLive()
        }
      })
      engine.startListening(listenIntent(route==VoicePolicy.Engine.LOCAL,preferredSpeech(context),live=live!=null))
      timeout=Runnable{if(listening===engine){stopListening();ui.status.text=t("点麦克风重试","Tap the mic to retry");hands?.retry(false)}}.also{main.postDelayed(it,if(route==VoicePolicy.Engine.STREAM)50000 else 30000)}
    }.onFailure{stopListening();ui.status.text=t("语音暂不可用","Voice unavailable");hands?.retry(false)}
  }
}
