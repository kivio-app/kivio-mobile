package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SourceCitationsTest {
  private val note="https://docs.acme.dev/changelog"
  private val app="https://acme.dev/download"
  private val social="https://x.com/acme/status/123456789"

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
    assertEquals("[[S1]]",SourceCitations.resolve("[[S1]]",emptyList()))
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
}
