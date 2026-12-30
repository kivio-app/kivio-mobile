package app.kivio.agent

internal val Control.horizontalScroll get()=kind=="left" || kind=="right"
internal val Control.scrollDirection get()=horizontalScroll || kind=="up" || kind=="down"

/** Keep the original accessible name and resource ID at every check. An
 * exception for a read-only list or search is never an exception for an
 * arbitrary button with the same resource ID. */
internal fun Control.navigationSafe(app:String):Boolean=when(kind){
  "up","down","left","right"->VisibleScroll.safe(app,role,key,label)
  else->NavigationGoal.safe(label+" "+key) ||
    VisibleNavigation.profileSearch(app,
      if(kind=="tap" && label==imeSearch && VisibleNavigation.searchAction(imeSearch))"search" else kind,
      role,key,listOf(label),inCollection) ||
    kind=="tap" && PostResultPage.searchChrome(app,role,key,listOf(label),inCollection)
}

/**
 * The model selects the next step. This boundary limits what it can
 * actuate on a user's main display. Never derive a task from a keyword.
 */
internal object VisibleNavigation {
  private const val X="com.twitter.android"
  private val files=setOf("com.android.documentsui","com.google.android.documentsui")
  private val roots=listOf("下载","最近","图片","音频","视频","文档")
  private val tabs=roots+listOf("首页","收藏","搜索","返回","菜单","设置","更多选项","日程","今天","相册","时钟","秒表","闹钟","计时器","历史记录","帮助")
  // Only ordinary named navigation, never result rows, messages or search submission.
  private val simpleTabs=tabs.filterNot{it=="搜索" || it=="返回"}.flatMap(NavigationGoal::names)
    .map{it.lowercase()}.toSet()
  fun simpleTitle(title:String)=title.lowercase() in simpleTabs
  private val roles=setOf("Button","ImageButton","Tab","TextView","View","FrameLayout","LinearLayout")
  private val sections=setOf("最新动态","近期动态","最近动态","最新消息","收件箱","消息","消息中心","通知","动态","私信",
    "最新","趋势","探索","发现","聊天","推荐","推荐内容","为你推荐","热门","通知中心","提醒","对话","搜索结果",
    "Recent updates","Latest updates","Recent activity","Activity","Inbox","Messages","Notifications",
    "Updates","Latest","Trending","Explore","Chats","Direct messages","For you","Discover","Top","Conversations")
    .map{it.lowercase()}.toSet()
  private val names=tabs.flatMap(NavigationGoal::names).map{it.lowercase()}.toSet()+sections
  private val find=setOf("搜索","查找","search","find")
  private val results=setOf("最新","热门","最新动态","近期动态","最近动态","趋势",
    "latest","top","latest updates","recent updates","trending")
  // Exact navigation labels only. Do not broaden the editor's IME action
  // labels or accept a similarly named row in another application's feed.
  private val xSearch=setOf("search x","search twitter","search and explore","搜索 x","搜索x",
    "搜索 twitter","搜索推特","搜索和探索","搜索与探索","搜索和发现","搜索与发现")
  private val profileFind=setOf("search posts","search tweets","search this profile","search posts from this account",
    "search this user's posts","search this account's posts","搜索帖子","搜索推文","搜索此用户的帖子","搜索此个人资料")
  private val searchTitles=find+"search posts"
  private val profileKeys=setOf("","search","action_search","search_button","btn_search","menu_search","profile_search",
    "search_posts","search_posts_button","search_bar","search_icon","search_src_text","search_text","search_input",
    "search_edit_text","search_view","search_query","toolbar_search","profile_search_button")
  private val searchIcons=setOf("search","action_search","menu_search","search_button","search_icon","btn_search",
    "search_posts","search_posts_button","toolbar_search","profile_search","profile_search_button")
  private val icons=setOf("ImageButton","Button","ImageView")
  private val editors=setOf("EditText","AutoCompleteTextView","SearchView","View")
  private val postKeys=setOf("search_posts","search_posts_button")
  // "post" is normally an unsafe action. Accept only exact X search metadata
  // outside a feed, with no extra title, action or user-controlled suffix.
  fun profileSearch(app:String,kind:String,role:String,key:String,words:List<String>,inCollection:Boolean):Boolean{
    if(app!=X || inCollection || key !in profileKeys)return false
    when(kind){
      "tap"->if(role !in roles && role !in icons)return false
      "search"->if(role !in editors)return false
      else->return false
    }
    val names=words.map{it.trim().lowercase()}.filter{it.isNotEmpty()}.distinct()
    if(names.isEmpty())return key in postKeys && (kind=="search" || role in icons)
    val label=names.singleOrNull()?:return false
    return label in profileFind || key in postKeys && (label in find || label in xSearch)
  }
  // A count is ancillary to a tab. Never discard free text that follows
  // a separator, which may turn a navigation tab into a different action.
  private const val COUNT="""[0-9]{1,4}\+?"""
  private const val STATUS="""(?:unread(?: messages?| notifications?)?|new (?:messages?|notifications?)|(?:条|个)?\s*(?:未读(?:消息|通知)?|新消息|新通知))"""
  private val badge=Regex("""^(?:[\s,，·•:：]+$COUNT(?:\s*$STATUS)?|\s*[(（]$COUNT(?:\s*$STATUS)?[)）])$""")
  // Accessibility tab position is metadata. Strip only a complete bounded
  // ordinal, never arbitrary text after a comma.
  private val ordinal=Regex("""[,，]\s*(?:第\s*(\d{1,3})\s*个选项卡[,，]\s*共\s*(\d{1,3})\s*个选项卡|tab\s+(\d{1,3})\s+of\s+(\d{1,3}))$""")
  private val messaging=setOf("消息","消息中心","私信","收件箱","聊天","对话","messages","direct messages","inbox","chats","conversations")
  fun messageSection(label:String)=sectionName(label.trim().lowercase()) in messaging
  private fun caption(node:Control,app:String):String? {
    val raw=node.label.trim().lowercase()
    if(app==X){
      if(raw in xSearch || raw.isEmpty() && node.key in searchIcons && node.role in icons)
        return "search"
      if(raw in profileFind)return "search posts"
    }
    return sectionName(raw)
  }
  private fun sectionName(raw:String):String? {
    if(raw in names || raw in find)return raw
    ordinal.find(raw)?.let{suffix->
      val (i,n)=suffix.groupValues.drop(1).mapNotNull{it.toIntOrNull()}
      if(i in 1..n)return raw.take(suffix.range.first).trimEnd().takeIf{it in sections || it in find}
    }
    val split=raw.indexOfFirst{it.isDigit() || it=='(' || it=='（'}
    if(split<1)return null
    val base=raw.take(split).trimEnd(' ', ',', '，', '·', '•', ':', '：')
    return base.takeIf{it in sections && badge.matches(raw.drop(base.length))}
  }
  fun searchAction(label:String?):Boolean=label?.trim()?.lowercase() in find
  fun searchPlaceholder(label:String)=label.trim().lowercase().let{it in find || it in xSearch}
  fun searchEntry(app:String,node:Control)=node.kind=="tap" && !node.inCollection &&
    node.imeSearch.isEmpty() && caption(node,app) in searchTitles
  // A focused native editor may put the placeholder in its accessibility
  // text rather than hintText, or expose Search only through the IME or
  // its own SearchView. Never infer an editor from a recent search row.
  fun focusedSearch(role:String,key:String,focused:Boolean,writable:Boolean,inCollection:Boolean,
                    hint:String?,ime:String?,container:String?):Boolean {
    if(!focused || !writable || inCollection || role !in editors && role!="SearchAutoComplete" ||
       key.lowercase() !in setOf("","input","edit_text","text_field","text_input","query") ||
       !canEditSearch(ime))return false
    val placeholder=hint.orEmpty().trim().lowercase()
    if(placeholder.isNotEmpty() && !searchPlaceholder(placeholder))return false
    return placeholder.isNotEmpty() || searchAction(ime) ||
      container in setOf("SearchView","SearchBar","search_bar","search_view","search_box","search_input")
  }
  fun resultTab(node:Control,app:String)=app==X && node.kind=="tap" && !node.inCollection &&
    !node.selected && caption(node,app) in results
  private fun navigationRole(app:String,node:Control)=node.role in roles ||
    app==X && node.role=="ImageView" && caption(node,app) in searchTitles
  // A depth-first traversal can visit a hundred rows before their container.
  // Keep the search bar and navigation controls ahead of ordinary list rows.
  // The model's smaller on-device window should see the same routes first.
  fun priority(app:String,node:Control):Int=when{
    node.kind=="search" || node.imeSearch.isNotEmpty()->4
    app!=X->when{
      node.scrollDirection && node.navigationSafe(app)->2
      node.kind=="tap" && !node.inCollection && (node.selected || node.clockTab ||
        node.fileZone.isNotEmpty() || caption(node,app)!=null)->3
      else->0
    }
    PostResultPage.priority(node)->3
    node.scrollDirection->2
    node.kind!="tap" || node.inCollection || !navigationRole(app,node)->0
    else->when(caption(node,app)){
      in searchTitles->3
      in results,"返回","back","navigate up","向上导航"->1
      else->0
    }
  }
  fun ordered(app:String,nodes:List<Control>)=if(nodes.size>18)
    nodes.sortedByDescending{priority(app,it)} else nodes
  fun unavailableSubmit(page:ObservedPage,node:Control,query:VisibleQuery?)=
    node.kind=="tap" && page.nodes.any{
      it.kind=="search" && it.context.isNotEmpty() &&
        (caption(node,page.app) in searchTitles || PostResultPage.suggestion(page,node,it)) &&
        (query?.matches(page,it)!=true || query.spent)
    }

  /** An explicit search button beside a populated editor consumes the same
   * one submission as a named IME action. A generic Enter never qualifies. */
  fun submitButton(page:ObservedPage,step:Decision):Boolean{
    if(page.app!=X || step.type!="tap")return false
    val button=page.nodes.singleOrNull{it.id==step.id}?:return false
    val field=page.nodes.singleOrNull{it.kind=="search"}?:return false
    return button.kind=="tap" && field.context.isNotEmpty() && !field.inCollection &&
      (caption(button,page.app) in searchTitles && PostResultPage.adjacent(field,button) ||
       PostResultPage.suggestion(page,button,field))
  }

  // Keep only the ability to replace this task's submitted public query.
  // Navigating the results never grants another turn on the search key.
  fun keepsEditor(page:ObservedPage,step:Decision,request:String,query:VisibleQuery?):Boolean{
    if(query?.canRefine(page,request)!=true)return false
    val target=page.nodes.singleOrNull{it.id==step.id}?:return false
    if(!permits(page,target,request,query))return false
    return when(step.type){
      "scroll"->target.kind=="up" || target.kind=="down"
      "tap"->target.kind=="tap" && caption(target,page.app) in results
      else->false
    }
  }
  // Local loop detection only. A recycler can reassign every node id
  // without changing the content. A different list, direction, search,
  // selected tab or actual new item must remain independently available.
  fun readScroll(page:ObservedPage,step:Decision):Int? {
    if(step.type!="scroll")return null
    val node=page.nodes.singleOrNull{it.id==step.id}?:return null
    return readScroll(page,node)
  }
  fun readScroll(page:ObservedPage,node:Control):Int? {
    if(!node.scrollDirection || page.hasEditor || !node.navigationSafe(page.app) ||
       node.horizontalScroll && !horizontalRead(page) ||
       !PostNavigation.readable(page) || page.searchFeedback==SearchFeedback.LOADING)return null
    val similar=page.nodes.filter{it.kind==node.kind && it.role==node.role && it.key==node.key}
    if(node !in similar || similar.count{it.bounds==node.bounds}!=1)return null
    val box=if(similar.size>1)node.bounds else ""
    val fields=page.nodes.filter{it.kind=="search" || it.selected}.map{it.key to (it.context.ifEmpty{it.label})}.toSet()
    val anchors=ScrollRegion.anchors(page,node)
    return listOf(page.app,page.window,page.selectedTabs,fields,node.kind,node.role,node.key,box,anchors,
      ScrollRegion.offset(page,node)).hashCode()
  }
  @JvmOverloads fun routeState(page:ObservedPage,step:Decision,request:String,query:VisibleQuery?,
                               scroll:Int?=readScroll(page,step)):Int{
    if(step.type=="scroll")return scroll?:page.routeState(step)
    val state=page.routeState(step)
    // A separate button keeps its id across edits, just like the IME key.
    // At this point the query is still unspent, so keepsEditor is false.
    // Distinguish the routes only. Dispatch still checks the native editor.
    if(!keepsEditor(page,step,request,query) &&
       !(submitButton(page,step) && PublicQuery.supports(page.app,request)))return state
    return 31*state+PublicQuery.key(page.nodes.single{it.kind=="search"}.context).hashCode()
  }
  // Generic Enter may accompany live search but is never itself pressed.
  fun canEditSearch(label:String?):Boolean=label.isNullOrBlank() || searchAction(label) ||
    label.trim().lowercase() in setOf("enter","return","回车","换行")

  private fun fileEntry(control:Control,entries:List<String>):Boolean{
    // AOSP's document picker can include both localized names for a root.
    val labels=control.label.split(" · ").map(String::trim)
    return entries.any{entry->labels.all{value->NavigationGoal.names(entry).any{it.equals(value,true)}}}
  }

  fun horizontalRead(page:ObservedPage)=!page.blocked && !page.hasDraft && !page.hasEditor &&
    !page.idleReply && page.mathInput.isEmpty() && page.mathResult.isEmpty() &&
    page.nodes.none{it.kind=="search" || it.imeSearch.isNotBlank()} && PostNavigation.readable(page)

  fun permits(page:ObservedPage,control:Control,request:String,query:VisibleQuery?=null):Boolean {
    if(page.blocked || !control.navigationSafe(page.app))return false
    return when(control.kind){
      "up","down"->true
      "left","right"->query==null && horizontalRead(page)
      "search"-> !page.hasDraft && !page.hasEditor && !control.inCollection &&
        request.isNotBlank() && page.nodes.singleOrNull{it.kind=="search"}==control &&
        (control.context.isEmpty() || query==null && PostResultPage.activate(page,control,request) ||
          query!=null && query.matches(page,control) &&
          (if(query.spent)query.canRefine(page,request) else searchAction(control.imeSearch)))
      "tap"-> !control.selected && when {
        page.app==X && PublicQuery.supports(page.app,request) && PostExcerpt.privateTarget(page,control) &&
          (PublicWeb.publicUpdate(request) || PostExcerpt.publicRequest(request))->false
        page.app==X && control.inCollection && PostExcerpt.openable(page,control,request)->true
        page.app==X && PostResultPage.priority(control) && PostResultPage.reopen(page,request)==control->true
        page.app==X && PostResultPage.selectedTerm(page,control,request)!=null->true
        page.app==X && page.nodes.singleOrNull{it.kind=="search"}?.let{
          PostResultPage.suggestion(page,control,it) && query?.spent==false && query.matches(page,it)
        }==true->PostNavigation.safe(page) && PublicQuery.supports(page.app,request)
        page.app !in files -> {
          if(control.inCollection || !navigationRole(page.app,control))return false
          val title=caption(control,page.app)?:return false
          if(unavailableSubmit(page,control,query))return false
          page.nodes.none{other->other.id!=control.id && other.kind=="tap" && !other.inCollection &&
            navigationRole(page.app,other) && caption(other,page.app)==title}
        }
        control.fileZone in setOf("roots","filter")->fileEntry(control,roots)
        control.fileZone=="drawer"->fileEntry(control,listOf("菜单"))
        control.fileZone=="toolbar"->fileEntry(control,listOf("搜索","返回"))
        else->false
      }
      else->false
    }
  }

  fun offered(page:ObservedPage,node:Control,request:String,query:VisibleQuery?):Control?{
    if(!permits(page,node,request,query))return null
    return describe(page,node,request,query)
  }

  fun describe(page:ObservedPage,node:Control,request:String,query:VisibleQuery?):Control{
    // Treat only the editor's explicitly named search key as a navigation button.
    return when {
      // The model's reduced tree omits selected tabs and editor contents.
      // Mark only a verified current result. Every dispatch checks the raw
      // new tree again, so this marker cannot grant a future tap.
      page.app==X && node.inCollection && PostExcerpt.openable(page,node,request)->
        node.copy(section=PostExcerpt.RESULT_CARD)
      node.kind=="tap" && page.app==X && PostResultPage.priority(node) && PostResultPage.reopen(page,request)==node->
        node.copy(title="Edit search")
      node.kind=="tap" && page.app==X && submitButton(page,Decision("tap",node.id))->
        node.copy(title="Submit search")
      node.kind!="search" || node.context.isEmpty()->node
      query==null && PostResultPage.activate(page,node,request)->
        node.copy(kind="tap",context="",title="Edit search")
      query?.spent==true->node.copy(context="",imeSearch="")
      else->node.copy(kind="tap",label=node.imeSearch,context="")
    }
  }

  fun allowed(page:ObservedPage,d:Decision,request:String,query:VisibleQuery?=null):Boolean{
    val original=page.nodes.singleOrNull{it.id==d.id}?:return false
    val node=offered(page,original,request,query)?:return false
    return when(d.type){
      "tap" -> node.kind=="tap"
      "scroll" -> node.scrollDirection
      "type" -> node.kind=="search" && PublicQuery.allowed(page.app,request,d) &&
        (original.context.isEmpty() || query?.fresh(d.value)==true)
      else->false
    }
  }
}

/** An ID and its native target are always inserted or replaced together.
 * A subsequent action must still match a freshly collected tree. */
internal class ControlTargets<T:Any>(private val app:String,private val limit:Int=100){
  val nodes=mutableListOf<Control>()
  val targets=mutableMapOf<Int,T>()
  fun add(candidate:Control,target:T){
    val slot=if(nodes.size<limit)nodes.size else{
      val rank=VisibleNavigation.priority(app,candidate)
      if(rank==0)return
      val first=nodes.indices.minByOrNull{VisibleNavigation.priority(app,nodes[it])}?:return
      if(VisibleNavigation.priority(app,nodes[first])>=rank)return
      first
    }
    val control=candidate.copy(id=slot+1)
    if(slot==nodes.size)nodes.add(control) else nodes[slot]=control
    targets[control.id]=target
  }
}

/** Local receipt for one verified text edit, bound to its app and editor.
 * No generic Enter, no search against somebody else's existing query. */
internal class VisibleQuery private constructor(private val source:ObservedPage,private val input:Control?,private val text:String,
    private val tried:Set<String>,private val replaced:Boolean,val spent:Boolean) {
  constructor(source:ObservedPage,edit:Decision,previous:VisibleQuery?=null):
    this(source,source.nodes.singleOrNull{edit.type=="type" && it.id==edit.id},edit.value,
      previous?.tried.orEmpty()+PublicQuery.key(edit.value),
      previous?.spent==true && previous.fresh(edit.value) &&
        source.nodes.singleOrNull{it.id==edit.id}?.let{previous.matches(source,it)}==true,false)

  fun submitted()=VisibleQuery(source,input,text,tried,replaced,true)
  fun focusedLabel(app:String,window:Int,role:String,key:String,value:String?):String? {
    val field=input?:return null
    if(field.kind!="search" || field.inCollection || field.role!=role || field.key!=key ||
       source.app!=app || source.window!=window || text.isBlank() || value!=text)return null
    return field.label.takeIf(VisibleNavigation::searchPlaceholder)
  }
  companion object {
    /** A fresh binding to the new results editor. It has never authorized
     * pressing a search key. It can only be replaced with a new term. */
    fun reopened(page:ObservedPage,node:Control,previous:VisibleQuery?)=
      VisibleQuery(page,node,node.context,previous?.tried.orEmpty()+PublicQuery.key(node.context),true,true)
  }
  fun readable(page:ObservedPage,request:String):ObservedPage {
    if(page.searchFeedback!=SearchFeedback.LOADING || page.indicators.isEmpty())return page
    val field=page.nodes.singleOrNull{it.kind=="search"}?:return page
    return if(matches(page,field))PostPagination.readable(source,page,request) else page
  }
  /** Some native searches update the list as we type and never expose
   * a keyboard action. Positive feedback can retire that unused key.
   * This only allows a different public query in our own editor. */
  fun afterResults(page:ObservedPage,request:String):VisibleQuery {
    if(spent || !PostNavigation.safe(page) || !PublicQuery.supports(page.app,request) ||
       page.searchFeedback==SearchFeedback.LOADING)return this
    val field=page.nodes.singleOrNull{it.kind=="search"}?:return this
    if(!matches(page,field) || field.imeSearch.isNotEmpty() ||
       page.nodes.any{it.kind=="tap" && VisibleNavigation.submitButton(page,Decision("tap",it.id))})return this
    val changed=page.searchFeedback==SearchFeedback.EMPTY && source.searchFeedback!=SearchFeedback.EMPTY ||
      page.rows.any{row->row.isNotEmpty() && row !in source.rows && row.all{it in page.text} &&
        row.any{it.isNotBlank() && it!=text && it !in source.text}}
    return if(changed)submitted() else this
  }
  fun fresh(value:String)=PublicQuery.key(value) !in tried
  fun canRefine(page:ObservedPage,request:String):Boolean{
    if(!spent || page.hasDraft || page.hasEditor || !PublicQuery.supports(page.app,request))return false
    val node=page.nodes.singleOrNull{it.kind=="search"}?:return false
    return canUse(node) && matches(page,node)
  }
  private fun canUse(node:Control)=node.imeSearch.isBlank() || VisibleNavigation.searchAction(node.imeSearch)
  // The inspected Android node must still be the one we edited. A second
  // field echoing the same string is not proof of a successful edit.
  fun confirmed(page:ObservedPage,enteredId:Int?):Boolean{
    val editor=page.nodes.singleOrNull{it.id==enteredId}?:return false
    return matches(page,editor)
  }
  fun matches(page:ObservedPage,node:Control):Boolean{
    if(input==null || page.blocked || source.blocked || page.app!=source.app || page.window!=source.window ||
      text.isBlank() || node.context!=text || node.kind!="search" || node.inCollection)return false
    return input.kind=="search" && !input.inCollection && (input.context.isEmpty() || replaced) &&
      input.role==node.role && input.key==node.key &&
      (input.label==node.label || PostNavigation.supports(page) && input.key.isNotBlank() &&
        PostResultPage.editField(input) && PostResultPage.editField(node) && (input.label.isEmpty() || node.label.isEmpty())) &&
      // Text shaping (e.g. Latin hint → CJK content) can change the editor
      // height. The service compares actual Android node identities before
      // acting, in addition to this semantic and per-window match.
      (input.key.isNotBlank() || input.id==node.id && input.label.isNotBlank()) &&
      page.nodes.singleOrNull{it.kind=="search"}==node
  }
}

/** Only one native action is dispatched. Generic forward/backward can
 * also adjust values or move a horizontal carousel. */
internal enum class VisibleScroll {
  UP,DOWN,PAGE_UP,PAGE_DOWN,LEFT,RIGHT,PAGE_LEFT,PAGE_RIGHT,FORWARD,BACKWARD;

  companion object {
    private val adjustable=Regex("seekbar|slider|picker|spinner|ratingbar|switch|checkbox|toggle|radio|edittext|autocomplete|progressbar",RegexOption.IGNORE_CASE)
    private val lists=setOf("RecyclerView","ListView","ExpandableListView","GridView","ScrollView","NestedScrollView","WebView")
    private val feeds=setOf("timeline","timeline_list","profile_timeline","posts","posts_list","posts_timeline",
      "post_list","profile_posts","profile_posts_list","profile_posts_timeline","search_results","search_results_list")
    private val feedNames=setOf("","posts","posts timeline","posts list","timeline","tweets","帖子","帖子列表","时间线","搜索结果")

    fun safe(app:String,role:String,key:String,label:String):Boolean {
      if(adjustable.containsMatchIn(role+" "+key))return false
      if(NavigationGoal.safe(label+" "+key))return true
      return app=="com.twitter.android" && (key in feeds || key.isEmpty() || key=="recycler_view" || key=="list") &&
        label.trim().lowercase() in feedNames && (role in lists || role=="View" || role=="ViewGroup")
    }

    // Directions describe the area to reveal. Only the legacy logical
    // actions depend on reading order. Native LEFT/RIGHT are physical.
    fun choose(direction:String,role:String,key:String,actions:Set<VisibleScroll>,app:String="",
               label:String="",verticalCollection:Boolean=false,horizontalCollection:Boolean=false,
               rtl:Boolean=false):VisibleScroll? {
      if(actions.isEmpty() || !safe(app,role,key,label))return null
      val (exact,page)=when(direction){
        "down"->DOWN to PAGE_DOWN
        "up"->UP to PAGE_UP
        "left"->LEFT to PAGE_LEFT
        "right"->RIGHT to PAGE_RIGHT
        else->return null
      }
      if(exact in actions)return exact
      if(page in actions)return page
      // Another directional action can mean a boundary or the wrong axis.
      if(actions.any{it!=FORWARD && it!=BACKWARD} || verticalCollection && horizontalCollection)return null
      val sideways=role=="HorizontalScrollView" || role=="ViewPager"
      val horizontal=exact==LEFT || exact==RIGHT
      if(horizontal){
        if(verticalCollection || role=="ScrollView" || role=="NestedScrollView")return null
        if(!sideways && !horizontalCollection)return null
      }else if(sideways || horizontalCollection)return null
      val feed=(role=="View" || role=="ViewGroup") &&
        (verticalCollection || app=="com.twitter.android" && key in feeds)
      if(!horizontal && role !in lists && !feed && !(role=="ViewPager2" && verticalCollection))return null
      val forward=if(horizontal)(exact==RIGHT)!=rtl else exact==DOWN
      return (if(forward)FORWARD else BACKWARD).takeIf{it in actions}
    }
  }
}
