package app.kivio.agent

import android.accessibilityservice.AccessibilityService
import app.kivio.agent.AndroidScroll.Swipe
import app.kivio.agent.AndroidScroll.passivePart
import app.kivio.agent.AndroidScroll.passiveStrip
import app.kivio.agent.AndroidScroll.scrollActions
import app.kivio.agent.AndroidScroll.scrollById
import app.kivio.agent.AndroidScroll.scrollOptions
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.os.*
import android.view.*
import android.view.accessibility.*
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import java.lang.ref.WeakReference
import app.kivio.agent.ContactResultRecovery.Step as ContactRead

// Keep the event window short, even if the subsequent model read is slow.
// The exact source and gesture token identify the only usable motion.
internal class PendingStrip<T:Any>(val display:Int,val app:String,val window:Int,val node:T,
                                 private val token:Any,private val direction:String,private val started:Long){
  @Volatile var motion:ScrollRegion.Motion?=null
    private set
  fun observe(screen:Int,owner:String?,id:Int,at:Long,x:Int,dx:Int,dy:Int,source:()->T?){
    if(screen!=display || id!=window || owner!=app || at-started !in 1L..2200L ||
       x<0 || dy !in -1..0 || (if(direction=="right")dx<6 else dx> -6) || source()!=node)return
    motion=ScrollRegion.Motion(token,direction,x)
  }
}

/** Foreground manual steps and the isolated agent have separate executors. */
class ClickService:AccessibilityService(){
  companion object {
    @Volatile var live=WeakReference<ClickService>(null)
    var lastResult="没有正在执行的步骤"
    private val restricted=Regex("支付|转账|付款|提交|下单|购买|删除|清空|卸载|发送|同意|授权|允许|确认|密码|验证码|登录|安装|分享|允许|pay|password|confirm|grant|allow|accept|send|purchase|delete|install|login|sign in|transfer|checkout",RegexOption.IGNORE_CASE)
    private val ineligiblePackage=Regex("permissioncontroller|packageinstaller|systemui|settings|keychain|authenticator|wallet|bank|payment|alipay|password",RegexOption.IGNORE_CASE)
    private val searchField=Regex("search|搜索|查找|query",RegexOption.IGNORE_CASE)
    private val credentialField=Regex("otp|pin|password|code|login|pass|密码|验证码|账号|手机号码",RegexOption.IGNORE_CASE)
    private val numberText=Regex("""[0-9.,\s=×*÷/+\-−]+""")
    private val whitespace=Regex("\\s+")
    private val sensitiveCaption=ScreenPrivacy.sensitiveCaption
    private val unsafeControl=Regex("switch|checkbox|toggle|radio|delete|remove|submit|send|share",RegexOption.IGNORE_CASE)
    fun permitted(pkg:String)=!ineligiblePackage.containsMatchIn(pkg)
    fun valid(s:String)=s.length in 1..48&&!restricted.containsMatchIn(s)
  }
  private val main=Handler(Looper.getMainLooper())
  private var notice:VisibleNotice?=null
  internal fun controlVisible(id:String,action:String){
    val current=notice?.takeIf{it.id==id}?:return
    when(action){
      "stop"->stop("已手动停止")
      "preview"->{
        if(live.get()!==this || locked() || BackgroundService.live!=null)return
        current.preview()
        if(current.previewing)visibleRun?.covered()
      }
      "pause","resume"->{
        val run=visibleRun?:return
        val paused=action=="pause"
        if(current.paused!=paused){
          run.hold()
          current.setHold(paused)
        }
      }
    }
  }
  private var epoch=0
  private fun locked()=getSystemService(KeyguardManager::class.java).isKeyguardLocked
  // A singleTask launcher can move the user's active task. A system
  // assistant may hide its window and querying all displays while one is
  // being added can block for seconds. Only compare the observed owner.
  internal fun onPrimaryDisplay(app:String)=KivioVoiceService.coveringPrimary && primaryOwner?.app==app
  internal fun coveredApp()=primaryOwner?.takeIf{KivioVoiceService.coveringPrimary && it.id>=0}?.app
  @Volatile private var offeredRead:MainReadWindow?=null
  internal fun prepareVisible(ticket:SetupTicket){
    offeredRead=MainReadWindow.bind(ticket,primaryOwner?.takeIf{KivioVoiceService.coveringPrimary})
  }
  /** Resolve ownership off the main looper, immediately before returning
   * a read-only app-search decision to the display owner. Never move an
   * active main-screen or split-screen instance into a secondary display. */
  internal fun exclusiveSearchWindow(display:Int,page:ObservedPage):Boolean{
    if(Build.VERSION.SDK_INT<30 || display<=0 || !PostNavigation.safe(page) || onPrimaryDisplay(page.app))return false
    val all=windowsOnAllDisplays
    val primary=all.get(Display.DEFAULT_DISPLAY)?:return false
    if(primary.any{it.type==AccessibilityWindowInfo.TYPE_APPLICATION &&
        (it.root?.packageName?.toString()?:return false)==page.app})return false
    val window=all.get(display)?.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return false
    return window.id==page.window && window.root?.packageName?.toString()==page.app
  }
  private fun windowRoot(display:Int,app:String):AccessibilityNodeInfo?{
    if(display==0)return rootInActiveWindow?.takeIf{it.packageName?.toString()==app}
    if(Build.VERSION.SDK_INT<30)return null
    val group=windowsOnAllDisplays.get(display)?:return null
    val top=group.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return null
    return top.root?.takeIf{it.packageName?.toString()==app}
  }
  override fun onServiceConnected(){ live=WeakReference(this) }
  // The assistant can cover the entire accessibility region even when the
  // app underneath is still visible. Keep one owner, never event text or a
  // history. Only consult this fallback while a system voice sheet is up.
  @Volatile private var primaryOwner:PrimaryWindow?=null
  override fun onAccessibilityEvent(e:AccessibilityEvent?){
    if(Build.VERSION.SDK_INT>=34 && e?.displayId==Display.DEFAULT_DISPLAY)visibleRun?.readWatch?.invalidate()
    if(Build.VERSION.SDK_INT>=34 && e?.eventType==AccessibilityEvent.TYPE_VIEW_SCROLLED){
      pendingStrip?.let{pending->runCatching{
        pending.observe(e.displayId,e.packageName?.toString(),e.windowId,e.eventTime,
          e.scrollX,e.scrollDeltaX,e.scrollDeltaY){e.source}
      }}
      return
    }
    if(Build.VERSION.SDK_INT<34 || e==null || e.eventType!=AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
        e.displayId!=Display.DEFAULT_DISPLAY)return
    val owner=e.packageName?.toString()?:return
    if(owner=="android" || owner=="com.android.systemui")return
    if(owner==packageName && KivioVoiceService.coveringPrimary)return
    primaryOwner=if(owner==packageName)null else PrimaryWindow(owner,e.windowId)
  }
  override fun onInterrupt(){finishVisible("系统已中止",cancel=!PhoneActions.controlsEnabled(this))}
  override fun onDestroy(){
    finishVisible("服务已关闭",announce=false,cancel=!PhoneActions.controlsEnabled(this))
    if(live.get()===this)live.clear()
    super.onDestroy()
  }
  fun stop(result:String,announce:Boolean=true,completed:Boolean=false)=
    finishVisible(result,announce,completed,cancel=true)
  private fun finishVisible(result:String,announce:Boolean=true,completed:Boolean=false,cancel:Boolean=false){
    val run=visibleRun
    visibleRun=null
    pendingStrip=null
    offeredRead=null
    val abort=run!=null && run.results.research.parallel && (cancel || !run.authorizedRead())
    val child=run?.results?.research?.detach(abort)
    run?.cancel()
    epoch++
    if(run!=null){
      val reason=if(completed)null else run.outcome(result)
      val english=englishUi()
      val results=run.results
      val text=if(child==null)results.report(reason,english) else results.deviceText(reason)
      val done=completed && !abort && (if(child==null)results.complete else results.deviceComplete)
      val steps=if(child==null)results.steps(english) else results.deviceSteps()
      runCatching{PhoneHost.get(this).finishTask(run.report,text,done,run.events.snapshot(),steps,
        help=if(abort)null else run.blockedStep,remainingGoal=run.remainingGoal(),source=run.ticket.profile,
        notifyResult=child!=null && announce,research=child,messageOutcome=run.messageStatus,readProof=run.events.reading,readCancelled=cancel)}
    }
    main.removeCallbacksAndMessages(null)
    val status=notice?:return
    notice=null
    val pending=PhoneHost.get(this).awaitingReadDelivery(run?.report)
    lastResult=if(pending)uiText("查阅结束，请回到对话。","Read finished. Return to the chat.")
      else if(child?.pending==true)if(englishUi())"Checking the web" else "仍在核对网页"
      else if(run?.messageStatus!=null)run.outcome(result) else result
    status.finish(announce && child==null && !pending,completed,completed && run?.results?.complete==false,run?.messageStatus)
  }
  private fun target(root:AccessibilityNodeInfo,app:String,name:String):AccessibilityNodeInfo?{
    val queue=java.util.ArrayDeque<AccessibilityNodeInfo>()
    queue.add(root)
    var examined=0
    var chosen:AccessibilityNodeInfo?=null
    while(queue.isNotEmpty() && examined++<1200){
      val node=queue.removeFirst()
      if(node.packageName?.toString()!=app||!node.isVisibleToUser)continue
      if(node.isPassword)return null
      if(!node.isEditable && (node.text?.toString()?.trim().equals(name,true)||node.contentDescription?.toString()?.trim().equals(name,true))){
        var parent:AccessibilityNodeInfo?=node
        var levels=0
        while(parent!=null&&!parent.isClickable&&levels++<3)parent=parent.parent
        if(parent!=null&&parent.isClickable&&parent.isEnabled&&parent.isVisibleToUser&&!parent.isEditable&&!parent.isPassword&&parent.packageName?.toString()==app){
          if(chosen!=null&&chosen!=parent)return null
          chosen=parent
        }
      }
      if(node.childCount>120)return null
      if(!node.isEditable)for(i in 0 until node.childCount)node.getChild(i)?.let{queue.add(it)}
    }
    return if(queue.isEmpty())chosen else null
  }
  // A background decision is valid only for the matching, currently visible
  // secondary window. No active-window or default-display fallback.
  private class Inspection(val page:ObservedPage,val targets:Map<Int,AccessibilityNodeInfo>,
                           val newEntry:AccessibilityNodeInfo?=null,
                           val scrolls:Map<AccessibilityNodeInfo,ScrollTarget> = emptyMap(),
                           val recoveredEditor:AccessibilityNodeInfo?=null)
  private val finishedMath=PreviousCalculation()
  internal fun rememberMath(display:Int,page:ObservedPage,goal:CalculatorGoal) {
    finishedMath.remember(display,page,goal,SystemClock.elapsedRealtime())
  }

  internal fun newBackgroundEntry(display:Int,page:ObservedPage):Boolean {
    if(display<=0 || display!=BackgroundService.live?.displayId)return false
    return runCatching{newEntry(display,page,inspect(display,page.app))}.getOrDefault(false)
  }

  /** Fossify appends new digits to a completed result. The only long press
   * available here starts a fresh expression after our own verified result.
   * The key is deliberately excluded from the general navigation controls. */
  private fun newEntry(display:Int,seen:ObservedPage,fresh:Inspection?):Boolean {
    val actual=fresh?.page?:return false
    val node=fresh.newEntry?:return false
    if(seen.blocked || actual.blocked || seen.window!=actual.window || seen.app!=actual.app ||
       actual.mathInput!=seen.mathInput || actual.mathResult!=seen.mathResult ||
       !node.refresh() || !node.isVisibleToUser || !node.isEnabled || !node.isLongClickable ||
       node.isPassword || node.isEditable || node.isCheckable || node.windowId!=seen.window ||
       node.packageName?.toString()!="org.fossify.math" || node.viewIdResourceName!="org.fossify.math:id/btn_clear" ||
       node.text?.toString()!="C" || Build.VERSION.SDK_INT>=34 && node.isAccessibilityDataSensitive ||
       node.actionList.none{it.id==AccessibilityNodeInfo.ACTION_LONG_CLICK} || locked())return false
    if(display==Display.DEFAULT_DISPLAY){
      if(visibleRun==null || BackgroundService.live!=null || rootInActiveWindow?.windowId!=actual.window)return false
    }else if(display!=BackgroundService.live?.displayId || visibleRun!=null)return false
    if(!finishedMath.consume(display,actual,SystemClock.elapsedRealtime()))return false
    return node.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)
  }
  private fun inspect(display:Int,app:String,gap:(DisplayArrival.Gap)->Unit={},
                      focus:SearchEdit.Focus<AccessibilityNodeInfo>?=null,expectedWindow:Int?=null):Inspection?{
    if(Build.VERSION.SDK_INT<34 || display<=0 || display!=BackgroundService.live?.displayId ||
      locked() || !permitted(app))return null
    // Interactive windows on secondary displays may not invalidate the framework
    // node cache on tab changes. Take a fresh tree for every decision and action.
    clearCache()
    val windows=windowsOnAllDisplays.get(display)?:run{gap(DisplayArrival.Gap.NO_GROUP);return null}
    gap(DisplayArrival.Gap.EMPTY)
    val window=windows.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return null
    gap(DisplayArrival.Gap.UNREADABLE)
    if(window.displayId!=display || expectedWindow!=null && window.id!=expectedWindow){
      gap(DisplayArrival.Gap.COVERED)
      return null
    }
    val spec=BackgroundService.live?.takeIf{it.displayId==display}?.spec?:return null
    return inspectTree(window,app,android.graphics.Rect(0,0,spec.width,spec.height),gap,focus,display)
  }

  /**
   * DeskClock's non-modal teaching tip can be the first accessibility window.
   * Its focused parent still shows the tab bar and dial. Only accept the
   * completely uncovered stopwatch tab and meter for this specific local goal.
   * Never dismiss the hint or export parent-window text/targets to the model.
   */
  private fun clockFace(display:Int,app:String,tipId:Int):Inspection? {
    if(Build.VERSION.SDK_INT<34 || display<=0 || display!=BackgroundService.live?.displayId ||
       locked() || visibleRun!=null || !PageFacts.isClock(app))return null
    clearCache()
    val all=windowsOnAllDisplays.get(display)?:return null
    if(all.size!=2 || all.any{it.displayId!=display || it.type!=AccessibilityWindowInfo.TYPE_APPLICATION})return null
    val (tip,dial)=all
    if(tip.id!=tipId || tip.isFocused || tip.isActive || tip.parent?.id!=dial.id ||
       !dial.isFocused || dial.isInPictureInPictureMode || tip.layer<=dial.layer)return null
    fun valid(node:AccessibilityNodeInfo,id:Int)=node.windowId==id && node.isVisibleToUser &&
      node.packageName?.toString()==app && !node.isPassword && !node.isEditable && !node.isAccessibilityDataSensitive
    val banner=tip.root?:return null
    if(!valid(banner,tip.id) || banner.isClickable || banner.isFocusable || banner.isScrollable)return null
    val root=dial.root?:return null
    if(!valid(root,dial.id))return null
    val area=android.graphics.Region().also(dial::getRegionInScreen)
    val cover=android.graphics.Rect().also(tip::getBoundsInScreen)
    val bounds=area.bounds
    if(cover.isEmpty || !bounds.contains(cover) ||
       cover.width().toLong()*cover.height()*5L > bounds.width().toLong()*bounds.height())return null
    area.op(cover,android.graphics.Region.Op.DIFFERENCE)
    fun visible(key:String):AccessibilityNodeInfo?{
      val node=root.findAccessibilityNodeInfosByViewId(app+":id/"+key).singleOrNull()?:return null
      val box=android.graphics.Rect().also(node::getBoundsInScreen)
      if(!valid(node,dial.id) || box.isEmpty ||
        android.graphics.Region(box).op(area,android.graphics.Region.Op.DIFFERENCE))return null
      return node
    }
    val tabId="tab_menu_stopwatch"
    val tab=visible(tabId)?:return null
    if(tab.isCheckable || !tab.isEnabled || (!tab.isSelected && !tab.isClickable))return null
    val meter=clockFacts(app)
    val labels=listOfNotNull(tab.contentDescription,tab.text).map{it.toString().trim()}.filter(String::isNotEmpty)
    if(meter.tabTitle(tabId,labels,tab.isSelected,false)!="秒表")return null
    val label=labels.first()
    val box=android.graphics.Rect().also(tab::getBoundsInScreen)
    val control=Control(1,label,tab.className.toString(),tabId,tab.isSelected,box.flattenToString(),"tap",
      clockTab=true,clockTitle="秒表")
    if(tab.isSelected){
      meter.see(tabId,emptyList(),true)
      if(visible("stopwatch_time_wrapper")!=null)meter.see("stopwatch_time_wrapper",emptyList())
      visible("stopwatch_time_text")?.text?.let{meter.see("stopwatch_time_text",listOf(it.toString().trim()))}
    }
    if(locked() || display!=BackgroundService.live?.displayId)return null
    val observed=ObservedPage(app,dial.id,listOf(control),emptyList(),indicators=meter.observed())
    return Inspection(observed,if(tab.isSelected)emptyMap() else mapOf(control.id to tab))
  }
  internal fun visibleClock(display:Int,top:ObservedPage):ObservedPage?=runCatching{
    if(top.blocked || top.nodes.isNotEmpty() || top.indicators.isNotEmpty())return null
    clockFace(display,top.app,top.window)?.page
  }.getOrNull()

  // A foreground action requires the active, focused application on the
  // default display. A virtual task can never request this observer.
  private fun focusedWindow(app:String,
      observe:((AccessibilityWindowInfo,AccessibilityNodeInfo,List<AccessibilityWindowInfo>)->Unit)?=null):AccessibilityWindowInfo?{
    if(locked() || !permitted(app) || BackgroundService.live!=null || visibleRun==null ||
       notice?.previewing==true)return null
    if(Build.VERSION.SDK_INT>=33)clearCache()
    val layers=windows
    val window=layers.singleOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION && it.isActive && it.isFocused}?:return null
    if(Build.VERSION.SDK_INT>=30 && window.displayId!=Display.DEFAULT_DISPLAY)return null
    val active=rootInActiveWindow?:return null
    if(active.windowId!=window.id || active.packageName?.toString()!=app)return null
    observe?.invoke(window,active,layers)
    return window
  }
  private fun visibleTree(app:String):Inspection? {
    val window=focusedWindow(app)?:return null
    return visibleTree(app,window)
  }
  private fun visibleTree(app:String,window:AccessibilityWindowInfo):Inspection? {
    val bounds=android.graphics.Rect()
    window.getBoundsInScreen(bounds)
    if(bounds.isEmpty)return null
    return AgentTiming.FOREGROUND_TREE.measure{inspectTree(window,app,bounds)}
  }

  private val scrollDirections=listOf("down","up","right","left")
  private val axisContainers=setOf("RecyclerView","ViewPager2","ViewPager","HorizontalScrollView")
  private class ScrollTarget(val label:String,val rows:Int?,val columns:Int?,val children:Int,
                             val available:Set<VisibleScroll>,val axes:ScrollGeometry.Axes){
    fun choose(direction:String,role:String,key:String,app:String)=
      VisibleScroll.choose(direction,role,key,available,app,label,axes.vertical,axes.horizontal,axes.rtl)
  }

  private fun caption(labels:List<String>)=labels.distinctBy{it.lowercase()}.take(4).joinToString(" · ").take(140)
  // Only the just-collected tree has a native target. A refreshed node
  // must still describe that container and support the same single action.
  private sealed interface ScrollEvent {
    class Native(val action:Int):ScrollEvent
    object Drag:ScrollEvent
  }
  private fun scrollEvent(fresh:Inspection,node:AccessibilityNodeInfo,expected:Control):ScrollEvent?{
    val target=fresh.scrolls[node]?:return null
    val area=fresh.page.viewport
    if(area.size!=4 || expected.kind !in scrollDirections)return null
    val bounds=android.graphics.Rect()
    node.getBoundsInScreen(bounds)
    if(!bounds.intersect(area[0],area[1],area[2],area[3]) || bounds.flattenToString()!=expected.bounds)return null
    val role=node.className?.toString()?.substringAfterLast('.').orEmpty()
    val key=node.viewIdResourceName.orEmpty().substringAfterLast('/').take(70)
    val labels=listOfNotNull(node.text,node.contentDescription).map{
      it.toString().trim().replace(whitespace," ").take(130)
    }.filter{it.isNotBlank()}.distinct()
    if(role!=expected.role || key!=expected.key || caption(labels)!=expected.label ||
       labels.joinToString(" · ")!=target.label)return null
    val info=node.collectionInfo
    if(info?.rowCount!=target.rows || info?.columnCount!=target.columns || node.childCount!=target.children ||
       scrollOptions(node)!=target.available)return null
    if(expected.listSwipe)return ScrollEvent.Drag.takeIf{
      target.available.isEmpty() && node.isScrollable && passivePart(node)
    }
    val action=target.choose(expected.kind,role,key,fresh.page.app)?:return null
    return scrollActions[action]?.let(ScrollEvent::Native)
  }

  // In AOSP View.onInitializeAccessibilityNodeInfoInternal the deprecated
  // parent rect contains getDrawingRect(), whereas both screen and window
  // rectangles are clipped. Never use it for hit testing or coordinates.
  @Suppress("DEPRECATION")
  private fun horizontalDrawing(node:AccessibilityNodeInfo,actions:Set<VisibleScroll>):ScrollRegion.Drawing?{
    if(node.className?.toString()!="android.widget.HorizontalScrollView" ||
        VisibleScroll.LEFT !in actions && VisibleScroll.RIGHT !in actions)return null
    val rect=android.graphics.Rect()
    node.getBoundsInParent(rect)
    if(rect.isEmpty)return null
    return ScrollRegion.Drawing(rect.left,rect.top,rect.width(),rect.height(),
      VisibleScroll.LEFT in actions,VisibleScroll.RIGHT in actions)
  }

  // Some apps clip every child to its parent. In this case only an event
  // from the exact dispatched node can supplement the next observation.
  @Volatile private var pendingStrip:PendingStrip<AccessibilityNodeInfo>?=null
  private val expireStrip=Runnable{
    if(pendingStrip?.motion==null)pendingStrip=null
  }
  internal fun clearStrip(display:Int){
    if(pendingStrip?.display!=display)return
    main.removeCallbacks(expireStrip)
    pendingStrip=null
  }

  private fun scrollGesture(display:Int,seen:ObservedPage,target:AccessibilityNodeInfo,
                            stroke:Swipe,geometryMiss:()->Unit):GestureDescription?{
    fun active():Boolean{
      if(locked() || !permitted(seen.app))return false
      if(display!=Display.DEFAULT_DISPLAY)return visibleRun==null &&
        BackgroundService.live?.allowsScroll(display,seen)==true
      val run=visibleRun?:return false
      return !run.status.paused && run.authorizedRead() && BackgroundService.live==null && notice?.previewing!=true
    }
    return AndroidScroll.gesture(this,display,seen,target,stroke,::active,geometryMiss)
  }

  private fun dispatchScroll(display:Int,seen:ObservedPage,fresh:ObservedPage,expected:Control,node:AccessibilityNodeInfo,
                             route:ScrollEvent,amount:ScrollAmount):PageDispatch{
    main.removeCallbacks(expireStrip)
    pendingStrip=null
    val small=amount!=ScrollAmount.PAGE
    val fine=amount==ScrollAmount.FINE
    fun unavailable():PageDispatch{
      if(expected.horizontalScroll)AgentTiming.HORIZONTAL_DISTANCE.mark()
      return PageDispatch.scrollUnavailable(seen,fresh,expected)
    }
    if(route==ScrollEvent.Drag){
      if(fine || !seen.sameReadSurface(fresh) || expected !in fresh.nodes ||
         VisibleNavigation.readScroll(seen,expected)!=VisibleNavigation.readScroll(fresh,expected))return unavailable()
      val path=ListSwipe.resolve(fresh,expected,small)
        ?:return unavailable()
      val stroke=Swipe(path.x,path.start,path.x,path.end,ListSwipe.duration)
      val gesture=scrollGesture(display,fresh,node,stroke){}?:return PageDispatch.BLOCKED
      return PageDispatch.request{dispatchGesture(gesture,null,main)}
    }
    val event=(route as ScrollEvent.Native).action
    if(node.actionList.none{it.id==event})return unavailable()
    if(fine && !StripSwipe.fine(seen,expected))return unavailable()
    val gesture=if(small && !expected.granular){
      val stroke=StripSwipe.resolve(seen,expected,fine)?:return unavailable()
      var changed=false
      scrollGesture(display,seen,node,Swipe(stroke.start,stroke.y,stroke.end,stroke.y,stroke.millis)){changed=true}?:return if(changed)
        PageDispatch.scrollUnavailable(seen,fresh,expected) else PageDispatch.BLOCKED
    }else null
    val args=if(small && gesture==null){
      if(!expected.granular || Build.VERSION.SDK_INT<35 || !node.isGranularScrollingSupported)
        return unavailable()
      Bundle().apply{putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_SCROLL_AMOUNT_FLOAT,if(fine)0.08f else 0.25f)}
    }else null
    if(expected.horizontalScroll){
      val strip=seen.nativeStrips.singleOrNull{it.key==expected.key && it.bounds==expected.bounds}
      // Content may already have moved during inference, even if Android
      // advertises exactly the same two directions as in the earlier tree.
      val planned=strip?.drawing
      if(planned?.reliable==true && horizontalDrawing(node,scrollOptions(node))!=planned){
        AgentTiming.HORIZONTAL_OFFSET.mark()
        return PageDispatch.scrollUnavailable(seen,fresh,expected)
      }
      if(display==Display.DEFAULT_DISPLAY){
        if(expected.kind=="right")AgentTiming.HORIZONTAL_RIGHT.mark() else AgentTiming.HORIZONTAL_LEFT.mark()
      }
      if(Build.VERSION.SDK_INT>=34 && expected.role=="HorizontalScrollView" && strip!=null){
        pendingStrip=PendingStrip(display,seen.app,seen.window,node,strip.token,expected.kind,SystemClock.uptimeMillis())
        main.postDelayed(expireStrip,2300)
      }
    }
    return PageDispatch.request{when{
      gesture!=null->{
        if(fine)AgentTiming.HORIZONTAL_FINE.mark() else AgentTiming.HORIZONTAL_SMALL.mark()
        dispatchGesture(gesture,null,main)
      }
      args!=null->{
        if(expected.horizontalScroll){
          if(fine)AgentTiming.HORIZONTAL_FINE.mark() else AgentTiming.HORIZONTAL_SMALL.mark()
        }
        node.performAction(event,args)
      }
      else->node.performAction(event)
    }}
  }

  private fun clockFacts(app:String)=PageFacts.Clock(app){
    runCatching{
      val res=packageManager.getResourcesForApplication(app)
      PageFacts.clockMenus.mapNotNull{(key,title)->
        val id=res.getIdentifier(key,"string",app)
        if(id==0)null else res.getString(id).trim().takeIf{it.length in 1..64}?.let{title to it}
      }.toMap()
    }.getOrDefault(emptyMap())
  }

  // The caller has checked the package and window. Outside public social
  // search also require an accepted search navigation or its exact edit.
  // Recover only a focused, writable control. A prior edit can restore its
  // original localized label, never a different control or different text.
  private fun focusedSearch(root:AccessibilityNodeInfo,node:AccessibilityNodeInfo,app:String,
                            focus:SearchEdit.Focus<AccessibilityNodeInfo>?,inCollection:Boolean,
                            container:String?,nativeSearch:Boolean):String? {
    if(!node.isEditable || !node.isEnabled || !node.isVisibleToUser ||
       root.windowId!=node.windowId || root.packageName?.toString()!=node.packageName?.toString() ||
       !node.hintText.isNullOrBlank() || !node.contentDescription.isNullOrBlank() ||
       !safeSearchEditor(node))return null
    val role=node.className?.toString()?.substringAfterLast('.').orEmpty()
    val key=node.viewIdResourceName.orEmpty().substringAfterLast('/').take(70)
    val prior=if(node.isShowingHintText)null
      else focus?.matchingLabel(node,app,node.windowId,role,key,node.text?.toString())
    val hint=if(node.isShowingHintText)node.text?.toString() else prior
    // A submitted query can lose focus as results arrive. This exact echo
    // has no writable or submit action, even if the IME is still attached.
    if(focus?.readOnly==true)return prior?.takeIf{!node.isMultiLine && !node.isContextClickable &&
      SearchOpening.recognized(role,key,node.inputType,inCollection,it,null,nativeSearch)}
    if(!node.isFocused)return null
    val writable=node.actionList.any{it.id==AccessibilityNodeInfo.ACTION_SET_TEXT}
    if(focus?.recovered==true){
      if(!writable || node.isMultiLine || node.isContextClickable ||
         prior==null && (!focus.accepts(node,app,node.windowId) ||
           !node.isShowingHintText && !node.text.isNullOrEmpty()) ||
         !SearchOpening.recognized(role,key,node.inputType,inCollection,hint,searchAction(node),nativeSearch))return null
    }else if(!VisibleNavigation.focusedSearch(role,key,node.isFocused,writable,inCollection,hint,
        searchAction(node),container))return null
    if(root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)!=node)return null
    return prior?:"Search"
  }

  private fun inspectTree(window:AccessibilityWindowInfo,app:String,viewport:android.graphics.Rect,
                          gap:(DisplayArrival.Gap)->Unit={},focus:SearchEdit.Focus<AccessibilityNodeInfo>?=null,
                          display:Int=0):Inspection?{
    // Fetch a small keypad as a single bounded batch, including descendants.
    // A fresh window and a fresh tree are still required for every press.
    val root = (if (Build.VERSION.SDK_INT >= 33 && app in CalculatorGoal.packages)
      window.getRoot(AccessibilityNodeInfo.FLAG_PREFETCH_DESCENDANTS_HYBRID or
        AccessibilityNodeInfo.FLAG_PREFETCH_UNINTERRUPTIBLE)
    else window.root) ?: return null
    if(root.windowId!=window.id)return null
    if(root.packageName?.toString()!=app){
      if(root.packageName!=null)gap(DisplayArrival.Gap.COVERED)
      return null
    }
    val controls=ControlTargets<AccessibilityNodeInfo>(app)
    val nodes=controls.nodes
    val targets=controls.targets
    val scrolls=java.util.IdentityHashMap<AccessibilityNodeInfo,ScrollTarget>()
    val strips=mutableListOf<ScrollRegion.Strip>()
    // Window locales include Android's per-app language. Indexed visible
    // columns can refine this fallback for a reversed layout.
    val locale=if(Build.VERSION.SDK_INT>=34)window.locales.takeUnless{it.isEmpty}?.get(0) else null
    val rtl=(if(locale!=null)android.text.TextUtils.getLayoutDirectionFromLocale(locale)
      else resources.configuration.layoutDirection)==View.LAYOUT_DIRECTION_RTL
    var entryKey:AccessibilityNodeInfo?=null
    var mathInput=""
    var mathResult=""
    val clock=clockFacts(app)
    val rows=PageFacts.Rows(app)
    val frame=PageFacts.Frame()
    val switches=SwitchReading.Scan()
    var clippedLabels=0
    val documents=app=="com.android.documentsui" || app=="com.google.android.documentsui"
    val isCalculator=app in CalculatorGoal.packages || app.contains("calculator",true)
    val texts=linkedSetOf<String>()
    val positions=mutableListOf<ScreenLine>()
    val excludedHits=mutableListOf<ScreenLine>()
    val reading=ReadingRows()
    val headings=linkedSetOf<String>()
    val detailLabels=linkedSetOf<String>()
    var fileMessage=""
    var otherEditor=false
    var hasDraft=false
    var lookupEcho:String?=null
    var editableCount=0
    val results=LookupProgress.Results()
    val path=IntArray(41)
    var recoveredEditor:AccessibilityNodeInfo?=null
    var idleReply=false
    var section=""
    var blocked=false
    var count=0
    val contactTree=if(documents || isCalculator)null else ContactTree()
    val conversations=if(app==MessageChannel.QQ.packageId)RecentConversation.Observation<AccessibilityNodeInfo>() else null
    val paging=if(app=="com.twitter.android")PostPagination() else null
    val area=listOf(viewport.left,viewport.top,viewport.right,viewport.bottom)
    val listSlop by lazy(LazyThreadSafetyMode.NONE){AndroidScroll.touchSlop(this,window.displayId)}
    fun walk(node:AccessibilityNodeInfo,depth:Int,selection:Boolean,interactive:Boolean,
             inList:Boolean=false,inRow:Boolean=false,entry:PageFacts.Rows.Item?=null,inRoots:Boolean=false,parent:Int=0,
             parentControl:AccessibilityNodeInfo?=null,inClockTabs:Boolean=false,lastItem:Boolean=false,
              searchContainer:String?=null,parentGeometry:ScrollGeometry?=null,nativeSearch:Boolean=false,
               parentDetail:PageFacts.Detail=PageFacts.Detail(),searchRoot:Int=0,insideScroll:Boolean=false):List<String>{
      if(blocked||depth>=path.size||++count>1500){blocked=true;return emptyList()}
      if(!node.isVisibleToUser || node.packageName?.toString()!=app || node.windowId!=window.id)return emptyList()
      val nodeId=count
      path[depth]=nodeId
      val role=node.className?.toString()?.substringAfterLast('.').orEmpty()
      val key=node.viewIdResourceName.orEmpty().substringAfterLast('/').take(70)
      val field=if(node.isEditable)listOfNotNull(key,node.hintText,node.contentDescription).joinToString(" ") else ""
      if(node.isPassword || Build.VERSION.SDK_INT>=34 && node.isAccessibilityDataSensitive ||
         node.isEditable && credentialField.containsMatchIn(field)){blocked=true;return emptyList()}
      val identified=node.isEditable && searchField.containsMatchIn(field) && !unsafeControl.containsMatchIn(field) &&
        (NavigationGoal.safe(field) || VisibleNavigation.profileSearch(app,"search",role,key,
          listOfNotNull(node.hintText?.toString(),node.contentDescription?.toString()),inList || inRow)) &&
        safeSearchEditor(node)
      val recovered=if(!identified && node.isEditable && node.isEnabled && (node.isFocused || focus?.readOnly==true) &&
        (focus?.recovered==true || TaskRouter.knownHandler("social",TargetApp(app,""))))
        focusedSearch(root,node,app,focus,inList || inRow,searchContainer,nativeSearch) else null
      val search=identified || recovered!=null
      if(recovered!=null)recoveredEditor=node
      if(node.isEditable)editableCount++
      // A system search may land on a non-focused editor containing the
      // exact query we supplied. It is evidence only, never a typing grant.
      val echo=if(display>0 && node.isEditable && !node.isFocused && node.isEnabled &&
        !node.isShowingHintText && !inList && !inRow && safeSearchEditor(node))
        BackgroundService.live?.lookupEcho(display,app,node.text?.toString().orEmpty()) else null
      if(echo!=null)lookupEcho=echo
      if(node.isEditable && !search && echo==null && node.isEnabled){
        otherEditor=true
        hasDraft=hasDraft || !node.isShowingHintText && !node.text.isNullOrEmpty()
        idleReply=PostNavigation.idleReply(role,key,node.isFocused,!hasDraft,
          listOfNotNull(node.hintText,node.contentDescription,if(node.isShowingHintText)node.text else null))
      }
      if(isCalculator){
        val n=node.text?.toString()?.trim().orEmpty()
        if(n.length<=64 && numberText.matches(n))when(key){
          "formula","input","formula_text","expression","txtCalc","formula_container"->mathInput=n
          "result","result_final","result_preview","result_text","display_result"->mathResult=n
        }
      }
      val own=if(node.isEditable)listOfNotNull(node.hintText,node.contentDescription)
        else listOfNotNull(node.text,node.contentDescription)
      val rawLabels=own.map{it.toString().trim().replace(whitespace," ")}.filter{it.isNotBlank()}.distinct()
      val labels=rawLabels.map{it.take(130)}.distinct()
      // Action captions stay short and are revalidated with the same limit.
      // A passive item body is an observation, not a control caption.
      val itemLabels=if(entry!=null && node.childCount==0 && !node.isEditable && !node.isClickable &&
          !node.isCheckable && (role=="TextView" || role=="View"))rawLabels.map{it.take(2049)} else labels
      if(!node.isEditable){
        if(key=="message" && role=="TextView" && documents)
          fileMessage=labels.firstOrNull().orEmpty()
        for(label in itemLabels){
          if(sensitiveCaption
              .containsMatchIn(label)){blocked=true;return emptyList()}
          if(texts.size<110)texts.add(label)
        }
      }
      val bounds=android.graphics.Rect()
      node.getBoundsInScreen(bounds)
      // AOSP Files exposes the content-type filters as checkable buttons.
      // Keep all other toggles and checkboxes outside background navigation.
      val filter=node.isCheckable && role=="Button" && documents &&
        labels.size==1 && listOf("图片","音频","视频","文档").any {group->
          NavigationGoal.names(group).any{it.equals(labels.first(),true)}
        }
      @Suppress("DEPRECATION")
      val selected=node.isSelected||selection||filter&&node.isChecked
      val firstSwitch=switches.size
      val firstPosition=positions.size
      val visibleBox=!bounds.isEmpty && viewport.contains(bounds)
      val priorClips=clippedLabels
      if(labels.isNotEmpty() && !visibleBox)clippedLabels++
      if(role in SwitchReading.roles){
        @Suppress("DEPRECATION")
        val checked=when{
          !visibleBox || node.isEditable || !node.isCheckable -> null
          Build.VERSION.SDK_INT<36 -> node.isChecked
          else -> when(node.checked){
            AccessibilityNodeInfo.CHECKED_STATE_TRUE -> true
            AccessibilityNodeInfo.CHECKED_STATE_FALSE -> false
            else -> null
          }
        }
        switches.add(parent,labels,checked,ScreenLine("",bounds.left,bounds.top,bounds.right,bounds.bottom),key)
      }
      val action=interactive||node.isClickable||node.isCheckable||node.isEditable
      val declared=Build.VERSION.SDK_INT>=28 && node.isHeading
      if(PageFacts.isHeading(action,declared,key,role,bounds.top,insideScroll || inList || inRow))
        headings.addAll(labels)
      if(!action && !inRow && labels.size==1 && (role=="TextView" || declared)){
        val group=LookupRun.section(labels.first())
        if(group.isNotEmpty())section=group
      }
      val nativeList=role=="RecyclerView" || role=="ListView" || role=="GridView"
      val scrollable=node.isScrollable || node.actionList.any{it.id in scrollById}
      val available=if(scrollable && node.isEnabled)scrollOptions(node) else emptySet()
      val info=node.collectionInfo
      val collection=(scrollable || nativeList) && info!=null
      val dragCandidate=node.isScrollable && available.isEmpty() && passivePart(node)
      val geometry=if(dragCandidate || available.isNotEmpty() &&
          available.all{it==VisibleScroll.FORWARD || it==VisibleScroll.BACKWARD} &&
          (role in axisContainers || collection && (role=="View" || role=="ViewGroup")))
        ScrollGeometry(bounds.left,bounds.top,bounds.right,bounds.bottom) else null
      val list=collection || inList || nativeList
      val row=inRow || rows.item(key,role,inList,node.collectionItemInfo!=null)
      // Keep only structural evidence. The query stays out of the
      // observation and this field remains protected as an unknown editor.
      val containerId=if(searchRoot==0 && display>0 && !list && !row && !node.isEditable &&
        node.childCount>0 && (role=="SearchView" || searchField.containsMatchIn(key)))nodeId else searchRoot
      val searchList=display>0 && nativeList && node.childCount>0 && searchField.containsMatchIn(key)
      if(display>0 && node.isEnabled && android.graphics.Rect.intersects(bounds,viewport)){
        if(searchList && !inList && !inRow)results.list(containerId,bounds.top,parent)
        if(node.isEditable && !search && echo==null && role=="EditText" && key.isBlank() &&
            labels.isEmpty() && !node.isShowingHintText && !node.text.isNullOrEmpty() && safeSearchEditor(node))
          results.editor(containerId,bounds.bottom,node.isFocused,list || row,node.inputType,path.copyOf(depth))
      }
      val detail=parentDetail.child(role,node.isClickable,node.isEditable || node.isCheckable ||
        nativeSearch || row || nativeList || searchField.containsMatchIn(key) && (node.isClickable || node.isFocusable))
      if(conversations!=null && android.graphics.Rect.intersects(bounds,viewport)){
        conversations.add(nodeId,parent,node){index->
          with(ContactWindow){node.entryItem(viewport,index,list || row,bounds)}
        }
      }
      val roots=inRoots || documents && key=="roots_list"
      val clockTabs=inClockTabs || clock.tabBar(key,role)
      val descendants=mutableListOf<String>()
      // Some custom providers expose an unclipped child, whereas framework
      // views clip it. The native parent's own drawing rect is read below.
      val strip=role=="HorizontalScrollView" && available.isNotEmpty()
      val original=if(strip)android.graphics.Rect(bounds) else null
      var content:ScrollRegion.Content?=null
      if(node.childCount>180){blocked=true;return emptyList()}
      val owner=contactTree?.visit(node,parentControl)
      if(!node.isEditable)for(i in 0 until node.childCount){
        val child=node.getChild(i)?:continue
        if(strip && node.childCount==1 && child.isVisibleToUser && child.windowId==window.id &&
            child.packageName?.toString()==app && !child.isEditable && !child.isPassword &&
            (Build.VERSION.SDK_INT<34 || !child.isAccessibilityDataSensitive)){
          val raw=android.graphics.Rect().also(child::getBoundsInScreen)
          if(!raw.isEmpty)content=ScrollRegion.Content(raw.left,raw.top,raw.right,raw.bottom)
        }
        // A native results list may expose no CollectionInfo. Preserve
        // separate cards so that a field echo cannot stand in for a row.
        val part=if(collection || searchList)PageFacts.Rows.Item() else entry
        val footer=if(collection)!inList && i>0 && i==node.childCount-1 else lastItem
        val container=if(role=="SearchView" || role=="SearchBar")role else key
        val words=walk(child,depth+1,selected,action,list,row,part,roots,nodeId,owner,clockTabs,footer,container,geometry,
           nativeSearch || role=="SearchView" || role=="SearchBar",detail,containerId,insideScroll || scrollable)
        if((collection || searchList) && part!=null)rows.finish(part)
        if(descendants.size<6)descendants.addAll(words.take(6-descendants.size))
        if(blocked)break
      }
      val words=(labels+descendants).distinct()
      val wrapsSwitch=switches.wraps(nodeId,firstSwitch,words,
        !scrollable && !nativeList && visibleBox && clippedLabels==priorClips,
        positions,if(clippedLabels==priorClips)firstPosition else positions.size)
      if(paging!=null && !node.isEditable && (role=="ProgressBar" || role=="TextView") &&
          android.graphics.Rect.intersects(bounds,viewport))
        paging.observe(role,labels,lastItem,ScreenLine("",bounds.left,bounds.top,bounds.right,bounds.bottom),area,
          standalone=!action && !row && !list && node.childCount==0 && !node.isLongClickable && viewport.contains(bounds))
      val visible=!blocked && bounds.intersect(viewport)
      // The model only sees permitted controls, sometimes fewer than the
      // full tree. A visual proposal cannot bypass any native hit target.
      if(visible && (!node.isEnabled || node.isClickable || node.isCheckable || node.isEditable ||
          node.isLongClickable || node.isContextClickable || node.rangeInfo!=null ||
          node.actionList.any{it.id==AccessibilityNodeInfo.ACTION_CLICK ||
            it.id==AccessibilityAction.ACTION_SET_PROGRESS.id}))
        excludedHits.add(ScreenLine("",bounds.left,bounds.top,bounds.right,bounds.bottom))
      if(visible && !node.isEditable && parentGeometry!=null){
        val cell=node.collectionItemInfo
        parentGeometry.add(bounds.left,bounds.top,bounds.right,bounds.bottom,cell?.rowIndex,cell?.columnIndex)
      }
      if(visible && !node.isEditable)for(label in itemLabels)if(positions.size<256)
        positions.add(ScreenLine(label,bounds.left,bounds.top,bounds.right,bounds.bottom,paired=labels.size==2))
      // A visible readout may be disabled for touch. It still belongs to
      // this frame, but must never become a target for an action.
      if(visible && !node.isEditable){
        val static=detail.observe(role,labels.filter{it in texts},node.isClickable || node.isCheckable,
          Build.VERSION.SDK_INT>=28 && node.isHeading,!interactive)
        detailLabels.addAll(static)
        if(detail!==parentDetail)detailLabels.addAll(detail.labels())
        clock.see(key,labels,node.isSelected)
        if(!list && !row)frame.see(labels,selected,action)
      }
      val clockTitle=if(visible && !node.isEditable)clock.tabTitle(key,labels,node.isSelected,clockTabs) else null
      if(node.isEnabled && visible){
        val control=node.isEditable || node.isClickable || node.isCheckable
        if(!control && labels.size==1 && node.childCount==0)
          reading.add(parent,labels.first(),bounds.left,bounds.top,bounds.right,bounds.bottom)
        rows.see(key,role,itemLabels,row,control)
        entry?.add(role,itemLabels,control)
        val nativeSmall=available.isNotEmpty() && Build.VERSION.SDK_INT>=35 && node.isGranularScrollingSupported
        val canSwipe=strip && !action && !nativeSmall && bounds==original && passiveStrip(node)
        fun add(kind:String,visible:List<String>,slop:Int?=null){
          val label=caption(visible)
          val fileZone=when {
            roots -> "roots"
            filter -> "filter"
            documents && !list && !row && (role=="Button"||role=="ImageButton") &&
              listOf("搜索","返回").any{title->NavigationGoal.names(title).any{node.contentDescription?.toString()?.equals(it,true)==true}} -> "toolbar"
            documents && !list && !row && (role=="Button"||role=="ImageButton") &&
              NavigationGoal.names("菜单").any{node.contentDescription?.toString()?.equals(it,true)==true} -> "drawer"
            else -> ""
          }
          val entryName=if(kind=="tap")LookupRun.row(labels,descendants) else "" to ""
          controls.add(Control(0,label,role,key,selected,bounds.flattenToString(),kind,
            if(kind=="search"&&!node.isShowingHintText)node.text?.toString()?.take(121).orEmpty() else "",
            fileZone,inCollection=list||row,imeSearch=if(kind=="search")searchAction(node) else "",
            title=entryName.first,detail=entryName.second,section=section,clockTab=clockTitle!=null,
            clockTitle=clockTitle.orEmpty(),granular=kind in scrollDirections && nativeSmall,
            shortSwipe=canSwipe && (kind=="right" || kind=="left"),listSlop=slop),node)
        }
        val clearEntry=app=="org.fossify.math" && key=="btn_clear"
        if(clearEntry)entryKey=node
        if(search)add("search",if(recovered!=null)listOf(recovered) else labels)
        if(!clearEntry&&!wrapsSwitch&&!node.isEditable&&node.isClickable&&(!node.isCheckable||filter)&&!node.isContextClickable &&
            (NavigationGoal.safe(words.joinToString(" ")+" "+key) ||
              VisibleNavigation.profileSearch(app,"tap",role,key,words,list || row) ||
              PostResultPage.searchChrome(app,role,key,words,list || row)) &&
            !unsafeControl.containsMatchIn(role+" "+key))
          add("tap",words)
        // Native actions take precedence, including an explicit boundary.
        // A flag without actions needs independent vertical layout evidence.
        if(available.isNotEmpty() || dragCandidate){
          val names=labels.joinToString(" · ")
          val axes=if(geometry==null)ScrollGeometry.collection(info?.rowCount,info?.columnCount,rtl)
            else geometry.resolve(info?.rowCount,info?.columnCount,rtl,legacyList=role=="RecyclerView")
          if(axes!=null){
            val offer=ScrollTarget(names,info?.rowCount,info?.columnCount,node.childCount,available,axes)
            if(original!=null && (offer.choose("right",role,key,app)!=null || offer.choose("left",role,key,app)!=null)){
              val motion=pendingStrip?.takeIf{it.window==window.id && it.app==app && it.node==node &&
                Build.VERSION.SDK_INT>=34 && it.display==window.displayId}?.motion
              strips.add(ScrollRegion.Strip(key,bounds.flattenToString(),original.top,original.bottom,content,motion,
                horizontalDrawing(node,available)))
            }
            val slop=if(ListSwipe.offered(dragCandidate,available,geometry,axes,role) &&
              VisibleScroll.safe(app,role,key,names))listSlop else null
            for(direction in scrollDirections){
              if(slop!=null){
                if(ListSwipe.path(listOf(bounds.left,bounds.top,bounds.right,bounds.bottom),area,
                    direction,false,slop)==null)continue
              }else if(offer.choose(direction,role,key,app)==null)continue
              scrolls[node]=offer
              add(direction,labels,slop)
            }
          }
        }
      }
      return if(node.isClickable)emptyList() else words
    }
    walk(root,0,false,false)
    if(focus?.recovered==true && recoveredEditor!=null && editableCount>1)otherEditor=true
    // Use the very same visible controls and untrimmed text runs as the
    // message resolver. Keep the generic file/item reader on other screens.
    val field=nodes.singleOrNull{it.kind=="search"}?.let{targets[it.id]}
    if(!blocked && field==null && !otherEditor && !hasDraft)
      conversations?.bind(viewport.width(),viewport.height(),nodes,targets)
    if(!blocked && field!=null && contactTree!=null){
      val results=contactTree.read(field,viewport)
      if(results.sectioned){
        val people=results.contacts.associateBy{it.target}
        val box=android.graphics.Rect().also{field.getBoundsInScreen(it)}
        val below=box.bottom
        for(i in nodes.indices){
          val item=nodes[i]
          if(item.kind!="tap")continue
          val target=targets[item.id]?:continue
          target.getBoundsInScreen(box)
          if(box.top<below)continue
          val person=people[target]
          nodes[i]=when{
            person!=null->item.copy(title=person.name,detail=person.detail,section="people")
            target in results.unreadable->item.copy(title="",detail="",section="unreadable")
            else->item.copy(section="other")
          }
        }
      }
    }
    return if(blocked)Inspection(ObservedPage(app,window.id,emptyList(),emptyList(),true),emptyMap())
      else Inspection(ObservedPage(app,window.id,nodes,texts.toList(),headings=headings,fileMessage=fileMessage,mathInput=mathInput,mathResult=mathResult,indicators=paging?.indicators()?:clock.observed(),entries=rows.visible(texts),rows=rows.grouped(texts),
        hasEditor=otherEditor,hasDraft=hasDraft,readingRows=reading.visible(texts),positions=positions,selectedTabs=clock.selectedTabs,
        viewport=area,observation=frame.snapshot(),idleReply=editableCount==1 && idleReply,nativeStrips=strips,
        searchFeedback=contactTree?.feedback?:SearchFeedback.UNKNOWN,switches=switches.readings(),
           excludedHits=excludedHits,lookupEcho=lookupEcho.takeIf{editableCount==1},detailLabels=detailLabels,
           passiveSearchResults=results.passive(editableCount)).let{page->
          val feedback=paging?.feedback(page)?:page.searchFeedback
          if(feedback==page.searchFeedback)page else page.copy(searchFeedback=feedback)
        },targets,entryKey,scrolls,recoveredEditor)
  }
  internal fun conversation(display:Int,request:MessageRequest):ContactWindow?{
    if(Build.VERSION.SDK_INT<34 || display<=0 || display!=BackgroundService.live?.displayId || locked())return null
    clearCache()
    val list=windowsOnAllDisplays.get(display)?:return null
    val window=list.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return null
    if(window.displayId!=display)return null
    return contactWindow(window,request,list)
  }
  private fun contactWindow(window:AccessibilityWindowInfo,request:MessageRequest,
                            list:List<AccessibilityWindowInfo>):ContactWindow?{
    val root=window.root?.takeIf{it.windowId==window.id}?:return null
    val view=ContactWindow.read(root,request){sensitiveCaption.containsMatchIn(it)}?:return null
    val listTop=view.listTop?:return view
    if(Build.VERSION.SDK_INT<34)return view
    val coverage=ContactHit.coverage(window,list,listTop)
    return view.visibleResults(coverage.bottom,coverage.hidden)
  }
  internal fun contactViewport(display:Int,app:String,id:Int)=appViewport(display,app,id,false)

  // Worker only. Don't inspect an app behind an overlay, a dialog or an
  // IME. An unverified window must never fall back to a display capture.
  internal fun uncoveredWindow(display:Int,page:ObservedPage):Boolean =
    live.get()===this && appViewport(display,page.app,page.window,true)==page.viewport

  private fun appViewport(display:Int,app:String,id:Int,uncovered:Boolean):List<Int>?{
    if(Build.VERSION.SDK_INT<34 || display<=0 || display!=BackgroundService.live?.displayId ||
        visibleRun!=null || !permitted(app) || locked())return null
    clearCache()
    val windows=windowsOnAllDisplays.get(display)?:return null
    val win=windows.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return null
    if(win.displayId!=display || win.id!=id || win.isInPictureInPictureMode)return null
    val root=win.root?:return null
    if(root.packageName?.toString()!=app)return null
    val rect=android.graphics.Rect().also(win::getBoundsInScreen)
    if(rect.isEmpty)return null
    if(uncovered){
      if(root.windowId!=id || !root.isVisibleToUser || root.isPassword || root.isEditable ||
          root.isAccessibilityDataSensitive)return null
      val visible=android.graphics.Region().also(win::getRegionInScreen)
      if(android.graphics.Region(rect).op(visible,android.graphics.Region.Op.DIFFERENCE))return null
      for(layer in windows){
        if(layer.id==id || layer.layer<win.layer)continue
        val above=android.graphics.Region().also(layer::getRegionInScreen)
        if(above.op(rect,android.graphics.Region.Op.INTERSECT))return null
      }
    }
    return listOf(rect.left,rect.top,rect.right,rect.bottom)
  }

  internal fun observe(display:Int,app:String,gap:(DisplayArrival.Gap)->Unit={})=runCatching{inspect(display,app,gap)?.page}.getOrElse{gap(DisplayArrival.Gap.QUERY_FAILED);null}

  /** Transfer just the unique search editor from the original inspection.
   * Do not inspect again on the main thread or infer a node from text.
   * A new inspection is still required immediately before any edit. */
  internal class SearchNode(val id:Int,val target:AccessibilityNodeInfo,val recovered:Boolean)
  internal fun observeForSearch(display:Int,app:String,focus:SearchEdit.Focus<AccessibilityNodeInfo>?,
                               capture:(SearchNode)->Unit,gap:(DisplayArrival.Gap)->Unit)=runCatching{
    val current=inspect(display,app,gap,focus)?:return@runCatching null
    val page=current.page
    if(!page.blocked && !page.hasDraft && !page.hasEditor){
      val field=page.nodes.singleOrNull{it.kind=="search"}
      if(field!=null && !field.inCollection)
        current.targets[field.id]?.let{capture(SearchNode(field.id,it,current.recoveredEditor==it))}
    }
    page
  }.getOrElse{gap(DisplayArrival.Gap.QUERY_FAILED);null}
  // Read the second complete tree off the UI thread. The returned operation
  // belongs to this one keypad read only. Null means no click was attempted.
  // An ambiguous action result is terminal, never an invitation to retry.
  internal fun prepareKey(display: Int, seen: ObservedPage, key: Decision,
                          run: CalculatorProgress): (() -> Boolean?)? {
    if (Build.VERSION.SDK_INT < 34 || display <= 0 || key.type != "tap") return null
    val current = inspect(display, seen.app) ?: return null
    if (!run.stableKey(seen, current.page, key)) return null
    val expected = seen.nodes.singleOrNull { it.id == key.id && it.kind == "tap" } ?: return null
    val node = current.targets[key.id] ?: return null
    val text = node.text?.toString()
    val name = node.contentDescription?.toString()
    val readyAt = SystemClock.uptimeMillis()
    var spent = false
    return dispatch@{
      if (spent) return@dispatch false
      spent = true
      if (SystemClock.uptimeMillis() - readyAt > 180 || live.get() !== this ||
          display != BackgroundService.live?.displayId || locked()) return@dispatch null
      val top = windowsOnAllDisplays.get(display)?.firstOrNull {
        it.type == AccessibilityWindowInfo.TYPE_APPLICATION
      }
      if (top?.id != seen.window || top.displayId != display ||
          !node.refresh() || node.windowId != seen.window ||
          !node.isEnabled || !node.isVisibleToUser || !node.isClickable || node.isPassword ||
          node.isEditable || node.isCheckable || node.isAccessibilityDataSensitive ||
          node.packageName?.toString() != seen.app || node.text?.toString() != text ||
          node.contentDescription?.toString() != name ||
          node.viewIdResourceName.orEmpty().substringAfterLast('/').take(70) != expected.key)
        return@dispatch null
      val bounds = android.graphics.Rect()
      node.getBoundsInScreen(bounds)
      val spec=BackgroundService.live?.takeIf{it.displayId==display}?.spec?:return@dispatch null
      if (!bounds.intersect(0, 0, spec.width, spec.height) || bounds.flattenToString() != expected.bounds)
        return@dispatch null
      node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    }
  }

  /** Only local search commands created by the resolver enter this path.
   * A different goal, an app change, an IME, a stale selection or a replaced
   * editor invalidates it. The model's ordinary type action stays literal. */
  internal class LookupLease(val run:LookupRun){
    var editor:AccessibilityNodeInfo?=null
  }
  private fun dispatchLookup(display:Int,lease:LookupLease,seen:ObservedPage,action:LookupRun.Action.Use,
                             owner:()->Boolean):Boolean=runCatching{
    val run=lease.run
    val foreground=display==Display.DEFAULT_DISPLAY
    val app=run.app.packageId
    fun allowed()=live.get()===this && owner() && !locked() && (if(foreground)
      BackgroundService.live==null && focusedWindow(app)?.id==seen.window
      else display>0 && BackgroundService.live?.displayId==display)
    if(!allowed() || seen.app!=app)return false
    val inspected=(if(foreground)visibleTree(app)else inspect(display,app))?:return false
    if(!LookupRun.stable(seen,inspected.page))return false
    val d=action.decision
    val view=inspected.page.nodes.singleOrNull{it.id==d.id}?:return false
    val node=inspected.targets[d.id]?:return false
    fun valid(n:AccessibilityNodeInfo)=n.refresh() && n.windowId==seen.window && n.packageName?.toString()==app &&
      n.isEnabled && n.isVisibleToUser && !n.isPassword && (Build.VERSION.SDK_INT<34 || !n.isAccessibilityDataSensitive)
    if(!valid(node) || !allowed() || node.isCheckable || node.isContextClickable)return false
    val query=inspected.page.nodes.singleOrNull{it.kind=="search" && it.context.isNotEmpty()}
    if(query!=null){
      val current=inspected.targets[query.id]?:return false
      if(current!=lease.editor || !valid(current) || !current.isEditable || current.text?.toString()!=query.context)
        return false
    }
    if(!allowed())return false
    when {
      view.kind=="tap" && d.type=="tap"->!node.isEditable && node.isClickable &&
        NavigationGoal.safe(view.label+" "+view.key) && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
      view.kind!="search" || view.inCollection || !node.isEditable || !safeSearchEditor(node)->false
      d.type=="type" && LookupTarget.accepts(d.value) && NavigationGoal.safe(d.value) &&
          (node.isShowingHintText && view.context.isEmpty() || node.text?.toString().orEmpty()==view.context)->{
        val ok=node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{
          putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,d.value)
        })
        if(ok)lease.editor=node
        ok
      }
      d.type=="tap" && Build.VERSION.SDK_INT>=30 && node==lease.editor && !node.isShowingHintText &&
        view.imeSearch.isNotEmpty() && searchAction(node)==view.imeSearch->
          node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
      else->false
    }
  }.getOrDefault(false)

  internal fun applyLookup(display:Int,lease:LookupLease,seen:ObservedPage,action:LookupRun.Action.Use,
                           owner:()->Boolean)=display>0 && dispatchLookup(display,lease,seen,action,owner)

  // A prior editor or search submission is never authority to scroll. Use
  // the same fresh native target checks on both displays. A failed guard can
  // only reject the proposal or return control to a new observation.
  private fun horizontal(display:Int,seen:ObservedPage,d:Decision,expected:Control,request:String,
                         reader:VisibleReader?=null):PageDispatch{
    fun stop(stage:AgentTiming):PageDispatch{stage.mark();return PageDispatch.BLOCKED}
    val foreground=display==Display.DEFAULT_DISPLAY
    fun active():Boolean{
      if(live.get()!==this || locked() || !permitted(seen.app))return false
      if(!foreground)return display>0 && visibleRun==null &&
        BackgroundService.live?.let{it.displayId==display && !it.isPaused && !it.protectedPage}==true
      val run=visibleRun?:return false
      return reader!=null && !run.status.paused && run.authorizedRead() && BackgroundService.live==null &&
        notice?.previewing!=true && rootInActiveWindow?.windowId==seen.window
    }
    if(!active())return stop(AgentTiming.HORIZONTAL_OWNER)
    if(d.type!="scroll" || !VisibleNavigation.allowed(seen,d,request,reader?.query))
      return stop(AgentTiming.HORIZONTAL_SCOPE)
    var gap=DisplayArrival.Gap.EMPTY
    fun tree()=if(foreground)visibleTree(seen.app) else
      inspect(display,seen.app,{gap=it},expectedWindow=seen.window)
    val first=tree()
    if(first==null && (gap==DisplayArrival.Gap.COVERED || !active()))return stop(AgentTiming.HORIZONTAL_WINDOW)
    // When a root is briefly unavailable, a second tree may justify
    // replanning only. Never dispatch the old choice after a gap.
    val fresh=first?:tree()?:return stop(AgentTiming.HORIZONTAL_TREE)
    val page=fresh.page
    val scope=PageDispatch.HorizontalWindow(seen)
    if(!scope.sameWindow(page))return stop(AgentTiming.HORIZONTAL_WINDOW)
    if(!scope.accepts(seen) || !scope.accepts(page) || !PostNavigation.editorRoute(seen,page,d,request))
      return stop(AgentTiming.HORIZONTAL_PROTECTED)
    fun missed(stage:AgentTiming):PageDispatch{
      stage.mark()
      return PageDispatch.scrollUnavailable(seen,page,expected)
    }
    if(first==null)return missed(AgentTiming.HORIZONTAL_TREE)
    if(!page.stillApplies(seen,d) || expected !in page.nodes || !page.safeRoute(seen,d) ||
       !page.sameReadSurface(seen) ||
       foreground && page.actionState!=seen.actionState && reader?.stableDispatch(seen,page,d)!=true)
      return missed(AgentTiming.HORIZONTAL_LAYOUT)
    if(!VisibleNavigation.allowed(page,d,request,reader?.query))return stop(AgentTiming.HORIZONTAL_SCOPE)
    val node=fresh.targets[expected.id]?:return missed(AgentTiming.HORIZONTAL_TARGET)
    if(!node.refresh())return missed(AgentTiming.HORIZONTAL_REFRESH)
    if(node.windowId!=seen.window || node.packageName?.toString()!=seen.app || !active())
      return stop(AgentTiming.HORIZONTAL_OWNER)
    if(node.isPassword || node.isEditable || node.isCheckable || node.rangeInfo!=null ||
       Build.VERSION.SDK_INT>=34 && node.isAccessibilityDataSensitive ||
       node.actionList.any{it.id==AccessibilityAction.ACTION_SET_PROGRESS.id})
      return stop(AgentTiming.HORIZONTAL_NODE)
    if(!node.isEnabled || !node.isVisibleToUser)return missed(AgentTiming.HORIZONTAL_DISABLED)
    val event=scrollEvent(fresh,node,expected)?:return missed(AgentTiming.HORIZONTAL_EVENT)
    if(event !is ScrollEvent.Native || node.actionList.none{it.id==event.action})return missed(AgentTiming.HORIZONTAL_AXIS)
    val result=dispatchScroll(display,seen,page,expected,node,event,d.amount)
    if(result==PageDispatch.UNKNOWN)AgentTiming.HORIZONTAL_UNKNOWN.mark()
    if(result==PageDispatch.ISSUED)AgentTiming.HORIZONTAL_ISSUED.mark()
    return result
  }

  private fun play(media:MediaPlayback,seen:ObservedPage,fresh:ObservedPage,expected:Control,
                   node:AccessibilityNodeInfo,authorized:()->Boolean):PageDispatch {
    val action=node.actionList.singleOrNull{it.id==AccessibilityNodeInfo.ACTION_CLICK}
      ?:return PageDispatch.BLOCKED
    val label=listOfNotNull(node.text,node.contentDescription).map{it.toString().trim()}
      .filter{it.isNotEmpty()}.distinct().singleOrNull()
    val row=media.track(fresh,expected)!=null
    if(!node.isClickable || node.isEditable || node.isCheckable || node.isSelected!=expected.selected ||
       node.isContextClickable || node.rangeInfo!=null ||
       (if(row)node.childCount<2 || !node.text.isNullOrBlank() || !node.contentDescription.isNullOrBlank()
        else node.isLongClickable || node.childCount!=0 || label!=expected.label) ||
       node.className?.toString()?.substringAfterLast('.')!=expected.role ||
       node.viewIdResourceName.orEmpty().substringAfterLast('/')!=expected.key ||
       android.graphics.Rect().also(node::getBoundsInScreen).flattenToString()!=expected.bounds ||
       !action.label.isNullOrBlank() && action.label.toString() !in setOf("播放","Play","play") ||
       !authorized() || locked())return PageDispatch.BLOCKED
    val silent=runCatching{!getSystemService(android.media.AudioManager::class.java).isMusicActive}.getOrDefault(false)
    return media.dispatch(seen,fresh,expected,SystemClock.elapsedRealtime(),silent){
      node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    }
  }

  internal fun applyDecision(display:Int,seen:ObservedPage,d:Decision,tipId:Int?=null,
                             search:SearchEdit<AccessibilityNodeInfo>?=null,request:String="",
                             playback:MediaPlayback?=null):PageDispatch=runCatching{
    val expected=seen.nodes.singleOrNull{it.id==d.id}?:return PageDispatch.BLOCKED
    if(expected.horizontalScroll){
      if(tipId!=null || display<=0 || search!=null){AgentTiming.HORIZONTAL_SCOPE.mark();return PageDispatch.BLOCKED}
      return horizontal(display,seen,d,expected,request)
    }
    val now=if(tipId==null)inspect(display,seen.app,focus=search?.focus())?:return PageDispatch.BLOCKED else {
      if(d.reason!="page" || d.type!="tap" || expected.selected || expected.key!="tab_menu_stopwatch")return PageDispatch.BLOCKED
      val tip=inspect(display,seen.app)?.page?:return PageDispatch.BLOCKED
      if(tip.blocked || tip.window!=tipId || tip.nodes.isNotEmpty())return PageDispatch.BLOCKED
      clockFace(display,seen.app,tipId)?:return PageDispatch.BLOCKED
    }
    if(!PostNavigation.editorRoute(seen,now.page,d,request))return PageDispatch.BLOCKED
    if(search?.readOnlyEcho==true){
      val field=now.page.nodes.singleOrNull{it.kind=="search"}?:return PageDispatch.BLOCKED
      if(search.consumedControl(now.page,expected) ||
         search.focus()?.stillVisible(now.page,field.id,now.targets[field.id])!=true)return PageDispatch.BLOCKED
    }
    if(!now.page.stillApplies(seen,d) || expected !in now.page.nodes || !now.page.safeRoute(seen,d))
      return PageDispatch.stale(seen,now.page)
    val node=now.targets[expected.id]?:return PageDispatch.BLOCKED
    if(!node.refresh())return PageDispatch.stale(seen,now.page)
    if(node.windowId!=seen.window||!node.isEnabled||!node.isVisibleToUser||node.isPassword ||
      node.packageName?.toString()!=seen.app||node.isAccessibilityDataSensitive||
      display!=BackgroundService.live?.displayId||locked())return PageDispatch.BLOCKED
    if(playback!=null){
      if(d.type!="tap" || tipId!=null || visibleRun!=null)return PageDispatch.BLOCKED
      return play(playback,seen,now.page,expected,node){
        BackgroundService.live?.playbackAllowed(display,playback)==true
      }
    }
    if(d.type=="tap" && MediaPlayback.transport(expected))return PageDispatch.BLOCKED
    if((VisibleNavigation.submitButton(seen,d) || VisibleNavigation.submitButton(now.page,d)) &&
        PublicQuery.supports(now.page.app,request)){
      val field=now.page.nodes.singleOrNull{it.kind=="search"}?:return PageDispatch.BLOCKED
      val input=now.targets[field.id]?:return PageDispatch.BLOCKED
      if(tipId!=null || visibleRun!=null || BackgroundService.live?.isPaused!=false ||
        !input.refresh() || !input.isEditable || !input.isVisibleToUser || !input.isEnabled || input.isPassword ||
        input.isAccessibilityDataSensitive || input.windowId!=seen.window || input.packageName?.toString()!=seen.app ||
        !safeSearchEditor(input) || input.isShowingHintText || input.text?.toString()!=field.context || search==null)
        return PageDispatch.BLOCKED
      // A stale proposal must not spend the only allowed search key.
      if(search.awaitingSubmit){
        if(!search.consumeSubmit(now.page,d,request,input))return PageDispatch.BLOCKED
      }else {
        search.leavingResults(seen,d,request)
        if(!search.confirmButton(now.page,d,request,input))return PageDispatch.BLOCKED
      }
    }
    if(expected.kind=="search"){
      if(search==null || search.readOnlyEcho || tipId!=null || visibleRun!=null || BackgroundService.live?.isPaused!=false ||
         Build.VERSION.SDK_INT<34 || !node.isEditable || !safeSearchEditor(node))return PageDispatch.BLOCKED
      if(search.focus()?.recovered==true && (!node.isFocused || node.isMultiLine || node.isContextClickable ||
         !SearchOpening.plainText(node.inputType) || !PostNavigation.readable(now.page)))return PageDispatch.BLOCKED
      return search.attempt(now.page,d,request,node){
        when{
          d.type=="type" && (if(expected.context.isEmpty())node.isShowingHintText || node.text.isNullOrEmpty()
            else !node.isShowingHintText && node.text?.toString()==expected.context) &&
            node.actionList.any{it.id==AccessibilityNodeInfo.ACTION_SET_TEXT}->PageDispatch.request{
            node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{
              putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,d.value)
            })
            }
          d.type=="tap" && PostResultPage.activate(now.page,expected,request)->
            expandSearch(node,expected)
          d.type=="tap" && expected.imeSearch.isNotEmpty() && searchAction(node)==expected.imeSearch &&
            node.text?.toString()==expected.context->PageDispatch.request{
              node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            }
          else->PageDispatch.BLOCKED
        }
      }
    }
    when{
      d.type=="tap" && expected.kind=="tap" && node.isClickable && !node.isEditable && (!node.isCheckable ||
        seen.app in setOf("com.android.documentsui","com.google.android.documentsui") && !expected.selected) ->
        PageDispatch.request{node.performAction(AccessibilityNodeInfo.ACTION_CLICK)}
      d.type=="scroll" && expected.kind in scrollDirections ->{
        if(node.isEditable || node.isCheckable || node.rangeInfo!=null)return PageDispatch.BLOCKED
        val event=scrollEvent(now,node,expected)?:return PageDispatch.scrollUnavailable(seen,now.page,expected)
        dispatchScroll(display,seen,now.page,expected,node,event,d.amount)
      }
      else->PageDispatch.BLOCKED
    }
  }.getOrElse{
    if(seen.nodes.any{it.id==d.id && it.horizontalScroll})AgentTiming.HORIZONTAL_EXCEPTION.mark()
    PageDispatch.BLOCKED
  }
  /** One display-bound navigation action. Never accept raw model points,
   * never translate a failed node click into a gesture, and never target
   * the composer. Recheck occlusion in the same turn as dispatch. */
  internal fun openContactArea(display:Int,draft:MessageRequest,page:ContactTransfer.Page,
                               pair:ContactArea,allowed:()->Boolean):Boolean{
    if(Build.VERSION.SDK_INT<34 || display<0 || locked() || !allowed() || page.window<0 ||
        page.searchText.isNullOrBlank() || page.editor!=null || page.openChat || page.send ||
        page.contacts.count{it.visual && it.source?.area()?.area==pair}!=1)return false
    val app=draft.packageId
    if(display==Display.DEFAULT_DISPLAY){
      if(draft.surface!="visible" || focusedWindow(app)?.id!=page.window)return false
    }else if(visibleRun!=null || BackgroundService.live?.displayId!=display ||
        BackgroundService.live?.isPaused!=false || draft.surface!="background")return false
    clearCache()
    val list=windowsOnAllDisplays.get(display)?:return false
    val win=list.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return false
    if(win.id!=page.window || win.displayId!=display || win.isInPictureInPictureMode)return false
    if(!ContactHit.accepts(win,list,app,page,pair) || locked() || !allowed())return false
    val path=android.graphics.Path().apply{moveTo(pair.x.toFloat(),pair.y.toFloat())}
    val tap=GestureDescription.Builder().setDisplayId(display)
      .addStroke(GestureDescription.StrokeDescription(path,0,60)).build()
    return dispatchGesture(tap,null,null)
  }
  // Only the user's preview surface calls this path. The agent cannot submit
  // arbitrary coordinates. A missing or changed target never falls back to 0.
  internal fun previewStroke(target:PreviewTarget,stroke:PreviewStroke,protect:()->Unit,done:(Boolean)->Unit):Boolean {
    val display=target.display
    if(Build.VERSION.SDK_INT<34 || display<=Display.DEFAULT_DISPLAY ||
      BackgroundService.live?.isPaused!=true || BackgroundService.live?.displayId!=display || visibleRun!=null)return false
    val now=observe(display,target.app)?:return false
    if(now.blocked){protect();return false}
    if(!target.matches(now) || locked())return false
    val path=android.graphics.Path().apply{
      moveTo(stroke.x,stroke.y)
      if(stroke.swipe)lineTo(stroke.endX,stroke.endY)
    }
    val gesture=GestureDescription.Builder().setDisplayId(display)
      .addStroke(GestureDescription.StrokeDescription(path,0,stroke.duration)).build()
    return dispatchGesture(gesture,object:GestureResultCallback(){
      override fun onCompleted(gestureDescription:GestureDescription){done(true)}
      override fun onCancelled(gestureDescription:GestureDescription){done(false)}
    },main)
  }

  @Volatile private var visibleRun:VisibleRun?=null
  internal fun changedAccess(id:String){
    val cancel=Runnable{
      val ticket=visibleRun?.ticket
      if(ticket!=null && ticket.profile==id && (ticket.sharing.isNotEmpty() || ticket.messagePackage.isNotEmpty()))stop("前台读取权限已变更。")
    }
    if(Looper.myLooper()==Looper.getMainLooper())cancel.run() else main.post(cancel)
  }

  private inner class VisibleRun(
    val report:PhoneHost.TaskTurn, val goals:List<OnScreenGoal>, val token:Int, val status:VisibleNotice,
    val ticket:SetupTicket, val request:String,draft:MessageRequest?,sources:TaskSources
  ) {
    val events=RunTrace(scoped=true)
    private val retries=PageProgress.Retries()
    val results=VisibleResults(goals,sources)
    private var phase=OnScreenStage(goals.first())
    var blockedStep:TaskHelp?=null
    fun remainingGoal()=if(goals.size==1)request else phase.goal.objective
    private var reader:VisibleReader?=null
    val readWatch=VisibleReadWatch()
    private var resumeRead:MainReadWindow?=null
    var entered:AccessibilityNodeInfo?=null
    private var lookup:LookupLease?=null
    private val contact=draft?.let{ContactDelivery.start(this@ClickService,report,it)}
    private val contactAccess by lazy{TaskAccess(this@ClickService)}
    private var listGuidance=false
    private var entryGuidance=false
    private var navigationMisses=0
    private val contactFlow=ContactForeground<AgentPlanner>(ticket)
    private var titleChecks=0
    private var lastTitleRead=0L
    private fun cancelContact():Boolean{
      contact?.forgetAssessment()
      val old=contactFlow.cancelRead()?:return false
      kotlin.concurrent.thread(name="kivio-contact-cancel"){old.cancel()}
      return true
    }
    private val english get()=englishUi()
    private var waitingForFocus=true
    fun outcome(reason:String)=ContactDelivery.outcome(contact,reason,english)
    val messageStatus get()=ContactDelivery.status(contact)
    fun cancel(){
      clearStrip(Display.DEFAULT_DISPLAY)
      main.removeCallbacks(observation)
      readWatch.invalidate()
      entered=null
      reader?.cancel()
      cancelContact()
      contact?.resultReader?.clear()
      reader=null
      if(contact!=null || lookup!=null)ReviewHub.dismiss(status.id)
      lookup=null
    }
    private var progressAt=SystemClock.elapsedRealtime()
    private val started=progressAt
    private var permissionAt=0L
    private var caption=""
    // A notification peek does not transfer control, pause the task or
    // unbind the current search. No read or input may target the overlay.
    fun covered(){
      progressAt=SystemClock.elapsedRealtime()
      readWatch.invalidate()
      reader?.covered()
      // A pending contact check borrows the only observation continuation.
      if(cancelContact())again(320)
    }
    fun hold(){
      PhoneHost.get(this@ClickService).discardChoice(report)
      readWatch.invalidate()
      progressAt=SystemClock.elapsedRealtime()
      entered=null
      // An in-flight read owns the only outstanding observation. Its
      // cancelled callback is obsolete, so the loop needs a fresh tick.
      if(cancelContact())again(320)
      reader?.suspendObservation()
    }
    private fun current()=epoch==token && visibleRun===this && live.get()===this@ClickService
    fun authorizedRead()=!results.research.interrupted && !locked() &&
      TaskAccess(this@ClickService).valid(ticket) && PhoneHost.get(this@ClickService).visibleConfiguration(ticket)!=null
    private fun finishRead(text:String,verified:Boolean=false){
      finishVisible(text,completed=verified)
    }
    fun launch(context:android.content.Context,offered:MainReadWindow?=null) {
      if(!current())return
      if(results.research.interrupted)return stop(if(english)"Stopped" else "已停止")
      if(locked() || BackgroundService.live!=null)return finishRead("当前无法继续前台操作。")
      val goal=goals[results.size]
      phase=OnScreenStage(goal,PhoneHost.get(context).navigation(report,goal.app.packageId,goal.destination),
        foregroundClock=true)
      cancel()
      if(goal.inspect){
        if(!authorizedRead())return stop("模型读取授权已更改。")
        lookup=goal.lookup?.let{LookupLease(LookupRun(goal.app,it,NameSounds::romanize))}
        reader=VisibleReader(this@ClickService,goal,request,ticket,results.research,events,retries,report,goals.size>1,
          ready={if(current())again(0)}){
          if(current())visibleTree(goal.app.packageId)?.page else null
        }
      }
      progressAt=SystemClock.elapsedRealtime()
      caption=if(goal.inspect)"读取控件" else "核对页面"
      permissionAt=0L
      resumeRead=if(goal.inspect && goal.lookup==null && goals.size==1){
        offered?.takeIf{it.matches(ticket,goals)} ?: focusedWindow(goal.app.packageId)?.let{
          MainReadWindow.bind(ticket,PrimaryWindow(goal.app.packageId,it.id))
        }
      }else null
      if(resumeRead!=null){
        status.update(if(english)"Checking the current window" else "核对当前窗口",results.progress)
      }else{
        status.update("打开应用",results.progress)
        val launcher=AssistantTasks.visible(context,goal.app.packageId)
        val show=if(phase.preferTab || goal.objective.isNotBlank() || goal.lookup!=null)null
          else ClockPage.show(context,goal.app.packageId,goal.destination)
        val intent=show?:launcher
        // The first launch originates in a visible Activity. Later apps are
        // launched only while the preceding chosen window is still foreground.
        context.startActivity(intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        if(show!=null)phase.dispatchedShow()
      }
      if(results.size==0)results.research.observe{
        if(current())status.update(reader?.status?:caption,results.progress)
      }
      again(if(resumeRead==null)380 else 80)
    }
    // A model response wakes the pending observation immediately. Keep
    // one timer for the watchdog so it can never repeat a dispatched step.
    private val observation=Runnable{
      if(current())runCatching{observeNext()}.onFailure{finishRead("应用页面不可用，操作已停止。")}
    }
    private fun again(delay:Long=180){
      main.removeCallbacks(observation)
      if(current())main.postDelayed(observation,delay)
    }
    private fun advance(text:String,verified:Boolean=true){
      results.add(text,verified)
      if(results.size<goals.size)return launch(this@ClickService)
      val label=when{
        results.size==1->text
        !results.complete->"部分完成 · "+text
        else->"已完成 "+results.size+" 项 · "+text
      }
      finishRead(label,verified=true)
    }
    // Foreground data uses its own provider grant. Never inherit permission
    // from the virtual display or from a prior window in a different app.
    private fun assessVisible(session:ContactTransfer,view:ContactWindow,grant:String,look:Boolean=false,attempt:Int=0){
      val app=session.draft.packageId
      val host=PhoneHost.get(this@ClickService)
      val provider=host.visibleConfiguration(ticket)?:return stop("模型或操作权限已改变")
      val page=visibleTree(app)?.page?:return stop("找不到当前应用窗口")
      if(page.blocked || page.window!=view.page.window || ticket.visibleApps!=listOf(app) ||
          ticket.messagePackage!=app || ticket.profile!=provider.optString("id"))return stop("当前目标窗口已变化")
      val canCapture=Build.VERSION.SDK_INT>=34 && grant=="image" && !ScreenPrivacy.shouldHideImage(page)
      val data=ContactReasoning.state(host.messagePrompt(report),session,view.page,page,
        view.regions.map{it.bounds.flattenToString()})
      val options=session.available(view.page)
      val client=AgentPlanner(link={ModelLink.current(this@ClickService)})
      contactFlow.pending=client
      val receipt=TaskRead(events,session.draft.app,look)
      fun authorized()=current() && !status.paused && !locked() && host.ownsMessage(report) &&
        contactAccess.visible(ticket.profile)==grant && host.visibleConfiguration(ticket)!=null
      fun currentObservation():Boolean{
        val fresh=if(authorized())visibleTree(app)?.page else null
        if(fresh==page)return true
        if(fresh!=null && !fresh.blocked && fresh.app==page.app && fresh.window==page.window &&
            !fresh.hasDraft && !fresh.hasEditor && !session.verifyingTitle){
          val root=focusedWindow(app)?.takeIf{it.id==page.window}?.root
          val now=root?.let{ContactWindow.read(it,session.draft){sensitiveCaption.containsMatchIn(it)}}
          if(now!=null && session.reobserveSearch(view.page,now.page)){
            contactFlow.pending=null
            receipt.finish(false)
            if(!retries.take()){stop(PageProgress.limit(english));return false}
            events.retry("stale_content")
            status.update(if(english)"Results changed. Checking again" else "结果已更新，重新核对")
            again(90)
            return false
          }
        }
        stop("核对期间窗口或授权已变化")
        return false
      }
      status.update(if(look)"模型正在看图复核" else "模型正在核对联系人")
      kotlin.concurrent.thread(name="kivio-visible-contact"){
        val response=runCatching{
          val pixels=if(canCapture)visibleFrame(this@ClickService,page.window) else null
          try{
            val reading=pixels?.let{ScreenReading.read(it,page.viewport)}
            val canLook=pixels!=null && reading?.privateImage!=true
            check(!look || canLook)
            ScreenReading.attach(data,page,reading)
            data.put("allowImage",!look && canLook)
            val approved=java.util.concurrent.CompletableFuture<Boolean>()
            main.post{approved.complete(runCatching{contactFlow.pending===client && currentObservation()}.getOrDefault(false))}
            check(approved.get(1600,java.util.concurrent.TimeUnit.MILLISECONDS))
            client.identify(provider,data,pixels?.takeIf{look},options)
          }finally{pixels?.recycle()}
        }
        main.post{
          if(!current() || contactFlow.pending!==client)return@post
          if(!runCatching{currentObservation()}.getOrElse{stop("无法重新核对页面");false})return@post
          receipt.finish(response.isSuccess,response.exceptionOrNull())
          val delay=observationDelay(response.exceptionOrNull(),attempt)
          if(delay!=null){
            status.update(if(english)"Retrying contact check" else "模型暂时不可用，正在重新核对联系人")
            main.postDelayed(retry@{
              if(!current() || contactFlow.pending!==client)return@retry
              if(!runCatching{currentObservation()}.getOrElse{stop("无法重新核对页面");false})return@retry
              val root=focusedWindow(app)?.takeIf{it.id==page.window}?.root
              val fresh=root?.let{ContactWindow.read(it,session.draft){sensitiveCaption.containsMatchIn(it)}}
              if(fresh==null || fresh.page!=view.page)return@retry stop("核对期间页面已变化")
              if(!retries.take())return@retry stop(PageProgress.limit(english))
              events.retry(checkReason(response.exceptionOrNull()))
              assessVisible(session,fresh,grant,look,attempt+1)
            },delay)
            return@post
          }
          contactFlow.pending=null
          val answer=response.getOrNull()?:run{
            return@post stop(session.assessmentFailure(response.exceptionOrNull(),attempt))
          }
          if(answer.type=="look")return@post assessVisible(session,view,grant,true)
          ContactReasoning.record(session,data,answer)
          session.assessed(view.page,answer)
          again(60)
        }
      }
    }
    // Capture this app window, never the entire foreground display. Keep
    // enough resolution for small CJK glyphs. No frame survives a callback,
    // pause or confirmation. Both readers borrow the one observation loop.
    private fun visibleContactRows(session:ContactTransfer,base:ContactWindow,grant:String,
                                   owns:()->Boolean,read:()->ContactWindow?){
      val app=session.draft.packageId
      val page=visibleTree(app)?.page
      if(page==null || page.blocked || page.app!=app || page.window!=base.page.window ||
          ScreenPrivacy.shouldHideImage(page))return actOnContact(session,base,grant,owns,read)
      val client=AgentPlanner(link={ModelLink.current(this@ClickService)})
      val result=session.resultReader
      contactFlow.pending=client
      fun active()=current() && contactFlow.pending===client
      fun authorized()=owns() && !status.paused && contactAccess.automatic() &&
        contactAccess.visible(ticket.profile)==grant
      fun inspect(shot:ContactResultFrame?){
        if(!active()){shot?.close();return}
        if(!authorized()){
          shot?.close()
          return stop("核对联系人期间授权或窗口已变化")
        }
        val now=visibleTree(app)?.page
        val view=read()
        if(now==null || now.blocked || now.app!=app || now.window!=page.window ||
            ScreenPrivacy.shouldHideImage(now)){
          shot?.close()
          return stop("无法核对当前应用窗口")
        }
        if(view==null || !session.inspectResults(view.page) || base.page!=view.page ||
            now.viewport!=page.viewport || base.resultLayout?.rows!=view.resultLayout?.rows ||
            base.resultLayout?.area!=view.resultLayout?.area || base.resultLayout?.hidden!=view.resultLayout?.hidden ||
            base.resultLayout?.boundaries!=view.resultLayout?.boundaries){
          shot?.close()
          contactFlow.pending=null
          return again(155)
        }
        val provider=if(ContactForeground.shareText(grant) && ticket.profile!=OFFLINE)
          PhoneHost.get(this@ClickService).visibleConfiguration(ticket)?.takeIf{it.optString("id")==ticket.profile}
          else null
        when(val step=result.plan(session,view,shot,provider!=null,provider!=null && grant=="image")){
          ContactRead.OCR,ContactRead.CHECK,ContactRead.LOOK->{
            val pixels=requireNotNull(shot)
            val work=result.work(step,pixels,provider,client)
            val look=step==ContactRead.LOOK
            if(!look)events.checking("contact_image",session.draft.app)
            val receipt=if(step==ContactRead.OCR)null else TaskRead(events,session.draft.app,look)
            status.update(if(step==ContactRead.CHECK)result.matching(english) else result.progress(english,look))
            kotlin.concurrent.thread(name="kivio-visible-contact-read"){
              val evidence=runCatching{if(active() && authorized())work() else null}.getOrNull()
              pixels.close()
              main.post{
                if(!active())return@post
                if(!authorized())return@post stop("核对联系人期间授权或窗口已变化")
                contactFlow.pending=null
                receipt?.finish(evidence!=null && evidence.answer!="unusable")
                if(evidence!=null)result.accept(evidence)
                // Android throttles shots from the start of capture. The
                // OCR or model round trip already consumed part of it.
                again((lastTitleRead+360L-SystemClock.uptimeMillis()).coerceAtLeast(45L))
              }
            }
          }
          ContactRead.RESAMPLE->{shot?.close();contactFlow.pending=null;again(360)}
          ContactRead.PASS->{
            val stamp=shot?.use{it.stamp()}
            contactFlow.pending=null
            val checked=result.bind(view,stamp)
            if(checked!==view)events.verified("contact_image",session.draft.app)
            // This callback already acquired a new crop since the picker.
            // Dispatch in the same main-loop turn and re-read the live owners.
            fun recheck():ContactWindow?{
              if(!authorized())return null
              val fresh=read()?:return null
              return if(checked===view)fresh else result.bind(fresh,stamp)
            }
            actOnContact(session,checked,grant,::authorized,::recheck)
          }
        }
      }
      lastTitleRead=SystemClock.uptimeMillis()
      kotlin.concurrent.thread(name="kivio-visible-contact-frame"){
        val frame=runCatching{
          if(!active() || !authorized())return@runCatching null
          val pixels=visibleFrame(this@ClickService,page.window,3200)?:return@runCatching null
          try{ContactResultFrame.capture(base,pixels,page.viewport)?.also{it.stamp()}}
          finally{pixels.recycle()}
        }.getOrNull()
        main.post{
          runCatching{inspect(frame)}.onFailure{
            frame?.close()
            if(current())stop("无法核实好友列表")
          }
        }
      }
    }
    // The main display can also draw a chat title on a canvas. A missing
    // title never permits a write. OCR the toolbar only, and compare an
    // independent fresh capture after OCR before using that title.
    private fun visibleContactTitle(session:ContactTransfer,base:ContactWindow,grant:String,
                                    owns:()->Boolean,read:()->ContactWindow?){
      val app=session.draft.packageId
      val page=visibleTree(app)?.page
      if(page==null || page.blocked || page.app!=app || page.window!=base.page.window ||
          ScreenPrivacy.shouldHideImage(page))return actOnContact(session,base,grant,owns,read)
      val token=AgentPlanner(link={ModelLink.current(this@ClickService)})
      contactFlow.pending=token
      fun active()=current() && contactFlow.pending===token
      fun authorized()=owns() && !status.paused && contactAccess.automatic() &&
        contactAccess.visible(ticket.profile)==grant
      fun fresh():ContactWindow?{
        if(!active() || !authorized())return null
        val now=visibleTree(app)?.page?:return null
        if(now.blocked || now.app!=app || now.window!=page.window || now.viewport!=page.viewport ||
            ScreenPrivacy.shouldHideImage(now))return null
        return read()?.takeIf{it.page==base.page && it.regions==base.regions}
      }
      fun capture():android.graphics.Bitmap?{
        if(!active() || !authorized())return null
        val image=visibleFrame(this@ClickService,page.window,3200)?:return null
        return try{ContactImage.titleCrop(base,image,page.viewport)}finally{image.recycle()}
      }
      titleChecks++
      status.update(if(english)"Reading the chat title on this device" else "正在本机核对单聊标题")
      val wait=(lastTitleRead+360L-SystemClock.uptimeMillis()).coerceAtLeast(0L)
      main.postDelayed({
        if(!active())return@postDelayed
        if(fresh()==null){contactFlow.pending=null;return@postDelayed again(175)}
        lastTitleRead=SystemClock.uptimeMillis()
        kotlin.concurrent.thread(name="kivio-visible-chat-title"){
          val first=runCatching{capture()}.getOrNull()
          val label=runCatching{first?.let(ContactImage::readTitle)}.getOrNull()
          main.post{
            if(!active()){first?.recycle();return@post}
            if(label?.name==null || first==null){
              first?.recycle()
              contactFlow.pending=null
              return@post again(360)
            }
            val pause=(lastTitleRead+360L-SystemClock.uptimeMillis()).coerceAtLeast(0L)
            main.postDelayed(verify@{
              if(!active()){first.recycle();return@verify}
              if(fresh()==null){first.recycle();contactFlow.pending=null;return@verify again(200)}
              lastTitleRead=SystemClock.uptimeMillis()
              kotlin.concurrent.thread(name="kivio-visible-chat-confirm"){
                val matches=try{
                  val second=runCatching{capture()}.getOrNull()
                  try{second!=null && first.sameAs(second)}finally{second?.recycle()}
                }finally{first.recycle()}
                main.post(done@{
                  if(!active())return@done
                  val live=if(matches)fresh() else null
                  contactFlow.pending=null
                  if(live==null)return@done again(180)
                  val window=live.withLabels(listOf(label))
                  events.verified("chat_image",session.draft.app)
                  fun recheck()=if(!authorized())null else read()?.takeIf{
                    it.page==live.page && it.regions==live.regions
                  }?.withLabels(listOf(label))
                  actOnContact(session,window,grant,::authorized,::recheck)
                })
              }
            },pause)
          }
        }
      },wait)
    }
    private fun readVisibleReceipt(session:ContactTransfer,window:ContactWindow,grant:String,
                                   owns:()->Boolean,read:()->ContactWindow?):Boolean{
      if(window.receiptArea.size!=4 || !ContactForeground.localRead(Build.VERSION.SDK_INT,
          contactAccess.automatic(),grant))return false
      val app=session.draft.packageId
      if(!session.readingReceipt)return false
      val tree=visibleTree(app)?.page?:return false
      if(tree.window!=window.page.window || tree.app!=app || ScreenPrivacy.shouldHideImage(tree))return false
      val step=session.receiptRead(window.page,window.receiptArea)?:return false
      val token=AgentPlanner(link={ModelLink.current(this@ClickService)})
      contactFlow.pending=token
      fun active()=current() && contactFlow.pending===token
      fun fresh():Boolean{
        if(!active() || !owns() || status.paused || !contactAccess.automatic() ||
            contactAccess.visible(ticket.profile)!=grant)return false
        val now=visibleTree(app)?.page?:return false
        if(now.window!=tree.window || now.app!=app || now.viewport!=tree.viewport ||
            ScreenPrivacy.shouldHideImage(now))return false
        val live=read()?:return false
        val same=if(step==ContactReceipt.Read.AFTER)live.page.sameReceiptPage(window.page) else live.page==window.page
        return same && live.receiptArea==window.receiptArea && live.regions==window.regions
      }
      if(step==ContactReceipt.Read.AFTER)
        status.update(if(english)"Checking the new message on this device" else "正在本机对比发送前后的消息气泡")
      val delay=(lastTitleRead+360L-SystemClock.uptimeMillis()).coerceAtLeast(0L)
      main.postDelayed({
        if(!active())return@postDelayed
        if(!fresh()){
          session.receipt.accept(step,null)
          contactFlow.pending=null
          return@postDelayed again(120)
        }
        lastTitleRead=SystemClock.uptimeMillis()
        kotlin.concurrent.thread(name="kivio-visible-receipt"){
          val sample=runCatching{
            if(!active() || !owns() || status.paused || !contactAccess.automatic() ||
                contactAccess.visible(ticket.profile)!=grant)return@runCatching null
            val image=visibleFrame(this@ClickService,tree.window,3200)?:return@runCatching null
            try{ContactReceiptFrame.read(image,tree.viewport,window.receiptArea,session.draft.content)}
            finally{image.recycle()}
          }.getOrNull()
          main.post{
            if(!active())return@post
            session.receipt.accept(step,if(fresh())sample else null)
            contactFlow.pending=null
            again(65)
          }
        }
      },delay)
      return true
    }
    private fun deliver(session:ContactTransfer,now:Long){
      val host=PhoneHost.get(this@ClickService)
      fun owns()=current() && contact===session && !locked() && BackgroundService.live==null &&
        contactFlow.permits(session.draft) && host.ownsMessage(report) && host.visibleConfiguration(ticket)!=null
      if(!owns())return stop("原对话或授权已变化")
      if(contactFlow.pending!=null)return again(350)
      if(session.reviewing)return again(350)
      if(contactFlow.resumeReview(status.paused)){
        waitingForFocus=true
        progressAt=now
        // A notification can bring the user to the in-chat review. Return
        // only from Kivio, after resume and a fresh check of the task owner.
        if(rootInActiveWindow?.packageName?.toString()==packageName && owns() && !status.paused){
          runCatching{startActivity(AssistantTasks.visible(this@ClickService,session.draft.packageId)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))}
        }
        status.update(if(english)"Checking contact" else "重新核对联系人")
        return again(135)
      }
      fun read():ContactWindow?{
        val window=focusedWindow(session.draft.packageId)?:return null
        return contactWindow(window,session.draft,windows)
      }
      val window=read()
      if(window==null){
        if(waitingForFocus && now-progressAt<4500 &&
          rootInActiveWindow?.packageName?.toString() in listOf(null,packageName,session.draft.packageId))return again()
        // A click on the app's own return/search control can briefly
        // remove the focused window. Wait read-only for its replacement.
        val root=rootInActiveWindow
        if((session.awaitingNavigation || session.checkingReceipt || session.waitingForList ||
            root!=null && session.waitingForSearch(root.windowId)) && ++navigationMisses<=6 &&
          root?.packageName?.toString() in listOf(null,session.draft.packageId))return again()
        return stop("已离开${session.draft.app}或无法核对页面")
      }
      navigationMisses=0
      if(waitingForFocus){
        if(!hasOpened)events.add("open",target=session.draft.app)
        hasOpened=true
        waitingForFocus=false
      }
      val grant=contactAccess.visible(ticket.profile)
      val localRead=ContactForeground.localRead(Build.VERSION.SDK_INT,contactAccess.automatic(),grant)
      if(localRead &&
          session.verifyingTitle && !session.readingDetail && session.inspectImage(window.page) &&
          window.regions.size==1 && window.regions.first().row==null && titleChecks<10){
        return visibleContactTitle(session,window,grant,::owns,::read)
      }
      if(localRead && session.inspectResults(window.page) && window.resultLayout!=null){
        return visibleContactRows(session,window,grant,::owns,::read)
      }
      actOnContact(session,window,grant,::owns,::read)
    }
    private fun actOnContact(session:ContactTransfer,window:ContactWindow,grant:String,
                             owns:()->Boolean,read:()->ContactWindow?){
      if(ContactForeground.shareText(grant) && (session.readingDetail || window.page.title!=null || window.page.headerLines.isNotEmpty() || !session.verifyingTitle)){
        if(session.needsAssessment(window.page))return assessVisible(session,window,grant)
      }
      val action=session.next(window.page)
      when(action.job){
        ContactTransfer.Job.WAIT->{
          if(readVisibleReceipt(session,window,grant,owns,read))return
          if(!listGuidance && session.waitingForList){
            listGuidance=true
            val note=if(english)"Go back to the chats list. I’ll continue there." else "请返回聊天列表，我会接着查找"
            status.update(note)
            runCatching{android.widget.Toast.makeText(this@ClickService,note,android.widget.Toast.LENGTH_LONG).show()}
          }
          return again()
        }
        ContactTransfer.Job.GUIDE->{
          if(!entryGuidance){
            entryGuidance=true
            val note=if(english)"Open contact search in ${session.draft.channel.title(true)}. I’ll continue there. Nothing sent."
              else "请打开${session.draft.app}的好友搜索页，我会接着查找。原消息已保留，未发送。"
            status.update(note)
            runCatching{android.widget.Toast.makeText(this@ClickService,note,android.widget.Toast.LENGTH_LONG).show()}
          }
          return again(520)
        }
        ContactTransfer.Job.STOP->return stop(action.text)
        ContactTransfer.Job.DONE->{
          if(!owns())return stop("对话已变化")
          events.confirmedMessage(session.draft.app)
          return advance(ContactDelivery.receipt(this@ClickService,report,session,english))
        }
        ContactTransfer.Job.REVIEW->{
          status.update(if(english)"Check recipient" else "待核对联系人")
          ContactDelivery.review(this@ClickService,status.id,report,session,english,ticket.profile,
            active=owns,stop={stop(it)},resume=contactFlow::reviewed)
          return again(250)
        }
        else->Unit
      }
      fun allowed()=owns() && !status.paused && focusedWindow(session.draft.packageId)?.id==window.page.window
      if(action.job==ContactTransfer.Job.SEND)events.verified("compose_text",session.draft.app)
      if(!ContactDelivery.enactWithTap(window.page,action,::allowed,read){area->
          openContactArea(Display.DEFAULT_DISPLAY,session.draft,window.page,area,::allowed)
        }){
        if(owns() && !status.paused && action.job==ContactTransfer.Job.SEND && session.checkingReceipt){
          events.checking("verify",session.draft.app)
          return again(200)
        }
        if(owns() && !status.paused && session.openingMiss(action.job)){
          if(!retries.take())return stop(PageProgress.limit(english))
          events.retry("unverified")
          status.update(if(english)"Rechecking the contact on this page" else "正在重新定位当前列表里的联系人")
          return again(360)
        }
        if(owns() && !status.paused && session.navigationMiss(action.job)){
          if(!retries.take())return stop(PageProgress.limit(english))
          events.retry("stale_content")
          status.update(if(english)"Page changed. Looking for search again." else "页面有变化，正在重新查找搜索入口")
          return again(160)
        }
        return stop("${session.draft.app}控件已变化")
      }
      entryGuidance=false
      ContactDelivery.record(events,action.job,session.draft,session.searchEvent)
      if(action.job==ContactTransfer.Job.SEND)events.checking("verify",session.draft.app)
      status.update(ContactDelivery.stage(action.job,english,session.draft))
      again(if(action.job==ContactTransfer.Job.SEND)210 else 160)
    }
    private fun locate(lease:LookupLease,page:ObservedPage,reading:VisibleReader,now:Long):Boolean{
      val run=lease.run
      val host=PhoneHost.get(this@ClickService)
      fun allowed()=current() && !locked() && BackgroundService.live==null && lookup===lease &&
        host.ownsLookup(report) && TaskAccess(this@ClickService).valid(ticket)
      if(!allowed()){stop("任务或授权已更改");return true}
      progressAt=now
      when(val job=run.next(page)){
        LookupRun.Action.Wait->again()
        LookupRun.Action.Ask->{
          status.update(if(english)"Choose a match" else "核对名称")
          LookupReview.show(this@ClickService,status.id,report,run,true,english,ticket.profile,::allowed,{stop(it)}){
            progressAt=SystemClock.elapsedRealtime()
            if(rootInActiveWindow?.packageName?.toString()==packageName){
              runCatching{startActivity(AssistantTasks.visible(this@ClickService,run.app.packageId)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))}
            }
            status.update(if(english)"Rechecking selection" else "核对所选条目")
          }
          again(350)
        }
        is LookupRun.Action.Use->{
          if(!dispatchLookup(Display.DEFAULT_DISPLAY,lease,page,job){!status.paused && allowed()})
            stop("搜索页面已变化，未继续操作")
          else{
            events.add(run.traceKind(job.decision),target=run.app.title)
            status.update(job.title)
            again(210)
          }
        }
        is LookupRun.Action.Stop->{
          if(job.needsName)blockedStep=TaskHelp.lookup(run.target.contact,job.text,english)
          stop(job.text)
        }
        is LookupRun.Action.Located->{events.add("inspect",target=run.app.title);advance(job.text)}
        LookupRun.Action.Read->{
          if(!reading.bindLookup(run,page)){stop("无法核对当前页面");return true}
          lease.editor=null
          return false
        }
      }
      return true
    }
    private var hasOpened=false
    private fun observeNext(){
      val now=SystemClock.elapsedRealtime()
      if(results.research.interrupted)return stop(if(english)"Stopped" else "已停止")
      if(locked() || BackgroundService.live!=null)return finishRead("设备已锁定或另有任务在运行。")
      if(now-started>120000)return finishRead("未在时限内完成，操作已停止。")
      if(status.paused)return again(320)
      val active=rootInActiveWindow
      if(status.previewing || active?.packageName?.toString()=="com.android.systemui"){
        // The peek itself is an accessibility overlay, never an app.
        // A real new application still ends the acquired read immediately.
        if(status.previewing && active?.window?.type==AccessibilityWindowInfo.TYPE_APPLICATION &&
           lookup?.run?.reviewing!=true && reader?.leftDuringPreview(active.packageName?.toString())==true)
          return finishRead("已离开目标应用，查阅已停止。")
        covered()
        return again(320)
      }
      contact?.let{return deliver(it,now)}
      if(lookup?.run?.reviewing==true){progressAt=now;return again(320)}
      val target=phase.goal.app.packageId
      val resume=resumeRead
      val reading=reader
      fun passive()=Build.VERSION.SDK_INT>=34 && resume==null && lookup==null && entered==null &&
        permissionAt==0L && reading?.waitingForModel==true
      // Only idle watchdog ticks can avoid descending into the tree. Check
      // the fresh focused root, task and display even then. The ready()
      // callback cancels this timer and starts a full check immediately.
      val inspected=if(Build.VERSION.SDK_INT>=34 && readWatch.pending(now,passive())){
        if(reading?.permit()!=true)return finishRead("模型读取授权已更改。")
        var wait=false
        val focused=focusedWindow(target){win,root,layers->
          val box=android.graphics.Rect().also(win::getBoundsInScreen)
          val clear=active!=null && active.windowId==win.id && active.packageName?.toString()==target && !box.isEmpty &&
            root.isVisibleToUser && !root.isPassword && !root.isEditable && !root.isAccessibilityDataSensitive &&
            !win.isInPictureInPictureMode && layers.none{other->
              other.type==AccessibilityWindowInfo.TYPE_INPUT_METHOD || other.id!=win.id && other.layer>=win.layer &&
                (other.type==AccessibilityWindowInfo.TYPE_APPLICATION ||
                  other.type==AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY)
            }
          wait=readWatch.defer(SystemClock.elapsedRealtime(),passive(),win.id,
            listOf(box.left,box.top,box.right,box.bottom),clear)
        }
        if(wait){
          AgentTiming.FOREGROUND_IDLE.mark()
          progressAt=now
          return again(240)
        }
        focused?.let{visibleTree(target,it)}
      }else if(resume==null)visibleTree(target) else {
        val allowed=authorizedRead()
        val focused=if(allowed)focusedWindow(target) else null
        when(resume.state(allowed,packageName,active?.packageName?.toString(),active?.windowId,focused?.id,now-started)){
          MainReadWindow.State.WAIT->return again(80)
          MainReadWindow.State.STOP->return finishRead(if(english)"The window or access changed. No app was launched."
            else "窗口或授权已变化，未重新打开应用。")
          MainReadWindow.State.READ->{
            visibleTree(target,checkNotNull(focused)).also{if(it!=null)resumeRead=null}
          }
        }
      }
      readWatch.invalidate()
      val page=inspected?.page
      // The OS owns these dialogs. Never inspect the controls, choose a
      // permission, or replay the previous action in response to a dialog.
      if(page==null && rootInActiveWindow?.packageName?.toString() in setOf(
          "com.android.permissioncontroller","com.google.android.permissioncontroller",
          "com.android.packageinstaller","com.google.android.packageinstaller")){
        if(reader!=null)return finishRead("系统正在请求权限，查阅已停止。")
        if(permissionAt==0L){
          permissionAt=now
          status.update("待确认")
        }
        if(now-permissionAt>35000)return finishRead("仍在等待系统弹窗，已停止。")
        return again(350)
      }
      if(permissionAt!=0L) {
        if(page==null && rootInActiveWindow==null && now-permissionAt<=35000)return again()
        permissionAt=0L
        progressAt=now
        status.update(caption)
      }
      val named=lookup
      if(reading!=null && named!=null && page!=null && locate(named,page,reading,now))return
      if(reading?.busy==true)progressAt=now
      if(now-progressAt>6200)return finishRead("没有核实「"+phase.goal.title+"」，已停止。")
      val enteredId=entered?.let{editor->inspected?.targets?.entries?.singleOrNull{it.value==editor}?.key}
      val beforeReplan=phase.replans
      when(val outcome=reading?.observe(page,enteredId){id->
        inspected?.targets?.get(id)?.let{entered=it;true}==true
      }?:phase.observe(page)){
        OnScreenStage.Outcome.Wait->{
          if(passive())readWatch.observed(page,now)
          if(page!=null)status.update(reading?.status ?: caption)
          again(reading?.nextReadMs?:180L)
        }
        is OnScreenStage.Outcome.Stop->{
          if(outcome.missingPost && reading!=null && page!=null && PostNavigation.safe(page) &&
             current() && !status.paused && !locked() && authorizedRead() && page.app==phase.goal.app.packageId &&
             PublicQuery.supports(page.app,request)){
            if(results.research.parallel)results.research.requestPostFallback(page.app)
            blockedStep=null
            return finishRead(reading.postReport(english))
          }
          if(outcome.needsInput)blockedStep=TaskHelp.read(outcome.text,english)
          finishRead(outcome.text)
        }
        OnScreenStage.Outcome.ShowPage->{
          val goal=phase.goal
          val show=ClockPage.show(this@ClickService,goal.app.packageId,goal.destination)
            ?:return stop("未找到可用的时钟页面入口。")
          if(page==null || reading!=null || !current() || status.paused || locked() ||
            BackgroundService.live!=null || visibleTree(goal.app.packageId)?.page!=page)
            return stop("页面已变更，操作已停止。")
          status.update(if(english)"Trying another route" else "换一个入口")
          if(!retries.take())return stop(PageProgress.limit(english))
          startActivity(show.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
          events.retry("no_match")
          phase.dispatchedShow()
          progressAt=now
          again(380)
        }
        OnScreenStage.Outcome.NewEntry->{
          if(page==null)return stop("无法核实计算器页面，已停止。")
          if(!newEntry(Display.DEFAULT_DISPLAY,page,visibleTree(page.app))){
            val tail=goals.drop(results.size+1)
            if(locked() || BackgroundService.live!=null ||
                !phase.safeFallback(page,visibleTree(page.app)?.page,tail))return stop(phase.preserved())
            events.add("calculate_local",target=phase.goal.app.title)
            return advance(phase.preserved(),verified=false)
          }
          progressAt=now
          again(280)
        }
        is OnScreenStage.Outcome.Done->{
          val math=phase.math
          if(page!=null && math?.submitted==true)rememberMath(Display.DEFAULT_DISPLAY,page,math.goal)
          events.add(when {
            math!=null->"calculate"
            phase.goal.inspect->"inspect"
            phase.goal.destination=="open"->"open"
            else->"navigate"
          },if(outcome.verified)"done" else "failed",phase.goal.app.title,
            reason=if(outcome.verified)"" else "unverified")
          named?.run?.let{run->run.approvedIdentity?.let{choice->
            PhoneHost.get(this@ClickService).rememberLookup(report,run.app.packageId,run.memoryTarget,choice)
          }}
          advance(outcome.text,outcome.verified)
        }
        is OnScreenStage.Outcome.Act->{
          if(phase.replans>beforeReplan){
            if(!retries.take())return stop(PageProgress.limit(english))
            events.retry("no_match")
            status.update(if(english)"Trying another route" else "换一个入口")
          }
          if(page==null || reading!=null && (!TaskAccess(this@ClickService).valid(ticket) ||
              !reading.allowed(page,outcome.decision)))
            return finishRead("页面已变更，操作已停止。")
          val dispatch=applyVisible(page,outcome.decision,reading)
          events.dispatched(outcome.decision,phase.goal.app.title,dispatch)
          if(dispatch==PageDispatch.STALE && reading!=null && current() && !status.paused && authorizedRead() &&
             reading.discarded(outcome.decision,page)){
            events.retry("stale_content")
            status.update(if(english)"Page changed. Checking again" else "页面已更新，正在重新核对")
            progressAt=now
            return again(170)
          }
          if(!dispatch.attempted || reading==null && dispatch!=PageDispatch.ISSUED)
            return finishRead("未能安全执行这一步，已停止。")
          reading?.dispatched(page,outcome.decision,dispatch)
          progressAt=now
          again(reading?.nextReadMs?:240L)
        }
      }
    }
  }

  private fun safeSearchEditor(node:AccessibilityNodeInfo)=Build.VERSION.SDK_INT<30 ||
    node.actionList.all{it.id!=AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id ||
      VisibleNavigation.canEditSearch(it.label?.toString())}

  private fun searchAction(node:AccessibilityNodeInfo):String {
    if(Build.VERSION.SDK_INT<30 || !node.isFocused || !node.isEditable || node.isShowingHintText)return ""
    val action=node.actionList.singleOrNull{it.id==AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id}
    return action?.label?.toString()?.trim()?.takeIf(VisibleNavigation::searchAction).orEmpty()
  }

  /** Focus the existing public results field, never type or press IME here. */
  private fun expandSearch(node:AccessibilityNodeInfo,expected:Control):PageDispatch =
    if(!node.isFocused && node.isEditable && node.isClickable && !node.isContextClickable &&
      !node.isShowingHintText && node.text?.toString()==expected.context && safeSearchEditor(node) &&
      node.actionList.any{it.id==AccessibilityNodeInfo.ACTION_CLICK})
        PageDispatch.request{node.performAction(AccessibilityNodeInfo.ACTION_CLICK)} else PageDispatch.BLOCKED

  private fun applyVisible(seen:ObservedPage,d:Decision,reading:VisibleReader?):PageDispatch{
    val query=reading?.query
    val expected=seen.nodes.singleOrNull{it.id==d.id}?:return PageDispatch.BLOCKED
    if(expected.horizontalScroll)return runCatching{
      horizontal(Display.DEFAULT_DISPLAY,seen,d,expected,visibleRun?.request.orEmpty(),reading)
    }.getOrElse{AgentTiming.HORIZONTAL_EXCEPTION.mark();PageDispatch.BLOCKED}
    val fresh=visibleTree(seen.app)?:return PageDispatch.BLOCKED
    if(!fresh.page.stillApplies(seen,d) || expected !in fresh.page.nodes || !fresh.page.safeRoute(seen,d) ||
       fresh.page.actionState!=seen.actionState && reading?.stableDispatch(seen,fresh.page,d)!=true)
      return PageDispatch.stale(seen,fresh.page)
    val node=fresh.targets[d.id]?:return PageDispatch.BLOCKED
    if(reading!=null){
      val run=visibleRun?:return PageDispatch.BLOCKED
      if(!PostNavigation.editorRoute(seen,fresh.page,d,run.request))return PageDispatch.BLOCKED
      if(!reading.allowed(fresh.page,d))return PageDispatch.BLOCKED
    }
    val press=d.type=="tap" && expected.kind=="search" && expected.imeSearch.isNotEmpty()
    val activate=d.type=="tap" && reading!=null && query==null && expected.kind=="search" &&
      visibleRun?.let{PostResultPage.activate(fresh.page,expected,it.request)}==true
    val submit=VisibleNavigation.submitButton(seen,d) || VisibleNavigation.submitButton(fresh.page,d)
    if(submit && reading!=null && (query==null || query.spent))return PageDispatch.BLOCKED
    if(!node.refresh())return PageDispatch.stale(seen,fresh.page)
    if(node.windowId!=seen.window || !node.isEnabled || !node.isVisibleToUser ||
       node.packageName?.toString()!=seen.app || node.isPassword || node.isEditable && d.type!="type" && !press && !activate ||
       (Build.VERSION.SDK_INT>=34 && node.isAccessibilityDataSensitive) || locked() ||
       rootInActiveWindow?.windowId!=seen.window || BackgroundService.live!=null ||
       notice?.previewing==true)return PageDispatch.BLOCKED
    if(query!=null){
      val run=visibleRun?:return PageDispatch.BLOCKED
      val form=fresh.page.nodes.singleOrNull{query.matches(fresh.page,it)}
      if(submit && form==null)return PageDispatch.BLOCKED
      if(form!=null){
        val actual=fresh.targets[form.id]?:return PageDispatch.BLOCKED
        if(run.entered!=actual || !actual.refresh() || actual.text?.toString()!=form.context ||
          !actual.isEnabled || !actual.isVisibleToUser || !actual.isEditable || actual.isPassword ||
          actual.windowId!=seen.window || actual.packageName?.toString()!=seen.app ||
          Build.VERSION.SDK_INT>=34 && actual.isAccessibilityDataSensitive)return PageDispatch.BLOCKED
      }
      val retain=if(press || submit)PublicQuery.supports(seen.app,run.request)
        else VisibleNavigation.keepsEditor(fresh.page,d,run.request,query)
      if(form==null || !retain)run.entered=null
    }
    if(activate){
      val run=visibleRun?:return PageDispatch.BLOCKED
      if(run.ticket.sharing.isEmpty())return PageDispatch.BLOCKED
      return expandSearch(node,expected).also{if(it.attempted)run.entered=node}
    }
    if(press){
      val run=visibleRun?:return PageDispatch.BLOCKED
      if(Build.VERSION.SDK_INT<30 || run.ticket.sharing.isEmpty() || searchAction(node)!=expected.imeSearch ||
        node.text?.toString()!=expected.context || !VisibleNavigation.allowed(fresh.page,d,run.request,query))return PageDispatch.BLOCKED
      return PageDispatch.request{node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)}
    }
    if(d.type=="type"){
      val run=visibleRun?:return PageDispatch.BLOCKED
      if(run.ticket.sharing.isEmpty() || !node.isEditable || !safeSearchEditor(node) || !VisibleNavigation.allowed(fresh.page,d,run.request,query) ||
        node.actionList.none{it.id==AccessibilityNodeInfo.ACTION_SET_TEXT} ||
        (if(expected.context.isEmpty())!node.isShowingHintText && !node.text.isNullOrEmpty()
         else query?.canRefine(fresh.page,run.request)!=true || node.isShowingHintText ||
           node.text?.toString()!=expected.context))return PageDispatch.BLOCKED
      return PageDispatch.request{
        node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,Bundle().apply{
          putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,d.value)
        })
      }.also{run.entered=node}
    }
    reading?.playback?.takeIf{it.allows(seen,d)}?.let{media->
      return play(media,seen,fresh.page,expected,node){
        reading.playbackAllowed() && visibleRun?.authorizedRead()==true && notice?.previewing!=true &&
          rootInActiveWindow?.windowId==seen.window && BackgroundService.live==null
      }
    }
    if(d.type=="scroll"){
      if(node.isCheckable || node.rangeInfo!=null)return PageDispatch.BLOCKED
      val event=scrollEvent(fresh,node,expected)?:return PageDispatch.scrollUnavailable(seen,fresh.page,expected)
      return dispatchScroll(Display.DEFAULT_DISPLAY,seen,fresh.page,expected,node,event,d.amount)
    }
    if(d.type!="tap" || expected.kind!="tap" || !node.isClickable || node.isContextClickable ||
       node.isCheckable && (seen.app !in setOf("com.android.documentsui","com.google.android.documentsui") ||
         expected.selected) || node.actionList.none{it.id==AccessibilityNodeInfo.ACTION_CLICK})return PageDispatch.BLOCKED
    return PageDispatch.request{node.performAction(AccessibilityNodeInfo.ACTION_CLICK)}
  }

  internal fun beginVisible(activity:android.app.Activity,goals:List<OnScreenGoal>,report:PhoneHost.TaskTurn,
                            ticket:SetupTicket,request:String,draft:MessageRequest?=null,sources:TaskSources=TaskSources.NONE):String {
    if(sources.research?.cancelled==true)return "已停止"
    if(locked()){
      sources.research?.cancel()
      return "请在手机解锁后重试"
    }
    if(Looper.myLooper()!=Looper.getMainLooper() || goals.isEmpty() || notice!=null ||
        BackgroundService.live!=null)return "当前无法开始前台操作。"
    if(Build.VERSION.SDK_INT>=30 && activity.display?.displayId!=Display.DEFAULT_DISPLAY)
      return "请在手机主屏重新发送。"
    // stop() clears the previous run's references. Only this ticket can
    // consume the window offered while the assistant covered the app.
    val offered=offeredRead
    stop("",false)
    return try {
      val status=VisibleNotice(this,true)
      notice=status
      val run=VisibleRun(report,goals,epoch,status,ticket,request,draft,sources)
      visibleRun=run
      run.launch(activity,offered)
      ""
    }catch(_:Exception){
      // The host owns a synchronous start failure. Release the reader here,
      // without issuing a second task receipt or cancelling its public read.
      visibleRun?.let{run->
        run.results.research.detach(run.results.research.parallel && !run.authorizedRead())
        run.cancel()
      }
      visibleRun=null
      stop("",false)
      "未能打开目标应用，操作没有开始。"
    }
  }

  fun schedule(display:Int,app:TargetApp,steps:List<String>):Boolean{
    if(BackgroundService.live!=null || visibleRun!=null)return false
    if(steps.size !in 1..6||steps.any{!valid(it)}||!permitted(app.packageId)||locked())return false
    stop("旧任务已结束",false)
    val token=epoch
    val status=VisibleNotice(this,false)
    notice=status
    lastResult="任务正在执行，可从任务通知停止"
    fun run(index:Int, attempts:Int){
      if(token!=epoch)return
      if(index==steps.size)return stop("已完成 "+steps.size+" 步",completed=true)
      if(locked() || display!=0)return stop("设备锁定或当前操作无效")
      val name=steps[index]
      status.update("执行中","${index+1}/${steps.size}")
      main.postDelayed({
        if(token!=epoch)return@postDelayed
        if(locked())return@postDelayed stop("设备已锁定")
        if(status.previewing)return@postDelayed run(index,attempts)
        val root=runCatching{windowRoot(display,app.packageId)}.getOrNull()
        if(root==null && (index>0||attempts>=3))return@postDelayed stop("目标应用已离开，任务已停止")
        val node=runCatching{root?.let{target(it,app.packageId,name)}}.getOrNull()
        if(node==null){
          if(attempts<8)run(index,attempts+1) else stop("找不到唯一可点击的「$name」")
        }else if(node.refresh()&&node.packageName?.toString()==app.packageId&&node.isEnabled&&node.isVisibleToUser&&
          node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) run(index+1,0)
        else stop("目标失效，未继续点击")
      },if(attempts==0)1900L else 600L)
    }
    run(0,0)
    return true
  }
}
