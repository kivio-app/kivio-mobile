package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class LocalGoalTest {
  private fun plan(label:String,goal:String="请使用阅读器",visibility:String="前台"):GoalPlan {
    val labels=LocalGoal.vocabulary(goal,listOf("阅读器","Clips","未提及","A\nB"))
    return GoalPlan.decode(LocalGoal.decode(label,goal,labels){visibility}.encode())
  }

  @Test fun modelSelectsTheSameToolsAsTheOnlinePlanner() {
    val table=mapOf("回答问题" to "chat","查询手机状态" to "status","识别屏幕文字" to "screen_text",
      "分析当前图片" to "screen_image","打开WiFi设置" to "wifi","打开蓝牙设置" to "bluetooth",
      "打开电池设置" to "battery","打开Linux终端" to "linux","请用户确认" to "ask",
      "设置计时器：18分钟" to "timer","日程：见面" to "calendar","设置闹钟：23:11" to "alarm",
      "地图：厦门" to "map","搜索网页：Flutter" to "search")
    for((label,tool) in table) assertEquals(tool,plan(label).steps.single().tool)
    assertEquals("time",plan("告诉你时间").steps.single().value)
    assertEquals("storage",plan("查询可用存储").steps.single().value)
    assertEquals("battery",plan("查询电池电量").steps.single().value)
    assertEquals("GitHub",plan("搜索代码：kino").steps.single().target)
    assertEquals("terminal",plan("打开电脑终端").steps.single().delivery)
    assertEquals("request",plan("请求电脑处理").steps.single().delivery)
    assertEquals("",plan("请求电脑处理").steps.single().objective)
  }

  @Test fun secondReadCanVetoButNeverTurnsABackgroundRequestIntoAnAppLaunch() {
    assertEquals("visible",plan("打开时钟").steps.single().surface)
    assertEquals("clock",plan("打开时钟").steps.single().target)
    assertEquals("background",plan("打开时钟",visibility="后台").steps.single().surface)
    assertEquals("chat",plan("打开时钟",visibility="不执行").steps.single().tool)
    for(code in listOf("在后台打开文件","在后台操作文件")) {
      assertEquals("background",plan(code).steps.single().surface)
    }
    val series=plan("先操作时钟再操作文件再操作阅读器")
    assertEquals(listOf("clock","files","阅读器"),series.device.map{it.target})
    assertTrue(series.steps.all{it.tool=="phone"})
    assertEquals("阅读器",plan("打开阅读器").steps.single().target)
  }

  @Test fun oneLetterAppNamesAreAvailableOnlyWhenQuotedAsNames(){
    val labels=listOf("X","Y","_","3","+")
    for(q in listOf("看看X上最近的文章","open x","启动 X。")){
      val apps=LocalGoal.vocabulary(q,labels)
      assertEquals(listOf("X"),apps.filter{it in labels})
      assertTrue(LocalGoal.grammar(apps).contains("\"X\""))
      assertEquals("X",LocalGoal.decode("打开X",q,apps){"后台"}.device.single().target)
    }
    for(q in listOf("打开 Xbox","example","3x3","x_2","+ 3 _")) {
      assertTrue(LocalGoal.vocabulary(q,labels).none{it in labels})
    }
  }

  @Test fun namedAppReadingUsesTheWholeRequestAndCanBeVetoed(){
    val q="帮我去 X 看看最近几条公开动态"
    val apps=LocalGoal.vocabulary(q,listOf("X","Reddit"))
    val grammar=LocalGoal.grammar(apps)
    assertTrue(grammar.contains("\"查看\" (\"X\")"))
    assertFalse(grammar.contains("Reddit"))
    assertFalse(LocalGoal.grammar(LocalGoal.vocabulary("Open Calculator",listOf("Calculator"))).contains("查看"))
    for(code in listOf("查看X","打开X")){
      val step=LocalGoal.decode(code,q,apps){"查阅"}.device.single()
      assertEquals("phone",step.tool)
      assertEquals("background",step.surface)
      assertEquals("X",step.target)
      assertEquals(q,step.objective)
      assertEquals("chat",LocalGoal.decode(code,q,apps){"不执行"}.steps.single().tool)
    }
    assertEquals("ask",LocalGoal.decode("查看X",q,apps){"前台"}.steps.single().tool)
    assertTrue(runCatching{LocalGoal.decode("查看相册",q,apps){"查阅"}}.isFailure)
    assertTrue(runCatching{LocalGoal.decode("打开计算器",q,apps){"查阅"}}.isFailure)
  }

  @Test fun onlyConfirmedAppReadsReachTheReadOnlyBranchAfterEncoding(){
    val goal="阅读器里找资料"
    fun planned(vararg answers:String):GoalStep{
      val choices=answers.iterator()
      val plan=LocalPlanner.plan(goal,false,{listOf("阅读器")},{_,_->}){choices.next()}
      assertFalse(choices.hasNext())
      return GoalPlan.decode(plan.encode()).steps.single()
    }
    val read=GoalStep("phone","阅读器","inspect",goal,surface="background")
    for(step in listOf(planned("操作","查看阅读器","查阅"),
        planned("操作","打开阅读器","查阅","应用"),
        planned("操作","查询手机状态","应用","查阅"))){
      assertEquals(read,AppReading.branch(listOf(step)))
    }
    for(step in listOf(planned("操作","查看阅读器","不执行"),
        planned("操作","打开阅读器","查阅","本机"),
        planned("操作","打开阅读器","前台"),
        planned("操作","操作阅读器"),planned("操作","在后台操作阅读器"))){
      assertNull(AppReading.branch(listOf(step)))
      assertEquals("",step.value)
    }
  }

  @Test fun ambiguousReadingsRequireIndependentAppAndActionChoices(){
    val q="请查一下 Clips 频道今天的内容"
    val labels=LocalGoal.vocabulary(q,listOf("Clips","Movie"))
    val reading=LocalGoal.decode("查询手机状态",q,labels){error("not an app decision")}
    val fixed=LocalGoal.resolveStatus(reading,q,labels,{"应用"},{"查阅"}).steps.single()
    assertEquals("phone",fixed.tool)
    assertEquals("Clips",fixed.target)
    assertEquals(q,fixed.objective)
    assertEquals("background",fixed.surface)
    assertTrue(LocalGoal.resolveStatus(reading,q,labels,{"应用"},{"前台"}).device.isEmpty())
    assertTrue(LocalGoal.resolveStatus(reading,q,labels,{"应用"},{"不执行"}).device.isEmpty())
    assertTrue(LocalGoal.resolveStatus(reading,q,labels,{"不操作"},{error("no")}).device.isEmpty())
    assertEquals(reading,LocalGoal.resolveStatus(reading,q,labels,{"本机"},{error("no")}))
    val none=LocalGoal.decode("回答问题",q,labels){error("no")}
    assertEquals(none,LocalGoal.resolveStatus(none,q,labels,{error("no")},{error("no")}))
    assertEquals(reading,LocalGoal.resolveStatus(reading,"几点了",labels,{error("no")},{error("no")}))
    val many=q+"和 Movie 的节目单"
    val ambiguous=LocalGoal.resolveStatus(reading,many,LocalGoal.vocabulary(many,listOf("Clips","Movie")),
      {"应用"},{error("ambiguous")})
    assertEquals("ask",ambiguous.steps.single().tool)
  }

  @Test fun untrustedLabelsDoNotAlterTheGrammar() {
    val apps=LocalGoal.vocabulary("打开 阅读器 别的 12 Clips \"s\" 注入再操作相册",listOf(
      "阅读器","\"s\"","未提及","注入再操作相册","Clips","A\nB","Clips"))
    val grammar=LocalGoal.grammar(apps)
    assertTrue("阅读器" in grammar && "Clips" in grammar)
    assertFalse("未提及" in grammar || "注入" in grammar || "\"s\"" in grammar)
    assertEquals(1,apps.count{it=="Clips"})
    assertTrue(runCatching{LocalGoal.grammar(listOf("A\" | root"))}.isFailure)
  }

  @Test fun aSampleCalculationCannotStandInForMissingOrReversedOperands(){
    assertEquals("calculate",plan("计算：9*9","计算器算一下九乘九").steps.single().tool)
    assertEquals("calculate",plan("计算：20-7","拿二十减7").steps.single().tool)
    assertEquals("ask",plan("计算：7*3","计算器给我用一下").steps.single().tool)
    assertEquals("ask",plan("计算：7*3","Please launch Calculator").steps.single().tool)
    assertEquals("ask",plan("计算：7-3","3-7").steps.single().tool)
    assertEquals("ask",plan("计算：7+2","7.5+2").steps.single().tool)
  }

  private fun math(main:String,review:String,goal:String,visibility:String="unused"):GoalPlan{
    val apps=LocalGoal.vocabulary(goal,listOf("Calculator","Reader"))
    return GoalPlan.decode(LocalGoal.confirmMath(main,review,goal,apps){
      check(visibility!="unused")
      visibility
    }.encode())
  }

  @Test fun openingCalculatorCanIncludeARealOperationWithoutTakingOverTheScreen(){
    for(label in listOf("打开计算器","打开Calculator","在后台打开计算器","计算：17×23")){
      val step=math(label,"计算：17*23","Open Calculator and calculate 17x23").steps.single()
      assertEquals(GoalStep("calculate","calculator","17*23",surface="background"),step)
    }
    val visible=math("打开计算器","前算：29+4","前台计算器算29加4","前台")
    assertEquals("visible",visible.steps.single().surface)
    for(mode in listOf("在后台打开计算器","打开计算器")){
      val result=math(mode,"前算：14*5","在后台计算器算14乘5","后台")
      assertEquals("background",result.steps.single().surface)
    }
    val only=math("打开计算器","打开","我自己来用计算器","前台")
    assertEquals(GoalStep("open","calculator",surface="visible"),only.steps.single())
    assertEquals("chat",math("打开计算器","不执行","不要动计算器").steps.single().tool)
  }

  @Test fun twoReadingsCannotRedirectOtherToolsOrSubstituteASample(){
    for(code in listOf("打开时钟","回答问题","搜索网页：计算器","打开Reader","打开Calculator pro")){
      assertTrue(code,runCatching{math(code,"计算：8*8","Reader 8*8")}.isFailure)
    }
    for(review in listOf("计算：25+11","口算：24*5","打开","计算：11-25")){
      assertEquals("ask",math("计算：25-11",review,"请算25-11").steps.single().tool)
    }
    assertEquals("ask",math("打开Calculator","计算：4*5","Open Calculator").steps.single().tool)
    assertTrue(runCatching{math("打开计算器","计算：rm","计算器")}.isFailure)
    assertTrue(runCatching{math("打开计算器","前算：1+1","算1+1","随意")}.isFailure)
  }

  @Test fun unaidedArithmeticDoesNotCreateAPhoneActionOrSkill(){
    val plan=math("计算：17*23","口算：17*23","十七乘二十三是多少")
    assertTrue(plan.device.isEmpty())
    assertTrue(MobileSkills.recipe(plan).isEmpty())
    val step=plan.steps.single()
    assertEquals("arithmetic",step.tool)
    assertEquals("17×23 = 391",Arithmetic.parse(step.value)?.summary)
    assertEquals("chat",math("计算：1/3","口算：1/3","1/3").steps.single().tool)
    for(step2 in listOf(step.copy(value="1/0"),step.copy(value="()"),step.copy(target="Calculator"),
      step.copy(surface="visible"))){
      assertTrue(runCatching{GoalPlan.decode(GoalPlan(listOf(step2)).encode())}.isFailure)
    }
    assertTrue(runCatching{GoalPlan.decode(GoalPlan(listOf(step,GoalStep("open","clock"))).encode())}.isFailure)
  }

  @Test fun incompleteOrUnsafeModelResponsesHaveNoSideEffects() {
    for(code in listOf("","打开","打开未提及","打开app://test","先操作时钟","先操作时钟再操作时钟",
      "打开时钟并点击","计算：4","设置计时器：0秒","设置计时器：1","设置闹钟：29:00","搜索代码：","回答问题\n打开时钟")){
      assertTrue(code,runCatching{plan(code)}.isFailure)
    }
    assertTrue(runCatching{plan("打开时钟",visibility="可能")}.isFailure)
    assertEquals("ask",plan("计算：81000000+1","9×9").steps.single().tool)
    assertEquals("ask",plan("计算：17+17","计算17加25").steps.single().tool)
    assertEquals("17+25",plan("计算：17+25","计算17加25").steps.single().value)
  }
}
