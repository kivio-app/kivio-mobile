package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebResearchSessionTest{
  private val profile=JSONObject("""{"id":"a","model":"test"}""")
  private val packet=JSONObject("""{"goal":"find item","sources":[],"output":"JSON only"}""")
  private fun invoke(s:WebResearchSession,p:JSONObject=profile,input:JSONObject=packet,
                     fallback:()->String={error("unexpected fallback")})=
    s.decide(p,input,{},{},fallback)

  private val nameQuestion="你知道夜航博物馆吗？"
  private val nameQuery=PublicSearch.planned(
    GoalStep("search","网页","夜航博物馆","核对夜航博物馆名称"),nameQuestion)

  @Test fun aSingleWebObjectiveKeepsOneSessionAcrossSearchOptions(){
    val ordinary=PublicSearch.planned(GoalStep("search","网页","Mira museum","Find the gallery"),
      "Which gallery is open on Tuesday?")
    val posts=PublicSearch.planned(GoalStep("search","网页","Atlas feedback",
      "在指定平台核对使用者的实际体验",requiredSite="x.com"),"帮我看看 Atlas 在 x 上的评价怎么样")
    val background=PublicSearch.planned(GoalStep("search","网页","Aurora design philosophy",
      "聊聊 Aurora 的设计理念",backgroundSearch=true),"聊聊 Aurora 的设计理念")
    assertFalse(ordinary.nameLookup || ordinary.postSite || ordinary.backgroundSearch)
    assertTrue(nameQuery.nameLookup && posts.postSite && posts.siteAllowed() && background.backgroundSearch)
    for(q in listOf(ordinary,nameQuery,posts,background)){
      assertTrue(q.text,ModelResearch.Budget(listOf(q)).singleWeb)
    }
    assertFalse(ModelResearch.Budget(listOf(ordinary,nameQuery)).singleWeb)
    assertFalse(ModelResearch.Budget(listOf(ordinary.copy(source="地图"))).singleWeb)
  }

  @Test fun aNameLookupReturnsTheObservationToItsConversationWithoutStartingAnIdentityTask(){
    assertTrue(nameQuery.nameLookup && nameQuery.canSwitchIndex)
    val history=JSONArray().put(JSONObject().put("prompt","上次联展有条蓝色长廊")
      .put("text","也许是南馆。").put("calls",JSONArray()))
    val recent=checkNotNull(RecentDialogue.capture(history,"a",reply=nameQuestion))
    val owner=TurnConversation(profile,recent,nameQuestion)
    val budget=ModelResearch.Budget(listOf(nameQuery),nameQuestion,answerReview=true).apply{conversation=owner}
    val words="按你之前提到的蓝色长廊，我猜是北馆，目前没有原文能确认。"
    val wire=mutableListOf<JSONObject>()
    val session=WebResearchSession({7L},{_,raw->
      wire.add(JSONObject(raw))
      JSONObject().put("content",words+"\n[[PARTIAL]]").toString()
    },{},ToolPause())
    val call=JSONObject().put("id","same-turn").put("arguments",JSONObject()
      .put("query",nameQuery.text).put("objective",nameQuery.objective).put("requireBody",nameQuery.requireBody))
    session.bind(owner,call)
    val engine=object:TaskResearch.Engine{
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected repeat search")
      override fun cancel(){}
      override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input)))
    }
    val hits=listOf(PublicHit("Exhibition","https://mira.dev/art","Gallery preview"),
      PublicHit("Gallery","https://mira.dev/guide","Visitor guide"))
    val page=try{
      ModelResearch(nameQuery,engine,budget,{true}){_,_->}.run(PublicPage("网页",nameQuery.text,hits))
    }finally{session.close()}
    val request=wire.single()
    val observation=JSONObject(request.getString("input"))
    assertTrue(observation.getBoolean("canDiscuss"))
    assertFalse(observation.has("identify") || observation.has("pronunciationHint"))
    assertEquals(2,observation.getJSONArray("sources").length())
    assertEquals("same-turn",request.getJSONObject("webCall").getString("id"))
    val roles=request.getJSONArray("conversation")
    assertEquals(2,roles.length())
    assertEquals(history.getJSONObject(0).getString("prompt"),roles.getJSONObject(0).getString("prompt"))
    assertEquals(nameQuestion,roles.getJSONObject(1).getString("prompt"))
    assertFalse(page.verified || page.answerSupported || page.selectedByModel)
    assertEquals(words,owner.takeDiscussion(nameQuestion,listOf(page)))
  }

  @Test fun firstSearchContinuesTheAssistantCallAndKeepsTheQuestionInItsOriginalRole(){
    val wire=mutableListOf<JSONObject>()
    val call=JSONObject("""{"id":"provider-7","arguments":{"query":"Route A","objective":"route","requireBody":true}}""")
    val session=WebResearchSession({1L},{_,raw->
      wire.add(JSONObject(raw))
      """{"content":"ok"}"""
    },{},ToolPause())
    val question="Which route was that?"
    session.bind(TurnConversation(profile,null,question),call)
    call.put("id","mutated")
    val input=JSONObject(packet.toString()).put("userQuestion",question)
    repeat(2){invoke(session,input=input)}
    assertEquals("provider-7",wire.first().getJSONObject("webCall").getString("id"))
    assertFalse(wire.last().has("webCall"))
    for(request in wire){
      val rows=request.getJSONArray("conversation")
      assertEquals(1,rows.length())
      assertEquals(question,rows.getJSONObject(0).getString("prompt"))
      assertEquals("",rows.getJSONObject(0).getString("text"))
      assertFalse(request.getString("input").contains(question))
      assertFalse(request.getString("input").contains("provider-7"))
    }
    val compatible=session.attach(JSONObject().put("input",input.toString()),profile)
    assertFalse(compatible.has("webCall"))
    assertEquals(question,JSONObject(compatible.getString("input")).getString("userQuestion"))
    session.close()
  }

  @Test fun nativeAndStatelessReadersReceiveTheSameDialogueOutsideThePublicPacket(){
    val rows=JSONArray()
    repeat(11){i->rows.put(JSONObject().put("prompt","讨论第 $i 个展馆")
      .put("text","答复 $i，"+"展览策划。".repeat(170)).put("calls",JSONArray()))}
    val update="查最后确定的场地的开放时间"
    val recent=checkNotNull(RecentDialogue.capture(rows,"a",reply=update))
    val wire=mutableListOf<JSONObject>()
    val session=WebResearchSession({2L},{_,raw->
      wire.add(JSONObject(raw))
      """{"content":"ok"}"""
    },{},ToolPause())
    session.bind(TurnConversation(profile,recent,update))
    val original=packet.toString()
    invoke(session)
    invoke(session)
    val compat=session.attach(JSONObject().put("input",original),profile)
    assertEquals(2,wire.size)
    for(request in wire+compat){
      val transcript=request.getJSONArray("conversation")
      assertEquals(12,transcript.length())
      for(i in 0..10){
        val pair=transcript.getJSONObject(i)
        assertEquals(2,pair.length())
        assertEquals(rows.getJSONObject(i).getString("prompt"),pair.getString("prompt"))
        assertEquals(rows.getJSONObject(i).getString("text"),pair.getString("text"))
      }
      assertEquals(update,transcript.getJSONObject(11).getString("prompt"))
      assertFalse(request.getString("input").contains("展馆"))
    }
    assertEquals(original,packet.toString())
    assertEquals(11,recent.conversation("a").length())
    assertTrue(session.shrink())
    assertFalse(session.shrink())
    val smaller=session.attach(JSONObject().put("input",original),profile).getJSONArray("conversation")
    assertTrue(smaller.toString().length<compat.getJSONArray("conversation").toString().length)
    assertEquals(update,smaller.getJSONObject(smaller.length()-1).getString("prompt"))
    assertEquals(rows.getJSONObject(10).getString("text"),smaller.getJSONObject(smaller.length()-2).getString("text"))
    session.close()
  }

  @Test fun ownerChangesCannotPassHistoryToAnotherReader(){
    val session=WebResearchSession(unsupported=ToolPause())
    val input=JSONObject().put("input",packet.toString())
    assertFalse(session.attach(input,profile).has("conversation"))
    session.bind(TurnConversation(profile,null,"当前问题"))
    for(field in listOf("id","endpoint","key","model")){
      val other=JSONObject(profile.toString()).put(field,"changed")
      assertTrue(runCatching{session.attach(input,other)}.exceptionOrNull() is CancellationException)
      assertFalse(input.has("conversation"))
    }
    val repeated=JSONObject().put("input",JSONObject().put("userQuestion","当前问题").toString())
    assertFalse(session.attach(repeated,profile).has("conversation"))
  }

  @Test fun toolsAndResultsShareOneHandleAndDoNotChangeTheCompatibilityPacket(){
    val wire=mutableListOf<JSONObject>()
    val ended=mutableListOf<Long>()
    var allocated=0
    val s=WebResearchSession({++allocated;7L},{id,raw->
      assertEquals(7L,id)
      wire.add(JSONObject(raw))
      if(wire.size==1)JSONObject().put("nativeAction",true)
        .put("content","""{"tool":"read_source","source_id":2}""").toString()
      else """{"content":"reply [[S2]]\n[[ANSWERED]]"}"""
    },{ended.add(it)},ToolPause())
    assertEquals(2,JSONObject(invoke(s)).getInt("source_id"))
    val second=JSONObject(packet.toString()).put("canFinish",true)
    assertTrue(invoke(s,input=second).contains("[[ANSWERED]]"))
    assertEquals(1,allocated)
    assertTrue(wire.none{JSONObject(it.getString("input")).has("output")})
    assertTrue(wire.last().getString("system").contains("[[PARTIAL]]"))
    assertEquals("JSON only",packet.getString("output"))
    s.close()
    s.close()
    assertEquals(listOf(7L),ended)
    assertTrue(runCatching{invoke(s)}.exceptionOrNull() is CancellationException)
  }

  @Test fun malformedToolDoesNotExecuteItsPayloadOrRestartTheConversation(){
    var calls=0
    val s=WebResearchSession({3L},{id,_->
      assertEquals(3L,id)
      calls++
      if(calls==1)"""{"invalidAction":true,"content":"hidden arguments"}"""
      else """{"content":"ok"}"""
    },{},ToolPause())
    assertEquals("""{"tool":"invalid"}""",invoke(s))
    assertEquals("ok",invoke(s))
    assertEquals(2,calls)
    s.close()
  }

  @Test fun explicitCapabilityFailureDowngradesOnlyThisProfileAndReusesObservation(){
    val pause=ToolPause()
    val stopped=mutableListOf<Long>()
    var requests=0
    var legacy=0
    fun owner()=WebResearchSession({1L},{_,_->
      requests++
      """{"error":"tools_unsupported","errorKind":"tools_unsupported"}"""
    },{stopped.add(it)},pause)
    val s=owner()
    repeat(2){assertEquals("same",invoke(s){legacy++;"same"})}
    assertEquals("same",invoke(owner()){legacy++;"same"})
    s.close()
    assertEquals(1,requests)
    assertEquals(3,legacy)
    assertEquals(listOf(1L),stopped)
    assertFalse(pause.active("b"))
  }

  @Test fun cancellationOrChangedOwnerCannotDeliverOrInvokeFallback(){
    lateinit var session:WebResearchSession
    var sends=0
    session=WebResearchSession({5L},{_,_->
      sends++
      if(sends==2)session.close()
      """{"content":"ok"}"""
    },{},ToolPause())
    assertEquals("ok",invoke(session))
    assertTrue(runCatching{invoke(session,JSONObject("""{"id":"b"}"""))}.exceptionOrNull() is CancellationException)
    assertTrue(runCatching{invoke(session)}.exceptionOrNull() is CancellationException)
    assertEquals(2,sends)
  }

  @Test fun transportAndParsingFailuresAreTypedAndNeverBecomeAnImplicitSecondCall(){
    for(kind in listOf("service","network","context","timeout","idle_timeout","protocol","truncated","auth","request")){
      var sends=0
      val session=WebResearchSession({1L},{_,_->
        sends++
        JSONObject().put("error",kind).put("errorKind",kind).toString()
      },{},ToolPause())
      val exception=runCatching{invoke(session)}.exceptionOrNull()
      assertEquals(kind,(exception as PlanFailure).kind)
      assertEquals(1,sends)
      session.close()
    }
  }

  private fun observation(searched:Boolean=false,read:Boolean=false):JSONObject{
    val first="Cedar museum visitors"
    val next="Cedar museum opening hours"
    val attempts=org.json.JSONArray().put(JSONObject().put("tool","search").put("query",first))
    if(searched)attempts.put(JSONObject().put("tool","search").put("query",next))
    if(read)attempts.put(JSONObject("""{"tool":"read","results":[{"id":2,"outcome":"PASSAGE"}]}"""))
    val row=JSONObject().put("id",2).put("title","Visitor guide").put("canRead",!read)
    if(read)row.put("body","The museum opens on Monday.") else row.put("snippet","Hours and admission")
    return WebTools.present(JSONObject().put("goal","Check Cedar museum opening hours")
      .put("originalQuery",first).put("query",if(searched)next else first)
      .put("remaining",6-attempts.length()).put("canQuery",true).put("requireBody",true)
      .put("sources",org.json.JSONArray().put(row)).put("attempts",attempts))
  }

  @Test fun rejectedQueryCanBeReformulatedWithoutEchoingItsContent(){
    val call=JSONObject().put("tool","search_web").put("query","Cedar location")
    val batch=WebCallBatch(org.json.JSONArray().put(call),observation()){null}
    val receipt=batch.receipts.getJSONObject(0)
    assertEquals("PRIVATE",receipt.getString("issue"))
    assertEquals("CATEGORY",receipt.getString("detail"))
    assertTrue(receipt.getString("reason").contains("位置"))
    assertFalse("Cedar" in receipt.toString())
    assertFalse("location" in receipt.toString())
    assertNull(batch.next(observation()))
  }

  @Test fun aRejectedCategoryIsActionableWithoutIdentifyingTheSubject(){
    val calls=JSONArray()
    for(query in listOf("Orion email","Fjord phone","Orion phone 5551234567")){
      calls.put(JSONObject().put("tool",WebTools.SEARCH).put("query",query))
    }
    val receipts=WebCallBatch(calls,observation()){null}.receipts
    assertTrue(receipts.getJSONObject(0).getString("reason").contains("邮件"))
    assertTrue(receipts.getJSONObject(1).getString("reason").contains("电话"))
    assertEquals("SENSITIVE",receipts.getJSONObject(2).getString("detail"))
    assertFalse(receipts.getJSONObject(2).getString("reason").contains("电话"))
    for(secret in listOf("Fjord","Orion","email","phone","5551234567"))
      assertFalse(secret in receipts.toString())
    val intent=PublicSearch.planned(GoalStep("search","网页","play history"),"Find the play “Phone Booth”").intent
    val query=JSONObject().put("tool",WebTools.SEARCH).put("query","Phone Booth location")
    val feedback=WebCallBatch(JSONArray().put(query),observation()){intent}
      .receipts.getJSONObject(0).getString("reason")
    assertTrue("位置" in feedback)
    assertFalse("电话" in feedback || "Booth" in feedback)
  }

  @Test fun hostRejectionsKeepTheirTypeWhenTheConversationDecidesAgain(){
    val wire=mutableListOf<JSONObject>()
    val s=batch(wire,JSONObject().put("tool","search_web").put("query","Cedar location"))
    try{
      val result=JSONObject(invoke(s,input=observation()))
      assertFalse("Cedar" in result.toString())
      var issue:WebTools.Rejection?=null
      assertNull(WebTools.decode(result,observation()){issue=it})
      assertEquals(WebTools.Rejection.PRIVATE,issue)
      assertEquals("done",invoke(s,input=observation()))
      assertEquals(listOf("rejected"),statuses(wire,1))
    }finally{s.close()}
  }

  private fun batch(wire:MutableList<JSONObject>,vararg calls:Any)=WebResearchSession({41L},{id,raw->
    assertEquals(41L,id)
    wire.add(JSONObject(raw))
    when(wire.size){
      1->JSONObject().put("nativeAction",true).put("nativeCalls",org.json.JSONArray(calls.toList()))
        .put("content","actions").toString()
      2->"""{"content":"done"}"""
      else->error("extra model step")
    }
  },{},ToolPause())

  private fun statuses(wire:List<JSONObject>,count:Int):List<String>{
    assertEquals(2,wire.size)
    val receipts=wire.last().getJSONArray("receipts")
    assertEquals(count,receipts.length())
    return (0 until count).map{receipts.getJSONObject(it).get("status").toString()}
  }

  @Test fun theLastReadFailureStillReturnsTheWholeBatchToTheOriginalConversation(){
    val question="核对展览入口和参观日期"
    val q=PublicSearch.planned(GoalStep("search","网页","Cedar exhibition",question,requireBody=true),question)
    val hits=listOf("Archive","Museum").map{PublicHit(it,"https://$it.dev/guide","Cedar exhibition $it")}
    for(available in 1..2){
      val history=JSONArray().put(JSONObject().put("prompt","我准备周末看展").put("text","可以考虑 Cedar 展览。"))
      val owner=TurnConversation(profile,checkNotNull(RecentDialogue.capture(history,"a",reply=question)),question)
      val budget=ModelResearch.Budget(listOf(q),question,answerReview=true).apply{conversation=owner}
      val credit=budget.Objective(q)
      while(credit.remaining()>available)check(credit.claim())
      val wire=mutableListOf<JSONObject>()
      val reads=mutableListOf<String>()
      val issue=PublicLookup.Failure.DOCUMENT_DNS_BLOCKED
      val answer="我能辨认出你指的展览，开放日期还不能确定。"
      val session=WebResearchSession({41L},{_,raw->
        val request=JSONObject(raw)
        wire+=request
        when(wire.size){
          1->{
            val rows=JSONObject(request.getString("input")).getJSONArray("sources")
            val calls=(0..1).map{i->JSONObject().put("tool",WebTools.READ).put("mode","original")
              .put("source_id",rows.getJSONObject(i).getInt("id"))}
            JSONObject().put("nativeCalls",JSONArray(calls)).toString()
          }
          2->JSONObject().put("content",answer+"\n[[PARTIAL]]").toString()
          else->error("unexpected additional turn")
        }
      },{},ToolPause())
      session.bind(owner)
      val engine=object:TaskResearch.Engine{
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("no new search")
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
          val hit=hits.single()
          reads+=hit.url
          return if(reads.size==1)PublicPage(q.source,q.text,hits,issue.description,readIssues=mapOf(hit.url to issue))
            else PublicPage(q.source,q.text,listOf(hit.copy(body="The east gate is open.")))
        }
        override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input)))
        override fun cancel(){}
      }
      val page=try{
        ModelResearch(q,engine,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,hits))
      }finally{session.close()}
      assertEquals(available,reads.distinct().size)
      assertEquals(0,credit.remaining())
      assertEquals(listOf("rejected",if(available==1)"rejected" else "returned"),statuses(wire,2))
      val receipts=wire.last().getJSONArray("receipts")
      assertEquals(issue.name,receipts.getJSONObject(0).getString("issue"))
      assertFalse(WebTools.hasAction(JSONObject(wire.last().getString("input"))))
      assertEquals(answer,owner.takeDiscussion(question,listOf(page)))
    }
  }

  @Test fun oneDecisionCanMissTwiceAndStillReadAnotherPassage(){
    val receipt=readLocators(listOf("West entrance","South entrance","East entrance"))
    assertEquals(listOf("rejected","rejected","returned"),statuses(receipt,3))
    assertTrue("opens at noon" in receipt.last().getString("input"))
  }

  @Test fun allMissesReturnToTheSameModelAndRepeatedDecisionsStop(){
    val missing=listOf("South entrance","West entrance")
    for(terms in listOf(missing,missing.reversed())){
      val receipt=readLocators(terms)
      assertEquals(listOf("rejected","rejected"),statuses(receipt,2))
      assertFalse("opens at noon" in receipt.last().getString("input"))
    }
    val repeated=readLocators(missing,second=missing)
    assertEquals(listOf("rejected","rejected"),statuses(repeated,2))
    val mixed=readLocators(missing,second=missing+"East entrance")
    assertEquals(3,mixed.size)
    assertTrue("opens at noon" in mixed.last().getString("input"))
    assertEquals(listOf("rejected","rejected","returned"),statuses(mixed.takeLast(2),3))
  }

  @Test fun aNewLocatorWithTheSameFailureStillDeliversItsReceipt(){
    val missed=listOf("South entrance","West entrance")
    assertEquals(2,readLocators(missed,missed.reversed()).size)
    val changed=readLocators(missed,listOf("North entrance"))
    assertEquals(3,changed.size)
    assertEquals(listOf("rejected"),statuses(changed.takeLast(2),1))
  }

  private fun readLocators(terms:List<String>,second:List<String>?=null):List<JSONObject>{
    val question="核对参观指南里的三个入口"
    val q=PublicSearch.planned(GoalStep("search","网页","Cedar exhibition",question,requireBody=true),question)
    val history=JSONArray().put(JSONObject().put("prompt","我周末想去看展").put("text","可以去 Cedar。"))
    val owner=TurnConversation(profile,checkNotNull(RecentDialogue.capture(history,"a",reply=question)),question)
    val hit=PublicHit("Visitor guide","https://museum.dev/visit","Cedar exhibition",
      body="Cedar exhibition. Main gate opens at ten.",remainingText="The east entrance opens at noon.")
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true).apply{conversation=owner}
    val wire=mutableListOf<JSONObject>()
    val session=WebResearchSession({73L},{_,raw->
      val request=JSONObject(raw)
      wire+=request
      when{
        wire.size==1 || second!=null && wire.size==2->{
          val row=JSONObject(request.getString("input")).getJSONArray("sources").getJSONObject(0)
          assertTrue(row.optBoolean("canReadMore"))
          val calls=(if(wire.size==1)terms else checkNotNull(second)).map{
            JSONObject().put("tool",WebTools.READ).put("source_id",row.getInt("id")).put("find",it)
          }
          JSONObject().put("nativeCalls",JSONArray(calls)).toString()
        }
        wire.size==2 || wire.size==3 && second?.toSet()!=terms.toSet()->
          JSONObject().put("content","仅主入口信息已知。\n[[PARTIAL]]").toString()
        else->error("unexpected decision")
      }
    },{},ToolPause())
    session.bind(owner)
    val engine=object:TaskResearch.Engine{
      override val webRound get()=session.round
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("no index")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage?=error("already read")
      override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input)))
      override fun cancel(){}
    }
    try{
      ModelResearch(q,engine,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,listOf(hit)))
      return wire
    }finally{session.close()}
  }

  @Test fun independentNativeLookupsUseOneCollectorAndSeparateReceipts(){
    val question="核对海岛开放时段和船票"
    val q=PublicSearch.planned(GoalStep("search","网页","Island guide",question,requireBody=true),question)
    val terms=listOf("Island schedule","Island passes","Island fares")
    fun search(words:String)=JSONObject().put("tool",WebTools.SEARCH).put("query",words)
    val wire=mutableListOf<JSONObject>()
    val calls=listOf(search(terms[0]),search("a@example.com"),search(terms[1]),search(terms[0]),search(terms[2]))
    val history=JSONArray().put(JSONObject().put("prompt","我周末要出游").put("text","可以去海岛。"))
    val owner=TurnConversation(profile,checkNotNull(RecentDialogue.capture(history,"a",reply=question)),question)
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true).apply{conversation=owner}
    val session=WebResearchSession({51L},{_,raw->
      wire+=JSONObject(raw)
      when(wire.size){
        1->JSONObject().put("nativeCalls",JSONArray(calls)).toString()
        2->JSONObject().put("content","票价还不确定。\n[[PARTIAL]]").toString()
        else->error("extra request")
      }
    },{},ToolPause())
    session.bind(owner)
    val groups=mutableListOf<List<String>>()
    val route=SearchRoute.global()
    val engine=object:TaskResearch.Engine{
      override fun joinSearches(accept:(JSONObject)->Boolean)=session.joinSearches(profile,accept)
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        groups+=queries.map{it.text}
        return queries.map{
          val index=terms.indexOf(it.text)
          if(index==1)PublicPage(q.source,it.text,unavailable=PublicLookup.Failure.TIMEOUT.description)
          else{
            val hits=listOf(PublicHit("Pier $index","https://island.dev/$index","Boat $index"))
            route.remember(hits)
            PublicPage(q.source,it.text,hits)
          }
        }.reversed()
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage?=error("unsolicited read")
      override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input)))
      override fun cancel(){}
    }
    try{
      ModelResearch(q,engine,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,emptyList()))
    }finally{session.close()}
    assertEquals(listOf(terms),groups)
    assertEquals(AgentContext.MAX_REPLANS-terms.size,budget.remaining())
    assertEquals(listOf("returned","rejected","rejected","returned","returned"),statuses(wire,5))
    val results=wire.last().getJSONArray("receipts")
    assertEquals("TIMEOUT",results.getJSONObject(2).getString("issue"))
    assertEquals(results.getJSONObject(0).toString(),results.getJSONObject(3).toString())
    assertTrue("Pier 0" in results.getJSONObject(0).toString() && "Pier 2" !in results.getJSONObject(0).toString())
    assertTrue("Pier 2" in results.getJSONObject(4).toString() && "Pier 0" !in results.getJSONObject(4).toString())
    assertFalse("a@example.com" in wire.toString())
  }

  @Test fun aNewLeadInAnyPositionKeepsTheNextQueryAvailable(){
    for(position in 0..2)discoveryRounds(position)
  }

  @Test fun onlySeparateUnproductiveDecisionsCanCloseDiscovery(){
    discoveryRounds(null)
  }

  private fun discoveryRounds(position:Int?){
    val question="不是旧馆，帮我核对巡展去哪里了"
    val history=JSONArray().put(JSONObject().put("prompt","巡展在哪？").put("text","可能在旧馆。"))
    val owner=TurnConversation(profile,checkNotNull(RecentDialogue.capture(history,"a",reply=question)),question)
    val q=PublicLookup.Query("网页","Touring exhibit",objective=question,requireBody=true)
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true).apply{conversation=owner}
    val old=PublicHit("Old hall","https://museum.dev/archive","The previous venue.")
    val clue=PublicHit("Update","https://museum.dev/news","The exhibit moved to Grove Park.")
    val first=listOf("Exhibit dates","Exhibit venues","Exhibit news")
    val follow=listOf("Exhibit guide","Exhibit highlights")
    val pivot="Grove Park exhibition"
    val groups=mutableListOf<List<String>>()
    fun calls(terms:List<String>)=JSONObject().put("nativeCalls",JSONArray(terms.map{
      JSONObject().put("tool",WebTools.SEARCH).put("query",it)
    })).toString()
    var turn=0
    val session=WebResearchSession({61L},{_,raw->
      val wire=JSONObject(raw)
      val input=JSONObject(wire.getString("input"))
      assertEquals(AgentContext.MAX_REPLANS-groups.sumOf{it.size},input.getInt("remaining"))
      if(turn>0)assertEquals(groups.last().size,wire.getJSONArray("receipts").length())
      when(++turn){
        1->calls(first)
        2->{
          assertTrue("One batch cannot exhaust discovery, new lead at $position",input.getBoolean("canQuery"))
          assertEquals(position!=null,"Grove Park" in input.toString())
          calls(follow)
        }
        3->{
          assertEquals(position!=null,input.getBoolean("canQuery"))
          if(position!=null)calls(listOf(pivot)) else """{"content":"{}"}"""
        }
        4->"""{"content":"{}"}"""
        else->error("unexpected decision")
      }
    },{},ToolPause())
    session.bind(owner)
    val engine=object:TaskResearch.Engine{
      override val webRound get()=session.round
      override fun joinSearches(accept:(JSONObject)->Boolean)=session.joinSearches(profile,accept)
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        groups+=queries.map{it.text}
        return queries.map{
          val hit=if(position!=null && first[position]==it.text)clue else old
          PublicPage(it.source,it.text,listOf(hit))
        }.reversed()
      }
      override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input)))
      override fun cancel(){}
    }
    try{
      ModelResearch(q,engine,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,listOf(old)))
    }finally{session.close()}
    assertEquals(if(position==null)3 else 4,turn)
    assertEquals(listOf(first,follow)+if(position==null)emptyList() else listOf(listOf(pivot)),groups)
  }

  @Test fun anOptionalPageReadCannotTurnASuccessfulSearchIntoARejectedTool(){
    val wire=mutableListOf<JSONObject>()
    val search=JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}""")
    val s=batch(wire,search)
    try{
      assertEquals(WebTools.SEARCH,JSONObject(invoke(s,input=observation())).getString("tool"))
      val found=WebTools.present(JSONObject("""{"remaining":2,"canQuery":true,"requireBody":true,
        "attempts":[{"tool":"search","query":"Cedar museum visitors"},
          {"tool":"search","query":"Cedar museum opening hours","sources":[3]},
          {"tool":"read","issue":"DOCUMENT_TIMEOUT","results":[{"id":3,"outcome":"DOCUMENT_TIMEOUT"}]}],
        "sources":[{"id":3,"title":"Exhibition calendar","snippet":"Summer opening hours","canRead":false}]}"""))
      assertEquals("done",invoke(s,input=found))
      assertEquals(listOf("returned"),statuses(wire,1))
      val packet=JSONObject(wire.last().getString("input"))
      assertEquals(0,packet.getJSONArray("sources").length())
      assertTrue("DOCUMENT_TIMEOUT" in packet.toString())
      assertTrue("Summer opening hours" in packet.toString())
      assertNull(WebTools.decode(JSONObject("""{"tool":"read_source","source_id":3}"""),packet))
    }finally{s.close()}
  }

  @Test fun independentQueriesRetainTheirOwnResultsWhenTheLiveObservationChanges(){
    val wire=mutableListOf<JSONObject>()
    fun search(query:String)=JSONObject().put("tool","search_web").put("query",query)
    val s=batch(wire,search("River park passes"),search("River park timetables"))
    try{
      invoke(s,input=observation())
      fun packet(end:Int):JSONObject{
        val attempts=org.json.JSONArray().put(JSONObject().put("tool","search").put("query","River park"))
        val rows=org.json.JSONArray()
        for(i in 1..end){
          attempts.put(JSONObject().put("tool","search").put("query","River park "+i)
            .put("sources",org.json.JSONArray().put(i)))
          if(i==end)rows.put(JSONObject().put("id",i).put("title","Guide"+i).put("snippet","Route"+i).put("canRead",true))
        }
        return WebTools.present(JSONObject().put("sources",rows).put("attempts",attempts).put("remaining",3).put("canQuery",true))
      }
      assertEquals(WebTools.SEARCH,JSONObject(invoke(s,input=packet(1))).getString("tool"))
      assertEquals("done",invoke(s,input=packet(2)))
      assertEquals(listOf("returned","returned"),statuses(wire,2))
      val receipts=wire.last().getJSONArray("receipts")
      for(i in 0..1){
        val receipt=receipts.getJSONObject(i).toString()
        assertTrue(receipt,"Route"+(i+1) in receipt)
        assertFalse("Route"+(2-i) in receipt || "canRead" in receipt || "source_id" in receipt)
        assertTrue(receipt.toByteArray().size<=1024)
      }
    }finally{s.close()}
  }

  @Test fun searchResultsCannotCarryAHandleOrExceedTheSdkReceiptSize(){
    val search=JSONObject("""{"tool":"search_web","query":"Weekend timetables"}""")
    val batch=WebCallBatch(org.json.JSONArray().put(search),observation()){null}
    assertNotNull(batch.next(observation()))
    val ids=org.json.JSONArray()
    val matches=org.json.JSONArray()
    for(i in 1..8){
      ids.put(i)
      matches.put(JSONObject().put("id",i).put("title","夏季时刻表".repeat(20)).put("snippet","景区班车".repeat(60))
        .put("canRead",true).put("path","/not-a-capability"))
    }
    val result=observation().put("sources",matches)
    result.getJSONArray("attempts").put(JSONObject().put("searched","Weekend timetables").put("matches",ids))
    assertNull(batch.next(result))
    val receipt=batch.receipts.getJSONObject(0).toString()
    assertTrue(receipt.toByteArray().size<=1024)
    assertTrue("景区班车" in receipt)
    assertFalse("canRead" in receipt || "path" in receipt || "not-a-capability" in receipt)
  }

  @Test fun eachSlotGetsOneTerminalMeasurementEvenOnCloseAndReuse(){
    val read=JSONObject("""{"tool":"read_source","source_id":2}""")
    val unknown=JSONObject("""{"tool":"read_source","source_id":91}""")
    for(cancel in listOf(true,false)){
      val rows=mutableListOf<String>()
      val sample=RunSample(emit={rows.add(it)})
      val wire=mutableListOf<JSONObject>()
      val session=batch(wire,read,read,unknown)
      AgentTiming.measured(sample){
        try{
          val first=JSONObject(invoke(session,input=observation()))
          assertEquals(WebTools.READ,first.getString("tool"))
          if(!cancel)assertEquals("done",invoke(session,input=observation(read=true)))
        }finally{session.close();session.close()}
      }
      assertEquals(3,rows.count{"state=START" in it})
      assertEquals(1,rows.count{"state=ISSUED" in it})
      assertEquals(1,rows.count{"state=REJECTED" in it && "reason=" in it})
      assertEquals(1,rows.count{"state=REUSED" in it})
      val terminal=if(cancel)"UNCONFIRMED" else "RETURNED"
      assertEquals(1,rows.count{"state=$terminal" in it})
      assertEquals(7,rows.size)
      assertTrue(rows.none{"Cedar" in it || "source_id" in it})
      assertEquals(if(cancel)1 else 2,wire.size)
      assertTrue(wire.none{it.has("timing")})
    }
  }

  @Test fun aLargeNewIndexCannotDisplaceAPreviouslyChosenRead(){
    queuedRead(2)
  }

  @Test fun aQueuedReadAfterTheLastCreditReportsBudgetWithoutOpeningThePage(){
    queuedRead(1)
  }

  private fun queuedRead(credits:Int){
    val q=PublicLookup.Query("网页","Pier guide",objective="Check the ferry route")
    val chosen=PublicHit("Notice","https://records.dev/notice","公告".repeat(440))
    val wire=mutableListOf<JSONObject>()
    val session=batch(wire,JSONObject("""{"tool":"search_web","query":"Island crossings"}"""),
      JSONObject("""{"tool":"read_source","source_id":1}"""))
    val budget=ModelResearch.Budget(listOf(q))
    val credit=budget.Objective(q)
    while(credit.remaining()>credits)check(credit.claim())
    val reads=mutableListOf<String>()
    val engine=object:TaskResearch.Engine{
      override val webRound get()=session.round
      override fun search(queries:List<PublicLookup.Query>)=queries.map{query->
        PublicPage(q.source,query.text,(1..12).map{
          PublicHit("Route $it","https://port.dev/$it","渡船时刻".repeat(220))
        })
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        reads+=hits.single().url
        return PublicPage(query.source,query.text,listOf(chosen.copy(body="Only the east pier is open.")))
      }
      override fun review(input:String)=invoke(session,input=WebTools.present(JSONObject(input))).let{
        if(it=="done")"{}" else it
      }
      override fun cancel(){}
    }
    try{
      ModelResearch(q,engine,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,listOf(chosen)))
    }finally{session.close()}
    assertEquals(if(credits==2)listOf(chosen.url) else emptyList<String>(),reads)
    assertEquals(0,budget.remaining())
    assertEquals(listOf("returned",if(credits==2)"returned" else "rejected"),statuses(wire,2))
    assertTrue(wire.all{it.getString("input").toByteArray().size<=24_000})
    if(credits==1)assertEquals("BUDGET",wire.last().getJSONArray("receipts").getJSONObject(1).getString("issue"))
    else assertTrue("east pier" in wire.last().getString("input"))
  }

  @Test fun aQueuedReadUsesTheFreshSearchObservationBeforeTheNextModelStep(){
    val wire=mutableListOf<JSONObject>()
    val search=JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}""")
    val read=JSONObject("""{"tool":"read_source","source_id":2}""")
    val s=batch(wire,search,read)
    try{
      val initial=observation()
      val first=JSONObject(invoke(s,input=initial))
      assertEquals(WebTools.SEARCH,first.getString("tool"))
      assertEquals(search.getString("query"),WebTools.decode(first,initial)!!.getString("query"))
      assertEquals(1,wire.size)
      val found=observation(searched=true)
      val second=JSONObject(invoke(s,input=found))
      assertEquals(WebTools.READ,second.getString("tool"))
      assertEquals(2,WebTools.decode(second,found)!!.getJSONArray("read").getInt(0))
      assertEquals(1,wire.size)
      assertEquals("done",invoke(s,input=observation(searched=true,read=true)))
      statuses(wire,2)
      assertEquals(3,JSONObject(wire.last().getString("input")).getJSONArray("attempts").length())
    }finally{s.close()}
  }

  @Test fun malformedOrUnauthorizedSiblingsKeepTheirOwnReceiptAndCannotBlockARead(){
    val read=JSONObject("""{"tool":"read_source","source_id":2}""")
    val unknown=JSONObject("""{"tool":"read_source","source_id":91}""")
    assertNull(WebTools.decode(unknown,observation()))
    fun run(vararg calls:Any):List<String>{
      val wire=mutableListOf<JSONObject>()
      val s=batch(wire,*calls)
      try{
        val packet=observation()
        val action=JSONObject(invoke(s,input=packet))
        assertEquals(WebTools.READ,action.getString("tool"))
        assertEquals(2,WebTools.decode(action,packet)!!.getJSONArray("read").getInt(0))
        assertEquals(1,wire.size)
        assertEquals("done",invoke(s,input=observation(read=true)))
        return statuses(wire,calls.size)
      }finally{s.close()}
    }
    for(invalid in listOf(JSONObject.NULL,unknown)){
      val failedFirst=run(invalid,read)
      assertEquals(failedFirst.reversed(),run(read,invalid))
    }
  }

  @Test fun equivalentCallsShareOneActualReceiptButUnauthorizedSiblingsDoNot(){
    val wire=mutableListOf<JSONObject>()
    val search=JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}""")
    val again=JSONObject("""{"query":"  Cedar museum opening hours  ","tool":"search_web"}""")
    val wrong=JSONObject(again.toString()).put("site_source",88)
    val s=batch(wire,search,again,wrong)
    try{
      val action=JSONObject(invoke(s,input=observation()))
      assertEquals(WebTools.SEARCH,action.getString("tool"))
      assertEquals("done",invoke(s,input=observation(searched=true)))
      assertEquals(listOf("returned","returned","rejected"),statuses(wire,3))
      val receipts=wire.last().getJSONArray("receipts")
      assertEquals(receipts[0].toString(),receipts[1].toString())
      assertEquals("SOURCE",receipts.getJSONObject(2).getString("issue"))
    }finally{s.close()}
  }

  @Test fun aQueuedReadCannotTurnIntoARequestForAnotherPassage(){
    val wire=mutableListOf<JSONObject>()
    val search=JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}""")
    val read=JSONObject("""{"tool":"read_source","source_id":2}""")
    val s=batch(wire,search,read,read)
    try{
      assertEquals(WebTools.SEARCH,JSONObject(invoke(s,input=observation())).getString("tool"))
      val found=observation(searched=true,read=true)
      found.getJSONArray("sources").getJSONObject(0).put("canReadMore",true)
      assertTrue(WebTools.decode(read,found)!!.has("readMore"))
      assertEquals("done",invoke(s,input=found))
      assertEquals(listOf("returned","rejected","rejected"),statuses(wire,3))
    }finally{s.close()}
  }

  @Test fun differentLocatorsOnOneDocumentUseTheDownloadedTextAndKeepSeparateReceipts(){
    val wire=mutableListOf<JSONObject>()
    val read=JSONObject("""{"tool":"read_source","source_id":2,"find":"Monday"}""")
    val again=JSONObject(read.toString()).put("find","  Monday  ")
    val next=JSONObject(read.toString()).put("find","Admission")
    val session=batch(wire,read,again,next)
    try{
      assertEquals("Monday",JSONObject(invoke(session,input=observation())).getString("find"))
      val opened=observation(read=true)
      val row=opened.getJSONArray("sources").getJSONObject(0)
      val pages=ArticleWindows(PublicHit("Visitor guide","https://museum.dev/visit",
        body=row.getString("body"),remainingText="Admission requires a ticket."))
      pages.describe(row)
      val locate=invoke(session,input=opened)
      assertEquals("no extra model decision for a local find",1,wire.size)
      val local=checkNotNull(WebTools.decode(JSONObject(locate),opened)).getJSONObject("readMore")
      val page=checkNotNull(pages.next(local))
      assertEquals(2,page)
      row.put("body",pages.show(page).body).remove("canReadMore")
      opened.getJSONArray("attempts").put(JSONObject().put("tool","readMore").put("source",2).put("passage",page))
      assertEquals("done",invoke(session,input=opened))
      assertEquals(listOf("returned","returned","returned"),statuses(wire,3))
      val receipts=wire.last().getJSONArray("receipts")
      assertEquals(receipts[0].toString(),receipts[1].toString())
      assertEquals(2,receipts.getJSONObject(2).getInt("from"))
      assertTrue("Admission requires a ticket." in wire.last().getString("input"))
    }finally{session.close()}
  }

  @Test fun originalOnlyCannotBorrowAnAutomaticCopyAfterTheOriginFails(){
    val wire=mutableListOf<JSONObject>()
    val auto=JSONObject("""{"tool":"read_source","source_id":2}""")
    val original=JSONObject(auto.toString()).put("mode","original")
    val session=batch(wire,auto,original)
    try{
      assertFalse(JSONObject(invoke(session,input=observation())).has("mode"))
      val copy=WebTools.present(JSONObject("""{"remaining":2,"sources":[{"id":2,"body":"Copy","extracted":true}],
        "attempts":[{"tool":"search"},{"tool":"read","results":[{"id":2,"outcome":"DOCUMENT_TIMEOUT"}]},
          {"tool":"extract","results":[{"id":2,"outcome":"PASSAGE"}]}]}"""))
      assertEquals("done",invoke(session,input=copy))
      assertEquals(listOf("returned","rejected"),statuses(wire,2))
    }finally{session.close()}
  }

  @Test fun aQueuedDocumentLocatorCannotUseASnippetOrSpendADepletedBudget(){
    val first=JSONObject("""{"tool":"read_source","source_id":2,"find":"Monday"}""")
    val next=JSONObject(first.toString()).put("find","Admission")
    for(snippet in listOf(true,false)){
      val wire=mutableListOf<JSONObject>()
      val session=batch(wire,first,next)
      try{
        invoke(session,input=observation())
        val current=observation(read=true)
        val row=current.getJSONArray("sources").getJSONObject(0)
        if(snippet){
          row.remove("body")
          row.put("snippet","Admission").put("canFindSnippet",true)
          assertTrue(WebTools.decode(next,current)!!.has("readMore"))
        }else{
          row.put("canReadMore",true)
          current.put("remaining",0)
        }
        assertEquals("done",invoke(session,input=current))
        assertEquals(listOf("returned","rejected"),statuses(wire,2))
      }finally{session.close()}
    }
  }

  @Test fun aJoinedReadOnlyReturnsTheMatchingSourceOutcomeToEachCall(){
    val ok=JSONObject("""{"tool":"read_source","source_id":7}""")
    val miss=JSONObject("""{"tool":"read_source","source_id":3}""")
    for(calls in listOf(listOf(ok,miss,miss),listOf(miss,ok,miss))){
      val wire=mutableListOf<JSONObject>()
      val session=batch(wire,*calls.toTypedArray())
      try{
        val offered=JSONObject("""{"remaining":3,"sources":[{"id":3,"canRead":true},{"id":7,"canRead":true}]}""")
        val pair=JSONObject(invoke(session,input=offered)).getJSONArray("source_ids")
        assertEquals(2,pair.length())
        val result=WebTools.present(JSONObject("""{"remaining":2,"sources":[{"id":7,"body":"Verified text"}],
          "attempts":[{"tool":"read","results":[{"id":3,"outcome":"DOCUMENT_TIMEOUT"},{"id":7,"outcome":"PASSAGE"}]}]}"""))
        assertEquals("done",invoke(session,input=result))
        assertEquals(calls.map{if(it===ok)"returned" else "rejected"},statuses(wire,3))
        val receipts=wire.last().getJSONArray("receipts")
        for((i,call) in calls.withIndex()){
          val receipt=receipts.getJSONObject(i)
          if(call===miss)assertEquals("DOCUMENT_TIMEOUT",receipt.getString("issue"))
          else assertFalse(receipt.has("issue"))
          assertFalse("Verified text" in receipt.toString())
        }
      }finally{session.close()}
    }
  }

  @Test fun aJoinedReadWithNoAttributableOutcomeRemainsUnconfirmed(){
    val wire=mutableListOf<JSONObject>()
    val session=batch(wire,JSONObject("""{"tool":"read_source","source_id":3}"""),
      JSONObject("""{"tool":"read_source","source_id":7}"""))
    try{
      val offered=JSONObject("""{"remaining":3,"sources":[{"id":3,"canRead":true},{"id":7,"canRead":true}]}""")
      assertEquals(2,JSONObject(invoke(session,input=offered)).getJSONArray("source_ids").length())
      val result=WebTools.present(JSONObject("""{"remaining":2,"sources":[{"id":7,"body":"Visible"}],
        "attempts":[{"tool":"read","results":[{"id":3,"outcome":"PASSAGE"},{"id":7,"outcome":"PASSAGE"}]}]}"""))
      assertEquals("done",invoke(session,input=result))
      assertEquals(listOf("unconfirmed","returned"),statuses(wire,2))
    }finally{session.close()}
  }

  @Test fun joiningUsesTheSameOwnerAndLeavesUnadmittedSiblingsForRevalidation(){
    val wire=mutableListOf<JSONObject>()
    val session=batch(wire,*listOf("admission","opening","visitors","fares").map{
      JSONObject().put("tool",WebTools.SEARCH).put("query","Cedar museum $it")
    }.toTypedArray())
    try{
      invoke(session,input=observation())
      val changed=JSONObject(profile.toString()).put("model","changed")
      assertThrows(CancellationException::class.java){
        session.joinSearches(changed){error("owner changed")}
      }
      val claimed=mutableListOf<String>()
      session.joinSearches(profile){claimed.add(it.getString("query"))}
      assertEquals(listOf("Cedar museum opening","Cedar museum visitors"),claimed)
      assertEquals(1,wire.size)
      val last=observation(searched=true).put("remaining",0).put("canQuery",false)
      assertEquals("done",invoke(session,input=last))
      assertEquals("rejected",statuses(wire,4).last())
    }finally{session.close()}
  }

  @Test fun queuedCallsCannotCrossAConfigurationChangeBehindTheSameProfileId(){
    for(key in listOf("model","endpoint","key")){
      val wire=mutableListOf<JSONObject>()
      val session=batch(wire,JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}"""),
        JSONObject("""{"tool":"read_source","source_id":2}"""))
      try{
        val account=JSONObject(profile.toString())
        invoke(session,account,observation())
        account.put(key,"changed")
        assertThrows(CancellationException::class.java){invoke(session,account,observation(searched=true))}
        assertEquals(1,wire.size)
      }finally{session.close()}
    }
  }

  @Test fun cancellationDuringRevalidationDoesNotReturnTheQueuedAction(){
    val wire=mutableListOf<JSONObject>()
    val session=batch(wire,JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}"""),
      JSONObject("""{"tool":"read_source","source_id":2}"""))
    try{
      invoke(session,input=observation())
      var checks=0
      assertThrows(CancellationException::class.java){
        session.decide(profile,observation(searched=true),{},{if(++checks==2)session.close()}){error("fallback")}
      }
      assertEquals(1,wire.size)
    }finally{session.close()}
  }

  @Test fun aQueuedActionCannotSurviveAChangedOwnerOrClosedHandle(){
    val wire=mutableListOf<JSONObject>()
    val s=batch(wire,JSONObject("""{"tool":"search_web","query":"Cedar museum opening hours"}"""),
      JSONObject("""{"tool":"read_source","source_id":2}"""))
    val initial=observation()
    assertEquals(WebTools.SEARCH,JSONObject(invoke(s,input=initial)).getString("tool"))
    val found=observation(searched=true)
    val other=JSONObject("""{"id":"another","model":"test"}""")
    assertThrows(CancellationException::class.java){invoke(s,other,found)}
    s.close()
    assertThrows(CancellationException::class.java){invoke(s,input=found)}
    assertEquals(1,wire.size)
  }
}
