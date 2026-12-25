package app.kivio.agent

import kotlin.math.min

/** A focus is a proposed location, never an input receipt. */
internal class PreviewNote {
  var hint:PreviewHint?=null
    private set
  var target:PreviewBox?=null
    private set
  var sent=false
    private set
  var scroll=false
    private set

  fun update(next:PreviewHint?){
    if(hint==next)return
    hint=next
    // The first check often starts in the very same UI callback as dispatch.
    if(!sent || next!=PreviewHint.CHECKING)clearMark()
  }
  fun clearMark(){target=null;sent=false;scroll=false}
  fun point(box:PreviewBox?,accepted:Boolean,swipe:Boolean=false){
    if(!accepted && box==null && sent)return
    clearMark()
    if(hint?.canMark!=true || box==null)return
    target=box
    sent=accepted
    scroll=accepted && swipe
  }
  fun label(english:Boolean,short:Boolean=false):String=when{
    !sent->hint?.label(english,short).orEmpty()
    short->if(english)"Sent" else "已派发"
    scroll->if(english)"Scroll dispatched" else "滑动已派发"
    else->if(english)"Input dispatched" else "操作已派发"
  }
}

/** Coordinates always belong to the virtual display, even for a small FIT_CENTER bitmap. */
internal data class PreviewBox(val left:Float,val top:Float,val right:Float,val bottom:Float){
  fun project(spec:DisplaySpec,w:Int,h:Int):PreviewBox?{
    if(w<=0 || h<=0 || right<=left || bottom<=top || right<=0 || bottom<=0 ||
      left>=spec.width || top>=spec.height)return null
    val scale=min(w.toFloat()/spec.imageWidth,h.toFloat()/spec.imageHeight)
    val width=spec.imageWidth*scale
    val height=spec.imageHeight*scale
    fun x(n:Float)=(w-width)/2f+width*(n/spec.width).coerceIn(0f,1f)
    fun y(n:Float)=(h-height)/2f+height*(n/spec.height).coerceIn(0f,1f)
    return PreviewBox(x(left),y(top),x(right),y(bottom))
  }

  /** A full-page scroll may have no free side. */
  fun beside(w:Float,h:Float,width:Float,height:Float,pad:Float):PreviewBox?{
    if(width+2*pad>w || height+2*pad>h)return null
    val x=((left+right-width)/2f).coerceIn(pad,w-pad-width)
    val y=((top+bottom-height)/2f).coerceIn(pad,h-pad-height)
    fun box(l:Float,t:Float)=PreviewBox(l,t,l+width,t+height)
    return when {
      top>=height+2*pad->box(x,top-pad-height)
      h-bottom>=height+2*pad->box(x,bottom+pad)
      left>=width+2*pad->box(left-pad-width,y)
      w-right>=width+2*pad->box(right+pad,y)
      else->null
    }
  }
}
