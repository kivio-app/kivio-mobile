package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ArticleBoundaryTest {
  private fun article(rest:String)=PublicHit("Report","https://publisher.dev/report",
    body="Opening ".padEnd(3200,'a'),remainingText=rest)

  @Test fun aTransportBoundaryDoesNotDropTheEndOfAnOrdinaryOrMultibyteSentence(){
    val start="。本次更新包含 Little Ardia".padStart(3200,'文')
    val tail=" 在 3.14.159 版加入的分组功能。"
    val more="下一条记录。"+"其他内容".repeat(5000)
    val original=article(tail+more).copy(body=start)
    for(expand in listOf(false,true)){
      val hit=ArticleWindows.opening(original,2,expand)
      assertEquals(start+tail,hit.body)
      assertEquals(more,hit.remainingText)
      assertFalse(hit.sourceTruncated)
      val reader=ArticleWindows(hit)
      assertEquals(start+tail,reader.receipt().body)
      while(true)reader.show(reader.next(null)?:break)
      assertEquals(start+tail+more,reader.receipt().body)
    }
  }

  @Test fun aCompressedOpeningCanFinishItsSentenceAndStillKeepTheTail(){
    val start="Opening. Little Ardia".padStart(299,'x')
    val end=" adds workspaces in v2.1.3 today."
    val text=start+end+" Other notes. ".repeat(180)+"Final statement."
    val excerpt=ReadPassages(listOf(text),emptyList()).render(text,400)
    assertTrue(excerpt.length<=400)
    assertTrue(excerpt.startsWith(start+end))
    assertTrue(excerpt.endsWith("Final statement."))
  }

  @Test fun aShortExactQuoteRetainsItsSentenceWithoutBorrowingUnreviewedWords(){
    val claim="This build ships v3.14.159 with improved support for 🌏."
    val text="Opening. ".repeat(160)+claim+" Later entries. ".repeat(160)
    val reader=ArticleWindows(article("Unreviewed conclusion.").copy(body=text))
    reader.keep("v3.14.159")
    val hit=reader.receipt()
    val passages=checkNotNull(hit.passages)
    for(size in 1..500){
      val selected=passages.render(hit.body,size)
      assertTrue(selected.length<=size)
      assertEquals(selected,selected.toByteArray().toString(Charsets.UTF_8))
      if(size>=150)assertTrue(claim in selected)
      assertFalse("Unreviewed" in selected)
    }
  }

  @Test fun aLocatedSectionFinishesItsSentenceAndKeepsTheFollowingHeading(){
    val preceding="Never selected".padEnd(7500,'x')
    val lead="Security Considerations. Access authentication will be discussed in a"
    val hit=article(preceding+lead.padStart(2500,' ')+
      " separate memo. 8. Acknowledgements Many thanks. "+"q".repeat(3000))
    val reader=ArticleWindows(hit)
    assertEquals(5,reader.next(JSONObject().put("find","Security Considerations")))
    val window=reader.show(5)
    assertTrue(window.body.length<=3200)
    assertTrue(window.body.endsWith("in a separate memo. 8. Acknowledgements"))
    val receipt=reader.receipt().body
    assertTrue("in a separate memo." in receipt)
    assertFalse("Never selected" in receipt || "Many thanks" in receipt)
  }

  @Test fun numbersAreNotSentenceBreaksAndEveryCharacterAppearsExactlyOnce(){
    val hit=article("Working on version ".padStart(2500,'b')+
      "3.14.159. 4. Results for 9.81 units continue here. Next sentence. "+"文".repeat(2600)+"。尾段")
    val reader=ArticleWindows(hit)
    val window=reader.show(2)
    assertTrue(window.body.endsWith("3.14.159. 4. Results for 9.81 units continue here."))
    assertTrue(window.body.length<=3200)
    while(true){
      val next=reader.next(null)?:break
      assertTrue(reader.show(next).body.length<=3200)
    }
    assertEquals(hit.body+hit.remainingText,reader.receipt().body)
  }

  @Test fun aChineseSentenceMayExtendPastTheNominalBoundaryWithoutSplittingEmoji(){
    val hit=article("文".repeat(2500)+"后面的说明到此结束。下一句话"+"🐟".repeat(1500))
    val reader=ArticleWindows(hit)
    assertTrue(reader.show(2).body.endsWith("后面的说明到此结束。"))
    while(true){
      val next=reader.next(null)?:break
      val shown=reader.show(next).body
      assertTrue(shown.length<=3200)
      assertEquals(shown,shown.toByteArray().toString(Charsets.UTF_8))
    }
    assertEquals(hit.body+hit.remainingText,reader.receipt().body)
  }
}
