package app.kivio.agent

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.view.*
import android.widget.*

/**
 * One preview and one touch policy for chat, the system assistant and the
 * notification. The surface belongs to a specific run, never a package name.
 * It observes the service but cannot start, redirect or own a task.
 */
internal class TaskPreview(
  private val ui:SheetViews,
  private val panel:LinearLayout,
  private val host:ScrollView,
  private val content:LinearLayout,
  val task:BackgroundService,
  private val key:String,
  state:Bundle?,
  private val onClose:()->Unit,
) {
  private var manual=state?.getBoolean("manual")==true
  private var details=state?.getBoolean("details")==true
  private var enlarged=state?.getBoolean("enlarged")?:task.handoff
  private var closing=false
  private var hiding=false
  private var picture:ImageView?=null
  val activity get()=ui.context as? Activity
  val current get()=!closing && !hiding && key==PhoneActions.taskKey && BackgroundService.live===task
  fun hasWindowFocus()=current && panel.isShown && panel.hasWindowFocus() &&
    !ui.context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked

  // The display can scroll on a small window. Its stop action must always
  // stay reachable even while the live orb or the keyboard takes space.
  private val controls=ui.column()
  private val viewport=panel.parent as View
  private val originalWidth=panel.layoutParams.width
  private val splitRow=ui.row()
  private val side=ui.column()
  private val right=ui.column()
  private var bounds:StageLayout?=null
  private val resize=Runnable{
    if(!current || revisionInput?.hasFocus()==true)return@Runnable
    if(measure()!=bounds){
      android.transition.TransitionManager.endTransitions(panel)
      render()
    }
  }
  private val layout=View.OnLayoutChangeListener{_,_,_,_,_,_,_,_,_->
    panel.removeCallbacks(resize)
    panel.postOnAnimation(resize)
  }
  private fun measure():StageLayout{
    val metrics=ui.context.resources.displayMetrics
    val margin=panel.layoutParams as? ViewGroup.MarginLayoutParams
    val width=(viewport.width.takeIf{it>0}?:metrics.widthPixels)-viewport.paddingLeft-
      viewport.paddingRight-(margin?.leftMargin?:0)-(margin?.rightMargin?:0)
    val height=(viewport.height.takeIf{it>0}?:metrics.heightPixels)-viewport.paddingTop-
      viewport.paddingBottom-(margin?.topMargin?:0)-(margin?.bottomMargin?:0)
    return StageLayout.fit(task.spec,(width/metrics.density).toInt(),(height/metrics.density).toInt(),
      !task.needsAccess && !task.protectedPage)
  }
  private fun layoutPanels():StageLayout=with(ui){
    val fit=measure()
    if(fit.split && bounds?.split!=true && !details){
      reading.follow()
      details=true
    }
    bounds=fit
    val target=if(fit.width==fit.sheetWidth)-1 else px(fit.sheetWidth)
    if(panel.layoutParams.width!=target)panel.layoutParams=panel.layoutParams.apply{width=target}
    side.removeAllViews()
    if(fit.split){
      if(splitRow.parent==null){
        panel.removeView(host)
        panel.removeView(controls)
        panel.put(splitRow,fit.rowHeight)
        splitRow.put(side,-1,fit.sideWidth(enlarged))
        splitRow.put(right,-1,0,1f,start=16)
        right.put(host,0,-1,1f)
        right.put(controls)
      }else{
        splitRow.layoutParams=splitRow.layoutParams.apply{height=px(fit.rowHeight)}
        side.layoutParams=side.layoutParams.apply{width=px(fit.sideWidth(enlarged))}
      }
      side.gravity=Gravity.CENTER
    }else if(controls.parent!==panel){
      right.removeAllViews()
      splitRow.removeAllViews()
      panel.removeView(splitRow)
      panel.removeView(host)
      panel.put(host,-2,-1,1f)
      panel.put(controls)
    }
    fit
  }
  fun start(){
    if(!current)return collapse()
    viewport.addOnLayoutChangeListener(layout)
    task.watch(this)
    render()
  }

  fun save(out:Bundle){
    out.putBoolean("manual",manual)
    out.putBoolean("details",details)
    out.putBoolean("enlarged",enlarged)
  }

  fun release(){
    if(closing)return
    closing=true
    steps?.release()
    task.unwatch(this)
    android.transition.TransitionManager.endTransitions(panel)
    viewport.removeOnLayoutChangeListener(layout)
    panel.removeCallbacks(resize)
    right.removeAllViews()
    panel.removeView(splitRow)
    panel.removeView(controls)
    if(host.parent==null)panel.addView(host,LinearLayout.LayoutParams(-1,-2))
    panel.layoutParams=panel.layoutParams.apply{width=originalWidth}
    picture?.animate()?.cancel()
    picture?.setImageDrawable(null)
    backdrop?.animate()?.cancel()
    gestures?.clear()
    feedback?.clear()
  }

  fun collapse(){
    if(closing || hiding)return
    hiding=true
    feedback?.clear()
    // Detach touch ownership immediately. Keep the last authorized frame in
    // place for the hide animation, then clear it in release().
    task.unwatch(this)
    onClose()
  }

  private var dragHeight:Int?=null
  private var resizeFrame:((Int)->Unit)?=null
  internal val large get()=enlarged
  private fun resting(big:Boolean):Int {
    val fit=bounds?:return 0
    if(fit.split || task.needsAccess || task.protectedPage || picture==null || !current)return 0
    return ui.px(fit.frameHeight(big,task.isPaused && !manual))
  }
  fun gripRange():Int=(resting(true)-resting(false)).coerceAtLeast(0)
  fun dragGrip(travel:Int) {
    if(gripRange()<=0)return
    if(dragHeight==null)android.transition.TransitionManager.endTransitions(panel)
    val height=resting(false)+travel
    dragHeight=height
    resizeFrame?.invoke(height)
  }
  fun finishGrip(big:Boolean) {
    if(!current)return
    transition()
    dragHeight=null
    enlarged=big
    render()
  }

  fun back(){
    if(!current)return collapse()
    if (details) {
      steps?.expand(false)
      host.smoothScrollTo(0,0)
    } else if (enlarged) {
      transition()
      enlarged=false
      render()
    }else collapse()
  }
  private fun transition(){
    if(!android.animation.ValueAnimator.areAnimatorsEnabled() || closing)return
    val motion=android.transition.TransitionSet().apply{
      ordering=android.transition.TransitionSet.ORDERING_TOGETHER
      addTransition(android.transition.ChangeBounds())
      addTransition(android.transition.Fade())
      duration=230
      interpolator=android.view.animation.DecelerateInterpolator(1.5f)
    }
    android.transition.TransitionManager.beginDelayedTransition(panel,motion)
  }
  private val reading=StepWindow.Position()
  private var steps:TaskStepsView?=null
  private var loadingMark:DisplayMark?=null
  private var backdrop:LinearLayout?=null
  private var gestures:DisplayGesture?=null
  private var feedback:PreviewFeedback?=null
  private fun heading(task:BackgroundService):String=with(ui){
    when {
      task.isComplete->t("任务完成","Task complete")
      task.protectedPage->t("已隐藏预览","Preview hidden")
      task.mayAuthorize->t("需要你的许可","Permission needed")
      manual->t("已接管","You have control")+" · "+task.submitted
      task.isPaused->stageTitle(task.displayPhase,true)
      task.displayPhase==DisplayPhase.LIVE->stageTitle(task.displayPhase,false)+" · "+task.submitted
      else->stageTitle(task.displayPhase,false)
    }
  }
  private fun refreshFeedback():Boolean{
    val frame=!manual && current && picture?.drawable!=null
    val hint=if(frame)task.visibleHint() else null
    feedback?.refresh(hint,frame)
    // Older offline actions can still have a valid input receipt without a caption.
    return frame && !task.isPaused && !task.isComplete && !task.protectedPage && !task.needsAccess &&
      !task.choosingContact && !task.messaging && !task.handoff && hint?.canMark!=false
  }
  fun agentFocus(bounds:Rect?){
    if(!current || manual)return
    if(bounds!=null)gestures?.clear()
    if(refreshFeedback())feedback?.focus(bounds)
  }
  fun agentGesture(bounds:Rect?,kind:String) {
    if(!current || manual)return
    val received=if(refreshFeedback())bounds else null
    feedback?.dispatched(received,kind)
    if(received==null)gestures?.clear()
    else gestures?.control(received,kind)
  }
  private var takeControl:TextView?=null
  private var pauseControl:TextView?=null
  private var revisionInput:EditText?=null
  // The display, the launcher and the first frame can become ready in three
  // different callbacks. Reserve the positions of the actions on the
  // first layout. Never infer readiness from the app name or a cached frame.
  private fun syncControls(){
    fun enabled(button:TextView?,ready:Boolean){
      if(button==null || button.isEnabled==ready)return
      button.isEnabled=ready
      button.animate().cancel()
      if(ready && button.isLaidOut && android.animation.ValueAnimator.areAnimatorsEnabled())
        button.animate().alpha(1f).setDuration(145).start()
      else button.alpha=if(ready)1f else .43f
    }
    enabled(takeControl,task.canTakeOver)
    enabled(pauseControl,actions(task).toggleEnabled)
  }
  private fun actions(task:BackgroundService)=StageControls(task.isPaused,task.displayId>0,task.handoff,
    task.protectedPage,task.choosingContact,task.messaging,task.messaging && task.canShowEntry,manual)
  private var currentPreview:List<Any?>?=null
  private fun viewKey(task:BackgroundService)=
    if(task.isComplete || task.needsAccess || task.protectedPage)null
    else listOf(PhoneActions.taskKey,task.displayId,task.packageId,enlarged,actions(task),
      if(task.isPaused)BackgroundService.last else null,manual && task.canMove)
  fun progressChanged(task:BackgroundService){
    if(closing || this.task!==task)return
    if(!current || task.isComplete)return collapse()
    val next=viewKey(task)
    if(next!=null && next==currentPreview && picture!=null){
      syncControls()
      // Keep the live surface, touch target and animation across planning ticks.
      steps?.update(task,heading(task),manual)
      loadingMark?.motion?.state(task.displayPhase,task.isPaused,task.stepCount)
      loadingLabel?.text=waitNote(task)
      if(!refreshFeedback() && !manual)gestures?.clear()
    }else render()
  }
  fun gestureMiss(){
    steps?.gestureMiss()
  }
  @Suppress("ClickableViewAccessibility")
  private fun interactive(view:ImageView,task:BackgroundService){
    val slop=ViewConfiguration.get(ui.context).scaledTouchSlop
    var startX=0f
    var startY=0f
    var target:PreviewTarget?=null
    var geometry:PreviewGeometry?=null
    var generation=0L
    val xy=IntArray(2)
    fun snapshot():PreviewGeometry?{
      if(view!==picture || !view.isShown || !view.isAttachedToWindow ||
        view.scaleX!=1f || view.scaleY!=1f || view.alpha!=1f)return null
      val bitmap=(view.drawable as? android.graphics.drawable.BitmapDrawable)?.bitmap?:return null
      if(bitmap.width!=task.spec.imageWidth || bitmap.height!=task.spec.imageHeight)return null
      val rotation=view.display?.rotation?:return null
      view.getLocationOnScreen(xy)
      return PreviewGeometry(task.spec,view.width,view.height,xy[0],xy[1],rotation,generation)
    }
    view.addOnLayoutChangeListener{_,_,_,_,_,_,_,_,_->generation++}
    view.contentDescription=ui.t("手动操作副屏","Control virtual display")
    view.setOnTouchListener{v,e->
      if(!manual || !task.isPaused || !current)return@setOnTouchListener false
      when(e.actionMasked){
        MotionEvent.ACTION_DOWN->{
          v.parent.requestDisallowInterceptTouchEvent(true)
          startX=e.x;startY=e.y
          geometry=snapshot()
          target=if(geometry!=null)task.previewTarget(this) else null
        }
        MotionEvent.ACTION_POINTER_DOWN,MotionEvent.ACTION_CANCEL->{target=null;geometry=null}
        MotionEvent.ACTION_UP->{
          val picked=target
          val stroke=geometry?.finish(snapshot(),startX,startY,e.x,e.y,e.eventTime-e.downTime,slop)
          target=null;geometry=null
          if(picked==null || stroke==null || !task.touch(this,picked,stroke))gestureMiss()
          else gestures?.trace(startX,startY,e.x,e.y,true)
        }
      }
      true
    }
  }
  private var loadingLabel:TextView?=null
  private fun waitNote(task:BackgroundService):String=with(ui){
    if(!manual)task.visibleHint()?.let{return@with it.label(context.englishUi())}
    when(task.displayPhase){
      DisplayPhase.CREATING -> t("正在隔离触控与键盘","Isolating touch and keyboard")
      DisplayPhase.PLANNING -> t("正在安排应用顺序","Planning app order")
      else -> if(task.isPaused)t("等待应用画面","Waiting for app") else t("正在核对应用画面","Verifying app window")
    }
  }
  fun preview(image:Bitmap?){
    val view=picture?:return
    if(!current)return
    val waiting=backdrop
    // setImageBitmap(null) can leave an empty BitmapDrawable installed.
    // Visibility belongs to the received frame, not to the drawable wrapper.
    if(image==null){
      view.setImageDrawable(null)
      view.animate().cancel()
      view.visibility=View.INVISIBLE
      gestures?.clear()
      feedback?.clear()
      loadingLabel?.text=waitNote(task)
      waiting?.animate()?.cancel()
      waiting?.apply{alpha=1f;scaleX=1f;scaleY=1f;visibility=View.VISIBLE}
      return
    }
    val first=view.visibility!=View.VISIBLE || view.drawable==null
    view.setImageBitmap(image)
    refreshFeedback()
    if(!first)return
    view.visibility=View.VISIBLE
    val reveal=android.animation.ValueAnimator.areAnimatorsEnabled() && view.isLaidOut
    if(reveal){
      val ease=android.view.animation.DecelerateInterpolator(1.8f)
      waiting?.animate()?.alpha(0f)?.scaleX(1.09f)?.scaleY(1.09f)?.setDuration(155)
        ?.withEndAction{waiting.visibility=View.GONE}?.start()
      view.alpha=0f
      view.translationY=ui.px(9).toFloat()
      view.scaleX=.91f;view.scaleY=.91f
      view.animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0f)
        .setInterpolator(ease).setDuration(295).start()
    }else{
      waiting?.visibility=View.GONE
      view.alpha=1f;view.scaleX=1f;view.scaleY=1f;view.translationY=0f
    }
  }
  private fun render(){
    if(closing)return
    if(!current || task.isComplete)return collapse()
    picture=null
    loadingMark=null
    feedback?.clear()
    feedback=null
    gestures?.clear()
    gestures=null
    backdrop=null
    steps?.release()
    steps=null
    loadingLabel=null
    resizeFrame=null
    currentPreview=null
    takeControl=null
    pauseControl=null
    val offset=if(details)host.scrollY else 0
    content.removeAllViews()
    controls.removeAllViews()
    host.scrollTo(0,offset)
    with(ui){running(task)}
  }
  private fun SheetViews.running(task:BackgroundService) {
    val paused=task.isPaused
    // Preserve an unfinished correction while zooming, checking details or
    // reporting a validation error. Nothing is written outside this preview.
    val draft=revisionInput?.takeIf{paused && !task.protectedPage && !task.needsAccess}
    revisionInput=null
    if(task.protectedPage)enlarged=false
    if(!paused || !task.canTakeOver)manual=false
    currentPreview=viewKey(task)
    val art=TaskArtwork(ui)
    val fit=layoutPanels()
    steps=TaskStepsView(this,content,details,fit.split && fit.rowHeight<380,
      fit.stepHeight(paused && !manual),reading,{details=it},{collapse()}).also {
      it.update(task,heading(task),manual)
    }
    val message=if(paused&&!task.pausedByUser&&!manual&&!task.needsAccess)BackgroundService.last else ""
    if(message.isNotBlank() && !enlarged){
      content.put(label(message,16).apply{
        setLineSpacing(px(4).toFloat(),1f)
      },top=12)
    }
    if(task.mayAuthorize){
      content.put(label(task.permissionNote,15,ink),top=12)
      val grants=content.put(row(),48,top=12)
      grants.put(chip(t("仅本次","Allow once"),true){transition();task.authorize(false)},48,0,1f)
      grants.put(chip(t("记住此模型","Remember model")){transition();task.authorize(true)},48,0,1f,start=8)
      if(task.messaging)content.put(chip(t("本次只在手机上核对","Check locally this time")){
        transition();task.useLocalContacts()
      },48,top=8)
    }
    if(!task.needsAccess && !task.protectedPage){
      val h=fit.frameHeight(enlarged,paused && !manual)
      val zoom={transition();enlarged=!enlarged;render()}
      // The left column stays put as its neighboring list expands.
      val canZoom=!fit.split || fit.frameHeight(true,false)!=fit.frameHeight(false,false)
      val surface=if(manual)FrameLayout(context).apply{background=fill(soft,Corners.CARD)} else art.surface()
      val inset=if(fit.split || manual)24 else 34
      val preview=if(fit.split)side.put(surface,h+inset) else content.put(surface,h+inset,top=5)
      preview.transitionName="stage"
      backdrop=column().apply{
        gravity=Gravity.CENTER
        loadingMark=put(DisplayMark(context).apply{
          motion.color(if(paused)warning else blue)
          motion.state(task.displayPhase,paused,task.stepCount)
        },minOf(104,h/2),minOf(104,h/2))
        loadingLabel=put(label(waitNote(task),13,secondary).apply{gravity=Gravity.CENTER},-2,-2,top=9)
        preview.addView(this,FrameLayout.LayoutParams(-2,-2,Gravity.CENTER))
      }
      picture=icon(null).apply{
        transitionName="frame"
        scaleType=ImageView.ScaleType.FIT_CENTER
        background=fill(bg,Corners.FIELD)
        clipToOutline=true
        elevation=px(2).toFloat()
        preview.addView(this,FrameLayout.LayoutParams(task.spec.frameWidth(px(h)),px(h),Gravity.CENTER))
        if(manual)interactive(this,task)
      }
      if(!manual)feedback=PreviewFeedback(this,task.spec).apply{
        elevation=px(5).toFloat()
        preview.addView(this,FrameLayout.LayoutParams(task.spec.frameWidth(px(h)),px(h),Gravity.CENTER))
      }
      gestures=DisplayGesture(context,blue,task.spec).apply{
        elevation=px(7).toFloat()
        preview.addView(this,FrameLayout.LayoutParams(task.spec.frameWidth(px(h)),px(h),Gravity.CENTER))
      }
      if(!fit.split){
        // As the timeline unfolds, shrink the image and its gesture layer
        // together. A pointer already in flight is invalidated by geometry.
        val pixels=px(h)
        val cap=px(fit.height-(if(paused && !manual)220 else 156))
        val frame=picture
        val inkLayer=gestures
        val notes=feedback
        resizeFrame={requested->
          val target=minOf(requested,(cap-preview.top).coerceAtLeast(px(124)))
          if(frame!=null && frame===picture && frame.layoutParams.height!=target){
            preview.layoutParams=preview.layoutParams.apply{height=target+px(inset)}
            frame.layoutParams=frame.layoutParams.apply{height=target;width=task.spec.frameWidth(target)}
            inkLayer?.let{it.layoutParams=it.layoutParams.apply{height=target;width=task.spec.frameWidth(target)}}
            notes?.let{it.layoutParams=it.layoutParams.apply{height=target;width=task.spec.frameWidth(target)}}
          }
        }
        preview.addOnLayoutChangeListener { _,_,_,_,_,_,_,_,_->
          if(frame===picture)resizeFrame?.invoke(dragHeight?:pixels)
        }
      }
      if(canZoom)steps?.zoomButton(enlarged,zoom)
      if(!manual && canZoom){
        preview.contentDescription=if(enlarged)t("缩小预览","Zoom out") else t("放大预览","Zoom in")
        preview.setOnClickListener{zoom()}
      }
      task.attach(this@TaskPreview)
    }
    if(paused && !manual && !task.protectedPage && !task.messaging && !task.handoff && !task.needsAccess){
      // Keep even a multiline correction inside the scrollable region.
      // The fixed footer must not move below the keyboard in landscape.
      val revised=content.put(field(t("补充指令","Add instructions")).apply {
        setOnFocusChangeListener{_,focused->if(!focused && current)panel.postOnAnimation(resize)}
        imeOptions=android.view.inputmethod.EditorInfo.IME_ACTION_GO or android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI
        setOnEditorActionListener { _, id, _ ->
          if (id != android.view.inputmethod.EditorInfo.IME_ACTION_GO) false
          else { if (current && text.isNotBlank()) task.revise(text.toString().trim());true }
        }
      },top=if(fit.split)5 else 11)
      revisionInput=revised
      if(draft!=null && draft.length()>0){
        revised.setText(draft.text.toString())
        revised.setSelection(draft.selectionStart.coerceIn(0,revised.length()),draft.selectionEnd.coerceIn(0,revised.length()))
      }
    }
    // Only the expanded panel owns task controls. Keep the whole frame clear.
    val buttons=controls.put(row(),48,top=if(fit.split)7 else 12)
    fun segment(text:String,primary:Boolean=false,caution:Boolean=false,click:()->Unit):TextView{
      return buttons.put(chip(text,primary,click).apply{
        textSize=14f
        maxLines=1
        if(caution)setTextColor(danger)
      },48,0,1f,start=if(buttons.childCount==0)0 else 8)
    }
    if(manual && task.canMove)segment(t("移到主屏","Move to phone"),true){
      if(current)task.moveToMain(this@TaskPreview)
    }
    val actions=actions(task)
    if(!task.needsAccess && actions.showTake){
      takeControl=segment(
          if(task.messaging)t("手动打开","Open manually") else t("接管","Take over"),true){
        if(!current || !task.canTakeOver)return@segment
        transition()
        manual=true;enlarged=true;details=fit.split
        task.takeOver()
      }
    }
    if(!task.needsAccess && actions.showToggle){
      val title=when{
        task.protectedPage && paused->t("重试","Retry")
        paused->t("继续","Resume")
        else->t("暂停","Pause")
      }
      pauseControl=segment(title,manual && !task.canMove || task.protectedPage || task.messaging){
        if(!current || task.displayId<=0 || task.isPaused!=paused)return@segment
        transition()
        if(manual){details=fit.split;enlarged=false}
        val extra=revisionInput?.text?.toString()?.trim().orEmpty()
        if(paused && extra.isNotEmpty()) task.revise(extra) else task.toggle()
      }
      revisionInput?.let { field ->
        val resume = pauseControl ?: return@let
        fun showMode() {
          val revised = field.text.isNotBlank()
          val label = if (revised) t("按此继续","Update") else title
          if (resume.text == label) return
          resume.text = label
          resume.setTextColor(if (revised) blue else ink)
          if (resume.isLaidOut && android.animation.ValueAnimator.areAnimatorsEnabled()) {
            resume.alpha = .5f
            resume.animate().alpha(1f).setDuration(135).start()
          }
        }
        field.addTextChangedListener(object:android.text.TextWatcher {
          override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int)=Unit
          override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int) = showMode()
          override fun afterTextChanged(s:android.text.Editable?)=Unit
        })
        showMode()
      }
    }else if(!task.handoff)segment(t("收起","Minimize")){collapse()}
    syncControls()
    segment(if(task.handoff)t("关闭副屏","Close display") else t("停止","Stop"),caution=true){
      if(current){task.closeByUser();collapse()}
    }
  }
}
