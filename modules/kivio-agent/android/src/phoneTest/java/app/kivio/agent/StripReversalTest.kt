package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StripReversalTest {
  private val app=TargetApp("read.only","Series")
  private val right=Control(2,"","HorizontalScrollView","strip",false,"20 140 520 260","right",shortSwipe=true)
  private val left=right.copy(id=3,kind="left")
  private val forward=Decision("scroll",2)
  private val reverse=Decision("scroll",3)

  @Test fun aShortStepIsADifferentAttemptButChangingIdsDoesNotClearTheLimit(){
    val watch=LoopWatch()
    val short=forward.copy(amount=ScrollAmount.SMALL)
    repeat(2){assertTrue(watch.accept(12,forward,84))}
    assertFalse(watch.permits(13,forward.copy(id=71),84))
    assertTrue(watch.permits(13,short,84))
    repeat(2){assertTrue(watch.accept(13,short,84))}
    assertFalse(watch.accept(13,short.copy(id=72),84))
    assertFalse(watch.permits(13,forward,84))
    assertTrue(watch.permits(13,forward,85))
  }
  private fun page(x:Int,small:Boolean=true):ObservedPage{
    val strip=ScrollRegion.Strip(right.key,right.bounds,140,260,null,
      drawing=ScrollRegion.Drawing(x,0,500,120,true,true))
    return ObservedPage(app.packageId,4,listOf(right,left).map{it.copy(shortSwipe=small)},listOf("Series"),
      viewport=listOf(0,0,540,800),nativeStrips=listOf(strip))
  }
  private val a=page(200)
  private val b=page(685)
  private val near=page(207)
  private fun back(start:ObservedPage=b,end:ObservedPage=near,
                   step:Decision=reverse)=PageProgress().apply{
    progressed(a,forward,b)
    progressed(start,step,end)
  }
  private fun hint(trail:PageProgress,current:ObservedPage,nodes:List<Control> = current.nodes):String?{
    val state=JSONObject().put("controls",ScreenReading.controls(nodes,current))
      .put("scrollAreas",ScrollRegion.describe(current,nodes))
    trail.includeColumns(state,current)
    return state.optString("scrollReturn").ifBlank{null}
  }

  @Test fun bothPlannersSeeTheReversalOnTheCorrectStripBeforeAnotherFullTurn(){
    val other=right.copy(id=5,key="other",bounds="20 310 520 450")
    val current=near.copy(nodes=listOf(other,right.copy(id=11),left.copy(id=12)))
    for(main in listOf(false,true)){
      val trail=back()
      val planner=AgentPlanner{body->
        val state=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
        val note=state.getString("scrollReturn")
        assertTrue(note.contains("第2项") && note.contains("right 后 left") && note.contains("当前 right 控件加 \"amount\":\"small\""))
        assertFalse(note.contains("685") || note.contains("207"))
        assertFalse(state.has("priorColumns") || state.has("evidence") || state.has("replansLeft"))
        val message=JSONObject().put("content","""{"type":"scroll","id":11,"amount":"small"}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val result=planner.decide(JSONObject().put("model","test"),"Read the chart",listOf(app),
        app,current,emptyList(),false,null,foreground=main,trail=trail)
      assertEquals(Decision("scroll",11,amount=ScrollAmount.SMALL),result)
      assertEquals(current.nodes,trail.liveOptions(current))
      trail.progressed(current,result,page(300))
      assertNull(hint(trail,page(300)))
    }
  }

  @Test fun reverseAndForwardRespectOnlyCurrentCapabilities(){
    val current=page(683,small=false)
    val trail=PageProgress()
    trail.progressed(b,reverse,a)
    assertNull(hint(trail,a))
    trail.progressed(a,forward,current)
    val note=checkNotNull(hint(trail,current))
    assertTrue(note.contains("left 后 right"))
    assertFalse(note.contains("small"))
    assertNull(hint(trail,current,emptyList()))
    assertFalse(checkNotNull(hint(back(),near,listOf(left))).contains("small"))
  }

  @Test fun twoOvershootingShortMovesOfferFineInTheOriginalDirectionOnEitherDisplay(){
    val middle=page(485)
    for(main in listOf(false,true))for(outward in listOf(right,left)){
      val start=if(outward==right)a else b
      val end=if(outward==right)near else page(678)
      val inward=if(outward==right)left else right
      val trail=PageProgress()
      trail.progressed(start,Decision("scroll",outward.id,amount=ScrollAmount.SMALL),middle)
      assertNull(hint(trail,middle))
      trail.progressed(middle,Decision("scroll",inward.id,amount=ScrollAmount.SMALL),end)
      val current=end.copy(nodes=listOf(inward.copy(id=11),outward.copy(id=12)))
      val planner=AgentPlanner{body->
        val state=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
        val note=state.getString("scrollReturn")
        assertTrue(note.contains("小步") && !note.contains("整页"))
        assertTrue(note.contains("当前 ${outward.kind} 控件加 \"amount\":\"fine\""))
        assertFalse(state.has("evidence") || state.has("replansLeft"))
        val message=JSONObject().put("content","""{"type":"scroll","id":12,"amount":"fine"}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val result=planner.decide(JSONObject().put("model","test"),"Read the chart",listOf(app),
        app,current,emptyList(),false,null,foreground=main,trail=trail)
      assertEquals(Decision("scroll",12,amount=ScrollAmount.FINE),result)
      assertEquals(current.nodes,trail.liveOptions(current))
      trail.progressed(current,result,middle)
      assertNull(hint(trail,middle))
    }
  }

  @Test fun mixedAmountsFineAndMinorAdjustmentsDoNotTriggerTheHint(){
    fun returned(first:ScrollAmount,second:ScrollAmount,mid:ObservedPage=b)=PageProgress().apply{
      progressed(a,forward.copy(amount=first),mid)
      progressed(mid,reverse.copy(amount=second),near)
    }
    for(first in ScrollAmount.entries)for(second in ScrollAmount.entries){
      if(first!=second || first==ScrollAmount.FINE)assertNull(hint(returned(first,second),near))
    }
    val short=ScrollAmount.SMALL
    assertNull(hint(returned(short,short,page(300)),near))
    assertTrue(hint(returned(short,short,page(325)),near).orEmpty().contains("fine"))
    assertNull(hint(returned(ScrollAmount.PAGE,ScrollAmount.PAGE,page(325)),near))
    val trail=returned(short,short)
    val noFine=near.copy(nodes=listOf(right.copy(shortSwipe=false),left))
    assertFalse(hint(trail,noFine).orEmpty().contains("fine"))
    assertFalse(hint(trail,near,listOf(left)).orEmpty().contains("fine"))
    assertNull(hint(trail,near.copy(selectedTabs=setOf("Other"))))
    assertNull(hint(trail,near))
  }

  @Test fun similarTicksDifferentPositionsUnconfirmedAndShortMovesAreNotReversals(){
    for(other in listOf(page(1150),page(415),page(680),page(230),near.copy(nativeStrips=emptyList()),
        near.copy(nativeStrips=near.nativeStrips+near.nativeStrips),
        near.copy(nativeStrips=listOf(near.nativeStrips.single().copy(
          drawing=ScrollRegion.Drawing(207,0,500,120,false,true)))))){
      assertNull(hint(back(end=other),other))
    }
    assertNull(hint(back(start=page(540)),near))
    assertNull(hint(back(step=reverse.copy(amount=ScrollAmount.SMALL)),near))
    assertNull(hint(back(step=forward),near))
    val trail=PageProgress()
    trail.progressed(a,forward,page(290))
    trail.progressed(page(290),reverse,near)
    assertNull(hint(trail,near))
  }

  @Test fun repeatedHoursDoNotIdentifyTheDayOrTheAxisPosition(){
    fun dated(page:ObservedPage,date:String):ObservedPage{
      val labels=listOf(ScreenLine(date,35,147,130,170),ScreenLine("15:00",35,180,130,205),
        ScreenLine("23:00",405,180,510,205))
      return page.copy(positions=labels,text=labels.map{it.text})
    }
    val first=dated(a,"Dec 24")
    val second=dated(b,"Dec 25")
    for(end in listOf(dated(near,"Dec 25"),dated(page(457),"Dec 24"))){
      val trail=PageProgress()
      trail.progressed(first,forward,second)
      trail.progressed(second,reverse,end)
      assertNull(hint(trail,end))
    }
  }

  @Test fun filtersDatesAndOwnershipCannotCarryAReversalToOtherContent(){
    val filter=Control(9,"25 Dec","Tab","day",true,"0 10 120 90","tap",inCollection=true)
    val filtered=near.copy(nodes=near.nodes+filter)
    for(other in listOf(near.copy(app="other"),near.copy(window=8),near.copy(selectedTabs=setOf("25 Dec")),
        near.copy(headings=setOf("next day")),near.copy(blocked=true),near.copy(hasEditor=true),
        near.copy(text=listOf("验证码")),near.copy(hasDraft=true),filtered,
        near.copy(nodes=near.nodes.map{it.copy(key="another")}))){
      val trail=back()
      assertNull(hint(trail,other))
      assertNull(hint(trail,near))
    }
    val owner=Any()
    val trail=PageProgress(owner)
    trail.progressed(a,forward,b)
    trail.progressed(b,reverse,near)
    assertNotNull(hint(trail,near))
    assertNull(hint(trail.afterPause(owner),near))
    trail.clear()
    assertNull(hint(trail,near))
    assertNull(hint(back().apply{discarded(forward)},near))
    assertNull(hint(back().apply{unchanged(near,forward,near)},near))
  }
}
