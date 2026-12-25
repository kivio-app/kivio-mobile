package app.kivio.agent

import java.time.ZonedDateTime
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StripTimeTest {
  private val app=TargetApp("demo.readings","Series")
  private val request="读取未来 24 小时逐小时预报中 2 PM、10 PM 和 4 AM 的气温"
  private val original="Read 2 PM, 10 PM, and 4 AM over the next 24 hours"
  private val clock=ZonedDateTime.parse("2026-12-25T14:03:00+08:00")
  private val axis=Control(7,"","RecyclerView","list",false,"20 110 580 330","right",inCollection=true)
  private val other=axis.copy(id=13,bounds="20 530 580 750")
  private val move=Decision("scroll",axis.id)
  private val observed=listOf("Now","10 PM","4 AM").map{TaskEvidence.Claim(1,it)}
  private val value="12 月 25 日下午 2 点（当前）47°；12 月 25 日晚上 10 点 42°；12 月 26 日凌晨 4 点 38°"
  private val answer=Decision("done",value=value,checks=observed)
  private val labels=listOf("Now","3 PM","4 PM","5 PM","6 PM","7 PM","8 PM","9 PM","10\u2009PM","11 PM",
    "12 AM","1 AM","2 AM","3 AM","4 AM","5 AM")
  private val values=listOf(47,48,47,47,45,44,43,42,42,41,40,39,38,37,38,39)
  private fun page(start:Int,unit:String="°",names:List<String> = labels):ObservedPage {
    val cells=(0..5).flatMap{i->
      val x=35+90*i
      listOf(ScreenLine(values[start+i].toString()+unit,x,130,x+60,170),
        ScreenLine(names[start+i],x,265,x+60,310),ScreenLine("Day "+(i+1),x,580,x+60,624))
    }
    return ObservedPage(app.packageId,4,listOf(axis,other),cells.map{it.text}.distinct(),
      positions=cells,viewport=listOf(0,0,600,900))
  }
  private val points=StripReadings()
  private val three="在副屏用示例应用查未来 24 小时的逐时数据，取 17:00、22:00、04:00 三个时刻，用中文回答。"
  private val dated="读取17:00（12 月 25 日）、22:00（12 月 25 日）、04:00（12 月 26 日）"
  private val partial=Decision("done",value="12月25日 17:00为47°、22:00为42°；12月26日04:00尚未显示，目前只到03:00（37°）。",
    checks=listOf(TaskEvidence.Claim(1,"3 AM")))

  @Test fun pairedLabelsRequireAnExactValueAndAnUnambiguousUnit(){
    for(description in listOf("34\u00a0degrees\u00a0Fahrenheit","34 °F","34 ℉","34 华氏度","华氏34度")){
      assertEquals(description,"34°F",StripReadings.coalesce(listOf("34°",description)))
    }
    for(description in listOf("−1.5 degrees Celsius","-1.5°C","-1.5 摄氏度","摄氏 -1.5 度")){
      assertEquals(description,"-1.5°C",StripReadings.coalesce(listOf(description,"−1.5°")))
    }
    assertEquals("1°C",StripReadings.coalesce(listOf("1℃","1 degree Celsius")))
    assertEquals("34°",StripReadings.coalesce(listOf("34°","34 degrees")))
    for(bad in listOf("35 degrees Fahrenheit","-34 °F","34° C","34%","34","34 °F 35°","34°F extra")){
      assertNull(bad,StripReadings.coalesce(listOf("34°F",bad)))
    }
  }

  @Test fun pairedTemperatureAndDescriptionOccupyOneCellAcrossVerifiedFrames(){
    // Preserve the measured last-page 04:00 bounds. The neighbouring
    // cells and earlier pages are synthetic and use the same geometry.
    val row=axis.copy(bounds="54 1595 1290 2022")
    fun frame(start:Int):ObservedPage{
      val cells=(0..5).flatMap{i->
        val hour=(start+i)%24
        val number=when(hour){17->46;22->40;4->34;else->31+i}
        val label=(if(hour%12==0)12 else hour%12).toString()+if(hour<12)"\u202fAM" else "\u202fPM"
        val dx=(i-1)*180
        listOf(ScreenLine("$number°",265+dx,1595,357+dx,1669,paired=true),
          ScreenLine("$number\u00a0degrees\u00a0Fahrenheit",265+dx,1595,357+dx,1669,paired=true),
          ScreenLine("Clear night",270+dx,1710,352+dx,1792),
          ScreenLine(label,242+dx,1948,380+dx,2022))
      }
      return ObservedPage(app.packageId,4,listOf(row),cells.map{it.text}.distinct(),
        positions=cells,viewport=listOf(0,0,1344,2992))
    }
    var view=frame(16)
    val task=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,dated)));observe(app,view)}
    for(next in listOf(frame(21),frame(3))){
      val partial=checkNotNull(prepare(view,dated,raw=three))
      assertFalse(partial.has("check"))
      task.acceptDecision(app,view,view,move,points=points)
      assertTrue(ScrollRegion.detectMove(view,next,row))
      points.moved(view,move,next)
      view=next
    }
    val full=checkNotNull(prepare(view,dated,raw=three))
    val rows=full.getJSONArray("readings")
    assertEquals(listOf("46°F","40°F","34°F"),(0..2).map{rows.getJSONArray(it).getJSONArray(2).getString(0)})
    val compact=full.getJSONObject("check")
    val reply=Decision("done",value="17:00 46°F，22:00 40°F，04:00 34°F",
      checks=listOf(TaskEvidence.Claim(compact.getInt("step"),compact.getString("quote"))))
    for(bad in listOf("34°C","40°F","-34°"))
      assertFalse(checkNotNull(points.review(view,view,reply.copy(value=reply.value.replace("34°F",bad)))).verified)
    val short=reply.copy(value=reply.value.replace("°F","°"))
    assertTrue(checkNotNull(points.review(view,view,short)).verified)
    assertTrue(checkNotNull(points.review(view,view,reply.copy(checks=
      listOf("46°","40°","34°").map{TaskEvidence.Claim(1,it)}))).verified)
    task.acceptDecision(app,view,view,reply,points=points)
    assertEquals(1,task.count)
  }

  private fun advance(start:Int,intermediate:ObservedPage){
    val before=page(start)
    assertNotNull(prepare(before,dated,raw=three))
    assertFalse(checkNotNull(points.review(before,before,move)).verified)
    assertTrue(ScrollRegion.detectMove(before,intermediate,axis))
    points.moved(before,move,intermediate)
  }
  private fun report(view:ObservedPage)=checkNotNull(prepare(view,dated,raw=three))

  @Test fun aVerifiedScrollCanSettleOnceWithoutLosingTheOutgoingEdgeValue(){
    // The requested time is still on the moving frame's leading edge.
    advance(0,page(3))
    assertEquals("""["04:00"]""",report(page(5)).getJSONArray("missing").toString())
    advance(5,page(8))
    val end=page(10)
    val data=report(end)
    val done=Decision("done",value="17:00 47°，22:00 42°，04:00 38°",
      checks=listOf(TaskEvidence.Claim(1,data.getJSONObject("check").getString("quote"))))
    assertTrue(checkNotNull(points.review(end,end,done)).verified)
    assertFalse(checkNotNull(points.review(end,end,done.copy(value=done.value.replace("47°","42°")))).verified)
  }

  @Test fun settlingCannotExcuseAReversalLostAnchorChangedValueOrAnotherFrame(){
    val base=page(5)
    val changed=base.positions.mapIndexed{i,line->if(i==0)line.copy(text="71°") else line}
    for(next in listOf(page(8),base.copy(window=8),base.copy(headings=setOf("Other")),
        base.copy(positions=changed,text=changed.map{it.text}.distinct()))){
      advance(0,page(3))
      assertTrue(report(next).getJSONArray("missing").toString().contains("17:00"))
    }
    advance(0,page(6))
    assertTrue(report(page(5)).getJSONArray("missing").toString().contains("17:00"))
    advance(0,page(3))
    assertEquals(1,report(page(5)).getJSONArray("missing").length())
    assertTrue(report(page(6)).getJSONArray("missing").toString().contains("17:00"))
  }

  @Test fun singleExplicitSeriesBindsTheAnswerItselfToEachFreshNativeColumn(){
    val end=traverse(unit="°F",goal=dated)
    val report=checkNotNull(prepare(end,dated,raw=three))
    assertTrue(report.getBoolean("direct"))
    val text="17:00 47°F，22:00 42°F，04:00 38°F"
    val done=Decision("done",value=text)
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,dated)));observe(app,end)}
    for(bad in listOf(text.substringBefore("，04"),text.replace("42°F","38°F"),text.replace("17:00","16:00"),
        text.replace("47°F","47°C"),text.replace("38°F","-38°F"),"15°F "+text)){
      proof.acceptDecision(app,end,end,done.copy(value=bad),points=points)
      assertEquals(bad,0,proof.count)
    }
    assertFalse(checkNotNull(points.review(end,end,done.copy(type="ask"))).verified)
    assertFalse(checkNotNull(points.review(end,end,done.copy(checks=listOf(TaskEvidence.Claim(2,"47°F"))))).verified)
    for(part in listOf(TaskEvidence.Claim(1,"47°F"),TaskEvidence.Claim(1,"47°F",4))){
      proof.acceptDecision(app,end,end,done.copy(checks=listOf(part)),points=points)
      assertEquals(0,proof.count)
    }
    proof.acceptDecision(app,end,end,done,points=points)
    assertEquals(1,proof.count)
    assertFalse(checkNotNull(points.review(end,end.copy(window=9),done)).verified)
  }

  @Test fun aCurrentLabelAndMultipleMetricsStillRequireExplicitCitations(){
    val end=traverse()
    assertFalse(checkNotNull(prepare(end)).optBoolean("direct"))
    assertFalse(checkNotNull(points.review(end,end,answer.copy(checks=emptyList()))).verified)
    val goal="3 PM, 4 PM"
    val base=page(0)
    val tick=base.positions.single{it.text=="3 PM"}
    val view=base.copy(positions=base.positions+tick.copy(text="9%",top=312,bottom=325),text=base.text+"9%")
    assertFalse(checkNotNull(prepare(view,goal,raw=goal)).optBoolean("direct"))
    val noRefs=Decision("done",value="3 PM 48°, 4 PM 47°")
    assertFalse(checkNotNull(points.review(view,view,noRefs)).verified)
  }

  @Test fun aCompleteTableOffersOneSelectorButStillChecksEveryReportedValue(){
    val start=page(0)
    val raw=checkNotNull(prepare(start))
    assertFalse(raw.has("check"))
    val end=traverse()
    val data=checkNotNull(prepare(end))
    val selector=data.getJSONObject("check")
    val compact=answer.copy(checks=listOf(TaskEvidence.Claim(selector.getInt("step"),selector.getString("quote"))))
    assertTrue(checkNotNull(points.review(end,end,compact)).verified)
    for(bad in listOf(value.replace("47°","48°"),value.replace("°","°F"),value.replace("凌晨 4 点","凌晨 3 点"))){
      assertFalse(checkNotNull(points.review(end,end,compact.copy(value=bad))).verified)
    }
    assertTrue(checkNotNull(points.review(end,end,answer.copy(checks=
      listOf("47°","42°","38°").map{TaskEvidence.Claim(1,it)}))).verified)
    assertTrue(checkNotNull(points.review(end,end,answer.copy(checks=listOf(TaskEvidence.Claim(1,value))))).verified)
    assertFalse(checkNotNull(points.review(end,end,answer.copy(checks=listOf(TaskEvidence.Claim(1,"47°"))))).verified)
  }

  @Test fun ordinaryValueQuotesUseActualRowsAcrossVerifiedPagesAndRejectInventedAssociations(){
    val old=page(0).copy(nodes=emptyList(),text=listOf("17:00 47°","22:00 42°"),positions=emptyList())
    val live=old.copy(text=listOf("04:00 38°"))
    fun review(text:String,oldPage:Int=1):Int{
      val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,dated)));observe(app,old);record(app,old)}
      val prior=listOf(TaskMemory.Source(app,PageFacts.text(old)))
      val checks=listOf(TaskEvidence.Claim(1,"47°",oldPage),TaskEvidence.Claim(1,"22:00 42°",oldPage),
        TaskEvidence.Claim(1,"38°"))
      proof.acceptDecision(app,live,live,Decision("done",value=text,checks=checks),prior)
      return proof.count
    }
    val text="17:00 47°，22:00 42°，04:00 38°"
    assertEquals(1,review(text))
    assertEquals(0,review(text,2))
    assertEquals(0,review(text.replace("47°","42°")))
    assertEquals(0,review(text.replace("°","°F")))
    assertEquals(0,review(partial.value))
  }

  @Test fun aMissingLastTickCannotFallThroughToTheFirstOrdinaryQuote(){
    val view=page(8)
    for(goal in listOf(dated,"读取（12 月 25 日 17:00）、（12 月 25 日 22:00）、（12 月 26 日 04:00）",
        "读取 17:00、22:00 和跨日的 04:00")){
      val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,view)}
      val data=checkNotNull(prepare(view,goal,raw=three))
      assertTrue(data.getJSONArray("missing").toString().contains("04:00"))
      proof.acceptDecision(app,view,view,partial,points=points)
      assertTrue(proof.review(partial.value).retry)
      val sparse=view.copy(positions=emptyList())
      assertNull(prepare(sparse,goal,raw=three))
      proof.acceptDecision(app,sparse,sparse,partial,points=points)
      assertEquals(0,proof.count)
      assertEquals(listOf(1),proof.review(partial.value).missing)
    }
    assertNotNull(prepare(view,dated,raw=""))
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,dated)));observe(app,view)}
    proof.acceptDecision(app,view,view,partial)
    assertEquals(0,proof.count)
  }

  @Test fun threeRequiredTimesRemainOpenUntilTheNextVerifiedHorizontalMove(){
    var view=page(0)
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,dated)));observe(app,view)}
    for(index in listOf(4,8,10)){
      val data=checkNotNull(prepare(view,dated,raw=three))
      assertTrue(data.getJSONArray("missing").toString().contains("04:00"))
      if(index==10){
        proof.acceptDecision(app,view,view,partial,points=points)
        assertTrue(proof.review(partial.value).retry)
        assertEquals(0,proof.count)
      }
      proof.acceptDecision(app,view,view,move,points=points)
      val next=page(index)
      points.moved(view,move,next)
      view=next
    }
    assertEquals(0,checkNotNull(prepare(view,dated,raw=three)).getJSONArray("missing").length())
    val done=Decision("done",value="12月25日 17:00为47°、22:00为42°；12月26日04:00为38°",
      checks=listOf("5 PM","10 PM","4 AM").map{TaskEvidence.Claim(1,it)})
    proof.acceptDecision(app,view,view,done,points=points)
    assertEquals(1,proof.count)
  }
  private fun prepare(view:ObservedPage,goal:String=request,at:ZonedDateTime?=clock,raw:String=original):JSONObject? {
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,view)}
    val state=JSONObject().put("goal",raw).put("requirements",proof.requirements(listOf(app)))
      .put("clock",at?.let(AgentContext::clock)).put("scrollAreas",ScrollRegion.describe(view,view.nodes,null))
    points.prepare(state,view,null,1)
    return state.optJSONObject("columnReadings")
  }
  private fun traverse(unit:String="°",goal:String=request):ObservedPage {
    var view=page(0,unit)
    for(index in listOf(5,10)){
      assertNotNull(prepare(view,goal))
      assertFalse(checkNotNull(points.review(view,view,move)).verified)
      val next=page(index,unit)
      points.moved(view,move,next)
      view=next
    }
    return view
  }
  @Test fun currentLabelRequiresAnObservedClockAndTwoMatchingHourlyTicks(){
    for(goal in listOf(request,original,"查下午2点、晚上10点和凌晨4点","查 2 p.m., 10 p.m. and 4 a.m.")){
      val row=checkNotNull(prepare(page(0),goal))
      val data=row.getJSONArray("readings").getJSONArray(0)
      assertEquals("Now",data.getString(1))
      assertEquals("""["47°"]""",data.getJSONArray(2).toString())
      assertEquals("Now",row.getJSONObject("current").getString("label"))
      assertEquals(2,row.getJSONArray("missing").length())
    }
    for(row in listOf(prepare(page(0),at=null),prepare(page(0),at=clock.plusHours(1)),
      prepare(page(0,names=labels.toMutableList().apply{set(2,"2 AM")})))){
      assertFalse(checkNotNull(row).has("current"))
      assertTrue(row.getJSONArray("missing").toString().contains("2 PM"))
    }
  }
  @Test fun twoRealMovesRetainCurrentTimeWithItsOriginalValueAndDate(){
    val end=traverse()
    val data=checkNotNull(prepare(end,at=clock.plusMinutes(1)))
    assertEquals(0,data.getJSONArray("missing").length())
    assertEquals(3,data.getJSONArray("readings").length())
    assertEquals("2 PM",data.getJSONObject("current").getString("asked"))
    assertEquals(clock.toOffsetDateTime().toString().take(16),data.getJSONObject("current").getString("observedAt").take(16))
    for(bad in listOf(value.replace("47°","48°"),value.replace("（当前）",""),
      value.replace("26 日","25 日"),value.replace("晚上","上午"),value.replace("°","°F"),
      value.replace("47°","47° F"),value.replace("42°","-42°"))){
      assertFalse(bad,checkNotNull(points.review(end,end,answer.copy(value=bad))).verified)
    }
    assertFalse(checkNotNull(points.review(end,end,answer.copy(checks=observed.drop(1)))).verified)
    assertTrue(checkNotNull(points.review(end,end,answer)).verified)
    assertTrue(checkNotNull(points.review(end,end,answer.copy(value="2 PM (now) 47°, 10 PM 42°, 4 AM 38°"))).verified)
    assertFalse(checkNotNull(prepare(end,at=clock.plusHours(1))).has("current"))
    assertFalse(checkNotNull(points.review(end,end,answer)).verified)
  }
  @Test fun originalScaleAndExplicitClockLabelsRemainAuthoritative(){
    val view=page(0,unit="°F",names=labels.toMutableList().apply{set(0,"2 PM")})
    val goal="读取 12 月 25 日下午 2 点和 12 月 25 日下午 3 点"
    val data=checkNotNull(prepare(view,goal,raw=goal))
    assertFalse(data.has("current"))
    assertEquals(0,data.getJSONArray("missing").length())
    val decision=Decision("done",value="下午2点 47°F、下午3点 48℉",
      checks=listOf("2 PM","3 PM").map{TaskEvidence.Claim(1,it)})
    assertTrue(checkNotNull(points.review(view,view,decision)).verified)
    assertFalse(checkNotNull(points.review(view,view,decision.copy(value="14:00 47°C、15:00 48°F"))).verified)
  }
  @Test fun originalPointListSurvivesAnAbbreviatedSingleRequirement(){
    val data=checkNotNull(prepare(page(0),"按用户列出的时刻读取数值"))
    assertEquals("2 PM",data.getJSONObject("current").getString("asked"))
    assertEquals(2,data.getJSONArray("missing").length())
    for(goal in listOf("从 2 PM 到 4 PM","2 PM","2 PM 和下午2点","2 PM to 4 AM")){
      assertNull(prepare(page(0),goal,raw=goal))
    }
  }
  @Test fun clippedCurrentAndTomorrowNeverBorrowTodaysReading(){
    val first=page(0)
    val clipped=first.copy(positions=first.positions.map{if(it.text=="Now")it.copy(left=20) else it})
    for(data in listOf(prepare(clipped),prepare(first,raw="Read tomorrow at 2 PM, 10 PM and 4 AM"),
        prepare(first,goal="读取明天下午2点、晚上10点和凌晨4点"))){
      assertFalse(checkNotNull(data).has("current"))
      assertEquals(3,data.getJSONArray("missing").length())
    }
  }

  @Test fun aSingleClockWithAnExplicitMarkStillWinsOverNow(){
    val view=page(0,names=labels.toMutableList().apply{set(5,"2 PM")})
    val data=checkNotNull(prepare(view))
    assertFalse(data.has("current"))
    val reading=data.getJSONArray("readings").getJSONArray(0)
    assertEquals("2 PM",reading.getString(1))
    assertEquals("""["44°"]""",reading.getJSONArray(2).toString())
  }
}
