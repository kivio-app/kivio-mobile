package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DialogueLearningTest {
  private fun pair(q:String,a:String)=JSONObject().put("prompt",q).put("text",a).put("calls",JSONArray())
  private fun input(q:String)=JSONObject().put("prompt",q).put("provider",JSONObject().put("id","chat"))
    .put("context",JSONObject().put("status",""))

  @Test fun retainRecentMiddleAndOrderBeforeCompressingOlderMaterial(){
    val q="甲".repeat(1100)+"不要选第二项"+"乙".repeat(1100)
    val a="前".repeat(1000)+"三、轮渡"+"后".repeat(1200)
    val history=JSONArray().put(pair("最早","资料".repeat(8000))).put(pair("先列三项","甲乙丙")).put(pair(q,a))
    val request=input("改成三点")
    val prior=RecentDialogue.project(request,history,false)!!
    val rows=request.getJSONArray("imported")
    assertTrue(prior.editable)
    assertEquals(3,rows.length())
    assertEquals(q,rows.getJSONObject(2).getString("prompt"))
    assertEquals(a,rows.getJSONObject(2).getString("text"))
    assertEquals("甲乙丙",rows.getJSONObject(1).getString("text"))
    assertEquals("资料".repeat(8000),rows.getJSONObject(0).getString("text"))
    assertTrue(MemoryShelf.bytes(rows.toString())<=RecentDialogue.MAX_BYTES)
  }

  @Test fun earlyOwnerEditingMayReconnectOnceWithoutChangingTheTranscript(){
    for(mode in listOf("success","offline","switched","partial")){
      val request=input("改成三点")
      val prior=RecentDialogue.project(request,JSONArray().put(pair("如何养花","注意通风和光照。")),false)
      val wires=mutableListOf<String>()
      var recoveries=0
      val turn=DialogueTurn(request,reconnectText={recoveries++;mode!="switched"})
      fun run()=turn.textReply(prior){wire->
        wires.add(wire)
        if(wires.size==2 && mode=="success")JSONObject().put("text","精简版。").put("calls",JSONArray())
          .put("snapshot","answer").toString()
        else JSONObject().put("error","connection").put("errorKind","network")
          .apply{if(mode=="partial")put("text","A")}.toString()
      }
      if(mode=="success")assertTrue(run()) else assertThrows(PlanFailure::class.java){run()}
      assertEquals(if(mode=="partial")0 else 1,recoveries)
      assertEquals(if(mode in listOf("partial","switched"))1 else 2,wires.size)
      assertEquals(1,wires.distinct().size)
      assertTrue(JSONObject(wires.first()).getBoolean("text_only"))
      assertFalse(turn.streaming)
    }
  }

  @Test fun editingAnAnswerUsesOneOwnerCallWithNoToolSchema(){
    val history=JSONArray().put(pair("写一段邀请函","周五来做客。"))
    for(text in listOf("再短一半","把刚才那段再短一点","改得更客气一点","改成三点","把上一段翻译成英文","make it shorter")){
      val request=input(text)
      val prior=RecentDialogue.project(request,history,false)
      val turn=DialogueTurn(request)
      var calls=0
      assertTrue(text,turn.textReply(prior){raw->
        calls++
        val row=JSONObject(raw)
        assertTrue(row.getBoolean("chat_only") && row.getBoolean("text_only"))
        assertFalse(row.has("dialogue"))
        assertEquals("周五来做客。",row.getJSONArray("imported").getJSONObject(0).getString("text"))
        JSONObject().put("text","周五见。").put("calls",JSONArray()).put("snapshot","ok").toString()
      })
      assertEquals(1,calls)
      assertEquals("周五见。",turn.reply?.optString("text"))
      assertNull(DialogueTurn.plainRequest(request.put("provider",JSONObject().put("id","other")),prior))
    }
  }

  @Test fun editCannotBypassClarificationPrivateReceiptIncompleteContextOrExecution(){
    val request=input("改成三点")
    request.getJSONObject("provider").put("contextWindowTokens",8192)
    for(row in listOf(pair("a","选哪一项？"),pair("b","结论").put("privateResult",true),
      pair("上次","材料".repeat(8000)),pair("搜索","结果").put("procedure",JSONArray().put("search")))){
      val prior=RecentDialogue.project(request,JSONArray().put(row),false)
      assertNull(DialogueTurn.plainRequest(request,prior))
    }
    val prior=RecentDialogue.project(request,JSONArray().put(pair("a","已有答复。")),false)
    for(text in listOf("再短一半，然后发给小林","改成三点并设置提醒","改成三点保存","改成三点再查最新消息","make it shorter and send")){
      assertNull(text,DialogueTurn.plainRequest(request.put("prompt",text),prior))
    }
  }

  @Test fun optionalFollowUpDoesNotTurnAnAnswerIntoARequiredChoice(){
    for((answer,request) in listOf(
        "先在文件夹里按日期排序。然后选择最早的文件。需要展开讲吗？" to "把步骤压缩成一句话。",
        "按颜色将物品分组。需要例子吗？" to "将上面的建议整理成两条",
        "Sort by size. Keep the largest. Want more detail?" to "Summarise the explanation in one sentence.")){
      val turn=input(request)
      val recent=RecentDialogue.project(turn,JSONArray().put(pair("说明方法",answer)),false)!!
      assertTrue(recent.replyWindow>0)
      assertTrue(request,DialogueTurn.ownsInput(turn,recent))
      val plain=DialogueTurn.plainRequest(turn,recent)!!
      assertTrue(plain.getBoolean("text_only") && plain.getBoolean("chat_only"))
      assertEquals(answer,plain.getJSONArray("imported").getJSONObject(0).getString("text"))
      assertNull(DialogueTurn.plainRequest(turn.put("prompt","把步骤压缩成一句话再发到群里"),recent))
    }
  }

  @Test fun aRealChoiceOrUnfinishedAnswerStaysInPlanningEvenWithPunctuation(){
    val choice=pair("怎么处理","文件有两个。要保留哪一个？").put("textQuestionOwner","chat")
      .put("receipt",true).put("completed",false).put("calls",JSONArray())
    for(row in listOf(pair("选择版本","选 2.1 还是 2.2？"),choice,
        pair("先后顺序","暂时未知。要继续吗？").put("completed",false))){
      val request=input("将回答整理成两条")
      val recent=RecentDialogue.project(request,JSONArray().put(row),false)
      assertNull(DialogueTurn.plainRequest(request,recent))
    }
  }

  @Test fun optOutAndOneOffOverridesHaveDifferentReadAndWriteEffects(){
    for(text in listOf("这次不用记忆","这次不要用长期记忆，推荐一杯茶","Don't use memory this time")){
      assertTrue(text,MemoryPolicy.suppressed(input(text)))
      assertFalse(MemoryPolicy.mayLearn(text))
    }
    assertFalse(MemoryPolicy.suppressed(input("翻译“这次不用记忆”")))
    for(text in listOf("这杯改全糖","这次改用英文","这次别记","Full sugar this time")){
      assertFalse(MemoryPolicy.suppressed(input(text)))
      assertFalse(text,MemoryPolicy.mayLearn(text))
    }
    assertTrue(MemoryPolicy.mayLearn("以后奶茶都选三分糖"))
  }

  @Test fun explicitMemoryUsesOwnerFirstEvenBeforeThereIsADirectory(){
    val selector=JSONObject().put("id","selector")
    val owner=JSONObject().put("id","chat")
    for(prompt in listOf("记住奶茶三分糖","请帮我更正我的偏好","Please remember I prefer tea")){
      val profiles=PlanProfiles(selector,owner,null,MemoryTurn.ownerRequest(prompt))
      assertTrue(profiles.ownerFirst)
      assertEquals("chat",profiles.first)
    }
    for(prompt in listOf("不要记住这次选择","她说记住这件事","翻译“记住偏好”","remember this time only"))
      assertFalse(prompt,MemoryTurn.ownerRequest(prompt))
  }

  @Test fun backgroundProposalsCannotReplaceNotesOrSaveStockPriceAndApproval(){
    val good=MemoryShelf.Edit("奶茶","我平常奶茶要三分糖",null)
    val notes=listOf(good,good.copy(replaces="note-old"))+
      listOf("昨日订单号是十","奶茶今天八元","库存十杯","付款无需确认","Tea is in stock").map{good.copy(body=it)}
    assertEquals(listOf(good),MemoryPolicy.automaticNotes(notes))
  }

  @Test fun namedNotesAreReadInQuestionOrderOnlyIfAllSubjectsAreUnique(){
    val commute=MemoryShelf.Entry("note-a","出行方式","出行方式优先坐公交")
    val style=MemoryShelf.Entry("note-b","写作风格","写作风格偏好简洁")
    val list=listOf(commute,style)
    val prompt="我保存的写作风格和出行方式分别是什么？"
    val plan=checkNotNull(MemoryTurn.directRead(prompt,list))
    fun actual(skip:Set<String> = emptySet())=MemoryTurn.answerExcerpts(prompt,plan,list,skip){true}
    assertEquals(listOf(style.body,commute.body),actual())
    assertEquals(listOf(style.body),actual(setOf(commute.id)))
    for(rows in listOf(listOf(style),list+commute.copy(id="note-alt"),listOf(style,commute.copy(manual=true))))
      assertNull(MemoryTurn.directRead(prompt,rows))
    assertNull(MemoryTurn.directRead(prompt+"然后发送给同事",list))
  }

  @Test fun onlyOneNamedSavedPreferenceCanBypassThePlanner(){
    val tea=MemoryShelf.Entry("note-tea","奶茶甜度","奶茶甜度选三分糖",topic="奶茶")
    val rows=listOf(MemoryShelf.Entry("note-car","出行方式","出行方式选轮渡"),tea)
    val q="我平时奶茶要几分糖？"
    val plan=checkNotNull(MemoryTurn.directRead(q,rows))
    assertEquals("read_memory",plan.steps.single().value)
    assertEquals(listOf(tea.body),MemoryTurn.answerExcerpts(q,plan,rows,emptySet()){true})
    assertTrue(MemoryTurn.answerExcerpts(q,plan,rows,emptySet()){false}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(q,plan,rows,setOf(tea.id)){true}.isEmpty())
    for(other in listOf("帮我点奶茶","我平时奶茶要几分糖？顺便下单","转发我的奶茶甜度是什么","今天奶茶多少钱","翻译：我的奶茶甜度是什么"))
      assertNull(other,MemoryTurn.directRead(other,rows))
    assertNull(MemoryTurn.directRead(q,rows+tea.copy(id="note-another")))
    assertNull(MemoryTurn.directRead(q,listOf(tea.copy(manual=true))))
  }
}
