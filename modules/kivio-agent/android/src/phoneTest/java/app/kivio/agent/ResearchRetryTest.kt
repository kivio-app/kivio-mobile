package app.kivio.agent

import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ResearchRetryTest {
  private fun query(name:String)=PublicSearch.planned(
    GoalStep("search","网页",name,"Read $name",requireBody=true),"分别查两份公开报告")
  private val first=query("First annual report")
  private val second=query("Second annual report")
  private val intro=PublicHit("Report","https://publisher.dev/article",body="Introduction.",
    remainingText="Unrelated details".padEnd(2500,'x')+"Closing figure 425.")
  private fun page(q:PublicLookup.Query,hit:PublicHit)=PublicPage(q.source,q.text,listOf(hit))
  private abstract class Reviewer:TaskResearch.Engine {
    override fun cancel(){}
    override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = throw AssertionError("Unexpected network request")
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage = throw AssertionError("Duplicate read")
  }

  @Test fun modelCanContinueOneOriginalWithoutLosingTheOtherObjective(){
    val calls=CopyOnWriteArrayList<String>()
    val reader=object:Reviewer(){
      override fun review(input:String):String{
        val packet=JSONObject(input)
        val key=packet.getString("originalQuery")
        calls+=key
        if(key==first.text)return """{"use":[1]}"""
        val row=packet.getJSONArray("sources").getJSONObject(0)
        val history=packet.getJSONArray("attempts")
        if("425" in row.getString("body")){
          assertEquals("readMore",history.getJSONObject(1).getString("tool"))
          return """{"use":[1]}"""
        }
        assertEquals(1,history.length())
        assertTrue(row.getBoolean("canReadMore"))
        return """{"tool":"read_source","source_id":1,"find":"Closing figure"}"""
      }
    }
    val pages=listOf(page(first,intro.copy(url="https://publisher.dev/one",body="Total 236.",remainingText="")),
      page(second,intro))
    val result=TaskResearch.reviewAll(listOf(first,second),pages,reader,5000,null)
    assertTrue(result.all{it.verified && it.selectedByModel})
    assertEquals("Total 236.",result.first().hits.single().body)
    val text=result.last().hits.single().body
    assertTrue("Closing figure 425" in text && "Unrelated details" !in text)
    assertEquals(1,calls.count{it==first.text})
    assertEquals(2,calls.count{it==second.text})
  }

  @Test fun anEmptyDecisionEndsTheSessionEvenWithUnreadMaterial(){
    for(unread in listOf(true,false)){
      var calls=0
      val reader=object:Reviewer(){
        override fun review(input:String):String{
          calls++
          assertEquals(1,calls)
          return "{}"
        }
      }
      val doc=if(unread)intro else intro.copy(remainingText="")
      val budget=ModelResearch.Budget(listOf(first))
      val result=ModelResearch(first,reader,budget,{true}){_,_->}.run(page(first,doc))
      assertEquals(1,calls)
      assertTrue(result.reviewClosed)
      assertFalse(result.selectedByModel || result.verified)
      assertFalse("Closing figure" in result.hits.single().body)
      assertEquals(AgentContext.MAX_REPLANS,budget.remaining())
    }
  }

  @Test fun quotaOnASiblingDoesNotBlockOneRetryOfAnotherTimedOutService(){
    val route=SearchRoute.global()
    val limited=SearchRoute.Engine.EXA
    val slow=SearchRoute.Engine.PARALLEL
    route.note(first.text,limited,PublicLookup.Failure.SEARCH_LIMIT)
    route.stop(route.host(limited),PublicLookup.Failure.SEARCH_LIMIT)
    route.note(second.text,slow,PublicLookup.Failure.TIMEOUT)
    assertEquals(SearchRoute.Engine.BING,route.unusedIndex(second))
    route.note(second.text,SearchRoute.Engine.BING)
    assertNull(route.unusedIndex(second.copy(requireBody=false)))
    assertEquals(slow,route.unusedIndex(second))
    route.note(second.text,slow,PublicLookup.Failure.TIMEOUT)
    assertNull(route.unusedIndex(second))
    route.note(first.text,slow,PublicLookup.Failure.TIMEOUT)
    route.note(first.text,SearchRoute.Engine.BING)
    route.stop(route.host(limited),PublicLookup.Failure.CHALLENGE)
    assertNull(route.unusedIndex(first))
  }

  @Test fun aTimeoutWhileSwitchingIsEligibleForTheSameBoundedRetryAsAnInitialTimeout(){
    val route=SearchRoute.global()
    route.stop(route.host(SearchRoute.Engine.EXA),PublicLookup.Failure.SEARCH_LIMIT)
    route.note(second.text,SearchRoute.Engine.PARALLEL)
    val requests=mutableListOf<SearchRoute.Engine>()
    val reader=object:Reviewer(){
      override fun review(input:String):String{
        val p=JSONObject(input)
        return if(p.getBoolean("canSwitchIndex"))"""{"otherIndex":true}""" else "{}"
      }
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        val request=queries.single()
        assertEquals(second.text,request.text)
        assertTrue(request.otherIndex && !request.allowService)
        val index=checkNotNull(route.unusedIndex(request))
        requests+=index
        route.note(second.text,index,PublicLookup.Failure.TIMEOUT)
        return listOf(PublicPage(second.source,second.text,unavailable=PublicLookup.Failure.TIMEOUT.description))
      }
    }
    val budget=ModelResearch.Budget(listOf(second))
    val result=ModelResearch(second,reader,budget,{true},route){_,_->}.run(PublicPage(second.source,second.text))
    assertFalse(result.verified)
    assertEquals(listOf(SearchRoute.Engine.BING,SearchRoute.Engine.BING),requests)
    assertEquals(AgentContext.MAX_REPLANS-2,budget.remaining())
  }
}
