package app.kivio.agent

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.graphics.*
import android.os.Build
import android.text.TextUtils.TruncateAt
import android.view.*
import android.view.animation.DecelerateInterpolator
import android.widget.*
import kotlin.math.*

internal enum class OrbMode {
  LISTEN, SEND, WORK, SPEAK, WAIT;

  fun followsTail(value:String)=(this==LISTEN || this==SEND) && value.isNotBlank()
}

/** A movable child of the system's currently visible assistant window.
 * No permanent overlay, background permission or independent task state.
 * Only the visible capsule participates in window hit testing.
 */
internal class AssistantOrb(
  private val wake:AssistantPanel,
  private val mic:()->Unit,
  private val expand:()->Unit,
  private val inspect:(String)->Unit,
  private val close:()->Unit,
) {
  private val root=wake.root
  private val ui=SheetViews(root.context)
  private val glow=VoiceMark(root.context,ui.blue,ui.onBlue,.82f)
  private val captionView=ui.label("",13,ui.ink,true)
  private val pill=ui.row()
  private val controls=ui.row()
  private val end=VoiceButton(root.context,"close",ui)
  private val tile=FrameLayout(root.context)
  private val mark=DisplayMark(root.context)
  private var displayKey:String?=null
  private var pressedTask:String?=null
  private var pinned=false
  private var compact=false
  private var yAnchor=0f
  private var right=false
  private var placed=false
  private var removed=false
  private val location=IntArray(2)
  private var grab=false
  private var dragging=false
  private var dx=0f
  private var dy=0f
  private var downX=0f
  private var downY=0f
  private val slop=ViewConfiguration.get(root.context).scaledTouchSlop
  private val follow=View.OnLayoutChangeListener{_,_,_,_,_,_,_,_,_->if(!grab)place(resizeText=false)}
  private var snap:ValueAnimator?=null
  private var stretch:ValueAnimator?=null
  private var widthTarget=-1
  private var mode=OrbMode.WAIT
  private val onLayout=View.OnLayoutChangeListener{_,_,_,_,_,_,_,_,_->if(!grab)place()}

  init{
    with(ui){
      pill.background=outline(Corners.PILL)
      pill.elevation=px(7).toFloat()
      pill.setPadding(px(2),px(2),px(2),px(2))
      pill.gravity=Gravity.CENTER_VERTICAL
      pill.isClickable=true
      pill.put(glow,46,46)
      glow.setKivioClickListener{
        if(!compact)mic()
        else{
          fold(false)
          if(mode==OrbMode.SPEAK || mode==OrbMode.SEND)mic()
        }
      }
      glow.setOnLongClickListener{fold(!compact);true}
      captionView.gravity=Gravity.CENTER_VERTICAL
      captionView.setSingleLine(true)
      captionView.ellipsize=TruncateAt.END
      captionView.setPadding(px(6),0,px(5),0)
      captionView.setKivioClickListener{if(!compact)expand()}
      captionView.setOnLongClickListener{fold(true);true}
      controls.put(captionView,46,0,1f)
      pill.put(controls,46,98)
      tile.visibility=View.GONE
      tile.isFocusable=true
      tile.addView(mark, FrameLayout.LayoutParams(px(32),px(32),Gravity.CENTER))
      tile.setKivioClickListener{
        val key=displayKey
        if(!compact && key!=null && (pressedTask==null || pressedTask==key))inspect(key)
        pressedTask=null
      }
      controls.put(tile,44,43)
      end.update("close",t("结束实时对话","End live voice"))
      end.setKivioClickListener{if(!compact)close()}
      controls.put(end,43,43)
      for(view in listOf(pill,glow,captionView,tile,end))view.setOnTouchListener(::touch)
    }
  }
  fun show(){
    val card=wake.sheet
    root.animate().cancel()
    root.alpha=1f
    root.setBackgroundColor(Color.TRANSPARENT)
    root.isClickable=false
    card.animate().cancel()
    card.visibility=View.INVISIBLE
    wake.compactInsetsChanged={if(!grab)place()}
    pill.addOnLayoutChangeListener(follow)
    root.addOnLayoutChangeListener(onLayout)
    root.addView(pill,FrameLayout.LayoutParams(-2,-2,Gravity.TOP or Gravity.LEFT))
    if(ValueAnimator.areAnimatorsEnabled()){
      pill.alpha=.52f
      pill.scaleX=.78f
      pill.scaleY=.78f
      pill.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(268)
        .setInterpolator(DecelerateInterpolator(1.8f)).start()
    }
  }
  // Keep voice status and its mute/interrupt action visible above the same
  // preview used by the sheet. The user's saved dock is not moved by a peek.
  fun pin(value:Boolean){
    if(removed || pinned==value)return
    pinned=value
    snap?.cancel()
    wake.liveDisplayClearance=if(value)ui.px(68) else 0
    root.setBackgroundColor(if(value)0x29131B26 else Color.TRANSPARENT)
    pill.elevation=ui.px(if(value)10 else 7).toFloat()
    tile.contentDescription=if(value)ui.t("收起副屏","Hide display") else ui.t("查看副屏","View display")
    val y=pill.y
    val target=if(value)top().toFloat() else yAnchor.coerceIn(top().toFloat(),bottom().toFloat())
    if(abs(y-target)>ui.px(2) && ValueAnimator.areAnimatorsEnabled()){
      snap=ValueAnimator.ofFloat(y,target).apply{
        duration=230
        interpolator=DecelerateInterpolator(1.8f)
        addUpdateListener{locate((if(right)rightEdge() else left()).toFloat(),it.animatedValue as Float)}
        addListener(object:AnimatorListenerAdapter(){
          override fun onAnimationEnd(animation:Animator){
            if(snap===animation)snap=null
            if(!grab)place()
          }
        })
        start()
      }
    }else place()
    root.requestLayout()
  }

  fun display(progress:LiveDisplay?){
    if(removed || grab)return
    if(progress!=null){
      mark.motion.color(if(progress.paused)ui.warning else ui.blue)
      mark.motion.state(progress.phase,progress.paused,progress.steps)
    }
    val key=progress?.key?:displayKey?.takeIf{pinned}
    if(key==displayKey)return
    displayKey=key
    tile.animate().cancel()
    tile.visibility=if(key==null)View.GONE else View.VISIBLE
    tile.contentDescription=if(pinned)ui.t("收起副屏","Hide display") else ui.t("查看副屏","View display")
    if(key!=null && ValueAnimator.areAnimatorsEnabled()){
      tile.alpha=0f;tile.scaleX=.76f;tile.scaleY=.76f
      tile.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(195)
        .setInterpolator(DecelerateInterpolator(1.7f)).start()
    }else{tile.alpha=1f;tile.scaleX=1f;tile.scaleY=1f}
    resize()
  }

  private fun top():Int {
    val insets=root.rootWindowInsets?:return ui.px(36)
    @Suppress("DEPRECATION")
    return if(Build.VERSION.SDK_INT>=30)
      insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).top+ui.px(10)
    else insets.systemWindowInsetTop+ui.px(10)
  }
  private fun left()=root.paddingLeft+ui.px(12)
  private fun rightEdge()=(root.width-root.paddingRight-ui.px(12)-pill.width).coerceAtLeast(left())
  private fun bottom()=(root.height-root.paddingBottom-pill.height-ui.px(12)).coerceAtLeast(top())
  private fun locate(x:Float,y:Float){
    if(removed)return
    val nextX=x.coerceIn(left().toFloat(),rightEdge().toFloat())
    val nextY=y.coerceIn(top().toFloat(),bottom().toFloat())
    val moved=abs(nextX-pill.x)>.2f || abs(nextY-pill.y)>.2f
    pill.x=nextX
    pill.y=nextY
    val pivot=if(right)pill.width-ui.px(25) else ui.px(25)
    pill.pivotX=pivot.toFloat()
    pill.pivotY=ui.px(25).toFloat()
    // Transforms alone do not invalidate VoiceInteractionSession's insets.
    if(moved)root.requestLayout()
  }
  // This changes only the hit region of the current assistant session. No
  // recorder, recognizer, task or speech stream is stopped and restarted.
  private fun fold(value:Boolean){
    if(removed || pinned || compact==value)return
    compact=value
    controls.importantForAccessibility=if(value)View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    describe()
    resize()
  }
  private fun width(px:Int){
    val lp=controls.layoutParams
    controls.alpha=((px-ui.px(35)).toFloat()/ui.px(57)).coerceIn(0f,1f)
    if(px==lp.width)return
    lp.width=px
    controls.layoutParams=lp
  }
  // Measure the actual caption in its configured typeface. Keep both tap
  // targets still under the finger. When docked on the right, grow leftward.
  private fun resize(){
    if(removed || grab || snap?.isRunning==true || root.width<1)return
    val buttons=ui.px(if(displayKey==null)43 else 86)
    val max=(root.width-root.paddingLeft-root.paddingRight-ui.px(75)-buttons).coerceIn(ui.px(32),ui.px(158))
    // A change from "Starting display" to "Using Calculator" can occur
    // between aiming and touching the preview. Keep both action targets
    // still for the lifetime of that display, including during dictation.
    val label=if(displayKey!=null)min(max,ui.px(142)) else {
      val want=ceil(android.text.Layout.getDesiredWidth(captionView.text,captionView.paint)).toInt()+
        captionView.paddingLeft+captionView.paddingRight+1
      want.coerceIn(min(max,ui.px(55)),max)
    }
    val to=if(compact)0 else label+buttons
    if(to==widthTarget)return
    widthTarget=to
    stretch?.cancel()
    val from=controls.layoutParams.width
    if(!placed || !ValueAnimator.areAnimatorsEnabled() || abs(from-to)<ui.px(3) || from>max+buttons+ui.px(43)){
      width(to)
      return
    }
    stretch=ValueAnimator.ofInt(from,to).apply{
      duration=if(to>from)190 else 245
      interpolator=android.view.animation.PathInterpolator(.2f,.72f,.28f,1f)
      addUpdateListener{width(it.animatedValue as Int)}
      start()
    }
  }
  private fun place(resizeText:Boolean=true){
    if(removed || pill.width<=0 || root.height<=0)return
    if(snap?.isRunning==true)return
    if(resizeText || !placed)resize()
    if(!placed){yAnchor=top().toFloat();placed=true}
    locate((if(right)rightEdge() else left()).toFloat(),if(pinned)top().toFloat() else yAnchor)
  }
  @Suppress("UNUSED_PARAMETER")
  private fun touch(v:View,e:MotionEvent):Boolean{
    if(removed)return true
    when(e.actionMasked){
      MotionEvent.ACTION_DOWN->{
        pressedTask=if(v===tile)displayKey else null
        grab=true
        snap?.cancel()
        stretch?.cancel()
        widthTarget=-1
        pill.animate().cancel()
        pill.scaleX=1f;pill.scaleY=1f; pill.alpha=1f
        downX=e.rawX;downY=e.rawY
        dx=pill.x-downX;dy=pill.y-downY
        dragging=false
      }
      MotionEvent.ACTION_POINTER_DOWN->{
        v.isPressed=false
        v.cancelLongPress()
        dragging=true
      }
      MotionEvent.ACTION_MOVE->{
        if(grab && !dragging && hypot(e.rawX-downX,e.rawY-downY)>slop){
          dragging=true
          v.cancelLongPress()
          v.isPressed=false
        }
        if(grab && dragging && !pinned)locate(e.rawX+dx,e.rawY+dy)
      }
      MotionEvent.ACTION_UP,MotionEvent.ACTION_CANCEL->{
        grab=false
        if(dragging){
          // Send a real cancel to clear pressed state and spring feedback.
          val cancel=MotionEvent.obtain(e)
          try{cancel.action=MotionEvent.ACTION_CANCEL;v.onTouchEvent(cancel)}finally{cancel.recycle()}
          if(pinned){place();return true}
          val startX=pill.x
          // Push outwards on the docked side to put the caption away. A
          // drag across the screen only changes the dock, never the mode.
          val outward=if(right)e.rawX-downX else downX-e.rawX
          if(!compact && e.actionMasked==MotionEvent.ACTION_UP && outward>ui.px(38) &&
              abs(e.rawY-downY)<outward*.65f && abs(startX-(if(right)rightEdge() else left()))<=ui.px(2)){
            fold(true)
            yAnchor=pill.y
            place()
            return true
          }
          right=startX+pill.width/2f>root.width/2f
          yAnchor=pill.y
          val target=(if(right)rightEdge() else left()).toFloat()
          if(ValueAnimator.areAnimatorsEnabled()){
            snap=ValueAnimator.ofFloat(startX,target).apply{
              duration=238
              interpolator=DecelerateInterpolator(1.65f)
              addUpdateListener{locate(it.animatedValue as Float,yAnchor)}
              addListener(object:AnimatorListenerAdapter(){
                override fun onAnimationEnd(animation:Animator){
                  if(snap===animation)snap=null
                  if(!grab)place()
                }
              })
              start()
            }
          }else place()
          return true
        }
        place()
      }
    }
    return dragging
  }

  fun shown()=!removed && pill.isAttachedToWindow && pill.isShown && pill.windowVisibility==View.VISIBLE &&
    pill.alpha>.1f && pill.width>0 && pill.height>0 && pill.getGlobalVisibleRect(android.graphics.Rect())

  fun region(region:Region){
    region.setEmpty()
    if(removed || !pill.isShown || pill.width==0)return
    pill.getLocationInWindow(location)
    region.set(location[0],location[1],location[0]+pill.width,location[1]+pill.height)
  }

  fun voice(rms:Float=0f,recognized:Boolean=false) = glow.sample(rms,recognized)
  fun quiet(){glow.active=false}
  fun update(next:OrbMode,value:String,whenBlank:()->String={""}){
    if(removed)return
    // The same words can switch from dictation to a hint. Only change how the view clips them.
    captionView.ellipsize=if(next.followsTail(value))TruncateAt.START else TruncateAt.END
    val text=value.ifBlank(whenBlank)
    if(captionView.text.toString()!=text){
      captionView.text=text
      captionView.contentDescription=ui.t("展开助手","Open assistant")+" · "+text
      resize()
    }
    glow.active=next==OrbMode.LISTEN
    if(mode!=next){
      mode=next
      glow.busy=next==OrbMode.WORK || next==OrbMode.SEND || next==OrbMode.SPEAK
      if(ValueAnimator.areAnimatorsEnabled()){
        captionView.animate().cancel()
        captionView.alpha=.63f
        captionView.translationY=ui.px(3).toFloat()
        captionView.animate().alpha(1f).translationY(0f).setDuration(157).start()
      }
    }
    describe()
  }
  private fun describe(){
    glow.contentDescription=if(compact){
      val action=when(mode){
        OrbMode.SPEAK->ui.t("打断并展开","Interrupt and expand")
        OrbMode.SEND->ui.t("修改听写","Edit transcript")
        else->ui.t("展开实时对话","Expand live voice")
      }
      action+" · "+captionView.text
    }else when(mode){
      OrbMode.SPEAK->ui.t("打断并说话","Interrupt and speak")
      OrbMode.LISTEN->ui.t("暂停收音","Pause listening")
      OrbMode.SEND->ui.t("修改听写","Edit transcript")
      else->ui.t("开始说话","Start speaking")
    }
  }

  fun remove(restore:Boolean){
    if(removed)return
    removed=true
    wake.compactInsetsChanged=null
    wake.liveDisplayClearance=0
    tile.animate().cancel()
    root.removeOnLayoutChangeListener(onLayout)
    pill.removeOnLayoutChangeListener(follow)
    snap?.cancel()
    stretch?.cancel()
    captionView.animate().cancel()
    pill.animate().cancel()
    root.removeView(pill)
    root.isClickable=true
    root.setBackgroundColor(0x29131B26)
    if(restore)wake.show()
    root.requestLayout()
  }
}
