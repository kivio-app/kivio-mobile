package app.kivio.agent

/** A native direction can be too coarse on a horizontal timeline. The
 * gesture is a separate, explicitly requested capability, never a retry of
 * an action with an unknown result. There are no caller-provided points. */
internal object StripSwipe {
  const val duration=320L
  const val settle=duration+180L
  private const val fineDuration=500L
  fun settleFor(amount:ScrollAmount)=if(amount==ScrollAmount.FINE)fineDuration+180L else settle
  data class Stroke(val start:Int,val end:Int,val y:Int,val millis:Long=duration)

  fun fine(page:ObservedPage,node:Control)=node.horizontalScroll &&
    VisibleNavigation.horizontalRead(page) && node.navigationSafe(page.app) &&
    (node.granular || resolve(page,node,true)!=null)

  fun path(bounds:List<Int>,viewport:List<Int>,direction:String,fine:Boolean=false):Stroke?{
    if(bounds.size!=4 || viewport.size!=4 || direction!="right" && direction!="left")return null
    val (l,t,r,b)=bounds
    if(l<0 || t<0 || l<viewport[0] || r>viewport[2] || t<viewport[1] || b>viewport[3] ||
       r<=l || b<=t || r-l<180 || b-t<72)return null
    val mid=l+(r-l)/2
    // Do not convert a very short drag into an unintended tap.
    if(fine && r-l<480)return null
    val shift=(r-l)/(if(fine)26 else 10)
    val y=t+(b-t)/2
    val time=if(fine)fineDuration else duration
    return if(direction=="right")Stroke(mid+shift,mid-shift,y,time) else Stroke(mid-shift,mid+shift,y,time)
  }

  fun resolve(page:ObservedPage,node:Control,fine:Boolean=false):Stroke?{
    if(!node.shortSwipe || node.granular || !node.horizontalScroll || node.role!="HorizontalScrollView" ||
       node !in page.nodes || !node.navigationSafe(page.app) || !VisibleNavigation.horizontalRead(page))return null
    val strip=page.nativeStrips.singleOrNull{it.key==node.key && it.bounds==node.bounds}?:return null
    val bounds=node.bounds.split(' ').map{it.toIntOrNull()?:return null}
    val route=path(bounds,page.viewport,node.kind,fine)?:return null
    if(strip.top!=bounds[1] || strip.bottom!=bounds[3])return null
    val drawing=strip.drawing?:return null
    if(!drawing.reliable || drawing.width!=bounds[2]-bounds[0] || drawing.height!=bounds[3]-bounds[1] ||
       (if(node.kind=="right")!drawing.right else !drawing.left))return null
    return route
  }
}
