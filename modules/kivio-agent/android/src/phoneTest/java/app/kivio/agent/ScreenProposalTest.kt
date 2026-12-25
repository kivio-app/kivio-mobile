package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ScreenProposalTest {
  private val app=TargetApp("read.only","Catalog")
  private val outer=Control(101,"","ScrollView","page",false,"0 0 600 800","down")
  private val right=Control(102,"","HorizontalScrollView","series",false,"30 140 530 260","right",granular=true)
  private val left=right.copy(id=103,kind="left",granular=false)
  private val page=ObservedPage(app.packageId,4,listOf(outer,right,left),listOf("Schedule"),
    viewport=listOf(0,0,600,800))
  private fun choose(main:Boolean,here:ObservedPage,trail:PageProgress,
                     required:JSONArray=JSONArray(),reply:(String,JSONObject)->String):Decision{
    val planner=AgentPlanner{body->
      val requests=body.getJSONArray("messages")
      val raw=reply(requests.getJSONObject(0).getString("content"),JSONObject(requests.getJSONObject(1).getString("content")))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",raw))))
    }
    return planner.decide(JSONObject().put("model","test"),"Read the series",listOf(app),
      app,here,emptyList(),true,null,requirements=required,foreground=main,trail=trail)
  }

  @Test fun inlineExamplesUseValidNumericFieldsOnEitherDisplayAndBoundReads(){
    val bound=JSONArray().put(JSONObject().put("step",1).put("app",1).put("resolvedTarget",JSONObject().put("name","Sample")))
    for(required in listOf(JSONArray(),bound))for(main in listOf(true,false)){
      choose(main,page,PageProgress(),required){rules,state->
        assertFalse(state.has("scrollChoices"))
        val actions=Regex("""\{"type":[^\n{}]*(?:\{[^{}]*}[^\n{}]*)*}""").findAll(rules).map{it.value}.toList()
        assertTrue(actions.size>=3)
        for(raw in actions){
          val parsed=PlanWire.envelope(raw) as JSONObject
          if(parsed.has("id"))assertTrue(raw,parsed.opt("id") is Int)
          val check=parsed.optJSONArray("checks")?.getJSONObject(0)?:continue
          assertTrue(raw,check.opt("step") is Int)
          if(check.has("ref"))assertTrue(raw,check.opt("ref") is Int)
        }
        """{"type":"wait"}"""
      }
    }
  }

  @Test fun repairUsesTheCurrentDisplayDirectionsAndActualAmountsWithoutAddingAPreferredAction(){
    for(main in listOf(true,false)){
      val trail=PageProgress()
      val first=runCatching{choose(main,page,trail){_,state->
        assertFalse(state.has("scrollChoices"))
        """{"type":"scroll","id":102,"direction":"left"}"""
      }}.exceptionOrNull()
      assertTrue(first is PageProgress.Rejected)
      assertTrue(trail.repair(first))
      val updated=page.copy(nodes=page.nodes.map{it.copy(id=it.id+200)})
      val next=choose(main,updated,trail){policy,state->
        assertTrue("scrollChoices" in policy)
        assertEquals(AgentContext.MAX_REPLANS-1,state.getInt("replansLeft"))
        val menu=state.getJSONArray("scrollChoices")
        assertEquals(3,menu.length())
        val rows=(0 until menu.length()).map(menu::getJSONArray).associateBy{it.getString(1)}
        val action=rows.getValue("right").getJSONObject(2)
        assertEquals("scroll",action.getString("type"))
        assertEquals(302,action.getInt("id"))
        assertEquals(1,rows.getValue("right").getInt(0))
        assertEquals(2,rows.getValue("down").getInt(0))
        assertEquals(301,rows.getValue("down").getJSONObject(2).getInt("id"))
        assertEquals(303,rows.getValue("left").getJSONObject(2).getInt("id"))
        assertEquals("[\"page\"]",rows.getValue("left").getJSONArray(3).toString())
        assertEquals("[\"page\",\"small\",\"fine\"]",rows.getValue("right").getJSONArray(3).toString())
        action.put("amount","fine").toString()
      }
      assertEquals(Decision("scroll",302,amount=ScrollAmount.FINE),next)
      trail.progressed(next)
      choose(main,page,trail){_,state->
        assertFalse(state.has("scrollChoices"))
        assertFalse(state.getJSONArray("pastPages").toString().contains("302"))
        """{"type":"wait"}"""
      }
    }
  }

  @Test fun recoveryDoesNotAuthorizeMixedTextInvalidAmountsHiddenControlsOrStaleNumbers(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val failed=runCatching{choose(main,page,trail){_,_->"""try {"type":"scroll","id":102}"""}}.exceptionOrNull()
      assertTrue(trail.repair(failed))
      val other=page.copy(nodes=listOf(left))
      for(raw in listOf("""{"type":"scroll","id":102}""","""{"type":"scroll","id":103,"amount":"fine"}""")){
        val error=runCatching{choose(main,other,trail){_,state->
          val menu=state.getJSONArray("scrollChoices")
          assertEquals(1,menu.length())
          assertFalse("102" in menu.toString() || "fine" in menu.toString())
          raw
        }}.exceptionOrNull()
        assertTrue(error.toString(),error is PageProgress.Rejected)
      }
      for(view in listOf(page.copy(hasDraft=true),page.copy(hasEditor=true),page.copy(nodes=emptyList()))){
        choose(main,view,trail){_,state->
          assertFalse(state.has("scrollChoices"))
          """{"type":"wait"}"""
        }
      }
    }
  }
}
