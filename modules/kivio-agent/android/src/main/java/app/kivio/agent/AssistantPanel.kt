package app.kivio.agent

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.view.Gravity
import android.view.MotionEvent
import android.view.animation.DecelerateInterpolator
import android.widget.*
import android.view.inputmethod.EditorInfo
import android.animation.ValueAnimator

/** Kivio's two eyes at rest. While listening the bars follow actual RMS callbacks. */
internal class VoiceMark(context:Context, private val accent:Int, private val onAccent:Int, private val inset:Float=1f):View(context) {
  // On some Android renderers a small hardware path has binary edge
  // coverage even with ANTI_ALIAS_FLAG. Rasterize just this tiny view at
  // the display's native density, never the sheet or the display preview.
  init { setLayerType(LAYER_TYPE_SOFTWARE,null) }
  private val brush=Paint(Paint.ANTI_ALIAS_FLAG).apply{strokeCap=Paint.Cap.ROUND}
  private var motion:ValueAnimator?=null
  private val breathe=Runnable{animateMark()}
  private var phase=0f
  private var shown=false
  override fun performClick():Boolean{
    if(shown && !speaking){
      if(ValueAnimator.areAnimatorsEnabled()){
        animate().cancel()
        scaleX=.93f;scaleY=.82f;rotation=-8f
        animate().scaleX(1f).scaleY(1f).rotation(0f).setDuration(430)
          .setInterpolator(android.view.animation.OvershootInterpolator(2.1f)).start()
      }
    }
    return super.performClick()
  }
  var busy=false
    set(value){if(field!=value){field=value;animateMark()}}
  var active=false
    set(value) {
      if (field == value) return
      field = value
      if (!value) quiet()
    }
  private var speaking = false
  private val pulse = SpeechPulse()
  private val expire = Runnable { quiet() }

  fun sample(rms: Float = 0f, recognized: Boolean = false) {
    if (!active || !shown) return
    val now = android.os.SystemClock.uptimeMillis()
    if (!pulse.sample(rms, now, recognized)) return
    if (!speaking) {
      speaking = true
      if(!ValueAnimator.areAnimatorsEnabled())invalidate()
    }
    removeCallbacks(expire)
    postDelayed(expire, pulse.until - now)
    postInvalidateOnAnimation()
  }
  private fun quiet() {
    removeCallbacks(expire)
    pulse.reset()
    if (!speaking) return
    speaking = false
    invalidate()
  }
  override fun onVisibilityAggregated(isVisible:Boolean) {
    super.onVisibilityAggregated(isVisible)
    shown=isVisible
    if (!isVisible){ quiet(); mouth.reset() }
    animateMark()
  }
  override fun onDetachedFromWindow(){
    shown=false
    quiet()
    mouth.reset()
    animateMark()
    super.onDetachedFromWindow()
  }
  private fun animateMark(){
    removeCallbacks(breathe)
    val previous=motion
    motion=null
    previous?.cancel()
    phase=0f
    invalidate()
    // One small look / blink, then give the surface and the model a rest.
    // Mic activity comes only from measured audio levels.
    if(!shown || !isAttachedToWindow || !ValueAnimator.areAnimatorsEnabled())return
    val cycle=ValueAnimator.ofFloat(0f,1f).apply{
      duration=if(busy) 1360L else 1980L
      interpolator=android.view.animation.LinearInterpolator()
      var next=0L
      addUpdateListener {
        if(it.currentPlayTime>=next || it.animatedFraction==1f){
          next=it.currentPlayTime+40L
          phase=it.animatedFraction
          invalidate()
        }
      }
      addListener(object:android.animation.AnimatorListenerAdapter(){
        override fun onAnimationEnd(animation:android.animation.Animator){
          if(motion===animation){
            motion=null
            if(shown && isAttachedToWindow)postDelayed(breathe,if(busy) 1740L else 4030L)
          }
        }
      })
    }
    motion=cycle
    cycle.start()
  }
  // Same Bézier outline and eye positions as LivingBot. The character never
  // swaps to an audio icon. Only the five strokes below its eyes react.
  private val face=android.graphics.Path().apply {
    moveTo(5f,34f)
    cubicTo(4f,18f,13f,8f,27f,6f)
    cubicTo(44f,3f,57f,14f,59f,30f)
    cubicTo(61f,46f,49f,57f,34f,58f)
    cubicTo(19f,59f,6f,49f,5f,34f)
    close()
  }
  private val mouth=VoiceMouth()
  override fun onDraw(c:Canvas) {
    val r=width/2f
    if(r<=0f)return
    val wave=kotlin.math.sin(phase*2*Math.PI).toFloat()
    val bob=r*.042f*wave
    c.save()
    c.scale(inset,inset,r,r)
    c.translate(0f,bob)
    val lid=kotlin.math.abs(phase-.58f)
    val blink=(lid/.052f).coerceIn(.12f,1f)
    c.rotate(wave*3f,r,r)
    c.translate(r,r)
    c.scale(r/28.8f,r/28.8f)
    c.translate(-32f,-32f)
    brush.color=accent
    c.drawPath(face,brush)
    brush.color=onAccent
    val shift=-3.6f*wave
    val h=5.4f*blink
    for(i in 0..1){
      val x=28f+14f*i+shift
      val y=24f-i
      c.save()
      c.rotate(-9f,x,y)
      c.drawOval(x-3.1f,y-h,x+3.1f,y+h,brush)
      c.restore()
    }
    if(speaking || mouth.open>0f){
      val now=android.os.SystemClock.uptimeMillis()
      val animate=ValueAnimator.areAnimatorsEnabled()
      val next=mouth.advance(now,speaking,pulse.energy,animate)
      brush.alpha=(255f*mouth.open).toInt()
      brush.strokeWidth=2.68f
      for(i in -2..2){
        val half=mouth.height(i,now,animate)
        val x=34.5f+shift*.4f+i*4.72f*mouth.open
        val y=40.5f-i*.21f
        c.drawLine(x,y-half,x,y+half,brush)
      }
      brush.alpha=255
      if(next && shown) postInvalidateDelayed(32L)
    }
    c.restore()
  }
}

/** Line icons share one viewport and follow the active phone theme. */
internal class VoiceButton(context:Context, var kind:String, private val ui:SheetViews):View(context) {
  private val paint=Paint(Paint.ANTI_ALIAS_FLAG).apply{
    style=Paint.Style.STROKE
    strokeCap=Paint.Cap.ROUND
    strokeJoin=Paint.Join.ROUND
    strokeWidth=1.85f
  }
  var accent=false
  private var pressKind=""
  // A long press may queue text and immediately turn Send into Stop.
  // Release must never perform the replacement action.
  override fun onTouchEvent(event:MotionEvent):Boolean{
    if(event.actionMasked==MotionEvent.ACTION_DOWN)pressKind=kind
    if(pressKind!=kind && (event.actionMasked==MotionEvent.ACTION_UP || event.actionMasked==MotionEvent.ACTION_MOVE)){
      val cancel=MotionEvent.obtain(event)
      try{cancel.action=MotionEvent.ACTION_CANCEL;super.onTouchEvent(cancel)}finally{cancel.recycle()}
      return true
    }
    return super.onTouchEvent(event)
  }
  fun update(shape:String,description:String,selected:Boolean=false){
    if(kind==shape && contentDescription==description && accent==selected && isSelected==selected)return
    kind=shape
    contentDescription=description
    accent=selected
    isSelected=selected
    invalidate()
  }
  override fun onDraw(c:Canvas){
    val s=width/44f
    c.scale(s,s)
    if(accent || isPressed){
      paint.style=Paint.Style.FILL
      paint.color=if(accent)ui.blue else ui.line
      c.drawCircle(22f,22f,19f,paint)
    }
    paint.style=Paint.Style.STROKE
    paint.color=if(accent)ui.onBlue else ui.ink
    c.translate(10f,10f)
    fun line(x:Int,y:Int,a:Int,b:Int)=c.drawLine(x.toFloat(),y.toFloat(),a.toFloat(),b.toFloat(),paint)
    when(kind){
      "mic" -> {
        c.drawRoundRect(9f,2f,15f,15f,3f,3f,paint)
        c.drawArc(5f,5f,19f,19f,0f,180f,false,paint)
        line(12,19,12,22)
      }
      "live" -> {
        line(3,10,3,14);line(7,6,7,18);line(12,2,12,22);line(17,7,17,17);line(21,10,21,14)
      }
      "send" -> {line(12,20,12,4);line(5,11,12,4);line(19,11,12,4)}
      "stop" -> {paint.style=Paint.Style.FILL;c.drawRoundRect(6f,6f,18f,18f,3f,3f,paint)}
      "close" -> {line(6,6,18,18);line(6,18,18,6)}
      "expand" -> {line(14,4,20,4);line(20,4,20,10);line(20,4,14,10);line(4,14,4,20);line(4,20,10,20);line(4,20,10,14)}
    }
  }
  override fun drawableStateChanged(){super.drawableStateChanged();invalidate()}
}

internal class AssistantPanel(context: Context, close:()->Unit) {
  private val ui=SheetViews(context)
  private val details=ui.column()
  private var keyboard=false
  // A system assistant can retain this view through a rotation. Measure
  // against the current window, including cutouts and split-screen insets.
  val root:FrameLayout=object:FrameLayout(context){
    override fun onMeasure(widthMeasureSpec:Int,heightMeasureSpec:Int){
      val room=MeasureSpec.getSize(widthMeasureSpec)-paddingLeft-paddingRight
      if(sheet.childCount>0){
        val height=MeasureSpec.getSize(heightMeasureSpec)-paddingTop-paddingBottom
        val fit=WakeSheetFit.measure((height/resources.displayMetrics.density).toInt(),
          keyboard && editor.hasFocus(), review.visibility==View.VISIBLE,
          output.visibility==View.VISIBLE || stage.root.visibility==View.VISIBLE ||
            actions.visibility==View.VISIBLE || queue.visibility==View.VISIBLE)
        handle.visibility=if(fit.grip)View.VISIBLE else View.GONE
        details.visibility=if(fit.composerOnly)View.GONE else View.VISIBLE
      }
      if(room>0){
        val size=if(room>=ui.px(600))ui.px(520) else -1
        sheet.layoutParams?.width=size
        val width=if(size>0)size else room-ui.px(24)
        val reserved=ui.px(if(live.visibility==View.VISIBLE)221 else 177)
        val limit=minOf((width*.37f).toInt(),width-reserved).coerceAtLeast(ui.px(35))
        if(name.maxWidth!=limit)name.maxWidth=limit
      }
      super.onMeasure(widthMeasureSpec,heightMeasureSpec)
    }
  }
  val sheet=ui.swipeSheet(close)
  val mark=VoiceMark(context,ui.blue,ui.onBlue,.85f)
  val status=ui.label("",13,ui.faint)
  val output=VoiceReplyView(ui)
  private val resultScroll=HorizontalScrollView(context).apply{
    isHorizontalScrollBarEnabled=false
    visibility=View.GONE
  }
  private val results=ui.row()
  fun resetResults(){
    results.removeAllViews()
    resultScroll.visibility=View.GONE
  }
  fun answers(items:List<Pair<String,OverlayReply>>,show:(OverlayReply)->Unit)=with(ui){
    resetResults()
    if(items.size<2)return@with
    fun choose(index:Int){
      for(i in items.indices){
        val tab=results.getChildAt(i) as TextView
        val selected=i==index
        tab.background=fill(if(selected)blue else soft,Corners.PILL)
        tab.setTextColor(if(selected)onBlue else secondary)
        tab.isSelected=selected
      }
      show(items[index].second)
    }
    for((i,item) in items.withIndex()){
      val title=item.first.ifBlank{t("回答","Reply")+" "+(i+1)}
      results.put(chip(title){choose(i)}.apply{
        maxLines=1
        ellipsize=android.text.TextUtils.TruncateAt.END
        maxWidth=minOf(px(166),(root.width*.42f).toInt().coerceAtLeast(px(115)))
        setPadding(px(12),0,px(12),0)
        textSize=13f
        contentDescription=t("第 ${i+1} 条结果","Result ${i+1}")+" · "+title
      },40,-2,start=if(i==0)0 else 6)
    }
    resultScroll.visibility=View.VISIBLE
    choose(items.lastIndex)
    resultScroll.post{resultScroll.scrollTo(results.width,0)}
  }
  val stage=WakeStage(ui)
  val review=ReviewCard(context,3)
  val queue=ui.row()
  val waiting=ui.label("",13,ui.secondary)
  val promote=ui.chip(ui.t("引导","Guide")){}
  val remove=VoiceButton(context,"close",ui)
  fun clearReply(){
    output.clear()
    output.visibility=View.GONE
    resetResults()
    stage.clear()
    showWaiting(null)
  }
  fun showWaiting(list:FollowUps?){
    val first=list?.entries?.firstOrNull()
    if(first==null){
      waiting.text=""
      queue.animate().cancel()
      queue.alpha=1f
      queue.visibility=View.GONE
      return
    }
    val n=list.entries.size
    val caption=if(first.priority)ui.t("下一条","Next") else ui.t("排队中","Queued")
    waiting.text="$caption"+(if(n>1)" · $n" else "")+"  "+first.text
    promote.visibility=if(first.priority || first.skill.isNotEmpty())View.GONE else View.VISIBLE
    if(queue.visibility!=View.VISIBLE){
      queue.visibility=View.VISIBLE
      // The queue is flush with the bottom of the measured details.
      // A translated first frame would clip the last line above the IME.
      queue.animate().cancel()
      if(ValueAnimator.areAnimatorsEnabled()){
        queue.alpha=.5f
        queue.animate().alpha(1f).setDuration(160).start()
      }else queue.alpha=1f
    }
  }
  fun showReply(reply:OverlayReply, open:(String)->Unit, copy:((String)->Unit)?=null){
    if(stage.root.visibility!=View.GONE)stage.clear()
    output.render(reply,open,copy)
    if(tall!=0)resizeTo(tall)
  }
  val editor=ui.field(ui.t("想让我做什么？","Ask Kivio…"))
  val guideMic=VoiceButton(context,"mic",ui).apply{visibility=View.GONE}
  val send=VoiceButton(context,"mic",ui)
  val live=VoiceButton(context,"live",ui).apply{visibility=View.GONE}
  val expand=VoiceButton(context,"expand",ui)
  val action=ui.chip(""){}
  val remember=ui.chip(ui.t("始终允许此模型","Always for this model")){}
  val actions=ui.row()
  fun actionRow(label:String,show:Boolean,persistent:Boolean) {
    if(action.text.toString()!=label)action.text=label
    if((remember.visibility==View.VISIBLE)!=persistent){
      remember.visibility=if(persistent)View.VISIBLE else View.GONE
      action.background=ui.fill(if(persistent)ui.blue else ui.soft,Corners.PILL)
      action.setTextColor(if(persistent)ui.onBlue else ui.ink)
      val params=action.layoutParams as LinearLayout.LayoutParams
      params.marginStart=if(persistent)ui.px(8) else 0
      action.layoutParams=params
    }
    actions.visibility=if(show)View.VISIBLE else View.GONE
  }
  private val inputBar=ui.row()
  val name=ui.label("Kivio",17,ui.ink,true)
  var onExpand:()->Unit={}
  var onDrag:()->Unit={}
  private var tall=0
  private val handle:View
  private var resize:ValueAnimator?=null
  private fun resizeTo(n:Int){
    tall=n
    val card=review.visibility==View.VISIBLE
    val reply=output.visibility==View.VISIBLE
    val input=if(reply || card)0 else n
    output.extraSpace=if(reply && !card)n else 0
    review.extraSpace=if(card)n else 0
    editor.minHeight=ui.px(44)+input
    editor.maxLines=if(input>0)9 else 3
    editor.gravity=Gravity.START or if(input>ui.px(18))Gravity.TOP else Gravity.CENTER_VERTICAL
    inputBar.gravity=Gravity.BOTTOM
  }
  private fun snap(size:Int){
    resize?.cancel()
    resize=ValueAnimator.ofInt(tall,size).apply{
      duration=170
      interpolator=DecelerateInterpolator()
      addUpdateListener{resizeTo(it.animatedValue as Int)}
      start()
    }
  }
  private fun grip(close:()->Unit)=with(ui) {
    val bar=sheet.put(FrameLayout(context),30)
    val grip=View(context).apply{background=fill(faint,Corners.PILL);alpha=.38f}
    bar.addView(grip,FrameLayout.LayoutParams(px(38),px(4),Gravity.CENTER))
    bar.contentDescription=ui.t("上拉展开对话，下拉收起","Swipe up to expand, down to dismiss")
    bar.setOnClickListener{onExpand()}
    var start=0f
    var initial=0
    var limit=0
    var complete=false
    var edge=0
    var preview=false
    bar.setOnTouchListener { view,event->
      when(event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          resize?.cancel()
          preview=review.visibility!=View.VISIBLE && stage.root.isShown
          start=event.rawY
          initial=tall
          complete=false
          val location=IntArray(2)
          root.getLocationOnScreen(location)
          @Suppress("DEPRECATION")
          val top=root.rootWindowInsets?.systemWindowInsetTop?:0
          edge=location[1]+maxOf(top,px(28))+px(18)
          // The full screen gesture is measured from the actual display edge, not the keyboard.
          limit=(initial+start.toInt()-edge).coerceAtLeast(px(74))
          view.parent.requestDisallowInterceptTouchEvent(true)
          onDrag()
        }
        MotionEvent.ACTION_MOVE -> if(!complete){
          val dy=initial+(start-event.rawY).toInt()
          sheet.translationY=if(preview && dy>0)-minOf(px(66).toFloat(),dy*.56f) else (-dy).coerceAtLeast(0).toFloat()
          if(!preview)resizeTo(dy.coerceIn(0,limit))
          grip.scaleX=1f+tall.toFloat()/limit*.4f
          if(event.rawY<=edge && start-event.rawY>px(28)){
            complete=true
            view.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY)
            onExpand()
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL->{
          grip.scaleX=1f
          if(!complete){
            if(event.actionMasked==MotionEvent.ACTION_UP && sheet.translationY>px(42))close()
            else{
              sheet.animate().translationY(0f).setDuration(150).start()
              if(preview && event.actionMasked==MotionEvent.ACTION_UP && start-event.rawY>px(38) && stage.root.isShown)stage.root.performClick()
              else snap(if(event.actionMasked==MotionEvent.ACTION_CANCEL)initial
                else if(tall>limit/4)limit/2 else 0)
            }
          }
        }
      }
      true
    }
    bar
  }

  fun botShortcut(enabled:Boolean){
    name.background=if(enabled)ui.fill(ui.soft,Corners.PILL) else null
    name.setPadding(ui.px(12),0,ui.px(12),0)
    name.contentDescription=if(enabled)ui.t("打开电脑上的 Bots","Open computer Bots") else "Kivio"
    name.isEnabled=enabled
  }
  init {
    with(ui) {
      root.setBackgroundColor(0x29131B26)
      root.setOnClickListener{close()}
      root.setOnApplyWindowInsetsListener{v,i->
        @Suppress("DEPRECATION")
        if(android.os.Build.VERSION.SDK_INT>=30){
          keyboard=i.isVisible(android.view.WindowInsets.Type.ime())
          val insets=i.getInsets(android.view.WindowInsets.Type.systemBars() or
            android.view.WindowInsets.Type.displayCutout() or android.view.WindowInsets.Type.ime())
          v.setPadding(insets.left,0,insets.right,insets.bottom)
        }else{
          keyboard=i.systemWindowInsetBottom>i.stableInsetBottom
          v.setPadding(i.systemWindowInsetLeft,0,i.systemWindowInsetRight,i.systemWindowInsetBottom)
        }
        compactInsetsChanged?.invoke()
        i
      }
      root.addView(sheet,FrameLayout.LayoutParams(-1,-2,Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply{
        setMargins(px(12),0,px(12),px(12))
      })
      sheet.background=fill(bg,Corners.SHEET)
      sheet.elevation=px(5).toFloat()
      sheet.setPadding(px(13),0,px(13),px(13))
      handle=grip(close)
      val normal=sheet.put(column())
      // Put the flexible material above a pinned composer. The field must
      // retain focus and selection when the keyboard changes the layout.
      normal.put(details,weight=1f)
      val header=details.put(row(),44)
      header.put(mark,44,44)
      header.put(name,36,-2,start=5)
      name.maxLines=1
      name.ellipsize=android.text.TextUtils.TruncateAt.END
      header.put(status,40,0,1f,start=8)
      status.maxLines=1
      status.ellipsize=android.text.TextUtils.TruncateAt.END
      header.put(live,44,44)
      live.update("live",t("开始连续对话","Start live conversation"))
      if(android.os.Build.VERSION.SDK_INT>=26)live.tooltipText=live.contentDescription
      header.put(expand,44,44)
      expand.update("expand",t("打开对话","Open chat"))
      output.visibility=View.GONE
      resultScroll.addView(results)
      details.put(resultScroll,42,top=5)
      // Only the answer scrolls when the keyboard, actions or queue grow.
      details.put(output,weight=1f,top=3)
      details.put(stage.root,top=6)
      sheet.put(review)
      review.onExpand={onExpand()}
      review.onUpdate={
        // Give the prompt the full sheet. Keep the grip and the existing
        // composer state, without presenting two microphones or task cards.
        normal.visibility=if(review.visibility==View.VISIBLE)View.GONE else View.VISIBLE
        if(tall>0)resizeTo(tall)
      }
      actions.visibility=View.GONE
      remember.visibility=View.GONE
      details.put(actions,top=6)
      actions.put(remember,-2,0,1f)
      actions.put(action,-2,0,1f)
      action.minimumHeight=px(46)
      remember.minimumHeight=px(46)
      queue.visibility=View.GONE
      details.put(queue,44,top=2)
      queue.put(waiting,44,0,1f,start=6)
      waiting.maxLines=1
      waiting.ellipsize=android.text.TextUtils.TruncateAt.END
      promote.background=null
      promote.setTextColor(blue)
      promote.setPadding(px(10),0,px(10),0)
      queue.put(promote,44,-2,start=2)
      queue.put(remove,44,42)
      remove.update("close",t("移除待发送消息","Remove queued message"))
      inputBar.background=fill(soft,Corners.CARD)
      inputBar.setPadding(px(2),px(4),px(4),px(4))
      normal.put(inputBar,top=9)
      editor.apply{
        background=null
        setPadding(px(14),px(7),px(7),px(7))
        maxLines=3
        imeOptions=EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        minHeight=px(44)
      }
      inputBar.put(editor,-2,0,1f)
      inputBar.put(guideMic,44,44)
      inputBar.put(send,44,44)
      send.update("mic",ui.t("开始语音输入","Start dictation"),true)
      for(button in listOf(guideMic,send,mark,expand)) button.isFocusable=true
      sheet.isFocusableInTouchMode=true
      sheet.requestFocus()
    }
  }
  fun show(){
    sheet.visibility=View.VISIBLE
    resize?.cancel()
    resizeTo(0)
    root.animate().cancel()
    sheet.animate().cancel()
    sheet.requestFocus()
    root.alpha=1f
    sheet.translationY=0f
    sheet.scaleX=1f
    sheet.scaleY=1f
    if(!ValueAnimator.areAnimatorsEnabled())return
    // Even if an interrupted first frame never animates, leave the content visible.
    root.alpha=.88f
    sheet.translationY=ui.px(66).toFloat()
    sheet.scaleX=.93f
    sheet.scaleY=.93f
    root.animate().alpha(1f).setDuration(165).start()
    sheet.animate().translationY(0f).scaleX(1f).scaleY(1f).setInterpolator(DecelerateInterpolator(1.6f)).setDuration(285).start()
  }
  var compactInsetsChanged:(()->Unit)?=null
  var liveDisplayClearance=0
  fun shown()=root.isShown && root.isAttachedToWindow && root.windowVisibility==View.VISIBLE &&
    root.width>0 && root.height>0 && sheet.height>0 && root.alpha>.1f && sheet.getGlobalVisibleRect(android.graphics.Rect())
  fun leave(done:()->Unit){
    if(!ValueAnimator.areAnimatorsEnabled()){done();return}
    sheet.animate().cancel()
    root.animate().cancel()
    sheet.animate().translationY(maxOf(sheet.translationY+ui.px(40),ui.px(88).toFloat())).scaleX(.96f).scaleY(.96f).setDuration(155).start()
    root.animate().alpha(0f).setDuration(150).withEndAction(done).start()
  }
}
