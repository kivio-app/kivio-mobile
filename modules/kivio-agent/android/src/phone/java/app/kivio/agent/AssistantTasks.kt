package app.kivio.agent

import android.content.Context
import android.os.Build

/** The system assistant submits the same task as the chat. No activity launch or implicit grant. */
internal object AssistantTasks {
  fun mini(root:android.widget.FrameLayout,key:String,chat:String,expand:()->Unit):MiniDisplay?{
    val task=BackgroundService.live?:return null
    if(!task.mayPresent(key,chat))return null
    return MiniStage(root,task,key,expand)
  }
  fun preview(panel:AssistantPanel,key:String,closed:()->Unit):WakePreview?{
    val task=BackgroundService.live?:return null
    val view=AssistantPreview(panel,task,key,closed)
    return try {
      if(view.open())view else null
    }catch(_:RuntimeException){
      view.release()
      null
    }
  }

  fun setup(c:Context):TaskSetup {
    val root=ConnectionPermission.rootKnown(c)
    val system=SystemDisplay.ready
    val controls=ClickService.live.get()!=null
    return TaskSetup(Build.VERSION.SDK_INT>=34,root,!root && !system && ConnectionPermission.rootPresent(),
      if(root || system)"unused" else ConnectionPermission.state(c),controls,
      PhoneActions.taskNotifications(c) && (Build.VERSION.SDK_INT<33 || c.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)==0),
      controlsEnabled=!controls && PhoneActions.controlsEnabled(c),systemDisplay=system)
  }

  fun canSearchInBackground(c:Context,surface:String,preference:String)=
    DeviceRoute.entry(surface,preference,setup(c).step)==DeviceRoute.Entry.BACKGROUND
  fun messageRoute(c:Context,draft:MessageRequest,preference:String):MessageRoute {
    val current=setup(c)
    val entry=DeviceRoute.entry(draft.surface,preference,current.step)
    return if(entry==DeviceRoute.Entry.BACKGROUND)MessageRoute()
      else MessageRoute(current.visibleStep.name,entry==DeviceRoute.Entry.OFFER)
  }
  fun unresolved(c:Context,q:String,plan:GoalPlan,english:Boolean)=TaskRouter.unresolved(
    plan.device,c.launchers().filter{ClickService.permitted(it.packageId)},q,english,NameSounds::romanize)
  fun direct(c:Context,q:String,plan:GoalPlan,profile:String):org.json.JSONObject? {
    if(c.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked)error("locked")
    val apps=c.launchers().filter{ClickService.permitted(it.packageId)}
    val current=setup(c)
    // If the user only asked to open a page, the OS can often do that
    // without an accessibility grant. A hand-off has no learning receipt.
    val step=plan.steps.singleOrNull()
    if(current.visibleStep!=SetupStep.READY && step?.target=="clock"){
      val app=TaskRouter.bind("clock",apps,q)
      val entry=DeviceRoute.entry(step.surface,PhoneHost.get(c).taskSurface(),current.step)
      val offer=app?.let{ClockPage.offer(step,it,entry)}
      if(app!=null && offer!=null && ClockPage.show(c,app.packageId,step.value)!=null){
        val english=PhoneHost.get(c).englishUi
        val label=if(step.value=="timers")if(english)"Show timers" else "打开计时器页面"
          else if(english)"Show alarms" else "打开闹钟列表"
        val button=if(!offer.manual)label else if(english)"$label on main screen" else "在主屏$label"
        return org.json.JSONObject().put("direct",true).put("calls",org.json.JSONArray())
          .put("text",if(english)"$label · Display only" else "$label · 仅展示，不更改设置")
          .put("action",org.json.JSONObject().put("kind","visibleApp").put("value",offer.token)
            .put("manual",offer.manual).put("label",button))
      }
    }
    val reader=if(plan.device.any{it.tool=="phone" && it.value=="inspect"})
      PhoneHost.get(c).executionConfiguration(profile)?.let{
        ScreenSharing(it.optString("model").take(88),TaskAccess(c).visible(profile))
      } else null
    return DeviceRoute.direct(q,plan,apps,current.step,current.visibleStep,reader,PhoneHost.get(c).taskSurface(),
      c.englishUi(),ClickService.live.get()?.coveredApp())
  }
  // Capture before BackgroundActivity replaces the voice sheet. The hint never travels in the Intent.
  fun prepareVisible(ticket:SetupTicket){
    ClickService.live.get()?.prepareVisible(ticket)
  }
  fun visible(c:Context,id:String):android.content.Intent {
    check(!c.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked)
    ClockPage.parse(id)?.let{(app,page)->
      require(ClickService.permitted(app)&&c.launchers().any{it.packageId==app})
      return ClockPage.show(c,app,page)?:error("NO_APP")
    }
    require(ClickService.permitted(id)&&c.launchers().any{it.packageId==id})
    val entry=DisplayLaunch.entry(c.packageManager,c.packageName,id)?:error("NO_APP")
    return android.content.Intent.makeMainActivity(entry)
  }
  fun messengers(c:Context,explicit:String="")=CommunicationApps.available(c,explicit)
  fun canCheckApps()=true
  fun availableCandidates(c:Context,names:List<String>):List<String> =
    TaskRouter.availableCandidates(names,c.launchers().filter{ClickService.permitted(it.packageId)})
  fun options(c:Context,names:List<String>)=TaskRouter.options(names,c.launchers().filter{ClickService.permitted(it.packageId)})
  fun appMatches(c:Context,names:List<String>):Map<String,List<String>> =
    LauncherNames.matches(c,names).mapValues{(_,apps)->apps.map{it.title}}
  fun confirmedApp(c:Context,name:String):String?=LauncherNames.confirmed(c,name)
  fun mentionsCapability(text:String,target:String)=TaskRouter.mentionsCapability(text,target)
  fun readCapability(c:Context,name:String,id:String):String?=LauncherNames.confirmed(c,name,id)
  fun readApps(c:Context,prompt:String=""):List<Pair<String,String>>{
    val apps=c.launchers().filter{ClickService.permitted(it.packageId)}
    // Only a local label (including a qualified alias) or a permitted
    // default player can bind a contextual app tool. Avoid resolving the
    // entire launcher catalogue for ordinary follow-up messages.
    val namedOnly=prompt.isNotBlank() && AppNames.compounds(prompt,apps).isEmpty()
    val player=if(namedOnly)TaskRouter.bind("music",apps,prompt)?.packageId else null
    val counts=apps.groupingBy{it.title.lowercase()}.eachCount()
    val eligible=apps.filter{app->
      val name=app.title
      (!namedOnly || player==app.packageId || prompt.contains(name,true)) &&
      counts[name.lowercase()]==1 && name.length<=48 && MessageChannel.validLabel(name) &&
        MessageChannel.from(name)==null && MessageChannel.aliases.none{it.packageId==app.packageId} &&
        !TaskRouter.knownHandler("mail",app) && NavigationGoal.safe(name) && ScreenPrivacy.scrub(name)==name &&
        !ScreenPrivacy.sensitiveCaption.containsMatchIn(name) && TaskRouter.bind(name,apps,name)==app
    }.map{it.packageId to it.title}
    return TaskRouter.readNames(prompt,apps,eligible)
  }
  fun readApp(c:Context,target:String,prompt:String)=TaskRouter.bind(target,
    c.launchers().filter{ClickService.permitted(it.packageId)},prompt)?.packageId
  fun permitsOpen(c:Context,packageId:String,edits:List<String>)=ReadScope.permitsOpen(
    c.launchers().filter{ClickService.permitted(it.packageId)},packageId,edits)
  fun appLabels(c:Context)=c.launchers().filter{ClickService.permitted(it.packageId)}.map{it.title}
  fun controlConnected()=ClickService.live.get()!=null
  fun canReadPosts(c:Context,target:String,prompt:String):Boolean =
    TaskRouter.canReadPosts(target,prompt,c.launchers().filter{ClickService.permitted(it.packageId)})
  private val vocabulary=PlanningCapabilities()
  fun capabilities(c:Context):org.json.JSONObject{
    val codes=vocabulary.read(android.os.SystemClock.elapsedRealtime(),c.resources.configuration.locales.toLanguageTags()){
      TaskRouter.capabilities(c.launchers().filter{ClickService.permitted(it.packageId)})
    }
    return org.json.JSONObject(codes.associateWith(TaskRouter::description))
  }
  fun startVisible(activity:android.app.Activity,q:String,plan:GoalPlan,ticket:SetupTicket,report:PhoneHost.TaskTurn):String {
    if(PhoneActions.background!=null || BackgroundService.live!=null)return "已有任务在运行"
    val mixed=plan.steps.any{it.tool=="search"}
    val sources=TaskSources.resolve(mixed,PhoneHost.get(activity).takeSources(report))
    if(sources.research?.cancelled==true)return "已停止"
    if(activity.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked){
      sources.research?.cancel()
      return "请在手机解锁后重试"
    }
    if(activity.isDestroyed || activity.isFinishing)return "当前无法开始前台操作。"
    val apps=activity.launchers().filter{ClickService.permitted(it.packageId)}
    val draft=MessageRequest.decode(plan)
    val goals=if(draft==null)OnScreenGoal.resolve(plan,apps,q,ticket.sharing.isNotEmpty()) else {
      if(!ticket.permitsLookup(draft) || draft.channel !in messengers(activity,draft.app))
        return "请重新核对${draft.app}请求。"
      val app=apps.firstOrNull{it.packageId==draft.packageId}?:return "未找到可打开的${draft.app}，请检查是否装在当前用户下。"
      listOf(OnScreenGoal(app,"open",app.title))
    }
    if(goals==null || goals.map{it.app.packageId}!=ticket.visibleApps)return "应用已变更，请重新发送。"
    if(draft==null && !ReadScope.accepts(goals.map{it.app}.distinct(),PhoneHost.get(activity).readUpdate(report,q),apps)){
      sources.research?.cancel()
      return activity.uiText("查阅范围已变更，已停止原任务。","App selection changed. Stopped.")
    }
    if(goals.any{it.inspect} && !TaskAccess(activity).valid(ticket)){
      sources.research?.cancel()
      return "模型读取权限已更改，请重新发送。"
    }
    val service=ClickService.live.get()?:return "请开启手机操控"
    return service.beginVisible(activity,goals,report,ticket,q,draft,sources)
  }
  fun start(c:Context,q:String,plan:GoalPlan,report:PhoneHost.TaskTurn,expected:String):String {
    if(PhoneActions.background!=null || BackgroundService.live!=null)return "已有任务在运行"
    if(c.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked)return "请先解锁手机"
    val calc=plan.device.singleOrNull()?.takeIf{it.tool=="calculate"}?.let{CalculatorGoal.formula(it.value)}
    val setup=setup(c)
    val missing=DeviceRoute.missing(setup.step,c.englishUi())
    if(missing.isNotEmpty())return if(calc!=null)calc.summary+"\n本机计算 · "+missing else missing
    val config=PhoneHost.get(c).executionConfiguration(expected)?:return "决策模型已变更，请重新提交"
    val profile=config.getString("id").takeIf{it!=OFFLINE||LocalAssets.model(c)}.orEmpty()
    if(profile!=expected || profile.isBlank())return "决策模型已变更，请重新提交"
    val apps=c.launchers().filter{ClickService.permitted(it.packageId)}
    if(calc!=null && calc.target(apps)==null)return calc.summary+"\n本机计算 · 未找到可用的计算器"
    for(step in plan.device){
      val name=if(step.tool=="calculate")"calculator" else step.target
      if(step.lookup?.grounded(q)==false)return "需要核对你说的名称，未开始查找"
      if(TaskRouter.bind(name,apps,q)==null)return "没有找到唯一可用的应用 · "+name
    }
    val resolvedGoals=TaskRouter.resolve(plan.device,apps,q)
    if(resolvedGoals.isEmpty())return "指定的应用已不可用"
    val update=PhoneHost.get(c).readUpdate(report,q)
    if(!ReadScope.accepts(resolvedGoals.map{it.app}.distinct(),update,apps))
      return c.uiText("查阅范围已变更，已停止原任务。","App selection changed. Stopped.")
    val nm=c.getSystemService(android.app.NotificationManager::class.java)
    if(!nm.areNotificationsEnabled())return "请开启后台操作通知，便于随时停止"
    PhoneActions.lastTask=null
    PhoneActions.taskPhase="running"
    PhoneActions.background="正在准备后台任务"
    return runCatching{
      BackgroundService.request(c,null,q,setup.mode,profile,plan.encode(),report)
      ""
    }.getOrElse{
      PhoneActions.background=null
      PhoneActions.taskPhase=null
      "系统未允许启动后台任务，请检查后台运行权限"
    }
  }
  fun guide(key:String?,text:String)= !key.isNullOrBlank() && key==PhoneActions.taskKey &&
    BackgroundService.live?.guide(text)==true

  fun command(command:String,key:String?){
    val task=BackgroundService.live?:return
    if(key.isNullOrBlank()||key!=PhoneActions.taskKey)return
    when(command){
      "stop" -> task.closeByUser()
      "pause" -> if(!task.isPaused)task.toggle()
      "resume" -> if(task.isPaused && !task.needsAccess)task.toggle()
      "allow" -> if(task.needsAccess)task.authorize(false)
      "remember" -> if(task.needsAccess)task.authorize(true)
    }
  }
}
