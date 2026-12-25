package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class OnScreenTest {
  @Test fun contactErrorsDistinguishServiceAndTransportAndNeverRetryPermanentFailures(){
    fun problem(kind:String,status:Int)=DecisionError.from(org.json.JSONObject()
      .put("errorKind",kind).put("status",status).put("error","unused"))
    val service=problem("service",503)
    val link=problem("connection",0)
    assertEquals("模型服务暂时不可用（HTTP 503）",service.message)
    assertTrue(link.message!!.contains("连接"))
    for(fault in listOf(service,link,problem("timeout",0),problem("service",502))){
      assertEquals(850L,observationDelay(fault,0))
      assertEquals(1700L,observationDelay(fault,1))
      assertNull(observationDelay(fault,2))
    }
    for(status in listOf(400,401,403,404,429,501))assertNull(observationDelay(problem("service",status),0))
    val task=ContactTransfer(MessageRequest("小河","周日见",channel=MessageChannel.QQ)){it}
    assertTrue(task.assessmentFailure(service,2).contains("核对搜索结果"))
    assertTrue(task.assessmentFailure(service,2).contains("重试 2 次"))
    assertFalse(task.sent)
  }
  @Test fun ambiguousResponsePermitsOneFreshReadAndNoWriteOrPermanentRetry(){
    for(code in listOf(0,200)){
      val failure=DecisionError("no model reply","request",code)
      assertNull(observationDelay(failure,0))
      assertEquals(850L,observationDelay(failure,0,true))
      assertNull(observationDelay(failure,1,true))
    }
    for(code in listOf(400,401,403,404,413,429,501))
      assertNull(observationDelay(DecisionError("blocked","request",code),0,true))
    for(kind in listOf("auth","limit","context","cancelled",""))
      assertNull(observationDelay(DecisionError("blocked",kind),0,true))
  }

  @Test fun onlyBoundedObservationFailuresAreRetryable(){
    val network=DecisionError("连接失败，请检查网络、服务地址和 HTTPS 证书。")
    assertEquals(850L,observationDelay(network,0))
    assertEquals(1700L,observationDelay(network,1))
    assertNull(observationDelay(network,2))
    assertNull(observationDelay(DecisionError("鉴权失败，检查 API Key、账户权限和模型名称。"),0))
    assertNull(observationDelay(DecisionError("未取得当前应用的可靠画面。"),0))
    assertNull(observationDelay(Exception(network.message),0))
    assertNull(observationDelay(null,0))
  }

  private val clock=TargetApp("com.android.deskclock","时钟")
  private val files=TargetApp("com.android.documentsui","文件")
  private val calculator=TargetApp("org.fossify.math","计算器")
  private val apps=listOf(clock,files,calculator)
  private val show=GoalStep("phone","clock","stopwatch",surface="visible")
  private val sum=GoalStep("calculate","calculator","37*42",surface="visible")
  private val folder=GoalStep("phone","files","downloads",surface="visible")
  private val goal="带我到这几个应用的指定页面"
  private fun resolve(vararg steps:GoalStep)=OnScreenGoal.resolve(GoalPlan(steps.toList()),apps,goal)
  private fun control(id:Int,text:String,selected:Boolean=false,kind:String="tap",role:String="Button")=
    Control(id,text,role,"",selected,"0 100 400 160",kind)
  private fun face(vararg nodes:Control)=ObservedPage(clock.packageId,24,nodes.toList(),emptyList())
  private fun step(phase:OnScreenStage,page:ObservedPage):Decision{
    assertEquals(OnScreenStage.Outcome.Wait,phase.observe(page))
    return (phase.observe(page) as OnScreenStage.Outcome.Act).decision
  }

  @Test fun requiresOnlyAccessibilityForVisibleWork(){
    for(service in listOf("ready","stopped","authorized","missing")){
      for(root in listOf(false,true)){
        val p=TaskSetup(false,root,root,service,false,false)
        assertEquals(SetupStep.UNSUPPORTED,p.nextStep(false))
        assertEquals(SetupStep.CONTROLS,p.nextStep(true))
        assertEquals(SetupStep.RECONNECT,p.copy(controlsEnabled=true).nextStep(true))
        assertEquals(SetupStep.READY,p.copy(controls=true).nextStep(true))
      }
    }
  }

  @Test fun foregroundPermissionIsIndependentOfVirtualScreenReadiness(){
    for(setup in SetupStep.values()){
      val plan=GoalPlan(listOf(sum,show,folder))
      val missing=DeviceRoute.direct(goal,plan,apps,setup,SetupStep.CONTROLS)!!
      assertEquals("CONTROLS",missing.getString("setupStep"))
      assertTrue(missing.getJSONObject("action").getBoolean("manual"))
      assertFalse(missing.getString("text").contains("Shizuku"))
      val ready=DeviceRoute.direct(goal,plan,apps,setup,SetupStep.READY)!!
      assertEquals("onScreen",ready.getJSONObject("action").getString("kind"))
      assertFalse(ready.getJSONObject("action").getBoolean("manual"))
      assertEquals(clock.packageId,ready.getJSONArray("visibleApps").getString(1))
    }
    val ambiguous=DeviceRoute.direct(goal,GoalPlan(listOf(show.copy(surface=""))),apps,SetupStep.ROOT,SetupStep.READY)!!
    assertTrue(ambiguous.getJSONObject("action").getBoolean("manual"))
    assertNull(DeviceRoute.direct(goal,GoalPlan(listOf(show.copy(surface=""))),apps,SetupStep.READY,SetupStep.READY))
    assertNull(resolve(sum,show.copy(surface="background")))
    assertNull(resolve(show.copy(surface="background")))
    assertNull(resolve(show.copy(target="files")))
    assertNull(resolve(show.copy(value="reset")))
    assertNull(resolve(show.copy(value="com.android.settings")))
    assertNull(resolve(show.copy(value=";input tap 1 2")))
    assertNull(resolve(sum.copy(value="37*42+5")))
    assertNull(resolve(show.copy(tool="open"),sum))
    assertNull(resolve(show,GoalStep("search","网页","today")))
  }

  @Test fun aSingleForegroundPlanMayOmitTheMiddleSurfaceButCannotOverrideBackground(){
    val mixed=GoalPlan(listOf(sum,show.copy(surface=""),folder))
    val ready=DeviceRoute.direct(goal,mixed,apps,SetupStep.GET_SERVICE,SetupStep.READY)!!
    assertFalse(ready.getJSONObject("action").getBoolean("manual"))
    assertEquals(3,ready.getJSONArray("visibleApps").length())
    val restricted=GoalPlan(listOf(sum,show.copy(surface="background"),folder))
    assertFalse(DeviceRoute.direct(goal,restricted,apps,SetupStep.GET_SERVICE,SetupStep.READY)!!.has("visibleApps"))
  }

  @Test fun restoredClockNeedsTimeToShowCounterAfterTabIsSelected(){
    val phase=OnScreenStage(resolve(show)!!.single())
    val tab=face(control(1,"Stopwatch",true))
    repeat(6){assertEquals(OnScreenStage.Outcome.Wait,phase.observe(tab))}
    val populated=tab.copy(indicators=mapOf("fab" to setOf("Start"),"left_button" to setOf("Reset"),
      "stopwatch_time_text" to setOf("2"),"stopwatch_hundredths_text" to setOf("26")))
    assertTrue((phase.observe(populated) as OnScreenStage.Outcome.Done).text.contains("2.26"))
  }

  @Test fun isolatedJobCannotSilentlyMoveToAnUnlockedPrimaryDisplay(){
    for(only in listOf(show,folder,sum)){
      val plan=GoalPlan(listOf(only.copy(surface="background")))
      for(setup in SetupStep.values()){
        val response=DeviceRoute.direct(goal,plan,apps,setup,SetupStep.READY)
        if(setup==SetupStep.READY)assertNull(response)
        else {
          assertFalse(response!!.has("visibleApps"))
          assertNotEquals("onScreen",response.optJSONObject("action")?.optString("kind"))
        }
      }
    }
    for(kind in listOf("onScreen","panel")){
      assertTrue(ToolApproval.canHandOff(kind,"sensitive",45,true,true,false))
      assertFalse(ToolApproval.canHandOff(kind,"always",45,true,true,false))
      assertFalse(ToolApproval.canHandOff(kind,"full",45,false,true,false))
      assertFalse(ToolApproval.canHandOff(kind,"full",45,true,false,false))
      assertFalse(ToolApproval.canHandOff(kind,"full",45,true,true,true))
      assertFalse(ToolApproval.canHandOff(kind,"full",45000,true,true,false))
    }
  }

  @Test fun panelsAreAClosedListOfSingleUserFacingDestinations(){
    for(key in SystemPage.labels.keys){
      val request=GoalPlan(listOf(GoalStep("panel",value=key)))
      assertEquals(request,GoalPlan.decode(request.encode()))
      assertTrue(SystemPage.label(key).isNotBlank())
      assertTrue(runCatching{GoalPlan.decode(GoalPlan(request.steps+sum).encode())}.isFailure)
    }
    for(key in listOf("developer","wifi:clear","permission","grant","android.intent.SETTINGS","https://example.org","")){
      assertTrue(runCatching{GoalPlan.decode(GoalPlan(listOf(GoalStep("panel",value=key))).encode())}.isFailure)
    }
    assertTrue(runCatching{GoalPlan.decode(GoalPlan(listOf(GoalStep("panel",value="display",surface="background"))).encode())}.isFailure)
  }

  @Test fun oneVerifiedTapWaitsForTheActualStopwatchAndDoesNotHitStart(){
    val phase=OnScreenStage(resolve(show)!!.single())
    val first=face(control(1,"Clock",true),control(2,"Stopwatch"))
    assertEquals(2,step(phase,first).id)
    repeat(10){assertEquals(OnScreenStage.Outcome.Wait,phase.observe(first))}
    val done=face(control(1,"Start"),control(2,"Stopwatch",true),control(3,"Reset"))
      .copy(indicators=mapOf("fab" to setOf("Start"),"left_button" to setOf("Reset"),
        "stopwatch_time_text" to setOf("09:46"),"stopwatch_hundredths_text" to setOf("31")))
    val result=phase.observe(done) as OnScreenStage.Outcome.Done
    assertTrue(result.text.contains("09:46.31"))
    assertNull(phase.goal.next(done,false,false))
  }

  @Test fun leavingTheAppOrSeeingProtectedContentStopsImmediately(){
    val before=face(control(1,"Stopwatch"))
    for(after in listOf(null,before.copy(blocked=true),before.copy(app="another.app"))){
      val phase=OnScreenStage(resolve(show)!!.single())
      assertEquals(OnScreenStage.Outcome.Wait,phase.observe(null))
      step(phase,before)
      assertTrue(phase.observe(after) is OnScreenStage.Outcome.Stop)
    }
    val ambiguous=face(control(1,"Stopwatch"),control(2,"秒表"))
    val phase=OnScreenStage(resolve(show)!!.single())
    repeat(4){assertEquals(OnScreenStage.Outcome.Wait,phase.observe(ambiguous))}
  }

  @Test fun calculatorUsesObservedOperandsAndVerifiesTheActualScreenResult(){
    val stage=OnScreenStage(resolve(sum)!!.single())
    val digits=listOf("3","7","×","4","2","=").mapIndexed{i,value->control(i+1,value)}
    val base=ObservedPage(calculator.packageId,33,digits,emptyList())
    val formula="37×42"
    for(i in 0..formula.length){
      val keypad=base.copy(mathResult=formula.take(i).ifEmpty{"0"})
      val action=step(stage,keypad)
      assertEquals(i+1,action.id)
      assertEquals(OnScreenStage.Outcome.Wait,stage.observe(keypad))
    }
    assertEquals(OnScreenStage.Outcome.Wait,stage.observe(base.copy(mathInput=formula,mathResult="1553")))
    val done=stage.observe(base.copy(mathInput=formula,mathResult="1554")) as OnScreenStage.Outcome.Done
    assertTrue(done.text.contains("1554"))
  }

  @Test fun onlyUntouchedCalculatorMayFallBackBeforeIndependentPages(){
    val goals=resolve(sum,show,folder)!!
    val stage=OnScreenStage(goals.first())
    val seen=ObservedPage(calculator.packageId,33,emptyList(),emptyList(),mathInput="63×17",mathResult="1071")
    val rest=goals.drop(1)
    assertTrue(stage.safeFallback(seen,seen,rest))
    assertTrue(stage.preserved().contains("1554"))
    assertFalse(stage.safeFallback(seen,null,rest))
    assertFalse(stage.safeFallback(seen,seen.copy(window=34),rest))
    assertFalse(stage.safeFallback(seen,seen.copy(mathInput="98"),rest))
    assertFalse(stage.safeFallback(seen,seen,goals))
    assertFalse(stage.safeFallback(seen,seen,rest+OnScreenGoal(files,"inspect","查阅")))
    assertFalse(stage.safeFallback(seen,seen,listOf(OnScreenGoal(clock,"down","下翻一屏"))))
  }

  @Test fun aFileNamedDownloadsIsNeverADestinationOrDrawer(){
    val plan=resolve(folder)!!.single()
    val file=control(1,"Downloads")
    val menu=control(2,"Show roots",role="ImageButton")
    val view=ObservedPage(files.packageId,8,listOf(file,menu),listOf("Downloads"))
    assertNull(plan.next(view,false,false))
    assertNull(plan.verified(view.copy(nodes=listOf(file.copy(selected=true))),false,false))
    val withMenu=view.copy(nodes=listOf(file,menu.copy(fileZone="drawer")))
    assertEquals(2,plan.next(withMenu,false,false)?.id)
    assertNull(plan.next(withMenu,false,true))
    val roots=view.copy(nodes=view.nodes+file.copy(id=3,fileZone="roots"))
    assertEquals(3,plan.next(roots,false,true)?.id)
    assertNull(plan.next(roots.copy(nodes=roots.nodes+file.copy(id=4,fileZone="roots")),false,true))
    val images=resolve(folder.copy(value="images"))!!.single()
    val chip=control(4,"Images").copy(fileZone="filter")
    assertEquals(4,images.next(view.copy(nodes=listOf(chip)),false,false)?.id)
    assertNotNull(images.verified(view.copy(nodes=listOf(chip.copy(selected=true))),false,false))
  }

  @Test fun scrollOnceRequiresUniqueScrollableContainerAndChangedContent(){
    val plan=resolve(folder.copy(value="down"))!!.single()
    val view=ObservedPage(files.packageId,8,listOf(control(1,"",kind="down")),listOf("one","two"))
    val phase=OnScreenStage(plan)
    assertEquals("scroll",step(phase,view).type)
    repeat(8){assertEquals(OnScreenStage.Outcome.Wait,phase.observe(view))}
    assertTrue(phase.observe(view.copy(text=listOf("three","four"))) is OnScreenStage.Outcome.Done)
    assertNull(plan.next(view.copy(nodes=view.nodes+control(2,"",kind="down")),false,false))
    assertNull(resolve(folder.copy(surface="auto",value="up")))
  }
}
