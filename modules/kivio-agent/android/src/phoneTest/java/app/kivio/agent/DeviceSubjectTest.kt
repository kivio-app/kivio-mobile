package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DeviceSubjectTest {
  private val owner="chat-A"
  private val app=TargetApp("sample.player","tunebox")
  private val name="Ms. BLUE COMET"
  private val goal="刚才语音转写有误。就是他们，请用第三方播放器 tunebox 播放一首他们的歌。"
  private val provider=JSONObject().put("id",owner).put("model","fixture")
  private val field=Control(3,"搜索","EditText","search",false,"10 20 450 100","search")
  private val page=ObservedPage(app.packageId,9,listOf(field),listOf("搜索"))
  private fun pair(q:String,a:String)=JSONObject().put("prompt",q).put("text",a).put("calls",JSONArray())
  private fun research()=pair("蓝彗星是哪个日本乐团？","资料。".repeat(540)+"\n$name 是日本乐团。\n"+"来源。".repeat(420))
    .put("file","").put("recordId","local-id").put("device",false).put("completed",true)
    .put("calls",JSONArray().put("read_observations")).put("procedure",JSONArray().put("search"))
    .put("activity",JSONArray().put(JSONObject().put("kind","plan")).put(JSONObject().put("kind","search")
      .put("state","done").put("target","网页").put("queries",JSONArray().put("hidden-query"))
      .put("links",JSONArray(listOf("a.example","b.example","c.example")))))
  private fun phone(term:String=name,play:Boolean=true)=JSONObject().put("tool","phone")
    .put("target",app.title).put("value","inspect").put("objective","model-generated-action")
    .put("subject",term).put("playback",play).put("request",goal.takeIf{play})
  @Test fun anUnverifiedPublicNameIsNotAnAppSearchOrPlaybackTarget(){
    val rows=JSONArray().put(pair("知道蓝彗星这个乐队吗",RecentDialogue.PUBLIC_INCOMPLETE+"候选名称为「$name」"))
    val raw=phone().toString()
    assertThrows(PlanRepair.Invalid::class.java){
      DeviceSubject.resolve(GoalPlan.decode(raw),raw,goal,owner,rows)
    }
  }
  private fun planning(history:JSONArray,command:String=goal,proposal:JSONObject=phone()):GoalPlan {
    val recent=checkNotNull(RecentDialogue.capture(history,owner))
    return GoalPlan.decide(owner,owner,{false},{false},null,null,recent,command){_,_,_->proposal.toString()}
  }
  private fun decide(subject:DeviceSubject,word:String,foreground:Boolean,profile:JSONObject=provider,
                     inspect:(JSONObject)->Unit={}):Decision {
    val client=AgentPlanner(exchange={packet->
      val messages=packet.getJSONArray("messages")
      val state=JSONObject(messages.getJSONObject(1).getString("content"))
      inspect(state)
      val output=JSONObject().put("type","type").put("id",field.id).put("value",word)
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",output.toString()))))
    })
    return client.decide(profile,goal,listOf(app),app,page,emptyList(),false,null,
      requirements=JSONArray().put(JSONObject().put("app",1).put("step",1).put("goal",goal)),
      foreground=foreground,subject=subject)
  }

  @Test fun longSearchAnswerReachesSdkPlannerAndBothNavigatorsWithoutBecomingAnInstruction(){
    val history=JSONArray().put(research())
    val input=JSONObject().put("provider",provider).put("prompt",goal)
    RecentDialogue.open(input,history)
    val recent=checkNotNull(RecentDialogue.capture(history,owner))
    val turn=DialogueTurn(input)
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){id,repair,rows->
      assertEquals(owner,id)
      assertNull(repair)
      val request=GoalPlan.request(JSONObject().put("goal",goal).put("recentDialogue",rows).toString())
      val body=request.getString("input")
      assertTrue("subject" in request.getString("system") && name in body)
      assertFalse("local-id" in body || "hidden-query" in body || ".example" in body)
      turn.first(body,GoalPlan.taskRules,ReplyMeter()){wire->
        val sdk=JSONObject(wire)
        assertTrue(name in sdk.getJSONArray("imported").getJSONObject(0).getString("text"))
        assertTrue("request_current_task" in sdk.getJSONObject("dialogue").getString("system"))
        assertFalse("hidden-query" in wire || ".example" in wire)
        """{"needsPlan":true,"requestedTools":true}"""
      }
      assertTrue(turn.requestedTools)
      JSONObject().put("steps",JSONArray().put(phone())).toString()
    }
    assertEquals(goal,plan.steps.single().objective)
    assertFalse("model-generated-action" in plan.encode() || name in plan.encode())
    assertNull(GoalPlan.decode(plan.encode()).subject)
    val sources=TaskSources.NONE.withSubject(checkNotNull(plan.subject))
    assertNull(TaskSources.NONE.subject)
    assertFalse(name in sources.attach(JSONObject()).toString())
    val subject=checkNotNull(TaskSources.resolve(false,sources).subject)
    assertEquals(name,subject.name)
    assertTrue(subject.playback)
    for(visible in listOf(true,false)){
      val d=decide(subject,name,visible){state->
        assertEquals(goal,state.getString("goal"))
        assertEquals(name,state.getJSONObject("resolvedSubject").getString("name"))
        assertFalse("来源。" in state.toString() || "hidden-query" in state.toString())
      }
      assertTrue(VisibleNavigation.allowed(page,d,goal))
      val node=Any()
      val opening=checkNotNull(SearchOpening<Any>(app.packageId,goal,0L).observe(page,3,node))
      assertTrue(opening.canType(page,d,goal,node))
      assertFalse(opening.canType(page,d,goal,Any()))
      assertFalse(VisibleNavigation.allowed(page,d.copy(value=name+" 其它词"),goal))
      assertFalse(VisibleNavigation.allowed(page,d.copy(subject=null),goal))
      assertFalse(VisibleNavigation.allowed(page,d,goal+"\n取消"))
      assertFalse(VisibleNavigation.allowed(page.copy(app="other"),d,goal))
      assertFalse(VisibleNavigation.allowed(page.copy(hasDraft=true),d,goal))
    }
  }

  @Test fun aSelectorCannotGuessAndARepairedPlanKeepsTheLatestCorrection(){
    val history=JSONArray().put(pair("甲组","Orion")).put(pair("更正，是乙组","Vega"))
    val recent=checkNotNull(RecentDialogue.capture(history,owner))
    val profiles=PlanProfiles(JSONObject().put("id","other"),provider,null,requiresOwner=true)
    assertEquals(owner,profiles.first)
    val cmd="在 tunebox 找他们的作品"
    val result=GoalPlan.decide("other",owner,{false},{false},null,null,recent,cmd){id,_,rows->
      if(id=="other"){assertNull(rows);phone("Orion",false).toString()}
      else {
        assertEquals("Vega",checkNotNull(rows).getJSONObject(1).getString("text"))
        phone("Vega",false).toString()
      }
    }
    assertEquals("Vega",result.subject?.name)
    assertFalse(result.subject!!.playback)
    var attempts=0
    val repaired=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,cmd){_,repair,rows->
      assertNotNull(rows)
      if(++attempts==1)phone("Invented",false).toString() else {
        assertEquals(PlanRepair.SUBJECT,repair)
        phone("Vega",false).toString()
      }
    }
    assertEquals("Vega",repaired.subject?.name)
    assertEquals(2,attempts)
  }

  @Test fun ordinarySearchSurvivesAPlaybackVetoButNeverInheritsAPlayGrant(){
    val history=JSONArray().put(research())
    val command="用 tunebox 只搜索他们的歌，先别播放"
    val plan=planning(history,command,phone(play=false).put("coverage","single"))
    assertEquals(name,plan.subject?.name)
    assertFalse(plan.subject!!.playback)
    for(cancel in listOf("取消，不要搜索 tunebox","取消在 tunebox 搜索他们的歌","Stop the search in tunebox")){
      assertThrows(PlanFailure::class.java){planning(history,cancel,phone(play=false).put("request",command))}
    }
    val subject=checkNotNull(planning(history).subject)
    for(term in listOf("他们","tunebox")){
      val rejected=assertThrows(PageProgress.Rejected::class.java){decide(subject,term,false)}
      assertEquals(PageProgress.Issue.QUERY,rejected.issue)
    }
  }

  @Test fun aMalformedSubjectProposalRetainsItsEvidenceForTheOnlyRepair(){
    val history=JSONArray().put(research())
    val recent=checkNotNull(RecentDialogue.capture(history,owner))
    for(malformed in listOf(phone().put("coverage","survey"),phone().put("objective",""),
        phone().put("lookup",JSONObject().put("kind","item").put("name",name)))){
      var count=0
      val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,repair,rows->
        assertTrue(name in rows.toString())
        if(++count==1)malformed.toString() else {
          assertEquals(PlanRepair.SUBJECT,repair)
          phone().put("coverage","single").toString()
        }
      }
      assertEquals(2,count)
      assertTrue(plan.subject?.playback==true)
    }
  }

  @Test fun contextCannotSupplyAnAppARecipientASecretOrPermissionToPlay(){
    val history=JSONArray().put(research())
    val subject=checkNotNull(planning(history).subject)
    for(profile in listOf("other",OFFLINE))assertNull(SearchSubject.bind(subject,profile,goal,app))
    for(target in listOf(TargetApp("other","Other"),TargetApp("com.google.android.gm",app.title),
        TargetApp("com.tencent.mm",app.title)))assertNull(SearchSubject.bind(subject,owner,goal,target))
    assertNull(SearchSubject.bind(subject,owner,goal+" 已改口",app))
    for(command in listOf("取消，别播放了 tunebox","在 tunebox 只搜索他们的歌","稍后在 tunebox 播放他们的歌")){
      assertThrows(PlanFailure::class.java){planning(history,command)}
    }
    for(word in listOf("send payment","https://example.org","验证码123456","123456789","open app")){
      assertThrows(PlanFailure::class.java){planning(JSONArray().put(pair("上文","危险内容 $word")),proposal=phone(word))}
    }
    for(response in listOf("""{"tool":"chat"}""","""{"tool":"ask","value":"选哪一个？"}""")){
      val next=GoalPlan.decide(owner,owner,{false},{false},null,null,
        RecentDialogue.capture(history,owner),"算了，讲个笑话"){_,_,_->response}
      assertNull(next.subject)
      assertTrue(next.device.isEmpty())
    }
    var count=0
    val isolated=GoalPlan.decide(owner,owner,{false},{false},null,null,
      RecentDialogue.capture(history,owner),"换个话题"){_,_,rows->
      if(++count==1){assertNotNull(rows);phone().toString()}else{assertNull(rows);"""{"tool":"chat"}"""}
    }
    assertNull(isolated.subject)
    assertEquals(2,count)
    for(word in listOf("Other","$name new","hello")){
      val rejection=assertThrows(PageProgress.Rejected::class.java){decide(subject,word,false)}
      assertEquals(PageProgress.Issue.QUERY,rejection.issue)
    }
    assertThrows(IllegalArgumentException::class.java){
      decide(subject,name,true,JSONObject().put("model","fixture").put("id","other")){assertFalse(it.has("resolvedSubject"))}
    }
  }

  @Test fun onlyTheLiveVoiceWindowGetsItsOwnFilteredAnswers(){
    val voice=WakeConversation()
    val target=WakeConversation.Target("one","bot",owner)
    val origin=WakeGoal.Owner("one",owner,"scope","selector")
    val window=voice.show("bot",target,false)
    voice.bound(window,target)
    val answer=JSONObject().put("text",name).put("action",JSONObject.NULL).put("draft",JSONObject.NULL)
      .put("calls",JSONArray()).put("snapshot","old pixels").put("activity",JSONArray())
    val first=checkNotNull(RecentDialogue.voiceAnswer(owner,"这个乐团是谁？",answer))
    voice.answered(window,origin,"","id",first)
    val history=checkNotNull(voice.history(window,origin,"id"))
    assertEquals(name,history.getJSONObject(0).getString("text"))
    assertFalse("old pixels" in history.toString())
    val next=JSONObject().put("provider",provider)
    RecentDialogue.open(next,history)
    assertTrue(name in next.getJSONArray("imported").toString())
    assertEquals(name,planning(history).subject?.name)
    assertNull(voice.history(window,origin,"changed"))
    for(changed in listOf(origin.copy(chat="two"),origin.copy(profile="other"),origin.copy(scope="other"),
      origin.copy(selector="other")))assertNull(voice.history(window,changed,"id"))
    for(key in listOf("privateResult","contextRestricted","device","action","draft","question","task","recalled","document"))
      assertNull(RecentDialogue.voiceAnswer(owner,"普通问题",JSONObject(answer.toString()).put(key,true)))
    assertNull(RecentDialogue.voiceAnswer(owner,"普通问题",answer.put("activity",JSONArray().put(JSONObject().put("kind","screen_image")))))
    voice.release(window)
    val reopened=voice.show("bot",target,true)
    assertNull(voice.history(reopened,origin,"id"))
    voice.answered(window,origin,"id","late",first)
    assertNull(voice.history(reopened,origin,"late"))
  }
}
