package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConversationAppChoiceTest {
  private val owner="original"
  private val player=TargetApp("test.player","SoundBox")
  private val apps=listOf(player.packageId to player.title,"invisible.app" to "OtherApp")
  private val goal="那你去帮我放一下这首歌吧"
  private fun row(q:String,a:String)=JSONObject().put("prompt",q).put("text",a).put("calls",JSONArray())
  private fun dialogue()=JSONArray().put(row("你知道 Luna North 吗","Luna North 是乐手。"))
    .put(row("你能给我推荐她最好听的一首歌吗","如果只选一首，我推荐《空の花》。还可以试试《Daybreak》。"))
  private fun history()=checkNotNull(RecentDialogue.capture(dialogue(),owner,reply=goal))
  private fun route(request:String=goal)=checkNotNull(DeviceSubject.Route.bind(owner,request,null,apps){player.packageId})
  private fun decide(route:DeviceSubject.Route,request:String,recent:RecentDialogue,answer:(String)->String):GoalPlan {
    var count=0
    val plan=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,recent,request,
      {_,rows->route.propose(rows,recent){_,input->
        count++
        JSONObject(answer(input)).put("request",if(route.continued)goal else request).toString()
      }}){_,_,_,_->error("extra model request")}
    assertEquals(1,count)
    return plan
  }
  private fun subject(output:String)=checkNotNull(decide(route(),goal,history()){output}.subject)

  @Test fun effectIsGroundedInThisRequestWithoutClassifyingTheRestOfTheSentence(){
    val recent=history()
    for((command,clause) in listOf(
        "用 SoundBox 听听首选，别动我的歌单" to "用 SoundBox 听听首选",
        "不要收藏，用 SoundBox 播放第一首" to "用 SoundBox 播放第一首",
        "SoundBox で最初の曲を流して。設定は変更しないで" to "SoundBox で最初の曲を流して",
        "Start the first one in SoundBox, without saving it" to "Start the first one in SoundBox")){
      val route=route(command)
      val raw=route.propose(checkNotNull(recent.read(owner)),recent){_,_->
        JSONObject().put("track",1).put("request",clause).toString()
      }!!.raw
      val plan=DeviceSubject.resolve(GoalPlan.decode(raw),raw,command,owner,recent.read(owner),recent,route)
      assertTrue(plan.subject!!.playback)
      assertEquals("空の花",plan.subject!!.name)
    }
    val deny="在 SoundBox 只查看，不要播放第一首"
    for(quote in listOf("播放第一首",goal," ","空の花")){
      val offer=route(deny).propose(checkNotNull(recent.read(owner)),recent){_,_->
        JSONObject().put("track",1).put("request",quote).toString()
      }
      assertEquals(DeviceSubject.Issue.ACTION,offer?.invalid)
    }
  }

  @Test fun aClauseHandleNamesOnlyThisOfferAndCannotSupplyAnObjectOrHistoricalAction(){
    val request="保持其他设置不变，去 SoundBox 播放第二首，别做其他操作。"
    val scope=route(request)
    val recent=checkNotNull(RecentDialogue.capture(dialogue(),owner,reply=request))
    val rows=checkNotNull(recent.read(owner))
    var key=""
    val proposal=checkNotNull(scope.propose(rows,recent){_,packet->
      val parts=JSONObject(packet).getJSONObject("requestParts")
      assertEquals(3,parts.length())
      key=parts.keys().asSequence().single{parts.getString(it)=="去 SoundBox 播放第二首"}
      JSONObject().put("track",2).put("request",key).toString()
    })
    assertNull(proposal.invalid)
    assertEquals("去 SoundBox 播放第二首",JSONObject(proposal.raw).getString("request"))
    val item=checkNotNull(DeviceSubject.resolve(GoalPlan.decode(proposal.raw),proposal.raw,request,owner,
      rows,recent,scope).subject)
    assertTrue(item.playback)
    assertEquals("Daybreak",item.name)
    for(bad in listOf(key,"r0.2","播放第二首","你知道 Luna North 吗")){
      val rejected=scope.propose(rows,recent){_,_->JSONObject().put("track",2).put("request",bad).toString()}
      assertEquals(DeviceSubject.Issue.ACTION,rejected?.invalid)
    }
  }

  @Test fun implicitPlaybackSharesTheNormalPlanAndDoesNotLeakIntoAReply(){
    val recent=history()
    val request="第一首，响起来吧"
    val playerRoute=route(request)
    var count=0
    val plan=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,recent,request,
      defaultPlayer={playerRoute}){_,_,rows,_->
      count++
      assertNotNull(rows)
      """{"tool":"phone","target":"music","value":"inspect","objective":"first","track":true,"subject":"空の花","playback":true,"request":"$request"}"""
    }
    assertEquals(1,count)
    assertTrue(plan.subject!!.viaCapability)
    assertTrue(plan.subject!!.permitsPackage(player.packageId))
    val chat=GoalPlan.decideWithEdits(owner,owner,{false},{false},null,null,recent,"讲个笑话",
      defaultPlayer={error("unrelated capability")}){_,_,_,_->"""{"tool":"chat"}"""}
    assertNull(chat.subject)
  }

  @Test fun picksThePrimaryWorkWithoutExportingInstalledApps(){
    val plan=decide(route(),goal,history()){input->
      assertFalse("OtherApp" in input || player.title in input || player.packageId in input)
      val packet=JSONObject(input)
      assertEquals("music",packet.getString("app"))
      assertEquals(2,packet.getJSONArray("recentDialogue").length())
      val names=packet.getJSONObject("names")
      val index=names.keys().asSequence().single{names.getString(it)=="空の花"}
      """{"via":"music","track":$index,"by":"Luna North"}"""
    }
    assertFalse(plan.continues)
    val subject=checkNotNull(plan.subject)
    assertEquals("空の花",subject.name)
    assertTrue(subject.playback && subject.titleOnly)
    assertEquals("Luna North",subject.creator)
    assertNotNull(SearchSubject.bind(subject,owner,goal,player))
    assertNull(SearchSubject.bind(subject,"other",goal,player))
    assertNull(SearchSubject.bind(subject,owner,goal,player.copy(packageId="replacement")))
    assertNull(SearchSubject.bind(subject,owner,"先不要放",player))
    assertNull(GoalPlan.decode(plan.encode()).subject)
  }

  @Test fun typedAndPickedAppRepairOnlyThePendingSlot(){
    val help=checkNotNull(TaskRouter.unresolved(listOf(GoalStep("phone","MissingApp","inspect",goal)),
      listOf(player),goal,false){it})
    val last=row(goal,help.title).put("receipt",true).put("completed",false)
    val question=TurnQuestion(last,owner,"bot",owner,11,goal,help.title,appSlot=help.appSlot)
    assertTrue(question.current(last,owner,"bot",owner,20))
    assertFalse(question.current(JSONObject(last.toString()),owner,"bot",owner,20))
    val recent=checkNotNull(RecentDialogue.capture(dialogue().put(last),owner,true,goal))
    val choice=TaskHelp.appChoice("用哪个应用？",listOf(player.title),false)
    for(reply in listOf(checkNotNull(help.supplement(0,"SoundBox")),checkNotNull(choice.supplement(0,null)))){
      val bound=checkNotNull(DeviceSubject.Route.bind(owner,reply,question,apps){error("user chose")})
      val plan=decide(bound,reply,recent){input->
        assertTrue(goal in input && "SoundBox" in input && help.title !in input)
        """{"track":"空の花","by":"Luna North"}"""
      }
      assertTrue(plan.continues)
      val continued=question.continuation(owner,plan,reply)
      assertEquals(guidedPrompt(goal,reply),continued)
      assertNotNull(SearchSubject.bind(checkNotNull(plan.subject),owner,continued,player))
      assertTrue(checkNotNull(choice.pick(question,null)).accepts(plan,reply){it})
    }
    assertNull(DeviceSubject.Route.bind("other",player.title,question,apps){null})
    assertNull(DeviceSubject.Route.bind(owner,"停止",question,apps){null})
    assertNull(DeviceSubject.Route.bind(owner,"SoundBox 改成别的事",question,apps){null})
    val ordinary=TurnQuestion(last,owner,"bot",owner,11,goal,"为什么？")
    assertNull(DeviceSubject.Route.bind(owner,player.title,ordinary,apps){null})
  }

  @Test fun capabilityCannotComeFromAnUnboundPlanOrAnUnrelatedGoal(){
    assertNull(DeviceSubject.Route.bind(owner,goal,null,apps){"ineligible.app"})
    // Availability is independent of intent. Only a scoped live choice
    // can call a capability, not the fact that a player exists.
    for(text in listOf("先别播放","搜索这本书")){
      val recent=history()
      val offered=route(text)
      assertTrue(offered.implicit)
      val result=offered.propose(checkNotNull(recent.read(owner)),recent){_,_->"""{"other":true}"""}
      assertEquals(DeviceSubject.EXPAND,result?.raw)
    }
    assertNull(DeviceSubject.Route.bind(owner,"去 SoundBox 或 OtherApp 播放",null,apps){player.packageId})
    val request="在 OtherApp 播放这首"
    assertEquals("OtherApp",route(request).target)
    val recent=history()
    val rows=checkNotNull(recent.read(owner))
    val raw="""{"tool":"phone","target":"music","value":"inspect","objective":"test","subject":"空の花","playback":true}"""
    assertNull(DeviceSubject.resolve(GoalPlan.decode(raw),raw,goal,owner,rows,recent).subject)
    for(attempt in listOf("""{"track":"空の花"}""","""{"via":"music","find":1}""","""{"other":true}""")){
      assertEquals(DeviceSubject.EXPAND,route().propose(rows,recent){_,_->attempt}?.raw)
    }
  }

  @Test fun orderedChoiceUsesTheRequestedWorkAndStillHonoursAVeto(){
    val prompt="在 SoundBox 放第二首吧"
    val recent=history()
    val plan=decide(route(prompt),prompt,recent){"""{"track":"Daybreak","by":"Luna North"}"""}
    val subject=checkNotNull(plan.subject)
    assertEquals("Daybreak",subject.name)
    assertTrue(subject.playback && subject.titleOnly)
    for(cancel in listOf("先别放第二首","不用在 SoundBox 放第二首了")){
      val offered=route(cancel)
      val result=offered.propose(checkNotNull(recent.read(owner)),recent){_,_->
        JSONObject().put("track","Daybreak").put("request",prompt)
          .apply{if(offered.implicit)put("via","music")}.toString()
      }
      assertEquals(DeviceSubject.Issue.ACTION,result?.invalid)
    }
  }

  @Test fun earlierMentionAndPunctuatedWorksHaveDifferentRoles(){
    val request="请在 SoundBox 播放第二首"
    val history=JSONArray().put(row("认识Orchid吗","Orchid 是创作者。"))
      .put(row("推荐她的作品","《Cliff》或者《星の下 Nocturne.》。"))
    val recent=checkNotNull(RecentDialogue.capture(history,owner,reply=request))
    val bound=route(request)
    val plan=decide(bound,request,recent){input->
      val packet=JSONObject(input)
      val names=packet.getJSONObject("names")
      assertEquals("Cliff",names.getString("1"))
      assertEquals("星の下 Nocturne.",names.getString("2"))
      assertEquals("Orchid",names.getString("3"))
      assertEquals("[1,2]",packet.getJSONArray("workIds").toString())
      """{"track":2,"by":3}"""
    }
    assertEquals("星の下 Nocturne.",plan.subject?.name)
    assertEquals("Orchid",plan.subject?.creator)
    val rows=checkNotNull(recent.read(owner))
    for(raw in listOf("""{"artist":1}""","""{"play":2}""","""{"track":3}""","""{"track":1,"by":2}""",
                       """{"track":1,"by":9}""","""{"track":1,"by":false}""")){
      assertEquals(DeviceSubject.EXPAND,bound.propose(rows,recent){_,_->raw}?.raw)
    }
    assertFalse(DeviceSubject.publicName("https://example.org"))
    assertFalse(DeviceSubject.publicName("example.org."))
  }

  @Test fun excludedWorkNeverMovesAnotherCandidateIntoItsPosition(){
    val history=JSONArray().put(row("认识Orchid吗","Orchid 是创作者。"))
      .put(row("推荐两首","《Cliff》和《星の下.Nocturne.》。"))
    val recent=checkNotNull(RecentDialogue.capture(history,owner,reply=goal))
    val rows=checkNotNull(recent.read(owner))
    val proposal=route().propose(rows,recent){_,input->
      val names=JSONObject(input).getJSONObject("names")
      assertEquals("Cliff",names.getString("1"))
      assertFalse(names.has("2"))
      assertEquals("Orchid",names.getString("3"))
      """{"via":"music","track":2}"""
    }
    assertEquals(DeviceSubject.EXPAND,proposal?.raw)
  }

  @Test fun retainsCompleteNamesAcrossMixedScriptBoundaries(){
    for(name in listOf("River Stone","Plain Sunset Trio","Orchid Finch")){
      val answer="$name 是创作者。"
      assertEquals(listOf(name),SourceCitations.namesInQuestion("介绍一下$name",answer))
      assertEquals(listOf(name),SourceCitations.namesInQuestion("你知道${name}吗",answer))
      assertTrue(SourceCitations.namesInQuestion("介绍一下她",answer).isEmpty())
    }
  }

  @Test fun lookupMayQuoteAnOfferedNameWithoutRequestingPlayback(){
    val request="去 SoundBox 搜索第一首"
    val plan=decide(route(request),request,history()){"""{"find":"《空の花》"}"""}
    val choice=checkNotNull(plan.subject)
    assertEquals("空の花",choice.name)
    assertFalse(choice.playback)
    val recent=history()
    val rows=checkNotNull(recent.read(owner))
    assertEquals(DeviceSubject.EXPAND,route(request).propose(rows,recent){_,_->
      """{"find":"《新名字》"}"""
    }?.raw)
  }

  @Test fun platformDefaultHasPriorityOnlyWhenNoAppWasNamed(){
    val platform=player.copy(defaultMusic=true)
    val generic=TargetApp("another.player","音乐")
    val inventory=listOf(generic,platform)
    val implicit=checkNotNull(DeviceSubject.Route.bind(owner,goal,null,
      inventory.map{it.packageId to it.title}){TaskRouter.bind("music",inventory,goal)?.packageId})
    assertEquals(platform.packageId,implicit.packageId)
    val named="请在音乐播放这首"
    val explicit=checkNotNull(DeviceSubject.Route.bind(owner,named,null,
      inventory.map{it.packageId to it.title}){error("ignore default for explicit user request")})
    assertEquals(generic.packageId,explicit.packageId)
    assertNull(TaskRouter.bind("music",listOf(player),goal))
  }

  @Test fun titleCreatorAndLiveRowMustAgree(){
    val media=MediaPlayback(player,subject("""{"via":"music","track":"空の花","by":"Luna North"}"""))
    fun results(vararg people:String):ObservedPage {
      val lines=mutableListOf<ScreenLine>()
      val nodes=people.mapIndexed{i,person->
        val byline="歌曲 • $person"
        val y=i*100
        lines+=ScreenLine("空の花",12,y+1,120,y+32)
        lines+=ScreenLine(byline,12,y+37,180,y+70)
        Control(i+1,"空の花 · $byline","ViewGroup","row_root",false,"0 $y 330 ${y+95}","tap",inCollection=true)
      }
      return ObservedPage(player.packageId,11,nodes,lines.map{it.text},positions=lines,
        viewport=listOf(0,0,360,720),lookupEcho="空の花")
    }
    val choices=results("Cover","Luna North")
    val artistOnly=MediaPlayback(player,subject("""{"via":"music","artist":"Luna North"}"""))
    assertTrue(artistOnly.offered(choices).isEmpty())
    assertEquals(2,artistOnly.single(choices.copy(lookupEcho="Luna North"))?.id)
    assertTrue(artistOnly.offered(results("Cover").copy(lookupEcho="Luna North")).isEmpty())
    assertEquals(2,media.single(choices)?.id)
    assertNull(media.single(results("Cover")))
    assertNull(media.single(results("Luna North","Luna North")))
    assertNull(media.single(choices.copy(lookupEcho="Daybreak")))
    assertEquals(PageDispatch.BLOCKED,media.dispatch(choices,results("Cover","Another"),choices.nodes.last(),50){error("changed")})
    val noCreator=MediaPlayback(player,subject("""{"via":"music","track":"空の花"}"""))
    assertTrue(noCreator.offered(choices).isEmpty())
    assertEquals(1,noCreator.single(results("Luna North"))?.id)
  }
}
