package app.kivio.agent

import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SearchRouteTest{
  @Test fun cancelledWaitersAndFailedRequestsCannotPoisonSearchOrSuppressAnotherIndex()=runBlocking{
    val route=SearchRoute.global()
    val first=SearchRoute.Engine.PARALLEL
    val other=SearchRoute.Engine.EXA
    val gate=CompletableDeferred<Unit>()
    var calls=0
    val owner=async(start=CoroutineStart.UNDISPATCHED){
      route.previews(term,first){calls++;gate.await();emptyList()}
    }
    val waiter=async(start=CoroutineStart.UNDISPATCHED){
      route.previews(term,first){error("duplicate network request")}
    }
    waiter.cancelAndJoin()
    gate.complete(Unit)
    assertTrue(owner.await().isEmpty())
    assertTrue(route.previews(term,first){error("successful empty result was lost")}.isEmpty())
    assertEquals(1,calls)
    val failure=runCatching{route.previews(term,other){calls++;throw UnknownHostException()}}
    assertTrue(failure.exceptionOrNull() is UnknownHostException)
    route.previews(term,other){calls++;emptyList()}
    route.previews(term,first,purpose="Check release notes"){calls++;emptyList()}
    route.previews("$term guide",first){calls++;emptyList()}
    assertEquals(5,calls)
  }

  private val term="Mira accessibility"
  private val query=PublicSearch.query(GoalStep("search","网页",term),"请上网查 Mira accessibility")
  private val link="https://docs.mira.dev/help"
  private val result="""<ol id=b_results><li class=b_algo><a href="$link"><h2>Mira accessibility</h2></a>
    <div class=b_caption><p>Search preview only</p></div></li></ol>"""
  private val doc="<main><h1>Mira accessibility guide</h1><p>Support for large type across applications.</p></main>"
  private val userKey="synthetic-for-tests"
  private val providers=mapOf(
    "https://api.deepseek.com/v1" to "/v1/tools/search",
    "https://open.bigmodel.cn/api/paas/v4" to "/api/paas/v4/web_search",
    "https://api.moonshot.cn/v1" to "/v1/search",
    "https://api.moonshot.ai/v1" to "/v1/search",
    "https://api.kimi.com/coding/v1" to "/coding/v1/search",
    "https://dashscope.aliyuncs.com/compatible-mode/v1" to "/api/v1/services/aigc/text-generation/generation"
  )
  private fun profile(base:String=providers.keys.first())=JSONObject().put("endpoint",base+"/chat/completions")
    .put("id","s1").put("model","qwen-plus").put("key",userKey)
  private fun route(mode:String="profile:s1",base:String=providers.keys.first())=
    SearchRoute.resolve(mode,Locale.CHINA,SearchService.bind(profile(base)))
  private fun body(request:Request)=JSONObject(Buffer().also{request.body!!.writeTo(it)}.readUtf8())
  private fun synthetic(route:SearchRoute,count:Int=1,q:PublicLookup.Query=query,
      response:(Request)->Pair<Int,String>):Pair<List<PublicPage>,List<Request>>{
    val calls=CopyOnWriteArrayList<Request>()
    val client=OkHttpClient.Builder().addInterceptor{chain->
      val request=chain.request()
      calls.add(request)
      val (status,value)=response(request)
      Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
        .apply{if(status==302)header("Location",value)}
        .body(value.toResponseBody("text/html".toMediaType())).build()
    }.build()
    val lookup=PublicLookup(client,12000L,route)
    try{return List(count){lookup.collect(listOf(q)).single()} to calls.toList()}
    finally{lookup.cancel();client.dispatcher.executorService.shutdownNow();client.connectionPool.evictAll()}
  }
  private fun records(base:String):String{
    val row=JSONObject().put("title","Mira accessibility").put("content","untrusted provider excerpt")
      .put(if("bigmodel" in base)"link" else "url",link)
    val rows=JSONArray().put(row)
    return when{
      "deepseek" in base->JSONObject().put("results",rows)
      "bigmodel" in base->JSONObject().put("search_result",rows)
      "aliyuncs" in base->JSONObject().put("output",JSONObject().put("text","fictional answer")
        .put("search_info",JSONObject().put("search_results",rows)))
      else->JSONObject().put("search_results",rows)
    }.toString()
  }

  @Test fun aPartialDeliveryKeepsItsVerdictAndCannotBeConsumedAsACompleteAnswer(){
    val route=SearchRoute.global()
    val hit=PublicHit(term,link,body="Large type is supported.")
    val page=PublicPage(query.source,term,listOf(hit),selectedByModel=true)
    val text="Large type is supported. <$link> Other settings are unconfirmed."
    val pages=listOf(page)
    val receipts=listOf(link)
    route.offerAnswer(term,page,text,complete=false)
    val answer=route.takeDelivery(term,pages,receipts)!!
    assertEquals(text,answer.text)
    assertFalse(answer.complete)
    assertNull(route.takeDelivery(term,pages,receipts))
    route.offerAnswer(term,pages,text,complete=false)
    assertNull(route.takeAnswer(term,page,receipts))
    assertNull(route.takeDelivery(term,pages,receipts))
    route.offerAnswer(term,page,hit.body)
    assertTrue(route.takeDelivery(term,pages,receipts)!!.complete)
    assertNull(route.takeAnswer(term,pages,receipts))
  }

  @Test fun partialDeliveriesRequireTheSameTurnPagesReceiptsAndIndexPermission(){
    val route=SearchRoute.global()
    val hit=PublicHit(term,link,body="Large type is supported.")
    val page=PublicPage(query.source,term,listOf(hit),selectedByModel=true)
    val pages=listOf(page,PublicPage(query.source,"Other settings",unavailable="Missing"))
    val receipts=listOf(link)
    fun offer()=route.offerAnswer(term,pages,hit.body,complete=false)
    offer()
    assertNull(route.takeDelivery("another question",pages,receipts))
    assertNull(route.takeDelivery(term,pages,receipts))
    offer()
    assertNull(route.takeDelivery(term,pages.reversed(),receipts))
    offer()
    assertNull(route.takeDelivery(term,pages,emptyList()))
    offer()
    assertFalse(route.takeDelivery(term,pages,receipts)!!.complete)
    val preview=page.copy(hits=listOf(hit.copy(snippet=hit.body,body="")))
    route.offerAnswer(term,preview,hit.body,complete=false)
    assertNull(route.takeDelivery(term,listOf(preview),receipts))
    offer()
    route.stop(SearchRoute.PARALLEL_HOST,PublicLookup.Failure.CHALLENGE)
    assertNull(route.takeDelivery(term,pages,receipts))
  }

  @Test fun publicIndexOrderFollowsTheSelectedPreferenceRegardlessOfLocale(){
    val global=listOf(SearchRoute.Engine.PARALLEL,SearchRoute.Engine.EXA,SearchRoute.Engine.BING)
    val domestic=listOf(SearchRoute.Engine.BING,SearchRoute.Engine.EXA,SearchRoute.Engine.PARALLEL)
    val exa=listOf(SearchRoute.Engine.EXA,SearchRoute.Engine.PARALLEL,SearchRoute.Engine.BING)
    assertTrue("exa" in SearchRoute.choices)
    assertEquals(global,SearchRoute.global().freeIndexes)
    for(locale in listOf(Locale.US,Locale.CHINA)){
      for(mode in listOf("auto","global"))assertEquals(global,SearchRoute.resolve(mode,locale).freeIndexes)
      assertEquals(domestic,SearchRoute.resolve("cn",locale).freeIndexes)
      val chosen=SearchRoute.resolve("exa",locale)
      assertEquals(exa,chosen.freeIndexes)
      assertEquals(SearchRoute.resolve("auto",locale).domestic,chosen.domestic)
    }
  }

  @Test fun automaticRouteUsesLocaleAndCanBeOverriddenWithoutAProfile(){
    for(locale in listOf(Locale.CHINA,Locale.CHINESE,Locale.forLanguageTag("en-CN"),Locale.forLanguageTag("zh-Hans")))
      assertTrue(SearchRoute.resolve("auto",locale).domestic)
    for(locale in listOf(Locale.US,Locale.TAIWAN,Locale.forLanguageTag("zh-Hant-HK")))
      assertFalse(SearchRoute.resolve("auto",locale).domestic)
    assertFalse(SearchRoute.resolve("global",Locale.CHINA).domestic)
    assertTrue(SearchRoute.resolve("cn",Locale.US).domestic)
    for(mode in listOf("cn","global","auto","exa","profile:other","mistake"))assertNull(route(mode).firstService(query))
    assertNull(route().firstService(PublicLookup.Query("网页",term)))
    assertNull(route().firstService(query.copy(text="Mira 合成地名")))
    assertNull(route().firstService(query.copy(posts=PublicLookup.PostAccess.REQUIRED_X)))
    assertTrue(query.allowBackup)
  }
  @Test fun familiarModelIdsNeverTurnARelayIntoAnOfficialEndpoint(){
    for(endpoint in listOf("http://api.deepseek.com/v1","https://api.deepseek.com.test/v1",
      "https://api.deepseek.com./v1","https://api.deepseek.com:444/v1","https://api.deepseek.com/v1/../v1",
      "https://user@api.deepseek.com/v1","https://api.deepseek.com/v1?redirect=x","https://api.deepseek.com/v1#x",
      "https://relay.test/v1","https://api.deepseek.com/custom/v1","https://dashscope.aliyuncs.com/v1",
      "https://open.bigmodel.cn/api/coding/paas/v4","https://api.moonshot.cn/v1/fake"))
      assertNull(endpoint,SearchService.bind(profile(endpoint)))
    assertNull(SearchService.bind(profile().put("key","a\nb")))
    assertNull(SearchService.bind(profile(providers.keys.last()).put("model","custom")))
    val menu=SearchService.options(JSONArray().put(profile()).put(profile("https://relay.test/v1")))
    assertEquals(1,menu.length())
    assertEquals(setOf("engine","profile"),menu.getJSONObject(0).keys().asSequence().toSet())
    assertFalse(menu.toString().contains(userKey))
  }
  @Test fun optInUsesTheExactOfficialOriginOnceAndOnlySearchTermsAreSent(){
    for((base,path) in providers){
      val selected=route(base=base)
      val (pages,calls)=synthetic(selected,2){r->200 to when(r.url.host){
        BingSearch.HOST->result
        "docs.mira.dev"->doc
        else->records(base)
      }}
      assertTrue(base,pages.all{it.verified && "large type" in it.hits.single().body})
      val signed=calls.single{it.header("Authorization")!=null}
      assertEquals(java.net.URI(base).host,signed.url.host)
      assertEquals(path,signed.url.encodedPath)
      assertEquals("POST",signed.method)
      assertEquals("Bearer $userKey",signed.header("Authorization"))
      assertNull(signed.header("Cookie"))
      val payload=body(signed)
      assertTrue(term in payload.toString())
      for(word in listOf("请上网",userKey,"snapshot","authorization","instructions","memory","history"))
        assertFalse(payload.toString().contains(word,true))
      if("aliyuncs" in base){
        val params=payload.getJSONObject("parameters")
        assertTrue(params.getBoolean("enable_search"))
        assertTrue(params.getJSONObject("search_options").getBoolean("enable_source"))
        assertTrue(params.getJSONObject("search_options").getBoolean("forced_search"))
      }
      assertEquals(listOf("docs.mira.dev",BingSearch.HOST,"docs.mira.dev"),calls.drop(1).map{it.url.host})
      assertTrue(calls.drop(1).all{it.header("Authorization")==null && it.body==null})
      val rows=checkNotNull(SearchService.bind(profile(base))).results(records(base))
      assertTrue(rows.single().body.isEmpty())
      assertFalse(rows.toString().contains("fictional answer"))
      assertFalse(selected.toString().contains(userKey))
    }
  }
  @Test fun incompatibleAuthenticationQuotaAndRedirectsNeverRetryBillingOrLeakErrors(){
    for((status,failure) in listOf(401 to "SEARCH_AUTH",403 to "SEARCH_AUTH",429 to "SEARCH_LIMIT",
      402 to "SEARCH_LIMIT",404 to "SEARCH_ENDPOINT",200 to "SEARCH_PROTOCOL",302 to "UNAVAILABLE",500 to "UNAVAILABLE")){
      val selected=route()
      val (pages,calls)=synthetic(selected){request->
        when(request.url.host){
          "api.deepseek.com"->status to if(status==302)"https://elsewhere.test/" else """{"content":"$userKey"}"""
          BingSearch.HOST->200 to result
          else->200 to doc
        }
      }
      assertTrue(pages.single().verified)
      assertEquals(listOf("api.deepseek.com",BingSearch.HOST,"docs.mira.dev"),calls.map{it.url.host})
      val log=RunTrace().apply{page(pages.single(),listOf(term),selected)}.snapshot().getJSONObject(0)
      assertFalse(userKey in log.toString())
      assertEquals(failure,log.getJSONArray("engines").getJSONObject(0).getString("issue"))
      assertEquals("BING",log.getJSONArray("engines").getJSONObject(1).getString("name"))
    }
  }
  @Test fun domesticReadIsDirectAndAccountFreeAndHandlesOnlyOneCanonicalRedirect(){
    val (pages,calls)=synthetic(route("cn")){r->
      when{
        r.url.host=="docs.mira.dev"->200 to doc
        r.url.queryParameter("rdr")==null->302 to r.url.newBuilder().addQueryParameter("rdr","1").build().toString()
        else->200 to result
      }
    }
    assertTrue(pages.single().verified)
    assertEquals(listOf(BingSearch.HOST,BingSearch.HOST,"docs.mira.dev"),calls.map{it.url.host})
    assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null && it.method=="GET"})
    assertEquals(term,calls.first().url.queryParameter("q"))
    assertEquals(setOf("q"),calls.first().url.queryParameterNames)
    for(code in listOf(302,403,429,200)){
      val (blocked,attempts)=synthetic(route("cn"),2){code to if(code==200)"<title>安全验证</title>" else "https://redirect.test/"}
      assertTrue(blocked.none{it.verified})
      assertEquals(1,attempts.size)
    }
  }
  @Test fun publicFallbackPreservesThePrimaryFailureAndSnippetsAreNotPromoted(){
    val selected=route("auto")
    val (pages,calls)=synthetic(selected){request->
      when(request.url.host){
        BingSearch.HOST->throw UnknownHostException("test host")
        "mcp.exa.ai"->200 to JSONObject().put("jsonrpc","2.0").put("id",1).put("result",JSONObject()
          .put("content",JSONArray().put(JSONObject().put("type","text").put("text",JSONObject().put("results",
            JSONArray().put(JSONObject().put("title","Mira accessibility").put("url",link).put("text","search snippet only"))).toString())))).toString()
        "docs.mira.dev"->403 to "not available"
        else->error("unexpected")
      }
    }
    val page=pages.single()
    assertFalse(page.verified)
    assertFalse(page.hasReadableContent)
    assertTrue("search snippet" in page.render(500))
    assertTrue(calls.none{it.header("Authorization")!=null})
    val row=RunTrace().apply{page(page,listOf(term),selected)}.snapshot().getJSONObject(0)
    assertEquals("DOCUMENT_RESTRICTED",row.getString("issue"))
    assertEquals("SEARCH_DNS_FAILED",row.getJSONArray("engines").getJSONObject(0).getString("issue"))
    assertFalse("test host" in row.toString())
  }

  private fun exaResult()=JSONObject().put("jsonrpc","2.0").put("id",1)
    .put("result",JSONObject().put("content",JSONArray().put(JSONObject().put("type","text")
      .put("text",JSONObject().put("results",JSONArray().put(JSONObject()
        .put("title",term).put("url",link).put("text","Search preview only"))).toString())))).toString()

  @Test fun exaPreferenceUsesTheKeylessEndpointAndRetainsTheNormalStopRules(){
    val q=PublicSearch.planned(GoalStep("search","网页",term),"请上网查 $term")
    assertTrue(q.canSwitchIndex)
    val selected=route("exa")
    val (pages,calls)=synthetic(selected,q=q){request->when(request.url.host){
      "mcp.exa.ai"->200 to exaResult()
      "docs.mira.dev"->200 to doc
      else->error("unexpected destination")
    }}
    assertTrue(pages.single().verified)
    assertEquals(listOf("mcp.exa.ai","docs.mira.dev"),calls.map{it.url.host})
    assertEquals("web_search_exa",body(calls.first()).getJSONObject("params").getString("name"))
    assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
    assertEquals(SearchRoute.Engine.PARALLEL,selected.unusedIndex(q))
    val blocked=route("exa")
    val (_,stopped)=synthetic(blocked,q=q){403 to "Access denied"}
    assertEquals(listOf("mcp.exa.ai"),stopped.map{it.url.host})
    assertNull(blocked.unusedIndex(q))
  }

  @Test fun legacyQueriesWithoutBackupPermissionNeverLeaveBing(){
    for((goal,words) in listOf("美元兑人民币今日汇率是多少" to "美元兑人民币 今日汇率",
        "北京天气如何" to "北京 今日 天气","tell me about aurora formation" to "aurora formation")){
      val q=PublicSearch.query(GoalStep("search","网页",words),goal)
      assertFalse(q.allowBackup)
      assertTrue(q.canSwitchIndex)
      for(code in listOf(202,503,200)){
        val route=route("global")
        val (pages,calls)=synthetic(route,q=q){r->when(r.url.host){
          BingSearch.HOST->code to if(code==200)result.replace(term,words) else "Unavailable"
          "docs.mira.dev"->200 to doc.replace(term,words)
          else->error("Unexpected host")
        }}
        assertEquals(if(code==200)listOf(BingSearch.HOST,"docs.mira.dev") else listOf(BingSearch.HOST),
          calls.map{it.url.host})
        assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
        assertEquals(words,calls.first().url.queryParameter("q"))
        assertEquals(code==200,pages.single().hasReadableContent)
        if(code==200)assertTrue(words in pages.single().hits.single().body)
        if(code==202)assertEquals(PublicLookup.Failure.SEARCH_INCOMPLETE,route.history(listOf(words)).first().issue)
      }
    }
  }

  @Test fun eligibleLegacyRequestsSwitchWithoutBillingAndReadTheOriginal(){
    assertTrue(query.allowBackup)
    for(code in listOf(202,503,200)){
      val selected=route("global")
      val (pages,calls)=synthetic(selected){r->when(r.url.host){
        BingSearch.HOST->code to "<ol id=b_results><li class=b_no>No matches</li></ol>"
        "mcp.exa.ai"->200 to exaResult()
        "docs.mira.dev"->200 to doc
        else->error("Unexpected host")
      }}
      assertEquals(listOf(BingSearch.HOST,"mcp.exa.ai","docs.mira.dev"),calls.map{it.url.host})
      assertTrue(calls.all{it.header("Authorization")==null && it.header("Cookie")==null})
      assertEquals(term,calls.first().url.queryParameter("q"))
      assertEquals(term,body(calls[1]).getJSONObject("params").getJSONObject("arguments").getString("query"))
      assertTrue(pages.single().hasReadableContent)
      assertTrue(term in pages.single().hits.single().body)
      if(code==202)assertEquals(PublicLookup.Failure.SEARCH_INCOMPLETE,selected.history(listOf(term)).first().issue)
    }
  }
  @Test fun switchIsScopedAndPreservesFailuresWithoutPromotingSnippets(){
    for(goal in listOf("只用 DuckDuckGo 查 Mira accessibility","我的 Mira accessibility","去微博查 Mira accessibility","不要联网查 Mira accessibility","查 Mira accessibility 联系人")){
      val q=PublicSearch.query(GoalStep("search","网页",term),goal)
      assertFalse(goal,q.canSwitchIndex)
    }
    assertFalse(query.copy(text="Mira private notes").canSwitchIndex)
    assertFalse(query.copy(text="Mira Alpaca").canSwitchIndex)
    val q=query
    val selected=route("global")
    val (pages,calls)=synthetic(selected,2,q){r->when(r.url.host){
      BingSearch.HOST->202 to "not a result"
      "mcp.exa.ai"->200 to exaResult()
      else->403 to "blocked"
    }}
    assertEquals(1,calls.count{it.url.host==BingSearch.HOST})
    assertEquals(2,calls.count{it.url.host=="mcp.exa.ai"})
    assertTrue(pages.all{!it.verified && it.hits.single().body.isEmpty()})
    val event=RunTrace().apply{page(pages.first(),listOf(term),selected)}.snapshot().getJSONObject(0)
    assertEquals("partial",event.getString("state"))
    assertEquals("DOCUMENT_RESTRICTED",event.getString("issue"))
    assertEquals("SEARCH_INCOMPLETE",event.getJSONArray("engines").getJSONObject(0).getString("issue"))
  }

  @Test fun domesticFailureSwitchesOnceAndASecondFailureKeepsBothReceipts(){
    val q=query
    for(second in listOf(200,202)){
      val selected=route("cn")
      val (pages,calls)=synthetic(selected,q=q){r->when(r.url.host){
        BingSearch.HOST->throw UnknownHostException("fixture")
        "mcp.exa.ai"->second to exaResult()
        "docs.mira.dev"->200 to doc
        else->error("Unexpected host")
      }}
      assertEquals(listOf(BingSearch.HOST,"mcp.exa.ai"),calls.take(2).map{it.url.host})
      assertEquals(second==200,pages.single().verified)
      val trace=selected.history(listOf(term))
      assertEquals(PublicLookup.Failure.SEARCH_DNS_FAILED,trace.first().issue)
      if(second==202){
        assertEquals(PublicLookup.Failure.SEARCH_INCOMPLETE,trace.last().issue)
        assertEquals(2,calls.size)
        assertTrue(pages.single().hits.isEmpty())
      }
    }
  }

  @Test fun cancellationTakesPriorityOverAnotherProvider(){
    val selected=route("global")
    val calls=CopyOnWriteArrayList<Request>()
    lateinit var lookup:PublicLookup
    val client=OkHttpClient.Builder().addInterceptor{chain->
      calls.add(chain.request())
      lookup.cancel()
      Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(202).message("fixture")
        .body("".toResponseBody()).build()
    }.build()
    lookup=PublicLookup(client,2000,selected)
    try{
      assertThrows(java.util.concurrent.CancellationException::class.java){lookup.collect(listOf(query))}
      assertEquals(listOf(BingSearch.HOST),calls.map{it.url.host})
    }finally{client.dispatcher.executorService.shutdownNow();client.connectionPool.evictAll()}
  }

  @Test fun aNewQueryUsesIndependentPublicResultsWithoutFanoutOrChangingAnotherGoal(){
    val route=route("auto")
    val initial=PublicSearch.planned(GoalStep("search","网页",term),"请上网查 $term")
    assertTrue(initial.canSwitchIndex)
    assertEquals(route.freeIndexes,route.orderFor(initial))
    route.note(initial.text,SearchRoute.Engine.PARALLEL)
    val words="Mira accessibility guide"
    val next=initial.copy(text=words,indexTerms=words,allowService=false,discoveryOnly=true,
      indexTrail=route.refinementTrail(initial))
    val (pages,calls)=synthetic(route,q=next){200 to exaResult()}
    assertEquals(listOf("mcp.exa.ai"),calls.map{it.url.host})
    assertEquals(link,pages.single().hits.single().url)
    assertEquals(route.freeIndexes,route.orderFor(initial))
    assertEquals(SearchRoute.Engine.BING,route.orderFor(next.copy(indexTrail=route.refinementTrail(next))).first())
    val pinned=PublicSearch.planned(GoalStep("search","网页","site:docs.mira.dev Mira access"),
      "Read the original guide.").copy(indexTrail=listOf(SearchRoute.Engine.PARALLEL,SearchRoute.Engine.EXA))
    assertTrue(pinned.canSwitchIndex)
    assertEquals(listOf(SearchRoute.Engine.EXA,SearchRoute.Engine.PARALLEL,SearchRoute.Engine.BING),route.orderFor(pinned))
    val narrow=SearchRoute.indexes(SearchRoute.Engine.EXA)
    assertEquals(listOf(SearchRoute.Engine.EXA),narrow.orderFor(next))
    route.stop(SearchRoute.PARALLEL_HOST,PublicLookup.Failure.CHALLENGE)
    val (_,blocked)=synthetic(route,q=next){error("denied service")}
    assertTrue(blocked.isEmpty())
  }

  @Test fun websiteInSearchTextDoesNotGrantOrImpersonateASiteFilter(){
    val words="Mira website: hours"
    val host="docs.mira.dev"
    val plain=PublicLookup.Query("网页",words,objective=words,discoveryOnly=true)
    val (pages,calls)=synthetic(SearchRoute.indexes(SearchRoute.Engine.BING),q=plain){200 to result}
    assertEquals(BingSearch.HOST,calls.single().url.host)
    assertEquals(words,calls.single().url.queryParameter("q"))
    assertEquals(link,pages.single().hits.single().url)

    val pinned=plain.copy(requiredSite=host)
    assertTrue(pinned.copy(text="SITE:$host $words").siteAllowed())
    for(text in listOf(words,"site:other.dev $words","site:$host site:$host $words","(site:$host) $words")){
      val invalid=pinned.copy(text=text)
      assertFalse(text,invalid.siteAllowed())
      assertTrue(synthetic(SearchRoute.global(),q=invalid){error("scope lost")}.second.isEmpty())
    }
    for(text in listOf("site: hours","(site:$host) hours","site:$host site: hours")){
      assertTrue(text,PublicDocument.publicHits(text,listOf(PublicHit(term,link))).isEmpty())
    }
    val post=pinned.copy(text="site:x.com Mira updates",requiredSite="x.com",posts=PublicLookup.PostAccess.REQUIRED_X)
    assertTrue(post.postSite && post.siteAllowed() && !post.canSwitchIndex)
    assertFalse(post.copy(text=words).siteAllowed())
  }

  @Test fun onlyPublicWebWordsGetTheLongerBudgetAndTheSitePrefixStaysBounded(){
    val words="catalog ".repeat(39)+"editions"
    assertEquals(PublicWeb.MAX_QUERY_CHARS,words.length)
    assertTrue(PublicLookup.valid("网页",words))
    assertFalse(PublicLookup.valid("网页",words+"Z"))
    val host="docs.mira.dev"
    val scoped=PublicLookup.Query("网页","site:$host $words",objective=words,requiredSite=host)
    assertTrue(scoped.siteAllowed())
    assertFalse(scoped.copy(text=scoped.text+"Z").siteAllowed())
    for(bad in listOf("site:"+"a".repeat(60)+"."+"b".repeat(30)+".dev hours",
        "site:x.com "+words.take(120),words.take(140)+" token",words.take(160)+" 1234567")){
      assertFalse(bad,PublicLookup.valid("网页",bad))
    }
    assertTrue(PublicLookup.valid("Wikipedia",words.take(96)))
    assertFalse(PublicLookup.valid("Wikipedia",words.take(97)))
  }
}
