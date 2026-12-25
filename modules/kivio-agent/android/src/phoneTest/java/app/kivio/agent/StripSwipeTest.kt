package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StripSwipeTest {
  private val app=TargetApp("read.only","Catalog")
  private val right=Control(2,"","HorizontalScrollView","series",false,"30 140 530 260","right",shortSwipe=true)
  private val left=right.copy(id=3,kind="left")
  private val strip=ScrollRegion.Strip(right.key,right.bounds,140,260,null,
    drawing=ScrollRegion.Drawing(200,0,500,120,true,true))
  private val page=ObservedPage(app.packageId,4,listOf(right,left),listOf("Schedule"),
    viewport=listOf(10,20,600,800),nativeStrips=listOf(strip))

  @Test fun coordinatesComeOnlyFromTheCurrentStripAndMoveOppositeToTheDesiredContent(){
    assertEquals(StripSwipe.Stroke(330,230,200),StripSwipe.resolve(page,right))
    assertEquals(StripSwipe.Stroke(230,330,200),StripSwipe.resolve(page,left))
    assertFalse(ScreenReading.controls(page.nodes).getJSONObject(0).has("smallScroll"))
    assertTrue(ScreenReading.controls(page.nodes,page).getJSONObject(0).getBoolean("smallScroll"))
    assertTrue(StripSwipe.settle>StripSwipe.duration)
  }

  @Test fun fineStepIsSmallerSlowerAndBoundToAnOfferedHorizontalRoute(){
    val normal=StripSwipe.resolve(page,right)!!
    val forward=StripSwipe.resolve(page,right,true)!!
    val back=StripSwipe.resolve(page,left,true)!!
    assertEquals(forward.start,back.end)
    assertEquals(forward.end,back.start)
    assertTrue(forward.start>forward.end && forward.start-forward.end<normal.start-normal.end)
    assertTrue(forward.millis>normal.millis && StripSwipe.settleFor(ScrollAmount.FINE)>forward.millis)
    assertNull(StripSwipe.path(listOf(30,140,430,260),page.viewport,"right",true))
    assertFalse(StripSwipe.fine(page.copy(blocked=true),right))
    assertFalse(StripSwipe.fine(page,right.copy(kind="up",granular=true)))
    val watch=LoopWatch()
    repeat(2){assertTrue(watch.accept(1,Decision("scroll",2,amount=ScrollAmount.SMALL),4))}
    assertFalse(watch.accept(1,Decision("scroll",2,amount=ScrollAmount.FINE),4))
  }

  @Test fun onlyAnObservedMoveOnThisCanvasCarriesTheLocalLabels(){
    val target=Decision("scroll",2,amount=ScrollAmount.FINE)
    val next=page.copy(nativeStrips=listOf(strip.copy(drawing=strip.drawing!!.copy(x=258))))
    fun packet(view:ObservedPage)=JSONObject().put("controls",ScreenReading.controls(view.nodes,view))
      .put("scrollAreas",ScrollRegion.describe(view,view.nodes,
        ScreenReading(600,800,listOf(ScreenLine("09 h 18°",143,166,233,198)))))
    fun proposed()=PageProgress().apply{beforeScroll(packet(page),page,2,ScrollAmount.FINE)}
    fun read(trail:PageProgress,view:ObservedPage)=packet(view).also{trail.includeColumns(it,view)}
    val path=proposed()
    assertFalse(read(path,page).has("priorSamples"))
    path.progressed(page,target,next)
    val state=read(path,next)
    val saved=state.getJSONObject("priorSamples")
    assertEquals(1,saved.getInt("area"))
    val row=saved.getJSONArray("recentFirst").getJSONObject(0)
    assertEquals("fine",row.getString("amount"))
    assertEquals("09 h 18°",row.getJSONArray("labels").getString(0))
    assertFalse(saved.toString().contains("143") || state.has("evidence") || state.has("priorColumns"))
    assertFalse(read(path.afterPause(Any()),next).has("priorSamples"))
    for(other in listOf(next.copy(window=76),next.copy(selectedTabs=setOf("New")),next.copy(blocked=true),
      next.copy(nodes=listOf(right.copy(key="second"))))){
      val trail=proposed().apply{progressed(page,target,next)}
      assertFalse(read(trail,other).has("priorSamples"))
    }
    assertFalse(read(proposed().apply{progressed(page,target,page)},page).has("priorSamples"))
    assertFalse(read(proposed().apply{discarded(target);progressed(page,target,next)},next).has("priorSamples"))
  }

  @Test fun fineCanBeRequestedOnEitherDisplayButNotInventedOnAnotherStrip(){
    for(main in listOf(true,false))for(enabled in listOf(true,false)){
      val planner=AgentPlanner{body->
        val state=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertEquals(enabled,state.getJSONArray("controls").getJSONObject(0).optBoolean("fineScroll"))
        val message=JSONObject().put("content","""{"type":"scroll","id":2,"amount":"fine"}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val view=page.copy(nodes=listOf(right.copy(shortSwipe=enabled)))
      val result=runCatching{planner.decide(JSONObject().put("model","test"),"Read the graph",listOf(app),
        app,view,emptyList(),false,null,foreground=main,trail=PageProgress())}
      if(enabled)assertEquals(Decision("scroll",2,amount=ScrollAmount.FINE),result.getOrThrow())
      else assertTrue(result.exceptionOrNull() is PageProgress.Rejected)
    }
  }

  @Test fun noInferenceFromPartialUnreliableOrInteractiveRegions(){
    for(node in listOf(right.copy(kind="up"),right.copy(role="SeekBar"),right.copy(granular=true),
        right.copy(shortSwipe=false),right.copy(id=6,key="other")))
      assertNull(StripSwipe.resolve(page.copy(nodes=listOf(node)),node))
    for(changed in listOf(page.copy(blocked=true),page.copy(hasDraft=true),page.copy(hasEditor=true),
        page.copy(viewport=listOf(40,20,600,800)),page.copy(nodes=listOf(left)),page.copy(nativeStrips=emptyList()),
        page.copy(nativeStrips=listOf(strip,strip)),page.copy(nativeStrips=listOf(strip.copy(top=45))),
        page.copy(nativeStrips=listOf(strip.copy(drawing=strip.drawing!!.copy(width=580)))),
        page.copy(nativeStrips=listOf(strip.copy(drawing=strip.drawing!!.copy(right=false)))))){
      assertNull(StripSwipe.resolve(changed,right))
    }
    assertNull(StripSwipe.path(listOf(80,90,87,300),page.viewport,"right"))
    assertNull(StripSwipe.path(listOf(80,90,480,300),page.viewport,"leftward"))
  }

  @Test fun modelChoosesAmountForTheOfferedDirectionAndMustRereadAfterwards(){
    for(main in listOf(true,false)){
      val planner=AgentPlanner{body->
        val content=JSONObject(body.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertTrue(content.getJSONArray("controls").getJSONObject(0).getBoolean("smallScroll"))
        val message=JSONObject().put("content","""{"type":"scroll","id":2,"amount":"small"}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      }
      val decision=planner.decide(JSONObject().put("model","test"),"Read the series",listOf(app),
        app,page,emptyList(),false,null,foreground=main)
      assertEquals(Decision("scroll",2,amount=ScrollAmount.SMALL),decision)
      assertFalse(page.changedSince(page,decision))
      val next=strip.copy(drawing=strip.drawing!!.copy(x=300))
      assertTrue(page.copy(nativeStrips=listOf(next)).changedSince(page,decision))
      assertFalse(page.copy(window=5,nativeStrips=listOf(next)).changedSince(page,decision))
    }
  }
}
