package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** The boundary is the SDK's inert proposal, before Android has a GoalPlan. */
class AgentReadFlowTest {
  private val publicGoal="上网查博物馆官网，主馆哪天开放？附来源。"
  private val deviceGoal="打开手机的笔记应用，只列出底部栏目的名称，不要新增或更改。"
  private val web="""{"tool":"search_web","site":"beacon.org","query":"Beacon museum opening date","objective":"核实开馆时间"}"""
  private val read="""{"tool":"phone","target":"Notebook","value":"inspect","objective":"只列出底部栏目的名称"}"""

  private fun propose(goal:String,vararg actions:String,controls:Boolean=true):String?{
    val input=JSONObject().put("prompt",goal).put("instructions","").put("context",JSONObject())
      .put("provider",JSONObject().put("id","owner"))
    val packet=JSONObject().put("goal",goal).put("appControl",controls)
    val reply=JSONObject().put("steps",JSONArray(actions.map{JSONObject(it)}))
    var calls=0
    val raw=DialogueTurn(input).first(packet.toString(),"",ReplyMeter(),owner=true){wire->
      calls++
      val sent=JSONObject(wire)
      assertEquals(goal,sent.getString("prompt"))
      val guide=sent.getJSONObject("dialogue").getString("system")
      assertEquals(controls,"inspect" in guide)
      assertTrue("search_web" in guide)
      JSONObject().put("proposal",reply.toString()).toString()
    }
    assertEquals(1,calls)
    return raw
  }

  @Test fun firstCallPreservesIndependentGoalsInEitherOrder(){
    for((goal,actions) in listOf((publicGoal+deviceGoal) to listOf(web,read),
        (deviceGoal+publicGoal) to listOf(read,web))){
      val proposal=propose(goal,*actions.toTypedArray())
      assertNotNull("a valid read batch must not be discarded",proposal)
      val plan=GoalPlan.decode(proposal!!)
      assertEquals("Notebook",plan.device.single().target)
      val query=TaskResearch.queries(plan,goal,true).single()
      assertTrue(query.siteAllowed())
      assertTrue(query.canSwitchIndex)
      assertFalse(query.text.contains("Notebook") || query.text.contains("栏目"))
    }
  }

  @Test fun deviceNameTranslationDoesNotChangeWebAccess(){
    val plan=GoalPlan.decode("""{"steps":[$web,$read]}""")
    val qs=listOf(deviceGoal,deviceGoal.replace("笔记","Notebook")).map{
      TaskResearch.queries(plan,publicGoal+it,true).single()
    }
    assertTrue(qs.all{it.siteAllowed()})
    assertEquals(qs.first().text,qs.last().text)
  }

  @Test fun capabilityOwnershipSurvivesATranslatedOrParaphrasedRead(){
    val input=listOf("calendar" to "日历","clock" to "时钟","notes" to "笔记","weather" to "天气")
    for((target,local) in input){
      val inspect=GoalStep("phone",target,"inspect","List the controls, read only")
      val plan=GoalPlan(listOf(GoalPlan.decode(web).steps.single(),inspect))
      val scope=publicGoal+"再打开手机的"+local+"应用，只列出底部导航从左到右的栏目名，不要新增或更改。"
      assertTrue(local,TaskResearch.queries(plan,scope,true).single().siteAllowed())
      assertFalse(local,TaskResearch.queries(plan,scope+"不要使用这个网站。",true).single().siteAllowed())
      assertFalse(local,TaskResearch.queries(plan,scope+"不要联网。",true).single().siteAllowed())
    }
  }

  @Test fun aBlockedPartialProposalGoesBackToTheOwnerBeforeExecution(){
    assertNull(propose(publicGoal+deviceGoal,web))
    assertNotNull(propose(publicGoal,web))
  }

  @Test fun aRestrictionIsNotAnAnchorAndAnUnrelatedReadCannotClearIt(){
    for(objective in listOf("不要使用其他材料","读取另外一页","列出底部")){
      val inspection=JSONObject(read).put("objective",objective)
      val plan=GoalPlan.decode("""{"steps":[$web,$inspection]}""")
      val prompt=publicGoal+"打开手机的笔记应用，只列出底部栏目的名称，不要使用其他材料。"
      assertTrue(objective,TaskResearch.queries(plan,prompt,true).single().siteDenied)
    }
  }

  @Test fun onlyTheOriginalTurnCanClaimItsPreparedQueriesOnce(){
    val goal=publicGoal+deviceGoal
    val plan=GoalPlan.decode(propose(goal,read,web)!!)
    val restored=GoalPlan.decode(plan.encode())
    val prepared=TaskResearch.Prepared.create(plan,goal)!!
    assertTrue(prepared.waiting.deferred)
    assertFalse(prepared.waiting.attach(JSONObject()).toString().contains(goal))
    val query=prepared.claim(restored,goal)!!.single()
    assertTrue(query.siteAllowed())
    assertEquals("beacon.org",query.requiredSite)
    assertNull(prepared.claim(restored,goal))
    val stale=TaskResearch.Prepared.create(plan,goal)!!
    assertNull(stale.claim(restored,goal+"不要联网"))
    assertNull(stale.claim(restored,goal))
    val replaced=GoalPlan.decode(plan.encode().replace("beacon.org","new.org"))
    assertNull(TaskResearch.Prepared.create(plan,goal)!!.claim(replaced,goal))
    assertNull(TaskResearch.Prepared.create(GoalPlan(plan.device),goal))
  }

  @Test fun compactReadsCannotEnableDisabledCapabilitiesOrCarryEffects(){
    val goal=publicGoal+deviceGoal
    assertNull(propose(goal,web,read,controls=false))
    assertNotNull(propose(publicGoal,web,controls=false))
    for(extra in listOf("playback","delivery","machine","lookup","approved")){
      assertNull(extra,propose(goal,web,JSONObject(read).put(extra,true).toString()))
    }
    for(tool in listOf("computer","generate_image","message","timer","remember")){
      assertNull(tool,propose(goal,read,JSONObject().put("tool",tool).toString()))
    }
  }

  @Test fun readingDoesNotGrantAnotherToolOrRelaxSourceLimits(){
    val plan=GoalPlan.decode("""{"steps":[$web,$read]}""")
    for(ban in listOf("不要上网。","不要用这个网站。","不要从官网找。","只在应用内查。","不要用其他来源。","Do not search the web.")){
      assertFalse(ban,TaskResearch.queries(plan,publicGoal+deviceGoal+ban,true).single().siteAllowed())
    }
    val parties=listOf("""{"tool":"request_current_task"}""","""{"tool":"message","target":"Somebody"}""",
      read.replace("inspect","open"),read.replace("inspect","send"))
    for(other in parties)assertNull(propose(publicGoal+deviceGoal,web,other))
  }
}
