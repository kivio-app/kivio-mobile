package app.kivio.agent

import java.util.concurrent.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Exercise discovery and the separate provider fetch over a fake transport. */
class ModelExtractionTest {
  private val url="https://docs.mira.dev/changes"
  private val bingUrl="https://other.dev/report"
  private val q=PublicSearch.planned(GoalStep("search","网页","Mira changelog"),"查询 Mira 最近的更新")
  private fun rpc(text:String)=JSONObject().put("id",1).put("jsonrpc","2.0")
    .put("result",JSONObject().put("content",JSONArray().put(JSONObject().put("type","text").put("text",text)))).toString()
  private fun fixture(domestic:Boolean=false,responseUrl:String=url,onFetch:()->Unit={},
                      body:String="## v2.4.1\n\nImproved tab loading.",
                      test:(PublicLookup,List<JSONObject>)->Unit){
    val requests=CopyOnWriteArrayList<JSONObject>()
    val client=OkHttpClient.Builder().addInterceptor{chain->
      val req=chain.request()
      val raw=when(req.url.host){
        BingSearch.HOST->{
          requests.add(JSONObject().put("name","bing"))
          """<ol id=b_results><li class=b_algo><h2><a href="$bingUrl">Other</a></h2></li></ol>"""
        }
        "mcp.exa.ai"->{
          val params=JSONObject(Buffer().also{req.body!!.writeTo(it)}.readUtf8()).getJSONObject("params")
          requests.add(params)
          when(params.getString("name")){
            "web_search_exa"->rpc("""{"results":[{"url":"$url","title":"Mira","text":"Preview version 9.9.9"}]}""")
            "web_fetch_exa"->{
              onFetch()
              rpc("# Mira\nURL: $responseUrl\n\n$body")
            }
            else->error("Unexpected provider method")
          }
        }
        else->error("Discovery must not open a publisher URL")
      }
      Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
        .body(raw.toResponseBody("application/json".toMediaType())).build()
    }.build()
    val route=if(domestic)SearchRoute.indexes(SearchRoute.Engine.BING,SearchRoute.Engine.EXA)
      else SearchRoute.indexes(SearchRoute.Engine.EXA,SearchRoute.Engine.BING)
    val web=PublicLookup(client,12000,route)
    try{test(web,requests)}finally{
      web.cancel()
      client.dispatcher.executorService.shutdownNow()
      client.connectionPool.evictAll()
    }
  }

  @Test fun discoveryOnlyReturnsCandidatesAndOnlyAnExactReceiptCanBeExtractedOnce(){
    fixture{web,calls->
      assertNull(web.extract(q,url))
      val page=web.discover(listOf(q)).single()
      assertEquals(1,calls.size)
      assertFalse(page.verified)
      assertFalse(page.answerSupported)
      assertTrue(page.hits.single().body.isEmpty() && "9.9.9" in page.hits.single().snippet)
      assertTrue(web.route.canExtract(url))
      for(link in listOf("$url/","$url#frag","$url?query=something",bingUrl))
        assertNull(web.extract(q,link))
      assertNull(web.extract(q.copy(text="new query"),url))
      assertNull(web.extract(q.copy(objective=null),url))
      assertEquals(1,calls.size)
      val doc=checkNotNull(web.extract(q,url))
      assertTrue(doc.verified && doc.hits.single().extracted)
      assertTrue("v2.4.1" in doc.render(500) && "可能缓存" in doc.render(500))
      assertFalse("已读原文" in doc.render(500) || "9.9.9" in doc.render(500))
      assertFalse(web.route.canExtract(url))
      assertNull(web.extract(q,url))
      assertEquals(listOf("web_search_exa","web_fetch_exa"),calls.map{it.getString("name")})
      val args=calls.last().getJSONObject("arguments")
      assertEquals(2,args.length())
      assertEquals(5000,args.getInt("maxCharacters"))
      assertEquals(JSONArray().put(url).toString(),args.getJSONArray("urls").toString())
    }
  }

  @Test fun switchingIndexesNeverSendsTheOtherIndexUrlToTheExtractor(){
    fixture(domestic=true){web,calls->
      assertEquals(bingUrl,web.discover(listOf(q)).single().hits.single().url)
      assertNull(web.extract(q,bingUrl))
      val other=q.copy(otherIndex=true,allowService=false)
      assertEquals(url,web.discover(listOf(other)).single().hits.single().url)
      assertNull(web.extract(other,bingUrl))
      assertTrue(checkNotNull(web.extract(other,url)).verified)
      assertEquals(listOf("bing","web_search_exa","web_fetch_exa"),calls.map{it.getString("name")})
      assertFalse(calls.last().toString().contains("other.dev"))
    }
  }
  @Test fun aRequestedArticleCanExposeLaterPassagesWithoutExpandingTheModelPrompt(){
    fixture{web,calls->
      val document=q.copy(requireBody=true)
      web.discover(listOf(document))
      assertTrue(checkNotNull(web.extract(document,url)).verified)
      assertEquals(20_000,calls.last().getJSONObject("arguments").getInt("maxCharacters"))
    }
  }

  @Test fun anotherUrlInTheReplyCannotSupplyTheBody(){
    fixture(responseUrl=bingUrl){web,calls->
      web.discover(listOf(q))
      val doc=checkNotNull(web.extract(q,url))
      assertEquals(PublicLookup.Failure.DOCUMENT_UNVERIFIED,PublicLookup.Failure.from(doc))
      assertTrue(doc.hits.isEmpty())
      assertNull(web.extract(q,url))
      assertEquals(2,calls.size)
    }
  }

  @Test fun directVerificationOfAnUndatedExtractionReplacesItsEntireReadingWindow(){
    fixture(body="Undated record "+"A".repeat(3500)){web,_->
      val first=web.discover(listOf(q)).single()
      var turn=0
      val engine=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected search")
        override fun extract(query:PublicLookup.Query,url:String)=web.extract(query,url)
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=
          PublicPage(query.source,query.text,listOf(PublicHit("Mira",url,body="Published 2026. Version 3.")))
        override fun review(input:String):String{
          val row=JSONObject(input).getJSONArray("sources").getJSONObject(0)
          return when(++turn){
            1->"""{"extract":1}"""
            2->{
              assertTrue(row.getBoolean("canRead") && row.getBoolean("canReadMore"))
              assertFalse(row.optBoolean("canExtract"))
              """{"read":[1]}"""
            }
            else->{
              assertFalse(row.optBoolean("canRead") || row.optBoolean("canReadMore"))
              """{"use":[1]}"""
            }
          }
        }
      }
      val page=ModelResearch(q,engine,ModelResearch.Budget(listOf(q)),{true},web.route){_,_->}.run(first)
      assertTrue(page.verified)
      assertEquals("Published 2026. Version 3.",page.hits.single().body)
      assertFalse(page.hits.single().extracted)
    }
  }

  @Test fun aGateInOneExtractedDocumentClosesOnlyItsVerifiedPublisher(){
    for(gate in listOf("Sign in to see this page","403 Forbidden","<input type=password>","Verify you are human")){
      fixture(body=gate){web,calls->
        val discovered=web.discover(listOf(q)).single()
        val read=checkNotNull(web.extract(q,url))
        assertEquals(PublicLookup.Failure.DOCUMENT_RESTRICTED,PublicLookup.Failure.from(read))
        assertTrue(web.route.stoppedIndexes.isEmpty())
        assertEquals(setOf("docs.mira.dev"),web.route.stoppedDocuments.keys)
        assertFalse(web.readResults(q,discovered.hits).verified)
        val cached=web.discover(listOf(q)).single()
        assertEquals(url,cached.hits.single().url)
        assertFalse(web.readResults(q,cached.hits).verified)
        assertEquals(listOf("web_search_exa","web_fetch_exa"),calls.map{it.getString("name")})
        val next=PublicSearch.planned(GoalStep("search","网页","Mira release notes"),"查询 Mira 最近的更新")
        assertEquals(url,web.discover(listOf(next)).single().hits.single().url)
        assertEquals(listOf("web_search_exa","web_fetch_exa","web_search_exa"),calls.map{it.getString("name")})
        assertEquals(setOf("docs.mira.dev"),web.route.stoppedDocuments.keys)
      }
    }
    for((link,body) in listOf(bingUrl to "Sign in to read more",url to "403 Forbidden\n\nURL: $bingUrl")){
      fixture(responseUrl=link,body=body){web,_->
        web.discover(listOf(q))
        val read=checkNotNull(web.extract(q,url))
        assertEquals(PublicLookup.Failure.DOCUMENT_UNVERIFIED,PublicLookup.Failure.from(read))
        assertTrue(web.route.stoppedIndexes.isEmpty() && web.route.stoppedDocuments.isEmpty())
      }
    }
  }

  @Test fun cancellationWhileExtractingDiscardsTheLateReply(){
    val started=CountDownLatch(1)
    val finish=CountDownLatch(1)
    fixture(onFetch={started.countDown();finish.await(5,TimeUnit.SECONDS)}){web,calls->
      web.discover(listOf(q))
      val worker=Executors.newSingleThreadExecutor()
      try{
        val result=worker.submit<PublicPage?>{web.extract(q,url)}
        assertTrue(started.await(3,TimeUnit.SECONDS))
        web.cancel()
        finish.countDown()
        val error=assertThrows(ExecutionException::class.java){result.get(3,TimeUnit.SECONDS)}
        assertTrue(error.cause is CancellationException)
        assertEquals(2,calls.size)
      }finally{finish.countDown();worker.shutdownNow()}
    }
  }
}
