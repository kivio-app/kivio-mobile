package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SourceCitationsTest {
  private val note="https://docs.acme.dev/changelog"
  private val app="https://acme.dev/download"
  private val social="https://x.com/acme/status/123456789"

  @Test fun aSingleOriginalCanSupportAWholeStatementWithoutItsRedundantCitation(){
    val guide=PublicHit("Gallery",note,body="Hours. Gallery opens at 10. Closed Sundays.")
    val map=PublicHit("Map",app,body="Gallery entrance is at gate 2.")
    val page=PublicPage("网页","Gallery",listOf(guide,map),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note,app),listOf(page),true,"When does the gallery open?")
    for(group in listOf("[[S1]][[S2]]","[[S2]] [[S1]]")){
      val answer=view.answer("Gallery opens at 10.$group\n[[ANSWERED]]")
      assertEquals("Gallery opens at 10.<$note>",answer.text)
      assertEquals(setOf(note),answer.sources)
      assertTrue(answer.addressed && !answer.claims.rejected)
    }
    val other=page.copy(hits=listOf(guide.copy(body="Cedar saves 48 records."),map.copy(body="Cedar saves 48 records.")))
    val both=SourceCitations.Delivery(listOf(note,app),listOf(other),true,"Cedar limits")
      .answer("Cedar saves 48 records[[S1]][[S2]].",true)
    assertEquals(setOf(note,app),both.sources)
    assertTrue(both.addressed)
  }

  @Test fun aCitationGroupCannotRescueAnotherClaimOrBorrowAnUnverifiedSource(){
    val first=PublicHit("Cedar",note,body="Cedar stores 48 records.")
    val second=PublicHit("Finch",app,body="Finch stores 12 records.")
    fun view(hit:PublicHit=first)=SourceCitations.Delivery(listOf(note,app),
      listOf(PublicPage("网页","Storage",listOf(hit,second),selectedByModel=true)),true,"Storage limits")
    val fact="Cedar stores 48 records"
    val group="[[S1]][[S2]]"
    for(raw in listOf("$fact[[S2]]","$fact$group[[S99]]","$fact$group[[S1]]",
        "$fact and Finch stores 48 records$group","$fact[[S1]]. Finch stores 48 records[[S2]]",
        "Finch stores 48 records[[S2]]. $fact$group","| $fact[[S1]] | 48[[S2]] |",
        "$fact$group\nFinch stores 48 records[[S2]]")){
      val answer=view().answer(raw+"\n[[ANSWERED]]")
      assertTrue(raw,answer.claims.rejected && !answer.addressed)
    }
    for(hit in listOf(first.copy(body="",snippet=first.body),first.copy(extracted=true),
        first.copy(body="It is false that Cedar stores 48 records."))){
      assertTrue(view(hit).answer("$fact$group",true).claims.rejected)
    }
    val partial=view().answer("$fact$group\n[[PARTIAL]]")
    assertTrue(partial.claims.rejected && !partial.addressed && partial.complete==false)
  }

  @Test fun aSeparateDocumentTitleDoesNotOverrideTheActualSubjectInACitedPassage(){
    val a=PublicHit("Aster","https://guide.dev/one",body="Aster opens on Monday.")
    val b=PublicHit("Museum guide","https://guide.dev/two",body="Aster closes on Friday.")
    val c=PublicHit("Night tours","https://guide.dev/three",body="Night tours close on Friday.")
    val page=PublicPage("网页","Schedules",listOf(a,b,c),selectedByModel=true)
    val delivery=SourceCitations.Delivery(page.hits.map{it.url},listOf(page),true,"Aster access")
    assertTrue(delivery.answer("Aster closes on Friday [[S2]]\n[[ANSWERED]]").addressed)
    assertFalse(delivery.answer("Aster closes on Friday [[S3]]\n[[ANSWERED]]").addressed)
  }

  @Test fun inlineCitationsAfterSentenceEndsDoNotCarryFactsIntoTheNextClaim(){
    val a=PublicHit("Aster",note,body="Aster opens at 10.")
    val b=PublicHit("Boreal",app,body="Boreal opens at 20.")
    val page=PublicPage("网页","Hours",listOf(a,b),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note,app),listOf(page),false,"Compare hours")
    for(stop in listOf("！","？","!","?",".")){
      val first="Aster 的开门时间是 10$stop [[S1]]"
      val second="Boreal 的开门时间是 20。[[S2]]"
      val reply=view.answer("$first$second\n[[ANSWERED]]")
      assertEquals(first.replace("[[S1]]","<$note>")+second.replace("[[S2]]","<$app>"),reply.text)
      assertTrue(reply.addressed && !reply.claims.rejected)
      for(bad in listOf("[[S2]]"," [[S1]][[S2]]",second.replace("S2","S1"),
          second.replace("20","10"),second.replace("20","2025-03-04"),second.replace("S2","S99"))){
        val rejected=view.answer("$first$bad\n[[ANSWERED]]")
        assertTrue(bad,rejected.claims.rejected && !rejected.addressed)
      }
    }
  }

  @Test fun theOutcomeIsSeparateFromInlineReferencesAndOnlyFinalVisibleEvidenceCanComplete(){
    val hit=PublicHit("Tour","https://tours.dev/park",body="The trail starts by the east gate.")
    val page=PublicPage("网页","tour",listOf(hit),selectedByModel=true)
    val delivery=SourceCitations.Delivery(listOf(hit.url),listOf(page),false,"How do I reach the trail?")
    for(body in listOf("East gate [[S1]]","| East gate [[S1]] |","East gate [[S1]]\n~~~\nmap --east\n~~~")){
      val full=delivery.answer(body+"\n[[ANSWERED]]")
      assertTrue(full.addressed)
      assertFalse("[[ANSWERED]]" in full.text || "[[ANSWERED]]" in delivery.preview(body+"\n[[ANSWERED]]"))
      assertTrue(hit.url in full.text)
      assertFalse(delivery.answer(body+"\n[[PARTIAL]]").addressed)
    }
    for(raw in listOf("East gate [[A1]]\n[[PARTIAL]]","East gate [[S1]]\n~~~\n[[ANSWERED]]",
        "East gate [[S5]]\n[[ANSWERED]]","East gate\n[[ANSWERED]]","[[S1]]\n[[ANSWERED]]",
        "East gate [[S1]]\n[[ANSWERED]]\nremaining text")){
      assertFalse(raw,delivery.answer(raw).addressed)
    }
    val preview=page.copy(hits=listOf(hit.copy(body="",snippet=hit.body)))
    assertFalse(SourceCitations.Delivery(listOf(hit.url),listOf(preview),true,"tour")
      .answer("East gate [[S1]]\n[[ANSWERED]]").addressed)
  }

  @Test fun alternativeFailuresRemainVisibleButDoNotVetoAnIndependentlyCoveredOpenQuestion(){
    val hit=PublicHit("Tour","https://tours.dev/park",body="East gate")
    val page=PublicPage("网页","tour",listOf(hit),selectedByModel=true)
    val failed=PublicPage("网页","different phrasing",unavailable="network failure")
    fun recover(other:PublicPage,chosen:PublicPage=page)=GoalEvidence("Where is the entrance?").apply{
      add(other);add(chosen)
    }.mayRecoverSearch()
    assertTrue(recover(failed))
    fun byGoal(missing:String)=GoalEvidence("Check the visit").apply{
      add(page,"Venue entrance")
      add(failed,missing)
    }.mayRecoverSearch()
    assertTrue(byGoal("Venue entrance"))
    assertFalse(byGoal("Admission fees"))
    assertFalse(recover(failed.copy(requiredSite="venue.dev")))
    assertFalse(recover(failed,page.copy(selectedByModel=false)))
    assertFalse(recover(failed.copy(disputedFields=setOf(GoalCoverage.Field.DATE))))
    assertFalse(recover(failed.copy(hits=listOf(hit.copy(body="",snippet="other subject")))))
  }

  @Test fun oldSearchIndicesAreNeitherLinksNorVisibleInANewAnswer(){
    val answer="A and B. [[S1]]"
    for(suffix in listOf(""," [["," [[S"," [[S23"," [[S23]")){
      assertEquals("A and B.",SourceCitations.resolve(answer+suffix,emptyList(),preview=true).trim())
    }
    assertEquals("Example `[[S1]]`",SourceCitations.resolve("Example `[[S1]]`",emptyList(),preview=true))
  }

  @Test fun onlyLabelsFromTheRenderedPassagesAndThisTurnResolve(){
    val page=PublicPage("网页","Acme",listOf(PublicHit("Changelog",note,body="Version"),PublicHit("App",app,body="New app")))
    val trace=RunTrace().apply{page(page)}
    val context=JSONObject().put("observations",true).put("document",page.render(3000)+"\n"+social)
    val request=JSONObject().put("context",context).put("instructions","Answer briefly.")
    val ids=SourceCitations.prepare(request,trace.snapshot(),listOf(page))
    assertEquals(listOf(note,app),ids)
    assertTrue(context.getString("document").endsWith("[[S2]] $app\n$social"))
    assertTrue(request.getString("instructions").startsWith("Answer briefly."))
    val reply=SourceCitations.resolve("版本[[S2]]，原文[[S1]][[S2]]。 [1][[S9]]",ids)
    assertEquals("版本<$app>，原文<$note><$app>。 [1]",reply)
    val turn=JSONObject().put("text",reply).put("activity",trace.snapshot())
    SourceCitations.attach(turn)
    assertEquals(listOf(app,note),SourceCitations.shortcuts(turn).keys.toList())
    assertEquals(listOf(app,note,app),OverlayReply(reply,SourceCitations.shortcuts(turn)).compact().links.map{it.url})
    context.put("document",note)
    assertTrue(SourceCitations.prepare(request,JSONArray(),listOf(page)).isEmpty())
    assertTrue(SourceCitations.prepare(request,trace.snapshot(),listOf(page.copy(requestBlocked=true))).isEmpty())
    val blocked=RunTrace().apply{page(page.copy(requestBlocked=true))}
    assertFalse(blocked.snapshot().toString().contains(note))
    assertEquals(listOf(note),SourceCitations.prepare(request,trace.snapshot(),listOf(page)))
    assertTrue(SourceCitations.prepare(request,trace.snapshot(),listOf(page)).isEmpty())
  }

  @Test fun citationBudgetDoesNotCutEvidenceOrMarkOtherContexts(){
    val page=PublicPage("网页","Acme",listOf(PublicHit("Changelog",note,body="Version")))
    val trace=RunTrace().apply{page(page)}
    val value="原".repeat((32768-note.length-1)/3)+"\n"+note
    val context=JSONObject().put("observations",true).put("document",value)
    val request=JSONObject().put("context",context)
    assertTrue(SourceCitations.prepare(request,trace.snapshot(),listOf(page)).isEmpty())
    assertEquals(value,context.getString("document"))
    assertFalse(request.has("instructions"))
    context.put("observations",false).put("document",note)
    assertTrue(SourceCitations.prepare(request,trace.snapshot(),listOf(page)).isEmpty())
  }

  @Test fun examplesStayLiteralAndStreamsDoNotExposeInternalIds(){
    val examples="\u0060[[S1]]\u0060\n~~~\n[[S1]]\n~~~\n    [[S1]]\n[doc](https://acme.dev/[[S1]])"
    assertEquals(examples+"\n查阅<$note>。",SourceCitations.resolve(examples+"\n查阅[[S1]]。",listOf(note)))
    assertEquals("Array [1]",SourceCitations.resolve("Array [1]",listOf(note)))
    for(part in listOf("[[","[[S","[[S1","[[S1]","[[S1]]")){
      assertEquals("A B",SourceCitations.resolve("A[[S2]] B"+part,emptyList(),preview=true))
    }
    assertEquals("",SourceCitations.resolve("[[S1]]",emptyList()))
  }

  @Test fun citationOrderFollowsProseAndOnlyNativeReadsCanUpgradeTheEvidence(){
    val trace=RunTrace()
    trace.page(PublicPage("网页","Acme",listOf(PublicHit("Download",app),PublicHit("Changelog",note,"initial"))))
    val turn=JSONObject().put("activity",trace.snapshot()).put("text","Acme $note\n$app\nhttps://acme.dev/fake")
    SourceCitations.attach(turn)
    val old=turn.getJSONArray("citations")
    assertEquals(2,old.length())
    assertEquals("snippet",old.getJSONObject(0).getString("kind"))
    assertEquals("title",old.getJSONObject(1).getString("kind"))
    trace.page(PublicPage("网页","Acme notes",listOf(PublicHit("",note,body="Release 4.3.0"))))
    trace.page(PublicPage("X (Web)","Acme update",listOf(PublicHit("post",social,body="New version"))))
    turn.put("activity",trace.snapshot()).put("webResult","Acme $social")
    SourceCitations.attach(turn)
    val rows=turn.getJSONArray("citations")
    assertEquals(3,rows.length())
    assertEquals(social,rows.getJSONObject(0).getString("url"))
    assertEquals("body",rows.getJSONObject(1).getString("kind"))
    assertEquals("Changelog",rows.getJSONObject(1).getString("title"))
    assertFalse(rows.toString().contains("Release 4.3.0"))
    val map=SourceCitations.shortcuts(JSONObject(turn.toString()))
    assertEquals("[2] docs.acme.dev",map[note])
    val rendered=OverlayReply(turn.getString("text"),map).compact()
    assertEquals(listOf(note,app),rendered.links.map{it.url})
    assertTrue(rendered.text.contains("https://acme.dev/fake"))
  }

  @Test fun citationsNeverExposeScreensOrPrivateDestinations(){
    for(url in listOf("http://acme.dev/","https://127.0.0.1/","https://intranet.local/",
      "https://acme.dev/?token=a","https://acme.dev/login","https://acme.dev/%2Fadmin",
      "https://acme.dev/#access","https://acme.dev/inbox","https://me@acme.dev/",
      "https://x.com/messages","https://acme.dev/a.exe","https://acme.dev/%E2%80%AEscript",
      "https://acme.dev/a.zip","https://acme.dev:8888/","https://x.com/acme/status/123?private=1")){
      assertNull(url,SourceCitations.link("网页",PublicHit("Title",url)))
    }
    assertNull(SourceCitations.link("GitHub",PublicHit("project",note)))
    assertNull(SourceCitations.link("X (Web)",PublicHit("post",note)))
    assertNull(SourceCitations.link("memory",PublicHit("secret",app)))
    val trace=RunTrace()
    trace.page(PublicPage("网页","Acme",listOf(PublicHit("验证码 123456",note))))
    assertFalse(trace.snapshot().toString().contains("123456"))
    val turn=JSONObject().put("activity",trace.snapshot()).put("text","Question $note")
    SourceCitations.attach(turn)
    assertEquals("",turn.getJSONArray("citations").getJSONObject(0).getString("title"))
    turn.put("privateResult",true)
    assertTrue(SourceCitations.shortcuts(turn).isEmpty())
    SourceCitations.attach(turn)
    assertFalse(turn.has("citations"))
    val old=JSONObject().put("activity",JSONArray().put(JSONObject()
      .put("kind","search").put("state","done").put("target","网页")
      .put("links",JSONArray().put(JSONObject().put("url",note)))))
    SourceCitations.attach(old)
    assertFalse(old.has("citations"))
  }

  @Test fun trustedProviderPermalinksStayDistinctFromSearchQueries(){
    val wiki="https://en.wikipedia.org/?curid=123"
    val hn="https://news.ycombinator.com/item?id=456"
    val trace=RunTrace()
    trace.page(PublicPage("Wikipedia","Acme",listOf(PublicHit("Article",wiki))))
    trace.page(PublicPage("Hacker News","Acme",listOf(PublicHit("Item",hn))))
    trace.postLinkResults("Acme update lang:en",false)
    trace.postLinkResults("token 12345678",true)
    val turn=JSONObject().put("activity",trace.snapshot()).put("text","Details $wiki $hn")
    SourceCitations.attach(turn)
    assertEquals(listOf(wiki,hn),SourceCitations.shortcuts(turn).keys.toList())
    val events=turn.getJSONArray("activity")
    assertEquals(3,events.length())
    assertEquals("Acme update lang:en",events.getJSONObject(2).getJSONArray("queries").getString(0))
    assertEquals("done",events.getJSONObject(2).getString("state"))
  }

  @Test fun failedWebCheckCanShowTheActualLinkWhileTheAppQuestionIsPending(){
    val page=PublicPage("网页","Acme",listOf(PublicHit("Notes",note,"Search snippet")))
    val evidence=GoalEvidence().apply{add(page);add("local only")}
    val body=checkNotNull(TaskSources.collect(evidence).publicReport(false))
    assertTrue(note in body)
    assertFalse("local only" in body)
    val turn=JSONObject().put("webResult",body).put("text","Which account?")
      .put("activity",RunTrace().apply{page(page)}.snapshot())
    SourceCitations.attach(turn)
    assertEquals("snippet",turn.getJSONArray("citations").getJSONObject(0).getString("kind"))
    assertEquals(note,SourceCitations.shortcuts(turn).keys.single())
  }

  @Test fun mixedEvidencePreservesTheOriginalSpansIncludingMarkupAndAbbreviations(){
    val hit=PublicHit("Record",note,body="Dr. River founded A. B. Studio. The venue opens at 10.")
    val page=PublicPage("网页","Studio",listOf(hit),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note),listOf(page),true,"Tell me about the studio")
    val good="**Dr. River** founded *A. B. Studio*[[S1]]."
    val bad="Admission costs 9876[[S1]]."
    val input="# Venue\n\n$good $bad\n\nEnd of note."
    val (text,claims)=view.finish(input)
    assertTrue(claims.cited && claims.rejected)
    assertEquals("# Venue\n\n**Dr. River** founded *A. B. Studio*<$note>.\n\nEnd of note.",text)
    assertFalse(view.preview(input).contains("9876"))
    val quote="This page claims “No. 5 was issued in 9876”[[S1]]."
    assertEquals(view.finish(good).first,view.finish("$good $quote").first)
    assertEquals(view.finish(good).first,view.finish("$quote $good").first)
    assertTrue(view.preview(input).contains("**Dr. River**"))
    assertEquals(view.finish(good).first,view.finish("$bad $good").first)
    assertEquals(view.finish(good).first,view.finish(good.replace("[[S1]]","[[S9]][[S1]]")).first)
  }

  @Test fun unmarkedSnippetAnswersKeepStandaloneCodeOnlyAtDelivery(){
    val page=PublicPage("网页","Editor",listOf(PublicHit("Guide",note,"Use draw for shapes.")))
    assertFalse(SourceCitations.checkAnswer(listOf(page)))
    val view=SourceCitations.Delivery(listOf(note),listOf(page),true,"Give examples")
    val intro="Use draw for shapes.[[S1]]\n\nExample:\n"
    val first="`draw 9876; show()`"
    val second="`copy <id> | show`"
    val raw=intro+first+"[[S1]]\n\nAlternative:\n"+second+"[[S9]]\n\nEnd."
    val preview=view.preview(raw)
    assertTrue("Use draw for shapes." in preview)
    assertFalse("9876" in preview || second in preview)
    val reply=view.answer(raw)
    assertEquals(intro.replace("[[S1]]","<$note>")+first+" (citation not verified)\n\nAlternative:\n"+
      second+" (citation not verified)\n\nEnd.",reply.text)
    assertTrue(reply.claims.cited && reply.claims.rejected)
    assertNull(reply.complete)
    assertFalse(reply.grounded || reply.addressed)
    assertEquals(setOf(note),reply.sources)
    assertEquals(preview,view.preview(raw))
  }

  @Test fun anUnmarkedExampleCannotPreserveAnUnsupportedFactInTheSameSentence(){
    val page=PublicPage("网页","Editor",listOf(PublicHit("Guide",note,"Use draw for shapes.")))
    val view=SourceCitations.Delivery(listOf(note),listOf(page),true,"Give examples")
    for(line in listOf("Admission costs 9876","`draw` costs 9876","The price is `9876`","`9876`")){
      val raw="Use draw for shapes.[[S1]]\n\n$line[[S1]]"
      val reply=view.answer(raw)
      assertTrue(reply.claims.rejected && !reply.addressed)
      assertFalse("9876" in reply.text || "9876" in view.preview(raw))
    }
    val example="`show <id>`"
    val rejected=view.answer(example+"[[S99]]")
    assertEquals(example+" (citation not verified)",rejected.text)
    assertTrue(rejected.sources.isEmpty() && !rejected.claims.cited && rejected.claims.rejected)
    assertFalse(rejected.grounded || rejected.addressed)
  }

  @Test fun rejectingAnExampleCitationKeepsThePayloadButNeverSuppliesAReceipt(){
    val page=PublicPage("网页","Guide",listOf(PublicHit("Guide",note,body="Guide to the editor.")),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note),listOf(page),false,"举例说明")
    for(example in listOf("`draw(<width>); show(9876)`","\$x = 9876\$","\\(x = 9876\\)",
        """{"width": 9876}""","[9876, 2]","draw <width> 9876")){
      for(ref in listOf("[[S1]]","[[S99]]","[[A0]][[S99]]")){
        val body="输入：\n\n$example  "
        val reply=view.answer("$body$ref。\n\n下一步\n[[ANSWERED]]")
        assertEquals(body+"（引用未核实）。\n\n下一步",reply.text)
        assertTrue(reply.claims.rejected && !reply.claims.cited && !reply.addressed)
        assertTrue(reply.sources.isEmpty())
      }
    }
    val block="~~~text\n  draw(9876)\n~~~\n"
    assertEquals(block+"（引用未核实）",view.finish(block+"[[S99]]").first)
    val mixed=view.answer("`draw`[[S1]][[S99]]\n[[ANSWERED]]")
    assertEquals("`draw`<$note>（引用未核实）",mixed.text)
    assertTrue(mixed.claims.rejected && mixed.claims.cited && !mixed.addressed)
  }

  @Test fun aRejectedExampleDoesNotSaveAnUnrelatedClaimOrBreakTheTable(){
    val page=PublicPage("网页","Guide",listOf(PublicHit("Guide",note,body="Open the guide.")),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note),listOf(page),true,"Give an example")
    val prefix="Open the guide.[[S1]]\n\n| Example | Price |\n|---|---|\n"
    val example="| `run 9876 | sort`"
    val reply=view.answer(prefix+example+"[[S9]] | 1234[[S1]] |\n[[ANSWERED]]")
    assertEquals(prefix.replace("[[S1]]","<$note>")+example+" (citation not verified) | — |",reply.text)
    assertTrue(reply.claims.rejected && reply.claims.cited && !reply.addressed)
    assertEquals(setOf(note),reply.sources)
    assertEquals("`run`.",view.finish("`run`. Admission costs 9876[[S1]].").first)
  }

  @Test fun aRejectedCellDoesNotRebuildTheTableOrRewriteLiteralExamples(){
    val page=PublicPage("网页","Hall",listOf(PublicHit("Hall",note,body="Hall opens at 10.")),selectedByModel=true)
    val view=SourceCitations.Delivery(listOf(note),listOf(page),false,"Compare")
    val md="| Hall | Time | Fee |\n|---|---|---|\n| North | 10[[S1]] | 9876[[S1]] |\n\n`[[S2]]`"
    val (visible,claims)=view.finish(md)
    assertTrue(claims.rejected && claims.cited)
    assertEquals(md.replace("9876[[S1]]","—").replace("[[S1]]","<$note>"),visible)
    assertFalse(view.preview(md).contains("9876"))
  }
}
