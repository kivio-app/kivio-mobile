package app.kivio.agent

/** An event may suggest a destination. It is never authority to read an application. */
internal data class PrimaryWindow(val app:String,val id:Int)

/** A watchdog tick can check only the focused window while an ordinary
 * model read is pending. This never provides a page for planning, proof
 * or dispatch. A fresh full observation is required at least every third
 * scheduled tick. Keep no text, images, tree or controls. */
internal class VisibleReadWatch {
  private var fullAt=0L
  private var remaining=0
  private var window=-1
  private var bounds=emptyList<Int>()

  fun invalidate(){remaining=0}

  fun observed(page:ObservedPage?,now:Long){
    invalidate()
    if(page==null || page.window<0 || page.viewport.size!=4 || page.blocked || page.hasDraft ||
        page.hasEditor || page.idleReply || page.searchFeedback==SearchFeedback.LOADING ||
        page.nodes.any{it.kind=="search" || it.imeSearch.isNotEmpty()})return
    fullAt=now
    window=page.window
    bounds=page.viewport.toList()
    remaining=2
  }

  fun pending(now:Long,planning:Boolean)=planning && remaining>0 && now-fullAt in 0L until 720L

  fun defer(now:Long,planning:Boolean,focused:Int,area:List<Int>,clear:Boolean):Boolean{
    if(!pending(now,planning) || !clear || focused!=window || area!=bounds){
      invalidate()
      return false
    }
    remaining--
    return true
  }
}

internal class MainReadWindow private constructor(private val token:String,private val expected:PrimaryWindow) {
  companion object {
    fun bind(ticket:SetupTicket,window:PrimaryWindow?):MainReadWindow? {
      if(window==null || window.id<0 || ticket.step!=SetupStep.READY.name ||
        ticket.visibleApps.singleOrNull()!=window.app || ticket.sharing !in setOf("once","device","text","image") ||
        ticket.token.isBlank() || ticket.messagePackage.isNotEmpty())return null
      return MainReadWindow(ticket.token,window)
    }
  }

  fun matches(ticket:SetupTicket,goals:List<OnScreenGoal>):Boolean {
    val goal=goals.singleOrNull()?:return false
    return ticket.token==token && ticket.visibleApps.singleOrNull()==expected.app &&
      goal.app.packageId==expected.app && goal.inspect && goal.lookup==null
  }

  enum class State { WAIT, READ, STOP }

  /** Wait only for Kivio's own transient setup surface to leave. If the user changed
   * windows, do not relaunch an app or silently read another window of the same app. */
  fun state(authorized:Boolean,own:String,active:String?,window:Int?,focused:Int?,elapsed:Long):State {
    if(!authorized || elapsed !in 0L..1800L)return State.STOP
    if(active.isNullOrBlank() || active==own)return State.WAIT
    if(active!=expected.app || window!=expected.id)return State.STOP
    return when(focused){
      null->State.WAIT
      expected.id->State.READ
      else->State.STOP
    }
  }
}
