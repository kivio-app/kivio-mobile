package app.kivio.agent

/** Resolve a planner-selected name on the current app's live surface.
 * Never expose the contact list to a model. A user choice binds to a
 * specific set of rows in a specific window, not to an ordinal or a URL. */
internal class LookupRun(
  val app:TargetApp,val target:LookupTarget,private val romanize:(String)->String
){
  sealed interface Action{
    object Wait:Action
    object Ask:Action
    object Read:Action
    data class Located(val text:String):Action
    data class Stop(val text:String,val needsName:Boolean=false):Action
    data class Use(val decision:Decision,val title:String):Action
  }
  companion object{
    private val address=listOf("通讯录","联系人","我的好友","好友","Contacts","Address book","Friends","My friends")
    private val search=listOf("查找","搜索","搜索好友","搜索联系人","查找联系人","Search","Find","Search contacts","Search friends")
    private val other=setOf("群","群聊","群成员","群组","公众号","聊天记录","消息记录","搜索网络","小程序","频道",
      "groups","group chats","channels","chat history","recent searches","official accounts","news")
    private val profile=setOf("发消息","进入聊天","聊天","chat","message")
    private val back=setOf("返回","返回消息","返回消息列表","back","navigate up","back to chats")
    fun section(text:String):String{
      val value=text.lowercase()
      val boundary=ContactSection.boundary(text)
      return when{
        boundary==false || value in other->"other"
        boundary==true || address.any{it.equals(text,true)} ||
          value in setOf("搜索好友","搜索联系人","查找联系人","search contacts","search friends","find contacts")->"people"
        else->""
      }
    }
    private fun index(label:String)=label.length==1 && label[0] in 'A'..'Z'
    // A row may start with a one-character avatar followed by its title.
    // Never use the last message, file subtitle or time as its identity.
    fun row(own:List<String>,children:List<String>):Pair<String,String>{
      val parts=children.ifEmpty{own}.filter{it.isNotBlank()}.distinct()
      val first=parts.firstOrNull().orEmpty()
      val offset=if(first.length==1 && parts.getOrNull(1)?.startsWith(first)==true)1 else 0
      val title=parts.getOrNull(offset).orEmpty()
      return title to parts.getOrNull(offset+1).orEmpty().take(60)
    }
    fun stable(seen:ObservedPage,fresh:ObservedPage):Boolean=
      !fresh.blocked && !seen.blocked && seen.app==fresh.app && seen.window==fresh.window &&
        seen.nodes==fresh.nodes && seen.headings==fresh.headings && seen.hasEditor==fresh.hasEditor &&
        seen.hasDraft==fresh.hasDraft && seen.searchFeedback==fresh.searchFeedback
  }

  private var names=NameEvidence(target.name,romanize,target.kind=="file")
  private val locateContact get()=target.contact && target.locate
  private val queries get()=if(locateContact)names.contactQueries else names.queries
  private var openedBook=false
  private var usedIndex=false
  private var openedSearch=false
  private var returned=false
  // A confirmed name and the row that led to the wrong detail are
  // different facts. Retire the failed row, not the user's target.
  private var rejectedRow:Pair<String,String>?=null
  private var returningFrom:ObservedPage?=null
  private var entered=false
  private var clickedProfile=false
  private var recentUsed=false
  private val qqContact get()=target.contact && app.packageId==MessageChannel.QQ.packageId
  private var field:Control?=null
  private val tried=mutableSetOf<String>()
  private var hint=SearchHint.UNKNOWN
  private val searchWait=SearchFeedback.Wait()
  private var fieldWindow=-1
  private var written=""
  private var submitted=false
  private var corrected=false
  private var restart=false
  private var prior:ObservedPage?=null
  private var seen=0
  private var elapsed=0
  private var observedContact=false
  private val transition=ContactTransition()
  private fun ObservedPage.people()=nodes.filter{it.section=="people" && it.title.isNotBlank()}
    .map{it.title to it.detail}
  private fun ObservedPage.ownedField()=target.contact && !hasEditor && !hasDraft &&
    nodes.singleOrNull{it.kind=="search" && !it.inCollection}?.let{mine(this,it)}==true
  var refresh:ContactRefresh?=null
    private set
  private var reread=false
  fun traceKind(step:Decision)=when{
    !target.contact->step.type
    step.type=="type"->names.searchEvent(written)
    else->"navigate"
  }
  private var steps=0
  private var selected:Control?=null
  private var verifiedWindow=-1
  private var offered:ObservedPage?=null
  private var candidates=listOf<Control>()
  private var picked:Control?=null
  private var update:String?=null
  val reviewing get()=offered!=null && picked==null && update==null
  val choices get()=candidates.map{FriendChoice(it.title,it.detail)}
  fun directoryResult(english:Boolean):String {
    require(locateContact && reviewing)
    val heading=app.title+" · "
    if(candidates.isEmpty())return heading+if(english)"No verified match" else "没有可核对的匹配项"
    return heading+(if(english)"Possible matches" else "候选联系人")+"\n"+
      candidates.joinToString("\n"){listOf(it.title,it.detail).filter(String::isNotBlank).joinToString(" · ")}
  }
  val wanted get()=names.heard
  // Keep the original planning object for step verification. A confirmed
  // correction belongs to the corrected name when learning for next time.
  val memoryTarget get()=if(target.contact && corrected)target.copy(name=wanted) else target
  val resolved get()=selected?.title.orEmpty()
  val verified get()=verifiedWindow>=0
  val approvedIdentity get()=if(selected?.section==RecentConversation.SECTION || picked==null || selected!=picked || !verified && !target.locate)null
    else selected?.let{FriendChoice(it.title,it.detail)}
  val context get()="已在当前应用核对目标「"+resolved+"」。只读取它的内容，不再搜索、换人、输入或发送。"
  fun valid(page:ObservedPage)=verified && !page.blocked && page.app==app.packageId &&
    verifiedWindow==page.window && heading(page,resolved) && (!target.contact || page.hasEditor)
  fun select(index:Int,words:String?):Boolean{
    if(!reviewing)return false
    if(words!=null){
      val value=if(target.contact)ContactAnswer.name(words,80)?:return false else words
      if(!LookupTarget.accepts(value) || !NavigationGoal.safe(value) || value==wanted && refresh==null)return false
      update=value
    }else if(refresh!=null && index==0){
      update=wanted
    }else picked=candidates.getOrNull(index)?:return false
    return true
  }
  private fun heading(page:ObservedPage,name:String)=page.headings.any{it==name} &&
    (!target.contact || page.headings.none{section(it)=="other"}) &&
    (selected?.section!=RecentConversation.SECTION || page.headings.none(ChatHeader::blocked))
  private fun stop(reason:String)=Action.Stop(reason)
  private fun clarify(reason:String)=Action.Stop(reason,true)
  private fun act(control:Control,title:String,value:String=""):Action {
    if(++steps>11)return stop("未能核对目标，已停止继续查找")
    elapsed=0
    seen=0
    prior=null
    return Action.Use(Decision(if(value.isNotEmpty())"type" else "tap",control.id,value),title)
  }
  private fun ask(page:ObservedPage,items:List<Control>):Action{
    if(target.contact)return offer(page,NameEvidence.distinguishable(items){it.title to it.detail})
    if(items.size>6 || items.distinctBy{it.title to it.detail}.size!=items.size)
      return offer(page,emptyList())
    return offer(page,items)
  }
  private fun offer(page:ObservedPage,items:List<Control>):Action {
    offered=page
    candidates=items
    return Action.Ask
  }
  private fun askAgain(page:ObservedPage,issue:ContactRefresh):Action{
    if(!page.ownedField())return clarify("搜索框已变化，没有继续查找。")
    refresh=issue
    return offer(page,emptyList())
  }
  private fun open(node:Control):Action {
    selected=node
    if(target.locate)return Action.Located(listOf(app.title,node.title,node.detail).filter{it.isNotBlank()}.joinToString(" · "))
    if(!target.mayRead(node.title))return clarify("只找到了名称，无法在应用里安全预览。请补充可预览的文件名。")
    entered=true
    return act(node,"打开匹配项")
  }
  private fun type(page:ObservedPage,editor:Control,value:String):Action {
    if(value !in queries || !NavigationGoal.safe(value) || !LookupTarget.accepts(value))
      return stop("搜索内容无法核对")
    if(editor.context.isNotEmpty() && !mine(page,editor))return stop("已有搜索内容，已保留")
    if(field==null && target.contact && editor.context.isEmpty())hint=SearchHint.of(editor.label)
    field=editor
    fieldWindow=page.window
    written=value
    searchWait.start(page.searchFeedback)
    tried.add(value)
    observedContact=false
    submitted=false
    return act(editor,when {
      value==wanted->"查找原名"
      target.contact && names.searchEvent(value)=="contact_initials"->"按首字母查找"
      else->"按拼音查找"
    },value)
  }
  private fun mine(page:ObservedPage,c:Control)=written.isNotEmpty() && c.context==written &&
    fieldWindow==page.window && field?.let{
      it.key==c.key && it.role==c.role && it.bounds==c.bounds && it.kind==c.kind
    }==true
  private fun choose(page:ObservedPage,entries:List<Control>,allowSound:Boolean):Action?{
    // Only the verified directory or an in-app friend search can supply
    // approximate names. A recent-chat preview is never a contact remark.
    val friends=locateContact && allowSound
    val scored=entries.mapNotNull{control->
      if(rejectedRow==(control.title to control.detail))return@mapNotNull null
      if(corrected && target.contact && transition.recycled(wanted,control.title,control.detail))return@mapNotNull null
      val rank=if(friends)names.contactRank(control.title,written.ifEmpty{wanted}) else names.match(control.title)
      if(rank==NameEvidence.Match.NONE || !allowSound && rank!=NameEvidence.Match.EXACT)null
      else control to rank
    }.sortedBy{it.second}
    if(scored.isEmpty())return null
    val exact=scored.filter{it.second==NameEvidence.Match.EXACT}
    if((!target.contact || page.nodes.none{it.section=="unreadable"}) && exact.size==1 && (!friends || scored.size==1) && !corrected && (written.isBlank() || written==wanted))
      return open(exact.single().first)
    if(friends)return ask(page,scored.map{it.first})
    // One approximate match still needs one tap. More distant guesses
    // should not crowd out exact or known-sound choices.
    val options=when{
      exact.isNotEmpty()->exact
      scored.first().second!=NameEvidence.Match.NEAR->scored.filter{it.second!=NameEvidence.Match.NEAR}
      else->scored
    }
    return ask(page,options.map{it.first})
  }

  fun next(page:ObservedPage):Action{
    if(page.blocked || page.app!=app.packageId)return stop("已离开目标页面，未继续查找")
    if(verified)return if(valid(page))Action.Read else stop("当前目标已变化，已停止读取")
    val previous=offered
    if(previous!=null){
      // Only a new literal (or a re-read) may survive a refresh of our
      // search results. A row selection always requires the original page.
      if(!stable(previous,page) && !(update!=null && previous.ownedField() && page.ownedField()))
        return clarify("候选列表已变化，没有按旧位置打开。")
      if(reviewing)return Action.Ask
      offered=null
      picked?.let{return open(it)}
      val name=update?:return stop("未选中目标")
      update=null
      candidates=emptyList()
      reread=refresh!=null && name==wanted
      refresh=null
      if(!reread){
        if(target.contact && written.isNotBlank())transition.remember(previous.people()+page.people())
        names=NameEvidence(name,romanize,target.kind=="file")
        tried.clear()
        observedContact=false
      }
      corrected=true
      restart=!reread
      usedIndex=false
      prior=null
      seen=0
      elapsed=0
    }
    if(++elapsed>13)return if(!entered && !restart && page.ownedField())askAgain(page,
      if(page.searchFeedback==SearchFeedback.LOADING)ContactRefresh.LOADING else ContactRefresh.CHANGED)
      else clarify("列表仍在变化，没有选中任何条目。")
    seen=if(prior?.let{stable(it,page)}==true)seen+1 else 1
    prior=page
    if(!entered && !restart && page.ownedField()){
      searchWait.observe(page.searchFeedback)
      if(page.searchFeedback!=SearchFeedback.LOADING && page.nodes.any{it.section=="unreadable" ||
          it.section=="people" && names.contactCandidate(it.title,written)})observedContact=true
    }
    if(seen<2)return Action.Wait
    returningFrom?.let{detail->
      if(page.hasDraft || page.hasEditor)return stop("已停止，保留当前输入")
      if(stable(detail,page) || page.headings.isNotEmpty() && page.headings==detail.headings)
        return if(elapsed<5)Action.Wait else stop("未能返回列表，已停止操作")
      returningFrom=null
    }
    val buttons=page.nodes.filter{it.kind=="tap" && !it.selected && it.label.isNotBlank() &&
      NavigationGoal.safe(it.label+" "+it.key)}
    fun one(titles:Collection<String>)=buttons.singleOrNull{c->
      !c.inCollection && titles.any{it.equals(c.label,true)}
    }
    val editors=page.nodes.filter{it.kind=="search" && !it.inCollection}
    val edit=editors.singleOrNull()
    if(editors.size>1)return stop("页面中有多个搜索框，未输入")
    val recent=if(qqContact && !page.hasEditor && !page.hasDraft && edit==null)
      page.nodes.filter{it.section==RecentConversation.SECTION && it.inCollection && it.kind=="tap"} else emptyList()
    if(entered && selected?.section==RecentConversation.SECTION && recent.isNotEmpty() && elapsed>=4){
      // Navigation did not leave the list. Retire the row and try the
      // directory/search path on the new observation, without replaying it.
      entered=false
      selected=null
      picked=null
    }
    if(entered){
      if(heading(page,resolved)){
        if(!target.contact || page.hasEditor){
          verifiedWindow=page.window
          return Action.Read
        }
        if(!clickedProfile && edit==null && !page.hasEditor){
          one(profile)?.let{clickedProfile=true;return act(it,"进入已核对的会话")}
        }
      }
      // Wait for the new heading to settle. Never back out of a chat,
      // a draft, an editor or an ambiguous navigation affordance.
      val wrong=page.headings.isNotEmpty() && !heading(page,resolved)
      if(wrong && seen>=3 && rejectedRow==null && !target.contact && !page.hasDraft &&
          !page.hasEditor && editors.isEmpty()){
        val row=selected
        val up=one(back)
        if(row!=null && up!=null){
          rejectedRow=row.title to row.detail
          returningFrom=page
          entered=false
          selected=null
          picked=null
          return act(up,"返回列表，重新核对目标")
        }
      }
      return if(elapsed<9 && (!wrong || seen<3))Action.Wait
        else stop("详情页与所选名称不符，未读取其他内容。")
    }
    if(target.contact && page.hasEditor){
      if(heading(page,wanted) && written.isEmpty() && !corrected){
        // A launch can restore a conversation. A find-only request ends at
        // the verified heading and must never open a read session.
        if(target.locate)return Action.Located(app.title+" · "+wanted)
        selected=Control(-1,wanted,"","",false,"","",title=wanted)
        verifiedWindow=page.window
        return Action.Read
      }
      if(!returned && written.isEmpty() && !page.hasDraft){
        one(back)?.let{returned=true;return act(it,"返回联系人列表")}
      }
      return stop("当前会话与目标不符，已保留原有内容")
    }
    if(edit!=null && edit.context.isNotEmpty() && !mine(page,edit))return stop("已有搜索内容，已保留")
    if(written.isNotEmpty() && (edit==null || edit.context!=written))
      return if(elapsed<8)Action.Wait else clarify("搜索界面已变化，没有继续输入。")
    val rows=buttons.filter{c->c.title.isNotBlank() &&
      (!index(c.title) || target.contact && (c.inCollection || c.detail.isNotBlank())) &&
      !c.label.equals("搜索",true) && (!target.contact || c.section!="other" && section(c.detail)!="other") &&
      (c.inCollection || c.detail.isNotBlank() || c.section=="people" ||
        openedBook && c.role !in setOf("Button","ImageButton","Tab"))}
    val contacts=rows.filter{!target.contact || it.section=="people" ||
      (openedBook && !openedSearch && written.isEmpty())}
    val tab=one(address)
    if(recent.isNotEmpty() && !recentUsed && !corrected && !openedBook && !openedSearch && written.isEmpty()){
      val i=RecentConversation.unique(recent.map{it.title},names)
      if(i!=null && recent[i] in buttons){
        val row=recent[i].copy(detail="")
        recentUsed=true
        // A prefixed display name may be the intended person. Require a
        // choice before reading private history under a different spelling.
        return if(row.title==wanted)open(row) else ask(page,listOf(row))
      }
    }
    if(!openedBook && !openedSearch && target.contact && tab!=null && written.isEmpty()){
      openedBook=true
      return act(tab,"查看通讯录")
    }
    val indexButtons=buttons.filter{index(it.label) && it.detail.isBlank() && !it.inCollection}
    val directory=target.contact && !openedSearch && written.isEmpty() &&
      (openedBook || page.headings.any{section(it)=="people"})
    if(directory && !usedIndex && indexButtons.distinctBy{it.label}.size>=3){
      indexButtons.singleOrNull{it.label==names.section}?.let{
        usedIndex=true
        return act(it,"查看通讯录 · "+it.label)
      }
    }
    if(written.isEmpty()){
      if(!openedSearch)choose(page,contacts,locateContact || directory && usedIndex)?.let{return it}
      if(edit==null){
        if(!openedSearch)one(search)?.let{openedSearch=true;return act(it,"打开应用内搜索")}
        if(elapsed<7)return Action.Wait
        // Recent chats without directory or search affordances: permit
        // only a literal row title. A preview text mentioning it is not a hit.
        val visible=when{
          qqContact->emptyList()
          target.contact->rows.map{it.copy(detail="")}
          else->rows
        }
        choose(page,visible,!target.contact)?.let{return it}
        if(rejectedRow!=null)return stop("没有其他可核对的条目，未重复打开错误详情。")
        return clarify("没找到搜索入口或对应条目，还没有核实结果。")
      }
      return type(page,edit,wanted)
    }
    if(edit==null)return stop("无法核对搜索框")
    if(restart){
      restart=false
      if(written!=wanted)return type(page,edit,wanted)
    }
    if(seen<3 || target.contact && page.searchFeedback==SearchFeedback.LOADING)return Action.Wait
    if(corrected && target.contact && transition.unchanged(wanted,page.people()))
      return if(elapsed<12)Action.Wait else askAgain(page,ContactRefresh.CHANGED)
    choose(page,contacts,true)?.let{return it}
    if(if(target.contact)!searchWait.ready(page.searchFeedback,elapsed,seen) else elapsed<5)return Action.Wait
    if(target.contact && page.nodes.any{it.section=="unreadable"})return askAgain(page,ContactRefresh.UNREADABLE)
    if(observedContact)return if(elapsed<12)Action.Wait else askAgain(page,ContactRefresh.CHANGED)
    if(reread)return askAgain(page,if(page.searchFeedback==SearchFeedback.EMPTY)ContactRefresh.EMPTY else ContactRefresh.BLANK)
    if(!submitted && edit.imeSearch.isNotEmpty() && VisibleNavigation.searchAction(edit.imeSearch)){
      submitted=true
      searchWait.start(page.searchFeedback)
      return act(edit,"查看搜索结果")
    }
    val alias=if(written !in queries || corrected && target.contact)null else hint.alternative(queries,tried)
    if(alias!=null)return type(page,edit,alias)
    if(target.contact)return askAgain(page,if(page.searchFeedback==SearchFeedback.EMPTY)ContactRefresh.EMPTY else ContactRefresh.BLANK)
    if(rejectedRow!=null)return stop("未找到其他匹配结果，未重复打开错误详情。")
    return ask(page,emptyList())
  }
}
