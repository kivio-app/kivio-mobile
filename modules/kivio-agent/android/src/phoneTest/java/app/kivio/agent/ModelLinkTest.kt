package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelLinkTest {
  @Test fun anOutageIsNotAttributedToTheUserOrARemoteBody(){
    var sampled=0
    fun status(kind:String,code:Int)=DecisionError.from(JSONObject().put("errorKind",kind)
      .put("status",code).put("error","sensitive response")){sampled++;ModelLink.NO_DEFAULT}
    for((code,description) in mapOf(401 to "鉴权",403 to "鉴权",404 to "接口",429 to "限流",503 to "暂时不可用")){
      val error=status("service",code)
      val text=error.message!!
      assertTrue(text,text.contains(description) && text.contains(code.toString()))
      assertFalse(text.contains("网络") || text.contains("sensitive"))
      assertEquals(code==503,error.retryable)
    }
    assertTrue(status("timeout",504).message!!.contains("504"))
    assertEquals(0,sampled)
    for(kind in listOf("auth","service","limit","model","format","runtime","locked","cancelled")){
      PlanFailure(kind).describe(false){sampled++;ModelLink.NO_DEFAULT}
    }
    assertEquals(0,sampled)
  }

  @Test fun statusAtFailureIsAHintAndDoesNotChangeRetryOrDelivery(){
    val states=mapOf(ModelLink.NO_DEFAULT to "没有可用的默认网络",ModelLink.SIGN_IN to "需要登录",
      ModelLink.UNVERIFIED to "尚未确认",ModelLink.VALIDATED to "上次检测")
    val task=ContactTransfer(MessageRequest("小河","周日见",channel=MessageChannel.QQ)){it}
    for((state,hint) in states){
      val fault=DecisionError.from(JSONObject().put("errorKind","connection").put("status",JSONObject.NULL)){state}
      val text=task.assessmentFailure(fault,2)
      assertTrue(text,text.contains("核对搜索结果") && text.contains("连接") && text.contains("重试 2 次"))
      assertTrue(text.contains(hint))
      assertFalse(text.contains("周日") || text.contains("小河"))
      assertEquals(850L,observationDelay(fault,0))
      assertNull(observationDelay(fault,2))
      assertTrue(PlanFailure("timeout").describe(false){state}.contains("超时"))
      assertTrue(PlanFailure("network").describe(true){state}.contains("No actions were run"))
    }
    assertFalse(task.sent)
  }

  @Test fun missingPermissionsOrRapidNetworkChangesDoNotReplaceTheOriginalReason(){
    val detail=ModelLink.describe("network",0,false){throw SecurityException("private")}
    assertEquals("与模型服务的连接未建立或已中断",detail)
    assertEquals(detail,ModelLink.describe("connection",0,false){ModelLink.UNKNOWN})
    assertNull(ModelLink.describe("connection",503,false){ModelLink.SIGN_IN})
    assertEquals("等待模型回复超时",ModelLink.describe("timeout",0,false){ModelLink.UNKNOWN})
  }

  @Test fun transportNamesShareOneObservationBudgetAndHonourPermanentHttpFailures(){
    for(kind in listOf("connection","network")){
      fun failure(code:Int)=DecisionError.from(JSONObject().put("errorKind",kind)
        .put("status",code).put("error","private provider detail")){ModelLink.VALIDATED}
      val interrupted=failure(0)
      assertEquals(850L,observationDelay(interrupted,0))
      assertEquals(1700L,observationDelay(interrupted,1))
      assertNull(observationDelay(interrupted,2,true))
      assertTrue(interrupted.message!!.contains("连接"))
      for(status in listOf(400,401,403,404,413,429,501)){
        val blocked=failure(status)
        assertNull(observationDelay(blocked,0,true))
        assertFalse(blocked.message!!.contains("private provider detail"))
      }
    }
  }

  @Test fun aSubscriptionPreflightFailureCannotReplayACredentialExchange(){
    val profile=ChatGptCatalog.profile("local-id","fixture",ChatGptCatalog.Model("example","Example"))
    var accesses=0
    val inference=ChatGptInference({profile},{accesses++;throw ChatGptAccounts.Failure("network")},{false})
    val request=JSONObject().put("provider",profile).toString()
    val reply=JSONObject(inference.dispatch(request){error("No model request should be sent")})
    assertEquals("network",reply.getString("errorKind"))
    assertTrue(reply.getBoolean("planAccount"))
    val failure=DecisionError.from(reply)
    assertNull(observationDelay(failure,0))
    assertNull(observationDelay(failure,0,true))
    assertEquals(1,accesses)
  }
}
