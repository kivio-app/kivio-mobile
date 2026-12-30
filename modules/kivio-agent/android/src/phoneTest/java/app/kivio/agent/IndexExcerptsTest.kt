package app.kivio.agent

import java.lang.reflect.Modifier
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class IndexExcerptsTest {
  private val url="https://docs.mira.dev/reference"
  private val lead="前言".repeat(690)
  private val detail="Archive.moveItem keeps the original instance and preserves its metadata."
  private fun packet(text:String)=JSONObject().put("jsonrpc","2.0").put("id",1)
    .put("result",JSONObject().put("content",JSONArray().put(JSONObject().put("type","text").put("text",text))))
    .toString()
  private fun row()=JSONObject().put("title","Reference").put("url",url)
  private fun response(item:JSONObject)=packet(JSONObject().put("results",JSONArray().put(item)).toString())

  @Test fun formattedExaKeepsFullParagraphsOutsideTheDatedDisplayWindow(){
    val preview="$lead\r\n\r\n$detail\n下一个段落。"
    val block="Title: Reference\nURL: $url\nPublished: 2026-01-02\nAuthor: Editor\nHighlights:\n$preview"
    val hit=PublicWeb.backupResults("event: message\ndata: "+packet(block)+"\n\n").single()
    assertEquals("Exa 摘要 · 2026-01-02 · "+lead.take(1200),hit.snippet)
    assertEquals("$lead\n$detail\n下一个段落。",hit.indexExcerpts.single())
    assertFalse(hit.indexTruncated)
    assertSame(hit.indexExcerpts,hit.copy(url=url).indexExcerpts)
    val scoped=PublicDocument.publicHits("site:mira.dev reference",listOf(hit)).single()
    assertSame(hit.indexExcerpts,scoped.indexExcerpts)
    assertTrue(PublicDocument.publicHits("site:elsewhere.dev reference",listOf(hit)).isEmpty())
    val page=PublicPage("网页","reference",listOf(scoped))
    assertFalse(page.hasReadableContent || page.verified || page.answerSupported)
    assertFalse(detail in page.render(20_000) || detail in page.toString() || detail in hit.subjectText)
    assertTrue(Modifier.isTransient(PublicHit::class.java.getDeclaredField("indexExcerpts").modifiers))
  }

  @Test fun structuredHighlightsKeepTheirOrderAndDoNotMixFallbackFields(){
    val highlights=(1..6).map{"Row $it"}+detail
    val data=row().put("highlights",JSONArray(highlights)).put("summary","wrong summary").put("text","wrong text")
    val hit=PublicWeb.backupResults(response(data)).single()
    assertEquals(highlights.take(6).joinToString(" "),hit.evidenceSnippet)
    assertEquals(highlights.joinToString("\n"),hit.indexExcerpts.single())
    for(field in listOf("summary","text")){
      val fallback=PublicWeb.backupResults(response(row().put(field,"$lead\n$detail"))).single()
      assertEquals("$lead\n$detail",fallback.indexExcerpts.single())
      assertTrue(fallback.body.isBlank() && !fallback.extracted && fallback.remainingText.isBlank())
    }
  }

  @Test fun longParallelSearchResultsStillRequireAnIndependentMatchingExtract(){
    val raw=response(row().put("excerpts",JSONArray().put(lead).put(detail)))
    val hit=ParallelWeb.results(raw).single()
    assertEquals(lead.take(1200),hit.snippet)
    assertEquals("$lead\n$detail",hit.indexExcerpts.single())
    assertNull(ParallelWeb.parse(hit,raw))
    val page=response(row().put("full_content","## Overview\n\nThis is publisher content."))
    assertNull(ParallelWeb.parse(hit.copy(currentVersion="1.2.3"),page))
    val read=checkNotNull(ParallelWeb.parse(hit,page))
    assertTrue(read.extracted && "publisher content" in read.body)
    assertTrue(read.indexExcerpts.isEmpty() && detail !in read.body && detail !in read.remainingText)
  }

  @Test fun shortPreviewsNeedNoCacheAndRestrictedTextCannotReenterIt(){
    val short=ParallelWeb.results(response(row().put("excerpts",JSONArray().put("one").put("two")))).single()
    assertEquals("one two",short.snippet)
    assertTrue(short.indexExcerpts.isEmpty())
    assertFalse(short.indexTruncated)
    val blocked=PublicWeb.backupResults(response(row().put("summary","Sign in\n$lead\n$detail"))).single()
    assertTrue(blocked.snippet.isEmpty() && blocked.indexExcerpts.isEmpty())
    assertTrue(blocked.indexTruncated)
    for(gate in listOf("Access denied","Verify you are human","Invalid\u0000text")){
      val item=row().put("excerpts",JSONArray().put(lead).put(gate).put(detail))
      val hit=ParallelWeb.results(response(item)).single()
      assertEquals(listOf(lead),hit.indexExcerpts)
      assertTrue(hit.indexTruncated)
      assertFalse(hit.sourceTruncated)
    }
  }

  @Test fun receivedTextSurvivesTheDisplayWindowAndTheOldCharacterAndLineLimits(){
    val long="文".repeat(15_999)+"😀"+"x".repeat(90_000)+detail
    val bounded=PublicWeb.backupResults(response(row().put("text",long))).single()
    assertEquals(long,bounded.indexExcerpts.single())
    assertFalse(bounded.indexTruncated)
    val many=(1..500).map{"Paragraph item$it"}+detail
    val items=ParallelWeb.results(response(row().put("excerpts",JSONArray(many)))).single()
    assertEquals(many.joinToString("\n"),items.indexExcerpts.single())
    val lines=PublicWeb.backupResults(response(row().put("text",many.joinToString("\n")))).single()
    assertEquals(items.indexExcerpts,lines.indexExcerpts)
    assertFalse(lines.indexTruncated || items.indexTruncated)
  }

  @Test fun providerLossIsIndependentOfArticleTruncationAndSurvivesSourceFiltering(){
    val exa=PublicWeb.backupResults(response(row().put("text",lead).put("truncated",true))).single()
    val parallel=ParallelWeb.results(response(row().put("excerpts",JSONArray().put("short"))
      .put("source_truncated",true))).single()
    for(hit in listOf(exa,parallel)){
      val filtered=PublicDocument.publicHits("site:mira.dev reference",listOf(hit)).single()
      assertTrue(filtered.indexTruncated)
      assertFalse(filtered.sourceTruncated || filtered.extracted || filtered.body.isNotEmpty())
    }
    val page=response(row().put("full_content","This separate publisher page is complete."))
    val read=checkNotNull(ParallelWeb.parse(parallel,page))
    assertTrue(read.extracted)
    assertFalse(read.indexTruncated || read.sourceTruncated)
  }

  @Test fun theMcpLimitRejectsAnOversizedResponseInsteadOfKeepingAPartialRecord(){
    val text="z".repeat(510_000)+detail
    val raw=response(row().put("text",text))
    assertTrue(raw.length<=512_000)
    assertEquals(text,PublicWeb.backupResults(raw).single().indexExcerpts.single())
    val huge=raw.padEnd(512_001)
    assertThrows(PublicWeb.Unreadable::class.java){PublicWeb.backupResults(huge)}
    assertThrows(PublicWeb.Unreadable::class.java){ParallelWeb.results(huge)}
  }
}
