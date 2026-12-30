package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Only the model and Android tree are fixtures. Drive the same planner,
 * scoped evidence and retry policy used by both displays. */
class PostSurveyTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="帮我看看Ardia这浏览器在x上的评价怎么样"
  private val first=listOf("@alpha","Ardia 浏览器的侧边栏在我这里用起来很方便。")
  private val second=listOf("@bravo","After a week with Ardia browser, tab sync still loses my work.")
  private val ad=listOf("@promo","Ardia 浏览器现已推出快来下载吧。")
  private val other=listOf("@other","Arc 浏览器的同步非常好用。")
  private val field=Control(1,"Search X","EditText","search_src_text",false,"0 0 320 45","search")
  private fun page(vararg posts:List<String>)=ObservedPage(app.packageId,12,listOf(field),
    posts.flatMap{it},rows=posts.toList())
  private val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal,coverage="survey")))}
  private val trail=PageProgress()
  private var reviews=0
  private fun done(vararg refs:Int)=JSONObject().put("type","done").put("value","有人认可侧边栏，有人遇到同步丢失。")
    .put("checks",JSONArray(refs.map{JSONObject().put("step",1).put("ref",it)})).toString()
  private fun decide(before:ObservedPage,reply:String,current:ObservedPage=before,foreground:Boolean=false,
                     verdict:String="""{"enough":true,"support":[1,2]}""",
                     check:(JSONObject)->Unit={}):Decision{
    proof.observe(app,before)
    val planner=AgentPlanner(exchange={request->
      val turns=request.getJSONArray("messages")
      val state=JSONObject(turns.getJSONObject(1).getString("content"))
      val answer=if(state.has("samples")){
        reviews++
        assertEquals(setOf("goal","objective","answer","samples"),state.keys().asSequence().toSet())
        assertEquals(goal,state.getString("goal"))
        assertEquals(2,state.getJSONArray("samples").length())
        verdict
      }else{
        assertTrue(turns.getJSONObject(0).getString("content").contains("coverage=survey"))
        check(state)
        reply
      }
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",answer))))
    })
    val d=planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,before,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),references=proof.references(app,before,emptyList()),
      foreground=foreground,trail=trail)
    proof.acceptDecision(app,before,current,d)
    return d
  }

  @Test fun broadReadIsBoundToTheOriginalRequestAndCannotChangeTools(){
    val raw="""{"tool":"phone","target":"x","value":"inspect","objective":"查阅 Ardia 的用户评价"}"""
    val plan=GoalPlan.decode(raw)
    val task=PublicScope.resolve(plan,goal,{it=="x"}){payload->
      assertEquals(goal,JSONObject(payload).getString("goal"))
      """{"coverage":["survey"]}"""
    }
    assertEquals(plan.steps.single().copy(coverage="survey"),task.steps.single())
    assertEquals(task,GoalPlan.decode(task.encode()))
    assertSame(task,PublicScope.resolve(task,goal,{true}){error("already assessed")})
    assertSame(plan,PublicScope.resolve(plan,goal,{false}){error("unavailable")})
    assertSame(plan,PublicScope.resolve(plan,"我的验证码 928763",{true}){error("private")})
    assertSame(plan,PublicScope.resolve(plan,goal,{true}){"""{"coverage":["survey"],"target":"other"}"""})
    assertTrue(runCatching{GoalPlan.decode("""{"tool":"open","target":"x","coverage":"survey"}""")}.isFailure)
    assertTrue(runCatching{GoalPlan.decode("""{"tool":"phone","value":"inspect","target":"x","objective":"资料","lookup":{"kind":"item","name":"item"},"coverage":"survey"}""")}.isFailure)
  }

  @Test fun onePromotionAndAnUnrelatedPostAreNotAConclusion(){
    val limited=page(ad,other)
    val result=decide(limited,done(1),foreground=true){state->
      assertEquals(ad.last(),state.getJSONArray("evidence").getJSONObject(0).getString("text"))
      assertEquals(1,state.getJSONArray("evidence").length())
      val progress=state.getJSONObject("searchProgress")
      assertTrue(progress.getJSONArray("stillNeeded").toString().contains("independent_sources"))
      assertTrue(progress.getJSONArray("termHints").toString().contains("Ardia"))
      assertTrue(progress.has("typeQuery"))
    }
    assertTrue(trail.inconclusive(proof.review(result.value)))
    assertEquals(0,reviews)
    val next=decide(limited,"""{"type":"type","id":1,"value":"Ardia","checks":[{"step":1,"ref":1}]}""",foreground=true){state->
      assertEquals("independent_sources",state.getJSONArray("requirements").getJSONObject(0).getString("evidenceGap"))
    }
    assertTrue(next.checks.isEmpty())
    assertTrue(proof.surveyPending)
    assertFalse(proof.surveyReport(false)!!.contains("没有评价"))
    assertNull(proof.directResult())
  }

  @Test fun retainOnlyVerifiedBodiesAcrossDifferentSearchesAndMoreThanFourPages(){
    val original=page(first)
    decide(original,"""{"type":"type","id":1,"value":"Ardia browser reviews"}""")
    repeat(6){proof.record(app,page(listOf("Explore #"+it)))}
    decide(page(second),done(1,2)){state->
      val refs=state.getJSONArray("evidence")
      assertEquals(2,refs.length())
      assertEquals(first.last(),refs.getJSONObject(1).getString("text"))
      assertTrue(refs.getJSONObject(1).getBoolean("retained"))
      assertFalse(refs.getJSONObject(0).has("retained"))
    }
    assertEquals(1,reviews)
    assertTrue(proof.review().missing.isEmpty())
    assertEquals(1,proof.count)
    assertNull(proof.surveyReport(true))
  }

  private val thread=listOf(first)+(1..10).map{i->
    listOf(if(i%2==0)"@ALPHA" else "@alpha","Ardia 浏览器的侧边栏在我的第 $i 次测试中很方便。")
  }

  @Test fun aLongThreadCannotCrowdOutOtherAuthorsOrReorderTheKeptQuotes(){
    val posts=thread+listOf(second)
    val source=page(*posts.toTypedArray())
    proof.observe(app,source)
    proof.record(app,source)
    val refs=proof.references(app,source,emptyList())
    assertEquals((thread.take(9)+listOf(second)).map{it.last()},refs.map{it.quote})
    val saved=proof.references(app,page(),emptyList())
    assertEquals(setOf("@alpha","@bravo"),saved.map{it.author.lowercase()}.toSet())
    assertTrue(saved.all{it.retained})
    decide(source,done(1,10))
    assertEquals(1,reviews)
    assertTrue(proof.review().missing.isEmpty())
  }

  @Test fun theCombinedBudgetKeepsOtherAuthorsInTheOriginalRetentionOrder(){
    val prior=(1..7).map{i->listOf("@reader$i","I lost my pinned tabs in Ardia browser on day $i.")}
    val earlier=page(*prior.toTypedArray())
    proof.observe(app,earlier)
    proof.record(app,earlier)
    val refs=proof.references(app,page(*thread.toTypedArray()),emptyList())
    assertEquals(16,refs.size)
    assertEquals(thread.take(9).map{it.last()},refs.filterNot{it.retained}.map{it.quote})
    assertEquals(prior.reversed().map{it.last()},refs.filter{it.retained}.map{it.quote})
  }

  @Test fun aStaleReferenceIsNotAMissingAuthorWhenBothSourcesAreVisibleAgain(){
    val both=page(first,second)
    decide(both,done(1,2),page(first,listOf("@else",second.last())))
    assertTrue(proof.surveyPending)
    decide(both,done(1,2)){state->
      assertEquals("stale",state.getJSONArray("requirements").getJSONObject(0).getString("evidenceGap"))
      assertEquals(2,state.getJSONArray("evidence").length())
      assertFalse(state.getJSONObject("searchProgress").has("stillNeeded"))
    }
    assertEquals(2,reviews)
    assertTrue(proof.review().missing.isEmpty())
  }

  @Test fun aRetainedSourceCanFillThePreviousGapWithoutAnotherSearch(){
    decide(page(first),done(1))
    assertTrue(proof.surveyPending)
    decide(page(second),done(1,2),foreground=true){state->
      assertTrue(state.getJSONArray("evidence").getJSONObject(1).getBoolean("retained"))
      assertFalse(state.getJSONObject("searchProgress").has("stillNeeded"))
    }
    assertEquals(1,reviews)
    assertTrue(proof.review().missing.isEmpty())
  }

  @Test fun authorBodyAndAllRefsMustBeIndependentlyValid(){
    val both=page(first,second)
    val changed=page(first,listOf("@else",second.last()))
    decide(both,done(1,2),changed)
    assertTrue(proof.surveyPending)
    assertEquals("stale",proof.requirements(listOf(app)).getJSONObject(0).getString("evidenceGap"))
    decide(both,done(1,2,31))
    decide(both,done(1,1))
    decide(both,done(1,2).replace("\"ref\":2","\"quote\":\"raw evidence\""))
    assertEquals(1,reviews)
    assertTrue(proof.surveyPending)
    val a=TaskEvidence.Claim(1,first.last(),author="@alpha")
    assertFalse(PostSurvey.independent(listOf(a,a.copy(quote=second.last(),author="@ALPHA"))))
    assertFalse(PostSurvey.independent(listOf(a,a.copy(quote=first.last()+"!!",author="@b"))))
    assertFalse(PostSurvey.independent(listOf(a,a.copy(quote=second.last(),author=""))))
    proof.accept(app,both,both,listOf(a))
    assertFalse(proof.acceptExcerpt(app,both,both,Decision("done",value=first.last(),reason=LocalPageRead.EXCERPT,checks=listOf(a))))
    assertTrue(proof.surveyPending)
  }

  @Test fun onlyTheApprovedAnswerWithEverySelectedVoiceCanPass(){
    val source=page(ad,second)
    for(bad in listOf("""{"enough":true,"support":[1]}""","""{"enough":true,"support":[1,1]}""",
       """{"enough":true,"support":[1,2],"action":"open"}""","not JSON","""{"enough":false,"gap":"promotion"}""")){
      decide(source,done(1,2),verdict=bad)
      assertTrue(proof.surveyPending)
    }
    decide(source,done(1,2))
    assertEquals(5,reviews)
    assertTrue(proof.surveyPending)
    decide(page(first,second),done(1,2),foreground=true)
    assertFalse(proof.surveyPending)
  }

  @Test fun changingCountersDoNotInvalidateTheSourcesButChangingOneSourceDoes(){
    val parent=Control(2,"11 likes","Button","likes",false,"0 80 100 130","tap")
    val before=page(first,second).copy(nodes=listOf(parent))
    val now=before.copy(nodes=listOf(parent.copy(id=4,label="12 likes")))
    proof.observe(app,before)
    val checks=proof.references(app,before,emptyList())
    val d=Decision("done",value="反馈",checks=checks)
    assertTrue(proof.stablePostResult(app,before,now,d))
    assertFalse(proof.stablePostResult(app,before,now.copy(rows=listOf(first)),d))
    assertFalse(proof.stablePostResult(app,before,now.copy(window=19),d))
  }

  @Test fun excludeAdsEvenWhenTheMarkerIsOnlyOnTheContainerAndForgetOnScopeChanges(){
    val promoted=field.copy(kind="tap",inCollection=true,role="View",key="tweet",
      label=ad.joinToString(" · ")+" · 推广")
    val source=page(ad,first).copy(nodes=listOf(promoted))
    proof.observe(app,source)
    assertEquals(first.last(),proof.references(app,source,emptyList()).single().quote)
    proof.record(app,source,source)
    assertTrue(proof.references(app,page(),emptyList()).single().retained)
    for(hidden in listOf(page().copy(blocked=true),page().copy(hasDraft=true),page().copy(app="another"),
        page().copy(selectedTabs=setOf("Direct messages")))){
      assertTrue(proof.references(app,hidden,emptyList()).isEmpty())
    }
    proof.forgetPages()
    assertTrue(proof.references(app,page(),emptyList()).isEmpty())
    proof.record(app,source,source)
    assertTrue(proof.guide(app,"只看最近的体验"))
    assertTrue(proof.references(app,page(),emptyList()).isEmpty())
    proof.clear()
    assertFalse(proof.surveyPending)
  }

  @Test fun specificAnnouncementStillNeedsOnlyOneMatchingSource(){
    val single="查 X 上 Ardia 浏览器的公告"
    val source=page(first)
    proof.start(listOf(TaskEvidence.Item(app,single,coverage="single")))
    proof.observe(app,source)
    val ref=proof.references(app,source,emptyList()).single()
    proof.acceptDecision(app,source,source,Decision("done",value=first.last(),checks=listOf(ref)))
    assertTrue(proof.review(first.last()).missing.isEmpty())
    assertEquals(0,reviews)
  }

  @Test fun theModelMayResolveACategoryFromTheTaskAndARealUserExperience(){
    val compact=page(listOf("@reader","I use Ardia every day but I still lose my saved tabs."),first)
    decide(compact,done(1,2))
    assertEquals(1,reviews)
    assertTrue(proof.review().missing.isEmpty())
  }

  @Test fun repeatedPrematureAnswersStopAtTheSharedBudgetWithoutBecomingSuccessful(){
    val source=page(first)
    repeat(AgentContext.MAX_REPLANS){
      val answer=decide(source,done(1))
      assertTrue(trail.inconclusive(proof.review(answer.value)))
    }
    val last=decide(source,done(1))
    assertFalse(trail.inconclusive(proof.review(last.value)))
    assertEquals(0,reviews)
    assertTrue(proof.surveyPending)
    assertEquals(0,proof.count)
  }
}
