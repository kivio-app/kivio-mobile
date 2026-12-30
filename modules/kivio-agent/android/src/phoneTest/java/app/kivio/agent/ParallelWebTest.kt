package app.kivio.agent

import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ParallelWebTest {
  private val url="https://docs.mira.dev/release-notes"
  private val hit=PublicHit("Parallel · Mira",url,"Unverified 9.8.7")
  private fun row(link:String=url)=JSONObject().put("url",link).put("title","Mira")
    .put("excerpts",JSONArray().put("Unverified").put("9.8.7"))
  private fun document(body:String="## Changes\n\nNew tab layout.",link:String=url)=
    row(link).put("full_content",body).put("acquired_at","2025-12-08T00:00:00Z")
  private fun packet(data:JSONObject):JSONObject{
    val part=JSONObject().put("type","text").put("text",data.toString())
    return JSONObject().put("jsonrpc","2.0").put("id",1).put("result",JSONObject()
      .put("content",JSONArray().put(part)).put("isError",false).put("structuredContent",data))
  }
  private fun response(vararg rows:JSONObject)=JSONObject().put("extract_id","extract_1")
    .put("errors",JSONArray()).put("results",JSONArray(rows.toList()))
  private fun rpc(vararg rows:JSONObject)=packet(response(*rows)).toString()

  @Test fun onePublicRequestServesIndependentQuestionsWithoutSharingTheirScope(){
    val calls=CopyOnWriteArrayList<Request>()
    val second="https://archive.dev/records"
    val excluded="https://outside.dev/records"
    val results=JSONArray().put(row()).put(row(second)).put(row(excluded))
    val raw=packet(JSONObject().put("search_id","search_1").put("results",results)).toString()
    val client=OkHttpClient.Builder().addInterceptor{chain->
      calls.add(chain.request())
      Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200)
        .message("fixture").body(raw.toResponseBody()).build()
    }.build()
    val route=SearchRoute.indexes(SearchRoute.Engine.PARALLEL,SearchRoute.Engine.BING)
    val words="Mira release"
    fun scoped(host:String)=PublicSearch.planned(
      GoalStep("search","网页",words,"local review $host",requiredSite=host),"核实公开发行资料")
    val a=scoped("docs.mira.dev")
    val b=scoped("archive.dev")
    try{
      val lookup=PublicLookup(client,5000,route)
      val pages=lookup.discover(listOf(a,b,a.copy(objective="separate local review")))
      assertEquals(listOf(url,second,url),pages.map{it.hits.single().url})
      assertEquals(listOf(a.text,b.text,a.text),pages.map{it.term})
      assertEquals(1,calls.size)
      assertNull(route.discovered(excluded))
      assertNull(route.indexed(excluded))
      for(q in listOf(a,b))assertEquals(SearchRoute.Engine.BING,route.unusedIndex(q))
      val args=JSONObject(okio.Buffer().also{calls.single().body!!.writeTo(it)}.readUtf8())
        .getJSONObject("params").getJSONObject("arguments")
      assertEquals(words,args.getString("objective"))
      assertEquals(words,args.getJSONArray("search_queries").getString(0))
      val review=PublicLookup(client,5000,route)
      assertEquals(second,review.discover(listOf(b)).single().hits.single().url)
      assertTrue(review.discover(listOf(a.copy(siteDenied=true))).single().hits.isEmpty())
      assertEquals(1,calls.size)
      route.stop(SearchRoute.PARALLEL_HOST,PublicLookup.Failure.CHALLENGE)
      assertTrue(review.discover(listOf(a)).single().hits.isEmpty())
      assertEquals(1,calls.size)
      assertEquals(url,PublicLookup(client,5000,SearchRoute.global()).discover(listOf(a)).single().hits.single().url)
      assertEquals(2,calls.size)
    }finally{client.dispatcher.executorService.shutdownNow();client.connectionPool.evictAll()}
  }

  @Test fun searchKeepsOnlyBoundedUniquePublicPreviews(){
    val rows=JSONArray().put(row()).put(row()).put(row("http://mira.dev/"))
      .put(row("https://127.0.0.1/")).put(row("https://mcp.parallel.ai/"))
      .put(row("https://docs.mira.dev/login")).put(document(link="https://mira.dev/docs"))
    for(i in 1..12)rows.put(row("https://mira.dev/$i"))
    val raw=packet(JSONObject().put("search_id","search_1").put("results",rows))
    val results=ParallelWeb.results("event: message\r\ndata: $raw\r\n\r\n")
    assertEquals(8,results.size)
    assertEquals(hit,results.first())
    assertEquals("https://mira.dev/7",results.last().url)
    assertTrue(results.all{it.body.isEmpty() && !it.extracted && it.currentVersion==null})
    assertNull(ParallelWeb.parse(hit,raw.toString()))
  }

  @Test fun exactSingleDocumentUsesOnlyFullContentAndPreservesContinuation(){
    val content="Mira\r\n## Stable\r\n"+"文".repeat(5200)+"\u000CThe end."
    val raw=packet(response(document(content)).put("warnings",JSONArray().put("Warnings are metadata.")))
    for(message in listOf(raw.toString(),"event: message\ndata: $raw\n\n")){
      val page=checkNotNull(ParallelWeb.parse(hit,message))
      assertEquals(url,page.url)
      assertTrue(page.extracted && page.snippet.isEmpty())
      assertTrue(page.body.startsWith(ParallelWeb.PREFIX))
      assertTrue(page.body.length<=3200)
      assertEquals("Stable "+"文".repeat(5200)+" The end.",page.body.removePrefix(ParallelWeb.PREFIX)+page.remainingText)
      assertNull(page.currentVersion)
      assertNull(page.release)
      assertNull(page.listedVersion)
    }
  }

  @Test fun rejectMismatchesMultiplePagesPreviewsAndErrors(){
    for(other in listOf("$url/","$url#notes","https://other.dev/","$url?utm_source=test")){
      assertNull(ParallelWeb.parse(hit,rpc(document(link=other))))
    }
    assertNull(ParallelWeb.parse(hit.copy(label="Exa · Mira"),rpc(document())))
    assertNull(ParallelWeb.parse(hit.copy(currentVersion="9.8.7"),rpc(document())))
    assertNull(ParallelWeb.parse(hit,rpc(document(),document())))
    assertNull(ParallelWeb.parse(hit,rpc(row())))
    assertNull(ParallelWeb.parse(hit,rpc(document().put("error","failed"))))
    assertNull(ParallelWeb.parse(hit,packet(response(document()).put("errors",JSONArray().put("failed"))).toString()))
    val mixed=packet(response(document()))
    val parts=mixed.getJSONObject("result").getJSONArray("content")
    parts.put(parts.getJSONObject(0))
    assertNull(ParallelWeb.parse(hit,mixed.toString()))
    for(body in listOf("","Mira","## Heading","<script>hidden</script>","404 Not found","<nav>menu</nav>"))
      assertNull(body,ParallelWeb.parse(hit,rpc(document(body))))
  }

  @Test fun distinguishIndexQuotaFromPublisherRestrictions(){
    val error=packet(response(document()))
    error.getJSONObject("result").put("isError",true)
      .put("content",JSONArray().put(JSONObject().put("type","text").put("text","429 rate limit")))
    val issue=assertThrows(PublicWeb.Unreadable::class.java){ParallelWeb.results(error.toString())}
    assertEquals(PublicLookup.Failure.SEARCH_LIMIT,issue.failure)
    var restricted=0
    assertNull(ParallelWeb.parse(hit,rpc(document("Sign in to read the full page."))){restricted++})
    assertEquals(1,restricted)
    assertNull(ParallelWeb.parse(hit,rpc(document("Sign in","https://other.dev/"))){restricted++})
    assertEquals(1,restricted)
  }

  @Test fun missingTitleIsOptionalAndPerUrlDenialIsBoundToThatPage(){
    val page=checkNotNull(ParallelWeb.parse(hit,rpc(document().put("title",JSONObject.NULL))))
    assertEquals("Parallel · docs.mira.dev",page.label)
    assertTrue(page.body.endsWith("New tab layout."))
    var denied=0
    fun rejected(link:String){
      val problem=JSONObject().put("url",link).put("http_status_code",403).put("content","Never evidence.")
      val raw=packet(response().put("errors",JSONArray().put(problem)))
      assertNull(ParallelWeb.parse(hit,raw.toString()){denied++})
    }
    rejected("https://other.dev/")
    assertEquals(0,denied)
    rejected(url)
    assertEquals(1,denied)
  }
}
