package app.kivio.agent

import android.text.InputType
import org.junit.Assert.*
import org.junit.Test

class SearchOpeningTest {
  private val task="在应用里搜索 Mira Waves"
  private val entry=Control(1,"搜索","Button","",false,"30 10 180 70","tap")
  private val before=ObservedPage("example.music",21,listOf(entry),listOf("搜索"))
  private val field=Control(3,"Search","EditText","",false,"20 80 500 160","search")
  private val after=before.copy(nodes=listOf(field),text=emptyList())
  private val tap=Decision("tap",entry.id)
  private val type=Decision("type",field.id,"Mira Waves")
  private val submit=Decision("tap",field.id)
  private val visual=Decision("tap",reason="visualSearch")
  private val editor=Any()
  private fun entered(app:String=before.app,vision:Boolean=false):SearchEdit<Any> {
    val edit=SearchEdit<Any>()
    assertTrue(edit.openedSearch(before.copy(app=app),if(vision)visual else tap,task,PageDispatch.ISSUED,vision))
    assertTrue(edit.awaitingFocus)
    return edit
  }

  @Test fun aVerifiedEntryNeedsIndependentNativeSearchEvidence(){
    fun canRead(ime:String="Search",hint:String?=null,role:String="EditText",key:String="",
                input:Int=InputType.TYPE_CLASS_TEXT,container:Boolean=false,inside:Boolean=false)=
      SearchOpening.recognized(role,key,input,inside,hint,ime,container)
    assertTrue(canRead())
    assertTrue(canRead("搜索",role="AutoCompleteTextView"))
    assertTrue(canRead("",container=true))
    assertTrue(canRead("",hint="查找"))
    assertFalse(canRead(""))
    assertFalse(canRead("Enter"))
    assertFalse(canRead("Send",container=true))
    assertFalse(canRead(key="message_input"))
    assertFalse(canRead(hint="Write a reply"))
    assertFalse(canRead(inside=true))
    assertFalse(canRead(role="Button"))
    for(input in listOf(0,InputType.TYPE_CLASS_NUMBER,InputType.TYPE_CLASS_PHONE,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_SHORT_MESSAGE,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE))
      assertFalse(canRead(input=input))
  }

  @Test fun sameEditorCanEchoAndSubmitOnlyOnceAfterEitherEntry(){
    for(vision in listOf(false,true))for(app in listOf("example.library","example.music")){
      val edit=entered(app,vision)
      val page=after.copy(app=app,window=if(vision)22 else 21)
      edit.observeFocus(page,field.id,editor)
      assertFalse(edit.awaitingFocus)
      assertTrue(edit.focus()!!.accepts(editor,app,page.window))
      assertEquals(field,edit.offer(page,task).nodes.single())
      var writes=0
      assertEquals(PageDispatch.UNKNOWN,edit.attempt(page,type,task,editor){writes++;PageDispatch.UNKNOWN})
      val echo=page.copy(nodes=listOf(field.copy(context=type.value,imeSearch="Search")))
      val receipt=edit.focus()!!
      assertFalse(receipt.matches(Any(),app,page.window,field.role,"",type.value))
      assertFalse(receipt.matches(editor,app,page.window+1,field.role,"",type.value))
      assertFalse(receipt.matches(editor,app,page.window,field.role,"","Mira"))
      assertTrue(receipt.matches(editor,app,page.window,field.role,"",type.value))
      assertFalse(edit.confirmed(echo,field.id,Any()))
      assertTrue(edit.confirmed(echo,field.id,editor))
      assertEquals("tap",edit.offer(echo,task).nodes.single().kind)
      assertEquals(PageDispatch.UNKNOWN,edit.attempt(echo,submit,task,editor){writes++;PageDispatch.UNKNOWN})
      assertFalse(edit.dispatch(echo,submit,task,editor){error("replayed")})
      assertEquals(2,writes)
    }
  }

  @Test fun newFieldProvesArrivalEvenWhenTheOldSearchButtonAndTextStayPut(){
    for(recovered in listOf(false,true)){
      val edit=entered()
      val landing=before.copy(nodes=listOf(entry,field))
      assertFalse(landing.changedSince(before,tap))
      assertFalse(edit.openingConfirmed(before,null,null))
      edit.observeFocus(landing,field.id,editor,recovered)
      assertTrue(edit.openingConfirmed(landing,field.id,editor))
      assertFalse(edit.openingConfirmed(landing,field.id,Any()))
      assertFalse(edit.openingConfirmed(landing.copy(window=28),field.id,editor))
      assertFalse(edit.openingConfirmed(landing.copy(hasDraft=true),field.id,editor))
      assertFalse(edit.openingConfirmed(landing.copy(nodes=listOf(field.copy(context="other"))),field.id,editor))
      assertEquals(recovered,edit.focus()!!.recovered)
      assertTrue(edit.dispatch(landing,type,task,editor){true})
      assertEquals(recovered,edit.focus()!!.recovered)
      assertFalse(edit.openingConfirmed(landing,field.id,editor))
    }
  }

  @Test fun namedNativeSearchKeepsItsOriginalEditRulesAfterAnEntry(){
    val edit=entered()
    val named=field.copy(key="search_input",label="Search by name")
    val landing=after.copy(nodes=listOf(named))
    edit.observeFocus(landing,named.id,editor,recovered=false)
    assertFalse(edit.awaitingFocus)
    assertFalse(edit.focus()!!.recovered)
    val current=landing.copy(nodes=listOf(named.copy(bounds="0 10 320 80")))
    edit.observeFocus(current,named.id,editor,recovered=false)
    assertEquals(current.nodes,edit.offer(current,task).nodes)
    assertTrue(edit.dispatch(current,type,task,editor){true})
    assertFalse(edit.focus()!!.recovered)
    val echo=current.copy(nodes=listOf(current.nodes.single().copy(context=type.value,imeSearch="Search")))
    assertTrue(edit.confirmed(echo,named.id,editor))
    assertEquals("tap",edit.offer(echo,task).nodes.single().kind)
  }

  @Test fun nativeIconRequiresAnExactResourceOrAnImageNamedSearchButton(){
    val icon=entry.copy(label="",role="ImageButton")
    val named=tap.copy(value="Search",reason="vision")
    fun accepted(node:Control,step:Decision=tap,outcome:PageDispatch=PageDispatch.ISSUED)=
      SearchEdit<Any>().openedSearch(before.copy(nodes=listOf(node)),step,task,outcome)
    for(key in listOf("search_icon","menu_search","action_search","btn_search","search_tab"))
      assertTrue(accepted(icon.copy(key=key)))
    assertTrue(accepted(icon,named))
    assertTrue(accepted(icon,named.copy(value="搜索")))
    assertFalse(accepted(icon,tap))
    assertFalse(accepted(icon,named.copy(reason="")))
    assertFalse(accepted(icon,named.copy(value="Back")))
    assertFalse(accepted(icon,named,PageDispatch.UNKNOWN))
    for(node in listOf(icon.copy(key="recent_search_icon"),icon.copy(key="search_icon",label="Play"),
        icon.copy(key="search_icon",inCollection=true),icon.copy(role="WebView"),
        icon.copy(kind="search"),icon.copy(selected=true)))assertFalse(accepted(node,named))
  }

  @Test fun anUnknownClickAnUnrelatedTargetOrAPrivatePageCannotStartRecovery(){
    val edit=SearchEdit<Any>()
    for(outcome in listOf(PageDispatch.UNKNOWN,PageDispatch.STALE,PageDispatch.BLOCKED))
      assertFalse(edit.openedSearch(before,tap,task,outcome))
    for(page in listOf(before.copy(blocked=true),before.copy(hasDraft=true),before.copy(hasEditor=true),
        before.copy(app=MessageChannel.QQ.packageId),before.copy(text=listOf("验证码")),
        before.copy(nodes=listOf(entry.copy(label="Play"))),before.copy(nodes=listOf(entry.copy(inCollection=true)))))
      assertFalse(edit.openedSearch(page,tap,task,PageDispatch.ISSUED))
    assertFalse(edit.openedSearch(before,visual,task,PageDispatch.ISSUED))
    assertFalse(edit.openedSearch(before,visual.copy(reason="vision"),task,PageDispatch.ISSUED,true))
    assertFalse(edit.openedSearch(before,tap,"在聊天记录里搜索 Mira",PageDispatch.ISSUED))
    assertNull(edit.focus())
  }

  @Test fun anEntryCannotAuthorizeOtherFieldsOrSurviveAChangeOfOwner(){
    for(page in listOf(after.copy(app="another"),after.copy(hasDraft=true),after.copy(blocked=true),
        after.copy(nodes=listOf(field.copy(context="old"))),after.copy(nodes=listOf(field,field.copy(id=4))),
        after.copy(nodes=listOf(field.copy(inCollection=true))))){
      val edit=entered()
      edit.observeFocus(page,field.id,editor)
      assertNull(edit.focus())
    }
    val edit=entered()
    edit.observeFocus(after,field.id,editor)
    assertFalse(edit.focus()!!.accepts(Any(),after.app,after.window))
    assertFalse(edit.focus()!!.accepts(editor,after.app,after.window+1))
    assertFalse(edit.dispatch(after,type,task,Any()){error("replacement")})
    val retry=entered()
    retry.observeFocus(after,field.id,editor)
    retry.observeFocus(after,field.id,Any())
    assertNull(retry.focus())
    retry.clear()
    assertNull(retry.focus())
  }

  @Test fun openingHasAShortArrivalWindowAndNeverFillsFromPageText(){
    var now=50L
    val edit=SearchEdit<Any>{now}
    assertTrue(edit.openedSearch(before,tap,task,PageDispatch.ISSUED))
    edit.observeFocus(null,null,null)
    assertTrue(edit.awaitingFocus)
    now+=10_000
    assertNull(edit.focus())
    assertFalse(edit.awaitingFocus)
    for(value in listOf("other result","Mira\nWaves","Mira Waves online")){
      val fresh=entered()
      fresh.observeFocus(after,field.id,editor)
      assertFalse(fresh.dispatch(after,type.copy(value=value),task,editor){error("unrequested term")})
    }
  }

  @Test fun reenteringNeedsANewAcceptedClickAndCannotReuseTheLastEditor(){
    val edit=entered()
    edit.observeFocus(after,field.id,editor)
    assertNotNull(edit.focus())
    edit.navigating(after,Decision("tap",8),task)
    assertNull(edit.focus())
    assertFalse(edit.openedSearch(before,tap,task,PageDispatch.UNKNOWN))
    assertNull(edit.focus())
    assertTrue(edit.openedSearch(before,tap,task,PageDispatch.ISSUED))
    val replacement=Any()
    val newPage=after.copy(window=42)
    edit.observeFocus(newPage,field.id,replacement)
    val next=edit.focus()!!
    assertFalse(next.accepts(editor,after.app,after.window))
    assertFalse(next.accepts(editor,after.app,newPage.window))
    assertTrue(next.accepts(replacement,after.app,newPage.window))
    assertTrue(edit.dispatch(newPage,type,task,replacement){true})
    edit.clear()
    assertNull(edit.focus())
    assertFalse(edit.dispatch(newPage.copy(nodes=listOf(field.copy(context=type.value,imeSearch="Search"))),
      submit,task,replacement){error("old keyboard submission")})
  }

  @Test fun aTextEchoAloneCannotTurnGenericEnterOrSendIntoSearch(){
    for(ime in listOf("","Enter","Return","Send","回车","发送")){
      val edit=entered()
      edit.observeFocus(after,field.id,editor)
      assertTrue(edit.dispatch(after,type,task,editor){true})
      val page=after.copy(nodes=listOf(field.copy(context=type.value,imeSearch=ime)))
      assertTrue(edit.confirmed(page,field.id,editor))
      assertTrue(edit.offer(page,task).nodes.isEmpty())
      assertFalse(edit.dispatch(page,submit,task,editor){error("generic key")})
    }
  }

  private val submitted=after.copy(nodes=listOf(field.copy(context=type.value,imeSearch="Search")))
  private fun consumed(outcome:PageDispatch):SearchEdit<Any>{
    val edit=entered()
    edit.observeFocus(after,field.id,editor)
    assertTrue(edit.dispatch(after,type,task,editor){true})
    assertTrue(edit.confirmed(submitted,field.id,editor))
    assertEquals(outcome,edit.attempt(submitted,submit,task,editor){outcome})
    return edit
  }

  @Test fun aSpentEchoSurvivesKeyboardDismissalAndScrollWithoutAnotherSearchAction(){
    val scroll=entry.copy(id=4,label="",kind="down",role="RecyclerView")
    val separate=entry.copy(id=5,label="Search")
    val icon=entry.copy(id=6,label="",role="ImageButton",key="search_icon")
    val anonymous=icon.copy(id=7,key="")
    val result=entry.copy(id=8,label="Result")
    val idle=field.copy(context=type.value,imeSearch="")
    val page=after.copy(nodes=listOf(idle,scroll,separate,icon,anonymous,result))
    for(outcome in listOf(PageDispatch.ISSUED,PageDispatch.UNKNOWN)){
      val edit=consumed(outcome)
      val echo=edit.focus()!!
      assertTrue(echo.readOnly)
      assertTrue(echo.matches(editor,page.app,page.window,idle.role,idle.key,type.value))
      assertFalse(echo.matches(Any(),page.app,page.window,idle.role,idle.key,type.value))
      assertFalse(echo.matches(editor,page.app,page.window,idle.role,idle.key,"Different"))
      edit.observeFocus(page,field.id,editor)
      assertTrue(edit.readOnlyEcho)
      assertNull(edit.pendingSearch())
      assertNull(edit.retained(page,task))
      assertNull(edit.ownedId(idle.id,editor))
      assertFalse(edit.confirmed(page,idle.id,editor))
      assertEquals(listOf(scroll,result),edit.offer(page,task).nodes)
      for(node in listOf(idle,separate,icon,anonymous))assertTrue(edit.consumedControl(page,node))
      for(step in listOf(type,type.copy(value="Waves"),submit))
        assertFalse(edit.dispatch(submitted,step,task,editor){error("reused a spent search")})
      assertFalse(edit.dispatch(after,type,task,editor){error("reused an empty field")})
      edit.navigating(page,Decision("scroll",scroll.id),task)
      val next=page.copy(nodes=listOf(result,idle.copy(id=9),scroll),text=listOf("Next result"))
      edit.observeFocus(next,9,editor)
      assertTrue(edit.readOnlyEcho)
      assertEquals(listOf(result,scroll),edit.offer(next,task).nodes)
      edit.navigating(next,Decision("tap",result.id),task)
      assertNull(edit.focus())
    }
  }

  @Test fun theReadOnlyEchoExpiresAsSoonAsItsOwnerOrContentsChange(){
    val echo=submitted.nodes.single()
    for(page in listOf(null,submitted.copy(app="other"),submitted.copy(window=88),submitted.copy(blocked=true),
        submitted.copy(hasDraft=true),submitted.copy(hasEditor=true),submitted.copy(nodes=emptyList()),
        submitted.copy(nodes=listOf(echo.copy(context="Changed"))),
        submitted.copy(nodes=listOf(echo.copy(label="Message"))),
        submitted.copy(nodes=listOf(echo.copy(inCollection=true))),
        submitted.copy(nodes=listOf(echo.copy(role="TextView"))),
        submitted.copy(nodes=listOf(echo,echo.copy(id=9))))){
      val edit=consumed(PageDispatch.ISSUED)
      edit.observeFocus(page,field.id,editor)
      assertNull(edit.focus())
      edit.observeFocus(submitted,field.id,editor)
      assertNull(edit.focus())
    }
    val edit=consumed(PageDispatch.ISSUED)
    edit.observeFocus(submitted,field.id,Any())
    assertNull(edit.focus())
    val abandoned=consumed(PageDispatch.UNKNOWN)
    abandoned.clear()
    assertNull(abandoned.focus())
  }

  @Test fun originalTitlesCanContainPronounsButNotCredentialsOrPageSuppliedSuffixes(){
    val goal="请搜索 My Song for Me"
    val edit=SearchEdit<Any>()
    assertTrue(edit.openedSearch(before,tap,goal,PageDispatch.ISSUED))
    edit.observeFocus(after,field.id,editor)
    assertTrue(edit.dispatch(after,type.copy(value="My Song for Me"),goal,editor){true})
    for(privateText in listOf("验证码","密钥","password","token","a@example.org","13512345678","https://a.example")){
      assertFalse(edit.openedSearch(before,tap,"搜索 $privateText",PageDispatch.ISSUED))
    }
    val pending=entered()
    pending.observeFocus(after,field.id,editor)
    assertFalse(pending.dispatch(after,type.copy(value="Mira Waves Extra"),"$task Extra",editor){error("changed request")})
  }
}
