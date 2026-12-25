package app.kivio.agent

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Test
import org.junit.Assert.*

class DecisionRouteTest {
  private val options=DecisionRoute.choices(JSONObject().put("calculator","计算器").put("unknown","Bot"))
  private fun answer(id:String="open_calculator",confidence:Double=.99)=JSONObject()
    .put("answers",JSONArray().put(JSONObject().put("name","route").put("type","choice")
      .put("choice",id).put("confidence",confidence)
      .put("probabilities",JSONArray().put(JSONObject().put("value",id).put("probability",confidence)))))

  @Test fun oneChoiceAndNoPrivateContext(){
    assertEquals("https://api.example/v1/decisions",DecisionRoute.url("https://api.example/v1"+completionPath).toString())
    for(invalid in listOf("http://api.example","https://u@example.com", "https://x/#secret", "https://x/?token=1")){
      assertTrue(runCatching{DecisionRoute.url(invalid)}.isFailure)
    }
    assertFalse(options.containsKey("open_unknown"))
    val body=DecisionRoute.request("gpt-6-luna","打开计算器",options)
    assertEquals(setOf("model","input","questions"),body.keys().asSequence().toSet())
    val questions=body.getJSONArray("questions")
    assertEquals(1,questions.length())
    assertEquals("route",questions.getJSONObject(0).getString("name"))
    assertEquals(options.size,questions.getJSONObject(0).getJSONArray("choices").length())
  }

  @Test fun boundedRoutesOnly(){
    assertEquals("calculator",DecisionRoute.decode(answer(),options)!!.steps.single().target)
    assertEquals("time",DecisionRoute.decode(answer("time"),options)!!.steps.single().value)
    for(id in listOf("plan","open_gallery","open_unknown","send","payment","status"))
      assertNull(DecisionRoute.decode(answer(id),options))
    for(confidence in listOf(.899,0.0,1.01,-1.0))assertNull(DecisionRoute.decode(answer(confidence=confidence),options))
    for(field in listOf("confidence","type","name","choice","probabilities")){
      val invalid=answer()
      invalid.getJSONArray("answers").getJSONObject(0).remove(field)
      assertNull(DecisionRoute.decode(invalid,options))
    }
    val mixed=answer()
    mixed.getJSONArray("answers").getJSONObject(0).getJSONArray("probabilities")
      .put(JSONObject().put("value","time").put("probability",.3))
    assertNull(DecisionRoute.decode(mixed,options))
    assertNull(DecisionRoute.decode(answer().put("answers",JSONArray().put(1).put(2)),options))
  }

  @Test fun lunaUsesOrdinaryTextExceptWhenTheDecisionsRoleIsExplicit(){
    val p=JSONObject().put("id","a").put("model","gpt-6-luna").put("key","fixture")
      .put("endpoint","https://service.example/v1"+completionPath).put("effort","high")
    assertTrue(DecisionRoute.supported(p,"a"))
    assertFalse(DecisionRoute.supported(p,""))
    assertFalse(DecisionRoute.supported(p,"b"))
    val request=JSONObject().put("provider",p).put("prompt","draw")
    val outgoing=JSONObject(DecisionRoute.chatRequest(request.toString())).getJSONObject("provider")
    assertEquals("none",outgoing.getString("effort"))
    assertEquals("high",p.getString("effort"))
    request.put("text_only",true)
    assertEquals(request.toString(),DecisionRoute.chatRequest(request.toString()))
    request.remove("text_only")
    p.put("endpoint","https://api.openai.com/v1"+completionPath)
    assertEquals(request.toString(),DecisionRoute.chatRequest(request.toString()))
    p.put("chatgptAccount","A")
    assertFalse(DecisionRoute.supported(p,"a"))
    assertTrue(ModelUse.canChat("gpt-6-luna"))
  }

  @Test fun intentHintsNeverLaunchOrApproveActions(){
    val hints=mutableListOf<String>()
    assertNull(DecisionRoute.decode(answer("image_request"),options){hints+=it})
    assertTrue(hints.isEmpty())
    val enabled=DecisionRoute.choices(JSONObject(),true)
    for(choice in listOf("app_read","public_read","image_request"))
      assertNull(DecisionRoute.decode(answer(choice),enabled){hints+=it})
    assertEquals(listOf("app_read","public_read","image_request"),hints)
  }

  @Test fun transportAndEffortDependOnTheActualRequest(){
    val p=JSONObject().put("model","gpt-6-luna").put("effort","high").put("nested_effort",true)
    val input=JSONObject().put("provider",p)
    fun outgoing()=JSONObject(DecisionRoute.chatRequest(input.toString())).getJSONObject("provider")
    p.put("endpoint","https://API.OPENAI.COM:443/v1"+completionPath)
    assertEquals("high",outgoing().getString("effort"))
    for(model in listOf("vendor/gpt-6-luna","GPT-6-LUNA","openai/gpt-6-luna:latest")){
      p.put("model",model)
      assertEquals("none",outgoing().getString("effort"))
      assertFalse(outgoing().getBoolean("nested_effort"))
    }
    p.put("model","gpt-6-luna").put("endpoint","https://api.openai.com:444/v1"+completionPath)
    assertEquals("none",outgoing().getString("effort"))
    input.put("recalled",JSONArray().put("a note"))
    assertEquals("high",outgoing().getString("effort"))
    input.remove("recalled")
    p.put("chatgpt",true)
    assertEquals("high",outgoing().getString("effort"))
    p.remove("chatgpt")
    p.put("model","other")
    input.put("prompt","gpt-6-luna")
    assertEquals("high",outgoing().getString("effort"))
    assertTrue(p.getBoolean("nested_effort"))
  }
}
