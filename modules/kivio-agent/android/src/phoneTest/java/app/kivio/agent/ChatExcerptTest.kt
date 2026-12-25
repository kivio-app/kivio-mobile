package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ChatExcerptTest {
  private fun pair(question:String="路线",answer:String="先去公园")=JSONObject()
    .put("prompt",question).put("text",answer).put("calls",JSONArray()).put("file","")
    .put("activity",JSONArray().put(JSONObject().put("kind","plan").put("target","hidden plan")))
  private fun preview(vararg turns:JSONObject,english:Boolean=false)=ChatExcerpt.render(JSONArray(turns.toList()),english)

  @Test fun oneVersionedReadUsesTheActiveProfileAndNeverFallsBackToAnotherChat(){
    val version=1_800_000_000_123.0
    val source=JSONArray().put(pair()).toString()
    var loads=0
    fun read(id:String="other",updated:Double=version,owner:String="same",data:String?=source)=
      ChatExcerpt.read(id,updated,"here",owner,false){sql,args->
        loads++
        assertTrue(sql.startsWith("SELECT c.turns "))
        assertFalse("snapshot" in sql || "folder" in sql)
        if(args.toList()==listOf("other","1800000000123","same",""))data else null
      }
    assertEquals("你  路线\nKivio  先去公园",read())
    assertEquals(1,loads)
    for(id in listOf("","here","  "))assertEquals("",read(id=id))
    for(n in listOf(Double.NaN,Double.POSITIVE_INFINITY,0.0,-1.0,version+0.25,9_007_199_254_740_992.0))
      assertEquals("",read(updated=n))
    assertEquals("",read(owner=""))
    assertEquals(1,loads)
    assertEquals("",read(id="deleted"))
    assertEquals("",read(updated=version+1))
    assertEquals("",read(owner="changed"))
    assertEquals("",read(data=null))
    assertEquals("",read(data="[broken"))
    assertEquals(6,loads)
  }

  @Test fun quotedPairsRemainInOrderWithExplicitGapsAndNoHiddenMetadata(){
    val first=pair().put("chatOnly",true).put("recordId","internal identifier")
    val next=pair("然后呢","看展\n再吃饭").put("device",true)
    val rows=JSONArray(listOf(first,pair(answer="不应出现").put("privateResult",true),next))
    val old=rows.toString()
    val text=ChatExcerpt.render(rows,false)
    assertEquals("你  路线\nKivio  先去公园\n\n[… 已省略 …]\n\n你  然后呢\nKivio  看展\n再吃饭",text)
    assertEquals(old,rows.toString())
    assertEquals("You  路线\nKivio  先去公园\n\n[… omitted …]",preview(first,pair().put("completed",false),english=true))
  }

  @Test fun interruptedPrivateOrNonTextRecordsCannotBeQuoted(){
    for(name in listOf("task","error","draft","art","question","action","imported","priorProvider",
        "contextRestricted","privateResult","document","file","attachment","image","images","editReference",
        "webResult","desktop","snapshot","messageOutcome","recalled","hidden","sensitive","pending","deleted")){
      assertEquals(name,"",preview(pair().put(name,true)))
    }
    for(bad in listOf(pair().put("role","system"),pair().put("completed",false),pair().put("reported",false),
        pair().put("procedure",JSONArray().put("phone")),pair().put("activity",JSONArray().put("malformed")),
        pair().put("calls",JSONArray().put("read_observations")),pair().put("calls","not an array"),
        pair().put("contextText",true).apply{remove("calls")},pair().put("device",true).apply{remove("calls")},
        pair().put("prompt",JSONObject()),pair().put("text",JSONObject()),pair(answer=""),pair(question=""))){
      assertEquals(bad.toString(),"",preview(bad))
    }
  }

  @Test fun privateSuffixIsCheckedBeforeClippingAndNeitherSideCanEscapeTheFilter(){
    for(value in listOf("用户密码","验证码 123456","令牌","sk-abcdefghijklmno","密钥在附件中","账户名称",
        "1234 5678 9012 3456","person@example.org","https://acme.dev/file","Bearer abc","不要记住这次",
        "private notes","我的联系人","仅限本次","本段私密","一般内容".repeat(650)+"手机号")){
      assertEquals(value,"",preview(pair(question=value)))
      assertEquals(value,"",preview(pair(answer=value)))
    }
  }

  @Test fun onlyCompletedPublicSearchProseCanCrossWithoutCitationsOrToolData(){
    val url="https://docs.acme.dev/changelog"
    val event=JSONObject().put("kind","search").put("state","done").put("target","网页")
      .put("queries",JSONArray().put("unrelated query"))
    val row=pair("刚才查到什么","新增标签分组。<"+url+">").put("completed",true)
      .put("calls",JSONArray().put("read_observations")).put("activity",JSONArray().put(event))
      .put("procedure",JSONArray(listOf("search","search.refine",":table")))
      .put("citations",JSONArray().put(JSONObject().put("url",url)))
    assertEquals("你  刚才查到什么\nKivio  新增标签分组。",preview(row))
    event.put("state","partial")
    assertEquals("",preview(row))
    event.put("answerSupported",true)
    assertTrue("新增标签分组" in preview(row))
    event.put("target","contacts")
    assertEquals("",preview(row))
    event.put("target","Web")
    row.getJSONArray("activity").put(JSONObject().put("kind","open"))
    assertEquals("",preview(row))
  }

  @Test fun latestCorrectionAndVisibleCardArePlainTextOnly(){
    val earlier="原先按周五"
    val latest="改成周六"
    val card="安排\n~~~kivio\n"+"""{"type":"checklist","title":"准备","items":[{"label":"水杯"},{"label":"地图"}]}"""+"\n~~~"
    val turn=pair(guidedPrompt(earlier,latest),card).put("originalPrompt",earlier)
      .put("guidance",JSONArray().put(latest)).put("marked",JSONArray().put(0))
    val result=preview(turn)
    assertTrue(result,"改成周六" in result && "☑ 水杯" in result && "☐ 地图" in result)
    assertFalse("周五" in result || "checklist" in result || "~~~" in result)
    turn.put("prompt","不一致的修改")
    assertEquals("",preview(turn))
  }

  @Test fun longHistoryRetainsNewestConclusionInWholePairsWithoutBreakingUnicode(){
    val lots=JSONArray()
    for(i in 1..18)lots.put(pair("第"+i+"轮","内容"))
    val text=ChatExcerpt.render(lots,false)
    assertTrue(text.startsWith("[… 已省略 …]"))
    assertTrue("第13轮" in text && "第18轮" in text && "第12轮" !in text)
    val long=JSONArray()
    repeat(8){long.put(pair("新提问"+"🎒".repeat(500),"🏕".repeat(3000)+"最后的结论"))}
    val excerpt=ChatExcerpt.render(long,false)
    assertTrue(excerpt.length<=6000 && excerpt.endsWith("最后的结论") && "…" in excerpt)
    assertEquals(excerpt,excerpt.toByteArray().decodeToString())
    assertEquals(excerpt.split("你  ").size,excerpt.split("Kivio  ").size)
  }
}
