package app.kivio.agent

import android.animation.ValueAnimator
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.view.*
import android.widget.*
import android.view.animation.PathInterpolator

/** A local thumbnail in the originating window only. No overlay permission,
 * no focus, no image copies over the bridge, and no access to display 0. */
internal class MiniStage(
  private val host:FrameLayout,
  val task:BackgroundService,
  private val key:String,
  private val expand:()->Unit
):FrameLayout(host.context),MiniDisplay {
  private val ui=SheetViews(context)
  private val live get()=key==PhoneActions.taskKey && BackgroundService.live===task && !task.isComplete && !retired
  private val animated get()=ValueAnimator.areAnimatorsEnabled()
  private var retired=false
  private val image=ui.icon(null)
  private val feedback=PreviewFeedback(ui,task.spec)
  private val mark=DisplayMark(context)
  private val indicator=View(context)
  private var floating:(()->Boolean)?=null
  private fun visibleHost() = host.isShown && host.windowVisibility == View.VISIBLE &&
    (host.hasWindowFocus() || floating?.invoke() == true)
  override fun inAssistant(allowed:()->Boolean) {
    floating=allowed
    status()
    post { if (live) { status();positionChanged() } }
  }
  // The non-focusable assistant lets all other touches reach the user's app.
  // The first tap only opens the task panel. Never forward it to the app.
  private val xy=IntArray(2)
  override fun includeRegion(region:android.graphics.Region) {
    if(!live || floating?.invoke()!=true || !isShown || width==0 || height==0)return
    getLocationInWindow(xy)
    region.op(xy[0],xy[1],xy[0]+width,xy[1]+height,android.graphics.Region.Op.UNION)
  }
  private fun positionChanged(){if(floating!=null)host.requestLayout()}
  private val pad=ui.px(10)
  // The resize grip follows the approved 20 dp outer arc of this floating window.
  private val windowCorner=20
  private val ease=PathInterpolator(.18f,.78f,.22f,1f)
  private val slop=ViewConfiguration.get(context).scaledTouchSlop
  private val pose=task.miniPose
  private var atY=0f
  private var moving=false
  private val handle=object:View(context){
    private val density=resources.displayMetrics.density
    private val pen=Paint(Paint.ANTI_ALIAS_FLAG).apply{
      style=Paint.Style.STROKE
      strokeCap=Paint.Cap.ROUND
      // The selected skin can override system night mode. Use the single
      // solid stroke with the higher contrast against the actual card.
      color=if(Color.luminance(ui.card)<0.179f)Color.WHITE else Color.BLACK
    }
    override fun drawableStateChanged(){
      super.drawableStateChanged()
      invalidate()
    }
    override fun onDraw(c:Canvas){
      // The grip and the card share a corner center, even when mirrored.
      val cx=ui.px(windowCorner).toFloat()
      val cy=height-cx
      val r=16f*density
      pen.strokeWidth=(if(isPressed)2.6f else 2.1f)*density
      c.drawArc(cx-r,cy-r,cx+r,cy+r,171f,-72f,false,pen)
    }
  }
  private val stage=FrameLayout(context)
  private var shownImage=false
  private val layoutChange=View.OnLayoutChangeListener{_,_,_,_,_,_,_,_,_->place(false)}
  private val wide get()=host.width>host.height

  init{
    isFocusable=false
    isClickable=true
    elevation=ui.px(12).toFloat()
    filterTouchesWhenObscured=true
    background=ui.fill(ui.card,windowCorner)
    clipToOutline=true
    clipToPadding=false
    val edge=ui.px(MiniFit.EDGE)
    setPadding(edge,edge,edge,edge)
    stage.background=ui.fill(ui.soft,Corners.inner(windowCorner,MiniFit.EDGE))
    stage.clipToOutline=true
    mark.motion.color(ui.blue)
    stage.addView(mark,LayoutParams(ui.px(58),ui.px(58),Gravity.CENTER))
    image.scaleType=ImageView.ScaleType.FIT_CENTER
    stage.addView(image,LayoutParams(-1,-1))
    stage.addView(feedback,LayoutParams(-1,-1))
    addView(stage,LayoutParams(-1,-1,Gravity.CENTER))
    // Keep the state mark outside the app's content, including during resize.
    indicator.importantForAccessibility=IMPORTANT_FOR_ACCESSIBILITY_NO
    addView(indicator,LayoutParams(ui.px(16),ui.px(2),Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply{
      topMargin=-edge+ui.px(2)
    })
    stage.isFocusable=true
    // Every tap, including the rim and the 44dp resize handle, opens the
    // same control sheet. Only a drag or a pinch resizes the thumbnail.
    fun openControls(){
      if(live && visibleHost() && isShown && !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked)expand()
    }
    setOnClickListener{openControls()}
    stage.setKivioClickListener{openControls()}
    stage.setOnLongClickListener{
      if(live && visibleHost())task.hideMini()
      true
    }
    handle.contentDescription=ui.t("点按打开控制，拖动调整大小","Tap for controls, drag to resize")
    handle.setOnClickListener{openControls()}
    addView(handle,LayoutParams(ui.px(44),ui.px(44),Gravity.BOTTOM or Gravity.LEFT).apply{
      leftMargin=-edge;rightMargin=-edge;bottomMargin=-edge
    })
    drag(stage)
    drag(handle,true)
    host.addOnLayoutChangeListener(layoutChange)
    host.addView(this,LayoutParams(1,1,Gravity.TOP or Gravity.LEFT))
    alpha=0f
    pivotY=0f
    post{
      if(!live)return@post
      place(false)
      pivotX=if(pose.right)width.toFloat() else 0f
      if(animated){
        scaleX=.72f;scaleY=.72f
        y-=pad*1.3f
        animate().y(atY).alpha(1f).scaleX(1f).scaleY(1f).setDuration(325)
          .setInterpolator(ease).withEndAction{positionChanged()}.start()
      }else {alpha=1f;positionChanged()}
    }
    task.observeMini(this)
    status()
  }

  // View.x/y are in host coordinates. Re-evaluate the insets after rotation
  // or keyboard changes, without changing the display lease underneath.
  private fun leftEdge()=maxOf(host.paddingLeft,insets().left)+pad
  private fun insets()=rootWindowInsets?.getInsets(WindowInsets.Type.systemBars() or
    WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())?:android.graphics.Insets.NONE
  private fun rightSide()=host.width-maxOf(host.paddingRight,insets().right)-pad
  private fun rightEdge()=(rightSide()-width).coerceAtLeast(leftEdge()).toFloat()
  private fun topEdge()=maxOf(insets().top,host.paddingTop)+ui.px(if(wide)9 else 60)
  private fun bottomSide()=host.height-maxOf(host.paddingBottom,insets().bottom)-pad
  private fun bottomEdge()=(bottomSide()-height).coerceAtLeast(pad).toFloat()
  private fun fit()=MiniFit.fit(task.spec,rightSide()-leftEdge(),bottomSide()-topEdge(),resources.displayMetrics.density)

  private fun place(reposition:Boolean){
    if(retired || host.width<=0 || host.height<=0 || moving)return
    val fit=fit()
    if(!pose.initialized){
      pose.fraction=fit.resting
      pose.initialized=true
    }
    val size=fit.at(pose.fraction)
    val boxHeight=size.frameHeight+paddingTop+paddingBottom
    if(layoutParams.width!=size.width || layoutParams.height!=boxHeight){
      layoutParams=layoutParams.apply{width=size.width;height=boxHeight}
      positionChanged()
    }
    val anchor=if(pose.right)Gravity.LEFT else Gravity.RIGHT
    val lp=handle.layoutParams as LayoutParams
    if(lp.gravity!=(Gravity.BOTTOM or anchor)){
      lp.gravity=Gravity.BOTTOM or anchor
      handle.layoutParams=lp
    }
    handle.scaleX=if(pose.right)1f else -1f

    val destination=if(pose.right)(rightSide()-size.width).coerceAtLeast(leftEdge()).toFloat() else leftEdge().toFloat()
    val bottom=(bottomSide()-boxHeight).coerceAtLeast(pad).toFloat()
    val top=minOf(topEdge().toFloat(),bottom)
    atY=top+(bottom-top)*(pose.position?:0f)
    if(reposition && animated)animate().x(destination).y(atY).scaleX(1f).scaleY(1f).setDuration(235)
      .setInterpolator(ease).withEndAction{positionChanged()}.start()
    else if(x!=destination || y!=atY || scaleX!=1f){
      x=destination;y=atY;scaleX=1f;scaleY=1f;positionChanged()
    }
  }
  private fun startGesture(){
    animate().cancel()
    alpha=1f
    scaleX=1f
    scaleY=1f
  }
  private var pinch=false
  private var span=0f
  private var origin=0f
  override fun dispatchTouchEvent(e:MotionEvent):Boolean {
    if(retired)return true
    if(!pinch && e.actionMasked==MotionEvent.ACTION_POINTER_DOWN && e.pointerCount==2){
      val cancel=MotionEvent.obtain(e)
      cancel.action=MotionEvent.ACTION_CANCEL
      super.dispatchTouchEvent(cancel)
      cancel.recycle()
      startGesture()
      moving=false
      pinch=true
      span=distance(e)
      origin=pose.fraction
      parent?.requestDisallowInterceptTouchEvent(true)
    }
    if(!pinch)return super.dispatchTouchEvent(e)
    if(e.pointerCount==2 && e.actionMasked==MotionEvent.ACTION_MOVE){
      val fit=fit()
      val delta=distance(e)-span
      pose.fraction=(origin+delta/maxOf(maxOf(fit.dx,fit.dy)*.52f,ui.px(48).toFloat())).coerceIn(0f,1f)
      place(false)
    }
    if(e.actionMasked==MotionEvent.ACTION_CANCEL || e.actionMasked==MotionEvent.ACTION_UP){
      pinch=false
      parent?.requestDisallowInterceptTouchEvent(false)
      positionChanged()
    }
    return true
  }
  private fun distance(e:MotionEvent)=kotlin.math.hypot(e.getX(0)-e.getX(1),e.getY(0)-e.getY(1))
  @Suppress("ClickableViewAccessibility")
  private fun drag(view:View,resizing:Boolean=false){
    var sx=0f;var sy=0f;var px0=0f;var py0=0f;var initial=0f;var moved=false
    view.setOnTouchListener{v,event->
      when(event.actionMasked){
        MotionEvent.ACTION_DOWN->{
          startGesture()
          if(resizing)v.isPressed=true
          sx=event.rawX;sy=event.rawY;px0=x;py0=y;moved=false;initial=pose.fraction
          v.parent?.requestDisallowInterceptTouchEvent(true)
        }
        MotionEvent.ACTION_MOVE->{
          val dx=event.rawX-sx;val dy=event.rawY-sy
          if(!moved && kotlin.math.hypot(dx,dy)>slop)moved=true
          if(moved && resizing){
            pose.fraction=fit().drag(initial,if(pose.right)-dx else dx,dy)
            place(false)
          }else if(moved){
            moving=true
            x=(px0+dx).coerceIn(leftEdge().toFloat(),rightEdge())
            val bottom=bottomEdge()
            y=(py0+dy).coerceIn(minOf(topEdge().toFloat(),bottom),bottom)
            if(animated){scaleX=1.016f;scaleY=1.016f}
            positionChanged()
          }
        }
        MotionEvent.ACTION_CANCEL,MotionEvent.ACTION_UP->{
          if(resizing)v.isPressed=false
          moving=false
          v.parent?.requestDisallowInterceptTouchEvent(false)
          if(moved && !resizing){
            pose.right=x+width/2f>=host.width/2f
            pose.position=((y-topEdge())/(bottomEdge()-topEdge()).coerceAtLeast(1f)).coerceIn(0f,1f)
            place(true)
          }else if(!moved && event.actionMasked==MotionEvent.ACTION_UP && live){
            if(!resizing && event.eventTime-event.downTime>=ViewConfiguration.getLongPressTimeout())v.performLongClick()
            else v.performClick()
          }
          positionChanged()
        }
      }
      true
    }
  }
  private fun refreshFeedback(){
    if(!live || visibility!=VISIBLE || !visibleHost() || task.protectedPage || task.needsAccess ||
       task.choosingContact || task.messaging || task.handoff)return feedback.clear()
    val loading=if(!shownImage && !task.isPaused)task.displayPhase else null
    feedback.refresh(task.visibleHint(),shownImage,loading)
  }
  fun agentFocus(bounds:Rect?){
    refreshFeedback()
    feedback.focus(bounds)
  }
  fun agentGesture(bounds:Rect?,kind:String){
    refreshFeedback()
    feedback.dispatched(bounds,kind)
  }
  fun status()=with(ui){
    if(!live)return@with close(true)
    val hidden=task.protectedPage || task.needsAccess || task.choosingContact || !visibleHost() ||
      context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
    if(hidden)frame(null)
    val wasHidden=visibility!=VISIBLE
    visibility=if(hidden)GONE else VISIBLE
    if(!hidden && wasHidden)task.refreshMini(this@MiniStage)
    refreshFeedback()
    stage.contentDescription=if(hidden)"" else listOf(task.submitted,
      t("打开副屏，长按收起小窗","Open display, hold to hide preview")).filter{it.isNotBlank()}.joinToString(" · ")
    val tint=when{
      task.handoff->blue
      task.isPaused->warning
      else->success
    }
    if(indicator.tag!=tint){
      indicator.tag=tint
      indicator.background=fill(tint,Corners.PILL)
    }
    mark.motion.state(task.displayPhase,task.isPaused,task.stepCount)
  }
  fun frame(bitmap:Bitmap?){
    if(retired)return
    if(bitmap==null || !live || task.protectedPage || !visibleHost() || visibility!=VISIBLE){
      image.animate().cancel()
      image.setImageDrawable(null)
      shownImage=false
      mark.visibility=VISIBLE
      refreshFeedback()
      return
    }
    image.setImageBitmap(bitmap)
    if(!shownImage){
      mark.visibility=INVISIBLE
      if(animated){
        image.alpha=0f
        image.scaleX=.94f;image.scaleY=.94f
        image.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(218).setInterpolator(ease).start()
      }else{image.alpha=1f;image.scaleX=1f;image.scaleY=1f}
      shownImage=true
    }
    refreshFeedback()
  }
  override fun same(id:String)=live && id==key
  override fun close(animated:Boolean){
    if(retired)return
    retired=true
    floating=null
    task.releaseMini(this)
    host.removeOnLayoutChangeListener(layoutChange)
    image.setImageDrawable(null)
    feedback.clear()
    animate().cancel()
    if(animated && this.animated && isShown)
      animate().scaleX(.86f).scaleY(.86f).alpha(0f).setDuration(152).withEndAction{host.removeView(this)}.start()
    else {
      visibility=INVISIBLE
      // Never remove a decor sibling inside a focus/detach traversal.
      android.os.Handler(android.os.Looper.getMainLooper()).post{if(parent===host)host.removeView(this)}
    }
  }
}
