package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** The first page already contains a reading. Finding the requested pair
 * requires opening a detail and paging only its first list. */
class NestedReadTest {
  private val app=TargetApp("reader.demo","Reader")
  private val goal="Compare the readings at 13:00 and 20:00"
  private val detail=Control(6,"Details","Button","more",false,"10 10 90 70","tap")
  private val first=ObservedPage(app.packageId,4,listOf(detail),listOf("Recent reading","49°"),
    viewport=listOf(0,0,600,900))
  private val outer=Control(12,"","NestedScrollView","list",false,"0 0 600 900","down")
  private val hours=Control(17,"","RecyclerView","list",false,"20 110 580 330","right",inCollection=true)
  private val days=hours.copy(id=23,bounds="20 530 580 750")
  private val initialClaim=TaskEvidence.Claim(1,"49°")
  private fun task()=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,first)}
  private fun panels(start:Int=0):ObservedPage{
    val cells=(0..5).flatMap{n->
      val x=35+90*n
      listOf(ScreenLine(listOf("50°","50°","49°","48°","46°","45°","43°","42°","41°","40°","39°","38°")[start+n],x,130,x+60,170),
        ScreenLine("${1+n+start} PM",x,265,x+60,310),ScreenLine("Day ${n+1}",x,580,x+60,624))
    }+listOf(ScreenLine("Hourly",30,50,150,89),ScreenLine("Days",30,470,150,509))
    return first.copy(nodes=listOf(outer,hours,days),positions=cells,text=cells.map{it.text}.distinct())
  }
  private fun decide(proof:TaskEvidence,main:Boolean,page:ObservedPage,trail:PageProgress,
                     answer:(JSONObject)->String):Decision{
    val planner=AgentPlanner{body->
      val input=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
      val message=JSONObject().put("content",answer(input))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
    }
    return planner.decide(JSONObject().put("model","test"),goal,listOf(app),app,page,emptyList(),true,null,
      requirements=proof.requirements(listOf(app)),foreground=main,trail=trail)
  }

  @Test fun navigationDoesNotCloseItsOwnReadEvenIfTheFirstPageHasACorrectCitation(){
    for(kind in listOf("tap","scroll","type")){
      val proof=task()
      proof.record(app,first)
      proof.acceptDecision(app,first,first,Decision(kind,detail.id,checks=listOf(initialClaim)))
      assertEquals(kind,"active",proof.checklist(app).getJSONObject(0).getString("state"))
      assertTrue(proof.stableReadScope(app,panels(),panels()))
      assertEquals(listOf(1),proof.review().missing)
    }
  }

  @Test fun crossingToAnotherAppCanStillCheckTheOneWeAreLeaving(){
    val other=TargetApp("second.demo","Second")
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,"Read now"),TaskEvidence.Item(other,"Open",opening=true)))
    proof.observe(app,first)
    proof.acceptDecision(app,first,first,Decision("open",2,checks=listOf(initialClaim)))
    assertEquals(listOf(2),proof.review().missing)
  }

  @Test fun repeatedRejectedStepsOfferOneBoundedFreshChoiceNeverAnImplicitGesture(){
    for(main in listOf(true,false)){
      val proof=task()
      val trail=PageProgress()
      val view=panels()
      val next=view.copy(nodes=view.nodes.map{it.copy(id=it.id+100)})
      fun fail(raw:String)=runCatching{decide(proof,main,view,trail){raw}}.exceptionOrNull()
      assertTrue(trail.repair(fail("""{"type":"scroll","id":17,"amount":"fine"}""")))
      assertTrue(trail.repair(fail("""{"type":"scroll","id":17,"direction":"left"}""")))
      val step=decide(proof,main,next,trail){state->
        assertEquals(AgentContext.MAX_REPLANS-2,state.getInt("replansLeft"))
        val rows=state.getJSONArray("scrollChoices")
        assertEquals(3,rows.length())
        assertEquals("""{"pickScroll":"right-117"}""",rows.getJSONArray(0).getJSONObject(2).toString())
        rows.getJSONArray(0).getJSONObject(2).toString()
      }
      assertEquals(Decision("scroll",117),step)
      assertTrue(VisibleNavigation.allowed(next,step,goal))
      trail.progressed(step)
      assertFalse(trail.simpleScroll())
      assertTrue(fail("""{"pickScroll":"right-17"}""") is PageProgress.Rejected)
    }
  }

  @Test fun compactChoiceCannotBeReusedOrExtendedAndNeverOutlivesItsBudget(){
    for(raw in listOf("""{"pickScroll":"right-17"}""","""{"pickScroll":"left-76"}""",
        """{"pickScroll":"right-76","amount":"small"}""","""{"pickScroll":"right-76","type":"tap","id":76}""")){
      val proof=task()
      val trail=PageProgress()
      repeat(2){
        val bad=runCatching{decide(proof,false,panels(),trail){"""{"type":"scroll","id":-4}"""}}.exceptionOrNull()
        assertTrue(trail.repair(bad))
      }
      val updated=panels().copy(nodes=listOf(hours.copy(id=76)))
      val failure=runCatching{decide(proof,false,updated,trail){raw}}.exceptionOrNull()
      assertTrue(failure is PageProgress.Rejected)
      assertFalse(trail.repair(failure))
      val hidden=updated.copy(hasEditor=true)
      decide(proof,false,hidden,trail){state->
        assertFalse(state.has("scrollChoices"))
        """{"type":"wait"}"""
      }
    }
  }

  @Test fun nativeColumnsRequireTheTwoActualValuesAndValidatedMovementOnTheChosenList(){
    for(main in listOf(false,true)){
      val proof=task()
      val trail=PageProgress()
      val first=panels()
      val next=panels(6)
      fun answer(text:String)=Decision("done",value=text,
        checks=listOf("1 PM","8 PM").map{TaskEvidence.Claim(1,it)})
      val done=answer("13:00 50°，20:00 42°")
      val shift=decide(proof,main,first,trail){state->
        val data=state.getJSONObject("columnReadings")
        assertEquals("""["20:00"]""",data.getJSONArray("missing").toString())
        assertEquals("""[["13:00","1 PM",["50°"]]]""",data.getJSONArray("readings").toString())
        """{"type":"scroll","id":17}"""
      }
      proof.acceptDecision(app,first,first,done.copy(checks=done.checks.take(1)),points=trail.points)
      assertEquals(0,proof.count)
      proof.acceptDecision(app,first,first,shift,points=trail.points)
      trail.progressed(first,shift,next)
      decide(proof,main,next,trail){state->
        val data=state.getJSONObject("columnReadings")
        assertEquals(0,data.getJSONArray("missing").length())
        assertEquals(2,data.getJSONArray("readings").length())
        """{"type":"wait"}"""
      }
      for(bad in listOf(done.copy(checks=done.checks.take(1)),done.copy(checks=done.checks.takeLast(1)),
          answer("13:00 42°，20:00 50°"),answer("13:00 50°"),answer("13:00 50%，20:00 42°"))){
        proof.acceptDecision(app,next,next,bad,points=trail.points)
        assertEquals(0,proof.count)
      }
      proof.acceptDecision(app,next,next,done,points=trail.points)
      assertEquals(1,proof.count)
    }
  }

  @Test fun repeatedUnitsThinSpacesAndMidnightBelongToTheSameCompleteColumnOnly(){
    val objective="Read 11 PM and 12 AM"
    val task=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,objective)));observe(app,first)}
    val base=panels()
    val values=base.positions.map{when(it.text){
      "1 PM"->it.copy(text="11\u2009PM")
      "2 PM"->it.copy(text="12\u2009AM")
      else->it
    }}+ScreenLine("15%",35,184,95,211)+ScreenLine("20%",125,184,185,211)
    val both=base.copy(positions=values,text=values.map{it.text}.distinct())
    val trail=PageProgress()
    fun prepare(page:ObservedPage,missing:Int){
      decide(task,false,page,trail){state->
        assertEquals(missing,state.getJSONObject("columnReadings").getJSONArray("missing").length())
        """{"type":"wait"}"""
      }
    }
    val labels=listOf("11 PM","12 AM").map{TaskEvidence.Claim(1,it)}
    fun answer(text:String)=Decision("done",value=text,checks=labels)
    val good=answer("23:00 50° 15%，00:00 50° 20%")
    val clipped=both.copy(positions=values.map{if(it.text=="12\u2009AM")it.copy(right=580) else it})
    prepare(clipped,1)
    task.acceptDecision(app,clipped,clipped,good,points=trail.points)
    assertEquals(0,task.count)
    prepare(both,0)
    task.acceptDecision(app,both,both,answer("11 PM 50° 20%，12 AM 50° 15%"),points=trail.points)
    assertEquals(0,task.count)
    task.acceptDecision(app,both,both,good,points=trail.points)
    assertEquals(1,task.count)
  }

  @Test fun aChangedWindowUnconfirmedShiftOrDifferentAxisNeverCarriesAReadout(){
    val first=panels()
    val next=panels(6)
    for((id,after) in listOf(hours.id to first,hours.id to next.copy(window=8),days.id to next,
      hours.id to next.copy(selectedTabs=setOf("another")))){
      val trail=PageProgress()
      val proof=task()
      val scroll=decide(proof,false,first,trail){"""{"type":"scroll","id":$id}"""}
      proof.acceptDecision(app,first,first,scroll,points=trail.points)
      trail.progressed(first,scroll,after)
      decide(proof,false,next,trail){state->
        assertEquals("""["13:00"]""",state.getJSONObject("columnReadings").getJSONArray("missing").toString())
        """{"type":"wait"}"""
      }
    }
  }

  @Test fun aCitedTapKeepsBothHorizontalListsAndTheOuterScrollAvailableOnEitherDisplay(){
    for(main in listOf(true,false)){
      val proof=task()
      val trail=PageProgress()
      val tap=decide(proof,main,first,trail){"""{"type":"tap","id":6,"checks":[{"step":1,"quote":"49°"}]}"""}
      assertEquals(Decision("tap",6),tap)
      proof.acceptDecision(app,first,first,tap)
      val next=panels()
      assertTrue(proof.stableReadScope(app,next,next))
      val scroll=decide(proof,main,next,trail){state->
        val areas=state.getJSONArray("scrollAreas")
        assertEquals(3,areas.length())
        val target=areas.getJSONObject(0)
        assertEquals("Hourly",target.getJSONArray("above").getString(0))
        assertEquals("""["50°","1 PM"]""",target.getJSONArray("columns").getJSONArray(0).toString())
        assertEquals(23,areas.getJSONObject(1).getJSONObject("directions").getInt("right"))
        assertEquals(12,areas.getJSONObject(2).getJSONObject("directions").getInt("down"))
        JSONObject().put("type","scroll").put("id",target.getJSONObject("directions").getInt("right")).toString()
      }
      assertEquals(Decision("scroll",hours.id),scroll)
      assertTrue(VisibleNavigation.allowed(next,scroll,goal))
      val moved=panels(6)
      assertTrue(ScrollRegion.detectMove(next,moved,hours))
      assertFalse(ScrollRegion.detectMove(next,moved,days))
      trail.progressed(next,scroll,moved)
      assertEquals(listOf(1),proof.review().missing)
      decide(proof,main,moved,trail){input->
        assertEquals("""["50°","1 PM"]""",input.getJSONArray("priorColumns").getJSONArray(0).toString())
        assertEquals("""["42°","8 PM"]""",input.getJSONArray("scrollAreas").getJSONObject(0)
          .getJSONArray("columns").getJSONArray(1).toString())
        """{"type":"wait"}"""
      }
    }
  }
}
