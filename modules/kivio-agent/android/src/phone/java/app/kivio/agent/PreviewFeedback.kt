package app.kivio.agent

import android.graphics.*
import android.text.TextPaint
import android.text.TextUtils
import android.view.View
import kotlin.math.min

/** A local legend above the preview bitmap, never part of the frame or a touch target. */
internal class PreviewFeedback(private val ui:SheetViews,private val spec:DisplaySpec):View(ui.context){
  private val density=resources.displayMetrics.density
  private val english=context.englishUi()
  private val note=PreviewNote()
  private val brush=Paint(Paint.ANTI_ALIAS_FLAG).apply{
    strokeCap=Paint.Cap.ROUND
    strokeJoin=Paint.Join.ROUND
  }
  private val words=TextPaint(Paint.ANTI_ALIAS_FLAG).apply{
    color=Color.WHITE
    typeface=Typeface.create("sans-serif-medium",Typeface.NORMAL)
  }
  private val outline=Path()
  private val chip=RectF()
  private var waiting:DisplayPhase?=null
  private var hasFrame=false
  private val expire=Runnable{note.clearMark();redraw()}

  init {
    isClickable=false
    isFocusable=false
  }
  fun refresh(hint:PreviewHint?,frame:Boolean,loading:DisplayPhase?=null){
    if(hint==note.hint && frame==hasFrame && waiting==loading)return
    hasFrame=frame
    waiting=loading
    if(!frame)note.clearMark()
    note.update(hint)
    if(note.target==null)removeCallbacks(expire)
    redraw()
  }
  fun clear()=refresh(null,false)
  fun focus(bounds:Rect?)=point(bounds,false,false)
  fun dispatched(bounds:Rect?,kind:String)=point(bounds,true,
    kind=="up" || kind=="down" || kind=="left" || kind=="right")

  private fun point(bounds:Rect?,sent:Boolean,swipe:Boolean){
    if(!hasFrame || note.hint==null)return
    val box=bounds?.takeIf{!it.isEmpty && it.bottom>0 && it.right>0 && it.left<spec.width && it.top<spec.height}?.let{
      PreviewBox(it.left.toFloat(),it.top.toFloat(),it.right.toFloat(),it.bottom.toFloat())
    }
    if(!sent && box==null && note.sent)return
    note.point(box,sent,swipe)
    removeCallbacks(expire)
    if(note.target!=null)postDelayed(expire,if(sent)950 else 1600)
    redraw()
  }
  private fun label(short:Boolean):String{
    if(note.hint!=null)return note.label(english,short)
    val phase=waiting?:return ""
    if(short || phase==DisplayPhase.LIVE)return ui.t("等画面","Waiting")
    return ui.stageTitle(phase,false)
  }
  private fun redraw(){
    contentDescription=label(false).ifEmpty{null}
    invalidate()
  }
  override fun onDetachedFromWindow(){
    clear()
    super.onDetachedFromWindow()
  }
  override fun onDraw(canvas:Canvas){
    var text=contentDescription?.toString()?:return
    val dp=density
    val w=width.toFloat()
    val h=height.toFloat()
    if(w<48*dp || h<44*dp)return
    val compact=w<134*dp
    val pad=(if(compact)5 else 8)*dp
    val inset=(if(compact)6 else 9)*dp
    val room=w-2*(pad+inset)
    words.textSize=(if(compact)10.5f else 12f)*dp*resources.configuration.fontScale.coerceIn(1f,1.25f)
    var icon=17*dp
    if(words.measureText(text)+icon>room)text=label(true)
    if(words.measureText(text)+icon>room)icon=0f
    if(words.measureText(text)>room)text=TextUtils.ellipsize(text,words,room,TextUtils.TruncateAt.END).toString()
    val cw=min(w-pad*2,words.measureText(text)+icon+2*inset)
    val ch=words.textSize+12*dp
    val target=note.target?.project(spec,width,height)
    val near=target?.beside(w,h,cw,ch,pad)
    val l=near?.left?:(w-cw)/2f
    val t=near?.top?:if(h>ch+4*pad)h-ch-2*pad else (h-ch)/2
    chip.set(l,t,l+cw,t+ch)
    if(target!=null)drawTarget(canvas,target,near!=null)

    brush.style=Paint.Style.FILL
    brush.color=0xf0192539.toInt()
    canvas.drawRoundRect(chip,ch/2,ch/2,brush)
    brush.color=0x52ffffff
    brush.style=Paint.Style.STROKE
    brush.strokeWidth=dp*.75f
    canvas.drawRoundRect(chip,ch/2,ch/2,brush)
    if(icon>0f)drawSymbol(canvas,l+inset+5*dp,chip.centerY())
    canvas.drawText(text,l+inset+icon,chip.centerY()-(words.ascent()+words.descent())*.5f,words)
  }

  private fun drawTarget(canvas:Canvas,b:PreviewBox,connect:Boolean){
    val dp=density
    val gap=2*dp
    val x=(b.left+b.right)/2f
    val y=(b.top+b.bottom)/2f
    val l=minOf(b.left-gap,x-7*dp).coerceAtLeast(gap)
    val r=maxOf(b.right+gap,x+7*dp).coerceAtMost(width-gap)
    val t=minOf(b.top-gap,y-7*dp).coerceAtLeast(gap)
    val d=maxOf(b.bottom+gap,y+7*dp).coerceAtMost(height-gap)
    val radius=minOf(7*dp,(r-l)*.33f,(d-t)*.33f)
    outline.rewind()
    if(note.sent)outline.addRoundRect(l,t,r,d,radius,radius,Path.Direction.CW)
    else {
      // Open corners indicate a candidate; there is no contact point.
      fun corner(cx:Float,cy:Float,sx:Float,sy:Float){
        outline.moveTo(cx+sx,cy)
        outline.lineTo(cx+sx*.4f,cy)
        outline.quadTo(cx,cy,cx,cy+sy*.4f)
        outline.lineTo(cx,cy+sy)
      }
      corner(l,t,radius,radius)
      corner(r,t,-radius,radius)
      corner(l,d,radius,-radius)
      corner(r,d,-radius,-radius)
    }
    if(connect){
      val span=(chip.width()-chip.height()).coerceAtLeast(0f)/2
      val ax=x.coerceIn(chip.centerX()-span,chip.centerX()+span)
      when{
        chip.bottom<=b.top->{outline.moveTo(ax,chip.centerY());outline.lineTo(x,t)}
        chip.top>=b.bottom->{outline.moveTo(ax,chip.centerY());outline.lineTo(x,d)}
        chip.right<=b.left->{outline.moveTo(chip.centerX(),chip.centerY());outline.lineTo(l,y)}
        else->{outline.moveTo(chip.centerX(),chip.centerY());outline.lineTo(r,y)}
      }
    }
    brush.style=Paint.Style.STROKE
    brush.color=Color.WHITE
    brush.strokeWidth=3.6f*dp
    canvas.drawPath(outline,brush)
    brush.color=ui.blue
    brush.strokeWidth=2*dp
    canvas.drawPath(outline,brush)
  }

  private fun drawSymbol(c:Canvas,x:Float,y:Float){
    val dp=density
    brush.strokeWidth=1.55f*dp
    brush.color=if(note.hint?.warning==true)0xffffca72.toInt() else 0xffa9d4ff.toInt()
    val u=4*dp
    when{
      note.sent->{
        c.drawLine(x-u,y,x+u,y,brush)
        c.drawLine(x,y-u,x+u,y,brush)
        c.drawLine(x,y+u,x+u,y,brush)
      }
      note.hint?.warning==true->{
        c.drawCircle(x,y,u+dp,brush)
        c.drawLine(x,y-2.4f*dp,x,y,brush)
        c.drawPoint(x,y+2.5f*dp,brush)
      }
      else->{
        c.drawCircle(x-dp,y-dp,u,brush)
        c.drawLine(x+2*dp,y+2*dp,x+5*dp,y+5*dp,brush)
      }
    }
  }
}

/** A paused check can still explain an outstanding problem, never suggest another input. */
internal fun BackgroundService.visibleHint():PreviewHint?{
  if(isComplete || protectedPage || needsAccess || messaging || choosingContact || handoff)return null
  return previewHint?.takeIf{!isPaused || it.warning}
}
