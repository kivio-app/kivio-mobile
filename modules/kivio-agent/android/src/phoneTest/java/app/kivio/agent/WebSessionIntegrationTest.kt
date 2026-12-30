package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Replay at the same batch boundary as the phone. Only the network and
 * model are scripted. IDs, arguments, budgets and receipts belong to the host. */
class WebSessionIntegrationTest {
  private class Replay:TaskResearch.Engine {
    val packets=mutableListOf<JSONObject>()
    val searches=mutableListOf<PublicLookup.Query>()
    val reads=mutableListOf<String>()
    var cancellations=0
    var lookup:(PublicLookup.Query)->List<PublicHit> = {emptyList()}
    var load:(PublicLookup.Query,List<PublicHit>)->PublicPage?={_,_->null}
    var decide:(JSONObject)->String={"{}"}

    override fun search(queries:List<PublicLookup.Query>)=queries.map{
      searches+=it
      PublicPage(it.source,it.text,lookup(it))
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage?{
      reads+=hits.map{it.url}
      return load(query,hits)
    }
    override fun review(input:String):String{
      val packet=WebTools.present(JSONObject(input))
      packets+=packet
      return if(packets.size>2*AgentContext.MAX_REPLANS)"{}" else decide(packet)
    }
    override fun cancel(){cancellations++}

    fun run(query:PublicLookup.Query,vararg initial:PublicHit):PublicPage{
      val first=PublicPage(query.source,query.text,initial.toList())
      return TaskResearch.reviewAll(listOf(query),listOf(first),this,8000,null).single()
    }
    fun assertOneSession(query:PublicLookup.Query){
      assertTrue(packets.isNotEmpty())
      var history=0
      for(packet in packets){
        assertFalse(packet.optBoolean("selectionOnly"))
        assertEquals(query.objective,packet.optString("goal"))
        assertEquals(query.text,packet.optString("originalQuery"))
        val attempts=packet.getJSONArray("attempts")
        assertTrue(attempts.length()>history)
        history=attempts.length()
      }
      assertEquals(1,cancellations)
    }
  }

  private fun JSONObject.row(hit:PublicHit):JSONObject?{
    val rows=optJSONArray("sources")?:return null
    return (0 until rows.length()).map{rows.getJSONObject(it)}.singleOrNull{it.optString("title")==hit.label}
  }
  private fun read(row:JSONObject)="""{"tool":"read_source","source_id":${row.getInt("id")}}"""
  private fun search(text:String)=JSONObject().put("tool","search_web").put("query",text).toString()
  private fun use(vararg rows:JSONObject)=JSONObject().put("use",org.json.JSONArray(rows.map{it.getInt("id")})).toString()

  @Test fun aFollowUpDiscoveryLetsTheModelChooseWhichOriginalToRead(){
    val question="核对航线的夏季时刻"
    val q=PublicSearch.planned(GoalStep("search","网页","Island ferry",question,requireBody=true),question)
    val rows=listOf("Guide","Map","Summer").map{PublicHit(it,"https://ferries.dev/"+it,"Island ferry "+it)}
    val replay=Replay()
    val route=SearchRoute.global()
    replay.lookup={route.remember(rows);rows}
    replay.load={request,picks->PublicPage(request.source,request.text,picks.map{it.copy(body="Island ferry summer service 08:30")})}
    replay.decide={packet->
      when(replay.packets.size){
        1->search("Island ferry summer timetable")
        2->{
          assertTrue("Unexpected downloads "+replay.reads,replay.reads.isEmpty())
          read(checkNotNull(packet.row(rows.last())))
        }
        else->use(checkNotNull(packet.row(rows.last())))
      }
    }
    val budget=ModelResearch.Budget(listOf(q),question,readWithDiscovery=true)
    val result=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,emptyList()))
    assertTrue(result.verified)
    assertEquals(listOf(rows.last().url),replay.reads)
    assertEquals(1,replay.searches.size)
    assertEquals(3,replay.packets.size)
  }

  @Test fun aSearchWithTextLetsTheFirstModelDecisionDeliverAndNoCallerHasToPickTheSamePageAgain(){
    val question="查阅手册说明红色和蓝色灯分别代表什么"
    val q=PublicSearch.planned(GoalStep("search","网页","Orion lighting guide",question,requireBody=true),question)
    val entry=PublicHit("Orion manual","https://manual.dev/guide","Orion indicators")
    val route=SearchRoute.global().apply{remember(listOf(entry))}
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(body="Orion 红色表示预热，蓝色表示就绪。")})}
    replay.decide={packet->
      val row=packet.row(entry)!!
      assertTrue(packet.getBoolean("canFinish"))
      assertTrue(row.getString("body").contains("蓝色"))
      JSONObject().put("finish",JSONObject().put("text","红色表示预热，蓝色表示就绪。[[S"+row.getInt("id")+"]]")
        .put("complete",true)).toString()
    }
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(entry)))
    assertEquals(listOf(entry.url),replay.reads)
    assertEquals(1,replay.packets.size)
    assertTrue(route.takeAnswer(question,page,listOf(entry.url))!!.contains(entry.url))
    assertNull(route.takeAnswer(question,page,listOf(entry.url)))
  }

  @Test fun aCitedPlainTextAnswerCanFinishWithOneDecisionOnAnAlreadyReadDocument(){
    val goal="核实湿地夜间从哪个门进入，只给入口"
    val query=PublicSearch.planned(GoalStep("search","网页","Morrow Fen visitor guide",goal,requireBody=true),goal)
    val entry=PublicHit("Visitor guide","https://guide.dev/visitor",body="夜间游客从东门进入。")
    val route=SearchRoute.global().apply{remember(listOf(entry))}
    val replay=Replay()
    replay.decide={packet->
      assertTrue(packet.getBoolean("canFinish"))
      val row=packet.row(entry)!!
      assertEquals(1,row.getInt("id"))
      assertEquals(entry.body,row.getString("body"))
      "夜间游客从东门进入。[[S1]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
    val page=ModelResearch(query,replay,budget,{true},route){_,_->}
      .run(PublicPage(query.source,query.text,listOf(entry)))
    assertEquals(1,replay.packets.size)
    assertTrue(replay.reads.isEmpty() && replay.searches.isEmpty())
    assertTrue(page.verified && page.selectedByModel)
    val trace=RunTrace().apply{page(page)}
    val request=JSONObject().put("context",JSONObject().put("observations",true).put("document",page.render(7000)))
    val labels=SourceCitations.prepare(request,trace.snapshot(),listOf(page))
    assertEquals("夜间游客从东门进入。<"+entry.url+">",route.takeAnswer(goal,page,labels))
    assertNull(route.takeAnswer(goal,page,labels))
  }

  @Test fun plainTextCannotReplaceBodyEvidenceAuthorizationOrTheCompletionDecision(){
    val goal="核实湿地夜间从哪个门进入，只给入口"
    val query=PublicSearch.planned(GoalStep("search","网页","Morrow Fen visitor guide",goal,requireBody=true),goal)
    val entry=PublicHit("Visitor guide","https://guide.dev/visitor",body="夜间游客从东门进入。")
    val cited=entry.body+"[[S1]]"
    val full=cited+"\n[[ANSWERED]]"
    for((source,text,allowed) in listOf(
        Triple(entry.copy(body="",snippet=entry.body),full,true),
        Triple(entry,full.replace("[[S1]]","[[S99]]"),true),
        Triple(entry,cited,true),
        Triple(entry,full,false))){
      val route=SearchRoute.global().apply{remember(listOf(source))}
      val replay=Replay()
      replay.decide={if(replay.packets.size==1)text else "{}"}
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=allowed)
      val page=ModelResearch(query,replay,budget,{true},route){_,_->}
        .run(PublicPage(query.source,query.text,listOf(source)))
      assertEquals(allowed && source.body.isNotBlank(),replay.packets.first().optBoolean("canFinish"))
      assertTrue(replay.reads.isEmpty() && replay.searches.isEmpty())
      assertFalse(page.verified || page.selectedByModel || page.answerSupported)
      assertNull(route.takeAnswer(goal,page,listOf(source.url)))
    }
  }

  @Test fun aResolvedFollowUpCanAnswerOnceFromTheNewlyReadOriginal(){
    val question="那带宠物上船要准备什么"
    val previous="白鹭渡轮从哪个码头出发"
    val priorTerms="Egret ferry departure terminal"
    val continuation=ResearchFollowUp.Read(previous,priorTerms,question,ownerOnly=true)
    val q=PublicSearch.planned(GoalStep("search","网页","Egret ferry pet policy",
      "查阅白鹭渡轮携带宠物的规定",requireBody=true),question)
    val entry=PublicHit("Egret ferry guide","https://egret.dev/pets","Travelling with pets")
    val body="宠物须放入封闭的旅行箱。"
    val route=SearchRoute.global().apply{remember(listOf(entry))}
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(body=body)})}
    replay.decide={packet->
      assertEquals(question,packet.getString("userQuestion"))
      assertEquals(q.objective,packet.getString("goal"))
      assertFalse(priorTerms in packet.toString())
      assertTrue(packet.getBoolean("canFinish"))
      val row=packet.row(entry)!!
      assertEquals(body,row.getString("body"))
      body+"[[S"+row.getInt("id")+"]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(q),question,continuation,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(entry)))
    assertEquals(listOf(entry.url),replay.reads)
    assertTrue(replay.searches.isEmpty())
    assertEquals(1,replay.packets.size)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(body,page.hits.single().body)
    assertEquals(body+"<"+entry.url+">",route.takeAnswer(question,page,listOf(entry.url)))
    assertNull(route.takeAnswer(question,page,listOf(entry.url)))
  }

  @Test fun unresolvedFollowUpsAndEarlierCheckedRowsStillRequireTheOwnerReview(){
    val question="那它支持离线导出吗"
    val previous="查阅杉林编辑器的公开说明"
    val terms="Cedar editor guide"
    val q=PublicSearch.planned(GoalStep("search","网页","Cedar editor offline export",
      "核实杉林编辑器的离线导出能力",requireBody=true),question)
    val entry=PublicHit("Cedar editor manual","https://cedar.dev/export",body="支持离线导出。")
    for(continuation in listOf(
        ResearchFollowUp.Read(previous,terms,question,unresolved=true,ownerOnly=true),
        ResearchFollowUp.Read(previous,terms,question,ownerOnly=true,facts=listOf("1.2.0" to "2023-05-06")))){
      val replay=Replay()
      val route=SearchRoute.global().apply{remember(listOf(entry))}
      replay.decide={packet->
        val row=packet.row(entry)!!
        assertTrue(row.has("body"))
        assertFalse(packet.optBoolean("canFinish"))
        assertFalse("2023-05-06" in packet.toString())
        use(row)
      }
      val budget=ModelResearch.Budget(listOf(q),question,continuation,answerReview=true,readWithDiscovery=true)
      val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(entry)))
      assertTrue(page.verified && page.selectedByModel)
      assertEquals(1,replay.packets.size)
      assertNull(route.takeAnswer(question,page,listOf(entry.url)))
    }
  }

  @Test fun aCompletedFollowUpCannotFinishOnAPreviewAfterTheNewReadFails(){
    val question="那雨天在哪集合"
    val continuation=ResearchFollowUp.Read("询问蓝湾步行团的夏季安排","Blue Bay summer tour",question,ownerOnly=true)
    val q=PublicSearch.planned(GoalStep("search","网页","Blue Bay rain meeting point",
      "查阅蓝湾步行团雨天集合地点",requireBody=true),question)
    val entry=PublicHit("Blue Bay guide","https://bluebay.dev/rain","雨天在大厅集合。")
    val route=SearchRoute.global().apply{remember(listOf(entry))}
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits,
      unavailable=PublicLookup.Failure.DOCUMENT_TIMEOUT.description)}
    replay.decide={packet->
      assertFalse(packet.optBoolean("canFinish"))
      if(replay.packets.size==1)entry.snippet+"[[S1]]\n[[ANSWERED]]" else "{}"
    }
    val budget=ModelResearch.Budget(listOf(q),question,continuation,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(entry)))
    assertEquals(listOf(entry.url),replay.reads)
    assertTrue(replay.packets.isNotEmpty() && replay.searches.isEmpty())
    assertFalse(page.hasReadableContent || page.verified || page.selectedByModel || page.answerSupported)
    assertNull(route.takeAnswer(question,page,listOf(entry.url)))
  }

  @Test fun anIndependentPublisherCanAnswerInTheSameBatchWhenTheFirstOriginIsUnavailable(){
    val question="查阅公园冬季入场安排"
    val q=PublicSearch.planned(GoalStep("search","网页","Park winter admission",question,requireBody=true),question)
    val rows=listOf("https://guide.dev/a","https://guide.dev/b","https://museum.dev/park").mapIndexed{i,url->
      PublicHit("Winter guide $i",url,"Visitor centre")
    }
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    replay.load={query,picks->
      assertEquals(listOf(rows.first().url,rows.last().url),picks.map{it.url})
      PublicPage(query.source,query.text,listOf(picks.first(),picks.last().copy(body="冬季从西门进入。")),
        readIssues=mapOf(picks.first().url to PublicLookup.Failure.DOCUMENT_TIMEOUT))
    }
    replay.decide={packet->use(packet.row(rows.last())!!)}
    val page=ModelResearch(q,replay,ModelResearch.Budget(listOf(q),question,readWithDiscovery=true),{true},route){_,_->}
      .run(PublicPage(q.source,q.text,rows))
    assertEquals(1,replay.packets.size)
    assertTrue(page.verified && replay.searches.isEmpty())
    assertEquals(rows.last().url,page.hits.single().url)
  }

  @Test fun anUnchangedEvidenceSetAllowsOneCorrectionBeforeOwnerReview(){
    val question="核对森林步道入口"
    val q=PublicSearch.planned(GoalStep("search","网页","Forest reserve trailhead",question,requireBody=true),question)
    val item=PublicHit("Forest reserve","https://forest.dev/trail","Trailhead")
    for(failure in listOf("service","text","invalidId","badReference")){
      val route=SearchRoute.global().apply{remember(listOf(item))}
      val replay=Replay()
      replay.load={query,hits->
        route.reading(item.url)
        PublicPage(query.source,query.text,hits.map{it.copy(body="从北门进入。")})
      }
      replay.decide={
        when(failure){
          "service"->throw PlanFailure("service")
          "text"->"从北门进入。"
          "invalidId"->"""{"use":[91]}"""
          else->"从北门进入。[[S91]]\n[[ANSWERED]]"
        }
      }
      val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
      val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(item)))
      assertEquals(failure,2,replay.packets.size)
      assertEquals(listOf(item.url),replay.reads)
      assertTrue(route.mayReview(page))
      assertFalse(page.verified || page.selectedByModel)
      assertNull(route.takeAnswer(question,page,listOf(item.url)))
    }
  }

  @Test fun aReadableButIncompletePageDoesNotPreventTheNextToolAfterARejectedAnswer(){
    val question="查阅博物馆的闭馆日"
    val q=PublicSearch.planned(GoalStep("search","网页","Museum opening hours",question,requireBody=true),question)
    val rows=(1..3).map{PublicHit("Museum $it","https://museum.dev/guide/$it","Visitor guide")}
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    replay.load={query,picks->
      picks.forEach{route.reading(it.url)}
      PublicPage(query.source,query.text,picks.map{it.copy(body=if(it==rows.last())"每周三闭馆。" else "请提前预约。")})
    }
    replay.decide={packet->
      val last=packet.row(rows.last())!!
      when(replay.packets.size){
        1->"周一闭馆。[[S91]]\n[[ANSWERED]]"
        2->{assertTrue(packet.has("feedback"));read(last)}
        else->"每周三闭馆。[[S"+last.getInt("id")+"]]\n[[ANSWERED]]"
      }
    }
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,rows))
    assertEquals(rows.map{it.url},replay.reads)
    assertEquals(3,replay.packets.size)
    assertEquals(listOf(rows.last().url),page.hits.map{it.url})
    assertTrue(route.takeAnswer(question,page,listOf(rows.last().url))!!.contains("周三"))
  }

  @Test fun failedPrefetchKeepsTheActualToolHistoryAndAnAlternativeWithoutRefetching(){
    val question="查阅潮汐站的周末开放安排"
    val q=PublicSearch.planned(GoalStep("search","网页","Coastal station public hours",question,requireBody=true),question)
    val rows=(1..3).map{PublicHit("Station info $it","https://coast.dev/page/$it","Station hours")}
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    replay.load={query,picks->
      if(picks.size==2)PublicPage(query.source,query.text,picks,readIssues=picks.associate{it.url to PublicLookup.Failure.DOCUMENT_TIMEOUT})
      else PublicPage(query.source,query.text,picks.map{it.copy(body="Station hours include both weekend days.")})
    }
    replay.decide={packet->
      val row=packet.row(rows.last())!!
      assertTrue(packet.getJSONArray("attempts").length()>=2)
      if(row.has("body"))use(row) else read(row)
    }
    val budget=ModelResearch.Budget(listOf(q),question,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,rows))
    assertTrue(page.verified)
    assertEquals(rows.map{it.url},replay.reads)
    assertEquals(rows.last().url,page.hits.single().url)
  }

  @Test fun aPreviewOrUnregisteredLinkNeverGetsAnImplicitRead(){
    val goal="查看 River 入口"
    val query=PublicSearch.planned(GoalStep("search","网页","River gates",goal),goal)
    val hit=PublicHit("River gate","https://park.dev/gate","Park guide")
    for(q in listOf(query.copy(requireBody=false),query.copy(requireBody=true),query.copy(discoveryOnly=true,requireBody=true))){
      val route=SearchRoute.global().apply{if(!q.requireBody || q.discoveryOnly)remember(listOf(hit))}
      val replay=Replay()
      val budget=ModelResearch.Budget(listOf(q),goal,readWithDiscovery=true)
      val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(hit)))
      assertTrue(replay.reads.isEmpty())
      assertFalse(page.verified)
    }
  }

  @Test fun theSameDecisionCanReadAndThenDeliverWithoutAnotherSummary(){
    val task="核实湿地夜间从哪个门进入，只给入口"
    val query=PublicSearch.planned(GoalStep("search","网页","Morrow Fen visitor guide",task,requireBody=true),task)
    val source=PublicHit("Visitor guide","https://guide.dev/visitor","Visiting the wetland at night.")
    val route=SearchRoute.global().apply{remember(listOf(source))}
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(body="夜间游客从东门进入。")})}
    replay.decide={packet->
      val row=packet.row(source)!!
      if(!row.has("body"))read(row) else{
        assertTrue(packet.optBoolean("canFinish"))
        assertTrue("finish" in ModelResearch.ruleFor(packet))
        JSONObject().put("finish","东门[[A"+row.getInt("id")+"]]。").toString()
      }
    }
    val page=ModelResearch(query,replay,ModelResearch.Budget(listOf(query),task,answerReview=true),{true},route){_,_->}
      .run(PublicPage(query.source,query.text,listOf(source)))
    assertEquals(1,replay.reads.size)
    assertEquals(2,replay.packets.size)
    assertTrue(page.verified && page.selectedByModel)
    val trace=RunTrace().apply{page(page)}
    val request=JSONObject().put("context",JSONObject().put("observations",true).put("document",page.render(7000)))
    val labels=SourceCitations.prepare(request,trace.snapshot(),listOf(page))
    assertEquals("东门<"+source.url+">。",route.takeAnswer(task,page,labels))
    assertNull(route.takeAnswer(task,page,labels))
  }

  @Test fun adjacentEvidenceDoesNotCompleteTheTaskAndCanBeReplacedInTheSameLoop(){
    val task="查阅修复手册说明怎样保留文件的原始修改时间"
    val query=PublicSearch.planned(GoalStep("search","网页","Orchid recovery manual",task,requireBody=true),task)
    val first=PublicHit("Copy","https://guide.dev/copy","Copies an existing file.")
    val second=PublicHit("Metadata","https://guide.dev/meta","Options for metadata.")
    val replay=Replay()
    val route=SearchRoute.global().apply{remember(listOf(first,second))}
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(
      body=if(it.url==first.url)"默认创建副本。" else "使用 preserve 可以保留文件的原始修改时间。")})}
    replay.decide={packet->
      val a=packet.row(first)!!
      val b=packet.row(second)!!
      when(replay.packets.size){
        1->read(a)
        2->JSONObject().put("finish","默认创建副本[[S"+a.getInt("id")+"]]。").toString()
        3->{
          assertTrue(packet.getString("feedback").isNotBlank())
          read(b)
        }
        else->JSONObject().put("finish","使用 preserve[[A"+b.getInt("id")+"]]。").toString()
      }
    }
    val page=ModelResearch(query,replay,ModelResearch.Budget(listOf(query),task,answerReview=true),{true},route){_,_->}
      .run(PublicPage(query.source,query.text,listOf(first,second)))
    assertEquals(listOf(first.url,second.url),replay.reads)
    assertEquals(listOf(second.url),page.hits.map{it.url})
    assertEquals("使用 preserve<"+second.url+">。",route.takeAnswer(task,page,listOf(second.url)))
  }

  @Test fun aTurnCannotBorrowAnotherTurnsResultOrAnUnshownCitation(){
    val route=SearchRoute.global()
    val hit=PublicHit("Guide","https://guide.dev/info",body="See the east entrance.")
    val page=PublicPage("网页","guide",listOf(hit),selectedByModel=true)
    val links=listOf(hit.url)
    for((question,result,urls) in listOf(Triple("new",page,links),Triple("old",page,emptyList()),
        Triple("old",page.copy(term="other"),links),Triple("old",page.copy(requestBlocked=true),links))){
      route.offerAnswer("old",page,"result")
      assertNull(route.takeAnswer(question,result,urls))
      assertNull(route.takeAnswer("old",page,links))
    }
  }

  @Test fun aRefusedReadAndANewQuestionAboutTheFirstDocumentStayInOneSession(){
    val goal="核对 Morrow Fen 夜间入园凭证和栈道关闭时的绕行路线"
    val query=PublicSearch.planned(GoalStep("search","网页","Morrow Fen boardwalk",goal,requireBody=true),goal)
    val locked=PublicHit("Old guide","https://archive.dev/guide","Unconfirmed route via the old mill.")
    val entry=PublicHit("Gate policy","https://fenpark.dev/entry","Conditions for night walks.")
    val notice=PublicHit("Closure notice","https://fenpark.dev/diversion","Alternative route.")
    val other=PublicHit("Trail gallery","https://fenpark.dev/gallery","Visitor photos.")
    val permit="Night visitors must present a lantern pass."
    val detour="Follow the blue reed markers to the east gate when the boardwalk is closed."
    val firstSearch="Morrow Fen night admission"
    val secondSearch="Morrow Fen boardwalk diversion"
    val replay=Replay()
    replay.lookup={request->when(request.text){
      firstSearch->listOf(entry,other)
      // The original URL is now second and has a different index excerpt.
      secondSearch->listOf(notice,entry.copy(snippet="Revised preview"))
      else->emptyList()
    }}
    replay.load={request,hits->
      if(hits.singleOrNull()?.url==locked.url){
        val issue=PublicLookup.Failure.DOCUMENT_RESTRICTED
        PublicPage(request.source,request.text,hits,issue.description,readIssues=mapOf(locked.url to issue))
      }else PublicPage(request.source,request.text,hits.map{hit->
        hit.copy(body=when(hit.url){entry.url->permit;notice.url->detour;else->"Unrelated gallery."})
      })
    }
    replay.decide={packet->
      val old=packet.row(locked)
      val policy=packet.row(entry)
      val diversion=packet.row(notice)
      when{
        policy==null && old?.optBoolean("canRead")==true->read(old)
        policy==null->search(firstSearch)
        policy.optString("body").isBlank()->read(policy)
        diversion==null->search(secondSearch)
        diversion.optString("body").isBlank()->read(diversion)
        else->use(policy,diversion)
      }
    }
    val page=replay.run(query,locked)
    replay.assertOneSession(query)
    assertEquals(listOf(firstSearch,secondSearch),replay.searches.map{it.text})
    assertEquals(listOf(locked.url,entry.url,notice.url),replay.reads)
    assertTrue(replay.packets.any{packet->
      "DOCUMENT_RESTRICTED" in packet.optString("feedback") || "DOCUMENT_RESTRICTED" in packet.optString("attempts")
    })
    val views=replay.packets.mapNotNull{it.row(entry)}
    assertTrue(views.size>=3)
    assertEquals(1,views.map{it.getInt("id")}.distinct().size)
    val last=replay.packets.last()
    assertEquals(permit,last.row(entry)?.optString("body"))
    assertEquals(detour,last.row(notice)?.optString("body"))
    assertNotEquals(last.row(entry)?.getInt("id"),last.row(notice)?.getInt("id"))
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(query.text,page.term)
    assertEquals(mapOf(entry.url to permit,notice.url to detour),page.forAnswer().hits.associate{it.url to it.body})
  }

  @Test fun rejectedPrivateAndCrossSiteArgumentsCanBeCorrectedWithoutLeakingThemOrChangingScope(){
    val site="canaltrust.dev"
    val goal="核对 Eider 船闸预约条件"
    val query=PublicSearch.planned(GoalStep("search","网页","Eider lock",goal,requiredSite=site,requireBody=true),
      "只查 $site 的 Eider 船闸预约条件")
    val accepted=PublicHit("Lock rules","https://$site/rules","Booking guide.")
    val injected=PublicHit("Wrong publisher","https://other.dev/rules","Out-of-scope navigation.")
    val sentence="Reserve a lock passage before departure."
    val revised="Eider lock reservations"
    for(denied in listOf("site:other.dev Eider lock","Eider guest@private.dev")){
      val replay=Replay()
      replay.lookup={listOf(injected,accepted)}
      replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(body=sentence)})}
      replay.decide={packet->
        val row=packet.row(accepted)
        when{
          replay.packets.size==1->search(denied)
          row==null->search(revised)
          row.optString("body").isBlank()->read(row)
          else->use(row)
        }
      }
      val page=replay.run(query,injected)
      replay.assertOneSession(query)
      assertTrue(replay.packets.size>=3)
      assertTrue(replay.packets[1].optString("feedback").isNotBlank())
      val history=replay.packets[1].getJSONArray("attempts")
      val rejection=history.getJSONObject(history.length()-1)
      assertEquals("rejected",rejection.optString("tool"))
      assertTrue(rejection.optString("issue").isNotBlank())
      for(packet in replay.packets){
        assertNull(packet.row(injected))
        assertFalse("other.dev" in packet.toString() || "guest@" in packet.toString())
      }
      assertEquals(listOf("site:$site $revised"),replay.searches.map{it.text})
      assertEquals(site,replay.searches.single().requiredSite)
      assertEquals(listOf(accepted.url),replay.reads)
      assertTrue(page.verified && page.selectedByModel)
      assertEquals(site,page.requiredSite)
      assertEquals(sentence,page.forAnswer().hits.single().body)
    }
  }

  @Test fun theSecondPierInAFollowUpUsesTheOriginalQuestionAndFreshEvidenceOnly(){
    val first="上网查 Norbra 码头和 Eversand 码头是否有无障碍坡道"
    val earlier=PublicSearch.planned(GoalStep("search","网页","Norbra Eversand piers",first),first)
    val route=SearchRoute.global()
    route.note(earlier.text,SearchRoute.Engine.BING,PublicLookup.Failure.SEARCH_INCOMPLETE)
    val stale="OLD-SOURCE-CLAIM"
    val turn=JSONObject().put("prompt",first).put("completed",false).put("text",stale)
    val previous=checkNotNull(ResearchFollowUp.remember(turn,"thread","model",100,earlier,route))
    val update="后者的坡道夜里还能通行吗？"
    assertNull(previous.next(turn,"other-thread","model",101,update))
    val continuation=checkNotNull(previous.next(turn,"thread","model",101,update))
    val reference=continuation.reference()
    assertEquals(first,reference.getString("request"))
    assertFalse(stale in reference.toString())
    val action=JSONObject(search("Eversand pier ramp hours")).put("continues",true)
      .put("objective","核实 Eversand 码头坡道夜间通行条件").put("requireBody",true)
    val plan=continuation.bind(GoalPlan.decode(WebTools.proposal(action.toString(),true,false)))
    val prompt=checkNotNull(continuation.request(plan))
    assertTrue(first in prompt && update in prompt)
    val query=PublicSearch.planned(plan.steps.single(),prompt)
    val current=PublicHit("Ramp access","https://eversand.dev/access","Opening hours.")
    val hours="The Eversand ramp stays open after sunset."
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{it.copy(body=hours)})}
    replay.decide={packet->
      val row=packet.row(current)
      when{
        row==null->"{}"
        row.optString("body").isBlank()->read(row)
        else->use(row)
      }
    }
    val page=replay.run(query,current)
    replay.assertOneSession(query)
    assertTrue(replay.packets.all{"Eversand" in it.getString("goal") && stale !in it.toString()})
    assertEquals(listOf(current.url),replay.reads)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(hours,page.forAnswer().hits.single().body)
  }

  @Test fun cancellationWhileOpeningAnOriginalStopsTheSessionWithoutAReplacementSearch(){
    val query=PublicLookup.Query("网页","Reedworks glaze",objective="核实陶瓷釉料的保存方法",requireBody=true)
    val guide=PublicHit("Storage guide","https://reedworks.dev/storage","Studio handbook.")
    val replay=Replay()
    replay.decide={packet->packet.row(guide)?.let(::read)?:search("Replacement guide")}
    replay.load={_,_->throw CancellationException()}
    assertThrows(CancellationException::class.java){replay.run(query,guide)}
    assertEquals(listOf(guide.url),replay.reads)
    assertTrue(replay.searches.isEmpty())
    assertEquals(1,replay.cancellations)
  }

  @Test fun freshQueriesCannotRenewTheActionBudgetOrVerifyUnselectedPreviews(){
    val query=PublicLookup.Query("网页","Kelmar ferry",objective="查清渡口自行车登船条件")
    val replay=Replay()
    replay.lookup={listOf(PublicHit("Harbor bulletin","https://kelmar.dev/bulletin/${replay.searches.size}","Travel news."))}
    replay.decide={search("Kelmar ferry bicycles ${replay.packets.size}")}
    val page=replay.run(query)
    replay.assertOneSession(query)
    assertEquals(AgentContext.MAX_REPLANS,replay.searches.size)
    assertEquals(replay.searches.size,replay.searches.map{it.text}.distinct().size)
    assertEquals(AgentContext.MAX_REPLANS+1,replay.packets.size)
    assertEquals(0,replay.packets.last().getInt("remaining"))
    assertFalse(replay.packets.last().getBoolean("canQuery"))
    assertFalse(page.verified || page.selectedByModel)
  }

  @Test fun anUnchangedIndexWindowDoesNotSpendTheWholeTurnOnTheSameLocator(){
    val q=PublicLookup.Query("网页","Oriole visitor centre",objective="Check the visitor centre entrance")
    val lead="Visitor guide. ".repeat(120)
    val hit=PublicHit("Guide","https://oriole.dev/guide",lead.take(900),indexExcerpts=listOf(lead,"End."))
    val replay=Replay()
    replay.decide={packet->
      val phrase=if(replay.packets.size%2==0)"station" else "Station"
      if(packet.getInt("remaining")>0)assertTrue(packet.row(hit)!!.getBoolean("canFindSnippet"))
      """{"tool":"read_source","source_id":1,"find":"$phrase"}"""
    }
    val budget=ModelResearch.Budget(listOf(q))
    val page=ModelResearch(q,replay,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,listOf(hit)))
    val attempts=replay.packets.last().getJSONArray("attempts")
    val finds=(0 until attempts.length()).map{attempts.getJSONObject(it)}.filter{it.opt("tool")=="findSnippet"}
    assertEquals(listOf(3,1,0,0,0),listOf(replay.packets.size,finds.size,AgentContext.MAX_REPLANS-budget.remaining(),
      replay.reads.size,replay.searches.size))
    assertFalse(finds.single().getBoolean("changed"))
    assertEquals("rejected",attempts.getJSONObject(attempts.length()-1).getString("tool"))
    assertFalse(page.verified || page.answerSupported || page.selectedByModel)
  }

  @Test fun aNewLocatorOrChangedIndexTextOnTheSameUrlStillWorks(){
    val q=PublicLookup.Query("网页","Oriole visitor centre",objective="核对游客中心入口")
    val lead="Visitor guide. ".repeat(120)
    val fact="Entrance is at the ranger station."
    val hit=PublicHit("Guide","https://oriole.dev/guide",lead.take(900),indexExcerpts=listOf(lead,"End."))
    val updated=hit.copy(indexExcerpts=listOf(lead,fact))
    for(replace in listOf(false,true)){
      val replay=Replay()
      replay.lookup={listOf(updated)}
      replay.decide={packet->
        val row=packet.row(hit)!!
        when{
          fact in row.optString("snippet")->"""{"excerpts":[{"id":1,"quote":"$fact"}]}"""
          replay.packets.size==1 && !replace->"""{"tool":"read_source","source_id":1,"find":"skylight"}"""
          replay.packets.size==2 && replace->search("Oriole observation post")
          else->"""{"tool":"read_source","source_id":1,"find":"station"}"""
        }
      }
      val page=replay.run(q,if(replace)hit else updated)
      assertTrue(page.answerSupported && !page.verified)
      assertEquals(if(replace)4 else 3,replay.packets.size)
      assertEquals(if(replace)1 else 0,replay.searches.size)
      assertTrue(replay.reads.isEmpty())
      assertTrue(fact in page.hits.single().evidenceSnippet)
    }
  }

  @Test fun failedReadKeepsTheOriginalIndexSnapshotAndTheLocalFindAction(){
    val goal="Read the published conditions for access to the wetland."
    val query=PublicSearch.planned(GoalStep("search","网页","Wetland access",goal,
      requiredSite="fenpark.dev",requireBody=true),goal)
    val lead="General park introduction. ".repeat(120)
    val tail="Authorization is available at the ranger station."
    val link=PublicHit("Visitor guide","https://fenpark.dev/guide",lead.take(900),
      indexExcerpts=listOf(lead,tail))
    val replay=Replay()
    replay.load={q,picks->PublicPage(q.source,q.text,picks,
      readIssues=mapOf(link.url to PublicLookup.Failure.DOCUMENT_TIMEOUT))}
    replay.decide={p->
      val row=checkNotNull(p.row(link))
      val id=row.getInt("id")
      when{
        row.optBoolean("canRead")->read(row)
        row.optString("snippet").contains(tail)->"{}"
        else->{
          assertTrue(row.getBoolean("canFindSnippet"))
          assertFalse(row.has("body") || row.optBoolean("canExtract"))
          val history=p.getJSONArray("attempts")
          val failed=history.getJSONObject(history.length()-1).getJSONArray("read").getJSONObject(0)
          assertEquals(id,failed.getInt("attemptedSource"))
          assertEquals("DOCUMENT_TIMEOUT",failed.getString("outcome"))
          """{"tool":"read_source","source_id":$id,"find":"Authorization"}"""
        }
      }
    }
    val page=replay.run(query,link)
    assertTrue(replay.searches.isEmpty())
    assertEquals(listOf(link.url),replay.reads)
    assertTrue(replay.packets.last().row(link)?.optString("snippet")?.contains(tail)==true)
    assertFalse(page.verified || page.answerSupported || page.selectedByModel)
    replay.assertOneSession(query)
  }

  @Test fun aTechnicalRefinementCanNameANewSymbolWithoutAuthorizingItsHost(){
    val site="manual.dev"
    val question="核对画布导出文件的默认格式"
    val q=PublicSearch.planned(GoalStep("search","网页","Canvas export format",question,
      requiredSite=site,requireBody=true),question)
    assertEquals("Canvas export format",q.publicWords)
    val terms="Mosaic.Canvas.Export config.py"
    val guide=PublicHit("Canvas guide","https://$site/format","Export settings.")
    val outside=PublicHit("Unrelated manual","https://config.py/format","Outside the selected publisher.")
    val fact="画布导出的默认格式为 PNG。"
    val route=SearchRoute.global()
    val replay=Replay()
    replay.lookup={request->
      route.note(request.text,route.orderFor(request).first())
      listOf(outside,guide).also(route::remember)
    }
    replay.load={request,hits->
      hits.forEach{route.reading(it.url)}
      PublicPage(request.source,request.text,hits.map{it.copy(body=fact)})
    }
    replay.decide={packet->
      assertNull(packet.row(outside))
      val row=packet.row(guide)
      if(row==null)search(terms) else{
        assertTrue(packet.getBoolean("canFinish"))
        assertEquals(fact,row.getString("body"))
        fact+"[[S"+row.getInt("id")+"]]\n[[ANSWERED]]"
      }
    }
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text))
    assertEquals(2,replay.packets.size)
    val sent=replay.searches.single()
    assertEquals(site,sent.requiredSite)
    assertEquals(terms,sent.publicWords)
    assertEquals("site:$site $terms",sent.text)
    assertEquals(listOf(guide.url),replay.reads)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(fact+"<"+guide.url+">",route.takeAnswer(question,page,listOf(guide.url)))
  }

  @Test fun aNewSourceRenewsCorrectionOpportunityWithoutRenewingTheIoBudget(){
    val goal="核对火车站最晚的托运行李时间"
    val query=PublicSearch.planned(GoalStep("search","网页","Aster station baggage",goal,requireBody=true),goal)
    val route=SearchRoute.global()
    route.note(query.text,SearchRoute.Engine.PARALLEL)
    val entry=PublicHit("Station notice","https://aster.dev/desk","Closing time for the luggage office.")
    val replay=Replay()
    val budget=ModelResearch.Budget(listOf(query))
    replay.lookup={request->
      route.note(request.text,route.orderFor(request).first())
      listOf(entry).also(route::remember)
    }
    replay.load={q,rows->PublicPage(q.source,q.text,rows.map{it.copy(body="The luggage desk closes at 19:00 every day.")})}
    replay.decide={packet->
      val row=packet.row(entry)
      when(replay.packets.size){
        // Technical punctuation is legal in search text. Use an explicit URL and a private IP.
        1->search("station https://cabin.dev/path")
        2->search("Aster station 192.168.0.1")
        3->search("Aster rail left luggage")
        4->search("station https://cabin.dev/path")
        5->read(checkNotNull(row))
        else->use(checkNotNull(row))
      }
    }
    val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text))
    assertEquals("Aster rail left luggage",replay.searches.single().text)
    assertEquals(SearchRoute.Engine.EXA,route.orderFor(replay.searches.single()).first())
    assertEquals(listOf(entry.url),replay.reads)
    assertTrue(replay.packets.none{"cabin.dev" in it.toString() || "192.168.0.1" in it.toString()})
    assertEquals(AgentContext.MAX_REPLANS-2,budget.remaining())
    assertTrue(page.selectedByModel && page.verified)
  }

  @Test fun localPassagesAndNetworkReadsInOneDecisionDoNotSpendEachOthersCredit(){
    val goal="Compare the island ferry and mountain bus stops"
    val query=PublicSearch.planned(GoalStep("search","网页","Estuary visitor routes",goal,requireBody=true),goal)
    val local=PublicHit("Estuary tide guide","https://estuary.dev/transit","Ferry stops",
      body="Harbour route. ".repeat(240),remainingText="Water. ".repeat(1000)+"Ferry shuttle departs from Pier 12.")
    val other=PublicHit("Estuary bus guide","https://estuary.dev/bus","Bus stops.")
    for(offlineFirst in listOf(true,false)){
      val replay=Replay()
      replay.load={q,rows->PublicPage(q.source,q.text,rows.map{it.copy(body="Bus pickup moves to Gate 31.")})}
      val wire=mutableListOf<JSONObject>()
      val session=WebResearchSession({31L},{_,raw->
        val request=JSONObject(raw)
        wire.add(request)
        val observed=JSONObject(request.getString("input"))
        if(wire.size==1){
          val find=JSONObject(read(checkNotNull(observed.row(local)))).put("find","Ferry shuttle")
          val fetch=JSONObject(read(checkNotNull(observed.row(other))))
          JSONObject().put("nativeAction",true).put("nativeCalls",org.json.JSONArray(if(offlineFirst) listOf(find,fetch) else listOf(fetch,find)))
            .put("content","actions").toString()
        }else JSONObject().put("content","{}").toString()
      },{},ToolPause())
      val profile=JSONObject().put("id","fixture").put("model","test")
      replay.decide={packet->session.decide(profile,packet,{},{}){error("Unexpected fallback")}}
      val budget=ModelResearch.Budget(listOf(query))
      repeat(AgentContext.MAX_REPLANS-1){assertTrue(budget.Objective(query).claim())}
      try{
        ModelResearch(query,replay,budget,{true}){_,_->}.run(PublicPage(query.source,query.text,listOf(local,other)))
      }finally{session.close()}
      assertEquals(2,wire.size)
      val receipts=wire.last().getJSONArray("receipts")
      assertEquals(receipts.toString(),listOf(other.url),replay.reads)
      assertEquals(2,receipts.length())
      for(i in 0..1)assertEquals("returned",receipts.getJSONObject(i).getString("status"))
      val evidence=JSONObject(wire.last().getString("input"))
      val attempts=evidence.getJSONArray("attempts")
      val localCall=receipts.getJSONObject(if(offlineFirst)0 else 1)
      val networkCall=receipts.getJSONObject(if(offlineFirst)1 else 0)
      assertEquals("readMore",attempts.getJSONObject(localCall.getInt("from")).getString("tool"))
      assertTrue(attempts.getJSONObject(networkCall.getInt("from")).has("read"))
      assertTrue("Pier 12" in evidence.row(local)!!.getString("body"))
      assertTrue("Gate 31" in evidence.row(other)!!.getString("body"))
      assertEquals(0,budget.remaining())
      assertTrue(replay.searches.isEmpty())
    }
  }

  @Test fun aBatchOfLocatorsShowsEveryReadPassageToTheNextDecisionFromOneSnapshot(){
    val goal="Compare the ferry and bus stops from this guide"
    val query=PublicSearch.planned(GoalStep("search","网页","Estuary visitor guide",goal,requireBody=true),goal)
    val hit=PublicHit("Estuary guide","https://estuary.dev/transit","Outdated preview at Pier 99.")
    val ferry="Ferry shuttle departs from Pier 12."
    val bus="Bus pickup moves to Gate 31."
    val skipped="This paragraph was not requested."
    val padding="Forecast. ".repeat(1850)
    val text=padding+ferry+padding+skipped+padding+bus+padding
    for(terms in listOf(listOf("Ferry shuttle","Bus pickup"),listOf("Bus pickup","Ferry shuttle"))){
      val replay=Replay()
      replay.load={request,rows->
        PublicPage(request.source,request.text,rows.map{it.copy(body=text.take(3200),remainingText=text.drop(3200))})
      }
      val wire=mutableListOf<JSONObject>()
      val session=WebResearchSession({11L},{_,raw->
        val request=JSONObject(raw)
        wire.add(request)
        val row=checkNotNull(JSONObject(request.getString("input")).row(hit))
        if(wire.size==1){
          val calls=org.json.JSONArray(terms.map{term->JSONObject(read(row)).put("find",term)})
          JSONObject().put("nativeAction",true).put("nativeCalls",calls).put("content","actions").toString()
        }else JSONObject().put("content",use(row)).toString()
      },{},ToolPause())
      val profile=JSONObject().put("id","fixture").put("model","test")
      replay.decide={packet->session.decide(profile,packet,{},{}){error("Unexpected fallback")}}
      val page=try{replay.run(query,hit)}finally{session.close()}
      assertEquals(listOf(hit.url),replay.reads)
      assertTrue(replay.searches.isEmpty())
      assertEquals(2,wire.size)
      val receipts=wire.last().getJSONArray("receipts")
      assertEquals(2,receipts.length())
      for(i in 0..1)assertEquals("returned",receipts.getJSONObject(i).getString("status"))
      assertEquals(receipts.getJSONObject(0).getInt("until"),receipts.getJSONObject(1).getInt("from"))
      val observed=JSONObject(wire.last().getString("input"))
      assertTrue(observed.getInt("remaining")>0)
      val body=observed.row(hit)!!.getString("body")
      assertTrue("Missing ferry stop in $terms",ferry in body)
      assertTrue("Missing bus stop in $terms",bus in body)
      assertFalse(skipped in body || "Pier 99" in body)
      assertEquals(listOf(hit.url),page.hits.map{it.url})
    }
  }

  @Test fun firstReadAndFinalAnswerShareALatePassageWithoutAnExtraModelRound(){
    val goal="核对渡口夜间接驳车的上车地点"
    val query=PublicSearch.planned(GoalStep("search","网页","Estuary night shuttle",goal,requireBody=true),goal)
    val hit=PublicHit("Transit","https://estuary.dev/transit","Night shuttle uses platform 87.")
    val fact="The night shuttle now departs from platform 12 at the west entrance."
    val text="Early service. ".repeat(1560)+fact+" Timetable. ".repeat(855)
    for(specified in listOf(false,true)){
      val replay=Replay()
      replay.load={request,rows->
        assertEquals(query.text,request.text)
        PublicPage(request.source,request.text,rows.map{it.copy(body=text.take(3200),remainingText=text.drop(3200))})
      }
      replay.decide={packet->
        val row=checkNotNull(packet.row(hit))
        if(row.optBoolean("canRead")){
          val request=JSONObject(read(row))
          if(specified)request.put("find","night shuttle")
          request.toString()
        }else{
          assertTrue(fact in row.getString("body"))
          assertFalse("platform 87" in row.getString("body"))
          assertTrue(row.getBoolean("canReadMore"))
          assertEquals(1,row.getInt("passage"))
          JSONObject().put("use",org.json.JSONArray().put(JSONObject().put("id",row.getInt("id")).put("quote",fact))).toString()
        }
      }
      val page=replay.run(query,hit)
      assertTrue(page.verified && page.selectedByModel)
      assertEquals(2,replay.packets.size)
      assertEquals(listOf(hit.url),replay.reads)
      assertTrue(replay.searches.isEmpty())
      val final=page.forAnswer().render(1500)
      assertTrue(fact in final && hit.url in final && "platform 87" !in final)
    }
  }

  @Test fun aCitedPartialAnswerCanSearchForTheMissingFactAndDeliverBothSourcesOnce(){
    val question="查阅松果工坊的陶艺课报名方式和取件地点"
    val q=PublicSearch.planned(GoalStep("search","网页","Pinecone pottery classes",question,requireBody=true),question)
    val entry=PublicHit("Workshop registration","https://pinecone.dev/classes","Booking a pottery class.")
    val pickup=PublicHit("Collection guide","https://kiln.dev/collection","Collecting fired pottery.")
    val booking="陶艺课通过官网报名。"
    val collection="烧制完成后在工坊前台取件。"
    val terms="Pinecone pottery collection point"
    for(typed in listOf(false,true)){
      val route=SearchRoute.global().apply{remember(listOf(entry))}
      val replay=Replay()
      replay.lookup={listOf(pickup).also(route::remember)}
      replay.load={request,hits->PublicPage(request.source,request.text,hits.map{
        route.reading(it.url)
        it.copy(body=if(it.url==entry.url)booking else collection)
      })}
      replay.decide={packet->
        val first=packet.row(entry)!!
        assertTrue(packet.getBoolean("canFinish"))
        assertEquals(1,first.getInt("id"))
        assertEquals(booking,first.getString("body"))
        when(replay.packets.size){
          1->{
            val draft=booking+"[[S1]]\n取件地点待核实。"
            if(typed)JSONObject().put("finish",JSONObject().put("text",draft).put("complete",false)).toString()
            else draft+"\n[[PARTIAL]]"
          }
          2->{
            assertTrue(packet.getString("feedback").isNotBlank())
            assertTrue(packet.getBoolean("canQuery"))
            search(terms)
          }
          else->{
            val second=packet.row(pickup)!!
            assertEquals(collection,second.getString("body"))
            booking+"[[S"+first.getInt("id")+"]]\n"+collection+"[[S"+second.getInt("id")+"]]\n[[ANSWERED]]"
          }
        }
      }
      val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
      val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(entry)))
      val urls=listOf(entry.url,pickup.url)
      assertEquals(3,replay.packets.size)
      assertEquals(listOf(terms),replay.searches.map{it.text})
      assertEquals(urls,replay.reads)
      assertTrue(page.verified && page.selectedByModel)
      assertEquals(urls.toSet(),page.hits.map{it.url}.toSet())
      assertEquals(booking+"<"+entry.url+">\n"+collection+"<"+pickup.url+">",route.takeAnswer(question,page,urls))
      assertNull(route.takeAnswer(question,page,urls))
    }
  }

  @Test fun aMalformedActionBeforeACitedPartialAnswerStillAllowsReadingAnotherSource(){
    val question="查阅云雀录音机的录音格式和导出方法"
    val q=PublicSearch.planned(GoalStep("search","网页","Lark recorder manual",question,requireBody=true),question)
    val format=PublicHit("Audio format","https://lark.dev/format","Recording options.")
    val controls=PublicHit("Controls","https://lark.dev/controls","Button layout.")
    val export=PublicHit("Export guide","https://lark.dev/export","Saving a recording.")
    val rows=listOf(format,controls,export)
    val encoding="录音保存为 WAV 文件。"
    val transfer="通过数据线连接电脑导出录音。"
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    replay.load={request,hits->PublicPage(request.source,request.text,hits.map{
      route.reading(it.url)
      it.copy(body=when(it.url){format.url->encoding;export.url->transfer;else->"侧面按键调节音量。"})
    })}
    replay.decide={packet->
      val first=packet.row(format)!!
      val last=packet.row(export)!!
      assertEquals(encoding,first.getString("body"))
      when(replay.packets.size){
        1->"""{"tool":"read_source","source_id":"""
        2->{
          assertTrue(packet.getString("feedback").isNotBlank())
          assertTrue(packet.getBoolean("canFinish"))
          encoding+"[[S"+first.getInt("id")+"]]\n导出方法待核实。\n[[PARTIAL]]"
        }
        3->{
          assertTrue(packet.getString("feedback").isNotBlank())
          assertTrue(last.getBoolean("canRead"))
          read(last)
        }
        else->{
          assertEquals(transfer,last.getString("body"))
          encoding+"[[S"+first.getInt("id")+"]]\n"+transfer+"[[S"+last.getInt("id")+"]]\n[[ANSWERED]]"
        }
      }
    }
    val budget=ModelResearch.Budget(listOf(q),question,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,rows))
    val urls=listOf(format.url,export.url)
    assertEquals(4,replay.packets.size)
    assertTrue(replay.searches.isEmpty())
    assertEquals(rows.map{it.url},replay.reads)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(urls.toSet(),page.hits.map{it.url}.toSet())
    assertEquals(encoding+"<"+format.url+">\n"+transfer+"<"+export.url+">",route.takeAnswer(question,page,urls))
    assertNull(route.takeAnswer(question,page,urls))
  }

  @Test fun failedFollowUpKeepsOnlyAStillAuthorizedPartialFromTheSameEvidence(){
    val goal="核对展馆入口和行李寄存处"
    val q=PublicSearch.planned(GoalStep("search","网页","Oriole gallery access",goal,requireBody=true),goal)
    val hit=PublicHit("Gallery","https://oriole.dev/guide",body="从东门进入。")
    val partial=hit.body+"[[S1]]\n寄存处待核实。\n[[PARTIAL]]"
    val counts=listOf("service","context","blocked","changed","auth","missing").map{mode->
      val route=SearchRoute.global().apply{remember(listOf(hit));reading(hit.url)}
      val replay=Replay()
      replay.lookup={listOf(PublicHit("Storage","https://oriole.dev/storage","Locker information."))}
      replay.decide={when{
        replay.packets.size==1->partial
        replay.packets.size==2 && mode=="changed"->search("Oriole gallery lockers")
        else->{
          if(mode=="blocked")route.stop("oriole.dev",PublicLookup.Failure.DOCUMENT_RESTRICTED)
          throw PlanFailure(if(mode=="context" || mode=="auth")mode else "service")
        }
      }}
      val budget=ModelResearch.Budget(listOf(q),goal,answerReview=true)
      val result=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(hit)))
      assertTrue(replay.reads.isEmpty())
      assertEquals(if(mode=="changed")1 else 0,replay.searches.size)
      val urls=if(mode=="missing")emptyList() else listOf(hit.url)
      val answer=route.takeDelivery(goal,listOf(result),urls)
      if(answer!=null){
        assertFalse(answer.complete)
        assertTrue(answer.text.contains(hit.url))
        assertTrue(result.verified && result.selectedByModel)
      }
      assertNull(route.takeDelivery(goal,listOf(result),listOf(hit.url)))
      replay.packets.size to (answer!=null)
    }
    assertEquals(listOf(3 to true,2 to true,3 to false,4 to false,2 to false,3 to false),counts)
  }

  @Test fun aRepeatedPartialOrAnExplicitStopSettlesOnceWithoutBorrowingCompletionFromARead(){
    val goal="查阅画廊入口和寄存柜使用办法"
    val query=PublicSearch.planned(GoalStep("search","网页","Lyra gallery admission",goal,requireBody=true),goal)
    val entry=PublicHit("Admission","https://lyra.dev/visit",body="从北门进入。")
    val missing=entry.body+"[[S1]]\n寄存柜资料待核实。\n[[PARTIAL]]"
    for(stop in listOf(missing,"{}","""{"finish":{"complete":false,"text":"从北门进入。[[S1]]"}}""")){
      val route=SearchRoute.global().apply{remember(listOf(entry))}
      val replay=Replay()
      replay.decide={packet->
        if(replay.packets.size==1)missing else {
          assertFalse(packet.toString().contains("寄存柜资料待核实"))
          assertEquals("partial",packet.getJSONArray("attempts").let{it.getJSONObject(it.length()-1).getString("tool")})
          stop
        }
      }
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true,readWithDiscovery=true)
      val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,listOf(entry)))
      assertEquals(2,replay.packets.size)
      assertTrue(replay.searches.isEmpty() && replay.reads.isEmpty())
      assertEquals(AgentContext.MAX_REPLANS,budget.remaining())
      val answer=route.takeDelivery(goal,listOf(page),listOf(entry.url))!!
      assertFalse(answer.complete)
      assertTrue(answer.text.contains(entry.url))
      assertFalse(answer.text.contains("[[PARTIAL]]"))
      assertNull(route.takeDelivery(goal,listOf(page),listOf(entry.url)))
    }
  }

  @Test fun noActionLeftCanReturnACitedPartialButCannotTrustAnUnseenSource(){
    val goal="查阅画廊入口和寄存柜使用办法"
    val query=PublicSearch.planned(GoalStep("search","网页","Lyra gallery admission",goal,requireBody=true),goal)
    val entry=PublicHit("Admission","https://lyra.dev/visit",body="从北门进入。")
    for(id in listOf(1,99)){
      val route=SearchRoute.global().apply{remember(listOf(entry))}
      val replay=Replay()
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
      val owner=budget.Objective(query)
      repeat(AgentContext.MAX_REPLANS){assertTrue(owner.claim())}
      replay.decide={packet->
        assertFalse(WebTools.hasAction(packet))
        entry.body+"[[S$id]]\n[[PARTIAL]]"
      }
      val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,listOf(entry)))
      assertEquals(1,replay.packets.size)
      val reply=route.takeDelivery(goal,listOf(page),listOf(entry.url))
      if(id==1)assertEquals(false,reply?.complete) else assertNull(reply)
    }
  }

  @Test fun aDisputedClaimGetsOneCorrectionThenOnlyItsCheckedPartialCanBeDelivered(){
    val goal="Check the gallery entrance and locker fee"
    val query=PublicSearch.planned(GoalStep("search","网页","Lyra gallery admission",goal,requireBody=true),goal)
    val entry=PublicHit("Gallery","https://lyra.dev/visit",body="Enter at gate 3. Lockers cost 8.")
    val first="Enter at gate 3.[[S1]]"
    val disputed="$first\nLockers cost 9876.[[S1]]\n[[ANSWERED]]"
    for(mode in listOf("spent","repeat","correct","closed","missingReceipt")){
      val route=SearchRoute.global().apply{remember(listOf(entry));reading(entry.url)}
      val replay=Replay()
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
      if(mode=="spent")repeat(AgentContext.MAX_REPLANS){assertTrue(budget.Objective(query).claim())}
      replay.decide={packet->
        assertTrue(packet.optBoolean("canFinish"))
        if(replay.packets.size==1)disputed else {
          assertTrue(packet.optString("feedback").isNotBlank())
          assertFalse("9876" in packet.toString())
          if(mode=="closed")route.stop("lyra.dev",PublicLookup.Failure.DOCUMENT_RESTRICTED)
          if(mode=="correct")disputed.replace("9876","8") else disputed
        }
      }
      val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,listOf(entry)))
      assertEquals(mode,if(mode=="spent")1 else 2,replay.packets.size)
      assertTrue(replay.reads.isEmpty() && replay.searches.isEmpty())
      val urls=if(mode=="missingReceipt")emptyList() else listOf(entry.url)
      val reply=route.takeDelivery(goal,listOf(page),urls)
      if(mode=="closed" || mode=="missingReceipt")assertNull(mode,reply) else{
        assertTrue(page.verified && page.selectedByModel)
        val delivered=checkNotNull(reply)
        assertEquals(mode=="correct",delivered.complete)
        assertTrue(delivered.text.startsWith("Enter at gate 3.<"+entry.url+">"))
        assertFalse("[[" in delivered.text)
        if(mode=="correct")assertTrue(delivered.text.endsWith("Lockers cost 8.<"+entry.url+">"))
        else assertTrue(delivered.text.endsWith("Lockers cost 9876.（引用未核实）"))
      }
      assertNull(route.takeDelivery(goal,listOf(page),listOf(entry.url)))
    }
  }

  @Test fun untrustedOrUnmarkedRepliesCannotBeSavedAsCitedPartials(){
    val goal="Check the ferry hours and fare"
    val query=PublicSearch.planned(GoalStep("search","网页","Meridian ferry hours",goal,requireBody=true),goal)
    val guide=PublicHit("Guide","https://meridian.dev/guide",body="Service starts at 7.")
    val preview=PublicHit("Prices","https://meridian.dev/fares","Fare information")
    val good="Service starts at 7.[[S1]]"
    val bad="Tickets cost 9876.[[S1]]"
    val marked="$good\n$bad\n[[ANSWERED]]"
    for(mode in listOf("unknown","preview","noRead","copy","unmarked","partial","onlyBad","bare","legacy")){
      val hit=guide.copy(extracted=mode=="copy")
      val rows=if(mode=="preview")listOf(hit,preview) else listOf(hit)
      val route=SearchRoute.global().apply{remember(rows);if(mode!="noRead")reading(hit.url)}
      val replay=Replay()
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
      repeat(AgentContext.MAX_REPLANS){assertTrue(budget.Objective(query).claim())}
      replay.decide={when(mode){
        "unknown"->marked.replace(bad,bad.replace("S1","S99"))
        "preview"->marked.replace(bad,bad.replace("S1","S2"))
        "unmarked"->"$good\n$bad"
        "partial"->marked.replace("ANSWERED","PARTIAL")
        "onlyBad"->"$bad\n[[ANSWERED]]"
        "bare"->marked.replace(good,"[[S1]]")
        "legacy"->marked.replace("S1","A1")
        else->marked
      }}
      val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,rows))
      assertEquals(mode,1,replay.packets.size)
      assertNull(mode,route.takeDelivery(goal,listOf(page),rows.map{it.url}))
    }
  }

  @Test fun aRestrictedFirstBatchLetsAnIndependentPublisherSupplyTextBeforeTheFirstDecision(){
    val goal="查阅石桥导览团的集合地点"
    val query=PublicSearch.planned(GoalStep("search","网页","Stone bridge tour meeting point",goal,requireBody=true),goal)
    val first=PublicHit("Walking tours","https://paths.dev/walk","Tour guide.")
    val second=PublicHit("Excursions","https://outings.dev/bridge","Bridge tours.")
    val sibling=PublicHit("Other guide","https://paths.dev/guide","Meeting points.")
    val third=PublicHit("Visitor notice","https://bulletin.dev/meeting","Tour assembly.")
    val rows=listOf(first,second,sibling,third)
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    val batches=mutableListOf<List<String>>()
    val fact="导览团在石桥北端的钟楼前集合。"
    replay.load={request,picks->
      batches+=picks.map{it.url}
      picks.forEach{route.reading(it.url)}
      if(batches.size==1){
        val issue=PublicLookup.Failure.DOCUMENT_RESTRICTED
        picks.forEach{route.stoppedDocuments[java.net.URI(it.url).host]=issue}
        PublicPage(request.source,request.text,picks,issue.description,readIssues=picks.associate{it.url to issue})
      }else PublicPage(request.source,request.text,picks.map{it.copy(body=fact)})
    }
    replay.decide={packet->
      assertEquals(listOf(listOf(first.url,second.url),listOf(third.url)),batches)
      val row=packet.row(third)!!
      assertEquals(fact,row.getString("body"))
      use(row)
    }
    val budget=ModelResearch.Budget(listOf(query),goal,readWithDiscovery=true)
    val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,rows))
    assertEquals(1,replay.packets.size)
    assertTrue(replay.searches.isEmpty())
    assertEquals(listOf(first.url,second.url,third.url),replay.reads)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(third.url,page.hits.single().url)
    assertEquals(fact,page.hits.single().body)
  }

  @Test fun restrictedPublishersWithoutANewOriginDoNotTriggerAnotherRead(){
    val goal="查阅山谷营地的行李寄存规则"
    val query=PublicSearch.planned(GoalStep("search","网页","Valley campground luggage storage",goal,requireBody=true),goal)
    val rows=listOf("https://camp.dev/visit","https://trails.dev/store","https://camp.dev/faq","https://trails.dev/bags")
      .mapIndexed{i,url->PublicHit("Camp guide $i",url,"Luggage storage.")}
    val route=SearchRoute.global().apply{remember(rows)}
    val replay=Replay()
    replay.load={request,picks->
      val issue=PublicLookup.Failure.DOCUMENT_RESTRICTED
      picks.forEach{
        route.reading(it.url)
        route.stoppedDocuments[java.net.URI(it.url).host]=issue
      }
      PublicPage(request.source,request.text,picks,issue.description,readIssues=picks.associate{it.url to issue})
    }
    val budget=ModelResearch.Budget(listOf(query),goal,readWithDiscovery=true)
    val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,rows))
    assertEquals(rows.take(2).map{it.url},replay.reads)
    assertTrue(replay.searches.isEmpty())
    assertFalse(page.hasReadableContent || page.verified || page.selectedByModel || page.answerSupported)
  }

  @Test fun anExplicitContinuationOfAnOpenQuestionCanDeliverOnceFromNewEvidence(){
    val previous="查阅公园夜间预约说明"
    val update="我是问参观天文台要预约吗"
    val step=GoalStep("search","网页","Observatory booking","核实公园夜间参观天文台的预约条件",requireBody=true)
    val prior=ResearchFollowUp.Read(previous,"stale search terms",update,unresolved=true,ownerOnly=true)
    val old=prior.forPlan(GoalPlan(listOf(step)))
    assertNull(old.answerQuestion())
    val continuation=prior.forPlan(GoalPlan(listOf(step),continues=true))
    assertTrue(continuation.unresolved)
    assertEquals(update,continuation.answerQuestion())
    val q=PublicSearch.planned(step,update)
    val item=PublicHit("Observatory","https://park.dev/dark","Booking a visit.")
    val route=SearchRoute.global().apply{remember(listOf(item))}
    val replay=Replay()
    replay.load={query,picks->PublicPage(query.source,query.text,picks.map{it.copy(body="天文台夜场须预约。")})}
    replay.decide={packet->
      assertEquals(update,packet.getString("userQuestion"))
      assertEquals(previous,packet.getString("previousQuestion"))
      assertTrue(packet.getBoolean("resume"))
      assertTrue(packet.getBoolean("canFinish"))
      assertFalse(packet.toString().contains("stale search terms"))
      "天文台夜场须预约。[[S1]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(q),update,continuation,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,listOf(item)))
    assertEquals(1,replay.packets.size)
    assertTrue(route.takeDelivery(update,listOf(page),listOf(item.url))!!.complete)
    assertNull(prior.answerQuestion())
  }

  @Test fun aDottedFollowUpCanDeliverFromTheApprovedGoalWithoutSendingTheWholeQuestion(){
    val previous="查阅拼图工具的画布保存方式"
    val chosen="Mosaic.Canvas.Export"
    val unused="Mosaic.Canvas.Preview"
    val update="我说的是 $chosen 和 $unused 中的前者，请核实默认的导出格式"
    val step=GoalStep("search","网页",chosen+" output format","核实 "+chosen+" 的默认导出格式",requireBody=true)
    val prior=ResearchFollowUp.Read(previous,"old canvas lookup",update,unresolved=true,ownerOnly=true)
    val continuation=prior.forPlan(GoalPlan(listOf(step),continues=true))
    assertNull(prior.answerQuestion())
    assertEquals(update,continuation.answerQuestion())
    val query=PublicSearch.planned(step,update)
    assertTrue(query.siteAllowed() && query.canSwitchIndex)
    assertEquals(step.value,query.publicWords)
    val item=PublicHit("Canvas reference","https://manual.dev/canvas/export","Output formats.")
    val fact="画布默认导出为 PNG 图片。"
    val route=SearchRoute.global().apply{remember(listOf(item))}
    val replay=Replay()
    replay.load={request,picks->
      picks.forEach{route.reading(it.url)}
      PublicPage(request.source,request.text,picks.map{it.copy(body=fact)})
    }
    replay.decide={packet->
      assertEquals(step.objective,packet.getString("goal"))
      assertEquals(step.value,packet.getString("query"))
      assertFalse(packet.has("userQuestion") || packet.has("previousQuestion"))
      for(hidden in listOf(update,unused,previous,"old canvas lookup"))assertFalse(hidden in packet.toString())
      assertTrue(packet.getBoolean("canFinish"))
      val row=packet.row(item)!!
      assertEquals(fact,row.getString("body"))
      fact+"[[S"+row.getInt("id")+"]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(query),update,continuation,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(query,replay,budget,{true},route){_,_->}.run(PublicPage(query.source,query.text,listOf(item)))
    assertEquals(listOf(item.url),replay.reads)
    assertTrue(replay.searches.isEmpty())
    assertEquals(1,replay.packets.size)
    assertTrue(page.verified && page.selectedByModel)
    val answer=route.takeDelivery(update,listOf(page),listOf(item.url))!!
    assertTrue(answer.complete)
    assertEquals(fact+"<"+item.url+">",answer.text)
    assertNull(route.takeDelivery(update,listOf(page),listOf(item.url)))
  }

  @Test fun aDottedSymbolCannotAuthorizeBindingAnEmailOrDocumentPathToTheAnswer(){
    val step=GoalStep("search","网页","Mosaic.Canvas.Export output format","核实 Mosaic.Canvas.Export 的默认导出格式",requireBody=true)
    val plan=GoalPlan(listOf(step),continues=true)
    for(address in listOf("reader@studio.dev","https://studio.dev/drafts/sketch","studio.dev/drafts/sketch")){
      val update="请核实 Mosaic.Canvas.Export 的默认格式，相关资料在 $address"
      val prior=ResearchFollowUp.Read("查阅拼图工具的画布保存方式","canvas reference",update,unresolved=true,ownerOnly=true)
      assertNull(address,prior.forPlan(plan).answerQuestion())
    }
  }

  private fun citedFollowUp(prompt:String,terms:String,source:PublicHit,update:String):ResearchFollowUp.Read{
    val query=PublicSearch.planned(GoalStep("search","网页",terms,prompt,requireBody=true),prompt)
    val route=SearchRoute.global().apply{
      note(query.text,SearchRoute.Engine.PARALLEL)
      remember(listOf(source.copy(body="")))
      reading(source.url)
    }
    val page=PublicPage(query.source,query.text,listOf(source),selectedByModel=true)
    val trace=RunTrace().apply{page(page)}
    val turn=JSONObject().put("prompt",prompt).put("completed",true).put("activity",trace.snapshot())
      .put("text",source.body+"<"+source.url+">")
    SourceCitations.attach(turn)
    assertEquals("body",turn.getJSONArray("citations").getJSONObject(0).getString("kind"))
    val handle=checkNotNull(ResearchFollowUp.remember(turn,"thread","model",100,query,route,page=page))
    return checkNotNull(handle.next(turn,"thread","model",101,update))
  }

  @Test fun aRevisitedCitationCanAnswerAfterOneFreshReadWithoutSearchingAgain(){
    for(question in listOf("再查一下雨天在哪里集合","现在换成下雨天，还是刚才那篇原文，在哪里集合？",
        "刚刚提到的展馆，下雨天在哪里集合？"))revisitMeetingPoint(question)
  }

  private fun revisitMeetingPoint(question:String){
    val guide=PublicHit("Garden tour guide","https://heather.dev/tours","Tour meeting points.","晴天在喷泉前集合。")
    val continuation=citedFollowUp("石楠园导览在哪里集合","Heather garden tours",guide,question)
    val step=GoalStep("search","网页","Heather garden rain meeting point",
      "核实石楠园导览雨天的集合地点",requireBody=true,revisit=listOf(1))
    val q=PublicSearch.planned(step,question)
    val route=SearchRoute.global()
    val first=checkNotNull(continuation.reopen(step.revisit,q,route))
    assertEquals(PublicHit(guide.label,guide.url),first.hits.single())
    assertFalse(first.verified || route.hasRead(guide.url))
    val fresh="雨天在温室入口集合。"
    val replay=Replay()
    replay.load={request,picks->
      assertEquals(first.hits,picks)
      picks.forEach{route.reading(it.url)}
      PublicPage(request.source,request.text,picks.map{it.copy(body=fresh)})
    }
    replay.decide={packet->
      assertTrue(packet.getBoolean("canFinish"))
      assertFalse(guide.body in packet.toString() || guide.snippet in packet.toString())
      val row=packet.row(guide)!!
      assertEquals(fresh,row.getString("body"))
      fresh+"[[S"+row.getInt("id")+"]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(q),question,continuation,answerReview=true,readWithDiscovery=true)
    assertTrue(question,budget.reviewInAnswer)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(first)
    assertTrue(replay.searches.isEmpty())
    assertEquals(listOf(guide.url),replay.reads)
    assertEquals(1,replay.packets.size)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(fresh,page.hits.single().body)
    assertEquals(fresh+"<"+guide.url+">",route.takeAnswer(question,page,listOf(guide.url)))
    assertNull(route.takeAnswer(question,page,listOf(guide.url)))
  }

  @Test fun aFailedRevisitUsesThePlannedQueryAndOnlyTheReplacementBodyCanAnswer(){
    val question="再核实一下怎么切换到静音模式"
    val manual=PublicHit("Projector manual","https://beam.dev/manual","Remote control.","长按音量键进入静音模式。")
    val continuation=citedFollowUp("查阅星光投影仪的遥控器用法","Starlight projector remote",manual,question)
    val step=GoalStep("search","网页","Starlight projector mute button",
      "查阅星光投影仪切换静音模式的方法",requireBody=true,revisit=listOf(1))
    val q=PublicSearch.planned(step,question)
    val route=SearchRoute.global()
    val first=checkNotNull(continuation.reopen(step.revisit,q,route))
    assertFalse(first.hasReadableContent || first.verified)
    val replacement=PublicHit("Remote shortcuts","https://optics.dev/controls","Sound controls.")
    val fact="按遥控器上的扬声器键即可静音。"
    val replay=Replay()
    replay.lookup={request->
      assertEquals(listOf(manual.url),replay.reads)
      route.note(request.text,SearchRoute.Engine.PARALLEL)
      listOf(replacement).also(route::remember)
    }
    replay.load={request,picks->
      val hit=picks.single()
      assertTrue(hit.body.isBlank())
      route.reading(hit.url)
      if(hit.url==manual.url){
        val issue=PublicLookup.Failure.DOCUMENT_TIMEOUT
        PublicPage(request.source,request.text,picks,issue.description,readIssues=mapOf(hit.url to issue))
      }else PublicPage(request.source,request.text,listOf(hit.copy(body=fact)))
    }
    replay.decide={packet->
      assertFalse(manual.body in packet.toString() || manual.snippet in packet.toString())
      assertTrue(packet.row(manual)?.optString("body").isNullOrBlank())
      val row=packet.row(replacement)!!
      assertEquals(fact,row.getString("body"))
      assertTrue(packet.getBoolean("canFinish"))
      fact+"[[S"+row.getInt("id")+"]]\n[[ANSWERED]]"
    }
    val budget=ModelResearch.Budget(listOf(q),question,continuation,answerReview=true,readWithDiscovery=true)
    val page=ModelResearch(q,replay,budget,{true},route){_,_->}.run(first)
    assertEquals(listOf(q),replay.searches)
    assertEquals(listOf(manual.url,replacement.url),replay.reads)
    assertEquals(1,replay.packets.size)
    assertTrue(page.verified && page.selectedByModel)
    assertEquals(replacement.url,page.hits.single().url)
    assertEquals(fact,page.hits.single().body)
    assertEquals(fact+"<"+replacement.url+">",route.takeAnswer(question,page,listOf(replacement.url)))
  }
}
