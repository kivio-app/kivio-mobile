package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NavigationHintTest {
  private val app=TargetApp("example.library","Library")
  private val drawer=Control(1,"Menu","Button","menu",false,"5 4 95 45","tap")
  private val history=drawer.copy(id=54,label="History",key="history",role="TextView",bounds="30 80 200 145")
  private val first=ObservedPage(app.packageId,8,listOf(drawer),listOf("Menu"),viewport=listOf(0,0,600,800))
  private val second=first.copy(nodes=listOf(history),text=listOf("History"))
  private val goal="Read the last visit."
  private val pending=JSONArray().put(JSONObject().put("goal",goal).put("step",1).put("app",1))
  private val initial="""{"type":"tap","id":1,"thenTap":"History"}"""
  private val wait="""{"type":"wait"}"""
  private var calls=0
  private fun choose(trail:PageProgress,page:ObservedPage,reply:String,front:Boolean=false,
                     request:String=goal,reading:ScreenReading?=null,required:JSONArray=pending,
                     inspect:(String,JSONObject)->Unit={_,_->}):Decision {
    val plan=AgentPlanner{body->
      calls++
      val messages=body.getJSONArray("messages")
      inspect(messages.getJSONObject(0).getString("content"),JSONObject(messages.getJSONObject(1).getString("content")))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",reply))))
    }
    return plan.decide(JSONObject().put("model","test"),request,listOf(app),app,page,
      emptyList(),true,null,requirements=required,foreground=front,reading=reading,trail=trail)
  }
  @Test fun twoObservedTapsUseOneReplyAndOnlyTheCurrentIdOnEitherDisplay(){
    for(front in listOf(true,false)){
      calls=0
      val trail=PageProgress()
      val d=choose(trail,first,initial,front){prompt,_->assertTrue(prompt.contains("thenTap"))}
      assertEquals(Decision("tap",1),d)
      trail.progressed(first,d,second,true)
      val live=second.copy(nodes=listOf(history.copy(id=78)))
      val matched=choose(trail,live,wait,front)
      assertEquals(Decision("tap",78),matched)
      assertTrue(VisibleNavigation.allowed(live,matched,goal))
      assertEquals(1,calls)
      assertEquals("wait",choose(trail,live,wait,front).type)
      assertEquals(2,calls)
    }
  }
  @Test fun plannerAdvertisesOnlyAvailableControlsWithoutOmittingEvidence(){
    for(main in listOf(true,false)){
      choose(PageProgress(),first,wait,main){prompt,state->
        assertTrue("\"type\":\"tap\"" in prompt)
        for(kind in listOf("open","scroll","type"))assertFalse("\"type\":\"$kind\"" in prompt)
        assertEquals("Menu",state.getString("visibleText"))
      }
      val only=first.copy(nodes=listOf(drawer.copy(kind="down",role="ScrollView")))
      choose(PageProgress(),only,wait,main){prompt,_->
        assertTrue("\"type\":\"scroll\"" in prompt)
        assertFalse("\"type\":\"tap\"" in prompt)
        assertFalse("thenTap" in prompt)
      }
    }
  }
  @Test fun ambiguousPrivateAndStaleTargetsGoBackToTheModel(){
    val alternatives=listOf(second.copy(nodes=listOf(history,history.copy(id=55,inCollection=true))),
      second.copy(nodes=listOf(history.copy(selected=true))),second.copy(nodes=listOf(history.copy(role="Switch"))),
      second.copy(nodes=listOf(history.copy(inCollection=true))),second.copy(window=9),
      second.copy(viewport=listOf(0,10,600,800)),second.copy(hasDraft=true),second.copy(hasEditor=true),
      second.copy(text=listOf("passcode")),second.copy(text=listOf("12345678901234567")),
      second.copy(nodes=listOf(history.copy(key="buy_button"))),second.copy(searchFeedback=SearchFeedback.LOADING),
      second.copy(nodes=listOf(history.copy(bounds="0 40 220 45"))),second.copy(selectedTabs=setOf("Something else")))
    for(alt in alternatives){
      val trail=PageProgress()
      val d=choose(trail,first,initial)
      trail.progressed(first,d,second,true)
      assertEquals(alt.toString(),"wait",choose(trail,alt,wait).type)
    }
  }
  @Test fun noNewActionAfterInvalidationOrTaskChange(){
    for(case in 0..11){
      val trail=PageProgress()
      val start=if(case==0)first.copy(nodes=first.nodes+history) else first
      val d=choose(trail,start,initial)
      val after=if(case==1)second.copy(nodes=listOf(history,history.copy(id=91))) else second
      trail.progressed(start,if(case==2)d.copy() else d,after,case!=3)
      when(case){
        4->trail.clear()
        5->trail.discarded(d)
        6->trail.progressed(Decision("scroll"))
      }
      val next=when(case){7->trail.afterPause(Any());8->trail.anotherPage();else->trail}
      val read=if(case==11)ScreenReading(600,800,listOf(ScreenLine("12345678901234567",1,1,51,30))) else null
      assertEquals(case.toString(),"wait",choose(next,second,wait,case==9,if(case==10)"Another goal" else goal,read).type)
    }
  }
  @Test fun hintExpiresAndNeverTurnsFreeTextOrCoordinatesIntoActions(){
    var clock=0L
    val route=NavigationHint{clock}
    val original=Decision("tap",1)
    val scope=NavigationHint.Scope(goal,goal,1,false)
    for(value in listOf(null,42,"Submit","授权","删除","Settings now","Search","1 2","History\nSend",JSONArray())){
      route.offer(original,scope,value)
      assertFalse(route.observed(first,original,second))
    }
    route.offer(original,scope,"History")
    assertTrue(route.observed(first,original,second))
    clock=5_000_000_001L
    assertNull(route.take(scope,second,second.nodes))
  }
  @Test fun ocrCanOnlyDescribeAnAlreadyOfferedButtonWithoutAName(){
    val button=history.copy(label="",role="Button",key="ic_7")
    val page=second.copy(nodes=listOf(button))
    val line=ScreenLine("History",40,90,170,131)
    val frame=ScreenReading(600,800,listOf(line))
    choose(PageProgress(),page,wait,reading=frame){_,state->
      val menu=state.getJSONArray("controls")
      assertEquals(1,menu.length())
      val current=menu.getJSONObject(0)
      assertEquals("",current.getString("name"))
      assertEquals("History",current.getString("ocrLabel"))
      assertEquals(button.id,current.getInt("id"))
    }
    fun absent(observation:ObservedPage=page,seen:ScreenReading=frame){
      val nodes=ScreenReading.controls(observation.nodes,observation)
      NavigationHint.annotate(observation,seen,nodes)
      for(i in 0 until nodes.length())assertFalse(nodes.getJSONObject(i).has("ocrLabel"))
    }
    absent(second)
    absent(page.copy(nodes=listOf(button,button.copy(id=57))))
    absent(page.copy(nodes=listOf(button.copy(key=""))))
    absent(page.copy(nodes=listOf(button.copy(key="send_payment"))))
    absent(page.copy(positions=listOf(line.copy(text="Delete"))))
    absent(seen=frame.copy(width=601))
    absent(seen=frame.copy(complete=false))
    absent(seen=frame.copy(lines=listOf(line.copy(left=4))))
    absent(seen=frame.copy(lines=listOf(line,line.copy(top=155,bottom=177))))
    absent(seen=frame.copy(lines=listOf(line.copy(text="Submit"))))
    absent(seen=frame.copy(lines=listOf(line,line.copy(text="passcode",top=155,bottom=177))))
  }
}
