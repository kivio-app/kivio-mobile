package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContextualToolTurnTest {
  private val owner="normal"
  private val apps=listOf("sample.catalog" to "IndexBox","sample.atlas" to "AtlasView")
  private val data=JSONArray().put(JSONObject().put("prompt","先列出 Wind River 和 Moon Valley")
    .put("text","甲 Moon Valley — Cedar Tree\n乙 Wind River — Blue Ridge")
    .put("calls",JSONArray()).put("device",false))

  private fun run(goal:String,history:JSONArray=data,other:()->String={error("unexpected tool expansion")},
                  reply:(JSONObject)->String):GoalPlan {
    val recent=checkNotNull(RecentDialogue.capture(history,owner,reply=goal))
    val scope=checkNotNull(DeviceSubject.Route.bind(owner,goal,null,apps){error("no implicit app")})
    return GoalPlan.decideWithEdits(owner,owner,{false},{true},null,null,recent,goal,
      {issue,rows->scope.propose(rows,recent,issue){_,packet->reply(JSONObject(packet))}}
    ){_,_,_,_->other()}
  }

  @Test fun anOrderedReadCanOnlyFinishOnTheDestination(){
    val goal="在 IndexBox 先打开甲的详情，再找乙，只核对乙的开放时间"
    val plan=run(goal){"""{"path":["Moon Valley","Wind River"]}"""}
    val app=TargetApp(apps.first().first,apps.first().second)
    val first=checkNotNull(SearchSubject.bind(checkNotNull(plan.subject),owner,goal,app))
    assertTrue(first.intermediate)
    assertTrue(first.matches(app.packageId,goal,"Moon Valley"))
    assertFalse(first.matches(app.packageId,goal,"Wind River"))
    fun page(name:String,time:String)=ObservedPage(app.packageId,11,emptyList(),listOf(name,time),
      detailLabels=setOf(name,time))
    val a=page("Moon Valley","09:00")
    val b=page("Wind River","11:30")
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,goal)),target=first)
    proof.observe(app,a)
    assertTrue(proof.references(app,a,emptyList()).isEmpty())
    proof.accept(app,a,a,listOf(TaskEvidence.Claim(1,"09:00")))
    assertEquals(0,proof.count)
    for(bad in listOf(a.copy(window=12),b,a.copy(lookupEcho="Moon Valley"),
        a.copy(entries=setOf("Moon Valley")),a.copy(blocked=true),a.copy(hasDraft=true))){
      assertNull(proof.advanceVisit(first,a,bad))
    }
    val last=checkNotNull(proof.advanceVisit(first,a,a))
    assertFalse(last.intermediate)
    assertFalse(last.sameRequest(first))
    assertNull(proof.advanceVisit(first,a,a))
    assertTrue(last.matches(app.packageId,goal,"Wind River"))
    assertFalse(last.matches(app.packageId,goal,"Moon Valley"))
    proof.accept(app,a,a,listOf(TaskEvidence.Claim(1,"09:00")))
    proof.accept(app,b,b,listOf(TaskEvidence.Claim(1,"09:00")))
    assertEquals(0,proof.count)
    val ref=proof.references(app,b,emptyList()).single{it.quote=="11:30"}
    proof.accept(app,b,b,listOf(ref))
    assertEquals(1,proof.count)
  }

  @Test fun orderedReadRejectsInventedVisitsCyclesAndMixedActions(){
    for(bad in listOf("""{"path":["Invented Terminal","Wind River"]}""",
        """{"path":["Wind River","Wind River"]}""","""{"path":["Moon Valley"]}""",
        """{"path":["Moon Valley","Wind River"],"playback":true}""")){
      assertThrows(PlanFailure::class.java){run("在 IndexBox 从甲到乙查一下"){bad}}
    }
  }

  @Test fun scopeIsIndependentOfVerbsAndTheModelMayDecline(){
    for((id,label) in apps)for(goal in listOf(
        "换到 $label，核对乙那一项，不要播放",
        "在 $label 里面，第二条还有吗？",
        "Is the latter listed in $label? Only check the result.",
        "$label で後者の情報を確認して")){
      var count=0
      val plan=run(goal){packet->
        assertEquals(goal,packet.getString("goal"))
        assertEquals(label,packet.getString("app"))
        assertFalse(id in packet.toString())
        assertTrue("Moon Valley" in packet.getJSONArray("recentDialogue").toString())
        count++
        """{"find":"Wind River","by":"Blue Ridge"}"""
      }
      val subject=checkNotNull(plan.subject)
      assertEquals("Wind River",subject.name)
      assertEquals("Blue Ridge",subject.creator)
      assertFalse(subject.playback)
      assertEquals(goal,plan.steps.single().objective)
      assertEquals("single",plan.steps.single().coverage)
      assertSame(plan,PublicScope.resolve(plan,goal,{true}){error("second scope call")})
      val app=TargetApp(id,label)
      val binding=checkNotNull(SearchSubject.bind(subject,owner,goal,app))
      assertNull(SearchSubject.bind(subject,owner,goal+" changed",app))
      assertNull(SearchSubject.bind(subject,owner,goal,app.copy(packageId="other")))
      assertEquals("Blue Ridge",binding.alternate())
      assertEquals(1,count)
    }
    val discuss=run("分析一下 IndexBox 这个名称的构词",other={"""{"tool":"chat"}"""}){"""{"other":true}"""}
    assertNull(discuss.subject)
    assertEquals("chat",discuss.steps.single().tool)
  }

  @Test fun keepTheOriginalRowsAndStatusAcrossARejectedChoice(){
    val prompt="到 IndexBox 核对甲的作品，保持只读"
    val previous=run(prompt){"""{"find":"Moon Valley"}"""}
    val receipt=JSONObject().put("prompt",prompt).put("device",true).put("task","private-key")
      .put("text","private-report").put("reported",true).put("completed",false)
      .put("activity",JSONArray().put(JSONObject().put("kind","nodes").put("target","private-label")))
    RecentDialogue.markLookup(receipt,owner,prompt,previous.subject,GoalPlan.decode(previous.encode()))
    assertTrue(receipt.has("lookupRequestOwner"))
    val history=JSONArray(data.toString()).put(receipt)
    for(done in listOf(false,true)){
      receipt.put("completed",done)
      var before=""
      var attempts=0
      val goal="那就改查乙，在 IndexBox 核对一下作者，别播放"
      val plan=run(goal,history){packet->
        assertEquals(goal,packet.getString("goal"))
        val rows=packet.getJSONArray("recentDialogue")
        assertEquals(2,rows.length())
        assertEquals(prompt,rows.getJSONObject(1).getString("prompt"))
        assertEquals(!done,"未完成" in rows.getJSONObject(1).getString("text"))
        assertFalse("private-" in packet.toString() || "Fabricated" in packet.toString())
        if(attempts++==0){
          before=rows.toString()
          """{"find":"Fabricated"}"""
        }else{
          assertEquals(before,rows.toString())
          assertEquals("SOURCE",packet.getJSONObject("validation").getString("code"))
          assertFalse(packet.getJSONObject("validation").getBoolean("executed"))
          """{"find":"Wind River","by":"Blue Ridge"}"""
        }
      }
      assertEquals(2,attempts)
      assertEquals("Wind River",plan.subject?.name)
      assertFalse(plan.subject!!.playback)
    }
  }

  @Test fun lostConnectionAndBadSelectionDoNotConsumeEachOthersRecovery(){
    val goal="在 AtlasView 只核实第二项的详细信息"
    for(disconnect in 1..2){
      var calls=0
      val codes=mutableListOf<String?>()
      val plan=run(goal){packet->
        assertEquals(goal,packet.getString("goal"))
        assertEquals("AtlasView",packet.getString("app"))
        assertTrue("Wind River" in packet.getJSONArray("recentDialogue").toString())
        codes.add(packet.optJSONObject("validation")?.getString("code"))
        when(++calls){
          disconnect->throw PlanFailure("network")
          3->"""{"detail":"Wind River"}"""
          else->"""{"find":"Wind River","unexpected":true}"""
        }
      }
      assertEquals(listOf(null,if(disconnect==1)"RETRY" else "SHAPE","SHAPE"),codes)
      assertEquals("Wind River",plan.subject?.name)
      assertFalse(plan.subject!!.playback)
    }
  }

  @Test fun reconnectCannotLoopOrUnlockAGeneralToolAfterAnotherRejection(){
    val goal="在 IndexBox 查看乙"
    for(disconnections in listOf(setOf(1,2),setOf(1),setOf(2,3))){
      var calls=0
      assertThrows(PlanFailure::class.java){
        run(goal){if(++calls in disconnections)throw PlanFailure("network") else """{"find":false}"""}
      }
      assertEquals(if(1 in disconnections && 2 in disconnections)2 else 3,calls)
    }
  }

  @Test fun invalidOrInterruptedSelectionsStayInTheSameScopeAndBudget(){
    val goal="在 AtlasView 核对第二项，不要播放"
    for(code in listOf("SHAPE","ACTION","RETRY","CREATOR","EMPTY")){
      var attempts=0
      val result=run(goal){packet->
        if(attempts++==0)when(code){
          "EMPTY"->throw PlanFailure("empty")
          "SHAPE"->"""{"find":"Wind River","extra":"ignored"}"""
          "ACTION"->"""{"artist":"Wind River"}"""
          "CREATOR"->"""{"find":"Wind River","by":false}"""
          else->throw PlanFailure("network")
        }else{
          assertEquals(code,packet.getJSONObject("validation").getString("code"))
          """{"find":"Wind River"}"""
        }
      }
      assertEquals(2,attempts)
      assertFalse(result.subject!!.playback)
    }
    var attempts=0
    assertThrows(PlanFailure::class.java){
      run(goal){attempts++;"""{"artist":"Moon Valley"}"""}
    }
    assertEquals(2,attempts)
    assertThrows(PlanFailure::class.java){
      run("取消在 AtlasView 的操作"){"""{"artist":"Wind River","request":"$goal"}"""}
    }
  }

  @Test fun repairReusesOnlyChecksFromTheSameTurnAndProfile(){
    val bank=AgentContext.TurnChecks()
    val query="""{"tool":"find_apps","apps":["IndexBox"]}"""
    val checks=bank.forAttempt(owner,true,2){AgentContext.Discovery(2)}
    assertTrue(checks.inspect(query){it})
    val same=bank.forAttempt(owner,true,1){error("reset budget")}
    assertFalse(same.inspect(query){error("duplicate check")})
    val input=JSONObject(same.resume("""{"goal":"original"}"""))
    assertTrue("IndexBox" in input.getJSONArray("appChecks").toString())
    assertEquals(1,input.getInt("remainingAppChecks"))
    assertEquals("original",input.getString("goal"))
    for((profile,history) in listOf(owner to false,"unrelated" to false)){
      val isolated=bank.forAttempt(profile,history,1){AgentContext.Discovery(1)}
      assertFalse("IndexBox" in isolated.resume("{}"))
      assertTrue(isolated.inspect(query){emptyList()})
    }
  }
}
