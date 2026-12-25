package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RecallDispatchTest {
  private val question="What is my QA Atlas project emblem? Use saved memory only. If missing say unknown."
  private val atlas=MemoryShelf.Entry("note-atlas","QA Atlas project emblem","my QA Atlas project emblem is an amber kite.")
  private val chat=GoalPlan.decode("""{"tool":"chat"}""")
  private val read=GoalPlan.decode("""{"tool":"chat","value":"read_memory"}""")

  @Test fun onlyTheOnlineOwnerPlansAStrongProjectMatch(){
    val selector=JSONObject().put("id","selector")
    val owner=JSONObject().put("id","chat")
    val offline=JSONObject().put("id",OFFLINE)
    val route=PlanProfiles(selector,owner,null,MemoryTurn.needsLookup(question,listOf(atlas)))
    assertTrue(route.ownerFirst)
    assertSame(owner,route.provider(route.first))
    assertSame(owner,route.provider(route.retry))
    assertThrows(PlanFailure::class.java){route.provider("selector")}
    assertEquals("selector",PlanProfiles(selector,owner,null,false).first)
    assertEquals(OFFLINE,PlanProfiles(offline,owner,null,true).first)
    assertFalse(PlanProfiles(selector,offline,null,true).ownerFirst)
  }

  @Test fun reopenedBookSuppliesTheFactBeforeADirectReplyCanClaimItIsMissing(){
    val prompt="Please remember for future chats that my QA Atlas project emblem is an amber kite."
    val note=JSONArray().put(JSONArray(listOf(atlas.title,atlas.body,0,"Projects")))
    val edits=MemoryShelf.extractAll(note,prompt,emptyList())
    val now=System.currentTimeMillis()
    var saved:String?=null
    val receipt=MemoryReceipt.commit(true,true,Recall.Book(null,now),"turn",emptyList(),edits){saved=it.encoded()}
    assertEquals(MemoryReceipt.SAVED,receipt)
    val reopened=Recall.Book(checkNotNull(saved),now)
    val rows=MemoryShelf.directory(question,reopened.archive.entries())
    assertTrue(MemoryTurn.needsLookup(question,rows))
    for(plan in listOf(chat,read)){
      assertEquals(listOf(atlas.body),MemoryTurn.answerExcerpts(question,plan,rows,emptySet()){true})
    }
  }

  @Test fun onlyAFocusedReadUsesAUniqueSuffixOrTopic(){
    val phone=MemoryShelf.Entry("note-phone","手机系统","我的手机系统是 Android 16",topic="设备")
    for(prompt in listOf("我之前用的系统是什么？","我的设备是什么？")){
      val rows=MemoryShelf.directory(prompt,listOf(phone))
      assertTrue(MemoryTurn.needsLookup(prompt,rows))
      assertTrue(MemoryTurn.answerExcerpts(prompt,chat,rows,emptySet()){true}.isEmpty())
      assertEquals(listOf(phone.body),MemoryTurn.answerExcerpts(prompt,read,rows,emptySet()){true})
    }
    val prompt="What is an amber kite?"
    val incidental=MemoryShelf.directory(prompt,listOf(atlas))
    assertTrue(incidental.isNotEmpty())
    assertFalse(MemoryTurn.needsLookup(prompt,incidental))
    assertTrue(MemoryTurn.answerExcerpts(prompt,read,incidental,emptySet()){true}.isEmpty())
  }

  @Test fun exclusionsNeverRenumberTheDirectorySeenByThePlanner(){
    val second=MemoryShelf.Entry("note-two","QA Beta","QA Beta uses a red leaf")
    val third=MemoryShelf.Entry("note-three","QA Gamma","QA Gamma uses a green star")
    val rows=listOf(atlas,second,third)
    val plan=GoalPlan.decode("""{"steps":[{"tool":"chat","recall":[2]}]}""")
    val prompt="What are the QA Atlas project emblem, QA Beta and QA Gamma symbols?"
    assertEquals(listOf(second.body),MemoryTurn.answerExcerpts(prompt,plan,rows,setOf(atlas.id)){true})
    assertTrue(MemoryTurn.answerExcerpts(prompt,plan,rows,setOf(second.id)){true}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(question,read,rows,setOf(atlas.id)){true}.isEmpty())
  }

  @Test fun staleScopeOptOutWriteOnlyAndNonChatCannotReadEvenAnExactHeading(){
    val rows=listOf(atlas)
    val indexed=read.copy(recall=JSONArray().put(1))
    for(plan in listOf(chat,read,indexed)){
      assertTrue(MemoryTurn.answerExcerpts(question,plan,rows,emptySet()){false}.isEmpty())
    }
    for(step in listOf(GoalStep("chat",value="ignore_memory"),GoalStep("chat",value="update_memory"),
                        GoalStep("status",value="time"))){
      val plan=indexed.copy(steps=listOf(step))
      assertTrue(MemoryTurn.answerExcerpts(question,plan,rows,emptySet()){true}.isEmpty())
    }
  }
}
