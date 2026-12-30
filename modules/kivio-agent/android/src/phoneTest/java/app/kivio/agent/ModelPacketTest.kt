package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelPacketTest {
  private val query=PublicSearch.planned(GoalStep("search","网页","publisher reports"),
    "Read the original documents.")

  private fun article(id:Int)=PublicHit("公开研究资料".repeat(20),"https://publisher.dev/report/$id",
    body="开头$id"+"研究正文内容".repeat(520)+"🌏末尾$id")

  private fun review(hits:List<PublicHit>,tools:Int=0,decide:(JSONObject)->String):PublicPage{
    val budget=ModelResearch.Budget(listOf(query))
    repeat(AgentContext.MAX_REPLANS-tools){assertTrue(budget.Objective(query).claim())}
    val engine=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected search")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage = error("unexpected fetch")
      override fun review(input:String):String{
        assertTrue(input.toByteArray().size<=23_850)
        assertEquals(input,input.toByteArray().toString(Charsets.UTF_8))
        return decide(JSONObject(input))
      }
    }
    val result=ModelResearch(query,engine,budget,{true}){_,_->}
      .run(PublicPage(query.source,query.text,hits))
    assertEquals("Local reads do not consume network calls",tools,budget.remaining())
    return result
  }

  @Test fun everyLongMultibyteSourceRemainsSelectableWithinTheJsonBudget(){
    val docs=(1..8).map(::article)
    var calls=0
    val answer=review(docs){packet->
      calls++
      assertEquals(0,packet.getInt("remaining"))
      assertFalse(packet.getBoolean("canQuery"))
      val sources=packet.getJSONArray("sources")
      assertEquals(docs.size,sources.length())
      var total=0
      for(i in docs.indices){
        val row=sources.getJSONObject(i)
        val body=row.getString("body")
        assertEquals(i+1,row.getInt("id"))
        assertTrue(body.startsWith("开头"+(i+1)))
        assertTrue(body.endsWith("🌏末尾"+(i+1)))
        total+=body.length
      }
      assertTrue(total<=7000)
      """{"use":[8]}"""
    }
    assertEquals(1,calls)
    assertTrue(answer.verified)
    assertEquals(docs.last().url,answer.hits.single().url)
  }

  @Test fun aShortSourceReturnsSpaceToALongerOneWithoutChangingIds(){
    val long=article(1).copy(body="a".repeat(4300)+"Actual condition"+"b".repeat(1800))
    val short=article(2).copy(body="A second fact")
    val answer=review(listOf(long,short)){packet->
      val rows=packet.getJSONArray("sources")
      assertEquals(long.body,rows.getJSONObject(0).getString("body"))
      assertEquals(short.body,rows.getJSONObject(1).getString("body"))
      """{"use":[1,2]}"""
    }
    assertEquals(listOf(long.url,short.url),answer.hits.map{it.url})
  }

  @Test fun aGuessedQuoteFromTheOmittedMiddleOfASelectionIsNotSaved(){
    val first=article(1).copy(body="文".repeat(1400)+"真实但未展示"+"末".repeat(1400))
    val result=review(listOf(first)+(2..8).map(::article)){packet->
      assertFalse("真实但未展示" in packet.getJSONArray("sources").getJSONObject(0).getString("body"))
      """{"use":[{"id":1,"quote":"真实但未展示"}]}"""
    }
    assertFalse(result.verified || result.selectedByModel)
    assertTrue(result.hits.all{it.passages?.saved.isNullOrEmpty()})
  }

  @Test fun theLastLocalReadKeepsItsQuoteAndTailWithoutShowingAnUnseenPassage(){
    val doc=article(1).copy(body="已查看的结论"+"甲".repeat(1450)+"乙".repeat(1500),
      remainingText="跳过的章节".padEnd(2500,'丙')+"细节".padEnd(2450,'丁')+"最终结论")
    var calls=0
    val answer=review(listOf(doc)+(2..8).map(::article),1){packet->
      calls++
      assertEquals(1,packet.getInt("remaining"))
      if(calls==1){
        assertTrue("已查看的结论" in packet.getJSONArray("sources").getJSONObject(0).getString("body"))
        """{"readMore":{"id":1,"find":"最终结论","keep":"已查看的结论"}}"""
      }else{
        val rows=packet.getJSONArray("sources")
        assertEquals(8,rows.length())
        val text=rows.getJSONObject(0).getString("body")
        assertTrue("已查看的结论" in text && "最终结论" in text)
        assertFalse("跳过的章节" in text)
        """{"use":[1]}"""
      }
    }
    assertEquals(2,calls)
    assertTrue(answer.verified)
    assertFalse("跳过的章节" in answer.hits.single().body)
  }
}
