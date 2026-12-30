package app.kivio.agent

import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebToolSessionTest {
  private val question="查找两个场馆的入场方式，分别说明"
  private val queries=listOf("North entry","South entry").map{
    PublicSearch.planned(GoalStep("search","网页",it,question,requireBody=true),question)
  }
  private val hits=listOf(PublicHit("North","https://north.dev/manual","Entry instructions"),
    PublicHit("South","https://south.dev/manual","Entry instructions"))
  private val alt=PublicHit("Details","https://south.dev/details","Entry information")
  private val answer="""{"finish":{"text":"北馆凭票入场。[[S1]] 南馆预约入场。[[S2]]","complete":true}}"""
  private val partial="北馆凭票入场。[[S1]] 南馆的入场方式尚未核实。\n[[PARTIAL]]"

  private fun exercise(retry:Boolean=false,single:Boolean=false,gap:Boolean=false,
      check:(SearchRoute,List<PublicPage>,WebToolSession)->Unit){
    val route=SearchRoute.global().apply{remember(hits+alt)}
    val reads=ConcurrentLinkedQueue<String>()
    val engine=object:TaskResearch.Engine{
      override fun review(input:String):String=error("independent review")
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> =error("repeated search")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        val hit=hits.single()
        reads+=hit.url
        val body=when(hit.label){
          "North"->"北馆凭票入场。"
          "South"->if(retry)"南馆入场信息请见详情。" else "南馆预约入场。"
          else->"南馆预约入场。"
        }
        return PublicPage(query.source,query.text,listOf(hit.copy(body=body)))
      }
      override fun cancel(){}
    }
    var calls=0
    val session=WebToolSession(queries,question){text,_->
      calls++
      assertTrue(text.toByteArray().size<=24000)
      val packet=JSONObject(text)
      val rows=packet.getJSONArray("observations")
      assertEquals(2,rows.length())
      assertTrue(packet.getBoolean("canFinish"))
      if(gap && calls==1)partial
      else if(retry && calls==(if(gap)2 else 1)){
        if(gap){
          assertTrue(packet.getString("feedback").isNotBlank())
          assertEquals("S1",packet.getJSONArray("partial").getString(0))
          assertFalse(text.contains("入场方式尚未核实"))
        }
        val items=rows.getJSONObject(1).getJSONArray("sources")
        val id=(0 until items.length()).map{items.getJSONObject(it)}.single{it.optString("title")=="Details"}.getInt("id")
        if(single)"""{"tool":"read_source","slot":2,"source_id":$id}"""
        else """{"actions":{"2":{"tool":"read_source","source_id":$id}}}"""
      }else{
        assertFalse(packet.has("feedback"))
        val items=rows.getJSONObject(1).getJSONArray("sources")
        val cite=(0 until items.length()).map{items.getJSONObject(it)}
          .single{"预约" in it.optString("body")}.getString("cite")
        if(retry)answer.replace("S2",cite) else "北馆凭票入场。[[S1]] 南馆预约入场。[[$cite]]\n[[ANSWERED]]"
      }
    }
    val budget=ModelResearch.Budget(queries,question,readWithDiscovery=true).also{it.session=session}
    val pool=Executors.newFixedThreadPool(2)
    val pages=try{
      queries.mapIndexed{i,q->pool.submit<PublicPage>{
        val entries=if(i==1 && retry)listOf(hits[i],alt) else listOf(hits[i])
        try{ModelResearch(q,engine,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,entries))}
        finally{session.done(i)}
      }}.map{it.get(5,TimeUnit.SECONDS)}
    }finally{session.cancel();pool.shutdownNow()}
    assertEquals(when{gap->3;retry->2;else->1},calls)
    assertEquals((hits+if(retry)listOf(alt) else emptyList()).map{it.url}.sorted(),reads.sorted())
    assertTrue(pages.all{it.selectedByModel && it.verified})
    check(route,pages,session)
  }

  @Test fun bothToolsCanDeliverInOneRoundAndOnlyAgainstBothReceipts()=exercise{route,pages,session->
    val urls=hits.map{it.url}
    session.publish(route,pages)
    val text=route.takeAnswer(question,pages,urls)!!
    assertTrue(urls.all{text.contains(it)})
    assertNull(route.takeAnswer(question,pages,urls))
    session.publish(route,pages)
    assertNull(route.takeAnswer(question,pages,urls.take(1)))
    session.publish(route,pages.reversed())
    assertNull(route.takeAnswer(question,pages.reversed(),urls))
    session.publish(route,pages)
    assertNull(route.takeAnswer("another question",pages,urls))
  }

  @Test fun oneNativeCallReusesTheOtherObservationWithoutRepair()=exercise(true,true){route,pages,session->
    session.publish(route,pages)
    assertNotNull(route.takeAnswer(question,pages,pages.flatMap{it.hits}.map{it.url}))
  }

  @Test fun aToolArrayIsValidatedInFullBeforeEitherSlotReceivesAnAction(){
    val read="""{"tool":"read_source","slot":1,"source_id":7}"""
    val search="""{"tool":"search_web","slot":2,"query":"South entrance"}"""
    val bad=listOf(read,read.replace(":1,",":2,"),search.replace(":2,",":3,"),
      search.replace(":2,",":\"2\","),search.replace("\"slot\":2,",""),
      search.replace("search_web","other"),search.replace("South entrance","a@private.dev"),
      """{"slot":2,"use":[7]}""","null")
    val replies=bad.map{"[$read,$it]"}+listOf("[]","[$read]$search","$read$search",
      "```json\n[$read,$search]\n```","[$read,/* text */$search]","[$read,$search,]",
      "[$read,$search] text","[$search, $read]")
    var turn=0
    val session=WebToolSession(queries,question){_,rule->
      if(turn>0)assertTrue("完整数组" in rule && "单个工具对象" in rule)
      replies[turn++]
    }
    val pool=Executors.newFixedThreadPool(2)
    try{
      for(i in replies.indices){
        val steps=queries.mapIndexed{index,q->pool.submit<String>{
          val packet=if(index==0)"""{"sources":[{"id":7,"canRead":true}]}"""
            else """{"remaining":2,"canQuery":true,"sources":[]}"""
          session.step(q,packet,emptyMap())
        }}.map{it.get(4,TimeUnit.SECONDS)}
        if(i<replies.lastIndex)assertEquals(replies[i],listOf("",""),steps)
        else{
          val actions=steps.map{JSONObject(it)}
          assertTrue(actions.none{it.has("slot")})
          assertEquals(7,actions.first().getInt("source_id"))
          assertEquals("South entrance",actions.last().getString("query"))
        }
      }
      assertEquals(replies.size,turn)
    }finally{session.cancel();pool.shutdownNow()}
  }

  @Test fun evenASingleArrayItemNeedsAnExplicitActiveSlot(){
    val action="""{"tool":"read_source","source_id":7}"""
    val replies=listOf("[$action]", """[{"tool":"read_source","slot":1,"source_id":7}]""",
      """[{"tool":"read_source","slot":2,"source_id":7}]""").iterator()
    val session=WebToolSession(queries,question){_,_->replies.next()}
    session.done(0)
    fun step()=session.step(queries.last(),"""{"sources":[{"id":7,"canRead":true}]}""",emptyMap())
    assertEquals("",step())
    assertEquals("",step())
    assertEquals(7,JSONObject(step()).getInt("source_id"))
  }

  @Test fun openingAMissingDetailDoesNotRepeatASiblingRead()=exercise(true){route,pages,session->
    session.publish(route,pages)
    val text=route.takeAnswer(question,pages,listOf(hits.first().url,alt.url))!!
    assertTrue(text.contains(alt.url))
    assertFalse(text.contains(hits.last().url))
  }

  @Test fun aPartialAnswerKeepsBothReadersUntilTheMissingDetailArrives()=exercise(retry=true,gap=true){route,pages,session->
    session.publish(route,pages)
    val delivery=route.takeDelivery(question,pages,listOf(hits.first().url,alt.url))!!
    assertTrue(delivery.complete)
    assertTrue(delivery.text.contains(alt.url))
    assertFalse(delivery.text.contains("尚未核实"))
  }

  private fun selectFirst(request:List<PublicLookup.Query>,session:WebToolSession,canAct:Boolean=false):List<PublicPage>{
    val packet="""{"sources":[{"id":1,"body":"北馆凭票入场。"}]}"""
    val other="""{"remaining":1,"canQuery":$canAct,"sources":[]}"""
    val pool=Executors.newFixedThreadPool(2)
    val first=hits[0].copy(body="北馆凭票入场。")
    try{
      val steps=request.mapIndexed{i,q->pool.submit<String>{
        session.step(q,if(i==0)packet else other,if(i==0)mapOf(1 to first) else emptyMap())
      }}
      assertEquals("""{"use":[1]}""",steps.first().get(4,TimeUnit.SECONDS))
      assertEquals("{}",steps.last().get(4,TimeUnit.SECONDS))
    }finally{session.cancel();pool.shutdownNow()}
    return listOf(PublicPage("网页",request.first().text,listOf(first),selectedByModel=true),
      PublicPage("网页",request.last().text,unavailable="unavailable"))
  }

  @Test fun partialResultsUseOneGapDecisionOnlyIfAToolIsAvailableAndRequireTheirReceipt(){
    val request=queries.mapIndexed{i,q->q.copy(objective="Question $i")}
    val revised="""{"finish":{"text":"北馆凭票入场。[[S1]] 南馆暂缺依据。","complete":false}}"""
    for(next in listOf(null,revised,"""{"actions":{}}""")){
      var calls=0
      val session=WebToolSession(request,question){input,_->
        calls++
        assertEquals(calls==2,JSONObject(input).has("feedback"))
        if(calls==1)partial else checkNotNull(next)
      }
      val pages=selectFirst(request,session,next!=null)
      assertEquals(if(next==null)1 else 2,calls)
      val route=SearchRoute.global()
      val urls=listOf(hits.first().url)
      session.publish(route,pages)
      assertNull(route.takeDelivery(question,pages,emptyList()))
      session.publish(route,pages)
      assertNull(route.takeAnswer(question,pages,urls))
      session.publish(route,pages)
      val delivery=route.takeDelivery(question,pages,urls)!!
      assertFalse(delivery.complete)
      assertTrue(delivery.text.contains(urls.single()))
      assertTrue(delivery.text.contains(if(next==revised)"暂缺依据" else "尚未核实"))
      assertFalse(delivery.text.contains("[[PARTIAL]]"))
    }
  }

  @Test fun oneSelectedSourceCanReplaceAnotherAttemptOnlyForTheSameObjective(){
    for(distinct in listOf(true,false)){
      val request=if(distinct)queries.mapIndexed{i,q->q.copy(objective="Question $i")} else queries
      val session=WebToolSession(request,question){input,_->
        assertEquals(question,JSONObject(input).getString("goal"))
        """{"finish":{"text":"北馆凭票入场。[[S1]]","complete":true}}"""
      }
      val pages=selectFirst(request,session)
      val route=SearchRoute.global()
      session.publish(route,pages)
      assertEquals(!distinct,route.takeAnswer(question,pages,listOf(hits.first().url))!=null)
    }
  }

  @Test fun aRetiredSearchLeavesTheLiveSlotAndItsReceiptInChargeOfDelivery(){
    val hit=hits.first().copy(body="北馆凭票入场。")
    val packet="""{"sources":[{"id":7,"body":"北馆凭票入场。"}]}"""
    val complete="北馆凭票入场。[[S1]]\n[[ANSWERED]]"
    for((distinct,reply) in listOf(false to complete,true to complete,true to partial)){
      val goal=if(distinct)question else "查找北馆的入场方式"
      val request=listOf(if(distinct)"South entry" else "North tickets","North entry").map{term->
        val objective=if(!distinct)goal else if(term=="South entry")"南馆入场方式" else "北馆入场方式"
        PublicSearch.planned(GoalStep("search","网页",term,objective,requireBody=true),goal)
      }
      var calls=0
      val session=WebToolSession(request,goal){input,_->
        calls++
        val turn=JSONObject(input)
        assertEquals(goal,turn.getString("goal"))
        assertTrue(turn.getBoolean("canFinish"))
        val rows=turn.getJSONArray("observations")
        assertEquals(1,rows.length())
        assertEquals(2,rows.getJSONObject(0).getInt("slot"))
        reply
      }
      session.done(0)
      val action=session.step(request.last(),packet,mapOf(7 to hit))
      session.done(1)
      assertEquals(1,calls)
      val route=SearchRoute.global()
      val failed=PublicPage("网页",request.first().text,unavailable="unavailable")
      val selected=PublicPage("网页",request.last().text,listOf(hit),selectedByModel=true)
      fun delivery(page:PublicPage=failed,url:String=hit.url):SearchRoute.Delivery?{
        val pages=listOf(page,selected)
        session.publish(route,pages)
        return route.takeDelivery(goal,pages,listOf(url))
      }
      assertNull(delivery(url=alt.url))
      assertNull(delivery(failed.copy(requestBlocked=true)))
      assertNull(delivery(failed.copy(requiredSite="other.dev")))
      if(distinct && reply==complete)assertNull(delivery())
      else{
        assertEquals("""{"use":[7]}""",action)
        val result=checkNotNull(delivery())
        assertEquals(reply==complete,result.complete)
        assertTrue(hit.url in result.text)
        if(distinct)assertTrue("尚未核实" in result.text)
      }
    }
  }

  @Test fun aRetiredSearchCannotTurnEvidenceSelectionIntoAPrivateAnswer(){
    val session=WebToolSession(queries,null){input,_->
      val turn=JSONObject(input)
      assertFalse(turn.has("goal"))
      assertFalse(turn.getBoolean("canFinish"))
      """{"actions":{"2":{"use":[7]}}}"""
    }
    session.done(0)
    val action=session.step(queries.last(),"""{"sources":[{"id":7,"body":"南馆预约入场。"}]}""",
      mapOf(7 to hits.last().copy(body="南馆预约入场。")))
    assertEquals("""{"use":[7]}""",action)
  }

  @Test fun unrecognizedSlotOrMissingCitationCannotExecuteOrClaimSuccess(){
    for(response in listOf("""{"actions":{"3":{"tool":"read_source","source_id":1}}}""",
        "缺少出处。\n[[PARTIAL]]",partial.replace("S1","S9"),
        """{"finish":{"text":"unsupported [[S9]]","complete":false}}""",
        """{"finish":{"text":"evidence [[S1]]","complete":"false"}}""",
        """{"finish":{"text":"unsupported [[S9]]","complete":true}}""")){
      val session=WebToolSession(queries,question){_,_->response}
      val packet="""{"sources":[{"id":1,"body":"evidence"}]}"""
      val pool=Executors.newFixedThreadPool(2)
      try{
        val results=queries.mapIndexed{i,q->pool.submit<String>{
          try{session.step(q,packet,mapOf(1 to hits[i].copy(body="evidence")))}finally{session.done(i)}
        }}
        results.forEach{assertEquals("",it.get(4,TimeUnit.SECONDS))}
      }finally{session.cancel();pool.shutdownNow()}
    }
  }

  @Test fun aMalformedBatchIsCorrectedTogetherEvenWhenOnlyOneReaderAdvanced(){
    val route=SearchRoute.global().apply{remember(hits+alt)}
    val reads=ConcurrentLinkedQueue<String>()
    val engine=object:TaskResearch.Engine{
      override fun review(input:String):String=error("independent decision")
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> =error("unnecessary search")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=
        PublicPage(query.source,query.text,hits.map{
          reads+=it.url
          route.reading(it.url)
          it.copy(body="Entry by appointment.")
        })
      override fun cancel(){}
    }
    var calls=0
    val session=WebToolSession(queries,question){text,_->
      val rows=JSONObject(text).getJSONArray("observations")
      assertEquals(2,rows.length())
      when(++calls){
        1,3->"""{"actions":"""
        2->{
          val visible=rows.getJSONObject(1).getJSONArray("sources")
          val id=(0 until visible.length()).map{visible.getJSONObject(it)}
            .single{it.optString("title")==alt.label}.getInt("id")
          """{"tool":"read_source","slot":2,"source_id":$id}"""
        }
        else->error("an orphaned reader must not receive a new decision")
      }
    }
    val budget=ModelResearch.Budget(queries,question,readWithDiscovery=true).also{it.session=session}
    val pool=Executors.newFixedThreadPool(2)
    val pages=try{
      queries.mapIndexed{i,q->pool.submit<PublicPage>{
        val rows=if(i==1)listOf(hits[i],alt) else listOf(hits[i])
        try{ModelResearch(q,engine,budget,{true},route){_,_->}.run(PublicPage(q.source,q.text,rows))}
        finally{session.done(i)}
      }}.map{it.get(5,TimeUnit.SECONDS)}
    }finally{session.cancel();pool.shutdownNow()}
    assertEquals(3,calls)
    assertEquals((hits+alt).map{it.url}.sorted(),reads.sorted())
    assertTrue(pages.all{it.hasReadableContent && !it.verified})
    session.publish(route,pages)
    assertNull(route.takeDelivery(question,pages,reads.toList()))
  }
}
