package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneIdentityTest {
  @Test fun onlyKivioCanResumeOrExecuteWithTheSelectedModel(){
    assertEquals("",PhoneIdentity.KIVIO)
    assertTrue(PhoneIdentity.enabled(""))
    assertTrue(PhoneIdentity.canRun("","main","main"))
    assertFalse(PhoneIdentity.canRun("","previous","main"))
    for(id in listOf("alice","Kivio"," ","laptop/writer")){
      assertFalse(PhoneIdentity.enabled(id))
      assertFalse(PhoneIdentity.canRun(id,"main","main"))
    }
  }

  @Test fun oldBridgeCanNavigateToKivioButCannotImportOrMutateLocalRoles(){
    for(op in listOf("new","open")){
      PhoneIdentity.requireNavigation(op,JSONObject())
      PhoneIdentity.requireNavigation(op,JSONObject().put("id",""))
      for(data in listOf(JSONObject().put("id","writer"),JSONObject().put("id",JSONObject.NULL),
        JSONObject().put("id","").put("role","old"),JSONObject().put("origin",JSONObject()))){
        assertThrows(IllegalArgumentException::class.java){PhoneIdentity.requireNavigation(op,data)}
      }
    }
    for(op in listOf("save","delete","pause","follow","create","sync")){
      assertThrows(IllegalArgumentException::class.java){
        PhoneIdentity.requireNavigation(op,JSONObject().put("id",""))
      }
    }
  }

  @Test fun oldPreferencesStayStoredWithoutProvidingAnActiveRole(){
    val saved=mutableMapOf("local-agents" to "{old store}", "wakeBot" to "writer","depth" to "old",
      "instructions" to "short replies","memory" to "manual","imageProfile" to "image",
      "decisionProfile" to "planner","wakeVoice" to "1")
    val visible=PhoneIdentity.preferences(saved)
    assertFalse(visible.has("local-agents"))
    assertFalse(visible.has("wakeBot"))
    assertFalse(visible.has("depth"))
    for(key in listOf("instructions","memory","imageProfile","decisionProfile","wakeVoice"))
      assertEquals(saved[key],visible.getString(key))
    assertEquals("writer",saved["wakeBot"])
    assertEquals("{old store}",saved["local-agents"])
  }

  @Test fun readingOldRepliesDoesNotConsumeTheirDataOrExposeAnExecutableAction(){
    val turns=JSONArray().put(JSONObject().put("text","earlier answer").put("prompt","earlier question"))
      .put(JSONObject().put("text","historical result").put("retryTask",true)
        .put("action",JSONObject().put("kind","open"))
        .put("art",JSONObject().put("ticket","old").put("status","review").put("prompt","drawing")))
    val before=turns.toString()
    val display=PhoneIdentity.history(turns)
    assertEquals(2,display.length())
    assertEquals("earlier answer",display.getJSONObject(0).getString("text"))
    val last=display.getJSONObject(1)
    assertEquals("historical result",last.getString("text"))
    assertFalse(last.has("retryTask"))
    assertFalse(last.has("action"))
    assertFalse(last.getJSONObject("art").has("ticket"))
    assertEquals("drawing",last.getJSONObject("art").getString("prompt"))
    assertEquals(before,turns.toString())
  }

  @Test fun legacyChatDoesNotReceiveAWakeTurn(){
    val wake=WakeConversation()
    val previous=WakeConversation.Target("old-chat","writer","main")
    val panel=wake.show(PhoneIdentity.KIVIO,previous,false)
    assertEquals("",panel.bot)
    assertEquals(WakeConversation.Route.NEW,wake.route(panel,previous,panel.bot,false))
  }

  @Test fun pairedComputerCanStillReceiveBotRequests(){
    val request=JSONObject().put("tool","computer").put("machine","laptop")
      .put("entity","bot").put("target","writer").put("delivery","request").put("objective","Review the outline")
    val step=GoalPlan.decode(request.toString()).steps.single()
    assertEquals("computer",step.tool)
    assertEquals("bot",step.entity)
    assertEquals("writer",step.target)
    assertEquals("request",step.delivery)
  }
}
