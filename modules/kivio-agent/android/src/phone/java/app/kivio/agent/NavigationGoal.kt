package app.kivio.agent

data class TargetApp(val packageId:String,val title:String,val defaultCalculator:Boolean=false,val defaultMusic:Boolean=false)

/** Resolve a literal app alias only after model selection. Exact package names
 * prevent unrelated apps from claiming a well-known app's alias. */
internal object NavigationGoal {
  private val aliases=mapOf(
    "com.twitter.android" to listOf("X","Twitter","推特"),
    "com.tencent.mm" to listOf("微信","WeChat"),
    "com.android.chrome" to listOf("Chrome","谷歌浏览器"),
    "com.android.deskclock" to listOf("时钟","Clock"),
    "com.google.android.deskclock" to listOf("时钟","Clock"),
    "com.android.documentsui" to listOf("文件管理器","文件","Files"),
    "com.google.android.documentsui" to listOf("文件管理器","文件","Files")
  )
  fun alias(packageId:String,name:String)=aliases[packageId]?.any{it.equals(name,true)}==true
  fun alias(app:TargetApp,name:String)=alias(app.packageId,name) || AppNames.qualified(app,name)
  private val groups=listOf(
    listOf("秒表","Stopwatch"),listOf("计时器","倒计时","Timer","Timers"),
    listOf("闹钟","Alarm","Alarms"),listOf("时钟","Clock","世界时钟"),
    listOf("今天","Today","Go to today"),listOf("日历","Calendar"),listOf("日程","Agenda","Schedule"),
    listOf("最近","最近使用","Recent","Recents"),listOf("收藏","收藏夹","Favorites","Starred"),
    listOf("首页","主页","Home"),listOf("搜索","Search"),listOf("相册","Albums"),
    listOf("历史记录","History"),listOf("列表","List"),listOf("更多选项","More options","More"),
    listOf("下载","下载目录","下载内容","Downloads"),listOf("图片","Images","Pictures"),
    listOf("文档","Documents"),listOf("音频","Audio"),listOf("视频","Videos"),
    listOf("设置","Settings"),listOf("菜单","Menu","Open navigation drawer","Show roots","Navigation drawer","显示根目录"),
    listOf("返回","Navigate up","Back","向上导航"),listOf("帮助","Help")
  )
  fun safe(value:String)=NavigationSafety.safe(value)
  fun names(step:String)=(listOf(step)+groups.firstOrNull{g->g.any{it.equals(step,true)}}.orEmpty()).distinctBy{it.lowercase()}
  // These are desired outcomes, not a queue of clicks. A destination can require
  // zero clicks, opening a navigation drawer, scrolling or a model decision.
  data class Goal(val app:TargetApp,val query:String,val lookup:LookupTarget?=null)
}

internal data class Control(
  val id:Int,val label:String,val role:String,val key:String,val selected:Boolean,
  val bounds:String,val kind:String,val context:String="",val fileZone:String="",
  val inCollection:Boolean=false,val imeSearch:String="",
  val title:String="", val detail:String="", val section:String="",val clockTab:Boolean=false,
  val clockTitle:String="",val granular:Boolean=false,val shortSwipe:Boolean=false,
  val listSlop:Int?=null
) {
  fun matches(name:String)=clockTab && clockTitle.isNotBlank() && clockTitle==name ||
    label.equals(name,true)||key.replace('_',' ').equals(name,true)||
    label.split(" · ").any{it.equals(name,true)}
}
internal data class ObservedPage(
  val app:String,val window:Int,val nodes:List<Control>,val text:List<String>,val blocked:Boolean=false,
  val headings:Set<String> = emptySet(), val fileMessage:String="", val mathInput:String="", val mathResult:String="",
  val indicators:Map<String,Set<String>> = emptyMap(), val entries:Set<String> = emptySet(),
  val rows:List<List<String>> = emptyList(),val hasEditor:Boolean=false,val hasDraft:Boolean=false,
  val readingRows:List<List<String>> = emptyList(),val positions:List<ScreenLine> = emptyList(),
  val viewport:List<Int> = emptyList(),val selectedTabs:Set<String> = emptySet(),
  val searchFeedback:SearchFeedback=SearchFeedback.UNKNOWN,
  val observation:PageFacts.Observation?=null,
  val idleReply:Boolean=false,
  val nativeStrips:List<ScrollRegion.Strip> = emptyList(),
  val switches:List<SwitchReading> = emptyList(),
  // Local vetoes only. Omitted or disabled controls still occupy pixels.
  val excludedHits:List<ScreenLine> = emptyList(),
  // Exact match to a search this live task issued. Never arbitrary editor text.
  val lookupEcho:String?=null,
  // Local provenance only. A native detail label may also occur in a
  // search control. Do not infer this distinction from deduplicated text.
  val detailLabels:Set<String> = emptySet(),
  // Local observation for a system search intent only. It does not
  // remove the editor/draft veto for typing, navigation or completion.
  val passiveSearchResults:Boolean=false
) {
  // Ignore clocks, animation and bounds for progress. Use full controls for action validation.
  val structure get()=listOf(app,window,selectedTabs,nodes.map{listOf(it.kind,it.key,it.label,it.selected,it.fileZone,it.inCollection,it.clockTab,it.clockTitle)}).hashCode()
  // A calculator keypad stays put while its display changes.
  val actionState get()=if(mathInput.isEmpty() && mathResult.isEmpty())structure
    else 31*(31*structure+mathInput.hashCode())+mathResult.hashCode()
  /** An ordinary read has its own anchors. A card can resize, insert a
   * child, or drop out of the accessibility tree while it is off topic.
   * Never use this comparison alone as a receipt or as a tap target. */
  fun sameReadSurface(before:ObservedPage):Boolean{
    if(blocked || before.blocked || app!=before.app || window!=before.window ||
       viewport!=before.viewport || selectedTabs!=before.selectedTabs || headings!=before.headings ||
       hasDraft || before.hasDraft || hasEditor || before.hasEditor ||
       searchFeedback!=before.searchFeedback || mathInput!=before.mathInput || mathResult!=before.mathResult)return false
    return this===before || readAnchors()==before.readAnchors()
  }
  fun readAnchors():List<Control> = nodes.filter{node->
    node.kind=="search" || node.imeSearch.isNotEmpty() || node.clockTab || node.fileZone.isNotEmpty() ||
      node.selected && !node.inCollection || !node.navigationSafe(app)
  }.map{it.copy(id=0)}
  /** Only an unchanged, unambiguous navigation target may survive a refresh.
   * TaskEvidence also checks the live task and both request-specific permits. */
  fun stableNavigation(before:ObservedPage,d:Decision):Boolean{
    if(!sameReadSurface(before) || !stillApplies(before,d))return false
    val target=before.nodes.singleOrNull{it.id==d.id}?:return false
    if(nodes.singleOrNull{it.id==d.id}!=target || target.bounds.isBlank() || target.selected ||
       target.inCollection && !target.scrollDirection || target.imeSearch.isNotEmpty() || !target.navigationSafe(app))return false
    when(d.type){
      "tap"->if(target.kind!="tap")return false
      "scroll"->if(!target.scrollDirection)return false
      else->return false
    }
    fun unique(page:ObservedPage)=page.nodes.count{it.key==target.key && it.role==target.role &&
      it.kind==target.kind && it.label==target.label && (!target.scrollDirection || it.bounds==target.bounds)}==1
    return unique(before) && unique(this)
  }
  fun routeState(d:Decision):Int{
    if(d.type!="tap")return actionState
    val input=nodes.singleOrNull{it.kind=="search" && it.id==d.id && it.imeSearch.isNotEmpty()}?:return actionState
    return 31*actionState+PublicQuery.key(input.context).hashCode()
  }
  /** Negative evidence only. The collector can number a new tree differently
   * even when nothing has changed. This never authorizes a tap or a launch. */
  fun unchangedExceptIds(before:ObservedPage):Boolean {
    if(before.nodes.size!=nodes.size || before.copy(nodes=nodes)!=this)return false
    val oldIds=HashSet<Int>()
    val newIds=HashSet<Int>()
    return nodes.indices.all{i->
      val node=nodes[i]
      val old=before.nodes[i]
      oldIds.add(old.id) && newIds.add(node.id) && old.copy(id=node.id)==node
    }
  }
  private fun changedCalculation(before:ObservedPage)=
    (mathInput.isNotBlank() || mathResult.isNotBlank()) &&
      (mathInput!=before.mathInput || mathResult!=before.mathResult)
  fun contains(target:String):Boolean {
    val names=NavigationGoal.names(target)
    if(selectedTabs.isNotEmpty() && names.any{it in PageFacts.clockTabs})
      return selectedTabs.singleOrNull()?.let{it in names}==true
    val matches=nodes.filter{it.kind=="tap" && names.any(it::matches)}
    return matches.any{it.selected} || matches.isEmpty() && headings.any{heading->names.any{heading.equals(it,true)}}
  }
  fun safeRoute(before:ObservedPage,d:Decision):Boolean {
    if(d.reason!="page" && d.reason!="drawer")return true
    if(before.blocked || blocked || before.window!=window || before.app!=app || selectedTabs!=before.selectedTabs ||
      before.nodes!=nodes || hasDraft || hasEditor!=before.hasEditor || headings!=before.headings)return false
    val node=nodes.singleOrNull{it.id==d.id}?:return false
    return node.fileZone.isEmpty() || !hasEditor && nodes.none{it.kind=="search"} &&
      VisibleNavigation.permits(this,node,"")
  }
  /** Moving counters must not invalidate an unrelated button. Always re-check its
   * identity, bounds, semantics and uniqueness in the same live app window. */
  fun stillApplies(before:ObservedPage,d:Decision):Boolean{
    if(blocked || before.blocked || window!=before.window || app!=before.app || selectedTabs!=before.selectedTabs)return false
    if(changedCalculation(before) || before.changedCalculation(this))return false
    // The progress hash intentionally ignores bounds and field contents.
    // It is never sufficient proof that a pending action is still safe.
    if(nodes==before.nodes)return true
    if(d.type in setOf("tap","type","scroll")){
      val target=before.nodes.singleOrNull{it.id==d.id}?:return false
      if(target.key.isBlank() && target.label.isBlank() &&
        !(d.type=="scroll" && target.scrollDirection && target.bounds.isNotBlank() && sameReadSurface(before)))return false
      return target in nodes && nodes.count{it.key==target.key && it.label==target.label &&
        it.kind==target.kind && it.role==target.role && (!target.scrollDirection || it.bounds==target.bounds)}==1
    }
    // Progress/read-only decisions are valid when only the clock counter changed,
    // never when another actionable label (e.g. Start vs Pause) changed.
    if(!app.contains("deskclock"))return false
    fun stable(page:ObservedPage)=page.nodes.map{node->
      if(node.key.startsWith("stopwatch_time") || node.key.startsWith("stopwatch_hundredths") ||
        node.key in setOf("stopwatch_circle","stopwatch_page","stopwatch_fragment","stopwatch_time_wrapper") ||
        Regex("^[0-9:. ,·]+$").matches(node.label))node.copy(label="") else node
    }
    return stable(this)==stable(before)
  }
  fun changedSince(before:ObservedPage,d:Decision):Boolean{
    if(blocked||before.blocked||app!=before.app)return false
    val tapped=before.nodes.firstOrNull{it.id==d.id}?:return false
    return when(d.type){
      "type" ->nodes.any{it.kind=="search"&&it.context==d.value&&it.context!=tapped.context}
      "scroll" ->ScrollRegion.changed(before,this,tapped)
      "tap" ->{
        val selected=!tapped.selected && nodes.any{it.selected && it.kind=="tap" && (it.label==tapped.label ||
          (it.key.isNotEmpty()&&it.key==tapped.key&&it.bounds==tapped.bounds))}
        val arrived=tapped.label.isNotEmpty()&&contains(tapped.label)&&!before.contains(tapped.label)
        val stillPresent=nodes.any{it.kind=="tap"&&it.key==tapped.key&&it.label==tapped.label}
        val updated=tapped.key.isNotEmpty() && nodes.any{it.key==tapped.key && it.kind==tapped.kind &&
          it.bounds==tapped.bounds && it.label!=tapped.label && it.label.isNotBlank()}
        selected || updated || arrived || changedCalculation(before) || window!=before.window || (!stillPresent && structure!=before.structure)
      }
      else ->false
    }
  }
  fun unique(name:String):Control?{
    val names=NavigationGoal.names(name)
    return nodes.filter{it.kind=="tap"&&names.any(it::matches)}.singleOrNull()
  }
}

/** A disclosure, inbox or in-place search can add readable results without
 * changing any tab, button, window or selection state. A second observation
 * can justify reading the page again, never marking a goal complete. Avoid
 * treating moving clocks, counters, reordered rows or one-frame text as data. */
internal class ContentArrival {
  private var prior:Set<String> = emptySet()
  fun clear(){prior=emptySet()}

  fun afterTap(before:ObservedPage,action:Decision,now:ObservedPage):Boolean{
    if(action.type!="tap" || before.blocked || now.blocked || now.app!=before.app ||
       now.window!=before.window || before.nodes.none{it.id==action.id && (it.kind=="tap" || it.kind=="search" && it.imeSearch.isNotEmpty())}){
      clear()
      return false
    }
    val old=before.text.toHashSet()
    val incoming=now.text.filterNot{it in old}
    if(incoming.isEmpty()){clear();return false}
    // Compare only local text shapes. No matching of user words, action names
    // or languages. Neither the shapes nor the candidate text leave this task.
    fun shape(s:String)=s.filter{it.isLetter()}.lowercase()
    val existing=old.mapTo(HashSet(),::shape)
    val novel=incoming.mapTo(HashSet(),::shape).filterTo(HashSet()){it.length>=2 && it !in existing}
    val stable=novel.any{it in prior}
    prior=if(stable)emptySet() else novel
    return stable
  }
}

internal enum class ScrollAmount { PAGE, SMALL, FINE }

internal data class Decision(val type:String,val id:Int=-1,val value:String="",val reason:String="",
                             val checks:List<TaskEvidence.Claim> = emptyList(),
                             val surveys:Map<Int,PostSurvey.Review> = emptyMap(),
                             val amount:ScrollAmount=ScrollAmount.PAGE,val requestsImage:Boolean=false,val imageBrief:String="",
                             val visual:VisualNavigation.Target?=null,val subject:SearchSubject?=null,
                             val requestedInput:Boolean=false){
  val smallScroll get()=amount!=ScrollAmount.PAGE
}

/** No arbitrary total action cap. Account for stalled observations and recurring
 * decisions at the same objective, including a model oscillating between pages. */
internal class LoopWatch {
  private val trail=ArrayDeque<Triple<Int,String,Int>>()
  fun clear(){trail.clear()}
  private fun signature(screen:Int,choice:Decision,scroll:Int?,page:ObservedPage?):Triple<Int,String,Int>{
    // The planning loop can respond to an overshoot by selecting a short
    // step. A new node id alone must never reset the repetition guard.
    if(scroll!=null && choice.type=="scroll")return Triple(scroll,choice.type,if(choice.smallScroll)1 else 0)
    // A different authorized search is a new route on the same layout.
    // Do not retain the raw text in the loop detector.
    val state=if(choice.type=="type")31*screen+PublicQuery.key(choice.value).hashCode() else screen
    // routeState already includes the ordered control structure. An
    // accessibility refresh can assign the same controls new transient
    // ids. Use the position only for refusal, never for dispatch.
    val ordinal=if(page!=null && choice.type in setOf("tap","type"))
      page.nodes.indexOfFirst{it.id==choice.id} else -1
    return Triple(state,choice.type,if(ordinal<0)choice.id else ordinal.inv())
  }
  @JvmOverloads fun permits(screen:Int,choice:Decision,scroll:Int?=null,page:ObservedPage?=null):Boolean{
    val key=signature(screen,choice,scroll,page)
    return trail.count{it==key}<2
  }
  @JvmOverloads fun accept(screen:Int,choice:Decision,scroll:Int?=null,page:ObservedPage?=null):Boolean{
    val signature=signature(screen,choice,scroll,page)
    if(trail.count{it==signature}>=2)return false
    trail.addLast(signature)
    if(trail.size>14)trail.removeFirst()
    return true
  }
}

internal object ElementPlanner {
  private val drawer=listOf("Open navigation drawer","Show roots","Show navigation drawer","菜单","打开抽屉式导航栏","显示根目录","导航菜单","更多选项")
  fun next(page:ObservedPage,target:String,tried:Set<String>):Decision?{
    if(page.blocked || !NavigationGoal.safe(target))return null
    if(target.isBlank())return Decision("arrived")
    val field=page.nodes.singleOrNull{it.kind=="search"}
    val keyword=Regex("""^(?:搜索|搜一下|查找|search\s+)[：:\s“「]*(.+?)[」”]?$""",RegexOption.IGNORE_CASE)
      .matchEntire(target)?.groupValues?.get(1)?.trim()
    if(!keyword.isNullOrBlank()){
      if(field!=null)return Decision("type",field.id,keyword)
      page.unique("搜索")?.let{return Decision("tap",it.id)}
    }
    val exact=page.unique(target)
    if(exact!=null)return if(exact.selected)Decision("arrived") else Decision("tap",exact.id)
    if(page.nodes.any{it.kind=="tap" && NavigationGoal.names(target).any(it::matches)})return null
    if(page.contains(target))return Decision("arrived")
    if(target in listOf("下滑","向下滚动","下翻","上滑","向上滚动","上翻")){
      val direction=if(target.startsWith("上")||target.startsWith("向上"))"up" else "down"
      page.nodes.firstOrNull{it.kind==direction}?.let{return Decision("scroll",it.id)}
    }
    // Navigation landmarks are a fallback only for an explicit, short destination.
    if(target.length<=24 && "drawer" !in tried){
      drawer.firstNotNullOfOrNull{page.unique(it)}?.let{return Decision("tap",it.id,reason="drawer")}
    }
    val scroll=page.nodes.firstOrNull{it.kind=="down"}
    if(scroll!=null && target.length<=24 && "scroll" !in tried)return Decision("scroll",scroll.id,reason="explore")
    return null
  }
}
