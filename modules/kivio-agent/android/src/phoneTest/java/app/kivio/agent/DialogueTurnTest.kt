package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DialogueTurnTest {
  private fun input(prompt:String="Explain how to set a timer")=JSONObject()
    .put("prompt",prompt).put("instructions","").put("context",JSONObject().put("status",""))
  private fun data(input:JSONObject)=JSONObject().put("goal",input.getString("prompt"))
    .put("capabilities",JSONObject().put("clock","timer")).put("wakeContext",false).toString()
  private fun direct(answer:String)=JSONObject().put("text",answer).put("snapshot","saved").put("calls",JSONArray())
  private val conflict="""{"needsPlan":true,"toolEffort":"none"}"""
  @Test fun providerRemedyKeepsTheWholeTurnAndOnlyCachesAfterSuccess(){
    var clock=10L
    val cache=ToolPause{clock}
    val profile=JSONObject().put("id","one").put("effort","high")
    val q=input("Check the result").put("provider",profile).put("snapshot","previous")
    val attempts=mutableListOf<JSONObject>()
    fun run():List<String>{
      attempts.clear()
      val turn=DialogueTurn(q,pause=cache)
      val raw=turn.first(data(q),"",ReplyMeter()){wire->
        attempts+=JSONObject(wire)
        if(attempts.size==1 && clock==10L)conflict
        else """{"needsPlan":true,"requestedTools":true}"""
      }
      assertNull(raw)
      assertTrue(turn.requestedTools)
      assertFalse(turn.withoutTools)
      return attempts.map{it.getJSONObject("provider").getString("effort")}
    }
    assertEquals(listOf("high","none"),run())
    assertEquals("previous",attempts[1].getString("snapshot"))
    attempts[1].getJSONObject("provider").put("effort","high")
    assertEquals(attempts[0].toString(),attempts[1].toString())
    assertEquals("high",profile.getString("effort"))
    clock++
    assertEquals(listOf("none"),run())
    profile.put("id","two")
    assertEquals(listOf("high"),run())
    profile.put("id","one").put("effort","medium")
    assertEquals(listOf("medium"),run())
    profile.put("effort","high")
    clock+=300_000L
    assertEquals(listOf("high"),run())
  }

  @Test fun proposalCompatibilityDoesNotSuppressToolsOrRewritePlainAnswers(){
    val cache=ToolPause()
    val q=input("Check the observatory").put("provider",JSONObject().put("id","primary"))
    val plan="""{"steps":[{"tool":"search_web","query":"observatory"}]}"""
    val calls=mutableListOf<String>()
    repeat(2){
      val turn=DialogueTurn(q,pause=cache)
      assertEquals(plan,turn.first(data(q),"",ReplyMeter(),owner=true){wire->
        calls+=JSONObject(wire).getJSONObject("provider").optString("effort")
        if(calls.size==1)conflict else JSONObject().put("proposal",plan).toString()
      })
      assertTrue(turn.proposedTextSearch)
    }
    assertEquals(listOf("","none","none"),calls)
    assertFalse(cache.active("primary"))
    assertFalse(ChatMode.plain(q)!!.getJSONObject("provider").has("effort"))
  }

  @Test fun malformedRejectedOrCancelledNegotiationsNeverRepeatOrTeachTheProfile(){
    for(kind in listOf("action","partial","declined","cancelled","secondConflict","malformed")){
      val cache=ToolPause()
      val q=input().put("provider",JSONObject().put("id","same"))
      var count=0
      val turn=DialogueTurn(q,pause=cache)
      val failure=runCatching {
        turn.first(data(q),"",ReplyMeter(),owner=true){
          count++
          if(count==1)when(kind){
            "action"->JSONObject(conflict).put("action",JSONObject()).toString()
            "partial"->JSONObject(conflict).put("text","started").toString()
            "cancelled"->{Thread.currentThread().interrupt();conflict}
            else->conflict
          }else when(kind){
            "declined"->"""{"needsPlan":true,"withoutTools":true}"""
            "malformed"->"""{"text":"","snapshot":"bad","calls":[]}"""
            else->conflict
          }
        }
      }.exceptionOrNull()
      Thread.interrupted()
      if(kind=="cancelled")assertTrue(failure is java.util.concurrent.CancellationException)
      else if(kind=="declined")assertTrue(failure==null && turn.withoutTools)
      else assertTrue(kind,failure is PlanFailure)
      assertEquals(kind,if(kind in listOf("action","partial","cancelled"))1 else 2,count)
      assertFalse(cache.needsPlainTools("same",""))
      assertFalse(cache.active("same"))
    }
  }

  @Test fun equivalentPublicReadsKeepTheOwnersDecisionAndSiteBoundary(){
    val q=input("Find opening hours on museum.dev").put("provider",JSONObject().put("id","owner"))
    for(proposal in listOf(
      """{"steps":[{"tool":"search","target":"网页","value":"Aurora hours","requiredSite":"museum.dev","requireBody":true}]}""",
      """{"steps":[{"tool":"search_web","query":"Aurora hours","site":"museum.dev","requireBody":true}],"continues":false}""")){
      val turn=DialogueTurn(q)
      var calls=0
      val plan=GoalPlan.decide("owner","owner",{false}){_,repair->
        assertNull(repair)
        turn.first(data(q),"",ReplyMeter(),owner=true){calls++;JSONObject().put("proposal",proposal).toString()}
          ?:error("unexpected second planner")
      }
      assertTrue(turn.proposedTextSearch)
      assertEquals(1,calls)
      val step=plan.steps.single()
      assertEquals("museum.dev",step.requiredSite)
      assertTrue(step.requireBody)
      assertEquals("Aurora hours",step.value)
    }
  }

  @Test fun equivalentReadNeverDropsADeviceActionOrExtraInstructions(){
    val q=input("Find opening hours").put("provider",JSONObject().put("id","owner"))
    for(proposal in listOf(
      """{"steps":[{"tool":"search","target":"notes","value":"hours"}]}""",
      """{"steps":[{"tool":"search","target":"网页","value":"hours","url":"https://museum.dev"}]}""",
      """{"steps":[{"tool":"search_web","query":"hours"}],"continues":true}""",
      """{"steps":[{"tool":"search_web","query":"hours"}],"continues":false,"remember":[]}""",
      """{"steps":[{"tool":"search","target":"网页","value":"hours"},{"tool":"phone","value":"inspect"}]}""")){
      val turn=DialogueTurn(q)
      assertNull(turn.first(data(q),"",ReplyMeter(),owner=true){JSONObject().put("proposal",proposal).toString()})
      assertFalse(turn.proposedTextSearch)
    }
  }

  @Test fun compactOwnerSelectsTextDeliveryOnlyForPureWebProposals(){
    val q=input("Tell me about the observatory").put("provider",JSONObject().put("id","owner"))
    val web=JSONObject().put("tool","search_web").put("query","Observatory").put("objective","Overview")
    for(kind in listOf("text","image","handoff","mixed")){
      val turn=DialogueTurn(q)
      val list=JSONArray()
      if(kind!="handoff")list.put(JSONObject(web.toString()).apply{if(kind=="image")put("deliverable","image")})
      if(kind=="mixed" || kind=="handoff")list.put(JSONObject().put("tool","request_current_task"))
      val proposal=JSONObject().put("steps",list).toString()
      val raw=turn.first(data(q),"",ReplyMeter(),owner=true){JSONObject().put("proposal",proposal).toString()}
      assertEquals(kind,kind=="text",turn.proposedTextSearch)
      assertEquals(kind,kind=="text" || kind=="image",raw!=null)
    }
  }

  @Test fun onlyAnInertChatStepCanBypassAnUnnecessarySecondPlan(){
    val q=input("Draft a paragraph.").put("provider",JSONObject().put("id","owner"))
    for(proposal in listOf("""{"steps":[{"tool":"chat"}]}""",
        """{"steps":[{"tool":"chat","value":"not an answer"}]}""",
        """{"steps":[{"tool":"chat"}],"continues":true}""",
        """{"steps":[{"tool":"chat"},{"tool":"open"}]}""")){
      val d=DialogueTurn(q)
      val result=d.first(data(q),"",ReplyMeter(),owner=true){JSONObject().put("proposal",proposal).toString()}
      val plain=proposal=="""{"steps":[{"tool":"chat"}]}"""
      assertEquals(plain,d.withoutTools)
      assertEquals(plain,d.plainAnswer(q)?.optBoolean("text_only")==true)
      assertEquals(if(plain)"""{"tool":"chat"}""" else null,result)
      assertNull(d.reply)
    }
  }

  @Test fun malformedPlannerCanReturnToTheOwnerInTheExistingRepairSlot(){
    for(handoff in listOf("""{"needsPlan":true,"requestedTools":false}""",
      JSONObject().put("proposal","""{"steps":[{"tool":"request_current_task"}]}""").toString())){
      for(wantsTool in listOf(false,true)){
        val goal="Two labels are blue and red. Keep their order."
        val q=input(goal).put("provider",JSONObject().put("id","owner"))
        val d=DialogueTurn(q)
        val meter=ReplyMeter()
        var calls=0
        val text="""{"tool":"open","target":"example"}"""
        val plan=GoalPlan.decide("owner","owner",{false}){_,repair->
          if(repair==null){
            assertNull(d.first(data(q),"",meter,owner=true){calls++;handoff})
            calls++
            "broken-plan"
          }else{
            assertEquals(PlanRepair.FORMAT,repair)
            assertTrue(d.canReconsider(repair))
            d.reconsider(data(q),"known-tools",meter,repair){raw->
              calls++
              val body=JSONObject(raw)
              assertEquals(goal,body.getString("prompt"))
              assertTrue("known-tools" in body.getJSONObject("dialogue").getString("system"))
              assertFalse("broken-plan" in raw)
              if(wantsTool)JSONObject().put("proposal","""{"steps":[{"tool":"status","value":"battery"}]}""").toString()
              else direct(text).toString()
            }
          }
        }
        assertEquals(3,calls)
        assertFalse(d.canReconsider(PlanRepair.EMPTY))
        assertEquals(if(wantsTool)"status" else "chat",plan.steps.single().tool)
        assertEquals(if(wantsTool)null else text,d.reply?.getString("text"))
      }
    }
  }

  @Test fun reconsiderationCannotSalvagePartialOutputOrRepeatARequest(){
    val q=input().put("provider",JSONObject().put("id","owner"))
    val meter=ReplyMeter()
    for(type in listOf("snapshot","withoutTools","incomplete","answered")){
      val packet=JSONObject(q.toString())
      if(type=="snapshot")packet.put("snapshot","restored")
      val d=DialogueTurn(packet)
      d.first(data(packet),"",meter,owner=true){
        when(type){
          "withoutTools"->"""{"needsPlan":true,"withoutTools":true}"""
          "answered"->direct("ok").toString()
          else->"""{"needsPlan":true}"""
        }
      }
      assertFalse(d.canReconsider(PlanRepair.SUBJECT))
      assertEquals(type=="incomplete",d.canReconsider(PlanRepair.FORMAT))
      if(type=="incomplete"){
        assertThrows(PlanFailure::class.java){
          d.reconsider(data(packet),"",meter,PlanRepair.EMPTY){"""{"needsPlan":true}"""}
        }
        assertNull(d.reply)
        assertFalse(d.canReconsider(PlanRepair.FORMAT))
      }
    }
  }

  @Test fun deliveryScopeTravelsWithTheOriginalMessageAcrossConversationModes(){
    for(goal in listOf("整理编号。甲是晴天的封面，乙是远航的插图。","Sort these notes: reed, fog, shore.",
                        "用上文的顺序重新列出。","还原我没贴出来的段落。")){
      for(restored in listOf(false,true)){
        val q=input(goal).put("provider",JSONObject().put("id","owner"))
        if(restored)q.put("snapshot","existing")
        val turn=DialogueTurn(q,preferences="\n写作偏好")
        var calls=0
        val reply="疑问句也能是成品吗？"
        turn.first(data(q),"other rules",ReplyMeter(),owner=true){raw->
          calls++
          val wire=JSONObject(raw)
          assertEquals(goal,wire.getString("prompt"))
          assertEquals(restored,wire.has("snapshot"))
          val policy=wire.getJSONObject("dialogue").getString("system")
          assertTrue(policy.endsWith("写作偏好\n"+ResolutionPolicy.DELIVERY))
          assertEquals(policy.indexOf(ResolutionPolicy.DELIVERY),policy.lastIndexOf(ResolutionPolicy.DELIVERY))
          direct(reply).toString()
        }
        assertEquals(1,calls)
        assertEquals(reply,turn.reply!!.getString("text"))
      }
    }
  }

  @Test fun deliverablePolicyAlsoCoversPlainAnswersAndDoesNotEnterRepair(){
    val plain=input("再短一点").put("provider",JSONObject().put("id","owner"))
    val prior=RecentDialogue.project(plain,JSONArray().put(JSONObject().put("prompt","讲个故事")
      .put("text","一只猫住在森林里。").put("calls",JSONArray())),false)
    val wire=checkNotNull(DialogueTurn.plainRequest(plain,prior))
    assertTrue(wire.getString("instructions").endsWith(ResolutionPolicy.DELIVERY))
    assertFalse(ResolutionPolicy.DELIVERY in ResolutionPolicy.RECOVER)
    assertEquals(plain.getString("prompt"),wire.getString("prompt"))
  }

  @Test fun independentQuestionsKeepTheConversationAndTheChoiceOfToolsTogether(){
    for(q in listOf("解释光合作用并画一张示意图","解释光合作用，然后画一张示意图",
        "解释番茄工作法并定个闹钟","Explain gravity & sketch its effect","你听说过天星乐团吗","What is Andromeda?","为什么水会结冰？用两句话解释。")){
      assertTrue(q,DialogueTurn.ownsInput(input(q),null))
      assertNull(q,DialogueTurn.plainRequest(input(q),null))
    }
    for(q in listOf("查一下目前的票价？","你知道今天的天气吗？","你知道我的联系人吗？","请发给小王？"))
      assertNull(q,DialogueTurn.plainRequest(input(q),null))
  }
  @Test fun conversationOwnerDoesNotChangeWhenTheSameWordsDescribeContentOrActions(){
    val goals=listOf("甲和乙按顺序分两行，不用联网。","Please format ‘send this’ as a heading.",
      "只保留书名《今天》《搜索》，不要打开应用。","Annuler est le titre du premier chapitre.",
      "把下列资料排成表格："+"条目".repeat(270), "请打开工具核对资料")
    val contracts=mutableSetOf<String>()
    for(goal in goals){
      val q=input(goal).put("provider",JSONObject().put("id","owner"))
      val owner=DialogueTurn.ownsInput(q,null)
      val planner=PlanProfiles(JSONObject().put("id","other"),q.getJSONObject("provider"),null,owner)
      assertTrue(goal,planner.ownerFirst)
      assertEquals("owner",planner.first)
      val turn=DialogueTurn(q)
      val result=turn.first(data(q),"expanded rules",ReplyMeter(),owner){raw->
        val request=JSONObject(raw)
        assertEquals(goal,request.getString("prompt"))
        val mode=request.getJSONObject("dialogue")
        assertTrue("request_current_task" in mode.getString("system"))
        contracts+=mode.getString("context")
        if(goal==goals.last())JSONObject().put("proposal","""{"steps":[{"tool":"request_current_task"}]}""").toString()
        else direct("ok").toString()
      }
      if(goal==goals.last()){
        assertNull(result)
        assertNull(turn.reply)
      }else assertEquals("ok",turn.reply?.getString("text"))
    }
    assertEquals(1,contracts.size)
    assertFalse(DialogueTurn.ownsInput(input("hello").put("snapshot","unbound"),null))
  }
  @Test fun anIndependentQuestionCanAnswerOrSearchWithoutLoadingAllActionSchemas(){
    val q=input("What is Andromeda?")
    val lookup="""{"steps":[{"tool":"search_web","query":"Andromeda","objective":"identify Andromeda"}]}"""
    for(proposal in listOf(null,lookup,"""{"steps":[{"tool":"request_current_task"}]}""",
        """{"steps":[{"tool":"message","target":"some recipient"}]}""",lookup.dropLast(1)+""","continues":true}""")){
      val d=DialogueTurn(q)
      val answer=d.first(data(q),"other-action-rules",ReplyMeter(),owner=true){raw->
        val mode=JSONObject(raw).getJSONObject("dialogue")
        val system=mode.getString("system")
        assertTrue("search_web" in system && "request_current_task" in system)
        assertFalse("other-action-rules" in system || "timer" in mode.getString("context"))
        if(proposal==null)direct("A galaxy.").toString() else JSONObject().put("proposal",proposal).toString()
      }
      when(proposal){
        null->assertEquals("A galaxy.",d.reply!!.getString("text"))
        lookup->assertEquals("Andromeda",GoalPlan.decode(answer!!).steps.single().value)
        else->{assertNull(answer);assertNull(d.reply);assertFalse(d.requestedTools)}
      }
    }
  }

  @Test fun independentRequestsCanFinishInOneOwnerCallRegardlessOfPunctuation(){
    for(goal in listOf("列出三种练习节奏的方法","把彩虹的颜色按顺序写出来。","Draft two ideas for a nature walk",
        "Give me three ideas for a quiet weekend", "甲每小时做 20 件，连续两小时。只写总数。","Une analogie pour expliquer la gravité")){
      for(mark in listOf("","?","？")){
        val q=input(goal+mark)
        val owner=DialogueTurn.ownsInput(q,null)
        assertTrue(goal,owner)
        val d=DialogueTurn(q)
        var calls=0
        val chosen=d.first(data(q),"full device schema",ReplyMeter(),owner){wire->
          calls++
          val mode=JSONObject(wire).getJSONObject("dialogue")
          assertTrue("search_web" in mode.getString("system"))
          assertFalse("full device schema" in mode.getString("system"))
          direct("ok").toString()
        }
        assertEquals(1,calls)
        assertEquals("chat",GoalPlan.decode(checkNotNull(chosen)).steps.single().tool)
        assertEquals("ok",d.reply!!.getString("text"))
      }
    }
  }

  @Test fun aStatementCanProposeAReadButNeverGrantAnOperation(){
    val q=input("说说这座天文台的来历")
    val lookup="""{"steps":[{"tool":"search_web","query":"Observatory history","objective":"origins"}]}"""
    val handoff="""{"steps":[{"tool":"request_current_task"}]}"""
    for(proposal in listOf(lookup,handoff,"""{"steps":[{"tool":"open","target":"maps"}]}""")){
      val d=DialogueTurn(q)
      val plan=d.first(data(q),"",ReplyMeter(),owner=true){JSONObject().put("proposal",proposal).toString()}
      assertEquals(if(proposal==lookup)proposal else null,plan)
      assertNull(d.reply)
    }
    for(protected in listOf("在浏览器打开这个页面","读官网原文","请发给同事","Find my personal file",
        "删除提醒","请查看屏幕","明天的天气","记住我的偏好","Check the official website")){
      assertNull(protected,DialogueTurn.plainRequest(input(protected),null))
      assertFalse(protected,ResolutionPolicy.mayRetryIsolated(protected))
    }
  }

  @Test fun onlyBareFailedQuestionExchangesCanFallBackToAnIsolatedPlan(){
    val q=input("What is Andromeda?")
    val bare="""{"error":"unavailable","errorKind":"request","status":null}"""
    for(response in listOf(bare,JSONObject(bare).put("status",200).toString())){
      val d=DialogueTurn(q)
      assertNull(d.first(data(q),"",ReplyMeter(),owner=true){response})
      assertTrue(d.withoutTools)
      assertThrows(IllegalStateException::class.java){d.first(data(q),"",ReplyMeter(),owner=true){response}}
    }
    val blocked=listOf("status" to 400, "status" to 403, "status" to 429,"status" to 503,
      "errorKind" to "auth","errorKind" to "cancelled","errorKind" to "locked","errorKind" to "limit",
      "text" to "output","calls" to JSONArray().put("work"),"proposal" to "partial","snapshot" to "old")
    for((key,value) in blocked){
      val d=DialogueTurn(q)
      assertThrows(PlanFailure::class.java){d.first(data(q),"",ReplyMeter(),owner=true){
        JSONObject(bare).put(key,value).toString()
      }}
      assertFalse(d.withoutTools)
    }
    for(other in listOf(input("请发给小王？"),input("What is Andromeda?").put("snapshot","saved"))){
      val d=DialogueTurn(other)
      assertThrows(PlanFailure::class.java){d.first(data(other),"",ReplyMeter(),owner=true){bare}}
      assertFalse(d.withoutTools)
    }
  }

  @Test fun authoringStartsWithTheConversationButRetainsTheToolBoundary(){
    for(prompt in listOf("写一段介绍，最后加一个问句。","请起草三条活动建议","Compose a short welcome.")){
      assertTrue(prompt,DialogueTurn.ownsInput(input(prompt),null))
      assertNull(DialogueTurn.plainRequest(input(prompt),null))
    }
    for(prompt in listOf("帮我写好再发送给小明","Write and send it","请写下最新天气")){
      assertNull(prompt,DialogueTurn.plainRequest(input(prompt),null))
    }
  }
  private fun invoke(input:JSONObject,reply:JSONObject,inspect:(JSONObject)->Unit={}):Pair<String?,JSONObject?> {
    val turn=DialogueTurn(input)
    var count=0
    val next=turn.first(data(input),GoalPlan.taskRules,ReplyMeter()) { wire->
      assertTrue(turn.streaming)
      assertNull(DialogueTurn.pending("Thinking",turn))
      count++
      inspect(JSONObject(wire))
      reply.toString()
    }
    assertEquals(1,count)
    assertFalse(turn.streaming)
    assertFalse(input.has("dialogue"))
    return next to turn.reply
  }

  @Test fun completeConversationCanAnswerOrRequestAnActionRegardlessOfPunctuation(){
    for((prose,reply) in listOf("明晚来听一场音乐会吗？" to "换一个时间，其余保持不变",
        "Ready for the weekend?" to "Use a warmer tone", "هل تود الانضمام؟" to "أقصر")){
      val last=JSONObject().put("prompt","Write a line").put("text",prose).put("calls",JSONArray())
      val ask=input(reply).put("provider",JSONObject().put("id","owner"))
      val prior=checkNotNull(RecentDialogue.project(ask,JSONArray().put(last),false))
      assertTrue(DialogueTurn.ownsInput(ask,prior))
      assertFalse(prior.editable)
      assertNull(DialogueTurn.plainRequest(ask,prior))
      assertNull(DialogueTurn.plainRequest(input("再查一下最新消息").put("imported",ask.get("imported")),prior))
      val packet=DialogueReply.attach(JSONObject().put("goal",reply),prior.read("owner"),prior.replyWindow)
      for(handoff in listOf(false,true)){
        val turn=DialogueTurn(ask,pause=ToolPause())
        var calls=0
        val result=turn.first(packet.toString(),"",ReplyMeter()){wire->
          calls++
          val sent=JSONObject(wire)
          assertEquals(prose,sent.getJSONArray("imported").getJSONObject(0).getString("text"))
          assertTrue("request_current_task" in sent.getJSONObject("dialogue").getString("system"))
          if(handoff)"""{"needsPlan":true,"requestedTools":true}""" else direct("Reply").toString()
        }
        assertEquals(1,calls)
        assertEquals(handoff,result==null)
        assertEquals(handoff,turn.requestedTools)
        assertEquals(handoff,turn.reply==null)
      }
      val pending=last.put("receipt",true).put("completed",false).put("textQuestionOwner","owner")
      val priorQuestion=RecentDialogue.capture(JSONArray().put(pending),"owner",reply=reply)!!
      assertFalse(priorQuestion.completeProse)
      assertFalse(DialogueTurn.ownsInput(ask,priorQuestion))
    }
  }

  @Test fun aNoSearchRequestAfterAnIncompleteAnswerKeepsTheUserTopicAndNoProposedArguments(){
    val q="不用再联网了，沿用刚才的主题写一句开场白"
    val source=ResearchFollowUp.Read("介绍松林里的植物","private search terms",q,unresolved=true)
    val turn=DialogueTurn(input(q))
    val packet=JSONObject(data(input(q))).put("researchReference",source.reference())
    val action=turn.first(packet.toString(),"all task schemas",ReplyMeter(),reference=source){raw->
      val mode=JSONObject(raw).getJSONObject("dialogue")
      assertTrue(mode.getString("system").contains("松林里的植物"))
      for(value in listOf("timer","private search terms","all task schemas"))
        assertFalse(value,mode.toString().contains(value))
      JSONObject().put("proposal","""{"steps":[{"tool":"search_web","query":"pine"}]}""").toString()
    }
    assertNull(action)
    assertNull(turn.reply)
  }

  @Test fun optingOutOfLookupIsTheSameAfterSuccessAsAfterPartialResults(){
    val last=JSONObject().put("prompt","Describe the exhibit.").put("text","Its rooms are Oak and Birch.")
      .put("completed",true).put("calls",JSONArray()).put("procedure",JSONArray().put("search"))
      .put("activity",JSONArray().put(JSONObject().put("kind","search").put("target","Web").put("state","done")))
    for(q in listOf("不要再联网了，按刚才资料给一个例子","别去搜，拟个标题","No more searches. Just the names.",
        "Without browsing, turn this into a caption.","Don't search again. Draft a heading.")){
      val request=input(q).put("provider",JSONObject().put("id","owner"))
      val history=checkNotNull(RecentDialogue.project(request,JSONArray().put(last),false))
      assertTrue(q,PublicSearch.declinesLookup(q))
      assertTrue(q,DialogueTurn.webFollowUp(request,history,null))
      for(missing in listOf(true,false)){
        val read=ResearchFollowUp.Read("Describe the exhibit.","",q,unresolved=missing)
        assertTrue(q,DialogueTurn.webFollowUp(request,history,read))
        assertTrue(q,DialogueTurn.webFollowUp(request,null,read))
      }
      assertFalse(DialogueTurn.webFollowUp(input(q),null,null))
      assertFalse(DialogueTurn.webFollowUp(request.put("provider",JSONObject().put("id","other")),history,null))
    }
    for(q in listOf("search the official archive","重新联网核对一下","There are no search results. Check again."))
      assertFalse(q,PublicSearch.declinesLookup(q))
  }

  @Test fun aCompletedWebReplyCanAnswerOrRequestANewScopedPlan(){
    val last=JSONObject().put("prompt","Describe the exhibit.").put("text","Its rooms are Oak and Birch.")
      .put("completed",true).put("calls",JSONArray()).put("procedure",JSONArray().put("search"))
      .put("activity",JSONArray().put(JSONObject().put("kind","search").put("target","Web").put("state","done")))
    for(prompt in listOf("The one you mentioned. What are its two rooms?","它有哪两个展厅？",
        "展厅名称，按字母顺序列出。","¿Cómo se llaman las salas?")){
      val ask=input(prompt).put("provider",JSONObject().put("id","owner"))
      val prior=RecentDialogue.project(ask,JSONArray().put(last),false)!!
      val reference=ResearchFollowUp.Read("Describe the exhibit.","",prompt)
      assertTrue(prompt,DialogueTurn.webFollowUp(ask,prior,reference))
      assertTrue(DialogueTurn.webFollowUp(ask,prior,null))
      assertTrue(DialogueTurn.webFollowUp(input("哪一个更大？").put("provider",JSONObject().put("id","owner"))
        .put("snapshot","ok"),prior,null))
      val packet=JSONObject(data(ask)).put("recentDialogue",prior.read("owner"))
        .put("researchReference",reference.reference()).toString()
      for(handoff in listOf(false,true)){
        val turn=DialogueTurn(ask,pause=ToolPause())
        val result=turn.first(packet,"",ReplyMeter()){wire->
          val sent=JSONObject(wire)
          assertTrue(sent.getJSONObject("dialogue").getString("system").contains("request_current_task"))
          assertEquals(last.getString("text"),sent.getJSONArray("imported").getJSONObject(0).getString("text"))
          if(handoff)"""{"needsPlan":true,"requestedTools":true}""" else direct("Oak and Birch.").toString()
        }
        assertEquals(handoff,turn.requestedTools)
        assertEquals(handoff,result==null)
        assertEquals(handoff,turn.reply==null)
      }
      assertFalse(DialogueTurn.webFollowUp(ask,prior,ResearchFollowUp.Read("a","",prompt,unresolved=true)))
      assertFalse(DialogueTurn.webFollowUp(ask.put("prompt","Search for its latest hours"),prior,reference))
      assertFalse(DialogueTurn.webFollowUp(ask.put("prompt",prompt).put("provider",JSONObject().put("id","other")),prior,reference))
    }
  }

  @Test fun partialPrivateMixedAndClippedWebRepliesNeverBecomeVerifiedContext(){
    fun trace(state:String)=JSONArray().put(JSONObject().put("kind","search").put("target","网页").put("state",state))
    fun row()=JSONObject().put("prompt","查展览").put("text","展厅甲。").put("completed",true)
      .put("calls",JSONArray()).put("activity",trace("done"))
    for(value in listOf(row().put("completed",false),row().put("privateResult",true),row().put("device",true),
        row().put("activity",trace("partial")),row().put("text","展厅".repeat(10000)),
        row().put("activity",trace("done").put(JSONObject().put("kind","tap"))))){
      // The long row only clips under an explicitly small model window.
      assertFalse(RecentDialogue.captureSized(JSONArray().put(value),"owner",false,"",8192)?.answeredWeb==true)
    }
    val full=row().put("text","展厅".repeat(10000))
    val prior=RecentDialogue.captureSized(JSONArray().put(full),"owner",false,"",1_000_000)!!
    assertEquals(full.getString("text"),prior.read("owner")!!.getJSONObject(0).getString("text"))
    assertTrue(prior.answeredWeb)
  }

  @Test fun imageCapableTextWaitsForSdkHandoffWithoutInterpretingTheWords(){
    val text="Only an example: I cannot make images."
    val body=input(text)
    val packet=JSONObject(data(body)).put("imageStudio",JSONArray())
    val proposal="""{"tool":"generate_image","objective":"a square"}"""
    for(restored in listOf(false,true))for(image in listOf(false,true)){
      val source=JSONObject(body.toString()).put("snapshot",if(restored)"earlier" else null)
      val turn=DialogueTurn(source,pause=ToolPause())
      val raw=turn.first(packet.toString(),"",ReplyMeter()){
        assertFalse(turn.streaming)
        val live=checkNotNull(DialogueTurn.pending("Thinking",turn))
        assertEquals("Thinking",live.getString("stage"))
        assertEquals("",live.getString("text"))
        assertEquals(0,live.getJSONArray("calls").length())
        when {
          !image->direct(text).toString()
          restored->"""{"needsPlan":true,"requestedTools":true,"requestedImage":true}"""
          else->JSONObject().put("proposal",proposal).toString()
        }
      }
      assertFalse(turn.streaming)
      if(image){
        assertNull(turn.reply)
        val decision=raw?:turn.reviewImage(packet){
          assertEquals("",DialogueTurn.pending("Reviewing",turn)!!.getString("text"))
          proposal
        }
        assertEquals(ArtPlan.TOOL,GoalPlan.decode(decision!!).steps.single().tool)
      }else{
        assertFalse(turn.requestedImage)
        assertEquals(text,turn.reply!!.getString("text"))
        assertEquals("chat",GoalPlan.decode(raw!!).steps.single().tool)
      }
    }
  }

  @Test fun cancelledImageProposalCannotPublishTentativeTextOrKeepTheNextChatWaiting(){
    val body=input()
    val turn=DialogueTurn(body,pause=ToolPause())
    val packet=JSONObject(data(body)).put("imageStudio",JSONArray())
    val failure=assertThrows(PlanFailure::class.java){
      turn.first(packet.toString(),"",ReplyMeter()){
        assertNotNull(DialogueTurn.pending("Thinking",turn))
        throw PlanFailure("cancelled")
      }
    }
    assertEquals("cancelled",failure.kind)
    assertNull(turn.reply)
    assertFalse(turn.requestedImage)
    assertFalse(turn.streaming)
    assertEquals("Still live",invoke(body,direct("Still live")).second!!.getString("text"))
  }

  @Test fun toolFreeFallbackAndEvidenceKeepStreamingEvenWithAnImageProfile(){
    val source=input().put("provider",JSONObject().put("id","chat"))
    val turn=DialogueTurn(source,pause=ToolPause())
    val packet=JSONObject(data(source)).put("imageStudio",JSONArray())
    turn.first(packet.toString(),"",ReplyMeter()){"""{"needsPlan":true,"withoutTools":true}"""}
    val request=JSONObject(source.toString())
    val context=request.getJSONObject("context").put("native_planned",true)
    assertTrue(ProposalReview.mayDraft(request))
    assertFalse(ProposalReview.mayDraft(turn.plainAnswer(request)!!))
    assertFalse(ProposalReview.mayDraft(JSONObject(request.toString()).put("recalled",JSONArray().put("note"))))
    for(flag in listOf("text_only","chat_only"))
      assertFalse(ProposalReview.mayDraft(JSONObject(request.toString()).put(flag,true)))
    context.put("observations",true)
    assertFalse(ProposalReview.mayDraft(request))
    context.remove("observations")
    context.put("document","evidence")
    assertFalse(ProposalReview.mayDraft(request))
  }

  @Test fun sdkTextIsTheAnswerRegardlessOfLanguageOrQuotedCommands(){
    val output="""{"steps":[{"tool":"timer","value":"10"}]}"""
    for(prompt in listOf("帮我解释怎样在 QQ 发消息，不操作","Translate 'send this to Ana'","説明だけでお願いします","write a poem")){
      val (next,reply)=invoke(input(prompt),direct(output)){wire->
        val mode=wire.getJSONObject("dialogue")
        assertFalse(JSONObject(mode.getString("context")).has("goal"))
        assertTrue(mode.getString("system").contains("propose_tasks"))
        assertEquals("",wire.getJSONObject("context").getString("status"))
      }
      assertEquals("chat",GoalPlan.decode(next!!).steps.single().tool)
      assertEquals(output,reply!!.getString("text"))
      assertEquals("saved",reply.getString("snapshot"))
      assertNull(reply.opt("action"))
    }
  }

  @Test fun sdkToolBatchesStillRequireCompleteNativeValidation(){
    val actual=input("请在 X 和网页查看 Test 最新发布信息")
    val steps="""{"steps":[{"tool":"search","target":"网页","value":"Test release"},{"tool":"phone","target":"X","value":"inspect","objective":"Test 发布"}]}"""
    val (next,reply)=invoke(actual,JSONObject().put("proposal",steps))
    assertNull(reply)
    assertEquals(listOf("search","phone"),GoalPlan.decode(next!!).steps.map{it.tool})
    var repairs=0
    val malformed="""{"steps":[{"tool":"invented"}]}"""
    val resolved=GoalPlan.decide("a","a",{false}){_,repair->
      if(repair==null)invoke(actual,JSONObject().put("proposal",malformed)).first!!
      else{repairs++;steps}
    }
    assertEquals(1,repairs)
    assertEquals(2,resolved.steps.size)
  }

  @Test fun restoredContextCanOnlyRequestIsolatedPlanning(){
    for(key in listOf("snapshot","imported","instructions")){
      val body=input().put(key,if(key=="imported")JSONArray().put("OLD") else "OLD")
      val (next,reply)=invoke(body,JSONObject().put("proposal","""{"steps":[{"tool":"open","target":"clock"}]}""")){wire->
        val mode=wire.getJSONObject("dialogue")
        assertFalse(mode.has("context"))
        assertTrue(mode.getString("system").contains("request_current_task"))
      }
      assertNull(next)
      assertNull(reply)
      assertEquals("saved",invoke(body,direct("An explanation")).second!!.getString("snapshot"))
    }
  }

  @Test fun roleOrHistoryCanRecognizeTheCurrentWakeWithoutReceivingItsContents(){
    for(key in listOf("snapshot","imported","instructions"))for(wake in listOf(true,false,"true",null)){
      val body=input("帮我解这道题").put(key,if(key=="imported")JSONArray().put("previous") else "previous")
      val packet=JSONObject(data(body)).put("wakeContext",wake).put("speech","private alternative")
        .put("ticket","private ticket").put("image","private image")
      val turn=DialogueTurn(body)
      val next=turn.first(packet.toString(),GoalPlan.taskRules+WakeReading.RULE,ReplyMeter()){wire->
        val mode=JSONObject(wire).getJSONObject("dialogue")
        val prompt=mode.getString("system")
        assertEquals(wake==true,prompt.contains("wakeContext=true"))
        assertTrue(prompt.contains("request_current_task"))
        if(key=="instructions")assertTrue(prompt.contains("previous"))
        assertFalse(mode.has("context"))
        for(prefix in listOf("private ","screen_text","screen_image","propose_tasks"))assertFalse(wire.contains(prefix))
        """{"needsPlan":true,"requestedTools":true}"""
      }
      assertNull(next)
      assertNull(turn.reply)
      assertTrue(turn.requestedTools)
    }
  }

  @Test fun transportRetryKeepsTheOriginalRequestAndNeverEntersTheTaskPlanner(){
    for(context in listOf("imported","snapshot","fresh"))for(kind in listOf("network","service")){
      val q=input("Keep the same order. Give only the shorter label.").put("provider",JSONObject().put("id","owner"))
      if(context=="imported")q.put(context,JSONArray().put("a long label, short"))
      if(context=="snapshot")q.put(context,"conversation")
      var reconnects=0
      val turn=DialogueTurn(q,reconnectText={reconnects++;true})
      val requests=mutableListOf<String>()
      val plan=GoalPlan.decide("owner","owner",{false},{error("wrong planner recovery")}){id,repair->
        assertEquals("owner",id)
        assertNull(repair)
        checkNotNull(turn.first(data(q),"",ReplyMeter(),owner=true){wire->
          requests+=wire
          if(requests.size==1)JSONObject().put("error","unavailable").put("errorKind",kind)
            .put("status",if(kind=="network")JSONObject.NULL else 503).toString()
          else direct("short").toString()
        })
      }
      assertEquals(listOf("chat"),plan.steps.map{it.tool})
      assertEquals("short",turn.reply!!.getString("text"))
      assertEquals(2,requests.size)
      assertEquals(1,requests.distinct().size)
      assertEquals(1,reconnects)
      assertFalse(turn.streaming || turn.requestedTools || q.has("dialogue"))
    }
  }

  @Test fun aRecoveredOwnerCanStillProposeAReadThroughTheUsualChecks(){
    val q=input("What is a pulsar?").put("provider",JSONObject().put("id","owner"))
    val turn=DialogueTurn(q,reconnectText={true})
    val proposal="""{"steps":[{"tool":"search_web","query":"pulsar","objective":"identify pulsar"}]}"""
    var calls=0
    val plan=GoalPlan.decide("owner","owner",{false},{error("wrong recovery")}){_,repair->
      assertNull(repair)
      checkNotNull(turn.first(data(q),"",ReplyMeter(),owner=true){
        if(++calls==1)"""{"error":"offline","errorKind":"connection"}"""
        else JSONObject().put("proposal",proposal).toString()
      })
    }
    assertEquals("search",plan.steps.single().tool)
    assertEquals("pulsar",plan.steps.single().value)
    assertNull(turn.reply)
    assertEquals(2,calls)
  }

  @Test fun interruptedAnswersCannotBeReplannedOrReplayPartialWork(){
    for(mode in listOf("visible","changed","secondFailure","text","calls","snapshot","proposal","other","timeout","cancel")){
      var sends=0
      var restores=0
      var cancelled=false
      val q=input().put("snapshot","prior").put("provider",JSONObject().put("id","owner"))
      val turn=DialogueTurn(q,reconnectText={
        restores++
        if(mode=="cancel")cancelled=true
        mode!="visible" && mode!="changed"
      })
      val error=assertThrows(PlanFailure::class.java){
        GoalPlan.decide("owner","owner",{cancelled},{error("must not fall through to planner")}){_,repair->
          assertNull(repair)
          checkNotNull(turn.first(data(q),"",ReplyMeter()){
            sends++
            JSONObject().put("error","unavailable").put("errorKind",if(mode=="timeout")"timeout" else "network")
              .apply{if(mode in setOf("text","calls","snapshot","proposal","other"))put(mode,"partial")}.toString()
          })
        }
      }
      assertEquals(mode,if(mode=="secondFailure")2 else 1,sends)
      assertEquals(mode,if(mode in setOf("visible","changed","secondFailure","cancel"))1 else 0,restores)
      assertEquals(mode,when(mode){"cancel"->"cancelled";"timeout"->"timeout";else->"network"},error.kind)
      assertFalse(error.canFallback)
      assertNull(TaskHelp.planning(error,false))
      assertNull(turn.reply)
      assertFalse(turn.streaming || turn.requestedTools)
    }
    assertNotNull(TaskHelp.planning(PlanFailure("format"),true))
  }

  @Test fun offlineFollowUpKeepsItsVetoAcrossABrokenConnection(){
    val goal="No more searches. Use the previous dates only."
    val q=input(goal).put("provider",JSONObject().put("id","owner")).put("snapshot","prior")
    val reference=ResearchFollowUp.Read("Look up release dates","hidden query",goal,true,true,
      listOf("4.1.0" to "2023-07-01"))
    assertTrue(DialogueTurn.webFollowUp(q,null,reference))
    val turn=DialogueTurn(q,reference.checkedContext(),reconnectText={true})
    val sent=mutableListOf<String>()
    val plan=GoalPlan.decide("owner","owner",{false},{error("planner")},null,reference){_,repair->
      assertNull(repair)
      checkNotNull(turn.first(data(q),"",ReplyMeter()){request->
        sent+=request
        if(sent.size==1)"""{"error":"offline","errorKind":"network"}"""
        else direct("2023-07-01").toString()
      })
    }
    assertEquals(2,sent.size)
    assertEquals(sent.first(),sent.last())
    assertEquals(goal,JSONObject(sent.last()).getString("prompt"))
    assertTrue("2023-07-01" in sent.last() && "hidden query" !in sent.last())
    assertEquals("chat",plan.steps.single().tool)
  }

  @Test fun aProfileHandoffCannotAcquireAnotherRetryOrRepeatTheSelector(){
    val q=input().put("provider",JSONObject().put("id","owner"))
    val turn=DialogueTurn(q,reconnectText={error("handoff already spent")})
    val ids=mutableListOf<String>()
    val failure=assertThrows(PlanFailure::class.java){
      GoalPlan.decide("selector","owner",{false},{error("planner retry")}){id,_->
        ids+=id
        if(id=="selector")throw PlanFailure("empty")
        checkNotNull(turn.first(data(q),"",ReplyMeter()){
          """{"error":"connection","errorKind":"network"}"""
        })
      }
    }
    assertEquals(listOf("selector","owner"),ids)
    assertEquals("network",failure.kind)
    assertNull(TaskHelp.planning(failure,true))
    assertFalse(failure.describe(true).contains("plan"))
  }

  @Test fun partialAnswersNeverOpenDevicesOrBecomeDurable(){
    for(error in listOf("network","auth","limit","service")){
      val failure=assertThrows(PlanFailure::class.java) {
        invoke(input(),direct("partial").put("error","failure").put("errorKind",error))
      }
      assertEquals(error,failure.kind)
    }
    for(bad in listOf(direct("draft").put("draft",JSONObject()),direct("action").put("action",JSONObject()),
      direct("answer").put("proposal","{ }"),direct("action").put("calls",JSONArray().put("open")),
      direct("test").put("snapshot",""))){
      assertThrows(PlanFailure::class.java){invoke(input(),bad)}
    }
    assertNull(invoke(input(),JSONObject().put("needsPlan",true)).second)
  }

  @Test fun alternateSelectorsApprovalsAndExplicitRequestsRetainTheirIsolation(){
    assertTrue(DialogueTurn.eligible(false,true,false,false,false,false,false,false))
    for(i in 0..7){
      assertFalse(DialogueTurn.eligible(i==0,i!=1,i==2,i==3,i==4,i==5,i==6,i==7))
    }
  }
}
