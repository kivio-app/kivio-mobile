package app.kivio.agent

/** Timing hints, never an action permit or a substitute for a fresh tree. */
internal object NativeRead {
  // Avoid mapping and comparing an entire display when a quote is
  // already grounded by both native observations. TaskEvidence remains
  // responsible for accepting or rejecting each claim.
  fun needsImageCheck(page:ObservedPage,now:ObservedPage,claims:List<TaskEvidence.Claim>)=claims.any{c->
    !c.retained && c.page==null && c.quote.isNotBlank() &&
      (page.text.none{it.contains(c.quote,true)} || now.text.none{it.contains(c.quote,true)})
  }
  fun structured(page:ObservedPage):Boolean{
    if(page.blocked || page.hasDraft || page.hasEditor || page.idleReply ||
       page.searchFeedback==SearchFeedback.LOADING || page.positions.size<3 ||
       page.nodes.any{it.kind=="search" || it.imeSearch.isNotEmpty()} ||
       !PostNavigation.readable(page))return false
    // An accessible list elsewhere on the page says nothing about this
    // strip. Check each distinct region before bypassing authorized OCR.
    var structuredStrip=false
    val strips=page.nodes.filter{it.horizontalScroll}.distinctBy{it.bounds to it.key}
    if(strips.size>6)return false // Outside the planner's region budget.
    for(strip in strips){
      val columns=ScrollRegion.columns(page,strip)
      if(columns.isEmpty())return false
      if(columns.size>=3)structuredStrip=true
    }
    if(page.rows.size>=2 && PageFacts.records(page).size>=2)return true
    if((PageFacts.observation(page)?.values?.size?:0)>=3)return true
    return structuredStrip
  }

  // Sample early, preserving the previous total wait for a slow application.
  // A first observation only schedules a second check, never another action.
  fun firstCheck(type:String)=if(type=="scroll")220L else 160L

  /** Advance only the second observation of a populated read-only view.
   * If it is still rendering, consume the rest of the original interval
   * once. Store no page, node, action or authorization in the timer. */
  class Recheck private constructor(val delay:Long,private val start:Long,private val interval:Long){
    fun remaining(sample:ObservedPage?,page:ObservedPage,now:Long):Long{
      val elapsed=(now-start).coerceIn(0L,interval)
      if(elapsed==interval || sample!=null && elapsed>=delay &&
        (page==sample || page.unchangedExceptIds(sample)))return 0L
      return interval-elapsed
    }
    companion object {
      const val VISIBLE=240L
      const val LAUNCH=380L
      fun afterAction(pending:PageDispatch.Pending,page:ObservedPage,changed:Boolean,now:Long):Recheck?{
        val step=pending.step
        if(!changed || pending.uncertain || step.type!="tap" && step.type!="scroll" ||
           pending.page.app!=page.app || pending.page.blocked || pending.page.hasDraft || pending.page.hasEditor ||
           pending.page.window!=page.window || pending.page.viewport!=page.viewport ||
           !structured(page))return null
        return Recheck(if(step.type=="tap")110L else 140L,now,VISIBLE)
      }
      fun afterLaunch(page:ObservedPage,now:Long)=
        if(structured(page))Recheck(140L,now,LAUNCH) else null
    }
  }

  fun pollDelay(attempt:Int)=when(attempt){
    1->160L
    2->240L
    3->360L
    4->480L
    5->540L
    6->300L
    else->null
  }
}

/** Cache only public capability codes for a short burst of planning. No
 * app names, launch intents, permission checks or execution targets survive. */
internal class PlanningCapabilities {
  private var saved:List<String>?=null
  private var locale=""
  private var at=0L
  @Synchronized fun read(now:Long,language:String,load:()->List<String>):List<String>{
    saved?.takeIf{language==locale && now-at in 0L until 20_000L}?.let{return it}
    val fresh=load().toList()
    saved=fresh
    locale=language
    at=now
    return fresh
  }
}
