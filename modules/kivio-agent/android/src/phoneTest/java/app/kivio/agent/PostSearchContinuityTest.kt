package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Real planner, receipts and retry inputs, with only the model and screen
 * replaced by fixtures. Navigation is not a final answer to a post lookup. */
class PostSearchContinuityTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查看 Mira 最新的公开帖子"
  private val first=listOf("@Mira","2h","Mira 刚刚公布了下个月的活动安排。")
  private val second=listOf("@Mira","15m","Mira 已将周末活动的开始时间改为九点。")
  private val field=Control(1,"Search X","EditText","search_src_text",false,"0 0 200 80","search")
  private val latest=Control(2,"Latest","Tab","latest",false,"100 80 200 125","tap")
  private val down=Control(3,"Posts","RecyclerView","timeline",false,"0 140 200 530","down")
  private val page=ObservedPage(app.packageId,12,listOf(field,latest,down),emptyList())
  private fun results(term:String,vararg posts:List<String>)=page.copy(
    nodes=listOf(latest,down),headings=setOf("Search results for $term"),
    text=posts.flatMap{it},rows=posts.toList())
  private fun submit(attempts:PostAttempts,term:String){
    assertEquals(term,attempts.sent(page,Decision("type",1,term),goal))
    val typed=page.copy(nodes=listOf(field.copy(context=term,imeSearch="Search")))
    assertEquals(term,attempts.sent(typed,Decision("tap",1),goal))
  }

  @Test fun aSearchThatReturnedNoResultsStaysVisibleAfterReopeningTheEditor(){
    val attempts=PostAttempts()
    val term="Mira lang:fr"
    submit(attempts,term)
    val empty=results(term).copy(searchFeedback=SearchFeedback.EMPTY)
    fun feedback()=attempts.feedback(page,goal)!!
    attempts.observe(empty,goal,false,empty.copy(searchFeedback=SearchFeedback.UNKNOWN))
    assertFalse(feedback().has("emptyTerms"))
    attempts.observe(empty,goal,false,empty)
    assertEquals(term,feedback().getJSONArray("emptyTerms").getString(0))
    assertEquals("Mira",feedback().getJSONArray("termHints").getString(0))
    assertFalse(feedback().has("sameLeadTerms"))
    assertFalse(attempts.feedback(page,"$goal 和新活动")!!.has("emptyTerms"))
    assertFalse(attempts.receipts().feedback(page,goal)!!.has("emptyTerms"))
    val populated=results(term,first)
    attempts.observe(populated,goal,false,populated)
    assertFalse(feedback().has("emptyTerms"))
  }

  @Test fun twoDifferentQueriesReturningTheSameLeadAreNotTwoSources(){
    val attempts=PostAttempts()
    fun feedback()=attempts.feedback(page,goal)!!
    val original=results("Mira",first)
    attempts.observe(original,goal,false,original)
    attempts.observe(original,goal,false,original)
    assertFalse(feedback().has("sameLeadTerms"))
    val variant="Mira event"
    submit(attempts,variant)
    val repeated=results(variant,listOf(first.first(),"3h",first.last()))
    attempts.observe(repeated,goal,false,repeated.copy(hasDraft=true))
    assertFalse(feedback().has("sameLeadTerms"))
    attempts.observe(repeated,goal,false,repeated)
    assertEquals(2,feedback().getInt("distinctQueryCount"))
    assertEquals(variant,feedback().getJSONArray("sameLeadTerms").getString(0))
    assertFalse(feedback().toString().contains(first.last()))
    assertFalse(attempts.receipts().feedback(page,goal)!!.has("sameLeadTerms"))
    val more=results(variant,second)
    attempts.observe(more,goal,false,more)
    assertFalse(feedback().has("sameLeadTerms"))
  }

  @Test fun theFirstCandidateCannotCloseTheReadWhileThePlannerIsStillLooking(){
    for(foreground in listOf(true,false))for((type,id) in listOf("tap" to 2,"scroll" to 3,"type" to 1)){
      val before=page.copy(text=first,rows=listOf(first))
      val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,before)}
      val trail=PageProgress()
      fun decide(now:ObservedPage,action:String,value:String):Decision{
        val planner=AgentPlanner(exchange={payload->
          val state=JSONObject(payload.getJSONArray("messages").getJSONObject(1).getString("content"))
          assertTrue(state.has("searchProgress"))
          assertFalse(state.getJSONArray("requirements").getJSONObject(0).optBoolean("checked"))
          assertEquals(now.text.last(),state.getJSONArray("evidence").getJSONObject(0).getString("text"))
          val raw=JSONObject().put("type",action).put("value",value)
            .put("checks",JSONArray().put(JSONObject().put("step",1).put("ref",1)))
          if(action!="done")raw.put("id",id)
          JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",raw.toString()))))
        })
        return planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,now,emptyList(),false,null,
          requirements=proof.requirements(listOf(app)),references=proof.references(app,now,emptyList()),
          foreground=foreground,trail=trail)
      }
      val step=decide(before,type,if(type=="type")"Mira event" else "")
      assertTrue(step.checks.isEmpty())
      proof.acceptDecision(app,before,before,step.copy(checks=proof.references(app,before,emptyList())))
      assertEquals(0,proof.count)
      assertTrue(proof.awaitingPost(app))
      val later=before.copy(text=second,rows=listOf(second))
      val done=decide(later,"done","Mira 在 15 分钟前说，活动改为九点开始。")
      assertEquals(second.last(),done.checks.single().quote)
      proof.acceptDecision(app,later,later,done)
      assertTrue(proof.review(done.value).missing.isEmpty())
    }
  }
}
