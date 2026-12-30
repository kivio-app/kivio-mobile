package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ResearchConversationRetryTest {
  @Test fun aTentativeReplyCanEndTheOwnerTurnWithoutPromotingSearchResults(){
    val request="上次的蓝色长廊最可能在哪个馆"
    val profile=JSONObject().put("id","owner")
    val turn=TurnConversation(profile,null,request)
    val q=PublicSearch.planned(GoalStep("search","网页","Mira museum","Find the gallery"),request)
    val budget=ModelResearch.Budget(listOf(q),request,answerReview=true).apply{conversation=turn}
    val words="按你提到的联展和蓝色长廊，我猜是北馆。"
    var calls=0
    val engine=object:TaskResearch.Engine{
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("replayed search")
      override fun cancel(){}
      override fun review(input:String):String{
        calls++
        val packet=JSONObject(input)
        assertTrue(packet.getBoolean("canDiscuss"))
        assertFalse(packet.optBoolean("canFinish"))
        assertTrue(ModelResearch.ruleFor(packet).contains(WebResearchSession.DISCUSSION))
        return words+"\n[[PARTIAL]]"
      }
    }
    val page=ModelResearch(q,engine,budget,{true}){_,_->}.run(PublicPage("网页",q.text,hits))
    assertEquals(1,calls)
    assertFalse(page.verified || page.answerSupported || page.selectedByModel)
    assertEquals(words,turn.takeDiscussion(request,listOf(page)))
    assertNull(turn.takeDiscussion(request,listOf(page)))
    for(value in listOf("{}",words,words+"\n[[ANSWERED]]","[[S3]]","[[A1]]",
        "https://example.org","~~~kivio","[source](x)")){
      assertNull(SourceCitations.discussion(if(value==words)value else value+"\n[[PARTIAL]]"))
    }
    turn.offerDiscussion(page,words)
    assertNull(turn.takeDiscussion("new",listOf(page)))
    turn.offerDiscussion(page,words)
    assertNull(turn.takeDiscussion(request,listOf(page.copy(term="different"))))
  }

  private val goal="Read the original report"
  private val query=PublicSearch.planned(GoalStep("search","网页","Mira annual report",
    goal,requireBody=true),goal)
  private val hits=listOf(PublicHit("Mira report","https://mira.dev/report","First preview"),
    PublicHit("Mira new report","https://mira.dev/next","Second preview"))

  private class Reader(val failure:String="context",val at:Int=2,val shrinks:Boolean=true,
                       val repeated:Boolean=false):TaskResearch.Engine {
    val packets=mutableListOf<String>()
    var reductions=0
    var reads=0
    override fun cancel(){}
    override fun search(queries:List<PublicLookup.Query>):List<PublicPage> =
      throw AssertionError("The previous search must not run again")
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
      reads++
      return PublicPage(query.source,query.text,listOf(hits.single().copy(body="New data.")))
    }
    override fun shrinkConversation(failure:Exception):Boolean{
      reductions++
      return shrinks
    }
    override fun review(input:String):String{
      packets+=JSONObject(input).apply{remove("clock")}.toString()
      if(packets.size==at || repeated && packets.size>at)throw PlanFailure(failure)
      return if(reads==0)"""{"read":[2]}""" else """{"use":[2]}"""
    }
  }

  private fun review(reader:Reader)=TaskResearch.reviewAll(listOf(query),
    listOf(PublicPage(query.source,query.text,hits)),reader,5000,null).single()

  @Test fun shorterDialogueCanRecoverAnUnchangedObservationBeforeOrAfterReading(){
    for(at in 1..2){
      val reader=Reader(at=at)
      assertTrue(review(reader).selectedByModel)
      assertEquals(1,reader.reductions)
      assertEquals(1,reader.reads)
      assertEquals(3,reader.packets.size)
      assertEquals(reader.packets[at-1],reader.packets[at])
    }
  }

  @Test fun onlyActualOverflowMayShortenHistoryAndItSharesTheExistingRetry(){
    for(reader in listOf(Reader(shrinks=false),Reader(repeated=true),Reader("request"),Reader("network"))){
      assertEquals(reader.failure=="network",review(reader).selectedByModel)
      assertEquals(if(reader.failure=="context")1 else 0,reader.reductions)
      assertEquals(1,reader.reads)
      assertEquals(if(reader.repeated || reader.failure=="network")3 else 2,reader.packets.size)
    }
  }
}
