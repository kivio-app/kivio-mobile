package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StripReadingsTest {
  private val app=TargetApp("read.only","Series")
  private val right=Control(2,"","HorizontalScrollView","strip",false,"20 140 520 260","right",shortSwipe=true)
  private val left=right.copy(id=3,kind="left")
  private val goal="查看11点和17点的读数"
  private val first="11点 晴 7°"
  private val second="17:00 阴 -2°"
  private fun page(x:Int)=ObservedPage(app.packageId,4,listOf(right,left),listOf(app.title),
    viewport=listOf(0,0,540,800),nativeStrips=listOf(ScrollRegion.Strip(right.key,right.bounds,140,260,null,
      drawing=ScrollRegion.Drawing(x,0,500,120,x>0,true))))
  private val a=page(40)
  private val b=page(285)
  private val turn=Decision("scroll",right.id)
  private fun sample(row:String)=ScreenReading(540,800,listOf(ScreenLine(row,90,148,220,179),
    ScreenLine("8时",40,223,70,250),ScreenLine("18时",450,223,496,250)))
  private fun proof(request:String=goal)=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,request)))
    observe(app,a)
  }
  private fun prepare(points:StripReadings,p:ObservedPage=a,reading:ScreenReading?=sample(first),
                      request:String=goal):JSONObject?{
    val state=JSONObject().put("requirements",proof(request).requirements(listOf(app)))
      .put("scrollAreas",ScrollRegion.describe(p,p.nodes,reading))
    points.prepare(state,p,reading,1)
    return state.optJSONObject("pointReadings")
  }
  private fun done(vararg rows:String)=Decision("done",value=rows.joinToString("\n"),
    checks=rows.map{TaskEvidence.Claim(1,it)})
  private fun moved(points:StripReadings=StripReadings(),checked:Boolean=true,
                    next:ObservedPage=b,step:Decision=turn):StripReadings{
    assertNotNull(prepare(points))
    points.confirm(checked)
    assertFalse(checkNotNull(points.review(a,a,step)).verified)
    points.moved(a,step,next)
    return points
  }

  @Test fun pendingMotionKeepsOnlyTheDispatchedStripAndIgnoresLateEvents(){
    val node=Any()
    val strip=a.nativeStrips.single().copy(drawing=null)
    val start=a.copy(nativeStrips=listOf(strip))
    for(display in listOf(0,5))for(control in listOf(right,left)){
      val pending=PendingStrip(display,app.packageId,a.window,node,strip.token,control.kind,100L)
      val delta=if(control.kind=="right")10 else -10
      fun observe(screen:Int=display,owner:String=app.packageId,id:Int=a.window,at:Long=110L,
                  dx:Int=delta,dy:Int=0,source:Any?=node,x:Int=120){
        pending.observe(screen,owner,id,at,x,dx,dy){source}
      }
      observe(screen=display+1)
      observe(owner="other")
      observe(id=a.window+1)
      observe(dx=-delta)
      observe(dy=6)
      observe(source=Any())
      observe(at=100L)
      observe(at=2301L)
      assertNull(pending.motion)
      observe(at=2300L)
      observe(at=7600L,x=199)
      val end=a.copy(nativeStrips=listOf(strip.copy(motion=pending.motion)))
      assertEquals(120,ScrollRegion.offset(end,control))
      assertTrue(ScrollRegion.detectMove(start,end,control))
      val another=a.copy(nativeStrips=listOf(strip.copy()))
      assertFalse(ScrollRegion.detectMove(another,end,control))
    }
  }

  @Test fun bothPlannersReceiveOnlyTheMissingPointAndCanFinishOnTheNextObservation(){
    for(main in listOf(true,false))for(reverse in listOf(false,true)){
      val trail=PageProgress()
      val task=proof()
      val start=if(reverse)b else a
      val end=if(reverse)a else b
      val row=if(reverse)second else first
      val next=if(reverse)first else second
      val id=if(reverse)left.id else right.id
      var requests=0
      val planner=AgentPlanner{body->
        val messages=body.getJSONArray("messages")
        assertTrue(messages.getJSONObject(0).getString("content").contains("pointReadings"))
        val state=JSONObject(messages.getJSONObject(1).getString("content"))
        val points=state.getJSONObject("pointReadings")
        assertTrue(points.toString().length<180)
        val response=if(requests++==0){
          assertEquals(row,points.getString("current"))
          assertEquals(if(reverse)"11点" else "17点",points.getJSONArray("missing").getString(0))
          assertEquals(0,points.getJSONArray("previous").length())
          JSONObject().put("type","scroll").put("id",id)
        }else{
          assertEquals(next,points.getString("current"))
          assertEquals(row,points.getJSONArray("previous").getString(0))
          assertEquals(0,points.getJSONArray("missing").length())
          JSONObject().put("type","done").put("value","11点 7°，17点 -2°")
            .put("checks",JSONArray(listOf(first,second).map{JSONObject().put("step",1).put("quote",it)}))
        }
        val message=JSONObject().put("content",response.toString())
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      fun decide(view:ObservedPage,line:String):Decision{
        val step=planner.decide(JSONObject().put("model","test"),goal,listOf(app),app,view,emptyList(),
          false,null,requirements=task.requirements(listOf(app)),foreground=main,reading=sample(line),trail=trail)
        assertTrue(trail.points.needsFrame(step))
        trail.points.confirm(true)
        task.acceptDecision(app,view,view,step,visual=line,points=trail.points)
        return step
      }
      val step=decide(start,row)
      assertEquals(0,task.count)
      trail.progressed(start,step,end)
      assertTrue(task.review(decide(end,next).value).missing.isEmpty())
      assertEquals(2,requests)
    }
  }

  @Test fun aSingleValidQuoteNeverChecksTheWholeStepAndBadAnswersCanBeCorrected(){
    val task=proof()
    val points=StripReadings()
    prepare(points)
    points.confirm(true)
    task.acceptDecision(app,a,a,done(first),visual=first,points=points)
    assertEquals(0,task.count)
    val hint=checkNotNull(prepare(points))
    assertTrue(hint.getBoolean("recheck"))
    assertEquals(0,hint.getJSONArray("previous").length())
    assertEquals("17点",hint.getJSONArray("missing").getString(0))
    moved(points)
    val full=done(first,second)
    for(bad in listOf(done(second),done(first,first),done(first,"17点 -2°"),full.copy(value=first),
        full.copy(value="11点 -2°，17点 7°"),full.copy(value="11点 7%，17点 -2°"),
        full.copy(value="11点 7°，17点 2°"),full.copy(value="11点和17点均为 7°"))){
      prepare(points,b,sample(second))
      points.confirm(true)
      task.acceptDecision(app,b,b,bad,visual=second,points=points)
      assertEquals(bad.value,0,task.count)
    }
    prepare(points,b,sample(second))
    points.confirm(true)
    task.acceptDecision(app,b,b,full,visual=second,points=points)
    assertEquals(1,task.count)
  }

  @Test fun sameNumberAtTwoDifferentTimesNeedsTwoIndependentRows(){
    val points=moved()
    val other="17点 阴 7°"
    prepare(points,b,sample(other))
    points.confirm(true)
    assertFalse(checkNotNull(points.review(b,b,done(first,other).copy(value="11点和17点 7°"))).verified)
    prepare(points,b,sample(other))
    points.confirm(true)
    assertTrue(checkNotNull(points.review(b,b,done(first,other))).verified)
  }

  @Test fun repeatedMovesKeepOnlyConfirmedGoalRowsAfterTheNormalPageHistoryRotates(){
    val points=moved()
    var start=b
    for(i in 1..7){
      val state=checkNotNull(prepare(points,start,sample("13点晴8°")))
      assertEquals(first,state.getJSONArray("previous").getString(0))
      assertEquals(1,state.getJSONArray("previous").length())
      assertFalse(points.needsFrame(turn))
      assertFalse(checkNotNull(points.review(start,start,turn)).verified)
      val end=page(285+i*40)
      points.moved(start,turn,end)
      start=end
    }
    val last="17点阴-2°"
    prepare(points,start,sample(last))
    points.confirm(true)
    assertTrue(checkNotNull(points.review(start,start,done(first,last).copy(value="17点-2°，11点7°"))).verified)
  }

  @Test fun changingTheAxisOrPositionOutsideAnObservedMoveForgetsTheOlderPoint(){
    for((view,reading) in listOf(b.copy(selectedTabs=setOf("25 Dec")) to second,
        b.copy(headings=setOf("Changed day")) to second,page(685) to second,b to "17点 42%")){
      val points=moved()
      assertEquals(0,checkNotNull(prepare(points,view,sample(reading))).getJSONArray("previous").length())
      points.confirm(true)
      assertFalse(checkNotNull(points.review(view,view,done(first,reading))).verified)
    }
  }

  @Test fun pendingColumnsExpireOnAChangedSurfaceOrAnUnverifiedMove(){
    var clock=17L
    val aged=moved(StripReadings{clock})
    clock+=120001
    for(points in listOf(aged,moved(checked=false),moved(next=a),moved(step=turn.copy(id=left.id)),
        moved(next=b.copy(window=8)),moved(next=b.copy(selectedTabs=setOf("Other"))),
        moved(next=b.copy(headings=setOf("Changed"))),moved(next=b.copy(blocked=true)),
        moved(next=b.copy(app="elsewhere")),moved(next=b.copy(hasDraft=true)),
        moved(next=b.copy(nodes=listOf(left.copy(key="other")))),moved().apply{clear()})){
      assertEquals(0,checkNotNull(prepare(points,b,sample(second))).getJSONArray("previous").length())
      points.confirm(true)
      assertFalse(checkNotNull(points.review(b,b,done(first,second))).verified)
    }
    val trail=PageProgress()
    moved(trail.points)
    assertFalse(trail.afterPause(Any()).points.active())
    assertFalse(trail.anotherPage().points.active())
    trail.clear()
    assertFalse(trail.points.active())
  }

  @Test fun unrelatedTasksAndAmbiguousOrPrivateReadingsNeverOpenTheComparison(){
    assertNotNull(prepare(StripReadings(),request="读取两项：11:00、17:00"))
    assertNotNull(prepare(StripReadings(),request="Read at 11:00 and 17:00"))
    for(request in listOf("查看11点","查看11点到17点","查看11点和11点","查看每小时","10时至20时"))
      assertNull(prepare(StripReadings(),request=request))
    val frame=sample(first)
    val row=frame.lines.first()
    for(bad in listOf(frame.copy(complete=false),sample("验证码 123456"),sample("11点"),sample("17点 2° 3%"),
        frame.copy(lines=listOf(row.copy(left=17))),frame.copy(lines=listOf(row,row.copy(text=second))),
        frame.copy(lines=listOf(row.copy(text="11点"),row.copy(text="7°",left=310))),
        frame.copy(elements=mapOf(row to listOf(row.copy(text="11点"),row.copy(text="7°"))))))
      assertNull(prepare(StripReadings(),reading=bad))
    val other=right.copy(id=9,key="second",bounds="80 140 380 320")
    assertNull(prepare(StripReadings(),a.copy(nodes=a.nodes+other)))
    assertNull(prepare(StripReadings(),a.copy(nativeStrips=emptyList())))
  }

  @Test fun aBadFrameOrChangedValueCannotBeCombinedWithAPreviousCallout(){
    val points=moved()
    prepare(points,b,sample(second))
    assertFalse(checkNotNull(points.review(b,b,done(first,second))).verified)
    val absent=checkNotNull(prepare(points,b,null))
    assertEquals(1,absent.getJSONArray("missing").length())
    assertFalse(checkNotNull(points.review(b,b,done(first,second))).verified)
    val changed=checkNotNull(prepare(points,a,sample("11点 晴 9°")))
    assertEquals(0,changed.getJSONArray("previous").length())
    points.confirm(true)
    assertFalse(checkNotNull(points.review(a,b,done(first,second))).verified)
    assertFalse(points.active())
  }

  @Test fun twoConfirmedMovesCanFinishOnAnUnrelatedTickOrWithNoCallout(){
    val end=page(480)
    for(tip in listOf(sample("20点 6°"),null)){
      val points=moved()
      prepare(points,b,sample(second))
      points.confirm(true)
      assertFalse(checkNotNull(points.review(b,b,turn)).verified)
      points.moved(b,turn,end)
      val data=checkNotNull(prepare(points,end,tip))
      assertEquals(0,data.getJSONArray("missing").length())
      assertEquals(2,data.getJSONArray("previous").length())
      assertFalse(points.needsFrame(done(first,second)))
      assertFalse(checkNotNull(points.review(end,end,done(first))).verified)
      assertFalse(checkNotNull(points.review(end,end,done(first,second).copy(value="11点 -2°，17点 7°"))).verified)
      assertTrue(checkNotNull(points.review(end,end,done(first,second))).verified)
      // A currently visible requested tick must be checked again.
      prepare(points,b,sample(second))
      assertFalse(checkNotNull(points.review(b,b,done(first,second))).verified)
    }
  }

  @Test fun rejectedDoneCannotSaveACalloutForASubsequentEmptyView(){
    val points=moved()
    prepare(points,b,sample(second))
    points.confirm(true)
    assertFalse(checkNotNull(points.review(b,b,done(first))).verified)
    val data=checkNotNull(prepare(points,b,null))
    assertEquals(1,data.getJSONArray("previous").length())
    assertEquals("17点",data.getJSONArray("missing").getString(0))
    assertFalse(checkNotNull(points.review(b,b,done(first,second))).verified)
  }

  @Test fun twelveHourCalloutsMatchByMinuteAndNeverTreatThePeriodAsAUnit(){
    val request="Read 12 AM and 3:30 pm"
    val midnight="12 a.m. 42°F"
    val afternoon="3:30PM 55 °F"
    val points=StripReadings()
    assertNotNull(prepare(points,a,sample(midnight),request))
    points.confirm(true)
    points.review(a,a,turn)
    points.moved(a,turn,b)
    for(answer in listOf("00:00 42°F, 15:30 55°F","12am 42°F; 3:30 p.m. 55°F","12pm 42°F; 3:30pm 55°F")){
      assertEquals(0,checkNotNull(prepare(points,b,sample(afternoon),request)).getJSONArray("missing").length())
      points.confirm(true)
      assertEquals(answer,!answer.startsWith("12pm"),checkNotNull(points.review(b,b,
        done(midnight,afternoon).copy(value=answer))).verified)
    }
    for(row in listOf("12am 23pm","12am 33 AM","12am 42 p.m.")){
      assertNull(row,prepare(StripReadings(),a,sample(row),request))
    }
  }
}
