package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SwitchReadingTest {
  private val app=TargetApp("fixture.reader","Library")
  private val goal="Night mode is shown. Is it on?"
  private val night=SwitchReading("Night mode",true,ScreenLine("",250,30,310,70),"night")
  private val sync=SwitchReading("同步提醒",false,ScreenLine("",250,110,310,150),"sync")
  private fun page(vararg rows:SwitchReading)=ObservedPage(app.packageId,7,emptyList(),rows.map{it.label},
    positions=rows.map{r->ScreenLine(r.label,10,r.bounds.top,150,r.bounds.bottom)},
    viewport=listOf(0,0,480,600),switches=rows.toList())
  private fun proof(p:ObservedPage,request:String=goal,objective:String=request)=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,objective,request=request)))
    observe(app,p)
  }
  private fun decide(ledger:TaskEvidence,p:ObservedPage,front:Boolean,inspect:(JSONObject)->Unit):Decision{
    val agent=AgentPlanner{payload->
      val messages=payload.getJSONArray("messages")
      assertTrue(messages.getJSONObject(0).getString("content").contains("switches"))
      val input=JSONObject(messages.getJSONObject(1).getString("content"))
      inspect(input)
      val ref=input.getJSONArray("evidence").getJSONObject(0).getInt("ref")
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",
        """{"type":"done","value":"Night mode is on","checks":[{"step":1,"ref":$ref}]}"""))))
    }
    return agent.decide(JSONObject().put("model","test"),goal,listOf(app),app,p,emptyList(),false,null,
      requirements=ledger.requirements(listOf(app)),references=ledger.plannerReferences(app,p,emptyList(),p),
      foreground=front)
  }

  @Test fun eitherDisplayGetsOnlyNamedCurrentSwitchesAndNoNewActions(){
    for(front in listOf(true,false))for(on in listOf(true,false)){
      val p=page(night.copy(on=on),sync)
      val ledger=proof(p)
      val d=decide(ledger,p,front){input->
        assertEquals(0,input.getJSONArray("controls").length())
        val evidence=input.getJSONArray("evidence")
        val switches=evidence.getJSONObject(0).getJSONArray("switches")
        assertEquals(1,switches.length())
        val row=switches.getJSONObject(0)
        assertEquals(2,row.length())
        assertEquals(night.label,row.getString("label"))
        assertEquals(on,row.getBoolean("checked"))
        assertFalse(evidence.toString().contains(sync.label))
      }
      assertEquals("done",d.type)
      assertEquals(0,ledger.count)
      ledger.acceptDecision(app,p,p,d)
      assertTrue(ledger.review().missing.isEmpty())
      assertEquals("Night mode · "+if(on)"On" else "Off",ledger.verifiedAnswer(d.value,true))
      assertEquals(p.text.joinToString("\n"),PageFacts.text(p))
      assertFalse(ledger.requirements(listOf(app)).toString().contains("switches"))
    }
  }

  @Test fun aLabelOrOldStateCannotProveTheAnswerEvenWithASecondValidQuote(){
    val p=page(night).copy(text=listOf(night.label,"Other text"))
    val ledger=proof(p)
    for(quote in listOf(night.label,"Night mode · ON","ON")){
      ledger.accept(app,p,p,listOf(TaskEvidence.Claim(1,quote)))
      assertEquals(0,ledger.count)
    }
    val d=decide(ledger,p,true){}
    for(now in listOf(p.copy(window=9),p.copy(viewport=listOf(0,0,640,800)),p.copy(hasDraft=true),
        p.copy(switches=emptyList()),p.copy(switches=listOf(night.copy(on=false))),p.copy(app="another"),
        p.copy(positions=listOf(p.positions.single().copy(left=11))),p.copy(headings=setOf("Elsewhere")),
        p.copy(switches=listOf(night.copy(key="different"))),p.copy(switches=listOf(night.copy(bounds=night.bounds.copy(left=230)))))){
      assertFalse(ledger.stableReadResult(app,p,now,d))
      ledger.acceptDecision(app,p,now,d)
      ledger.acceptDecision(app,p,now,d.copy(checks=d.checks+TaskEvidence.Claim(1,"Other text")))
      assertEquals(now.toString(),0,ledger.count)
    }
    ledger.acceptDecision(app,p,p,d.copy(type="tap",id=9))
    assertEquals(0,ledger.count)
  }

  @Test fun ambiguousPrivateAndUnrequestedStatesNeverBecomeEvidence(){
    val p=page(night)
    fun offered(now:ObservedPage,request:String=goal)=proof(now,request,goal)
      .references(app,now,emptyList()).filter{it.switches.isNotEmpty()}
    for(unsafe in listOf(p.copy(blocked=true),p.copy(hasEditor=true),p.copy(hasDraft=true),
        p.copy(text=p.text+"验证码"),p.copy(text=p.text+"12345678901234567"),
        p.copy(positions=p.positions+p.positions),page(night.copy(on=null)),page(night,night),
        p.copy(window=-1),p.copy(idleReply=true),p.copy(viewport=listOf(0,0,300,600)),
        p.copy(positions=listOf(ScreenLine(night.label,0,80,150,120))),p.copy(headings=setOf("Password")),
        p.copy(nodes=listOf(Control(1,"Search","EditText","search",false,"","search"))),
        page(night.copy(label="授权管理")),page(night.copy(label="One time password")))){
      assertTrue(offered(unsafe,"$goal 授权管理 One time password").isEmpty())
    }
    assertTrue(offered(p,"What time is it?").isEmpty())
    assertTrue(offered(page(night.copy(label="Sync")),"Check Async").isEmpty())
    assertEquals(1,offered(page(sync),"帮我看一下同步提醒开了吗").size)
  }

  @Test fun aBareTitleFromTheQuestionCannotJustifyANewAssertionWhileWaitingForTheControl(){
    val p=page(night).copy(switches=emptyList())
    val ledger=proof(p)
    val d=Decision("done",value="Night mode is on",checks=listOf(TaskEvidence.Claim(1,night.label)))
    ledger.acceptDecision(app,p,p,d)
    assertEquals(0,ledger.count)
    ledger.acceptDecision(app,p,p,d.copy(value=night.label))
    assertEquals(1,ledger.count)
  }

  @Test fun privateOcrDiscoveredAfterTreeInspectionRemovesTheRefInBothDirections(){
    val p=page(night)
    val ledger=proof(p)
    val agent=AgentPlanner{payload->
      val messages=payload.getJSONArray("messages")
      assertFalse(messages.getJSONObject(0).getString("content").contains("switches"))
      val state=JSONObject(messages.getJSONObject(1).getString("content"))
      assertFalse(state.has("evidence"))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",
        """{"type":"done","value":"Night mode is on","checks":[{"step":1,"ref":1}]}"""))))
    }
    val d=agent.decide(JSONObject().put("model","test"),goal,listOf(app),app,p,emptyList(),false,null,
      requirements=ledger.requirements(listOf(app)),references=ledger.references(app,p,emptyList()),
      reading=ScreenReading(480,600,listOf(ScreenLine("1234567890123456",0,70,200,100))))
    assertTrue(d.checks.isEmpty())
    ledger.acceptDecision(app,p,p,d)
    assertEquals(0,ledger.count)
  }

  @Test fun clippedOrUntrustedLabelsGiveNeitherStateNorAnOrdinaryReceipt(){
    for(name in listOf("Night…","Night...","Night[1]","L".repeat(81),"12345678901234")){
      val p=page(night.copy(label=name))
      val ledger=proof(p,"Check $name")
      assertTrue(ledger.references(app,p,emptyList()).isEmpty())
      ledger.accept(app,p,p,listOf(TaskEvidence.Claim(1,name)))
      assertEquals(0,ledger.count)
    }
    val row=SwitchReading.Scan()
    row.add(2,emptyList(),true,night.bounds,night.key)
    assertTrue(row.wraps(2,0,listOf(night.label),false))
    assertNull(row.readings().single().on)
  }

  @Test fun onlyWholeUserMentionsAreEligibleEvenWhenThePlannerRenamesTheGoal(){
    val p=page(night.copy(label="Sync"),sync.copy(label="Auto Sync"))
    fun offered(text:String)=proof(p,text,"Inspect settings").references(app,p,emptyList())
      .flatMap{it.switches}.map{it.label}
    assertEquals(listOf("Auto Sync"),offered("请核对AUTO SYNC状态"))
    assertEquals(listOf("Sync","Auto Sync"),offered("Are Sync and Auto Sync enabled?"))
    assertTrue(offered("Are Async and Syncing enabled?").isEmpty())
    assertTrue(proof(p,"Check the clock","Check Sync").references(app,p,emptyList()).none{it.switches.isNotEmpty()})
  }

  @Test fun allMatchedValuesShareOneRefAndAllMustSurviveInference(){
    val p=page(night,sync)
    val task="Night mode 和同步提醒都开启了吗"
    val ledger=proof(p,task)
    val refs=ledger.references(app,p,emptyList())
    assertEquals(listOf(night,sync),refs.single().switches)
    val d=LocalPageRead.decide(task,app,p,1,refs,emptyList(),false){
      assertTrue(it.input.contains("Night mode 已开启"))
      assertTrue(it.input.contains("同步提醒 已关闭"))
      "是"
    }
    assertFalse(NativeRead.needsImageCheck(p,p,d.checks))
    ledger.acceptDecision(app,p,page(night,sync.copy(on=true)),d)
    ledger.acceptDecision(app,p,p,d.copy(checks=listOf(refs.single().copy(switches=listOf(night)))))
    assertEquals(0,ledger.count)
    ledger.acceptDecision(app,p,p,d)
    assertEquals("Night mode · 已开启\n同步提醒 · 已关闭",ledger.directResult())
    ledger.forgetPages()
    assertFalse(ledger.hasSwitchAnswer)
    assertNull(ledger.directResult())
    ledger.acceptDecision(app,p,p,d)
    assertEquals(0,ledger.count)
  }

  @Test fun oldPagesVisionAndMalformedModelRepliesCannotSubstituteForTheLiveRef(){
    val p=page(night)
    val ledger=proof(p)
    val refs=ledger.references(app,p,emptyList())
    val valid="""{"step":1,"ref":1}"""
    fun parse(check:String)=TaskEvidence.claims(JSONObject("""{"checks":[$check]}"""),refs)
    assertEquals(refs,parse(valid))
    for(bad in listOf("""{"step":2,"ref":1}""","""{"step":1,"ref":1,"quote":""}""",
        """{"step":1,"ref":1,"page":1}""","""{"step":1,"ref":1,"checked":true}""","$valid,{}")){
      assertTrue(parse(bad).isEmpty())
    }
    val gone=p.copy(switches=emptyList())
    ledger.record(app,p)
    ledger.observe(app,gone)
    val previous=listOf(TaskMemory.Source(app,"Night mode"))
    assertTrue(ledger.plannerReferences(app,gone,previous,p).isEmpty())
    val visual=Decision("done",value=night.label,reason="vision",checks=listOf(TaskEvidence.Claim(1,night.label)))
    assertNull(ledger.verbatimRead(app,gone,gone,visual))
    assertNull(ledger.provisionalImage(visual,true,true))
    assertFalse(ledger.acceptExcerpt(app,gone,gone,visual.copy(value=LocalPageRead.excerpt(visual.checks),reason=LocalPageRead.EXCERPT)))
    ledger.acceptDecision(app,gone,gone,visual,previous,"Night mode")
    assertEquals(0,ledger.count)
    assertTrue(ledger.guide(app,"也看看同步提醒"))
    ledger.acceptDecision(app,p,p,visual.copy(checks=refs))
    assertEquals(0,ledger.count)
  }

  @Test fun ordinaryReadingBesideAnUnrequestedSwitchAndMixedStepResultsArePreserved(){
    val p=page(night,sync).copy(text=listOf(night.label,sync.label,"Volume 42","Maximum 100"))
    val plain=proof(p,"Read volume")
    assertEquals(listOf("Volume 42","Maximum 100"),plain.references(app,p,emptyList()).map{it.quote})
    val task="Read Night mode status and volume"
    val ledger=TaskEvidence().apply{
      start(listOf(TaskEvidence.Item(app,"Night mode",request=task),TaskEvidence.Item(app,"Volume",request=task)))
      observe(app,p)
    }
    val refs=ledger.references(app,p,emptyList())
    val first=refs.single{it.step==1}
    val second=refs.filter{it.step==2}
    val d=Decision("done",value="wrong",checks=listOf(first))
    ledger.acceptDecision(app,p,p,d)
    assertEquals(listOf(2),ledger.review().missing)
    assertNull(ledger.directResult())
    ledger.acceptDecision(app,p,p,d.copy(checks=second))
    val result=ledger.verifiedAnswer(d.value,true)
    assertTrue(result.contains("Night mode · On"))
    assertTrue(result.contains("Volume 42"))
    assertTrue(result.contains("Maximum 100"))
    assertFalse(result.contains("wrong") || result.contains(sync.label))
  }

  @Test fun aNewRequestedSwitchAppearingDuringInferenceForcesANewRead(){
    val task="Night mode 和同步提醒都开启了吗"
    val first=page(night)
    val now=page(night,sync)
    val ledger=proof(first,task)
    val old=ledger.references(app,first,emptyList())
    val d=Decision("done",value="All on",checks=old)
    assertFalse(ledger.stableReadResult(app,first,now,d))
    ledger.acceptDecision(app,first,now,d)
    assertEquals(0,ledger.count)
    val fresh=ledger.references(app,now,emptyList())
    assertEquals(listOf(night,sync),fresh.single().switches)
    ledger.acceptDecision(app,now,now,d.copy(checks=fresh))
    assertTrue(ledger.review().missing.isEmpty())
    val loading=first.copy(switches=emptyList(),text=listOf("Settings",night.label))
    val other=proof(loading,goal)
    other.acceptDecision(app,loading,now,d.copy(checks=listOf(TaskEvidence.Claim(1,"Settings"))))
    assertEquals(0,other.count)
  }

  @Test fun aSingleCompoundStepNeedsItsOtherReadingAndTheSwitch(){
    val p=page(night).copy(text=listOf(night.label,"音量 42","定时 22:00–06:00"))
    val ledger=proof(p,"Night mode 开了吗，音量多少")
    val refs=ledger.references(app,p,emptyList())
    val sw=refs.single{it.switches.isNotEmpty()}
    val volume=refs.single{it.quote=="音量 42"}
    assertTrue(sw.needsText)
    val d=Decision("done",value="wrong",checks=listOf(sw))
    ledger.acceptDecision(app,p,p,d)
    ledger.acceptDecision(app,p,p,d.copy(checks=listOf(volume)))
    ledger.acceptDecision(app,p,p,d.copy(checks=listOf(sw,refs.single{it.quote.startsWith("定时")})))
    val both=d.copy(checks=listOf(sw,volume))
    ledger.acceptDecision(app,p,p.copy(text=p.text-volume.quote),both)
    assertEquals(0,ledger.count)
    ledger.acceptDecision(app,p,p,both)
    assertEquals("Night mode · 已开启\n• 音量 42",ledger.directResult())
    val schedule=proof(p,"Night mode 的定时范围是什么")
    assertTrue(schedule.references(app,p,emptyList()).none{it.switches.isNotEmpty()})
    val time=TaskEvidence.Claim(1,p.text.last())
    schedule.acceptDecision(app,p,p,Decision("done",value=time.quote,checks=listOf(time)))
    assertEquals(time.quote,schedule.verifiedAnswer(time.quote,false))
    val open=proof(p,"打开应用查看 Night mode 的定时范围")
    assertTrue(open.references(app,p,emptyList()).none{it.switches.isNotEmpty()})
  }

  @Test fun scopedVisibleStepsCannotBorrowAnotherAppsNamedSwitchOrBlockOrdinaryText(){
    val p=page(night).copy(text=listOf(night.label,"Paris"))
    val ledger=TaskEvidence().apply{
      start(listOf(TaskEvidence.Item(app,"Which city?",request="Read Night mode status in A and the city in B",scope="Read the city")))
      observe(app,p)
    }
    assertEquals(listOf("Paris"),ledger.references(app,p,emptyList()).map{it.quote})
    val title=p.copy(text=listOf("Paris"),switches=emptyList())
    val ordinary=proof(title,"Is this Paris or London?")
    ordinary.acceptDecision(app,title,title,Decision("done",value="The city is Paris",checks=listOf(TaskEvidence.Claim(1,"Paris"))))
    assertEquals(1,ordinary.count)
  }

  @Test fun directAndCompoundSwitchesUseOnlyOneVisibleTitleWithinTheirOwnRow(){
    val scan=SwitchReading.Scan()
    scan.add(3,emptyList(),true,night.bounds,night.key)
    assertTrue(scan.wraps(3,0,listOf(night.label),true))
    assertEquals(listOf(night),scan.readings())
    val other=SwitchReading.Scan()
    other.add(3,emptyList(),true,night.bounds,night.key)
    assertTrue(other.wraps(1,0,listOf("Outer title"),true))
    assertTrue(other.readings().isEmpty())
    other.add(3,emptyList(),false,sync.bounds,sync.key)
    assertTrue(other.wraps(3,0,listOf("Two switches"),true))
    assertTrue(other.readings().all{it.on==null})
    val single=SwitchReading.Scan()
    single.add(4,listOf(sync.label),false,sync.bounds,sync.key)
    assertTrue(single.wraps(4,0,listOf("Other text"),true))
    assertFalse(single.wraps(5,1,listOf("Next row"),true))
    assertEquals(listOf(sync),single.readings())
  }

  @Test fun unnamedRowStatesAreObservableWithoutKnowingTheLabelsBeforehand(){
    val scan=SwitchReading.Scan()
    scan.add(5,emptyList(),false,night.bounds,night.key)
    scan.wraps(5,0,listOf("North gallery","Weekly","Expand"),true)
    scan.add(6,emptyList(),true,sync.bounds,sync.key)
    scan.wraps(6,1,listOf("South gallery","Monthly","Expand"),true)
    val rows=scan.readings()
    val positions=listOf(ScreenLine("North gallery",12,28,200,76),ScreenLine("Weekly",12,78,200,99),
      ScreenLine("South gallery",12,110,200,150),ScreenLine("Monthly",12,155,200,179))
    val p=page(*rows.toTypedArray()).copy(text=positions.map{it.text}+"Gallery schedule",
      positions=positions+ScreenLine("Gallery schedule",10,204,196,268))
    val question="查看这一页各项的开关状态"
    val task=proof(p,question)
    val options=task.references(app,p,emptyList()).filter{it.switches.isNotEmpty()}
    assertEquals(listOf("North gallery" to false,"South gallery" to true),
      options.flatMap{it.switches}.map{it.label to it.on})
    val offered=task.plannerReferences(app,p,emptyList(),p)
    assertTrue(offered.any{it.quote=="Gallery schedule"})
    assertEquals(options,offered.filter{it.switches.isNotEmpty()})
    val d=Decision("done",value="model guess",checks=options)
    assertFalse(task.stableReadResult(app,p,p.copy(switches=emptyList()),d))
    task.acceptDecision(app,p,p,d)
    val result=task.directResult(true).orEmpty()
    assertTrue(result.contains("North gallery · Off") && result.contains("South gallery · On"))
    val conflict=p.copy(positions=positions+ScreenLine("Weekly",14,34,186,73))
    assertFalse(proof(conflict,question).references(app,conflict,emptyList()).any{it.switches.any{r->r.label=="North gallery"}})
    assertTrue(proof(p,"把标题列出来").references(app,p,emptyList()).none{it.switches.isNotEmpty()})
  }

  @Test fun anIndependentlyClickableTitleCanLabelAReadOnlyStateWithoutBecomingATapAlias(){
    val header=ScreenLine("Other item",10,27,175,70)
    val title=ScreenLine("North hall",12,28,169,72)
    val positions=listOf(header,title,ScreenLine("Weekly",12,88,180,118))
    val labels=listOf("Hall details","Weekly")
    val scan=SwitchReading.Scan()
    scan.add(1,emptyList(),false,night.bounds,night.key)
    assertTrue(scan.wraps(1,0,labels,true,positions,1))
    assertFalse(title.text in labels)
    val p=page(*scan.readings().toTypedArray()).copy(positions=positions,text=positions.map{it.text},
      nodes=listOf(Control(1,title.text,"TextView","item",false,"12 28 169 72","tap")))
    val evidence=proof(p,"查看这一页各项的开关状态")
    val ref=evidence.plannerReferences(app,p,emptyList(),p).single{it.switches.isNotEmpty()}
    assertEquals(listOf("North hall" to false),ref.switches.map{it.label to it.on})
    assertTrue(evidence.stableReadResult(app,p,p,Decision("done",value="off",checks=listOf(ref))))
  }

  @Test fun flattenedListsRequireUniqueAssociationsInBothDirections(){
    val lines=listOf(ScreenLine("Atlas",12,28,200,76),ScreenLine("Help",10,80,140,98),
      ScreenLine("Orion",12,110,198,154))
    fun observe(second:ScreenLine,labels:List<ScreenLine>):List<Pair<String,Boolean?>>{
      val scan=SwitchReading.Scan()
      scan.add(1,emptyList(),false,night.bounds,night.key)
      scan.add(1,emptyList(),true,second,night.key)
      scan.wraps(1,0,listOf("Help"),false,labels)
      val p=page(*scan.readings().toTypedArray()).copy(positions=labels,text=labels.map{it.text})
      return proof(p,"查看各项开关状态").plannerReferences(app,p,emptyList(),p)
        .flatMap{it.switches}.map{it.label to it.on}
    }
    assertEquals(listOf("Atlas" to false,"Orion" to true),observe(sync.bounds,lines))
    assertTrue(observe(night.bounds,lines).isEmpty())
    assertEquals(listOf("Orion" to true),observe(sync.bounds,lines+ScreenLine("Beta",16,29,186,69)))
  }
}
