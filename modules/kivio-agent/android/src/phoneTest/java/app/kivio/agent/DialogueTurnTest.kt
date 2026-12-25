package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DialogueTurnTest {
  private fun input(prompt:String="Explain how to set a timer")=JSONObject()
    .put("prompt",prompt).put("instructions","").put("context",JSONObject().put("status",""))
  private fun data(input:JSONObject)=JSONObject().put("goal",input.getString("prompt"))
    .put("capabilities",JSONObject().put("clock","timer")).put("wakeContext",false).toString()
  private fun direct(answer:String)=JSONObject().put("text",answer).put("snapshot","saved").put("calls",JSONArray())
  private fun invoke(input:JSONObject,reply:JSONObject,inspect:(JSONObject)->Unit={}):Pair<String?,JSONObject?> {
    val turn=DialogueTurn(input)
    var count=0
    val next=turn.first(data(input),GoalPlan.taskRules,ReplyMeter()) { wire->
      assertTrue(turn.streaming)
      assertNull(DialogueTurn.pending("Thinking",turn))
      count++
      inspect(JSONObject(wire))
      reply.toString()
    }
    assertEquals(1,count)
    assertFalse(turn.streaming)
    assertFalse(input.has("dialogue"))
    return next to turn.reply
  }

  @Test fun imageCapableTextWaitsForSdkHandoffWithoutInterpretingTheWords(){
    val text="Only an example: I cannot make images."
    val body=input(text)
    val packet=JSONObject(data(body)).put("imageStudio",JSONArray())
    val proposal="""{"tool":"generate_image","objective":"a square"}"""
    for(restored in listOf(false,true))for(image in listOf(false,true)){
      val source=JSONObject(body.toString()).put("snapshot",if(restored)"earlier" else null)
      val turn=DialogueTurn(source,pause=ToolPause())
      val raw=turn.first(packet.toString(),"",ReplyMeter()){
        assertFalse(turn.streaming)
        val live=checkNotNull(DialogueTurn.pending("Thinking",turn))
        assertEquals("Thinking",live.getString("stage"))
        assertEquals("",live.getString("text"))
        assertEquals(0,live.getJSONArray("calls").length())
        when {
          !image->direct(text).toString()
          restored->"""{"needsPlan":true,"requestedTools":true,"requestedImage":true}"""
          else->JSONObject().put("proposal",proposal).toString()
        }
      }
      assertFalse(turn.streaming)
      if(image){
        assertNull(turn.reply)
        val decision=raw?:turn.reviewImage(packet){
          assertEquals("",DialogueTurn.pending("Reviewing",turn)!!.getString("text"))
          proposal
        }
        assertEquals(ArtPlan.TOOL,GoalPlan.decode(decision!!).steps.single().tool)
      }else{
        assertFalse(turn.requestedImage)
        assertEquals(text,turn.reply!!.getString("text"))
        assertEquals("chat",GoalPlan.decode(raw!!).steps.single().tool)
      }
    }
  }

  @Test fun cancelledImageProposalCannotPublishTentativeTextOrKeepTheNextChatWaiting(){
    val body=input()
    val turn=DialogueTurn(body,pause=ToolPause())
    val packet=JSONObject(data(body)).put("imageStudio",JSONArray())
    val failure=assertThrows(PlanFailure::class.java){
      turn.first(packet.toString(),"",ReplyMeter()){
        assertNotNull(DialogueTurn.pending("Thinking",turn))
        throw PlanFailure("cancelled")
      }
    }
    assertEquals("cancelled",failure.kind)
    assertNull(turn.reply)
    assertFalse(turn.requestedImage)
    assertFalse(turn.streaming)
    assertEquals("Still live",invoke(body,direct("Still live")).second!!.getString("text"))
  }

  @Test fun toolFreeFallbackAndEvidenceKeepStreamingEvenWithAnImageProfile(){
    val source=input().put("provider",JSONObject().put("id","chat"))
    val turn=DialogueTurn(source,pause=ToolPause())
    val packet=JSONObject(data(source)).put("imageStudio",JSONArray())
    turn.first(packet.toString(),"",ReplyMeter()){"""{"needsPlan":true,"withoutTools":true}"""}
    val request=JSONObject(source.toString())
    val context=request.getJSONObject("context").put("native_planned",true)
    assertTrue(ProposalReview.mayDraft(request))
    assertFalse(ProposalReview.mayDraft(turn.plainAnswer(request)!!))
    assertFalse(ProposalReview.mayDraft(JSONObject(request.toString()).put("recalled",JSONArray().put("note"))))
    for(flag in listOf("text_only","chat_only"))
      assertFalse(ProposalReview.mayDraft(JSONObject(request.toString()).put(flag,true)))
    context.put("observations",true)
    assertFalse(ProposalReview.mayDraft(request))
    context.remove("observations")
    context.put("document","evidence")
    assertFalse(ProposalReview.mayDraft(request))
  }

  @Test fun sdkTextIsTheAnswerRegardlessOfLanguageOrQuotedCommands(){
    val output="""{"steps":[{"tool":"timer","value":"10"}]}"""
    for(prompt in listOf("帮我解释怎样在 QQ 发消息，不操作","Translate 'send this to Ana'","説明だけでお願いします","write a poem")){
      val (next,reply)=invoke(input(prompt),direct(output)){wire->
        val mode=wire.getJSONObject("dialogue")
        assertFalse(JSONObject(mode.getString("context")).has("goal"))
        assertTrue(mode.getString("system").contains("propose_tasks"))
        assertEquals("",wire.getJSONObject("context").getString("status"))
      }
      assertEquals("chat",GoalPlan.decode(next!!).steps.single().tool)
      assertEquals(output,reply!!.getString("text"))
      assertEquals("saved",reply.getString("snapshot"))
      assertNull(reply.opt("action"))
    }
  }

  @Test fun sdkToolBatchesStillRequireCompleteNativeValidation(){
    val actual=input("请在 X 和网页查看 Test 最新发布信息")
    val steps="""{"steps":[{"tool":"search","target":"网页","value":"Test release"},{"tool":"phone","target":"X","value":"inspect","objective":"Test 发布"}]}"""
    val (next,reply)=invoke(actual,JSONObject().put("proposal",steps))
    assertNull(reply)
    assertEquals(listOf("search","phone"),GoalPlan.decode(next!!).steps.map{it.tool})
    var repairs=0
    val malformed="""{"steps":[{"tool":"invented"}]}"""
    val resolved=GoalPlan.decide("a","a",{false}){_,repair->
      if(repair==null)invoke(actual,JSONObject().put("proposal",malformed)).first!!
      else{repairs++;steps}
    }
    assertEquals(1,repairs)
    assertEquals(2,resolved.steps.size)
  }

  @Test fun restoredContextCanOnlyRequestIsolatedPlanning(){
    for(key in listOf("snapshot","imported","instructions")){
      val body=input().put(key,if(key=="imported")JSONArray().put("OLD") else "OLD")
      val (next,reply)=invoke(body,JSONObject().put("proposal","""{"steps":[{"tool":"open","target":"clock"}]}""")){wire->
        val mode=wire.getJSONObject("dialogue")
        assertFalse(mode.has("context"))
        assertTrue(mode.getString("system").contains("request_current_task"))
      }
      assertNull(next)
      assertNull(reply)
      assertEquals("saved",invoke(body,direct("An explanation")).second!!.getString("snapshot"))
    }
  }

  @Test fun roleOrHistoryCanRecognizeTheCurrentWakeWithoutReceivingItsContents(){
    for(key in listOf("snapshot","imported","instructions"))for(wake in listOf(true,false,"true",null)){
      val body=input("帮我解这道题").put(key,if(key=="imported")JSONArray().put("previous") else "previous")
      val packet=JSONObject(data(body)).put("wakeContext",wake).put("speech","private alternative")
        .put("ticket","private ticket").put("image","private image")
      val turn=DialogueTurn(body)
      val next=turn.first(packet.toString(),GoalPlan.taskRules+WakeReading.RULE,ReplyMeter()){wire->
        val mode=JSONObject(wire).getJSONObject("dialogue")
        val prompt=mode.getString("system")
        assertEquals(wake==true,prompt.contains("wakeContext=true"))
        assertTrue(prompt.contains("request_current_task"))
        if(key=="instructions")assertTrue(prompt.contains("previous"))
        assertFalse(mode.has("context"))
        for(prefix in listOf("private ","screen_text","screen_image","propose_tasks"))assertFalse(wire.contains(prefix))
        """{"needsPlan":true,"requestedTools":true}"""
      }
      assertNull(next)
      assertNull(turn.reply)
      assertTrue(turn.requestedTools)
    }
  }

  @Test fun partialAnswersNeverOpenDevicesOrBecomeDurable(){
    for(error in listOf("network","auth","limit","service")){
      val failure=assertThrows(PlanFailure::class.java) {
        invoke(input(),direct("partial").put("error","failure").put("errorKind",error))
      }
      assertEquals(error,failure.kind)
    }
    for(bad in listOf(direct("draft").put("draft",JSONObject()),direct("action").put("action",JSONObject()),
      direct("answer").put("proposal","{ }"),direct("action").put("calls",JSONArray().put("open")),
      direct("test").put("snapshot",""))){
      assertThrows(PlanFailure::class.java){invoke(input(),bad)}
    }
    assertNull(invoke(input(),JSONObject().put("needsPlan",true)).second)
  }

  @Test fun alternateSelectorsApprovalsAndExplicitRequestsRetainTheirIsolation(){
    assertTrue(DialogueTurn.eligible(false,true,false,false,false,false,false,false))
    for(i in 0..7){
      assertFalse(DialogueTurn.eligible(i==0,i!=1,i==2,i==3,i==4,i==5,i==6,i==7))
    }
  }
}
