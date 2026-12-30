package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RoleConversationTest {
  private val owner="main"
  private val goal="按上面的更正重新核对"
  private fun pair(question:String,answer:String)=JSONObject().put("prompt",question).put("text",answer)
    .put("calls",JSONArray()).put("activity",JSONArray())
  private fun input()=JSONObject().put("provider",JSONObject().put("id",owner))
    .put("prompt",goal).put("context",JSONObject().put("status",""))
  private fun rows()=JSONArray().put(pair("Where is the quest location?","The west gate."))
    .put(pair("这次换成北门的任务","从北门进去。"))
    .put(pair("刚才的路线有误，石碑在东面","先过桥。\n再看石碑。"))
    .put(pair("公开演讲的标题是 Phone Messages","我之前记成了另一个标题。"))
    .put(pair("保留原文分行","甲\n乙\n丙"))

  @Test fun chatAndPlanningKeepAllTurnsInOrderAndDeliverTheQuestionOnce(){
    val request=input()
    val original=rows()
    val session=RecentDialogue.open(request,original,false)
    val recent=checkNotNull(session.recent)
    val history=recent.conversation(owner)
    assertEquals(original.length(),history.length())
    for(i in 0 until history.length()){
      val turn=history.getJSONObject(i)
      assertEquals(setOf("prompt","text"),turn.keys().asSequence().toSet())
      for(key in listOf("prompt","text"))assertEquals(original.getJSONObject(i).get(key),turn.get(key))
    }
    assertEquals(history.toString(),request.getJSONArray("imported").toString())
    val turn=DialogueReply.attach(JSONObject().put("goal",goal),recent.read(owner),recent.replyWindow)
    val packet=session.plan(request.getJSONObject("provider"),GoalPlan.request(turn.toString()))
    assertEquals(history.toString(),packet.getJSONArray("conversation").toString())
    val task=JSONObject(packet.getString("input"))
    assertFalse(task.has("recentDialogue"))
    assertEquals(goal,task.getString("goal"))
    assertFalse("The west gate" in packet.getString("system"))
    history.getJSONObject(0).put("text","tampered")
    assertFalse("tampered" in recent.conversation(owner).toString())
    assertEquals(0,recent.conversation("selector").length())
    assertFalse(recent.permits(GoalPlan(listOf(GoalStep("phone","Maps","inspect","old grant")))))
  }

  @Test fun privateRowsAndProviderChangesAreBoundaries(){
    for(key in listOf("privateResult","contextRestricted","priorProvider","attachment","draft","task")){
      val history=rows().put(pair("hidden","secret").put(key,true)).put(pair("new","safe"))
      val recent=checkNotNull(RecentDialogue.capture(history,owner))
      val current=recent.conversation(owner)
      assertEquals(key,1,current.length())
      assertEquals("new",current.getJSONObject(0).getString("prompt"))
    }
  }

  @Test fun oneTranscriptFeedsPlanningRecoveryAndObservationWithoutChangingThePublicArguments(){
    val seed=input()
    val ownerProfile=seed.getJSONObject("provider")
    val session=RecentDialogue.open(seed,rows(),false)
    val original=seed.getJSONArray("imported").toString()
    val task=JSONObject().put("goal",goal).put("recentDialogue",session.recent?.read(owner))
    val planned=session.plan(ownerProfile,GoalPlan.request(task.toString()))
    assertEquals(original,planned.getJSONArray("conversation").toString())
    planned.getJSONArray("conversation").getJSONObject(0).put("prompt","mutated")
    val retry=session.plan(ownerProfile,WebTools.KeywordEdit("",true,false).question(task),PlanRepair.WEB_QUERY)
    assertEquals(original,retry.getJSONArray("conversation").toString())
    val observation="""{"goal":"museum entrance","sources":[]}"""
    val reviewed=session.observe(ownerProfile,JSONObject().put("input",observation))
    assertEquals(observation,reviewed.getString("input"))
    val all=reviewed.getJSONArray("conversation")
    assertEquals(goal,all.getJSONObject(all.length()-1).getString("prompt"))
    all.remove(all.length()-1)
    assertEquals(original,all.toString())
    val batch=JSONObject().put("observations",JSONArray().put(JSONObject().put("userQuestion",goal)))
    assertEquals(original,session.observe(ownerProfile,JSONObject().put("input",batch.toString()))
      .getJSONArray("conversation").toString())
    val migrated=JSONObject(ownerProfile.toString()).put("model","another")
    assertTrue(runCatching{session.observe(migrated,JSONObject().put("input",observation))}
      .exceptionOrNull() is java.util.concurrent.CancellationException)
  }

  @Test fun anOwnerReplyIsTerminalEvenWhenThePlanFormatWouldAskForAnIndex(){
    val recent=checkNotNull(RecentDialogue.capture(rows(),owner,reply=goal))
    assertTrue(recent.replyWindow>0)
    var calls=0
    val result=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,recent,goal,
      answered={calls==1}){_,_,_,_->
        calls++
        """{"tool":"chat"}"""
      }
    assertEquals(1,calls)
    assertEquals("chat",result.steps.single().tool)
  }

  @Test fun aPublicCategoryIsReadableButCannotAuthorizeAnArgument(){
    for(words in listOf("Orbit quest location","Phone Messages","邮件系统的历史")){
      val read=checkNotNull(RecentDialogue.readText(words))
      assertEquals(words,read.value)
      assertFalse(read.redacted)
      assertNull(words,RecentDialogue.safeQuestion(words))
    }
    for(secret in listOf("my location","private messages","我的电话","邮件验证码 123456","sk-abcdefghijklmno"))
      assertNull(secret,RecentDialogue.readText(secret))
  }

  @Test fun aCitedLineDoesNotDisplaceTheRestOfTheVisibleReply(){
    val hit=PublicHit("地图","https://museum.dev/map",body="入口在北门。")
    val page=PublicPage("网页","地图",listOf(hit))
    val question="Orbit quest location"
    val row=pair(question,"Quest location\n\n入口在北门。<"+hit.url+">\n最后我误把石碑写成了雕塑。\n密码 123456")
      .put("completed",false).put("receipt",true).put("device",true)
      .put("activity",RunTrace().apply{page(page)}.snapshot())
    val request=input()
    val recent=checkNotNull(RecentDialogue.project(request,JSONArray().put(row),false))
    val tools=checkNotNull(recent.read(owner))
    assertTrue(recent.quotedWeb)
    assertFalse("雕塑" in tools.toString())
    val roles=recent.conversation(owner)
    val reply=roles.getJSONObject(0)
    assertEquals(question,reply.getString("prompt"))
    val answer=reply.getString("text")
    assertTrue(answer.contains("未核实") && answer.endsWith("Quest location\n\n入口在北门。\n最后我误把石碑写成了雕塑。"))
    assertEquals(answer.indexOf("北门"),answer.lastIndexOf("北门"))
    assertFalse(answer.contains("123456") || answer.contains(hit.url))
    assertEquals(request.getJSONArray("imported").toString(),roles.toString())
    assertEquals(0,recent.conversation("other").length())
    assertFalse(recent.answeredWeb)
  }

  @Test fun aPublicQuoteHasASpeakerButNeitherADocumentHandleNorAnAction(){
    val hit=PublicHit("观测资料","https://museum.dev/guide",snippet="展厅的穹顶是蓝色的。")
    val page=PublicPage("网页","展厅",listOf(hit),reviewClosed=true,reviewSnippets=true)
    val row=pair("介绍展厅","穹顶是蓝色的。<"+hit.url+">\n访问密码 12345678")
      .put("completed",false).put("receipt",true).put("device",true)
      .put("activity",RunTrace().apply{page(page)}.snapshot())
    val previous=checkNotNull(RecentDialogue.capture(JSONArray().put(row),owner))
    val history=previous.conversation(owner)
    val item=history.getJSONObject(0)
    assertEquals(setOf("prompt","text"),item.keys().asSequence().toSet())
    assertTrue("未核实" in item.getString("text") && "蓝色" in item.getString("text"))
    for(secret in listOf("12345678",hit.url,"source_id","activity"))assertFalse(secret in history.toString())
  }

  @Test fun anOwnerCanContinueWithoutRestoringAnIsolatedOrSelectorContext(){
    val prior=checkNotNull(RecentDialogue.capture(rows(),owner))
    val history=prior.conversation(owner)
    val task=JSONObject().put("goal",goal).put("researchReference",JSONObject().put("unresolved",true))
    val profile=input().getJSONObject("provider")
    val session=TurnConversation(profile,prior,goal)
    fun plan(repair:PlanRepair?=null)=session.plan(profile,GoalPlan.request(task.toString(),repair,historyAvailable=true),repair)
    assertEquals(history.toString(),plan().getJSONArray("conversation").toString())
    for(repair in listOf(PlanRepair.REFERENCE,PlanRepair.FALLBACK))
      assertFalse(plan(repair).has("conversation"))
    task.put("recentDialogue",prior.read(owner))
    val selector=session.plan(profile,GoalPlan.request(task.toString(),canRead=true).put("selector",true))
    assertFalse(selector.has("conversation") || "The west gate" in selector.toString())
    val smaller=JSONArray().put(history.getJSONObject(history.length()-1))
    task.put("recentDialogue",smaller)
    val retry=plan(PlanRepair.FALLBACK)
    assertEquals(smaller.toString(),retry.getJSONArray("conversation").toString())
  }
}
