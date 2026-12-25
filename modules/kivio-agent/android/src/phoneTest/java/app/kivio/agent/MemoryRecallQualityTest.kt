package app.kivio.agent

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class MemoryRecallQualityTest {
  private val desktop=MemoryShelf.Entry("note-pc","电脑系统","电脑系统是 Linux")
  private val phone=MemoryShelf.Entry("note-phone","手机系统","手机系统是 Android")
  private val read=GoalPlan(listOf(GoalStep("chat",value="read_memory")))

  @Test fun splitHeadingRoutesToTheOwnerButDoesNotResolveAnAmbiguousSuffixItself(){
    val prompt="我电脑的系统是什么？"
    val rows=MemoryShelf.directory(prompt,listOf(phone,desktop))
    assertEquals(2,rows.size)
    assertTrue(MemoryTurn.needsLookup(prompt,rows))
    assertFalse(MemoryShelf.headings(rows).toString().contains("Linux"))
    assertTrue(MemoryTurn.answerExcerpts(prompt,read,rows,emptySet()){true}.isEmpty())
    val resolved=read.copy(recall=JSONArray().put(rows.indexOf(desktop)+1))
    assertEquals(listOf(desktop.body),MemoryTurn.answerExcerpts(prompt,resolved,rows,emptySet()){true})
    assertTrue(MemoryTurn.answerExcerpts(prompt,resolved,rows,emptySet()){false}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(prompt,resolved,rows,setOf(desktop.id)){true}.isEmpty())
    val ignored=resolved.copy(steps=listOf(GoalStep("chat",value="ignore_memory")))
    assertTrue(MemoryTurn.answerExcerpts(prompt,ignored,rows,emptySet()){true}.isEmpty())
    val device=resolved.copy(steps=listOf(GoalStep("phone","clock","inspect")))
    assertTrue(MemoryTurn.answerExcerpts(prompt,device,rows,emptySet()){true}.isEmpty())
  }

  @Test fun noPlanningDetourForBodyOnlySingleFragmentsReorderedOrBrokenIdentifiers(){
    val rows=listOf(desktop,phone,MemoryShelf.Entry("misc","演示文档","我电脑的系统是什么"))
    for(prompt in listOf("我电脑呢","我的系统是什么？","系统和电脑","电脑，系统","电脑。系统")){
      assertFalse(prompt,MemoryTurn.needsLookup(prompt,MemoryShelf.directory(prompt,rows)))
    }
    assertFalse(MemoryTurn.needsLookup("我电脑的系统是什么",rows.takeLast(1)))
    val names=listOf("Atlas 支出","Nova 支出").map{MemoryShelf.Entry(it,it,"账目")}
    for(prompt in listOf("ＡＴＬＡＳ支出","Atlas 的支出","Atlas   本周支出")){
      assertTrue(prompt,MemoryTurn.needsLookup(prompt,MemoryShelf.directory(prompt,names)))
    }
    for(prompt in listOf("SuperAtlas支出","Atlas-v2 支出","Atlas9 支出","Atlas。支出")){
      assertFalse(prompt,MemoryTurn.needsLookup(prompt,MemoryShelf.directory(prompt,names)))
    }
  }

  private fun options(vararg names:String)=TaskHelp("你想选哪一项？",choices=names.map{FriendChoice(it,"")},answerOnly=true)
  @Test fun longChineseOptionsAndFullPhrasesCanMoveButCannotAuthorizeOrAddActions(){
    val help=options("湖畔","湖畔公园","东山绿道")
    val prompt="周末骑行去哪里"
    val sources=MemoryShelf.related(prompt,"周末骑行我常去湖畔公园看花",emptyList())
    val ranked=MemoryShelf.prioritizeChoices(help,prompt,sources)
    assertEquals("湖畔公园",ranked.supplement(0,null))
    assertEquals(help.choices.toSet(),ranked.choices.toSet())
    assertTrue(ranked.answerOnly)
    assertEquals(help,MemoryShelf.prioritizeChoices(help,prompt,sources+"周末骑行去东山绿道"))
    assertEquals(help,MemoryShelf.prioritizeChoices(help,prompt,listOf("东山绿道和湖畔公园")))
    assertEquals(help,MemoryShelf.prioritizeChoices(help,"这次骑行改去东山绿道",sources))
    val words=options("Park","Blue Park")
    assertEquals("Blue Park",MemoryShelf.prioritizeChoices(words,"where next?",listOf("Prefer BLUE  PARK.")).choices.first().name)
    assertEquals(words,MemoryShelf.prioritizeChoices(words,"where next?",listOf("Prefer Blue Parkway.")))
    assertEquals(words,MemoryShelf.prioritizeChoices(words,"where next?",listOf("SuperBlue Park.")))
  }
}
