package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PublicPostFrameTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在网上和 X 上查 Ardia 更新了什么"
  private val search=Control(1,"Search X","ImageButton","search_button",false,"0 0 50 50","tap")
  private val page=ObservedPage(app.packageId,10,listOf(search),listOf("For you","Search X"),
    headings=setOf("For you"),viewport=listOf(0,0,360,600))
  private val numbers="1234567890123456789"
  private fun read(vararg lines:String)=ScreenReading(360,600,lines.mapIndexed{i,t->ScreenLine(t,15,100+i*42,350,140+i*42)})
  private val guarded=read("https://x.com/Acme/status/$numbers","local-only sample")

  @Test fun staticWindowCannotTransferItsRecheckToAnotherScreenFrameOrPrivatePage(){
    val sample=WindowRecheck(4,80,page,goal)
    assertTrue(sample.matches(4,80,page.copy()))
    assertFalse(sample.matches(0,80,page))
    assertFalse(sample.matches(5,80,page))
    assertFalse(sample.matches(4,81,page))
    assertFalse(sample.matches(4,80,null))
    for(changed in listOf(page.copy(app="other"),page.copy(window=12),page.copy(blocked=true),
      page.copy(viewport=listOf(0,0,640,360)),page.copy(hasDraft=true),page.copy(hasEditor=true),
      page.copy(text=page.text+"Log in"),page.copy(text=page.text+numbers),page.copy(headings=setOf("Messages")))){
      assertFalse(sample.matches(4,80,changed))
    }
    assertFalse(WindowRecheck(0,80,page,goal).matches(0,80,page))
    assertFalse(WindowRecheck(4,80,page,"给 Ardia 发消息").matches(4,80,page))
    val ordinary=page.copy(app="example.reader")
    val local=WindowRecheck(4,80,ordinary,null)
    assertTrue(local.matches(4,80,ordinary))
    assertFalse(local.matches(4,80,ordinary.copy(text=listOf(numbers))))
    val checked=PublicPostFrame.inspect(ordinary,null,read("Visible row"),image=false,recheck=true)
    assertNull(checked.reading)
    assertNull(checked.image(Any()))
  }

  @Test fun aNumberIsNeverDeclaredPublicAndNoPartOfTheVisualChannelEscapes(){
    for(image in listOf(false,true))for(recheck in listOf(false,true)){
      val choice=PublicPostFrame.inspect(page,goal,guarded,image,recheck)
      assertTrue(guarded.privateImage)
      assertNull(choice.blocked)
      assertTrue(choice.nativeOnly)
      assertNull(choice.reading)
      assertNull(choice.image(Any()))
      assertEquals(FrameProtection.IMAGE,FrameProtection.block(guarded,true))
    }
    val clear=read("Result")
    val original=PublicPostFrame.inspect(page,goal,clear,true)
    assertSame(clear,original.reading)
    assertNotNull(original.image(Any()))
    assertFalse(original.nativeOnly)
    assertNull(PublicPostFrame.inspect(page,goal,clear,false).image(Any()))
    assertNull(PublicPostFrame.inspect(page,goal,clear,false,true).image(Any()))
    assertEquals(FrameProtection.IMAGE,PublicPostFrame.inspect(page,null,guarded,true).blocked)
    assertEquals(FrameProtection.UNAVAILABLE,PublicPostFrame.inspect(page,goal,null,true).blocked)
  }

  @Test fun anUnrelatedTaskKeepsItsExistingGrantsAndCannotInheritThePostException(){
    val ordinary=page.copy(app="org.example.clock")
    val request=PublicPostFrame.inspect(ordinary,null,null,true)
    assertNotNull(request.image(Any())) // Optional OCR can be absent outside a protected-post check.
    assertTrue(PublicPostFrame.inspect(ordinary,null,guarded,false).reading?.privateImage==true)
    assertNull(PublicPostFrame.inspect(ordinary,null,guarded,false).image(Any()))
    assertEquals(FrameProtection.IMAGE,PublicPostFrame.inspect(ordinary,null,guarded,true).blocked)
    assertEquals(FrameProtection.IMAGE,PublicPostFrame.inspect(ordinary,null,guarded,false,true).blocked)
    assertNull(PublicPostFrame.inspect(ordinary,null,read("Result"),false,true).image(Any()))
    assertFalse(PublicPostFrame.Retry().begin(ordinary,goal))
  }

  @Test fun realPlannerCanStillUseOnlyCurrentPublicSearchRoutesOnBothDisplays(){
    for(foreground in listOf(false,true)){
      val choice=PublicPostFrame.inspect(page,goal,guarded,true)
      val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)))}
      val trail=PageProgress()
      if(!foreground)trail.appSearch.prepare(page,goal){true}
      val planner=AgentPlanner(exchange={wire->
        val state=JSONObject(wire.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertFalse(state.getBoolean("allowImage"))
        assertFalse(state.has("ocr") || state.has("ocrComplete") || state.has("size"))
        assertFalse(wire.toString().contains(numbers) || wire.toString().contains("local-only sample"))
        assertTrue(state.getBoolean("publicSearch"))
        assertEquals(!foreground,state.getJSONObject("searchProgress").optBoolean("appSearch"))
        assertEquals(1,state.getJSONArray("controls").getJSONObject(0).getInt("id"))
        val reply=if(foreground)"""{"type":"tap","id":1}""" else """{"type":"search","value":"Ardia release"}"""
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",reply))))
      })
      val d=planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,page,emptyList(),
        !choice.nativeOnly,null,requirements=proof.requirements(listOf(app)),foreground=foreground,
        reading=choice.reading,trail=trail)
      if(foreground)assertTrue(VisibleNavigation.allowed(page,d,goal))
      else assertTrue(trail.appSearch.permits(page,goal,d.value))
      assertTrue(proof.awaitingPost(app))
    }
  }

  @Test fun noFallbackForPrivateOrUnverifiedTrees(){
    for(unsafe in listOf(page.copy(app="other"),page.copy(window=-1),page.copy(blocked=true),
      page.copy(hasDraft=true),page.copy(hasEditor=true),page.copy(idleReply=true),page.copy(headings=emptySet()),
      page.copy(nodes=emptyList()),page.copy(selectedTabs=setOf("Messages")),page.copy(headings=setOf("Inbox")),
      page.copy(text=page.text+"Direct messages"),page.copy(text=page.text+"登录"),page.copy(text=page.text+numbers),
      page.copy(text=page.text+"private@example.org"),page.copy(text=page.text+"138 0000 0000"),
      page.copy(nodes=listOf(search.copy(detail="验证码"))),page.copy(positions=listOf(ScreenLine(numbers,0,1,30,4))),
      page.copy(rows=listOf(listOf("仅关注者"))),page.copy(nodes=listOf(search.copy(kind="search",context="private"))))){
      assertFalse(PublicPostFrame.native(unsafe,goal))
      assertNotNull(PublicPostFrame.inspect(unsafe,goal,guarded,false).blocked)
      assertNotNull(PublicPostFrame.inspect(unsafe,goal,guarded,true).blocked)
      assertNotNull(PublicPostFrame.inspect(unsafe,goal,guarded,false,true).blocked)
      assertFalse(PublicPostFrame.Retry().begin(unsafe,goal))
    }
    assertFalse(PublicPostFrame.native(page,"帮我打开私信"))
    assertFalse(PublicPostFrame.native(page,"给 Ardia 发消息"))
    assertTrue(PublicPostFrame.native(page.copy(headings=setOf("Search results for Ardia"),nodes=emptyList()),goal))
  }

  @Test fun lookOnANativeOnlyReadUsesTheBoundedRepairWithoutAnImage(){
    val choice=PublicPostFrame.inspect(page,goal,guarded,true)
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)))}
    val trail=PageProgress()
    var count=0
    val planner=AgentPlanner{wire->
      val state=JSONObject(wire.getJSONArray("messages").getJSONObject(1).getString("content"))
      assertFalse(state.getBoolean("allowImage"))
      assertFalse(state.has("ocr") || wire.toString().contains(numbers))
      val reply=if(count++==0)"""{"type":"look"}""" else """{"type":"tap","id":1}"""
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",reply))))
    }
    fun decide()=planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,page,emptyList(),
      !choice.nativeOnly,null,requirements=proof.requirements(listOf(app)),reading=choice.reading,trail=trail)
    val failed=assertThrows(PageProgress.Rejected::class.java){decide()}
    assertEquals(PageProgress.Issue.KIND,failed.issue)
    assertTrue(trail.repair(failed))
    assertFalse(trail.repair(failed))
    assertEquals("tap",decide().type)
    assertEquals(2,count)
  }

  @Test fun captionsAlwaysStopTheCurrentFrameAndLocalChecksCannotLoop(){
    val retry=PublicPostFrame.Retry()
    assertFalse(retry.begin(page,null))
    assertTrue(retry.begin(page,goal))
    assertFalse(retry.begin(page,goal))
    assertFalse(retry.begin(page.copy(window=11),goal))
    for(image in listOf(false,true))for(recheck in listOf(false,true)){
      val choice=PublicPostFrame.inspect(page,goal,read(numbers,"验证码"),image,recheck)
      assertEquals(FrameProtection.CAPTION,choice.blocked)
      assertNull(choice.reading)
      assertNull(choice.image(Any()))
    }
    for(value in listOf("Pay with credit card","Log in","Direct messages","受保护","支付","安全验证")){
      assertNotNull(PublicPostFrame.inspect(page,goal,read(value,numbers),false).blocked)
    }
    for(input in listOf(null,read(" "),guarded.copy(complete=false),read("passcode"),read("私信"))){
      assertNotNull(PublicPostFrame.inspect(page,goal,input,false,true).blocked)
    }
  }

  @Test fun aCurrentInboxOrLoginTitleStopsEvenATextOnlyReadWithoutOcr(){
    val tab=Control(9,"Messages","Tab","nav_messages",false,"20 560 90 600","tap")
    val feed=page.copy(nodes=listOf(search,tab),text=page.text+tab.label)
    assertTrue(PublicPostFrame.native(feed,goal))
    for(restricted in listOf(feed.copy(nodes=listOf(search,tab.copy(selected=true))),
      page.copy(headings=setOf("登录")),page.copy(selectedTabs=setOf("私信")),page.copy(blocked=true))){
      assertEquals(FrameProtection.CAPTION,PublicPostFrame.inspect(restricted,goal,null,false).blocked)
      assertEquals(FrameProtection.CAPTION,PublicPostFrame.inspect(restricted,goal,read("unrelated"),true).blocked)
      assertFalse(PublicPostFrame.Retry().begin(restricted,goal))
    }
  }
}
