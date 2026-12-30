package app.kivio.agent

import android.os.Build
import android.os.Handler
import android.os.Looper
import app.kivio.agent.OnScreenStage.Outcome
import kotlin.concurrent.thread
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** One app and one requested objective at a time. A read is tied to the
 * visible service, the request, the provider and a specific focused window.
 * Only the main thread calls observe(), changes the proof or performs input.
 */
internal class VisibleReader(
  private val service:ClickService,
  private val goal:OnScreenGoal,
  private val request:String,
  private val ticket:SetupTicket,
  private val research:DeviceResearch,
  private val events:RunTrace,
  retries:PageProgress.Retries,
  private val report:PhoneHost.TaskTurn,
  multipleGoals:Boolean,
  private val ready:()->Unit,
  private val livePage:()->ObservedPage?
) {
  private val host=PhoneHost.get(service)
  private val access=TaskAccess(service)
  private val app=goal.app
  private val scope=listOf(app)
  private val boundTarget=research.sources.subject?.takeIf{
    !multipleGoals && goal.inspect && goal.lookup==null
  }?.let{SearchSubject.bind(it,ticket.profile,request,app)}
  private val subject=research.sources.subject?.takeIf{boundTarget!=null}
  private val main=Handler(Looper.getMainLooper())
  private val proof=TaskEvidence().apply{
    val objective=if(goal.lookup==null)PostEvidence.objective(app,goal.objective,request) else goal.objective
    start(listOf(TaskEvidence.Item(app,objective,lookup=goal.lookup,coverage=goal.coverage,request=request,
      scope=goal.objective.takeIf{multipleGoals})),host.readUpdate(report,request),
      boundTarget?.takeUnless{it.playback})
  }
  private var named:LookupRun?=null
  fun bindLookup(run:LookupRun,page:ObservedPage):Boolean{
    if(!proof.bindLookup(run,page))return false
    named=run
    return true
  }
  private val memory=TaskMemory()
  val playback get()=proof.playback
  fun playbackAllowed()=subject!=null && playback?.subject===subject &&
    permit() && host.visibleConfiguration(ticket)!=null && host.ownsLookup(report) && !research.interrupted
  fun allowed(page:ObservedPage,d:Decision)=VisibleNavigation.allowed(page,d,request,query) ||
    playback?.allows(page,d)==true && playbackAllowed()
  private val watch=LoopWatch()
  private val arrival=ContentArrival()
  private val focus=VisibleReadFocus()
  private val settle=VisiblePostSettle()
  private val postFrameRetry=PublicPostFrame.Retry()
  private var earlyRead:NativeRead.Recheck?=null
  var nextReadMs=NativeRead.Recheck.VISIBLE
    private set
  private var treeAction=false
  private fun post(page:ObservedPage)=named==null && PostNavigation.supports(page) &&
    proof.awaitingPost(app) && PostExcerpt.scoped(page,request)
  fun covered(){
    focus.cover()
    earlyRead=null
    settlingPage=null
    settle.reset()
    treeAction=false
  }
  fun leftDuringPreview(owner:String?)=focus.leftDuringPreview(owner,app.packageId)
  private val log=ArrayDeque<String>()
  private var last:Int?=null
  var query:VisibleQuery?=null
    private set
  private var waitFor:PageDispatch.Pending?=null
  private var staleBeforeDispatch=0
  @Volatile private var planner:AgentPlanner?=null
  private var planning:ObservedPage?=null
  private var received:Reply?=null
  private var imageNext=false
  private var stale=0
  private var failures=0
  private var retryAt=0L
  private data class Reply(val page:ObservedPage, val decision:Decision?, val visual:String, val failure:Throwable?,
                           val sameFrameWithoutReader:Boolean=false,val missingCapture:Boolean=false,val pixelsUsed:Boolean=false,
                           val publicReading:Boolean=false,val turn:LookupTurn?=null,val read:PublicReadSession?=null)
  val busy get()=planner!=null || android.os.SystemClock.elapsedRealtime()<retryAt
  // A retry timer, a reply waiting for validation, an explicit screenshot,
  // and an outstanding action all still require a normal full observation.
  val waitingForModel get()=planner!=null && planning!=null && received==null && retryAt==0L &&
    waitFor==null && query==null && named==null && goal.lookup==null && !imageNext &&
    ticket.profile!=OFFLINE
  val status get()=when{
    retryAt>0L ->"重新连接"
    imageNext ->"分析画面"
    busy ->"判断下一步"
    else->"核对结果"
  }
  private val readOwner=Any()
  private var pageProgress=PageProgress(readOwner,retries)
  private val reentry=PostEditorTransition()
  private var settlingPage:ObservedPage?=null
  private var waitedRoute:Int?=null
  private fun stableRoute(before:ObservedPage,now:ObservedPage,d:Decision)=
    if(post(now))VisiblePostSettle.stableRoute(before,now,d,request,query)
    else named==null && proof.stableReadRoute(app,before,now,d,request)
  fun stableDispatch(before:ObservedPage,now:ObservedPage,d:Decision)=treeAction && stableRoute(before,now,d)
  fun discarded(d:Decision,page:ObservedPage):Boolean{
    if(named!=null || !permit() || ++staleBeforeDispatch>3 ||
       !pageProgress.retryDispatch(d,page.takeIf{d.type=="scroll" && proof.stableReadScope(app,it,it)}))return false
    settle.reset(seek=true)
    treeAction=false
    arrival.clear()
    last=null
    return true
  }
  private fun readScroll(page:ObservedPage,d:Decision)=if(d.type=="scroll" && named==null && goal.inspect)
    VisibleNavigation.readScroll(page,d) else null
  fun dispatched(page:ObservedPage,d:Decision,result:PageDispatch):String?{
    check(result.attempted)
    waitedRoute=null
    staleBeforeDispatch=0
    treeAction=false
    settle.reset(d.type)
    nextReadMs=if(d.type=="scroll" && page.nodes.any{it.id==d.id && it.listSwipe})ListSwipe.settle
      else if(d.smallScroll && page.nodes.any{it.id==d.id && it.shortSwipe})StripSwipe.settleFor(d.amount)
      else if(post(page))when(d.type){"type"->100L;"tap"->110L;"scroll"->140L;else->240L} else 240L
    val scroll=readScroll(page,d)
    watch.accept(VisibleNavigation.routeState(page,d,request,query,scroll),d,scroll,page)
    waitFor=PageDispatch.Pending(page,d,result,android.os.SystemClock.elapsedRealtime())
    if(named!=null || !proof.awaitingPost(app))return null
    if(result==PageDispatch.UNKNOWN){
      pageProgress.searches.unconfirmed(page,d,request)
      return null
    }
    return if(d.type=="type")d.value.takeIf{PostNavigation.safe(page) &&
      PublicQuery.supports(page.app,request) && PublicQuery.allowed(page.app,request,it) &&
      !ScreenPrivacy.sensitiveCaption.containsMatchIn(it)}
      else pageProgress.searches.sent(page,d,request)?.also{events.postSubmitted(app.title,it)}
  }
  fun postReport(english:Boolean)=proof.surveyReport(english)?:pageProgress.searches.report(english)
  fun suspendObservation()=endObservation(true)
  private fun endObservation(pausing:Boolean){
    pageProgress=if(pausing && named==null && proof.awaitingPost(app))pageProgress.afterPause(readOwner)
      else if(pausing)pageProgress.anotherPage() else PageProgress()
    reentry.clear()
    settle.reset()
    settlingPage=null
    earlyRead=null
    treeAction=false
    arrival.clear()
    query=null
    last=null
    val client=planner
    planner=null
    client?.cancel()
    planning=null
    received=null
    retryAt=0
    imageNext=false
  }
  fun cancel(){
    endObservation(false)
    waitFor=null
    memory.clear()
    proof.clear()
    log.clear()
  }
  // The watchdog rechecks the same live grant as observe(). Provider
  // configuration is still revalidated before image sharing and at reply.
  fun permit()=ticket.profile.isNotBlank() && app.packageId in ticket.visibleApps &&
    access.valid(ticket)
  private fun cleanImage(page:ObservedPage)= Build.VERSION.SDK_INT>=34 && ticket.sharing=="image" &&
    !ScreenPrivacy.shouldHideImage(page)
  private fun record(note:String) {
    if(log.size>=10)log.removeFirst()
    log.addLast(note)
  }

  @JvmOverloads fun observe(observed:ObservedPage?,enteredId:Int?,bindSearch:(Int)->Boolean={false}):Outcome{
    nextReadMs=NativeRead.Recheck.VISIBLE
    treeAction=false
    if(!permit())return Outcome.Stop("读取授权已变更，已停止。")
    if(research.sources.subject?.playback==true && playback==null &&
       !proof.bindPlayback(app,subject,ticket.profile))return Outcome.Stop("播放目标已变化，已停止。")
    if(playback!=null && !playbackAllowed())return Outcome.Stop("播放授权已变化，已停止。")
    if(observed==null){
      earlyRead=null
      settlingPage=null
      val pending=waitFor
      if(focus.initial && pending==null && last==null)return Outcome.Wait
      val owner=service.rootInActiveWindow
      val now=android.os.SystemClock.elapsedRealtime()
      if(focus.waitForFocus(owner?.packageName?.toString(),app.packageId,now))return Outcome.Wait
      if(pending!=null && named==null &&
         pending.waitForRoot(owner!=null,now))return Outcome.Wait
      return Outcome.Stop("已离开目标应用，查阅已停止。")
    }
    val page=query?.takeIf{named==null && proof.awaitingPost(app) && it.confirmed(observed,enteredId)}
      ?.readable(observed,request)?:observed
    fun retryLimit()=Outcome.Stop(PageProgress.limit(service.englishUi()),missingPost=post(page))
    if(page.blocked || page.app!=app.packageId)return Outcome.Stop("页面含有敏感内容或已切换，已停止。")
    if(!pageProgress.acceptsRetry(page)){
      AgentTiming.HORIZONTAL_STOP.mark()
      return Outcome.Stop("目标窗口或输入状态已变化，查阅已停止。")
    }
    if(goal.lookup!=null && named?.valid(page)!=true)return Outcome.Stop("当前查阅目标已变化。")
    if(planning?.window?.let{it!=page.window}==true)return Outcome.Stop("目标窗口已切换，已停止。")
    if(waitFor==null && (page.hasDraft || page.hasEditor || query?.confirmed(page,enteredId)==false))query=null
    if(focus.settling(planning!=null || received!=null)){
      settle.reset()
      return Outcome.Wait
    }
    if(busy)return Outcome.Wait
    playback?.takeIf{it.attempted}?.let{media->
      val now=android.os.SystemClock.elapsedRealtime()
      media.observeAudio(runCatching{service.getSystemService(android.media.AudioManager::class.java).isMusicActive}.getOrDefault(false))
      if(proof.verifyPlayback(app,page,now)){
        events.observed("tap",app.title,true)
        return Outcome.Done(media.result(service.englishUi()))
      }
      if(media.expired(now)){
        events.observed("tap",app.title,false)
        return Outcome.Stop(media.missing(service.englishUi()))
      }
      nextReadMs=250L
      return Outcome.Wait
    }
    retryAt=0
    val early=earlyRead
    earlyRead=null
    if(early!=null){
      val left=early.remaining(settlingPage,page,android.os.SystemClock.elapsedRealtime())
      if(left>0L){
        // Keep the original comparison pair. Only the early timer is
        // consumed. The ordinary settle path still handles a changed view.
        nextReadMs=left
        return Outcome.Wait
      }
    }
    val waiting=waitFor
    var changedForRead=false
    if(waiting!=null){
      val edit=if(waiting.step.type=="type")VisibleQuery(waiting.page,waiting.step,query) else null
      if(edit!=null && waiting.page.window!=page.window)return Outcome.Stop("搜索窗口已切换，已停止。")
      val activated=PostResultPage.activated(waiting.page,waiting.step,page)
      val changed=if(edit!=null)!page.hasDraft && !page.hasEditor && edit.confirmed(page,enteredId)
        else activated || page.changedSince(waiting.page,waiting.step)
      val newContent=!changed && arrival.afterTap(waiting.page,waiting.step,page)
      val elapsed=waiting.elapsed(android.os.SystemClock.elapsedRealtime())
      if(edit!=null && !changed){
        if(elapsed<2200L)return Outcome.Wait
        events.observed(waiting.step.type,app.title,false)
        if(named==null && proof.awaitingPost(app) &&
           pageProgress.editMiss(waiting.page,waiting.step,page,request,enteredId)){
          events.retry("no_change")
          query=null
          waitFor=null
          arrival.clear()
          last=null
          return Outcome.Wait
        }
        return Outcome.Stop(if(service.englishUi())"The search field did not confirm the text. I didn't enter it again."
          else "没有核实搜索框中的文字，未重复输入。",true)
      }
      if(!changed && !newContent && elapsed<1500L)return Outcome.Wait
      val target=waiting.page.nodes.singleOrNull{it.id==waiting.step.id}
      // Keep only the receipt for this task's exact editor. A submitted
      // query has spent its search key and may offer a different query.
      val pressed=waiting.step.type=="tap" && target?.kind=="search" && target.imeSearch.isNotBlank() ||
        VisibleNavigation.submitButton(waiting.page,waiting.step)
      val submitted=if(pressed)
        query?.submitted()?.takeIf{it.confirmed(page,enteredId)} else null
      val retained=query?.takeIf{
        VisibleNavigation.keepsEditor(waiting.page,waiting.step,request,it) &&
          it.canRefine(page,request) && it.confirmed(page,enteredId)
      }
      if(!changed && !newContent){
        if(submitted?.canRefine(page,request)==true){
          if(!pageProgress.searchMiss(waiting.uncertain))return retryLimit()
        }
        else if(pressed){
          if(elapsed<2200L)return Outcome.Wait
          if(!post(page) || !VisiblePostSettle.lostField(waiting.page,page,waiting.step,request,query,pageProgress.searches)){
            events.observed(waiting.step.type,app.title,false)
            return Outcome.Stop(if(service.englishUi())"No new search result was verified. The query wasn't resubmitted."
              else "未见可核对的新结果，未重复提交搜索。",true)
          }
          if(!pageProgress.searchMiss(waiting.uncertain))return retryLimit()
          reentry.clear()
          settle.reset(seek=true)
        }
        else if(!(named==null && goal.inspect && !waiting.uncertain && permit() && host.ownsLookup(report) &&
            !research.interrupted && pageProgress.reobserveScroll(waiting.page,waiting.step,page)) &&
          !pageProgress.unchanged(waiting.page,waiting.step,page,retained) &&
          !(post(page) && VisiblePostSettle.stableRoute(waiting.page,page,waiting.step,request,query) &&
            pageProgress.stalledEntry(page,waiting.step,request))){
          if(elapsed<2400L)return Outcome.Wait
          events.observed(waiting.step.type,app.title,false)
          return Outcome.Stop(if(service.englishUi())"No change was verified. I did not repeat the action."
            else "没有核实页面变化，未重复操作。",true)
        }
      }
      arrival.clear()
      changedForRead=changed
      val publicTerm=if(edit!=null && changed && named==null && proof.awaitingPost(app))
        pageProgress.searches.sent(waiting.page,waiting.step,request) else null
      events.observed(waiting.step.type,app.title,changed || newContent,publicTerm)
      if((changed || newContent) && !waiting.uncertain && named==null && !proof.awaitingPost(app)){
        val move=when(waiting.step.type){
          "tap"->"tap"
          "scroll"->waiting.page.nodes.singleOrNull{it.id==waiting.step.id}?.kind
          else->null
        }
        if(move!=null)host.readMove(report,app.packageId,move,
          if(move=="tap")waiting.page.nodes.navigationAnchors()[waiting.step.id] else null)
      }
      if(!changed && !newContent)events.retry(if(pressed)"no_results" else "no_change")
      if(changed || newContent)pageProgress.progressed(waiting.page,waiting.step,page,
        confirmedRead=changed && !waiting.uncertain && waiting.step.type=="tap" && named==null && goal.inspect &&
          proof.stableReadScope(app,waiting.page,waiting.page) && proof.stableReadScope(app,page,page))
      val reopened=if(named==null && proof.awaitingPost(app) && (changed || newContent))
        reentry.after(waiting.page,waiting.step,page,request,query)?.takeIf{q->
          page.nodes.singleOrNull{q.matches(page,it)}?.let{(!activated || enteredId==it.id) && bindSearch(it.id)}==true
        } else null
      query=edit?:submitted?:retained?:reopened
      record(if(waiting.uncertain && pressed)"搜索操作未获系统确认，请核对当前结果，勿重复提交"
        else if(!changed && !newContent && pressed)"已提交搜索，未见新结果，请换词或换入口核对"
        else if(!changed && !newContent)"刚才的导航没有带来新内容，尝试其他路径"
        else if(newContent)"已点击控件，正在核对新内容" else when(waiting.step.type){
        "scroll"->"已滚动"
        "type"->"已输入搜索词"
        else->if(pressed)"已搜索" else "已打开 "+target?.label.orEmpty().take(32)
      })
      waitFor=null
      last=null
    }
    val reply=received
    if(reply!=null){
      received=null
      planning=null
      imageNext=false
      if(host.visibleConfiguration(ticket)==null)return Outcome.Stop("当前模型或权限已更改。")
      val proposed=reply.decision
      // Preview is read-only. Retain the verified editor and past attempts,
      // but never dispatch an old action on a changed page after it closes.
      val recheck=focus.takeRecheck()
      if(recheck && reply.missingCapture){
        last=null
        return Outcome.Wait
      }
      if(!recheck && named==null && proof.awaitingPost(app) && permit() && host.ownsLookup(report) && !research.interrupted){
        pageProgress.observeResults(reply.page,page,request,service.englishUi(),events)
        reply.read?.observe(reply.page,page)
        if(proposed?.type!="done")proof.record(app,reply.page,page)
      }
      val turn=reply.turn
      fun recover(reason:LookupProgress.GapReason):Outcome?{
        val owned=turn!=null && named==null && !recheck && goal.inspect && permit() &&
          host.ownsLookup(report) && !research.interrupted
        val next=pageProgress.recoverRead(turn,boundTarget,request,reply.page,page,reason,proof,events,owned){
          !reply.pixelsUsed && cleanImage(page)
        }?:return null
        if(next.route==PageProgress.Recovery.UNVERIFIED)return Outcome.Stop(
          playback?.missing(service.englishUi())?:proof.unverified(service.englishUi()))
        imageNext=next.route==PageProgress.Recovery.IMAGE
        last=if(imageNext)page.actionState else null
        record(next.hint)
        return Outcome.Wait
      }
      if(proposed==null){
        if(reply.failure is PageProgress.Rejected){
          recover(LookupProgress.GapReason.REJECTED)?.let{return it}
          if(!pageProgress.repair(reply.failure))return Outcome.Stop(pageProgress.rejectionMessage(service.englishUi()),
            true,missingPost=post(page))
          events.retry("unverified")
          last=null
          return Outcome.Wait
        }
        if(turn!=null && reply.failure is DecisionError && reply.failure.retryable &&
           !pageProgress.lookup.retryModel(turn,page))return Outcome.Stop(reply.failure.message?:"模型请求失败，未继续操作。")
        val wait=observationDelay(reply.failure,failures,readOnly=named==null && !recheck && !reply.pixelsUsed &&
          !page.hasDraft && !page.hasEditor && proof.stableReadScope(app,reply.page,page))
        if(wait!=null || (reply.failure==null && failures==0)){
          // Read a fresh tree after backoff. Never replay an input or reuse a captured image.
          if(!pageProgress.retry())return retryLimit()
          failures++
          events.retry(checkReason(reply.failure))
          retryAt=android.os.SystemClock.elapsedRealtime()+(wait ?: 240L)
          return Outcome.Wait
        }
        return Outcome.Stop((reply.failure as? DecisionError)?.message ?: "未取得可靠的下一步，已停止。")
      }
      failures=0
      val before=reply.page
      val treeOnly=!recheck && !reply.pixelsUsed && reply.visual.isEmpty() && !reply.sameFrameWithoutReader
      val ordinary=named==null && !recheck && (treeOnly || reply.publicReading)
      val verbatim=if(ordinary)proof.verbatimRead(app,before,page,proposed) else null
      val d=verbatim?:proposed
      if(turn!=null && d.type in setOf("tap","scroll","type") &&
         (recheck || !pageProgress.lookup.claim(turn,boundTarget,request,before,page,d))){
        if(!pageProgress.retry())return retryLimit()
        events.retry("stale_content")
        last=null
        return Outcome.Wait
      }
      val movingRoute=treeOnly && page.actionState!=before.actionState && stableRoute(before,page,d)
      val changed=!page.stillApplies(before,d) || page.actionState!=before.actionState && !movingRoute
      // Automatic OCR can accompany an answer proved entirely by native
      // records. Never reuse its pixels, a requested image or an action.
      val nativeResult=reply.visual.isEmpty() && !reply.sameFrameWithoutReader
      val sameRead=changed && ordinary && (verbatim!=null || proof.missingReadChecks(app,before,page,d) ||
        treeOnly && (proof.stableReadControl(app,before,page,d) || proof.stablePostResult(app,before,page,d)) ||
        nativeResult && proof.stableReadResult(app,before,page,d))
      if(recheck && page!=before || changed && !sameRead ||
        (verbatim==null && !nativeResult && (!cleanImage(page)||page.text!=before.text))){
        if(++stale>3)return Outcome.Stop("页面持续变化，已停止。",missingPost=post(page))
        if(!pageProgress.retry())return retryLimit()
        events.retry("stale_content")
        pageProgress.discarded(d)
        proof.readRetryHint(app,before,page,d)?.let(::record)
        settle.reset(seek=true)
        last=null
        return Outcome.Wait
      }
      if(named!=null && d.type in setOf("type","tap","open"))return Outcome.Stop("只允许查看已核对的条目。")
      playback?.takeIf{d.type=="done"}?.let{media->
        recover(LookupProgress.GapReason.MISSING_EVIDENCE)?.let{return it}
        if(!pageProgress.inconclusive(proof.review()))return Outcome.Stop(media.missing(service.englishUi()))
        events.retry("unverified")
        record(MediaPlayback.HINT)
        last=null
        return Outcome.Wait
      }
      if(d.reason==LocalPageRead.EXCERPT){
        if(proof.acceptExcerpt(app,before,page,d))return Outcome.Done(d.value)
        if(++stale>3)return Outcome.Stop("页面内容持续变化，已停止。")
        if(!pageProgress.retry())return retryLimit()
        events.retry("stale_content")
        last=null
        return Outcome.Wait
      }
      stale=0
      if(named!=null && d.type=="done")proof.acceptLookup(app,before,page,d,reply.visual)
      else if(named==null && (d.checks.isNotEmpty() || proof.surveyPending || pageProgress.points.active() ||
          !recheck && reply.read!=null && d.type=="done" && permit() && host.ownsLookup(report) && !research.interrupted))
        proof.acceptDecision(app,before,page,d,memory.read(scope,before),if(verbatim==null)reply.visual else "",pageProgress.points)
      when(d.type) {
        "done"->{
          val review=proof.review(d.value)
          if(review.missing.isEmpty()){
            events.verifiedRead(d.requestsImage,d.imageBrief)
            return Outcome.Done(proof.verifiedAnswer(d.value,service.englishUi()))
          }
          if(!recheck && reply.read!=null && permit() && host.ownsLookup(report) && !research.interrupted &&
              reply.read.propose(d,page)){
            last=null
            return Outcome.Wait
          }
          if(d.reason=="vision"){
            val english=service.englishUi()
            val note=proof.provisionalImage(d,reply.sameFrameWithoutReader,english)
            if(note!=null)return Outcome.Stop(note)
          }
          recover(LookupProgress.GapReason.MISSING_EVIDENCE)?.let{return it}
          if(!pageProgress.inconclusive(review))return Outcome.Stop(proof.unverified(service.englishUi()),
            missingPost=proof.awaitingPost(app) && PostNavigation.safe(page))
          events.retry("unverified")
          record(proof.targetGap()?:if(proof.surveyPending)"请根据 evidenceGap 补齐独立来源。换词、查看其他结果或更正无依据的推断。"
            else "缺少可核实的依据，请引用当前可见的条目或实际文字。")
        }
        "ask"->{
          // An empty tree or an earlier image does not end a read-only task.
          // Recheck eligibility against the current page before requesting pixels.
          val readOnlyFrame=goal.inspect && named==null && !proof.awaitingPost(app) &&
            !page.hasEditor && !page.hasDraft && cleanImage(page)
          pageProgress.lookupGap(d)?.let{gap->recover(gap)?.let{return it}}
          when(pageProgress.resolveAsk(d,readOnlyFrame)){
            PageProgress.Recovery.IMAGE->{
              last=page.actionState
              imageNext=true
            }
            PageProgress.Recovery.ALTERNATIVE->{
              if(d.reason==PostNavigation.GAP && post(page))settle.reset(seek=true)
              last=null
            }
            PageProgress.Recovery.ANSWERED,PageProgress.Recovery.UNVERIFIED->
              return Outcome.Stop(proof.unverified(service.englishUi()))
            PageProgress.Recovery.ASK->{
              if(d.reason==PostNavigation.GAP && named==null && proof.awaitingPost(app) &&
                 PostNavigation.safe(page) && PublicQuery.supports(page.app,request))
                return Outcome.Stop(postReport(service.englishUi()),missingPost=true)
              return Outcome.Stop(d.value.ifBlank{"请补充查找位置。"},true)
            }
          }
          events.retry("unverified")
          return Outcome.Wait
        }
        "look"->{
          if(!cleanImage(page) || !watch.accept(proof.readLoopState(app,page,d),d))return Outcome.Stop("无法安全查看当前画面。")
          // Capture this freshly validated page, never the tree that asked for it.
          last=page.actionState
          imageNext=true
        }
        "wait"->{
          val route=proof.readLoopState(app,page,d)
          if(!watch.accept(route,d)){
            if(named!=null || page.hasDraft || page.hasEditor || waitedRoute==route || !pageProgress.waitMiss())
              return Outcome.Stop("页面没有继续变化。")
            if(proof.stableReadControl(app,page,page,d))waitedRoute=route
            events.retry("no_change")
            last=null
            return Outcome.Wait
          }
        }
        else->{
          if(!allowed(page,d) ||
             page.nodes.any{it.id==d.id && it.horizontalScroll} &&
               (named!=null || !goal.inspect || !proof.stableReadScope(app,page,page)))
            return Outcome.Stop("没有找到可安全操作的控件。")
          val scroll=readScroll(page,d)
          if(!watch.permits(VisibleNavigation.routeState(page,d,request,query,scroll),d,scroll,page)){
            if(scroll!=null && pageProgress.stalledScroll(scroll) ||
               named==null && proof.awaitingPost(app) && pageProgress.stalledEntry(page,d,request)){
              events.retry("no_change")
              last=null
              return Outcome.Wait
            }
            return Outcome.Stop("没有找到可安全操作的控件。")
          }
          memory.remember(app,before)
          if(!proof.awaitingPost(app))proof.record(app,before,page)
          treeAction=treeOnly
          return Outcome.Act(d)
        }
      }
    }
    val publicPost=post(page)
    val prior=settlingPage
    settlingPage=null
    val movingRead=!publicPost && named==null && !imageNext && last!=null &&
      prior!=null && prior!=page && page.sameReadSurface(prior)
    if(publicPost && !imageNext){
      nextReadMs=settle.delay(page,android.os.SystemClock.elapsedRealtime())
      last=page.actionState
      if(nextReadMs>0)return Outcome.Wait
      nextReadMs=240L
    }else if(last!=page.actionState && !movingRead){
      if(waiting!=null && changedForRead && named==null && goal.inspect && proof.stableReadScope(app,page,page) &&
          proof.stableReadScope(app,waiting.page,waiting.page)){
        earlyRead=NativeRead.Recheck.afterAction(waiting,page,changedForRead,android.os.SystemClock.elapsedRealtime())
        nextReadMs=earlyRead?.delay?:NativeRead.Recheck.VISIBLE
      }
      settlingPage=page
      last=page.actionState
      imageNext=false
      settle.reset()
      return Outcome.Wait
    }
    proof.observe(app,page)
    playback?.let{media->
      if(proof.verifyPlayback(app,page,android.os.SystemClock.elapsedRealtime()))
        return Outcome.Done(media.result(service.englishUi()))
    }
    val moving=movingRead || named==null && (publicPost && settle.moving || stale>0 || staleBeforeDispatch>0 ||
      !publicPost && failures>0)
    last=page.actionState
    settle.reset()
    return decide(page,moving,prior)
  }

  // While awaiting an asynchronous OS screenshot, switching to another
  // window must invalidate that capture before any model request is made.
  private fun validNow(client:AgentPlanner,page:ObservedPage):Boolean{
    if(planner!==client)return false
    val result=CompletableFuture<Boolean>()
    main.post{
      result.complete(runCatching{
        planner===client && permit() && host.visibleConfiguration(ticket)!=null &&
          livePage()?.let{query?.readable(it,request)?:it}==page
      }.getOrDefault(false))
    }
    return runCatching{result.get(1200,TimeUnit.MILLISECONDS)}.getOrDefault(false)
  }

  private fun decide(page:ObservedPage,moving:Boolean,sample:ObservedPage?):Outcome {
    val profile=host.visibleConfiguration(ticket)?:return Outcome.Stop("模型或操作权限已改变。")
    if(profile.optString("id")!=ticket.profile || !permit())return Outcome.Stop("读取授权已改变。")
    val canLook=cleanImage(page)
    if(named==null && proof.awaitingPost(app))query=query?.afterResults(page,request)
    val preferScreen=canLook && ticket.profile!=OFFLINE && named==null && !page.hasDraft && !page.blocked &&
      (subject!=null || goal.inspect)
    val capture=imageNext
    if(capture && !canLook)return Outcome.Stop("无法安全查看当前画面。")
    val client=AgentPlanner(link={ModelLink.current(service)}).apply{if(ticket.profile==OFFLINE)onDevice(host)}
    val live=pageProgress.liveOptions(page)
    val horizontal=named==null && goal.inspect && page.nodes.any{it.horizontalScroll} &&
      proof.stableReadScope(app,page,page)
    val media=playback?.offered(page).orEmpty()
    val alternate=subject!=null && pageProgress.lookup.alternatives(page)
    val controls=pageProgress.options(page).filter{it in live && (horizontal || !it.horizontalScroll) &&
      (!alternate || !it.scrollDirection)}
      .mapNotNull{if(it in media)it else VisibleNavigation.offered(page,it,request,query)}
    // A changing feed can invalidate a screenshot between capture and OCR.
    // Keep explicit image requests exact. Prefer the current accessible
    // controls for navigation when the feed is the only moving part.
    val treeOnly=!capture && !preferScreen && (moving && (named==null && !proof.awaitingPost(app) ||
      controls.any{VisibleNavigation.priority(page.app,it)>0}) ||
      named==null && proof.stableReadScope(app,page,page) && NativeRead.structured(page))
    val exposed=page.copy(nodes=if(named!=null)controls.filter{it.kind in setOf("up","down")}
      else VisibleNavigation.ordered(page.app,controls))
    val trace=if(named!=null)listOfNotNull(named?.context) else log.toList()
    val prior=if(named!=null)emptyList() else memory.read(scope,page)
    val requirements=proof.requirements(scope,if(named==null)null else app)
    val references=proof.plannerReferences(app,page,prior,sample?.takeIf{!capture && named==null && ticket.profile!=OFFLINE})
    planning=page
    planner=client
    val trail=pageProgress
    val postGoal=request.takeIf{named==null && ticket.profile!=OFFLINE && proof.awaitingPost(app) && PostNavigation.supports(page)}
    if(postGoal!=null && permit() && host.ownsLookup(report) && !research.interrupted)
      client.publicRead=proof.publicRead(app,request)
    trail.versionHint=if(named==null && proof.awaitingPost(app))research.postHint(page.app) else null
    trail.postQuery=if(named==null && proof.awaitingPost(app))research.postQuery(page.app) else null
    thread(name="kivio-visible-read"){
      var receipt:TaskRead?=null
      val reply=runCatching{
        val pixels=if(!treeOnly && canLook && Build.VERSION.SDK_INT>=34 && validNow(client,page))
            visibleFrame(service,page.window) else null
        try {
          if(capture && (pixels==null || !validNow(client,page)))
            return@runCatching Reply(page,null,"",DecisionError("未取得当前应用的可靠画面。"),missingCapture=true)
          val initial=PublicPostFrame.inspect(page,postGoal,pixels?.let{
            if(named!=null)ScreenReading.read(it,page.viewport) else trail.frames.read(page,it)
          },capture || preferScreen && pixels!=null)
          val frameView=if(initial.blocked==FrameProtection.CAPTION && pixels!=null &&
              Build.VERSION.SDK_INT>=34 && postFrameRetry.begin(page,postGoal)){
            // Local-only, once per task. Never substitute a display capture
            // for the focused application's window or reuse the first image.
            Thread.sleep(200)
            val fresh=if(validNow(client,page))visibleFrame(service,page.window) else null
            try{
              if(fresh==null || fresh.sameAs(pixels))initial
              else PublicPostFrame.inspect(page,postGoal,ScreenReading.read(fresh,page.viewport),image=false,recheck=true)
            }finally{fresh?.recycle()}
          }else initial
          if(frameView.blocked!=null)throw DecisionError("画面含有受保护内容")
          val reading=frameView.reading
          check(planner===client && (pixels==null || validNow(client,page)))
          val image=frameView.image(pixels?.takeIf{capture || preferScreen})
          val d=client.decide(profile,request,scope,app,exposed,trace,canLook && !frameView.nativeOnly,
            image,prior,
            mapOf(app to goal.objective),requirements,references,foreground=true,reading=reading,trail=trail,
            readHint={host.readHint(report,app.packageId,exposed.nodes.navigationAnchors())},subject=subject,bound=boundTarget,observed=page){withImage->
            check(planner===client && (!withImage || validNow(client,page)))
            main.post{if(planner===client)receipt=TaskRead(events,app.title,withImage)}
          }
          var missing=false
          val needPoint=trail.points.needsFrame(d)
          val needQuote=d.checks.any{!it.retained && it.page==null && it.quote.isNotBlank() &&
            page.text.none{line->line.contains(it.quote,true)}}
          val text=if(!frameView.nativeOnly && pixels!=null && Build.VERSION.SDK_INT>=34 && planner===client &&
              (needPoint || needQuote)){
            val local=if(needQuote)reading?.text?:readImageText(pixels) else null
            if(validNow(client,page)){
              val check=visibleFrame(service,page.window)
              try{
                if(check!=null && pixels.sameAs(check)){
                  if(needPoint)trail.points.confirm(true)
                  missing=needQuote && local==null
                  local.orEmpty()
                }else ""
              }finally{check?.recycle()}
            }else ""
          }else ""
          Reply(page,d,text,null,missing,pixelsUsed=pixels!=null && !frameView.nativeOnly,publicReading=reading?.privateImage==false,
            read=client.publicRead.takeIf{reading?.privateImage!=true})
        } finally{pixels?.recycle()}
      }.getOrElse{e->Reply(page,null,"",e.takeIf{it is DecisionError || it is PageProgress.Rejected})}
      main.post{
        if(planner===client){
          receipt?.finish(reply.decision!=null,reply.failure)
          received=reply.copy(turn=client.lookupTurn)
          planner=null
          ready()
        }
      }
    }
    return Outcome.Wait
  }
}
