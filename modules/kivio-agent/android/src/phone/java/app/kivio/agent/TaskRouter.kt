package app.kivio.agent

import app.kivio.agent.NavigationGoal.Goal

/** Bind *model-selected* capabilities and literal names to installed applications.
 * Neither UI text nor a word in a user request may choose a route by itself. */
internal object TaskRouter {
  private data class Skill(val id:String,val labels:List<String>,val packages:List<String>)
  private fun skill(id:String,labels:String,packages:String)=
    Skill(id,labels.split('|'),packages.split('|'))

  private val skills=listOf(
    skill("clock","时钟|闹钟|Clock","com.android.deskclock|com.google.android.deskclock|com.sec.android.app.clockpackage|com.huawei.deskclock"),
    skill("files","文件|文件管理|文件管理器|Files|My Files","com.android.documentsui|com.google.android.documentsui|com.google.android.apps.nbu.files|com.mi.android.globalFileexplorer|com.android.fileexplorer"),
    skill("calendar","日历|Calendar","com.android.calendar|com.google.android.calendar"),
    skill("gallery","相册|图库|照片|Gallery|Photos","com.android.gallery3d|com.google.android.apps.photos|com.miui.gallery"),
    skill("weather","天气|Weather","com.miui.weather2|com.huawei.android.totemweather"),
    skill("maps","地图|高德地图|百度地图|Maps","com.autonavi.minimap|com.baidu.BaiduMap|com.google.android.apps.maps"),
    skill("calculator","计算器|Calculator","com.android.calculator2|com.google.android.calculator|com.miui.calculator|com.sec.android.app.popupcalculator|com.oneplus.calculator|com.coloros.calculator|com.vivo.calculator|org.fossify.math"),
    skill("browser","浏览器|Chrome|Firefox|Browser","com.android.chrome|org.mozilla.firefox|com.android.browser"),
    skill("mail","邮件|邮箱|Gmail|Outlook|电子邮件","com.google.android.gm|com.microsoft.office.outlook|com.android.email"),
    skill("notes","备忘录|便签|笔记|Notes|Keep Notes","com.miui.notes|com.google.android.keep"),
    skill("social","微博|小红书|Reddit|Mastodon|Tusky","com.twitter.android|com.sina.weibo|com.xingin.xhs|com.reddit.frontpage|org.joinmastodon.android|com.keylesspalace.tusky"),
    skill("music","音乐|网易云音乐|QQ音乐|Music|Spotify","com.netease.cloudmusic|com.tencent.qqmusic|com.spotify.music")
  )
  // Check the transport boundary only. The model already has the whole request,
  // including quoted negatives and constraints such as "do not interrupt me".
  fun accepts(text:String)=text.trim().length in 1..8000 && '\u0000' !in text
  private fun Skill.preferred(app:TargetApp)=
    id=="calculator" && app.defaultCalculator || id=="music" && app.defaultMusic
  private fun Skill.matches(app:TargetApp)=preferred(app) || app.packageId in packages ||
    labels.any{it.equals(app.title,true)}
  private fun find(skill:Skill,apps:List<TargetApp>):TargetApp?{
    apps.singleOrNull{skill.preferred(it)}?.let{return it}
    // A capability is not permission to pick an arbitrary social account.
    // The planner can still bind an explicit platform when several exist.
    if(skill.id=="social")return apps.singleOrNull{it.packageId in skill.packages}
    // A package's position in the catalogue cannot resolve an ambiguity.
    return apps.singleOrNull{skill.matches(it)}?.takeIf{it.packageId in skill.packages}
  }
  // A localized category selected by the model is an identity only if
  // exactly one installed handler agrees. Never assign by package priority,
  // a suffix, or a branded alias. Social labels can themselves be brands.
  fun uniqueReadHandler(name:String,apps:List<TargetApp>,capability:String?=null):TargetApp?{
    val skill=skills.singleOrNull{if(capability==null)it.labels.first().equals(name,true) else it.id==capability}?:return null
    if(skill.id=="social" || skill.id=="mail" || apps.any{it.title.equals(name,true)})return null
    if(capability!=null && (AppNames.conflicts(name,skill.labels) ||
        skills.any{it.labels.any{label->label.equals(name,true)}} ||
        bind(name,apps,name)!=null))return null
    val app=apps.singleOrNull{skill.matches(it)}?:return null
    if(!skill.preferred(app) && app.packageId !in skill.packages || MessageChannel.aliases.any{it.packageId==app.packageId} ||
        options(listOf(app.title),apps).singleOrNull()!=app.title || bind(app.title,apps,app.title)!=app ||
        bind(skill.id,apps,skill.id)!=app)return null
    return app
  }
  /** The non-UI routing request sees only this vocabulary and the user's goal. */
  fun capabilities(apps:List<TargetApp>)=skills.filter{find(it,apps)!=null}.map{it.id}
  // Match only the capability already selected for the independent read.
  // Localized names come from the same catalogue as the actual binding.
  fun mentionsCapability(text:String,target:String)=skills.singleOrNull{it.id.equals(target,true)}
    ?.labels?.any{AgentContext.namedApp(text,it)}==true
  fun knownHandler(id:String,app:TargetApp)=skills.any{it.id==id && app.packageId in it.packages}
  fun description(id:String)=when(id){
    "clock" -> "闹钟、时间、计时"
    "files" -> "本地文件、文件名、下载目录"
    "calendar" -> "日历、约会、日程"
    "gallery" -> "相册、照片"
    "weather" -> "天气"
    "maps" -> "地图、路线"
    "calculator" -> "计算器"
    "browser" -> "浏览网页"
    "mail" -> "邮件"
    "notes" -> "便签和笔记"
    "social" -> "搜索社交平台公开帖子和资料"
    "music" -> "音乐"
    else -> ""
  }
  private val xLiteral=Regex("(?<![a-zA-Z0-9_])[Xx](?![a-zA-Z0-9_])")
  fun canReadPosts(target:String,prompt:String,apps:List<TargetApp>):Boolean{
    if(prompt.length !in 1..280 || !prompt.contains(target,true) || PublicWeb.privateScope(prompt) ||
       !PublicWeb.Topic(prompt).hasTerms || ScreenPrivacy.scrub(prompt)!=prompt)return false
    val app=bind(target,apps,prompt)?:return false
    return PublicQuery.supports(app.packageId,prompt)
  }
  fun bind(target:String,apps:List<TargetApp>,prompt:String):TargetApp?{
    val wanted=target.trim()
    if(wanted.isEmpty() || AgentContext.qualifiedApps(prompt,wanted).isNotEmpty())return null
    if(!wanted.equals(prompt,true) && AppNames.compounds(prompt,apps).any{AppNames.abbreviated(it,wanted)})return null
    val generic=skills.singleOrNull{it.id==wanted.lowercase()}
    if(generic!=null){
      // A literal launcher name can still be selected when a generic
      // capability is unavailable or ambiguous. It must be in the request.
      if(generic.id!="social" && generic.id!="mail" && AgentContext.namedApp(prompt,wanted) &&
          apps.any{it.title.equals(wanted,true)})
        return apps.singleOrNull{it.title.equals(wanted,true)}
      return find(generic,apps)
    }
    // Only resolve a model-supplied literal name if the user actually named it.
    // Neither packages nor a complete inventory leave the phone.
    MessageChannel.from(wanted)?.let { channel->
      if(!channel.namedIn(prompt))return null
      return apps.singleOrNull{it.packageId==channel.packageId}
    }
    if(!prompt.contains(wanted,true))return null
    if(wanted.equals("X",true) && !xLiteral.containsMatchIn(prompt))return null
    if(NavigationGoal.alias("com.twitter.android",wanted))
      return apps.singleOrNull{it.packageId=="com.twitter.android"}
    val direct=apps.filter{it.title.equals(wanted,true) || NavigationGoal.alias(it,wanted)}
    if(direct.isNotEmpty())return direct.singleOrNull()
    return null
  }

  // Keep the literal full name on the route. A prefix and a translated
  // category cannot independently authorize two different applications.
  fun readNames(prompt:String,apps:List<TargetApp>,eligible:List<Pair<String,String>>):List<Pair<String,String>>{
    if(prompt.isBlank())return eligible
    val names=AppNames.compounds(prompt,apps)
    if(names.isEmpty())return eligible
    val name=names.singleOrNull()?:return emptyList()
    val rest=prompt.replace(name," ",ignoreCase=true)
    if(eligible.any{AgentContext.namedApp(rest,it.second)})return emptyList()
    val app=bind(name,apps,prompt)?:return emptyList()
    if(eligible.none{it.first==app.packageId} || !MessageChannel.validLabel(name) ||
        MessageChannel.from(name)!=null || !NavigationGoal.safe(name))return emptyList()
    return listOf(app.packageId to name)
  }

  // A model checks the names it supplied. Do not substitute the launcher
  // title or reveal other installed apps when a verified alias matched.
  fun availableCandidates(proposed:List<String>,apps:List<TargetApp>):List<String> =
    proposed.distinctBy{it.lowercase()}.take(5).filter{name->
      MessageChannel.validLabel(name) && bind(name,apps,name)!=null
    }

  // Resolve labels and localized aliases using the same package checks
  // as execution. Only the labels explicitly suggested can be offered.
  fun options(proposed:List<String>,apps:List<TargetApp>):List<String>{
    val labels=apps.groupingBy{it.title.lowercase()}.eachCount()
    return proposed.mapNotNull{label->
      val app=bind(label,apps,label)?:return@mapNotNull null
      if(labels[app.title.lowercase()]!=1 || bind(app.title,apps,app.title)!=app)return@mapNotNull null
      // A renamed launcher need not contain the channel's name. Preserve
      // a recognizable, round-trippable label only for its verified package.
      val channel=MessageChannel.aliases.firstOrNull{it.packageId==app.packageId}
      if(channel!=null && MessageChannel.from(app.title)!=channel)channel.label else app.title
    }.distinctBy{it.lowercase()}.take(5)
  }

  /** Suggestions never choose or launch an app. The inventory stays here.
   * An exact name or a user selected label must pass bind() again later. */
  fun unresolved(steps:List<GoalStep>,apps:List<TargetApp>,prompt:String,english:Boolean,
                 romanize:(String)->String):TaskHelp?{
    for(step in steps){
      if(step.tool !in setOf("phone","open"))continue
      val raw=step.target.trim()
      val target=AgentContext.qualifiedApps(prompt,raw).singleOrNull()?:raw
      if(bind(raw,apps,prompt)!=null){
        step.lookup?.let{if(!it.grounded(prompt))return TaskHelp.lookup(it.contact,
          if(english)"I couldn’t match that name to your request." else "计划里的名称和你的原话对不上，尚未打开。",english)}
        continue
      }
      val generic=skills.singleOrNull{it.id==target.lowercase()}
      val grounded=target.length in 2..48 && LookupTarget.accepts(target) && prompt.contains(target,true)
      val labels=apps.groupBy{it.title.lowercase()}
      val candidate=NameEvidence(target,romanize)
      val ordinary=(step.tool=="open" && step.value.isBlank() || step.tool=="phone" && step.value=="inspect") &&
        steps.none{it.lookup!=null || it.contactDetail.isNotBlank() || it.tool=="message"} &&
        MessageChannel.from(target)==null && !NavigationGoal.alias("com.twitter.android",target)
      // A category is eligible only when the user actually named it. Never
      // reduce an unknown branded name to its suffix to suggest a substitute.
      val category=if(!ordinary)null else generic?:skills.firstOrNull{it.labels.first().equals(target,true)}
      val terms=category?.let{listOf(it.id,it.labels.first())}.orEmpty()
        .takeIf{names->names.any{prompt.contains(it,true)}}.orEmpty()
      fun safe(label:String)=MessageChannel.validLabel(label) && MessageChannel.from(label)==null &&
        NavigationGoal.safe(label) && ScreenPrivacy.scrub(label)==label &&
        !ScreenPrivacy.sensitiveCaption.containsMatchIn(label)
      val available=apps.filter{a->
        labels[a.title.lowercase()]?.size==1 && LookupTarget.accepts(a.title) && a.title.length<=48 &&
          (!ordinary || safe(a.title) && MessageChannel.aliases.none{it.packageId==a.packageId} &&
            !knownHandler("mail",a)) && bind(a.title,apps,a.title)==a
      }
      val names=if(ordinary && grounded && generic==null && safe(target))
        AppNames.candidates(target,available,romanize) else emptyList()
      val matches=available.mapNotNull{a->
        when{
          terms.any{a.title.contains(it,true)}->a.title to 5
          generic!=null->if(a.packageId in generic.packages || generic.labels.any{it.equals(a.title,true)})
            a.title to 0 else null
          !grounded || MessageChannel.from(target)!=null || NavigationGoal.alias("com.twitter.android",target)->null
          else->{
            val score=candidate.match(a.title)
            when {
              score!=NameEvidence.Match.NONE->a.title to score.ordinal
              a.title.contains(target,true)->a.title to 5
              else->null
            }
          }
        }
      }.sortedBy{it.second}.map{it.first}
      val choices=(names.map{it.title}+matches).distinctBy{it.lowercase()}.take(5).map{FriendChoice(it,"")}
      val name=if(generic!=null && !english)description(generic.id) else if(grounded || generic!=null)target else ""
      val detail=if(english){
        if(name.isBlank())"No unique app matched. I haven’t opened anything."
        else "I couldn’t identify “$name”. Nothing was opened."
      }else if(name.isBlank())"没找到唯一对应的应用，尚未打开。" else "没能确定「$name」对应哪个应用，尚未打开。"
      val title=when{
        choices.isEmpty()->if(english)"What’s the app called on your phone?" else "桌面上的应用叫什么？"
        choices.size==1->if(english)"Did you mean “${choices.single().name}”?" else "你指的是「${choices.single().name}」吗？"
        else->if(english)"Which app should I use?" else "用哪个应用继续？"
      }
      return TaskHelp(title,detail,if(english)"App name" else "补充应用名称",choices=choices,appSlot=true)
    }
    return null
  }

  fun fromCapabilities(names:List<String>,apps:List<TargetApp>):List<Goal>{
    if(names.isEmpty() || names.distinct().size!=names.size)return emptyList()
    return names.map{id->
      val skill=skills.singleOrNull{it.id==id}?:return emptyList()
      Goal(find(skill,apps)?:return emptyList(),"")
    }
  }

  fun resolve(steps:List<GoalStep>, apps:List<TargetApp>, prompt:String):List<Goal> {
    if(!accepts(prompt))return emptyList()
    return steps.map { step ->
      if(step.tool !in GoalPlan.phoneTools || step.surface=="visible")return emptyList()
      val target=if(step.tool=="calculate")"calculator" else step.target
      val app=bind(target,apps,prompt)?:return emptyList()
      if(step.lookup?.grounded(prompt)==false)return emptyList()
      Goal(app,step.objective.ifBlank{step.value},step.lookup)
    }
  }
}

/** Direct, verifiable actions cost no model calls. No visual retry for a
 * protected page. A bare canvas gets one fresh observation before vision. */
internal object AutoStep {
  // Only report a checked file filter and an explicit empty state. A short
  // accessibility tree alone says nothing about the number of results.
  fun filterResult(page:ObservedPage,goal:Goal):String{
    if(page.blocked || page.app!=goal.app.packageId ||
       page.app !in setOf("com.android.documentsui","com.google.android.documentsui"))return ""
    val filter=listOf("图片","视频","音频","文档").firstOrNull{kind->
      NavigationGoal.names(kind).any{it.equals(goal.query,true)}
    }?:return ""
    if(page.unique(filter)?.selected!=true)return ""
    val empty=page.fileMessage.matches(Regex("(?:No matches(?: in .+)?|No results(?: found)?|没有匹配项|未找到匹配项|.*中没有匹配项|没有符合条件的文件)[。.]?",RegexOption.IGNORE_CASE))
    return if(empty)"当前文件夹里没有找到"+filter+"。" else "已切换到"+filter+"列表。"
  }
  fun namedByVision(node:Control,choice:Decision,goal:String):Boolean{
    if(choice.reason!="vision" || choice.type!="tap" || node.kind!="tap" ||
      node.role !in setOf("Button","ImageButton") || choice.value.length !in 1..24 ||
      !NavigationGoal.safe(choice.value))return false
    return listOf("菜单","返回","搜索").any{NavigationGoal.names(it).any{word->word.equals(choice.value,true)}} ||
      NavigationGoal.names(choice.value).any{goal.contains(it,true)}
  }
  fun empty(page:ObservedPage)=!page.blocked && page.text.none{it.isNotBlank()} &&
    page.nodes.none{it.label.isNotBlank()||it.key.isNotBlank()||it.kind=="search"}
}
