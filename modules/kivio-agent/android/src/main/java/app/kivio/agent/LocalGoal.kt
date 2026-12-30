package app.kivio.agent

/**
 * The optional 0.5B model can choose compact labels far more reliably than it can
 * emit nested JSON. All parsing here is of constrained MODEL OUTPUT. No textual
 * pattern in the user request routes a tool. The regular plan decoder and actual
 * device permission checks still apply.
 */
internal object LocalGoal {
  const val policy="根据整句话只回答用户最想做的一件事，保留应用名。仅讨论、提问、否定、要求危险操作时只回答问题。"
  const val prefix="用户希望我"
  private val baseExamples=listOf(
    "电池、存储、时间都报给我" to "查询手机状态",
    "现在几点钟" to "告诉你时间",
    "我还剩下足够的存储空间吗" to "查询可用存储",
    "交给电脑做这个任务" to "请求电脑处理",
    "帮我在电脑的指定项目开个终端" to "打开电脑终端",
    "看电脑工程里的源文件" to "打开电脑文件",
    "看看电脑项目改了哪些代码" to "查询电脑改动",
    "切到电脑工作区" to "打开电脑工作区",
    "Show my desktop project changes" to "查询电脑改动",
    "Browse the repository files on my computer" to "打开电脑文件",
    "请电脑分析一下当前项目" to "请求电脑处理",
    "手机上的终端" to "打开Linux终端",
    "查询 GitHub 上的 llama.cpp" to "搜索代码：llama.cpp",
    "查一下网上的天气预报" to "搜索网页：天气预报",
    "明天早晨6点半叫我起床" to "设置闹钟：06:30",
    "定个晚上九点响的闹钟" to "设置闹钟：21:00",
    "用计算器把7乘以3" to "计算：7*3",
    "请用计算器算一算 3+1" to "计算：3+1",
    "定一个2分钟计时器" to "设置计时器：2分钟",
    "画面中的图片是什么颜色" to "分析当前图片",
    "读一下当前屏幕上的内容" to "识别屏幕文字",
    "查看当前界面" to "分析当前图片",
    "上次的结果是什么" to "回答问题",
    "先查看相册，再打开音乐" to "先操作相册再操作音乐",
    "不要切前台，帮我在后台打开相册" to "在后台打开相册",
    "进入无线设置" to "打开WiFi设置",
    "Could you please open Maps?" to "打开地图",
    "Please launch the browser." to "打开浏览器"
  )
  private val lastExamples=listOf(
    "我想直接进入相册" to "打开相册",
    "把闹钟打开我来定时间" to "打开时钟",
    "不要启动相册，教我操作" to "回答问题",
    "今天暂时不操作" to "回答问题"
  )

  // Teach a separate, constrained argument only when the launcher offers a
  // literal name. Other requests keep the smaller, shared prefix.
  // Distinguish a public lookup from a similarly worded desktop or device
  // request, without inferring a destination from a substring in the goal.
  val examples=baseExamples+listOf(
    "电脑不用查，我想知道手机的剩余内存" to "查询手机状态",
    "上网查一下北京的空气质量" to "搜索网页：北京的空气质量",
    "帮我搜索网上的城市新闻" to "搜索网页：城市新闻",
    "请在维基百科里查询爱因斯坦" to "搜索维基百科：爱因斯坦"
  )+lastExamples
  private val namedRequests=listOf(
    "电池、存储、时间都报给我" to "查询手机状态",
    "现在几点钟" to "告诉你时间",
    "我还剩下足够的存储空间吗" to "查询可用存储",
    "帮我在电脑的指定项目开个终端" to "打开电脑终端",
    "看看电脑项目改了哪些代码" to "查询电脑改动",
    "切到电脑工作区" to "打开电脑工作区",
    "查一下网上的天气预报" to "搜索网页：天气预报",
    "用计算器把7乘以3" to "计算：7*3",
    "读一下当前屏幕上的内容" to "识别屏幕文字",
    "上次的结果是什么" to "回答问题",
    "不要切前台，帮我在后台打开相册" to "在后台打开相册",
    "Could you please open Maps?" to "打开地图",
    "Please launch the browser." to "打开浏览器",
    "去相册找一下这周的照片" to "查看相册",
    "查一下豆瓣的本周热门电影" to "查看豆瓣",
    "不要打开邮件，只要查手机的时间" to "告诉你时间",
    "看看邮件有哪几封最新的信" to "查看邮件",
    "帮我查一下微博上关于AI的消息" to "查看微博",
    "请帮忙查阅公告栏的通知" to "查看公告栏",
    "Read the latest posts in Reddit" to "查看Reddit",
    "不要去相机，我想知道还剩多少电" to "查询电池电量",
    "查找文档里的词语" to "查看文档",
    "What time is it? Leave Maps closed." to "告诉你时间",
    "帮忙总结一下推特里的内容" to "查看推特",
    "看看X上最近的动态" to "查看X",
    "我想直接进入相册" to "打开相册",
    "不要启动相册，教我操作" to "回答问题",
    "今天暂时不操作" to "回答问题"
  )

  const val mathRule="读整句。请我在计算器中完成算式选计算。单纯求值或无需应用时选口算。明确要求前台计算选前算。没算式只打开选打开。否定、用法、历史选不执行。"
  const val mathGrammar="root ::= \"打开\" | \"不执行\" | ((\"计算：\" | \"口算：\" | \"前算：\") [0-9]{1,8} [*/+-] [0-9]{1,8})"
  val mathExamples=listOf(
    "把计算器调出来，我想自己用" to "打开",
    "帮我用计算器算12乘4" to "计算：12*4",
    "5加3是多少" to "口算：5+3",
    "打开计算器，算一下四乘六等于多少" to "计算：4*6",
    "如何打开计算器" to "不执行",
    "Open Calculator and calculate 4x5" to "计算：4*5",
    "Open Calculator" to "打开",
    "打开计算器帮我计算 27-16 等于多少" to "计算：27-16",
    "不用计算器，直接算25乘9" to "口算：25*9",
    "帮我算一下6÷3" to "口算：6/3",
    "请别开计算器" to "不执行",
    "打开计算器算一下 7×3" to "计算：7*3",
    "不要计算，只打开计算器" to "打开",
    "用计算器算六乘三" to "计算：6*3",
    "在计算器中查看历史" to "不执行",
    "请在前台用计算器算9+2" to "前算：9+2",
    "Open Calculator for me" to "打开",
    "Launch Calculator and enter 8 times 3" to "计算：8*3",
    "What is 7*5?" to "口算：7*5",
    "启动计算器并计算 18÷3" to "计算：18/3",
    "Calculate 28-13 in your head, without using the app" to "口算：28-13",
    "请在后台用计算器核对24×5" to "计算：24*5"
  )


  const val visibility="通读整句。只要求启动应用、用户自己接手都选前台。明确要求不切屏或在后台才选后台。问用法、否定和引用不执行。"
  const val surfaces="root ::= \"前台\" | \"后台\" | \"不执行\""
  val surfaceExamples=listOf(
    "打开音乐" to "前台",
    "带我去音乐界面" to "前台",
    "我不想打开相册" to "不执行",
    "在副屏打开相机" to "后台",
    "请把相机切到前台" to "前台",
    "怎么打开日历" to "不执行",
    "请打开日历" to "前台",
    "打开日历，我来添加日程" to "前台",
    "不要切走，打开音乐" to "后台",
    "把‘打开相机’翻译成英文" to "不执行",
    "把便签打开给我看" to "前台",
    "Open Settings" to "前台",
    "Show Calendar on my screen" to "前台",
    "How can I open Music?" to "不执行",
    "Please open Music" to "前台",
    "Don't open the camera" to "不执行",
    "Launch the browser in the foreground" to "前台",
    "帮我打开地图" to "前台",
    "帮我打开地图，我自己选路线" to "前台",
    "别启动浏览器" to "不执行",
    "打开闹钟，前台应用不要被顶掉" to "后台",
    "打开文件，我自己操作" to "前台",
    "怎样启动时钟" to "不执行",
    "打开相机" to "前台",
    "帮我开启时钟" to "前台",
    "怎么打开相册" to "不执行",
    "先调出地图" to "前台",
    "在后台打开音乐，不要打扰我" to "后台",
    "开一下相册" to "前台",
    "请在前台打开日历" to "前台",
    "帮我进入浏览器，不要切到主屏" to "后台",
    "请把时钟切到面前，我自己来操作" to "前台",
    "从哪里打开手机里的音乐" to "不执行",
    "Show the app on my phone screen" to "前台",
    "在后台启动时钟" to "后台",
    "Open the camera in the background" to "后台",
    "帮我打开计算器" to "前台",
    "计算器放副屏，别影响我" to "后台",
    "打开一个软件" to "前台",
    "帮我打开相册" to "前台"
  )

  const val namedPolicy="看整句话判断目标。要在应用里读消息、搜索内容选查阅。只要打开应用、交给用户操作选前台。明确要求后台或不要切屏才选后台。教用法、引用、否定选不执行。"
  const val namedSurfaces="root ::= \"前台\" | \"后台\" | \"不执行\" | \"查阅\""
  val namedExamples=listOf(
    "怎么打开微博" to "不执行",
    "帮我打开微博" to "前台",
    "看看微博里的新消息" to "查阅",
    "带我去相册选照片" to "前台",
    "X这个软件怎么用" to "不执行",
    "Please open X." to "前台",
    "Read recent posts on X" to "查阅",
    "Open Mail on my main screen" to "前台",
    "Don't read my messages" to "不执行",
    "去邮件里找一下发票" to "查阅",
    "打开相册，我来挑选" to "前台",
    "请打开X" to "前台",
    "后台打开音乐" to "后台",
    "启动X" to "前台",
    "帮我打开X看看新发的动态" to "查阅",
    "不要打开音乐" to "不执行",
    "在副屏打开X" to "后台",
    "X是什么" to "不执行",
    "在微博查一下手机发布信息" to "查阅",
    "教我怎么使用微博" to "不执行",
    "打开X" to "前台",
    "切到音乐界面，我自己来" to "前台",
    "打开音乐" to "前台",
    "打开新闻应用查一下最新通知" to "查阅",
    "去邮箱里查看最新收到的信息" to "查阅"
  )

  private val fixedApps=mapOf(
    "时钟" to "clock", "文件" to "files", "计算器" to "calculator", "浏览器" to "browser",
    "相册" to "gallery", "音乐" to "music", "便签" to "notes", "地图" to "maps",
    "天气" to "weather", "邮件" to "mail", "日历" to "calendar", "社交应用" to "social"
  )
  private val simple=mapOf(
    "回答问题" to "chat", "查询手机状态" to "status", "识别屏幕文字" to "screen_text",
    "分析当前图片" to "screen_image", "打开WiFi设置" to "wifi", "打开蓝牙设置" to "bluetooth",
    "打开电池设置" to "battery", "打开Linux终端" to "linux"
  )
  private val parameters=mapOf("设置闹钟" to "alarm","日程" to "calendar","地图" to "map")
  private val sources=mapOf("搜索网页" to "网页","搜索代码" to "GitHub","搜索维基百科" to "维基百科","搜索Hacker News" to "Hacker News")
  private val appNames=listOf("时钟","文件","计算器","浏览器","相册","微信","音乐","便签","地图","天气",
    "邮件","日历","社交应用","相机","短信","联系人","视频")
  private val appLabel=Regex("""(?:\p{L}|[\p{L}\p{N} ._+-]{2,42})""")
  // After the intent model chose action, a single quoted launcher may be
  // enough for a second, small decision. A positive answer must also account
  // for the entire utterance. Never discard an extra clause or infer a label
  // from a category. All other goals retain the full planner and its reviews.
  private val launchReview=LocalQuestion(
    "用户只要求立即把一个应用打开到前台，选择打开。后台、查内容、执行其他操作、否定和提问都选其他。",
    listOf("请在后台打开相册" to "其他","打开画板" to "打开",
      "How do I open the app?" to "其他","Open Sketch" to "打开"),
    "root ::= \"打开\" | \"其他\"","")
  private val launchPhrase=Regex("""(?:(?:请)?(?:帮我)?(?:打开|启动)\s*|(?:please +)?(?:open|launch) +)""",
    RegexOption.IGNORE_CASE)
  fun reviewedLauncher(goal:String,labels:List<String>,choose:(LocalQuestion)->String):GoalPlan?{
    val text=goal.trim().removeSuffix("。").removeSuffix(".")
    if(text.length !in 3..64)return null
    val label=labels.singleOrNull{it.isNotBlank() && text.endsWith(it,true) && appLabel.matches(it)}
      ?:return null
    val lead=text.dropLast(label.length)
    if(!launchPhrase.matches(lead))return null
    if(choose(launchReview.copy(input=goal))!="打开")return null
    return GoalPlan(listOf(GoalStep("open",label,surface="visible")))
  }
  private fun mentioned(goal:String,label:String):Boolean {
    if(label.length!=1)return goal.contains(label,true)
    // A one-letter launcher name is valid, but an embedded character in a
    // longer identifier must never enable a tool argument (e.g. X in Xbox).
    return Regex("(?<![A-Za-z0-9_])"+Regex.escape(label)+"(?![A-Za-z0-9_])",RegexOption.IGNORE_CASE)
      .containsMatchIn(goal)
  }
  private val expression=Regex("""[0-9]{1,8}[×÷+*/-][0-9]{1,8}""")
  private val number=Regex("""[0-9]+(?:\.[0-9]+)?""")
  private val spokenNumber=Regex("""[0-9]+(?:\.[0-9]+)?|[零〇一二两三四五六七八九十百千万]+""")

  private fun operandsQuoted(value:String,goal:String):Boolean {
    // No intent inference here. Validate both operands of the chosen tool in
    // order and never substitute the example equation for missing arguments.
    val quoted=spokenNumber.findAll(goal).mapNotNull{match->
      val s=match.value
      if(s.first() in '0'..'9')s
      else if(s.length<=4)runCatching{ClockValue.number(s).toString()}.getOrNull()
      else null
    }.toList()
    val operands=number.findAll(value).map{it.value}.toList()
    return quoted.windowed(2).any{it==operands}
  }

  /** Optional app names are restricted to the user's exact text, kept entirely local. */
  fun vocabulary(goal:String,labels:List<String>):List<String> = appNames+labels.asSequence()
    .filter{it !in appNames && it !in fixedApps.values && appLabel.matches(it) && !it.contains("再操作") && mentioned(goal,it)}
    .distinct().take(24).toList()

  // Dynamic names come only from installed launcher labels quoted by the
  // user. Generic capabilities (including localized Calculator/Clock) keep
  // their own tools and are not promoted into unrestricted app reading.
  private fun literals(apps:List<String>)=apps.filter{it !in appNames && it.lowercase() !in fixedApps.values}
  fun samples(apps:List<String>)=if(literals(apps).isEmpty())examples else namedRequests
  fun reviewNamed(code:String,apps:List<String>)=literals(apps).any{code=="打开$it" || code=="查看$it"}

  /** Resolve the small model's conflict between an app and device status.
   * Neither a label nor a single classifier grants permission. Reuse the
   * named-app review and normal plan path. Never promote chat or an editor. */
  fun resolveStatus(plan:GoalPlan,goal:String,apps:List<String>,
                    source:()->String,review:()->String,english:Boolean=false):GoalPlan {
    if(plan.steps.singleOrNull()?.tool!="status")return plan
    val candidates=literals(apps).filter{mentioned(goal,it)}
    if(candidates.isEmpty())return plan
    fun clarify()=GoalPlan(listOf(GoalStep("ask",value=if(english)"Do you want to read the app or check the device status?" else "想查看应用里的内容，还是本机状态？")))
    return when(source()){
      "本机"->plan
      "不操作"->GoalPlan(listOf(GoalStep("chat")))
      "应用"->{
        val app=candidates.singleOrNull()?:return clarify()
        when(review()){
          "查阅"->decode("查看"+app,goal,apps,english){"查阅"}
          "不执行"->GoalPlan(listOf(GoalStep("chat")))
          else->clarify()
        }
      }
      else->clarify()
    }
  }

  // The compact model sometimes stops at "open" in a compound request.
  // Only reconsider its own calculator label. This cannot turn chat, a
  // different app, or a search into an action.
  fun mathChoice(code:String,apps:List<String>):Boolean{
    if(code.startsWith("计算："))return true
    val label=when{
      code.startsWith("打开")->code.removePrefix("打开")
      code.startsWith("在后台打开")->code.removePrefix("在后台打开")
      else->return false
    }
    return label in apps && (fixedApps[label]?:label).equals("calculator",ignoreCase=true)
  }

  fun confirmMath(code:String,review:String,goal:String,apps:List<String>,english:Boolean=false,visibility:()->String):GoalPlan{
    require(mathChoice(code,apps))
    fun one(step:GoalStep)=GoalPlan(listOf(step))
    fun clarify()=one(GoalStep("ask",value=if(english)"Please confirm the calculation. I haven’t used Calculator yet." else "请确认一下算式，我还没有操作计算器。"))
    val primary=code.substringAfter("计算：","")
    if(review=="不执行")return one(GoalStep("chat"))
    if(review=="打开"){
      // Do not silently discard a calculation if the two reads disagree.
      if(primary.isNotEmpty())return clarify()
      return decode(code,goal,apps,english,visibility)
    }
    val task=review.substringBefore("：")
    require(task in setOf("计算","口算","前算"))
    val value=review.substringAfter("：","")
    require(expression.matches(value))
    fun canonical(exp:String)=exp.replace('×','*').replace('÷','/')
    if(primary.isNotEmpty() && canonical(primary)!=canonical(value))return clarify()
    if(!operandsQuoted(value,goal))return clarify()
    if(task=="口算"){
      if(Arithmetic.parse(value)==null)return one(GoalStep("chat"))
      return one(GoalStep("arithmetic",value=value))
    }
    // Foreground requires a separate agreement. The first pass may already
    // have constrained this to the secondary display.
    val surface=if(task!="前算" || code.startsWith("在后台打开"))"background" else when(visibility()){
      "前台"->"visible"
      "后台"->"background"
      "不执行"->return one(GoalStep("chat"))
      else->error("invalid visibility")
    }
    return one(GoalStep("calculate","calculator",value,surface=surface))
  }

  fun grammar(apps:List<String>):String {
    require(apps.isNotEmpty() && apps.all{appLabel.matches(it)})
    val names=apps.joinToString(" | "){"\"$it\""}
    val labels=literals(apps).joinToString(" | "){"\"$it\""}
    val read=if(labels.isEmpty())"" else "\"查看\" ($labels) | "
    return """
      root ::= simple | apps | params
      simple ::= "回答问题" | "查询手机状态" | "告诉你时间" | "查询电池电量" | "查询可用存储" | "识别屏幕文字" | "分析当前图片" | "请求电脑处理" | "打开电脑终端" | "打开电脑文件" | "查询电脑改动" | "打开电脑工作区" | "打开WiFi设置" | "打开蓝牙设置" | "打开电池设置" | "打开Linux终端" | "请用户确认"
      apps ::= ${read}("打开" | "在后台打开" | "在后台操作") app | "操作" app | "先操作" app "再操作" app ("再操作" app)*
      params ::= (("搜索网页：" | "搜索代码：" | "搜索维基百科：" | "搜索Hacker News：") text) | ("计算：" expr) | ("设置计时器：" number ("分钟" | "秒")) | ("设置闹钟：" time) | ("日程：" text) | ("地图：" text)
      app ::= $names
      text ::= [^，。；：\n"]{1,40}
      number ::= [1-9][0-9]?[0-9]?
      time ::= [0-2][0-9] ":" [0-5][0-9]
      expr ::= [0-9]{1,8} [×÷+*/-] [0-9]{1,8}
    """.trimIndent()
  }

  fun decode(code:String,goal:String,apps:List<String>,english:Boolean=false,checkSurface:()->String):GoalPlan {
    fun one(step:GoalStep)=GoalPlan(listOf(step))
    fun target(label:String):String {
      require(label in apps)
      return fixedApps[label]?:label
    }
    simple[code]?.let{return one(GoalStep(it))}
    when(code){
      "告诉你时间"->return one(GoalStep("status",value="time"))
      "查询电池电量"->return one(GoalStep("status",value="battery"))
      "查询可用存储"->return one(GoalStep("status",value="storage"))
      "请求电脑处理" -> return one(GoalStep("computer",delivery="request"))
      "打开电脑终端" -> return one(GoalStep("computer",delivery="terminal"))
      "打开电脑工作区" -> return one(GoalStep("computer",delivery="open"))
      "打开电脑文件" -> return one(GoalStep("computer",delivery="files"))
      "查询电脑改动" -> return one(GoalStep("computer",delivery="diff"))
      "请用户确认" -> return one(GoalStep("ask",value=if(english)"What would you like me to do?" else "请再说具体一点，想让我做什么？"))
    }
    val field=code.substringBefore("：")
    val value=code.substringAfter("：","").trim()
    if(value.isNotBlank()){
      if(field=="设置计时器"){
        val unit=when {
          value.endsWith("分钟")->"分钟"
          value.endsWith("秒")->"秒"
          else->error("missing timer unit")
        }
        val amount=value.removeSuffix(unit)+if(unit=="秒")"s" else ""
        ClockValue.seconds(amount)
        return one(GoalStep("timer",value=amount))
      }
      parameters[field]?.let{return one(GoalStep(it,value=value))}
      sources[field]?.let{return one(GoalStep("search",target=it,value=value))}
      if(field=="计算"){
        require(expression.matches(value))
        // A tiny model may invent operands. Verify quoted numeric arguments,
        // but never use them to choose the task.
        if(!operandsQuoted(value,goal))
          return one(GoalStep("ask",value=if(english)"What should I calculate? I haven’t used Calculator yet." else "请确认要计算的算式，我还没有操作计算器。"))
        return one(GoalStep("calculate","calculator",value))
      }
    }
    fun app(name:String,open:Boolean,mode:String="")=GoalStep(
      if(open)"open" else "phone",target(name),objective=if(open)"" else goal.take(320),surface=mode)
    return when {
      code.startsWith("先操作")->{
        val labels=code.removePrefix("先操作").split("再操作")
        require(labels.size>=2)
        GoalPlan(labels.map{app(it,false)})
      }
      code.startsWith("在后台打开")->one(app(code.removePrefix("在后台打开"),true,"background"))
      code.startsWith("在后台操作")->one(app(code.removePrefix("在后台操作"),false,"background"))
      code.startsWith("操作")->one(app(code.removePrefix("操作"),false))
      code.startsWith("打开") || code.startsWith("查看")->{
        val name=code.drop(2)
        val read=code.startsWith("查看")
        val named=reviewNamed(code,apps)
        require(name in apps && (!read || named))
        // A second, independent constrained read of the whole request can veto
        // a foreground handoff. No models are loaded for chat-only replies here.
        when(val surface=checkSurface()){
          "查阅"->{
            require(named)
            one(app(name,false,"background").copy(value="inspect"))
          }
          "前台","后台"->if(read)one(GoalStep("ask",value=if(english)"What should I look for in $name?" else "想让我在 ${name} 里查看什么？"))
            else one(app(name,true,if(surface=="前台")"visible" else "background"))
          "不执行"->one(GoalStep("chat"))
          else->error("invalid visibility")
        }
      }
      else->error("invalid plan")
    }
  }
}
