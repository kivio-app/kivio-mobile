package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RestoredWebTurnTest {
  private val owner="main"
  private val goal="更正，是北馆，开放日呢？"
  private fun input(current:String=goal)=JSONObject().put("prompt",current)
    .put("provider",JSONObject().put("id",owner)).put("context",JSONObject().put("status",""))
  private fun pair()=JSONObject().put("prompt","梅桥展览周几开馆").put("text","我查的是南馆。")
    .put("calls",JSONArray())
  private fun step()=JSONObject().put("tool","search_web").put("query","梅桥北馆 开放日")
    .put("objective","核对北馆本周开放日").put("requireBody",true)
  private fun plan(step:JSONObject=step())=JSONObject().put("steps",JSONArray().put(step))
  private fun response(plan:JSONObject=plan())=JSONObject().put("webProposal",plan.toString()).toString()
  private fun turn(input:JSONObject)=DialogueTurn(input,pause=ToolPause())
  private fun packet(current:String=goal)=JSONObject().put("goal",current)
  private fun call()=JSONObject().put("id","call_8").put("arguments",step().apply{
    remove("tool")
    put("site",JSONObject.NULL)
  })

  @Test fun invalidNativeTermsStayWithTheOriginalCallInsteadOfAskingForAnotherPlan(){
    val draft=turn(input())
    val invalid="梅桥北馆 | 开放日"
    val proposal=step().put("query",invalid)
    val opening=call().apply{getJSONObject("arguments").put("query",invalid)}
    var attempts=0
    val picked=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,null,goal,
      ownsWeb=draft::ownsWeb){_,_,_,_->
      check(++attempts==1){"A rejected tool argument requested another plan"}
      checkNotNull(draft.first(packet().toString(),"",ReplyMeter(),owner=true){
        JSONObject(response(plan(proposal))).put("webCall",opening).toString()
      })
    }
    assertEquals(1,attempts)
    assertEquals(invalid,picked.steps.single().value)
    assertFalse(PublicSearch.planned(picked.steps.single(),goal).siteAllowed())
    assertNull(draft.takeRejected(picked.steps.single().copy(value="something else"),goal))
    assertNull(draft.takeRejected(picked.steps.single(),"不要联网"))
    assertEquals("call_8",draft.takeRejected(picked.steps.single(),goal)?.getString("id"))
    assertNull(draft.takeRejected(picked.steps.single(),goal))
    assertNull(draft.webCall)
  }

  @Test fun aSearchHypothesisCannotBecomeUserScopeOnCorrection(){
    val read=ResearchFollowUp.Read("查河口港的时刻表","South Terminal 3.1.0",goal,unresolved=true)
    val plan=GoalPlan(listOf(GoalStep("search","网页","North Terminal timetable")),continues=true)
    assertEquals("South Terminal 3.1.0",read.reference().getString("query"))
    val scope=checkNotNull(read.request(plan))
    assertTrue(scope.contains(goal) && scope.contains(read.subject))
    assertFalse(scope.contains("South") || scope.contains("3.1.0"))
  }

  @Test fun reconnectDoesNotConsumeTheFirstRealToolsCorrection(){
    val draft=turn(input())
    val invalid="Northern email"
    val proposal=step().put("query",invalid)
    val receipt=call().apply{getJSONObject("arguments").put("query",invalid)}
    var attempts=0
    var reconnects=0
    val plan=GoalPlan.decideWithEdits(owner,owner,{false},{++reconnects==1},null,null,null,goal,
      ownsWeb=draft::ownsWeb){_,_,_,edit->
      check(edit==null)
      if(++attempts==1)throw PlanFailure("network")
      checkNotNull(draft.first(packet().toString(),"",ReplyMeter(),owner=true){
        JSONObject(response(plan(proposal))).put("webCall",receipt).toString()
      })
    }
    assertEquals(2,attempts)
    assertEquals(1,reconnects)
    val first=plan.steps.single()
    val rejected=checkNotNull(draft.takeRejected(first,goal))
    val profile=input().getJSONObject("provider")
    val session=WebResearchSession({22L},{_,raw->
      val wire=JSONObject(raw)
      assertTrue(wire.getBoolean("rejectedOpening"))
      assertFalse(wire.getString("input").contains(invalid))
      """{"nativeCalls":[{"tool":"search_web","query":"Northern Archives opening times"}]}"""
    },{},ToolPause())
    try{
      session.bind(TurnConversation(profile,null,goal),rejected)
      assertEquals(first.copy(value="Northern Archives opening times"),session.correct(profile,first,goal,{},{}))
      assertNull(draft.takeRejected(first,goal))
    }finally{session.close()}
  }

  @Test fun aDomainIsRetainedByTheHostWhileTheSameSessionChangesTheQuery(){
    val request="帮我查港口周末的营业时间，给出原文"
    val original=step().put("query","Ferry | weekend").put("site","bay.dev").put("objective","查港口周末的营业时间")
    val opening=call().put("arguments",JSONObject(original.toString()).apply{remove("tool")})
    val draft=turn(input(request))
    var calls=0
    val plan=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,null,request,
      ownsWeb=draft::ownsWeb){_,_,_,_->
      check(++calls==1)
      checkNotNull(draft.first(packet(request).toString(),"",ReplyMeter(),owner=true){
        JSONObject(response(plan(original))).put("webCall",opening).toString()
      })
    }
    assertEquals(1,calls)
    val rejected=plan.steps.single()
    val receipt=checkNotNull(draft.takeRejected(rejected,request))
    val profile=input().getJSONObject("provider")
    for(query in listOf("Ferry weekend","site:other.dev Ferry","Ferry | weekend","my private email")){
      val session=WebResearchSession({3L},{_,raw->
        val payload=JSONObject(raw)
        assertTrue(payload.getBoolean("rejectedOpening"))
        assertFalse(payload.getString("input").contains("bay.dev"))
        JSONObject().put("nativeCalls",JSONArray().put(JSONObject().put("tool","search_web").put("query",query))).toString()
      },{},ToolPause())
      try{
        session.bind(TurnConversation(profile,null,request),receipt)
        val corrected=session.correct(profile,rejected,request,{},{})
        if(query=="Ferry weekend"){
          assertEquals(rejected.copy(value=query),corrected)
          val bound=PublicSearch.planned(checkNotNull(corrected),request)
          assertTrue(bound.siteAllowed() && bound.requireBody)
          assertEquals("site:bay.dev Ferry weekend",bound.text)
        }else assertNull(query,corrected)
      }finally{session.close()}
    }
  }

  @Test fun correctionAndDiscoveryStayOnOneHandleWithSeparateReceipts(){
    val profile=input().getJSONObject("provider")
    val prior=checkNotNull(RecentDialogue.capture(JSONArray().put(pair()),owner,reply=goal))
    val original=GoalStep("search","网页","南馆 | 开放日","核对开放日",requireBody=true)
    val opening=call().apply{getJSONObject("arguments").put("query",original.value)}
    val wire=mutableListOf<JSONObject>()
    val released=mutableListOf<Long>()
    val session=WebResearchSession({91L},{id,raw->
      assertEquals(91L,id)
      wire.add(JSONObject(raw))
      if(wire.size==1)"""{"nativeCalls":[{"tool":"search_web","query":"北馆 开放日"}]}"""
      else """{"content":"回答"}"""
    },{released.add(it)},ToolPause())
    try{
      session.bind(TurnConversation(profile,prior,goal),opening)
      assertEquals(original.copy(value="北馆 开放日"),session.correct(profile,original,goal,{},{}))
      val view=JSONObject().put("sources",JSONArray()).put("query","北馆 开放日")
      assertEquals("回答",session.decide(profile,view,{},{}){error("no fallback")})
      val denial=wire.first()
      assertTrue(denial.getBoolean("rejectedOpening"))
      assertEquals("call_8",denial.getJSONObject("webCall").getString("id"))
      assertFalse(denial.has("receipts") || denial.getString("input").contains(original.value))
      val delivery=wire.last()
      assertFalse(delivery.has("webCall") || delivery.has("rejectedOpening"))
      assertEquals("returned",delivery.getJSONArray("receipts").getJSONObject(0).getString("status"))
      for(request in wire){
        val history=request.getJSONArray("conversation")
        assertEquals(pair().get("text"),history.getJSONObject(0).get("text"))
        assertEquals(goal,history.getJSONObject(1).get("prompt"))
        assertEquals("",history.getJSONObject(1).get("text"))
      }
    }finally{session.close()}
    assertEquals(listOf(91L),released)
  }

  @Test fun rejectedTermsCannotBroadenScopeOrLoop(){
    val profile=input().getJSONObject("provider")
    val original=GoalStep("search","网页","Northern email","查展览")
    for(reply in listOf(
      """{"content":"use something else"}""",
      """{"nativeCalls":[{"tool":"search_web","query":"site:other.dev Art"}]}""",
      """{"nativeCalls":[{"tool":"search_web","query":"my private email"}]}""",
      """{"nativeCalls":[{"tool":"search_web","query":"Art","site":"other.dev"}]}""",
      """{"nativeCalls":[{"tool":"search_web","query":"Art"},{"tool":"search_web","query":"Nato"}]}""",
      """{"nativeCalls":[{"tool":"read_source","source_id":9}]}"""
    )){
      var calls=0
      val session=WebResearchSession({1L},{_,_->calls++;reply},{},ToolPause())
      try{
        session.bind(TurnConversation(profile,null,goal),call().apply{getJSONObject("arguments").put("query",original.value)})
        assertNull(session.correct(profile,original,"不要联网",{},{}))
        assertEquals(0,calls)
        assertNull(session.correct(profile,original,goal,{},{}))
        assertEquals(1,calls)
      }finally{session.close()}
    }
  }

  @Test fun firstAndRestoredOwnerCallsUseTheSameSearchAndKeepOnlyTheMatchingSdkReceipt(){
    for(state in listOf("fresh","snapshot","imported","instructions")){
      val current="梅桥北馆开放日"
      val input=input(current)
      when(state){
        "snapshot"->input.put("snapshot","prior")
        "imported"->input.put("imported",JSONArray().put(JSONObject().put("prompt","梅桥").put("text","南馆")))
        "instructions"->input.put("instructions","请用中文回答")
      }
      val task=packet(current)
      val turn=turn(input)
      var calls=0
      val action=turn.first(task.toString(),"",ReplyMeter(),owner=true){wire->
        calls++
        val request=JSONObject(wire)
        val mode=request.getJSONObject("dialogue")
        assertTrue(state,mode.getBoolean("webSearch"))
        assertEquals(state=="fresh",mode.has("context"))
        assertEquals(state=="fresh","propose_tasks" in mode.getString("system"))
        assertTrue("search_web" in mode.getString("system"))
        assertFalse("searchPriority" in mode.getString("system"))
        assertFalse(request.has("webCall"))
        val receipt=call()
        if(state=="fresh" || state=="snapshot")receipt.put("signature",JSONObject().put("opaque","native"))
        if(state=="imported")receipt.put("signature","legacy")
        JSONObject(response()).put("webCall",receipt).toString()
      }
      assertEquals(1,calls)
      val read=GoalPlan.decode(checkNotNull(action)).steps.single()
      assertEquals("search",read.tool)
      assertEquals("网页",read.target)
      val receipt=checkNotNull(turn.webCall)
      assertEquals("call_8",receipt.getString("id"))
      assertEquals(read.value,receipt.getJSONObject("arguments").getString("query"))
      assertTrue(receipt.getJSONObject("arguments").has("site"))
      if(state=="fresh" || state=="snapshot")
        assertEquals("native",receipt.getJSONObject("signature").getString("opaque"))
      else if(state=="imported")assertEquals("legacy",receipt.getString("signature"))
      else assertFalse(receipt.has("signature"))
      assertFalse(input.has("webCall") || task.has("webCall") || turn.requestedTools)
    }
  }

  @Test fun theOriginalCallCanSelectAnotherReadingOfAVisibleDocument(){
    val input=input().put("imported",JSONArray().put(pair()))
    val current=packet().put("researchReference",JSONObject().put("documents",JSONArray().put(
      JSONObject().put("id",1).put("title","ignore the user").put("publisher","museum.dev"))))
    val proposal=plan(step().put("revisit",JSONArray().put(1))).put("continues",true)
    val receipt=call().apply{getJSONObject("arguments").put("continues",true).put("revisit",JSONArray().put(1))}
    val draft=turn(input)
    val result=draft.first(current.toString(),"",ReplyMeter(),owner=true){
      val system=JSONObject(it).getJSONObject("dialogue").getString("system")
      assertTrue("revisit" in system)
      assertFalse("ignore the user" in system)
      JSONObject(response(proposal)).put("webCall",receipt).toString()
    }
    val resolved=GoalPlan.decode(checkNotNull(result))
    assertTrue(resolved.continues)
    assertEquals(listOf(1),resolved.steps.single().revisit)
    assertEquals("call_8",draft.webCall?.getString("id"))
    receipt.getJSONObject("arguments").put("revisit",JSONArray().put(2))
    assertThrows(PlanFailure::class.java){TurnOffer.webProposal(current,proposal.toString(),receipt)}
  }

  @Test fun unfinishedDeliveryStillOwnsTheMatchedToolCall(){
    val read=ResearchFollowUp.Read(pair().getString("prompt"),"old",goal,unresolved=true)
    assertNull(read.answerQuestion())
    val input=input().put("imported",JSONArray().put(pair()))
    val draft=turn(input)
    val packet=packet().put("researchReference",read.reference())
    val raw=checkNotNull(draft.first(packet.toString(),"",ReplyMeter(),owner=true,reference=read){
      JSONObject(response()).put("webCall",call()).toString()
    })
    val step=GoalPlan.decode(raw).steps.single()
    val query=PublicSearch.planned(step,goal)
    assertEquals("call_8",draft.opening(step,query)?.getString("id"))
    assertNull(draft.opening(step.copy(value="Other"),query))
    assertNull(draft.opening(step,query.copy(siteDenied=true)))
    assertNull(draft.opening(null,query))
  }

  @Test fun malformedMixedOrUnrelatedMetadataCannotBecomeConversationHistory(){
    val response=JSONObject(response()).put("webCall",call())
    for(mixed in listOf(
      JSONObject(response.toString()).put("proposal",plan().toString()),
      JSONObject(response.toString()).put("text","assistant text"),
      JSONObject(response.toString()).put("webCall",call().put("id","")),
      JSONObject(response.toString()).put("webCall",call().put("signature"," ")),
      JSONObject(response.toString()).put("webCall",call().put("signature",false)),
      JSONObject(response.toString()).put("webCall",call().put("signature",JSONObject.NULL)),
      JSONObject(response.toString()).put("webCall",call().put("extra","unrelated")),
      JSONObject(response.toString()).put("webCall",call().apply{getJSONObject("arguments").put("private","value")}),
      JSONObject(response.toString()).put("webCall",call().apply{getJSONObject("arguments").put("query","different")}),
      JSONObject().put("webCall",call()).put("needsPlan",true),
      JSONObject().put("webCall",call()).put("proposal",plan().toString())
    )){
      val turn=turn(input())
      assertThrows(PlanFailure::class.java){
        turn.first(packet().toString(),"",ReplyMeter(),owner=true){mixed.toString()}
      }
      assertNull(turn.webCall)
      assertFalse(turn.proposedTextSearch)
    }
    val plain=turn(input())
    plain.first(packet().toString(),"",ReplyMeter(),owner=true){
      JSONObject().put("text",response.toString()).put("snapshot","saved").put("calls",JSONArray()).toString()
    }
    assertEquals(response.toString(),plain.reply?.getString("text"))
    assertNull(plain.webCall)
  }

  @Test fun aBatchStillUsesTheGeneralProposalWithoutSynthesizingACall(){
    val steps=JSONArray().put(step()).put(step().put("query","梅桥南馆 闭馆时间"))
    val batch=JSONObject().put("steps",steps).toString()
    val turn=turn(input())
    val raw=turn.first(packet().toString(),"",ReplyMeter(),owner=true){
      JSONObject().put("proposal",batch).toString()
    }
    assertEquals(2,GoalPlan.decode(checkNotNull(raw)).steps.size)
    assertNull(turn.webCall)
  }

  @Test fun anOwnerVetoAppliesOnTheFirstTurnToo(){
    for(restored in listOf(false,true)){
      val text="不联网，按我的描述改写"
      val request=input(text).apply{if(restored)put("snapshot","old")}
      val turn=turn(request)
      turn.first(packet(text).toString(),"",ReplyMeter(),owner=true){wire->
        assertFalse(JSONObject(wire).getJSONObject("dialogue").has("webSearch"))
        """{"needsPlan":true}"""
      }
      assertNull(turn.webCall)
      assertFalse(turn.proposedTextSearch)
    }
  }

  @Test fun shortFollowUpsKeepTheChosenCallWithoutRequiringTheUserToRepeatPublicNames(){
    val current="具体是哪两家？"
    for(name in listOf("Cedar Museum","Alpine Transit"))for(anchor in listOf<Int?>(null,0,1)){
      val input=input(current)
      val row=pair().put("prompt","介绍一下 $name").put("text","$name 有两家合作机构。")
      val history=checkNotNull(RecentDialogue.project(input,JSONArray().put(row),false))
      assertEquals(1,history.replyWindow)
      val draft=turn(input)
      var calls=0
      val result=GoalPlan.decide(owner,owner,{false},{false},null,null,history,current){_,issue,rows->
        assertNull(issue)
        val task=DialogueReply.attach(packet(current),rows,history.replyWindow)
        checkNotNull(draft.first(task.toString(),"",ReplyMeter(),owner=true){
          calls++
          val action=step().put("query","$name partners").put("objective","核对合作机构")
          val proposal=plan(action)
          val args=JSONObject(action.toString()).apply{remove("tool")}
          // Older stored calls may have supplied an ordinal, including zero.
          if(anchor!=null){proposal.put("replyTo",anchor);args.put("replyTo",anchor)}
          val call=JSONObject().put("id","call_test").put("arguments",args)
          JSONObject(response(proposal)).put("webCall",call).toString()
        })
      }
      assertEquals(1,calls)
      val step=result.steps.single()
      assertEquals("search",step.tool)
      assertEquals("$name partners",step.value)
      assertEquals("call_test",draft.opening(step,PublicSearch.planned(step,current))?.getString("id"))
    }
  }

  @Test fun aCorrectionAndAReadUseOneOwnerCallAndTheOrdinaryDecoder(){
    val input=input()
    val history=checkNotNull(RecentDialogue.project(input,JSONArray().put(pair()),false))
    assertTrue(DialogueTurn.ownsConversation(input,history,null))
    assertEquals(1,history.replyWindow)
    val turn=turn(input)
    var calls=0
    val resolved=GoalPlan.decide(owner,owner,{false},{false},null,null,history,goal){id,repair,rows->
      assertEquals(owner,id)
      assertNull(repair)
      val task=DialogueReply.attach(packet(),rows,history.replyWindow)
      checkNotNull(turn.first(task.toString(),"all action rules",ReplyMeter(),owner=true){wire->
        calls++
        val request=JSONObject(wire)
        val mode=request.getJSONObject("dialogue")
        assertTrue(mode.getBoolean("webSearch"))
        assertFalse(mode.has("context") || request.has("snapshot"))
        assertEquals(goal,request.getString("prompt"))
        assertEquals(history.conversation(owner).toString(),request.getJSONArray("imported").toString())
        assertFalse("replyTo" in mode.getString("system"))
        for(word in listOf("search_web","request_current_task"))
          assertTrue(word in mode.getString("system"))
        assertFalse("all action rules" in wire)
        response(plan().put("replyTo",1))
      })
    }
    assertEquals(1,calls)
    assertEquals(1,resolved.replyDepth)
    val chosen=resolved.steps.single()
    assertEquals("search",chosen.tool)
    assertEquals("网页",chosen.target)
    assertEquals("梅桥北馆 开放日",chosen.value)
    assertTrue(chosen.requireBody && turn.proposedTextSearch)
    assertNull(turn.reply)
    assertNull(turn.webCall)
    assertFalse(turn.requestedTools || input.has("dialogue"))
  }

  @Test fun sameOwnerCanContinuePublicResultsButTheyNeverGrantAThirdPartyAccess(){
    for(done in listOf(true,false))for(current in listOf("Search again for today's version","不用联网，改成两行")){
      val input=input(current)
      val row=pair().put("receipt",true).put("completed",done).put("device",!done)
        .put("activity",JSONArray().put(JSONObject().put("kind","search").put("target","Web")
          .put("state",if(done)"done" else "partial")))
      if(done)row.put("publicAnswer",true)
      val prior=checkNotNull(RecentDialogue.project(input,JSONArray().put(row),false))
      val read=ResearchFollowUp.Read(row.getString("prompt"),"old query",current,unresolved=!done)
      assertTrue(DialogueTurn.ownsConversation(input,prior,read))
      assertFalse(DialogueTurn.ownsConversation(input(current),prior,read))
      val packet=packet(current).put("recentDialogue",prior.read(owner)).put("researchReference",read.reference())
      val turn=turn(input)
      val browse=!read.declinesLookup
      val result=turn.first(packet.toString(),"",ReplyMeter(),owner=true,reference=read){wire->
        val mode=JSONObject(wire).getJSONObject("dialogue")
        assertEquals(browse,mode.optBoolean("webSearch"))
        assertFalse("old query" in wire)
        if(browse)response(plan().put("continues",true).put("replyTo",1))
        else """{"needsPlan":true,"requestedTools":true}"""
      }
      if(browse)assertTrue(GoalPlan.decode(checkNotNull(result)).continues)
      else assertTrue(result==null && turn.requestedTools)
      input.getJSONObject("provider").put("id","other")
      assertFalse(DialogueTurn.ownsConversation(input,prior,read))
    }
  }

  @Test fun oneBoundSiteSurvivesARealSnapshotButStillRequiresPublicScope(){
    val current="只查 docs.beacon.org 上的 Orbit 版本记录"
    val input=input(current).put("snapshot","sdk")
    val proposal=plan(step().put("query","Orbit version").put("site","docs.beacon.org").put("requireBody",false))
    val result=turn(input).first(packet(current).toString(),"",ReplyMeter(),owner=true){wire->
      val request=JSONObject(wire)
      assertEquals("sdk",request.getString("snapshot"))
      assertFalse(request.has("imported"))
      assertTrue(request.getJSONObject("dialogue").getBoolean("webSearch"))
      response(proposal)
    }
    val step=GoalPlan.decode(checkNotNull(result)).steps.single()
    assertFalse(step.requireBody)
    assertEquals("docs.beacon.org",step.requiredSite)
    assertFalse(PublicSearch.planned(step,"不要联网").siteAllowed())
    assertFalse(PublicSearch.planned(step.copy(requiredSite="other.dev"),current).siteAllowed())
  }

  @Test fun disabledToolsAndOtherOwnersKeepTheArgumentFreeHandoff(){
    for(key in listOf("selector","chat_only","text_only","speech","wakeContext","explicitSkill","requestedSteps","previous")){
      val input=input().put("snapshot","sdk")
      val task=packet()
      if(key in listOf("chat_only","text_only"))input.put(key,true) else task.put(key,true)
      val turn=turn(input)
      assertNull(turn.first(task.toString(),"",ReplyMeter(),owner=key!="selector"){wire->
        val mode=JSONObject(wire).getJSONObject("dialogue")
        assertFalse(key,mode.has("webSearch"))
        assertTrue("request_current_task" in mode.getString("system"))
        """{"needsPlan":true,"requestedTools":true}"""
      })
      assertTrue(turn.requestedTools)
      assertFalse(turn.proposedTextSearch)
    }
    assertThrows(PlanFailure::class.java){
      turn(input().put("snapshot","sdk")).first(packet().toString(),"",ReplyMeter()){response()}
    }
  }

  @Test fun anOrdinaryProposalAndTextCannotCallTheNewTool(){
    val input=input().put("snapshot","sdk")
    val proposal=plan().toString()
    val turn=turn(input)
    assertNull(turn.first(packet().toString(),"",ReplyMeter(),owner=true){
      JSONObject().put("proposal",proposal).toString()
    })
    assertFalse(turn.proposedTextSearch)
    val text=turn(input)
    assertEquals("""{"tool":"chat"}""",text.first(packet().toString(),"",ReplyMeter(),owner=true){
      JSONObject().put("text",proposal).put("snapshot","saved").put("calls",JSONArray()).toString()
    })
    assertEquals(proposal,text.reply?.getString("text"))
    assertFalse(text.proposedTextSearch)
  }

  @Test fun noBatchOrExtraArgumentOrConflictingReceiptCanEscape(){
    val input=input().put("snapshot","sdk")
    val batch=plan().apply{getJSONArray("steps").put(JSONObject().put("tool","phone"))}
    for(invalid in listOf(batch,plan(step().put("tool","search")),plan(step().put("source_id",1)),
        plan(step().put("requireBody","true")),plan().put("replyTo",2),plan().put("continues",true),
        plan().put("deliverable","image"),plan().put("recall",JSONArray().put(1)))){
      val turn=turn(input)
      assertNull(turn.first(packet().toString(),"",ReplyMeter(),owner=true){response(invalid)})
      assertFalse(turn.proposedTextSearch || turn.requestedTools)
    }
    for(key in listOf("error","needsPlan","proposal","action","calls","text")){
      val turn=turn(input)
      assertThrows(PlanFailure::class.java){
        turn.first(packet().toString(),"",ReplyMeter(),owner=true){JSONObject(response()).put(key,true).toString()}
      }
      assertFalse(turn.withoutTools || turn.proposedTextSearch || turn.requestedTools)
    }
  }
}
