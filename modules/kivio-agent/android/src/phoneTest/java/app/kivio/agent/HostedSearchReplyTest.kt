package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CancellationException

class HostedSearchReplyTest {
  private val link="https://x.com/Acme/status/123456789"
  private val original="Acme · @Acme · May 5, 2026 · Added tab previews."
  private val hit=PublicHit("Browser",link,body=original)
  private val page=PublicPage("网页","site:x.com Acme browser",listOf(hit))
  private val model="unsupported model assertion"
  private fun answer()=JSONObject().put("text",model).put("calls",JSONArray().put("read_observations"))
    .put("snapshot","native transcript").put("draft",JSONObject().put("text","draft content"))
    .put("action",JSONObject().put("kind","timer"))

  private fun resolve(data:PublicPage=page,english:Boolean=false,summary:()->JSONObject):JSONObject {
    var requests=0
    val result=HostedSearchReply(data,english).resolve({true}){requests++;summary()}
    assertEquals(1,requests)
    return result
  }
  private fun assertPartial(reply:JSONObject){
    assertFalse(reply.getBoolean("completed"))
    assertTrue(reply.getBoolean("direct"))
    assertTrue(reply.getString("text").isNotBlank())
    for(key in listOf("action","draft","error","snapshot","procedure"))assertFalse(key,reply.has(key))
  }

  @Test fun longDocumentsKeepTheirSourceAndSelectedPassagesInEitherLanguage(){
    val doc=ArticleWindows(hit.copy(body=ExaDocument.PREFIX+"Opening "+"x".repeat(2850),
      remainingText="y".repeat(1100)+"Middle event occurred."+"z".repeat(4200)+"Closing statement.",extracted=true))
    doc.show(2)
    doc.keep("Middle event occurred.")
    doc.show(3)
    doc.show(4)
    val article=page.copy(hits=listOf(doc.receipt()))
    for(english in listOf(true,false)){
      val req=JSONObject().put("provider",JSONObject()).put("prompt","Read the report.")
        .put("instructions","Respond directly.").put("context",JSONObject().put("document","old device data"))
      val result=HostedSearchReply(article,english).resolvePublic(req,{true}){input->
        val policy=input.getString("instructions")
        assertTrue(policy.startsWith("Respond directly."))
        assertTrue((if(english)"selected passages" else "按需选段") in policy)
        assertFalse("old device data" in input.toString() || "Middle event" in policy)
        val text=input.getJSONObject("context").getString("document")
        assertTrue(text.length<=7000 && text.endsWith(link))
        assertTrue("Opening" in text && "Middle event occurred." in text && "Closing statement." in text)
        assertEquals(!english,ExaDocument.PREFIX in text)
        assertEquals(english,"possibly cached" in text)
        JSONObject().put("publicEvidenceRead",true).put("snapshot","next")
          .put("text","Read report.").put("calls",JSONArray())
      }
      assertEquals("next",result.getString("snapshot"))
    }
  }

  @Test fun skippedReadsDiscardUnsupportedTextAndKeepTheLocalPostAndDate(){
    for(calls in listOf(null,JSONArray(),JSONArray().put("read_document"),
        JSONArray().put("read_observations_extra"),JSONArray().put(JSONObject().put("name","read_observations")))){
      val result=resolve{answer().put("calls",calls)}
      assertPartial(result)
      assertEquals(0,result.getJSONArray("calls").length())
      val text=result.getString("text")
      assertTrue(text.contains("未读取检索结果"))
      assertTrue(text.contains(original))
      assertTrue(text.contains(link))
      assertFalse(result.toString().contains(model))
    }
  }

  @Test fun anActualReadAndVerifiedPageAreBothRequiredForSnapshotRetention(){
    val result=resolve{answer().put("text","New previews.").put("performance",JSONObject().put("ms",5))}
    assertEquals("native transcript",result.getString("snapshot"))
    assertTrue(result.optBoolean("completed",true))
    assertEquals("read_observations",result.getJSONArray("calls").getString(0))
    assertTrue(result.getString("text").endsWith(link))
    assertEquals(5,result.getJSONObject("performance").getInt("ms"))
    assertFalse(result.has("action"))
    assertFalse(result.has("draft"))
    val partial=resolve(page.copy(unavailable="未能确认最近的发布日期")){answer().put("text","New previews.")}
    assertPartial(partial)
    assertTrue(partial.getString("text").contains("未能确认最近的发布日期"))
    assertTrue(partial.getString("text").endsWith(link))
  }

  @Test fun titleOnlyAndEmptyResultsCannotStartASummary(){
    for(source in listOf(page.copy(hits=emptyList(),unavailable="访问受限"),
        page.copy(hits=emptyList()),page.copy(hits=listOf(hit.copy(body=""))))){
      var requests=0
      val result=HostedSearchReply(source,false).resolve({true}){requests++;answer()}
      assertEquals(0,requests)
      assertPartial(result)
      assertTrue(result.getString("text").contains("未读到可核实"))
      if(source.hits.isNotEmpty()){
        assertTrue(result.getString("text").contains("仅标题"))
        assertTrue(result.getString("text").contains(link))
      }
      if(source.unavailable.isNotEmpty())assertTrue(result.getString("text").contains(source.unavailable))
    }
  }

  @Test fun snippetsNeverCountAsFullPostsEvenWithAReadReceipt(){
    val snippet=page.copy(hits=listOf(hit.copy(snippet="Snapshot previews",body="")))
    val read=resolve(snippet){answer().put("text","可能新增了预览。")}
    assertPartial(read)
    assertTrue(read.getString("text").contains("只取到搜索摘要"))
    assertTrue(read.getString("text").contains(link))
    val skipped=resolve(snippet,true){answer().put("calls",JSONArray())}
    assertPartial(skipped)
    assertTrue(skipped.getString("text").contains("Search snippet only"))
    assertTrue(skipped.getString("text").contains("Snapshot previews"))
    assertFalse(skipped.getString("text").contains("Original"))
    assertTrue(skipped.getString("text").contains(link))
  }

  @Test fun failedOrMalformedSummaryReturnsPublicEvidenceOnceAndOmitsInternalErrors(){
    for(result in listOf(resolve{throw IllegalArgumentException("response internals")},
        resolve{answer().put("error","response internals").put("errorKind","timeout")},
        resolve{answer().put("text","  ")},resolve{answer().put("snapshot",JSONObject.NULL)},
        resolve{answer().put("text",JSONObject().put("value",model))})){
      assertPartial(result)
      val text=result.getString("text")
      assertTrue(text.contains(original))
      assertTrue(text.contains(link))
      assertFalse(result.toString().contains("response internals"))
      assertFalse(result.toString().contains(model))
    }
  }

  @Test fun modelLinksCannotHideACompleteCanonicalSourceOrDuplicateAnExactCitation(){
    val prefix=resolve{answer().put("text","See "+link+"987")}
    assertTrue(prefix.getString("text").endsWith("\n"+link))
    val markdown="See [release]($link)."
    assertEquals(markdown,resolve{answer().put("text",markdown)}.getString("text"))
    val repository="https://github.com/team/project/releases/tag/v3.5"
    val release=PublicPage("GitHub Release","team/project",listOf(PublicHit("Release 3.5",repository)))
    val fallback=resolve(release,true){answer().put("calls",JSONArray())}
    assertPartial(fallback)
    assertTrue(fallback.getString("text").contains("Release 3.5\n"+repository))
  }

  @Test fun cancellationAndOwnerLossWinOverBothModelAndLocalOutput(){
    val action=HostedSearchReply(page,false)
    var current=true
    var requests=0
    val lost=action.resolve({current}){requests++;current=false;answer()}
    val expired=action.resolve({current}){requests++;answer()}
    assertEquals(1,requests)
    for(result in listOf(lost,expired,resolve{throw CancellationException()},resolve{throw SecurityException()},
        resolve{answer().put("errorKind","revoked")},resolve{answer().put("status",403)})){
      assertTrue(result.has("error"))
      assertFalse(result.getBoolean("completed"))
      for(key in listOf("text","snapshot","action","draft","calls"))assertFalse(result.has(key))
      assertFalse(result.toString().contains(original))
    }
  }

  @Test fun interruptionDoesNotExposeRetrievedDataOrClearTheWorkersStopSignal(){
    try {
      val interrupted=resolve{throw InterruptedException()}
      assertTrue(Thread.currentThread().isInterrupted)
      assertTrue(interrupted.has("error"))
      assertFalse(interrupted.has("text"))
      val alreadyStopped=HostedSearchReply(page,true).resolve({true}){throw AssertionError("unexpected call")}
      assertTrue(alreadyStopped.has("error"))
      assertFalse(alreadyStopped.has("text"))
    }finally{Thread.interrupted()}
  }

  @Test fun toolFreeSummariesRequireARealLocalDeliveryReceiptAndNoDeviceMaterial(){
    val inChat=JSONObject().put("provider",JSONObject()).put("prompt","What's new?")
      .put("snapshot","older snapshot").put("context",JSONObject().put("status","local-device-data"))
    val host=HostedSearchReply(page,true)
    fun success()=JSONObject().put("publicEvidenceRead",true).put("snapshot","next")
      .put("text","New previews.").put("calls",JSONArray())
    var sent=0
    val result=host.resolvePublic(inChat,{true}){req->
      sent++
      assertTrue(req.getBoolean("public_evidence"))
      assertTrue(req.getBoolean("text_only"))
      assertFalse(req.getBoolean("chat_only"))
      assertEquals("older snapshot",req.getString("snapshot"))
      val context=req.getJSONObject("context")
      assertTrue(context.getBoolean("observations") && context.getBoolean("native_planned"))
      assertTrue(context.getString("status").isEmpty())
      assertTrue(original in context.getString("document") && link in context.getString("document"))
      assertTrue(context.getString("document").toByteArray().size<=32768)
      assertFalse(req.toString().contains("local-device-data"))
      success()
    }
    assertEquals(1,sent)
    assertEquals("next",result.getString("snapshot"))
    assertTrue(result.getString("text").endsWith(link))
    assertEquals(0,result.getJSONArray("calls").length())
    assertFalse(inChat.has("public_evidence"))
    for(invalid in listOf(success().put("publicEvidenceRead",false),success().put("publicEvidenceRead","true"),
      success().put("calls",JSONArray().put("read_observations")),success().put("action",JSONObject()),
      success().put("snapshot",""))){
      val output=host.resolvePublic(inChat,{true}){invalid}
      assertPartial(output)
      assertFalse(output.getString("text").contains("New previews."))
      assertTrue(output.getString("text").contains(link))
    }
    val stale=host.resolvePublic(inChat,{false}){throw AssertionError("expired caller")}
    assertTrue(stale.has("error"))
    assertPartial(host.resolvePublic(inChat.put("recalled",JSONArray().put("private")),{true}){throw AssertionError("sent notes")})
  }

  @Test fun snippetSummaryRetainsASourceAndScopeWithoutClaimingSuccess(){
    val url="https://museum.city.dev/hours"
    val source=PublicPage("网页","museum hours",listOf(PublicHit("Museum hours",url,"Open weekdays 9 to 5.")),
      PublicLookup.Failure.DOCUMENT_DNS_FAILED.description)
    val result=HostedSearchReply(source,false).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      assertTrue(req.getJSONObject("context").getString("document").contains("仅搜索摘要"))
      JSONObject().put("text","工作日开放。").put("snapshot","next").put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertPartial(result)
    assertTrue("依据搜索摘要" in result.getString("text") && result.getString("text").endsWith(url))
    assertFalse("解析失败" in result.getString("text"))
    val partial=TaskSources.collect(GoalEvidence().apply{add(source)})
    assertTrue("Open weekdays" in partial.report("",false))
    assertFalse(partial.verified)
    val different=TaskSources.collect(GoalEvidence().apply{add(source.copy(term="Mira latest version"))},versionOnly=true)
    assertFalse("Open weekdays" in different.report("",false))
  }

  @Test fun publicSummariesDoNotAppendTheEntireSourceCard(){
    val sources=(1..4).map{PublicHit("Museum","https://museum.dev/hours/$it","Open 10 to 5.")}
    val data=PublicPage("网页","Museum",sources)
    fun summarize(body:String)=HostedSearchReply(data,false)
      .resolvePublic(JSONObject().put("provider",JSONObject()),{true}){
        JSONObject().put("text",body).put("snapshot","next").put("calls",JSONArray()).put("publicEvidenceRead",true)
      }.getString("text")
    val cited="依据搜索摘要，[博物馆](${sources[2].url})今天 10 点开门。"
    assertEquals(cited,summarize(cited))
    for(reply in listOf("今天 10 点开门。","今天 10 点开门。${sources[0].url}23")){
      val result=summarize(reply)
      assertTrue(result.endsWith("\n"+sources.first().url))
      assertTrue(sources.drop(1).none{it.url in result})
    }
  }

  @Test fun summaryDoesNotRepeatCaveatsOrExposePerQueryDiagnostics(){
    val p=PublicPage("网页","Museum",listOf(PublicHit("Hours","https://museum.dev/hours","10 to 5")),
      PublicLookup.Failure.DOCUMENT_DNS_BLOCKED.description)
    val rows=GoalEvidence().apply{add(p);add(p.copy(term="Hours",unavailable=PublicLookup.Failure.DOCUMENT_RESTRICTED.description))}
    val short="据搜索摘要，博物馆今天 10 点开门。"
    assertEquals(short,rows.answer(short,false))
    assertEquals("依据搜索摘要，10 点开门。",rows.answer("10 点开门。",false))
    assertTrue(rows.missing().contains("非公网"))
    assertFalse(rows.render(1800).contains("非公网"))
    val reply=HostedSearchReply(p,false).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      assertFalse(req.getJSONObject("context").getString("document").contains("非公网"))
      JSONObject().put("text",short).put("snapshot","next").put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertPartial(reply)
    assertEquals(short,reply.getString("text").substringBefore("\n"))
    val empty=HostedSearchReply(p.copy(hits=emptyList()),false).resolvePublic(JSONObject(),{true}){error("no evidence")}
    assertPartial(empty)
    assertFalse(empty.getString("text").contains("非公网"))
  }

  @Test fun recoveryRetainsLongSourceUrlsWithoutTruncationOrDuplicateCopies(){
    val url="https://example.org/"+"x".repeat(356)+"?id=100"
    val result=hit.copy(url=url,body="Long published text ".repeat(80))
    val source=page.copy(hits=listOf(result,result,hit))
    for(english in listOf(false,true)){
      val fallback=resolve(source,english){answer().put("calls",JSONArray())}
      assertPartial(fallback)
      val text=fallback.getString("text")
      assertTrue(text.contains(link))
      assertEquals(2,text.split(url).size)
    }
  }
}
