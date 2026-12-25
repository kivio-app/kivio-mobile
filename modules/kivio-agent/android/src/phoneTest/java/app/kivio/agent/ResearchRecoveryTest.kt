package app.kivio.agent

import java.io.EOFException
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import javax.net.ssl.SSLHandshakeException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ResearchRecoveryTest {
  private val q=PublicSearch.planned(GoalStep("search","网页","Mira annual report",
    "Read the original report",requireBody=true),"Read the original report")
  private val first=PublicHit("Mira annual report","https://mira.dev/report","First preview")
  private val second=PublicHit("Mira new report","https://mira.dev/next","Second preview")
  private fun page(vararg hits:PublicHit)=PublicPage(q.source,q.text,hits.toList())
  private val text="Starting fact. "+"研究文字🌏".repeat(500)+" Last figure 642."
  private open inner class Reader(val reply:(Int,JSONObject)->String):TaskResearch.Engine {
    val packets=mutableListOf<JSONObject>()
    val reads=mutableListOf<String>()
    override fun cancel(){}
    override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = throw AssertionError("Unexpected search")
    override fun review(input:String):String {
      val packet=JSONObject(input)
      packets.add(packet)
      return reply(packets.size,packet)
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage {
      reads+=hits.map{it.url}
      return page(*hits.map{it.copy(body=if(it.url==first.url)text else "New data.")}.toTypedArray())
    }
  }
  private fun run(reader:Reader,initial:PublicPage=page(first,second))=
    TaskResearch.reviewAll(listOf(q),listOf(initial),reader,5000,null).single()

  @Test fun aFailedReviewOfARealReadCanRecoverWithAFreshSmallBodyOnlyRequest(){
    for(failure in listOf(PlanFailure("request"),PlanFailure("runtime"),PlanFailure("context"),
        PlanFailure("network"),PlanFailure("timeout"),PlanFailure("service"),SocketTimeoutException(),EOFException())){
      val reader=Reader{n,_->when(n){
        1->"""{"read":[1]}"""
        2->throw failure
        3->"""{"use":[1]}"""
        else->throw AssertionError("Extra review")
      }}
      val result=run(reader)
      assertTrue(failure.javaClass.simpleName,result.selectedByModel && result.verified)
      assertEquals(listOf(first.url),reader.reads)
      val packet=reader.packets.last()
      assertTrue(packet.getBoolean("selectionOnly"))
      assertEquals(0,packet.getInt("remaining"))
      assertEquals(0,packet.getJSONArray("attempts").length())
      val rows=packet.getJSONArray("sources")
      assertEquals(1,rows.length())
      val row=rows.getJSONObject(0)
      assertEquals(1,row.getInt("id"))
      assertFalse(row.has("canRead") || packet.toString().contains("Second preview"))
      assertTrue(row.getString("body").endsWith("Last figure 642."))
      assertTrue(packet.toString().toByteArray().size<=9000)
      assertTrue(packet.toString().toByteArray().size<reader.packets[1].toString().toByteArray().size)
    }
  }

  @Test fun aTimeoutDuringFinalSelectionGetsOneRetryWithoutResettingToolBudget(){
    val budget=ModelResearch.Budget(listOf(q))
    repeat(AgentContext.MAX_REPLANS){assertTrue(budget.Objective(q).claim())}
    val reader=Reader{n,_->if(n==1)throw PlanFailure("timeout") else """{"use":[2]}"""}
    val result=ModelResearch(q,reader,budget,{true}){_,_->}.run(page(first,second.copy(body=text)))
    assertTrue(result.verified && result.selectedByModel)
    assertEquals(2,reader.packets.size)
    assertTrue(reader.packets.all{it.getBoolean("selectionOnly") && it.getInt("remaining")==0})
    assertEquals(0,budget.remaining())
    assertEquals(second.url,result.hits.single().url)
    assertTrue(reader.reads.isEmpty())
  }

  @Test fun permanentOrUnclassifiedFailuresCannotReplayToolsOrClaimTheRead(){
    for(failure in listOf("auth","plan_auth","limit","plan_limit","model","locked","plan_region").map{PlanFailure(it)}+
        listOf(SSLHandshakeException("certificate"),SecurityException(),IllegalStateException())){
      val reader=Reader{n,_->if(n==1)"""{"read":[1]}""" else throw failure}
      val result=run(reader)
      assertFalse(result.verified || result.selectedByModel || result.answerSupported)
      assertEquals(2,reader.packets.size)
      assertEquals(listOf(first.url),reader.reads)
    }
    val invalid=Reader{_,_->throw PlanFailure("request")}
    assertFalse(run(invalid).verified)
    assertTrue(invalid.reads.isEmpty())
    assertEquals(1,invalid.packets.size)
  }

  @Test fun oneRepeatedFailurePreservesUnconfirmedEvidenceAndCancellationWins(){
    for(cancel in listOf(true,false)){
      val reader=Reader{n,_->when{
        n==1->"""{"read":[1]}"""
        n==3 && cancel->throw PlanFailure("cancelled")
        else->throw PlanFailure("request")
      }}
      if(cancel)assertThrows(CancellationException::class.java){run(reader)}
      else{
        val result=run(reader)
        assertFalse(result.verified || result.selectedByModel || result.answerSupported)
        assertTrue(result.hasReadableContent)
      }
      assertEquals(3,reader.packets.size)
      assertEquals(listOf(first.url),reader.reads)
    }
  }

  @Test fun aDeclinedRecoveryCanChooseAnotherOriginalWithoutReopeningTheFirst(){
    val reader=Reader{n,_->when(n){
      1->"""{"read":[1]}"""
      2->throw PlanFailure("request")
      3->"{}"
      else->"""{"use":[2]}"""
    }}
    val result=run(reader)
    assertTrue(result.verified && result.selectedByModel)
    assertEquals(second.url,result.hits.single().url)
    assertEquals(listOf(first.url,second.url),reader.reads)
  }

  @Test fun recoveryCannotSelectUnseenPreviewsOrRunArbitraryCommands(){
    val budget=ModelResearch.Budget(listOf(q))
    repeat(AgentContext.MAX_REPLANS){assertTrue(budget.Objective(q).claim())}
    for(response in listOf("""{"use":[2]}""","""{"query":"outside"}""","""{"read":[2]}""","{}")){
      val reader=Reader{n,_->if(n==1)throw PlanFailure("network") else response}
      val result=ModelResearch(q,reader,budget,{true}){_,_->}.run(page(first.copy(body=text),second))
      assertFalse(result.verified || result.selectedByModel || result.answerSupported)
      assertTrue(reader.reads.isEmpty())
      assertEquals(2,reader.packets.size)
    }
  }
}
