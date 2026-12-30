package app.kivio.agent

import android.app.*
import android.content.*
import android.graphics.*
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.*
import android.view.accessibility.AccessibilityNodeInfo
import java.lang.ref.WeakReference
import java.util.UUID
import kotlin.concurrent.thread
import app.kivio.agent.ContactResultRecovery.Step as ContactRead
import rikka.shizuku.Shizuku

/** A static secondary display may never redraw after a protected buffer is
 * dropped. A single window-only sample can release the hold, never serve as
 * a preview, a source of model input or an action target. */
internal class WindowRecheck(private val display:Int,private val serial:Long,private val page:ObservedPage,
                             private val goal:String?){
  fun matches(screen:Int,frame:Long,fresh:ObservedPage?):Boolean =
    display>0 && display==screen && serial==frame && page.window>=0 && page.viewport.size==4 &&
      fresh!=null && fresh.sameReadSurface(page) && !ScreenPrivacy.shouldHideImage(fresh) &&
      (goal==null || PublicPostFrame.native(fresh,goal))
}

/** A user-owned, short lived foreground operation. Neither an activity nor a
 * VoiceInteractionSession owns the run. Only the user's explicit handoff can return a task to display 0. */
class BackgroundService : Service() {
  companion object {
    @Volatile var live: BackgroundService? = null
      private set
    var last = ""
    private const val NOTICE = 3404
    private const val CHANNEL = PhoneActions.TASK_CHANNEL
    private val processMain by lazy { Handler(Looper.getMainLooper()) }
    private fun displayAbsent(context:Context,owner:DisplayOwnership.Instance):Boolean {
      val dm=context.getSystemService(DisplayManager::class.java)?:return false
      if(owner.display>0)return dm.getDisplay(owner.display)==null
      val expected="Kivio Agent ${owner.ticket}"
      return dm.displays.none{it.name==expected}
    }
    private fun watchDisplayRemoval(appCtx:Context,token:DisplayOwnership.Instance){
      val dm=appCtx.getSystemService(DisplayManager::class.java)?:return
      val settled=java.util.concurrent.atomic.AtomicBoolean(false)
      lateinit var listener:DisplayManager.DisplayListener
      fun finish(){
        if(!settled.compareAndSet(false,true))return
        runCatching{dm.unregisterDisplayListener(listener)}
      }
      fun probe(){
        if(!DisplayLease.owners.recheck{owner->displayAbsent(appCtx,owner)} || token.released==true)finish()
      }
      listener=object:DisplayManager.DisplayListener{
        override fun onDisplayAdded(displayId:Int)=Unit
        override fun onDisplayChanged(displayId:Int)=Unit
        override fun onDisplayRemoved(displayId:Int){
          if(token.display>0 && displayId!=token.display)return
          probe()
        }
      }
      runCatching{dm.registerDisplayListener(listener,processMain)}.onFailure{return}
      probe()
      if(!settled.get())processMain.postDelayed({probe();finish()},5_000L)
    }
    private fun onHostDeath(appCtx:Context,token:DisplayOwnership.Instance,id:Int,binder:IBinder?){
      processMain.post{
        if(token.released==true)return@post
        val gone=runCatching{displayAbsent(appCtx,token)}.getOrDefault(false)
        if(id>0)DisplayLease.owners.lost(token,id,gone)
        else DisplayLease.owners.lostBeforeReady(token,gone)
        if(!gone)watchDisplayRemoval(appCtx,token)
        val current=live
        if(current!=null && !current.ended && current.instance===token &&
            (binder==null || current.commands===binder))
          current.stop("副屏服务已断开")
      }
    }
    internal fun request(c:Context, source:String?, goal:String, mode:String,profile:String,steps:String?=null,report:PhoneHost.TaskTurn?=null) {
      c.startForegroundService(Intent(c,BackgroundService::class.java)
        .putExtra("target",source).putExtra("goal",goal).putExtra("mode",mode)
        .putExtra("profile",profile).putExtra("steps",steps)
        .putExtra("chat",report?.chatId).putExtra("index",report?.index?:-1).putExtra("turn",report?.id))
    }
  }
  // A voice window can cover an existing notification preview. Both render
  // the same task, but only the top focused surface can inject a gesture.
  // Registration is bound to the lifetime of this service on its main looper.
  private val previews=mutableListOf<WeakReference<TaskPreview>>()
  private fun surfaces()=previews.mapNotNull{it.get()}
  internal fun watch(view:TaskPreview){
    if(view.task!==this || !view.current)return
    unwatch(view)
    previews.add(WeakReference(view))
  }
  internal fun unwatch(view:TaskPreview){
    previews.removeAll{it.get()==null || it.get()===view}
  }
  private fun focusedPreview()=surfaces().lastOrNull{it.hasWindowFocus()}
  internal val miniPose=MiniPose()
  private var hiddenMini=false
  private val minis=mutableListOf<WeakReference<MiniStage>>()
  private fun thumbnails()=minis.mapNotNull{it.get()}
  internal fun mayPresent(key:String,chat:String)=live===this && !ended && !finished && !hiddenMini &&
    key==PhoneActions.taskKey && (chat.isEmpty() || report?.chatId==chat)
  internal fun hideMini(){hiddenMini=true;thumbnails().forEach{it.close(true)}}
  internal fun releaseMini(view:MiniStage){minis.removeAll{it.get()==null || it.get()===view}}
  internal fun observeMini(view:MiniStage){
    releaseMini(view)
    minis.add(WeakReference(view))
    refreshMini(view)
  }
  internal fun refreshMini(view:MiniStage) {
    if(!ended && frameVerified && !protectedPage && view.task===this &&
       minis.any { it.get()===view } && view.isShown) view.frame(frame())
  }
  private fun displayFrame(){
    if(protectedPage || previews.isEmpty() && minis.isEmpty())return
    val image=frame()
    surfaces().forEach{it.preview(image)}
    thumbnails().forEach{it.frame(image)}
  }
  // Don't ask System UI to rebuild the same notification twice per digit.
  // Changes to the available actions and safety states bypass throttling.
  private var noticeAt = 0L
  private var noticeActions = emptyList<Boolean>()
  private val pendingNotice = Runnable { if (!ended) notifyStatus() }
  private fun notifyStatus() {
    val now = SystemClock.uptimeMillis()
    val buttons = listOf(paused,needsAccess,finished,handoff,choosingContact,screen>0)
    main.removeCallbacks(pendingNotice)
    if (buttons == noticeActions && now - noticeAt < 450L) {
      main.postAtTime(pendingNotice, noticeAt + 450L)
      return
    }
    noticeActions = buttons
    noticeAt = now
    runCatching { getSystemService(NotificationManager::class.java).notify(NOTICE,notification()) }
  }
  val main = Handler(Looper.getMainLooper())
  private lateinit var app:TargetApp
  @Volatile private var mode=""
  @Volatile private var acceptingHost=false
  @Volatile private var epoch=0
  private val serviceStart=SystemClock.elapsedRealtime()
  // A reconnect publishes a new weak reference. Never let a new accessibility
  // connection inherit a verified frame or decision from another session.
  private val controls=ClickService.live
  private fun connected()=controls===ClickService.live && controls.get()!=null
  private var startingAt=0L
  private var startingFrame=0L
  private var frameTime=0L
  // Arrival order belongs to this ImageReader only. Its producer's timestamp
  // need not use the same clock as Android's elapsedRealtime().
  private var frameSerial=0L
  private var lastReceiptSerial=-1L
  private var actionSerial=0L
  private var pendingImage:android.media.Image?=null
  // Accessibility traversals can block on another process. Only passive reads
  // run here. The main looper owns the task, all UI and every action check.
  private val observationWorker=java.util.concurrent.Executors.newSingleThreadExecutor { r ->
    Thread(r,"kivio-display-observer")
  }
  private val arrivalWait=DisplayArrival()
  private var windowGap=DisplayArrival.Gap.EMPTY
  private var settling=0
  // One tree from the existing launch/retry wait. Only used to rank
  // current evidence, never as an action target or as prior page text.
  private var readSample:ObservedPage?=null
  private var earlyLaunch:NativeRead.Recheck?=null
  private var retries=0
  private var unreadyKey=0
  private var profile=""
  private val access by lazy { TaskAccess(this) }
  var needsAccess=false
    private set
  var permissionNote=""
    private set
  private var requestedImages=false
  private var networkRetries=0
  private var noElements=0
  private var calculator:CalculatorProgress?=null
  private var transfer:ContactTransfer?=null
  private var contactImage:ContactImage?=null
  private var localContactsOnly=false
  private var contactScans=0
  private var missingContactTrees=0
  private var actionFrame=0L
    set(value){
      field=value
      actionSerial=frameSerial
    }
  private var scannedRows=false
  private var scannedHeader=false
  private var survey:ContactSurvey?=null
  private var binding:ContactSurvey.Row?=null
  private var explicitPick=false
  private var choosingApp=false
  private var lookup:ClickService.LookupLease?=null
  private var holdOpen=false
  var handoff=false
    private set
  val choosingContact get()=choosingApp || transfer?.reviewing==true || lookup?.run?.reviewing==true
  val messaging get()=transfer!=null
  private var otherSources=""
  private var research=DeviceResearch(TaskSources.NONE)
  private val sources get()=research.sources
  // One scoped object is shared by search, execution and verification. The
  // capability vanishes on a changed request, owner or application.
  private var boundTarget:SearchSubject?=null
  private val activeTarget:SearchSubject? get(){
    val goal=goals.singleOrNull()?:return null
    val item=sources.subject?:return null
    return boundTarget?.takeIf{goal.lookup==null && !messaging && item.matches(profile,task) &&
      it.forSubject(item,goal.app.packageId) && it.matches(goal.app.packageId,task,it.name)}
  }
  private val subject:DeviceSubject? get()=sources.subject?.takeIf{activeTarget!=null}
  private var assembled:String?=null
  private var summaryProfile=""
  private var routePending=false
  private val vision get()=access.vision(profile)
  val mayAuthorize get()=needsAccess && profile.isNotBlank() && profile==PhoneHost.get(this).executionConfiguration(profile)?.optString("id")
  private var task=""
  private var goals=listOf<NavigationGoal.Goal>()
  private var scope=listOf<TargetApp>()
  private val visited=linkedSetOf<TargetApp>()
  private val memory=TaskMemory()
  private val proof=TaskEvidence{SystemClock.elapsedRealtime()}
  private var objectives=emptyMap<TargetApp,String>()
  private var plans=0
  val checklist get()=PhoneActions.currentStage()?.takeIf { live===this }?.optJSONArray("goals")
  internal val displaySteps get() = PhoneActions.currentStage()?.takeIf { live === this }?.optJSONArray("steps")
  val verifiedCount get()=proof.count+sources.count
  val goalCount get()=proof.size+sources.size
  val stepCount get()=performed
  val modelTurns get()=plans+reads+images
  val path get()=visited.toList()
  val milestones get()=if(proof.size>0)proof.milestones else objectives.mapNotNull{(a,s)->s.takeIf{it.isNotBlank()}?.let{a.title+"  ·  "+it}}
  val actions get()=history.toList()
  private val history=mutableListOf<String>()
  private var verificationHint=""
  private val watch=LoopWatch()
  private var awaiting:Decision?=null
  private var uncertainAction=false
  private var previous:ObservedPage?=null
  private val arrival=ContentArrival()
  private val searchEdit=SearchEdit<AccessibilityNodeInfo>()
  private val visualAttempts=VisualAttempts()
  private val timings=ReplyMeter()
  private var planner:AgentPlanner?=null
  private var report:PhoneHost.TaskTurn?=null
  // Most actions already publish through progress(). Coalesce only those
  // receipt changes which would otherwise wait for a later display update.
  private var traceQueued=false
  private val flushTrace=Runnable{
    traceQueued=false
    if(!ended && !finished && live===this && PhoneActions.taskKey==(report?.id?:ticket))
      publishStage()
  }
  private val events=RunTrace(scoped=true){
    if(!traceQueued){
      traceQueued=true
      main.postDelayed(flushTrace,110)
    }
  }
  private var blockedStep:TaskHelp?=null
  private var mainOffer:MessageRequest?=null
  private var plannedReads=emptyList<GoalStep>()
  // A disconnected service or a missing window ends only the display lease.
  // Explicitly revoked grants, a locked phone and host cancellation end both.
  private fun revoked()=locked() || research.interrupted ||
    !connected() && !PhoneActions.controlsEnabled(this) ||
    mode=="shizuku" && ConnectionPermission.running() && !ConnectionPermission.authorized()
  // A verified player stays on the user's display until they close or move
  // it. Keep the preview's task key, but never report that turn twice.
  private var playerReported=false
  private fun reportToChat(text:String,cancel:Boolean=false,playing:Boolean=false){
    if(playerReported)return
    val key=report?:return
    if(playing)playerReported=true else report=null
    val abort=research.parallel && (cancel || revoked())
    val child=research.detach(abort)
    val outcome=if(finished || child!=null)text else sources.report(text,english)
    val checklist=when{
      child==null->sources.steps(proof.checklist(),english)
      proof.size>0->proof.checklist()
      else->DeviceResearch.pendingSteps(plannedReads)
    }
    val done=(finished || playing) && !abort && !proof.surveyPending && (if(child==null)sources.verified else proof.size>0 && proof.remaining.isEmpty())
    runCatching{PhoneHost.get(this).finishTask(key,outcome,done,events.snapshot(),
      checklist,retryable,SystemClock.elapsedRealtime()-serviceStart,timings.values("actions"),
      if(abort)null else blockedStep,if(messaging)"" else if(proof.size<=1 || !::app.isInitialized)task else proof.readGoal(app,objectives[app].orEmpty()),profile,notifyResult=!handoff,
      mainOffer=mainOffer,research=child,messageOutcome=ContactDelivery.status(transfer),readProof=events.reading,readCancelled=cancel)}
    mainOffer=null
  }
  private var retryable=false
  private var readOnlyRequest=false
  private var revision=0L
  private var performed=0
  private var reads=0
  private var images=0
  private val hasModel get()=profile.isNotBlank()
  private fun client()=AgentPlanner(link={ModelLink.current(this)}).measure(timings,events.timing)
    .let{if(profile==OFFLINE)it.onDevice(PhoneHost.get(this)) else it}
  private fun allowedApps()=launchers().filter{ClickService.permitted(it.packageId)}
  var result=""
    private set
  val summary get()=if(modelTurns>0)"模型规划 $plans 次 · 读控件 $reads 次 · 看图 $images 次" else "本机控件导航 · 未发送图片"
  val trail get()=history.takeLast(3).joinToString("  →  ")
  private var started = false
  @Volatile private var finished = false
  @Volatile private var paused = false
    set(value){field=value;events.timing?.pause(value)}
  private var shizuku:Shizuku.UserServiceArgs? = null
  private val client = object:ServiceConnection{
    override fun onServiceConnected(name:ComponentName?, service:IBinder?) = Unit
    override fun onServiceDisconnected(name:ComponentName?) {
      val token=instance
      if(token!=null && screen<=0 && token.released==null)onHostDeath(applicationContext,token,-1,null)
      if(live===this@BackgroundService) stop("授权服务已断开")
    }
  }
  @Volatile private var ended = false
  @Volatile private var owner = -1
  private var ownerUid = -1
  @Volatile private var screen = -1
  @Volatile private var commands:IBinder?=null
  @Volatile private var instance:DisplayOwnership.Instance?=null
  private val owners get()=DisplayLease.owners
  private var moving=false
  private var launching=false
  private var moved=false
  private var entry:ComponentName?=null
  private val ticket = UUID.randomUUID().toString()
  internal lateinit var spec:DisplaySpec
    private set
  private var frames:FrameReader?=null
  private var sink:ImageReader? = null
  private var lastFrame:Bitmap? = null
  private var frameVerified=false
  private var hint:PreviewHint?=null
  internal val previewHint:PreviewHint? get()=hint?.takeIf{
    started && !ended && !finished && !protectedPage && !needsAccess && !moving && !launching &&
      !handoff && !messaging && !choosingContact && lookup==null && !userGesture && (!paused || it.warning)
  }
  private var lastRender = 0L
  private var renderQueued=false
  private val renderFrame=Runnable(::renderLatest)
  private fun renderLatest(){
    renderQueued=false
    if(!frameVerified)return
    if(!frameOwner())return discardFrame()
    lastRender=SystemClock.uptimeMillis()
    displayFrame()
    if(publishedPhase!=displayPhase)publishStage()
  }
  private var blockedTree=false
  private var recheckFrame=false
  private val postFrameRetry=PublicPostFrame.Retry()
  private var retrySurface:Pair<Int,Int>?=null
  val protectedPage get()=blockedTree || recheckFrame
  private val english get()=englishUi()
  @Volatile private var launchVersion=0L
  val displayId get() = screen
  internal val displayPhase get() = DisplayPhase.of(screen > 0, started, frameVerified,
    frameTime >= startingFrame && (pendingImage != null || lastFrame != null), finished)
  private var publishedPhase: DisplayPhase? = null
  private var foregroundPromoted = false
  val isPaused get() = paused
  val isComplete get() = finished
  val packageId get() = if(::app.isInitialized)app.packageId else ""
  val submitted get() = if(::app.isInitialized)app.title else "后台任务"
  override fun onBind(i:Intent?) = null

  private fun promoteForeground() {
    if(foregroundPromoted)return
    val nm=getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel(CHANNEL,"Agent 后台操作",NotificationManager.IMPORTANCE_LOW))
    if(Build.VERSION.SDK_INT>=34)
      startForeground(NOTICE,notification(),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    else startForeground(NOTICE,notification())
    foregroundPromoted=true
  }

  override fun onStartCommand(i:Intent?,flags:Int,id:Int):Int {
    if(i?.action in setOf("pause","resume","stop")){
      if(i?.getStringExtra("task")!=ticket || live!==this) {
        if(live==null)stopSelf()
        return START_NOT_STICKY
      }
      when(i?.action){
        "stop"->closeByUser()
        "pause"->if(!paused)toggle()
        "resume"->if(paused && !locked() && valid())toggle()
      }
      return START_NOT_STICKY
    }
    if(live!=null)return START_NOT_STICKY
    pageProgress=PageProgress(ticket)
    val apps=allowedApps()
    val source=i?.getStringExtra("target")
    val initial=apps.firstOrNull{it.packageId==source}
    task=i?.getStringExtra("goal").orEmpty()
    profile=i?.getStringExtra("profile").orEmpty()
    mode=i?.getStringExtra("mode").orEmpty()
    val steps=i?.getStringExtra("steps")
    val parent=i?.getStringExtra("turn")
    if(parent!=null)report=PhoneHost.TaskTurn(i.getStringExtra("chat").orEmpty(),i.getIntExtra("index",-1),parent)
    // Keep a finished independent search even when setup changes between
    // validation and the service taking ownership of this turn.
    val handedOff=PhoneHost.get(this).takeSources(report)
    if(handedOff!=null)research=DeviceResearch(handedOff)
    if(owners.recheck{owner->displayAbsent(applicationContext,owner)}){
      cancelTask(if(english)"Previous display release is not confirmed. No automation started."
        else "上一个副屏尚未确认释放，本次未执行操作。")
      return START_NOT_STICKY
    }
    val decoded=steps?.let{runCatching{GoalPlan.decode(it)}.getOrNull()}
    val planned=decoded?.device.orEmpty()
    readOnlyRequest=planned.isNotEmpty() && planned.size==decoded?.steps?.size &&
      planned.all{it.tool=="phone" && it.value=="inspect" && it.lookup==null}
    if(research.parallel)plannedReads=planned
    if(research.interrupted){
      cancelTask(if(english)"Stopped" else "已停止")
      return START_NOT_STICKY
    }
    if(Build.VERSION.SDK_INT<34 || !TaskRouter.accepts(task) || !hasModel || source!=null && initial==null ||
      !connected() || mode !in setOf("adb","shizuku","root","lsposed") || locked()){
      stop("环境或目标已变化，请重新检查")
      return START_NOT_STICKY
    }
    if(steps!=null){
      if(planned.isEmpty() || PhoneHost.get(this).executionConfiguration(profile)?.optString("id")!=profile){
        cancelTask("计划或模型已改变");return START_NOT_STICKY
      }
      val resolved=TaskSources.resolve(decoded?.steps?.size!=planned.size,handedOff)
      if(resolved!==handedOff){
        research.detach(cancel=true)
        research=DeviceResearch(resolved)
      }
      holdOpen=planned.singleOrNull()?.let{it.tool=="open" && it.surface=="background"}==true
      if(planned.singleOrNull()?.value=="contactTransfer"){
        val request=PhoneHost.get(this).takeMessage(report)
        if(request==null || task!=request.app || planned.single().target!=request.app ||
          TaskRouter.bind(request.app,apps,task)?.packageId!=request.packageId){stop("消息已过期，未发送");return START_NOT_STICKY}
        val channels=request.searchApps.ifEmpty{listOf(request.channel)}
        val available=CommunicationApps.available(this,if(channels.size==1)request.app else "")
        if(channels.first()!=request.channel || !available.containsAll(channels) ||
          channels.size>MessageDestinations.MAX_APPS || channels.distinctBy{it.packageId}.size!=channels.size){
          stop("可用的通信应用已变化，未发送");return START_NOT_STICKY
        }
        if(channels.size>1)survey=ContactSurvey(channels)
        transfer=ContactDelivery.start(this,report,request)
      }
      goals=TaskRouter.resolve(planned, apps, task)
      if(goals.isEmpty()){stop("指定的应用已不可用");return START_NOT_STICKY}
      val update=PhoneHost.get(this).readUpdate(report,task)
      if(!ReadScope.accepts(goals.map{it.app}.distinct(),update,apps)){
        cancelTask(if(english)"App selection changed. Stopped." else "查阅范围已变更，已停止原任务。")
        return START_NOT_STICKY
      }
      boundTarget=goals.singleOrNull()?.takeIf{it.lookup==null && !messaging}?.let{goal->
        sources.subject?.let{SearchSubject.bind(it,profile,task,goal.app)}
      }
      proof.start(goals.mapIndexed{n,g->
        val step=planned[n]
        val math=if(step.tool=="calculate")CalculatorGoal.formula(step.value) else null
        val objective=if(goals.size==1 && step.tool=="phone" && step.value=="inspect" && g.lookup==null)
          PostEvidence.objective(g.app,g.query,task) else g.query
        TaskEvidence.Item(g.app,objective,step.tool=="open",math,OnScreenGoal.isolatedPage(step,g.app),g.lookup,step.coverage,task)
      },update,activeTarget?.takeUnless{it.playback})
      objectives=goals.groupBy{it.app}.mapValues{(_,list)->list.joinToString("，"){it.query}}
      plans=1
    }
    scope=survey?.apps?.map{channel->apps.single{it.packageId==channel.packageId}}?:goals.map{it.app}.distinct()
    if(goals.isNotEmpty())app=goals.first().app
    if(sources.subject?.playback==true){
      if(!readOnlyRequest || research.parallel || !proof.bindPlayback(app,subject,profile)){
        cancelTask("播放目标已变化，已停止。")
        return START_NOT_STICKY
      }
      readOnlyRequest=false
    }
    routePending=goals.isEmpty()
    PhoneActions.lastTask=null
    val nm=getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel(CHANNEL,"Agent 后台操作",NotificationManager.IMPORTANCE_LOW))
    if(!nm.areNotificationsEnabled() || nm.getNotificationChannel(CHANNEL).importance==NotificationManager.IMPORTANCE_NONE){
      stop("请开启后台操作通知，便于随时停止");return START_NOT_STICKY
    }
    try {
      promoteForeground()
      if(report==null)report=runCatching{PhoneHost.get(this).beginTask(task)}.getOrNull()
      otherSources=if(research.parallel)"" else sources.text
      PhoneActions.taskKey=report?.id?:ticket
      spec=virtualDisplaySpec()
      frames=FrameReader(spec)
      val reader=ImageReader.newInstance(spec.width,spec.height,PixelFormat.RGBA_8888,3)
      sink=reader
      reader.setOnImageAvailableListener(::receiveFrame,main)
      last=""
      live=this
      progress("正在核对副屏权限")
      research.observe {
        if(!ended && !finished && live===this)progress(last)
      }
      if(ended)return START_NOT_STICKY
      main.postDelayed({if(screen<=0)stop("连接超时，请确认授权服务运行中")},if(mode=="adb")90000L else 18000L)
      guard()
      if(ended)return START_NOT_STICKY
      main.postDelayed({stop("本次副屏会话已到 15 分钟")},900000)
      // An assistant cold start can race the asynchronous framework handshake.
      // Don't bind to a shell worker while a module probe is in flight.
      val service=ConnectionPermission.connected
      if(mode!="adb" && service!=null && !SystemDisplay.ready)SystemDisplay.probe(service)
      prepareHost(SystemClock.elapsedRealtime()+if(service!=null)1400L else 0L)
    }catch(_:Exception){ stop("无法准备独立副屏，请检查通知和授权服务") }
    return START_NOT_STICKY
  }

  private fun prepareHost(deadline:Long){
    if(ended || acceptingHost || live!==this)return
    if(mode!="adb" && !ConnectionPermission.rootKnown(this) && !SystemDisplay.ready && ConnectionPermission.connected!=null &&
        SystemClock.elapsedRealtime()<deadline){
      main.postDelayed({prepareHost(deadline)},80)
      return
    }
    if(locked() || !connected())return lostDisplay()
    val rootKnown=ConnectionPermission.rootKnown(this)
    mode=DisplayAuthority.beforeLease(mode,SystemDisplay.ready,rootKnown,
      mode=="shizuku" && !rootKnown && ConnectionPermission.authorized())?:return stop(
        if(mode=="lsposed")"LSPosed 系统副屏尚未连接，请检查系统框架作用域和模块版本" else "副屏授权已变化，请复查权限")
    acceptingHost=true
    try{
      when(mode){
        "adb"->progress("等待开发者测试连接 · 90 秒内有效")
        "lsposed"->framework()
        "root"->root()
        "shizuku"->{
          progress("正在连接 Shizuku")
          val args=Shizuku.UserServiceArgs(ComponentName(this,DisplayHost::class.java))
            .daemon(false).processNameSuffix("kivioDisplay").tag("kivio-display").version(29)
          shizuku=args
          Shizuku.bindUserService(args,client)
        }
      }
    }catch(_:Exception){stop("无法连接副屏服务，请复查授权")}
  }

  private fun framework(){
    progress("正在创建独立副屏 · LSPosed")
    thread(name="system-display"){
      val opened=SystemDisplay.open(ticket){
        !ended && live===this && acceptingHost && mode=="lsposed" && owner<0 && screen<0
      }
      if(!opened)main.post{
        if(!ended && owner<0)stop("LSPosed 系统副屏未连接，请复查系统框架作用域")
      }
    }
    main.postDelayed({if(!ended && owner<0)stop("LSPosed 系统副屏未响应，请复查模块版本")},4000)
  }

  @Volatile private var rootWorker:java.lang.Process?=null
  private fun rootUnavailable(reason:String){
    if(ended || live!==this || mode!="root" || screen>=0)return
    // The provider and fallback share a lock. Never replace a host that has
    // taken the surface, even if its reply has not yet reached the app.
    val recover=synchronized(this){
      if(owner!=-1)return
      DisplayAuthority.recoverFramework(mode,owner,screen,started,SystemDisplay.ready)
        .also{if(it)mode="lsposed" else acceptingHost=false}
    }
    rootWorker?.destroy()
    if(!recover || locked() || !connected())return stop(reason)
    framework()
  }

  private fun root(){
    progress("正在创建独立副屏 · Root")
    val apk=applicationInfo.sourceDir
    if(!Regex("^/data/app/[a-zA-Z0-9_.=/~+-]+/base\\.apk$").matches(apk))return rootUnavailable("安装路径不支持")
    main.postDelayed({rootUnavailable("Root 副屏进程未及时连接，请在权限管理中复查授权")},4000)
    thread(name="approved-display"){
      runCatching{
        val process=ProcessBuilder("su","-c","CLASSPATH='$apk' /system/bin/app_process /system/bin app.kivio.agent.DisplayHost")
          .redirectErrorStream(true).start()
        rootWorker=process
        try {
          if(ended || mode!="root" || !acceptingHost)return@runCatching
          process.outputStream.use{it.write(ticket.toByteArray(Charsets.US_ASCII))}
          process.inputStream.use{stream->val buf=ByteArray(1024);while(stream.read(buf)>=0)Unit}
          process.waitFor()
        }finally{if(process.isAlive)process.destroy();rootWorker=null}
      }
      main.post{
        val token=instance
        if(token!=null && screen<=0 && token.released==null)onHostDeath(applicationContext,token,-1,null)
        if(!ended && screen<=0 && mode=="root"){
          if(owner<0)rootUnavailable("Root 副屏进程未就绪，请在权限管理中重新验证 Root")
          else stop("Root 已连接，创建副屏时进程退出")
        }
      }
    }
  }

  @Synchronized fun lease(uid:Int,pid:Int,method:String,key:String?,extras:Bundle?):Bundle? {
    if(ended || !acceptingHost || live!==this || pid<=0) return null
    if(!DisplayAuthority.allows(mode,uid))return null
    if(mode=="root" && key!=ticket)return null
    if(mode=="lsposed" && (!SystemDisplay.ready || key!=ticket))return null
    if(method=="open"){
      if(owner!=-1 || screen>0)return null
      val surface=sink?.surface?:return null
      instance=owners.claim(ticket,uid,pid)?:return null
      owner=pid
      ownerUid=uid
      return Bundle().apply{
        putString("lease",ticket)
        putParcelable("surface",surface)
        putInt("width",spec.width)
        putInt("height",spec.height)
        putInt("density",spec.density)
      }
    }
    if(pid!=owner || uid!=ownerUid || key!=ticket)return null
    if(method=="lock"){
      val id=extras?.getInt("id",-1)?:return null
      if(id<=0 || id!=screen)return null
      // Authenticate first. Query our own user, never the Binder caller's.
      // The host is waiting synchronously, so don't enqueue on the UI thread.
      val identity=Binder.clearCallingIdentity()
      return try{
        val state=lockState(id)
        Bundle().apply{putInt("id",id);putInt("state",state)}
      }finally{Binder.restoreCallingIdentity(identity)}
    }
    if(method=="ready"){
      val id=extras?.getInt("id",-1)?:return null
      val binder=extras.getBinder("owner")?:return null
      if(screen!=-1 || id<=0)return null
      val token=instance?:return null
      if(!owners.ready(token,id))return null
      val appCtx=applicationContext
      runCatching{binder.linkToDeath({onHostDeath(appCtx,token,id,binder)},0)}.getOrElse{
        onHostDeath(appCtx,token,id,binder)
        return null
      }
      commands=binder
      screen=id
      main.post{
        if(!ended && live===this && instance===token && commands===binder && owners.active(token,id)){
          events.timing?.event(AgentTiming.DISPLAY,SystemClock.elapsedRealtime()-serviceStart)
          progress(if(routePending)"正在安排应用顺序" else "正在准备应用")
          startTarget(0)
        }
      }
    }else if(method!="active" || !owners.active(instance,screen))return null
    return Bundle().apply {putBoolean("ok",!ended)}
  }

  internal fun hostEnded(token:DisplayOwnership.Instance,code:String?){
    main.post{
      if(instance!==token || live!==this)return@post
      if(ended){stopSelf();return@post}
      val reason=when(code){
        "client" -> "副屏服务无法核验 Kivio 身份，请检查应用版本和授权"
        "focus" -> "系统缺少焦点隔离，未执行"
        "ime_pending", "ime" -> "系统还没确认副屏键盘已隔离。未切换主屏，点重试可重新建立副屏。"
        "ime_denied" -> "系统拒绝了副屏键盘隔离请求。请检查后台服务授权，主屏未切换。"
        "ime_service" -> "暂时连不上系统窗口服务。点重试可重新建立副屏。"
        "ime_api" -> "未找到副屏的键盘隔离接口，已保留主屏操作。"
        "ime_error" -> "系统未能验证副屏键盘状态，已安全关闭副屏。"
        "display" -> "系统未批准受信任副屏"
        else -> "副屏已关闭"
      }
      retryable=token.released==true && code in setOf("ime","ime_pending","ime_service") && !started && screen<0
      stop(reason)
    }
  }

  // Keep the lease guard until the host has replied. A pause, manual gesture
  // or a new task must invalidate a return that is waiting in Binder.
  private data class BackLease(val generation:Int,val version:Long,val deadline:Long)
  @Volatile private var returning:BackLease?=null
  private fun backActive(lease:BackLease)=returning===lease && !paused && !userGesture && !finished &&
    !ended && epoch==lease.generation && launchVersion==lease.version && SystemClock.elapsedRealtime()<lease.deadline
  private fun serviceAvailable()=DisplayAuthority.serviceAvailable(mode,{SystemDisplay.ready},ConnectionPermission::authorized)
  private fun lockState(id:Int)=DisplayAuthority.lockState(id,{
    !ended && acceptingHost && live===this && screen==id && owners.active(instance,id) && commands?.isBinderAlive==true && connected() &&
      returning?.let(::backActive)!=false && serviceAvailable()
  }){
    val users=getSystemService(UserManager::class.java)
    val guard=getSystemService(KeyguardManager::class.java)
    users.isUserUnlocked && !guard.isKeyguardLocked && !guard.isDeviceLocked
  }
  private fun locked()=try{getSystemService(KeyguardManager::class.java).isKeyguardLocked}
    catch(_:RuntimeException){true}
  private fun valid()=displayLoss()==null
  private fun displayLoss():DisplayLoss? {
    if(ended || live!==this)return DisplayLoss.OWNER
    if(!connected())return DisplayLoss.controls(PhoneActions.controlsEnabled(this),ClickService.live.get()!=null)
    if(locked())return DisplayLoss.LOCKED
    if(screen<=0 || !owners.active(instance,screen) || commands?.isBinderAlive!=true)return DisplayLoss.HOST
    if(!serviceAvailable())return DisplayLoss.ACCESS
    return try{
      val display=getSystemService(DisplayManager::class.java).getDisplay(screen)
      when{
        display==null || !display.isValid->DisplayLoss.DISPLAY
        display.name!="Kivio Agent "+ticket || (display.flags and DisplayHost.REQUIRED)!=DisplayHost.REQUIRED->DisplayLoss.OWNER
        else->null
      }
    }catch(_:RuntimeException){DisplayLoss.DISPLAY}
  }
  private fun lostDisplay(reason:DisplayLoss=displayLoss()?:DisplayLoss.OWNER){
    if(ended)return
    if(reason in setOf(DisplayLoss.REBOUND,DisplayLoss.DISCONNECTED,DisplayLoss.DISABLED))
      AgentTiming.CONTROLS_GONE.mark() else AgentTiming.DISPLAY_GONE.mark()
    retryable=reason.mayRetry(readOnlyRequest && !messaging && !protectedPage && !userGesture &&
      !handoff && !finished && !locked(),uncertainAction || awaiting?.type in setOf("tap","type"))
    if(reason==DisplayLoss.DISABLED || reason==DisplayLoss.LOCKED)cancelTask(reason.message(english))
    else stop(reason.message(english))
  }

  // The user's live preview belongs to the verified local display. OCR and
  // sharing have separate grants. Never retain frames across a lease change.
  private fun frameOwner()=started && !finished && !launching && !moving && !needsAccess &&
    !blockedTree && (!recheckFrame || !paused) && PhoneActions.taskKey==(report?.id?:ticket) && valid()

  private fun drainFrame(source:ImageReader?){
    runCatching{source?.acquireLatestImage()?.close()}
  }

  // Main looper only. With maxImages=3 one pending Image leaves two slots
  // for acquireLatestImage to drop older buffers. Throttle only rendering.
  private fun receiveFrame(source:ImageReader){
    if(source!==sink || !frameOwner()){
      if(source===sink && frameVerified)discardFrame() else drainFrame(source)
      return
    }
    // A static page may draw only once before the initial window check.
    // Leave it in the system queue until allowFrames verifies the owner.
    if(!frameVerified)return
    val image=runCatching{source.acquireLatestImage()}.getOrNull()?:return
    pendingImage?.close()
    pendingImage=image
    frameTime=SystemClock.elapsedRealtime()
    frameSerial++
    if(!renderQueued){
      renderQueued=true
      main.postDelayed(renderFrame,(lastRender+125L-SystemClock.uptimeMillis()).coerceAtLeast(0L))
    }
  }

  // This proves a buffer was acquired after dispatch. The contact reader
  // still has to check the live window, search field, row and exact pixels.
  private fun contactFrameReady():Boolean {
    if(!frameVerified || paused || !access.automatic())return false
    // A synchronous tree recheck can block delivery of the image listener.
    // Pull again before comparing the crop, including the last pre-tap check.
    receiveFrame(sink?:return false)
    return frameVerified && frameSerial>actionSerial && frameTime>=startingFrame &&
      frameTime>=actionFrame && (pendingImage!=null || lastFrame!=null)
  }

  // Holding just the latest Image costs no bitmap conversion. Only the local
  // preview, bounded local label check or authorized vision request maps it.
  private fun frame():Bitmap?{
    if(!frameVerified)return null
    if(!frameOwner()){discardFrame();return null}
    val image=pendingImage?:return lastFrame
    pendingImage=null
    image.use{lastFrame=runCatching{frames?.read(it)}.getOrNull()}
    if(lastFrame==null)discardFrame()
    return lastFrame
  }
  private fun startTarget(tryNo:Int){
    if(ended||paused)return
    if(!valid()){
      if(tryNo<24)main.postDelayed({startTarget(tryNo+1)},180)
      else stop("独立副屏未就绪")
      return
    }
    if(routePending)planRoute() else launch(app)
  }

  private fun needAccess(){
    discardFrame()
    val provider=PhoneHost.get(this).executionConfiguration(profile)?:return accessChanged("模型已更换，请重新开始")
    if(profile!=provider.optString("id"))return accessChanged("模型已切换，请重新开始")
    requestedImages=access.automatic()
    val host=android.net.Uri.parse(provider.optString("endpoint")).host.orEmpty()
    val data=if(requestedImages)"任务、整页文字、位置和必要的截图" else "任务、整页文字和位置"
    permissionNote="允许将"+data+"发给 "+provider.optString("model")+"（"+host+"）？"
    needsAccess=true
    pause(permissionNote)
  }
  fun useLocalContacts(){
    if(!messaging || !paused || !mayAuthorize || ended || !valid())return
    localContactsOnly=true
    needsAccess=false
    toggle()
  }
  fun authorize(remember:Boolean){
    if(!paused || !mayAuthorize || ended || locked() || !valid())return
    access.allow(profile,remember,requestedImages&&access.automatic())
    needsAccess=false
    toggle()
  }
  fun onRevoked(id:String){
    if(Looper.myLooper()!=main.looper){main.post{onRevoked(id)};return}
    if(ended || finished || id.isBlank())return
    if(profile==id && proof.playback!=null && !playerReported)return cancelTask("播放授权已变更，已停止。")
    if(profile==id)discardFrame()
    if(id==profile && research.parallel)return cancelTask("当前模型的页面读取授权已撤销")
    if(messaging){
      if(profile==id){
        access.clear()
        transfer?.forgetAssessment()
        transfer?.resultReader?.clear()
        transfer?.progress?.clear()
        if(planner!=null || needsAccess)return stop("当前模型的页面读取授权已撤销")
      }
      return
    }
    if(profile==id){
      memory.clear()
      proof.forgetPages()
      verificationHint=""
      access.clear()
    }
    val pending=hasModel && !protectedPage && (planner!=null || needsAccess)
    when(DisplayRevocation.resolve(id,profile,summaryProfile,pending,access.text(profile))){
      DisplayRevocation.LOCAL->Unit
      DisplayRevocation.KEEP_RESULT->{
        val result=sources.report(assembled?:return,english)
        invalidate()
        summaryProfile=""
        otherSources=""
        assembled=if(paused)result else null
        if(!paused)complete(result)
      }
      DisplayRevocation.PAUSE->{
        needsAccess=false
        pause(if(english)"Text only. Resume to check the page again." else "已改为仅允许界面文字。继续后会重新检查页面。")
      }
      DisplayRevocation.ASK->needAccess()
    }
  }

  private fun retryObservation(error:Throwable?,retry:()->Unit,readOnly:Boolean=false):Boolean{
    if(error==null){networkRetries=0;return false}
    val delay=observationDelay(error,networkRetries,readOnly)?:return false
    if(!pageProgress.retry())return false
    networkRetries++
    events.retry(checkReason(error))
    val stamp=epoch
    progress(if(english)"Checking the screen again" else "正在重新观察当前页面")
    main.postDelayed({if(epoch==stamp && !paused && !ended && valid())retry()},delay)
    return true
  }
  private fun planRoute(){
    if(ended||paused||!valid()||planner!=null)return
    if(!hasModel)return pause("暂时没认出任务。可以补充要查的内容，或先在聊天顶部添加模型。")
    val provider=PhoneHost.get(this).executionConfiguration(profile)?:return accessChanged("模型已更换，请重新开始")
    if(provider.optString("id")!=profile)return accessChanged("模型已切换，请重新发起任务")
    if(!access.text(profile))return needAccess()
    val options=TaskRouter.capabilities(allowedApps())
    if(options.isEmpty())return pause("手机上没有找到支持此任务的应用")
    val client=client()
    planner=client
    val generation=++epoch
    val goal=task
    progress("正在判断需要哪些应用")
    plans++
    thread(name="kivio-route"){
      val plan=runCatching{client.plan(provider,goal,options)}
      main.post{
        if(ended||paused||generation!=epoch||planner!==client)return@post
        planner=null
        if(!valid())return@post stop("副屏已失效")
        if(!access.text(profile)||PhoneHost.get(this).executionConfiguration(profile)?.optString("id")!=profile)
          return@post accessChanged("模型或授权已变更，已暂停")
        if(retryObservation(plan.exceptionOrNull(),::planRoute))return@post
        val route=plan.getOrNull()?:return@post pause((plan.exceptionOrNull() as? DecisionError)?.message?:"模型无法规划这项任务，请检查服务或补充指令")
        goals=TaskRouter.fromCapabilities(route.use,allowedApps())
        if(goals.isEmpty())return@post pause("任务目标不够明确，请补充你想得到的结果")
        scope=goals.map{it.app}.distinct()
        objectives=goals.map{it.app}.zip(route.objectives).toMap()
        proof.start(goals.mapIndexed{n,g->TaskEvidence.Item(g.app,route.objectives[n],
          coverage=route.coverage.getOrNull(n).orEmpty(),request=task)})
        routePending=false
        launch(goals.first().app)
      }
    }
  }
  private var destinationStage:OnScreenStage?=null
  private var waitingForPage=0
  private fun launch(next:TargetApp) {
    hint=null
    readSample=null
    earlyLaunch=null
    searchEdit.clear()
    pageProgress=pageProgress.anotherPage()
    if(!valid()||next !in scope||!ClickService.permitted(next.packageId))return stop("目标超出本次授权")
    if(ended || finished || paused || routePending || launching || moving)return
    val service=ClickService.live.get()?:return stop("无障碍服务已断开")
    // The last accessibility event can outlive a dismissed activity. Let
    // the host check live primary tasks before dispatch, using the cached
    // owner only if the platform cannot expose task metadata.
    val source:Context=focusedPreview()?.activity?:service
    // getLaunchIntentForPackage may choose CATEGORY_INFO rather than the
    // entry that Android shows in the launcher. Both displays must agree.
    val intent=runCatching{AssistantTasks.visible(this,next.packageId)}.getOrNull()
      ?:return stop("未找到${next.title}的桌面入口，请检查应用是否已启用")
    if(intent.component?.packageName!=next.packageId)return stop("启动目标已经改变")
    // A launcher entry is not a document. Use Android's normal task reset
    // contract without forcing a second document instance of a chat app.
    intent.flags=Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
    val component=intent.component?:return stop("无法确认应用入口")
    val control=commands?:return stop("副屏服务已断开")
    val destination=screen
    launching=true
    discardFrame()
    progress("正在打开 "+next.title)
    arrivalWait.clear()
    val now=SystemClock.elapsedRealtime()
    val deadline=arrivalWait.dueBy(now,true)
    fun timeout()=stop(if(english)"Display ready · Could not confirm the launch of ${next.title} in time."
      else "副屏已创建，未能及时确认${next.title}的启动结果。已停止，未重复启动。")
    val stalled=Runnable{if(!ended && launching && screen==destination && control===commands)timeout()}
    main.postDelayed(stalled,deadline-now)
    thread(name="display-launch"){
      if(ended || SystemClock.elapsedRealtime()>=deadline)return@thread
      val code=runCatching{DisplayTasks.request(control,ticket,DisplayTasks.OPEN,component)}
        .getOrElse{if(it is SecurityException)DisplayTasks.DENIED else DisplayTasks.TRANSPORT}
      main.post opened@{
        main.removeCallbacks(stalled)
        launching=false
        if(ended || finished || screen!=destination || control!==commands)return@opened
        if(!valid())return@opened stop("副屏已失效")
        if(SystemClock.elapsedRealtime()>=deadline)return@opened timeout()
        fun failed(reason:Int){
          val pending=transfer?.takeIf{survey==null && !started && it.beforeLookup() && it.draft.packageId==next.packageId}
          if(pending!=null && arrivalWait.mayOfferMain(reason))mainOffer=pending.draft
          if(reason==DisplayTasks.ACTIVE && mainOffer!=null)
            return stop(if(english)"${next.title} is already on the main screen." else "${next.title} 正在主屏使用，已保留当前窗口。")
          if(reason!=DisplayTasks.ACTIVE){
            val message=arrivalWait.launchFailure(next.title,mode,reason,english)
            return when(reason){
              DisplayTasks.LOCKED,DisplayTasks.INACTIVE_USER->cancelTask(message)
              else->stop(message)
            }
          }
          stop(if(english)
            "${next.title} is in use. Ask to use the main screen or switch apps first."
            else "${next.title} 正在主屏使用，已保留当前窗口。可指定在主屏操作，或切到其他应用后重试。")
        }
        when(code){
          DisplayTasks.OK,DisplayTasks.CONFIRMED->Unit
          DisplayTasks.ACTIVE->return@opened failed(code)
          DisplayTasks.UNSUPPORTED->return@opened failed(DisplayTasks.TASK_QUERY)
          DisplayTasks.MISSING_TASK_API,DisplayTasks.NO_COMMAND->{
            // No app launch was dispatched. This covers a missing task API
            // and a system command that could not even start.
            // Retain the standard Android path only on the very same display.
            if(service.onPrimaryDisplay(next.packageId))return@opened failed(DisplayTasks.ACTIVE)
            if(runCatching{AssistantTasks.visible(this,next.packageId).component}.getOrNull()!=component)
              return@opened failed(DisplayTasks.NO_ENTRY)
            try{
              if(!getSystemService(ActivityManager::class.java).isActivityStartAllowedOnDisplay(source,screen,intent))
                return@opened failed(DisplayTasks.BLOCKED)
              if(!valid())return@opened failed(DisplayTasks.STALE)
              val primary=try{
                val users=getSystemService(UserManager::class.java)
                users.isSystemUser && users.isUserForeground
              }catch(_:RuntimeException){return@opened failed(DisplayTasks.USER_CHECK)}
              if(!primary)return@opened failed(DisplayTasks.INACTIVE_USER)
              val state=lockState(destination)
              if(state!=DisplayTasks.OK)return@opened failed(state)
              if(SystemClock.elapsedRealtime()>=deadline)return@opened timeout()
              source.startActivity(intent,ActivityOptions.makeBasic().setLaunchDisplayId(screen).toBundle())
            }catch(_:SecurityException){return@opened failed(DisplayTasks.DENIED)}
            catch(_:ActivityNotFoundException){return@opened failed(DisplayTasks.NO_ENTRY)}
            catch(_:RuntimeException){return@opened failed(DisplayTasks.APP_LAUNCH_ERROR)}
          }
          else->return@opened failed(code)
        }
        entry=component
        onDispatched(next)
      }
    }
  }

  private fun onDispatched(next:TargetApp) {
      controls.get()?.clearStrip(screen)
      startingFrame=SystemClock.elapsedRealtime()
      blockedTree=false
      recheckFrame=false
      retrySurface=null
      launchVersion++
      discardFrame()
      app=next
      lookup=null
      destinationStage=null
      calculator=proof.calculation(next)?.let(::CalculatorProgress)
      started=true
      startingAt=SystemClock.elapsedRealtime()
      unreadyKey=0
      previous=null
      awaiting=null
      settling=0
      retries=0
      noElements=0
      if(mode=="root")RootCheck.remember(this)
      progress("正在打开 "+next.title)
      if(paused)verifyPausedPreview(launchVersion)
      else schedule(if(calculator!=null)CalculatorProgress.launchDelay(0) else 370)
  }
  @Volatile private var userGesture=false
  val canMove get()=!messaging && paused && canTakeOver && frameVerified && !userGesture && entry?.packageName==packageId && commands!=null
  internal fun moveToMain(view:TaskPreview){
    if(!canMove || previewTarget(view)==null)return
    val control=commands?:return
    val target=entry?:return
    val version=launchVersion
    invalidate()
    moving=true
    progress(if(english)"Moving to main screen…" else "正在移到主屏…")
    fun uncertain(){
      discardFrame()
      cancelTask(if(english)"Check the main screen. Move not verified." else "请查看主屏，未能核实迁移结果")
    }
    val now=SystemClock.elapsedRealtime()
    val deadline=arrivalWait.dueBy(now,false)
    val stalled=Runnable{if(!ended && moving && version==launchVersion && control===commands)uncertain()}
    main.postDelayed(stalled,deadline-now)
    thread(name="display-handoff"){
      if(ended || SystemClock.elapsedRealtime()>=deadline)return@thread
      val result=runCatching{DisplayTasks.request(control,ticket,DisplayTasks.HANDOFF,target)}
        .getOrDefault(DisplayTasks.UNVERIFIED)
      main.post returning@{
        main.removeCallbacks(stalled)
        moving=false
        if(ended || finished || version!=launchVersion || control!==commands)return@returning
        if(SystemClock.elapsedRealtime()>=deadline)return@returning uncertain()
        arrivalWait.clear()
        when(result){
          DisplayTasks.OK->{
            moved=true
            discardFrame()
            val message=if(english)"Moved $submitted to the main screen" else "已将 $submitted 移到主屏"
            if(handoff)complete(message)
            else cancelTask(message+if(english)" · Automation stopped" else " · 自动操作已停止")
          }
          DisplayTasks.UNVERIFIED->uncertain()
          else->{
            progress(if(english)"Couldn’t move this task. Keep using the preview." else "暂时无法迁移，请继续使用副屏")
            verifyPausedPreview(version)
          }
        }
      }
    }
  }
  // Only a user gesture on the paused preview can reveal a missing entry.
  // No app transfer, change of instruction, contact selection or draft edit.
  val canShowEntry get()=paused && android.os.Build.VERSION.SDK_INT>=34 && frameVerified &&
    transfer?.canGuideEntry==true && PhoneHost.get(this).ownsMessage(report)
  val canTakeOver get()=!moving && !launching && screen>0 && started && !ended && !finished && !needsAccess &&
    !protectedPage && (!messaging || canShowEntry) && !choosingContact
  fun takeOver(){
    if(!canTakeOver || !valid())return
    PhoneHost.get(this).discardChoice(report)
    if(messaging)return progress(if(english)"Open contact search, then tap Resume." else "请在副屏打开好友搜索框，然后点「继续」")
    if(!paused)pause("自动执行已暂停，可操作副屏",user=research.parallel)
    else progress("自动执行已暂停，可操作副屏")
  }
  private fun canControl(view:TaskPreview)=frameVerified && paused && canTakeOver &&
    !userGesture && valid() && focusedPreview()===view
  internal fun previewTarget(view:TaskPreview):PreviewTarget?{
    if(!canControl(view))return null
    val page=ClickService.live.get()?.observe(screen,packageId)?:return null
    if(page.blocked){protectPage();return null}
    if(page.app!=packageId || messaging && (page.hasDraft || page.nodes.any{it.kind=="search"}))return null
    return PreviewTarget(screen,launchVersion,epoch,page)
  }
  internal fun touch(view:TaskPreview,target:PreviewTarget,stroke:PreviewStroke):Boolean{
    if(!canControl(view) || !target.belongsTo(screen,launchVersion,epoch) || target.app!=packageId)return false
    val service=ClickService.live.get()?:return false
    userGesture=true
    val ok=runCatching{
      service.previewStroke(target,stroke,::protectPage){sent->
        userGesture=false
        if(ended || live!==this)return@previewStroke
        if(!sent){if(view.current)view.gestureMiss();return@previewStroke}
        // The page may have changed under an old model decision. Always
        // observe again; do not credit a manual gesture to the agent.
        previous=null
        awaiting=null
        noElements=0
        settling=0
        retries=0
        watch.clear()
        if(history.lastOrNull()!="用户接管了副屏")history.add("用户接管了副屏")
      }
    }.getOrDefault(false)
    if(!ok)userGesture=false
    return ok
  }
  fun toggle(){
    if(userGesture)return
    if(moving||launching||screen<=0||ended||finished||needsAccess||handoff||choosingContact||!valid())return
    if(!paused)return pause(if(english)"Paused" else "已暂停", user=true)
    proof.clearQuestion()
    transfer?.resumeEntry()
    unreadyKey=0
    arrivalWait.clear()
    paused=false
    retries=0
    watch.clear()
    destinationStage=null
    proof.resumeReview()
    verificationHint=""
    assembled?.let{return complete(it)}
    if(routePending)return planRoute()
    if(!started)return launch(goals.first().app)
    progress(if(protectedPage){if(english)"Checking the page again" else "正在重新检查页面"} else "继续观察副屏")
    schedule(240)
  }
  /** Use the user's new instruction on the next observation. It cannot
   * expand the consented app scope or turn an isolated task into a foreground one. */
  fun guide(text:String):Boolean {
    val key=report?:return false
    // Stopping is allowed even while editing a message. Never interpret
    // another guide as a change to the bound recipient or the draft.
    if(!ended && !finished && !handoff && cancelsTask(text)){
      invalidate()
      cancelTask(if(english)"Stopped" else "已停止")
      return true
    }
    if(messaging || choosingContact || handoff || ended || finished || text.isBlank() || !::app.isInitialized)return false
    // A bound request cannot be retitled in place. The owning host merges
    // the user's new instruction and re-resolves it under a fresh generation.
    if(activeTarget!=null || proof.playback!=null){
      invalidate()
      cancelTask(if(english)"Request changed. Stopped the previous action." else "请求已更改，已停止原操作。")
      return false
    }
    val edit=ReadScope.revise(scope,app,text)
    val narrowed=edit.apps!=scope
    val combined=guidedPrompt(task,text)
    val ready=canTakeOver && valid() && hasModel && !userGesture && assembled==null && !routePending && TaskRouter.accepts(combined)
    if(!ready && !narrowed)return false
    if(!paused || !access.text(profile) || revoked() || !PhoneHost.get(this).ownsLookup(key))proof.clearQuestion()
    if(narrowed){
      invalidate()
      if(!ready || app !in edit.apps || research.parallel || otherSources.isNotBlank() || !proof.restrict(edit.apps) || !proof.inspecting(app)){
        cancelTask(if(english)"App selection changed. Stopped." else "查阅范围已变更，已停止原任务。")
        return true
      }
      scope=edit.apps
      objectives=objectives.filterKeys{it in scope}
      goals=goals.filter{it.app in scope}
      memory.clear()
      history.clear()
    }
    val answered=proof.awaitingReply(app)
    if(!proof.guide(app,text,edit.subject))return false
    if(answered)memory.forget(app)
    if(!narrowed)invalidate()
    task=combined
    if(proof.lookup(app)==null)lookup=null
    objectives=objectives + (app to guidedPrompt(objectives[app].orEmpty(),text))
    calculator=null
    destinationStage=null
    awaiting=null
    previous=null
    noElements=0
    retries=0
    networkRetries=0
    settling=0
    paused=false
    watch.clear()
    verificationHint=""
    history.add("已收到用户引导，重新检查当前页面")
    runCatching{PhoneHost.get(this).noteGuidance(key,text)}
    progress("已收到引导，正在查看当前页面")
    schedule(180)
    return true
  }
  fun revise(text:String) {
    if(handoff||messaging||!paused||ended||finished||text.isBlank())return
    pausedByUser=false
    if(guide(text))return
    if(!TaskRouter.accepts(text)){progress("请将任务控制在 8000 字以内");return}
    if(started && !routePending){progress("请先结束当前任务，再安排新的应用操作");return}
    task=guidedPrompt(task,text).also{if(!TaskRouter.accepts(it)){progress("请精简补充内容");return}}
    routePending=true
    toggle()
  }
  internal var pausedByUser=false
    private set
  // Ask against this live, read-only step. Answering does not launch a
  // second plan or discard completed steps, contact binding or user limits.
  private fun needDetails(reason:String,missingPost:ObservedPage?=null,readQuestion:Boolean=false){
    if(missingPost!=null && missingPost.app==packageId && proof.awaitingPost(app) &&
      lookup==null && !messaging && !protectedPage && PostNavigation.safe(missingPost) &&
      !revoked() && valid() && !paused && !userGesture && access.text(profile) &&
      PublicQuery.supports(packageId,task)){
      // A missing search control is not a question for the user. Only the
      // independently authorized parallel read may spend a web fallback.
      if(research.parallel)research.requestPostFallback(packageId)
      blockedStep=null
      val progress=proof.surveyReport(english)?:pageProgress.searches.report(english,pageProgress.appSearch.status(task,english))
      return if(research.parallel)stop(progress) else pause(progress)
    }
    if(research.parallel){
      blockedStep=TaskHelp.read(reason,english)
      return stop(reason)
    }
    pause(reason,readQuestion=readQuestion)
    val turn=report?:return
    if(ended || finished || protectedPage || messaging || !hasModel || !valid())return
    val owner=epoch
    val help=if(readQuestion)TaskHelp.clarification(reason,english) else TaskHelp.read(reason,english)
    fun active()=paused && !ended && !finished && live===this && epoch==owner && valid() &&
      PhoneHost.get(this).ownsLookup(turn)
    ReviewHub.offer(this,ReviewSpec(ticket,turn.chatId,help.title,"",help=help,explanation=help.detail,
      valid=::active){index,words->
      if(!active())return@ReviewSpec false
      if(index==ReviewSpec.DECLINE){
        cancelTask(if(english)"Cancelled" else "已取消")
        true
      }else help.supplement(index,words)?.let{guide(it)}?:false
    })
  }

  private fun accessChanged(reason:String){
    if(research.parallel)cancelTask(reason) else pause(reason)
  }
  private fun pause(reason:String,user:Boolean=false,readQuestion:Boolean=false){
    if(ended||finished)return
    if(user)PhoneHost.get(this).discardChoice(report)
    // Only a user's pause, takeover or an actionable grant should hold a
    // parallel display open after the normal recovery budget was exhausted.
    if(research.parallel && !user && !needsAccess)return stop(reason)
    if(!readQuestion)proof.clearQuestion()
    pausedByUser=user
    paused=true
    retrySurface=null
    if(recheckFrame)discardFrame()
    invalidate(keepSearch=started && !messaging && lookup==null && !blockedTree &&
      !revoked() && access.text(profile) && proof.awaitingPost(app))
    progress(reason)
    if(!frameVerified && started && !protectedPage){val version=launchVersion;main.postDelayed({verifyPausedPreview(version)},680)}
  }
  private var pageProgress=PageProgress(ticket)
  private fun retryLimit(page:ObservedPage?=null,reason:String=PageProgress.limit(english)){
    if(page!=null && page.app==packageId && lookup==null && !messaging && !protectedPage &&
       !userGesture && !uncertainAction && proof.playback==null && proof.remaining.isNotEmpty() &&
       subject!=null && pageProgress.lookup.exhaustedRead(page,task) && !revoked() && valid()){
      AgentTiming.APP_SEARCH_NO_PROGRESS.mark()
      return stop(unverifiedLookup())
    }
    if(page!=null && page.app==packageId && lookup==null && !messaging && !protectedPage &&
       proof.awaitingPost(app) && PostNavigation.safe(page) && PublicQuery.supports(page.app,task) &&
       !revoked() && valid() && access.text(profile))return needDetails(reason,page)
    pause(reason)
  }
  private fun invalidate(keepSearch:Boolean=false){
    if(!paused || pausedByUser || hint?.warning!=true)hint=null
    previewFocus(null)
    controls.get()?.clearStrip(screen)
    readSample=null
    earlyLaunch=null
    searchEdit.clear()
    pageProgress=if(keepSearch)pageProgress.afterPause(ticket) else pageProgress.anotherPage()
    transfer?.forgetAssessment()
    contactImage=null
    arrival.clear()
    arrivalWait.clear()
    epoch++
    main.removeCallbacks(ticker)
    val old=planner
    planner=null
    if(old!=null)thread(name="cancel-decision"){old.cancel()}
  }
  // Android may still composite the previous task while the next window is
  // starting. Wait for the same display and the expected package, even if
  // the user paused before the first automated observation.
  private fun verifyPausedPreview(version:Long,tries:Int=0){
    if(protectedPage || needsAccess || frameVerified || version!=launchVersion || !paused || !valid() || finished || !started)return
    readWindow(held=true,dial=false){_,top,_,_->
      if(frameVerified)return@readWindow
      if(top?.blocked==true)return@readWindow protectPage()
      if(top?.app==packageId)allowFrames()
      else if(tries<12)main.postDelayed({verifyPausedPreview(version,tries+1)},220)
    }
  }
  private fun discardFrame(){
    hint=null
    main.removeCallbacks(renderFrame)
    renderQueued=false
    lastRender=0L
    contactImage=null
    frames?.clear()
    frameVerified=false
    pendingImage?.close()
    pendingImage=null
    drainFrame(sink)
    lastFrame=null
    frameTime=0L
    surfaces().forEach{it.preview(null)}
    thumbnails().forEach{it.frame(null)}
  }
  private fun protectPage(){
    if(ended || finished || (protectedPage && paused))return
    blockedTree=true
    needsAccess=false
    discardFrame()
    pause(if(english)"This page can't be read safely. Check $submitted on your phone, then retry."
      else "无法安全读取此页。请在 $submitted 中处理后重试。")
  }
  private fun allowFrames(){
    if(frameVerified)return
    blockedTree=false
    if(!frameOwner())return
    frameVerified=true
    sink?.let(::receiveFrame)
    if(publishedPhase != displayPhase)publishStage()
  }
  internal fun attach(view:TaskPreview){
    if(view.task===this && view.current)view.preview(if(frameVerified && !protectedPage)frame() else null)
  }
  private val ticker=Runnable{runCatching{tick()}.onFailure{pause("无法确认页面状态，已暂停")}}
  private fun schedule(delay:Long=480L){
    main.removeCallbacks(ticker)
    if(!paused && !finished && !ended)main.postDelayed(ticker,delay)
  }
  private fun guard(){
    if(ended)return
    if(research.interrupted)return cancelTask(if(english)"Stopped" else "已停止")
    if(locked())return cancelTask(if(english)"Phone locked. Stopped." else "手机已锁定，任务已停止")
    if(!connected() || screen>0 && started)displayLoss()?.let{return lostDisplay(it)}
    if(!runCatching{PhoneActions.taskNotifications(this)}.getOrDefault(false))
      return cancelTask(if(english)"Task notifications were disabled. Stopped." else "后台操作通知已关闭，任务已停止")
    if(acceptingHost && (mode=="shizuku" && !ConnectionPermission.authorized() ||
        mode=="lsposed" && owner>=0 && !SystemDisplay.ready))
      return stop(if(english)"Display service disconnected. Stopped." else "副屏授权服务已断开，任务已停止")
    if(messaging && (!PhoneHost.get(this).ownsMessage(report) || SystemClock.elapsedRealtime()-serviceStart>120000))
      return cancelTask("消息请求已失效")
    main.postDelayed(::guard,650)
  }
  private fun record(label:String){
    performed++
    history.add(label.take(100))
    if(history.size>40)history.removeAt(0)
    progress("第 "+performed+" 步 · "+label)
  }
  private fun complete(message:String){
    if(ended || finished)return
    proof.playback?.takeIf{proof.remaining.isNotEmpty()}?.let{return stop(it.missing(english))}
    proof.surveyReport(english)?.let{return stop(it)}
    if(research.parallel && !valid())return stop("副屏已失效")
    if(otherSources.isNotBlank() && sources.verified){
      // Both parts already have their own answer. Keep the source and the
      // post separate when reporting a version, including disagreements.
      if(proof.hasSwitchAnswer || sources.hasPages && ReleaseEvidence.needsVersion(task)){
        otherSources=""
        return complete(sources.report(message,english))
      }
      val agent=PhoneHost.get(this).configuration()
      val localResult=sources.report(message,english)
      // Never send controls or screenshots to a second provider for synthesis.
      // A different chat provider sees only the verified result if also authorized.
      val chatId=agent.optString("id")
      if(handoff || chatId==OFFLINE || !access.text(chatId)){
        otherSources=""
        return complete(localResult)
      }
      val client=AgentPlanner(link={ModelLink.current(this)}).measure(timings,events.timing)
      planner=client
      val seq=++epoch
      assembled=message
      summaryProfile=chatId
      val purpose=task
      val extra=otherSources
      progress("正在汇总结果")
      thread(name="kivio-synthesis"){
        val summary=runCatching{client.summarize(agent,purpose,message,extra)}
        main.post{
          if(ended||paused||epoch!=seq||planner!==client)return@post
          planner=null
          otherSources=""
          assembled=null
          summaryProfile=""
          if(!valid())return@post stop("副屏已失效")
          complete(if(access.text(chatId))summary.getOrDefault(localResult) else localResult)
        }
      }
      return
    }
    val named=lookup?.run
    val key=report
    if(sources.verified && named!=null && key!=null)named.approvedIdentity?.let{
      PhoneHost.get(this).rememberLookup(key,named.app.packageId,named.memoryTarget,it)
    }
    finished=true
    invalidate()
    memory.clear()
    val device=message.ifBlank{stepSummary()}
    result=if(research.parallel)device else sources.finish(device,english)
    reportToChat(result)
    if(research.parallel)return stop(if(english)"Device read finished" else "手机查阅结束")
    val pending=PhoneHost.get(this).awaitingReadDelivery(key)
    PhoneActions.lastTask=if(pending)uiText("查阅已结束，请在对话中核对图片请求。","Review the image request in chat.") else result
    val outcome=if(pending)uiText("查阅结束","Read finished")
      else if(sources.verified)"已完成" else if(english)"Partially completed" else "仍有来源未核实"
    progress(outcome)
    stop(outcome)
  }
  private fun stepSummary()="已完成 "+performed+" 步 · "+visited.joinToString(" → "){it.title}
  /** A local verification completes one model-planned step. Only finish
   * when every step is grounded. Keep the same display for the rest. */
  private fun advanceVerified(){
    searchEdit.clear()
    destinationStage=null
    calculator=null
    previous=null
    awaiting=null
    retries=0
    if(holdOpen && proof.remaining.isEmpty()){
      handoff=true
      return pause(if(english)"$submitted is ready" else "$submitted 已就绪")
    }
    proof.directResult(english)?.let{return complete(it)}
    val next=proof.nextApp()
    if(next!=null && next!=app && (!hasModel || profile==OFFLINE || proof.lookup(next)!=null || proof.needsLaunch(next)))return launch(next)
    calculator=proof.calculation(app)?.let(::CalculatorProgress)
    schedule(270)
  }

  private fun tick(){
    if(ended||finished||paused||planner!=null)return
    if(routePending)return planRoute()
    if(!valid())return stop("副屏已失效")
    readWindow(held=false,dial=proof.destination(app)?.destination=="stopwatch",deliver=::observed)
  }

  private fun readWindow(held:Boolean,dial:Boolean,expectedPlanner:AgentPlanner?=null,
      inspect:((ClickService,ObservedPage)->Unit)?=null,
      deliver:(ClickService,ObservedPage?,ObservedPage?,ClickService.SearchNode?)->Unit) {
    val service=ClickService.live.get()?:return lostDisplay()
    val display=screen
    val target=packageId
    val generation=epoch
    val version=launchVersion
    val now=SystemClock.elapsedRealtime()
    val deadline=if(held)Long.MAX_VALUE else arrivalWait.dueBy(now,startingAt>0L)
    fun timeout()=stop(if(arrivalWait.misses>0)arrivalWait.report(app.title,windowGap,startingAt>0L,english)
      else if(english)"Display ready · Timed out reading ${app.title}." else "副屏已创建，读取${app.title}窗口超时。请检查手机操控连接。")
    if(now>=deadline){
      if(!held && expectedPlanner==null && arrivalWait.misses>0 && skipUnreadableSurveyApp(windowGap))return
      return timeout()
    }
    // A blocked accessibility binder cannot consume the entire session.
    // Detect it from the main looper without concurrently traversing any tree.
    val stalled=Runnable {
      if(!ended && !finished && !paused && epoch==generation && launchVersion==version &&
          screen==display && packageId==target && planner===expectedPlanner && !routePending)
        timeout()
    }
    if(!held)main.postDelayed(stalled,deadline-now)
    val captureEditor=!held && expectedPlanner==null &&
      (awaiting?.type=="type" || proof.awaitingPost(app) &&
        (awaiting?.type=="tap" || pageProgress.appSearch.checking))
    val focus=if(!held)searchEdit.focus() else null
    observationWorker.execute {
      if(ended || epoch!=generation || display!=screen || SystemClock.elapsedRealtime()>=deadline)return@execute
      var gap=DisplayArrival.Gap.UNREADABLE
      var editor:ClickService.SearchNode?=null
      val top=AgentTiming.TREE.measure{
        if(captureEditor || focus!=null)service.observeForSearch(display,target,focus,{editor=it}){gap=it}
        else service.observe(display,target){gap=it}
      }
      if(top!=null && !ended && epoch==generation)inspect?.invoke(service,top)
      val clock=if(dial && top!=null && !ended && generation==epoch && SystemClock.elapsedRealtime()<deadline)
        service.visibleClock(display,top) else null
      if(ended || epoch!=generation)return@execute
      main.post {
        main.removeCallbacks(stalled)
        // A user can take over, guide, stop, revoke access, or change apps
        // during a read. In-flight pages have no authority across that boundary.
        if(ended || finished || paused!=held || epoch!=generation || launchVersion!=version ||
            display!=screen || packageId!=target || planner!==expectedPlanner || routePending)return@post
        runCatching{
          if(ClickService.live.get()!==service || !valid())return@post lostDisplay()
          if(SystemClock.elapsedRealtime()>=deadline)return@post timeout()
          if(!held && top!=null)arrivalWait.readable(startingAt>0L)
          windowGap=gap
        if(focus!=null)searchEdit.observeFocus(top,editor?.id,editor?.target,editor?.recovered==true)
          deliver(service,top,clock,editor)
        }.onFailure{pause("无法确认页面状态，已暂停")}
      }
    }
  }

  private fun observed(service:ClickService,top:ObservedPage?,clock:ObservedPage?,editor:ClickService.SearchNode?){
    if(top==null){
      readSample=null
      earlyLaunch=null
      if(frameVerified)discardFrame() else drainFrame(sink)
      val math=startingAt>0L && calculator!=null
      val delay=arrivalWait.waitFor(SystemClock.elapsedRealtime(),startingAt>0L,math)
      if(delay==null){
        if(skipUnreadableSurveyApp(windowGap))return
        return stop(arrivalWait.report(app.title,windowGap,startingAt>0L,english))
      }
      if(startingAt>0L && arrivalWait.misses==5)
        progress(if(english)"Display ready · Waiting for ${app.title}" else "副屏已创建，等待${app.title}窗口")
      return schedule(delay)
    }
    if(top.blocked){
      if(!messaging)return protectPage()
      discardFrame()
      return stop("此页包含受保护内容")
    }
    proof.playback?.let{media->
      if(!media.attempted && visited.isEmpty() && !access.text(profile))return needAccess()
      if(!playbackAllowed(screen,media))return cancelTask("播放授权已变化，已停止。")
      if(media.attempted){
        val now=SystemClock.elapsedRealtime()
        media.observeAudio(runCatching{getSystemService(android.media.AudioManager::class.java).isMusicActive}.getOrDefault(false))
        if(proof.verifyPlayback(app,top,now))return playing(media)
        if(media.expired(now)){
          events.observed("tap",app.title,false)
          return stop(media.missing(english))
        }
        return schedule(250)
      }
    }
    if(!pageProgress.acceptsRetry(top)){
      AgentTiming.HORIZONTAL_STOP.mark()
      return pause("目标窗口或输入状态已变化，未继续滚动。")
    }
    val keypadReady=startingAt>0L && top.app==packageId && calculator?.readyAtLaunch(top)==true
    if(startingAt>0L && !keypadReady){
      val elapsed=SystemClock.elapsedRealtime()-startingAt
      arrivalWait.launchDelay(elapsed,calculator!=null)?.let{return schedule(it)}
    }
    if(messaging && (top.app!=transfer?.draft?.packageId || !PhoneHost.get(this).ownsMessage(report)))return stop("会话已变化")
    if(top.app==packageId)allowFrames()
    if(recheckFrame)return checkProtectedFrame(top)
    val state=clock?:top
    if(pageProgress.lookup.settling(state,task,SystemClock.elapsedRealtime()))return schedule(225)
    val early=earlyLaunch
    earlyLaunch=null
    if(early!=null){
      val left=early.remaining(readSample,state,SystemClock.elapsedRealtime())
      if(left>0L){
        readSample=null
        return schedule(left)
      }
    }
    val link=pageProgress.appSearch
    if(link.checking){
      if(!proof.awaitingPost(app) || !PostNavigation.safe(state) || !access.text(profile) ||
          packageId!=state.app || lookup!=null || messaging || revoked() || userGesture){
        link.missed()
        return pause(if(english)"X changed while checking the search." else "核对搜索期间 X 页面或权限发生变化。")
      }
      val landing=searchEdit.observeLanding(link,state,task,editor?.id,editor?.target)
      val term=if(landing==null)pageProgress.searches.observeLink(link,state,task) else null
      if(link.checking)return schedule(260)
      if(landing!=null){
        pageProgress.searches.entered(landing)
        pageProgress.progressed(Decision("search"))
        record(if(english)"Search text visible. Checking the available search action"
          else "搜索词已显示，正在核对可用的搜索操作")
      }else if(term!=null){
        pageProgress.progressed(Decision("search"))
        events.postLinkResults(term,state.searchFeedback==SearchFeedback.EMPTY)
        record(if(english)"Verified the X results page for “$term”" else "已核对 X 中「$term」的搜索结果页")
      }else {
        if(!pageProgress.appSearchMiss())return retryLimit(state)
        events.retry("no_results")
        record(if(english)"Search unconfirmed. Checking another route" else "未确认 X 搜索结果，正在换个入口核对")
      }
    }
    if(PageFacts.waitForValue(state,settling)){
      settling++
      return schedule(157)
    }
    settling=0
    val checkedBefore=proof.count
    proof.observe(app,state)
    if(startingAt>0){
      visited.add(app)
      startingAt=0
      arrivalWait.clear()
      pageProgress.progressed(Decision("open"))
      events.add("open",target=app.title,ms=SystemClock.elapsedRealtime()-startingFrame)
      record("已进入 "+app.title)
      if(checkedBefore!=proof.count)return advanceVerified()
      if(!keypadReady){
        if(!messaging && !protectedPage && profile!=OFFLINE && proof.stableReadScope(app,state,state)){
          readSample=state
          earlyLaunch=NativeRead.Recheck.afterLaunch(state,SystemClock.elapsedRealtime())
        }
        return schedule(earlyLaunch?.delay?:NativeRead.Recheck.LAUNCH)
      }
      // Reuse this observed keypad only as a plan. applyDecision re-checks
      // the exact display, window, entry and key before the first tap.
      if(finished || ended || paused || !valid())return
    }
    transfer?.let{
      // The producer may already have queued a frame while the tree was
      // being read, before its listener gets a turn on the main looper.
      sink?.let(::receiveFrame)
      return checkContact(service,it,top)
    }
    val named=proof.lookup(app)
    if(named!=null && checkLookup(service,state,named))return
    if(named==null)lookup=null
    val input=calculator
    if(input!=null){
      val calculation=input.goal
      when(input.observe(state)){
        CalculatorProgress.State.VERIFIED->{
          if(!proof.verifyCalculation(app,state,true))return pause("计算器结果与任务不符。")
          if(input.submitted)service.rememberMath(screen,state,calculation)
          events.add("calculate",target=app.title)
          record("已在 "+app.title+" 核对 "+calculation.summary)
          return advanceVerified()
        }
        CalculatorProgress.State.WAIT->{
          CalculatorProgress.acknowledgement(++retries)?.let{return schedule(it)}
          return pause("计算器未显示可核对的结果，已暂停")
        }
        CalculatorProgress.State.KEEP->return pause("已保留原输入。本机计算为 "+calculation.summary)
        CalculatorProgress.State.NEW_ENTRY->{
          if(!service.newBackgroundEntry(screen,state))return pause("已保留原输入。本机计算为 "+calculation.summary)
          input.resetRequested()
          retries=0
          return schedule(checkNotNull(CalculatorProgress.acknowledgement(0)))
        }
        CalculatorProgress.State.READY->Unit
      }
      if(previous!=null)events.add("type",target=app.title)
      if(previous!=null)record("已输入 "+(if(state.app=="org.fossify.math")state.mathResult else state.mathInput).take(24))
      previous=null
      awaiting=null
      val key=calculation.next(state)
      if(key!=null)return applyDecision(state,key)
      if(!hasModel || state.app=="org.fossify.math")return pause("未识别到计算器按键，本机计算结果为 "+calculation.summary)
      proof.deferCalculation(app)
      calculator=null
    }
    val lastChoice=awaiting
    val before=previous
    // A bound destination has its own settling checks and alternatives.
    // Do not let the generic action timeout cut off that verification.
    val pendingStage=destinationStage?.takeIf{it.goal===proof.destination(app) &&
      lastChoice!=null && it.pending==lastChoice}
    if(before!=null && lastChoice!=null && pendingStage!=null){
      if(state.changedSince(before,lastChoice))events.observed(lastChoice.type,app.title,true)
      awaiting=null
      previous=null
      arrival.clear()
      retries=0
    }else if(before!=null&&lastChoice!=null){
      val tapped=before.nodes.find{it.id==lastChoice.id}
      // The search page can appear before the IME binds its editor.
      // Re-read the tree rather than scheduling a model call on that frame.
      if(hasModel && lastChoice.type=="tap" && (searchEdit.awaitingFocus ||
          proof.awaitingPost(app) && tapped!=null && VisibleNavigation.searchEntry(before.app,tapped)) &&
        state.app==before.app && !state.hasDraft &&
        state.nodes.none{it.kind=="search"} && retries<2){
        retries++
        return schedule(170)
      }
      val changed=when(lastChoice.type){
        "back"->state.app==before.app && (state.window!=before.window ||
          lastChoice.reason=="lookup" && state.lookupEcho!=null && state.lookupEcho!=before.lookupEcho)
        "type"->searchEdit.confirmed(state,editor?.id,editor?.target)
        else->when(lastChoice.reason){
          "visualSearch","visualNavigation"->state.app==before.app && (state.window!=before.window ||
            state.nodes.any{it.kind=="search"} || state.headings!=before.headings ||
            state.selectedTabs!=before.selectedTabs || state.text!=before.text)
          else->lastChoice.type=="tap" && searchEdit.openingConfirmed(state,editor?.id,editor?.target) ||
            state.changedSince(before,lastChoice) || PostResultPage.activated(before,lastChoice,state)
        }
      }
      val content=!changed && hasModel && arrival.afterTap(before,lastChoice,state)
      val passive=hasModel && lookup==null && !messaging && !protectedPage && !uncertainAction &&
        lastChoice.type in setOf("tap","scroll") && proof.stableReadScope(app,before,before)
      if(!changed && !content){
        retries++
        val delay=if(passive)NativeRead.pollDelay(retries) else 390L.takeIf{retries<5}
        if(delay!=null)return schedule(delay)
      }
      arrival.clear()
      awaiting=null
      previous=null
      retries=0
      if(!changed && !content){
        events.observed(lastChoice.type,app.title,false)
        if(lastChoice.reason=="visualSearch" || lastChoice.reason=="visualNavigation"){
          hint=PreviewHint.UNCONFIRMED
          searchEdit.clear()
          if(!pageProgress.visualMiss())return retryLimit(state)
          events.retry("no_change")
          verificationHint="已尝试图像定位，未核实入口变化。不可重复点击。重新观察当前页面并找其他方法。"
          return askModel(top,false)
        }
        if(hasModel && proof.awaitingPost(app) && lastChoice.type=="type" &&
           pageProgress.editMiss(before,lastChoice,state,task,searchEdit.ownedId(editor?.id,editor?.target))){
          events.retry("no_change")
          searchEdit.clear()
          record(if(english)"The field stayed empty. Checking another route" else "搜索框仍为空，正在换个方式查找")
          return askModel(top,false)
        }
        if(lastChoice.type=="back"){
          if(!pageProgress.returnMiss())return retryLimit(state)
          events.retry("no_change")
          record("未核实返回结果，重新查看当前页")
          return askModel(top,false)
        }
        if(hasModel && lastChoice.type=="tap" &&
            (tapped?.kind=="search" && tapped.imeSearch.isNotBlank() || VisibleNavigation.submitButton(before,lastChoice)) &&
            (searchEdit.readOnlyEcho || searchEdit.canRefine(state,task) || proof.awaitingPost(app) && state.unchangedExceptIds(before) &&
              PostExcerpt.scoped(state,task) && state.nodes.singleOrNull{it.kind=="search"}?.let{
                pageProgress.appSearch.attempted(it.context) && pageProgress.searches.tried(it.context)
              }==true)){
          if(!pageProgress.searchMiss(uncertainAction))return retryLimit(state)
          events.retry("no_results")
          record(when{
            searchEdit.readOnlyEcho->"这次搜索仍未核实。检查当前结果或其他入口，勿重复提交。"
            uncertainAction->"未确认搜索结果，换词或换入口核对，勿重复提交"
            else->"已提交搜索，未见新结果。重新核对搜索条件"
          })
          return askModel(top,false)
        }
        if(hasModel && lookup==null && !messaging && !protectedPage && !uncertainAction &&
            !handoff && !userGesture && !revoked() && proof.inspecting(app) &&
            PhoneHost.get(this).ownsLookup(report) && pageProgress.reobserveScroll(before,lastChoice,state)){
          events.retry("unverified")
          record(if(english)"Checking the current view after scrolling" else "正在核对滚动后的当前画面")
          return askModel(top,false)
        }
        if(hasModel && pageProgress.unchanged(before,lastChoice,state,searchEdit.retained(state,task))){
          events.retry("no_change")
          record("刚才的导航没有带来新内容，尝试其他路径")
          return askModel(top,false)
        }
        return pause("页面没有可验证的变化，已暂停以免重复操作")
      }
      if(proof.awaitingPost(app))searchEdit.observed(before,lastChoice,state,task,pageProgress.posts){id->
        editor?.takeIf{it.id==id}?.target
      }
      val publicTerm=if(proof.awaitingPost(app) && lastChoice.type=="type")
        pageProgress.searches.sent(before,lastChoice,task) else null
      events.observed(lastChoice.type,app.title,true,publicTerm)
      if(!proof.awaitingPost(app)){
        val move=when(lastChoice.type){
          "tap"->"tap"
          "scroll"->before.nodes.singleOrNull{it.id==lastChoice.id}?.kind
          else->null
        }
        if(move!=null)PhoneHost.get(this).readMove(report,app.packageId,move,
            if(move=="tap")before.nodes.navigationAnchors()[lastChoice.id] else null)
      }
      pageProgress.progressed(before,lastChoice,state,
        confirmedRead=changed && passive && lastChoice.type=="tap" && proof.stableReadScope(app,state,state),
        confirmedLookup=changed && lastChoice.type=="tap" && activeTarget!=null && !uncertainAction &&
          !protectedPage && !userGesture && !messaging && lookup==null && proof.playback?.attempted!=true)
      val title=if(content)"已点击控件，正在核对新内容" else when(lastChoice.type){
        "type"->"已填入搜索条件"
        "back"->"已返回，重新查看当前页面"
        "scroll"->"已滚动页面"
        else->if(lastChoice.reason=="visualSearch" || lastChoice.reason=="visualNavigation")
          (if(state.nodes.any{it.kind=="search"})"已找到搜索框" else "画面已变化，正在重新查阅")
        else if(tapped?.kind=="search" && tapped.imeSearch.isNotBlank() || VisibleNavigation.submitButton(before,lastChoice))
          (if(uncertainAction)"搜索后页面发生变化，正在核对结果" else "已提交搜索，正在核对结果")
          else "已打开 "+(tapped?.label?.ifBlank{tapped.key}?:"目标").take(28)
      }
      record(title)
      return schedule(when{
        content || tapped?.kind=="search"->90L
        passive->140L
        else->260L
      })
    }
    // A model-selected page uses the same accessibility adapter and proof as
    // visible mode. App/window checks, change detection and permission checks
    // are still performed by this display's controller on every observation.
    val goal=proof.destination(app)
    if(goal!=null){
      if(clock!=null && proof.verifyDial(app,clock.indicators)){
        events.add("inspect",target=app.title)
        record("已核对 "+goal.title)
        return advanceVerified()
      }
      val stage=destinationStage?.takeIf{it.goal===goal}?:OnScreenStage(goal,
        if(goal.destination in setOf("timers","alarms"))null
        else PhoneHost.get(this).navigation(report,app.packageId,goal.destination)).also{
        destinationStage=it
        waitingForPage=0
      }
      val beforeReplan=stage.replans
      when(val result=stage.observe(state)){
        is OnScreenStage.Outcome.Act->{
          if(stage.replans>beforeReplan){
            if(!pageProgress.retry())return retryLimit()
            events.retry("no_match")
            record(if(english)"Trying another route" else "换一个入口")
          }
          waitingForPage=0
          return applyDecision(state,result.decision,if(clock!=null)top.window else null)
        }
        is OnScreenStage.Outcome.Done->if(proof.verifyPage(app,state)){
          events.add(if(goal.destination=="stopwatch")"inspect" else "navigate",target=app.title)
          record("已核对 "+goal.title)
          return advanceVerified()
        }
        OnScreenStage.Outcome.Wait->{
          if(++waitingForPage<12)return schedule(160)
          if(stage.pending!=null)return pause("暂未核实目标页面，已暂停，避免重复点击")
        }
        is OnScreenStage.Outcome.Stop->return pause(result.text)
        OnScreenStage.Outcome.ShowPage->return pause("未在后台核实时钟页面，已暂停")
        OnScreenStage.Outcome.NewEntry->return pause("目标页面已变化，已暂停")
      }
      if(clock!=null)return pause("秒表读数尚未显示，请接管后查看")
      // Ambiguous UI or unsupported OEM layout. Do not claim success.
      proof.deferPage(app)
      destinationStage=null
    }
    proof.playback?.let{media->
      if(proof.verifyPlayback(app,state,SystemClock.elapsedRealtime()))return playing(media)
    }
    val binding=activeTarget
    if(binding!=null && binding.intermediate){
      // A new observation and action menu are required at every stop.
      // Invalidation drops the sample together with the lookup owner.
      val route=pageProgress.lookup
      val before=route.visitSample
      route.visitSample=null
      if(binding.onDetail(state) && !uncertainAction && !userGesture && !handoff && !revoked() &&
         !protectedPage && !ScreenPrivacy.shouldHideImage(state) && PhoneHost.get(this).ownsLookup(report)){
        if(before==null){
          route.visitSample=state
          return schedule(180)
        }
        val next=proof.advanceVisit(binding,before,state)
        if(next!=null){
          boundTarget=next
          searchEdit.clear()
          readSample=null
          verificationHint=""
          pageProgress=pageProgress.anotherPage()
          AgentTiming.SUBJECT_WAYPOINT.mark()
          record(if(english)"Verified the detail page. Continuing the lookup." else "已核对详情页，继续查找下一项")
          return schedule(100)
        }
      }
    }
    val bare=AutoStep.empty(state)
    if(bare && ++noElements<3)return schedule(380)
    if(!bare)noElements=0
    askModel(top,bare && vision)
  }

  private fun checkLookup(service:ClickService,page:ObservedPage,target:LookupTarget):Boolean{
    val key=report
    if(key==null){stop("任务已过期");return true}
    val host=PhoneHost.get(this)
    val lease=lookup?.takeIf{it.run.target===target && it.run.app==app}
      ?:ClickService.LookupLease(LookupRun(app,target,NameSounds::romanize)).also{lookup=it}
    val run=lease.run
    fun owned()=lookup===lease && !finished && !ended && valid() && live===this &&
      screen>0 && service===ClickService.live.get() && host.ownsLookup(key)
    if(!owned()){stop("任务或应用已切换，已停止查找");return true}
    fun located(text:String){
      if(!proof.located(app,target,text))stop("未能核实查找结果")
      else{events.add("inspect",target=app.title);record("已核对条目");advanceVerified()}
    }
    when(val job=run.next(page)){
      LookupRun.Action.Wait->schedule(177)
      LookupRun.Action.Ask->{
        if(target.contact && target.locate && goals.size>1 && goals.all{it.lookup==target}){
          // Report selectable identities from this app, then keep looking.
          // No entry is opened and no note or preview is read.
          located(run.directoryResult(english))
          return true
        }
        pause(if(english)"Choose a match" else "待核对名称")
        LookupReview.show(this,ticket,key,run,false,english,profile,{paused && owned()},{stop(it)}){
          paused=false
          progress(if(english)"Rechecking selection" else "重新核对所选条目")
          schedule(125)
        }
      }
      is LookupRun.Action.Use->{
        if(!service.applyLookup(screen,lease,page,job){!paused && owned()})stop("搜索页面已变化，未继续操作")
        else{
          events.add(run.traceKind(job.decision),target=app.title)
          record(job.title)
          schedule(198)
        }
      }
      is LookupRun.Action.Stop->{
        if(job.needsName)blockedStep=TaskHelp.lookup(target.contact,job.text,english)
        stop(job.text)
      }
      is LookupRun.Action.Located->located(job.text)
      LookupRun.Action.Read->{
        if(!proof.bindLookup(run,page)){stop("无法核对当前页面");return true}
        lease.editor=null
        return false
      }
    }
    return true
  }

  private fun messageOutcome(reason:String)=ContactDelivery.outcome(transfer,reason,english)
  private fun skipUnreadableSurveyApp(gap:DisplayArrival.Gap,window:Int?=null):Boolean{
    val session=transfer?:return false
    val search=survey?:return false
    if(ended || finished || paused || launching || moving || routePending || binding!=null || choosingApp ||
      planner!=null || protectedPage || !valid() || session.draft.packageId!=packageId ||
      !PhoneHost.get(this).ownsMessage(report) || !search.missing(session,gap,window))return false
    // The last read has returned without a usable tree. A busy binder or
    // a pending launch must time out normally, never start a second one.
    arrivalWait.clear()
    missingContactTrees=0
    startingAt=0L
    discardFrame()
    session.stop("这个应用的联系人列表暂时无法核实")
    surveyResults(session)
    return true
  }
  private fun selectFriend(session:ContactTransfer){
    val key=report?:return stop("对话已失效")
    pause(if(english)"Check recipient" else "待核对联系人")
    val generation=epoch
    ContactDelivery.review(this,ticket,key,session,english,profile,
      active={live===this && !ended && !finished && generation==epoch && transfer===session && paused && valid()},stop={stop(it)}){
      paused=false
      progress(if(english)"Checking contact" else "正在重新核对联系人")
      schedule(120)
    }
  }
  private fun scanApp(session:ContactTransfer,channel:MessageChannel){
    val next=scope.singleOrNull{it.packageId==channel.packageId}?:return stop("应用不在本次查找范围内")
    if(!valid() || !PhoneHost.get(this).ownsMessage(report) ||
      channel !in CommunicationApps.available(this))return stop("应用或任务已变化")
    val fresh=ContactDelivery.start(this,report,session.draft.copy(channel=channel))
    if(session.updatedByUser)fresh.requireUpdatedChoice()
    binding?.let{if(survey?.resume(fresh,it)!=true)return stop("查找目标已变化，请重新核对")}
    scannedRows=false
    scannedHeader=false
    transfer=fresh
    proof.start(listOf(TaskEvidence.Item(next,if(english)"Message a friend" else "给好友发消息")))
    launch(next)
  }

  private fun resumeSurvey(session:ContactTransfer,row:ContactSurvey.Row,manual:Boolean){
    val search=survey?:return stop("联系人查找已结束")
    if(!valid() || !PhoneHost.get(this).ownsMessage(report))return stop("会话已变化")
    choosingApp=false
    paused=false
    binding=row
    explicitPick=manual
    if(row.app!=session.draft.channel)return scanApp(session,row.app)
    if(!search.rebind(session,row,manual)){
      // The app can repaint the list while we return from another app.
      // Never apply the earlier selection to a changed observation.
      if(!session.surveying || !session.reviewing || session.sent)return stop("联系人结果已变化，请重新核对")
      session.finishSurvey()
      survey=null
      binding=null
      return selectFriend(session)
    }
    survey=null
    binding=null
    progress(if(english)"Checking contact" else "正在核对所选联系人")
    schedule(120)
  }

  private fun surveyResults(session:ContactTransfer){
    val search=survey?:return stop("联系人查找已结束")
    binding?.let{return resumeSurvey(session,it,explicitPick)}
    search.add(session)
    search.pending?.let{return scanApp(session,it)}
    search.automatic?.let{return resumeSurvey(session,it,false)}
    val options=search.options
    val key=report?:return stop("对话已失效")
    val missing=search.incomplete.joinToString("、"){it.title(english)}
    val detail=if(missing.isBlank())"" else if(english)"Could not verify all rows in $missing." else "$missing 的部分结果无法核实。"
    val retry=options.isEmpty()
    choosingApp=true
    pause(if(english)"Check recipient" else "待核对联系人")
    val generation=epoch
    val title=if(retry){
      if(english)"Where should I look for “${session.requestedName}” again?"
      else "还没核实「${session.requestedName}」，要在哪个应用继续查找？"
    }else if(english)"Which contact should I use?" else "要发给哪位联系人？"
    val rows=if(retry)search.apps.map{FriendChoice(it.title(english),"")} else options.map{it.display(english)}
    ReviewHub.offer(this,ReviewSpec(ticket,key.chatId,title,session.draft.content,rows,contact=true,contactProfile=profile,
      recipient=session.requestedName,explanation=detail,chooseOnly=session.needsSpelling,recheck=retry,
      onStale={if(choosingApp)stop("选择已超时")},
      valid={live===this && !finished && generation==epoch && transfer===session && survey===search &&
        choosingApp && paused && valid() && PhoneHost.get(this).ownsMessage(key)}
    ){index,words->
      if(index==ReviewSpec.DECLINE)stop(if(english)"Cancelled" else "已取消")
      else if(words==null && !retry)resumeSurvey(session,options.getOrNull(index)?:return@ReviewSpec false,true)
      else {
        val channel=if(words==null)search.apps.getOrNull(index) else search.narrow(words)
        if(channel==null){
          // A newly supplied saved name invalidates the entire old picker.
          // Search only the original app scope and require a fresh choice.
          val revised=search.revise(session,words?:return@ReviewSpec false)?:return@ReviewSpec false
          if(revised.draft.packageId!=app.packageId || revised.draft.channel !in CommunicationApps.available(this))
            return@ReviewSpec false
          choosingApp=false
          paused=false
          explicitPick=false
          survey=ContactSurvey(revised.draft.searchApps)
          binding=null
          transfer=revised
          progress(if(english)"Checking the corrected name" else "按更正后的姓名重新查找")
          schedule(120)
        }else{
          val next=scope.singleOrNull{it.packageId==channel.packageId}?:return@ReviewSpec false
          if(channel !in CommunicationApps.available(this))return@ReviewSpec false
          choosingApp=false
          paused=false
          explicitPick=false
          survey=null
          binding=null
          proof.start(listOf(TaskEvidence.Item(next,if(english)"Message a friend" else "给好友发消息")))
          if(app==next && session.reviewing){
            session.finishSurvey()
            if(session.retryResults())schedule(120) else selectFriend(session)
          }else{
            transfer=ContactDelivery.start(this,key,session.draft.copy(channel=channel,
              searchApps=emptyList(),check=session.draft.check?:MessageCheck())).also{
              if(session.updatedByUser)it.requireUpdatedChoice()
            }
            if(app==next)schedule(120) else launch(next)
          }
        }
      }
      true
    })
  }
  private fun assessContact(session:ContactTransfer,view:ContactWindow,seen:ObservedPage,
                            local:ContactImage?,look:Boolean=false,attempt:Int=0){
    val host=PhoneHost.get(this)
    val provider=host.executionConfiguration(profile)?:return stop("核对期间模型已更换")
    if(provider.optString("id")!=profile || !access.text(profile) || look && !vision)
      return stop("核对期间模型或页面授权已更换")
    val page=view.page
    if(page.window!=seen.window || seen.blocked || protectedPage || seen.app!=session.draft.packageId)
      return stop("核对期间应用窗口已变化")
    val automatic=access.automatic()
    val pixels=if(automatic && frameVerified && frameTime>=startingFrame && frameTime>actionFrame)frame() else null
    if(look && (pixels==null || ScreenPrivacy.shouldHideImage(seen)))return stop("没有可用于复核的安全画面")
    val state=ContactReasoning.state(host.messagePrompt(report),session,page,seen,
      view.regions.map{it.bounds.flattenToString()})
    val chat=session.verifyingTitle
    val options=session.available(page)
    val client=client()
    planner=client
    val version=++epoch
    val target=packageId
    fun current()=planner===client && epoch==version && !paused && !ended && !finished && transfer===session
    fun authorized()=!locked() && live===this && access.text(profile) && (!automatic || access.automatic()) &&
      (!look || vision) && host.executionConfiguration(profile)?.optString("id")==profile && host.ownsMessage(report)
    val check=TaskRead(events,session.draft.app,look)
    progress(if(look){if(english)"Checking the screen with the model" else "模型正在看图复核"}
      else if(english)"Reading the page and checking the recipient" else "正在用整页文字和位置核对联系人")
    thread(name="kivio-contact-page"){
      val reading=pixels?.let{ScreenReading.read(it,spec)}
      val blocked=FrameProtection.block(reading,look)
      val canLook=!look && pixels!=null && vision && !ScreenPrivacy.shouldHideImage(seen) && reading?.privateImage!=true
      val result=runCatching{
        check(current() && authorized() && blocked==null)
        ScreenReading.attach(state,seen,reading)
        state.put("allowImage",canLook)
        client.identify(provider,state,if(look)pixels else null,options)
      }
      main.post{
        if(!current())return@post
        if(!authorized())return@post stop("模型或授权已变化")
        if(blocked!=null)return@post stop(blocked.message(english))
        val error=result.exceptionOrNull()
        val delay=observationDelay(error,attempt)
        check.finish(result.isSuccess,error)
        if(error!=null && delay==null){
          return@post stop(session.assessmentFailure(error,attempt))
        }
        if(delay!=null)progress(if(english)"Retrying contact check" else "模型暂时不可用，正在重新核对联系人")
        else if(look)images++ else reads++
        fun refresh(){
          if(!current())return
          if(!authorized())return stop("模型或授权已变化")
          // No model call can click. Reacquire an app-owned window and a fresh
          // node collection after each network round, including image escalation.
          readWindow(false,false,client){service,now,_,_->
            planner=null
            if(now==null || now.blocked || now.window!=seen.window || now.app!=target || !authorized() || transfer!==session)
              return@readWindow stop("判断期间窗口或授权已变化")
            val fresh=service.conversation(screen,session.draft)?:return@readWindow stop("无法重新读取当前窗口")
            val bound=if(local!=null){
              val sample=if(frameVerified)frame()?.let{ContactImage.capture(fresh,it,spec)}else null
              if(sample==null || !local.matches(sample))return@readWindow schedule(180)
              local.apply(fresh)
            }else fresh
            if(bound.page!=page || now.nodes!=seen.nodes || now.positions!=seen.positions){
              if(!now.hasDraft && !now.hasEditor && session.reobserveSearch(page,bound.page)){
                if(!pageProgress.retry())return@readWindow stop(PageProgress.limit(english))
                events.retry("stale_content")
                progress(if(english)"Results changed. Checking again" else "结果已更新，重新核对")
                return@readWindow schedule(130)
              }
              if(++retries>3)return@readWindow stop("核对时页面持续变化")
              if(!pageProgress.retry())return@readWindow stop(PageProgress.limit(english))
              events.retry("stale_content")
              return@readWindow schedule(200)
            }
            retries=0
            // Only a read can be retried. Neither a stale row nor the preceding
            // search, draft, or submit action is replayed after an interruption.
            val answer=result.getOrNull()?:run{
              if(!pageProgress.retry())return@readWindow stop(PageProgress.limit(english))
              events.retry(checkReason(error))
              return@readWindow assessContact(session,bound,now,local,look,attempt+1)
            }
            if(answer.type=="look" || answer.type=="unknown" && chat && canLook && options.isEmpty())
              return@readWindow assessContact(session,bound,now,local,true)
            ContactReasoning.record(session,state,answer)
            val assessed=if(answer.type=="same" && !session.readingDetail && page.title==null && page.headerLines.isEmpty()){
              if(local==null || !local.supplyTitle(answer.value))return@readWindow stop("无法持续核对聊天窗口")
              local.apply(fresh).page
            }else page
            session.assessed(assessed,answer)
            schedule(50)
          }
        }
        if(delay==null)refresh() else main.postDelayed({refresh()},delay)
      }
    }
  }

  private class ContactSnapshot(val crop:ContactResultFrame?,val window:List<Int>)
  private var lastContactShot=0L

  // A static app need not publish another ImageReader buffer after
  // resuming or granting permission. Ask for this same application's
  // window once, and compare new observations from that source only.
  private fun sampleContactWindow(service:ClickService,session:ContactTransfer,seen:ObservedPage,
                                  base:ContactWindow,viewport:List<Int>){
    val generation=++epoch
    val display=screen
    val target=packageId
    val host=PhoneHost.get(this)
    val token=client()
    planner=token
    fun active()=generation==epoch && planner===token && !paused && !ended && !finished &&
      live===this && screen==display && packageId==target && transfer===session && ClickService.live.get()===service
    fun permitted()=active() && contactFrameScope() && host.ownsMessage(report)
    val delay=(lastContactShot+360L-SystemClock.uptimeMillis()).coerceAtLeast(0L)
    main.postDelayed({
      if(!active())return@postDelayed
      if(!permitted() || service.contactViewport(display,target,seen.window)!=viewport){
        planner=null
        return@postDelayed schedule(180)
      }
      lastContactShot=SystemClock.uptimeMillis()
      thread(name="kivio-secondary-contact-window"){
        val shot=runCatching{
          if(!active() || locked() || !access.automatic())return@runCatching null
          val image=visibleFrame(service,seen.window,3200)?:return@runCatching null
          try{ContactResultFrame.capture(base,image,viewport)?.also{it.stamp()}}
          finally{image.recycle()}
        }.getOrNull()
        main.post{
          if(!active()){shot?.close();return@post}
          val ok=permitted() && service.contactViewport(display,target,seen.window)==viewport
          planner=null
          val now=if(ok)service.conversation(display,session.draft) else null
          if(now==null || now.page!=base.page || now.resultLayout?.area!=base.resultLayout?.area ||
              now.resultLayout?.hidden!=base.resultLayout?.hidden ||
              now.resultLayout?.rows!=base.resultLayout?.rows ||
              now.resultLayout?.boundaries!=base.resultLayout?.boundaries){
            shot?.close()
            return@post schedule(170)
          }
          runCatching{checkContact(service,session,seen,ContactSnapshot(shot,viewport),now)}.onFailure{
            shot?.close()
            if(!ended && !paused)stop("无法核对当前联系人窗口")
          }
        }
      }
    },delay)
  }
  private fun contactFrameScope()=frameVerified && !protectedPage && !paused && access.automatic() && frameOwner()
  // Local, read-only. Prefer a newly published raw frame. A static
  // display can have no new buffer, so take just this app window then.
  private fun readReceipt(service:ClickService,session:ContactTransfer,seen:ObservedPage,
                          raw:ContactWindow,view:ContactWindow):Boolean{
    if(!contactFrameScope() || seen.window!=view.page.window || seen.app!=session.draft.packageId ||
        ScreenPrivacy.shouldHideImage(seen))return false
    val display=screen
    val app=seen.app
    val area=view.receiptArea
    if(area.size!=4)return false
    val step=session.receiptRead(view.page,area)?:return false
    val host=PhoneHost.get(this)
    val version=++epoch
    val token=client()
    planner=token
    fun active()=epoch==version && planner===token && !paused && !ended && !finished &&
      live===this && transfer===session && display==screen && ClickService.live.get()===service
    fun authorized()=active() && contactFrameScope() && host.ownsMessage(report) && packageId==app
    fun fresh():Boolean{
      if(!authorized())return false
      val liveWindow=service.conversation(display,session.draft)?:return false
      val same=if(step==ContactReceipt.Read.AFTER)liveWindow.page.sameReceiptPage(raw.page) else liveWindow.page==raw.page
      return same && liveWindow.receiptArea==area && liveWindow.regions==raw.regions
    }
    // An unchanged preview cannot be the two independent post-send
    // observations. If the app is static, request a fresh window capture.
    val crop=runCatching{
      if(contactFrameReady() && frameSerial!=lastReceiptSerial)
        frame()?.let{frames?.captureReceipt(it,area)} else null
    }.getOrNull()
    if(crop!=null)lastReceiptSerial=frameSerial
    val viewport=if(crop==null)service.contactViewport(display,app,seen.window) else null
    val wait=if(crop!=null)0L else (lastContactShot+360L-SystemClock.uptimeMillis()).coerceAtLeast(0L)
    if(step==ContactReceipt.Read.AFTER)
      progress(if(english)"Checking the new message on this device" else "正在本机对比发送前后的消息气泡")
    main.postDelayed({
      if(!active()){crop?.recycle();return@postDelayed}
      if(!fresh() || crop==null && (viewport==null || service.contactViewport(display,app,seen.window)!=viewport)){
        crop?.recycle()
        session.receipt.accept(step,null)
        planner=null
        return@postDelayed schedule(110)
      }
      if(crop==null)lastContactShot=SystemClock.uptimeMillis()
      thread(name="kivio-secondary-receipt"){
        val sample=try{
          runCatching{
            if(!active() || locked() || !access.automatic())return@runCatching null
            if(crop!=null)ContactReceiptFrame.inspect(crop,area,session.draft.content)
            else{
              val image=visibleFrame(service,seen.window,3200)?:return@runCatching null
              try{ContactReceiptFrame.read(image,requireNotNull(viewport),area,session.draft.content)}
              finally{image.recycle()}
            }
          }.getOrNull()
        }finally{crop?.recycle()}
        main.post{
          if(!active())return@post
          val same=fresh() && (viewport==null || service.contactViewport(display,app,seen.window)==viewport)
          planner=null
          session.receipt.accept(step,if(same)sample else null)
          schedule(65)
        }
      }
    },wait)
    return true
  }
  private fun checkContact(service:ClickService,session:ContactTransfer,seen:ObservedPage,
                           snapshot:ContactSnapshot?=null,confirmed:ContactWindow?=null){
    val host=PhoneHost.get(this)
    fun allowed()=valid() && !paused && !finished && live===this && transfer===session && screen>0 &&
      packageId==session.draft.packageId && service===ClickService.live.get() && host.ownsMessage(report)
    if(!allowed()){snapshot?.crop?.close();return stop("会话已变化")}
    fun capture(view:ContactWindow):ContactImage?{
      if(!contactFrameReady() || view.regions.isEmpty() || !session.inspectImage(view.page))return null
      return runCatching{frame()?.let{ContactImage.capture(view,it,spec)}}.getOrNull()
    }
    val observed=confirmed?:runCatching{service.conversation(screen,session.draft)}.getOrNull()
    if(observed==null){
      val empty=!seen.blocked && !seen.hasDraft && !seen.hasEditor && seen.nodes.isEmpty() &&
        seen.text.isEmpty() && seen.positions.isEmpty() && seen.app==packageId
      if(empty && (session.awaitingNavigation || session.checkingReceipt || session.waitingForSearch(seen.window) ||
          survey?.missing(session,DisplayArrival.Gap.UNREADABLE,seen.window)==true)){
        if(++missingContactTrees<=6)return schedule(165)
        if(skipUnreadableSurveyApp(DisplayArrival.Gap.UNREADABLE,seen.window))return
      }
      return stop("无法安全核对当前${session.draft.app}页面")
    }
    missingContactTrees=0
    val reader=session.resultReader
    val inspect=session.inspectResults(observed.page) && observed.resultLayout!=null && access.automatic()
    fun canRead()=contactFrameReady() && !seen.blocked && seen.app==packageId && seen.window==observed.page.window
    fun crop(view:ContactWindow):ContactResultFrame?{
      if(!canRead() || view.page!=observed.page)return null
      val pixels=frame()?:return null
      if(pixels.width!=spec.imageWidth || pixels.height!=spec.imageHeight)return null
      return frames?.captureResult(view,pixels)
    }
    if(!inspect)snapshot?.crop?.close()
    val stamp=if(inspect){
      if(snapshot==null && (reader.usingWindow || !canRead()) && contactFrameScope() &&
          !seen.blocked && seen.app==packageId && seen.window==observed.page.window){
        val region=service.contactViewport(screen,packageId,seen.window)
        if(region!=null && reader.requestWindow())return sampleContactWindow(service,session,seen,observed,region)
      }
      val shot=if(reader.usingWindow)snapshot?.crop else crop(observed)
      val canShare=profile!=OFFLINE && !localContactsOnly && !ScreenPrivacy.shouldHideImage(seen)
      if(canShare && !access.text(profile) && shot!=null && reader.wantsImage(session,shot)){
        shot.close()
        return needAccess()
      }
      val provider=if(canShare && access.text(profile))
        host.executionConfiguration(profile)?.takeIf{it.optString("id")==profile} else null
      when(val step=reader.plan(session,observed,shot,provider!=null,provider!=null && vision)){
        ContactRead.OCR,ContactRead.CHECK,ContactRead.LOOK->{
          val client=client()
          val current=requireNotNull(shot)
          val work=reader.work(step,current,provider,client)
          val look=step==ContactRead.LOOK
          planner=client
          val version=++epoch
          fun active()=planner===client && version==epoch && !paused && !ended && !finished && transfer===session
          fun permitted()=active() && !locked() && host.ownsMessage(report) && access.automatic() &&
            (step==ContactRead.OCR || (!look || vision) && access.text(profile) && !localContactsOnly &&
              host.executionConfiguration(profile)?.optString("id")==profile)
          if(!scannedRows)events.checking("contact_image",session.draft.app)
          scannedRows=true
          val check=if(step==ContactRead.OCR)null else TaskRead(events,session.draft.app,look)
          if(look)images++ else if(step==ContactRead.CHECK)reads++
          progress(if(step==ContactRead.CHECK)reader.matching(english) else reader.progress(english,look))
          thread(name="kivio-read-contact-results"){
            val result=runCatching{if(permitted())work() else null}.getOrNull()
            current.close()
            main.post{
              if(!active())return@post
              if(!allowed() || !permitted())return@post stop("核对联系人期间授权或窗口已变化")
              planner=null
              check?.finish(result!=null && result.answer!="unusable")
              if(result!=null)reader.accept(result)
              schedule(105)
            }
          }
          return
        }
        ContactRead.RESAMPLE->{shot?.close();return schedule(215)}
        ContactRead.PASS->shot?.use{it.stamp()}
      }
    }else null
    val scanned=reader.bind(observed,stamp)
    val sample=if(inspect)null else capture(observed)
    val cached=contactImage
    val visual=sample!=null && cached?.complete==true && cached.matches(sample)
    if(sample!=null && !visual && contactScans<12){
      contactScans++
      contactImage=sample
      val version=epoch
      fun active()=contactImage===sample && transfer===session && version==epoch && allowed() && access.automatic()
      val header=session.verifyingTitle
      if(header && !scannedHeader)events.checking("chat_image",session.draft.app)
      if(!header && !scannedRows)events.checking("contact_image",session.draft.app)
      if(header)scannedHeader=true else scannedRows=true
      progress(if(english)"Reading labels on this device" else if(header)"正在本机识别聊天标题" else "正在本机识别联系人")
      main.postDelayed({
        if(contactImage===sample && !sample.complete && version==epoch && !paused && !ended)
          stop("本机文字识别超时")
      },5000)
      sample.read(::active){
        if(contactImage===sample && version==epoch && !paused && !ended)schedule(65)
      }
      return
    }
    val window=if(visual)requireNotNull(cached).apply(observed) else scanned
    if(window.page.imageTitle)events.verified("chat_image",session.draft.app)
    if(window.page.contacts.any{it.visual})events.verified("contact_image",session.draft.app)
    if(profile!=OFFLINE && !localContactsOnly && session.needsAssessment(window.page)){
      if(!access.text(profile))return needAccess()
      return assessContact(session,window,seen,cached?.takeIf{visual})
    }
    val decision=session.next(window.page)
    when(decision.job){
      ContactTransfer.Job.GUIDE->{
        if(session.surveying && binding==null)return surveyResults(session)
        val manual=session.canGuideEntry && android.os.Build.VERSION.SDK_INT>=34 && frameVerified
        return pause(when{
          manual && english->"Open contact search in the preview, then tap Resume. Nothing sent."
          manual->"还没看到好友搜索框。点「手动打开」进入搜索页，再点「继续」。原消息已保留，未发送。"
          english->"Contact search isn't visible. Tap Resume to check again. Nothing sent."
          else->"还没看到好友搜索框。可点「继续」重新查找。原消息已保留，未发送。"
        })
      }
      ContactTransfer.Job.WAIT->{
        if(readReceipt(service,session,seen,observed,window))return
        return schedule(if(session.checkingReceipt)240 else 145)
      }
      ContactTransfer.Job.STOP->return if(session.surveying && binding==null)surveyResults(session) else stop(decision.text)
      ContactTransfer.Job.REVIEW->return if(session.surveying)surveyResults(session) else selectFriend(session)
      ContactTransfer.Job.DONE->{
        proof.verifyOutgoing(app,session.draft)
        events.confirmedMessage(session.draft.app)
        return complete(ContactDelivery.receipt(this,report,session,english))
      }
      else->Unit
    }
    // The decision has advanced the session. Verify the same source and
    // exact same pixels again immediately before acting on a visual label.
    fun reread():ContactWindow?{
      val fresh=service.conversation(screen,session.draft)?:return null
      if(scanned!==observed){
        val checked=if(snapshot==null)crop(fresh)?.use{it.stamp()}?:return null else {
          // The worker just returned a new crop. Only the current main
          // loop turn may bind it, with a second live tree and window.
          if(!contactFrameScope() || service.contactViewport(screen,packageId,seen.window)!=snapshot.window)return null
          stamp?:return null
        }
        if(checked!=stamp || reader.imageAttempted && !vision)return null
        return reader.bind(fresh,checked)
      }
      if(!visual)return fresh
      if(!contactFrameReady() || fresh.page!=observed.page)return null
      val current=ContactImage.capture(fresh,frame()?:return null,spec)?:return null
      if(cached==null || !cached.matches(current))return null
      return cached.apply(fresh)
    }
    if(decision.job==ContactTransfer.Job.SEND)events.verified("compose_text",session.draft.app)
    if(!ContactDelivery.enactWithTap(window.page,decision,::allowed,::reread){area->
        service.openContactArea(screen,session.draft,window.page,area,::allowed)
      }){
      if(allowed() && decision.job==ContactTransfer.Job.SEND && session.checkingReceipt){
        // An inconclusive system callback still consumes the single send.
        // It may only be followed by a read of the same conversation.
        events.checking("verify",session.draft.app)
        actionFrame=frameTime
        return schedule(195)
      }
      if(allowed() && session.openingMiss(decision.job)){
        if(!pageProgress.retry())return stop(PageProgress.limit(english))
        events.retry("unverified")
        contactImage=null
        progress(if(english)"Rechecking the contact on this page" else "正在重新定位当前列表里的联系人")
        return schedule(200)
      }
      if(allowed() && session.navigationMiss(decision.job)){
        if(!pageProgress.retry())return stop(PageProgress.limit(english))
        events.retry("stale_content")
        contactImage=null
        progress(if(english)"Page changed. Looking for search again." else "页面有变化，正在重新查找搜索入口")
        return schedule(160)
      }
      return stop("${session.draft.app}控件已变化")
    }
    actionFrame=frameTime
    if(decision.job!=ContactTransfer.Job.WRITE && decision.job!=ContactTransfer.Job.SEND)contactImage=null
    val detail=ContactDelivery.stage(decision.job,english,session.draft)
    ContactDelivery.record(events,decision.job,session.draft,session.searchEvent)
    if(decision.job==ContactTransfer.Job.SEND)events.checking("verify",session.draft.app)
    record(detail)
    schedule(if(decision.job==ContactTransfer.Job.SEND)215 else 165)
  }

  // A retry can only inspect a fresh local frame. No old model
  // decision, screen text or picture crosses this boundary. Observe the
  // live tree again before allowing the normal planning path.
  private fun checkProtectedFrame(top:ObservedPage){
    val postGoal=task.takeIf{lookup==null && !messaging && proof.awaitingPost(app) && PostNavigation.supports(top)}
    fun permitted()=top.app==packageId && !top.blocked && !top.hasDraft && frameOwner() &&
      (retrySurface==null || retrySurface==(screen to top.window) && postGoal!=null) &&
      profile!=OFFLINE && !revoked() && access.text(profile) && access.automatic() &&
      PhoneHost.get(this).executionConfiguration(profile)?.optString("id")==profile
    if(!permitted())return pause(FrameProtection.UNAVAILABLE.message(english))
    val current=if(frameTime>=startingFrame && frameTime>actionFrame)frame() else null
    // Give the normal producer a chance first. If no buffer arrives, ask
    // Android for this window once. No display-wide fallback or reuse.
    if(current==null && ++retries<=1)return schedule(180)
    val display=screen
    val service=controls.get()?:return lostDisplay()
    val window=if(current==null)WindowRecheck(display,frameSerial,top,postGoal) else null
    if(window!=null && (Build.VERSION.SDK_INT<34 || messaging || lookup!=null ||
        !window.matches(screen,frameSerial,top)))return pause(FrameProtection.UNAVAILABLE.message(english))
    val owner=++epoch
    fun active()=epoch==owner && !ended && !paused && !finished && recheckFrame
    fun unchanged(page:ObservedPage)=if(current!=null)frame()?.let{it===current || it.sameAs(current)}==true
      else window?.matches(screen,frameSerial,page)==true && ClickService.live.get()===service
    thread(name="kivio-check-screen"){
      if(epoch!=owner)return@thread
      val reading=if(current!=null)ScreenReading.read(current,spec) else runCatching{
        if(Build.VERSION.SDK_INT<34 || !service.uncoveredWindow(display,top) ||
            !active() || !permitted())return@runCatching null
        val shot=visibleFrame(service,top.window,3200)?:return@runCatching null
        try{
          if(!active() || !permitted() || !service.uncoveredWindow(display,top))null
          else ScreenReading.read(shot,top.viewport)
        }finally{shot.recycle()}
      }.getOrNull()
      val view=PublicPostFrame.inspect(top,postGoal,reading,image=false,recheck=true)
      main.post{
        if(!active())return@post
        if(view.blocked!=null)return@post pause(view.blocked.message(english))
        if(!permitted() || !unchanged(top))
          return@post pause(FrameProtection.UNAVAILABLE.message(english))
        if(view.nativeOnly || window!=null){
          // Reacquire this display's tree after OCR. No image, recognition
          // result or old control travels with the newly authorized request.
          var uncovered=window==null
          return@post readWindow(false,false,inspect={reader,page->
            if(window!=null)uncovered=runCatching{reader===service && reader.uncoveredWindow(display,page)}.getOrDefault(false)
          }){_,fresh,_,_->
            if(!uncovered || !permitted() || fresh==null || !unchanged(fresh) ||
               fresh.window!=top.window || fresh.app!=top.app || fresh.viewport!=top.viewport ||
               view.nativeOnly && (postGoal==null || postGoal!=task || !PublicPostFrame.native(fresh,postGoal)))
              return@readWindow pause(FrameProtection.UNAVAILABLE.message(english))
            discardFrame()
            retrySurface=null
            recheckFrame=false
            retries=0
            if(view.nativeOnly)askModel(fresh,look=false,withholdFrame=true) else schedule(90)
          }
        }
        recheckFrame=false
        retrySurface=null
        retries=0
        schedule(90)
      }
    }
  }

  private fun askModel(observed:ObservedPage,look:Boolean,withholdFrame:Boolean=false){
    if(!hasModel||!valid()||paused||ended)return
    fun readable(page:ObservedPage)=if(lookup==null && !messaging && proof.awaitingPost(app))
      searchEdit.readable(page,task) else page
    val state=readable(observed)
    val provider=PhoneHost.get(this).executionConfiguration(profile)?:return accessChanged("模型已更换，请重新开始")
    if(provider.optString("id")!=profile)return accessChanged("模型配置已变更，请重新开始")
    if(!access.text(profile)||look&&!access.granted(profile))return needAccess()
    if(look&&ScreenPrivacy.shouldHideImage(state))return pause("画面中有敏感号码，已停止发送截图")
    if(look&&!vision)return pause("没有当前应用的安全画面")
    // For an authorized app task the current screen is part of the
    // decision, not an extra recovery call. Never wait on an optional frame.
    val observeScreen=!withholdFrame && vision && profile!=OFFLINE && lookup==null &&
      !messaging && !protectedPage && !uncertainAction && !handoff && !userGesture && !revoked() &&
      state.app==app.packageId && app in scope && !state.hasDraft && !state.blocked &&
      (activeTarget!=null || proof.inspecting(app)) && frameVerified && frameOwner() &&
      !ScreenPrivacy.shouldHideImage(state)
    if((look || observeScreen) && !withholdFrame) sink?.let(::receiveFrame)
    val currentFrame=frameTime>=startingFrame && frameSerial>actionSerial && frameTime>=actionFrame
    val requestedImage=if((look || observeScreen) && !withholdFrame && currentFrame)frame() else null
    val treeOnly=withholdFrame || !look && !observeScreen && lookup==null && !messaging && !protectedPage && vision &&
      proof.stableReadScope(app,state,state) && NativeRead.structured(state)
    val source=requestedImage?:if(!treeOnly && profile!=OFFLINE && access.automatic() && frameVerified && !state.hasDraft &&
        !protectedPage && currentFrame)frame() else null
    if(look&&requestedImage==null){
      if(!withholdFrame && !currentFrame && proof.inspecting(app) && ++retries<=2){
        progress(if(english)"Waiting for the latest screen" else "正在等待操作后的新画面")
        return schedule(180)
      }
      return pause("没有当前应用的安全画面")
    }
    val client=client()
    planner=client
    val generation=++epoch
    val binding=lookup?.run
    if(binding!=null && !binding.valid(state))return stop("读取目标已变化")
    // Keep search authorization bound to the exact request. A system
    // handoff note is neither an allowed query term nor part of the goal.
    val handoffNote=if(binding==null && (research.parallel || otherSources.isNotEmpty()))
      "其他只读来源已由系统独立处理。此处只需完成 apps 中指定的应用目标并返回可核实的手机结果。" else null
    val trace=(if(binding==null)history.toList() else emptyList())+
      listOfNotNull(verificationHint.takeIf{it.isNotEmpty()},binding?.context,handoffNote)
    val purpose=if(binding!=null)proof.readGoal(app,task) else task
    val targetScope=activeTarget
    val target=app
    val approved=if(binding!=null)listOf(target)else scope
    val prior=if(binding!=null)emptyList()else proof.guidedPages(target,state,memory.read(approved,state))
    val plan=if(binding==null)objectives else emptyMap()
    val requirements=proof.requirements(approved,if(binding==null)null else target)
    val sample=readSample?.takeIf{!look && !messaging && !protectedPage && binding==null && profile!=OFFLINE}
    readSample=null
    val references=proof.plannerReferences(target,state,prior,sample)
    val imageGrant=!withholdFrame && (vision || profile!=OFFLINE && access.automatic() && !access.granted(profile))
    hint=when{
      look->PreviewHint.LOCATING
      state.nodes.isEmpty()->PreviewHint.NO_CONTROLS
      else->PreviewHint.SEARCHING
    }
    progress(if(look)"正在本机核对副屏画面" else "正在判断下一步 · "+state.nodes.size+" 个控件")
    val view=if(binding==null){
      val offered=searchEdit.offer(state,task)
      val media=proof.playback?.offered(state)
      if(!media.isNullOrEmpty())AgentTiming.MEDIA_OPTIONS.mark()
      val editor=if(media!=null)searchEdit.pendingSearch()?:searchEdit.retained(state,task) else null
      val live=pageProgress.liveOptions(state)
      val alternate=subject!=null && pageProgress.lookup.alternatives(state)
      if(alternate)AgentTiming.ACTION_ALTERNATIVE.mark()
      val restrict=offered.nodes.any{it.horizontalScroll} &&
        (lookup!=null || messaging || protectedPage || !proof.stableReadScope(target,state,state) ||
          !VisibleNavigation.horizontalRead(state))
      fun playbackOnly(option:Control)=MediaPlayback.transport(option) ||
        subject!=null && MediaPlayback.playableRow(option)
      if(live===state.nodes && !restrict && !alternate && media==null && offered.nodes.none(::playbackOnly))offered
      else offered.copy(nodes=offered.nodes.filter{option->
        !(alternate && option.scrollDirection) && !(restrict && option.horizontalScroll) && live.any{it.id==option.id} &&
          (option.kind!="tap" || media!=null && option in media ||
            !playbackOnly(option) && (media==null ||
              VisibleNavigation.allowed(state,Decision("tap",option.id),task,editor)))
      })
    }else state.copy(nodes=state.nodes.filter{it.kind in setOf("up","down")})
    val trail=pageProgress
    trail.clarification=if(binding==null && !messaging && !research.parallel)proof.clarification(target,state,prior) else null
    trail.versionHint=if(binding==null && proof.awaitingPost(app))research.postHint(state.app) else null
    trail.postQuery=if(binding==null && proof.awaitingPost(app))research.postQuery(state.app) else null
    val offerLink=binding==null && !messaging && profile!=OFFLINE && proof.awaitingPost(target) &&
      PostNavigation.supports(state) && !protectedPage && screen>0
    if(offerLink && !uncertainAction && !handoff && !userGesture && !revoked())
      client.publicRead=proof.publicRead(target,purpose)
    val pendingSearch=if(offerLink)searchEdit.pendingSearch() else null
    val display=screen
    val visualScope=requestedImage!=null && binding==null && !messaging && !protectedPage &&
      !uncertainAction && !research.parallel && profile!=OFFLINE && display>0 && Build.VERSION.SDK_INT>=34 &&
      proof.stableReadScope(target,state,state) && target in approved && access.vision(profile)
    val shareReading=!messaging && binding==null && !protectedPage
    thread(name="kivio-next-action"){
      val frameView=PublicPostFrame.inspect(state,purpose.takeIf{offerLink},source?.let{
        if(shareReading)trail.frames.read(state,it,spec) else ScreenReading.read(it,spec)
      },requestedImage!=null)
      val blocked=frameView.blocked
      if(blocked!=null){
        main.post{
          if(ended || paused || finished || generation!=epoch || planner!==client)return@post
          recheckFrame=true
          if(blocked==FrameProtection.CAPTION && offerLink && display==screen && !revoked() &&
             access.text(profile) && access.automatic() && postFrameRetry.begin(state,purpose)){
            retrySurface=display to state.window
            discardFrame()
            invalidate(keepSearch=true)
            retries=0
            progress(if(english)"Checking a new frame on this device" else "正在本机复核新画面")
            return@post schedule(200)
          }
          pause(blocked.message(english))
        }
        return@thread
      }
      val reading=frameView.reading
      val pixels=frameView.image(requestedImage)
      val allowImage=imageGrant && !frameView.nativeOnly
      // Only record the channel actually offered to the execution model.
      // A denied picture or a local-only recheck is not a vision call.
      var receipt:TaskRead?=null
      val reply=runCatching{
        check(epoch==generation && access.text(profile) && (source==null || access.automatic()) && (!look || vision))
        if(offerLink && reading?.privateImage!=true)trail.appSearch.prepare(state,purpose,pendingSearch){route->
          runCatching{route.resolve(packageManager,"search")!=null}.getOrDefault(false)
        }
        val visual=if(visualScope && pixels!=null && reading?.width==spec.width && reading.height==spec.height)
          VisualNavigation.offer(state,reading,purpose) else null
        val next=client.decide(provider,purpose,approved,target,view,trace,allowImage,pixels,prior,plan,requirements,references,reading=reading,trail=trail,
          readHint={PhoneHost.get(this).readHint(report,target.packageId,view.nodes.navigationAnchors())},visual=visual,subject=subject,bound=targetScope,observed=state,
          initialSearch=targetScope!=null && trail.lookup.offer(state) && !protectedPage && !messaging && binding==null){withImage->
          check(epoch==generation && access.text(profile) && (source==null || access.automatic()) &&
            (!withImage || vision && !revoked() && PhoneHost.get(this).executionConfiguration(profile)?.optString("id")==profile))
          main.post{
            if(ended || paused || generation!=epoch || planner!==client)return@post
            receipt=TaskRead(events,target.title,withImage)
            if(withImage)images++ else reads++
          }
        }
        val point=next.visual
        if(point?.icon==true){
          check(visual!=null && pixels!=null)
          val confirmed=client.checkSearchIcon(provider,pixels,point,spec){
            val host=PhoneHost.get(this)
            check(epoch==generation && vision && !revoked() && host.ownsLookup(report) &&
              host.executionConfiguration(profile)?.optString("id")==profile)
            main.post{
              if(!ended && !paused && generation==epoch && planner===client){
                images++
                previewFocus(point.rect())
                progress(if(english)"Checking the search icon" else "正在核对搜索图标")
              }
            }
          }
          if(!confirmed)throw PageProgress.Rejected(PageProgress.Issue.TARGET)
        }
        next
      }
      // No new capture and no second provider. Only check a quote locally if the
      // model already had an authorized image and the accessible text cannot ground it.
      val imageText=reading?.text?:if(pixels!=null && generation==epoch &&
        reply.getOrNull()?.checks.orEmpty().any{claim->!claim.retained && claim.page==null &&
          state.text.none{it.contains(claim.quote,true)}}){
        main.postDelayed({
          if(!ended && !paused && generation==epoch && planner===client)
            progress(if(english)"Checking text on this device" else "正在本机核对画面文字")
        },280)
        readImageText(pixels)
      }else ""
      fun deliver(attempt:Int,now:ObservedPage?,again:(Int)->Unit,exclusive:Boolean){
        if(ended||paused||generation!=epoch||planner!==client)return
        if(!valid())return lostDisplay()
        if(!access.text(profile)||PhoneHost.get(this).executionConfiguration(profile)?.optString("id")!=profile)
          return accessChanged("模型或授权已变更，已暂停")
        if(now==null){
          // During activity changes Android can briefly expose no root. Never
          // replay the old decision after a gap or show an unverified frame.
          // The ordinary observation loop owns retries and the existing stop
          // budget. It retains the actual objective, not a queued gesture.
          planner=null
          discardFrame()
          if(++retries>3)return pause(if(english)"The window keeps changing. Check the preview." else "窗口持续切换，请查看副屏后继续。")
          if(!trail.retry())return retryLimit()
          reply.getOrNull()?.let(trail::discarded)
          events.retry("stale_content")
          progress(if(english)"Waiting for the new page" else "正在等待新页面")
          return schedule(185)
        }
        if(now.blocked)return protectPage()
        if(binding!=null && (!binding.valid(now) || !PhoneHost.get(this).ownsLookup(report)))return stop("核对期间页面已切换")
        if(reply.isSuccess && now.window==state.window && PageFacts.waitForValue(now,attempt)){
          main.postDelayed({again(attempt+1)},157)
          return
        }
        planner=null
        val proposed=reply.getOrNull()
        val ordinary=binding==null && !messaging && !protectedPage && reading?.privateImage!=true &&
          (pixels==null || reading!=null && vision)
        val verbatim=if(ordinary && proposed!=null)proof.verbatimRead(target,state,now,proposed) else null
        val d=verbatim?:proposed
        if(ordinary)trail.lookup.noteDetail(state,now,task)
        val turn=client.lookupTurn
        val sameTurn=ordinary && screen==display && task==purpose && pageProgress===trail &&
          activeTarget===targetScope && !uncertainAction && !userGesture && !handoff &&
          !revoked() && PhoneHost.get(this).ownsLookup(report)
        val observedPosts=sameTurn && proof.awaitingPost(target)
        if(observedPosts){
          trail.observeResults(state,now,purpose,english,events)
          client.publicRead?.let{read->
            val stable=reading!=null && source!=null && !frameView.nativeOnly &&
              (if(pixels==null)access.automatic() else vision) && !ScreenPrivacy.shouldHideImage(now) &&
              frame()?.let{it===source || it.sameAs(source)}==true
            read.observe(state,now,reading,stable)
          }
          // A rejected proposal or a wait can still have two stable reads.
          // Save the publication independently of the next tool dispatch.
          if(d?.type!="done")proof.record(target,state,now)
        }
        if(turn!=null && d!=null && d.type in setOf("tap","type","scroll","search","back","visualTap")){
          val validChoice=sameTurn && trail.lookup.claim(turn,activeTarget,task,state,now,d)
          if(!validChoice || d.type=="search" &&
              (if(d.reason=="initial_lookup")!tryAppSearch(now) else !trail.lookup.selected(state,now,task,d) || !tryAppSearch(now,state))){
            trail.discarded(d)
            if(!trail.retry())return retryLimit(now)
            events.retry(if(validChoice)"unsupported" else "stale_content")
            return schedule(180)
          }
          if(d.type=="search"){
            AgentTiming.LOOKUP_SELECTED.mark()
            return
          }
        }
        if(d!=null && verbatim==null && !now.stillApplies(state,d) &&
           !(ordinary && (proof.missingReadChecks(target,state,now,d) || pixels==null &&
             (proof.stableReadControl(target,state,now,d) ||
              proof.stablePostResult(target,state,now,d) ||
              proof.stableReadResult(target,state,now,d)))) &&
           !(offerLink && trail.appSearch.current(state,now,purpose,d))){
          if(observedPosts)AgentTiming.PUBLIC_STALE.mark()
          if(++retries>4)return pause("界面持续变化，请稍后继续")
          if(!trail.retry())return retryLimit(now)
          trail.discarded(d)
          proof.readRetryHint(target,state,now,d)?.let{
            verificationHint=it
            if(!look && ordinary && profile!=OFFLINE)readSample=state
          }
          events.retry("stale_content")
          progress(if(english)"Page changed. Checking again" else "页面有变化，正在重新核对")
          return schedule(210)
        }
        val failure=reply.exceptionOrNull()
        // One recovery path for a failed observation, premature handoff,
        // or unverified answer. Never replace a valid model-selected action.
        fun recover(reason:LookupProgress.GapReason):Boolean{
          val next=trail.recoverRead(turn,activeTarget,task,state,now,reason,proof,events,sameTurn){
            allowImage && !look && pixels==null && vision && proof.inspecting(app)
          }?:return false
          if(next.route==PageProgress.Recovery.UNVERIFIED){
            stop(proof.playback?.missing(english)?:unverifiedLookup())
          }else{
            verificationHint=next.hint
            if(next.route==PageProgress.Recovery.IMAGE)askModel(now,true) else schedule(110)
          }
          return true
        }
        if(failure is PageProgress.Rejected && recover(LookupProgress.GapReason.REJECTED))return
        if(d!=null)trail.lookupGap(d)?.let{if(recover(it))return}
        if(turn!=null && sameTurn && d==null && failure is DecisionError && failure.retryable &&
            !trail.lookup.retryModel(turn,now)){
          return stop(if(english)"The model request failed twice. No further action was sent."
            else "两次请求模型都未成功，未继续操作。")
        }
        val retryLookup=subject!=null && d==null && (failure is PageProgress.Rejected ||
          failure is DecisionError && (failure.retryable || failure.retryRead(0)))
        if(retryLookup && !trail.lookup.retryObservation())
          return retryLimit(now,if(english)"The search did not progress. No further action was sent."
            else "搜索没有进展，已停止重复尝试，未继续操作。")
        if(retryObservation(reply.exceptionOrNull(),{schedule(80)},readOnly=ordinary && d==null &&
            pixels==null && !uncertainAction && !now.hasDraft && !now.hasEditor &&
            proof.stableReadScope(target,state,now)))return
        if(trail.repair(reply.exceptionOrNull())){
          events.retry("unverified")
          progress(if(english)"Checking the available actions again" else "刚才的建议未执行，正在重查可用操作")
          return schedule(150)
        }
        if(reply.exceptionOrNull() is PageProgress.Rejected)
          return retryLimit(now,trail.rejectionMessage(english))
        if(d==null)return pause((reply.exceptionOrNull() as? DecisionError)?.message?:"模型未返回有效操作，请检查服务或补充指令")
        if(binding!=null && d.type in setOf("type","tap","open"))return pause("只允许查看已核对的条目")
        proof.playback?.takeIf{d.type=="done"}?.let{media->
          if(recover(LookupProgress.GapReason.MISSING_EVIDENCE))return
          if(!trail.inconclusive(proof.review()))return stop(media.missing(english))
          events.retry("unverified")
          verificationHint=MediaPlayback.HINT
          return schedule(170)
        }
        if(d.type=="visualTap"){
          if(!visualScope || !ordinary || pixels==null || d.visual==null)return pause("未取得有效的图像定位。")
          return visitVisualTarget(state,now,d.visual,pixels,display,exclusive)
        }
        if(d.reason==LocalPageRead.EXCERPT){
          if(proof.acceptExcerpt(target,state,now,d)){
            events.add("inspect",target=target.title)
            record(if(english)"Checked text in "+target.title else "已核对 "+target.title+" 的可见内容")
            return advanceVerified()
          }
          if(++retries>2)return pause(if(english)"The result changed. Check the preview." else "内容已变化，请查看副屏后继续。")
          if(!trail.retry())return retryLimit(now)
          events.retry("stale_content")
          return schedule(270)
        }
        if(d.type in setOf("open","tap","scroll","type","search")){
          memory.remember(target,state)
          if(!observedPosts && !proof.awaitingPost(target))proof.record(target,state,now)
        }
        val needPoint=ordinary && trail.points.needsFrame(d)
        val needQuote=NativeRead.needsImageCheck(state,now,d.checks)
        val sameSource=verbatim==null && !frameView.nativeOnly && source!=null && (if(pixels==null)access.automatic() else vision) &&
          (needPoint || needQuote) && !ScreenPrivacy.shouldHideImage(now) && frame()?.let{it===source || it.sameAs(source)}==true
        if(needPoint)trail.points.confirm(sameSource)
        val stableImage=needQuote && sameSource
        if(binding!=null && d.type=="done"){
          if(proof.acceptLookup(target,state,now,d,if(stableImage)imageText.orEmpty() else "")){
            binding.approvedIdentity?.let{pick->
              report?.let{PhoneHost.get(this).rememberLookup(it,target.packageId,binding.memoryTarget,pick)}
            }
            events.add("inspect",target=target.title)
            record(if(english)"Verified "+target.title else "已核对 "+target.title)
            lookup=null
            verificationHint=""
            return advanceVerified()
          }
        }else if(binding==null && (d.checks.isNotEmpty() || proof.surveyPending || trail.points.active() ||
            observedPosts && client.publicRead!=null && d.type=="done")){
          proof.acceptDecision(target,state,now,d,prior,if(stableImage)imageText.orEmpty() else "",trail.points)
        }
        verificationHint=""
        when(d.type){
          "done" -> {
            val review=proof.review(d.value)
            if(observedPosts && review.missing.isNotEmpty()){
              AgentTiming.PUBLIC_MISSING.mark()
              if(client.publicRead?.propose(d,now)==true){
                progress(if(english)"Checking the answer against the pages" else "正在对照已读页面核对答复")
                return schedule(90)
              }
            }
            val next=if(binding==null && !now.hasDraft && !now.hasEditor)
              proof.recoveryApp(app,review,references) else null
            when {
              review.missing.isEmpty() && visited.containsAll(scope) -> {
                events.add("verify",target=target.title)
                events.verifiedRead(d.requestsImage,d.imageBrief)
                complete(proof.verifiedAnswer(d.value,english))
              }
              (next==null || next !in scope) && recover(LookupProgress.GapReason.MISSING_EVIDENCE) -> return
              !trail.inconclusive(review) -> retryLimit(now,proof.unverified(english))
              next!=null && next in scope -> {
                events.retry("unverified")
                verificationHint="只核对尚缺依据的步骤，保留已核实的结果，不要重做之前的操作。"
                launch(next)
              }
              pixels!=null -> {
                // Return to the controls and look for other evidence before requesting help.
                val note=if(!research.parallel && otherSources.isBlank())proof.provisionalImage(d,stableImage && imageText==null,english) else null
                if(note!=null)stop(note)
                else {
                  events.retry("unverified")
                  verificationHint=proof.targetGap()?:"刚才的图片没有核实第 "+review.missing.joinToString("、")+" 项。结合现有信息改用其他入口或证据，勿重复请求同一张图。"
                  progress(if(english)"Looking for other evidence" else "正在换个方式核对")
                  schedule(240)
                }
              }
              else -> {
                events.retry("unverified")
                if(ordinary && profile!=OFFLINE && proof.stableReadScope(target,state,now))readSample=state
                verificationHint=proof.targetGap()?:if(proof.surveyPending)"请根据 evidenceGap 补齐独立来源。换词、查看其他结果或更正无依据的推断。"
                  else "第 "+review.missing.joinToString("、")+" 项缺少匹配结果。请核对本轮 evidence 中对应 step 的 ref，用 checks 引用。没有对应内容就继续查找，不要重复已完成的操作。"
                progress("正在核对任务 · "+proof.count+"/"+proof.size)
                schedule(240)
              }
            }
          }
          "look" ->if(!look&&allowImage)askModel(now,true)else pause("控件不足，当前模型无法读取副屏图")
          // A second bounded frame may be needed when the first image showed
          // the page but no accessibility control. PageProgress owns the
          // finite budget and image fingerprint checks, so a prior look does
          // not by itself force an immediate handoff to the user.
          "ask" ->when(trail.resolveAsk(d,ordinary && allowImage && !uncertainAction &&
              !now.hasDraft && !now.hasEditor && proof.inspecting(app) && !proof.awaitingPost(app) &&
              !ScreenPrivacy.shouldHideImage(now))){
            PageProgress.Recovery.IMAGE->{
              events.retry("unverified")
              verificationHint="当前入口还未核实。结合本次截图找可见导航方式，不重复刚才的操作。"
              askModel(now,true)
            }
            PageProgress.Recovery.ALTERNATIVE->{
              AgentTiming.ASK_REVIEW.mark()
              events.retry("unverified")
              progress(if(english)"Looking for other evidence" else "当前依据不足，正在换个方式核对")
              schedule(150)
            }
            PageProgress.Recovery.ANSWERED->{
              // The same question after a fresh check is not another decision
              // for the user. Keep the display available without a second card.
              pause(if(english)"I received your reply but couldn't verify the result. Check the display to continue."
                else "已收到你的补充，重新核对后仍无法确认结果。可点开副屏查看并继续。")
            }
            PageProgress.Recovery.UNVERIFIED->retryLimit(now,proof.unverified(english))
            PageProgress.Recovery.ASK->{
              AgentTiming.ASK_HANDOFF.mark()
              val question=d.value.ifBlank{if(english)"What detail should I check?" else "需要一点线索才能继续核实。"}.take(140)
              val readQuestion=binding==null && !messaging && !research.parallel && !protectedPage &&
                !proof.awaitingPost(target) && !revoked() && reading?.privateImage!=true && profile!=OFFLINE &&
                PhoneHost.get(this).ownsLookup(report) && proof.askRead(target,state,now,question)
              needDetails(question,now.takeIf{d.reason==PostNavigation.GAP},readQuestion)
            }
          }
          "back" ->returnToParent(now,turn!=null)
          "search" ->when {
            !offerLink || screen!=display || task!=purpose || trail!==pageProgress || !PostNavigation.safe(now)->
              pause(if(english)"The X page or task changed." else "X 页面或任务发生变化。")
            !exclusive->{
              // No new activity is safe on an unverified display. Continue
              // with the existing X window, without replaying this proposal.
              trail.appSearch.unavailable()
              if(!trail.retry())return retryLimit(now)
              trail.discarded(d)
              events.retry("unsupported")
              record(if(english)"Checking controls in the existing X window" else "正在核对当前 X 窗口中的其他入口")
              schedule(170)
            }
            else->searchInApp(now,d.value)
          }
          "wait" ->when{
            ++retries<=4 -> schedule(900)
            binding==null && !messaging && !now.hasDraft && !now.hasEditor && !protectedPage && trail.waitMiss()->{
              events.retry("no_change")
              schedule(120)
            }
            else->needDetails("页面一直没有显示可核实的结果。",now.takeIf{
              proof.awaitingPost(target) && PostNavigation.safe(it) && it.searchFeedback!=SearchFeedback.LOADING
            })
          }
          "open" -> {
            val next=scope.getOrNull(d.id-1)
            if(next==null||next==app||!watch.accept(now.structure,d))pause("无法安全切换应用，请补充指令")
            else launch(next)
          }
          else ->applyDecision(state,d)
        }
      }
      fun refresh(attempt:Int){
        if(ended || paused || generation!=epoch || planner!==client)return
        // The passive, potentially slow tree walk stays off the UI looper.
        // Actual gestures still require a final synchronous target check.
        var exclusive=false
        val checkWindow=offerLink && reply.getOrNull()?.type=="search"
        val checkVisual=visualScope && reply.getOrNull()?.visual!=null
        readWindow(false,false,client,inspect={service,page->
          if(checkWindow)exclusive=runCatching{service.exclusiveSearchWindow(display,page)}.getOrDefault(false)
          if(checkVisual)exclusive=runCatching{service.uncoveredWindow(display,page)}.getOrDefault(false)
        }){_,page,_,_->deliver(attempt,page?.let(::readable),::refresh,exclusive)}
      }
      main.post{
        if(!ended && !paused && generation==epoch && planner===client)
          receipt?.finish(reply.isSuccess,reply.exceptionOrNull())
        refresh(0)
      }
    }
  }

  private fun VisualNavigation.Target.rect()=Rect(box.left,box.top,box.right,box.bottom)

  /** A visual selection is only a proposal. Re-observe after displaying the
   * focus and bind a single input to this display, task, window and frame. */
  private fun visitVisualTarget(before:ObservedPage,now:ObservedPage,point:VisualNavigation.Target,
                                source:Bitmap,display:Int,uncovered:Boolean){
    val host=PhoneHost.get(this)
    val version=epoch
    val launch=launchVersion
    val target=app
    val token=report
    fun current()=version==epoch && launch==launchVersion && !ended && !paused && !finished && screen==display &&
      display>0 && live===this && app==target && target in scope && !userGesture && !handoff && !messaging &&
      lookup==null && !moving && !launching && !needsAccess && !protectedPage && !revoked() && valid() &&
      vision && host.ownsLookup(token) && host.executionConfiguration(profile)?.optString("id")==profile
    fun changed(){
      previewFocus(null)
      hint=PreviewHint.UNCONFIRMED
      if(!pageProgress.retry())return retryLimit()
      pageProgress.discarded(point.step)
      events.retry("stale_content")
      verificationHint="图像入口未执行。页面变化、遮挡或位置无法核实，请重看当前页面，不使用旧位置。"
      progress(if(english)"Screen changed. Checking again" else "定位已失效，正在核对新画面")
      schedule(210)
    }
    if(!current())return accessChanged("任务或看图授权已改变，未点击。")
    if(!uncovered || now!=before || !proof.stableReadScope(target,before,now))return changed()
    if(!visualAttempts.available(before,point))return changed()
    hint=if(point.search)PreviewHint.SEARCH_OPENING else PreviewHint.LOCATING
    progress(if(english)"Checking the highlighted area" else "正在复查标注的入口")
    previewFocus(point.rect())
    var clear=false
    readWindow(false,false,inspect={service,page->
      clear=runCatching{service.uncoveredWindow(display,page)}.getOrDefault(false)
    }){service,page,_,_->
      if(page?.blocked==true)return@readWindow protectPage()
      if(!current())return@readWindow accessChanged("任务或看图授权已改变，未点击。")
      if(page==null || !clear || !frameVerified || !proof.stableReadScope(target,before,page))
        return@readWindow changed()
      sink?.let(::receiveFrame)
      val same=frame()?.let{it===source || it.sameAs(source)}==true
      if(!current())return@readWindow accessChanged("任务或看图授权已改变，未点击。")
      if(!visualAttempts.accepts(before,page,clear,same) ||
          !visualAttempts.claim(page,point))return@readWindow changed()
      val path=Path().apply{moveTo(point.x.toFloat(),point.y.toFloat())}
      val gesture=android.accessibilityservice.GestureDescription.Builder().setDisplayId(display)
        .addStroke(android.accessibilityservice.GestureDescription.StrokeDescription(path,0,65)).build()
      val step=point.step
      val dispatch=runCatching{
        if(service.dispatchGesture(gesture,null,main))PageDispatch.ISSUED else PageDispatch.BLOCKED
      }.getOrDefault(PageDispatch.UNKNOWN)
      events.dispatched(step,app.title,dispatch)
      if(!dispatch.showGesture)hint=PreviewHint.UNCONFIRMED
      val bounds=point.rect().takeIf{dispatch.showGesture}
      surfaces().forEach{it.agentGesture(bounds,"tap")}
      thumbnails().forEach{it.agentGesture(bounds,"tap")}
      if(!dispatch.attempted)return@readWindow changed()
      searchEdit.clear()
      if(point.search)searchEdit.openedSearch(before,step,task,dispatch,verifiedVisual=true)
      memory.remember(target,before)
      proof.record(target,before,page)
      didAct(before,step,null,dispatch)
    }
  }

  internal fun lookupEcho(display:Int,pkg:String,value:String):String? {
    if(display!=screen || pkg!=packageId || ended || finished || paused || userGesture || protectedPage)return null
    return pageProgress.lookup.echo(pkg,task,value)
  }

  private fun unverifiedLookup()=listOfNotNull(pageProgress.lookup.scopeNote(english),
    proof.unverified(english)).joinToString(if(english)" " else "")

  // Resolve the standard read-only search action on the app selected for
  // this request. No URI, intent component or extra comes from model output.
  private fun tryAppSearch(page:ObservedPage,before:ObservedPage?=null):Boolean {
    val item=subject?:return false
    val binding=activeTarget?:return false
    val trail=pageProgress.lookup
    val display=screen
    val service=ClickService.live.get()?:return false
    if(before==null && !trail.offer(page)){
      if(page.hasEditor || page.hasDraft)AgentTiming.APP_SEARCH_EDITOR.mark()
      return false
    }
    if(display<=0 || page.app!=packageId || app !in scope ||
      awaiting!=null || lookup!=null || messaging ||
       protectedPage || ScreenPrivacy.shouldHideImage(page) || entry?.packageName!=packageId){
      AgentTiming.APP_SEARCH_SCOPE.mark()
      return false
    }
    fun launchQuery(term:String):Boolean {
      return runCatching{
        val candidates=listOfNotNull(
          if(before==null)binding.locationQuery(app,task)?.let{Intent(Intent.ACTION_VIEW,android.net.Uri.parse(it))} else null,
          Intent(Intent.ACTION_SEARCH).putExtra(SearchManager.QUERY,term))
        val intent=candidates.firstNotNullOfOrNull{candidate->
          candidate.setPackage(page.app).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          val target=packageManager.resolveActivity(candidate,android.content.pm.PackageManager.MATCH_DEFAULT_ONLY)
            ?.activityInfo?:return@firstNotNullOfOrNull null
          if(!target.exported || !target.enabled || target.packageName!=page.app || !target.permission.isNullOrBlank())
            return@firstNotNullOfOrNull null
          candidate.setComponent(ComponentName(target.packageName,target.name))
        }?:return@runCatching false
        val source:Context=focusedPreview()?.activity?:service
        val users=getSystemService(UserManager::class.java)
        if(!users.isSystemUser || !users.isUserForeground ||
          !getSystemService(ActivityManager::class.java).isActivityStartAllowedOnDisplay(source,display,intent) ||
          !frameOwner() || paused || handoff || userGesture || revoked() || !access.text(profile) ||
          !PhoneHost.get(this).ownsLookup(report) || subject!==item || screen!=display ||
          lockState(display)!=DisplayTasks.OK || service.onPrimaryDisplay(page.app))return@runCatching false
        source.startActivity(intent,ActivityOptions.makeBasic().setLaunchDisplayId(display).toBundle())
        true
      }.getOrDefault(false)
    }
    val at=SystemClock.elapsedRealtime()
    if(before!=null){
      if(!trail.retryQuery(binding,task,before,page,at,::launchQuery))return false
      proof.playback?.searched(binding)
      AgentTiming.APP_SEARCH_ALTERNATIVE.mark()
      events.retry("no_results")
    }else{
      AgentTiming.SEARCH_BOUND.mark()
      if(page.passiveSearchResults)AgentTiming.SEARCH_RESTORED.mark()
      if(!trail.dispatch(binding,page,task,binding.name,at){launchQuery(binding.name)}){
        AgentTiming.APP_SEARCH_UNAVAILABLE.mark()
        return false
      }
    }
    AgentTiming.APP_SEARCH_SENT.mark()
    pageProgress.progressed(Decision("search"))
    verificationHint=""
    readSample=null
    searchEdit.clear()
    record(if(before!=null){
      if(english)"Trying a different query for the same target." else "换个关键词查找，仍按原目标核对。"
    }else if(english)"Sent an in-app search. Checking results." else "已发起应用内搜索，正在核对结果")
    progress(if(english)"Checking search results" else "正在核对搜索结果")
    schedule(450)
    return true
  }

  private fun searchInApp(page:ObservedPage,value:String){
    val service=ClickService.live.get()?:return stop("无障碍服务已断开")
    val display=screen
    val trail=pageProgress
    if(ended || finished || paused || userGesture || returning!=null || !valid())return
    if(!frameOwner() || !access.text(profile) || revoked() || service.onPrimaryDisplay(page.app) ||
       display<=0 || lookup!=null || messaging || protectedPage || !proof.awaitingPost(app) ||
       page.app!=packageId || app !in scope || entry?.packageName!=packageId ||
       !trail.canSearch(page,task,value))return pause("无法核实 X 搜索授权或页面状态")
    val route=trail.appSearch.take(page,task,value)?:return pause("搜索页面已变化，未打开链接")
    val source:Context=focusedPreview()?.activity?:service
    val sent=runCatching{
      val intent=route.resolve(packageManager,value)?:return@runCatching false
      val users=getSystemService(UserManager::class.java)
      if(!users.isSystemUser || !users.isUserForeground || !getSystemService(ActivityManager::class.java)
          .isActivityStartAllowedOnDisplay(source,display,intent) || !valid() ||
          lockState(display)!=DisplayTasks.OK || service.onPrimaryDisplay(page.app))return@runCatching false
      source.startActivity(intent,ActivityOptions.makeBasic().setLaunchDisplayId(display).toBundle())
      true
    }.getOrDefault(false)
    if(!sent){
      if(!trail.appSearchMiss())return retryLimit(page)
      events.retry("unsupported")
      record(if(english)"X could not open this search. Checking another route" else "X 未能打开搜索，正在换个入口")
      return schedule(140)
    }
    trail.appSearch.started()
    searchEdit.clear()
    trail.posts.clear()
    discardFrame()
    retries=0
    noElements=0
    actionFrame=SystemClock.elapsedRealtime()
    progress(if(english)"Checking the search in X" else "正在核对 X 内的搜索结果")
    schedule(220)
  }

  private fun returnToParent(seen:ObservedPage,bound:Boolean=false){
    val control=commands?:return stop("副屏服务已断开")
    val component=entry?:return stop("无法核实副屏应用")
    val display=screen
    val trail=pageProgress
    val service=ClickService.live.get()?:return stop("无障碍服务已断开")
    if(ended || finished || paused || userGesture || returning!=null || !valid())return
    val target=activeTarget
    if(lookup!=null || messaging || display<=0 || component.packageName!=seen.app || packageId!=seen.app ||
       !access.text(profile) || revoked() || handoff || uncertainAction || protectedPage ||
       !PhoneHost.get(this).ownsLookup(report))return pause("无法核实之前的搜索页面")
    val granted=if(bound)target!=null && proof.playback?.attempted!=true && trail.lookup.consumeReturn(seen,task)
      else proof.awaitingPost(app) && PublicQuery.supports(seen.app,task) && trail.posts.consume(seen)
    if(!granted)return pause("无法核实之前的搜索页面")
    val lease=BackLease(epoch,launchVersion,SystemClock.elapsedRealtime()+3200)
    returning=lease
    progress(if(english)"Returning to the search results" else "正在返回搜索结果")
    discardFrame()
    val timeout=Runnable{
      if(returning===lease && epoch==lease.generation && !ended && !paused)
        stop(if(english)"Could not verify the return. No key was repeated." else "未能确认返回结果，未重复按键。")
    }
    main.postDelayed(timeout,3250)
    observationWorker.execute{
      val code=runCatching{
        val now=service.observe(display,seen.app)
        val safe=now!=null && now.unchangedExceptIds(seen) && if(bound)
          target===activeTarget && !now.hasEditor && !now.idleReply && PostNavigation.readable(now) &&
            service.uncoveredWindow(display,now) && !revoked() && access.text(profile) &&
            PhoneHost.get(this).ownsLookup(report) else PostNavigation.safe(now)
        if(!safe || ClickService.live.get()!==service || !backActive(lease))DisplayTasks.STALE
        else DisplayTasks.request(control,ticket,DisplayTasks.BACK,component)
      }.getOrDefault(DisplayTasks.TRANSPORT)
      main.post{
        main.removeCallbacks(timeout)
        if(returning!==lease)return@post
        returning=null
        if(ended || finished || paused || epoch!=lease.generation || launchVersion!=lease.version ||
            screen!=display || control!==commands || pageProgress!==trail)return@post
        if(!valid())return@post stop("副屏已失效")
        if(code==DisplayTasks.LOCKED || code==DisplayTasks.INACTIVE_USER)return@post cancelTask("设备状态已改变")
        if(code==DisplayTasks.OK || code==DisplayTasks.CONFIRMED){
          events.add("back","sent",app.title)
          previous=seen
          awaiting=Decision("back",reason=if(bound)"lookup" else "")
          arrival.clear()
          retries=0
        }else {
          if(!trail.returnMiss())return@post retryLimit()
          events.retry("no_change")
        }
        schedule(260)
      }
    }
  }

  internal fun allowsScroll(display:Int,page:ObservedPage)=display>0 && screen==display && live===this &&
    !ended && !finished && !paused && !handoff && !userGesture && !protectedPage && !messaging &&
    !revoked() && valid() && access.text(profile) && access.automatic() && app.packageId==page.app &&
    app in scope && proof.inspecting(app)

  internal fun playbackAllowed(display:Int,media:MediaPlayback)=screen==display && display>0 &&
    proof.playback===media && subject===media.subject &&
    !finished && !paused && !handoff && !userGesture && !protectedPage && !revoked() &&
    valid() && access.text(profile) && PhoneHost.get(this).ownsLookup(report) &&
    PhoneHost.get(this).executionConfiguration(profile)?.optString("id")==profile

  private fun playing(media:MediaPlayback){
    if(!playbackAllowed(screen,media) || proof.remaining.isNotEmpty())return stop(media.missing(english))
    if(media.attempted)events.observed("tap",app.title,true)
    events.add("verify",target=app.title)
    awaiting=null
    previous=null
    memory.clear()
    handoff=true
    val message=media.result(english)
    pause(message)
    reportToChat(message,playing=true)
  }

  private fun applyDecision(seen:ObservedPage,d:Decision,tipId:Int?=null){
    val node=seen.nodes.find{it.id==d.id}?:return pause("目标控件不存在")
    if(!valid()||paused||finished||ended)return
    val media=proof.playback
    val play=media?.takeIf{it.allows(seen,d)}
    if(media!=null && (!playbackAllowed(screen,media) || media.attempted ||
          d.type=="tap" && play==null &&
            !VisibleNavigation.allowed(seen,d,task,searchEdit.pendingSearch()?:searchEdit.retained(seen,task))))
      return stop(media.missing(english))
    if(d.type=="tap" && node.label.isBlank() && node.key.isBlank() && d.reason!="vision" && vision)
      return askModel(seen,true)
    if(d.type !in setOf("tap","type","scroll") ||
      node.horizontalScroll && (d.type!="scroll" || !hasModel || lookup!=null || messaging || tipId!=null ||
        protectedPage || !proof.stableReadScope(app,seen,seen) || !VisibleNavigation.allowed(seen,d,task)) ||
      d.type=="type" && (node.kind!="search" || !PublicQuery.allowed(seen.app,task,d)) ||
      d.type=="tap" && (node.label.isBlank()&&node.key.isBlank() && !(vision&&AutoStep.namedByVision(node,d,task)) ||
        !node.navigationSafe(seen.app)))
      return pause("操作超出目标或需要核对，已暂停")
    val math = calculator
    if (math != null && tipId == null && d.reason in setOf("digit","equals") && math.goal.next(seen) == d)
      return dispatchKey(math, seen, d, node)
    val scroll=if(d.type=="scroll" && hasModel && lookup==null && !messaging && tipId==null &&
      !protectedPage && proof.inspecting(app))VisibleNavigation.readScroll(seen,d) else null
    val route=VisibleNavigation.routeState(seen,d,task,searchEdit.retained(seen,task),scroll)
    if(!watch.permits(route,d,scroll,seen)){
      if(scroll!=null && pageProgress.stalledScroll(scroll)){
        events.retry("no_change")
        record(if(english)"Checking the available results and other routes" else "重复翻页没有新内容，正在核对已有结果和其他入口")
        return schedule(120)
      }
      if(lookup==null && !messaging && proof.awaitingPost(app) && pageProgress.stalledEntry(seen,d,task)){
        events.retry("no_change")
        record(if(english)"Checking another search route" else "搜索入口未显示输入框，正在换个方式查找")
        return schedule(120)
      }
      return pause("检测到重复尝试，已暂停")
    }
    val service=ClickService.live.get()?:return stop("无障碍服务断开")
    val eligible=hasModel && lookup==null && !messaging && tipId==null
    val search=searchEdit.takeIf{eligible && (node.kind=="search" || VisibleNavigation.submitButton(seen,d) ||
      it.readOnlyEcho && !node.horizontalScroll)}
    val operation=when {
      node.kind=="left"->AgentTiming.HORIZONTAL_LEFT
      node.kind=="right"->AgentTiming.HORIZONTAL_RIGHT
      d.type=="scroll"->AgentTiming.SCROLL
      d.type=="type"->AgentTiming.INPUT
      else->AgentTiming.TAP
    }
    if(eligible){
      hint=when{
        d.type=="type"->PreviewHint.ENTERING
        node.kind=="search" || VisibleNavigation.submitButton(seen,d)->PreviewHint.RESULTS
        VisibleNavigation.searchEntry(seen.app,node)->PreviewHint.SEARCH_OPENING
        else->PreviewHint.CHECKING
      }
      previewFocus(Rect.unflattenFromString(node.bounds))
    }
    val dispatch=operation.measure{service.applyDecision(screen,seen,d,tipId,search,task,play)}
    if(play!=null && dispatch.attempted)AgentTiming.MEDIA_DISPATCH.mark()
    if(eligible && dispatch!=PageDispatch.ISSUED)hint=PreviewHint.UNCONFIRMED
    events.dispatched(d,app.title,dispatch)
    previewGesture(node,dispatch.showGesture)
    val horizontal=node.horizontalScroll && d.type=="scroll"
    if(dispatch==PageDispatch.STALE && eligible && calculator==null && destinationStage==null &&
       valid() && access.text(profile) && (if(horizontal)!revoked() else ++retries<=3)){
      if(!pageProgress.retryDispatch(d,seen.takeIf{horizontal || scroll!=null && proof.stableReadScope(app,it,it)})){
        if(horizontal)AgentTiming.HORIZONTAL_LIMIT.mark()
        return retryLimit()
      }
      if(horizontal)AgentTiming.HORIZONTAL_REPLAN.mark()
      events.retry("stale_content")
      progress(if(english)"Page changed. Checking again" else "页面已更新，正在重新核对")
      return schedule(170)
    }
    if(!dispatch.attempted){
      if(horizontal)AgentTiming.HORIZONTAL_STOP.mark()
      searchEdit.clear()
      if(calculator!=null)return pause("计算器已变化，已停止输入。")
      if(dispatch==PageDispatch.STALE && !eligible && ++retries<=2){
        if(!pageProgress.retry())return retryLimit()
        events.retry("stale_content")
        return schedule()
      }
      return pause("未能安全执行这一步，已暂停。")
    }
    watch.accept(route,d,scroll,seen)
    if(!eligible)searchEdit.clear()
    else if(node.kind!="search" && !VisibleNavigation.submitButton(seen,d)){
      if(proof.awaitingPost(app))searchEdit.leavingResults(seen,d,task)
      else {
        searchEdit.navigating(seen,d,task)
        if(proof.inspecting(app) && d.type=="tap")searchEdit.openedSearch(seen,d,task,dispatch)
      }
    }
    if(dispatch==PageDispatch.UNKNOWN && (calculator!=null || destinationStage!=null))
      return pause("操作结果尚未确认，未重复操作。")
    didAct(seen,d,node,dispatch)
  }

  private fun dispatchKey(input: CalculatorProgress, seen: ObservedPage, key: Decision, node: Control) {
    val service = ClickService.live.get() ?: return stop("无障碍服务断开")
    val display = screen
    val version = launchVersion
    val generation = epoch
    observationWorker.execute {
      if (ended || epoch != generation) return@execute
      val action = runCatching { service.prepareKey(display, seen, key, input) }.getOrNull()
      main.post {
        if (ended || finished || paused || epoch != generation || version != launchVersion ||
            screen != display || calculator !== input || packageId != seen.app ||
            userGesture || planner != null || routePending) return@post
        if (ClickService.live.get() !== service || !valid()) return@post stop("副屏已失效")
        // Unstable launch or moving keypad. Re-read only before dispatch. Once
        // a key has been sent, CalculatorProgress only accepts its exact echo.
        val sent = try { action?.invoke() } catch (_: Exception) { false }
        previewGesture(node,sent==true)
        when (sent) {
          null -> {
            val wait = CalculatorProgress.acknowledgement(++unreadyKey)
            if (wait == null) pause("计算器页面尚未稳定，请检查副屏") else schedule(wait)
          }
          false -> pause("按键结果不确定，已停止输入。")
          true -> {
            unreadyKey = 0
            didAct(seen, key, node)
          }
        }
      }
    }
  }

  private fun previewFocus(bounds:Rect?){
    surfaces().forEach{it.agentFocus(bounds)}
    thumbnails().forEach{it.agentFocus(bounds)}
  }

  private fun previewGesture(node:Control,accepted:Boolean){
    val bounds=if(accepted && frameVerified && displayPhase==DisplayPhase.LIVE)
      android.graphics.Rect.unflattenFromString(node.bounds) else null
    surfaces().forEach{it.agentGesture(bounds,node.kind)}
    thumbnails().forEach{it.agentGesture(bounds,node.kind)}
  }

  private fun didAct(seen: ObservedPage, d: Decision, node: Control?, dispatch:PageDispatch=PageDispatch.ISSUED) {
    val post=lookup==null && !messaging && proof.awaitingPost(app)
    // A pre-action frame cannot authorize a subsequent visual gesture.
    if(hasModel && lookup==null && !messaging && proof.inspecting(app))actionFrame=frameTime
    uncertainAction=dispatch==PageDispatch.UNKNOWN
    if(post && d.type!="type"){
      if(uncertainAction)pageProgress.searches.unconfirmed(seen,d,task)
      else pageProgress.searches.sent(seen,d,task)?.let{events.postSubmitted(app.title,it)}
    }
    calculator?.pressed(seen,d)
    arrival.clear()
    previous=seen
    awaiting=d
    retries=0
    if(calculator==null)progress("正在核对第 "+(performed+1)+" 步")
    else if(d.reason=="equals")progress(if(english)"Verifying result" else "正在核对计算结果")
    schedule(when {
      calculator!=null->checkNotNull(CalculatorProgress.acknowledgement(0))
      d.type=="scroll" && node?.listSwipe==true->ListSwipe.settle
      d.smallScroll && node?.shortSwipe==true->StripSwipe.settleFor(d.amount)
      post && d.type=="type"->165L
      post->290L
      !uncertainAction && hasModel && lookup==null && !messaging && !protectedPage &&
        d.type in setOf("tap","scroll") && proof.stableReadScope(app,seen,seen)->NativeRead.firstCheck(d.type)
      else->630L
    })
  }
  private fun notification():Notification {
    val flags=PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val go=PendingIntent.getActivity(this,ticket.hashCode(),Intent(this,BackgroundActivity::class.java)
      .putExtra("previewKey",report?.id?:ticket).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),flags)
    fun command(name:String,title:String):Notification.Action{
      val intent=Intent(this,BackgroundService::class.java).setAction(name).putExtra("task",ticket)
      val target=PendingIntent.getService(this,ticket.hashCode(),intent,flags)
      return Notification.Action.Builder(null,title,target).build()
    }
    val status=TaskNotice.phone(last,performed,paused,needsAccess,screen>0,reads,images)
    val count=if(goalCount>0 && !needsAccess)"待办已核对 "+verifiedCount+"/"+goalCount+"  ·  " else ""
    val builder=Notification.Builder(this,CHANNEL)
      .setContentTitle("Kivio 副屏 · "+when{
        finished->"任务已结束"
        else->status.label
      })
      .setContentText(count+status.detail).setContentIntent(go)
    if(!needsAccess && goalCount>0)builder.setProgress(goalCount,verifiedCount,false)
    LiveStatus.apply(this,builder,if(finished)null else LiveStatus.task(needsAccess,paused,performed))
    if(screen>0 && !finished && !needsAccess && !handoff && !choosingContact){
      builder.addAction(if(paused)command("resume","继续") else command("pause","暂停"))
    }
    return builder.addAction(command("stop",if(finished || handoff)"关闭" else "停止")).build()
  }
  private fun progress(message:String){
    if(ended)return
    last=message
    PhoneActions.taskPhase=when{
      finished -> "finished"
      needsAccess -> "permission"
      paused -> "paused"
      else -> "running"
    }
    PhoneActions.background=when{
      finished -> if(sources.verified)"任务已完成" else message
      needsAccess -> permissionNote
      paused -> message
      message.contains(submitted) -> message
      else -> submitted+" · "+message
    }
    if(goalCount>1 && !finished && !needsAccess && !paused)
      PhoneActions.background="已核对 "+verifiedCount+"/"+goalCount+" · "+PhoneActions.background
    publishStage()
    notifyStatus()
  }

  // Update only the small progress model. Surface frames never enter the
  // bridge, chat history, notifications or the lock screen.
  private fun publishStage(){
    if(ended || live!==this)return
    if(traceQueued){
      main.removeCallbacks(flushTrace)
      traceQueued=false
    }
    val phase=displayPhase
    publishedPhase=phase
    val current=if(started && !finished)app else null
    PhoneActions.stage=org.json.JSONObject()
      .put("display",phase.wire).put("backend",mode).put("moving",moving)
      .put("key",PhoneActions.taskKey).put("revision",++revision)
      .put("ready",screen>0).put("step",performed).put("detail",last)
      .put("reads",reads).put("images",images).put("app",if(::app.isInitialized)app.title else "")
      .put("previewCaption",previewHint?.name)
      .put("protectedPage",protectedPage).put("handoff",handoff).put("choosingContact",choosingContact).put("messaging",messaging)
      .put("goals",sources.steps(proof.checklist(current),english))
      .put("activity",if(protectedPage || needsAccess || finished) org.json.JSONArray() else events.live())
      .put("steps",if (protectedPage || needsAccess) org.json.JSONArray()
        else sources.steps(proof.displaySteps(current, calculator, english, frameVerified),english))
    surfaces().forEach{it.progressChanged(this)}
    thumbnails().forEach{it.status()}
  }
  fun closeByUser(){
    if(ended)return
    if(handoff && !finished && !moved && !moving && frameVerified && valid())
      complete(if(english)"Opened $submitted · Display closed" else "已在副屏打开 $submitted，现已关闭")
    else cancelTask(if(finished)"已结束副屏" else "已手动停止")
  }
  fun stop(message:String)=endDisplay(message,cancel=false)
  private fun cancelTask(message:String)=endDisplay(message,cancel=true)
  private fun endDisplay(message:String,cancel:Boolean){
    synchronized(this){
      if(ended)return
      ended=true
      acceptingHost=false
      owners.stop(instance)
    }
    controls.get()?.clearStrip(screen)
    searchEdit.clear()
    if(research.parallel && !finished)invalidate()
    if(!finished || research.parallel)discardFrame()
    val reason=messageOutcome(message)
    ReviewHub.dismiss(ticket)
    last=reason
    if(!finished && !playerReported){
      reportToChat(reason,cancel)
      if(!research.parallel)PhoneActions.lastTask=sources.report(reason,english)
    }
    // Even an early cancellation must satisfy startForegroundService()
    // before either the host receipt or the timeout can stop the service.
    if(!foregroundPromoted)runCatching{promoteForeground()}
    if(foregroundPromoted)runCatching{stopForeground(STOP_FOREGROUND_REMOVE)}
    // Stop dispatch immediately. Let the host observe one missed heartbeat
    // and return its release receipt before tearing down the bound service.
    if(instance!=null && instance?.released==null){
      main.postDelayed({if(ended && live===this)stopSelf()},1600)
    }else stopSelf()
  }
  override fun onDestroy(){
    synchronized(this){
      ended=true
      acceptingHost=false
      owners.stop(instance)
    }
    readSample=null
    val parallel=research.parallel
    if(owner<0)rootWorker?.destroy()
    commands=null
    observationWorker.shutdownNow()
    ReviewHub.dismiss(ticket)
    if(report!=null)reportToChat(messageOutcome("后台任务被系统中断。"))
    transfer=null
    contactImage=null
    survey=null
    binding=null
    lookup=null
    proof.clear()
    memory.clear()
    otherSources=""
    research=DeviceResearch(TaskSources.NONE)
    assembled=null
    main.removeCallbacksAndMessages(null)
    if(live===this)live=null
    if(live==null){
      val released=PhoneActions.taskKey
      PhoneActions.stage=null;PhoneActions.background=null;PhoneActions.taskPhase=null;PhoneActions.taskKey=null
      if (released != null) PhoneActions.displayEnded?.invoke(released,moved)
    }
    shizuku?.let{runCatching{Shizuku.unbindUserService(it,client,true)}}
    val detached=runCatching{sink?.setOnImageAvailableListener(null,null)}.isSuccess
    invalidate()
    val imageClosed=runCatching{pendingImage?.close()}.isSuccess
    pendingImage=null
    val sinkClosed=runCatching{sink?.close()}.isSuccess
    val framesClosed=runCatching{frames?.clear()}.isSuccess
    val released=detached && imageClosed && sinkClosed && framesClosed
    owners.closed(instance,released)
    val pending=!released || instance!=null && instance?.released!=true
    if(pending && live==null)PhoneActions.lastTask=if(english)"Automation stopped. Display release not confirmed."
      else "自动操作已停止，副屏资源尚未确认释放。"
    AgentTiming.finish(events.timing,if(pending)RunSample.End.PENDING else RunSample.End.RELEASED)
    frames=null
    lastFrame=null
    access.clear()
    thumbnails().forEach{it.close(true)}
    minis.clear()
    surfaces().forEach{it.collapse()}
    previews.clear()
    super.onDestroy()
    if((finished || parallel || playerReported) && live==null)PhoneHost.get(applicationContext).displayReleased()
  }
}
