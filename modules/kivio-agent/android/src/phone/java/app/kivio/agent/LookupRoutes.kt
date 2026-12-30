package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** A single issued query. This is navigation history, never evidence or a
 * source of new taps. IDs are resolved only in the current planner menu. */
internal class LookupRoutes(target:SearchSubject,private val targetQuery:String?) {
  private data class Surface(val window:Int,val query:String?,val tabs:Set<String>)
  private data class Entry(val role:String,val label:String,val key:String)
  private data class Visit(val surface:Surface,val entry:Entry,val section:String,val detail:String)
  private val visited=mutableSetOf<Visit>()
  private var returnFrom:ObservedPage?=null
  private var outcome:String?=null
  private fun visit(p:ObservedPage,n:Control)=entry(n)?.let{
    Visit(surface(p),it,n.section,PublicQuery.key(n.label.substringAfter(" · ",n.detail)))
  }
  private val seen=mutableMapOf<Surface,MutableSet<Entry>>()
  private val anchors=listOfNotNull(target.name,target.creator).map(PublicQuery::attemptKey).toSet()
  private val name=PublicQuery.key(target.name)
  private val parent=target.creator?.let(PublicQuery::key)
  private var branchWindow:Int?=null
  private var last:Surface?=null
  private var fresh=emptySet<Entry>()

  private fun surface(p:ObservedPage)=Surface(p.window,p.lookupEcho,p.selectedTabs)
  private fun entry(n:Control):Entry? {
    if(n.kind!="tap" || n.selected || n.imeSearch.isNotEmpty())return null
    val label=n.title.ifBlank{n.label.substringBefore(" · ")}.trim()
    if(label.isEmpty() || ResultProgress.counter.matches(label))return null
    return Entry(n.role,PublicQuery.attemptKey(label),n.key)
  }
  private fun content(p:ObservedPage)=p.nodes.asSequence().filter{it.inCollection || it.role=="Tab"}
    .mapNotNull(::entry).toSet()

  // A conversation position has already been resolved. A new list has its
  // own order. Project the existing controls by identity, never by offset.
  // Preserve namesakes, navigation controls and unrelated classes of rows.
  private fun row(n:Control)=n.inCollection && n.kind=="tap" && n.role!="Tab" &&
    !n.selected && n.imeSearch.isEmpty() && n.label.isNotBlank()
  private fun exact(n:Control)=row(n) &&
    PublicQuery.key(n.title.ifBlank{n.label.substringBefore(" · ")})==name

  // Split by identity, not by position or inferred category. Nonmatching
  // rows remain separately inspectable. Never substitute a different tap.
  fun align(p:ObservedPage,menu:List<Control>):List<Control>{
    val pending=menu.filterNot{row(it) && visit(p,it) in visited}
    val aligned=if(pending.any{exact(it) && untried(p,it)})
      pending.filterNot{row(it) && !exact(it)} else pending
    if(aligned.size==menu.size)return menu
    AgentTiming.LOOKUP_ROWS_ALIGNED.mark()
    return aligned
  }

  // Secondary rows remain visible. Offer them after reviewing the direct
  // route. A known parent is an independent lookup key, not a substitute.
  fun exploration(p:ObservedPage,menu:List<Control>,controls:List<Control>,review:Boolean):List<Control>{
    if(controls===menu)return emptyList()
    return menu.filter{it !in controls && row(it) && untried(p,it) &&
      (review || parent!=null && entry(it)?.label in anchors)}
  }

  // A confirmed transition from the actual query list grants one return.
  // A lost observation, a different surface or another navigation revokes it.
  fun canReturn(p:ObservedPage)=onBranch(p) && returnFrom?.let{p.unchangedExceptIds(it)}==true &&
    p.nodes.none{it.kind=="search"} && PostNavigation.readable(p)
  fun consumeReturn(p:ObservedPage):Boolean {
    if(!canReturn(p))return false
    returnFrom=null
    return true
  }

  // An exact link to the requested object or its known parent is a reason
  // to reconsider giving up. Other navigation choices still belong to the model.
  private fun lead(p:ObservedPage,n:Control):Boolean {
    val e=entry(n)?:return false
    return (e.label in anchors || n.role=="Tab") && untried(p,n)
  }
  fun hasLead(p:ObservedPage,menu:List<Control>)=menu.any{lead(p,it)}
  fun untried(p:ObservedPage,n:Control):Boolean {
    if(entry(n)==null)return false
    return visit(p,n) !in visited && n.navigationSafe(p.app) &&
      !MediaPlayback.transport(n) && !MediaPlayback.playableRow(n)
  }

  // Compare content across the whole walk, including A -> B -> A. Position,
  // Android node ID, a reordered list and a changed byline don't add a row.
  private fun added(before:ObservedPage,now:ObservedPage)=
    content(now)-content(before)-seen[surface(now)].orEmpty()
  fun advances(before:ObservedPage,now:ObservedPage)=added(before,now).isNotEmpty()

  fun moved(before:ObservedPage,d:Decision,now:ObservedPage,confirmedRead:Boolean){
    val keepReturn=d.type=="scroll" && canReturn(before)
    returnFrom=null
    val src=surface(before)
    val linked=targetQuery!=null && before.window==now.window && (before.lookupEcho==targetQuery || onBranch(before))
    if(!linked || now.lookupEcho!=null)branchWindow=null
    last=surface(now)
    fresh=added(before,now)
    seen.getOrPut(src){mutableSetOf()}.addAll(content(before))
    seen.getOrPut(surface(now)){mutableSetOf()}.addAll(content(now))
    outcome=when(d.type){
      "scroll"->if(fresh.isNotEmpty())"new_content" else "no_new_content"
      "back"->if(now.lookupEcho==targetQuery)"returned" else "return_unconfirmed"
      else->"changed"
    }
    if(d.type=="tap"){
      val chosen=before.nodes.singleOrNull{it.id==d.id}?:return
      when{
        exact(chosen)->AgentTiming.LOOKUP_EXACT.mark()
        row(chosen)->AgentTiming.LOOKUP_SECONDARY.mark()
      }
      visit(before,chosen)?.let{visited.add(it)}
      if(linked && now.lookupEcho==null){
        branchWindow=now.window
        if(confirmedRead && before.lookupEcho==targetQuery && row(chosen) &&
            unambiguousNavigation(before,chosen) && before.viewport==now.viewport &&
            !now.unchangedExceptIds(before) && PostNavigation.readable(now)){
          returnFrom=now
          val labels=(now.headings+now.detailLabels).map(PublicQuery::key)
          outcome=when{
            name in labels->"opened_detail"
            parent!=null && parent in labels->"opened_parent"
            else->"identity_unconfirmed"
          }
        }
      }
      AgentTiming.LOOKUP_BRANCH.mark()
    }else if(d.type=="scroll"){
      if(keepReturn && onBranch(now) && before.selectedTabs==now.selectedTabs)returnFrom=now
      if(fresh.isEmpty())AgentTiming.LOOKUP_REVISIT.mark() else AgentTiming.LOOKUP_ADVANCE.mark()
    }
  }
  private fun unambiguousNavigation(p:ObservedPage,n:Control)=n.navigationSafe(p.app) &&
    !MediaPlayback.transport(n) && !MediaPlayback.playableRow(n) && !PostNavigation.isBack(n) &&
    p.nodes.count{it.id==n.id}==1
  fun lastOutcome()=outcome
  fun onBranch(p:ObservedPage)=branchWindow==p.window && last==surface(p) && p.lookupEcho==null
  fun leave(){branchWindow=null;last=null;fresh=emptySet();returnFrom=null;outcome=null}
  fun advanced(p:ObservedPage)=last==surface(p) && fresh.isNotEmpty()
  fun annotate(out:JSONObject,p:ObservedPage,menu:List<Control>){
    fun ids(field:String,test:(Control)->Boolean){
      val values=menu.filter(test).map{it.id}.take(12)
      if(values.isNotEmpty())out.put(field,JSONArray(values))
    }
    // Recompute the identity evidence on every observation, independently
    // of the last action (e.g. a scroll inside an unrelated detail page).
    val visible=(p.headings+p.detailLabels).filter{it.isNotBlank() && it in p.text}
    val keys=visible.map(PublicQuery::key)
    val identity=when{
      name in keys->"target_visible"
      parent!=null && parent in keys->"parent_visible"
      visible.isNotEmpty()->"identity_unconfirmed"
      else->"unknown"
    }
    out.put("outcome",outcome).put("identity",identity)
    if(visible.isNotEmpty())out.put("currentHeadings",JSONArray(visible.take(6).map{ScreenPrivacy.scrub(it).take(96)}))
    ids("backControls"){PostNavigation.isBack(it)}
    if(visited.isNotEmpty())out.put("openedCount",visited.size)
    ids("leads"){lead(p,it)}
    ids("exactRows",::exact)
    if(parent!=null)ids("parentRows"){row(it) && PublicQuery.key(it.title.ifBlank{it.label.substringBefore(" · ")})==parent}
    if(last==surface(p))ids("newRows"){entry(it) in fresh}
    if(visited.isNotEmpty())ids("visited"){n->visit(p,n) in visited}
  }
}

/** A suggestion can only refer to a visible navigation control. Never tag
 * list entries (contacts, items, history), editor contents or media labels. */
internal fun List<Control>.navigationAnchors():Map<Int,String> = asSequence()
  .filter{it.kind=="tap" && !it.selected && !it.inCollection && it.fileZone.isEmpty() &&
    it.imeSearch.isEmpty() && it.label.length in 1..48 && it.label.none(Char::isDigit) &&
    !MediaPlayback.transport(it) && NavigationGoal.safe(it.label) && ScreenPrivacy.scrub(it.label)==it.label}
  .associate{it.id to (it.role+"\n"+it.key+"\n"+it.label)}
