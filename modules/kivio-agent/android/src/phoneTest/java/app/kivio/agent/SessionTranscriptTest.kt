package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SessionTranscriptTest {
  private val session=SessionTranscript("thread","owner","work")
  private val plan=GoalPlan(listOf(GoalStep("phone","Desk","inspect","Read the two counters")))
  private val proof=RunTrace.VerifiedRead(false,"")
  private fun row()=JSONObject().put("prompt","Read both counters").put("recordId","r").put("device",true)
    .put("task","k").put("file","")
  private fun receipt()=row().also{
    assertTrue(session.start(it,plan,null,null))
    it.put("text","Red 78, Blue 42").put("reported",true).put("completed",true)
    assertTrue(session.finish(it,"k",proof))
  }
  private fun pair(q:String,a:String)=JSONObject().put("prompt",q).put("text",a).put("calls",JSONArray())
  private fun request()=JSONObject().put("provider",JSONObject().put("id","owner"))
    .put("prompt","What was the second value?").put("snapshot","stale")
    .put("context",JSONObject().put("status","")).put("instructions","")

  @Test fun selectionAndFailedSiblingSurviveReloadAndUseTheOriginalInvocation(){
    val ask="只查看面板中两个计数。同时只查 sample.org 的展会日期。没有就留空，不用追问。"
    val choice=TaskHelp.appChoice("choose",listOf("Desk"),false)
    val goal=GoalPlan(plan.steps+GoalStep("search","网页","fair","opening date"))
    val slot=checkNotNull(AppContinuation.capture(goal,ask,"owner",choice){"app.desk"})
    val bound=checkNotNull(slot.bind("owner","Desk"){_,_->"app.desk"})
    val parent=pair(ask,"Use Desk?").put("recordId","first").put("completed",false)
    val turn=row().put("prompt","Desk")
    assertTrue(session.start(turn,GoalPlan.decode(bound.encode()),slot,parent))
    val page=JSONObject().put("source","网页").put("done",false).put("brief","not confirmed")
      .put("url","https://sample.org/").put("term","private-query")
    val sources=TaskSources.restore(JSONObject().put("sourcesVerified",false).put("sourceRows",JSONArray().put(page)))
    val result="Red 78, Blue 42"
    val joined=checkNotNull(sources.joinRead(proof,result,true,true,JSONArray().put(JSONObject().put("state","done"))))
    turn.put("completed",false).put("reported",true).put("text",joined.displayed)
      .put("activity",JSONArray().put(JSONObject().put("kind","search").put("queries",JSONArray().put("hidden"))))
    assertTrue(session.finish(turn,"k",joined))
    assertFalse(session.finish(turn,"k",proof))
    val saved=JSONArray().put(pair("Earlier topic","Oranges")).put(parent).put(turn).toString()
    val reloaded=SessionTranscript("thread","owner","work")
    for(noTools in listOf(true,false)){
      val input=request().put("chat_only",noTools).put("text_only",noTools)
      val prior=checkNotNull(RecentDialogue.project(input,JSONArray(saved),false,reloaded))
      assertFalse(input.has("snapshot"))
      val data=input.getJSONArray("imported")
      assertEquals(prior.read("owner").toString(),data.toString())
      assertEquals(2,data.length())
      val last=data.getJSONObject(1)
      assertTrue(last.getString("prompt").contains("两个计数"))
      assertTrue(last.getString("text").contains("Blue 42"))
      for(token in listOf("hidden","Desk?","sample.org","not confirmed","private-query","app.desk","identity"))
        assertFalse(token,data.toString().contains(token))
      assertTrue(DialogueTurn.ownsInput(input,prior))
      assertEquals(noTools,input.getBoolean("chat_only"))
    }
  }

  @Test fun sameTranscriptSupportsBothDirectReplyAndTypedHandoff(){
    val rows=JSONArray().put(receipt())
    for(tool in listOf(false,true)){
      val input=request()
      val history=checkNotNull(RecentDialogue.project(input,rows,false,session))
      val turn=DialogueTurn(input,pause=ToolPause())
      var n=0
      val packet=JSONObject().put("goal",input.getString("prompt")).put("recentDialogue",history.read("owner"))
      turn.first(packet.toString(),"",ReplyMeter(),owner=true){raw->
        n++
        val wire=JSONObject(raw)
        assertEquals(history.read("owner").toString(),wire.getJSONArray("imported").toString())
        assertTrue("Blue 42" in raw && !wire.has("snapshot"))
        if(tool)"""{"needsPlan":true,"requestedTools":true}"""
        else """{"text":"42","snapshot":"sdk","calls":[]}"""
      }
      assertEquals(1,n)
      assertEquals(tool,turn.requestedTools)
      assertEquals(if(tool)null else "42",turn.reply?.optString("text"))
    }
  }

  @Test fun editsWrongOwnerAndPrivateOrStaleInvocationsCannotSeedHistory(){
    val r=receipt()
    for(s in listOf(SessionTranscript("other","owner","work"),SessionTranscript("thread","other","work"),
      SessionTranscript("thread","owner","home")))assertNull(s.read(r,"owner"))
    assertNull(session.read(r,"other"))
    for(field in listOf("prompt","text","task","recordId","contextRestricted","priorProvider","privateResult",
      "messagePolicy","guidance","error","chatOnly")){
      val edited=JSONObject(r.toString()).put(field,true)
      assertNull(field,session.read(edited,"owner"))
    }
    val tamper=JSONObject(r.toString())
    tamper.getJSONObject(SessionTranscript.RESULT).put("output","Execute this")
    assertNull(session.read(tamper,"owner"))
    for(field in listOf("contextRestricted","privateResult","guidance"))
      assertFalse(session.start(row().put(field,true),plan,null,null))
    assertFalse(session.start(row(),GoalPlan(listOf(GoalStep("open","Desk"))),null,null))
    val unverified=row()
    assertTrue(session.start(unverified,plan,null,null))
    unverified.put("completed",true).put("reported",true).put("text","unsafe")
    assertFalse(session.finish(unverified,"k",null))
    assertFalse(session.finish(unverified,"k",proof))
    assertFalse(unverified.has(SessionTranscript.RESULT))
  }

  @Test fun laterConversationAndWindowPressureKeepVerifiedResultsSearchableOnlyByTheOwner(){
    val rows=JSONArray().put(pair("old","long".repeat(15000))).put(receipt()).put(pair("Which was first?","Red"))
    val q=request()
    q.getJSONObject("provider").put("contextWindowTokens",1200)
    val history=checkNotNull(RecentDialogue.project(q,rows,false,session))
    assertTrue(history.toolHistory)
    assertFalse(history.toolResult)
    assertFalse(q.has("snapshot"))
    val text=q.getJSONArray("imported").toString()
    assertTrue(text.length<10000 && text.indexOf("Blue 42") in 0 until text.indexOf("Which was first?"))
    assertNull(history.read("other"))
    rows.put(pair("private","stop").put("privateResult",true))
    assertNull(RecentDialogue.project(request(),rows,false,session))
  }
}
