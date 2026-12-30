package app.kivio.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.os.Build
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityWindowInfo

/** Inspect the live, clipped path of an offered scroll on its owning display.
 * Window/content checks are shared. The current task must still authorize
 * dispatch after walking the tree. Nothing here chooses a direction. */
internal object AndroidScroll {
  val scrollActions=buildMap {
    put(VisibleScroll.UP,AccessibilityAction.ACTION_SCROLL_UP.id)
    put(VisibleScroll.DOWN,AccessibilityAction.ACTION_SCROLL_DOWN.id)
    put(VisibleScroll.LEFT,AccessibilityAction.ACTION_SCROLL_LEFT.id)
    put(VisibleScroll.RIGHT,AccessibilityAction.ACTION_SCROLL_RIGHT.id)
    put(VisibleScroll.FORWARD,AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
    put(VisibleScroll.BACKWARD,AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
    if(Build.VERSION.SDK_INT>=29){
      put(VisibleScroll.PAGE_UP,AccessibilityAction.ACTION_PAGE_UP.id)
      put(VisibleScroll.PAGE_DOWN,AccessibilityAction.ACTION_PAGE_DOWN.id)
      put(VisibleScroll.PAGE_LEFT,AccessibilityAction.ACTION_PAGE_LEFT.id)
      put(VisibleScroll.PAGE_RIGHT,AccessibilityAction.ACTION_PAGE_RIGHT.id)
    }
  }

  val scrollById=scrollActions.entries.associate{it.value to it.key}
  fun scrollOptions(node:AccessibilityNodeInfo):Set<VisibleScroll>{
    if(node.isCheckable || node.isEditable || node.rangeInfo!=null || node.isPassword ||
       Build.VERSION.SDK_INT>=34 && node.isAccessibilityDataSensitive ||
       node.actionList.any{it.id==AccessibilityAction.ACTION_SET_PROGRESS.id})return emptySet()
    return node.actionList.mapNotNullTo(mutableSetOf()){scrollById[it.id]}
  }

  // An adjustable value or editing target never owns a scroll gesture.
  fun passivePart(node:AccessibilityNodeInfo):Boolean =
    Build.VERSION.SDK_INT>=34 && node.isVisibleToUser && node.isEnabled &&
    !node.isClickable && !node.isLongClickable && !node.isContextClickable &&
    !node.isPassword && !node.isAccessibilityDataSensitive && !node.isEditable &&
    !node.isCheckable && node.rangeInfo==null && node.actionList.none{
      it.id==AccessibilityNodeInfo.ACTION_CLICK || it.id==AccessibilityNodeInfo.ACTION_LONG_CLICK ||
        it.id==AccessibilityAction.ACTION_SET_PROGRESS.id || it.id==AccessibilityAction.ACTION_CONTEXT_CLICK.id
    }

  fun passiveStrip(node:AccessibilityNodeInfo):Boolean {
    if(Build.VERSION.SDK_INT<34 || node.className?.toString()!="android.widget.HorizontalScrollView" ||
       !passivePart(node) || node.childCount>1)return false
    if(node.childCount==0)return true
    val child=node.getChild(0)?:return false
    return child.windowId==node.windowId && child.packageName?.toString()==node.packageName?.toString() &&
      child.childCount==0 && passivePart(child) && !child.isScrollable && scrollOptions(child).isEmpty()
  }

  // A virtual display may have a different density from the phone.
  fun touchSlop(service:AccessibilityService,display:Int):Int? {
    val screen=service.getSystemService(android.hardware.display.DisplayManager::class.java)
      ?.getDisplay(display)?:return null
    val context=if(display==Display.DEFAULT_DISPLAY)service else service.createDisplayContext(screen)
    return android.view.ViewConfiguration.get(context).scaledTouchSlop
  }

  data class Swipe(val x:Int,val y:Int,val endX:Int,val endY:Int,val millis:Long)
  fun gesture(service:AccessibilityService,display:Int,seen:ObservedPage,target:AccessibilityNodeInfo,
              stroke:Swipe,authorized:()->Boolean,geometryMiss:()->Unit):GestureDescription?{
    val vertical=stroke.x==stroke.endX
    if(vertical==(stroke.y==stroke.endY))return null
    fun denied(stage:AgentTiming):GestureDescription?{if(!vertical)stage.mark();return null}
    if(Build.VERSION.SDK_INT<34 || display<0 || !authorized())return denied(AgentTiming.HORIZONTAL_OWNER)
    if(!vertical && !passiveStrip(target))return denied(AgentTiming.HORIZONTAL_STRIP)
    val slop=touchSlop(service,display)?:return null
    val travel=if(vertical)stroke.endY-stroke.y else stroke.endX-stroke.x
    if(kotlin.math.abs(travel)<=slop+8){geometryMiss();return denied(AgentTiming.HORIZONTAL_DISTANCE)}
    val group=service.windowsOnAllDisplays.get(display)?:return denied(AgentTiming.HORIZONTAL_WINDOW)
    val owner=group.firstOrNull{it.type==AccessibilityWindowInfo.TYPE_APPLICATION}?:return denied(AgentTiming.HORIZONTAL_WINDOW)
    if(owner.id!=seen.window || owner.displayId!=display || owner.isInPictureInPictureMode)return denied(AgentTiming.HORIZONTAL_WINDOW)
    val root=owner.root?:return denied(AgentTiming.HORIZONTAL_TREE)
    if(root.windowId!=seen.window || root.packageName?.toString()!=seen.app)return denied(AgentTiming.HORIZONTAL_OWNER)
    val corridor=android.graphics.Rect(minOf(stroke.x,stroke.endX)-8,minOf(stroke.y,stroke.endY)-8,
      maxOf(stroke.x,stroke.endX)+9,maxOf(stroke.y,stroke.endY)+9)
    val open=android.graphics.Region()
    owner.getRegionInScreen(open)
    for(layer in group){
      if(layer.id==owner.id || layer.layer<owner.layer)continue
      val blocked=android.graphics.Region()
      layer.getRegionInScreen(blocked)
      open.op(blocked,android.graphics.Region.Op.DIFFERENCE)
    }
    val covered=android.graphics.Region(corridor)
    covered.op(open,android.graphics.Region.Op.DIFFERENCE)
    if(!covered.isEmpty)return denied(AgentTiming.HORIZONTAL_OVERLAY)
    // Check same-window floating controls along the whole path, including
    // nodes that were deliberately omitted from the model's action list.
    var found=false
    var obstruction=false
    var count=0
    fun clear(n:AccessibilityNodeInfo,depth:Int,insideList:Boolean=false):Boolean{
      if(++count>500 || depth>40 || n.windowId!=seen.window || n.packageName?.toString()!=seen.app)return false
      if(!n.isVisibleToUser)return true
      val b=android.graphics.Rect().also(n::getBoundsInScreen)
      if(!android.graphics.Rect.intersects(b,corridor))return true
      // Rows may be clickable without owning the scroll. Never drag
      // through a nested scroll target, an editor or an adjustable value.
      if(insideList){
        if(n.isPassword || n.isEditable || n.isCheckable || n.isAccessibilityDataSensitive ||
           n.rangeInfo!=null || n.isScrollable || n.actionList.any{
             it.id in scrollById || it.id==AccessibilityAction.ACTION_SET_PROGRESS.id})return false
      }else if(!passivePart(n)){
        if(!n.isPassword && !n.isEditable && !n.isAccessibilityDataSensitive && !n.isCheckable &&
           n.rangeInfo==null && n.actionList.none{it.id==AccessibilityAction.ACTION_SET_PROGRESS.id})
          obstruction=true
        return false
      }
      if(n==target){
        if(found)return false
        if(vertical){
          if(!n.isScrollable || scrollOptions(n).isNotEmpty())return false
        }else if(!passiveStrip(n))return false
        if(!b.contains(corridor)){obstruction=true;return false}
        found=true
        if(!vertical)return true
      }
      if(n.isScrollable && (!b.contains(corridor) || !vertical && scrollOptions(n).any{
          it==VisibleScroll.LEFT || it==VisibleScroll.RIGHT || it==VisibleScroll.PAGE_LEFT || it==VisibleScroll.PAGE_RIGHT
        }))return false
      // A scrollable ancestor may enclose the list. A sibling covering
      // the same path could consume the drag, regardless of drawing order.
      val otherScroller=vertical && n!=target && (n.isScrollable || n.actionList.any{it.id in scrollById})
      if(otherScroller && found)return false
      val list=insideList || vertical && n==target
      for(i in 0 until n.childCount)if(!clear(n.getChild(i)?:return false,depth+1,list))return false
      return !otherScroller || found
    }
    if(!clear(root,0)){
      if(obstruction)geometryMiss()
      return denied(AgentTiming.HORIZONTAL_CORRIDOR)
    }
    if(display==Display.DEFAULT_DISPLAY && (!owner.isActive || !owner.isFocused ||
       service.rootInActiveWindow?.windowId!=seen.window) || !authorized())return denied(AgentTiming.HORIZONTAL_OWNER)
    if(!found){geometryMiss();return denied(AgentTiming.HORIZONTAL_BOUNDS)}
    val path=android.graphics.Path().apply{
      moveTo(stroke.x.toFloat(),stroke.y.toFloat())
      lineTo(stroke.endX.toFloat(),stroke.endY.toFloat())
    }
    return GestureDescription.Builder().setDisplayId(display)
      .addStroke(GestureDescription.StrokeDescription(path,0,stroke.millis)).build()
  }
}
