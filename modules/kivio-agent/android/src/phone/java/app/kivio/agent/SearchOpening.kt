package app.kivio.agent

import android.text.InputType

/** Scope for discovering one empty search editor after a verified navigation.
 * Never reuse the click as proof that an arbitrary focused field is a search. */
internal class SearchOpening<T:Any>(
  val app:String, val request:String, val started:Long,
  val target:T?=null, private val window:Int=-1, private val field:Control?=null,
  val recovered:Boolean=true
){
  fun active(now:Long)=target!=null || now-started in 0L..3000L
  fun accepts(node:T,owner:String,id:Int)=app==owner && id>=0 &&
    (target==null || target==node && window==id)

  fun observe(page:ObservedPage?,id:Int?,node:T?,fromRecovery:Boolean=recovered):SearchOpening<T>?{
    if(page==null)return takeIf{target==null}
    if(page.app!=app || page.window<0 || page.hasDraft || page.idleReply || !PostNavigation.readable(page))return null
    val fields=page.nodes.filter{it.kind=="search"}
    // The IME may not have attached yet. This cannot renew the discovery window.
    if(fields.isEmpty())return takeIf{target==null}
    val next=fields.singleOrNull()?:return null
    if(page.hasEditor || next.id!=id || next.inCollection || next.context.isNotEmpty() ||
       node==null || !accepts(node,page.app,page.window))return null
    if(target!=null)return takeIf{next==field && recovered==fromRecovery}
    // A regular search field also proves the navigation arrived. Keep its
    // ordinary edit rules, including support for a named, unfocused field.
    return SearchOpening(app,request,started,node,page.window,next,fromRecovery)
  }

  fun canType(page:ObservedPage,step:Decision,goal:String,node:T):Boolean=
    recovered && target!=null && goal==request && step.type=="type" && step.id==field?.id &&
      observe(page,step.id,node)===this && step.value in request && step.value.any{it.isLetterOrDigit()} &&
      PublicQuery.safeRecoveryText(step.value)

  companion object {
    private val searchKeys=setOf("search","action_search","menu_search","search_icon","search_button",
      "btn_search","toolbar_search","search_tab","tab_search")
    private val iconRoles=setOf("ImageButton","Button","ImageView","Tab","View")

    fun nativeIcon(button:Control)=button.kind=="tap" && !button.inCollection &&
      button.label.isBlank() && button.role in iconRoles && button.key.lowercase() in searchKeys

    fun entered(page:ObservedPage,step:Decision,request:String,result:PageDispatch,visual:Boolean):Boolean{
      if(result!=PageDispatch.ISSUED || step.type!="tap" || page.window<0 || page.app.isBlank() ||
         !PublicQuery.safeRecoveryRequest(request) || page.hasEditor || page.hasDraft ||
         page.idleReply || !PostNavigation.readable(page) || page.nodes.any{it.kind=="search"} ||
         MessageChannel.aliases.any{it.packageId==page.app} ||
         TaskRouter.knownHandler("social",TargetApp(page.app,"")))return false
      if(visual)return step.id==-1 && step.reason=="visualSearch"
      val button=page.nodes.singleOrNull{it.id==step.id}?:return false
      if(button.selected || !button.navigationSafe(page.app) || button.kind!="tap" ||
         button.inCollection || button.imeSearch.isNotEmpty())return false
      if(VisibleNavigation.searchEntry(page.app,button))return true
      if(button.label.isNotBlank() || button.role !in iconRoles)return false
      if(button.key.isNotBlank())return nativeIcon(button)
      // The image may name an actual native button. Its click only starts
      // discovery. Independent native editor evidence is still mandatory.
      return VisibleNavigation.searchAction(step.value) && AutoStep.namedByVision(button,step,request)
    }

    fun plainText(input:Int)=input and (InputType.TYPE_MASK_CLASS or InputType.TYPE_MASK_VARIATION or
      InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_IME_MULTI_LINE)==InputType.TYPE_CLASS_TEXT

    fun recognized(role:String,key:String,input:Int,inCollection:Boolean,hint:String?,ime:String?,nativeSearch:Boolean)=
      plainText(input) && VisibleNavigation.focusedSearch(role,key,true,true,inCollection,hint,ime,
        if(nativeSearch)"SearchView" else null)
  }
}
