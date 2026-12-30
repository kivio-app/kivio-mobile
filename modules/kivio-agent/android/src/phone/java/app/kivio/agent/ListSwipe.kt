package app.kivio.agent

/** Some accessibility providers expose a scrollable list without any
 * scroll action. The same up/down tool then uses the visible part of that
 * list. No arbitrary point, fallback after dispatch or implicit direction. */
internal object ListSwipe {
  const val duration=400L
  const val settle=duration+160L
  data class Stroke(val x:Int,val start:Int,val end:Int)

  fun offered(scrollable:Boolean,actions:Set<VisibleScroll>,geometry:ScrollGeometry?,
              axes:ScrollGeometry.Axes,role:String):Boolean =
    scrollable && actions.isEmpty() && geometry?.vertical(axes,role)==true

  fun path(bounds:List<Int>,viewport:List<Int>,direction:String,small:Boolean,slop:Int):Stroke? {
    if(bounds.size!=4 || viewport.size!=4 || slop<0 || direction!="down" && direction!="up")return null
    val (left,top,right,bottom)=bounds
    if(left<0 || top<0 || right<=left || bottom<=top || left<viewport[0] || right>viewport[2] ||
       top<viewport[1] || bottom>viewport[3])return null
    val h=bottom-top
    val margin=maxOf(10,slop)
    // Leave overlap for inertial travel after the finger lifts.
    val distance=if(small)h/5 else h/2
    if(distance<=2L*margin || h-distance<=2L*margin || right-left<=2L*margin)return null
    val x=left+(right-left)/2
    val upper=top+(h-distance)/2
    val lower=upper+distance
    return if(direction=="down")Stroke(x,lower,upper) else Stroke(x,upper,lower)
  }

  fun resolve(seen:ObservedPage,node:Control,small:Boolean=false):Stroke? {
    val slop=node.listSlop?:return null
    if(!node.listSwipe || seen.window<0 || seen.nodes.singleOrNull{it.id==node.id}!=node ||
       seen.hasDraft || seen.hasEditor || seen.blocked || !PostNavigation.readable(seen) ||
       VisibleNavigation.readScroll(seen,node)==null)return null
    return path(node.bounds.split(' ').map{it.toIntOrNull()?:return null},seen.viewport,node.kind,small,slop)
  }
}

// Horizontal strips have a native page action and optional short swipes.
// A vertical gesture-only list exposes both page and short motions.
internal val Control.listSwipe get()=listSlop!=null && (kind=="up" || kind=="down")

// Advertise and validate the same set of short moves on each observation.
internal fun Control.canScrollSmall(page:ObservedPage?)=scrollDirection && (granular ||
  page!=null && if(listSwipe)ListSwipe.resolve(page,this,true)!=null else StripSwipe.resolve(page,this)!=null)
