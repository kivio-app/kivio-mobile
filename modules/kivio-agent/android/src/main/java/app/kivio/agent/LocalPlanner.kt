package app.kivio.agent

/** Shared decision path for the phone and offline evaluation. The caller owns
 * model inference and launcher discovery. This object cannot run any tool. */
internal object LocalPlanner {
  @JvmOverloads
  fun plan(goal:String,afterCompletion:Boolean,labels:()->List<String>,
           progress:(String,String)->Unit,steering:Boolean=false,english:Boolean=false,followUp:Boolean=false,
           select:(LocalQuestion)->String):GoalPlan {
    // A queued request has its own intent. The host, not the model, enforces
    // turn sequencing. Old tool arguments and approvals never enter its input.
    if(afterCompletion)progress("正在处理下一条消息","Planning the next request")
    else progress("正在本机规划任务","Planning on device")
    val intent=select(LocalIntent.question(goal,steering))
    // The transcript may resolve an elliptical question. It must never
    // become input to a device tool. This gate can only veto a reading.
    if(intent=="查询" && followUp && !steering && !afterCompletion && !LocalIntent.hasReadingSubject(goal))
      return GoalPlan(listOf(GoalStep("chat")))
    fun choose(policy:String,examples:List<Pair<String,String>>,grammar:String,prefix:String="") =
      select(LocalQuestion(policy,examples,grammar,goal,prefix))
    // The cloud protocol (chat, ask, JSON) isn't in the constrained local
    // vocabulary. Decide from this request alone, then load history only in
    // the text generator. Don't enumerate launchers for ordinary replies.
    fun review(choice:LocalReview.Choice):String{
      when(choice){
        LocalReview.origin->progress("正在确认信息来源","Checking where to look")
        LocalReview.screen->progress("正在判断是否需要看屏幕","Checking if screen context is needed")
        LocalReview.readings->progress("正在确认需要读取的数据","Checking which readings you need")
        LocalReview.desktop->progress("正在确认电脑任务","Checking the desktop task")
      }
      return choose(choice.rule,choice.examples,choice.grammar)
    }
    LocalIntent.resolve(intent,::review)?.let{return it}
    progress("正在选择本机工具","Choosing a device tool")
    val installed=labels()
    if(!steering && !afterCompletion){
      LocalGoal.reviewedLauncher(goal,installed,select)?.let{return it}
    }
    val apps=LocalGoal.vocabulary(goal,installed)
    val code=choose(LocalGoal.policy,LocalGoal.samples(apps),LocalGoal.grammar(apps),LocalGoal.prefix)
    fun visibility():String{
      progress("正在确认执行屏幕","Checking which display to use")
      return choose(LocalGoal.visibility,LocalGoal.surfaceExamples,LocalGoal.surfaces)
    }
    fun source():String {
      progress("正在确认信息来源","Checking where to look")
      val spec=LocalReview.source
      return choose(spec.rule,spec.examples,spec.grammar)
    }
    fun math():GoalPlan{
      if(!LocalGoal.mathChoice(code,apps))return GoalPlan(listOf(GoalStep("ask",value=if(english)"Which app and calculation do you want?" else "请确认要使用的应用和算式。")))
      progress("正在核对算式和操作方式","Checking the calculation")
      val review=choose(LocalGoal.mathRule,LocalGoal.mathExamples,LocalGoal.mathGrammar)
      return LocalGoal.confirmMath(code,review,goal,apps,english,::visibility)
    }
    if(LocalClock.candidate(code)){
      progress("正在核对操作目的","Checking the requested action")
      return LocalClock.review(code,goal,select,english,::math)
    }
    if(LocalGoal.mathChoice(code,apps))return math()
    val plan=LocalGoal.decode(code,goal,apps,english){
      if(LocalGoal.reviewNamed(code,apps)){
        progress("正在确认应用内的操作","Checking the requested app action")
        val mode=choose(LocalGoal.namedPolicy,LocalGoal.namedExamples,LocalGoal.namedSurfaces)
        // A preview of app contents is a larger operation than opening it.
        // Require the source check as well if the two reads disagree.
        if(mode=="查阅" && code.startsWith("打开") && source()!="应用")"不执行" else mode
      }else visibility()
    }
    check(plan.steps.none{it.tool=="timer" || it.tool=="alarm"})
    val resolved=LocalGoal.resolveStatus(plan,goal,apps,::source,review={
      choose(LocalGoal.namedPolicy,LocalGoal.namedExamples,LocalGoal.namedSurfaces)
    },english=english)
    return LocalReview.refine(resolved,english,::review)
  }
}
