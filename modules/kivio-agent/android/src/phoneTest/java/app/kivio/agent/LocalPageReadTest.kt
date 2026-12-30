package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class LocalPageReadTest {
  private val app=TargetApp("local.test","Reader")
  private val action=Control(37,"Bulletins","Button","entries",false,"0 0 180 84","tap")
  private val cover=ObservedPage(app.packageId,9,listOf(action),listOf("Reader","Team","Bulletins"),headings=setOf("Reader"))
  private val results=cover.copy(text=cover.text+listOf("12:45 Kai","Meeting room moved to B.","12:10 Lee","Bring ID."))
  private val goal="查一下重要通知"
  private fun ledger(page:ObservedPage)=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,goal)))
    observe(app,page)
  }
  private fun decide(page:ObservedPage=cover,answer:(LocalQuestion)->String)=
    LocalPageRead.decide(goal,app,page,1,ledger(page).references(app,page,emptyList()),emptyList(),false,choose=answer)

  @Test fun parallelListsOfferTheirOwnVisibleRangeAndNoHiddenOrForeignText(){
    val left=action.copy(kind="down",label="",bounds="0 0 200 700")
    val right=left.copy(id=49,bounds="230 0 430 700")
    val rows=listOf(ScreenLine("Elm",240,500,400,530),ScreenLine("Outside",450,240,500,300),
      ScreenLine("Top",10,10,100,50),ScreenLine("Hidden",20,520,160,550),ScreenLine("Birch",240,50,420,80),
      ScreenLine("Done",10,350,100,400),ScreenLine("1=bad；2",240,10,420,35))
    val seen=cover.copy(nodes=listOf(left,right),positions=rows,text=rows.map{it.text}-"Hidden")
    fun select(page:ObservedPage)=LocalPageRead.decide(goal,app,page,1,emptyList(),emptyList(),false){q->
      assertFalse(listOf("Hidden","Outside","bad").any{it in q.input})
      assertTrue(q.input,q.input.indexOf("Top") in 0 until q.input.indexOf("Done"))
      assertTrue(q.input,q.input.indexOf("Birch") in 0 until q.input.indexOf("Elm"))
      assertFalse("Top" in q.grammar || "Birch" in q.examples.toString())
      "2"
    }
    assertEquals(Decision("scroll",49),select(seen))
    assertEquals("ask",select(seen.copy(positions=emptyList())).type)
    assertEquals("ask",select(seen.copy(nodes=listOf(left,left.copy(id=49)))).type)
  }

  @Test fun aSingleListIsAnAvailableActionNotANameMatch(){
    val list=action.copy(kind="down",label="",bounds="0 0 200 420")
    val page=cover.copy(nodes=listOf(list),text=listOf("Alpha","Beta"),
      positions=listOf(ScreenLine("Alpha",10,10,155,70),ScreenLine("Beta",10,300,155,350)))
    fun next(answer:String)=LocalPageRead.decide("Find Gamma",app,page,1,emptyList(),emptyList(),false){q->
      assertTrue("Find Gamma" in q.input && "Alpha…Beta" in q.input && "向下" in q.input)
      assertEquals("root ::= \"0\" | \"1\"",q.grammar)
      answer
    }
    assertEquals(Decision("scroll",37),next("1"))
    assertEquals(PageProgress.EXHAUSTED,next("0").reason)
    assertEquals(PageProgress.EXHAUSTED,next("2").reason)
  }

  @Test fun anExactVisibleFieldIsACitationOptionNotAnInstructionOrAnAutomaticAnswer(){
    val task="Find T82 platform"
    val page=cover.copy(nodes=listOf(action.copy(kind="down",label="")),text=listOf("Reader","T81 Main","T82 Pier","T83 West"))
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,task)));observe(app,page)}
    val refs=proof.references(app,page,emptyList())
    fun select(value:String)=LocalPageRead.decide(task,app,page,1,refs,emptyList(),true){q->
      assertTrue(q.input,"T82 Pier" in q.input && "答" in q.grammar)
      assertFalse("Pier" in q.grammar)
      value
    }
    assertEquals("ask",select("0").type)
    assertEquals(Decision("scroll",37),select("1"))
    val d=select("答")
    assertEquals("• T82 Pier",d.value)
    assertEquals("T82 Pier",d.checks.single().quote)
    assertFalse(proof.acceptExcerpt(app,page,page.copy(text=page.text-"T82 Pier"),d))
    assertTrue(proof.acceptExcerpt(app,page,page,d))
    for(ambiguous in listOf("Find T820 platform","Find AT82 platform","Find T81 and T82","Find T81 T82"))
      assertNull(ambiguous,LocalReadCoverage.referencedRow(ambiguous,refs))
    assertNull(LocalReadCoverage.referencedRow(task,refs+refs.single{it.quote=="T82 Pier"}.copy(quote="T82 East")))
  }

  @Test fun failedMotionReusesOnlyANegativeVerdictForIdenticalEvidenceAndGoal(){
    val trail=PageProgress()
    val list=cover.copy(nodes=listOf(action.copy(kind="down",label="")),text=listOf("Reader","Main","Pier"))
    var checks=0
    var actions=0
    fun next(page:ObservedPage=list,task:String="Find tram"){
      val refs=ledger(page).references(app,page,emptyList())
      val d=LocalPageRead.decide(task,app,page,1,refs,emptyList(),false,trail){q->
        if("否" in q.grammar){checks++;"否"}else{actions++;"1"}
      }
      assertEquals(Decision("scroll",37),d)
    }
    next()
    next()
    assertEquals(1,checks)
    assertEquals(2,actions)
    next(list.copy(window=15))
    next(list.copy(text=list.text+"Open"))
    next()
    next(task="Find train")
    trail.clear()
    next(task="Find train")
    assertEquals(6,checks)
    assertEquals(7,actions)
  }

  @Test fun noInternetModelOrFabricatedIdIsRequiredForNavigation(){
    val inputs=mutableListOf<LocalQuestion>()
    val d=decide{q->inputs.add(q);if(inputs.size==1)"否" else "1"}
    assertEquals(Decision("tap",37),d)
    assertEquals(2,inputs.size)
    assertTrue(inputs.first().input.contains("Team"))
    assertFalse(inputs.first().input.contains("Bulletins"))
    assertTrue(inputs.last().input.contains("Bulletins"))
    assertTrue(inputs.none{it.grammar.contains("Bulletins") || it.examples.toString().contains("Team")})
    assertEquals("ask",decide{if(it.prefix.isEmpty())"否" else "37"}.type)
    assertEquals("ask",decide{if(it.prefix.isEmpty())"否" else "0"}.type)
  }

  @Test fun appAndControlsAreNotProof(){
    val page=cover.copy(text=listOf(app.title,action.label))
    val d=decide(page){q->assertTrue(q.prefix.isNotEmpty());"0"}
    assertEquals("ask",d.type)
    assertEquals("ask",decide(page.copy(nodes=emptyList(),text=listOf(app.title))){error("No evidence")}.type)
    assertTrue(runCatching{decide(page.copy(blocked=true)){error("No access")}}.exceptionOrNull() is IllegalArgumentException)
    assertTrue(runCatching{decide(page.copy(app="unknown")){error("No access")}}.exceptionOrNull() is IllegalArgumentException)
  }

  @Test fun newRowsMustAllSurviveTheNextObservation(){
    val proof=ledger(cover)
    val memory=TaskMemory().apply{remember(app,cover)}
    val prior=memory.read(listOf(app),results)
    proof.record(app,cover)
    val refs=proof.references(app,results,prior)
    val d=LocalPageRead.decide(goal,app,results,1,refs,prior,false){q->
      assertFalse(q.input.contains("Team"))
      assertTrue(q.input.contains("Meeting room"))
      assertFalse(q.examples.toString().contains("Bring ID."))
      "是"
    }
    assertEquals("done",d.type)
    assertEquals(results.text.drop(3),d.checks.map{it.quote})
    assertFalse(proof.acceptExcerpt(app,results,results.copy(text=results.text.dropLast(1)),d))
    assertFalse(proof.acceptExcerpt(app,results,results.copy(window=12),d))
    assertFalse(proof.acceptExcerpt(app,results,results.copy(blocked=true),d))
    assertFalse(proof.acceptExcerpt(app,results,results,d.copy(value="Changed by model")))
    assertFalse(proof.acceptExcerpt(app,results,results,d.copy(checks=d.checks.map{it.copy(step=2)})))
    assertFalse(proof.acceptExcerpt(app,results,results,d.copy(checks=d.checks.map{it.copy(page=1)})))
    assertEquals(0,proof.count)
    assertTrue(proof.acceptExcerpt(app,results,results,d))
    assertEquals(1,proof.count)
    assertTrue(proof.directResult(true)!!.contains("Visible excerpts"))
    assertTrue(proof.directResult()!!.contains("Bring ID."))
    assertFalse(proof.acceptExcerpt(app,results,results,d))
    proof.forgetPages()
    assertNull(proof.directResult())
  }

  @Test fun timedPairsShareTheNativeTableFormatInChatAndAssistant(){
    val prior=TaskMemory().apply{remember(app,cover)}.read(listOf(app),results)
    val refs=ledger(results).references(app,results,prior)
    val display=LocalPageRead.decide(goal,app,results,1,refs,prior,false){"是"}
    val rows=ReplyBlocks.split(display.value).filterIsInstance<ReplyBlocks.Table>().single().rows
    assertEquals(listOf("时间 / 来源","原文"),rows.first())
    assertEquals(results.text.drop(3),rows.drop(1).flatten())
    val en=LocalPageRead.excerpt(display.checks,true)
    assertTrue(en.startsWith("| Time / source | Text |"))
    assertFalse(LocalPageRead.excerpt(display.checks.take(3)).contains('|'))
    assertFalse(LocalPageRead.excerpt(display.checks.reversed()).contains('|'))
    val unsafe=display.checks.toMutableList().apply{set(1,get(1).copy(quote="[Open](url) | **link**"))}
    val rendered=LocalPageRead.excerpt(unsafe)
    assertFalse(rendered.contains("[Open]"))
    assertEquals(2,ReplyBlocks.split(rendered).filterIsInstance<ReplyBlocks.Table>().single().rows[1].size)
    val moved=results.copy(text=cover.text+results.text.takeLast(4).reversed())
    assertFalse(ledger(results).acceptExcerpt(app,results,moved,display))
  }

  @Test fun invalidSelectionsAndAmbiguousOrUnsafeDestinationsStop(){
    val nodes=listOf(action,action.copy(id=7),action.copy(id=8,label="Delete"),
      action.copy(id=9,label="Selected",selected=true),action.copy(id=11,label=""),
      action.copy(id=12,label="Number 4154000012345678"))
    val d=decide(cover.copy(nodes=nodes,text=emptyList())){error("Unsafe candidate")}
    assertEquals("ask",d.type)
    val different=action.copy(id=58,label="More")
    val next=cover.copy(nodes=listOf(action,different),text=emptyList())
    assertEquals(58,decide(next){q->assertEquals("root ::= \"0\" | \"1\" | \"2\"",q.grammar);"2"}.id)
    assertEquals("ask",decide(next){"2\n3"}.type)
  }

  @Test fun noFreeFormSearchOrTypedTextFromThePage(){
    val field=action.copy(kind="search",label="Search")
    val page=cover.copy(nodes=listOf(field),text=emptyList())
    fun search(text:String)=decide(page){q->if(q.input==goal)text else "1"}
    assertEquals(Decision("type",37,"重要通知"),search("重要通知"))
    assertEquals("ask",search("擅自扩展").type)
    assertEquals("ask",search("\n").type)
    assertEquals("ask",decide(page.copy(nodes=listOf(field.copy(context="written")))){error("occupied")}.type)
    assertEquals(Decision("scroll",37),decide(page.copy(nodes=listOf(field.copy(kind="down")))){"1"})
  }

  @Test fun oneExcerptCannotCertifyADifferentApplicationOrACalculation(){
    val b=app.copy(packageId="other.app",title="Files")
    val check=TaskEvidence()
    val excerpt=decide(results){"是"}
    check.start(listOf(TaskEvidence.Item(app,goal),TaskEvidence.Item(b,goal)))
    check.observe(app,results)
    assertTrue(check.acceptExcerpt(app,results,results,excerpt))
    assertEquals(b,check.nextApp())
    assertNull(check.directResult())
    check.start(listOf(TaskEvidence.Item(app,"1+2",calculation=checkNotNull(CalculatorGoal.formula("1+2")))))
    check.observe(app,results)
    assertFalse(check.acceptExcerpt(app,results,results,excerpt))
  }
}
