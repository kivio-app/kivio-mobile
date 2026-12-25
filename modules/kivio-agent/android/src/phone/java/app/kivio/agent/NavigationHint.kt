package app.kivio.agent

/** A single conditional destination from this task's last model reply.
 * No queue, coordinates from the model, or authority to dispatch. The next
 * live observation still has to pass the normal planner and device checks. */
internal class NavigationHint(private val now:()->Long=System::nanoTime) {
  data class Scope(val request:String,val objective:String,val step:Int,val foreground:Boolean)
  private data class Plan(val first:Decision,val scope:Scope,val title:String,val time:Long)
  private data class Arrival(val plan:Plan,val window:Int,val app:String,val viewport:List<Int>,val node:Control,
                             val selection:Set<String>,val headings:Set<String>)
  private var pending:Plan?=null
  private var arrival:Arrival?=null

  @Synchronized fun clear(){pending=null;arrival=null}
  @Synchronized fun offer(step:Decision,scope:Scope,title:Any?){
    clear()
    if(step.type!="tap" || step.value.isNotEmpty() || step.reason.isNotEmpty() || step.checks.isNotEmpty() ||
      title !is String || title.length !in 2..40 || !VisibleNavigation.simpleTitle(title))return
    pending=Plan(step,scope,title,now())
  }

  // Compare the raw trees before any foreground filtering or control budget.
  @Synchronized fun observed(before:ObservedPage,step:Decision,after:ObservedPage):Boolean{
    val plan=pending
    clear()
    if(plan==null || plan.first!==step || before.app!=after.app || before.window!=after.window ||
        before.viewport!=after.viewport || before.structure==after.structure || !eligible(before) || !eligible(after) ||
        before.nodes.any{it.label.equals(plan.title,true)} || before.text.any{it.equals(plan.title,true)})return false
    val first=before.nodes.singleOrNull{it.id==step.id}?:return false
    if(resolve(before,first.label,plan.scope)!=first)return false
    val found=resolve(after,plan.title,plan.scope)?:return false
    arrival=Arrival(plan,after.window,after.app,after.viewport,found.copy(id=0),after.selectedTabs,after.headings)
    return true
  }

  @Synchronized fun take(scope:Scope?,page:ObservedPage,offered:List<Control>):Control?{
    val match=arrival
    clear()
    if(match==null || scope==null || scope!=match.plan.scope || page.window!=match.window || page.app!=match.app ||
        page.viewport!=match.viewport || page.headings!=match.headings || page.selectedTabs!=match.selection ||
        now()-match.plan.time !in 0L..5_000_000_000L || !eligible(page))return null
    val node=resolve(page,match.plan.title,scope)?:return null
    return node.takeIf{it.copy(id=0)==match.node && offered.singleOrNull{other->other.id==it.id}==it}
  }

  private fun resolve(page:ObservedPage,title:String,scope:Scope):Control?{
    if(!VisibleNavigation.simpleTitle(title))return null
    val node=page.nodes.singleOrNull{it.label.equals(title,true)}?:return null
    if(node.kind!="tap" || node.inCollection || node.selected || node.context.isNotBlank() ||
        node.section.isNotEmpty() || node.detail.isNotEmpty() || node.title.isNotEmpty() ||
        bounds(node,page.viewport)==null || !VisibleNavigation.permits(page,node,scope.request))return null
    return node
  }

  companion object {
    const val GUIDE="若明确还要进入下一层，可在 tap 中附 thenTap 字符串，只填下一页预计新出现的普通导航入口完整标题。只允许一个，不填编号、坐标、搜索或操作按钮。不确定就省略。"
    fun eligible(page:ObservedPage)=page.window>=0 && !page.hasDraft && !page.hasEditor && !page.idleReply &&
      page.mathInput.isEmpty() && page.mathResult.isEmpty() && page.searchFeedback==SearchFeedback.UNKNOWN &&
      !ScreenPrivacy.shouldHideImage(page) && page.text.none(ScreenPrivacy.sensitiveCaption::containsMatchIn) &&
      page.nodes.none{it.kind=="search" || it.imeSearch.isNotBlank() || ScreenPrivacy.sensitiveCaption.containsMatchIn(it.label)}
    private fun bounds(node:Control,view:List<Int>):List<Int>?{
      val box=node.bounds.split(' ').map{it.toIntOrNull()?:return null}
      if(box.size!=4 || view.size!=4)return null
      val (l,t,r,b)=box
      return box.takeIf{l>=view[0] && t>=view[1] && r<=view[2] && b<=view[3] && l<r && t<b}
    }

    /** Annotate an existing, keyed native button only. Never manufacture a
     * node, replace a native label, infer a click point or grant a permit. */
    fun annotate(page:ObservedPage,reading:ScreenReading?,controls:org.json.JSONArray){
      if(reading==null || !reading.complete || reading.privateImage || page.viewport.size!=4 ||
          reading.width!=page.viewport[2]-page.viewport[0] || reading.height!=page.viewport[3]-page.viewport[1] ||
          !eligible(page))return
      val taps=page.nodes.filter{it.kind=="tap"}
      val unnamed=taps.filter{it.label.isBlank() && it.key.isNotBlank() && !it.selected && !it.inCollection &&
        it.role in setOf("Button","ImageButton","Tab") && it.navigationSafe(page.app)}
      if(unnamed.isEmpty())return
      val areas=taps.associateWith{bounds(it,page.viewport)?:return}
      fun overlaps(box:List<Int>,line:ScreenLine)=box[0]<line.right && box[2]>line.left &&
        box[1]<line.bottom && box[3]>line.top
      for(node in unnamed){
        val box=areas.getValue(node)
        val line=reading.lines.singleOrNull{overlaps(box,it)}?:continue
        if(line.left>=line.right || line.top>=line.bottom || line.left<box[0] || line.right>box[2] ||
            line.top<box[1] || line.bottom>box[3] || !VisibleNavigation.simpleTitle(line.text) ||
            areas.values.count{overlaps(it,line)}!=1 || reading.lines.count{it.text.equals(line.text,true)}!=1 ||
            taps.any{it.label.equals(line.text,true)} ||
            page.positions.any{overlaps(box,it) && !it.text.equals(line.text,true)})continue
        for(i in 0 until controls.length()){
          val target=controls.getJSONObject(i)
          if(target.optInt("id")==node.id && target.optString("kind")=="tap" && target.optString("name").isBlank())
            target.put("ocrLabel",line.text)
        }
      }
    }
  }
}
