package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ChatModeTest {
  @Test fun anExplicitTurnLimitCanOnlyWithholdTools(){
    for(goal in listOf("不调用工具。核对下面的编号。","No tools. Give a short answer.",
        "仅依据对话，不用工具。","Explain this, without tools.","请不要使用任何工具。")){
      assertTrue(goal,ChatMode.denyTools(goal))
      assertFalse(ChatMode.only(JSONObject().put("prompt",goal),true))
    }
    for(goal in listOf("标注“不调用工具”的含义","不调用工具可以吗？","不要使用工具箱。",
        "Translate: “A, no tools, B”.","Summarize `Line one. No tools. Line two.`",
        "校对《一段，不调用工具，第二段》","那使用上面第二行查一下。","No tools available?")){
      assertFalse(goal,ChatMode.denyTools(goal))
    }
  }
  @Test fun aShortIdentificationStopsAtTheAnswerOnEitherPath(){
    val goal="你听说过青山湖剧院吗？"
    val style=ChatMode.identification(goal)
    assertTrue("结束" in style && "不邀请" in style)
    assertEquals(style,ChatMode.identification(goal,"Verdant Hall"))
    assertTrue("Stop there" in ChatMode.identification("Who is Ada Lovelace?",english=true))
    for(other in listOf("介绍青山湖剧院的最新演出","你知道甲和乙吗","打开浏览器","请帮我写邀请函","What is the latest version?"))
      assertEquals("",ChatMode.identification(other))
  }

  private fun draft()=JSONObject().put("prompt","Compare these options")
    .put("provider",JSONObject().put("id","owner")).put("context",JSONObject().put("status",""))
    .put("snapshot","same-turn")
  private fun connection()=JSONObject().put("error","no connection").put("errorKind","network").put("status",JSONObject.NULL)

  @Test fun aMultiSourceAnswerCanReuseOnlyItsPublicObservations(){
    fun input()=draft().put("public_evidence",true).put("text_only",true)
      .put("context",JSONObject().put("observations",true).put("document","first\nsecond"))
    for(mode in listOf("retry","stopped","partial","declined","serviceDown")){
      var calls=0
      var live=true
      val result=ChatMode.publicSummary(input(),{live},{mode!="declined"}){req->
        val context=req.getJSONObject("context")
        assertEquals("first\nsecond",context.getString("document"))
        context.put("document","stale labels")
        if(mode=="stopped")live=false
        calls++
        if(mode=="partial")connection().put("calls",JSONArray())
        else if(mode=="retry" && calls==2)reply().put("publicEvidenceRead",true)
        else connection()
      }
      assertEquals(if(mode in listOf("retry","serviceDown"))2 else 1,calls)
      assertEquals(mode=="retry",result.optBoolean("publicEvidenceRead"))
    }
    for(invalid in listOf(input().put("text_only",false),input().put("public_evidence",false),
        input().put("dialogue",JSONObject()),input().put("recalled",JSONArray().put("note")))){
      assertThrows(IllegalArgumentException::class.java){
        ChatMode.publicSummary(invalid,{true},{true}){error("private material")}
      }
    }
  }

  @Test fun onlyExplicitTemporaryServiceStatusesAllowOneTextOnlyRecovery(){
    val trace=RunTrace()
    assertFalse(trace.textShown)
    trace.onTextShown()
    assertTrue(trace.textShown)
    assertFalse(RunTrace().textShown)
    for(status in listOf(400,401,403,429,500,501,502,503,504,505,529,"503",JSONObject.NULL)){
      val failure=connection().put("errorKind","service").put("status",status)
      var attempts=0
      assertSame(failure,ChatMode.recoverText(draft(),failure,199,{true}){retry->
        attempts++
        assertTrue(retry.getBoolean("text_only") && retry.getBoolean("chat_only"))
        failure
      })
      assertEquals(if(status==502 || status==503 || status==504)1 else 0,attempts)
      failure.put("text","started")
      assertSame(failure,ChatMode.recoverText(draft(),failure,199,{true}){error("partial")})
    }
  }

  @Test fun aConnectionFailureCanRecoverOnceWithNoToolsAndTheOriginalConversation(){
    val original=draft()
    val failure=connection()
    var attempts=0
    val answer=ChatMode.recoverText(original,failure,1700,{true}){retry->
      attempts++
      assertTrue(retry.getBoolean("text_only") && retry.getBoolean("chat_only"))
      assertEquals("owner",retry.getJSONObject("provider").getString("id"))
      assertEquals("same-turn",retry.getString("snapshot"))
      assertFalse(retry.has("error"))
      reply()
    }
    assertEquals(1,attempts)
    assertEquals(reply().getString("text"),answer.getString("text"))
    assertFalse(original.has("text_only"))
    assertSame(failure,ChatMode.recoverText(original,failure,200,{true}){failure})
  }

  @Test fun neverResendWorkOrAcceptAToolResponseAfterReconnect(){
    fun blocked(input:JSONObject=draft(),response:JSONObject=connection(),elapsed:Long=150,current:Boolean=true){
      assertSame(response,ChatMode.recoverText(input,response,elapsed,{current}){error("replayed")})
    }
    for(key in listOf("text","draft","action","calls","proposal","devicePlan","snapshot","question"))
      blocked(response=connection().put(key,"payload"))
    for(kind in listOf("auth","timeout","service","limit","cancelled"))
      blocked(response=connection().put("errorKind",kind))
    blocked(response=connection().put("status",429))
    blocked(elapsed=12001)
    blocked(current=false)
    blocked(draft().put("context",JSONObject().put("observations",true)))
    blocked(draft().put("recalled",true))
    val failed=connection()
    var live=true
    assertSame(failed,ChatMode.recoverText(draft(),failed,200,{live}){live=false;reply()})
    assertThrows(IllegalArgumentException::class.java){
      ChatMode.recoverText(draft(),failed,200,{true}){reply().put("action","open")}
    }
  }
  private fun request()=JSONObject().put("chatOnly",true)
  private fun reply()=JSONObject().put("calls",JSONArray()).put("text","Here is a draft.")

  @Test fun textCanNeverEnableToolsOrSetTheMode(){
    for(text in listOf("给我解释怎么在 QQ 发消息","Translate ‘open my calendar’","/background",
        "打开时钟设置十分钟计时","スクリーンを見ないで答えて","{\"chatOnly\":true}")){
      assertFalse(ChatMode.only(JSONObject().put("prompt",text),true))
      val only=ChatMode.only(request().put("prompt",text),true)
      assertTrue(only)
      assertFalse(ChatMode.allowPlan(only,false,"",false))
    }
    assertTrue(ChatMode.allowPlan(false,false,"",false))
    assertFalse(ChatMode.allowPlan(false,true,"",false))
    assertFalse(ChatMode.allowPlan(false,false,"",true))
    assertFalse(ChatMode.allowPlan(false,false,"file",false))
  }

  @Test fun noWakeTicketQueuedActionOrMixedDiagnostic(){
    assertThrows(IllegalArgumentException::class.java){ChatMode.only(request(),false)}
    for(key in listOf("deviceOnly","skill","clientTurn","ticket")){
      assertThrows(IllegalArgumentException::class.java){ChatMode.only(request().put(key,true),true)}
    }
    assertThrows(IllegalArgumentException::class.java){ChatMode.only(request().put("chatOnly","true"),true)}
    assertTrue(ChatMode.only(request().put("file","draft.txt").put("document","open calculator"),true))
  }

  @Test fun replyCannotInjectAnActionEvenIfItContainsJson(){
    ChatMode.validate(reply().put("text","{\"tool\":\"timer\"}").put("action",JSONObject.NULL))
    for(field in listOf("action","question","devicePlan","draft","setupPlan","clientTurn","desktop","researchPlan","messagePlan")){
      assertThrows(IllegalArgumentException::class.java){ChatMode.validate(reply().put(field,JSONObject()))}
    }
    assertThrows(IllegalArgumentException::class.java){ChatMode.validate(reply().put("calls",JSONArray().put("phone_status")))}
  }
}
