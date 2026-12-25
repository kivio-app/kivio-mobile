package app.kivio.agent

/**
 * The isolated display is allowed to submit only its own search. The
 * planner sees an optional search button. The actual page, editor identity
 * and the one-use receipt stay local to this run, on the main looper.
 */
internal class SearchEdit<Node:Any>(private val now:()->Long={System.nanoTime()/1_000_000L}) {
  private var opening:SearchOpening<Node>?=null
  private var recovered=false
  private var editor:Node?=null
  private var query:VisibleQuery?=null
  // Some result pages retain the unlabelled editor after hiding the IME.
  // Keep the spent echo separate from every edit or submit capability.
  private var spentEcho:Focus<Node>?=null
  val readOnlyEcho get()=spentEcho!=null
  private var pendingButton:Pair<Control,VisibleQuery>?=null
  private var activating:Node?=null
  private var arrival:Pair<PostSearchLink.Landing,Node>?=null
  private var submitOnly:Pair<PostSearchLink.Landing,Node>?=null
  private val reentry=PostEditorTransition()
  private class Parent<T>(val editor:T,val query:VisibleQuery,var child:Int?=null)
  private var parent:Parent<Node>?=null

  fun clear(){
    reentry.clear()
    parent=null
    opening=null
    spentEcho=null
    clearEditor()
  }
  private fun clearEditor(){
    recovered=false
    arrival=null
    submitOnly=null
    pendingButton=null
    activating=null
    editor=null
    query=null
  }

  fun openedSearch(before:ObservedPage,step:Decision,request:String,dispatch:PageDispatch,
                   verifiedVisual:Boolean=false):Boolean{
    opening=null
    if(!SearchOpening.entered(before,step,request,dispatch,verifiedVisual))return false
    clear()
    opening=SearchOpening(before.app,request,now())
    return true
  }
  private fun activeOpening():SearchOpening<Node>?{
    val current=opening?:return null
    if(!current.active(now()))opening=null
    return opening
  }
  val awaitingFocus get()=activeOpening()?.let{it.target==null}==true
  fun observeFocus(page:ObservedPage?,id:Int?,target:Node?,recovered:Boolean=true){
    spentEcho=spentEcho?.takeIf{recovered && it.stillVisible(page,id,target)}
    opening=activeOpening()?.observe(page,id,target,recovered)
  }
  fun openingConfirmed(page:ObservedPage,id:Int?,target:Node?):Boolean{
    val entry=activeOpening()?:return false
    return entry.target!=null && entry.observe(page,id,target)===entry
  }

  // Unlike a typed query, this receipt never confers edit permission.
  // Android identity has to agree on both reads and once more at dispatch.
  fun observeLanding(link:PostSearchLink,page:ObservedPage,request:String,id:Int?,target:Node?):PostSearchLink.Landing?{
    val previous=arrival
    arrival=null
    if(target==null)return null
    val offer=link.landing(page,request)?.takeIf{it.field.id==id}?:return null
    val next=offer to target
    arrival=next
    if(next!=previous || !link.finishLanding(page,request,offer))return null
    clear()
    submitOnly=next
    return offer
  }
  val awaitingSubmit get()=submitOnly!=null
  fun consumeSubmit(page:ObservedPage,step:Decision,request:String,node:Node):Boolean{
    val (offer,editor)=submitOnly?:return false
    clear()
    return step.type=="tap" && step.id==offer.button.id && editor==node && offer.matches(page,request)
  }

  // A profile can temporarily hide this task's submitted search. It grants
  // no ability to edit the child page. Only a verified return to the exact
  // parent can restore the spent receipt. dispatch still requires the same
  // native Android editor, and only a different query can be entered.
  fun leavingResults(page:ObservedPage,step:Decision,request:String){
    val target=page.nodes.singleOrNull{it.id==step.id}
    val previous=query
    pendingButton=null
    val source=editor
    // Live suggestions can open a profile before a keyboard submission.
    // Retire the old search key without pretending it was pressed. A new
    // query is possible only on the same editor after a verified return.
    val owned=previous?.let{if(it.spent)it else it.submitted()}?.takeIf{
      source!=null && it.canRefine(page,request) && PostNavigation.safe(page)
    }
    if(VisibleNavigation.submitButton(page,step)){
      if(target==null || owned==null || previous?.spent!=false || !VisibleNavigation.allowed(page,step,request,previous))
        return clear()
      pendingButton=target to previous
      query=owned
      return
    }
    if(VisibleNavigation.keepsEditor(page,step,request,owned))return
    if(target!=null && (step.type=="tap" && (PostResultPage.reopen(page,request)==target ||
        VisibleNavigation.resultTab(target,page.app)) || step.type=="scroll" && PostNavigation.safe(page))){
      clearEditor()
      if(parent?.child!=page.window)parent=null
      return
    }
    val child=parent?.child
    if(PostNavigation.safe(page) && child==page.window && (step.type=="scroll" ||
        step.type=="tap" && target!=null && PostNavigation.isBack(target)))return
    clear()
    if(owned!=null && source!=null && step.type=="tap" && target!=null && target.kind=="tap" &&
       target.navigationSafe(page.app) && !target.selected && target.imeSearch.isEmpty() &&
       (target.inCollection || target.label.startsWith("@")) && PostNavigation.safe(page))
      parent=Parent(source,owned)
  }

  /** Called on a freshly inspected tree immediately before the button
   * click. A replacement editor echoing the same text is not our editor. */
  fun confirmButton(page:ObservedPage,step:Decision,request:String,node:Node):Boolean{
    val pending=pendingButton
    pendingButton=null
    if(pending==null || pending.first!=page.nodes.singleOrNull{it.id==step.id} ||
        editor!=node || !VisibleNavigation.submitButton(page,step) ||
        !PostNavigation.safe(page) || !canRefine(page,request) ||
        !VisibleNavigation.allowed(page,step,request,pending.second)){
      clear()
      return false
    }
    return true
  }
  @JvmOverloads fun observed(before:ObservedPage,step:Decision,after:ObservedPage,request:String,routes:PostNavigation,
                            resolve:(Int)->Node?={null}){
    val saved=parent
    val focused=activating
    activating=null
    routes.observed(before,step,after,saved!=null && saved.child==null)
    val rebound=reentry.after(before,step,after,request,query)
    if(rebound!=null){
      val field=after.nodes.singleOrNull{rebound.matches(after,it)}
      val node=field?.let{resolve(it.id)}
      clear()
      if(node!=null && (!PostResultPage.activated(before,step,after) || node==focused)){
        editor=node
        query=rebound
      }
      return
    }
    if(saved==null)return
    if(before.app!=after.app || !PostNavigation.safe(before) || !PostNavigation.safe(after))return clear()
    if(saved.child==null){
      if(step.type=="tap" && after.nodes.none{it.kind=="search"})saved.child=after.window
      else clear()
      return
    }
    if(saved.child!=before.window)return clear()
    if(step.type=="scroll" && before.window==after.window)return
    val back=step.type=="back" || step.type=="tap" &&
      before.nodes.singleOrNull{it.id==step.id}?.let(PostNavigation::isBack)==true
    clear()
    if(back && saved.query.canRefine(after,request)){
      query=saved.query
      editor=saved.editor
    }
  }

  fun retained(page:ObservedPage,request:String)=query?.takeIf{editor!=null && it.canRefine(page,request)}
  /** A verified edit may have no named submit key. This snapshot can
   * support a separate public lookup, never a second edit or Enter. */
  fun pendingSearch()=query?.takeIf{editor!=null && !it.spent && pendingButton==null}
  fun ownedId(id:Int?,target:Node?)=id?.takeIf{target!=null && target==editor}
  // Snapshot on the UI thread. Only the exact native editor and text we
  // entered can survive the disappearance of its search placeholder.
  class Focus<Node:Any>(private val editor:Node?,private val receipt:VisibleQuery?,
                        private val opening:SearchOpening<Node>?=null,val recovered:Boolean=false){
    val readOnly get()=recovered && receipt?.spent==true
    fun stillVisible(page:ObservedPage?,id:Int?,node:Node?):Boolean{
      if(!readOnly || node==null || page==null || page.hasEditor || page.hasDraft ||
         !PostNavigation.readable(page))return false
      val field=page.nodes.singleOrNull{it.kind=="search"}?:return false
      // The collector can renumber controls as results load. The Android
      // node and its complete value must still be the ones we submitted.
      return field.id==id && !field.inCollection &&
        matchingLabel(node,page.app,page.window,field.role,field.key,field.context)==field.label
    }
    fun accepts(node:Node,app:String,window:Int)=opening?.accepts(node,app,window)==true
    fun matchingLabel(node:Node,app:String,window:Int,role:String,key:String,value:String?)=
      if(editor==node)receipt?.focusedLabel(app,window,role,key,value) else null
    fun matches(node:Node,app:String,window:Int,role:String,key:String,value:String?)=
      matchingLabel(node,app,window,role,key,value)!=null
  }
  fun focus():Focus<Node>? {
    spentEcho?.let{return it}
    activeOpening()?.let{return Focus(null,null,it,it.recovered)}
    val target=editor?:return null
    return Focus(target,query?:return null,recovered=recovered)
  }
  fun confirmed(page:ObservedPage,id:Int?,target:Node?)= !page.hasDraft && !page.hasEditor &&
    query?.confirmed(page,ownedId(id,target))==true
  fun readable(page:ObservedPage,request:String)=query?.takeIf{editor!=null}?.readable(page,request)?:page
  fun canRefine(page:ObservedPage,request:String)=retained(page,request)!=null
  fun consumedControl(page:ObservedPage,node:Control)=readOnlyEcho &&
    (node.kind=="search" || node.kind=="tap" && (node.imeSearch.isNotBlank() ||
      node.key.isBlank() && node.label.isBlank() || SearchOpening.nativeIcon(node) ||
      VisibleNavigation.unavailableSubmit(page,node,null)))

  fun navigating(page:ObservedPage,step:Decision,request:String){
    // Keep only through a passive result scroll. Every subsequent observation
    // checks the real node, window and exact value again.
    if(readOnlyEcho && step.type=="scroll" && page.nodes.any{it.id==step.id && it.kind in setOf("up","down")})return
    if(editor==null || !VisibleNavigation.keepsEditor(page,step,request,query))clear()
  }

  fun offer(page:ObservedPage,request:String):ObservedPage {
    submitOnly?.let{(offer,_)->
      if(offer.matches(page,request)){
        val key=offer.button
        val button=if(key.kind=="search")key.copy(kind="tap",label=key.imeSearch,context="")
          else key.copy(title="Submit search")
        return page.copy(nodes=listOf(button))
      }
      clear()
    }
    val field=page.nodes.singleOrNull{it.kind=="search"}
    val usable=!page.blocked && !page.hasDraft && !page.hasEditor && field!=null
    if(parent!=null && (parent?.child!=page.window || !PostNavigation.safe(page) ||
      page.nodes.any{it.kind=="search"}))clear()
    if(field==null || !usable || query?.matches(page,field)!=true)clearEditor()
    if(usable && editor!=null)query=query?.afterResults(page,request)
    if(field==null && page.nodes.none{it.kind=="search"}){
      val bar=PostResultPage.reopen(page,request)
      val controls=if(bar==null)page.nodes else page.nodes.map{if(it==bar)it.copy(title="Edit search") else it}
      val ordered=VisibleNavigation.ordered(page.app,controls)
      return if(ordered===page.nodes)page else page.copy(nodes=ordered)
    }
    val publicSearch=PublicQuery.supports(page.app,request)
    val controls=page.nodes.mapNotNull{node->
      when{
        consumedControl(page,node)->null
        publicSearch && VisibleNavigation.unavailableSubmit(page,node,query)->null
        node.kind!="search"->VisibleNavigation.describe(page,node,request,query)
        !usable->null
        else->VisibleNavigation.offered(page,node,request,query)
      }
    }
    return page.copy(nodes=VisibleNavigation.ordered(page.app,controls))
  }

  /** Retain the attempted editor pending a read even if Android gave no
   * acknowledgement. This consumes an attempted submit just like a positive
   * callback. The native node and exact text must match before continuing. */
  fun attempt(page:ObservedPage,action:Decision,request:String,node:Node,perform:()->PageDispatch):PageDispatch{
    var result=PageDispatch.BLOCKED
    dispatch(page,action,request,node){
      result=perform()
      result.attempted
    }
    return result
  }

  /** Recheck the actual node immediately before the single native action.
   * A failed attempt consumes the permission too. Never replay a submission. */
  fun dispatch(page:ObservedPage,action:Decision,request:String,node:Node,perform:()->Boolean):Boolean {
    if(readOnlyEcho)return false
    if(awaitingSubmit)return consumeSubmit(page,action,request,node) && perform()
    val owns=editor==node
    val previous=query
    val wasRecovered=recovered
    val entry=opening?.takeIf{it.recovered}
    clear()
    if(entry!=null && (!entry.active(now()) || !entry.canType(page,action,request,node)))return false
    val field=page.nodes.singleOrNull{it.id==action.id}?:return false
    if(page.hasDraft || page.hasEditor || field.kind!="search" ||
       !VisibleNavigation.allowed(page,action,request,previous))return false
    return when(action.type){
      "tap"->{
        if(previous==null && PostResultPage.activate(page,field,request)){
          if(!perform())return false
          activating=node
          return true
        }
        if(!owns || previous==null || previous.spent || !previous.matches(page,field) || !perform())return false
        // A recovered editor can only echo its submitted value. Public
        // searches have a separate path for an explicitly different query.
        if(wasRecovered)spentEcho=Focus(node,previous.submitted(),recovered=true)
        else if(PublicQuery.supports(page.app,request)){
          query=previous.submitted()
          editor=node
        }
        true
      }
      "type"->{
        if(field.context.isNotEmpty() && (!owns || previous?.canRefine(page,request)!=true))return false
        if(!perform())return false
        editor=node
        query=VisibleQuery(page,action,previous)
        recovered=entry!=null
        true
      }
      else->false
    }
  }
}
