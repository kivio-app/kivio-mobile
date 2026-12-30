package app.kivio.agent

import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Exercise the free indexes and result reads without a network or account. */
class ModelTransportTest {
  private val parallel="mcp.parallel.ai"
  private val exa="mcp.exa.ai"
  private val bing=BingSearch.HOST
  // The two-source fixtures test specific failure, quota and recovery
  // contracts. Production ordering is covered independently below.
  private fun pair(first:String=exa)=when(first){
    exa->SearchRoute.indexes(SearchRoute.Engine.EXA,SearchRoute.Engine.BING)
    bing->SearchRoute.indexes(SearchRoute.Engine.BING,SearchRoute.Engine.EXA)
    else->error("Unknown first index")
  }
  private val terms="USD/CNY 1.25"
  private fun query(text:String=terms)=PublicLookup.Query("网页",text,latest=true,
    posts=PublicLookup.PostAccess.DENIED,indexTerms=text,objective="本轮问题不外发")
  private fun term(req:Request):String?{
    if(req.url.host==bing)return req.url.queryParameter("q")
    val params=JSONObject(okio.Buffer().also{req.body!!.writeTo(it)}.readUtf8()).getJSONObject("params")
    val args=params.getJSONObject("arguments")
    if(req.url.host==exa)return args.getString("query")
    assertEquals("https://mcp.parallel.ai/mcp?tools=web_search,web_fetch",req.url.toString())
    assertEquals("POST",req.method)
    assertEquals("web_search",params.getString("name"))
    val queries=args.getJSONArray("search_queries")
    assertEquals(1,queries.length())
    return queries.getString(0)
  }
  private fun rows(host:String,vararg sites:String):String=if(host==bing)
    sites.joinToString("","<ol id=b_results>","</ol>"){
      """<li class=b_algo><h2><a href="https://$it/rates">行情</a></h2><div class=b_caption><p>$it 摘要</p></div></li>"""
    }
  else {
    val records=JSONArray()
    for(site in sites)records.put(JSONObject().put("url","https://$site/rates").put("title","行情").apply{
      if(host==parallel)put("excerpts",JSONArray().put("$site 摘要")) else put("text","$site 摘要")
    })
    val response=JSONObject().put("results",records)
    if(host==parallel)response.put("search_id","search_abcd")
    val part=JSONObject().put("type","text").put("text",response.toString())
    JSONObject().put("jsonrpc","2.0").put("id",1)
      .put("result",JSONObject().put("content",JSONArray().put(part))).toString()
  }

  private fun withClient(respond:(Request)->Pair<Int,String>,test:(OkHttpClient,List<Request>)->Unit){
    val requests=CopyOnWriteArrayList<Request>()
    val client=OkHttpClient.Builder().addInterceptor{chain->
      val req=chain.request()
      requests.add(req)
      val (code,text)=respond(req)
      val type=if(req.url.host==parallel && text.startsWith("{"))"application/json" else "text/html"
      Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("test")
        .body(text.toResponseBody(type.toMediaType())).build()
    }.build()
    try{test(client,requests)}finally{client.dispatcher.executorService.shutdownNow();client.connectionPool.evictAll()}
  }

  @Test fun standalonePublicWordsUseTheConfiguredIndexWithoutSendingAQuotedTitleOrPurpose(){
    val words="annual exhibition guide"
    val step=GoalStep("search","网页",words,"Review the user's request",requireBody=true,purpose="Review the private question")
    for(prompt in listOf("找一下《海边电话》的创作背景","Find the play “Phone Booth”")){
      val q=PublicSearch.planned(step,prompt)
      assertTrue(q.siteAllowed())
      assertTrue(q.canQueryIndexes)
      assertFalse(q.allowService || q.allowBackup || q.canSwitchIndex)
      assertNull(q.intent?.purpose)
      withClient({req->200 to rows(req.url.host,"programme.dev")}){client,requests->
        val route=SearchRoute.indexes(SearchRoute.Engine.PARALLEL,SearchRoute.Engine.BING)
        val page=PublicLookup(client,10_000,route).discover(listOf(q)).single()
        assertTrue(page.hits.isNotEmpty())
        val sent=requests.single()
        assertEquals(parallel,sent.url.host)
        assertEquals(words,term(sent))
        val json=JSONObject(okio.Buffer().also{sent.body!!.writeTo(it)}.readUtf8())
        assertEquals(words,json.getJSONObject("params").getJSONObject("arguments").getString("objective"))
        assertFalse(q.copy(text="other title").canQueryIndexes)
      }
    }
  }

  @Test fun refinementsRequireIndependentlySafeWordsEveryTime(){
    val step=GoalStep("search","网页","Phone Booth",requireBody=true)
    val prompt="Find the play “Phone Booth”"
    val original=PublicSearch.planned(step,prompt)
    assertFalse(original.canQueryIndexes)
    fun refine(words:String)=original.copy(text=words,indexTerms=original.refinementTerms(words))
    val guide=refine("annual exhibition guide")
    assertTrue(guide.canQueryIndexes)
    assertFalse(guide.canSwitchIndex || guide.allowService || guide.allowBackup)
    for(word in listOf("Phone Booth play","location","private guide","owner@example.org",
        "Cedar 123456789","https://elsewhere.dev","site:elsewhere.dev ticket")){
      assertFalse(word,refine(word).canQueryIndexes)
    }
    val neutral=step.copy(value="annual exhibition guide")
    for(request in listOf("不要联网。"+prompt,"附近的《海边电话》","查我的电话和《海边电话》",
        "查《海边电话》及 private files","Search my messages for “Phone Booth”",
        "Find the play “Phone Booth” and email","查《海边电话》 https://elsewhere.dev")){
      assertFalse(request,PublicSearch.planned(neutral,request).canQueryIndexes)
    }
    val mixed=PublicSearch.planned(neutral,prompt,listOf(GoalStep("phone","A","inspect")))
    assertFalse(mixed.canQueryIndexes)
  }

  @Test fun aRestrictedIndexStillDeliversItsOwnOriginalToTheFirstReview(){
    val prompt="请核对《海边电话》的导演"
    val q=PublicSearch.planned(GoalStep("search","网页","海边电话 导演",prompt,
      requireBody=true,purpose="Identify the director"),prompt)
    assertTrue(q.siteAllowed() && q.requireBody && q.canReadOriginals)
    assertFalse(q.canQueryIndexes || q.canSwitchIndex || q.allowBackup || q.allowService)
    assertNull(q.intent?.purpose)
    val route=pair()
    withClient({req->when(req.url.host){
      bing->200 to rows(bing,"archive.dev")
      "archive.dev"->200 to "<main>The director of this production was Ash Lin.</main>"
      else->error("Unexpected destination")
    }}){client,calls->
      val lookup=PublicLookup(client,10_000,route)
      val first=lookup.discover(listOf(q)).single()
      val driver=object:TaskResearch.Engine{
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("Unexpected additional discovery")
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=lookup.readResults(query,hits)
        override fun review(input:String):String{
          val packet=JSONObject(input)
          assertFalse(packet.optBoolean("canSwitchIndex"))
          val row=packet.getJSONArray("sources").getJSONObject(0)
          assertTrue("Ash Lin" in row.getString("body"))
          assertFalse(row.optBoolean("canExtract"))
          return """{"use":[1]}"""
        }
        override fun cancel()=lookup.cancel()
      }
      val budget=ModelResearch.Budget(listOf(q),readWithDiscovery=true)
      val result=ModelResearch(q,driver,budget,{true},route){_,_->}.run(first)
      assertTrue(result.verified && result.selectedByModel)
      assertEquals(listOf(bing,"archive.dev"),calls.map{it.url.host})
      assertEquals(q.text,term(calls.first()))
      assertNull(route.unusedIndex(q))
      assertNull(lookup.extract(q,first.hits.single().url))
      assertFalse(lookup.readResults(q,listOf(PublicHit("invented","https://other.dev/rates"))).verified)
      assertEquals(2,calls.size)
    }
  }

  @Test fun aRewrittenQueryCanKeepOnlyTheUsersLiteralWithoutNewDisclosure(){
    for((title,request) in listOf("海边电话" to "找一下《海边电话》的创作背景",
        "Phone Design" to "Who made the film “Phone Design”?")){
      val first=PublicSearch.planned(GoalStep("search","网页","film credits",requireBody=true),request)
      val packet=JSONObject().put("canQuery",true).put("sources",JSONArray()).put("remaining",2)
      fun proposal(words:String)=WebTools.decode(
        JSONObject().put("tool","search_web").put("query",words),packet,first.intent)
      for(words in listOf(title,"$title archive","credits $title")){
        assertEquals(words,checkNotNull(proposal(words)).getString("query"))
        val next=first.copy(text=words)
        assertTrue(next.canReadOriginals)
        assertFalse(next.canSwitchIndex || next.allowBackup || next.allowService)
        assertNull(next.intent?.purpose)
      }
      for(other in listOf("电话","Phone","Office Phone","另一部电话剧","$title my address",
          "$title 010 1234 5678","$title other.dev","$title location","site:other.dev $title"))
        assertNull(other,proposal(other))
    }
  }

  @Test fun explicitSnippetScopeStopsBothAutomaticAndRequestedBodyReads(){
    val step=GoalStep("search","网页","Museum hours",requireBody=true)
    val q=PublicSearch.planned(step,"只看摘要，查阅展览时间")
    assertTrue(q.siteAllowed())
    assertFalse(q.allowOriginalRead || q.canReadOriginals || q.requireBody)
    val route=pair(bing)
    withClient({req->
      assertEquals(bing,req.url.host)
      200 to rows(bing,"archive.dev")
    }){client,calls->
      val lookup=PublicLookup(client,10_000,route)
      val page=lookup.collect(listOf(q)).single()
      assertTrue(page.hits.isNotEmpty() && !page.hasReadableContent)
      assertFalse(lookup.readResults(q,page.hits).hasReadableContent)
      assertNull(lookup.extract(q,page.hits.first().url))
      assertEquals(1,calls.size)
    }
    for(denial in listOf("不要联网","查我的电话","查私密邮箱","只在应用内查")){
      val blocked=PublicSearch.planned(step,denial)
      assertFalse(denial,blocked.canReadOriginals || blocked.allowOriginalRead ||
        blocked.canSwitchIndex || blocked.allowBackup || blocked.allowService)
    }
  }

  @Test fun onlyThePublicPurposeAndTheExactRequestedTermsReachTheIndex(){
    val words="tools.build artifact lifetime"
    val purpose="Distinguish an existing artifact from a new copy"
    val raw=JSONObject().put("tool","search_web").put("query",words)
      .put("objective","本轮问题不外发").put("purpose",purpose)
    val step=GoalPlan.decode(raw.toString()).steps.single()
    assertEquals(purpose,step.json().getString("purpose"))
    val q=PublicSearch.planned(step,"查一下 tools.build 如何保留原来的产物？")
    assertTrue(q.siteAllowed() && q.canSwitchIndex)
    assertEquals(words,q.publicWords)
    assertFalse(q.copy(text="other.dev query").canSwitchIndex)
    for(provider in listOf(SearchRoute.Engine.PARALLEL,SearchRoute.Engine.EXA)){
      val route=SearchRoute.indexes(provider)
      withClient({r->200 to rows(r.url.host,"reference.dev")}){client,calls->
        val page=PublicLookup(client,12000,route).discover(listOf(q)).single()
        assertEquals(1,page.hits.size)
        val req=calls.single()
        assertEquals(words,term(req))
        val args=JSONObject(okio.Buffer().also{req.body!!.writeTo(it)}.readUtf8())
          .getJSONObject("params").getJSONObject("arguments")
        assertEquals(purpose,args.getString("objective"))
        assertFalse(args.toString().contains("本轮问题不外发"))
        assertFalse(args.toString().contains("查一下"))
      }
    }
  }

  @Test fun modelChosenTechnicalTermsReachOnlyTheFixedSearchEndpoint(){
    val prompt="查一下各语言配置文件中集合类型的写法"
    for(words in listOf("config.py","std::vector List<String> C#","Mosaic.Canvas.Export")){
      val raw=JSONObject().put("tool","search_web").put("query",words)
      val q=PublicSearch.planned(GoalPlan.decode(raw.toString()).steps.single(),prompt)
      assertTrue(words,q.siteAllowed() && q.canSwitchIndex)
      assertTrue(q.requiredSite.isEmpty())
      assertEquals(words,q.publicWords)
      val route=SearchRoute.indexes(SearchRoute.Engine.PARALLEL)
      withClient({r->200 to rows(r.url.host,"reference.dev")}){client,calls->
        val page=PublicLookup(client,12000,route).discover(listOf(q)).single()
        assertEquals("https://reference.dev/rates",page.hits.single().url)
        val req=calls.single()
        assertEquals(parallel,req.url.host)
        assertEquals(words,term(req))
      }
    }
  }

  @Test fun anIdentifierIsNotAWebAddressOrPermissionToForwardAnotherOne(){
    fun q(term:String,prompt:String,purpose:String="")=
      PublicSearch.planned(GoalStep("search","网页",term,"Private review",purpose=purpose),prompt)
    val p="请核实 import.core 和 config.py 的说明"
    assertTrue(q("import.core config.py",p).canSwitchIndex)
    // A dotted word needs no prior mention. A path, address or restricted host still fails.
    assertFalse(PublicLookup.valid("网页","a@config.py"))
    for(text in listOf("other.local","config.py/log","www.example.com","192.168.0.1")){
      assertFalse(text,q(text,p).canSwitchIndex)
    }
    for(value in listOf("账号 123456789","user@example.com","Bearer secret","https://other.dev",
      "private messages","site:other.dev","see internal documents",p)){
      assertNull(value,q("config.py",p,value).intent?.purpose)
    }
    val mixed=PublicSearch.planned(GoalStep("search","网页","index terms",purpose="recheck settings"),p,
      listOf(GoalStep("phone","Tools","inspect","inspect settings")))
    assertNull(mixed.intent?.purpose)
  }

  @Test fun scopedRetriesCanIntroduceSymbolsButCannotTurnThemIntoPathsOrSiteFilters(){
    val q=PublicSearch.planned(GoalStep("search","网页","config.py documentation",requiredSite="beacon.org"),
      "查 site:beacon.org 的 config.py 文档")
    assertTrue(q.siteAllowed())
    assertFalse(q.canSwitchIndex || q.allowService)
    val packet=JSONObject().put("site",q.requiredSite).put("originalQuery",q.text)
      .put("canQuery",true).put("remaining",2).put("sources",JSONArray())
    fun retry(words:String)=WebTools.decode(JSONObject().put("tool","search_web").put("query",words),packet,q.intent)
    assertEquals("config.py documentation",retry(q.text)?.optString("query"))
    assertEquals("config.py archive",retry("config.py archive")?.optString("query"))
    assertEquals("forest.lookup",retry("forest.lookup")?.optString("query"))
    for(bad in listOf("site:another.dev config.py documentation","config.py/log","https://domain.dev","folder/config.py","config.py config.py/log")){
      assertNull(bad,retry(bad))
    }
  }

  @Test fun aDistantPreviewCanBeQuotedWithoutAuthorizingAFullDocument(){
    val q=query("Orchid archive retention")
    val proof="Orchid archive retention is thirty days."
    val url="https://publisher.dev/retention"
    val lead="Older unrelated product catalogue. ".repeat(44)
    val row=PublicHit("Retention policy",url,lead.take(1200),indexExcerpts=listOf(lead.trim(),proof))
    val first=PublicPage(q.source,q.text,listOf(row))
    val driver=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected search")
      override fun review(input:String):String{
        val source=JSONObject(input).getJSONArray("sources").getJSONObject(0)
        assertTrue(source.toString(),source.getString("snippet").contains(proof))
        assertFalse(source.has("body"))
        return JSONObject().put("excerpts",JSONArray().put(JSONObject().put("id",source.getInt("id"))
          .put("quote",proof))).toString()
      }
    }
    val page=ModelResearch(q,driver,ModelResearch.Budget(listOf(q)),{true}){_,_->}.run(first)
    assertTrue(page.answerSupported)
    assertFalse(page.verified)
    assertFalse(page.copy(hits=listOf(row)).answerSupported)
    assertTrue(page.hits.single().indexExcerpts.isEmpty())
  }

  @Test fun cachedExcerptLookupChangesTheVisibleQuoteWithoutANetworkRequest(){
    val q=query("Archive status")
    val proof="Exceptional retention is sixty days."
    val lead="Archive status. "+"Older catalogue. ".repeat(1500)
    val row=PublicHit("Archive status","https://publisher.dev/archive",lead.take(1200),
      indexExcerpts=listOf(lead+proof),indexTruncated=true)
    var calls=0
    val driver=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected search")
      override fun review(input:String):String{
        val packet=JSONObject(input)
        val source=packet.getJSONArray("sources").getJSONObject(0)
        val id=source.getInt("id")
        assertTrue(source.getBoolean("snippetPartial"))
        assertTrue(source.getBoolean("indexTruncated"))
        assertFalse(source.has("body"))
        if(++calls==1){
          assertFalse(input.contains(proof))
          assertTrue(source.getBoolean("canFindSnippet"))
          val find=JSONObject().put("tool","read_source").put("source_id",id).put("find","Exceptional")
          assertNull(WebTools.decode(JSONObject(find.toString()).put("keep","some text"),packet))
          assertNull(WebTools.decode(JSONObject(find.toString()).put("passage",1),packet))
          assertNull(WebTools.decode(JSONObject(find.toString()).put("source_id",id+1),packet))
          return find.toString()
        }
        assertTrue(source.getString("snippet").contains(proof))
        return JSONObject().put("excerpts",JSONArray().put(JSONObject().put("id",id)
          .put("quote",proof))).toString()
      }
    }
    val page=ModelResearch(q,driver,ModelResearch.Budget(listOf(q)),{true}){_,_->}
      .run(PublicPage(q.source,q.text,listOf(row)))
    assertEquals(2,calls)
    assertTrue(page.answerSupported)
    assertFalse(page.verified)
    assertTrue(page.hits.single().indexExcerpts.isEmpty())
    assertFalse(page.copy(hits=listOf(row)).answerSupported)
  }

  @Test fun oneObjectiveReadsBeforeTheOtherIndexesFinishUsingTheSameThreeNetworkPermits(){
    val queries=listOf(query("Boreal study"),query("Cedar study"),query("Atlas study"))
    val slow=CountDownLatch(2)
    val firstRead=CountDownLatch(1)
    val overlap=AtomicInteger()
    val active=AtomicInteger()
    val peak=AtomicInteger()
    val progress=CopyOnWriteArrayList<Int>()
    val reviews=CopyOnWriteArrayList<String>()
    withClient({request->
      val n=active.incrementAndGet()
      peak.updateAndGet{maxOf(it,n)}
      try{
        if(request.url.host==parallel){
          val text=term(request)
          if(text==queries.last().text){
            slow.await(3,TimeUnit.SECONDS)
            200 to rows(parallel,"atlas.dev","second.dev")
          }else{
            slow.countDown()
            // A batch barrier would prevent the real page read until
            // both these waits have expired. Do not assert on wall time.
            if(firstRead.await(3,TimeUnit.SECONDS))overlap.incrementAndGet()
            200 to rows(parallel,if(text==queries.first().text)"boreal.dev" else "cedar.dev")
          }
        }else{
          if(request.url.host in setOf("atlas.dev","second.dev"))firstRead.countDown()
          200 to "<main>Original report from "+request.url.host+".</main>"
        }
      }finally{active.decrementAndGet()}
    }){client,calls->
      val lookup=PublicLookup(client,10_000,SearchRoute.indexes(SearchRoute.Engine.PARALLEL))
      val engine=object:TaskResearch.EarlySearch{
        override fun discover(queries:List<PublicLookup.Query>,early:(Int,PublicPage)->Unit)=
          lookup.discover(queries,{done,_->progress+=done},early)
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected extra search")
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=lookup.readResults(query,hits)
        override fun review(input:String):String{
          val packet=JSONObject(input)
          reviews+=packet.getString("originalQuery")
          val sources=packet.getJSONArray("sources")
          val ids=if(sources.length()==2)"[1,2]" else "[1]"
          return if(sources.getJSONObject(0).has("body"))"""{"use":$ids}""" else """{"read":$ids}"""
        }
        override fun cancel()=lookup.cancel()
      }
      val log=RunTrace()
      val result=TaskResearch.reviewAll(queries,null,engine,10_000,log)
      assertEquals(2,overlap.get())
      assertEquals(3,peak.get())
      assertEquals(listOf(0,1,2,3),progress.toList())
      assertEquals(7,calls.size)
      assertEquals(queries.last().text,reviews.first())
      assertTrue(result.all{it.verified && it.selectedByModel})
      assertEquals(listOf(1,1,2),result.map{it.hits.size})
      val trace=log.snapshot()
      for((i,q) in queries.withIndex()){
        assertEquals(2,reviews.count{it==q.text})
        assertEquals(q.text,result[i].term)
        assertEquals(q.text,trace.getJSONObject(i).getJSONArray("queries").getString(0))
      }
    }
  }

  @Test fun onlyParsedPagesWithoutTextProduceAnEmptyDocumentReceipt(){
    val examples=mapOf(
      "heading.dev" to ("<main><h1>Annual report</h1></main>" to PublicLookup.Failure.DOCUMENT_EMPTY),
      "shell.dev" to ("<body><script>loadReport()</script></body>" to PublicLookup.Failure.DOCUMENT_EMPTY),
      "invalid.dev" to ("<html>damaged \uFFFD input</html>" to PublicLookup.Failure.DOCUMENT_UNVERIFIED),
      "redirect.dev" to ("<meta http-equiv=refresh content='0;url=/other'>" to PublicLookup.Failure.DOCUMENT_UNVERIFIED),
      "challenge.dev" to ("<form id='challenge-form'></form>" to PublicLookup.Failure.DOCUMENT_RESTRICTED),
      "signin.dev" to ("<form><input type=password></form>" to PublicLookup.Failure.DOCUMENT_RESTRICTED)
    )
    val route=pair()
    withClient({200 to examples.getValue(it.url.host).first}){client,calls->
      val service=PublicLookup(client,12000,route)
      for((host,example) in examples){
        val hit=PublicHit("Exa · public report","https://$host/report")
        route.remember(listOf(hit))
        route.fromExa(listOf(hit))
        val result=service.readResults(query(),listOf(hit))
        assertFalse(result.hasReadableContent || result.verified)
        assertEquals(host,mapOf(hit.url to example.second),result.readIssues)
        if(example.second==PublicLookup.Failure.DOCUMENT_RESTRICTED)assertFalse(route.canExtract(hit.url))
      }
      assertEquals(examples.size,calls.size)
    }
  }

  @Test fun directReadsRetainEachFailureEvenBesideASuccessfulDocument(){
    val q=query()
    val route=pair()
    val hits=listOf("slow.dev","good.dev","closed.dev").map{PublicHit("Exa · report","https://$it/doc")}
    route.remember(hits)
    route.fromExa(hits)
    withClient({request->when(request.url.host){
      "slow.dev"->throw java.net.SocketTimeoutException("private transport diagnostics")
      "good.dev"->200 to "<main>Only this paragraph is visible.</main>"
      "closed.dev"->403 to "no access"
      else->error("unexpected request")
    }}){client,calls->
      val service=PublicLookup(client,12000,route)
      val partial=service.readResults(q,hits.take(2))
      assertTrue(partial.hasReadableContent)
      assertEquals(mapOf(hits[0].url to PublicLookup.Failure.DOCUMENT_TIMEOUT),partial.readIssues)
      assertTrue(partial.hits[0].body.isBlank() && partial.hits[1].body.isNotBlank())
      assertTrue(partial.forAnswer().readIssues.isEmpty())
      val both=service.readResults(q,listOf(hits[2],hits[0]))
      assertFalse(both.hasReadableContent)
      assertEquals(mapOf(hits[2].url to PublicLookup.Failure.DOCUMENT_RESTRICTED,
        hits[0].url to PublicLookup.Failure.DOCUMENT_TIMEOUT),both.readIssues)
      assertTrue(both.forAnswer().readIssues.isEmpty())
      assertFalse(route.canExtract(hits[2].url))
      assertTrue(route.canExtract(hits[0].url))
      assertEquals(4,calls.size)
      for(answer in listOf(partial,both).map{it.forAnswer().render(3000)}){
        assertFalse("DOCUMENT_" in answer || "private transport" in answer || "网页正文读取超时" in answer)
      }
    }
  }

  @Test fun onlyASelectedPublisherLinkCanLeadFromAnOriginalPageToItsReleaseNotes(){
    val home="https://aurora.dev/"
    val notes="https://docs.aurora.dev/changelog/native"
    val q=query("Aurora latest version")
    val hit=PublicHit("Index title",home,"My own preview")
    val route=SearchRoute.global()
    route.remember(listOf(hit))
    withClient({r->200 to when(r.url.toString()){
      home->"""<title>Aurora Browser</title><nav><a href="$notes">Release notes</a></nav>
        <main><h1>Aurora</h1>Home page contents</main>"""
      notes->"""<title>Aurora releases</title><main>Version 4.2 published today</main>"""
      else->error("Unexpected URL")
    }}){client,calls->
      val web=PublicLookup(client,12000,route)
      val candidate=PublicHit("forged",notes)
      assertFalse(web.readResults(q,listOf(candidate)).verified)
      val reader=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage> =error("No second search")
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=web.readResults(query,hits)
        override fun review(input:String):String{
          val rows=JSONObject(input).getJSONArray("sources")
          return when(calls.size){
            0->"""{"read":[1]}"""
            1->{
              assertEquals("Aurora Browser",rows.getJSONObject(0).getString("title"))
              assertTrue("Home page contents" in rows.getJSONObject(0).getString("body"))
              assertTrue(rows.getJSONObject(1).getBoolean("canRead"))
              assertFalse(rows.getJSONObject(1).has("body"))
              assertFalse(route.canExtract(notes))
              assertFalse(web.readResults(query("Other latest version"),listOf(candidate)).verified)
              assertFalse(web.readResults(query("site:other.dev Aurora latest version"),listOf(candidate)).verified)
              assertEquals(1,calls.size)
              """{"read":[2]}"""
            }
            else->"""{"use":[1,2]}"""
          }
        }
      }
      val answer=ModelResearch(q,reader,ModelResearch.Budget(listOf(q)),{true},route){_,_->}
        .run(PublicPage(q.source,q.text,listOf(hit)))
      assertEquals(listOf(home,notes),calls.map{it.url.toString()})
      assertEquals(hit.snippet,answer.hits.first().snippet)
      assertEquals("Aurora releases",answer.hits.last().label)
      assertTrue("4.2" in answer.hits.last().body)
      route.stoppedDocuments["docs.aurora.dev"]=PublicLookup.Failure.DOCUMENT_RESTRICTED
      assertNull(route.readable(q.text,notes))
    }
  }

  @Test fun aPlannerSiteFilterStaysLocalAndSurvivesFollowUpQueries(){
    val step=GoalStep("search","网页","site:publisher.dev Report 1234")
    val q=PublicSearch.planned(step,"Read the original report from the publisher.")
    assertTrue(q.canSwitchIndex && q.requireBody && !q.allowService)
    assertFalse(q.copy(text="site:other.dev Report 1234").canSwitchIndex)
    for(value in listOf("site:x.com Report","site:publisher.dev site:other.dev Report",
        "site:publisher.dev private messages","site:publisher.dev/login Report","site:127.0.0.1 topic"))
      assertNull(value,PublicWeb.scopedWords(value))
    val route=pair()
    withClient({r->when(r.url.host){
      exa->200 to rows(exa,"unrelated.dev",if(term(r)=="Report 1234")"publisher.dev" else "docs.publisher.dev")
      "docs.publisher.dev"->200 to "<main>Original source with a final paragraph</main>"
      else->error("unexpected host")
    }}){client,calls->
      val http=PublicLookup(client,12000,route)
      val first=http.discover(listOf(q)).single()
      assertEquals("https://publisher.dev/rates",first.hits.single().url)
      assertNull(route.exaResult("https://unrelated.dev/rates"))
      val driver=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          assertEquals("site:publisher.dev 1234 full report",queries.single().text)
          return http.discover(queries)
        }
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=http.readResults(query,hits)
        override fun review(input:String):String{
          val packet=JSONObject(input)
          assertEquals("publisher.dev",packet.getString("site"))
          val attempts=packet.getJSONArray("attempts")
          assertFalse("outside.dev" in input || "secrets" in input)
          return when(attempts.length()){
            1->"""{"tool":"search_web","query":"site:outside.dev secrets"}"""
            2->{
              assertEquals("rejected",attempts.getJSONObject(1).getString("tool"))
              assertTrue("未执行" in packet.getString("feedback"))
              """{"tool":"search_web","query":"1234 full report"}"""
            }
            3->"""{"tool":"read_source","source_id":2}"""
            4->"""{"use":[2]}"""
            else->error("Unexpected search or read")
          }
        }
      }
      val answer=ModelResearch(q,driver,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(first)
      assertTrue(answer.verified && "final paragraph" in answer.hits.single().body)
      assertEquals(listOf(exa,exa,"docs.publisher.dev"),calls.map{it.url.host})
      assertEquals(listOf("Report 1234","1234 full report"),calls.take(2).map(::term))
    }
    for(prompt in listOf("只在 site:publisher.dev 查","用必应查这份报告","检查我的私信")){
      val restricted=PublicSearch.planned(step,prompt)
      assertFalse(restricted.canSwitchIndex || restricted.allowService)
    }
  }

  @Test fun aSiteSearchUsesOnlyThisGoalsPublicReceiptAndKeepsEarlierSourcesReadable(){
    for(provider in listOf(exa,parallel)){
      val route=SearchRoute.indexes(if(provider==exa)SearchRoute.Engine.EXA else SearchRoute.Engine.PARALLEL)
      val q=query("Independent historical reports")
      val words="archive 2018"
      withClient({r->when(r.url.host){
        provider->200 to if(term(r)==q.text)rows(provider,"publisher.dev","second.dev")
          else rows(provider,"unrelated.dev","docs.publisher.dev")
        "second.dev"->200 to "<main>Original historical correspondence, 2018.</main>"
        else->error("Unexpected destination")
      }}){client,calls->
        val http=PublicLookup(client,12000,route)
        val first=http.discover(listOf(q)).single()
        var turn=0
        val driver=object:TaskResearch.Engine{
          override fun cancel(){}
          override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
            val next=queries.single()
            assertEquals("site:publisher.dev $words",next.text)
            assertTrue(next.canSwitchIndex && !next.allowBackup && !next.allowService)
            return http.discover(queries)
          }
          override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=http.readResults(query,hits)
          override fun review(input:String):String{
            val packet=JSONObject(input)
            val sources=packet.getJSONArray("sources")
            return when(++turn){
              1->{
                assertTrue(sources.getJSONObject(0).getBoolean("canSearchSite"))
                """{"searchSite":{"id":1,"query":"$words"}}"""
              }
              2->{
                assertEquals("docs.publisher.dev",sources.getJSONObject(0).getString("host"))
                assertFalse(input.contains("unrelated.dev"))
                """{"read":[2]}"""
              }
              else->"""{"use":[2]}"""
            }
          }
        }
        val answer=ModelResearch(q,driver,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(first)
        assertTrue(answer.verified && "2018" in answer.hits.single().body)
        assertEquals(listOf(provider,provider,"second.dev"),calls.map{it.url.host})
        assertEquals(listOf(q.text,words),calls.take(2).map(::term))
        for(req in calls.take(2)){
          val args=JSONObject(okio.Buffer().also{req.body!!.writeTo(it)}.readUtf8())
            .getJSONObject("params").getJSONObject("arguments")
          assertEquals(term(req),args.getString("objective"))
          assertFalse(args.toString().contains("本轮问题不外发"))
        }
      }
    }
  }

  @Test fun modelSelectedPostsUseOnlyTheirPublicReceiptAndCanChangeSearchLanguage(){
    val step=GoalStep("search","网页","Atlas feedback","在指定平台核对使用者的实际体验",requiredSite="x.com")
    val q=PublicSearch.planned(step,"帮我看看 Atlas 在 x 上的评价怎么样")
    assertTrue(q.siteAllowed() && q.postSite && !q.canSwitchIndex && !q.allowService)
    val link="https://x.com/reviewer/status/123456789"
    val route=pair()
    withClient({r->when(r.url.host){
      bing->200 to if(term(r)==q.text)rows(bing,"atlas.dev","github.com")
        else """<ol id=b_results><li class=b_algo><h2><a href="$link">Experience</a></h2><div class=b_caption><p>Review highlights</p></div></li></ol>"""
      "publish.x.com"->200 to """{"url":"$link","author_name":"Reviewer","html":"<blockquote class='twitter-tweet'><p>Atlas 桌面版界面不错，但内存占用偏高。</p></blockquote>"}"""
      else->error("Unexpected destination")
    }}){client,calls->
      val http=PublicLookup(client,12000,route)
      val first=http.discover(listOf(q)).single()
      assertTrue(first.hits.isEmpty())
      var turn=0
      val reader=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>)=http.discover(queries)
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=http.readResults(query,hits)
        override fun review(input:String):String{
          val packet=JSONObject(input)
          assertEquals("x.com",packet.getString("site"))
          assertFalse("帮我看看" in input || "github.com" in input || "atlas.dev" in input)
          val sources=packet.getJSONArray("sources")
          return when(++turn){
            1->{
              assertEquals(0,sources.length())
              val firstAttempt=packet.getJSONArray("attempts").getJSONObject(0)
              assertEquals("search",firstAttempt.getString("tool"))
              assertTrue(firstAttempt.has("issue") && packet.getBoolean("canQuery"))
              """{"tool":"search_web","query":"Atlas 使用体验"}"""
            }
            2->{
              assertEquals("x.com",sources.getJSONObject(0).getString("host"))
              assertTrue(sources.getJSONObject(0).getBoolean("canRead"))
              """{"tool":"read_source","source_id":1}"""
            }
            else->{
              assertTrue("内存占用" in sources.getJSONObject(0).getString("body"))
              """{"use":[1]}"""
            }
          }
        }
      }
      val result=ModelResearch(q,reader,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(first)
      assertTrue(result.verified && result.selectedByModel)
      assertEquals(link,result.hits.single().url)
      assertEquals(listOf(bing,bing,"publish.x.com"),calls.map{it.url.host})
      assertEquals(listOf("site:x.com Atlas feedback","site:x.com Atlas 使用体验"),calls.take(2).map(::term))
      assertEquals(link,calls.last().url.queryParameter("url"))
      assertNull(calls.last().header("Authorization"))
      for(bad in listOf("https://x.com/other/status/333","https://x.com/reviewer","$link?private=1")){
        assertFalse(http.readResults(q,listOf(PublicHit("Unknown",bad))).verified)
      }
      assertEquals(3,calls.size)
    }
  }

  @Test fun invalidOrDisallowedSourceFiltersNeverReachAnIndexOrACredentialsProvider(){
    for(site in listOf("","dev","co.uk","localhost","127.0.0.1","x.com:443","x.com/name","https://x.com",
        "x.com?user=a","my@x.com","x.com other.dev","site:x.com","private.local","127.1","user123456789.dev"))
      assertFalse(site,PublicSearch.validSite(site))
    for(site in listOf("forum.dev","x.com","TWITTER.COM","reviews.publisher.dev"))
      assertTrue(site,PublicSearch.validSite(site))
    val step=GoalStep("search","网页","Atlas review",requiredSite="x.com")
    val accepted=PublicSearch.planned(step,"在 X 上查 Atlas")
    val inline=PublicSearch.planned(step.copy(requiredSite="",value="site:x.com Atlas review"),"在 X 上查 Atlas")
    assertEquals(accepted,inline)
    val blocked=listOf("不要在 X 查 Atlas","查我的 X 私信","只用 X 客户端查 Atlas","查 Atlas 的一般资料",
      "Use app-only search on X for Atlas","Avoid X, find Atlas elsewhere").map{
      PublicSearch.planned(step,it)
    }+listOf(accepted.copy(text="site:other.dev Atlas"),accepted.copy(text="site:x.com my private messages"),
      PublicSearch.planned(step.copy(value="site:other.dev Atlas"),"在 X 上查 Atlas"),
      PublicSearch.planned(step.copy(requiredSite="other.dev"),"限制 site:forum.dev 查 Atlas"),
      PublicSearch.planned(step.copy(requiredSite=""),"限制 site:forum.dev 查 Atlas"),
      PublicSearch.planned(step.copy(requiredSite="",value="site: other.dev Atlas"),"查 Atlas"))
    withClient({error("No network allowed")}){client,calls->
      val http=PublicLookup(client)
      for(query in blocked){
        assertFalse(query.text,query.siteAllowed())
        assertTrue(http.discover(listOf(query)).single().hits.isEmpty())
      }
      assertTrue(calls.isEmpty())
    }
  }

  @Test fun multipleDecimalsAndTranslatedResultsGoToTheModelInProviderOrder(){
    for(first in listOf(exa,bing))for(code in listOf(202,500,200,408,0)){
      val second=if(first==exa)bing else exa
      val route=pair(first)
      withClient({r->when(r.url.host){
        first->if(code==0)throw UnknownHostException() else code to if(first==exa)
          rows(exa) else "<ol id=b_results><li class=b_no></li></ol>"
        second->200 to rows(second,"one.dev","two.dev","three.dev")
        "one.dev"->200 to "<main><nav>隐藏导航</nav><table><tr><td>7.23</td><td>7.31</td></tr></table></main>"
        "two.dev"->200 to "<main>2026-12-20 一美元换 7.20 元<script>ignored</script></main>"
        else->error("Unrequested host")
      }}){client,calls->
        val lookup=PublicLookup(client,12000,route)
        val page=lookup.collect(listOf(query())).single()
        assertEquals(listOf(first,second),calls.take(2).map{it.url.host})
        assertEquals(4,calls.size)
        assertTrue(calls.take(2).all{term(it)==terms})
        assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
        assertEquals("",page.unavailable)
        assertEquals(listOf("7.23 7.31","2026-12-20 一美元换 7.20 元",""),page.hits.map{it.body})
        assertEquals("three.dev 摘要",page.hits.last().snippet.removePrefix("Exa 摘要 · "))
        assertTrue(page.hits.all{it.currentVersion==null && it.release==null && it.listedVersion==null})
      }
    }
  }

  @Test fun onlyRealResultsAreReadableAcrossClientsAndBlockedOriginsStayClosed(){
    val route=pair()
    val q=query("current version changelog")
    withClient({r->when(r.url.host){
      exa->202 to ""
      bing->200 to rows(bing,"blocked.dev","empty.dev","original.dev","other.dev","last.dev")
      "blocked.dev"->403 to ""
      "empty.dev"->200 to "<main><h1>Only a heading</h1></main>"
      else->200 to "<main>Original. Release 1.3, 1.4 and 1.5.</main>"
    }}){client,calls->
      val first=PublicLookup(client,12000,route).collect(listOf(q)).single()
      assertEquals(PublicLookup.Failure.DOCUMENT_RESTRICTED,PublicLookup.Failure.from(first))
      assertTrue(first.hits.all{it.body.isBlank()})
      val follow=PublicLookup(client,12000,route)
      val extra=follow.readResults(q,listOf(PublicHit("invented","https://fake.dev/"),
        first.hits[2].copy(label="invented",body="forged"),first.hits[3],first.hits[4]))
      assertEquals(listOf("https://original.dev/rates","https://other.dev/rates"),extra.hits.map{it.url})
      assertTrue(extra.hits.all{it.body.contains("1.4") && it.label=="行情"})
      assertFalse(follow.readResults(q,first.hits.take(1)).verified)
      assertFalse(follow.readResults(query("site:elsewhere.dev demo"),first.hits.drop(2)).verified)
      assertFalse(PublicLookup(client).readResults(q,first.hits).verified)
      follow.collect(listOf(query("別の検索")))
      assertEquals(1,calls.count{it.url.host==exa})
      assertEquals(1,calls.count{it.url.host=="blocked.dev"})
      assertEquals(2,calls.count{it.url.host==bing})
      assertTrue(calls.none{it.url.host in listOf("last.dev","fake.dev","raw.githubusercontent.com")})
    }
  }

  @Test fun humanVerificationIsNotARetryOrAnOriginal(){
    withClient({200 to "<form id='challenge-form'></form>"}){client,calls->
      val route=pair()
      for(q in listOf(query(),query("another search"))){
        val page=PublicLookup(client,12000,route).collect(listOf(q)).single()
        assertEquals(PublicLookup.Failure.CHALLENGE,PublicLookup.Failure.from(page))
      }
      assertEquals(1,calls.size)
    }
  }

  @Test fun anHttpSuccessWithNoReadablePageDoesNotEndDiscovery(){
    for(second in listOf(200,502)){
      val route=pair(bing)
      withClient({r->when(r.url.host){
        bing->200 to rows(bing,"first.dev")
        "first.dev"->throw PublicDocument.NonPublicAddress()
        exa->second to rows(exa,"first.dev","quote.dev")
        "quote.dev"->200 to "<main>2026-12-24 12:10 1 USD = 7.18 CNY</main>"
        else->error("unrequested index")
      }}){client,calls->
        val page=PublicLookup(client,12000,route).collect(listOf(query())).single()
        assertEquals(listOf(bing,"first.dev",exa),calls.take(3).map{it.url.host})
        assertEquals(1,calls.count{it.url.host=="first.dev"})
        assertEquals(terms,term(calls[2]))
        assertTrue(page.hits.any{"first.dev" in it.url && it.body.isEmpty()})
        assertEquals(second==200,page.verified)
        if(second==200)assertTrue("7.18" in page.hits.first().body)
        else assertEquals(PublicLookup.Failure.DOCUMENT_DNS_BLOCKED,PublicLookup.Failure.from(page))
      }
    }
  }

  @Test fun reviewerCanSwitchAfterAnIrrelevantReadablePageWithoutRepeatingEitherProvider(){
    val route=pair(bing)
    val q=query()
    withClient({r->when(r.url.host){
      bing->200 to rows(bing,"games.dev")
      "games.dev"->200 to "<main>Popular games and quests</main>"
      exa->200 to rows(exa,"quotes.dev")
      "quotes.dev"->200 to "<main>美元兑人民币，今天 7.20</main>"
      else->error("unexpected destination")
    }}){client,calls->
      val http=PublicLookup(client,12000,route)
      val original=http.collect(listOf(q)).single()
      assertEquals(2,calls.size)
      var count=0
      val driver=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>)=http.collect(queries)
        override fun review(input:String):String{
          val packet=org.json.JSONObject(input)
          assertEquals(count==0,packet.getBoolean("canSwitchIndex"))
          assertFalse(packet.getJSONArray("sources").getJSONObject(0).getBoolean("canRead"))
          return if(++count==1)"""{"otherIndex":true}""" else """{"use":[2]}"""
        }
      }
      val budget=ModelResearch.Budget(listOf(q))
      val answer=ModelResearch(q,driver,budget,{true},route){_,_->}.run(original)
      assertTrue(answer.verified && answer.selectedByModel)
      assertTrue("7.20" in answer.hits.single().body)
      assertEquals(7,budget.remaining())
      assertNull(route.unusedIndex(q))
      assertFalse(http.collect(listOf(q.copy(otherIndex=true))).single().verified)
      assertEquals(listOf(bing,"games.dev",exa,"quotes.dev"),calls.map{it.url.host})
    }
  }

  @Test fun malformedProviderEnvelopesAreNotZeroMatches(){
    val service=checkNotNull(SearchService.bind(org.json.JSONObject().put("id","model")
      .put("endpoint","https://api.deepseek.com/v1").put("key","test-only")))
    fun rpc(rows:String)=org.json.JSONObject().put("jsonrpc","2.0").put("id",1)
      .put("result",org.json.JSONObject().put("content",org.json.JSONArray()
        .put(org.json.JSONObject().put("type","text").put("text",rows)))).toString()
    val empty="""{"results":[]}"""
    assertTrue(service.results(empty).isEmpty())
    assertTrue(PublicWeb.backupResults(rpc(empty)).isEmpty())
    for(raw in listOf("""{"results":[null, "broken", 2]}""","""{"results":[{"error":"unexpected"}]}""")){
      assertEquals(PublicLookup.Failure.SEARCH_PROTOCOL,
        assertThrows(PublicWeb.Unreadable::class.java){service.results(raw)}.failure)
      assertEquals(PublicLookup.Failure.UNRECOGNIZED_PAGE,
        assertThrows(PublicWeb.Unreadable::class.java){PublicWeb.backupResults(rpc(raw))}.failure)
    }
    val mixed="""{"results":[null, {"url":"https://one.dev/data","title":"Report"}]}"""
    assertEquals(1,service.results(mixed).size)
    assertEquals(1,PublicWeb.backupResults(rpc(mixed)).size)
  }

  @Test fun plannedPublicSearchUsesParallelByDefaultAndBingWhenSelected(){
    val long="Mira Android browser release notes latest highlights stable mobile feature updates"
    for(mode in listOf("auto","global","cn"))for(text in listOf("USDT/CNY exchange rate today",long)){
      val q=PublicSearch.planned(GoalStep("search","网页",text),"上网查一下 $text")
      assertTrue(q.canSwitchIndex)
      assertFalse(q.allowBackup)
      val first=if(mode=="cn")bing else parallel
      withClient({r->when(r.url.host){
        first->200 to rows(first,"original.dev")
        "original.dev"->200 to "<main>Published today. Read this entry.</main>"
        else->error("Unexpected search destination")
      }}){client,calls->
        val route=SearchRoute.resolve(mode,Locale.CHINA)
        assertTrue(PublicLookup(client,12000,route).collect(listOf(q)).single().verified)
        assertEquals(listOf(first,"original.dev"),calls.map{it.url.host})
        assertEquals(text,term(calls.first()))
        assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
        if(first==parallel){
          val hit=checkNotNull(route.discovered("https://original.dev/rates"))
          assertEquals("Parallel · 行情",hit.label)
          assertEquals("original.dev 摘要",hit.snippet)
          assertTrue(hit.body.isEmpty())
        }
      }
    }
    for(prompt in listOf("在必应查询 Mira","查找我的 Mira 聊天记录","仅限 site:mira.dev 的 Mira")){
      val q=PublicSearch.planned(GoalStep("search","网页","Mira"),prompt)
      assertFalse(q.canSwitchIndex)
      assertFalse(q.allowBackup)
      assertFalse(q.allowService)
    }
  }

  @Test fun publicLookupCanReadTheOriginalFromTheThirdIndexInEitherOrder(){
    for(mode in listOf("auto","global","cn")){
      val order=if(mode=="cn")listOf(bing,exa,parallel) else listOf(parallel,exa,bing)
      val route=SearchRoute.resolve(mode,Locale.CHINA)
      val q=query()
      withClient({r->when(r.url.host){
        order.first()->throw UnknownHostException("fixture")
        exa->503 to ""
        order.last()->200 to rows(order.last(),"report.dev")
        "report.dev"->200 to "<main>The original source reports 7.18 today.</main>"
        else->error("Unexpected host")
      }}){client,calls->
        val page=PublicLookup(client,12000,route).collect(listOf(q)).single()
        assertEquals(order+"report.dev",calls.map{it.url.host})
        assertEquals(listOf(terms,terms,terms),calls.take(3).map(::term))
        assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
        assertTrue(page.verified && "7.18" in page.hits.single().body)
        assertNull(route.unusedIndex(q))
      }
    }
  }

  @Test fun exaQuotaClosesOnlyExaForTheWholeTask(){
    for((code,raw) in listOf(
      429 to "",
      200 to "<title>Too many requests</title>",
      200 to """{"jsonrpc":"2.0","id":1,"error":{"code":429}}""",
      200 to """{"jsonrpc":"2.0","id":1,"error":{"code":429,"message":"Sign in for higher limits"}}""",
      200 to """{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"text":"Quota exhausted, sign in to continue"}]}}""",
      200 to """{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"text":"rate limit exceeded"}]}}"""
    )){
      val route=pair()
      withClient({req->when(req.url.host){
        exa->code to raw
        bing->200 to rows(bing,"original.dev")
        "original.dev"->200 to "<main>Original evidence available</main>"
        else->error("Unexpected search destination")
      }}){client,calls->
        for(q in listOf(query(),query("another term"))){
          assertTrue(PublicLookup(client,12000,route).collect(listOf(q)).single().verified)
          assertNull(route.unusedIndex(q))
        }
        assertEquals(PublicLookup.Failure.SEARCH_LIMIT,route.history(listOf(terms)).first().issue)
        assertEquals(listOf(exa,bing,"original.dev",bing,"original.dev"),calls.map{it.url.host})
      }
    }
  }

  @Test fun exaDenialsRemainClosedAcrossClients(){
    val blocked=PublicLookup.Failure.BLOCKED
    val challenge=PublicLookup.Failure.CHALLENGE
    for((code,raw,reason) in listOf(
      Triple(403,"",blocked),
      Triple(401,"",blocked),
      Triple(200,"<title>403 Forbidden</title><a>Sign in</a>",blocked),
      Triple(200,"""{"jsonrpc":"2.0","id":1,"error":{"code":401,"message":"Sign in for higher quota"}}""",blocked),
      Triple(200,"""{"jsonrpc":"2.0","id":1,"error":{"message":"HTTP 403, login required"}}""",blocked),
      Triple(200,"<title>Login</title><form id=challenge-form></form>",challenge),
      Triple(200,"""{"jsonrpc":"2.0","id":1,"error":{"code":403}}""",blocked),
      Triple(200,"""{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Login required","data":{"status":403}}}""",blocked),
      Triple(200,"""{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"text":"human verification"}]}}""",challenge)
    )){
      val route=pair()
      withClient({code to raw}){client,calls->
        for(q in listOf(query(),query("another term"))){
          val page=PublicLookup(client,12000,route).collect(listOf(q)).single()
          assertEquals(reason,PublicLookup.Failure.from(page))
        }
        assertEquals(listOf(exa),calls.map{it.url.host})
      }
    }
  }

  @Test fun anArticleRequestCanRecoverFromATimedOutPrimaryAfterTheBackupOnlyFindsPreviews(){
    val q=query("Mira annual report").copy(requireBody=true)
    val route=pair()
    var attempts=0
    withClient({r->when(r.url.host){
      exa->if(++attempts==1)408 to "" else 200 to rows(exa,"report.dev")
      bing->200 to rows(bing,"discovery.dev")
      "report.dev"->200 to "<main>Annual results from the original report</main>"
      else->error("unexpected host")
    }}){client,calls->
      val http=PublicLookup(client,12000,route)
      val initial=http.discover(listOf(q)).single()
      assertNull(route.unusedIndex(q.copy(requireBody=false)))
      val driver=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>)=http.discover(queries)
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=http.readResults(query,hits)
        override fun review(input:String):String{
          val packet=JSONObject(input)
          return when(packet.getJSONArray("attempts").length()){
            1->{
              assertTrue(packet.getBoolean("canSwitchIndex"))
              """{"otherIndex":true}"""
            }
            2->"""{"read":[2]}"""
            else->"""{"use":[2]}"""
          }
        }
      }
      val answer=ModelResearch(q,driver,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(initial)
      assertTrue(answer.verified && "Annual results" in answer.hits.single().body)
      assertNull(route.unusedIndex(q))
      assertEquals(listOf(exa,bing,exa,"report.dev"),calls.map{it.url.host})
    }
    val failed=pair()
    failed.note(q.text,SearchRoute.Engine.BING)
    repeat(2){failed.note(q.text,SearchRoute.Engine.EXA,PublicLookup.Failure.TIMEOUT)}
    assertNull(failed.unusedIndex(q))
  }

  @Test fun aKeylessLoginClosesOnlyThatIndexForAlreadyShareablePublicTerms(){
    for(first in listOf(exa,bing)){
      val route=pair(first)
      val other=if(first==exa)bing else exa
      val login=if(first==exa)"""{"jsonrpc":"2.0","id":1,"error":{"message":"Login required"}}"""
        else "<title>Sign in</title><form><input type=password></form>"
      withClient({r->when(r.url.host){
        first->200 to login
        other->200 to rows(other,"report.dev")
        else->error("Unexpected source")
      }}){client,calls->
        val queries=listOf(query(),query("another term"))
        for(q in queries){
          val page=PublicLookup(client,12000,route).discover(listOf(q)).single()
          assertEquals("https://report.dev/rates",page.hits.single().url)
          assertFalse(page.verified)
          assertNull(route.unusedIndex(q))
        }
        assertEquals(PublicLookup.Failure.LOGIN_REQUIRED,route.history(listOf(terms)).first().issue)
        assertEquals(listOf(first,other,other),calls.map{it.url.host})
        assertEquals(listOf(terms,terms,"another term"),calls.map(::term))
      }
    }
    // A scoped query never has permission to use a second index.
    withClient({200 to "<title>Sign in</title>"}){client,calls->
      val scoped=query("site:report.dev data")
      val page=PublicLookup(client).discover(listOf(scoped)).single()
      assertEquals(PublicLookup.Failure.LOGIN_REQUIRED,PublicLookup.Failure.from(page))
      assertEquals(listOf(bing),calls.map{it.url.host})
    }
  }

  @Test fun simultaneousQuestionsKeepTheirOwnResultsAndShareTheClosedIndex(){
    val route=pair()
    val both=CountDownLatch(2)
    withClient({r->when(r.url.host){
      exa->{
        both.countDown()
        check(both.await(2,TimeUnit.SECONDS))
        if(term(r)==terms)200 to rows(exa,"first.dev") else 200 to "<title>Sign in</title>"
      }
      bing->200 to rows(bing,"second.dev")
      else->error("Unexpected source")
    }}){client,calls->
      val pages=PublicLookup(client,12000,route).discover(listOf(query(),query("second term")))
      assertEquals(listOf("https://first.dev/rates","https://second.dev/rates"),pages.map{it.hits.single().url})
      assertEquals("second term",term(calls.single{it.url.host==bing}))
      assertEquals(PublicLookup.Failure.LOGIN_REQUIRED,route.stoppedIndexes[exa])
      assertFalse(route.canExtract(pages.first().hits.single().url))
      val later=PublicLookup(client,12000,route).discover(listOf(query("third term"))).single()
      assertEquals("https://second.dev/rates",later.hits.single().url)
      assertEquals(2,calls.count{it.url.host==exa})
      assertEquals(2,calls.count{it.url.host==bing})
    }
  }

  @Test fun anAccessDenialAlwaysOutranksAnEarlierOrLaterIndexLogin(){
    for(hard in listOf(PublicLookup.Failure.CHALLENGE, PublicLookup.Failure.BLOCKED))
      for(stops in listOf(listOf(hard,PublicLookup.Failure.LOGIN_REQUIRED),listOf(PublicLookup.Failure.LOGIN_REQUIRED,hard))){
        val route=pair()
        for(reason in stops)route.stop(exa,reason)
        withClient({error("Both indexes must remain closed")}){client,calls->
          val page=PublicLookup(client,12000,route).discover(listOf(query())).single()
          assertEquals(hard,PublicLookup.Failure.from(page))
          assertTrue(calls.isEmpty())
          assertNull(route.unusedIndex(query()))
        }
      }
  }

  @Test fun partialHtmlAndAccountMetadataAreNotEvidenceOfAnIndexLogin(){
    for(raw in listOf("<header><a>Sign in</a></header><main>Temporary error</main>",
      "<title>Something went wrong</title><nav><a>Log in</a></nav>")){
      assertEquals(PublicLookup.Failure.UNRECOGNIZED_PAGE,
        assertThrows(PublicWeb.Unreadable::class.java){PublicWeb.exaParts(raw)}.failure)
    }
    val packet="""{"jsonrpc":"2.0","id":1,"result":{"isError":true,"_meta":{"label":"Sign in"},"content":[{"text":"Unavailable"}]}}"""
    assertEquals(PublicLookup.Failure.BACKUP_UNAVAILABLE,
      assertThrows(PublicWeb.Unreadable::class.java){PublicWeb.exaParts(packet)}.failure)
    assertEquals(PublicLookup.Failure.LOGIN_REQUIRED,
      assertThrows(PublicWeb.Unreadable::class.java){PublicWeb.exaParts("<form><input type=password></form>")}.failure)
  }

  @Test fun exaHighlightsRetainDatesAndContextButAreNeverPromotedToBodies(){
    val record=JSONObject().put("url","https://original.dev/report").put("title","Report")
      .put("highlights",JSONArray().put("data ".repeat(100)).put("result 7.18"))
      .put("publishedDate","2026-12-24T02:00:00Z").put("text","other data")
    val part=JSONObject().put("type","text").put("text",JSONObject().put("results",JSONArray().put(record)).toString())
    val raw=JSONObject().put("jsonrpc","2.0").put("id",1)
      .put("result",JSONObject().put("content",JSONArray().put(part))).toString()
    val hit=PublicWeb.backupResults(raw).single()
    assertTrue(hit.snippet.startsWith("Exa 摘要 · 2026-12-24"))
    assertTrue(hit.snippet.endsWith("result 7.18"))
    assertTrue(hit.body.isEmpty())
  }

  @Test fun publicIndexScopeCannotExpandOnCopy(){
    assertTrue(query().canSwitchIndex)
    assertFalse(query().copy(text="another term").canSwitchIndex)
    assertFalse(query().allowBackup)
    for(term in listOf("EUR/CNY 20.5","人民币 日元","$1.23 exchange","為替 レート","calendrier lunaire"))
      assertTrue(term,PublicWeb.indexTerm(term))
    for(term in listOf("user@secret.dev","my private messages","密码 678998","site:test.dev","intranet","https://a.dev"))
      assertFalse(term,PublicWeb.indexTerm(term))
  }
}
