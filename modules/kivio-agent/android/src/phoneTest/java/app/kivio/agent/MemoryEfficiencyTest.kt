package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MemoryEfficiencyTest {
  private val read=GoalPlan(listOf(GoalStep("chat",value="read_memory")))

  @Test fun repeatedBodyOnlyWordDoesNotFillTheOwnersDirectoryOrPromoteAnOption(){
    val book=Recall.Book(null,100)
    val goal="我的通勤路线是什么？"
    val saved="通勤路线走河谷"
    assertTrue(book.archive.apply(MemoryShelf.Edit("通勤路线",saved,null),1))
    for(i in 1..63)assertTrue(book.archive.apply(
      MemoryShelf.Edit("画册作业$i","我的画册作业$i 在南门",null),1L+i))
    val restored=Recall.Book(book.encoded(),110)
    val rows=restored.archive.entries()
    val menu=MemoryShelf.directory(goal,rows)
    println("Memory index rows=${menu.size} bytes=${MemoryShelf.bytes(MemoryShelf.headings(menu).toString())}")
    assertEquals(1,menu.size)
    assertEquals(listOf(saved),MemoryTurn.answerExcerpts(goal,read,menu,emptySet()){true})
    val help=TaskHelp("去哪里？",choices=listOf(FriendChoice("北门",""),FriendChoice("南门","")))
    assertEquals(help,MemoryShelf.prioritizeChoices(help,goal,MemoryShelf.related(goal,"",rows)))
    restored.forget(menu.single().id)
    assertTrue(MemoryShelf.directory(goal,restored.archive.entries()).isEmpty())
  }

  @Test fun keepUniqueBodyHitsMultipleTermsAndManualOrConversationRows(){
    val rows=(1..4).map{MemoryShelf.Entry("note-$it","文稿$it","my project $it")}
    val extra=rows.first().copy(id="note-extra",body="my uniqueitem")
    val manual=MemoryShelf.Entry("manual-1","背景","my preference",manual=true)
    val turn=MemoryShelf.Entry("11","前文","my previous answer")
    assertEquals(setOf(extra,manual,turn),
      MemoryShelf.directory("my uniqueitem",rows+extra+manual+turn).toSet())
    assertEquals(rows.toSet(),MemoryShelf.directory("my project",rows).toSet())
    assertEquals(listOf(extra),MemoryShelf.directory("uniqueitem",rows+extra))
    assertEquals(listOf(manual),MemoryShelf.directory("my",rows+manual))
  }

  @Test fun completeSeparatedHeadingStaysDiscoverableBeforeTheCutAndRequiresAnExplicitChoice(){
    val target=MemoryShelf.Entry("note-old","电脑系统","电脑系统为 Linux")
    val others=(10..29).map{MemoryShelf.Entry("note-$it","${it}系统","电脑的系统是什么",it.toLong())}+
      MemoryShelf.Entry("note-other","手机系统","手机系统为 Android",100)
    val query="电脑的系统是什么"
    val rows=MemoryShelf.directory(query,others+target)
    assertEquals(target,rows.first())
    assertTrue(MemoryTurn.needsLookup(query,rows))
    assertTrue(MemoryTurn.answerExcerpts(query,read,rows,emptySet()){true}.isEmpty())
    val chosen=read.copy(recall=JSONArray().put(1))
    assertEquals(listOf(target.body),MemoryTurn.answerExcerpts(query,chosen,rows,emptySet()){true})
    assertTrue(MemoryTurn.answerExcerpts(query,chosen,rows,emptySet()){false}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(query,chosen,rows,setOf(target.id)){true}.isEmpty())
  }

  @Test fun aLongerSplitHeadingBlocksAutomaticFallbackToADifferentShortSuffix(){
    val target=MemoryShelf.Entry("note-work","办公电脑系统","办公电脑系统为 Linux")
    val other=MemoryShelf.Entry("note-private","手机系统","手机系统为 Android")
    val query="办公电脑的系统是什么？"
    val rows=MemoryShelf.directory(query,listOf(other,target))
    assertEquals(target,rows.first())
    assertTrue(MemoryTurn.needsLookup(query,rows))
    assertTrue(MemoryTurn.answerExcerpts(query,read,rows,emptySet()){true}.isEmpty())
    assertEquals(listOf(target.body),MemoryTurn.answerExcerpts(
      query,read.copy(recall=JSONArray().put(1)),rows,emptySet()){true})
  }

  @Test fun crossTurnGuideRestoresTheOutputCheckWithoutTurningItIntoAnAction(){
    val method=SkillTrail.merge(listOf("time","search"),listOf("search","search.refine",":release"))
    assertEquals(listOf("time","search","search.refine",":release"),method)
    val once=MobileSkills.learn(MobileSkills.empty(),method)!!
    val twice=MobileSkills.learn(once,method)!!
    val recipe=twice.getJSONArray("custom").getJSONObject(0)
    val id=recipe.getString("id")
    val check=SkillRecipes.instructions(":release")
    val catalog=MobileSkills.Index(MobileSkills.menu(twice,""),"")
    val token=(0 until catalog.rows.length()).map{catalog.rows.getJSONArray(it).getString(0)}
      .single{catalog.resolve(it)==id}
    assertFalse(check in catalog.describe(JSONObject(),true).toString())
    assertTrue(check in catalog.guide(token)!!.getString("instructions"))
    val menu=MobileSkills.menu(twice,id,false)
    assertEquals(3,menu.getJSONObject(0).getJSONArray("method").length())
    assertEquals(3,menu.getJSONObject(0).getJSONArray("stepsToVerify").length())
    assertNull(MobileSkills.requestedSteps(menu,id))
    val explicit=MobileSkills.Index(menu,id).describe(JSONObject(),false)
    assertTrue(check in explicit.getJSONArray("skillGuides").getJSONObject(0).getString("instructions"))
    recipe.put("instructions","private edits")
    val edited=MobileSkills.Index(MobileSkills.menu(twice,id),id).describe(JSONObject(),false)
    assertFalse(edited.has("skillGuides") || "private edits" in edited.toString())
  }
}
