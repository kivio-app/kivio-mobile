package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WakeGoalTest {
  private val owner=WakeGoal.Owner("chat","main","project","selector")
  private val question="查一下 Mira 的最新版本和更新内容"
  private val plan=GoalPlan.decode("""{"tool":"screen_text"}""")
  private val search="""{"tool":"search","target":"网页","value":"Mira Pocket"}"""
  private fun failed()=checkNotNull(WakeGoal.failed(owner,question,plan))
  private fun row(prompt:String=question,id:String="first")=JSONObject()
    .put("recordId",id).put("prompt",prompt).put("completed",false).put("receipt",true)
    .put("privateResult",true).put("contextRestricted",true).put("device",true)
    .put("calls",JSONArray()).put("text","screen-derived private clarification")
    .put("activity",JSONArray().put(JSONObject().put("kind","screen_read").put("queries","private terms")))
  private fun input(prompt:String)=JSONObject().put("provider",JSONObject().put("id","main"))
    .put("prompt",prompt).put("snapshot","private SDK context").put("imported",JSONArray().put(row()))
    .put("context",JSONObject().put("status",""))

  @Test fun onlyOriginalWordsAndLocalStateReachTheOwnerAndTheActualAnswerRequest(){
    val initial=failed()
    val first=input(question)
    assertEquals("ask",initial.review(first){request->
      assertEquals("main",request.getJSONObject("provider").getString("id"))
      assertEquals(WakeReplan.RULE,request.getString("system"))
      assertEquals(3,request.length())
      val data=JSONObject(request.getString("input"))
      assertEquals(RecentDialogue.SCREEN_INCOMPLETE,data.getString("status"))
      assertEquals(question,data.getString("goal"))
      assertFalse(request.toString().contains("private"))
      """{"tool":"ask","value":"在哪个平台？"}"""
    }?.tool)
    assertFalse(first.has("snapshot") || first.has("imported"))
    val turn=row()
    assertNull(RecentDialogue.capture(JSONArray().put(turn),"main"))
    val saved=checkNotNull(initial.saved(turn,owner,10))
    val supplement="是掌机版"
    val second=checkNotNull(saved.next(turn,owner,11,supplement))
    val correction=row(supplement,"second")
    val next="英文名是 Mira Pocket"
    val third=checkNotNull(second.saved(correction,owner,12)?.next(correction,owner,13,next))
    val sdk=input(next)
    val step=checkNotNull(third.review(sdk){request->
      assertFalse(request.has("selector"))
      assertEquals("main",request.getJSONObject("provider").getString("id"))
      val packet=JSONObject(request.getString("input"))
      assertEquals(next,packet.getString("goal"))
      val prior=packet.getJSONArray("recentDialogue")
      assertEquals(2,prior.length())
      assertEquals(question,prior.getJSONObject(0).getString("prompt"))
      assertEquals(supplement,prior.getJSONObject(1).getString("prompt"))
      assertFalse(request.toString().contains("private"))
      search
    })
    assertEquals("$question $supplement $next",step.objective)
    val page=PublicPage("网页",step.value,listOf(PublicHit("Mira","https://mira.dev/news",
      body="Mira Pocket 2.4 improves audio.")),selectedByModel=true)
    var sent=0
    val result=HostedSearchReply(page,false,step.objective).resolvePublic(sdk,{true}){request->
      sent++
      assertTrue(request.getBoolean("public_evidence") && request.getBoolean("text_only"))
      assertFalse(request.has("snapshot") || request.toString().contains("private"))
      val prior=request.getJSONArray("imported")
      assertEquals(question,prior.getJSONObject(0).getString("prompt"))
      assertEquals(RecentDialogue.SCREEN_INCOMPLETE,prior.getJSONObject(1).getString("text"))
      assertTrue(request.getJSONObject("context").getString("document").contains("2.4"))
      JSONObject().put("text","2.4 improved audio.").put("snapshot","ephemeral")
        .put("publicEvidenceRead",true).put("calls",JSONArray())
    }
    assertEquals(1,sent)
    assertTrue(result.optBoolean("completed",true))
    val gap=HostedSearchReply(page.copy(needsSource=true),false).resolvePublic(sdk,{true}){error("No evidence")}
    assertFalse(gap.getBoolean("completed"))
    assertFalse(gap.toString().contains("2.4"))
  }

  @Test fun cancelOrNewTopicLeaveNoUsableImportedHistory(){
    val source=checkNotNull(failed().saved(row(),owner,5))
    for((latest,tool) in listOf("算了吧" to "cancel","换个话题，什么是光年" to "new")){
      val next=checkNotNull(source.next(row(),owner,10,latest))
      val sdk=input(latest)
      assertEquals(tool,next.review(sdk){assertEquals("new",tool);"""{"tool":"new"}"""}?.tool)
      assertFalse(sdk.has("snapshot") || sdk.has("imported") || sdk.toString().contains(question))
    }
  }

  @Test fun profileChatScopeRecordAndExpiryAreAllRequired(){
    val turn=row()
    val saved=checkNotNull(failed().saved(turn,owner,15))
    for(changed in listOf(owner.copy(profile="other-model"),owner.copy(profile="other-account"),
        owner.copy(scope="new-project"),owner.copy(chat="new-chat"),owner.copy(selector="other-selector"))){
      assertNull(saved.next(turn,changed,16,"掌机版"))
      assertNull(failed().saved(turn,changed,16))
    }
    assertNull(saved.next(row(id="replacement"),owner,16,"掌机版"))
    assertNull(saved.next(turn,owner,14,"掌机版"))
    assertNull(saved.next(turn,owner,15+SetupTicket.TTL,"掌机版"))
    val wrong=input(question).put("provider",JSONObject().put("id","selector"))
    assertNull(failed().review(wrong){error("selector must never see a recovery")})
    assertFalse(wrong.has("snapshot") || wrong.has("imported"))
    assertNull(WakeGoal.failed(owner.copy(selector=OFFLINE),question,plan))
    assertNull(WakeGoal.failed(owner.copy(profile=OFFLINE),question,plan))
  }

  @Test fun neverResurrectPrivateInputsOrMixedPlans(){
    val source=checkNotNull(failed().saved(row(),owner,1))
    for(unsafe in listOf("转发给朋友","允许操作屏幕","同意","请发送给小明","点击按钮","不要记住这次查询",
        "验证码是 123456","私信内容","https://intranet.test","Send to Alex","Open a mailbox","token: abcd")){
      assertNull(unsafe,WakeGoal.failed(owner,unsafe,plan))
      assertNull(unsafe,source.next(row(),owner,2,unsafe))
    }
    for(invalid in listOf(plan.copy(tail=GoalStep("timer",value="1")),plan.copy(continues=true),
        plan.copy(steps=plan.steps+GoalStep("open","app")),plan.copy(remember=JSONArray()),
        GoalPlan(listOf(GoalStep("screen_image",objective="private tool arguments"))))){
      assertNull(WakeGoal.failed(owner,question,invalid))
    }
    for(field in listOf("attachment","art","file","document","batch","task","error","action","originalPrompt",
        "chatOnly","priorProvider","guidance","recalled","imported","snapshot","draft")){
      assertNull(field,failed().saved(row().put(field,"private"),owner,0))
    }
    assertNull(failed().saved(row().put("completed",true),owner,0))
    assertNull(failed().saved(row().put("calls",JSONArray().put("do_action")),owner,0))
  }

  @Test fun anExpiredScreenGrantNeverBecomesPermissionToReadAgain(){
    val gate=WakeScreenConsent("voice")
    val offer=WakeScreenConsent.Offer("main","local",60)
    assertTrue(gate.ask(offer,0))
    assertFalse(gate.approve("voice",offer,"main",60){fail()})
    gate.close()
    assertFalse(gate.once)
    val image=GoalPlan.decode("""{"tool":"screen_image"}""")
    val initial=checkNotNull(WakeGoal.failed(owner,question,image))
    val later=checkNotNull(initial.saved(row(),owner,10)?.next(row(),owner,70,"掌机版"))
    assertNull(later.review(input("掌机版")){request->
      assertFalse(request.has("image") || request.has("ticket") || request.getString("input").contains("screen_image"))
      """{"tool":"screen_text"}"""
    })
    val declined=WakeScreenConsent("voice")
    assertTrue(declined.ask(offer,2))
    declined.dismiss("voice")
    assertTrue(declined.dismissed)
    assertFalse(declined.approve("voice",offer,"main",3,null))
    assertFalse(WakeVision.Failure("network",0,true).recoverable)
    assertFalse(WakeVision.Failure("network",401).recoverable)
    assertFalse(WakeVision.Failure("cancelled",0).recoverable)
    assertTrue(WakeVision.Failure("network",0).recoverable)
  }
}
