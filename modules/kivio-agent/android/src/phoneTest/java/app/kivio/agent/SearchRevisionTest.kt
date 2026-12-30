package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SearchRevisionTest {
  private val a=PublicLookup.Query("网页","Alpha",objective="Alpha 最新版")
  private val b=PublicLookup.Query("网页","Beta Android",objective="Beta Android 最新版")
  private val win=b.copy(text="Beta Windows",objective="Beta Windows 最新版")
  private fun page(q:PublicLookup.Query)=PublicPage("网页",q.text,
    listOf(PublicHit(q.text,"https://docs.acme.dev/release",body=q.text+" 1.0")),selectedByModel=true)

  @Test fun aGuideKeepsOnlyTheUnchangedPublicObjectiveAndRejectsLateResults(){
    val revision=SearchRevision()
    revision.begin(listOf(a,b))
    revision.accept(a,page(a))
    val run=FollowUpRun()
    run.arm("chat","turn","guide",revision.freeze())
    revision.accept(b,page(b))
    assertNull(run.retained("other","turn","guide"))
    assertNull(run.retained("chat","old","guide"))
    assertNull(run.retained("chat","turn","newer"))
    assertSame(revision,run.retained("chat","turn","guide"))
    assertEquals(setOf(a),revision.matching(listOf(a,win)).keys)
    assertTrue(revision.matching(listOf(a,b)).isEmpty())
    assertTrue(revision.matching(listOf(a.copy(requireBody=true),b)).isEmpty())
    assertTrue(revision.matching(listOf(a.copy(requiredSite="acme.dev"),win)).isEmpty())
    run.clear()
    assertNull(run.retained("chat","turn","guide"))
  }

  @Test fun incompleteAndPrivateComparisonsNeverTransfer(){
    for(p in listOf(page(a).copy(installedVersion="1.0"),page(a).copy(selectedByModel=false),
        page(a).copy(requestBlocked=true),page(b),page(a).copy(hits=listOf(PublicHit("Alpha","https://acme.dev","1.0"))))){
      val r=SearchRevision()
      r.begin(listOf(a,b))
      r.accept(a,p)
      assertNull(r.freeze())
    }
  }

  @Test fun anOwnerAnswerCanSkipSelectionButDeviceActionsStillNeedPlanning(){
    fun request(goal:String)=JSONObject().put("prompt",goal).put("provider",JSONObject().put("id","owner"))
    for(q in listOf("用一句话解释彩虹","怎么打开时钟")){
      assertTrue(DialogueTurn.ownsInput(request(q),null))
      assertFalse(DialogueTurn.pureText(request(q),null))
    }
    for(q in listOf("帮我打开时钟","解释今天的天气","帮我搜一下刚发布的版本")){
      assertTrue(DialogueTurn.ownsInput(request(q),null))
      assertFalse(DialogueTurn.pureText(request(q),null))
    }
    val history=JSONArray().put(JSONObject().put("prompt","比较甲和乙").put("text","甲快，乙稳。")
      .put("calls",JSONArray()))
    val prior=RecentDialogue.capture(history,"owner",reply="第二个呢")
    assertNotNull(prior)
    val ask=request("第二个呢")
    assertFalse(DialogueTurn.ownsInput(ask,prior))
    ask.put("snapshot","sdk")
    assertTrue(DialogueTurn.ownsInput(ask,prior))
    assertFalse(DialogueTurn.ownsInput(ask,null))
    ask.getJSONObject("provider").put("id","other")
    assertFalse(DialogueTurn.ownsInput(ask,prior))
    assertNull(prior?.read("other"))
  }

  @Test fun briefFollowUpsPreferTheExistingTranscriptAndKeepTypedToolHandoff(){
    val rows=JSONArray().put(JSONObject().put("prompt","两趟车哪个更快").put("text","A 用时 24 分钟，B 用时 35 分钟。")
      .put("calls",JSONArray()))
    for(reply in listOf("差几分钟","How much longer?","换一种说法","更正为37，现在呢？",
      "Correction. The earlier route now takes thirty minutes. Which route is faster?")){
      val prior=RecentDialogue.capture(rows,"owner",reply=reply)
      val input=JSONObject().put("provider",JSONObject().put("id","owner")).put("prompt",reply)
        .put("snapshot","sdk").put("context",JSONObject().put("status",""))
      assertTrue(DialogueTurn.ownsInput(input,prior))
      assertFalse(DialogueTurn.ownsInput(JSONObject(input.toString()).apply{remove("snapshot")},prior))
      assertFalse(DialogueTurn.pureText(input,prior))
      assertFalse(DialogueTurn.pureText(input.put("prompt","再查一下最新时刻表"),prior))
    }
  }
  @Test fun simpleTextUsesOneHistoryAwareRequestEvenWhenToolsAreUnavailable(){
    val history=JSONArray().put(JSONObject().put("prompt","比较旅行方案甲和乙").put("text","甲乘火车，乙乘渡轮。").put("calls",JSONArray()))
    val input=JSONObject().put("provider",JSONObject().put("id","owner")).put("prompt","第二个呢？")
      .put("context",JSONObject().put("status",""))
    val prior=RecentDialogue.project(input,history,false)
    val pause=ToolPause().apply{reject("owner")}
    val dialogue=DialogueTurn(input,"",pause)
    var count=0
    assertTrue(dialogue.textReply(prior){raw->
      count++
      val request=JSONObject(raw)
      assertTrue(request.getBoolean("chat_only") && request.getBoolean("text_only"))
      assertFalse(request.has("dialogue"))
      assertEquals("甲乘火车，乙乘渡轮。",request.getJSONArray("imported").getJSONObject(0).getString("text"))
      JSONObject().put("text","乙乘渡轮。").put("calls",JSONArray()).put("snapshot","ok").toString()
    })
    assertEquals(1,count)
    assertEquals("乙乘渡轮。",dialogue.reply?.getString("text"))
    assertNull(DialogueTurn.plainRequest(JSONObject(input.toString()).put("provider",JSONObject().put("id","other")),prior))
    for(value in listOf("帮我打开时钟","怎么打开时钟，然后帮我设置闹钟","解释下现在屏幕上的内容","查询最新发布日期")){
      assertNull(DialogueTurn.plainRequest(JSONObject(input.toString()).put("prompt",value),prior))
    }
    val restored=JSONObject(input.toString()).put("prompt","用一句话解释彩虹")
    // A fresh question does not authorize forwarding an unbound transcript.
    assertNull(DialogueTurn.plainRequest(restored,null))
    assertNull(DialogueTurn.plainRequest(restored,prior))
    val direct=JSONObject(restored.toString()).apply{remove("imported")}
    assertNull(DialogueTurn.plainRequest(direct,null))
    assertThrows(PlanFailure::class.java){DialogueTurn(input).textReply(prior){
      JSONObject().put("text","草稿").put("snapshot","no").put("calls",JSONArray().put("phone")).toString()
    }}
  }
}
