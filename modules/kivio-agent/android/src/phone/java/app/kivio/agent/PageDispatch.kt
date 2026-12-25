package app.kivio.agent

/** Outcome at the boundary between the last tree check and Android. Even
 * a positive callback only means the request was accepted. Verification
 * always belongs to a subsequent observation on the correct display. */
internal enum class PageDispatch {
  BLOCKED, STALE, ISSUED, UNKNOWN;

  val attempted get()=this==ISSUED || this==UNKNOWN
  // A lost reply spends the attempt but cannot justify a touch marker.
  val showGesture get()=this==ISSUED

  // A new observation can survive loading headings, not changes in
  // ownership, selection, editable input or protected content. Store no
  // text, element ID or coordinates usable as an action.
  class HorizontalWindow(page:ObservedPage){
    private val app=page.app
    private val window=page.window
    private val viewport=page.viewport
    private val selection=page.selectedTabs
    fun sameWindow(now:ObservedPage)=window>=0 && app==now.app && window==now.window &&
      viewport.size==4 && viewport==now.viewport && selection==now.selectedTabs
    fun accepts(now:ObservedPage)=sameWindow(now) && VisibleNavigation.horizontalRead(now)
  }

  /** Foreground activity changes can briefly expose no active root. Keep
   * only a check for the already attempted action during that gap. A visible
   * different app, a draft, or a prolonged gap is never a reason to wait. */
  class Pending(val page:ObservedPage,val step:Decision,dispatch:PageDispatch,private val at:Long){
    init{require(dispatch.attempted)}
    val uncertain=dispatch==UNKNOWN
    private var gaps=0
    fun elapsed(now:Long)=now-at
    fun waitForRoot(hasActiveRoot:Boolean,now:Long):Boolean{
      if(hasActiveRoot || page.blocked || page.hasEditor || page.hasDraft || elapsed(now) !in 0L..960L)return false
      return ++gaps<=3
    }
  }

  companion object {
    // Only a local scroll proposal that never reached Android. No permission
    // to retry an action, reuse a node or expand to a different surface.
    fun scrollUnavailable(before:ObservedPage,now:ObservedPage,node:Control):PageDispatch{
      if(node.horizontalScroll){
        val scope=HorizontalWindow(before)
        if(!scope.accepts(before) || !scope.accepts(now) || !node.navigationSafe(before.app) ||
           before.nodes.singleOrNull{it.id==node.id}!=node)return BLOCKED
        return stale(before,now)
      }
      fun safe(page:ObservedPage)=VisibleNavigation.horizontalRead(page) && !ScreenPrivacy.shouldHideImage(page) &&
        page.text.none(ScreenPrivacy.sensitiveCaption::containsMatchIn) &&
        page.nodes.none{ScreenPrivacy.sensitiveCaption.containsMatchIn(it.label)}
      if(!now.sameReadSurface(before) || !safe(before) || !safe(now) || VisibleNavigation.readScroll(before,node)==null)
        return BLOCKED
      return stale(before,now)
    }

    fun request(action:()->Boolean):PageDispatch = try {
      if(action())ISSUED else UNKNOWN
    }catch(_:Exception){UNKNOWN}

    /** A stale tree can invalidate a proposal without consuming an action.
     * Never continue across a change of app, window, or user input. Replanning
     * cannot bind an editor. The next action must still verify its native node. */
    fun stale(before:ObservedPage,now:ObservedPage):PageDispatch {
      if(before.app!=now.app || before.window!=now.window ||
        before.blocked || now.blocked || before.hasEditor || now.hasEditor ||
        before.hasDraft || now.hasDraft || before.mathInput!=now.mathInput ||
        before.mathResult!=now.mathResult)return BLOCKED
      if(PostNavigation.supports(now) && (!PostNavigation.safe(before) || !PostNavigation.safe(now)))return BLOCKED
      val fields=now.nodes.filter{it.kind=="search"}
      val original=before.nodes.filter{it.kind=="search"}
      if(fields.size>1 || original.size>1 || fields.any{it.inCollection})return BLOCKED
      val old=original.singleOrNull()
      val current=fields.singleOrNull()
      if(!old?.context.isNullOrEmpty() || !current?.context.isNullOrEmpty()){
        if(old==null || current==null || old.key!=current.key || old.role!=current.role ||
          old.context!=current.context)return BLOCKED
      }
      return STALE
    }
  }
}
