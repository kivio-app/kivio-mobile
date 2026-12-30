package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** User-visible order and native order are deliberately independent. */
class ExecutionLoopTest {
  private val app=TargetApp("example.archives","Library")
  private val goal="用 Library 看上文第二项的详细资料"
  private val name="North Ridge"
  private val history=JSONArray().put(JSONObject().put("prompt","列出两件作品")
    .put("text","《Daybreak》\n《$name》"))
  private val subject=checkNotNull(DeviceSubject.resolve(
    GoalPlan(listOf(GoalStep("phone",app.title,"inspect",goal))),
    """{"tool":"phone","subject":"$name","playback":false}""",goal,"owner",history).subject)
  private val binding=checkNotNull(SearchSubject.bind(subject,"owner",goal,app))
  private val trail=PageProgress()
  private fun row(id:Int,title:String,other:String="")=Control(id,
    listOf(title,other).filter{it.isNotBlank()}.joinToString(" · "),"ViewGroup","row",false,
    "10 20 120 70","tap",inCollection=true,title=title,detail=other)
  private fun page(vararg rows:Control)=ObservedPage(app.packageId,7,rows.toList(),rows.map{it.label})
  private val start=page(row(1,"Browse"))
  private val results=page(row(8,name,"Archives"),row(2,"West Ridge","Featured")).copy(lookupEcho=name)
  private fun loaded(){
    assertTrue(trail.lookup.dispatch(binding,start,goal,name,1){true})
    assertFalse(trail.lookup.settling(results,goal,2))
  }
  private fun propose(page:ObservedPage,raw:String,checkState:(JSONObject)->Unit={}):Decision {
    val planner=AgentPlanner(exchange={packet->
      val state=JSONObject(packet.getJSONArray("messages").getJSONObject(1).getString("content"))
      checkState(state)
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",raw))))
    })
    return planner.decide(JSONObject().put("id","owner").put("model","fixture"),goal,listOf(app),app,
      page,emptyList(),false,null,requirements=JSONArray().put(JSONObject().put("app",1)
        .put("step",1).put("goal",goal)),trail=trail,subject=subject)
  }

  @Test fun detailSourceSurvivesLongUnrelatedCollectionButNotAChangedFact(){
    val entries=(1..44).map{"Exhibit $it"}
    val fact="Open until 18:30"
    val detail=page(row(7,"West Ridge","Exhibits")).copy(text=entries+name+fact,
      entries=entries.toSet(),detailLabels=setOf(name,fact))
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,goal)),target=binding)
    proof.observe(app,detail)
    val refs=proof.plannerReferences(app,detail,emptyList(),null)
    assertEquals(listOf(name,fact),refs.map{it.quote})
    val planner=AgentPlanner(exchange={packet->
      val data=JSONObject(packet.getJSONArray("messages").getJSONObject(1).getString("content"))
      assertEquals(goal,data.getString("goal"))
      val current=data.getJSONArray("currentDetail")
      assertEquals(1,current.length())
      assertEquals(fact,current.getJSONObject(0).getString("text"))
      val pick=JSONObject().put("read",current.getJSONObject(0).getString("read"))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",pick.toString()))))
    })
    val answer=planner.decide(JSONObject().put("id","owner").put("model","test"),goal,listOf(app),app,
      detail,emptyList(),false,null,requirements=JSONArray().put(JSONObject().put("app",1).put("step",1)
        .put("goal",goal)),references=refs,trail=trail,subject=subject)
    assertEquals("done",answer.type)
    assertEquals(fact,answer.value)
    assertEquals(listOf(TaskEvidence.Claim(1,fact)),answer.checks)
    proof.acceptDecision(app,detail,detail.copy(text=entries+name+"Closed"),answer)
    assertEquals(0,proof.count)
    proof.acceptDecision(app,detail,detail,answer)
    assertEquals(1,proof.count)
  }

  @Test fun detailChoicesExpireAndNeverUseSearchEchoOtherPagesOrARepeatedName(){
    val detail=page().copy(text=listOf(name,"Open"),detailLabels=setOf(name))
    val state=JSONObject().put("goal",goal).put("requirements",JSONArray().put(JSONObject()))
    val refs=listOf(TaskEvidence.Claim(1,name),TaskEvidence.Claim(1,"Open"))
    val first=offer(detail)
    val read=checkNotNull(first.reading(state,refs))
    val pick=JSONObject().put("read",read.input.getJSONArray("currentDetail").getJSONObject(0).getString("read"))
    assertNotNull(read.select(pick))
    assertNull(checkNotNull(offer(detail).reading(state,refs)).select(pick))
    assertNull(read.select(pick.put("type","tap")))
    assertNull(first.reading(state,listOf(refs.first(),refs.last().copy(page=1))))
    for(stale in listOf(detail.copy(lookupEcho=name),detail.copy(entries=setOf(name)),
        detail.copy(text=listOf("Elsewhere","Open")),detail.copy(detailLabels=emptySet()))){
      assertNull(offer(stale).reading(state,refs))
    }
  }

  @Test fun onlyTheExplicitDetailToolCanVisitOneLiveUnambiguousResult(){
    val route=checkNotNull(DeviceSubject.Route.bind("owner",goal,null,listOf(app.packageId to app.title)){null})
    val recent=checkNotNull(RecentDialogue.capture(history,"owner",reply=goal))
    val rows=checkNotNull(recent.read("owner"))
    val raw=checkNotNull(route.propose(rows,recent){_,_->"""{"detail":"North Ridge"}"""}).raw
    val item=checkNotNull(DeviceSubject.resolve(GoalPlan.decode(raw),raw,goal,"owner",rows,recent,route).subject)
    val target=checkNotNull(SearchSubject.bind(item,"owner",goal,app))
    assertTrue(target.openDetail)
    val lookup=trail.lookup
    fun offer(p:ObservedPage)=checkNotNull(lookup.offerTurn(target,goal,p,p.nodes))
    assertNull(lookup.detail(offer(results),results,goal))
    assertTrue(lookup.dispatch(target,start,goal,name,1){true})
    assertFalse(lookup.settling(results,goal,2))
    val twin=results.copy(nodes=results.nodes+row(9,name,"Elsewhere"))
    val song=results.copy(nodes=listOf(row(3,name,"Track • Atlas")))
    for(unsafe in listOf(twin,song))assertNull(lookup.detail(offer(unsafe),unsafe,goal))
    val live=offer(results)
    val d=checkNotNull(lookup.detail(live,results,goal))
    assertEquals(8,d.id)
    assertFalse(lookup.claim(live,target,goal,results,twin,d))
    assertNull(lookup.detail(offer(results),results,goal))
  }

  @Test fun unchangedTransportFailureDoesNotConsumeTheEntireActionBudget(){
    loaded()
    assertTrue(trail.lookup.retryModel(offer(),results))
    assertFalse(trail.lookup.retryModel(offer(),results))
    assertEquals(PageProgress.Recovery.ALTERNATIVE,
      trail.resolveLookup(offer(),results,goal,LookupProgress.GapReason.NOT_FOUND,false))
  }

  @Test fun theCurrentScreenAndScopedSearchAreChoicesBeforeAnyLaunch(){
    val start=page().copy(nodes=results.nodes)
    val turn=checkNotNull(trail.lookup.offerTurn(binding,goal,start,start.nodes,initialSearch=true,fullMenu=true))
    val state=JSONObject().also(turn::describe)
    assertTrue(state.getJSONObject("lookupTools").has("1.tap8"))
    val action=checkNotNull(turn.tool(JSONObject().put("use","1.search")))
    assertNull(turn.firstSearch(JSONObject().put("type","search").put("value","different")))
    val search=checkNotNull(turn.firstSearch(action))
    assertEquals(name,search.value)
    assertFalse(trail.lookup.claim(turn,binding,goal,start,start.copy(window=98),search))
    assertFalse(trail.lookup.claim(turn,binding,goal,start,start,search))
  }

  @Test fun anUnrelatedHeadingStaysUnconfirmedAfterScrolling(){
    val detail=page().copy(text=listOf("Unrelated exhibit"),headings=setOf("Unrelated exhibit"))
    val route=LookupRoutes(binding,null)
    route.moved(detail,Decision("scroll",3),detail.copy(nodes=results.nodes),confirmedRead=false)
    val packet=JSONObject()
    route.annotate(packet,detail,emptyList())
    assertEquals("identity_unconfirmed",packet.getString("identity"))
    assertEquals("Unrelated exhibit",packet.getJSONArray("currentHeadings").getString(0))
  }

  @Test fun snapshotRepresentsOneResolvedActionAndKeepsTheOriginalRequestOnce(){
    loaded()
    propose(results,"""{"type":"tap","id":8}"""){state->
      assertEquals(goal,state.getString("goal"))
      val target=state.getJSONObject("resolvedSubject")
      assertEquals(name,target.getString("name"))
      assertEquals("dialogue",target.getString("origin"))
      assertEquals("inspect",target.getString("operation"))
      assertEquals(name,state.getJSONArray("requirements").getJSONObject(0).getString("goal"))
      assertTrue(state.getLong("observationId")>0)
      assertEquals("[8]",state.getJSONObject("lookupProgress").getJSONArray("exactRows").toString())
      assertTrue(state.has("explore"))
      val tools=state.getJSONObject("lookupTools")
      assertTrue(tools.has("1.tap8"))
      assertTrue(tools.has("1.explore2"))
    }
  }

  @Test fun explicitExplorationNeedsASeparateProposalAndCannotAuthorizePlayback(){
    loaded()
    assertThrows(PageProgress.Rejected::class.java){
      propose(results,"""{"type":"explore","id":2,"value":"anything"}""")
    }
    assertEquals(2,propose(results,"""{"type":"explore","id":2}""").id)
    assertEquals(PageProgress.Recovery.ALTERNATIVE,trail.resolveLookup(offer(),results,goal,LookupProgress.GapReason.NOT_FOUND,false))
    val selected=propose(results,"""{"type":"explore","id":2}""")
    assertEquals(Decision("tap",2,reason="explore"),selected)
    val transport=row(6,"Play West Ridge")
    val unsafe=results.copy(nodes=results.nodes+transport)
    assertThrows(PageProgress.Rejected::class.java){propose(unsafe,"""{"type":"explore","id":6}""")}
  }

  private fun offer(page:ObservedPage=results,foreground:Boolean=false)=checkNotNull(
    trail.lookup.offerTurn(binding,goal,page,page.nodes,foreground))

  @Test fun claimsCannotSurviveANewObservationOwnerOrChangedContent(){
    loaded()
    val tap=Decision("tap",8)
    val old=offer()
    val active=offer()
    assertFalse(trail.lookup.claim(old,binding,goal,results,results,tap))
    assertTrue(trail.lookup.claim(active,binding,goal,results,results,tap))
    assertFalse(trail.lookup.claim(active,binding,goal,results,results,tap))
    assertFalse(trail.lookup.claim(offer(),null,goal,results,results,tap))
    assertFalse(trail.lookup.claim(offer(),binding,goal+"!",results,results,tap))
    assertFalse(trail.lookup.claim(offer(),binding,goal,results,results,Decision("tap",2)))
    for(stale in listOf(results.copy(window=77),results.copy(app="other"),results.copy(blocked=true),
        results.copy(nodes=results.nodes.reversed()),results.copy(lookupEcho=null),results.copy(hasEditor=true),
        results.copy(hasDraft=true),results.copy(selectedTabs=setOf("tab")),results.copy(viewport=listOf(1)),
        results.copy(rows=listOf(listOf("elsewhere"))),results.copy(text=listOf("other")),
        results.copy(searchFeedback=SearchFeedback.LOADING))){
      assertFalse(trail.lookup.claim(offer(),binding,goal,results,stale,tap))
    }
  }

  @Test fun wrongDetailThenBackThenReorderAndVerifyWithoutReopeningOldEntry(){
    loaded()
    assertEquals(PageProgress.Recovery.ALTERNATIVE,trail.resolveLookup(offer(),results,goal,LookupProgress.GapReason.NOT_FOUND,false))
    val exploratory=Decision("tap",2,reason="explore")
    assertTrue(trail.lookup.claim(offer(),binding,goal,results,results,exploratory))
    val detail=page(row(4,"More")).copy(headings=setOf("West Ridge"),text=listOf("West Ridge","Open"))
    trail.progressed(results,exploratory,detail,true)
    assertNull(offer(detail,true).back)
    val turn=offer(detail)
    val state=JSONObject()
    turn.describe(state)
    assertEquals("identity_unconfirmed",state.getJSONObject("lookupProgress").getString("outcome"))
    val back=checkNotNull(turn.back?.back())
    assertTrue(trail.lookup.claim(turn,binding,goal,detail,detail,back))
    assertFalse(trail.lookup.consumeReturn(detail.copy(hasDraft=true),goal))
    assertFalse(trail.lookup.consumeReturn(detail.copy(text=listOf("Changed")),goal))
    assertFalse(trail.lookup.consumeReturn(detail,goal+"!"))
    assertTrue(trail.lookup.consumeReturn(detail,goal))
    assertFalse(trail.lookup.consumeReturn(detail,goal))
    val sorted=results.copy(nodes=results.nodes.reversed().mapIndexed{i,n->n.copy(id=i+20)})
    trail.progressed(detail,back,sorted)
    val next=offer(sorted)
    assertEquals(listOf(21),next.controls.map{it.id})
    assertTrue(next.explore.isEmpty())
    assertFalse(next.permits(exploratory))
    assertNull(next.back)
    val correct=Decision("tap",21)
    assertTrue(trail.lookup.claim(next,binding,goal,sorted,sorted,correct))
    val final=page().copy(headings=setOf(name),text=listOf(name,"1890"))
    trail.progressed(sorted,correct,final,true)
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,goal)),target=binding)
    proof.observe(app,final)
    proof.accept(app,final,final,listOf(TaskEvidence.Claim(1,"1890")))
    assertEquals(1,proof.count)
  }

  @Test fun noReturnFromUnconfirmedActionUnrelatedSurfaceOrManualSearch(){
    loaded()
    val detail=page(row(5,"Open"))
    trail.progressed(results,Decision("tap",2),detail,false)
    assertNull(offer(detail).back)
    trail.progressed(results,Decision("tap",2),detail,true)
    assertNotNull(offer(detail).back)
    trail.lookup.invalidateTurn()
    assertNull(offer(detail).back)
    val manual=LookupProgress()
    val view=checkNotNull(manual.offerTurn(binding,goal,results.copy(lookupEcho=null),results.nodes,true))
    assertEquals(listOf(8),view.controls.map{it.id})
    assertNull(view.alternate)
    assertNull(view.back)
    assertNull(manual.echo(app.packageId,goal,name))
  }

  @Test fun displayRecoveryRequiresTheSameLiveReadAndSpendsOneSharedAllowance(){
    loaded()
    val events=RunTrace()
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)),target=binding)}
    val first=offer()
    fun recover(turn:LookupTurn,now:ObservedPage=results,owned:Boolean=true)=
      trail.recoverRead(turn,binding,goal,results,now,LookupProgress.GapReason.MISSING_EVIDENCE,
        proof,events,owned){true}
    assertNull(recover(first,owned=false))
    assertNull(recover(first,results.copy(window=91)))
    assertNull(recover(first,results.copy(blocked=true)))
    assertEquals(0,events.snapshot().length())
    val review=checkNotNull(recover(first))
    assertEquals(PageProgress.Recovery.ALTERNATIVE,review.route)
    assertTrue(review.hint.contains(name))
    assertEquals(PageProgress.Recovery.IMAGE,recover(offer())?.route)
    assertEquals(PageProgress.Recovery.UNVERIFIED,recover(offer())?.route)
    assertEquals(2,events.snapshot().length())
  }

  @Test fun changingFailureLabelsDoesNotRenewTheSameRouteOrInvokeAnAction(){
    loaded()
    fun recover(reason:LookupProgress.GapReason,image:Boolean)=trail.resolveLookup(offer(),results,goal,reason,image)
    assertEquals(PageProgress.Recovery.ALTERNATIVE,recover(LookupProgress.GapReason.REJECTED,true))
    assertEquals(PageProgress.Recovery.IMAGE,recover(LookupProgress.GapReason.NOT_FOUND,true))
    assertEquals(PageProgress.Recovery.UNVERIFIED,recover(LookupProgress.GapReason.MISSING_EVIDENCE,true))
    assertEquals(PageProgress.Recovery.ASK,recover(LookupProgress.GapReason.CLARIFICATION,true))
    assertEquals(name,trail.lookup.echo(app.packageId,goal,name))
    assertFalse(trail.lookup.offer(start))
  }

  @Test fun genuineQuestionsHaveALastResortButAuthorizationIsNeverInferred(){
    loaded()
    val auth=propose(results,"""{"type":"ask","reason":"auth","value":"Sign in"}""")
    assertNull(trail.lookupGap(auth))
    val blocked=propose(results,"""{"type":"ask","reason":"not_found","value":"需要密码"}""")
    assertNull(trail.lookupGap(blocked))
    val ask=propose(results,"""{"type":"ask","reason":"user","value":"Which edition?"}""")
    val gap=checkNotNull(trail.lookupGap(ask))
    assertEquals(PageProgress.Recovery.ALTERNATIVE,trail.resolveLookup(offer(),results,goal,gap,false))
    assertEquals(PageProgress.Recovery.ASK,trail.resolveLookup(offer(),results,goal,gap,false))
  }

  @Test fun crossTurnPublicTargetsKeepTheirSourceThroughAnAppSearchAndAnAlternate(){
    val cases=listOf("Bookstore" to "Ocean Wind","Museum" to "白鹿原","CityGuide" to "La Maison")
    for((appName,expected) in cases){
      val target=TargetApp("example."+appName.lowercase(),appName)
      val request="请在 $appName 查上面第二项的资料"
      val transcript=JSONArray().put(JSONObject().put("prompt","列出两个名字")
        .put("text","1. East Wing\n2. $expected").put("calls",JSONArray()))
      val recent=checkNotNull(RecentDialogue.capture(transcript,"owner"))
      var calls=0
      val plan=GoalPlan.decide("owner","owner",{false},{false},null,null,recent,request){_,_,rows->
        calls++
        assertTrue(expected in checkNotNull(rows).toString())
        JSONObject().put("tool","phone").put("value","inspect").put("target",appName)
          .put("objective",request).put("subject",expected).put("playback",false).toString()
      }
      assertEquals(1,calls)
      val resolved=checkNotNull(plan.subject)
      val bound=checkNotNull(SearchSubject.bind(resolved,"owner",request,target))
      val session=PageProgress()
      val initial=start.copy(app=target.packageId)
      val sent=mutableListOf<String>()
      assertTrue(session.lookup.dispatch(bound,initial,request,expected,0){sent.add(expected)})
      var current=initial.copy(lookupEcho=expected,searchFeedback=SearchFeedback.EMPTY)
      assertFalse(session.lookup.settling(current,request,10))
      val offer=checkNotNull(session.lookup.offerTurn(bound,request,current,current.nodes))
      if(offer.alternate!=null){
        val change=checkNotNull(session.lookup.pick(current,request,JSONObject().put("type","search")))
        assertTrue(session.lookup.claim(offer,bound,request,current,current,change))
        assertTrue(session.lookup.selected(current,current,request,change))
        assertTrue(session.lookup.retryQuery(bound,request,current,current,20){sent.add(it)})
        current=current.copy(lookupEcho=sent.last())
      }
      val found=current.copy(nodes=listOf(row(25,expected),row(2,"East Wing")),text=listOf(expected,"East Wing"),
        searchFeedback=SearchFeedback.UNKNOWN)
      assertFalse(session.lookup.settling(found,request,30))
      val next=checkNotNull(session.lookup.offerTurn(bound,request,found,found.nodes))
      assertSame(bound,next.target)
      assertEquals(expected,next.target.name)
      assertEquals(listOf(25),next.controls.map{it.id})
      assertNull(next.alternate)
      assertEquals(sent.size,sent.distinct().size)
    }
  }

  @Test fun aRelatedParentIsAnExplorationRouteAndNeverAnEquivalentResult(){
    val request="请用 Library 查作者 North Wind 的作品 Daybreak"
    val resolved=checkNotNull(DeviceSubject.resolve(
      GoalPlan(listOf(GoalStep("phone",app.title,"inspect",request))),
      """{"tool":"phone","subject":"Daybreak","by":"North Wind","playback":false}""",
      request,"owner",null).subject)
    val bound=checkNotNull(SearchSubject.bind(resolved,"owner",request,app))
    val results=page(row(2,"North Wind"),row(3,"Daybreak","North Wind"),row(4,"Daybreak","South Wind"))
    val turn=checkNotNull(trail.lookup.offerTurn(bound,request,results,results.nodes))
    assertEquals(listOf(3,4),turn.controls.map{it.id})
    assertEquals(2,turn.explore.single().id)
    val state=JSONObject()
    turn.describe(state)
    val progress=state.getJSONObject("lookupProgress")
    assertEquals("[3,4]",progress.getJSONArray("exactRows").toString())
    assertEquals("[2]",progress.getJSONArray("parentRows").toString())
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,request)),target=bound)
    val sameTitle=page().copy(text=listOf("Daybreak","South Wind","1920"),
      headings=setOf("Daybreak"),detailLabels=setOf("Daybreak","South Wind","1920"))
    proof.observe(app,sameTitle)
    proof.accept(app,sameTitle,sameTitle,listOf(TaskEvidence.Claim(1,"1920")))
    assertEquals(0,proof.count)
    val confirmed=sameTitle.copy(text=listOf("Daybreak","North Wind","1945"),
      detailLabels=setOf("Daybreak","North Wind","1945"))
    proof.accept(app,confirmed,confirmed,listOf(TaskEvidence.Claim(1,"1945")))
    assertEquals(1,proof.count)
  }

  @Test fun anExactCandidateSurvivesUnrelatedDecorationsAndCannotBeReplacedByOrdinal(){
    loaded()
    assertThrows(PageProgress.Rejected::class.java){propose(results,"""{"type":"tap","id":2}""")}
    assertEquals(8,propose(results,"""{"type":"tap","id":8}""").id)
  }

  @Test fun toolHandlesExpireAndRejectionsAreReturnedWithoutArguments(){
    loaded()
    val first=offer()
    val action=JSONObject().put("use","1.tap8")
    assertEquals(8,first.tool(action)?.getInt("id"))
    assertNull(first.tool(JSONObject(action.toString()).put("id",2)))
    first.rejected(PageProgress.Issue.KIND)
    assertEquals(PageProgress.Recovery.ALTERNATIVE,
      trail.resolveLookup(first,results,goal,LookupProgress.GapReason.REJECTED,true))
    val next=offer()
    assertNull(next.tool(action))
    val state=JSONObject().also(next::describe)
    val calls=state.getJSONObject("lookupProgress").getJSONArray("results")
    val last=calls.getJSONObject(calls.length()-1)
    assertFalse(last.getBoolean("executed"))
    assertEquals("KIND",last.getString("code"))
    assertEquals(8,propose(results,"""{"use":"3.tap8"}""").id)
    assertThrows(PageProgress.Rejected::class.java){propose(results,"""{"use":"3.tap8"}""")}
  }

  @Test fun aWrongDetailCanReturnToTheKnownParent(){
    loaded()
    val detail=page(row(7,"Read more")).copy(headings=setOf("West Ridge"),text=listOf("West Ridge","Open"))
    trail.progressed(results,Decision("tap",2),detail,true)
    assertEquals("back",propose(detail,"""{"type":"back"}""").type)
  }

  @Test fun headingDoesNotAuthorizeAnUnrelatedCard(){
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,goal)),target=binding)
    val unrelated=listOf("West Ridge","1920")
    val detail=page().copy(headings=setOf(name),text=listOf(name,"Archive","West Ridge","1920"),
      detailLabels=setOf(name,"Archive"),entries=unrelated.toSet(),rows=listOf(unrelated))
    proof.observe(app,detail)
    val menu=proof.plannerReferences(app,detail,emptyList(),detail)
    assertFalse(menu.any{it.quote.contains("1920")})
    assertTrue(menu.any{it.quote=="Archive"})
    proof.accept(app,detail,detail,listOf(TaskEvidence.Claim(1,"Archive"),TaskEvidence.Claim(1,"1920")))
    assertEquals(0,proof.count)
    proof.accept(app,detail,detail,listOf(TaskEvidence.Claim(1,unrelated.joinToString(" · "))))
    assertEquals(0,proof.count)
    proof.accept(app,detail,detail,listOf(TaskEvidence.Claim(1,"Archive")))
    assertEquals(1,proof.count)
  }

  @Test fun missingEvidenceIsNotARequestToNameTheAlreadyBoundObject(){
    loaded()
    val reply=propose(results,"""{"type":"ask","reason":"not_found","value":"请提供作品名称"}""")
    assertEquals(PageProgress.NOT_FOUND,reply.reason)
  }
}
