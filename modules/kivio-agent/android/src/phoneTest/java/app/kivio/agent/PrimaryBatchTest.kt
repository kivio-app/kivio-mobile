package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PrimaryBatchTest {
  private val goal="从 Riverlight 官网核实 1.3.0 和 2.0.0 的发布日期，只列版本和日期。"
  private fun query(term:String="Riverlight release history")=PublicSearch.planned(
    GoalStep("search","网页",term,goal,requireBody=true,requiredSite="riverlight.dev"),goal)
  private val first=PublicHit("Riverlight 1.3.0","https://riverlight.dev/spring","Release date: 2024-04-01.")
  private val second=PublicHit("Riverlight 2.0.0","https://riverlight.dev/fall")
  private val other=PublicHit("Riverlight 2.0.1","https://riverlight.dev/patch")
  private val articles=mapOf(first.url to "Riverlight 1.3.0 release date: 2023-02-16.",
    second.url to "Riverlight 2.0.0 release date: 2025-11-03.")
  private val indexed=listOf(second,other,first)
  private val batches=mutableListOf<List<String>>()
  private val packets=mutableListOf<JSONObject>()
  private var live=true

  private fun run(links:List<PublicHit> =indexed,contents:Map<String,String> =articles,q:PublicLookup.Query=query(),
                  answer:(JSONObject)->String):PublicPage{
    val reader=object:TaskResearch.Engine {
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected lookup")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        batches+=hits.map{it.url}
        return PublicPage(query.source,query.text,hits.reversed().map{it.copy(body=contents.getValue(it.url))})
      }
      override fun review(input:String)=answer(JSONObject(input).also{packets.add(it)})
    }
    return ModelResearch(q,reader,ModelResearch.Budget(listOf(q),goal),{live}){_,_->}
      .run(q.scoped(PublicPage(q.source,q.text,links)))
  }

  @Test fun twoExplicitKeysCanUseOneReadAndOneReviewWithStableHandles(){
    val result=run{menu->
      assertEquals(listOf(listOf(first.url,second.url)),batches)
      assertFalse(menu.optBoolean("selectionOnly"))
      assertEquals(AgentContext.MAX_REPLANS-1,menu.getInt("remaining"))
      assertTrue(ModelResearch.ruleFor(menu).contains(WebTools.SEARCH))
      val items=menu.getJSONArray("objectives")
      assertEquals(3,items.getJSONObject(0).getInt("source_id"))
      assertEquals("2023-02-16",items.getJSONObject(0).getJSONObject("checked").getString("release date"))
      assertEquals(1,items.getJSONObject(1).getInt("source_id"))
      assertEquals("2025-11-03",items.getJSONObject(1).getJSONObject("checked").getString("release date"))
      assertFalse(menu.toString().contains("2024-04-01"))
      assertEquals("[3,1]",menu.getJSONObject("candidate").getJSONArray("use").toString())
      """{"use":[1,3]}"""
    }
    assertEquals(1,packets.size)
    assertTrue(GoalEvidence(goal).apply{add(result)}.coverage().complete)
  }

  @Test fun aGenericTitleCanPointToAPinnedDocumentButCannotProveItsDate(){
    val archive=first.copy(label="Riverlight archives",url=first.url+"/v1.3.0",snippet="")
    val rows=listOf(second,other,archive)
    val result=run(rows,articles+(archive.url to articles.getValue(first.url))){menu->
      assertEquals(listOf(listOf(archive.url,second.url)),batches)
      menu.getJSONObject("candidate").toString()
    }
    assertTrue(GoalEvidence(goal).apply{add(result)}.coverage().complete)
    assertNull(ReleaseGap.pathMatch(rows+archive.copy(url=second.url+"/1.3.0"),"1.3.0"))
    assertNull(ReleaseGap.pathMatch(listOf(archive.copy(label="Riverlight 1.3.1")),"1.3.0"))
    assertNull(ReleaseGap.pathMatch(listOf(archive.copy(url=archive.url+"/2.0.0")),"1.3.0"))
  }

  @Test fun aCommonHeadingUsesTheSingleDocumentReview(){
    val common=PublicHit("Riverlight 1.3.0 and 2.0.0","https://riverlight.dev/releases")
    val result=run(indexed+common,articles+(common.url to articles.values.joinToString(" "))){p->
      assertTrue(p.has("document"))
      """{"supported":[1,2]}"""
    }
    assertEquals(listOf(listOf(common.url)),batches)
    assertEquals(1,packets.size)
    assertTrue(GoalEvidence(goal).apply{add(result)}.coverage().complete)
  }

  @Test fun ambiguousTitlesAndMissingKeysStayWithTheReviewer(){
    for(links in listOf(indexed+first.copy(url=first.url+"/manual"),listOf(other,first))){
      live=true
      assertThrows(CancellationException::class.java){
        run(links){p->
          assertFalse(p.optBoolean("selectionOnly"))
          assertTrue(batches.isEmpty())
          live=false
          "{}"
        }
      }
    }
    assertEquals(2,packets.size)
  }

  @Test fun aNarrowedQueryOnlyOpensItsOwnExplicitKey(){
    assertThrows(CancellationException::class.java){
      run(q=query("Riverlight 1.3.0")){
        assertEquals(listOf(listOf(first.url)),batches)
        live=false
        "{}"
      }
    }
    assertEquals(1,packets.size)
  }

  @Test fun aSplitScopeCanReadAnExactReturnedPathWithoutBorrowingItsNeighbours(){
    val archive=first.copy(label="Riverlight archives",url=first.url+"/v1.3.0",snippet="")
    val rows=listOf(second,other,archive)
    assertThrows(CancellationException::class.java){
      run(rows,articles+(archive.url to articles.getValue(first.url)),query("Riverlight 1.3.0")){
        assertEquals(listOf(listOf(archive.url)),batches)
        live=false
        "{}"
      }
    }
    assertEquals(1,packets.size)
  }

  @Test fun aNearMissOrConflictDoesNotGetAPrefilledAnswer(){
    for(text in listOf("Riverlight 2.0.1 release date: 2025-11-03.",
      articles.getValue(second.url)+" Riverlight 1.3.0 release date: 2024-04-09.")){
      live=true
      assertThrows(CancellationException::class.java){
        run(contents=articles+(second.url to text)){p->
          assertFalse(p.has("candidate"))
          assertFalse(p.optBoolean("selectionOnly"))
          live=false
          "{}"
        }
      }
    }
    assertEquals(2,packets.size)
  }

  @Test fun malformedOutputCanRecoverOnlyByExplicitlySelectingAlreadyReadSources(){
    val result=run{p->
      assertFalse(p.optBoolean("selectionOnly"))
      if(!p.has("feedback"))"not a tool" else {
        assertTrue(p.has("candidate"))
        assertEquals("rejected",p.getJSONArray("attempts").getJSONObject(2).getString("tool"))
        """{"use":[3,1]}"""
      }
    }
    assertTrue(GoalEvidence(goal).apply{add(result)}.coverage().complete)
    assertEquals(1,batches.size)
    assertEquals(2,packets.size)
  }

  @Test fun anotherMalformedReplyCannotAuthorizeTheProposal(){
    val page=run{p->assertFalse(p.optBoolean("selectionOnly"));"not a tool"}
    assertFalse(page.verified)
    assertEquals(1,batches.size)
    assertEquals(2,packets.size)
  }

  @Test fun aDeclineEndsTheSessionWithoutEndorsingTheSuggestion(){
    val result=run{p->
      assertTrue(p.has("candidate") && p.getBoolean("canQuery"))
      "{}"
    }
    assertFalse(result.verified || result.selectedByModel)
    assertTrue(result.reviewClosed)
    assertEquals(1,packets.size)
    assertEquals(1,batches.size)
  }

  @Test fun aPartialChoiceOnlyLeavesTheUnapprovedKeyOpen(){
    assertThrows(CancellationException::class.java){
      run{p->
        if(packets.size==1)"""{"use":[3]}"""
        else{
          val missing=p.getJSONArray("openObjectives")
          assertEquals(1,missing.length())
          assertEquals("riverlight 2.0.0",missing.getJSONObject(0).getString("target"))
          live=false
          "{}"
        }
      }
    }
    assertEquals(2,packets.size)
  }
}
