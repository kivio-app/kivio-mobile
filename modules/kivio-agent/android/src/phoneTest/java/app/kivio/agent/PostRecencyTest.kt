package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PostRecencyTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查看 Mira 最新的公开帖子"
  private val first=listOf("@Mira","2h","Mira 公布了周末活动的最初安排。")
  private val latest=listOf("@Mira","15m","Mira 已将周末活动的开始时间改为九点。")
  private val field=Control(1,"Search X","EditText","search_src_text",false,"0 0 200 80","search")
  private fun page(vararg rows:List<String>)=ObservedPage(app.packageId,12,listOf(field),
    rows.flatMap{it},rows=rows.toList())
  private val feed=page(first,latest)
  private fun tracker(p:ObservedPage=feed,target:String=goal)=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,target)))
    observe(app,p)
  }
  private fun done(proof:TaskEvidence,p:ObservedPage,ref:Int,foreground:Boolean,inspect:(JSONObject)->Unit):String{
    val planner=AgentPlanner(exchange={request->
      val messages=request.getJSONArray("messages")
      inspect(JSONObject(messages.getJSONObject(1).getString("content")))
      val raw=JSONObject().put("type","done").put("value",p.rows[ref-1].last())
        .put("checks",JSONArray().put(JSONObject().put("step",1).put("ref",ref)))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",raw.toString()))))
    })
    val d=planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,p,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),references=proof.references(app,p,emptyList()),
      foreground=foreground,trail=PageProgress())
    proof.acceptDecision(app,p,p,d)
    return d.value
  }

  @Test fun anOlderFirstResultGetsOneComparisonOnEitherDisplay(){
    for(foreground in listOf(true,false)){
      val proof=tracker()
      val initial=done(proof,feed,1,foreground){assertEquals(2,it.getJSONArray("evidence").length())}
      val review=proof.review(initial)
      assertEquals(listOf(1),review.missing)
      assertTrue(review.retry)
      val answer=done(proof,feed,2,foreground){packet->
        val rows=packet.getJSONArray("evidence")
        assertEquals(first.last(),rows.getJSONObject(0).getString("text"))
        assertEquals(latest.last(),rows.getJSONObject(1).getString("text"))
        assertEquals(2,rows.getJSONObject(0).getJSONArray("newerRefs").getInt(0))
        assertFalse(rows.getJSONObject(1).has("newerRefs"))
        assertTrue(packet.getJSONArray("requirements").getJSONObject(0).getBoolean("recheckPostDate"))
        assertTrue(packet.getJSONObject("searchProgress").getJSONArray("stillNeeded").toString().contains("compare_dates"))
      }
      assertEquals(latest.last(),answer)
      assertTrue(proof.review(answer).missing.isEmpty())
    }
  }

  @Test fun newerMayBeAPreviewOrAnotherTopicSoTheOlderClaimStaysAvailable(){
    for(text in listOf("Mira 预告了下周测试活动的日程。","Mira 公布了图书馆的新开放时间。")){
      val p=page(first,listOf("@Mira","10m",text))
      val proof=tracker(p)
      val old=done(proof,p,1,false){}
      assertTrue(proof.review(old).retry)
      val selected=done(proof,p,1,false){state->
        assertTrue(state.getJSONArray("requirements").getJSONObject(0).getBoolean("recheckPostDate"))
      }
      assertTrue(proof.review(selected).missing.isEmpty())
      assertEquals(first.last(),selected)
    }
  }

  @Test fun singleCurrentDifferentAuthorsAndOverlappingAgesDoNotAddATurn(){
    for(p in listOf(page(first),page(latest,first),page(first,listOf("@Another","2m",latest.last())),
        page(first,listOf("@Mira","2h",latest.last())),page(first,listOf("@Mira","125m",latest.last())),
        page(first,listOf("@Mira",latest.last())))){
      val proof=tracker(p)
      val value=done(proof,p,1,true){state->
        assertFalse(state.getJSONArray("evidence").getJSONObject(0).has("newerRefs"))
      }
      assertTrue(proof.review(value).missing.isEmpty())
    }
  }

  @Test fun onlyUnambiguousCurrentPageTimesInTheSameStepCanBeOrdered(){
    val old=TaskEvidence.Claim(1,"Older note",posted="1h",author="@Mira")
    val new=TaskEvidence.Claim(1,"Newer note",posted="9分钟前",author="@mira")
    fun compare(a:TaskEvidence.Claim,b:TaskEvidence.Claim)=PostRecency.newerRefs(listOf(a,b),setOf(1,2))
    assertEquals(mapOf(1 to listOf(2)),compare(old,new))
    for(other in listOf(new.copy(posted="65m"),new.copy(posted="1h"),new.copy(posted=""),
        new.copy(author=""),new.copy(author="@Other"),new.copy(step=2),new.copy(page=1),
        new.copy(retained=true),new.copy(posted="2026-09-12"),new.copy(posted="yesterday"))){
      assertTrue(compare(old,other).isEmpty())
    }
    val a=old.copy(posted="2026-09-10")
    val b=new.copy(posted="2026-09-11")
    assertEquals(mapOf(2 to listOf(1)),compare(b,a))
    assertTrue(compare(a,b.copy(posted=a.posted)).isEmpty())
  }

  @Test fun historicalQuestionAndANewerClaimThatDisappearedDuringInferenceDoNotDelay(){
    for((target,after) in listOf("在 X 查 Mira 去年最新的公开帖子" to feed,goal to page(first))){
      val proof=tracker(feed,target)
      val ref=proof.references(app,feed,emptyList()).first()
      proof.acceptDecision(app,feed,after,Decision("done",value=ref.quote,checks=listOf(ref)))
      assertTrue(proof.review(ref.quote).missing.isEmpty())
    }
  }

  @Test fun recheckingTheFirstGoalKeepsOtherReceiptsAndResetsWithANewTask(){
    val proof=TaskEvidence()
    val goals=listOf(TaskEvidence.Item(app,goal),TaskEvidence.Item(app,"查看 Mira 的公开帖子"))
    repeat(2){
      proof.start(goals)
      proof.observe(app,feed)
      val refs=proof.references(app,feed,emptyList())
      val second=refs.first{it.step==2 && it.quote==latest.last()}
      val selected=listOf(TaskEvidence.Claim(1,first.last()),second)
      proof.acceptDecision(app,feed,feed,Decision("done",value="本周末活动已经安排。",checks=selected))
      assertEquals(listOf(1),proof.review().missing)
      assertEquals(1,proof.count)
      assertTrue(proof.requirements(listOf(app)).getJSONObject(1).getBoolean("checked"))
    }
  }
}
