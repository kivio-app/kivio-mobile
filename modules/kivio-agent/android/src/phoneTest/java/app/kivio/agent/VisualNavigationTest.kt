package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class VisualNavigationTest {
  private val app=TargetApp("example.library","Library")
  private val goal="在应用里搜索 Northwind，查看对应专辑"
  private val page=ObservedPage(app.packageId,21,emptyList(),listOf("今日推荐"),viewport=listOf(0,0,720,1280))
  private val search=ScreenLine("Search",50,130,194,181)
  private val reading=ScreenReading(720,1280,listOf(search))
  private val menu=Control(7,"Menu","Button","menu",false,"32 40 108 114","tap")
  private val gap="已打开搜索页，但目前没有可用的搜索框控件，还未搜索或播放歌曲。"
  private val select=JSONObject("""{"type":"visualTap","ref":1}""")
  private val icon=JSONObject("""{"type":"visualTap","searchIcon":[750,250]}""")

  private class Model(val answer:JSONObject) {
    lateinit var state:JSONObject
    lateinit var rule:String
    val images=mutableListOf<Boolean>()
    val planner=AgentPlanner{body->
      val messages=body.getJSONArray("messages")
      rule=messages.getJSONObject(0).getString("content")
      state=JSONObject(messages.getJSONObject(1).getString("content"))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",
        JSONObject().put("content",answer.toString()))))
    }
  }
  private fun ask(reason:String?,value:String=gap)=
    Model(JSONObject().put("type","ask").put("reason",reason).put("value",value))
  private fun decide(model:Model,trail:PageProgress,here:ObservedPage=page,look:Boolean=true,
                     main:Boolean=false,ocr:ScreenReading?=null)=
    model.planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,here,emptyList(),look,null,
      requirements=JSONArray().put(JSONObject().put("app",1).put("step",1).put("goal",goal)),
      foreground=main,reading=ocr,trail=trail,visual=VisualNavigation.offer(here,ocr,goal),
      onObservation={model.images.add(it)})

  @Test fun aMissingControlOnANonemptyScreenCanRequestOneNewImageWithoutChangingTheGoal(){
    for(main in listOf(true,false))for(reason in listOf(null,"user","missing_control","not_found")){
      val trail=PageProgress()
      val model=ask(reason)
      val step=decide(model,trail,main=main)
      assertEquals(PageProgress.CONTROL_GAP,step.reason)
      assertTrue(model.rule.contains("missing_control"))
      assertEquals(listOf(false),model.images)
      assertTrue(model.state.getBoolean("allowImage"))
      assertTrue(trail.recoverWithImage(step,true))
      val retry=ask(reason)
      val again=decide(retry,trail,main=main)
      assertEquals(goal,retry.state.getString("goal"))
      assertTrue(retry.state.getJSONArray("pastPages").toString().contains("unresolved"))
      assertEquals(AgentContext.MAX_REPLANS-1,retry.state.getInt("replansLeft"))
      assertFalse(trail.recoverWithImage(again,true))
      assertFalse(trail.reconsider(again))
      trail.progressed(Decision("tap",7))
      assertTrue(trail.recoverWithImage(decide(ask(reason),trail,main=main),true))
    }
  }

  @Test fun aConcreteAlternativeIsReofferedOnceWithoutActingOnTheQuestion(){
    val trail=PageProgress()
    val here=page.copy(nodes=listOf(menu))
    val step=decide(ask("missing_control"),trail,here,look=false)
    assertFalse(trail.recoverWithImage(step,true))
    assertTrue(trail.reconsider(step))
    val next=ask("missing_control")
    assertFalse(trail.reconsider(decide(next,trail,here,look=false)))
    assertEquals("[7]",next.state.getJSONArray("readOptions").toString())
  }

  @Test fun recoveryCannotOverrideTheUserPrivacyOrAnExhaustedBudget(){
    for(model in listOf(ask("user","请选择哪一个版本？"),ask("auth"),ask("restricted"),ask("other"),
        ask("user",gap+"请提供用户名"),ask("missing_control","请先登录后授权"),
        ask("not_found","请输入验证码"),ask("user","没有看到按钮，请接管"))){
      val trail=PageProgress()
      assertFalse(trail.recoverWithImage(decide(model,trail),true))
    }
    for(p in listOf(page.copy(hasDraft=true),page.copy(hasEditor=true),page.copy(text=listOf("1234567890123456")))){
      val trail=PageProgress()
      assertFalse(trail.recoverWithImage(decide(ask("missing_control"),trail,p),true))
    }
    val trail=PageProgress()
    val step=decide(ask("missing_control"),trail)
    assertFalse(trail.recoverWithImage(step,false))
    trail.answeredImage(trail.fingerprint(byteArrayOf(2)))
    assertFalse(trail.recoverWithImage(decide(ask("missing_control"),trail),true))
    trail.progressed(Decision("tap",7))
    repeat(AgentContext.MAX_REPLANS){assertTrue(trail.retry())}
    assertFalse(trail.recoverWithImage(decide(ask("missing_control"),trail),true))
  }

  @Test fun ocrAloneNeverOffersOrAcceptsAPixelAction(){
    for(main in listOf(true,false))for(look in listOf(true,false)){
      val model=Model(select)
      val error=runCatching{decide(model,PageProgress(),look=look,main=main,ocr=reading)}.exceptionOrNull()
      assertEquals(PageProgress.Issue.KIND,(error as PageProgress.Rejected).issue)
      assertFalse(model.rule.contains("visualTap"))
      assertFalse(model.state.has("visualTargets"))
      assertFalse(model.state.has("searchIcon"))
      assertTrue(model.state.has("ocr"))
      assertEquals(listOf(false),model.images)
    }
  }

  @Test fun visualReferencesAreBoundToTheOriginalObservationAndGoal(){
    val original=page.copy(nodes=listOf(menu))
    val offer=VisualNavigation.offer(original,reading,goal)!!
    assertTrue(offer.matches(original,reading,goal))
    assertTrue(offer.matches(page,reading,goal))
    assertFalse(offer.matches(page.copy(text=listOf("another")),reading,goal))
    assertFalse(offer.matches(page.copy(window=23),reading,goal))
    assertFalse(offer.matches(original,reading.copy(),goal))
    assertFalse(offer.matches(original,reading,"Another task"))
    val revised=guidedPrompt(goal,"改成另一个专辑")
    assertFalse(offer.matches(original,reading,revised))
    assertNotNull(VisualNavigation.offer(original,reading,revised))
    assertNull(VisualNavigation.offer(original,reading,guidedPrompt(goal,"从聊天记录查找")))
    val json=JSONObject().also(offer::attach)
    val entry=json.getJSONArray("visualTargets").getJSONObject(0)
    assertEquals("Search",entry.getString("text"))
    assertEquals("[50,130,194,181]",entry.getJSONArray("bounds").toString())
    val target=offer.select(select)!!
    assertEquals(122,target.x)
    assertEquals(155,target.y)
    assertTrue(target.search)
    assertFalse(target.icon)
    assertEquals(-1,target.step.id)
    for(raw in listOf("""{"type":"visualTap","ref":7}""","""{"type":"visualTap","ref":"1"}""",
        """{"type":"visualTap","ref":1,"value":"post"}""","""{"type":"tap","ref":1}""",
        """{"type":"visualTap","x":122,"y":155}""","""{"type":"visualTap","id":1}"""))
      assertNull(raw,offer.select(JSONObject(raw)))
  }

  @Test fun sensitiveOrUnboundedObservationsCannotSupplyTargets(){
    for(here in listOf(page.copy(window=-1),page.copy(viewport=emptyList()),page.copy(viewport=listOf(0,0,800,1300)),
        page.copy(app=MessageChannel.QQ.packageId),page.copy(blocked=true),page.copy(hasEditor=true),
        page.copy(idleReply=true),page.copy(hasDraft=true),page.copy(nodes=listOf(menu.copy(kind="search"))),
        page.copy(text=listOf("登录")),page.copy(nodes=listOf(menu.copy(context="draft")))))
      assertNull(VisualNavigation.offer(here,reading,goal))
    for(ocr in listOf(null,reading.copy(complete=false),reading.copy(width=0),
        reading.copy(lines=listOf(search,search.copy(text="支付密码"))),reading.copy(lines=listOf(search.copy(text="1234567890123456")))))
      assertNull(VisualNavigation.offer(page,ocr,goal))
    assertNull(VisualNavigation.offer(page,reading,"搜索我的聊天记录"))
  }

  @Test fun noAmbiguousOccludedOrActionableNativeLabelCanBecomeACoordinate(){
    fun choice(vararg lines:ScreenLine,here:ObservedPage=page)=
      VisualNavigation.offer(here,reading.copy(lines=lines.toList()),goal)?.select(select)
    assertNull(choice(search,search.copy(text="SEARCH",top=350,bottom=420)))
    assertNull(choice(search,search.copy(text="Ad",left=180,right=210)))
    assertNull(choice(search,here=page.copy(nodes=listOf(menu.copy(bounds="50 100 520 220")))))
    assertNull(choice(search,here=page.copy(nodes=listOf(menu.copy(bounds="bad")))))
    assertNull(choice(search,here=page.copy(excludedHits=listOf(search.copy(text="")))))
    assertNull(VisualNavigation.offer(page.copy(excludedHits=listOf(ScreenLine("",500,300,550,400))),
      reading,goal)!!.select(icon))
    assertNull(choice(search,here=page.copy(headings=setOf("Search"))))
    assertNull(choice(search.copy(text="Send")))
    assertNull(choice(search.copy(text="搜索 付款")))
    assertNull(choice(search.copy(left=-5)))
    assertNotNull(choice(search.copy(text="搜索你想看的内容")))
    assertNotNull(choice(search.copy(text="菜单")))
  }

  @Test fun iconCoordinatesRequireTheCorrectScaleAndAnIndependentUnambiguousAnswer(){
    val offer=VisualNavigation.offer(page,reading,goal)!!
    val target=offer.select(icon)!!
    assertEquals(540,target.x)
    assertEquals(320,target.y)
    assertTrue(target.icon && target.search)
    for(point in listOf("[0,1]","[999,1]","[2000,250]","[true,300]","[500]","[200,300,400]",
        "[500.5,200]","[160,120]","[\"200\",300]"))
      assertNull(point,offer.select(JSONObject().put("type","visualTap").put("searchIcon",JSONArray(point))))
    assertTrue(VisualNavigation.confirmedIcon(JSONObject("""{"role":"search"}""")))
    for(raw in listOf("""{"role":"none"}""","""{"role":"search","type":"tap"}""","""{"role":"magnifier"}""","{}"))
      assertFalse(VisualNavigation.confirmedIcon(JSONObject(raw)))
  }

  @Test fun aGestureIsSpentEvenWhenItsEffectIsUnknown(){
    val attempts=VisualAttempts()
    val offer=VisualNavigation.offer(page,reading,goal)!!
    val target=offer.select(select)!!
    assertTrue(attempts.accepts(page,page.copy(),true,true))
    assertFalse(attempts.accepts(page,page,false,true))
    assertFalse(attempts.accepts(page,page,true,false))
    for(now in listOf(page.copy(window=22),page.copy(nodes=listOf(menu)),page.copy(app="other"),
        page.copy(text=listOf("Something else")),page.copy(blocked=true),page.copy(hasDraft=true)))
      assertFalse(attempts.accepts(page,now,true,true))
    assertTrue(attempts.claim(page,target))
    assertFalse(attempts.available(page,target))
    assertFalse(attempts.claim(page,offer.select(icon)!!))
    assertFalse(PageDispatch.UNKNOWN.showGesture)
    assertTrue(attempts.claim(page,VisualNavigation.Target(search.copy(text="Menu"),false)))
    assertTrue(attempts.claim(page,VisualNavigation.Target(search.copy(text="Home"),false)))
  }

  @Test fun onlyTheResultMayCompleteTheReadAfterAVisualTap(){
    val target=VisualNavigation.offer(page,reading,goal)!!.select(select)!!
    val d=Decision("visualTap",visual=target)
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,page)}
    assertTrue(proof.stableReadScope(app,page,page))
    proof.record(app,page)
    proof.acceptDecision(app,page,page,d)
    assertEquals(listOf(1),proof.review("").missing)
    val result=page.copy(text=listOf("Northwind · Album 12"))
    proof.observe(app,result)
    proof.acceptDecision(app,result,result,Decision("done",value=result.text.single(),
      checks=listOf(TaskEvidence.Claim(1,result.text.single()))))
    assertTrue(proof.review(result.text.single()).missing.isEmpty())
  }

  @Test fun replanningDistinguishesAnUnsentTapFromAnUnconfirmedAttempt(){
    val target=VisualNavigation.offer(page,reading,goal)!!.select(select)!!
    for(attempted in listOf(true,false)){
      val trail=PageProgress()
      trail.add(JSONObject().put("visualTargets","not reusable"),"planned tap")
      if(attempted)assertTrue(trail.visualMiss()) else trail.discarded(Decision("visualTap",visual=target))
      val history=JSONObject().also(trail::include).getJSONArray("pastPages")
      assertEquals(1,history.length())
      assertTrue(history.getJSONObject(0).getBoolean("unresolved"))
      assertTrue(history.toString().contains(if(attempted)"do not repeat" else "not executed"))
      assertFalse(history.toString().contains("visualTargets"))
    }
  }
}
