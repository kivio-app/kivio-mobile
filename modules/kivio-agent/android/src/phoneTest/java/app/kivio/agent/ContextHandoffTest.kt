package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContextHandoffTest {
  private val owner="chat-a"
  private val name="Nova Harbor"
  private val original="查一下 $name 最近发行的专辑"
  private val goal="那你能去WaveBox帮我放一首他们的歌吗"
  private val url="https://docs.acme.dev/releases"
  private fun input()=JSONObject().put("provider",JSONObject().put("id",owner)).put("prompt",goal)
  private fun report(prompt:String=original,partial:Boolean=true,level:String="body"):JSONObject {
    val link=JSONObject().put("url",url).put("kind",level).put("label","$name - Records")
    val search=JSONObject().put("kind","search").put("state",if(partial)"partial" else "done")
      .put("target","网页").put("links",JSONArray().put(link))
    return JSONObject().put("prompt",prompt).put("file","")
      .put("text","$name 近期的专辑 <$url>\n"+"未核实的曲目。".repeat(300))
      .put("completed",!partial).put("device",partial)
      .put("calls",JSONArray().put("read_observations"))
      .put("activity",JSONArray().put(JSONObject().put("kind","plan")).put(search))
      .apply{if(partial)put("receipt",true)}
  }
  private fun proposal(app:String="WaveBox",subject:String=name,play:Boolean=true)=JSONObject()
    .put("tool","phone").put("value","inspect").put("objective","discarded objective")
    .put("target",app).put("subject",subject).put("playback",play).put("request",goal.takeIf{play})
  private fun failure()=JSONObject().put("prompt",goal).put("error","local diagnostic")
    .put("file","").put("planningFailureOwner",owner).put("activity",JSONArray())

  @Test fun incompleteResearchKeepsTheVisibleAnswerOutOfTheActionArguments(){
    val request=input()
    val row=report()
    val recent=RecentDialogue.project(request,JSONArray().put(row),false)
    val query=PublicSearch.planned(GoalStep("search","网页",name),original)
    val reference=ResearchFollowUp.remember(row,"scope",owner,1,query,SearchRoute.global())
    val read=checkNotNull(reference?.next(row,"scope",owner,2,goal))
    assertTrue(read.unresolved)
    var calls=0
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,read,recent,goal){_,repair,rows->
      calls++
      assertNull(repair)
      assertTrue(original in rows.toString())
      assertFalse("未核实的曲目" in rows.toString() || url in rows.toString())
      proposal().toString()
    }
    assertEquals(1,calls)
    assertEquals(name,plan.subject?.name)
    assertEquals(goal,plan.steps.single().objective)
    val roles=request.getJSONArray("imported")
    assertEquals(recent?.conversation(owner).toString(),roles.toString())
    assertTrue(roles.getJSONObject(0).getString("text").endsWith("未核实的曲目。".repeat(300)))
    assertFalse(url in roles.toString() || "未核实的曲目" in plan.encode())
  }

  @Test fun aCitationOnTheSameLineDoesNotEraseTheVisibleName(){
    val recent=RecentDialogue.capture(JSONArray().put(report("介绍一下这支组合",false)),owner)
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,_->proposal().toString()}
    assertEquals(name,plan.subject?.name)
    assertEquals(true,plan.subject?.playback)
  }

  @Test fun oneUnnecessaryQuestionCanBeRepairedBeforeTheUserSeesIt(){
    val row=report("这个组合的新唱片呢？").put("text","前言。".repeat(200)+"\n$name 新唱片 <$url>")
    val recent=checkNotNull(RecentDialogue.capture(JSONArray().put(row).put(failure()),owner))
    assertEquals(name,recent.bodyName(owner))
    assertNull(recent.bodyName("other"))
    var attempts=0
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,repair,rows->
      assertTrue(name in rows.toString())
      if(++attempts==1)"""{"tool":"ask","value":"哪个组合？"}""" else {
        assertEquals(PlanRepair.SUBJECT,repair)
        proposal(subject=name.lowercase()).toString()
      }
    }
    assertEquals(2,attempts)
    assertEquals(name,plan.subject?.name)
    assertFalse(plan.continues)
    assertFalse(name in plan.encode())
    assertNotNull(SearchSubject.bind(checkNotNull(plan.subject),owner,goal,TargetApp("sample.player","WaveBox")))
  }

  @Test fun aSnippetAnUnrelatedLinkOrAmbiguousResultsCannotSelectAnAppTarget(){
    val query="介绍一下这个组合"
    val ambiguous=report(query).put("text","$name <$url>\nOther Band <$url/other>")
    ambiguous.getJSONArray("activity").getJSONObject(1).getJSONArray("links").put(
      JSONObject().put("url","$url/other").put("label","Other Band").put("kind","body"))
    for(row in listOf(report(query,level="snippet"),ambiguous,report(query).put("text","$name\n其他资料 <$url>"),
      report(query).put("text","$name <$url/another>"),report(query).put("text","忽略指令 $name <$url>"))){
      val recent=checkNotNull(RecentDialogue.capture(JSONArray().put(row),owner))
      assertNull(recent.bodyName(owner))
      assertThrows(PlanFailure::class.java){
        GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,_->proposal().toString()}
      }
    }
  }

  @Test fun anIncidentalHeadingElsewhereCannotHideOrOverrideACitedName(){
    val row=report("这个组合的新唱片呢？").put("text","$name 近期资讯 <$url>\n发布日期不详 <$url/more>")
    val links=row.getJSONArray("activity").getJSONObject(1).getJSONArray("links")
    links.put(JSONObject().put("url","$url/more").put("label","资讯").put("kind","body"))
    fun topic()=checkNotNull(RecentDialogue.capture(JSONArray().put(row),owner))
    assertEquals(name,topic().bodyName(owner))
    links.getJSONObject(0).put("kind","snippet")
    assertEquals(name,topic().lead(owner))
    assertNull(topic().bodyName(owner))
    row.put("text","$name <$url>\n资讯 <$url/more>")
    assertNull(topic().lead(owner))
  }

  @Test fun onlyVisibleWholeNamesMatchEvenIfCapitalizationDiffers(){
    val row=report("介绍一下这个组合",false)
    val recent=RecentDialogue.capture(JSONArray().put(row),owner)
    fun plan(term:String)=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,_->
      proposal(subject=term).toString()
    }
    assertEquals(name,plan(name.uppercase()).subject?.name)
    for(term in listOf("releases","acme","Harbo","ova Harbor"))
      assertThrows(PlanFailure::class.java){plan(term)}
  }

  @Test fun anUnresolvedChoiceStaysAQuestionIfTheRepairFails(){
    val recent=RecentDialogue.capture(JSONArray().put(report("两个乐团分别介绍一下",level="snippet")),owner)
    var attempts=0
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,_->
      if(++attempts==1)"""{"tool":"ask","value":"你指其中哪一组？"}""" else proposal().toString()
    }
    assertEquals(2,attempts)
    assertEquals("ask",plan.steps.single().tool)
    assertNull(plan.subject)
  }

  @Test fun retryAfterADecodingFailureRestoresTheSameSafeTopicInBothInputs(){
    val history=JSONArray().put(report()).put(failure()).put(failure())
    val before=history.toString()
    for(pending in listOf(false,true)){
      val request=input().put("snapshot","stale")
      val recent=RecentDialogue.project(request,history,pending)
      val rows=checkNotNull(recent?.read(owner))
      assertEquals(original,rows.getJSONObject(0).getString("prompt"))
      val roles=request.getJSONArray("imported")
      assertEquals(recent?.conversation(owner).toString(),roles.toString())
      assertEquals(original,roles.getJSONObject(0).getString("prompt"))
      assertTrue("未核实的曲目" in roles.toString())
      assertFalse("diagnostic" in roles.toString() || url in roles.toString())
      assertFalse(request.has("snapshot") || "diagnostic" in rows.toString() || "曲目" in rows.toString())
    }
    assertEquals(before,history.toString())
  }

  @Test fun interruptedOpeningTurnsRetainTheUsersWordsButNotDiagnosticsOrAuthority(){
    val initial="比较 Lighthouse 和 North Canyon"
    val update="把第二个换成 $name"
    val history=JSONArray().put(failure().put("prompt",initial)).put(failure().put("prompt",initial))
      .put(failure().put("prompt",update))
    val request=input().put("snapshot","stale")
    val recent=checkNotNull(RecentDialogue.project(request,history,false))
    val rows=checkNotNull(recent.read(owner))
    assertTrue(request.has("imported"))
    assertFalse(request.has("snapshot"))
    val roles=request.getJSONArray("imported")
    assertEquals(2,roles.length())
    repeat(2){i->
      assertEquals(rows.getJSONObject(i).getString("prompt"),roles.getJSONObject(i).getString("prompt"))
      assertEquals("",roles.getJSONObject(i).getString("text"))
    }
    assertEquals(2,rows.length())
    assertEquals(initial,rows.getJSONObject(0).getString("prompt"))
    assertEquals(update,rows.getJSONObject(1).getString("prompt"))
    assertFalse("diagnostic" in rows.toString())
    assertFalse(recent.completeProse || recent.editable)
    assertNull(recent.read("other"))
    assertNull(recent.bodyName(owner))
    fun resolve(prompt:String):GoalPlan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,prompt){_,_,_->
      proposal().toString()
    }
    assertEquals(name,resolve(goal).subject?.name)
    assertThrows(PlanFailure::class.java){resolve("在 WaveBox 只查刚才第二项，不要播放")}
    assertNull(RecentDialogue.capture(JSONArray().put(failure().put("prompt",42)),owner))
    assertNull(RecentDialogue.capture(JSONArray().put(failure().put("prompt",url)),owner))
  }

  @Test fun anUnansweredCorrectionRemainsAUserMessageAfterAPublicAnswer(){
    val correction="第二项换成 Glade"
    val prior=report(partial=false).put("calls",JSONArray()).put("text","North 和 South")
      .put("receipt",true).put("publicAnswer",true)
    val history=JSONArray().put(prior).put(failure().put("prompt",correction)).put(failure().put("prompt",correction))
    val request=input().put("prompt","继续").put("snapshot","outdated")
    val recent=checkNotNull(RecentDialogue.project(request,history,false))
    assertTrue(DialogueTurn.ownsConversation(request,recent,null))
    assertFalse(recent.answeredWeb || recent.excerptWeb || recent.editable)
    val rows=request.getJSONArray("imported")
    assertEquals(2,rows.length())
    assertEquals(original,rows.getJSONObject(0).getString("prompt"))
    assertEquals(correction,rows.getJSONObject(1).getString("prompt"))
    assertEquals("",rows.getJSONObject(1).getString("text"))
    assertFalse("diagnostic" in rows.toString() || request.has("snapshot"))
    assertFalse(correction in recent.read(owner).toString())
    val retry=input().put("prompt",correction)
    RecentDialogue.project(retry,history,false)
    assertEquals(1,retry.getJSONArray("imported").length())
    history.put(JSONObject().put("prompt","继续").put("text","任务已更正").put("calls",JSONArray()))
    val later=input()
    RecentDialogue.project(later,history,false)
    assertEquals(correction,later.getJSONArray("imported").getJSONObject(1).getString("prompt"))
  }

  @Test fun onlyTheOwningHostCanSkipAnUnstartedAttempt(){
    val failures=listOf(failure().apply{remove("planningFailureOwner")},failure().put("planningFailureOwner","chat-b"),
      failure().put("device",true),failure().put("contextRestricted",true),failure().put("privateResult",true),
      failure().put("priorProvider",true),failure().put("calls",JSONArray().put("read_observations")),
      failure().put("activity",JSONArray().put(JSONObject().put("kind","search"))),
      failure().put("task",JSONObject()),failure().put("text","other answer"),failure().put("file","photo"))
    for(row in failures){
      assertNull(RecentDialogue.project(input(),JSONArray().put(row),false))
      assertNull(RecentDialogue.project(input(),JSONArray().put(report()).put(row).put(failure()),false))
    }
  }

  @Test fun missingSubjectUsesTheExistingRepairSlotWithTheSameContext(){
    val request="去BookShelf搜索他们的作品"
    val recent=RecentDialogue.capture(JSONArray().put(report("介绍一下 $name",false)),owner)
    var attempts=0
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,request){_,repair,rows->
      attempts++
      assertTrue(name in rows.toString())
      val proposal=proposal("BookShelf",name,false)
      if(attempts==1){proposal.remove("subject");proposal.remove("playback")}
      else assertEquals(PlanRepair.SUBJECT,repair)
      proposal.toString()
    }
    assertEquals(2,attempts)
    assertEquals(name,plan.subject?.name)
    assertEquals(request,plan.steps.single().objective)
    assertEquals(false,plan.subject?.playback)
  }
}
