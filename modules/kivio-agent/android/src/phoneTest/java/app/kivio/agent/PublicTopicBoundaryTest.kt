package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PublicTopicBoundaryTest {
  private val step=GoalStep("search","网页","museum exhibition",requireBody=true)
  private val packet=JSONObject().put("canQuery",true).put("sources",JSONArray()).put("remaining",4)

  @Test fun punctuationCanSeparateTheSameCompleteTitleWithoutChangingTheOutboundQuery(){
    for((prompt,terms) in listOf(
      "请介绍《原野，电话》展览的历史" to listOf("原野，电话 展览","原野,电话 展览","原野 电话 展览"),
      "Find the play “Phone Booth”" to listOf("Phone  Booth history","cast PHONE-BOOTH"),
      "Find the novel “Location: Westport”" to listOf("Location Westport review","review Location - Westport")
    )){
      val first=PublicSearch.planned(step,prompt)
      assertTrue(first.siteAllowed())
      for(term in terms){
        val planned=PublicSearch.planned(step.copy(value=term),prompt)
        assertTrue(term,planned.siteAllowed())
        assertEquals(term,planned.text)
        val action=JSONObject().put("tool","search_web").put("query",term)
        val refined=checkNotNull(WebTools.decode(action,packet,first.intent))
        assertEquals(term,refined.getString("query"))
        assertNull(PublicWeb.privateIssue(term,first.intent))
        for(q in listOf(planned,first.copy(text=term))){
          assertTrue(q.canReadOriginals)
          assertFalse(q.canSwitchIndex || q.allowBackup || q.allowService)
        }
      }
    }
  }

  @Test fun aTitleIsNotACategoryGrantOrASubstringOfAnotherName(){
    val prompt="请介绍《原野，电话》展览的历史"
    val q=PublicSearch.planned(step,prompt)
    for(term in listOf("电话","原野电话","原野 新 电话","电话 原野","别的原野 电话","原野 电话亭",
      "原野 电话 邮箱","原野 电话 010 1234 5678","原野 电话 我的联系人","原野 电话 private",
      "原野 电话 user@example.org","原野 电话 https://other.dev","site:other.dev 原野 电话")){
      assertNull(term,WebTools.decode(JSONObject().put("tool","search_web").put("query",term),packet,q.intent))
      assertFalse(term,q.copy(text=term).canReadOriginals)
    }
    val request="介绍《电话》展览"
    assertFalse(PublicSearch.planned(step.copy(value="电话 展览"),request).siteAllowed())
    val inquiry=step.copy(value="原野 电话 展览")
    assertFalse(PublicSearch.planned(inquiry,prompt,listOf(GoalStep("phone","A","inspect"))).siteAllowed())
    assertFalse(PublicSearch.planned(inquiry,"不要联网，"+prompt).siteAllowed())
    val english=PublicSearch.planned(step,"Find the play “Phone Booth”")
    for(term in listOf("Phone Boothhouse","Phone Booth2","Phone Booth_id","New Phone North Booth",
      "Phone Booth location","Phone Booth 123456789","Phone Booth account")){
      assertFalse(term,PublicWeb.indexTerm(term,english.intent))
    }
  }

  @Test fun privateReasonsDistinguishUnboundCategoriesWithoutChangingExistingDenials(){
    val q=PublicSearch.planned(step,"Find the play “Phone Booth”")
    val refused=listOf(
      "Phone" to PublicWeb.PrivacyIssue.CATEGORY,
      "Phone Booth location" to PublicWeb.PrivacyIssue.CATEGORY,
      "private museum" to PublicWeb.PrivacyIssue.CONTEXT,
      "Phone Booth 010 1234 5678" to PublicWeb.PrivacyIssue.SENSITIVE,
      "Phone Booth user@example.org" to PublicWeb.PrivacyIssue.SENSITIVE
    )
    for((term,reason) in refused){
      assertEquals(PublicWeb.TermIssue.PRIVATE,PublicWeb.termIssue(term,q.intent))
      assertEquals(reason,PublicWeb.privateIssue(term,q.intent))
    }
    for(term in listOf("","museum","Phone Booth","Museum | North","www.other.dev","site:other.dev Museum"))
      assertNull(term,PublicWeb.privateIssue(term,q.intent))
  }
}
