package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebKeywordRepairTest {
  private val goal="查一下 Dawn 寺院任务的通关步骤"
  private val broken="""{"tool":"search_web","query":"Dawn | walkthrough","objective":"核对寺院任务通关步骤","purpose":"Verify the temple quest","requireBody":true}"""
  private val fixed="""{"tool":"search_web","query":"Dawn temple walkthrough"}"""

  private fun repair(first:String,reply:String,request:String=goal,read:ResearchFollowUp.Read?=null,
                     recent:RecentDialogue?=null,inspect:(JSONObject)->Unit={}):GoalPlan {
    var calls=0
    val plan=GoalPlan.decideWithEdits("chat","chat",{false},{false},null,read,recent,request){id,issue,rows,edit->
      assertEquals("chat",id)
      if(++calls==1){
        assertNull(issue)
        assertNull(edit)
        first
      }else{
        assertEquals(PlanRepair.WEB_QUERY,issue)
        val turn=DialogueReply.attach(JSONObject().put("goal",request).put("researchReference",read?.reference())
          .put("memory","unrelated").put("appChecks","unrelated"),rows,recent?.replyWindow?:0)
        val profile=JSONObject().put("id",id)
        val packet=TurnConversation(profile,recent,request).plan(profile,checkNotNull(edit).question(turn),issue)
        val input=JSONObject(packet.getString("input"))
        assertEquals(WebTools.Rejection.FORMAT.reason,input.getString("correction"))
        assertEquals(recent?.conversation(id)?.toString(),packet.optJSONArray("conversation")?.toString())
        assertFalse("unrelated" in packet.toString() || "|" in packet.toString())
        inspect(input)
        edit.proposal(reply).also{assertFalse(JSONObject(it).has("site"))}
      }
    }
    assertEquals(2,calls)
    return plan
  }

  @Test fun oneCorrectionChangesOnlyTheKeywordValue(){
    val original=GoalPlan.decode(broken)
    assertFalse(PublicSearch.planned(original.steps.single(),goal).siteAllowed())
    val corrected=repair(broken,fixed)
    assertEquals(original.copy(steps=listOf(original.steps.single().copy(value="Dawn temple walkthrough"))),corrected)
    val query=PublicSearch.planned(corrected.steps.single(),goal)
    assertTrue(query.siteAllowed() && query.requireBody && query.requiredSite.isEmpty())
  }

  @Test fun continuedResearchUsesTheOriginalQuestionAndLatestCorrectionWithoutReplayingTheOldQuery(){
    val update="纠正一下，是北门的任务"
    val read=ResearchFollowUp.Read(goal,"old rejected text",update,ownerOnly=true)
    val first=JSONObject(broken).put("continues",true).toString()
    val answer=repair(first,fixed,update,read){input->
      assertEquals(goal,input.getString("goal"))
      assertEquals(update,input.getString("update"))
      assertFalse("old rejected text" in input.toString())
    }
    assertTrue(answer.continues)
    assertEquals("Dawn temple walkthrough",answer.steps.single().value)
    assertEquals(read.request(GoalPlan.decode(first)),read.request(answer))
  }

  @Test fun clarificationRetainsBothRolesOutsideThePublicQuery(){
    val topic="你知道蓝彗星吗"
    val update="一个乐队"
    val row=JSONObject().put("prompt",topic).put("text","你说的是哪一种？可能是天体、品牌，或其他含义。请告诉我语境。")
      .put("device",false).put("calls",JSONArray()).put("activity",JSONArray())
    val recent=checkNotNull(RecentDialogue.capture(JSONArray().put(row),"chat",reply=update))
    val first="""{"tool":"search_web","query":"蓝彗星 | 乐队","replyTo":1}"""
    val answer=repair(first,"""{"tool":"search_web","query":"蓝彗星 乐队"}""",update,recent=recent){input->
      assertEquals(update,input.getString("goal"))
      assertFalse(input.has("previousQuestions"))
      assertFalse("天体" in input.toString())
    }
    assertEquals(1,answer.replyDepth)
    assertEquals("蓝彗星 乐队",answer.steps.single().value)
    assertEquals(topic,recent.conversation("chat").getJSONObject(0).getString("prompt"))
    assertTrue(recent.conversation("chat").getJSONObject(0).getString("text").contains("天体"))
  }

  @Test fun invalidOrExpandedCorrectionsRetainTheUnsentPlan(){
    for(reply in listOf("invalid",broken,fixed.replace("temple","|"),fixed.replace("temple","site:other.dev"),
        fixed.replace("temple","my private messages"),"""{"tool":"read_source","source_id":1}""",
        """{"tool":"ask","value":"which one?"}""","""{"tool":"phone","target":"Maps","value":"inspect"}""",
        JSONObject(fixed).put("requireBody",false).toString(),JSONObject(fixed).put("site","other.dev").toString(),
        JSONObject(fixed).put("objective","another task").toString(),JSONObject(fixed).put("continues",true).toString())){
      assertEquals(reply,GoalPlan.decode(broken),repair(broken,reply))
    }
  }

  @Test fun noExtraCallForValidTermsVetoedSearchesOrDifferentOwners(){
    for((owner,request,raw) in listOf(Triple("chat",goal,fixed),Triple("chat","不要联网，"+goal,broken),
        Triple("aux",goal,broken))){
      var calls=0
      val answer=GoalPlan.decideWithEdits(owner,"chat",{false},{false},null,null,null,request){_,_,_,_->
        calls++
        raw
      }
      assertEquals(1,calls)
      assertEquals(GoalPlan.decode(raw),answer)
    }
  }
}
