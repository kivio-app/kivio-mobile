package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class PublicReadFramesTest {
  private val goal="在 X 上查看 Mira 最新的公开帖子"
  private val empty=ObservedPage("com.twitter.android",4,emptyList(),emptyList())
  private val body="Our doors will reopen at noon on Saturday."
  private fun page(vararg rows:List<String>)=empty.copy(rows=rows.toList(),text=rows.flatMap{it})
  private fun read(vararg lines:String)=ScreenReading(480,800,lines.mapIndexed{i,text->
    ScreenLine(text,20,20+i*50,430,65+i*50)
  })

  @Test fun neighboursStayInOrderWithoutInferringTheAuthorOrDecodingTheDate(){
    val frames=PublicReadFrames()
    val first=listOf("Mira Studio","@Mir…","Last Friday",body)
    val other=listOf("Different author","A second post about afternoon tours.")
    val p=page(first+"11 likes",other)
    val now=page(first+"12 likes",other)
    frames.record(1,goal,p,now)
    frames.record(1,goal,now,now)
    val later=empty.copy(window=8,text=listOf("New information about opening hours."))
    frames.record(1,goal,later,later)
    val saved=frames.snapshot(1,goal,later)
    assertEquals(listOf(first.joinToString("\n")+"\n\n"+other.joinToString("\n"),later.text.single()),saved)
    assertTrue(frames.snapshot(2,goal,later).isEmpty())
    assertTrue(frames.snapshot(1,goal+" 改成另外一项",later).isEmpty())
    assertTrue(frames.snapshot(1,goal,later.copy(app="other")).isEmpty())
    frames.clear()
    assertTrue(frames.snapshot(1,goal,later).isEmpty())
  }

  @Test fun changedCardsAreNotStitchedTogetherOrBorrowedAcrossAnAppOrWindow(){
    val frames=PublicReadFrames()
    val p=page(listOf("First author",body))
    for(next in listOf(p.copy(window=15),p.copy(app="other"),p.copy(selectedTabs=setOf("Latest")),
        page(listOf("Second author",body)),page(listOf("First author",body+" Extra.")))){
      frames.record(1,goal,p,next)
      assertTrue(frames.snapshot(1,goal,p).isEmpty())
    }
    val unchanged=listOf("Another account","Another post is still visible.")
    frames.record(1,goal,page(p.rows.first(),unchanged),page(listOf("Other",body),unchanged))
    assertEquals(listOf(unchanged.joinToString("\n")),frames.snapshot(1,goal,p))
  }

  @Test fun noEditorHistoryOrSensitiveSurfaceCanSupplyOrRetrievePages(){
    val p=empty.copy(text=listOf(body))
    val search=Control(1,"Search","EditText","search_src_text",false,"0 0 300 60","search",context="a private query")
    for(bad in listOf(p.copy(blocked=true),p.copy(hasDraft=true),p.copy(hasEditor=true),
        p.copy(headings=setOf("Messages")),p.copy(nodes=listOf(search)),
        p.copy(nodes=listOf(search.copy(kind="tap",key="recent_query"))),
        p.copy(text=listOf("最近搜索","A name I typed before.")),p.copy(text=p.text+"1234567890123456"),
        p.copy(searchFeedback=SearchFeedback.LOADING))){
      val frames=PublicReadFrames()
      frames.record(1,goal,bad,bad)
      assertTrue(bad.toString(),frames.snapshot(1,goal,p).isEmpty())
      frames.record(1,goal,p,p)
      assertTrue(frames.snapshot(1,goal,bad).isEmpty())
    }
  }

  @Test fun onlyAnIndependentlyCheckedCompleteFrameCanSupplyExtraLines(){
    val frames=PublicReadFrames()
    val reading=read("Mira Studio",body)
    frames.record(1,goal,empty,empty,reading,false)
    for(bad in listOf(reading.copy(complete=false),read(body,"验证码"),read("Search history",body),
        read(body,"1234567890123456")))frames.record(1,goal,empty,empty,bad,true)
    assertTrue(frames.snapshot(1,goal,empty).isEmpty())
    frames.record(1,goal,empty,empty,reading,true)
    assertEquals(listOf("Mira Studio\n"+body),frames.snapshot(1,goal,empty))
  }

  @Test fun publicResultsCanKeepOcrBelowTheSearchBarAndAnInactiveInbox(){
    val frames=PublicReadFrames()
    val field=Control(1,"Search","EditText","search_src_text",false,"0 0 480 62","search",
      context="Mira",imeSearch="Search")
    val inbox=Control(2,"私信","ImageButton","messages",false,"400 690 480 790","tap")
    val p=empty.copy(nodes=listOf(field,inbox),text=listOf("Search","Mira","私信"),
      headings=setOf("Search results for Mira"))
    val reading=read("A partial query", "Mira","Mira Studio",body,"私信")
    frames.record(1,goal,p,p,reading,true)
    assertEquals(listOf("Mira Studio\n"+body),frames.snapshot(1,goal,p))
    assertTrue(frames.snapshot(1,goal,p.copy(nodes=listOf(field,inbox.copy(selected=true)))).isEmpty())
    val changed=p.copy(nodes=listOf(field.copy(context="Different"),inbox))
    frames.record(2,goal,p,changed,reading,true)
    assertTrue(frames.snapshot(2,goal,p).isEmpty())
  }

  @Test fun theBudgetEvictsWholePagesAndDuplicateReadsDoNotConsumeIt(){
    val frames=PublicReadFrames()
    for(i in 0..10){
      val page=empty.copy(text=listOf("Visit $i",body.repeat(32)))
      repeat(2){frames.record(1,goal,page,page)}
    }
    val pages=frames.snapshot(1,goal,empty)
    assertTrue(pages.size in 5..6)
    assertTrue(pages.sumOf{it.length}<=8000)
    assertTrue(pages.all{it.endsWith(body.repeat(32))})
    assertTrue(pages.last().startsWith("Visit 10"))
  }
}
