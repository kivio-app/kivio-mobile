package app.kivio.agent

import java.io.EOFException
import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ResearchContinuationTest {
  @Test fun aReviewGapDoesNotInventASiteRequirementOrExposeUnselectedSources(){
    val uncertain=first.copy(needsSource=true)
    assertFalse(checkNotNull(uncertain.sourceGap(false)).contains("所需来源"))
    assertFalse(checkNotNull(uncertain.sourceGap(true)).contains("required source"))
    assertTrue(uncertain.forAnswer().hits.isEmpty())
    assertTrue(checkNotNull(uncertain.copy(requiredSite="mira.dev").sourceGap(true)).contains("mira.dev"))
  }
  private val goal="Find the latest public edition of Mira for the handheld console"
  private val step=GoalStep("search","网页","Mira handheld edition",goal)
  private val query=PublicSearch.planned(step,goal)
  private val hit=PublicHit("Mira editions","https://mira.dev/news","An overview")
  private val first=PublicPage(query.source,query.text,listOf(hit))
  private val gap="""{"needsSource":true}"""
  private class Engine(val next:(Int,JSONObject)->String):TaskResearch.Engine {
    val terms=mutableListOf<String>()
    val reads=mutableListOf<String>()
    var reviews=0
    override fun cancel(){}
    override fun review(input:String)=next(++reviews,JSONObject(input))
    override fun search(queries:List<PublicLookup.Query>)=queries.map{q->
      terms+=q.text
      PublicPage(q.source,q.text,listOf(PublicHit("New edition","https://mira.dev/edition","Latest announcement")))
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage {
      reads+=hits.map{it.url}
      return PublicPage(query.source,query.text,hits.map{it.copy(body="Mira handheld edition 2.4")})
    }
  }
  private fun run(engine:Engine,q:PublicLookup.Query=query,page:PublicPage=first)=
    TaskResearch.reviewAll(listOf(q),listOf(page),engine,5000,null).single()

  @Test fun disconnectedReviewerCanUseTheOriginalPublicCandidateWithoutRepeatingDiscovery(){
    val engine=Engine{n,input->when(n){
      1->throw EOFException()
      2->{
        assertEquals(query.text,input.getString("originalQuery"))
        assertEquals(query.objective,input.getString("goal"))
        assertEquals(1,input.getJSONArray("attempts").length())
        assertEquals(AgentContext.MAX_REPLANS,input.getInt("remaining"))
        assertTrue(input.getJSONArray("sources").getJSONObject(0).getBoolean("canRead"))
        """{"read":[1]}"""
      }
      else->"""{"use":[1]}"""
    }}
    val result=run(engine)
    assertTrue(result.verified && result.selectedByModel)
    assertEquals(3,engine.reviews)
    assertEquals(listOf(hit.url),engine.reads)
    assertTrue(engine.terms.isEmpty())
  }

  @Test fun aMissingTitleCanLeadToOneDistinctModelChosenQueryAndRead(){
    val engine=Engine{n,packet->when(n){
      1->{
        assertEquals("NO_RESULTS",packet.getJSONArray("attempts").getJSONObject(0).getString("issue"))
        """{"tool":"search_web","query":"Mira portable updates"}"""
      }
      2->"""{"tool":"read_source","source_id":1}"""
      else->"""{"use":[1]}"""
    }}
    val result=run(engine,page=first.copy(hits=emptyList()))
    assertTrue(result.verified)
    assertEquals(listOf("Mira portable updates"),engine.terms)
    assertEquals(listOf("https://mira.dev/edition"),engine.reads)
    assertEquals(query.text,result.term)
  }

  @Test fun directQuestionsNeverBecomeQueriesAndAnExactExcerptNeedsNoNetworkRequest(){
    val result=first.copy(hits=listOf(hit.copy(snippet="Mira handheld edition 2.4")))
    for(proposal in listOf("请提供原文标题或链接", """{"ask":"Which link?"}""")){
      val engine=Engine{n,packet->if(n==1)proposal else{
        assertTrue(packet.has("feedback"))
        assertFalse(packet.toString().contains("Which link?"))
        """{"excerpts":[{"id":1,"quote":"Mira handheld edition 2.4"}]}"""
      }}
      assertTrue(run(engine,page=result).answerSupported)
      assertEquals(2,engine.reviews)
      assertTrue(engine.terms.isEmpty() && engine.reads.isEmpty())
    }
  }

  @Test fun theLastRequiredReadIsOnlyOfferedWithAnAvailableDocument(){
    val q=query.copy(requireBody=true)
    for(hasCandidate in listOf(true,false)){
      val budget=ModelResearch.Budget(listOf(q))
      repeat(AgentContext.MAX_REPLANS-1){assertTrue(budget.Objective(q).claim())}
      val engine=Engine{n,packet->
        assertFalse(packet.getBoolean("canQuery"))
        if(n==1)"""{"read":[1]}""" else """{"use":[1]}"""
      }
      val page=if(hasCandidate)first else first.copy(hits=emptyList())
      val result=ModelResearch(q,engine,budget,{true}){_,_->}.run(page)
      assertEquals(hasCandidate,result.verified)
      assertEquals(if(hasCandidate)2 else 0,engine.reviews)
      assertEquals(if(hasCandidate)listOf(hit.url) else emptyList<String>(),engine.reads)
      assertEquals(if(hasCandidate)0 else 1,budget.remaining())
      assertTrue(engine.terms.isEmpty())
    }
  }

  @Test fun sourceHandoffAndPermanentFailuresNeverStartNewTools(){
    val handoff=Engine{_,_->gap}
    val missing=run(handoff)
    assertTrue(missing.needsSource && missing.hits.isEmpty() && missing.reviewClosed)
    assertEquals(1,handoff.reviews)
    assertTrue(handoff.terms.isEmpty() && handoff.reads.isEmpty())
    for(action in listOf("{}","please send the title","""{"read":[99]}""",
        """{"query":"Mira handheld edition"}""","""{"query":"https://unknown.dev"}""","auth")){
      val engine=Engine{_,_->if(action=="auth")throw PlanFailure("auth") else action}
      val result=run(engine)
      assertTrue(action,result.reviewClosed && !result.verified && !result.answerSupported && !result.selectedByModel)
      assertEquals(action,if(action=="auth" || action=="{}")1 else 2,engine.reviews)
      assertTrue(engine.terms.isEmpty() && engine.reads.isEmpty())
    }
    assertThrows(CancellationException::class.java){run(Engine{_,_->throw CancellationException()})}
  }

  @Test fun aMissingSourceAfterReadingReturnsOnlyReadReceiptsToTheParent(){
    val preview=PublicHit("Preview only","https://mira.dev/preview","Do not select this preview")
    val engine=Engine{n,input->when(n){
      1->"""{"read":[2]}"""
      2->{
        assertEquals(goal,input.getString("goal"))
        assertEquals(query.text,input.getString("originalQuery"))
        assertEquals(AgentContext.MAX_REPLANS-1,input.getInt("remaining"))
        val rows=input.getJSONArray("sources")
        val row=(0 until rows.length()).map(rows::getJSONObject).single{it.getInt("id")==2}
        assertEquals("Mira handheld edition 2.4",row.getString("body"))
        gap
      }
      else->throw AssertionError("Repeated selection")
    }}
    val result=run(engine,query.copy(requireBody=true),first.copy(hits=listOf(preview,hit)))
    assertTrue(result.needsSource && !result.verified && !result.selectedByModel)
    assertTrue(result.forAnswer().hits.isEmpty())
    assertEquals("Mira handheld edition 2.4",result.hits.single().body)
    assertEquals(listOf(hit.url),engine.reads)
    assertTrue(engine.terms.isEmpty())
  }

  @Test fun sourceHandoffKeepsReadReceiptsButCannotReopenToolsOrClaimSuccess(){
    val body=hit.copy(body="Unrelated introduction")
    val page=first.copy(hits=listOf(body,PublicHit("Preview","https://mira.dev/alternate","Candidate")))
    val q=query.copy(requireBody=true)
    val engine=Engine{n,_->if(n==1)gap else throw AssertionError("Model invoked after handoff")}
    val result=run(engine,q,page)
    assertTrue(result.needsSource && !result.verified && !result.answerSupported && !result.selectedByModel)
    assertEquals(body,result.hits.single())
    assertTrue(result.forAnswer().hits.isEmpty())
    assertEquals(1,engine.reviews)
    assertTrue(engine.terms.isEmpty() && engine.reads.isEmpty())
    assertThrows(CancellationException::class.java){run(Engine{_,_->throw CancellationException()},q,page)}
  }

  @Test fun aSourceGapKeepsOnlyReadPassagesInsideTheRequestedSite(){
    val q=PublicSearch.planned(step.copy(requiredSite="mira.dev"),goal)
    val read=hit.copy(body="Introduction.",remainingText="Never shown.")
    val other=hit.copy(url="https://other.dev/news",body="Unrelated publisher.")
    val engine=Engine{_,_->gap}
    val result=run(engine,q,first.copy(term=q.text,hits=listOf(other,read)))
    val receipt=result.hits.single()
    assertEquals(read.url,receipt.url)
    assertEquals(read.body,receipt.body)
    assertTrue(receipt.remainingText.isEmpty())
    assertTrue(result.needsSource && !result.verified && result.forAnswer().hits.isEmpty())
    assertEquals(1,engine.reviews)
  }

  @Test fun aSourceBoundaryAccessDenialOrExhaustedBudgetNeverGetsAnotherReview(){
    val scoped=PublicSearch.planned(step.copy(requiredSite="mira.dev"),goal)
    val read=first.copy(hits=listOf(hit.copy(body="Unrelated introduction")))
    for((q,p) in listOf(scoped to first.copy(term=scoped.text),query.copy(indexTerms=null) to first,
        scoped to read.copy(term=scoped.text),query to read.copy(unavailable=PublicLookup.Failure.CHALLENGE.description),
        query to read.copy(requestBlocked=true),query to read.copy(needsSource=true))){
      val engine=Engine{_,_->gap}
      val result=run(engine,q,p)
      assertTrue(result.needsSource && result.forAnswer().hits.isEmpty())
      assertEquals(1,engine.reviews)
      assertTrue(engine.terms.isEmpty() && engine.reads.isEmpty())
    }
    val denied=Engine{_,_->throw AssertionError("Denied source must not trigger another review")}
    val blocked=run(denied,page=first.copy(unavailable=PublicLookup.Failure.CHALLENGE.description))
    assertEquals(PublicLookup.Failure.CHALLENGE,PublicLookup.Failure.from(blocked))
    assertFalse(blocked.verified || blocked.selectedByModel || blocked.answerSupported)
    assertTrue(denied.terms.isEmpty() && denied.reads.isEmpty())
    assertEquals(0,denied.reviews)
    val budget=ModelResearch.Budget(listOf(query))
    repeat(AgentContext.MAX_REPLANS){assertTrue(budget.Objective(query).claim())}
    val engine=Engine{_,_->gap}
    assertTrue(ModelResearch(query,engine,budget,{true}){_,_->}.run(first).needsSource)
    assertEquals(1,engine.reviews)
    assertEquals(0,budget.remaining())
    val terminal=Engine{_,input->
      assertEquals(0,input.getInt("remaining"))
      assertFalse(input.getBoolean("canQuery"))
      gap
    }
    val gapPage=ModelResearch(query,terminal,budget,{true}){_,_->}.run(read)
    assertTrue(gapPage.needsSource && !gapPage.verified)
    assertEquals(1,terminal.reviews)
    assertEquals(0,budget.remaining())
  }
}
