package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AppNameRecoveryTest {
  private val name="Moji Weather"
  private val local="墨迹天气"
  private val prompt="在副屏用 Moji Weather 查看杭州今天和明天的气温"
  private val read=GoalStep("phone",name,"inspect","核对杭州今天和明天的气温",surface="background")
  private val plan=GoalPlan(listOf(read),skill="weather-check",format="table")
  private val gap=TaskHelp("桌面上叫什么？",hint="补充名称")

  @Test fun aUniqueLocalIdentityChangesOnlyTheTargetAndRequiresNoModelCall(){
    val recovery=AppNameRecovery()
    val resolved=recovery.resolve(prompt,plan,{false},{assertEquals(name,it);local},
      {error("No candidate search")},{error("No spelling request")})
    assertEquals(plan.copy(steps=listOf(read.copy(target=local))),resolved)
    assertEquals(name,plan.steps.single().target)
    assertEquals("$prompt $local",recovery.bind(prompt,resolved))
    assertEquals(prompt,recovery.bind(prompt,plan))
    assertEquals(prompt,recovery.bind(prompt,resolved.copy()))
    assertSame(gap,recovery.question(gap,false))
  }

  @Test fun weakMatchesOnlyProduceChoicesEvenWhenThereIsJustOne(){
    for(choices in listOf(listOf(local),listOf(local,"墨迹天气极速版"))){
      val recovery=AppNameRecovery()
      val resolved=recovery.resolve(prompt,plan,{false},{null},{
        assertEquals(listOf(name),it)
        mapOf(name to choices,"Unrequested" to listOf("其他应用"))
      },{error("Local choices already exist")})
      assertSame(plan,resolved)
      assertEquals(prompt,recovery.bind(prompt,resolved))
      assertEquals(choices,recovery.question(gap,false).choices.map{it.name})
    }
  }

  @Test fun noLocalCandidatesAllowsOneSpellingRequestWithoutSendingTheTask(){
    val recovery=AppNameRecovery()
    val second=read.copy(target="Other Forecast",objective="比较预报")
    val both=plan.copy(steps=listOf(read,second))
    val words="$prompt，再与 Other Forecast 对照"
    val calls=mutableListOf<String>()
    val result=recovery.resolve(words,both,{false},{null},{emptyMap()}){missing->
      calls.add(missing)
      val data=JSONObject(AppNameRecovery.request(missing,"zh-CN",JSONObject().put("weather","local inventory")))
      assertEquals(3,data.length())
      assertEquals("""["weather"]""",data.getJSONArray("capabilities").toString())
      assertFalse(data.toString().contains("local inventory"))
      assertEquals(name,data.getString("name"))
      assertEquals("zh-CN",data.getString("locale"))
      AppNameRecovery.Selection(listOf(local))
    }
    assertEquals(listOf(name),calls)
    assertSame(both,result)
    assertEquals(words,recovery.bind(words,result))
    assertEquals(local,recovery.question(gap,false).supplement(0,null))
  }

  @Test fun alreadyResolvedUnmentionedAndNonReadTasksNeverSeekAnotherName(){
    val recovery=AppNameRecovery()
    val steps=listOf(read.copy(tool="message"),read.copy(tool="open",value=""),
      read.copy(tool="search"),read.copy(tool="approve_message"),read.copy(value="today"),
      read.copy(lookup=LookupTarget("contact","小林")),read.copy(lookup=LookupTarget("file","预报")),
      read.copy(target="Unmentioned"),read.copy(target="QQ"),read.copy(objective=""))
    val plans=steps.map{plan.copy(steps=listOf(it))}+listOf(plan.copy(continues=true),
      plan.copy(tail=GoalStep("timer")),plan.copy(steps=listOf(read,GoalStep("message","微信"))))
    for(input in plans+plan){
      val words="$prompt QQ"
      val result=recovery.resolve(words,input,{input===plan},{error("No alternate binding")},
        {error("No inventory query")},{error("No spelling request")})
      assertSame(input,result)
      assertEquals(words,recovery.bind(words,result))
      assertSame(gap,recovery.question(gap,true))
    }
  }

  @Test fun oneApplicationCannotReplaceTwoDifferentRequestedApplications(){
    val recovery=AppNameRecovery()
    val both=plan.copy(steps=listOf(read,read.copy(target="Other Forecast",objective="核对气温差异")))
    val words="$prompt 和 Other Forecast"
    val result=recovery.resolve(words,both,{false},{local},{error("No lookup")},{error("No request")})
    assertSame(both,result)
    assertEquals(words,recovery.bind(words,result))
  }

  @Test fun manualOptionsMergeExistingChoicesFirstAndNeverExceedFive(){
    val recovery=AppNameRecovery()
    val original=TaskHelp.appChoice("请选择",listOf("First",local),false)
    val result=recovery.resolve(prompt,plan,{false},{null},{emptyMap()}){
      AppNameRecovery.Selection(listOf("QQ","com.example.app","first",local,"B","b","C","D","E","F"))
    }
    assertSame(plan,result)
    val question=recovery.question(original,true)
    assertEquals(listOf("First",local,"B","C","D"),question.choices.map{it.name})
    assertNull(question.supplement(5,null))
    assertEquals(prompt,recovery.bind(prompt,result))
  }

  @Test fun aModelSelectedCapabilityNeedsOneLocallyVerifiedHandlerAndChangesOnlyTheRead(){
    val app=TargetApp("com.android.calendar","Agenda")
    val apps=listOf(app,TargetApp("com.google.android.apps.maps","Maps"))
    val capabilities=JSONObject(TaskRouter.capabilities(apps).associateWith(TaskRouter::description))
    val target="手机内置日历"
    val words="打开手机内置日历，读出下方的标签。同时查官网的开放时间。"
    val step=read.copy(target=target,objective="读出底部的标签")
    val web=GoalStep("search","网页","observatory hours",requiredSite="station.dev")
    val proposed=GoalPlan(listOf(web,step))
    val recovery=AppNameRecovery()
    var calls=0
    val resolved=recovery.resolve(words,proposed,{false},{null},{emptyMap()}){name->
      calls++
      assertEquals(target,name)
      AppNameRecovery.selection("""{"tool":"find_apps","capability":"calendar"}""",capabilities,
        {id->TaskRouter.uniqueReadHandler(name,apps,id)?.title},{error("no spelling candidates")})
    }
    assertEquals(1,calls)
    assertEquals(proposed.copy(steps=listOf(web,step.copy(target=app.title))),resolved)
    assertSame(web,resolved.steps.first())
    assertSame(gap,recovery.question(gap,false))
    val bound=recovery.bind(words,resolved)
    assertNull(TaskRouter.unresolved(resolved.device,apps,bound,false){""})
    assertEquals(app,TaskRouter.resolve(resolved.device,apps,bound).single().app)
    assertTrue(TaskRouter.resolve(resolved.device,apps.drop(1),bound).isEmpty())
    assertEquals(words,recovery.bind(words,resolved.copy()))
  }

  @Test fun aCapabilityCannotOverrideABrandAnEditionOrAnAmbiguousInventory(){
    val calendar=TargetApp("com.android.calendar","Agenda")
    val alternative=TargetApp("com.google.android.calendar","Calendar")
    val target="手机自带日历"
    val both=listOf(calendar,alternative)
    assertFalse("calendar" in TaskRouter.capabilities(both))
    assertNull(TaskRouter.bind("calendar",both,target))
    assertEquals(alternative,TaskRouter.bind("Calendar",both,"Open Calendar"))
    assertNull(TaskRouter.bind("calendar",listOf(TargetApp("other","Calendar")),target))
    assertNull(TaskRouter.uniqueReadHandler(target,both,"calendar"))
    assertNull(TaskRouter.uniqueReadHandler(target,listOf(calendar,TargetApp("other","Agenda")),"calendar"))
    assertNull(TaskRouter.uniqueReadHandler(target,listOf(calendar.copy(packageId="unknown")),"calendar"))
    for(name in listOf("Orchid Calendar","日历专业版","百度地图","手机自带地图")){
      assertNull(name,TaskRouter.uniqueReadHandler(name,listOf(calendar),"calendar"))
    }
    assertNull(TaskRouter.uniqueReadHandler("默认邮箱",listOf(TargetApp("com.google.android.gm","Gmail")),"mail"))
    assertNull(TaskRouter.uniqueReadHandler("社交平台",listOf(TargetApp("com.twitter.android","X")),"social"))
    for(id in listOf("mail","social"))assertNull(TaskRouter.bind(id,listOf(TargetApp("other",id)),id))
    val prompt="请打开 Orchid Calendar 查看底栏"
    assertNull(TaskRouter.bind("calendar",listOf(calendar),prompt))
  }

  @Test fun spellingAndInvalidSelectionsNeverAuthorizeAnApp(){
    val caps=JSONObject().put("notes","笔记")
    for(answer in listOf("""{"tool":"find_apps","capability":"weather"}""",
        """{"tool":"find_apps","capability":"notes","apps":["Notes"]}""",
        """{"tool":"find_apps","capability":["notes"]}""",
        """{"tool":"open","capability":"notes"}""")){
      assertNull(AppNameRecovery.selection(answer,caps,{error("unexpected selection")},{error("unexpected lookup")}))
    }
    val selected=AppNameRecovery.selection("""{"tool":"find_apps","apps":["Notes"]}""",caps,
      {error("spelling only")},{it+"Other"})
    assertEquals(AppNameRecovery.Selection(listOf("Notes")),selected)
    assertNull(AppNameRecovery.selection("""{"tool":"find_apps","capability":"notes"}""",caps,
      {null},{error("unverified capability")}))
  }

  @Test fun aTypedLauncherCanFillAnEmptySlotButNeverAuthorizeAnUnrelatedInput(){
    val help=TaskHelp.appChoice("which",emptyList(),false)
    val pending=checkNotNull(AppContinuation.capture(plan,prompt,"owner",help){error("no options")})
    assertNull(pending.bind("owner","Reader"){_,_->"p.reader"})
    assertNull(pending.typed("unrelated"){null})
    assertNull(pending.typed("Grant access"){error("unsafe selection reached lookup")})
    val typed=checkNotNull(pending.typed("Reader"){"p.reader"})
    assertNull(typed.bind("owner","Reader"){_,_->"p.changed"})
    val bound=checkNotNull(typed.bind("owner","Reader"){_,_->"p.reader"})
    assertEquals(read.copy(target="Reader"),bound.steps.single())
  }

  @Test fun aLiveAppSelectionBindsTheMissingSlotWithoutPlanningAgain(){
    val help=TaskHelp.appChoice("choose",listOf(local,"Cloud Reader"),false)
    val ids=mapOf(local to "example.weather","Cloud Reader" to "example.books")
    val pending=checkNotNull(AppContinuation.capture(plan,prompt,"provider",help,ids::get))
    var checked=""
    val result=checkNotNull(pending.bind("provider",local){label,q->checked=q;ids[label]})
    assertEquals(guidedPrompt(prompt,local),checked)
    assertEquals(listOf(read.copy(target=local)),result.steps)
    assertEquals("table",result.format)
    assertTrue(result.continues)
    assertNull(pending.bind("other",local){_,_->error("foreign")})
    assertNull(pending.bind("provider","Unknown"){_,_->error("unoffered")})
    assertNull(pending.bind("provider",local){_,_->"swapped.package"})
    assertNull(pending.bind("provider",local){_,_->null})
  }

  @Test fun aContinuationIsNotAnApprovalOrAWayToReplayOtherWork(){
    val choice=TaskHelp.appChoice("pick",listOf("Library"),false)
    for(other in listOf(plan.copy(tail=read),GoalPlan(listOf(read,read)),
        plan.copy(steps=listOf(read.copy(tool="message"))),plan.copy(imageAfterRead=true),
        plan.copy(steps=listOf(read.copy(value="tap"))),plan.copy(remember=org.json.JSONArray()))){
      assertNull(AppContinuation.capture(other,prompt,"p",choice){error("must not resolve")})
    }
    assertNull(AppContinuation.capture(plan,prompt,"p",choice){null})
  }
}
