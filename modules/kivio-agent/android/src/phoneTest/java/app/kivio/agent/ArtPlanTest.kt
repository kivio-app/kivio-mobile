package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class ArtPlanTest {
  private fun profile(id:String="a")=JSONObject().put("id",id).put("name","Studio")
    .put("endpoint","https://images.example/v1/chat/completions")
    .put("model","gpt-image-2").put("key","not-in-catalog")
  private fun picture(id:String)=JSONObject().put("id",id).put("uri","file:///private/"+id)
    .put("width",1536).put("height",1024)
  private fun pair(prefix:String)=JSONObject().put("privateResult",true).put("text","old caption")
    .put("art",JSONObject().put("status","done").put("images",JSONArray().put(picture(prefix+"1")).put(picture(prefix+"2"))))
  private fun proposal()=ArtPlan.draft(profile(),"draw",1,"1024x1024",null)

  @Test fun imageModelsAreDiscoverableWithoutBecomingChatOrSpeechModels(){
    val id="provider/gpt-image-2"
    assertEquals(ModelUse.IMAGE,ModelUse.of(id))
    assertTrue(ModelUse.matches(id,"生图"))
    assertTrue(ModelUse.matches(id,"image generation"))
    assertFalse(ModelUse.canChat(id))
    assertFalse(VoiceCatalog.compatible(id,false,true))
    assertFalse(ModelUse.matches("gpt-image-unknown","生图"))
  }

  @Test fun catalogRequiresAnExplicitIndependentProfileAndNeverExposesItsKey(){
    val dir=java.nio.file.Files.createTempDirectory("art-catalog").toFile()
    val file=File(dir,"provider.json")
    try{
      val items=JSONObject().put("a",profile()).put("chat",profile("chat").put("model","gpt-6"))
        .put("b",profile("b").put("key","")).put("alias",profile())
      file.writeText(JSONObject().put("profiles",items).put("active","chat").toString())
      val settings=ProviderSettings(dir)
      for(key in listOf("","b","alias","chat","removed"))assertNull(settings.image(key))
      val menu=settings.imageModels()
      assertEquals(1,menu.length())
      assertEquals("a",menu.getJSONObject(0).getString("id"))
      assertEquals("not-in-catalog",settings.image("a")!!.getString("key"))
      for(field in listOf("not-in-catalog","endpoint","images.example"))assertFalse(menu.toString().contains(field))
    }finally{file.delete();dir.delete()}
  }

  @Test fun imageProposalCanRepeatOnlyTheMatchingDeliveryAndKeepsTheSamePreflightLimit(){
    val original="""{"tool":"generate_image","objective":"draw"}"""
    val marked=JSONObject(original).put("deliverable","image").toString()
    assertEquals(GoalPlan.decode(original),GoalPlan.decode(marked))
    for((key,value) in listOf("deliverable" to "text","value" to "invalid","approved" to true,
        "prompt" to "user detail","provider" to "unknown")){
      val bad=JSONObject(marked).put(key,value).toString()
      var calls=0
      val plan=GoalPlan.decide("a","a",{false}){_,repair->
        if(calls++==0)bad else{
          assertEquals(PlanRepair.IMAGE,repair)
          assertFalse("user detail" in repair!!.instruction)
          original
        }
      }
      assertEquals(2,calls)
      assertEquals(GoalPlan.decode(original),plan)
    }
  }

  @Test fun onlyOneWellFormedRequestIsAccepted(){
    val wire=JSONObject().put("tool",ArtPlan.TOOL).put("objective","draw")
    assertEquals(1,GoalPlan.decode(wire.toString()).steps.single().imageCount)
    val two=GoalPlan.decode(wire.put("count",2).toString()).steps.single()
    assertEquals(2,two.imageCount)
    for(count in listOf(-1,0,3,"2",1.01,true,JSONObject.NULL))
      assertTrue(runCatching{GoalPlan.decode(wire.put("count",count).toString())}.isFailure)
    wire.remove("count")
    for((key,value) in listOf("target" to "file:///tmp/x","target" to "p9","value" to "huge","profile" to "b",
      "url" to "https://other.example","approved" to true,"objective" to "", "objective" to "X".repeat(4001))){
      assertTrue(key,runCatching{GoalPlan.decode(JSONObject(wire.toString()).put(key,value).toString())}.isFailure)
    }
    assertTrue(runCatching{GoalPlan.decode(JSONArray().put(wire).put(JSONObject().put("tool","status")).toString())}.isFailure)
  }

  @Test fun aSharedCompositionAndTwoVariationsStillHaveOnlyOneDescription(){
    for((count,prompt) in listOf(1 to "把山和海画在同一张海报里",2 to "画蓝色波浪旅行海报")){
      val wire=JSONObject().put("tool",ArtPlan.TOOL).put("objective",prompt).put("count",count)
      val plan=GoalPlan.decode(wire.toString())
      val step=plan.steps.single()
      assertNull(step.secondPrompt)
      assertFalse(step.json().has("secondPrompt"))
      assertEquals(step,GoalPlan.decode(plan.encode()).steps.single())
      val art=ArtPlan.References(JSONArray()).review(step,profile())!!
      assertEquals(count,art.getInt("count"))
      assertFalse(art.has("secondPrompt"))
      assertFalse(ArtPlan.separate(art))
      assertTrue(ArtPlan.claim(art,art.getString("ticket"),profile()))
      art.put("images",JSONArray().put(picture("first")))
      val row=JSONObject().put("art",art)
      assertTrue(ArtPlan.generated(row).isEmpty())
      ArtPlan.close(row,"storage",true)
      assertEquals("failed",art.getString("status"))
    }
  }

  @Test fun distinctPromptsShareOnlyTheReviewAndTheChosenReference(){
    val request=JSONObject().put("tool",ArtPlan.TOOL).put("objective","  A blue landscape  ")
      .put("count",2).put("secondPrompt","  A red portrait  ").put("target","p1")
    val plan=GoalPlan.decode(JSONObject().put("steps",JSONArray().put(request)).toString())
    val step=plan.steps.single()
    assertEquals("A blue landscape",step.objective)
    assertEquals("A red portrait",step.secondPrompt)
    assertEquals(step,GoalPlan.decode(plan.encode()).steps.single())
    val art=ArtPlan.References(JSONArray(),picture("selected")).review(step,profile())!!
    assertEquals(step.objective,art.getString("prompt"))
    assertEquals(step.secondPrompt,art.getString("secondPrompt"))
    assertEquals("selected",art.getJSONObject("reference").getString("id"))
    assertTrue(ArtPlan.separate(art))
    val ticket=art.getString("ticket")
    assertTrue(ArtPlan.claim(art,ticket,profile()))
    assertFalse(ArtPlan.claim(art,ticket,profile()))
    assertFalse(art.has("ticket"))
  }

  @Test fun validateBothPromptFieldsOnDecodeDraftAndClaim(){
    val wire=JSONObject().put("tool",ArtPlan.TOOL).put("objective","one").put("count",2).put("secondPrompt","two")
    fun rejected(obj:JSONObject)=assertTrue(runCatching{GoalPlan.decode(obj.toString())}.isFailure)
    for(key in listOf("objective","secondPrompt")){
      for(value in listOf("", " \n", "\u200b", "bad\u0000text", "x".repeat(4001), 42,true,JSONObject.NULL,JSONArray())){
        rejected(JSONObject(wire.toString()).put(key,value))
        val art=ArtPlan.draft(profile(),"one",2,"1024x1024",null,"two")
          .put(if(key=="objective")"prompt" else key,value)
        val ticket=art.getString("ticket")
        assertFalse(ArtPlan.accepts(art,ticket,profile()))
        assertFalse(ArtPlan.claim(art,ticket,profile()))
        assertEquals(ticket,art.getString("ticket"))
      }
    }
    for(count in listOf(1,"2",JSONObject.NULL))rejected(JSONObject(wire.toString()).put("count",count))
    rejected(JSONObject(wire.toString()).apply{remove("count")})
    rejected(JSONObject(wire.toString()).put("secondPrompt","  one  "))
    rejected(JSONObject().put("tool","chat").put("secondPrompt","two"))
    rejected(JSONObject().put("steps",JSONArray().put(wire)).put("secondPrompt","override"))
    for((count,second) in listOf(1 to "two",2 to " one ",2 to " ",2 to "two\u0000")){
      assertTrue(runCatching{ArtPlan.draft(profile(),"one",count,"1024x1024",null,second)}.isFailure)
    }
    val max=GoalPlan.decode(wire.put("objective","a".repeat(4000)).put("secondPrompt","b".repeat(4000)).toString())
    assertEquals(max,GoalPlan.decode(max.encode()))
  }

  @Test fun interruptionAfterTheFirstIndependentImagePreservesOnlyThatImage(){
    for(reason in listOf("cancelled","unknown","storage","refused","network"))for(english in listOf(false,true)){
      val art=ArtPlan.draft(profile(),"one",2,"1024x1024",null,"two")
      val ticket=art.getString("ticket")
      val turn=JSONObject()
      ArtPlan.attach(turn,art,english)
      assertTrue(ArtPlan.claim(art,ticket,profile()))
      assertTrue(ArtPlan.generated(turn).isEmpty())
      art.put("images",JSONArray().put(picture("saved")))
      assertEquals("saved",ArtPlan.generated(turn).single().getString("id"))
      val restored=JSONObject(turn.toString())
      ArtPlan.close(restored,reason,english)
      val partial=restored.getJSONObject("art")
      assertEquals("partial",partial.getString("status"))
      assertFalse(restored.getBoolean("completed"))
      assertFalse(partial.has("ticket"))
      assertFalse(ArtPlan.claim(partial,ticket,profile()))
      assertEquals("saved",ArtPlan.assets(restored).single().getString("id"))
      val words=if(english)listOf("first image","second image","billed","No retry")
        else listOf("第一张","第二张未完成","计费","未自动重试")
      for(word in words)assertTrue(word in restored.getString("text"))
      partial.put("secondPrompt","one")
      assertTrue(ArtPlan.generated(restored).isEmpty())
    }
  }

  @Test fun explicitEditOrdinalUsesOnlyTheLastGroupAndNeverOverridesASelectedAttachment(){
    val history=JSONArray().put(pair("older")).put(pair("last"))
    val step=GoalStep(ArtPlan.TOOL,"p1",objective="make background blue")
    val prompt="把刚才第二张图的背景改成蓝色"
    fun review(text:String=prompt,selected:JSONObject?=null,target:String="p1")=
      ArtPlan.References(history,selected).review(step.copy(target=target),profile(),prompt=text)
    for(r in listOf(review(),review(target=""),review("Edit the second picture to add a tree"))){
      assertEquals("last2",r!!.getJSONObject("reference").getString("id"))
      assertEquals("review",r.getString("status"))
    }
    assertEquals("chosen",review(selected=picture("chosen"))!!.getJSONObject("reference").getString("id"))
    assertFalse(review("生成一张新图，画两张桌子",target="")!!.has("reference"))
    history.getJSONObject(1).getJSONObject("art").getJSONArray("images").remove(1)
    assertNull(review())
  }

  @Test fun repeatedEditsLinkOnlyVisibleUnambiguousEarlierPicturesByTemporaryToken(){
    val original=pair("source")
    val edit=pair("edit")
    val last=pair("last")
    fun images(turn:JSONObject)=turn.getJSONObject("art").getJSONArray("images")
    images(edit).getJSONObject(0).put("parent","source2")
    images(edit).getJSONObject(1).put("parent","source2")
    images(last).getJSONObject(0).put("parent","edit2")
    images(last).getJSONObject(1).put("parent","last1")
    val history=JSONArray().put(original).put(edit).put(last)
    fun refs()=ArtPlan.References(JSONArray(history.toString()))
    val index=refs()
    val parent=index.menu.getJSONObject(0).getString("parent")
    assertEquals("p4",parent)
    assertFalse(index.menu.getJSONObject(1).has("parent"))
    val root=index.menu.getJSONObject(3).getString("parent")
    assertEquals("p6",root)
    assertEquals(root,index.menu.getJSONObject(2).getString("parent"))
    for((token,id) in listOf("p1" to "last1",parent to "edit2",root to "source2")){
      val draft=index.review(GoalStep(ArtPlan.TOOL,target=token,objective="Change the lighting"),profile())!!
      assertEquals(id,draft.getJSONObject("reference").getString("id"))
    }
    for(field in listOf("source","edit","last","file:","caption"))assertFalse(field in index.menu.toString())
    val pinned=ArtPlan.References(history,images(last).getJSONObject(0)).menu
    assertEquals(1,pinned.length())
    assertFalse(pinned.getJSONObject(0).has("parent"))
    original.put("priorProvider",true)
    assertFalse(refs().menu.getJSONObject(3).has("parent"))
    original.remove("priorProvider")
    images(original).getJSONObject(0).put("id","source2")
    assertFalse(refs().menu.getJSONObject(3).has("parent"))
    images(original).getJSONObject(0).put("id","source1")
    history.put(pair("more")).put(pair("new"))
    assertFalse(refs().menu.getJSONObject(7).has("parent"))
  }

  @Test fun anUnavailableModelTargetCannotBeSilentlyReplacedByAnOrdinal(){
    val refs=ArtPlan.References(JSONArray().put(pair("visible")))
    val step=GoalStep(ArtPlan.TOOL,"p8",objective="crop to a portrait")
    assertNull(refs.review(step,profile(),prompt="Crop the second picture to a portrait"))
  }

  @Test fun menuContainsOnlyRecentOrdinalHintsAndExactSecondImageIsUsed(){
    val history=JSONArray()
    repeat(7){history.put(pair("private-"+it+"-"))}
    history.put(pair("other").put("priorProvider",true))
    val refs=ArtPlan.References(history)
    assertEquals(8,refs.menu.length())
    assertEquals(4,refs.menu.getJSONObject(7).getInt("group"))
    for(word in listOf("private","caption","file:","other"))assertFalse(refs.menu.toString().contains(word))
    val step=GoalStep(ArtPlan.TOOL,"p2",objective="make it taller")
    val review=refs.review(step,profile())!!
    assertEquals("private-6-2",review.getJSONObject("reference").getString("id"))
    assertEquals("1536x1024",review.getString("size"))
    assertEquals("1024x1536",refs.review(step.copy(value="1024x1536"),profile())!!.getString("size"))
    assertNull(ArtPlan.References(JSONArray()).review(step,profile()))
  }

  @Test fun toolHintIsVisibleOnlyForConfiguredHistoryAndNoOldFileIsForwarded(){
    for(enabled in listOf(false,true)){
      val input=JSONObject().put("prompt","edit the second").put("snapshot","previous")
      val turn=DialogueTurn(input)
      val packet=JSONObject().put("goal",input.getString("prompt"))
        .put("imageStudio",if(enabled)ArtPlan.References(JSONArray().put(pair("private"))).menu else null)
      val first=turn.first(packet.toString(),"",ReplyMeter()){raw->
        val dialogue=JSONObject(raw).getJSONObject("dialogue")
        assertEquals(enabled,dialogue.optBoolean("imageStudio"))
        assertEquals(enabled,dialogue.getString("system").contains(ArtPlan.TOOL))
        assertFalse(dialogue.has("context"))
        assertFalse(raw.contains("private"))
        assertFalse(raw.contains("file:///"))
        """{"needsPlan":true,"requestedTools":true}"""
      }
      assertNull(first)
      assertTrue(turn.requestedTools)
    }
  }

  @Test fun aTicketCanOnlyBeClaimedOnceForTheExactProfile(){
    val art=proposal()
    val ticket=art.getString("ticket")
    assertFalse(ArtPlan.accepts(art,ticket,null))
    assertFalse(ArtPlan.claim(art,ticket,profile("b")))
    assertFalse(ArtPlan.claim(art,ticket+"x",profile()))
    assertTrue(ArtPlan.claim(art,ticket,profile()))
    assertFalse(art.has("ticket"))
    assertFalse(ArtPlan.claim(art,ticket,profile()))
    assertEquals("running",art.getString("status"))
  }

  @Test fun anExplicitComposerSelectionPinsOnlyTheChosenImageWithoutLeakingItsPath(){
    val turns=JSONArray().put(pair("private")).put(pair("later"))
    val data=JSONObject().put("chat","active").put("profile","a").put("id","private2").put("staged",false)
    fun read(arg:JSONObject)=ArtPlan.Input.read(arg,"active",profile(),turns){chat,id->
      chat=="active" && id!="deleted"
    }
    val input=read(data)
    val refs=ArtPlan.References(turns,input.existing)
    assertEquals(1,refs.menu.length())
    assertTrue(refs.menu.getJSONObject(0).getBoolean("selected"))
    assertFalse(refs.menu.toString().contains("private"))
    assertFalse(refs.menu.toString().contains("file:"))
    val edit=GoalStep(ArtPlan.TOOL,objective="保留主体，改成夜景")
    for(key in listOf("","p1")){
      val review=refs.review(edit.copy(target=key),profile())!!
      assertEquals("private2",review.getJSONObject("reference").getString("id"))
      assertEquals("review",review.getString("status"))
    }
    assertNull(refs.review(edit.copy(target="p2"),profile()))
    assertFalse(refs.review(edit,profile(),bindSelection=false)!!.has("reference"))
    for((key,value) in listOf("chat" to "another","profile" to "b","staged" to true,
      "staged" to "false","id" to "unindexed","id" to "deleted","uri" to "file:///other")){
      assertTrue(key,runCatching{read(JSONObject(data.toString()).put(key,value))}.isFailure)
    }
  }

  @Test fun galleryInputGoesToOneChatOnlyAndThePendingEditStaysBoundToItsProfile(){
    val data=JSONObject().put("chat","").put("profile","a").put("id","picked").put("staged",true)
    val input=ArtPlan.Input.read(data,"",profile(),JSONArray()){chat,key->chat=="staging" && key=="picked"}
    assertTrue(input.staged)
    assertNull(input.existing)
    assertTrue(runCatching{ChatMode.only(JSONObject().put("chatOnly",true).put("artReference",data),true)}.isFailure)
    val ref=picture("local").put("width",780).put("height",1560)
    val ask=JSONObject().put("privateResult",true).put("completed",false)
      .put("editReference",ref).put("editProfile","a")
    assertEquals(listOf(ref),ArtPlan.assets(ask))
    assertNull(ArtPlan.pending(ask,profile("b")))
    val pending=ArtPlan.pending(ask,profile())
    val edit=GoalStep(ArtPlan.TOOL,objective="换个背景")
    val history=JSONArray().put(ask)
    assertEquals(0,ArtPlan.References(history).menu.length())
    val review=ArtPlan.References(history,pending).review(edit,profile())!!
    assertEquals("local",review.getJSONObject("reference").getString("id"))
    assertEquals("1024x1536",review.getString("size"))
    for((k,v) in listOf("priorProvider" to true,"completed" to true,"error" to "cancelled","privateResult" to false))
      assertNull(ArtPlan.pending(JSONObject(ask.toString()).put(k,v),profile()))
  }

  @Test fun newTurnsAndModelSwitchesCannotResurrectAReviewOrForwardPictures(){
    val row=JSONObject()
    ArtPlan.attach(row,proposal(),false)
    val old=JSONArray().put(pair("old")).put(row)
    for(same in listOf(true,false)){
      val copy=ReplyHistory.switchModel(old,same)
      assertFalse(copy.getJSONObject(1).getJSONObject("art").has("ticket"))
      assertEquals(0,ArtPlan.References(copy).menu.length())
      assertEquals(2,ArtPlan.assets(copy.getJSONObject(0)).size)
    }
    assertTrue(row.getJSONObject("art").has("ticket"))
    ArtPlan.expire(row,true)
    assertEquals("cancelled",row.getJSONObject("art").getString("status"))
    assertFalse(row.getJSONObject("art").has("ticket"))
    assertFalse(row.getBoolean("completed"))
  }

  @Test fun interruptedPaidWorkHasNoLiveTicket(){
    val art=proposal()
    val row=JSONObject()
    ArtPlan.attach(row,art,true)
    assertTrue(ArtPlan.claim(art,art.getString("ticket"),profile()))
    ArtPlan.close(row,"unknown",true)
    assertFalse(art.has("ticket"))
    assertEquals("failed",art.getString("status"))
    assertTrue(row.getString("text").contains("No retry"))
    assertTrue(row.getBoolean("privateResult"))
  }

  @Test fun textOnlyStatusDistinguishesUnsubmittedAndPossiblyBilledWorkWithoutLeakingPayloads(){
    val owner="main-account"
    for(reason in listOf("declined","superseded","cancelled","refused","timeout","unknown")){
      val art=proposal()
      val old=art.getString("ticket")
      val row=JSONObject()
      ArtPlan.markText(art,owner)
      ArtPlan.markText(art,"other")
      ArtPlan.attach(row,art,true)
      assertNull(ArtPlan.textStatus(art,"other"))
      assertTrue("未提交" in ArtPlan.textStatus(art,owner).orEmpty())
      if(reason!="declined" && reason!="superseded"){
        assertTrue(ArtPlan.claim(art,old,profile()))
        assertNull(ArtPlan.textStatus(art,owner))
      }
      if(reason=="superseded")ArtPlan.expire(row,false) else ArtPlan.close(row,reason,true)
      val status=checkNotNull(ArtPlan.textStatus(JSONObject(art.toString()),owner))
      when(reason){
        "declined"->assertTrue("用户已取消" in status && "未提交" in status)
        "superseded"->assertTrue("失效" in status && "未提交" in status)
        "cancelled"->assertTrue("未知" in status && "计费" in status)
        "refused"->assertTrue("拒绝" in status)
        else->assertTrue("不能确定" in status)
      }
      assertFalse(old in status || "draw" in status || owner in status)
      assertFalse(ArtPlan.claim(art,old,profile()))
      assertFalse(art.has("ticket"))
    }
    val edit=ArtPlan.draft(profile(),"edit",1,"1024x1024",picture("input"))
    ArtPlan.markText(edit,owner)
    assertFalse(edit.has("textOwner"))
    assertNull(ArtPlan.textStatus(edit,owner))
    val done=proposal()
    ArtPlan.markText(done,owner)
    assertTrue(ArtPlan.claim(done,done.getString("ticket"),profile()))
    done.put("status","done").put("images",JSONArray().put(picture("finished")))
    assertNull(ArtPlan.textStatus(done,owner))
  }
}
