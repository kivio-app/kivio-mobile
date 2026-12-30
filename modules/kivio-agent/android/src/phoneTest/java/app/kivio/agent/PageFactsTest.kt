package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class PageFactsTest {
  @Test fun rowsDoNotBecomeHeadingsWhenClippedToTheTopOfAList(){
    fun heading(top:Int,moving:Boolean,declared:Boolean=false,key:String="",action:Boolean=false)=
      PageFacts.isHeading(action,declared,key,"TextView",top,moving)
    for(top in listOf(0,78,482)){
      assertFalse(heading(top,true))
      assertTrue(heading(top,true,declared=true))
      assertTrue(heading(top,true,key="header_title"))
      assertFalse(heading(top,true,declared=true,action=true))
    }
    assertTrue(heading(0,false))
    assertFalse(heading(482,false))
  }

  private val clock=TargetApp("com.android.deskclock","Clock")
  private fun control(id:Int,key:String,name:String)=Control(id,name,"Button",key,false,"0","tap")
  private fun screen(pause:String="Pause",lap:String="Lap",reset:String="Reset")=ObservedPage(
    clock.packageId, 7, listOf(control(1,"fab",pause),control(2,"right_button",lap),control(3,"left_button",reset)),
    listOf("00:03",pause,lap,reset),indicators=PageFacts.Clock(clock.packageId).apply {
      see("stopwatch_time_text",listOf("00:03"))
      see("fab",listOf(pause))
      see("right_button",listOf(lap))
      see("left_button",listOf(reset))
    }.observed()
  )
  @Test fun twoIndependentControlsAndACounterAreRequired(){
    val p=screen()
    assertEquals(listOf("秒表正在运行"),PageFacts.state(p))
    assertEquals(listOf("秒表正在运行"),PageFacts.state(screen("暂停","计次")))
    assertEquals(listOf("秒表已暂停"),PageFacts.state(screen("Start","Share")))
    assertEquals(listOf("秒表已暂停"),PageFacts.state(screen("继续","分享","重置")))
    for(other in listOf(p.copy(app="com.example.fake"),p.copy(blocked=true),p.copy(indicators=emptyMap()),
      p.copy(indicators=p.indicators - "right_button"),screen("Start","Share","Stop"),screen("Pause","Delete")))
      assertTrue(PageFacts.state(other).isEmpty())
  }
  @Test fun aBlockedActionCanVerifyStateWithoutBecomingAvailable(){
    val p=screen("Start","Share","RESET")
    assertFalse(NavigationGoal.safe("RESET left_button"))
    assertEquals(listOf("秒表已暂停"),PageFacts.state(p.copy(nodes=p.nodes.take(1))))
    assertTrue(PageFacts.state(p.copy(indicators=p.indicators-"stopwatch_time_text")).isEmpty())
    assertTrue(PageFacts.Clock("other.package").apply{see("fab",listOf("Start"))}.observed().isEmpty())
  }
  @Test fun blinkingValueWaitsAreBoundedAndNeverRevealHiddenNumbers(){
    val clockState=PageFacts.Clock(clock.packageId)
    clockState.see("stopwatch_time_wrapper",emptyList())
    clockState.see("fab",listOf("Start"))
    clockState.see("left_button",listOf("RESET"))
    val blink=screen().copy(indicators=clockState.observed())
    assertTrue(PageFacts.waitForValue(blink,0))
    assertFalse(PageFacts.waitForValue(blink,5))
    assertFalse(PageFacts.waitForValue(blink.copy(blocked=true),0))
    assertTrue(PageFacts.state(blink).isEmpty())
    clockState.see("stopwatch_time_text",listOf("00:11"))
    assertFalse(PageFacts.waitForValue(blink.copy(indicators=clockState.observed()),0))
  }
  @Test fun onlyTheLivePairOfStationaryTimeFieldsMayProveAReading(){
    val p=screen("Start","Share")
    fun decimal(page:ObservedPage,value:String)=page.copy(indicators=page.indicators+
      ("stopwatch_hundredths_text" to setOf(value)))
    val stable=decimal(p,"09")
    assertEquals(listOf("秒表已暂停","秒表读数 00:03.09"),PageFacts.state(stable))
    assertEquals(listOf("秒表正在运行"),PageFacts.state(decimal(screen(),"01")))
    assertEquals(listOf("秒表已暂停"),PageFacts.state(decimal(p,"9.1")))
    val ledger=TaskEvidence()
    ledger.start(listOf(TaskEvidence.Item(clock,"读出暂停时刻")))
    ledger.observe(clock,stable)
    val claims=listOf(TaskEvidence.Claim(1,"00:03.09"))
    ledger.accept(clock,stable,decimal(p,"10"),claims)
    assertEquals(0,ledger.count)
    ledger.accept(clock,stable,stable,claims)
    assertEquals(1,ledger.count)
  }

  @Test fun aDocumentTitleCanProvePresenceWithoutOpeningTheDocument(){
    val files=TargetApp("com.android.documentsui","Files")
    val rows=PageFacts.Rows(files.packageId)
    val row=rows.item("item_root","FrameLayout",false,false)
    assertTrue(row)
    assertFalse(rows.item("header_title","TextView",false,false))
    rows.see("title","TextView",listOf("Trip.pdf"),row,false)
    rows.see("details","TextView",listOf("3 MB"),row,false)
    rows.see("title","TextView",listOf("Search"),false,false)
    rows.see("title","TextView",listOf("Open"),row,true)
    rows.see("title","TextView",listOf("Stale.txt"),row,false)
    val text=listOf("Trip.pdf","3 MB","Open","Search")
    val entries=rows.visible(text)
    assertEquals(setOf("Trip.pdf","3 MB"),entries)
    val p=ObservedPage(files.packageId,4,listOf(control(1,"item_root","Trip.pdf · 3 MB"),
      control(2,"open","Open"),control(3,"search","Search")),text,entries=entries)
    val ledger=TaskEvidence()
    ledger.start(listOf(TaskEvidence.Item(files,"看看文件在不在")))
    ledger.observe(files,p)
    for(caption in listOf("Search","Open","Stale.txt","Trip.pdf · 3 MB"))
      ledger.accept(files,p,p,listOf(TaskEvidence.Claim(1,caption)))
    val proof=listOf(TaskEvidence.Claim(1,"Trip.pdf"))
    ledger.accept(files,p,p.copy(entries=emptySet()),proof)
    assertEquals(0,ledger.count)
    ledger.accept(files,p,p,proof)
    assertEquals(1,ledger.count)
  }

  @Test fun anonymousComposeRowsStayTogetherAndActionLabelsStayOut(){
    val rows=PageFacts.Rows("org.example.reader")
    val first=PageFacts.Rows.Item()
    first.add("TextView",listOf("First topic"),false)
    first.add("Button",listOf("Follow"),false)
    first.add("View",listOf("10 points"),false)
    rows.finish(first)
    val second=PageFacts.Rows.Item()
    second.add("TextView",listOf("Second topic"),false)
    second.add("View",listOf("22 points"),false)
    second.add("TextView",listOf("Vote"),true)
    rows.finish(second)
    val tab=PageFacts.Rows.Item()
    tab.add("TextView",listOf("Inbox"),false)
    tab.add("Button",listOf("Options"),false)
    rows.finish(tab)
    val text=listOf("First topic","Follow","10 points","Second topic","22 points","Vote","Inbox","Options")
    val p=ObservedPage("org.example.reader",8,emptyList(),text,entries=rows.visible(text),
      rows=rows.grouped(text))
    assertEquals(listOf("First topic · 10 points","Second topic · 22 points"),PageFacts.records(p))
    assertTrue(PageFacts.records(p.copy(blocked=true)).isEmpty())
    assertTrue(PageFacts.records(p.copy(text=emptyList())).isEmpty())
    val ledger=TaskEvidence()
    val reader=TargetApp(p.app,"Reader")
    ledger.start(listOf(TaskEvidence.Item(reader,"Compare")))
    ledger.observe(reader,p)
    val proof=listOf(TaskEvidence.Claim(1,"First topic · 10 points"))
    ledger.accept(reader,p,p.copy(rows=p.rows.map{it.reversed()}),proof)
    assertEquals(0,ledger.count)
    ledger.accept(reader,p,p,proof)
    assertEquals(1,ledger.count)
  }

  @Test fun onlyReadLabelledTextWithinAnActualListItem(){
    val rows=PageFacts.Rows("org.test.news")
    assertFalse(rows.item("tab","Button",true,true))
    assertFalse(rows.item("row","View",false,true))
    val card=rows.item("card","View",true,true)
    assertTrue(card)
    rows.see("headline","TextView",listOf("A public headline"),card,false)
    rows.see("title","EditText",listOf("Search box"),card,false)
    rows.see("title","Button",listOf("Settings"),card,false)
    assertEquals(setOf("A public headline"),rows.visible(listOf("A public headline","Search box","Settings")))
  }
  @Test fun userVisibleProgressCanBeCitedOnlyWhileTheStateMatches(){
    val p=screen()
    val checks=listOf(TaskEvidence.Claim(1,"秒表正在运行"))
    val ledger=TaskEvidence()
    ledger.start(listOf(TaskEvidence.Item(clock,"启动秒表")))
    ledger.observe(clock,p)
    ledger.accept(clock,p,p,listOf(TaskEvidence.Claim(1,"Pause")))
    ledger.accept(clock,p,screen("Start","Share"),checks)
    assertEquals(0,ledger.count)
    ledger.accept(clock,p,p.copy(text=listOf("00:05","Pause","Lap")),checks)
    assertEquals(1,ledger.count)
    val memory=TaskMemory()
    memory.remember(clock,p)
    val next=screen("Start","Share")
    assertTrue(memory.read(listOf(clock),next).single().text.startsWith("秒表正在运行"))
  }
}
