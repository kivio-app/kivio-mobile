package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WakeReplanTest {
  private val first="查一下 Mira 的最新版本和更新内容"
  private val search="""{"tool":"search","target":"网页","value":"Mira","requireBody":true}"""
  private fun history(vararg words:String)=JSONArray(words.map{
    JSONObject().put("prompt",it).put("text",RecentDialogue.SCREEN_INCOMPLETE)
  })

  @Test fun aFailedReadOffersOneFreshDecisionWithOnlyTheQuestionAndLocalStatus(){
    var calls=0
    val step=WakeReplan.decide(first,null){raw->
      calls++
      val packet=JSONObject(raw)
      assertEquals(2,packet.length())
      assertEquals(first,packet.getString("goal"))
      assertEquals(RecentDialogue.SCREEN_INCOMPLETE,packet.getString("status"))
      search
    }
    assertEquals(GoalStep("search","网页","Mira",first,requireBody=true),step)
    assertEquals(1,calls)
    assertThrows(CancellationException::class.java){WakeReplan.decide(first,null){throw CancellationException()}}
  }

  @Test fun aShortCorrectionRetainsTheOriginalDeliverableAndAllUserConstraints(){
    val recent=history(first,"是掌机版")
    val latest="英文名是 Mira Pocket"
    val step=WakeReplan.decide(latest,recent){raw->
      val packet=JSONObject(raw)
      assertEquals(2,packet.length())
      assertEquals(latest,packet.getString("goal"))
      val rows=packet.getJSONArray("recentDialogue")
      assertEquals(2,rows.length())
      assertEquals(first,rows.getJSONObject(0).getString("prompt"))
      assertEquals("是掌机版",rows.getJSONObject(1).getString("prompt"))
      """{"tool":"search","target":"网页","value":"Mira Pocket"}"""
    }
    assertEquals(GoalStep("search","网页","Mira Pocket","$first 是掌机版 $latest"),step)
  }

  @Test fun cancellationAndTopicChangesCanOnlyCloseThePreviousTask(){
    val recent=history(first)
    assertEquals(GoalStep("cancel"),WakeReplan.decide("算了吧",recent){error("Cancelled")})
    for(tool in listOf("new","cancel")){
      val raw="""{"tool":"$tool"}"""
      assertEquals(GoalStep(tool),WakeReplan.decide("换个话题",recent){raw})
      assertNull(WakeReplan.decide(first,null){raw})
      assertNull(WakeReplan.decide("换个话题",recent){"""{"tool":"$tool","value":"Mira"}"""})
    }
    assertEquals(GoalStep("ask",value="指哪个版本？"),
      WakeReplan.decide("这款是什么版本",null){"""{"tool":"ask","value":"指哪个版本？"}"""})
  }

  @Test fun neverForwardScreenTextOrUnexpectedHistoryFieldsToTheOwner(){
    for(row in listOf(history(first).apply{getJSONObject(0).put("text","old page")},
        history(first).apply{getJSONObject(0).put("ticket","old grant")},
        history("密码是123456"),history("不要记住这次查询"),JSONArray())){
      assertNull(WakeReplan.decide("是掌机版",row){error("Unsafe input")})
    }
    assertNull(WakeReplan.decide("这是我的验证码",history(first)){error("Private message")})
  }

  @Test fun cannotOverrideSearchVetoesOrInventAnObjectFromTheFailedScreen(){
    for(veto in listOf("只看屏幕","不要联网","仅凭这页","only use the screen","no internet","do not search")){
      assertNull(veto,WakeReplan.decide("$veto $first",null){search})
      assertNull(veto,WakeReplan.decide(veto,history(first)){search})
    }
    assertNull(WakeReplan.decide("这个是什么",null){search})
    assertNull(WakeReplan.decide(first,null){search.replace("Mira","Mira Polaris")})
  }

  @Test fun malformedOrPrivilegedResponsesNeverStartAnotherAttempt(){
    for(raw in listOf("{}",search+search,"[$search]",search.replace("true","1"),
        search.replace("\"Mira\"","\"site:example.org Mira\""),
        """{"tool":"ask","value":"已经完成"}""","""{"tool":"ask","value":"继续？","remember":[]}""",
        """{"steps":[$search]}""","""{"tool":"screen_image"}""","""{"tool":"timer","duration_seconds":2}""",
        """{"tool":"message","target":"Contacts","value":"hello"}""",
        JSONObject(search).put("requiredSite","example.org").toString(),JSONObject(search).put("note",JSONArray()).toString())){
      var calls=0
      assertNull(raw,WakeReplan.decide(first,null){calls++;raw})
      assertEquals(1,calls)
    }
  }
}
