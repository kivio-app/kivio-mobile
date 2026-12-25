package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProposalReviewTest {
  private val prompt="用x看x上对aside软件的评价"
  private val app=TargetApp("com.twitter.android","X")
  private val query=GoalStep("phone","X","inspect","阅读相关公开评价",surface="background",
    lookup=LookupTarget("item","Aside 软件评价"))
  private val plan=GoalPlan(listOf(query))
  private val ask="""{"tool":"ask","value":"需要哪一种比例？"}"""
  private val pair="""{"tool":"generate_image","objective":"A logo","secondPrompt":"B logo","count":2}"""
  private val handoff="""{"needsPlan":true,"requestedTools":true,"requestedImage":true}"""
  private val goal="请把这两款产品的标志分别画出来"
  private fun packet()=JSONObject().put("goal",goal).put("imageStudio",JSONArray())
    .put("recentDialogue",JSONArray().put(JSONObject().put("text","A 和 B"))).put("memory","never copy")
  private fun dialogue(saved:Boolean=false)=DialogueTurn(JSONObject().put("prompt",goal)
    .put("snapshot",if(saved)"saved" else null),pause=ToolPause())

  @Test fun classificationOfAnAppTopicDoesNotDemandAnExactEntry(){
    val apps=listOf(app)
    assertTrue(TaskRouter.canReadPosts("X",prompt,apps))
    assertNotNull(TaskRouter.unresolved(plan.steps,apps,prompt,false){it})
    var count=0
    val fixed=ProposalReview.item(plan,prompt,{TaskRouter.canReadPosts(it,prompt,apps)}){wire->
      count++
      val input=JSONObject(wire)
      assertEquals(prompt,input.get("goal"))
      assertTrue(input.getBoolean("allowPosts"))
      """{"kind":"posts"}"""
    }
    assertEquals(1,count)
    val step=fixed.steps.single()
    assertEquals(query.target,step.target)
    assertEquals("background",step.surface)
    assertNull(step.lookup)
    assertTrue(prompt in step.objective)
    assertNull(TaskRouter.unresolved(fixed.steps,apps,prompt,false){it})
    val dispatched=TaskRouter.resolve(fixed.steps,apps,prompt).single()
    assertTrue(TaskEvidence.Item(app,step.objective).postBody)
    assertTrue(PublicQuery.allowed(app.packageId,prompt,"aside"))
    assertFalse(PublicQuery.allowed(app.packageId,prompt,"other"))
    assertNotNull(dispatched)
  }

  @Test fun onlyTheUsersLiteralIsUsedForOrdinaryItems(){
    assertEquals("aside",ProposalReview.literal(prompt,"Aside"))
    assertEquals("RED  FOX",ProposalReview.literal("请查 RED  FOX 的卡片","Red Fox"))
    assertNull(ProposalReview.literal("the seaside","Aside"))
    assertNull(ProposalReview.literal("Alpha or ALPHA","alpha"))
    fun withName(name:String)=plan.copy(steps=listOf(query.copy(lookup=LookupTarget("item",name))))
    val corrected=ProposalReview.item(withName("Aside"),prompt,{false}){error("no extra turn")}
    assertEquals("aside",corrected.steps.single().lookup?.name)
    val resolved=ProposalReview.item(plan,prompt,{false}){"""{"kind":"item","name":"aside"}"""}
    assertEquals(corrected,resolved)
    for(reply in listOf("not json","""{"kind":"item","name":"other"}""",
      """{"kind":"posts"}""","""{"kind":"item","name":"aside","target":"mail"}""")){
      assertEquals(plan,ProposalReview.item(plan,prompt,{false}){reply})
    }
  }

  @Test fun unrelatedAppsContactsAndPrivateSearchesAreNotReclassified(){
    assertFalse(TaskRouter.canReadPosts("X","用x查我的私信里关于aside的评价",listOf(app)))
    assertFalse(TaskRouter.canReadPosts("X",prompt,listOf(TargetApp("other","X"))))
    for(lookup in listOf(LookupTarget("contact","Aside"),LookupTarget("file","Aside"),
        LookupTarget("item","Other",locate=true))){
      val original=plan.copy(steps=listOf(query.copy(lookup=lookup)))
      assertEquals(original,ProposalReview.item(original,prompt,{true}){error("no public review")})
      assertFalse(lookup.grounded(prompt))
    }
    assertEquals(plan.copy(continues=true),ProposalReview.item(plan.copy(continues=true),prompt,{true}){error("no reuse")})
  }

  @Test fun independentImageModelIsVisibleEvenWithoutPriorImages(){
    val turn=dialogue()
    val result=turn.first(packet().toString(),ArtPlan.RULE,ReplyMeter()){wire->
      val mode=JSONObject(wire).getJSONObject("dialogue")
      assertTrue(mode.getBoolean("imageStudio"))
      assertTrue(mode.getString("system").contains("generate_image"))
      JSONObject().put("proposal",pair).toString()
    }
    val step=GoalPlan.decode(result!!).steps.single()
    val service=JSONObject().put("id","selected-image").put("key","never forward")
      .put("endpoint","https://image.example/v1/chat/completions").put("model","gpt-image-2")
    val draft=ArtPlan.References(JSONArray()).review(step,service)!!
    assertEquals("selected-image",draft.getString("profile"))
    assertEquals("review",draft.getString("status"))
    assertEquals(2,draft.getInt("count"))
    assertFalse(draft.has("key"))
    assertNull(turn.reviewImage(packet()){error("no duplicate check")})
  }

  @Test fun historyRequestsOnlyAnIsolatedImageReview(){
    val turn=dialogue(true)
    assertNull(turn.first(packet().toString(),ArtPlan.RULE,ReplyMeter()){wire->
      val mode=JSONObject(wire).getJSONObject("dialogue")
      assertTrue(mode.getBoolean("imageStudio"))
      assertFalse(mode.has("context"))
      handoff
    })
    assertTrue(turn.requestedImage)
    val response=turn.reviewImage(packet()){input->
      assertTrue("A 和 B" in input && "memory" !in input && "snapshot" !in input)
      pair
    }
    assertEquals("B logo",GoalPlan.decode(response!!).steps.single().secondPrompt)
    for(bad in listOf("""{"tool":"open","target":"calendar"}""",
      """{"tool":"message","target":"QQ","objective":"a","value":"hello"}""",
      """{"tool":"generate_image","objective":"ok","approved":true}""")){
      assertTrue(runCatching{turn.reviewImage(packet()){bad}}.isFailure)
    }
    assertEquals("ask",GoalPlan.decode(turn.reviewImage(packet()){ask}!!).steps.single().tool)
    assertTrue(runCatching{dialogue(false).first(packet().toString(),"",ReplyMeter()){handoff}}.isFailure)
    val off=packet().apply{remove("imageStudio")}
    assertTrue(runCatching{dialogue(true).first(off.toString(),"",ReplyMeter()){handoff}}.isFailure)
  }

  @Test fun assistantWordingNeverSelectsOrExecutesATool(){
    val turn=dialogue(true)
    val text="我没有生成图片的工具，只能提供描述。"
    turn.first(packet().toString(),"",ReplyMeter()){
      JSONObject().put("snapshot","old").put("text",text).put("calls",JSONArray()).toString()
    }
    assertNull(turn.reviewImage(packet()){error("plain text is not a tool request")})
    assertEquals(text,turn.reply!!.getString("text"))
  }

  @Test fun chatAfterASeparatePlannerStillOffersTheRealImageTool(){
    val turn=dialogue(true)
    var requests=0
    val result=turn.answerOrTask(packet(),ReplyMeter(),{raw->
      requests++
      val config=JSONObject(raw).getJSONObject("dialogue")
      assertTrue(config.getBoolean("imageStudio"))
      assertFalse(config.has("context"))
      handoff
    },{error("not a device request")}){wire->
      assertTrue("A 和 B" in wire)
      assertFalse("memory" in wire || "snapshot" in wire)
      pair
    }
    assertEquals(1,requests)
    assertEquals(ArtPlan.TOOL,result!!.steps.single().tool)
    assertEquals(2,result.steps.single().imageCount)
    val ordinary=dialogue(true)
    val answer=ordinary.answerOrTask(packet(),ReplyMeter(),{
      JSONObject().put("snapshot","new").put("text","答案").put("calls",JSONArray()).toString()
    },{error("ordinary answer")}){error("no additional call")}
    assertTrue(ProposalReview.plain(answer!!))
    assertEquals("答案",ordinary.reply!!.getString("text"))
    val checked=GoalPlan(listOf(GoalStep("ask",value="Which one?")))
    val next=dialogue(true).answerOrTask(packet(),ReplyMeter(),{
      """{"needsPlan":true,"requestedTools":true}"""
    },{checked}){error("no image review")}
    assertSame(checked,next)
  }

  @Test fun anImageChoiceCanBeRecheckedAfterAFallbackWithoutMatchingUserOrAssistantWords(){
    val raw="""{"tool":"chat"}"""
    assertFalse(ProposalReview.checkImage(packet(),raw))
    for(turn in listOf(packet().put("explicitSkill",ArtPlan.SKILL),packet().put("routeHint","image_request"),
          packet().put("imageStudio",JSONArray().put(JSONObject().put("selected",true))))){
      assertTrue(ProposalReview.checkImage(turn,raw))
      assertFalse(ProposalReview.checkImage(turn,pair))
      assertFalse(ProposalReview.checkImage(turn,ask))
      assertFalse(ProposalReview.checkImage(turn,"""{"tool":"chat","recall":["note"]}"""))
      turn.remove("imageStudio")
      assertFalse(ProposalReview.checkImage(turn,raw))
    }
    assertFalse(ProposalReview.plain(GoalPlan.decode("""{"tool":"chat","skill":"image-studio"}""")))
    assertFalse(ProposalReview.plain(plan))
  }

  @Test fun askingForAnImageDetailRemainsBoundToThePlannerAndAnswerModel(){
    val row=JSONObject()
    val chat=JSONObject().put("id","chat")
    val configured=JSONObject().put("id","luna")
    for(askedBy in listOf("chat","luna")){
      val clarification=TurnQuestion(row,"chat","",askedBy,0,goal,"比例？",configured="luna")
      assertTrue(clarification.current(row,"chat","","luna",10))
      val profiles=PlanProfiles(configured,chat,clarification)
      assertEquals(askedBy,profiles.first)
      assertEquals(askedBy,profiles.retry)
      assertFalse(clarification.current(row,"chat","","other",10))
    }
  }

  @Test fun aStructuredChatChoicePreservesOrdinaryAnswersAndRechecksOnlyAnUnresolvedOutput(){
    val turn=packet().put("memory",JSONArray().put("private heading"))
    val plain="""{"tool":"chat"}"""
    val memory="""{"tool":"chat","recall":[1],"note":[1]}"""
    for(raw in listOf(plain,memory)){
      assertFalse(ProposalReview.checkImage(turn,raw))
      assertTrue(ProposalReview.checkImage(turn,raw,fallback=true))
      assertEquals(raw,ProposalReview.resolveImage(raw,plain,false))
      assertEquals(ArtPlan.TOOL,GoalPlan.decode(ProposalReview.resolveImage(raw,pair,false)).steps.single().tool)
    }
    for(kind in listOf("text","markdown","image")){
      val step=JSONObject().put("tool","chat").put("deliverable",kind)
      for(input in listOf(step,JSONObject().put("steps",JSONArray().put(step)),
          JSONObject().put("steps",JSONArray().put(JSONObject(plain))).put("deliverable",kind))){
        val raw=input.toString()
        assertTrue(ProposalReview.plain(GoalPlan.decode(raw)))
        assertEquals(kind!="image",ProposalReview.textChosen(raw))
        assertEquals(kind=="image",ProposalReview.checkImage(turn,raw,fallback=true))
        assertEquals(kind=="image",ProposalReview.checkImage(turn,raw))
      }
    }
    assertFalse(ProposalReview.checkImage(turn,pair,fallback=true))
    assertFalse(ProposalReview.checkImage(turn,"a generated image",fallback=true))
    assertFalse(ProposalReview.textChosen("not JSON"))
    assertFalse(ProposalReview.checkImage(turn,ask,fallback=true))
    assertFalse(ProposalReview.checkImage(turn,"""{"tool":"chat","delivery":"image"}""",fallback=true))
  }

  @Test fun onlyARealMarkdownPreviewMayTriggerAnIsolatedReviewAndANewUnpaidCard(){
    val request=packet().put("goal","生成一下这个浏览器的logo我看看")
      .put("recentDialogue",JSONArray().put(JSONObject().put("prompt","帮我看看Ardia这浏览器在x上的评价怎么样")))
      .put("snapshot","SECRET").put("instructions","SECRET")
    fun preview()=JSONObject().put("calls",JSONArray().put("draft_file"))
      .put("draft",JSONObject().put("name","secret.md").put("text","SECRET"))
      .put("text","我没法生成真实图片。").put("snapshot","SECRET")
    var checks=0
    val selected=ProposalReview.reviewFile(request,preview()){raw->
      checks++
      val input=JSONObject(raw)
      assertEquals(setOf("goal","imageStudio","recentDialogue"),input.keys().asSequence().toSet())
      assertTrue("Ardia" in raw)
      assertFalse("SECRET" in raw || "secret.md" in raw || "我没法" in raw)
      """{"tool":"generate_image","objective":"Ardia 浏览器图标设计"}"""
    }
    assertEquals(1,checks)
    val profile=JSONObject().put("id","new").put("name","Studio").put("model","gpt-image-2")
      .put("endpoint","https://images.example/v1/chat/completions").put("key","test-only")
    val review=ArtPlan.References(JSONArray()).review(checkNotNull(selected),profile)!!
    assertEquals("review",review.getString("status"))
    assertTrue(review.getString("ticket").isNotBlank())
    assertFalse(review.has("images"))
    for(prompt in listOf("只要 Markdown 文件","Please give me SVG source only","只写绘画提示词")){
      val typed=request.put("goal",prompt)
      assertNull(ProposalReview.reviewFile(typed,preview()){"""{"tool":"chat"}"""})
    }
    for(invalid in listOf("""{"tool":"open","target":"clock"}""","not a plan",
        """{"tool":"generate_image","objective":"anything","approved":true}"""))
      assertNull(ProposalReview.reviewFile(request,preview()){invalid})
    for(reply in listOf(preview().apply{remove("draft")},preview().put("action",JSONObject()),
        preview().put("error","failed"),preview().put("privateResult",true),preview().put("completed",false),
        preview().put("calls",JSONArray()),preview().put("calls",JSONArray(listOf("read_observations","draft_file")))))
      assertNull(ProposalReview.reviewFile(request,reply){error("not an isolated Markdown preview")})
    val cancelled=runCatching{ProposalReview.reviewFile(request,preview()){throw PlanFailure("cancelled")}}
    assertEquals("cancelled",(cancelled.exceptionOrNull() as PlanFailure).kind)
    request.remove("imageStudio")
    assertNull(ProposalReview.reviewFile(request,preview()){error("no image model")})
  }
}
