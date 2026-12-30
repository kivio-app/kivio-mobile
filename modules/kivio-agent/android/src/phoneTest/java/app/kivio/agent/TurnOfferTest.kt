package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TurnOfferTest {
  private val query="""{"tool":"search","target":"网页","value":"public timetable","requireBody":true}"""
  private val read="""{"tool":"phone","value":"inspect","target":"Transit","objective":"verify the last service"}"""
  private fun packet()=JSONObject().put("goal","核对末班车与公告").put("appControl",true)
  private fun offer(packet:JSONObject,proposal:String,check:(JSONObject)->Unit={}):String?{
    val owner=JSONObject().put("prompt",packet.getString("goal")).put("provider",JSONObject().put("id","owner"))
    return DialogueTurn(owner,pause=ToolPause()).first(packet.toString(),"",ReplyMeter(),owner=true){
      check(JSONObject(it).getJSONObject("dialogue"))
      JSONObject().put("proposal",proposal).toString()
    }
  }

  @Test fun bothToolMenusExplainTheSameDisplayAndKeepItThroughScopeReview(){
    val apps=listOf(TargetApp("org.example.transit","Transit"))
    val step=JSONObject(read).put("surface","background")
    val proposal=JSONObject().put("steps",JSONArray().put(step)).toString()
    val raw=offer(packet(),proposal){mode->
      val compact=mode.getString("system")
      for(menu in listOf(compact,GoalPlan.taskRules)){
        assertTrue("background must name the separate display","副屏" in menu && "background" in menu)
        assertTrue("visible must name the primary display","主屏" in menu && "visible" in menu)
      }
    }
    val plan=PublicScope.resolve(GoalPlan.decode(checkNotNull(raw)),"核对公告",{true}){
      """{"coverage":["single"]}"""
    }
    fun direct(setup:SetupStep)=DeviceRoute.direct("核对公告",plan,apps,setup,
      SetupStep.READY,ScreenSharing("model","once"),preference="visible")
    assertNull(direct(SetupStep.READY))
    assertFalse(checkNotNull(direct(SetupStep.GET_SERVICE)).toString().contains("在主屏执行"))
  }

  @Test fun checkedReadMetadataReachesTheExecutorWithoutASecondPlannerOrScopeCall(){
    for(mode in listOf("single","survey"))for(surface in listOf("visible","background")){
      val app=JSONObject(read).put("coverage",mode).put("surface",surface)
      val steps=if(mode=="single")listOf(app,JSONObject(query)) else listOf(JSONObject(query),app)
      val proposal=JSONObject().put("steps",JSONArray(steps)).put("continues",false).toString()
      var decisions=0
      val plan=GoalPlan.decide("owner","owner",{false}){_,_->
        decisions++
        offer(packet(),proposal)?:proposal.also{decisions++}
      }
      val scoped=PublicScope.resolve(plan,"核对末班车与公告",{true}){decisions++;error("scope already supplied")}
      assertEquals(surface,scoped.device.single().surface)
      assertEquals(mode,scoped.device.single().coverage)
      assertTrue(scoped.steps.single{it.tool=="search"}.requireBody)
      assertEquals(1,decisions)
    }
  }

  @Test fun discoveriesUseTheSameTurnCapabilitySetAsTheExecutor(){
    val appCheck="""{"steps":[{"tool":"find_apps","apps":["Transit"]}]}"""
    val guide="""{"steps":[{"tool":"read_skill","id":"s0"}]}"""
    val p=packet().put("canFindApps",true)
      .put("readableSkills",JSONArray().put("s0")).put("skills",JSONArray("""[["s0","check announcements"]]"""))
      .put("privateUnrelatedData","not for the owner call")
    assertEquals(appCheck,offer(p,appCheck))
    assertEquals(guide,offer(p,guide){mode->
      val context=JSONObject(mode.getString("context"))
      assertTrue(context.has("readableSkills") && context.has("skills"))
      assertFalse(context.has("privateUnrelatedData"))
      for(tool in listOf("read_skill","find_apps","coverage"))assertTrue(tool,tool in mode.getString("system"))
    })
    assertNull(offer(packet(),appCheck))
    assertNull(offer(packet(),guide))
    assertNull(offer(p,guide.replace("s0","s1")))
    assertNull(offer(p,guide.replace("}]", "},$read]")))
  }

  @Test fun theOwnerCanChooseIndexedMemoryButCannotIntroduceAnotherRecord(){
    val proposal="""{"steps":[{"tool":"chat","value":"read_memory"}],"recall":[2]}"""
    val headings=JSONArray("""[[1,"measurements"],[2,"language"]]""")
    val turn=packet().put("memory",headings)
    val selected=offer(turn,proposal){
      assertEquals(headings.toString(),JSONObject(it.getString("context")).getJSONArray("memory").toString())
    }
    assertEquals(proposal,selected)
    assertEquals(2,GoalPlan.decode(selected!!).recall!!.getInt(0))
    assertNull(offer(packet(),proposal))
    assertNull(offer(turn,proposal.replace("[2]","[3]")))
    assertNull(offer(turn,proposal.replace("read_memory","update_memory")))
  }

  @Test fun aLocalDiscoveryReturnsTheSameMethodOnceWithoutProbingAnyOtherResource(){
    val catalog=MobileSkills.Index(MobileSkills.menu(MobileSkills.empty(),""),"")
    val current=catalog.describe(packet(),true)
    val checks=AgentContext.Discovery(2,catalog,false)
    val read="""{"steps":[{"tool":"read_skill","id":"research"}]}"""
    val accepted=checkNotNull(offer(current,read))
    assertTrue(checks.inspect(accepted){error("no app lookup")})
    assertFalse(checks.inspect(accepted){error("no app lookup")})
    val receipt=checks.attach(current).getJSONArray("skillGuides")
    assertEquals(1,receipt.length())
    assertEquals("research",receipt.getJSONObject(0).getString("id"))
  }

  @Test fun unavailableAndMixedEffectsAreNotStrippedToMakeAnExecutablePlan(){
    val app=JSONObject(read).put("coverage","survey").put("surface","visible")
    val mixed="""{"steps":[$query,$app]}"""
    assertNull(offer(packet().put("appControl",false),mixed))
    for(extra in listOf("approved","lookup","delivery","playback","machine","operation")){
      val changed=JSONObject(app.toString()).put(extra,true)
      assertNull(offer(packet(),"""{"steps":[$query,$changed]}"""))
    }
    assertNull(offer(packet(),mixed.replace("inspect","send")))
    assertNull(offer(packet(),mixed.replace("网页","Private")))
    // The real decoder still owns invalid field values. No duplicate decoder in the owner call.
    for(invalid in listOf(mixed.replace("survey","bad"),mixed.replace("visible","other"))){
      assertTrue(runCatching{GoalPlan.decode(offer(packet(),invalid)?:invalid)}.isFailure)
    }
    assertNull(offer(packet(),mixed.replace("]}", """],"continues":true}""")))
  }
}
