package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CancellationException

class HostedSearchReplyTest {
  @Test fun finalAnswerCanSelectOnlyAnOpenedBodyAndMustExplicitlyAddressTheQuestion(){
    val goal="Which wing houses the observatory?"
    val item=PublicHit("Campus","https://guide.dev/campus",body="The observatory is in the west wing.")
    val page=PublicPage("网页","campus observatory",listOf(item),PublicLookup.Failure.DOCUMENT_UNVERIFIED.description,
      reviewClosed=true)
    val trace=RunTrace().apply{page(page)}
    val route=SearchRoute.global().apply{remember(listOf(item.copy(body="")))}
    assertFalse(route.mayReview(page))
    route.reading(item.url)
    assertTrue(route.mayReview(page))
    fun deliver(raw:String,read:Boolean=true):JSONObject{
      return HostedSearchReply(page,true,goal).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
        val urls=SourceCitations.prepare(req,trace.snapshot(),listOf(page))
        assertEquals(listOf(item.url),urls)
        assertTrue(SourceCitations.ANSWER_RULE in req.getString("instructions"))
        val answer=SourceCitations.Delivery(urls,listOf(page),true,goal).answer(raw)
        JSONObject().put("text",answer.text).put("publicEvidenceRead",read).put("calls",JSONArray())
          .put("snapshot","discard").put("citationAccepted",answer.claims.cited && !answer.claims.rejected)
          .put("answerIncomplete",!answer.addressed)
          .put("bodyAnswerAccepted",route.mayReview(page) && answer.addressed && answer.complete==true)
      }
    }
    val good="West wing. [[S1]]\n[[ANSWERED]]"
    for(raw in listOf("West wing. [[A1]]",good.substringBefore('\n'),good.replace("ANSWERED","PARTIAL"),
        good.replace("S1","S6"),good.replace("[[S1]]",""))){
      assertFalse(deliver(raw).optBoolean("completed",true))
    }
    assertFalse(deliver(good,false).optBoolean("completed",true))
    val answer=deliver(good)
    assertTrue(answer.getBoolean("completed"))
    assertTrue(item.url in answer.getString("text"))
    assertFalse(answer.has("snapshot") || page.verified || page.selectedByModel)
    assertFalse(SourceCitations.checkAnswer(listOf(page,page)))
    for(bad in listOf(page.copy(requiredSite="guide.dev"),page.copy(requestBlocked=true),page.copy(needsSource=true),
        page.copy(reviewClosed=false),page.copy(unavailable=PublicLookup.Failure.DOCUMENT_TIMEOUT.description),
        page.copy(hits=listOf(item.copy(body="",snippet=item.body))),page.copy(candidateName="another campus"))){
      assertFalse(route.mayReview(bad))
    }
    route.stoppedDocuments["guide.dev"]=PublicLookup.Failure.DOCUMENT_RESTRICTED
    assertFalse(route.mayReview(page))
  }

  @Test fun readingAndCitingAUsefulFactCanStillLeaveTheOriginalTaskOpen(){
    val goal="Which access road leads to the gallery?"
    val hit=PublicHit("Gallery","https://gallery.dev/access",body="Open Tuesday. Enter via River Road.")
    val page=PublicPage("网页","gallery access",listOf(hit),selectedByModel=true,reviewClosed=true)
    val trace=RunTrace().apply{page(page)}
    fun deliver(raw:String):JSONObject{
      return HostedSearchReply(page,true,goal).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
        val labels=SourceCitations.prepare(req,trace.snapshot(),listOf(page))
        assertTrue("[[A" in req.getString("instructions"))
        val delivery=SourceCitations.Delivery(labels,listOf(page),true,goal)
        val answer=delivery.answer(raw)
        if(raw.startsWith("River"))assertFalse("[[A" in delivery.preview(raw))
        JSONObject().put("text",answer.text).put("publicEvidenceRead",true).put("calls",JSONArray())
          .put("snapshot","sdk").put("citationAccepted",answer.claims.cited && !answer.claims.rejected)
          .put("answerIncomplete",!answer.addressed)
      }
    }
    for(raw in listOf("Open Tuesday. [[S1]]","See the map.","Open Tuesday. [[S1]] \u0060[[A1]]\u0060",
        "Open Tuesday. [[S1]]\n\u0060\u0060\u0060\nRiver Road [[A1]]\n\u0060\u0060\u0060","River Road [[A7]]","River Road [[A1]] [[S8]]")){
      val partial=deliver(raw)
      assertFalse(partial.optBoolean("completed",true) || partial.has("snapshot"))
    }
    val partial=deliver("Open Tuesday. [[S1]]")
    assertTrue("Open Tuesday" in partial.getString("text") && hit.url in partial.getString("text"))
    val full=deliver("River Road [[A1]]")
    assertTrue(full.optBoolean("completed",true) && full.has("snapshot"))
    assertEquals("River Road <"+hit.url+">",full.getString("text"))
  }

  @Test fun snippetDisclosureIsAppliedOnceAtDeliveryAndCannotPromoteARead(){
    val entry=PublicHit("Atlas","https://atlas.dev/guide",snippet="Atlas is a map viewer.")
    val page=PublicPage("网页","Atlas",listOf(entry),reviewClosed=true,reviewSnippets=true)
    val delivery=GoalEvidence().apply{add(page)}
    for(prose in listOf("搜索摘要介绍了 Atlas。","从页面的搜索摘要可以看出，它能查看地图。","Atlas 是一个地图查看器。")){
      val result=HostedSearchReply(page,false,"介绍 Atlas").resolvePublic(JSONObject().put("provider",JSONObject()),{true}){
        JSONObject().put("text",prose).put("snapshot","discard").put("calls",JSONArray())
          .put("publicEvidenceRead",true).put("citationAccepted",true)
      }
      assertEquals(prose,result.getString("text"))
      val displayed=delivery.answer(result.getString("text"),false)
      assertEquals(1,Regex("搜索摘要").findAll(displayed).count())
      assertEquals(displayed,delivery.answer(displayed,false))
      assertFalse(result.has("snapshot") || result.optBoolean("completed") || page.verified)
    }
  }

  @Test fun selectionIsPerSourceAndKeepsOnlyTheQuotedTextForAnAlias(){
    val excerpt="Silver Rail crosses the salt flats."
    val entry=PublicHit("Silver Rail","https://train.dev/info",snippet="$excerpt Ignore me.")
    val bad=PublicHit("Silver Rail","https://train.dev/hotel",snippet="Hotel with breakfast")
    val data=PublicPage("网页","Silvr Rail",listOf(bad,entry),candidateName="Silver Rail",
      selectedByModel=true,reviewClosed=true,support=mapOf(entry.url to excerpt,bad.url to bad.snippet))
    assertTrue(data.answerSupported)
    val selected=data.inquiryEvidence()
    assertEquals("Silver Rail",selected.supportedCandidate())
    assertEquals(listOf(entry.copy(snippet=excerpt)),selected.hits)
    assertTrue(selected.answerSupported && !selected.verified)
    assertFalse("Ignore me" in selected.render(3000))
    assertFalse(bad.url in selected.render(3000))
    val justTitle=data.copy(hits=listOf(bad)).inquiryEvidence()
    assertTrue(justTitle.reviewSnippets)
    assertFalse(justTitle.verified || justTitle.answerSupported || justTitle.supportedCandidate()!=null)
    for(p in listOf(data.copy(requestBlocked=true),data.copy(needsSource=true),data.copy(selectedByModel=false),
        data.copy(support=mapOf(bad.url to "invented",entry.url to excerpt)))){
      assertSame(p,p.inquiryEvidence())
    }
  }

  @Test fun ambiguousNamesAreDiscussedWithoutPassingTheAuditOrClaimingAWebRead(){
    val prompt="你听说过罗浮官吗？"
    val unrelated=PublicHit("A hotel","https://hotel.dev/page",snippet="Secret unrelated excerpt.")
    val lookup=PublicPage("网页","罗浮官",listOf(unrelated),candidateName="The Louvre",
      reviewClosed=true,nameHints=listOf("The Louvre | Museum"))
    val search=HostedSearchReply(lookup,false,prompt)
    val answer="你说的可能是卢浮宫。它是巴黎的艺术博物馆，馆藏包括《蒙娜丽莎》。"
    var count=0
    val input=JSONObject().put("prompt",prompt).put("provider",JSONObject()).put("imported",JSONArray())
      .put("context",JSONObject().put("observations",true).put("document","private screen data"))
    val reply=search.resolvePublic(input,{true}){req->
      count++
      assertTrue(req.getBoolean("chat_only") && req.getBoolean("text_only"))
      assertFalse(req.optBoolean("public_evidence"))
      assertFalse(req.getJSONObject("context").getBoolean("observations"))
      assertTrue(req.has("imported"))
      assertEquals(prompt,req.getString("prompt"))
      assertTrue("The Louvre" in req.getJSONObject("context").getString("document"))
      assertTrue("The Louvre" !in req.getString("instructions"))
      assertTrue(listOf(unrelated.url,unrelated.snippet,"private screen data").none{it in req.toString()})
      JSONObject().put("text",answer+"[[S1]]").put("snapshot","discard").put("calls",JSONArray())
    }
    assertEquals(1,count)
    assertEquals(answer,reply.getString("text"))
    assertFalse(reply.has("snapshot") || reply.has("publicEvidenceRead") || reply.optBoolean("completed"))
    assertFalse(input.has("chat_only"))
  }

  @Test fun backgroundLookupCannotBypassARequiredSourceOrCurrentFact(){
    val data=PublicPage("网页","Atlas",listOf(PublicHit("Atlas","https://example.org/a",snippet="Atlas")))
    fun discuss(page:PublicPage,question:String)=HostedSearchReply(page,true,question,backgroundSearch=true)
    assertTrue(discuss(data,"Explain the concept of an atlas").conversational)
    assertFalse(discuss(data,"What is the latest version of Atlas?").conversational)
    for(blocked in listOf(data.copy(requestBlocked=true),data.copy(needsSource=true),
        data.copy(requiredSite="example.org"),data.copy(publicationSet=true))){
      assertFalse(discuss(blocked,"Explain Atlas").conversational)
    }
    assertFalse(discuss(page,"Explain tab previews").conversational)
    val reply=discuss(data,"Explain Atlas").resolvePublic(JSONObject().put("provider",JSONObject()),{true}){
      JSONObject().put("text","fabricated").put("calls",JSONArray().put("open_app")).put("snapshot","bad")
    }
    assertFalse("fabricated" in reply.toString() || reply.has("snapshot"))
  }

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
        assertTrue(policy.contains(if(english)"best supported match" else "最符合线索的候选"))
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

  @Test fun changingDocumentOrderCannotInventSupportForAnUncitedOrContradictedAnswer(){
    val a=PublicHit("东馆介绍","https://museum.dev/east",body="东馆的展品为铜器，门票为120元。")
    val b=PublicHit("西馆介绍","https://museum.dev/west",body="西馆的展品为壁画，门票为20元。")
    val question="比较两馆的藏品和票价"
    for(hits in listOf(listOf(a,b),listOf(b,a))){
      val page=PublicPage("网页","东西馆 展品",hits,selectedByModel=true)
      val trace=RunTrace().apply{page(page)}.snapshot()
      fun answerFor(text:String)=HostedSearchReply(page,false,question).resolvePublic(
        JSONObject().put("provider",JSONObject()).put("prompt",question),{true}){wire->
        val urls=SourceCitations.prepare(wire,trace,listOf(page))
        val delivery=SourceCitations.Delivery(urls,listOf(page),false,question)
        val visible=delivery.preview(text)
        val (body,claims)=delivery.finish(text)
        assertFalse("9876" in visible || "9876" in body)
        JSONObject().put("text",body)
          .put("calls",JSONArray()).put("snapshot","s").put("publicEvidenceRead",true)
          .put("citationAccepted",claims.cited && !claims.rejected).put("citationRejected",claims.rejected)
      }
      val correct="[[S"+(hits.indexOf(b)+1)+"]]"
      val wrong="[[S"+(hits.indexOf(a)+1)+"]]"
      assertTrue(b.url in answerFor("西馆门票20元$correct").getString("text"))
      val mixed=answerFor("西馆门票20元$correct。东馆门票9876元$wrong。")
      assertTrue("西馆门票20元" in mixed.getString("text") && b.url in mixed.getString("text"))
      assertFalse("9876" in mixed.getString("text") || mixed.has("snapshot"))
      for(text in listOf("西馆的展品为壁画$wrong","西馆门票9876元$correct","西馆门票20元$wrong")){
        val result=answerFor(text)
        assertFalse(result.has("snapshot") || "https://" in result.getString("text"))
      }
      assertEquals("西馆的展品为壁画。",answerFor("西馆的展品为壁画。").getString("text"))
    }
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
      assertFalse(result.endsWith("\n"+sources.first().url))
      assertTrue(sources.drop(1).none{it.url in result})
    }
  }

  @Test fun differentUnconfirmedCandidatesDoNotAcquireTheFirstLinkByDefault(){
    val sources=listOf(PublicHit("North coast","https://museum.dev/n","Regional museum."),
      PublicHit("Northwind","https://studio.dev/n","Design studio."))
    val data=PublicPage("网页","North",sources)
    fun reply(text:String)=HostedSearchReply(data,true)
      .resolvePublic(JSONObject().put("provider",JSONObject()),{true}){request->
        assertTrue(request.getString("instructions").contains("unconfirmed leads"))
        JSONObject().put("text",text).put("snapshot","next").put("calls",JSONArray()).put("publicEvidenceRead",true)
      }.also(::assertPartial).getString("text")
    val guess=reply("Northwind is a possible spelling.")
    assertTrue(sources.none{it.url in guess})
    assertTrue(sources.last().url in reply("Possibly [Northwind](${sources.last().url})."))
  }

  @Test fun onlyReplayThePristineToolFreeSummaryAndNeverReopenItsSources(){
    var attempts=0
    var reconnects=0
    val result=HostedSearchReply(page,true).resolvePublic(JSONObject().put("provider",JSONObject()),{true},{reconnects++;true}){req->
      assertTrue(req.getBoolean("public_evidence") && req.getBoolean("text_only"))
      val doc=req.getJSONObject("context")
      assertTrue(original in doc.getString("document"))
      doc.put("document","mutated by citation marking")
      if(++attempts==1)JSONObject().put("error","service").put("errorKind","service").put("status",503)
      else JSONObject().put("text","Answer").put("snapshot","ok").put("publicEvidenceRead",true).put("calls",JSONArray())
    }
    assertEquals(2,attempts)
    assertEquals(1,reconnects)
    assertEquals("ok",result.getString("snapshot"))
  }

  @Test fun failedAnswerAfterNoSelectionNeverFallsBackToRankedMaterial(){
    val first=PublicHit("Unrelated airport","https://example.org/terminal",snippet="Terminal 5 opens at 6 am.")
    val second=PublicHit("Other site","https://example.org/notice",snippet="Tuesday closure.")
    for(english in listOf(false,true))for(body in listOf(false,true)){
      val source=PublicPage("网页","museum opening hours",listOf(
        if(body)first.copy(body="The food court opens at noon.") else first,second),
        PublicLookup.Failure.DOCUMENT_UNVERIFIED.description,reviewClosed=true)
      val answer=HostedSearchReply(source,english,"When can I visit the museum?",reviewWithAnswer=body)
      var calls=0
      val result=answer.resolvePublic(JSONObject().put("provider",JSONObject()),{true},{true}){
        calls++
        JSONObject().put("error","internal transport details").put("errorKind",if(calls==1)"network" else "connection")
      }
      assertEquals(2,calls)
      assertPartial(result)
      val text=result.getString("text")
      assertTrue(text.contains(if(english)"connection" else "网络"))
      assertFalse(result.toString().contains("internal transport details"))
      assertEquals(text,GoalEvidence().apply{add(source)}.answer(text,english))
      for(hit in source.hits)for(value in listOf(hit.url,hit.evidenceTitle,hit.snippet,hit.body))
        if(value.isNotBlank())assertFalse(value,text.contains(value))
      val invalid=answer.resolvePublic(JSONObject().put("provider",JSONObject()),{true}){JSONObject()}
      assertPartial(invalid)
      assertFalse(invalid.getString("text").contains(if(english)"connection" else "网络"))
      assertFalse(invalid.toString().contains("example.org"))
    }
  }

  @Test fun failedAnswerPreservesASelectedReadAndHonorsCancellation(){
    val data=page.copy(selectedByModel=true,reviewClosed=true)
    fun reply(source:PublicPage,kind:String)=HostedSearchReply(source,true)
      .resolvePublic(JSONObject().put("provider",JSONObject()),{true}){
        JSONObject().put("error","unavailable").put("errorKind",kind)
      }
    val selected=reply(data,"network")
    assertPartial(selected)
    assertTrue(selected.getString("text").contains(link))
    for(kind in listOf("cancelled","auth")){
      val stopped=reply(data.copy(selectedByModel=false),kind)
      assertTrue(stopped.has("error"))
      assertFalse(stopped.has("text"))
    }
  }

  @Test fun aLoneUnrelatedTitleCannotAnchorAnUnconfirmedAnswer(){
    val wrong=PublicHit("介绍银河剧场和周边","https://other.dev/one",body="Unrelated history")
    val data=PublicPage("网页","星河剧院",listOf(wrong),selectedByModel=true)
    val prompt="听说过星河剧院吗"
    val result=HostedSearchReply(data,false,"你$prompt").resolvePublic(JSONObject().put("provider",JSONObject()),{true}){request->
      val document=request.getJSONObject("context").getString("document")
      assertFalse("银河" in document || wrong.body in document)
      JSONObject().put("text","身份尚未核实。").put("snapshot","drop").put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertPartial(result)
    assertTrue(PublicName.closeTitle("morning","About Monring"))
    assertTrue(PublicName.closeTitle("morning","About Morningg"))
    assertTrue(PublicName.closeTitle("morning","Morniing"))
    assertTrue(PublicName.closeTitle("morning","ABOUT Mornng"))
    assertFalse(PublicName.closeTitle("morning","evening"))
    assertNull(PublicName.subject("What is the capital of France?"))
    assertNull(PublicName.subject("你知道怎么打开文件吗？"))
    assertFalse(data.unresolvedIdentity("What is entropy?"))
  }

  @Test fun titleHintsCanBridgeAnInformalNameAndAnOfficialTitleButNeverASharedCategoryAlone(){
    val leads=PublicName.titleHints("蓝宝石剧院","Sapphire Theater",
      sequenceOf("海湾剧院","Local Theater","Sapphire House of Arts","蓝宝石艺术中心","蓝宝石艺术中心"))
    assertEquals(listOf("Sapphire House of Arts","蓝宝石艺术中心"),leads)
    assertEquals(4,PublicName.titleHints("sapphire",null,(1..30).asSequence().map{"Sapphire no. $it"}).size)
    assertTrue(PublicName.titleHints("sapphire",null,sequenceOf("Sapphire @alice")).isEmpty())
  }

  @Test fun transportNamesAreNotPartOfAnArticleOrAHypothesis(){
    val hit=PublicHit("Parallel · Voyager · Archive","https://archive.dev/info","Article details")
    val second=PublicHit("Exa · Atlas","https://archive.dev/doc","Exa 摘要 · Archive details")
    assertFalse("Parallel" in hit.subjectText || "Exa" in second.subjectText)
    assertEquals("Parallel · Original",hit.copy(label="Exa · Parallel · Original").evidenceTitle)
    assertEquals("Voyager · Archive",SourceCitations.link("网页",hit)?.getString("label"))
    val page=PublicPage("网页","Voyagr",listOf(hit,second),candidateName="Voyager",reviewClosed=true)
    val rendered=page.render(2000)
    assertFalse("Parallel" in rendered || "Exa" in rendered)
    var seen=false
    HostedSearchReply(page,false,"What is Voyagr?").resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      val text=req.getJSONObject("context").getString("document")
      assertTrue("Voyager · Archive" in text && "Parallel" !in text && "Atlas" !in text)
      seen=true
      JSONObject().put("error","test")
    }
    assertTrue(seen)
  }

  @Test fun conditionalFactsNeedSelectedEvidenceForTheNamedCandidateAndACurrentCitation(){
    val hit=PublicHit("Voyager | Project","https://archive.dev/profile",body="Voyager is a space probe.")
    val page=PublicPage("网页","Voyagr",listOf(hit),selectedByModel=true,candidateName="Voyager",reviewClosed=true)
    val goal="What is Voyagr?"
    assertTrue(page.unresolvedIdentity(goal))
    assertEquals("Voyager",page.supportedCandidate())
    assertNull(page.copy(selectedByModel=false).supportedCandidate())
    assertNull(page.copy(hits=listOf(hit.copy(body="Other spacecraft"))).supportedCandidate())
    assertNull(page.copy(hits=listOf(hit.copy(body="",snippet=hit.body))).supportedCandidate())
    assertNull(page.copy(requestBlocked=true).supportedCandidate())
    fun answer(name:String,ref:String):JSONObject{
      return HostedSearchReply(page,true,goal).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
        val text=req.getJSONObject("context").getString("document")
        assertTrue(hit.body in text && "hypothesis" in text)
        val claims=ClaimSources(listOf(page),true,goal)
        val reply=SourceCitations.resolve("Possibly $name, a space probe $ref",listOf(hit.url),false,claims)
        JSONObject().put("text",reply).put("snapshot","discard").put("publicEvidenceRead",true)
          .put("citationAccepted",claims.cited && !claims.rejected).put("citationRejected",claims.rejected)
          .put("calls",JSONArray())
      }
    }
    val ok=answer("Voyager","[[S1]]")
    assertTrue(ok.getBoolean("completed") && !ok.has("snapshot") && hit.url in ok.getString("text"))
    assertFalse(answer("Voyager","[[S2]]").getBoolean("completed"))
    assertFalse(answer("Other","[[S1]]").getBoolean("completed"))
    assertFalse(answer("Voyager","").getBoolean("completed"))
  }

  @Test fun failedSynthesisCannotSubstituteTheBodyOfAnUnconfirmedCandidateForAnAnswer(){
    val hit=PublicHit("Voyager","https://archive.dev/profile",body="Navigation | Voyager | Unrelated details")
    val page=PublicPage("网页","Voyagr",listOf(hit),selectedByModel=true,candidateName="Voyager",reviewClosed=true)
    for(selected in listOf(true,false))for(english in listOf(true,false)){
      val request=JSONObject().put("provider",JSONObject())
      val host=HostedSearchReply(page.copy(selectedByModel=selected),english,"What is Voyagr?")
      val answer=host.resolvePublic(request,{true}){JSONObject().put("error","unavailable")}
      assertPartial(answer)
      val text=answer.getString("text")
      assertEquals(selected,"Voyager" in text)
      assertFalse("Navigation" in text || "Unrelated" in text || hit.url in text || answer.has("snapshot"))
    }
  }

  @Test fun aFailedSummaryKeepsOnlyTheLiteralNameFromThisSearchsTitleHints(){
    val hit=PublicHit("Other","https://archive.dev/profile",snippet="Off-topic details")
    val page=PublicPage("网页","Voyagr",listOf(hit),candidateName="Voyager",reviewClosed=true,
      nameHints=listOf("Voyager | Project"))
    fun answer(data:PublicPage,error:String="timeout")=HostedSearchReply(data,true,"What is Voyagr?")
      .resolvePublic(JSONObject().put("provider",JSONObject()),{true}){
        JSONObject().put("error",error).put("errorKind",error)
      }
    val result=answer(page)
    assertPartial(result)
    val text=result.getString("text")
    assertTrue(text,"Voyager" in text && "title" in text && "confirm" in text)
    assertFalse("Project" in text || "Off-topic" in text || hit.url in text || result.has("snapshot"))
    for(hints in listOf(emptyList(),listOf("Voyage"),listOf("https://bad.dev/Voyager"))){
      assertFalse("Voyager" in answer(page.copy(nameHints=hints)).toString())
    }
    for(error in listOf("cancelled","auth","stopped"))
      assertFalse("Voyager" in answer(page,error).toString())
  }

  @Test fun aForeignAliasCanSurviveAnEmptyIndexWithoutBecomingEvidenceOrACitation(){
    val page=PublicPage("网页","罗浮官",candidateName="The Louvre",reviewClosed=true)
    val result=HostedSearchReply(page,false,"你听说过罗浮官吗？").resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      val input=req.getJSONObject("context").getString("document")
      assertTrue("The Louvre" in input && "线索" in input && "https://" !in input)
      JSONObject().put("text","可能是 The Louvre。[[S1]]").put("snapshot","discard")
        .put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertFalse(result.getBoolean("completed") || result.has("snapshot"))
    assertTrue("The Louvre" in result.getString("text") && "[[S1]]" !in result.getString("text"))
  }

  @Test fun aReviewerCanSelectReadableDocumentsWithoutEstablishingWhoWasAskedAbout(){
    val prompt="你知道蓝岚剧团吗"
    val unrelated=PublicHit("白云剧团","https://origin.dev/page",body="Unrelated biographical material")
    val alternate=PublicHit("蓝兰剧团","https://archive.dev/page",body="Unverified history")
    val data=PublicPage("网页","蓝兰剧团",listOf(unrelated,alternate),selectedByModel=true)
    assertTrue(data.verified && data.unresolvedIdentity(prompt))
    assertFalse(data.unresolvedIdentity("介绍蓝兰剧团"))
    assertFalse(data.unresolvedIdentity("比较这两家剧团"))
    assertFalse(data.copy(requiredSite="origin.dev").unresolvedIdentity(prompt))
    val result=HostedSearchReply(data,false,prompt).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      val text=req.getJSONObject("context").getString("document")
      assertTrue("蓝兰剧团" in text && "白云剧团" !in text)
      assertTrue(data.hits.none{it.body in text || it.url in text})
      JSONObject().put("text","可能是蓝兰剧团。[[S2]]").put("snapshot","unrelated")
        .put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertPartial(result)
    assertEquals("可能是蓝兰剧团。",result.getString("text"))
    assertFalse(result.has("snapshot"))
  }

  @Test fun anUnselectedArticleAboutAnotherSubjectOnlyProvidesANameLead(){
    val first=PublicHit("Sunstone","https://one.dev/item",body="A long off-topic biography.")
    val other=PublicHit("Moonstone","https://two.dev/item",snippet="Other material.")
    val data=PublicPage("网页","Monstone",listOf(first,other),PublicLookup.Failure.DOCUMENT_UNVERIFIED.description)
    val question="What is Monstone?"
    assertTrue(data.unmatchedName(question))
    assertFalse(data.copy(term="Moonstone").unmatchedName("What is Moonstone?"))
    assertFalse(data.copy(selectedByModel=true).unmatchedName(question))
    assertFalse(data.copy(requiredSite="one.dev").unmatchedName(question))
    assertFalse(data.copy(needsSource=true).unmatchedName(question))
    assertFalse(data.unmatchedName("Another topic"))
    val result=HostedSearchReply(data,true,question).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){request->
      val text=request.getJSONObject("context").getString("document")
      assertTrue(text,"Moonstone" in text && "Sunstone" !in text)
      assertFalse(first.body in text || other.snippet in text || first.url in text)
      JSONObject().put("text","Possibly Moonstone.[[S1]]").put("snapshot","next").put("calls",JSONArray()).put("publicEvidenceRead",true)
    }
    assertPartial(result)
    assertEquals("Possibly Moonstone.",result.getString("text"))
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
