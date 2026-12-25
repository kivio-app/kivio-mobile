package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class OverlayReplyTest {
  @Test fun publicSearchShowsActualTermsAndKeepsDocumentLinksSeparate(){
    val trace=RunTrace()
    val page=PublicPage("网页","initial",listOf(PublicHit("Other title",version,body="Version 1.3.0")))
    trace.page(page,listOf("Project release","Project changelog","token 12345678"))
    val turn=org.json.JSONObject().put("activity",trace.snapshot())
    val row=OverlayReply.entries(turn).single()
    assertEquals("网页 · Project release → Project changelog",row.target)
    assertEquals("Web · Project release → Project changelog",OverlayReply.entries(turn,english=true).single().target)
    assertEquals(version,row.sources.single().url)
    assertFalse(turn.toString().contains("12345678"))
  }

  @Test fun sendOutcomesDoNotRequireATapReceiptOrImplySuccess() {
    val turn=org.json.JSONObject().put("text","check the conversation").put("completed",false)
      .put("messageOutcome","unverified")
    fun read()=OverlayReply.fromTurn("chat",turn,emptyMap())
    assertNull(read().messageOutcome)
    turn.put("reported",true)
    for(outcome in listOf("unverified","failed")){
      turn.put("messageOutcome",outcome)
      val reply=read()
      assertEquals(outcome,reply.messageOutcome)
      assertEquals(false,reply.complete)
      assertTrue(reply.receipts.isEmpty())
    }
    turn.put("messageOutcome","sent")
    assertNull(read().messageOutcome)
    turn.remove("messageOutcome")
    val trace=RunTrace()
    trace.add("submit_text","sent","QQ")
    turn.put("activity",trace.snapshot())
    assertEquals("unverified",read().messageOutcome)
    trace.add("message_verified",target="QQ")
    turn.put("activity",trace.snapshot())
    assertNull(read().messageOutcome)
    turn.put("completed",true).put("messageOutcome","failed")
    assertNull(read().messageOutcome)
  }

  @Test fun contactLookupSubstepsCollapseButSendsAlwaysRemainSeparate() {
    val trace=RunTrace()
    for(kind in listOf("find_contact","find_contact","open_chat","open_chat","compose_text","submit_text","submit_text")){
      trace.add(kind,target="QQ")
    }
    val rows=OverlayReply.entries(org.json.JSONObject().put("activity",trace.snapshot()))
    assertEquals(listOf("find_contact","open_chat","compose_text","submit_text","submit_text"),rows.map{it.kind})
    assertEquals(2,rows[0].count)
    assertEquals(2,rows[1].count)
  }

  private val repo = "https://github.com/NVIDIA/NOCA"
  private val version = "https://github.com/team/project/releases/tag/v1.3.0"
  private val hn = "https://news.ycombinator.com/item?id=456"
  private val wiki = "https://en.wikipedia.org/?curid=42"

  @Test fun footnotesUseNativeNumbersAcrossFragmentsAndKeepUnknownUrlsInert(){
    val raw="结论 [1] 与 [3]($repo)[$wiki]($wiki)，见 <$repo>。\n`$repo` ![image]($repo) $wiki#fake"
    val sources=linkedMapOf(repo to "[2] github.com",wiki to "[1] en.wikipedia.org")
    val reply=OverlayReply(raw,sources)
    val result=reply.compact()
    assertEquals(listOf(repo,wiki,repo),result.links.map{it.url})
    assertTrue(result.links.all{it.footnote})
    assertEquals(listOf("[2]","[1]","[2]"),result.links.map{result.text.substring(it.start,it.end)})
    assertTrue(result.text.startsWith("结论 [1] 与 [2]\u2009[1]，见 [2]。"))
    assertTrue(result.text.endsWith("`$repo` ![image]($repo) $wiki#fake"))
    assertEquals(listOf(wiki,repo),reply.footnotes().map{it.url})
    assertEquals("[2]",reply.copy(raw=repo).compact().text)
    assertEquals(raw,reply.raw)
  }

  @Test fun savedVoiceTurnRestoresItsOwnCitationsIncludingAnEmptyOrPrivateList(){
    val trace=RunTrace().apply{page(PublicPage("网页","release",listOf(PublicHit("Release",version,"Notes"))))}
    val turn=org.json.JSONObject().put("text","阅读 $version").put("activity",trace.snapshot())
    SourceCitations.attach(turn)
    fun restore()=OverlayReply.fromTurn("chat",turn,emptyMap())
    val reply=restore()
    assertEquals("阅读 [1]",reply.compact().text)
    assertEquals("[1] github.com",reply.footnotes().single().label)
    assertEquals(version,reply.footnotes().single().url)
    turn.put("privateResult",true)
    assertTrue(OverlayReply.fromTurn("chat",turn,reply.sources).sources.isEmpty())
    turn.remove("privateResult")
    turn.put("citations",org.json.JSONArray())
    assertTrue(OverlayReply.fromTurn("chat",turn,reply.sources).sources.isEmpty())
  }

  @Test fun footerOnlyReplacesAnEntireRecognizedBibliography(){
    val body="说明 $repo"
    val raw="$body\n\n### 参考来源\n- [1]($repo)\n- <$wiki>"
    val reply=OverlayReply(raw,mapOf(repo to "[1] github.com",wiki to "[2] en.wikipedia.org"))
    assertEquals(body,reply.visibleProse(raw))
    assertEquals(raw,reply.copyText(reply.selected))
    val between="| A | B |\n| 1 | 2 |\n\n**来源链接：**\n- <$repo>\n- [2]($wiki)\n- <$repo>\n\n**注意**\n保留"
    assertEquals("| A | B |\n| 1 | 2 |\n<$repo><$wiki>\n\n**注意**\n保留",reply.visibleProse(between))
    val example="~~~\n$between\n~~~"
    assertEquals(example,reply.visibleProse(example))
    for(mixed in listOf("$raw\n$hn","$raw\n保留备注","$body\nSources\n![]($repo)","$body\n$wiki")){
      assertEquals(mixed,reply.visibleProse(mixed))
    }
  }
  private fun evidence() = GoalEvidence().apply {
    add(PublicPage("GitHub 仓库", "NVIDIA/NOCA", listOf(PublicHit("NOCA", repo))))
    add(PublicPage("GitHub Release", "team/project", listOf(PublicHit("release", version))))
    add(PublicPage("Hacker News", "SQLite", listOf(PublicHit("article", hn))))
    add(PublicPage("Wikipedia", "SQLite", listOf(PublicHit("article", wiki))))
  }

  @Test fun collapseOnlyObservedFullAddressesAndPreserveOriginalAnswer() {
    val raw = "**NOCA** $repo，见 [v1.3.0]($version)。\nSQLite $wiki\n$hn."
    val reply = OverlayReply(raw, evidence().shortcuts())
    val content = reply.compact()
    assertEquals("NOCA GitHub ↗，见 v1.3.0 发布页 ↗。\nSQLite 词条 ↗\n讨论 ↗.", content.text)
    assertEquals(listOf(repo, version, wiki, hn), content.links.map { it.url })
    assertEquals(listOf("GitHub ↗", "发布页 ↗", "词条 ↗", "讨论 ↗"),
      content.links.map { content.text.substring(it.start, it.end) })
    assertEquals(raw, reply.raw)
    assertTrue(OverlayReply(raw).compact().links.isEmpty())
  }

  @Test fun noModelInventedDestinationPrefixOrUntrustedEngineLinkIsActive() {
    val sources = evidence().apply {
      add(PublicPage("网页", "site", listOf(PublicHit("x", "https://example.org/"))))
      add(PublicPage("GitHub", "site", listOf(PublicHit("x", "https://github.com.example.org/"))))
    }.shortcuts()
    val raw = "$repo-foo $repo/addendum $repo?test=3 $hn#more https://github.com.example.org/ " +
      "https://example.org/ [NOCA](https://github.com@host.example/) [x](file:///data)"
    assertTrue(OverlayReply(raw, sources).compact().links.isEmpty())
    assertTrue(OverlayReply(repo + "test", sources).compact(repo.length).links.isEmpty())
    assertTrue(OverlayReply("https://example.org/?u=$repo", sources).compact().links.isEmpty())
    assertTrue(OverlayReply("[x]($repo)", sources).compact().links.isNotEmpty())
  }

  @Test fun failedExactSourcesAreIdentifiableWithoutDuplicatingExplicitLabels() {
    val facts = evidence()
    facts.add(PublicPage("GitHub Release", "kivio-qa/web", unavailable = "无公开记录"))
    facts.add(PublicPage("GitHub Release", "kivio-qa/mobile", unavailable = "超时"))
    assertEquals("kivio-qa/web（无公开记录）、kivio-qa/mobile（超时）", facts.missing())
    assertEquals("kivio-qa/mobile（超时）", facts.missing("Kivio-QA/web — 缺失"))
    assertTrue(facts.missing("缺失 kivio-qa/web、kivio-qa/mobile").isEmpty())
  }
}
