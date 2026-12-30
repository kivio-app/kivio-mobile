package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class SearchPassagesTest {
  @Test fun aDistantExplanationBeatsRepeatedNavigationAndKeepsItsContext(){
    val lead="Catalog. ".repeat(220)
    val fact="Catalog orders qualify for a refund within fourteen days."
    val text=lead+"Terms. "+fact+" Exceptions apply. "+"Other notes. ".repeat(120)
    val excerpt=SearchPassages.select(text,"catalog","refund within fourteen days",110)
    assertTrue(fact in excerpt)
    assertTrue("Exceptions apply." in excerpt)
    assertTrue(excerpt in text)
    assertTrue(excerpt.length<=110)
    assertTrue(excerpt.endsWith("."))
  }

  @Test fun namesAndVersionsRemainVerbatimEvenIfLowercasingWouldMoveOffsets(){
    val fact="Enable Cache.Flush in version 3.14.27 before restarting."
    val text="İstanbul. ".repeat(220)+fact+" Other changes. ".repeat(100)
    val excerpt=SearchPassages.select(text,"cache.flush 3.14.27","",100)
    assertTrue(fact in excerpt)
    assertTrue(excerpt in text)
  }

  @Test fun aDifferentLanguageInTheObjectiveCanLocateAWholeSentenceWithoutSpaces(){
    val fact="月票持有人在周末也可以免费换乘。"
    val text="服务说明。".repeat(320)+fact+"查看其它说明。".repeat(80)
    val excerpt=SearchPassages.select(text,"transit pass","核查周末免费换乘的条件",40)
    assertTrue(fact in excerpt)
    assertTrue(excerpt in text)
    assertTrue(excerpt.endsWith("。"))
    assertTrue(excerpt.length<=40)
  }

  @Test fun shortSourcesAreUnchangedAndAbsentMatchesPreferTheOpening(){
    val intro="This is the opening."
    val text=intro+" Next sentence. ".repeat(90)
    assertEquals(intro,SearchPassages.select(intro,"",""))
    for(query in listOf("","unrelated")){
      assertEquals(intro,SearchPassages.select(text,query,"",intro.length+3))
    }
    assertEquals("",SearchPassages.select(text,"sentence","",0))
    assertEquals("",SearchPassages.select(text,"sentence","",-1))
  }

  @Test fun tinyWindowsAndLongUnbrokenLinesNeverSplitSurrogatePairs(){
    val text="🌱".repeat(1000)+" water "+"🌍".repeat(1000)
    for(limit in 1..80){
      val excerpt=SearchPassages.select(text,"water","",limit)
      assertTrue(excerpt.length<=limit)
      assertTrue(excerpt in text)
      assertFalse(excerpt.firstOrNull()?.isLowSurrogate()==true)
      assertFalse(excerpt.lastOrNull()?.isHighSurrogate()==true)
      if(limit>=5)assertTrue("water" in excerpt)
    }
  }

  @Test fun bothSelectionAndLocalFindReachTheLastSentenceOfALargeIndexResponse(){
    val fact="Dock.Merge now requires a permit. Existing permits remain valid."
    val raw="a.".repeat(200_000)+"\n"+"目录\n".repeat(36_000)+fact
    val hit=PublicHit("Parallel · Notes","https://publisher.dev/notes",raw.take(1200),
      indexExcerpts=listOf(raw),indexTruncated=true)
    val selected=SearchPassages.focus(hit,"dock.merge","permit")
    val found=SearchPassages.find(hit,"DOCK.merge now",100)!!
    for(out in listOf(selected,found)){
      assertTrue(out.evidenceSnippet.endsWith(fact))
      assertTrue(out.evidenceSnippet in raw)
      assertTrue(out.indexExcerpts.isEmpty())
      assertTrue(out.indexTruncated)
      assertEquals(hit.url,out.url)
      assertEquals(hit.label,out.label)
      assertTrue(out.body.isEmpty())
      assertFalse(out.extracted)
    }
    assertTrue(found.evidenceSnippet.length<=100)
    assertEquals(raw,hit.indexExcerpts.single())
  }

  @Test fun aLiteralFindDoesNotSubstituteScoredTermsOrArticleText(){
    val text="Use v2.3+ on the legacy device. Other devices use v3."
    val hit=PublicHit("Notes","https://publisher.dev/notes",text)
    assertEquals("v2.3+",SearchPassages.find(hit,"v2.3+",5)!!.evidenceSnippet)
    assertNull(SearchPassages.find(hit,"v2.3+",4))
    assertNull(SearchPassages.find(hit,"v2.3+ device"))
    assertNull(SearchPassages.find(hit," "))
    assertNull(SearchPassages.find(hit.copy(body=text),"v2.3+"))
    val long=hit.copy(indexExcerpts=listOf("a".repeat(510_000)))
    assertNull(SearchPassages.find(long,"a".repeat(899)+"z"))
  }

  @Test fun aDateDoesNotDisplaceTheLiteralOrExceedASmallBudget(){
    val raw="News.\n"+"Update. ".repeat(600)+"Last notice."
    val hit=PublicHit("Exa · Report","https://publisher.dev/report",
      "Exa 摘要 · 2025-04-09 · "+raw.take(1200).replace('\n',' '),indexExcerpts=listOf(raw))
    for(limit in listOf(0,1,12,13,14,100)){
      assertTrue(SearchPassages.focus(hit,"notice","",limit).evidenceSnippet.length<=limit)
    }
    assertEquals("Last notice.",SearchPassages.find(hit,"last notice.",12)!!.evidenceSnippet)
    val excerpt=SearchPassages.find(hit,"Last notice.",70)!!.evidenceSnippet
    assertTrue(excerpt.startsWith("2025-04-09 · "))
    assertTrue(excerpt.endsWith("Last notice."))
    assertTrue(excerpt.length<=70)
  }

  @Test fun theTransportLimitAppliesAcrossParagraphsWithoutCuttingASurrogatePair(){
    val parts=listOf("x".repeat(511_990),"archive \uD83C\uDF31 overflow")
    val hit=PublicHit("Notes","https://publisher.dev/notes","Intro",indexExcerpts=parts)
    val found=SearchPassages.find(hit,"archive",30)!!
    assertTrue(found.evidenceSnippet.endsWith("archive"))
    assertNull(SearchPassages.find(hit,"overflow"))
    assertTrue(SearchPassages.focus(hit,"archive","",50).evidenceSnippet.endsWith("archive"))
  }

  @Test fun finishingTheTailDoesNotDisplaceTheSentenceIntroducingTheMatch(){
    val condition="A temporary permit must be signed by the local manager. "
    val rule="Carpool access is limited to weekdays."
    for(size in listOf(70,83)){
      val tail=(rule+" Additional notes for applicants").padEnd(size-1,'x')+"."
      val raw="Notes. ".repeat(50)+condition+tail
      val piece=SearchPassages.select(raw,"carpool","",120)
      assertTrue(condition+rule in piece)
      assertTrue(piece in raw)
      assertTrue(piece.length<=120)
    }
  }

  @Test fun localArticleMatchesAreVerbatimAndNeverBorrowAClaimFromTheIndex(){
    val fact="Gate F closes after 19:30. Evening visitors continue to the south dock."
    val content="Unrelated note. ".repeat(1500)+fact+" Additional information. ".repeat(300)
    val hint="Gate F closes after 22:50. Evening visitors enter for free."
    val spans=SearchPassages.locate(content,"Evening visitors","which gate closes",hint)
    assertTrue(spans.any{fact in it})
    assertTrue(spans.size<=2 && spans.all{it.length<=1600 && it in content && "22:50" !in it})
    assertTrue(SearchPassages.locate(content,"unknownsubject","","").isEmpty())
    assertTrue(SearchPassages.locate(content,"Gate F","","","absent phrase").isEmpty())
  }

  @Test fun aLateMatchKeepsItsContextWithoutAdvancingTheSequentialCursor(){
    val lead="The park entrance is by the bridge."
    val notice="秋季临时施工。北岸换乘点将改为南门。"
    val later="Basic times. ".repeat(410)+notice+" Other details. ".repeat(510)
    val hit=PublicHit("Travel","https://morrow.dev/routes","改为东门",body=lead,remainingText=later)
    val reader=ArticleWindows(hit)
    val located=reader.locate("park","change of boarding point","换乘点")
    assertTrue(notice in located.body && lead in located.body)
    assertFalse("改为东门" in located.body)
    reader.keep("北岸换乘点将改为南门。",located.body)
    assertEquals(listOf("北岸换乘点将改为南门。"),reader.receipt().passages!!.selected(reader.receipt()))
    assertEquals(2,reader.next(null))
    reader.show(2)
    assertTrue(notice in reader.receipt().body)
    while(reader.hasUnread)reader.show(reader.next(null)!!)
    val all=reader.receipt()
    assertEquals(lead+later,all.body)
    assertTrue(all.remainingText.isEmpty())
  }
}
