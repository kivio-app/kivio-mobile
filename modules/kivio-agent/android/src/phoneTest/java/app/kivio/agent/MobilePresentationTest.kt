package app.kivio.agent

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class MobilePresentationTest {
  @Test fun assistantAndChatCountTheSameObjectives(){
    val turn=org.json.JSONObject("""{"text":"42","checklist":[{"app":"Clock","goal":"秒表","state":"done"},{"app":"Files","state":"pending"}],"activity":[{"kind":"open"},{"kind":"tap"},{"kind":"inspect"}]}""")
    assertTrue(OverlayReply.fromTurn("chat",turn,emptyMap()).checklist.isEmpty())
    turn.put("reported",true).put("completed",false)
    val reply=OverlayReply.fromTurn("chat",turn,emptyMap())
    assertEquals(3,reply.receipts.size)
    assertEquals(1,reply.checkedCount)
    assertEquals(listOf("Clock","Files"),reply.checklist.map{it.app})
    assertEquals("秒表",reply.checklist.first().goal)
    assertFalse(reply.checklist.last().done)
    turn.getJSONArray("checklist").put(org.json.JSONObject().put("state","done"))
    assertTrue(OverlayReply.fromTurn("chat",turn,emptyMap()).checklist.isEmpty())
  }
  @Test fun overlayUsesSelectedLanguageWithoutTranslatingUserContent(){
    val turn=org.json.JSONObject("""{"text":"保留原文","activity":[{"kind":"click","state":"sent","target":"计算器"},{"kind":"click","state":"sent","target":"计算器"}]}""")
    val en=OverlayReply.fromTurn("chat",turn,emptyMap(),english=true)
    assertEquals("保留原文",en.raw)
    val item=en.receipts.single()
    assertEquals(2,item.count)
    assertEquals("计算器",item.target)
    assertEquals("Tap control",item.title)
    // Dispatch only means the system received the request. The subsequent
    // observation has a separate, stronger status in both languages.
    assertEquals("Sent to system",item.status)
    assertEquals("已交给系统",OverlayReply.entries(turn).single().status)
    val observed=org.json.JSONObject("""{"activity":[{"kind":"click","state":"done","target":"计算器"}]}""")
    assertEquals("Verified",OverlayReply.entries(observed,english=true).single().status)
    assertEquals("已核实",OverlayReply.entries(observed).single().status)
    assertEquals("点按控件",OverlayReply.entries(turn).single().title)
    assertEquals("Verified",OverlayReply.entries(org.json.JSONObject("""{"calls":["phone_status"]}"""),english=true).single().status)
  }
  private val list="""{"type":"checklist","title":"出门","items":[{"label":"钥匙"},{"label":"牛奶","detail":"2 盒"}]}"""
  private fun block(data:String)="说明\n\n```kivio\n$data\n```"
  private val table="""{"type":"table","title":"两个工具","columns":["名","版本"],"rows":[["A","1"],["B","2"]]}"""
  private val prose="**标题**\n- 详情\n[来源](https://example.org/release)"
  private val projected="说明\n\n**两个工具**\n\n| 名 | 版本 |\n| --- | --- |\n| A | 1 |\n| B | 2 |"

  @Test fun tableEndsAtItsObjectInLiveHistoryAndCopy(){
    val complete=block(table)
    for(raw in listOf(complete+"\n$prose",complete.dropLast(4)+"\n\n$prose",
        complete.dropLast(4)+"```\n\n$prose",complete.replace("kivio"," Kivio")+"\n$prose",
        complete.dropLast(4)+"\n\n$prose\n```",complete.dropLast(4)+"\n$prose\n```\n",
        (complete.dropLast(4)+"\n\n$prose").replace("```","~~~~").replace("\n","\r\n"))){
      val expected=projected+"\n\n$prose"
      val result=MobilePresentation.present(raw)
      assertNull(result.chart)
      assertEquals(expected,result.body.replace("\r\n","\n"))
      assertEquals(result,MobilePresentation.live(raw))
      val parts=ReplyBlocks.split(result.body)
      assertEquals(listOf(listOf("名","版本"),listOf("A","1"),listOf("B","2")),(parts[1] as ReplyBlocks.Table).rows)
      assertEquals(prose,(parts[2] as ReplyBlocks.Text).body)
      val turn=org.json.JSONObject().put("recordId","historical").put("text",raw)
      val saved=OverlayReply.fromTurn("chat",turn,emptyMap())
      assertEquals(expected,saved.copyText(saved.selected).replace("\r\n","\n"))
      assertEquals(raw,turn.getString("text"))
    }
  }

  @Test fun everyStreamingPrefixKeepsMarkupHiddenAndTheTableStable(){
    val head="说明\n\n```kivio\n"
    for(separator in listOf("\n","", "\r\n")){
      val sample=head+table+separator+"```\n\n"+prose
      for(i in head.length..sample.length){
        val live=MobilePresentation.live(sample.take(i))
        if(i<head.length+table.length)assertEquals("说明",live.body)
        else assertTrue("prefix $i",live.body.startsWith(projected))
        assertFalse(live.body.contains("`"))
        assertFalse(live.body.contains("\"type\""))
      }
    }
  }

  @Test fun tableAliasesPrimitiveCellsAndStringEscapesKeepTheirBoundaries(){
    val data="""{"type":"table","headers":["名","版本","状态"],"items":[["A \"} / {\" \\ [xx]",2.5,true],["B#*",null,false]]}"""
    val raw=block(data).dropLast(4)
    val result=MobilePresentation.live(raw)
    assertEquals(result,MobilePresentation.present(raw))
    val rows=ReplyBlocks.split(result.body).filterIsInstance<ReplyBlocks.Table>().single().rows
    assertEquals(listOf("A \"} / {\" \\ [xx]","2.5","true"),rows[1])
    assertEquals(listOf("B#*","","false"),rows[2])
    assertEquals("说明",MobilePresentation.live(raw.dropLast(1)).body)
    assertEquals(projected,MobilePresentation.plain(block(table)))
  }

  @Test fun matchingFencesPreserveNestedExamplesAndLaterCode(){
    for(marker in listOf("~~~~","````")){
      val nested=marker+"md\n"+block(table)+"\n"+marker
      assertEquals(nested,MobilePresentation.live(nested).body)
      assertEquals(nested,MobilePresentation.plain(nested))
      assertEquals(nested+"\n\n"+projected,MobilePresentation.plain(nested+"\n\n"+block(table)))
    }
    val code="```js\nconsole.log('ok')\n```"
    val raw=block(table).dropLast(4)+"\n\n"+code
    assertEquals(projected+"\n\n"+code,MobilePresentation.plain(raw))
    assertEquals(code,MobilePresentation.plain(code))
    assertEquals("js",ReplyBlocks.split(MobilePresentation.plain(raw)).filterIsInstance<ReplyBlocks.Code>().single().language)
    val literal="这里的 ``` 是示例"
    assertEquals(projected+"\n\n"+literal,MobilePresentation.plain(block(table).dropLast(4)+"\n$literal\n```"))
    val anonymous="```\nprintln(2)\n```"
    for(head in listOf(block(table),block(table).dropLast(4)))
      assertEquals(projected+"\n\n"+anonymous,MobilePresentation.plain(head+"\n\n"+anonymous))
    for(source in listOf("    ```kivio\n$table","~~~md\n"+block(list),"```json\n$table\n```",
        block(list)+"\n\n"+block(list))){
      assertEquals(source,MobilePresentation.plain(source))
    }
  }

  @Test fun interruptedJsonCanBeFollowedByPlainTextOrASourceOnTheNextLine(){
    val broken=table.dropLast(3)
    for(tail in listOf("后面的正常正文","More context","[来源](https://example.org)")){
      val raw=block(broken).dropLast(4)+"\n"+tail
      val parts=ReplyBlocks.split(MobilePresentation.live(raw).body)
      assertEquals(broken,(parts[1] as ReplyBlocks.Code).body)
      assertEquals(tail,(parts[2] as ReplyBlocks.Text).body)
    }
    for(continuation in listOf("true,","null,","false","url: https://example.org","\"field\":\"x\""))
      assertEquals("说明",MobilePresentation.live("说明\n```kivio\n{\n"+continuation).body)
  }

  @Test fun cardsWithMissingOrLateClosersKeepTheProseAndSelections(){
    val data=list.replace("牛奶","豆奶 } {")
    val open=block(data).dropLast(4)
    for(raw in listOf(open+"\n\n$prose",open+"\n\n$prose\n```",block(data)+"\n$prose")){
      val result=MobilePresentation.present(raw)
      assertEquals("checklist",result.chart?.type)
      assertEquals(prose,result.suffix)
      assertEquals(result,MobilePresentation.live(raw))
      assertTrue(MobilePresentation.plain(raw,JSONArray("[1]")).contains("☑ 豆奶 } {"))
    }
  }

  @Test fun malformedOrUnsafePayloadsStayInertWhileFollowingProseEscapesTheFence(){
    for(data in listOf(table.dropLast(4),"{bad}",table+"oops",table.replace("table","action"),
        table.replace("\"A\"","{\"execute\":\"open\"}"),table.replace("\"A\"","\"[go](app:open)\""),
        table.replace("\"A\"","\"https://example.org\""),table.replace("\"A\"","\"x|y\""),
        table.replace("\"B\",\"2\"","\"B\""),table.replace("两个工具","x".repeat(65)),
        table.replace("两个工具","x".repeat(6200)),table.replace("{","""{"headers":[],"""),
        table.replace("{","""{"action":"open","""))){
      val open=block(data).dropLast(4)
      for(raw in listOf(open+"\n\n$prose",open+"\n\n$prose\n```")){
        val result=MobilePresentation.present(raw)
        assertNull(result.chart)
        assertEquals(result,MobilePresentation.live(raw))
        val parts=ReplyBlocks.split(result.body)
        assertEquals(data,(parts[1] as ReplyBlocks.Code).body)
        assertEquals(prose,(parts[2] as ReplyBlocks.Text).body)
      }
    }
  }

  @Test fun chartLabelsPreserveSignCurrencyPrecisionAndUnits(){
    val series="""{"type":"line","title":"净额","unit":"¥","items":[["甲",10000000.01],["乙",10000000.02],["丙",-5]]}"""
    val view=MobilePresentation.present(block(series))
    val card=requireNotNull(view.chart)
    assertEquals("¥10000000.02",card.label(1))
    assertEquals("+¥0.01",card.format(card.difference(1)))
    assertEquals("-¥5",card.label(2))
    assertEquals("—",card.format(card.difference(0)))
    assertEquals("12.5%",card.format("12.5","%"))
    assertTrue(view.plain(emptySet()).contains("丙  -¥5"))
  }

  @Test fun voicePanelReadsChartAndChecklistWithoutMarkup(){
    val data="""{"type":"line","title":"净值","items":[{"label":"一月","value":-3.5},{"label":"二月","value":0}],"unit":"元"}"""
    assertEquals("说明\n\n净值\n一月  -3.5元\n二月  0元",MobilePresentation.plain(block(data)))
    assertEquals("说明\n\n出门\n☑ 钥匙\n☐ 牛奶  2 盒\n\n未获取 · 附件",
      MobilePresentation.plain(block(list)+"\n\n未获取 · 附件",JSONArray("[0]")))
  }
  @Test fun compactCardsStreamAndKeepSelectionsBoundToTheExactPayload(){
    val series="""{"type":"line","view":"table","title":"销量","items":[["三月",6],["四月",9]]}"""
    val stream=block(series)
    assertEquals("说明",MobilePresentation.live(stream.dropLast(5)).body)
    val completed=MobilePresentation.live(stream+"\n\n结论")
    assertTrue(completed.chart!!.table)
    assertEquals("结论",completed.suffix)
    assertEquals(9.0,completed.chart!!.number(1),0.0)
    val a=OverlayReply("说明",visual=completed.chart,stream="a",selected=OverlayReply.stateFor(completed.chart))
    val state=a.selected.copy(index=0,table=false)
    assertEquals(state,a.copy(after="结论").continuing(a,state))
    assertNull(a.copy(stream="b").continuing(a,state))
    assertNull(a.copy(visual=completed.chart!!.copy(title="另一组")).continuing(a,state))
    assertNull(a.copy(stream="").continuing(a,state))
    val compact=block("""{"type":"checklist","title":"清单","items":[["牛奶","两盒"],["苹果"]]}""")
    assertTrue(MobilePresentation.plain(compact,JSONArray("[1]")).contains("☑ 苹果"))
  }
  @Test fun recipeScalesFromTheOriginalAndNeverRunsAnExpression(){
    val recipe="""{"type":"recipe","title":"贝果","base":3,"count":7,"items":[["面粉",225,"克"],["酵母",2,"克"]]}"""
    val raw=block(recipe)
    val card=MobilePresentation.present(raw).chart!!
    assertEquals(7,card.count)
    assertEquals("525",card.quantity(card.items[0],7))
    assertEquals("≈4.667",card.quantity(card.items[1],7))
    assertEquals("2",card.quantity(card.items[1],3))
    val turn=org.json.JSONObject().put("recordId","case").put("text",raw).put("servings",6)
    val view=OverlayReply.fromTurn("demo",turn,emptyMap())
    assertTrue(view.copyText(view.selected).contains("450 克"))
    assertTrue(MobilePresentation.plain(raw,servings=6).contains("450 克"))
    listOf(recipe.replace("225","0"),recipe.replace("225","0.00001"),recipe.replace("225","123456789"),
      recipe.replace(":3,",":-1,"),recipe.replace(":7,",":7.5,"),recipe.replace("酵母","面粉"),
      recipe.replace("酵母","www.test"),recipe.replace("225","\"2+3\""),recipe.replace("225,","225,5,")
    ).forEach{assertNull(MobilePresentation.present(block(it)).chart)}
  }
  @Test fun invalidBodiesRemainOrdinaryText(){
    val raw=block(list)
    listOf(raw.replace("牛奶","钥匙"),raw.replace("牛奶","https://test.org"),raw.replace("checklist","action"),
      "```md\n"+raw,raw.replace("2 盒","a".repeat(9000)),raw.dropLast(6),
      raw.replace("\"牛奶\"","\"牛奶\",\"execute\":true")).forEach{assertEquals(it,MobilePresentation.plain(it))}
  }
}
