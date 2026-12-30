package app.kivio.agent

import android.graphics.*
import android.view.*
import android.widget.*

/** Theme-aware icons and backdrop for the live secondary display. */
internal class TaskArtwork(private val ui:SheetViews) {
  enum class Mark { DONE, PAUSE, RUN, CLOSE, FULL, SMALL, DOWN }
  private fun blend(a:Int,b:Int,t:Float):Int {
    fun mix(x:Int,y:Int)=(x*(1-t)+y*t).toInt()
    return Color.rgb(mix(Color.red(a),Color.red(b)),mix(Color.green(a),Color.green(b)),mix(Color.blue(a),Color.blue(b)))
  }
  private val accent=ui.blue
  private val pale=blend(ui.bg,accent,if(Color.luminance(ui.bg)>.5f).11f else .21f)
  fun mark(type:Mark,foreground:Int=ui.ink)=object:View(ui.context){
    private val paint=Paint(Paint.ANTI_ALIAS_FLAG).apply{
      color=foreground
      style=Paint.Style.STROKE
      strokeCap=Paint.Cap.ROUND
      strokeJoin=Paint.Join.ROUND
      strokeWidth=if(type==Mark.DONE)2.6f else 1.85f
    }
    override fun onDraw(c:Canvas){
      val unit=kotlin.math.min(width,height)/24f
      c.translate(width*.5f-unit*12,height*.5f-unit*12)
      c.scale(unit,unit)
      fun line(x:Int,y:Int,u:Int,v:Int)=c.drawLine(x.toFloat(),y.toFloat(),u.toFloat(),v.toFloat(),paint)
      when(type){
        Mark.DONE->{line(5,12,10,17);line(10,17,19,7)}
        Mark.CLOSE->{line(6,6,18,18);line(6,18,18,6)}
        Mark.DOWN->TaskDisclosure.draw(::line)
        Mark.RUN->{c.drawArc(4f,4f,20f,20f,-95f,288f,false,paint);line(12,8,12,12);line(12,12,16,14)}
        Mark.PAUSE->{line(9,6,9,18);line(15,6,15,18)}
        Mark.FULL->{line(4,10,4,4);line(4,4,10,4);line(14,20,20,20);line(20,20,20,14)
          line(20,10,20,4);line(20,4,14,4);line(10,20,4,20);line(4,20,4,14)}
        Mark.SMALL->{line(4,9,9,9);line(9,9,9,4);line(20,15,15,15);line(15,15,15,20)
          line(15,4,15,9);line(15,9,20,9);line(4,15,9,15);line(9,15,9,20)}
      }
    }
  }
  fun circle(type:Mark,diameter:Int,size:Int,status:Boolean=false):FrameLayout=with(ui){
    FrameLayout(context).apply{
      background=fill(if(status)pale else soft,diameter)
      addView(mark(type,if(status)accent else faint),FrameLayout.LayoutParams(px(size),px(size),Gravity.CENTER))
    }
  }
  fun surface():FrameLayout=with(ui){
    val dots=Paint(Paint.ANTI_ALIAS_FLAG).apply{color=blend(soft,accent,.20f)}
    val tint=blend(soft,accent,.09f)
    object:FrameLayout(context){
      val wash=Paint()
      init{
        setWillNotDraw(false)
        background=fill(soft,Corners.CARD)
        clipToOutline=true
      }
      override fun onSizeChanged(w:Int,h:Int,oldw:Int,oldh:Int){
        if(w>0 && h>0)wash.shader=LinearGradient(0f,0f,w.toFloat(),h.toFloat(),intArrayOf(soft,tint,soft),null,Shader.TileMode.CLAMP)
      }
      override fun onDraw(c:Canvas){
        c.drawRect(0f,0f,width.toFloat(),height.toFloat(),wash)
        val gap=px(13).coerceAtLeast(1)
        for(y in height/2%gap until height step gap)
          for(x in width/2%gap until width step gap)c.drawCircle(x.toFloat(),y.toFloat(),gap*.044f,dots)
      }
    }
  }
}
