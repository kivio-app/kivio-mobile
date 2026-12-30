package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AppDiscoveryTest {
  private val apps=listOf(
    TargetApp("com.twitter.android","Twitter"),
    TargetApp("com.reddit.frontpage","Reddit"),
    TargetApp("com.tencent.mm","WeChat"),
    TargetApp("com.android.chrome","Chrome"),
    TargetApp("test.reader","News Reader"))
  private fun find(vararg labels:String)=JSONObject().put("tool","find_apps")
    .put("apps",JSONArray(labels.toList())).toString()

  @Test fun aGenericHitCannotReplaceTheBrandDuringDiscoveryOrLaunch(){
    val prompt="Open MOJI Weather. In the hourly forecast find the temperature 10 hours from now and 16 hours from now. " +
      "Give the two times and temperatures in Chinese. Do not change the city or use web search."
    val generic=TargetApp("com.google.android.apps.weather","Weather")
    val branded=TargetApp("com.moji.mjweather","MOJI天气")
    val installed=listOf(generic,branded)
    val full="MOJI Weather"
    val discovery=AgentContext.Discovery(goal=prompt)
    fun confirm(label:String):String?{
      assertEquals(full,label)
      return AppNames.candidates(label,installed){""}.singleOrNull()
        ?.takeIf{AppNames.corroborated(label,it){""}}?.title
    }
    assertTrue(discovery.inspect(find("weather","MOJI Weather","Weather")){names->
      assertEquals(listOf(full),names)
      AgentContext.checkedApps(prompt,names,TaskRouter.availableCandidates(names,installed),::confirm)
    })
    val input=discovery.attach(JSONObject())
    val row=input.getJSONArray("appChecks").getJSONObject(0)
    assertEquals("""["MOJI Weather"]""",row.getJSONArray("available").toString())
    assertFalse(branded.title in input.toString())
    assertFalse(discovery.inspect(find("Weather")){error("Same name already checked")})
    val read=GoalStep("phone","weather","inspect",prompt)
    val original=GoalPlan(listOf(read))
    assertNull(TaskRouter.bind(read.target,installed,prompt))
    assertTrue(TaskRouter.resolve(original.steps,installed,prompt).isEmpty())
    val recovery=AppNameRecovery()
    val plan=recovery.resolve(prompt,original,{TaskRouter.options(listOf(it),installed).isNotEmpty()},
      ::confirm,{error("No choices")},{error("No spelling request")})
    assertEquals(read.copy(target=branded.title),plan.device.single())
    val bound=recovery.bind(discovery.bind(prompt,plan),plan)
    assertEquals(branded,TaskRouter.resolve(plan.steps,installed,bound).single().app)
    assertEquals(generic,TaskRouter.bind("Weather",installed,"Open Weather."))
    assertEquals(generic,TaskRouter.bind("weather",installed,"Please open the Weather app."))
  }

  @Test fun namesAreQualifiedLocallyWithoutGuessingABrandOrSelectingAnEdition(){
    val prompt="在副屏用 Feixing Notes 核对清单"
    val generic=TargetApp("com.google.android.keep","Notes")
    val list=listOf(generic,TargetApp("org.feixing.notes","飞行笔记"),TargetApp("org.feixing.lite","飞行笔记极速版"))
    val step=GoalStep("phone","Notes","inspect","核对清单")
    val recovery=AppNameRecovery()
    val plan=recovery.resolve(prompt,GoalPlan(listOf(step)),{it=="Notes"},{null},{
      assertEquals(listOf("Feixing Notes"),it)
      mapOf(it.single() to list.drop(1).map{app->app.title})
    },{error("Suggestions already available")})
    assertEquals("Feixing Notes",plan.device.single().target)
    for(steps in listOf(listOf(step),plan.steps)){
      assertTrue(TaskRouter.resolve(steps,list,prompt).isEmpty())
      val gap=checkNotNull(TaskRouter.unresolved(steps,list,prompt,false){if(it=="飞行")"feixing" else ""})
      assertEquals(listOf("飞行笔记","飞行笔记极速版"),gap.choices.map{it.name})
    }
    for(words in listOf("Open Notes","Please look in the Notes app","in https://test.com/Feixing Notes",
        "Open @Feixing Notes","Open #Feixing Notes","Open Feixing NotesPlus",
        "Open Notes, do not open Feixing Notes","不用 Feixing Notes，打开 Notes")){
      assertTrue(words,AgentContext.qualifiedApps(words,"Notes").isEmpty())
    }
    val multiple="Open Amber Notes and open Pine Notes"
    assertNull(TaskRouter.bind("Notes",list,multiple))
    assertEquals(listOf("Amber Notes","Pine Notes"),AgentContext.qualifiedApps(multiple,"Notes"))
  }

  @Test fun confirmedReadAliasesAreVisibleBeforePlanningWithoutExposingTheLauncherTitle(){
    val prompt="Open MOJI Weather and compare the hourly forecast with News Reader."
    val discovery=AgentContext.Discovery()
    val calls=mutableListOf<String>()
    assertTrue(discovery.inspect(find("Moji Weather","News Reader","Unmentioned")){names->
      AgentContext.checkedApps(prompt,names,TaskRouter.availableCandidates(names,apps)){
        calls.add(it)
        "墨迹天气"
      }
    })
    assertEquals(listOf("MOJI Weather"),calls)
    val input=discovery.attach(JSONObject())
    val row=input.getJSONArray("appChecks").getJSONObject(0)
    assertEquals("""["MOJI Weather","News Reader"]""",row.getJSONArray("available").toString())
    assertFalse(input.toString().contains("墨迹天气"))
    assertFalse(discovery.inspect(find("MOJI Weather")){error("Repeated lookup")})
    assertEquals(AgentContext.MAX_REPLANS-1,discovery.remaining)
    val open=GoalPlan(listOf(GoalStep("open","MOJI Weather")))
    assertEquals(prompt,discovery.bind(prompt,open))
    assertNull(TaskRouter.bind("MOJI Weather",apps,prompt))
  }

  @Test fun uncertainOrUnrequestedAliasesCannotEnlargeTheAvailableSet(){
    val prompt="看 Sun Calendar 和 Pine Browser，参考 https://example.org/Maps @Reader，另有 WeChat。"
    val calls=mutableListOf<String>()
    val result=AgentContext.checkedApps(prompt,
      listOf("Sun Calendar","Pine Browser","Maps","Reader","WeChat"),emptyList()){
      calls.add(it)
      if(it=="Sun Calendar")throw SecurityException()
      null
    }
    assertTrue(result.isEmpty())
    assertEquals(listOf("Sun Calendar","Pine Browser"),calls)
    assertTrue(AgentContext.checkedApps("AReader and NewsApp",listOf("Reader","News"),emptyList()){
      error("Embedded word")
    }.isEmpty())
  }

  @Test fun checkingUsesTheProposedNameAndNeedsNoControlConnection(){
    assertTrue(AssistantTasks.canCheckApps())
    assertFalse("social" in TaskRouter.capabilities(apps))
    val names=listOf("x","微信","谷歌浏览器","News Reader","Absent")
    assertEquals(names.dropLast(1),TaskRouter.availableCandidates(names,apps))
    assertEquals(listOf("Twitter","WeChat","Chrome","News Reader"),TaskRouter.options(names,apps))
    assertEquals(listOf("x"),TaskRouter.availableCandidates(listOf("x","X"),apps))
    assertEquals(emptyList<String>(),TaskRouter.availableCandidates(listOf("X","微信"),
      listOf(TargetApp("fake.x","X"),TargetApp("fake.chat","微信"))))
    assertTrue(TaskRouter.availableCandidates(listOf("social","News Reader","com.twitter.android"),
      apps+TargetApp("other.reader","News Reader")).isEmpty())
  }

  @Test fun followUpCanCheckWhatTheUserNamedEvenWithOtherPlatformsInstalled(){
    val prompt="我让你用x这个软件去看"
    val discovery=AgentContext.Discovery(namedIn=prompt)
    assertTrue(discovery.inspect(find("X","x","Reddit","Twitter","微信")){names->
      assertEquals(listOf("X"),names)
      TaskRouter.availableCandidates(names,apps)
    })
    val context=discovery.attach(JSONObject())
    val check=context.getJSONArray("appChecks").getJSONObject(0)
    assertEquals("""["X"]""",check.getJSONArray("checked").toString())
    assertEquals("""["X"]""",check.getJSONArray("available").toString())
    assertFalse(context.toString().contains("Twitter"))
    assertFalse(context.toString().contains("com.twitter.android"))
    assertFalse(discovery.inspect(find("x","News Reader")){error("No new name in the current request")})
    val plan=GoalPlan(listOf(GoalStep("phone","X","inspect","Read the latest public update")))
    assertEquals(prompt,discovery.bind(prompt,plan))
    assertEquals("another request",discovery.bind("another request",plan))
    assertEquals(apps.first(),TaskRouter.bind("X",apps,prompt))
    assertEquals(AgentContext.MAX_REPLANS-1,discovery.remaining)
  }

  @Test fun embeddedNamesAndWebAddressesCannotTriggerCandidateChecks(){
    for(text in listOf("example Xcode reader_x x2","https://example.org/X?q=Reddit",
      "请看 x.com/Reddit 这条链接","@X #Reddit","上次的应用","")){
      val discovery=AgentContext.Discovery(namedIn=text)
      assertFalse(text,discovery.inspect(find("X","Reddit")){error("Unexpected app check for $text")})
      assertEquals(AgentContext.MAX_REPLANS,discovery.remaining)
    }
    val discovery=AgentContext.Discovery(namedIn="参照 https://example.org/X，到 News Reader 里看一下")
    assertTrue(discovery.inspect(find("X","News Reader")){names->
      assertEquals(listOf("News Reader"),names)
      names
    })
  }

  @Test fun oneDiscoveryServesAnIndependentPublicReadButDoesNotAuthorizeOtherTools(){
    val task="查一下这次公开发布的时间"
    val discovery=AgentContext.Discovery()
    assertTrue(discovery.inspect(find("News Reader")){it})
    val app=GoalStep("phone","News Reader","inspect",task)
    val web=GoalStep("search","网页","public release")
    val plan=GoalPlan(listOf(web,app))
    assertEquals("$task News Reader",discovery.bind(task,plan))
    assertEquals(task,discovery.bind(task,plan.copy(steps=listOf(web,app.copy(tool="open")))))
    val limited="只查网页，不要打开应用"
    assertEquals(limited,discovery.bind(limited,plan))
  }

  @Test fun unavailableNamesAndSkillsShareTheOriginalBudget(){
    val catalog=MobileSkills.Index(MobileSkills.menu(MobileSkills.empty(),""),"")
    val discovery=AgentContext.Discovery(2,catalog,namedIn="在 Missing 和微信里查")
    assertTrue(discovery.inspect(find("Missing","Other")){names->
      assertEquals(listOf("Missing"),names)
      listOf("Other")
    })
    val row=discovery.attach(JSONObject()).getJSONArray("appChecks").getJSONObject(0)
    assertEquals("""["Missing"]""",row.getJSONArray("checked").toString())
    assertEquals(0,row.getJSONArray("available").length())
    assertTrue(discovery.inspect("""{"tool":"read_skill","id":"research"}"""){error("Unexpected app check")})
    assertFalse(discovery.inspect(find("微信")){error("Budget exhausted")})
    assertEquals(0,discovery.remaining)
    val open=AgentContext.Discovery()
    assertTrue(open.inspect(find("微信")){TaskRouter.availableCandidates(it,apps)})
    val goal="查昨天的订单"
    val step=GoalStep("phone","微信","inspect",goal)
    assertEquals("$goal 微信",open.bind(goal,GoalPlan(listOf(step))))
    assertEquals(goal,open.bind(goal,GoalPlan(listOf(step.copy(tool="open")))))
  }
}
