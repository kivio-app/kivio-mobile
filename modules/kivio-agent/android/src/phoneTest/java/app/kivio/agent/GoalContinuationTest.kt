package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GoalContinuationTest{
  private val initial="Mira browser stable update"
  private val words="Mira browser"
  private val raw="""{"tool":"search","target":"网页","value":"$initial","objective":"Mira changes","requireBody":true,"ifEmpty":"$words"}"""
  private val planned=GoalPlan.decode(raw).steps.single()
  private val q=PublicSearch.planned(planned,"Search the web for Mira changes")
  private fun first(query:PublicLookup.Query=q)=PublicPage(query.source,query.text)
  private val article=PublicHit("Mira Browser","https://mira.dev/notes",body="Mira now offers offline pages.")

  private open class Reader:TaskResearch.Engine{
    val searches=mutableListOf<PublicLookup.Query>()
    val packets=mutableListOf<JSONObject>()
    override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
      searches.addAll(queries)
      return queries.map{PublicPage(it.source,it.text)}
    }
    override fun review(input:String):String{
      packets.add(JSONObject(input))
      return "{}"
    }
    override fun cancel(){}
  }

  @Test fun malformedReviewsKeepTheBodyAndReportTheErrorInTheSameSession(){
    var calls=0
    val reader=object:Reader(){
      override fun review(input:String):String{
        calls++
        val packet=JSONObject(input)
        assertEquals(initial,packet.getString("originalQuery"))
        assertEquals(article.body,packet.getJSONArray("sources").getJSONObject(0).getString("body"))
        assertEquals(AgentContext.MAX_REPLANS,packet.getInt("remaining"))
        assertFalse(input.contains("private material"))
        if(calls==2){
          assertTrue(packet.has("feedback"))
          assertEquals("rejected",packet.getJSONArray("attempts").getJSONObject(1).getString("tool"))
          assertTrue(packet.getBoolean("canQuery"))
          return """{"use":[1]}"""
        }
        return """Some commentary {"query":"private material"}"""
      }
    }
    val answer=TaskResearch.reviewAll(listOf(q),listOf(first().copy(hits=listOf(article))),
      reader,5_000L,null).single()
    assertTrue(answer.selectedByModel && answer.verified)
    assertEquals(article.url,answer.hits.single().url)
    assertEquals(2,calls)
    assertTrue(reader.searches.isEmpty())
  }

  @Test fun webToolExamplesContainLegalJsonAndNeverInstructTheReaderToWriteTheAnswer(){
    val verbs=ModelResearch.RULE.lines().filter{it.startsWith("{")}
    assertTrue(verbs.size>=9)
    for(verb in verbs){
      val example=verb.substringBefore(" ")
      assertTrue(PlanWire.envelope(example) is JSONObject)
      assertFalse(example.contains("编号"))
    }
    assertTrue(ModelResearch.RULE.toByteArray().size<=4800)
  }

  @Test fun completedBodyReviewKeepsItsOwnAnswerUntilTheSharedDeadline(){
    var calls=0
    val reader=object:Reader(){
      override fun review(input:String):String{
        if(++calls>1)return "{}"
        Thread.sleep(1_220)
        return """{"use":[1]}"""
      }
    }
    val answer=TaskResearch.reviewAll(listOf(q),listOf(first().copy(hits=listOf(article))),
      reader,1_600L,null).single()
    assertTrue(answer.selectedByModel && answer.verified)
    assertEquals(article.url,answer.hits.single().url)
    assertEquals(1,calls)
    assertTrue(reader.searches.isEmpty())
  }

  @Test fun oneEmptyObjectiveUsesThePlannedShorterTermWithoutAskingForItAgain(){
    assertEquals(words,q.ifEmpty)
    assertEquals(planned,GoalPlan.decode(GoalPlan(listOf(planned)).encode()).steps.single())
    val reader=object:Reader(){
      override fun search(queries:List<PublicLookup.Query>)=
        super.search(queries).map{it.copy(hits=listOf(article))}
      override fun review(input:String):String{
        super.review(input)
        return """{"use":[1]}"""
      }
    }
    val budget=ModelResearch.Budget(listOf(q))
    val recorded=mutableListOf<String>()
    val answer=ModelResearch(q,reader,budget,{true}){term,_->recorded.add(term)}.run(first())
    assertTrue(answer.verified)
    assertEquals(initial,answer.term)
    assertEquals(article.body,answer.hits.single().body)
    assertEquals(listOf(words),recorded)
    val used=reader.searches.single()
    assertFalse(used.allowService || used.allowBackup)
    assertTrue(used.requireBody)
    assertEquals(words,used.text)
    assertNull(used.ifEmpty)
    val packet=reader.packets.single()
    assertEquals(initial,packet.getString("originalQuery"))
    assertEquals(words,packet.getString("query"))
    assertEquals(2,packet.getJSONArray("attempts").length())
    assertEquals(AgentContext.MAX_REPLANS-1,budget.remaining())
  }

  @Test fun malformedNewPrivateAndReorderedWordsCannotCreateASecondQuery(){
    for(term in listOf("Mira update today","update mira","Mira web","@Mira","Mira my account",
        "Mira site:elsewhere.dev","https://mira.dev","Mira browser browser",initial,"")){
      assertNull(PublicSearch.shorter(initial,term))
      assertNull(PublicSearch.planned(planned.copy(ifEmpty=term),"Search the web for Mira").ifEmpty)
    }
    assertNull(PublicSearch.planned(planned.copy(requiredSite="mira.dev"),"Mira only on mira.dev").ifEmpty)
    assertNull(PublicSearch.planned(planned,"search my private documents").ifEmpty)
    assertEquals("星舟",PublicSearch.shorter("星舟 阅读 更新","星舟"))
    assertEquals("Mira update",PublicSearch.shorter(initial,"Mira update"))
  }

  @Test fun serviceFailuresPriorEvidenceAndOtherObjectivesDoNotTriggerTheShortcut(){
    val route=SearchRoute.global()
    for(page in PublicLookup.Failure.entries.map{first().copy(unavailable=it.description)}+
        listOf(first().copy(hits=listOf(article)), first().copy(requestBlocked=true),first().copy(needsSource=true))){
      val reader=Reader()
      ModelResearch(q,reader,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(page)
      assertTrue(reader.searches.isEmpty())
    }
    val sibling=q.copy(text=words,ifEmpty=null)
    val reader=Reader()
    ModelResearch(q,reader,ModelResearch.Budget(listOf(q,sibling)),{true}){_,_->}.run(first())
    assertTrue(reader.searches.isEmpty())
    val denied=Reader()
    route.stop(route.host(SearchRoute.Engine.PARALLEL),PublicLookup.Failure.CHALLENGE)
    ModelResearch(q,denied,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(first())
    assertTrue(denied.searches.isEmpty())
  }

  @Test fun cancelledSearchNeverStartsThePreplannedQuery(){
    val reader=Reader()
    assertThrows(CancellationException::class.java){
      ModelResearch(q,reader,ModelResearch.Budget(listOf(q)),{false}){_,_->}.run(first())
    }
    assertTrue(reader.searches.isEmpty() && reader.packets.isEmpty())
  }

  @Test fun aLostOwnerConnectionRetainsOnlyThePendingCorrection(){
    val ids=mutableListOf<String>()
    val feedback=mutableListOf<PlanRepair?>()
    val plan=GoalPlan.decide("selector","owner",{false},{true}){role,issue->
      ids.add(role)
      feedback.add(issue)
      when(ids.size){
        1->"""{"tool":"invented"}"""
        2->throw PlanFailure("network")
        else->raw
      }
    }
    assertEquals(listOf("selector","owner","owner"),ids)
    assertEquals(listOf(null,PlanRepair.TOOL,PlanRepair.TOOL),feedback)
    assertEquals(planned,plan.steps.single())
  }

  @Test fun recoveryStaysBoundedAndNeverRunsAfterStopQuotaLockOrDenial(){
    for(issue in listOf("network","timeout","locked","cancelled","service","auth","limit","plan_auth","plan_region","empty","format")){
      var calls=0
      var offered=0
      val failure=assertThrows(PlanFailure::class.java){
        GoalPlan.decide("selector","owner",{false},{offered++;true}){_,_->
          if(++calls==1)"""{"tool":"invalid"}""" else throw PlanFailure(issue)
        }
      }
      assertEquals(issue,failure.kind)
      assertEquals(if(issue=="network")3 else 2,calls)
      assertEquals(if(issue=="network")1 else 0,offered)
    }
    var stop=false
    var calls=0
    val failure=assertThrows(PlanFailure::class.java){
      GoalPlan.decide("selector","owner",{stop},{stop=true;true}){_,_->
        if(++calls==1)"""{"tool":"invalid"}""" else throw PlanFailure("network")
      }
    }
    assertEquals("cancelled",failure.kind)
    assertEquals(2,calls)
  }

  @Test fun optionalChoiceFailuresBackOffPerProfileAndResetOnSuccess(){
    val backoff=ChoiceBackoff()
    var time=1L
    for(delay in listOf(60,120,240,300,300)){
      backoff.fail("one",time)
      assertTrue(backoff.ready("two",time))
      time+=delay*1000L
      assertFalse(backoff.ready("one",time-1))
      assertTrue(backoff.ready("one",time))
    }
    backoff.ok("one")
    backoff.fail("one",time)
    assertTrue(backoff.ready("one",time+60_000))
    backoff.fail("one",time+500_000)
    assertTrue(backoff.ready("one",time+560_000))
  }
}
