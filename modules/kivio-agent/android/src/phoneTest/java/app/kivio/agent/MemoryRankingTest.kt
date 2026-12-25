package app.kivio.agent

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class MemoryRankingTest {
  private fun entry(title:String,at:Long=1,topic:String="",body:String="Private details for $title")=
    MemoryShelf.Entry("note-$title",title,body,at,topic=topic)
  private fun matches(prompt:String,rows:List<MemoryShelf.Entry>,focused:Boolean=false)=
    MemoryShelf.matching(prompt,MemoryShelf.directory(prompt,rows),focused)

  @Test fun namedChineseHeadingSurvivesEightNewerHeadingsWithTheSameWords(){
    val original=entry("蓝鹭行程")
    val similar=(1..12).map{entry("蓝鹭行程草稿$it",10L+it)}
    val query="我记的蓝鹭行程是什么？"
    val rows=MemoryShelf.directory(query,similar+original)
    assertEquals(8,rows.size)
    assertEquals(original.title,rows.first().title)
    assertEquals(listOf(original),MemoryShelf.matching(query,rows,true))
    assertFalse(MemoryShelf.headings(rows).toString().contains("Private details"))
  }

  @Test fun namedEnglishPhraseBeatsReorderedAndExtendedHeadingsInAFullArchive(){
    val original=entry("Atlas badge")
    val similar=(1..63).map{entry(if(it%2==0)"Badge Atlas $it" else "Atlas badge draft $it",10L+it)}
    val query="What is my Atlas badge?"
    val rows=MemoryShelf.directory(query,similar+original)
    assertEquals(8,rows.size)
    assertEquals(original.title,rows.first().title)
    assertEquals(listOf(original),MemoryShelf.matching(query,rows,false))
  }

  @Test fun shorterHeadingMayMatchIndependentlyButCannotBorrowALongerHeadingsOnlyOccurrence(){
    for((long,short) in listOf("蓝鹭行程" to "蓝鹭","手机系统" to "系统","QA Atlas project" to "Atlas")){
      val specific=entry(long)
      val general=entry(short,20)
      val rows=listOf(general,specific)
      assertEquals(listOf(specific),matches("请查一下$long。",rows))
      assertEquals(rows.toSet(),matches("分别查 $short 和 $long。",rows,true).toSet())
      assertEquals(rows.toSet(),matches("分别查 $long 和 $short。",rows,true).toSet())
    }
  }

  @Test fun verifyBothEdgesOfTheActualPhraseEvenWhenItsWordsAppearElsewhere(){
    val item=entry("Atlas Pro")
    for(query in listOf("Atlas Project or another Pro?","Atlas alongside SuperAtlas Pro",
        "Atlas Pro_2 and Pro","Atlas Pro-v2, Pro","Atlas Pro9 and Pro")){
      assertTrue(query,matches(query,listOf(item)).isEmpty())
      assertTrue(query,matches(query,listOf(item),true).isEmpty())
    }
    assertEquals(listOf(item),matches("查ＡＴＬＡＳ   pro的记录",listOf(item)))
    assertEquals(listOf(item),matches("Atlas Profile and Atlas Pro.",listOf(item)))
    assertTrue(MemoryShelf.directory("Art",listOf(entry("Cartography"))).isEmpty())
  }

  @Test fun aWordFromTheBodyCannotGiveAnUnrelatedTitleExtraWeight(){
    val title=entry("Art guide")
    val incidental=entry("Cartography",99,body="Art appears only in the body")
    assertEquals(title,MemoryShelf.directory("Art",listOf(incidental,title)).first())
  }

  @Test fun truncationCannotSplitAnIdentifierIntoAMatchingWord(){
    val rows=listOf(entry("Atlas"),entry("QA Atlas"))
    val query=".".repeat(1495)+"Atlas"
    assertEquals(listOf(rows.first()),matches(query+"。",rows,true))
    assertTrue(MemoryShelf.directory(query+"Project",rows).isEmpty())
    assertTrue(MemoryShelf.matching(query+"-draft",rows,true).isEmpty())
  }

  @Test fun namedTopicKeepsSeveralIndependentNotesButOnlyOnAFocusedRead(){
    val notes=(1..4).map{entry("设备记录$it",it.toLong(),"移动设备")}
    val unrelated=(1..12).map{entry("移动设备草稿$it",50L+it)}
    val query="我的移动设备有哪些？"
    val rows=MemoryShelf.directory(query,unrelated+notes)
    assertEquals(8,rows.size)
    assertTrue(MemoryShelf.matching(query,rows,false).isEmpty())
    assertEquals(notes.reversed().take(3),MemoryShelf.matching(query,rows,true))
  }

  @Test fun truncatingTheDirectoryCannotMakeAnAmbiguousSuffixLookUnique(){
    val query="我用什么系统？"
    val other=(1..7).map{entry("系统参考$it",20L+it)}
    val rows=MemoryShelf.directory(query,other+entry("手机系统",10)+entry("桌面系统"))
    assertEquals(8,rows.size)
    assertTrue(MemoryShelf.matching(query,rows,true).isEmpty())
    assertFalse(MemoryTurn.needsLookup(query,rows))
  }

  @Test fun excludingAReplacedNoteCannotMakeAnotherOneLookExplicitOrUnique(){
    val read=GoalPlan(listOf(GoalStep("chat",value="read_memory")))
    val phone=entry("手机系统")
    fun excludingPhone(query:String,other:MemoryShelf.Entry):List<String>{
      val rows=MemoryShelf.directory(query,listOf(phone,other))
      assertEquals(2,rows.size)
      return MemoryTurn.answerExcerpts(query,read,rows,setOf(phone.id)){true}
    }
    assertTrue(excludingPhone("我的手机系统是什么？",entry("系统")).isEmpty())
    assertTrue(excludingPhone("我的系统是什么？",entry("桌面系统")).isEmpty())
    assertEquals(listOf(entry("系统").body),excludingPhone("查手机系统和系统",entry("系统")))
  }

  @Test fun exclusionsAndConsentStillApplyToTheOriginalNumberedDirectory(){
    val query="查我的桌面系统和手机系统"
    val entries=listOf(entry("桌面系统"),entry("手机系统",10))
    val rows=MemoryShelf.directory(query,entries)
    val read=GoalPlan(listOf(GoalStep("chat",value="read_memory")),recall=JSONArray().put(2))
    val ignored=read.copy(steps=listOf(GoalStep("chat",value="ignore_memory")))
    assertEquals(listOf(rows[1].body),MemoryTurn.answerExcerpts(query,read,rows,setOf(rows[0].id)){true})
    assertTrue(MemoryTurn.answerExcerpts(query,read,rows,setOf(rows[1].id)){true}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(query,ignored,rows,emptySet()){true}.isEmpty())
    assertTrue(MemoryTurn.answerExcerpts(query,read,rows,emptySet()){false}.isEmpty())
  }
}
