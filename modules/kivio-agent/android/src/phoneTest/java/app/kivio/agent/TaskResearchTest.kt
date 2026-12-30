package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class TaskResearchTest {
  private val prompt="查一下 Acme 更新到什么版本了，网上搜一下，还有 X 上找一下"
  private val web=GoalStep("search","网页","Acme latest version")
  private val inspect=GoalStep("phone","X","inspect","核实 Acme 最新版本号")
  private val plan=GoalPlan(listOf(web,inspect))
  private val queries=TaskResearch.queries(plan,prompt)
  private val link="https://acme.dev/release-notes/"
  private val first="Acme 1.2.30 is the latest release."
  private class Driver {
    val queue=LinkedBlockingQueue<()->Unit>()
    fun post(action:()->Unit){queue.add(action)}
    fun runUntil(condition:()->Boolean){
      val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(4)
      while(!condition()){
        val left=deadline-System.nanoTime()
        if(left<=0)error("Timed out before receiving a result")
        val action=queue.poll(left,TimeUnit.NANOSECONDS)?:error("No delivery")
        action()
      }
    }
  }
  private open inner class Fake:TaskResearch.Engine{
    val searches=mutableListOf<String>()
    val calls=AtomicInteger()
    val cancelled=AtomicInteger()
    override fun search(queries:List<PublicLookup.Query>)=queries.map{
      synchronized(searches){searches.add(it.text)}
      PublicPage(it.source,it.text,listOf(PublicHit("Acme",link,body=first+" Additional information.")))
    }
    override fun review(input:String):String{
      calls.incrementAndGet()
      return JSONObject().put("answer","1.2.30").put("source",1).put("quote",first).toString()
    }
    override fun cancel(){cancelled.incrementAndGet()}
  }

  @Test fun aConfirmedReadMovesTheLiveOrSettledWebResultOnceWithoutRequerying(){
    fun row(id:String)=JSONObject().put("recordId",id)
    for(finished in listOf(false,true)){
      val driver=Driver()
      val engine=Fake()
      val task=TaskResearch(queries,true,engine,driver::post)
      val origin=row("before")
      val next=row("after")
      val holder=AppContinuation.PublicRead()
      val waiting=TaskSources.waiting(queries).bind(task)
      holder.attach(origin,waiting)
      task.start()
      if(finished)driver.runUntil{!task.pending}
      assertNull(holder.move(row("before"),next,task))
      if(!finished)assertNull(holder.move(origin,next,null))
      val transferred=holder.move(origin,next,if(finished)null else task)
      assertSame(waiting,transferred)
      assertSame(task,transferred?.research)
      assertFalse(holder.owns(origin))
      assertTrue(holder.owns(next))
      assertNull(holder.move(next,row("replay"),task))
      driver.runUntil{!task.pending}
      assertTrue(task.current.verified)
      assertEquals(listOf(web.value),engine.searches)
      next.put("reported",true)
      assertFalse(holder.owns(next))
    }
  }

  @Test fun aRepositoryListingOrAPostTitleCannotCertifyACurrentVersion(){
    for(name in listOf("GitHub","GitHub 仓库","GitHub Release","Hacker News")){
      val driver=Driver()
      val query=PublicLookup.Query(name,if(name.startsWith("GitHub "))"example/Acme" else "Acme")
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>)=listOf(
          PublicPage(query.source,query.text,listOf(PublicHit("Acme v9.9.1",link))))
      }
      val task=TaskResearch(listOf(query),true,engine,driver::post)
      task.start()
      driver.runUntil{!task.pending}
      assertFalse(name,task.current.verified)
      assertEquals(0,task.current.count)
      assertFalse(task.current.report("",false).contains("9.9.1"))
    }
  }

  @Test fun closedObjectivesKeepTheirEvidenceAndFailureWithoutAnotherPlanner(){
    val q=PublicSearch.planned(web,"Check Acme's public release notes")
    val other=PublicSearch.planned(web.copy(value="Beacon manual"),"Check the Beacon manual")
    val done=PublicPage(q.source,q.text,listOf(PublicHit("Acme",link,body=first)),
      selectedByModel=true,reviewClosed=true)
    val failure=PublicLookup.Failure.DOCUMENT_TIMEOUT
    val missing=PublicPage(other.source,other.text,unavailable=failure.description,
      readIssues=mapOf("https://beacon.org/docs" to failure),reviewClosed=true)
    val engine=Fake()
    val pages=listOf(done,missing)
    val result=TaskResearch.reviewAll(listOf(q,other),pages,engine,5000,null)
    assertEquals(pages,result)
    assertEquals(0,engine.calls.get())
    assertTrue(engine.searches.isEmpty())
    assertEquals(1,engine.cancelled.get())
  }

  @Test fun exhaustedDeadlineNeverStartsDiscoveryOrReviewsAnUnselectedDocument(){
    val q=PublicSearch.planned(web,"Check Acme's public release notes")
    val page=PublicPage(q.source,q.text,listOf(PublicHit("Acme",link,body=first)))
    val engine=Fake()
    val result=TaskResearch.reviewAll(listOf(q),listOf(page),engine,0,null).single()
    assertFalse(result.verified)
    assertEquals(page.hits,result.hits)
    assertEquals(0,engine.calls.get())
    assertEquals(1,engine.cancelled.get())

    val driver=Driver()
    val empty=Fake()
    val task=TaskResearch(listOf(q),false,empty,driver::post,0)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(empty.searches.isEmpty())
    assertEquals(0,empty.calls.get())
    assertFalse(task.current.verified)
  }

  @Test fun theParallelReaderRequestsAnInlineAnswerWithoutASecondPassagePlanner(){
    val q=PublicSearch.planned(web,"Check Acme's public release notes")
    val driver=Driver()
    val engine=object:Fake(){
      val requests=mutableListOf<JSONObject>()
      override fun planResearch(input:String):String{
        requests.add(JSONObject(input))
        return """{"use":[1]}"""
      }
    }
    val task=TaskResearch(listOf(q),false,engine,driver::post,5000,inlineAnswer=true)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.current.verified)
    assertTrue(engine.requests.single().getBoolean("inlineAnswer"))
    assertEquals(0,engine.calls.get())
    assertEquals(listOf(q.text),engine.searches)
    assertFalse(task.searchRecovered)
  }

  @Test fun standaloneWebRecoveryReusesTheFirstFetchAndNeverCreatesADeviceTask(){
    val query=queries.single()
    val initial=PublicPage(query.source,query.text,listOf(PublicHit("Acme",link,"new release")))
    val provider=object:Fake(){
      override fun review(input:String):String{
        calls.incrementAndGet()
        return """{"retry":true,"query":"Acme release notes"}"""
      }
    }
    val answer=TaskResearch.recover(query,initial,true,provider,5000)
    assertTrue(answer.verified)
    assertEquals("Acme release notes",answer.term)
    assertEquals(listOf("Acme release notes"),provider.searches)
    assertEquals(1,provider.calls.get())
    assertEquals(1,provider.cancelled.get())
    for(ready in listOf(false,true)){
      val untouched=Fake()
      val page=if(ready)initial.copy(hits=listOf(PublicHit("Acme",link,body=first))) else initial
      assertEquals(page,TaskResearch.recover(query,page,true,untouched,if(ready)5000L else 0L))
      assertTrue(untouched.searches.isEmpty())
      assertEquals(0,untouched.calls.get())
    }
  }

  @Test fun screenAndWebHaveDistinctOwnersAndNeitherMayCertifyTheOther(){
    assertEquals(1,queries.size)
    assertEquals(PublicLookup.PostAccess.DENIED,queries.single().posts)
    val driver=Driver()
    val entered=CountDownLatch(1)
    val app=CountDownLatch(1)
    val engine=object:Fake(){
      override fun review(input:String):String{
        assertFalse(input.contains(prompt))
        assertFalse(input.contains("com.twitter"))
        assertFalse(input.contains("device-only"))
        entered.countDown()
        check(app.await(3,TimeUnit.SECONDS))
        return super.review(input)
      }
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    val scheduled=TaskSources.waiting(queries)
    val parsed=TaskSources.restore(JSONObject(scheduled.attach(JSONObject()).toString()))
    assertTrue(parsed.deferred)
    assertNull(parsed.research)
    val pending=TaskSources.resolve(true,parsed.bind(task))
    assertSame(task,pending.research)
    assertEquals("active",pending.steps(JSONArray(),false).getJSONObject(0).getString("state"))
    var delivered=0
    task.observe{delivered++}
    task.start()
    task.start()
    assertTrue(entered.await(3,TimeUnit.SECONDS))
    assertTrue(task.pending)
    // The app may finish first. Its answer must never enter web input.
    val x=JSONArray().put(JSONObject().put("app","X").put("state","done"))
    assertEquals(2,pending.steps(x,false).length())
    app.countDown()
    driver.runUntil{!task.pending}
    task.observe{delivered++}
    assertEquals(2,delivered)
    assertEquals(1,engine.calls.get())
    assertEquals(1,engine.cancelled.get())
    assertTrue(task.current.verified)
    val result=task.current.report("device-only",false)
    assertTrue(result.contains(first))
    assertTrue(result.contains(link))
    assertTrue(result.contains("device-only"))
    assertFalse(result.contains("Additional information"))
    assertEquals("done",task.current.steps(x,false).getJSONObject(0).getString("state"))
    assertEquals(1,x.length())
    assertEquals("done",task.events.getJSONObject(0).getString("state"))
  }

  @Test fun webFirstRetainsTheSourceUntilTheIndependentAppReadFinishes(){
    val driver=Driver()
    val engine=Fake()
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.current.verified)
    val app=JSONArray().put(JSONObject().put("app","reader").put("state","active"))
    val joined=task.current.steps(app,false)
    assertEquals(2,joined.length())
    assertEquals("done",joined.getJSONObject(0).getString("state"))
    assertEquals("active",joined.getJSONObject(1).getString("state"))
    val final=task.current.report("phone-result",false)
    assertTrue(final.contains(first) && final.contains(link) && final.contains("phone-result"))
    assertEquals(1,engine.calls.get())
  }

  @Test fun onlyTheFailedWebBranchCanTryADifferentQuery(){
    val driver=Driver()
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        val page=super.search(queries).single()
        return listOf(if(searches.size==1)page.copy(hits=listOf(PublicHit("Result",link,"summary ".repeat(150)))) else page)
      }
      override fun review(input:String):String{
        calls.incrementAndGet()
        return """{"retry":true,"query":"Acme release notes"}"""
      }
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertEquals(listOf(web.value,"Acme release notes"),engine.searches)
    assertEquals(1,engine.calls.get())
    assertTrue(task.current.report("X 尚未核实",false).contains("1.2.30"))
    assertFalse(task.current.report("X 尚未核实",false).contains("summary"))
  }

  @Test fun cancellationNeverWakesAStaleTurnOrStartsAnotherSearch(){
    val driver=Driver()
    val began=CountDownLatch(1)
    val release=CountDownLatch(1)
    val returned=CountDownLatch(1)
    val engine=object:Fake(){
      override fun review(input:String):String{
        began.countDown()
        release.await(3,TimeUnit.SECONDS)
        returned.countDown()
        return """{"retry":true,"query":"Acme release notes"}"""
      }
      override fun cancel(){super.cancel();release.countDown()}
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    var deliveries=0
    task.observe{deliveries++}
    task.start()
    assertTrue(began.await(3,TimeUnit.SECONDS))
    driver.runUntil{task.current.verified}
    task.cancel()
    task.cancel()
    assertTrue(returned.await(3,TimeUnit.SECONDS))
    task.observe{deliveries++}
    while(true)(driver.queue.poll()?:break).invoke()
    assertFalse(task.pending)
    assertTrue(task.current.verified)
    assertEquals(0,deliveries)
    assertEquals(1,engine.searches.size)
    assertEquals(1,engine.cancelled.get())
  }

  @Test fun slowReviewRetainsThePreviouslyReadDocumentAndReleasesTheDevice(){
    val driver=Driver()
    val latch=CountDownLatch(1)
    val engine=object:Fake(){
      override fun review(input:String):String{latch.await(3,TimeUnit.SECONDS);return ""}
      override fun cancel(){super.cancel();latch.countDown()}
    }
    val task=TaskResearch(queries,true,engine,driver::post,700)
    var answer=""
    task.observe{answer=it.report("X is still unverified",true)}
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(answer.contains(first))
    assertTrue(answer.contains("X is still unverified"))
    assertEquals(1,engine.cancelled.get())
  }

  @Test fun failureOrBadReplyCannotInventAResult(){
    for(case in listOf("network","noVersion","conflict")){
      val driver=Driver()
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          if(case=="network")error("offline")
          val text=if(case=="noVersion")"Acme brings new features" else "Acme 2.4.0 and 2.4.1"
          return super.search(queries).map{it.copy(hits=listOf(PublicHit("Acme",link,body=text)))}
        }
        override fun review(input:String)="""{"source":1,"quote":"Acme 99.99.99","answer":"99.99.99"}"""
      }
      val task=TaskResearch(queries,true,engine,driver::post)
      task.start()
      driver.runUntil{!task.pending}
      assertFalse(task.current.verified)
      assertFalse(task.current.report("X ok",true).contains("99.99.99"))
      assertEquals("pending",task.current.steps(JSONArray(),true).getJSONObject(0).getString("state"))
    }
  }

  @Test fun markedReleaseOutranksDependencyVersionsWithoutChangingTheOriginalExcerpt(){
    val driver=Driver()
    val body=first+" Engine 43.5.8 replaces 43.5.7."
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
        it.copy(hits=listOf(PublicHit("Current release",link,body=body,currentVersion="1.2.30")))
      }
      override fun review(input:String)="""
        {"source":1,"answer":"43.5.8","quote":"Engine 43.5.8"}
      """.trimIndent()
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.current.verified)
    val roundTrip=TaskSources.restore(task.current.attach(JSONObject()))
    assertTrue(roundTrip.report("",false).contains("当前版本 1.2.30"))
    assertTrue(roundTrip.report("",true).contains("Current version 1.2.30"))
    assertTrue(roundTrip.report("",true).contains(first))
    assertFalse(roundTrip.report("",false).contains("当前版本 43.5.8"))
  }

  @Test fun explicitStopAfterDisplayHasDetachedCommitsOnceAndDoesNotPublishLateEvents(){
    val engine=Fake()
    val driver=Driver()
    val task=TaskResearch(queries,true,engine,driver::post)
    var committed=0
    assertTrue(task.detach{committed++})
    assertFalse(task.detach{committed++})
    assertEquals(0,task.takeEvents().length())
    task.cancel()
    task.start()
    task.cancel()
    assertTrue(task.cancelled)
    assertFalse(task.current.verified)
    assertEquals(1,committed)
    assertEquals(1,task.takeEvents().length())
    assertEquals(0,task.takeEvents().length())
    assertTrue(engine.searches.isEmpty())
    assertEquals(1,engine.cancelled.get())
  }

  @Test fun aDistinctEmptyReformulationDoesNotEndTheTaskButUnproductiveLoopsStop(){
    for(improves in listOf(true,false)){
      val driver=Driver()
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          val read=super.search(queries).single()
          return listOf(when{
            searches.size==1 || !improves->read.copy(hits=emptyList())
            searches.size==2->read.copy(hits=listOf(PublicHit("Acme",link,"Possible release information")))
            else->read
          })
        }
        override fun review(input:String)=JSONObject().put("retry",true)
          .put("query",if(calls.incrementAndGet()==1)"Acme release notes" else "Acme official releases").toString()
      }
      val task=TaskResearch(queries,true,engine,driver::post)
      task.start()
      driver.runUntil{!task.pending}
      assertEquals(listOf(web.value,"Acme release notes","Acme official releases"),engine.searches)
      assertEquals(2,engine.calls.get())
      assertEquals(improves,task.current.verified)
    }
  }

  @Test fun sameSnippetOrMirrorsStillAllowADifferentStrategy(){
    for(fresh in listOf(true,false)){
      val driver=Driver()
      val engine=object:Fake(){
        val prompts=mutableListOf<JSONObject>()
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          val read=super.search(queries).single()
          val href=if(fresh)link+searches.size else link
          return listOf(if(searches.size<=2)read.copy(hits=listOf(PublicHit("Acme",href,"Acme new source")))
            else read)
        }
        override fun review(input:String):String{
          prompts.add(JSONObject(input))
          return JSONObject().put("retry",true).put("query",if(prompts.size==1)"Acme release notes" else "Acme latest changelog").toString()
        }
      }
      val task=TaskResearch(queries,true,engine,driver::post)
      task.start()
      driver.runUntil{!task.pending}
      assertTrue(task.current.verified)
      assertEquals(listOf(web.value,"Acme release notes","Acme latest changelog"),engine.searches)
      assertEquals(2,engine.prompts.size)
      val retry=engine.prompts[1]
      assertEquals(web.value,retry.getJSONArray("previous").getString(0))
      assertEquals("SNIPPETS_ONLY",retry.getJSONArray("outcomes").getString(0))
      assertTrue(retry.getString("feedback").isNotBlank())
    }
  }

  @Test fun twoMissesCanLeadToADifferentLanguageAndAnActualCurrentRelease(){
    val driver=Driver()
    val prompts=mutableListOf<JSONObject>()
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
        if(it.term=="Acme 更新日志")it else it.copy(hits=emptyList())
      }
      override fun review(input:String):String{
        prompts.add(JSONObject(input))
        return JSONObject().put("retry",true).put("query",if(prompts.size==1)"Acme release notes" else "Acme 更新日志").toString()
      }
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.current.verified)
    assertTrue(task.current.report("",false).contains(first))
    assertEquals(listOf(web.value,"Acme release notes","Acme 更新日志"),engine.searches)
    assertEquals(2,prompts.size)
    val second=prompts.last()
    assertEquals("NO_HITS",second.getString("outcome"))
    assertEquals("NO_HITS",second.getJSONArray("outcomes").getString(0))
    assertEquals(web.value,second.getJSONArray("previous").getString(0))
    assertEquals("Acme release notes",second.getString("query"))
    assertEquals(engine.searches,task.events.getJSONObject(0).getJSONArray("queries").let{a->List(a.length()){a.getString(it)}})
  }

  @Test fun aWorseAttemptKeepsThePreviousLeadWithoutCitingItOrLoopingBack(){
    val driver=Driver()
    val prompts=mutableListOf<JSONObject>()
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
        if(searches.size==1)it.copy(hits=listOf(PublicHit("title",link,"Acme beta notes @hidden https://acme.dev/private")))
        else it.copy(hits=emptyList(),unavailable="超时")
      }
      override fun review(input:String):String{
        prompts.add(JSONObject(input))
        val next=if(prompts.size==1)"Acme release notes" else "ACME  latest Version"
        return JSONObject().put("retry",true).put("query",next).toString()
      }
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertEquals(listOf(web.value,"Acme release notes"),engine.searches)
    val retry=prompts[1]
    assertEquals("TIMEOUT",retry.getString("outcome"))
    assertEquals("SNIPPETS_ONLY",retry.getJSONArray("outcomes").getString(0))
    assertEquals(0,retry.getJSONArray("sources").length())
    assertTrue(retry.getString("lead").startsWith("Acme beta notes"))
    assertFalse(retry.toString().contains("hidden"))
    assertFalse(retry.toString().contains("private"))
    assertFalse(task.current.verified)
    assertTrue(task.current.report("",false).contains(link))
    assertFalse(task.current.report("",false).contains("beta notes"))
  }

  @Test fun aShortenedRetryAboutAnotherPlaceCannotOverwriteTheBestOriginalLead(){
    val request=PublicLookup.Query("网页","青山自然博物馆 暑期 开馆时间")
    val original=PublicHit("青山自然博物馆","https://museum.org/first","青山自然博物馆上午九时开放。")
    val initial=PublicPage(request.source,request.text,listOf(original))
    val other=PublicHit("别处的展馆","https://other.org/second","青山景区的暑期活动时间。")
    val engine=object:Fake(){
      override fun review(input:String):String{
        val frame=JSONObject(input)
        calls.incrementAndGet()
        if(frame.getString("query")==request.text)return """{"retry":true,"query":"青山 暑期 延长 开放时间"}"""
        return "{}"
      }
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{it.copy(hits=listOf(other))}
    }
    val best=TaskResearch.recover(request,initial,false,engine,5000)
    assertEquals(listOf("青山 暑期 延长 开放时间"),engine.searches)
    assertEquals(listOf(original),best.hits)
    assertFalse(best.verified)
  }

  @Test fun cancellationFromTheSearchEngineIsNeverReviewedAsAnEmptyResult(){
    val driver=Driver()
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = throw java.util.concurrent.CancellationException()
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    var deliveries=0
    task.observe{deliveries++}
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.cancelled)
    assertEquals(0,deliveries)
    assertEquals(0,engine.calls.get())
    assertEquals(1,engine.cancelled.get())
  }

  @Test fun improvingFromMissToSnippetThenBodyExtendsTheReviewWithoutLosingTheGoal(){
    val driver=Driver()
    val terms=listOf(web.value,"Acme release notes","Acme changelog","Acme official releases","Acme 更新日志")
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
        when(searches.size){
          1,2->it.copy(hits=emptyList())
          3,4->it.copy(hits=listOf(PublicHit("Acme",link,"Acme updates")))
          else->it
        }
      }
      override fun review(input:String)=JSONObject().put("retry",true)
        .put("query",terms[calls.incrementAndGet()]).toString()
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertEquals(terms,engine.searches)
    assertTrue(task.current.verified)
  }

  @Test fun cancellationDuringReviewOrRefinementNeverStartsThePendingPostRead(){
    for(atReview in listOf(true,false)){
      val driver=Driver()
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          if(searches.isNotEmpty())throw java.util.concurrent.CancellationException()
          return super.search(queries).map{it.copy(hits=emptyList())}
        }
        override fun review(input:String):String{
          if(atReview)throw java.util.concurrent.CancellationException()
          return """{"retry":true,"query":"Acme release notes"}"""
        }
      }
      val task=TaskResearch(queries,true,engine,driver::post)
      task.preparePostFallback(plan,prompt,{true}){error("cancelled request cannot open another client")}
      task.start()
      assertTrue(task.requestPostFallback("com.twitter.android"))
      var receipts=0
      task.detach{receipts++}
      driver.runUntil{!task.pending}
      assertTrue(task.cancelled)
      assertEquals(1,receipts)
      assertEquals(1,engine.cancelled.get())
    }
  }

  @Test fun aMissingSourceNeedsOneEvidenceBasedReplanEvenIfTheFirstReplyClaimsAnAnswer(){
    for(reply in listOf("{}", """{"answer":"4.0.5","quote":"Acme 4.0.5","source":1}""")){
      val driver=Driver()
      val prompts=mutableListOf<JSONObject>()
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
          if(searches.size==1)it.copy(hits=listOf(PublicHit("Acme",link,"Acme 4.0.5"))) else it
        }
        override fun review(input:String):String{
          prompts.add(JSONObject(input))
          return if(prompts.size==1)reply else """{"retry":true,"query":"Acme release notes"}"""
        }
      }
      val task=TaskResearch(queries,true,engine,driver::post)
      task.start()
      driver.runUntil{!task.pending}
      assertEquals(listOf(web.value,"Acme release notes"),engine.searches)
      assertTrue(prompts.last().getString("feedback").contains("摘要"))
      assertTrue(task.current.verified)
      assertFalse(task.current.report("",false).contains("4.0.5"))
    }
  }

  @Test fun anInvalidOrRepeatedProposalGetsOnlyOneCorrectionAndIsNeverSentOrRecorded(){
    for(proposal in listOf("ACME   Latest VERSION","Acme @private","Other product versions")){
      for(recover in listOf(true,false)){
        val driver=Driver()
        val prompts=mutableListOf<JSONObject>()
        val engine=object:Fake(){
          override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
            if(searches.size==1)it.copy(hits=emptyList()) else it
          }
          override fun review(input:String):String{
            prompts.add(JSONObject(input))
            val term=if(recover && prompts.size==2)"Acme release notes" else proposal
            return JSONObject().put("retry",true).put("query",term).toString()
          }
        }
        val task=TaskResearch(queries,true,engine,driver::post)
        task.start()
        driver.runUntil{!task.pending}
        assertEquals(2,prompts.size)
        val repair=prompts[1]
        assertEquals(web.value,repair.getString("query"))
        assertTrue(repair.getString("feedback").contains("未执行"))
        assertFalse(repair.toString().contains(proposal))
        assertEquals(recover,task.current.verified)
        val expected=if(recover)listOf(web.value,"Acme release notes") else listOf(web.value)
        assertEquals(expected,engine.searches)
        val actual=task.events.getJSONObject(0).getJSONArray("queries")
        assertEquals(expected,List(actual.length()){actual.getString(it)})
        assertFalse(task.events.toString().contains(proposal))
      }
    }
  }

  @Test fun timeoutOrCancellationWhileCorrectingNeverSubmitsLateSearches(){
    for(cancel in listOf(true,false)){
      val driver=Driver()
      val entered=CountDownLatch(1)
      val release=CountDownLatch(1)
      val finished=CountDownLatch(1)
      val engine=object:Fake(){
        override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
          it.copy(hits=listOf(PublicHit("Acme",link,"Acme release")))
        }
        override fun review(input:String):String{
          if(calls.incrementAndGet()==1)return """{"retry":true,"query":"Acme latest version"}"""
          entered.countDown()
          release.await(4,TimeUnit.SECONDS)
          finished.countDown()
          return """{"retry":true,"query":"Acme release notes"}"""
        }
        override fun cancel(){super.cancel();release.countDown()}
      }
      val task=TaskResearch(queries,true,engine,driver::post,if(cancel)5000L else 900L)
      task.start()
      assertTrue(entered.await(3,TimeUnit.SECONDS))
      driver.runUntil{task.current.hasPages && !task.current.deferred}
      if(cancel)task.cancel()
      driver.runUntil{!task.pending}
      assertTrue(finished.await(2,TimeUnit.SECONDS))
      assertEquals(listOf(web.value),engine.searches)
      assertEquals(1,engine.cancelled.get())
      assertTrue(task.current.report("",false).contains(link))
    }
  }

  @Test fun aVerifiedProviderTagCanAnswerWithoutPayingForAnotherModelTurn(){
    val driver=Driver()
    val engine=object:Fake(){
      override fun search(queries:List<PublicLookup.Query>)=super.search(queries).map{
        it.copy(hits=listOf(PublicHit("Acme","https://github.com/org/acme/releases/tag/v1.2.30",
          body=first,currentVersion="1.2.30")))
      }
    }
    val task=TaskResearch(queries,true,engine,driver::post)
    task.start()
    driver.runUntil{!task.pending}
    assertTrue(task.current.verified)
    assertEquals(1,engine.searches.size)
    assertEquals(0,engine.calls.get())
    assertTrue(task.current.report("",true).contains("1.2.30"))
  }

  @Test fun regularDeviceOnlyOrPrivatePlansNeverHandOffToAWebChild(){
    for(steps in listOf(listOf(inspect),listOf(web),listOf(web,GoalStep("message","QQ","private")),
      listOf(web,inspect.copy(lookup=LookupTarget("contact","somebody"))))){
      assertTrue(TaskResearch.queries(GoalPlan(steps),prompt).isEmpty())
    }
  }

  @Test fun aRestrictionOnTheIndependentReadCannotCancelAnExplicitPublicSource(){
    val lookup=GoalStep("search","网页","Beacon museum opening date","查官网开放日期",requiredSite="beacon.org")
    val local=GoalStep("phone","Notebook","inspect","只读查看本机条目")
    val both=GoalPlan(listOf(lookup,local))
    fun query(text:String)=TaskResearch.queries(both,text,planned=true).single()
    val request="上网查 Beacon 博物馆官网开放日期。"
    val device="在 Notebook 查看条目，只看，不要新增或更改。"
    for(goal in listOf(request+device,device+request,"Search the web for the Beacon museum opening date. Read Notebook, do not modify anything.")){
      val result=query(goal)
      assertFalse(goal,result.siteDenied)
      assertEquals("beacon.org",result.requiredSite)
      assertTrue(goal,result.canSwitchIndex)
      assertFalse(result.text.contains("Notebook"))
    }
    assertFalse(query(request+"在 Notebook 中查看条目。只看，不要新增或更改。每项一句。").siteDenied)
    for(veto in listOf("不要上网。","只在应用内查。","不要用这个网站。","不要从官网找。","不要联网。","Do not search the web. ")){
      assertTrue(veto,query(request+device+veto).siteDenied)
    }
    assertTrue(query(request+"在 Notebook 里看我的密码。").siteDenied)
  }

  @Test fun selectedPassageAndItsSourceSurviveParallelHandoffAndPartialCompletion(){
    val lead="A behind-the-scenes overview. ".repeat(24)
    val quote="The museum opened on 12 July 2021."
    val selected=PublicHit("Archive","https://archive.beacon.org/history",body=lead+quote)
    val hit=ArticleWindows(selected).apply{keep(quote)}.receipt()
    assertEquals(listOf(quote),hit.passages?.saved)
    assertNotNull(SourceCitations.link("网页",hit))
    fun report(value:PublicHit):String {
      val page=PublicPage("网页","museum",listOf(PublicHit("Home",link,body=lead),value),selectedByModel=true)
      val ev=GoalEvidence().apply{add(page)}
      assertTrue(ev.assessmentPages().single().selectedByModel)
      val sources=TaskSources.collect(ev)
      return TaskSources.restore(sources.attach(JSONObject())).report("Device still pending",true)
    }
    val delivered=report(hit)
    assertTrue(delivered,delivered.contains(quote))
    assertTrue(delivered.contains(selected.url))
    assertTrue(delivered.contains("Device still pending"))
    assertFalse(delivered.contains(link))
    assertFalse(report(hit.copy(body=lead)).contains(quote))
    assertFalse(report(hit.copy(url="https://other.beacon.org/archive")).contains(quote))
    assertFalse(report(hit.copy(url="https://city.example.org/archive")).contains(quote))
  }

  @Test fun anIdOnlySelectionCanRecoverOneExtractWithoutResendingTheRequestOrOpeningTools(){
    val answer="The opening was Tuesday."
    val hit=PublicHit("Course",link,body="Unrelated introduction. ".repeat(38)+answer)
    val page=PublicPage("网页","opening",listOf(hit),selectedByModel=true)
    var calls=0
    val out=PassageDelivery.complete(page,"When was the opening?"){packet->
      calls++
      assertEquals(setOf("goal","selectionOnly","selectPassages","passages"),packet.keys().asSequence().toSet())
      val rows=packet.getJSONArray("passages")
      val index=(0 until rows.length()).first{answer in rows.getJSONObject(it).getString("text")}
      JSONObject().put("use",JSONArray().put(rows.getJSONObject(index).getInt("id"))).toString()
    }
    assertEquals(1,calls)
    fun report(p:PublicPage)=TaskSources.collect(GoalEvidence().apply{add(p)}).report("Device complete",true)
    assertTrue(answer in report(out))
    assertEquals(out,PassageDelivery.complete(out,"Opening"){error("duplicate request")})
    for(invalid in listOf("""{"use":[1,999]}""","""{"use":[0]}""","""{"use":[1],"tool":"search_web"}""","""{}"""))
      assertEquals(page,PassageDelivery.complete(page,"Opening"){invalid})
  }
}
