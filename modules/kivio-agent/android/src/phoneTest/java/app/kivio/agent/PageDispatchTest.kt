package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PageDispatchTest {
  private val right=Control(7,"","HorizontalScrollView","axis",false,"10 100 350 300","right",shortSwipe=true)
  private val left=right.copy(id=8,kind="left")
  private val second=right.copy(id=9,bounds="10 350 350 550")
  private val chart=ObservedPage("example.reader",33,listOf(right,left,second),listOf("Title"),
    viewport=listOf(0,0,360,620))
  private val scroll=Decision("scroll",right.id)

  @Test fun loadingHeadersCanChangeBeforeDispatchButCannotAuthorizeANewInputOrWindow(){
    val changing=chart.copy(headings=setOf("Hourly readings"),text=listOf("Updated header"))
    assertFalse(changing.sameReadSurface(chart))
    assertEquals(PageDispatch.STALE,PageDispatch.scrollUnavailable(chart,changing,right))
    val unsafe=listOf(changing.copy(app="other"),changing.copy(window=34),changing.copy(blocked=true),
      changing.copy(selectedTabs=setOf("other")),changing.copy(hasDraft=true),changing.copy(hasEditor=true),
      changing.copy(nodes=changing.nodes+input),changing.copy(text=listOf("验证码")))
    val trail=PageProgress()
    assertTrue(trail.retryDispatch(scroll.copy(amount=ScrollAmount.SMALL),chart))
    assertTrue(JSONObject().also{trail.include(it)}.toString().contains("native page scroll"))
    for(now in unsafe){
      assertEquals(PageDispatch.BLOCKED,PageDispatch.scrollUnavailable(chart,now,right))
      assertFalse(trail.acceptsRetry(now))
    }
    assertTrue(trail.acceptsRetry(changing))
  }

  @Test fun horizontalWaitsShareTheRunAllowanceAndHaveTheirOwnConsecutiveLimit(){
    val budget=PageProgress.Retries()
    val trail=PageProgress(Any(),budget)
    repeat(3){assertTrue(budget.take())}
    repeat(3){i->
      val node=right.copy(key="updated"+i)
      val now=chart.copy(nodes=listOf(node))
      assertTrue(trail.retryDispatch(scroll,now))
      assertTrue(trail.acceptsRetry(now))
    }
    assertFalse(trail.retryDispatch(scroll,chart))
    assertEquals(AgentContext.MAX_REPLANS-6,budget.left)
    trail.progressed(scroll)
    assertTrue(trail.retryDispatch(scroll,chart))
    assertEquals(AgentContext.MAX_REPLANS-7,budget.left)
  }

  @Test fun preDispatchScrollMissCanReinspectButNeverSwitchScreensOrAct(){
    val moved=chart.copy(text=listOf("New title"),nodes=listOf(right.copy(bounds="12 100 350 300"),left,second))
    assertEquals(PageDispatch.STALE,PageDispatch.scrollUnavailable(chart,moved,right))
    for(other in listOf(chart.copy(window=45),chart.copy(app="other"),chart.copy(blocked=true),
        chart.copy(viewport=listOf(0,0,540,900)),chart.copy(hasDraft=true),chart.copy(hasEditor=true),
        chart.copy(text=listOf("验证码")),chart.copy(text=listOf("1234567890123456")),chart.copy(nodes=chart.nodes+input))){
      assertEquals(PageDispatch.BLOCKED,PageDispatch.scrollUnavailable(chart,other,right))
    }
    assertEquals(PageDispatch.BLOCKED,PageDispatch.scrollUnavailable(chart,chart,submit))
    assertEquals(PageDispatch.UNKNOWN,PageDispatch.request{false})
    assertEquals(PageDispatch.UNKNOWN,PageDispatch.request{error("lost")})
  }

  @Test fun onlyAnAcceptedActionShowsAGestureButUncertainAttemptsStillNeedObservation(){
    val issued=PageDispatch.request{true}
    assertTrue(issued.showGesture)
    assertTrue(issued.attempted)
    for(result in listOf(PageDispatch.request{false},PageDispatch.request{error("lost reply")})){
      assertFalse(result.showGesture)
      assertTrue(result.attempted)
      assertTrue(PageDispatch.Pending(chart,scroll,result,1000).uncertain)
    }
    for(result in listOf(PageDispatch.BLOCKED,PageDispatch.STALE)){
      assertFalse(result.showGesture)
      assertFalse(result.attempted)
    }
  }

  @Test fun firstRefusalRefreshesAndSecondRetiresOnlyTheSameDirectionAndArea(){
    val budget=PageProgress.Retries()
    val trail=PageProgress(Any(),budget)
    val newer=chart.copy(nodes=chart.nodes.map{it.copy(id=it.id+30)})
    assertTrue(trail.retryDispatch(scroll,chart))
    assertEquals(newer.nodes,trail.liveOptions(newer))
    val state=JSONObject().also{trail.include(it)}
    assertTrue(state.toString().contains("scroll right not executed"))
    assertTrue(trail.retryDispatch(scroll.copy(id=37),newer))
    assertEquals(listOf(left,second),trail.liveOptions(chart))
    assertFalse(trail.retryDispatch(scroll,chart))
    assertEquals(AgentContext.MAX_REPLANS-2,budget.left)
    repeat(budget.left){assertTrue(budget.take())}
    assertFalse(trail.retryDispatch(scroll.copy(id=8),chart))
    assertEquals(listOf(left,second),trail.liveOptions(chart))
  }

  private val goal="在 X 上查 Ardia 更新到什么版本了"
  private val input=Control(1,"Search X","EditText","search_src_text",false,"0 0 200 80","search")
  private val submit=Control(2,"Search","ImageButton","search_button",false,"210 0 270 80","tap")
  private val page=ObservedPage("com.twitter.android",8,listOf(input),emptyList())
  private val native=Any()
  private val type=Decision("type",1,"Ardia")
  private val entered=input.copy(context=type.value)
  private val filled=page.copy(nodes=listOf(entered,submit))
  private val ime=page.copy(nodes=listOf(entered.copy(imeSearch="Search")))

  @Test fun staleControlDoesNotConsumeTheActionOrItsLoopBudget(){
    val guard=LoopWatch()
    val edit=SearchEdit<Any>()
    val press=Decision("tap",submit.id)
    val moved=filled.copy(nodes=listOf(entered,submit.copy(id=5)))
    assertTrue(edit.dispatch(page,type,goal,native){true})
    repeat(3){
      assertTrue(guard.permits(filled.structure,press))
      assertFalse(moved.stillApplies(filled,press))
      assertEquals(PageDispatch.STALE,PageDispatch.stale(filled,moved))
    }
    assertTrue(guard.accept(filled.structure,press))
    assertTrue(guard.accept(filled.structure,press))
    assertFalse(guard.permits(filled.structure,press))
    // The new control is offered, then validated against the original editor.
    assertEquals(5,edit.offer(moved,goal).nodes.single{it.title=="Submit search"}.id)
    val revised=press.copy(id=5)
    edit.leavingResults(moved,revised,goal)
    assertTrue(edit.confirmButton(moved,revised,goal,native))
    assertFalse(edit.confirmButton(moved,revised,goal,native))
  }

  @Test fun neitherDraftNorChangedWindowIsAStaleActionRetry(){
    for(other in listOf(filled.copy(window=42),filled.copy(app="different"),
      filled.copy(blocked=true),filled.copy(hasDraft=true),filled.copy(hasEditor=true),
      filled.copy(text=listOf("Sign in")),filled.copy(nodes=listOf(input)),
      filled.copy(nodes=listOf(entered.copy(context="different"))),
      filled.copy(nodes=listOf(entered.copy(key="another_field"))),
      filled.copy(nodes=listOf(entered,entered.copy(id=2))))){
      assertEquals(PageDispatch.BLOCKED,PageDispatch.stale(filled,other))
    }
  }

  @Test fun falseCallbackNeedsNativeEchoAndAnUnacknowledgedSubmissionIsSpent(){
    val edit=SearchEdit<Any>()
    var sent=0
    val unknown=edit.attempt(page,type,goal,native){
      PageDispatch.request{sent++;false}
    }
    assertEquals(PageDispatch.UNKNOWN,unknown)
    assertTrue(unknown.attempted)
    assertFalse(edit.confirmed(page,input.id,native))
    assertFalse(edit.confirmed(ime,input.id,Any()))
    assertFalse(edit.confirmed(ime.copy(window=1),input.id,native))
    assertFalse(edit.confirmed(ime.copy(hasDraft=true),input.id,native))
    assertFalse(edit.confirmed(ime.copy(nodes=listOf(entered.copy(context="Someone else"))),input.id,native))
    assertTrue(edit.confirmed(ime,input.id,native))
    val press=Decision("tap",input.id)
    val unconfirmed=edit.attempt(ime,press,goal,native){
      PageDispatch.request{sent++;error("binder failed after dispatch")}
    }
    assertEquals(PageDispatch.UNKNOWN,unconfirmed)
    assertTrue(edit.canRefine(ime,goal))
    assertEquals(PageDispatch.BLOCKED,edit.attempt(ime,press,goal,native){error("duplicated search")})
    assertEquals(2,sent)
  }

  @Test fun onlyAnUnchangedEmptySearchCanReplanAfterAnEditTimeout(){
    fun started()=PageProgress().apply{add(JSONObject().put("publicSearch",true),"planned type")}
    val trail=started()
    for(other in listOf(page.copy(hasDraft=true),page.copy(hasEditor=true),page.copy(window=2),
       page.copy(blocked=true),page.copy(nodes=listOf(input.copy(key="other"))),filled)){
      assertFalse(trail.editMiss(page,type,other,goal,input.id))
      assertFalse(trail.tried("Ardia"))
    }
    val edit=SearchEdit<Any>()
    assertTrue(edit.attempt(page,type,goal,native){PageDispatch.UNKNOWN}.attempted)
    assertFalse(trail.editMiss(page,type,page,goal,edit.ownedId(input.id,Any())))
    assertTrue(trail.editMiss(page,type,page,goal,edit.ownedId(input.id,native)))
    assertTrue(trail.tried("ARDIA"))
    assertFalse(trail.tried("Ardia update"))
    val feedback=JSONObject().also{trail.include(it)}.toString()
    assertTrue(feedback.contains("not confirmed"))
    assertFalse(feedback.contains("Ardia"))
    assertFalse(feedback.contains("planned type"))
    assertEquals(0,trail.searches.submittedCount)
    assertTrue(trail.searches.observedTerms.isEmpty())
    // No duplicate writes or an endless succession of guesses.
    for(i in 1..AgentContext.MAX_REPLANS){
      trail.add(JSONObject().put("publicSearch",true),"planned type")
      assertEquals(i<AgentContext.MAX_REPLANS,trail.editMiss(page,type.copy(value="Ardia search $i"),page,goal,input.id))
    }
    assertFalse(PageProgress().editMiss(page,type,page,goal,input.id))
    assertFalse(started().editMiss(filled,type.copy(value="Ardia release"),page,goal,input.id))
  }

  @Test fun uncertainSearchDoesNotReportSuccessfulSubmission(){
    val trail=PageProgress()
    trail.searchMiss(true)
    val feedback=JSONObject().also{trail.include(it)}.toString()
    assertTrue(feedback.contains("unconfirmed"))
    assertFalse(feedback.contains("submitted once"))
    assertFalse(PageDispatch.STALE.attempted)
    assertFalse(PageDispatch.BLOCKED.attempted)
    assertEquals(PageDispatch.ISSUED,PageDispatch.request{true})
  }

  @Test fun aShortRootGapCanOnlyDelayObservationOfAnAlreadyAttemptedAction(){
    for(result in PageDispatch.entries){
      val pending=runCatching{PageDispatch.Pending(page,type,result,1000)}.getOrNull()
      if(!result.attempted){assertNull(pending);continue}
      checkNotNull(pending)
      assertEquals(result==PageDispatch.UNKNOWN,pending.uncertain)
      assertFalse(pending.waitForRoot(true,1240))
      assertFalse(pending.waitForRoot(false,2000))
      assertFalse(PageDispatch.Pending(page.copy(hasDraft=true),type,result,1000).waitForRoot(false,1240))
      repeat(3){assertTrue(pending.waitForRoot(false,1240L+it*240L))}
      assertFalse(pending.waitForRoot(false,1960))
    }
  }

  @Test fun bothPlannersGetTheFailedTermAndCanChooseAnotherWithoutCountingAResult(){
    for(foreground in listOf(true,false)){
      val trail=PageProgress()
      val app=TargetApp(page.app,"X")
      var payload=JSONObject()
      fun choose(term:String):Decision{
        val client=AgentPlanner{request->
          payload=JSONObject(request.getJSONArray("messages").getJSONObject(1).getString("content"))
          val response=JSONObject().put("type","type").put("id",input.id).put("value",term)
          val message=JSONObject().put("content",response.toString())
          JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
        }
        return client.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,page,
          emptyList(),false,null,foreground=foreground,trail=trail)
      }
      val original=choose("Ardia")
      assertTrue(trail.editMiss(page,original,page,goal,input.id))
      val duplicate=runCatching{choose("ARDIA")}.exceptionOrNull() as PageProgress.Rejected
      assertEquals(PageProgress.Issue.QUERY,duplicate.issue)
      assertEquals("Ardia",payload.getJSONArray("pastPages").getJSONObject(0).getString("unconfirmedQuery"))
      assertFalse(payload.has("triedQueries"))
      assertFalse(payload.has("evidence"))
      assertTrue(trail.repair(duplicate))
      val revised=choose("Ardia release lang:en")
      assertEquals("Ardia release lang:en",revised.value)
      assertTrue(trail.searches.observedTerms.isEmpty())
      assertEquals(0,trail.searches.submittedCount)
    }
  }
}
