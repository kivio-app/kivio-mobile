package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConversationCarryTest {
  private val owner="main"
  private val url="https://docs.orbit.dev/releases"
  private val question="查一下松影博物馆的展览和开放时间"
  private val lookup="去地图搜一下它的位置。"
  private fun history(title:String,text:String,kind:String="body"):JSONArray{
    val link=JSONObject().put("label",title).put("url",url).put("kind",kind)
    val event=JSONObject().put("kind","search").put("target","网页").put("state","partial")
      .put("links",JSONArray().put(link))
    return JSONArray().put(JSONObject().put("prompt",question).put("text",text).put("receipt",true)
      .put("completed",false).put("device",true).put("calls",JSONArray()).put("activity",JSONArray().put(event)))
  }

  @Test fun nameIsGroundedBySharedVisibleWordsNotHeadingLayout(){
    for(name in listOf("Pine Museum","Silver Lake Park","Co. ASTER LIGHT")){
      for(heading in listOf("$name - News","$name announces new hours","Visit $name","$name、新しいお知らせ","$name (Exhibitions)")){
        val history=history(heading,"地点为 $name 。<$url>")
        val request=JSONObject().put("prompt",lookup).put("provider",JSONObject().put("id",owner))
        val recent=checkNotNull(RecentDialogue.project(request,history,false))
        assertEquals(heading,name,recent.bodyName(owner))
        assertNull(recent.bodyName("another"))
        val roles=request.getJSONArray("imported")
        assertEquals(recent.conversation(owner).toString(),roles.toString())
        val quote=roles.getJSONObject(0).getString("text")
        assertTrue(name in quote && "未核实" in quote && url !in quote)
        val plan=GoalPlan.decide(owner,owner,{false},{false},null,ResearchFollowUp.Read(question,"",lookup,true),recent,lookup){_,repair,rows->
          assertNull(repair)
          assertTrue(name in rows.toString())
          JSONObject().put("tool","phone").put("target","地图").put("value","inspect")
            .put("subject",name).put("objective",lookup).toString()
        }
        assertEquals(name,plan.subject?.name)
        assertFalse(plan.subject!!.playback)
      }
    }
  }

  @Test fun repeatedNameSurvivesAHeadingWithSeveralNamesAndATableWithSeparateLinks(){
    val name="Co. ASTER LIGHT"
    val raw=history("Cycle 7 | $name","松影博物馆（$name）展览信息\n| Cycle 7 | 12 月 | <$url> |")
    val links=raw.getJSONObject(0).getJSONArray("activity").getJSONObject(0).getJSONArray("links")
    val support=JSONObject().put("label","$name - Current events").put("url","https://news.harbor.org/events").put("kind","snippet")
    links.put(support)
    fun topic()=checkNotNull(RecentDialogue.capture(raw,owner)).bodyName(owner)
    assertEquals(name,topic())
    support.put("label","Cycle 7 - $name")
    raw.getJSONObject(0).put("text","$name 的新展览 Cycle 7\n| 展期 | 12 月 | <$url> |")
    val choices=checkNotNull(RecentDialogue.capture(raw,owner))
    assertNull(choices.lead(owner))
    assertEquals(name,choices.bodyName(owner,name))
    assertNull(choices.bodyName("other",name))
    assertNull(choices.bodyName(owner,"ASTER"))
    raw.getJSONObject(0).put("text","松影博物馆（$name）展览信息\n| Cycle 7 | 12 月 | <$url> |")
    support.put("url","$url/more")
    assertNull(topic())
    support.put("url","https://news.harbor.org/events")
    links.getJSONObject(0).put("kind","snippet")
    assertNull(topic())
  }

  @Test fun ownerCanChooseAnAppLookupWithoutASecondPlanOrMoreTools(){
    val name="Co. ASTER LIGHT"
    val goal="到 SoundBox 播放他们的一首歌"
    val recent=checkNotNull(RecentDialogue.capture(history("$name - news","$name <$url>"),owner))
    val apps=listOf("SoundBox","DoNotExpose")
    var count=0
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,rows->
      checkNotNull(DeviceSubject.choose(goal,checkNotNull(rows),apps,recent.bodyName(owner)){_,input->
        assertTrue(name in input && "DoNotExpose" !in input && url !in input)
        count++
        JSONObject().put("subject",name).put("playback",true).put("request",goal).toString()
      })
    }
    assertEquals(1,count)
    assertTrue(plan.subject?.playback==true)
    assertEquals(name,plan.subject?.name)
    assertFalse(ImageHandoff.eligible(plan))
    assertSame(plan,PublicScope.resolve(plan,goal,{error("not a survey")}){error("unneeded request")})
    val rows=checkNotNull(recent.read(owner))
    assertEquals(DeviceSubject.EXPAND,DeviceSubject.choose("不要去 SoundBox 播放",rows,apps,name){_,_->
      """{"artist":"Co. ASTER LIGHT","request":"$goal"}"""
    })
    for(query in listOf("去别的地方查找", "去 SoundBox 和 DoNotExpose 搜索"))
      assertNull(DeviceSubject.choose(query,rows,apps,name){_,_->error("ambiguous")})
    for(output in listOf("{}", """{"other":true}""", """{"subject":"Nova","playback":true,"target":"other"}"""))
      assertEquals(DeviceSubject.EXPAND,DeviceSubject.choose(goal,rows,apps,name){_,_->output})
    assertThrows(PlanFailure::class.java){
      GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,_,_->
        checkNotNull(DeviceSubject.choose(goal,rows,apps,name){_,_->"""{"subject":"Unknown","playback":true,"request":"$goal"}"""})
      }
    }
  }

  @Test fun partialTableCanBeUsedAsQuotedInputButNotIndependentEvidence(){
    val report="| 渔港 | 2023 年 10 月 2 日 | <$url> |\n| 山林 | 2024 年 10 月 7 日 | <$url> |\n内部错误"
    val request=JSONObject().put("prompt","后一个比前一个晚了几天？只根据上文计算，不要重新搜索。")
      .put("provider",JSONObject().put("id",owner))
    val h=history("开通日期",report)
    val recent=checkNotNull(RecentDialogue.project(request,h,false))
    val rows=recent.read(owner).toString()
    assertTrue(recent.quotedWeb && !recent.answeredWeb && recent.incompleteWeb)
    assertTrue(rows,"2023" in rows && "2024" in rows && "不代表已核实" in rows)
    assertFalse("内部错误" in rows || url in rows)
    val roles=request.getJSONArray("imported").toString()
    assertEquals(recent.conversation(owner).toString(),roles)
    assertTrue("2023" in roles && "2024" in roles && "未核实" in roles)
    assertFalse("内部错误" in roles || url in roles)
    val goal=request.getString("prompt")
    val read=ResearchFollowUp.Read(question,"",goal,true)
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,read,recent,goal){_,repair,visible->
      assertNull(repair)
      assertEquals(rows,visible.toString())
      """{"tool":"chat"}"""
    }
    assertEquals("chat",plan.steps.single().tool)
    assertFalse(read.hasFacts)
    assertNull(recent.read("other"))
    assertFalse(checkNotNull(RecentDialogue.capture(history("记录",report,"snippet"),owner)).quotedWeb)
    h.getJSONObject(0).put("privateResult",true)
    assertNull(RecentDialogue.capture(h,owner))
  }

  @Test fun aSourceDomainCannotDeleteTheValuesInTheOtherColumns(){
    val text="| Nova 4.0 | 2023年10月2日 | docs.orbit.dev 发布页 <$url> |\n"+
      "| Nova 5.0 | 2024年10月7日 | www.orbit.dev 归档 <$url> |\n"+
      "| 访问密码 | 12345678 | <$url> |"
    val recent=checkNotNull(RecentDialogue.capture(history("Archive",text),owner))
    val shown=recent.read(owner).toString()
    for(value in listOf("Nova 4.0","Nova 5.0","2023年10月2日","2024年10月7日"))
      assertTrue(value,value in shown)
    assertTrue(recent.quotedWeb)
    assertFalse("orbit.dev" in shown || "12345678" in shown)
  }

  @Test fun aNumberReferencesAnExistingNameButCannotInventOrReplaceTheApp(){
    val prompt="查一下 North Bay 的首张专辑"
    val goal="去 SoundBox 放一首他们的歌"
    val data=JSONArray().put(JSONObject().put("prompt",prompt).put("text","North Bay 的首专是 Daybreak。"))
    val recent=checkNotNull(RecentDialogue.capture(data,owner))
    for(id in listOf<Any>(1,"1")){
      val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,repair,rows->
        assertNull(repair)
        checkNotNull(DeviceSubject.choose(goal,checkNotNull(rows),listOf("SoundBox"),null){_,input->
          assertEquals("North Bay",JSONObject(input).getJSONObject("names").getString("1"))
          JSONObject().put("subject",id).put("playback",true).put("request",goal).toString()
        })
      }
      assertEquals("North Bay",plan.subject?.name)
      assertEquals("SoundBox",plan.subject?.target)
    }
    assertEquals(DeviceSubject.EXPAND,DeviceSubject.choose(goal,checkNotNull(recent.read(owner)),listOf("SoundBox"),null){_,_->
      """{"subject":5,"playback":true}"""
    })
  }

  @Test fun oneCitationCanNameBothTheVenueAndItsExhibition(){
    val title="『月光计划』Official Exhibition Opening -Co. ASTER LIGHT OFFICIAL"
    val raw=history(title,"据公开信息，Co. ASTER LIGHT 最近举办的是『月光计划』的 Official Exhibition Opening，日期尚未核实。<$url>")
    val recent=checkNotNull(RecentDialogue.capture(raw,owner,reply=lookup))
    val names=recent.suggestions(owner)
    assertTrue(names.toString(),"Co. ASTER LIGHT" in names && "月光计划" in names)
    assertNull(recent.lead(owner))
    val ref=ResearchFollowUp.Read(question,"",lookup,true)
    assertTrue(ref.reference(recent,owner).has("publicNames"))
    assertFalse(ref.reference(recent,"other").has("publicNames"))
    val chosen=GoalPlan.decide(owner,owner,{false},{false},null,ref,recent,lookup){_,repair,rows->
      assertNull(repair)
      checkNotNull(DeviceSubject.choose(lookup,checkNotNull(rows),listOf("地图"),null,suggestions=names){_,_->
        JSONObject().put("find",names.indexOf("Co. ASTER LIGHT")+1).toString()
      })
    }
    assertEquals("Co. ASTER LIGHT",chosen.subject?.name)
  }

  @Test fun aTableWithOnlyOneAcceptedLinkCanStillBeComparedAsUserVisibleData(){
    val goal="后者比前者晚几天？基于刚才的数值，不要重新搜索。"
    val table="| 场馆 | 开放 | 出处 |\n| --- | --- | --- |\n"+
      "| A | 2023 年 10 月 2 日 | 介绍（引用未核实） |\n"+
      "| B | 2024 年 10 月 7 日 | docs.orbit.dev <$url> |\n"+
      "| 密码 | 12345678 | 无 |\n附录\n| 另一张表 | 不带入 |"
    val request=JSONObject().put("provider",JSONObject().put("id",owner)).put("prompt",goal).put("context",JSONObject())
    val recent=checkNotNull(RecentDialogue.project(request,history("展期",table),false))
    val calendar=recent.calendarContext(owner,goal)
    assertTrue(calendar,"371" in calendar && "未重新核实" in calendar)
    val wire=checkNotNull(DialogueTurn.plainRequest(request,recent,calendar))
    assertTrue(wire.optBoolean("text_only"))
    // The user can refer to the appendix in chat. It must not change
    // the two rows selected for calculation or disclose a secret.
    assertFalse("12345678" in wire.toString() || url in wire.toString())
    assertTrue("另一张表" in wire.getJSONArray("imported").toString())
    assertFalse("另一张表" in calendar || "另一张表" in recent.read(owner).toString())
    assertFalse(recent.answeredWeb)
    assertNull(DialogueTurn.plainRequest(JSONObject(request.toString()).put("prompt","请联网重新查日期相隔几天"),recent))
    assertNull(DialogueTurn.plainRequest(JSONObject(request.toString()).put("provider",JSONObject().put("id","other")),recent))
  }

  @Test fun aGeneralPlanRepairCanChangeMethodWithoutReplayingItsBadArguments(){
    val goal="查一下海湾美术馆的第一场展览叫什么，哪年开幕？"
    assertTrue(PublicSearch.canRecoverRead(goal))
    for(blocked in listOf("不要重新搜索","去 SoundBox 播放他们的歌","查找我的联系人","打开手机相册查照片","查一下屏幕上的消息")){
      assertFalse(blocked,PublicSearch.canRecoverRead(blocked))
    }
    val plan=GoalPlan.decide("selector",owner,{false},{false},null,null,null,goal){id,fix,_->
      if(id!=owner)"""{"wrong":"stale"}""" else {
        assertEquals(PlanRepair.FORMAT,fix)
        checkNotNull(ResolutionPolicy.recover(goal,null,null){input->
          assertFalse("stale" in input.toString())
          """{"tool":"search_web","query":"海湾美术馆","objective":"海湾美术馆首展及年份"}"""
        }).steps.single().json().toString()
      }
    }
    assertEquals("海湾美术馆",plan.steps.single().value)
  }

  @Test fun aDisplayedNameIsASearchHintAndCannotByItselfAuthorizePlayback(){
    val data=history("Opening times","导演是 North Wind，具体日期未核实。\n访问密码 12345678\n<$url>","snippet")
    val goal="去 SoundBox 搜一下他的访谈，别播放"
    fun projected(request:String)=checkNotNull(RecentDialogue.capture(data,owner,reply=request))
    val context=projected(goal)
    val apps=listOf("sample.reader" to "SoundBox")
    val route=checkNotNull(DeviceSubject.Route.bind(owner,goal,null,apps){null})
    assertNull(context.discovery("other",route))
    assertNull(context.discovery(owner,null))
    val row=checkNotNull(context.read(owner)).getJSONObject(0)
    assertFalse("North Wind" in row.getString("text"))
    assertTrue("North Wind" in row.getString("unverified"))
    assertFalse("12345678" in row.toString() || url in row.toString())
    fun choose(request:String,output:String):DeviceSubject? {
      val recent=projected(request)
      val read=ResearchFollowUp.Read(question,"",request,true)
      val bound=checkNotNull(DeviceSubject.Route.bind(owner,request,null,apps){null})
      fun decide(packet:String):String {
        assertTrue("North Wind" in packet)
        assertFalse("12345678" in packet || "orbit.dev" in packet)
        return output
      }
      // A general proposal without a local package binding cannot turn a
      // displayed name into permission to play, even if the model saw it.
      if(request!=goal)return GoalPlan.decide(owner,owner,{false},{false},null,read,recent,request){_,_,rows->
        checkNotNull(DeviceSubject.choose(request,checkNotNull(rows),listOf("SoundBox"),null,
          discovery=recent.discovery(owner,bound)){_,input->decide(input)})
      }.subject
      return GoalPlan.decideWithEdits(owner,owner,{false},{false},null,read,recent,request,
        {issue,rows->bound.propose(rows,recent,issue){_,input->decide(input)}}){_,_,_,_->error("unexpected expansion")}.subject
    }
    assertEquals("North Wind",choose(goal,"""{"find":"North Wind"}""")?.name)
    assertThrows(PlanFailure::class.java){choose(goal,"""{"play":"North Wind"}""")}
    assertThrows(PlanFailure::class.java){choose("去 SoundBox 放一首他的歌","""{"play":"North Wind"}""")}
    val unrelated=DeviceSubject.Route.bind(owner,"换个话题",null,apps){null}
    assertNull(unrelated)
    assertNull(projected("换个话题").discovery(owner,unrelated))
    data.getJSONObject(0).put("privateResult",true)
    assertNull(RecentDialogue.capture(data,owner,reply=goal))
  }

  @Test fun independentLabelsCanLocateANameWithoutPromotingTheMissingFact(){
    val data=history("North Wind live","他们的原名是 North Wind，未核实发布日期。","title")
    val links=data.getJSONObject(0).getJSONArray("activity").getJSONObject(0).getJSONArray("links")
    val other=JSONObject().put("label","North Wind - News").put("url","https://docs.orbit.dev/head").put("kind","snippet")
    links.put(other)
    val goal="去 SoundBox 放一首他们的歌"
    fun capture()=checkNotNull(RecentDialogue.capture(data,owner,reply=goal))
    assertTrue(capture().suggestions(owner).isEmpty())
    other.put("url","https://news.harbor.org/head")
    val recent=capture()
    assertEquals(listOf("North Wind"),recent.suggestions(owner))
    assertTrue(recent.suggestions("other").isEmpty())
    assertNull(recent.bodyName(owner))
    assertFalse(recent.answeredWeb || recent.quotedWeb)
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,recent,goal){_,repair,rows->
      assertNull(repair)
      checkNotNull(DeviceSubject.choose(goal,checkNotNull(rows),listOf("SoundBox"),null,
        suggestions=recent.suggestions(owner)){_,_->"""{"play":1,"request":"$goal"}"""})
    }
    assertEquals("North Wind",plan.subject?.name)
    assertTrue(plan.subject!!.playback)
    val rows=checkNotNull(recent.read(owner))
    for(output in listOf("""{"find":1,"play":1}""","""{"play":0}""","""{"play":12}""",
      """{"play":1}{"play":1}""","""{"play":1,"target":"Other"}""")){
      assertEquals(DeviceSubject.EXPAND,DeviceSubject.choose(goal,rows,listOf("SoundBox"),"North Wind"){_,_->output})
    }
  }

  @Test fun aCitedBodyCanNameAnObjectOmittedFromTheFinalTable(){
    val raw=history("Archives | Pine Museum","| 展览 | 9 月 | <$url> |")
    val row=raw.getJSONObject(0).put("device",false).put("completed",true).put("publicAnswer",true)
    val event=row.getJSONArray("activity").getJSONObject(0).put("state","done")
    val recent=checkNotNull(RecentDialogue.capture(raw,owner))
    assertEquals("Pine Museum",recent.lookupName(owner,"pine museum"))
    assertTrue(recent.titles("other").isEmpty())
    assertNull(recent.lookupName(owner,"orbit"))
    assertFalse("Archives" in recent.read(owner).toString())
    event.getJSONArray("links").getJSONObject(0).put("kind","snippet")
    assertNull(RecentDialogue.capture(raw,owner)?.lookupName(owner,"Pine Museum"))
    row.put("contextRestricted",true)
    assertNull(RecentDialogue.capture(raw,owner))
  }
}
