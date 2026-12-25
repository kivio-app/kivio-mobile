package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Only the model replies and accessibility observations are scripted. */
class DialogueControlTest {
  private val app=TargetApp("fixture.library","Library")
  private val other=TargetApp("fixture.archive","Archive")
  private val original="在 Library 看看夜间模式开了吗？"
  private val correction="改看同步提醒"
  private val night=SwitchReading("夜间模式",true,ScreenLine("",260,20,320,70),"night-key")
  private val sync=SwitchReading("同步提醒",false,ScreenLine("",260,110,320,160),"sync-key")
  private fun screen(vararg rows:SwitchReading)=ObservedPage(app.packageId,8,emptyList(),rows.map{it.label},
    positions=rows.map{ScreenLine(it.label,10,it.bounds.top,200,it.bounds.bottom)},
    viewport=listOf(0,0,450,700),switches=rows.toList())
  private val page=screen(night,sync)
  private fun initial()=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,original)))
    observe(app,page)
  }
  private fun decide(proof:TaskEvidence,request:String,front:Boolean=false,reply:(JSONObject)->String):Decision{
    val planner=AgentPlanner{body->
      val messages=body.getJSONArray("messages")
      val input=JSONObject(messages.getJSONObject(1).getString("content"))
      assertEquals(request,input.getString("goal"))
      assertEquals(1,input.getJSONArray("apps").length())
      assertEquals(0,input.getJSONArray("previousPages").length())
      assertFalse(input.getBoolean("allowImage"))
      assertEquals(0,input.getJSONArray("controls").length())
      assertFalse(input.toString().contains("-key"))
      val result=JSONObject().put("content",reply(input))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",result)))
    }
    return planner.decide(JSONObject().put("model","fixture"),request,listOf(app),app,page,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),references=proof.plannerReferences(app,page,emptyList(),page),
      foreground=front)
  }
  private fun wrongAnswer(input:JSONObject):String{
    val ref=input.getJSONArray("evidence").getJSONObject(0)
    val rows=ref.getJSONArray("switches")
    assertEquals(1,rows.length())
    assertEquals(sync.label,rows.getJSONObject(0).getString("label"))
    assertFalse(rows.getJSONObject(0).getBoolean("checked"))
    assertFalse(ref.optBoolean("needsText"))
    val id=ref.getInt("ref")
    return """{"type":"done","checks":[{"step":1,"ref":$id}],"value":"夜间模式、同步提醒都开着"}"""
  }

  @Test fun validatedSteeringBeforeDispatchWorksForBothDisplayRoutes(){
    val extra="继续"
    val request=guidedPrompt(guidedPrompt(original,correction),extra)
    val row=JSONObject().put("prompt",request).put("originalPrompt",original)
      .put("guidance",JSONArray().put(correction).put(extra))
    val update=checkNotNull(LocalConversation.Update.from(row))
    assertNull(LocalConversation.Update.from(JSONObject().put("prompt",request)))
    assertEquals(listOf(original,correction,extra),update.parts)
    for(front in listOf(true,false)){
      val surface=if(front)"visible" else "background"
      val plan=GoalPlan.decide("owner","owner",{false}){_,_->
        """{"tool":"phone","target":"Library","surface":"$surface","value":"inspect","objective":"查阅开关状态"}"""
      }
      val target=if(front)OnScreenGoal.resolve(plan,listOf(app),request,true)!!.single().app
        else TaskRouter.resolve(plan.device,listOf(app),request).single().app
      val proof=TaskEvidence()
      proof.start(listOf(TaskEvidence.Item(target,plan.device.single().objective,request=request)),update)
      proof.observe(target,page)
      val d=decide(proof,request,front,::wrongAnswer)
      assertEquals(0,proof.count)
      proof.acceptDecision(target,page,page,d)
      assertEquals("同步提醒 · 已关闭",proof.verifiedAnswer(d.value,false))
    }
  }

  @Test fun aLiveCorrectionInvalidatesTheOldReceiptAndRequiresAFreshRead(){
    for(words in listOf(correction,"改为只看同步提醒是否开启","Only check 同步提醒","Instead, check 同步提醒")){
      val proof=initial()
      val before=proof.references(app,page,emptyList())
      assertEquals(listOf(night),before.single().switches)
      assertTrue(proof.guide(app,words))
      proof.observe(app,page)
      proof.acceptDecision(app,page,page,Decision("done",value="旧结果",checks=before))
      assertEquals(0,proof.count)
      val d=decide(proof,guidedPrompt(original,words)){input->
        assertTrue(input.getJSONArray("requirements").getJSONObject(0).getString("goal").endsWith(words))
        wrongAnswer(input)
      }
      proof.acceptDecision(app,page,screen(night,sync.copy(on=true)),d)
      assertEquals(0,proof.count)
      val now=screen(sync.copy(on=true))
      proof.observe(app,now)
      val fresh=proof.references(app,now,emptyList()).single()
      assertFalse(fresh.needsText)
      proof.acceptDecision(app,now,now,d.copy(checks=listOf(fresh)))
      assertEquals("同步提醒 · 已开启",proof.directResult())
    }
  }

  @Test fun navigationAndAdditionsKeepTheQuestionButADifferentPropertyDropsTheSwitch(){
    val proof=initial()
    for(words in listOf("往下滑","继续","也看看同步提醒","再试一次")){
      assertTrue(proof.guide(app,words))
      proof.observe(app,page)
      val ref=proof.references(app,page,emptyList()).single()
      assertFalse(ref.needsText)
      assertEquals(if(words=="往下滑" || words=="继续")listOf(night) else listOf(night,sync),ref.switches)
    }
    assertTrue(proof.guide(app,"改看夜间模式的定时范围"))
    val schedule=page.copy(text=page.text+"定时 22:00–06:00")
    proof.observe(app,schedule)
    assertEquals(listOf("定时 22:00–06:00"),proof.references(app,schedule,emptyList()).map{it.quote})
  }

  @Test fun anAdditionCannotCloseTheReadWithOnlyTheNewlyVisibleRow(){
    val proof=initial()
    assertTrue(proof.guide(app,"也看看同步提醒"))
    val partial=screen(sync)
    proof.observe(app,partial)
    assertTrue(proof.references(app,partial,emptyList()).isEmpty())
    proof.observe(app,page)
    val ref=proof.references(app,page,emptyList()).single()
    assertEquals(listOf(night,sync),ref.switches)
  }

  @Test fun narrowingRemovesAnAppFromPlanningAutomaticRecoveryAndCompletion(){
    val proof=TaskEvidence()
    val apps=listOf(app,other)
    proof.start(listOf(TaskEvidence.Item(app,original),TaskEvidence.Item(other,"读取存档")))
    proof.observe(app,page)
    assertEquals(other,proof.recoveryApp(app,proof.review(),emptyList()))
    val edit="只看 Library，不要再打开 Archive"
    val change=ReadScope.revise(apps,app,edit)
    val scope=change.apps
    assertEquals(listOf(app),scope)
    assertTrue(proof.restrict(scope))
    assertTrue(proof.guide(app,edit,change.subject))
    proof.observe(app,page)
    assertNull(proof.recoveryApp(app,proof.review(),emptyList()))
    val request=guidedPrompt(original,edit)
    assertThrows(PageProgress.Rejected::class.java){
      decide(proof,request){"""{"type":"open","id":2}"""}
    }
    val d=decide(proof,request){input->
      assertEquals(1,input.getJSONArray("requirements").length())
      assertEquals(1,input.getJSONArray("evidence").length())
      """{"type":"done","value":"wrong","checks":[{"step":1,"ref":1}]}"""
    }
    proof.acceptDecision(app,page,page,d)
    assertTrue(proof.review().missing.isEmpty())
    assertEquals("夜间模式 · 已开启",proof.directResult())
    assertFalse(proof.guide(other,"继续"))
  }

  @Test fun removingEarlierStepsPreservesCompletedReadsAndNeverRestartsActions(){
    val proof=TaskEvidence()
    val third=TargetApp("fixture.third","Third")
    proof.start(listOf(TaskEvidence.Item(other,"先看看"),TaskEvidence.Item(app,original),TaskEvidence.Item(third,"再看看")))
    proof.observe(app,page)
    proof.acceptDecision(app,page,page,Decision("done",value="OK",checks=proof.references(app,page,emptyList())))
    assertEquals(1,proof.count)
    assertTrue(proof.restrict(listOf(app,third)))
    assertEquals(listOf(2),proof.review().missing)
    assertTrue(proof.requirements(listOf(app,third)).getJSONObject(0).getBoolean("checked"))
    assertTrue(proof.restrict(listOf(app)))
    assertEquals("夜间模式 · 已开启",proof.directResult())
    proof.start(listOf(TaskEvidence.Item(other,"打开应用",opening=true),TaskEvidence.Item(app,original)))
    assertFalse(proof.restrict(listOf(app)))
    assertEquals(2,proof.size)
  }

  @Test fun aLongCorrectionKeepsTheInitialGoalAndTheLastEditInTheLocalModelInput(){
    val proof=initial()
    assertTrue(proof.guide(app,"还有一项要求".repeat(80)))
    assertTrue(proof.guide(app,correction))
    proof.observe(app,page)
    val goal=proof.requirements(listOf(app)).getJSONObject(0).getString("goal")
    assertTrue(goal.length<=320 && goal.startsWith(original) && goal.endsWith(correction))
    assertEquals(goal,proof.checklist().getJSONObject(0).getString("goal"))
    val d=LocalPageRead.decide(goal,app,page,1,proof.references(app,page,emptyList()),emptyList(),false){
      assertTrue(it.input.contains(correction))
      assertTrue(it.input.contains("同步提醒 已关闭"))
      assertFalse(it.input.contains("夜间模式 已开启"))
      "是"
    }
    proof.acceptDecision(app,page,page,d)
    assertEquals("同步提醒 · 已关闭",proof.directResult())
  }

  @Test fun aStopMustBeTheWholeUtteranceAndExpiredEvidenceCannotCompleteTheTurn(){
    for(words in listOf("算了吧","别查了","取消","停下！","Stop.","Never mind"))assertTrue(cancelsTask(words))
    for(words in listOf("别停止","查看取消记录","Stop after the next step","继续"))assertFalse(cancelsTask(words))
    val proof=initial()
    val d=Decision("done",value="旧回答",checks=proof.references(app,page,emptyList()))
    proof.forgetPages()
    proof.acceptDecision(app,page,page,d)
    assertNull(proof.directResult())
    proof.clear()
    assertFalse(proof.guide(app,correction))
  }
}
