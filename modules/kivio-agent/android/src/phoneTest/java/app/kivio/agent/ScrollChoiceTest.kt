package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** The same planner and offers run on either display. No gesture or paid request here. */
class ScrollChoiceTest {
  private val list=Control(9,"","RecyclerView","items",false,"12 90 480 730","down")
  private val other=list.copy(id=17,bounds="490 90 840 730")
  private val up=list.copy(id=8,kind="up")
  private fun choose(response:String,controls:List<Control>,foreground:Boolean,posts:Boolean=false,
                     vision:Boolean=false,progress:PageProgress=PageProgress(),
                     text:List<String> = listOf("First results"),inspect:(String,JSONObject)->Unit={_,_->}):Decision{
    val app=if(posts)TargetApp("com.twitter.android","X") else TargetApp("test.catalog","Catalog")
    val goal=if(posts)"在 X 上查看 Mira 最近的公开帖子" else "Find a book published last year in the catalogue"
    val seen=ObservedPage(app.packageId,80,controls,text,viewport=listOf(0,0,850,780))
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)))}
    val planner=AgentPlanner{req->
      val state=JSONObject(req.getJSONArray("messages").getJSONObject(1).getString("content"))
      assertEquals(controls.size,state.getJSONArray("controls").length())
      assertEquals(goal,state.getString("goal"))
      val system=req.getJSONArray("messages").getJSONObject(0).getString("content")
      inspect(system,state)
      assertFalse("vertical lists have no chart actions",listOf("priorSamples","alignedX","ocrSample","计算器按键").any{it in system})
      if(state.has("scrollAreas"))assertTrue("down" in system && "up" in system)
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",response))))
    }
    return planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,seen,emptyList(),vision,
      null,trail=progress,requirements=proof.requirements(listOf(app)),foreground=foreground)
  }
  @Test fun theImageToolIsOfferedOnlyWhenTheCurrentObservationAllowsIt(){
    for(main in listOf(false,true))for(posts in listOf(false,true))for(enabled in listOf(false,true)){
      val step=choose(if(enabled)"""{"type":"look"}""" else """{"type":"scroll","id":9}""",listOf(list),main,posts,enabled){policy,state->
        assertEquals(enabled,state.getBoolean("allowImage"))
        assertEquals(enabled,"""{"type":"look"}""" in policy)
      }
      assertEquals(if(enabled)"look" else "scroll",step.type)
    }
  }

  @Test fun unavailableImageDoesNotDiscardTheGoalOrAutoDispatchAnotherAction(){
    for(main in listOf(false,true))for(posts in listOf(false,true)){
      val trail=PageProgress()
      val failure=runCatching{choose("""{"type":"look","value":"untrusted"}""",listOf(list),main,posts,progress=trail)}.exceptionOrNull()
      assertTrue(failure.toString(),failure is PageProgress.Rejected)
      assertTrue(trail.repair(failure))
      assertFalse(trail.repair(failure))
      val result=choose("""{"type":"scroll","direction":"down"}""",listOf(other),main,posts,progress=trail){_,state->
        val note=state.getJSONArray("pastPages").getJSONObject(0)
        assertTrue(note.getBoolean("unresolved"))
        assertTrue("not executed" in note.getString("step"))
        assertFalse("untrusted" in state.toString())
      }
      assertEquals(Decision("scroll",17),result)
    }
  }

  @Test fun aPrivateFrameCannotStartAReplanEvenWithAListAndAnOutstandingRead(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val failure=runCatching{
        choose("""{"type":"look"}""",listOf(list),main,vision=true,progress=trail,text=listOf("1234567890123456")){policy,state->
          assertFalse(state.getBoolean("allowImage"))
          assertFalse("""{"type":"look"}""" in policy)
        }
      }.exceptionOrNull()
      assertTrue(failure is IllegalArgumentException)
      assertFalse(trail.repair(failure))
    }
  }

  @Test fun aDirectionFromTheModelBindsOnlyToTheUniqueOfferedList(){
    for(main in listOf(false,true))for(posts in listOf(false,true)){
      val down="""{"type":"scroll","direction":"down"}"""
      val controls=listOf(list,up)
      assertEquals(Decision("scroll",9),choose(down,controls,main,posts))
      assertEquals(Decision("scroll",8),choose(down.replace("down","up"),controls,main,posts))
      assertEquals(Decision("scroll",17),choose("""{"type":"scroll","id":17}""",controls+other,main,posts))
    }
  }

  @Test fun noSilentRetargetingAcrossRegionsOrWhenAnArgumentIsStale(){
    val controls=listOf(list,other,up)
    for(response in listOf("""{"type":"scroll","direction":"down"}""","""{"type":"scroll","direction":"left"}""",
      """{"type":"scroll","direction":"up","id":9}""","""{"type":"scroll","id":99,"direction":"up"}""",
      """{"type":"scroll","id":null,"direction":"up"}""","""{"type":"scroll","direction":"up","x":100}""",
      """{"type":"scroll","direction":"up","amount":"fine"}""","""{"type":"scroll"}""")){
      val failure=runCatching{choose(response,controls,false)}.exceptionOrNull()
      assertTrue("$response produced $failure",failure is PageProgress.Rejected)
    }
  }
}
