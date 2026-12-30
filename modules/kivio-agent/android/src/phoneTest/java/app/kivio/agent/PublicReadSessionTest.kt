package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PublicReadSessionTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查看 Mira Studio 最近的公开帖子，给两条不同内容和作者"
  private val first=ObservedPage(app.packageId,5,emptyList(),listOf("Mira Studio","Saturday","Spring market at the harbour."))
  private val next=first.copy(text=listOf("Mira Studio","Friday","Guided tours in the forest."))
  private val answer=Decision("done",value="Mira Studio 的两条内容分别是港口春季市场和森林导览。")
  private val verdict="""{"enough":true,"support":[{"page":1,"author":"Mira Studio","quote":"Spring market at the harbour."},{"page":2,"author":"Mira Studio","quote":"Guided tours in the forest."}]}"""
  private fun tracker()=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,goal)))
    observe(app,first)
  }
  private fun session(proof:TaskEvidence)=checkNotNull(proof.publicRead(app,goal)).apply{
    observe(first,first.copy())
    observe(next,next.copy())
    assertEquals(2,pages(next).size)
  }

  @Test fun missingCardCanBeCheckedAgainstActualPagesWithoutNavigatingAgain(){
    val proof=tracker()
    val read=session(proof)
    assertFalse(read.propose(Decision("ask",value="help"),next))
    assertTrue(read.propose(answer,next))
    var calls=0
    val planner=AgentPlanner(exchange={payload->
      calls++
      val source=JSONObject(payload.getJSONArray("messages").getJSONObject(1).getString("content"))
      assertEquals(answer.value,source.getString("answer"))
      assertEquals(2,source.getJSONArray("pages").length())
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",verdict))))
    }).apply{publicRead=read}
    val done=planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,next,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),trail=PageProgress())
    assertEquals(1,calls)
    proof.acceptDecision(app,next,next,done.copy())
    assertEquals(0,proof.count)
    proof.acceptDecision(app,next,next,done)
    assertTrue(proof.review(done.value).missing.isEmpty())
    assertNull(read.consume(done,next,next))
  }

  @Test fun wrongExcerptDoesNotPassOrPromptAnIdenticalReview(){
    val proof=tracker()
    val read=session(proof)
    assertTrue(read.propose(answer,next))
    assertNull(read.review(next){_,_->JSONObject(verdict.replace("harbour","park"))})
    assertFalse(read.propose(answer.copy(value="another guess"),next))
    assertNull(read.review(next){_,_->error("reviewed twice")})
    assertEquals(0,proof.count)
  }

  @Test fun clearedOrReplacedReadsCannotAcceptAPreviousVerdict(){
    val proof=tracker()
    val read=session(proof)
    assertTrue(read.propose(answer,next))
    assertNull(read.review(next.copy(hasDraft=true)){_,_->error("draft")})
    proof.forgetPages()
    val fresh=session(proof)
    assertTrue(fresh.propose(answer,next))
    val done=checkNotNull(fresh.review(next){_,_->JSONObject(verdict)})
    proof.forgetPages()
    proof.acceptDecision(app,next,next,done)
    assertEquals(0,proof.count)
    assertNull(proof.publicRead(app,"在 X 上查 Mira Studio 最新版本号"))
  }
}
