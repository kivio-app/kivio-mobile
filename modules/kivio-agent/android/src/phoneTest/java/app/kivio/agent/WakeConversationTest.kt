package app.kivio.agent

import app.kivio.agent.WakeConversation.Route.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WakeConversationTest {
  private val conversation=WakeConversation()
  private val app=WakeConversation.Target("main","","local")
  private val voice=app.copy(chat="power")
  private val other=app.copy(bot="helper")

  @Test fun liveVoiceMayRequestFocusOnlyForOneNamedLauncher(){
    val step=GoalStep("open","阅读器")
    val request="帮我打开阅读器"
    val plan=GoalPlan(listOf(step))
    val action=DeviceRoute.direct(request,plan,listOf(TargetApp("org.example.reader","阅读器")),
      SetupStep.GET_SERVICE)!!.getJSONObject("action")
    val bound=checkNotNull(WakeAppLaunch.bind(plan,request,action))
    assertNotNull(WakeAppLaunch.bind(GoalPlan(listOf(step.copy(surface="auto"))),request,action))
    assertTrue(bound.matches(action))
    assertEquals("org.example.reader",bound.packageId)
    assertEquals("已请求系统打开 阅读器",bound.receipt(false))
    assertFalse(bound.matches(JSONObject(action.toString())))
    assertNull(WakeAppLaunch.bind(plan,"打开另一个应用",action))
    for(ineligible in listOf(
      plan.copy(steps=listOf(step.copy(surface="background"))),
      plan.copy(steps=listOf(step.copy(tool="phone",value="inspect"))),
      plan.copy(steps=listOf(step.copy(value="subpage"))),
      plan.copy(steps=listOf(GoalStep("search"),step)),
      plan.copy(continues=true),plan.copy(tail=step)
    ))assertNull(WakeAppLaunch.bind(ineligible,request,action))
    for(change in listOf("manual" to true,"kind" to "app","value" to "clock:timers","sent" to true)){
      assertNull(WakeAppLaunch.bind(plan,request,JSONObject(action.toString()).put(change.first,change.second)))
    }
    action.put("sent",true)
    assertFalse(bound.matches(action))
  }

  @Test fun firstWakeIsLazyAndNeverInheritsMainOrTheBotsMostRecentChat(){
    for(bot in listOf("","helper")){
      val panel=conversation.show(bot,app,false)
      assertFalse(panel.resumed)
      assertEquals(bot,panel.bot)
      assertFalse(conversation.owns(app))
      assertEquals(NEW,conversation.route(panel,app,bot,false))
      conversation.release(panel)
      assertFalse(conversation.owns(app))
    }
  }

  @Test fun followUpsStayTogetherUntilExplicitClose(){
    val panel=conversation.show("",app,false)
    conversation.bound(panel,voice)
    assertEquals(CONTINUE,conversation.route(panel,voice,"",false))
    conversation.release(panel)
    // Android sends onHide and onDestroy after an explicit dismiss.
    conversation.release(panel)
    val next=conversation.show("",voice,false)
    assertFalse(next.resumed)
    assertEquals(NEW,conversation.route(next,voice,"",false))
  }

  @Test fun systemHideAndAnotherLongPressAlwaysStartCleanAfterTheWorkEnded(){
    val panel=conversation.show("",app,false)
    conversation.bound(panel,voice)
    conversation.release(panel)
    val next=conversation.show("",voice,false)
    assertFalse(next.resumed)
    assertEquals(NEW,conversation.route(next,voice,"",false))
    val replacement=conversation.show("",voice,false)
    conversation.release(next)
    assertEquals(CHANGED,conversation.route(next,voice,"",false))
    assertEquals(NEW,conversation.route(replacement,voice,"",false))
    assertFalse(conversation.owns(voice))
  }

  @Test fun activeWorkOrReviewWinsOverDefaultBotAndClosingDoesNotCancelIt(){
    val panel=conversation.show("",other,true)
    assertEquals("helper",panel.bot)
    assertEquals(CONTINUE,conversation.route(panel,other,"helper",true))
    assertEquals(CHANGED,conversation.route(panel,other,"",true))
    conversation.release(panel)
    val review=conversation.show("",other,true)
    assertTrue(review.resumed)
    conversation.release(review)
    assertEquals(NEW,conversation.route(conversation.show("",other,false),other,"",false))
  }

  @Test fun finishingWhileHiddenCannotReopenAnOldFailureCardOrConsumeItsAction(){
    val panel=conversation.show("",app,false)
    conversation.bound(panel,voice)
    conversation.release(panel)
    val next=conversation.show("",voice,false)
    assertFalse(next.resumed)
    assertEquals(NEW,conversation.route(next,voice,"",false))
    val fresh=voice.copy(chat="another-wake")
    conversation.bound(next,fresh)
    assertEquals(CONTINUE,conversation.route(next,fresh,"",false))
    assertFalse(conversation.owns(voice))
    assertTrue(conversation.owns(fresh))
    assertEquals(CHANGED,conversation.route(panel,voice,"",false))
  }

  @Test fun staleRecordingCannotFollowAChangedChatProfileOrNewlyArrivedReview(){
    val panel=conversation.show("",app,false)
    assertEquals(CHANGED,conversation.route(panel,app,"",true))
    conversation.bound(panel,voice)
    for(target in listOf(app,voice.copy(profile="new"),voice.copy(bot="another"))){
      assertEquals(CHANGED,conversation.route(panel,target,"",false))
    }
    assertEquals(NEW,conversation.route(panel,voice,"another",false))
    assertFalse(conversation.show("another",voice,false).resumed)
    assertFalse(WakeConversation().show("",voice,false).resumed)
  }
}
