package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AppReadingTest {
  private val scope=JSONArray(listOf("profile","","one")).toString()
  private val app="example.display"
  private val label="演练面板"
  private val apps=listOf(app to label,"example.other" to "不应上报")
  private val topic="series.hourly_temperature"
  private val first=GoalStep("phone",target=label,value="inspect",objective="核对从现在开始各小时的温度")
  private val plan=GoalPlan(listOf(first))
  private val now=1_800_000_000_000L
  private val path=listOf("tap","scroll_left","left")
  private fun sign(value:String)=if(value.endsWith(scope))"f".repeat(64) else "a".repeat(64)
  private fun empty()=MobileSkills.empty().put("scope",scope)
  private fun prepare(book:JSONObject,goal:GoalPlan=plan,subject:String=topic,packageId:String=app,v:Long=4L)=
    AppReading.prepare(book,goal,subject,packageId,v,::sign)
  private fun verified(book:JSONObject,id:String,goal:GoalPlan=plan,subject:String=topic,
                       packageId:String=app,steps:List<String> = path,at:Long=now):JSONObject{
    val read=checkNotNull(prepare(book,goal,subject,packageId))
    steps.forEach(read::step)
    val next=checkNotNull(MobileSkills.learn(book,MobileSkills.recipe(goal)))
    assertTrue(read.record(next,id,true,at))
    return next
  }
  private fun repeated(goal:GoalPlan=plan)=verified(verified(empty(),"first",goal),"second",goal)
  private fun hints(book:JSONObject,available:List<Pair<String,String>> = apps,at:Long=now)=
    AppReading.suggestions(book,available,{4L},at,::sign)
  private fun records(book:JSONObject)=book.getJSONArray("patterns").getJSONObject(0).getJSONObject(AppReading.FIELD)

  @Test fun oneReadAcceptsEquivalentWrappedOrNestedTopicsButHonorsARefusal(){
    val bare=first.json().put("topic",topic)
    for(raw in listOf(bare,JSONArray().put(bare),JSONObject().put("steps",JSONArray().put(bare)),
        JSONObject().put("topic",topic).put("plan",JSONArray().put(bare)))){
      val decoded=GoalPlan.decode(raw.toString())
      assertEquals(topic,decoded.readTopic)
      assertFalse(decoded.readTopicDeclined)
      assertFalse(decoded.encode().contains(topic))
    }
    val structured=JSONObject().put("kind","series").put("subject","hourly_temperature")
    val nested=JSONObject().put("steps",JSONArray().put(bare)).put("topic",structured)
    assertEquals(topic,GoalPlan.decode(nested.toString()).readTopic)
    for(value in listOf(false,"",JSONObject.NULL,"detail.different",structured.put("extra","ignored"))){
      val packet=JSONObject().put("steps",JSONArray().put(bare)).put("topic",value)
      val decoded=GoalPlan.decode(packet.toString())
      assertTrue(decoded.readTopicDeclined)
      assertNull(AppReading.prepare(empty(),decoded,decoded.readTopic,app,4,"显示三段公开读数",::sign))
    }
  }

  @Test fun missingMetadataAllowsOnlyTheSameLocalRequestAfterTwoVerifiedMoves(){
    val prompt="在演练面板核对今天09:00、12:00、15:00的读数"
    val single=GoalPlan.decode(first.json().toString())
    fun reading(book:JSONObject,request:String=prompt)=
      AppReading.prepare(book,single,single.readTopic,app,4,request,::sign)
    var book=empty()
    repeat(2){i->
      val record=reading(book)!!
      assertNull(record.hint(book,now))
      record.step("right")
      book=MobileSkills.learn(book,MobileSkills.recipe(single))!!
      assertTrue(record.record(book,"attempt-"+i,true,now))
    }
    book=JSONObject(book.toString())
    assertTrue(AppReading.ready(book,now))
    assertFalse(AppReading.canSuggest(book,now))
    assertNull(hints(book))
    assertFalse(book.toString().contains(prompt))
    assertEquals("right",reading(book)!!.hint(book,now)!!.getJSONArray("moves").getString(0))
    assertNull(reading(book,prompt+"并比较变化")!!.hint(book,now))
    assertNull(reading(book,prompt.replace("09:00","08:00"))!!.hint(book,now))
    assertNull(reading(book,"查看我的账号密码"))
    assertNull(reading(book,"仅限本次，不要记住"))
    assertNull(reading(book.put("auto",false)))
  }

  @Test fun plannerDatesDoNotTurnAnHourlyReadIntoAnIdentifier(){
    val request="用演练面板核对未来 24 小时的读数，取 17:00、22:00、04:00 三个时刻。"
    fun read(day:String)=AppReading.prepare(empty(),plan.copy(steps=listOf(first.copy(
      objective="核对 $day 17:00、22:00 和次日 04:00 的读数"))),"",app,4,request,::sign)
    assertNotNull(read("2028-02-29"))
    assertNull(read("2027-02-29"))
    assertNull(read("2028-02-291"))
    assertNull(read("12-2028-02-29"))
    assertNull(read("2028-02-29 编号 123456789"))
    assertNull(read("2028-02-29 不要记住"))
  }

  @Test fun aSingleReadDoesNotNeedAnArtificialSecondSkillStep(){
    val one=verified(empty(),"first")
    assertNull(hints(one))
    assertNull(prepare(one)!!.hint(one,now))
    val next=plan.copy(steps=listOf(first.copy(objective="分小时列出预报数值")))
    val two=verified(one,"second",next)
    val reopened=JSONObject(two.toString())
    assertEquals(0,reopened.getJSONArray("custom").length())
    assertEquals(1,hints(reopened)!!.length())
    val appHint=hints(reopened)!!.getJSONObject(0)
    assertEquals(setOf("app","kind"),appHint.keys().asSequence().toSet())
    assertEquals(label,appHint.getString("app"))
    assertEquals("series",appHint.getString("kind"))
    val method=prepare(reopened)!!.hint(reopened,now)!!
    assertEquals("""["tap","left"]""",method.getJSONArray("moves").toString())
    method.getJSONArray("moves").put("right")
    assertEquals(2,prepare(reopened)!!.hint(reopened,now)!!.getJSONArray("moves").length())
    for(secret in listOf(first.objective,next.steps.single().objective,app,label,topic,"hourly_temperature","first","second")){
      assertFalse(reopened.toString().contains(secret))
    }
    for(public in listOf(MobileSkills.view(reopened),MobileSkills.menu(reopened,""),hints(reopened)!!,method)){
      val text=public.toString()
      assertFalse(text.contains(AppReading.FIELD))
      assertFalse(text.contains(topic))
      assertFalse(text.contains(app))
      assertFalse(text.contains("不应上报"))
      assertFalse(Regex("[0-9a-f]{64}").containsMatchIn(text))
    }
  }

  @Test fun twoSuccessfulReadsSuggestCurrentEntrancesNotAReplayOfOldOrders(){
    val order=GoalPlan(listOf(first.copy(objective="核对昨天的订单")))
    fun run(book:JSONObject,id:String):JSONObject{
      val session=checkNotNull(prepare(book,order,"lookup.history"))
      session.step("tap","Account")
      session.step("tap","Orders")
      session.step("scroll_down")
      session.step("scroll_down")
      val next=checkNotNull(MobileSkills.learn(book,MobileSkills.recipe(order)))
      assertTrue(session.record(next,id,true,now))
      return next
    }
    val one=run(empty(),"first")
    assertNull(prepare(one,order,"lookup.history")!!.hint(one,now,mapOf(77 to "Orders")))
    val book=run(one,"second")
    assertFalse(book.toString().contains("Orders"))
    val session=checkNotNull(prepare(book,order,"lookup.history"))
    val hint=checkNotNull(session.hint(book,now,mapOf(77 to "Orders")))
    assertEquals("""["tap","tap","down"]""",hint.getJSONArray("moves").toString())
    val pick=hint.getJSONArray("visibleSteps").getJSONObject(0)
    assertEquals(77,pick.getInt("id"))
    assertEquals(2,pick.getInt("move"))
    assertFalse(session.hint(book,now,mapOf(1 to "Changed"))!!.has("visibleSteps"))
    assertFalse(session.hint(book,now,mapOf(1 to "Orders",2 to "Orders"))!!.has("visibleSteps"))
    assertNull(prepare(book,order,"lookup.history",v=5L)!!.hint(book,now,mapOf(3 to "Orders")))
    val clock=AgentContext.clock(java.time.ZonedDateTime.parse("2028-03-01T00:01:00+08:00"))
    assertEquals("2028-02-29",clock.getString("yesterday"))
  }

  @Test fun parallelWebAndPhoneShareOneIndexedMethodRegardlessOfStepOrder(){
    val web=GoalStep("search","网页","hourly temperature")
    val a=GoalPlan.decode(JSONArray().put(web.json()).put(first.json().put("topic",topic)).toString())
    val b=GoalPlan.decode(JSONArray().put(first.json().put("topic",topic)).put(web.json()).toString())
    assertEquals(topic,a.readTopic)
    assertEquals(topic,b.readTopic)
    val method=listOf("search","inspect")
    assertEquals(method,MobileSkills.recipe(a))
    assertEquals(method,MobileSkills.recipe(b))
    val one=verified(empty(),"one",a)
    assertNull(prepare(one,b)!!.hint(one,now))
    val saved=verified(one,"two",b)
    assertNotNull(prepare(saved,a)!!.hint(saved,now))
    assertNotNull(prepare(saved,plan)!!.hint(saved,now))
    val skill=checkNotNull(MobileSkills.reusable(saved,method))
    val guide=checkNotNull(MobileSkills.Index(MobileSkills.menu(saved,""),"").selectedGuide(skill.getString("id")))
    val packet=JSONObject(SourceReview.withGuide("""{"goal":"fresh"}""",guide))
    assertTrue(packet.has("skillGuides"))
    assertFalse(packet.toString().contains(web.value))
    assertFalse(packet.toString().contains(first.objective))
    assertNull(prepare(saved,a.copy(steps=a.steps+first)))
    assertNull(prepare(saved,a.copy(steps=a.steps+GoalStep("open","other"))))
    assertNull(prepare(saved,a.copy(readTopicDeclined=true)))
  }

  @Test fun independentWebRefinementDoesNotResetTheVerifiedPhoneLegOrGrantAWebPlan(){
    val query=GoalStep("search","网页","tidal station west")
    val mixed=GoalPlan(listOf(query,first.copy(objective="核对西侧观测站的潮位读数")))
    val next=GoalPlan(listOf(first.copy(objective="核对东侧观测站的潮位读数"),query.copy(value="tidal station east")))
    val subject="series.tidal_height"
    val normal=MobileSkills.recipe(mixed)
    val refined=MobileSkills.withSearchRecovery(MobileSkills.recipe(next))
    val once=verified(empty(),"west",mixed,subject)
    val route=prepare(once,next,subject)!!
    assertNull(route.hint(once,now))
    path.forEach(route::step)
    val twice=MobileSkills.learn(once,refined)!!
    assertTrue(route.record(twice,"east",true,now))
    assertNull(MobileSkills.reusable(twice,normal))
    assertNull(MobileSkills.reusable(twice,refined))
    assertNotNull(hints(twice))
    val phoneOnly=next.copy(steps=next.steps.take(1))
    val hint=checkNotNull(prepare(twice,phoneOnly,subject)!!.hint(twice,now))
    assertEquals("""["tap","left"]""",hint.getJSONArray("moves").toString())
    assertEquals(listOf("inspect"),MobileSkills.recipe(phoneOnly))
    assertFalse("tidal station" in twice.toString() || "观测站" in twice.toString())
    assertNull(prepare(twice,phoneOnly,"series.tidal_period")!!.hint(twice,now))
    assertNull(prepare(twice,phoneOnly,subject,v=5L)!!.hint(twice,now))
  }

  @Test fun onlyTheSameVerifiedTaskCanReinforceAMethod(){
    val one=verified(empty(),"first")
    val secondPlan=MobileSkills.learn(one,MobileSkills.recipe(plan))!!
    val duplicate=prepare(one)!!.apply{path.forEach(::step)}
    assertFalse(duplicate.record(secondPlan,"first",true,now))
    assertFalse(duplicate.record(secondPlan,"second",true,now))
    assertNull(hints(secondPlan))
    for(changed in listOf(
        verified(one,"second",subject="series.hourly_demand"),
        verified(one,"second",packageId="example.other"),
        verified(one,"second",steps=listOf("right")),
        verified(one,"second",goal=plan.copy(format="table")))){
      assertNull(hints(changed))
      assertNull(prepare(changed)!!.hint(changed,now))
    }
    val two=repeated()
    assertNull(prepare(two,subject="series.hourly_demand")!!.hint(two,now))
    assertNull(prepare(two,subject="latest.hourly_temperature")!!.hint(two,now))
    assertNull(prepare(two,packageId="example.other")!!.hint(two,now))
    assertNull(prepare(two,v=5)!!.hint(two,now))
    val changed=verified(two,"third",steps=listOf("right"))
    assertNull(hints(changed))
    val fourth=verified(changed,"fourth",steps=listOf("scroll_right"))
    assertEquals("""["right"]""",prepare(fourth)!!.hint(fourth,now)!!.getJSONArray("moves").toString())
  }

  @Test fun formatIsOnlyAStandardHintAndUserEditsWin(){
    val formatted=plan.copy(format="trend")
    val saved=repeated(formatted)
    assertEquals("trend",hints(saved)!!.getJSONObject(0).getString("format"))
    assertEquals("trend",prepare(saved)!!.hint(saved,now)!!.getString("format"))
    assertNull(prepare(saved,plan.copy(format="summary"))!!.hint(saved,now))
    val raw=MobileSkills.view(saved)
    raw.getJSONArray("custom").getJSONObject(0).put("instructions","个人指引")
    val edited=MobileSkills.reconcile(raw,saved).put("scope",scope)
    assertNull(hints(edited))
    assertNull(prepare(edited)!!.hint(edited,now))
    val removed=MobileSkills.reconcile(MobileSkills.view(saved).put("custom",JSONArray()),saved).put("scope",scope)
    assertNull(hints(removed))
  }

  @Test fun theLocalAppDirectoryIsRecheckedAndOnlyTwoRecentUniqueLabelsAreSuggested(){
    val two=repeated()
    assertNull(hints(two,apps.drop(1)))
    assertNull(hints(two,apps+("fake.same" to label)))
    assertNull(hints(two,apps+(app to "另一入口")))
    assertNull(hints(two,listOf(app to "链接://指令")))
    assertNull(AppReading.suggestions(two,apps,{5L},now,::sign))
    assertNull(AppReading.suggestions(two,apps,{error("not installed")},now,::sign))
    assertNull(AppReading.suggestions(two,apps,{4L},now){error("keystore unavailable")})
    val candidates=mutableListOf<Pair<String,String>>()
    var saved=two
    repeat(10){i->
      val pkg="example.app"+i
      val name="app "+i
      val current=plan.copy(steps=listOf(first.copy(target=name)))
      val key="lookup.value_"+('a'+i)
      candidates.add(pkg to name)
      saved=verified(saved,"read-a-"+i,current,key,pkg,at=now+i)
      saved=verified(saved,"read-b-"+i,current,key,pkg,at=now+i)
    }
    assertEquals(8,records(saved).length())
    val checked=mutableListOf<String>()
    var signs=0
    val visible=AppReading.suggestions(saved,candidates,{checked.add(it);4L},now+20){signs++;sign(it)}!!
    assertEquals(2,visible.length())
    assertEquals(listOf("example.app9","example.app8"),checked)
    assertEquals("app 9",visible.getJSONObject(0).getString("app"))
    assertEquals(1,signs)
  }

  @Test fun staleScopeExpiredRowsAndDisabledMemoryCannotBeUsedOrRestored(){
    val saved=repeated()
    val inFlight=prepare(saved)!!
    val other=JSONObject(saved.toString()).put("scope",JSONArray(listOf("profile","","two")).toString())
    assertNull(inFlight.hint(other,now))
    assertNull(hints(other))
    assertNull(prepare(other)!!.hint(other,now))
    assertFalse(inFlight.record(MobileSkills.learn(other,listOf("inspect"))!!,"new",true,now))
    for(key in listOf("remember","auto")){
      val changed=MobileSkills.reconcile(MobileSkills.view(saved).put(key,false),saved).put("scope",scope)
      assertFalse(changed.toString().contains(AppReading.FIELD))
      assertNull(prepare(changed))
      assertNull(hints(changed))
      assertFalse(prepare(saved)!!.record(changed,"new",true,now))
      assertNull(hints(changed.put(key,true)))
    }
    val forgotten=MobileSkills.reconcile(MobileSkills.view(saved).put("patterns",JSONArray()),saved).put("scope",scope)
    assertNull(hints(forgotten))
    val forged=MobileSkills.view(saved)
    forged.getJSONArray("patterns").getJSONObject(0).put(AppReading.FIELD,JSONObject())
    assertNotNull(hints(MobileSkills.reconcile(forged,saved).put("scope",scope)))
    val later=now+14L*86400000
    assertNull(hints(saved,at=now-1))
    assertNull(hints(saved,at=later))
    assertTrue(MobileSkills.prune(saved,later))
    assertFalse(saved.toString().contains(AppReading.FIELD))
    assertFalse(MobileSkills.prune(saved,later))
    val cleared=repeated()
    assertTrue(AppReading.clear(cleared))
    assertFalse(AppReading.clear(cleared))
    assertNull(hints(cleared))
  }

  @Test fun failedOrCancelledAttemptsNeverAddAReceiptAndFailedMethodsLoseTheirHint(){
    val one=verified(empty(),"first")
    val pending=prepare(one)!!
    assertFalse(pending.record(one,"second",false,now))
    assertFalse(pending.record(MobileSkills.learn(one,listOf("inspect"))!!,"second",true,now))
    assertNull(hints(one))
    val two=repeated()
    val exposed=prepare(two)!!
    exposed.step("tap")
    val offer=checkNotNull(exposed.offer(two,emptyMap(),now))
    offer.selected("scroll_left",3)
    assertFalse(exposed.followed)
    exposed.step("scroll_left")
    assertTrue(exposed.followed)
    assertTrue(exposed.record(two,"third",false,now))
    assertNull(hints(two))
    assertNull(prepare(two)!!.hint(two,now))
    val again=verified(two,"retry")
    assertNull(hints(again))
    assertNotNull(hints(verified(again,"confirmed")))
  }

  @Test fun aMissingUnusedOrUnverifiedSuggestionCannotInvalidateThePreviousPath(){
    for(scenario in listOf("not delivered","ignored","stale","no change","other tap","filtered")){
      val book=repeated()
      val route=checkNotNull(prepare(book))
      route.step("tap")
      val offer=checkNotNull(route.offer(book,emptyMap(),now))
      when(scenario){
        "not delivered"->route.step("scroll_left")
        "ignored"->{offer.selected("scroll_right",5);route.step("scroll_right")}
        "stale"->{route.offer(book,emptyMap(),now);offer.selected("scroll_left",3);route.step("scroll_left")}
        "no change"->offer.selected("scroll_left",3)
        "other tap"->{offer.selected("tap",8);route.step("tap","other")}
        "filtered"->assertNull(route.offer(JSONObject(book.toString()).put("auto",false),emptyMap(),now))
      }
      assertFalse(scenario,route.followed)
      assertFalse(scenario,route.record(book,"incomplete",false,now))
      assertNotNull(scenario,hints(book))
    }
  }

  @Test fun backgroundStorageRestoresTheOwnerAndRebindsOnlyCurrentVisibleControls(){
    val current=GoalPlan(listOf(GoalStep("search","网页","gallery schedule"),first.copy(objective="核对当天展览场次")))
    val method=MobileSkills.recipe(current)
    val subject="lookup.gallery_schedule"
    val entry="Daily programme"
    var raw:String?=null
    fun load()=checkNotNull(MobileSkills.learningBook(raw,scope))
    fun save(book:JSONObject){
      book.remove("scope")
      raw=book.toString()
      for(value in listOf(scope,app,entry,subject,"gallery schedule","当天展览"))assertFalse(value in raw!!)
    }
    fun rehearse(id:String,v:Long){
      val route=checkNotNull(prepare(load(),current,subject,v=v))
      route.step("tap",entry)
      val next=checkNotNull(MobileSkills.learn(load(),method))
      assertTrue(route.record(next,id,true,now))
      save(next)
    }
    assertNull(MobileSkills.learningBook(null,MobileSkills.DETACHED))
    assertNull(MobileSkills.learningBook(empty().toString(),"different-owner"))
    rehearse("one",4)
    assertNull(hints(load()))
    rehearse("two",4)
    val book=load()
    assertNotNull(hints(book))
    val id=checkNotNull(MobileSkills.reusable(book,method)).getString("id")
    val guided=MobileSkills.Index(MobileSkills.menu(book,""),"").selectedGuide(id)!!
    val task=current.copy(steps=listOf(first.copy(objective="查下周公开演出"),current.steps.first().copy(value="concert timetable")))
    assertEquals(method,MobileSkills.recipe(task))
    val packet=JSONObject(SourceReview.withGuide("""{"goal":"concert timetable"}""",guided))
    assertEquals(task.steps.last().value,packet.getString("goal"))
    assertFalse("gallery schedule" in packet.toString() || "当天展览" in packet.toString())
    for(kind in listOf("removed","unrelated","moved","confirmed")){
      val route=checkNotNull(prepare(book,task,subject))
      val offer=checkNotNull(route.offer(book,mapOf(85 to entry),now))
      assertEquals(85,offer.content.getJSONArray("visibleSteps").getJSONObject(0).getInt("id"))
      if(kind=="removed")offer.content.remove("visibleSteps")
      offer.selected("tap",if(kind=="unrelated")2 else 85)
      assertFalse(route.followed)
      route.step("tap",if(kind=="moved")"Changed" else entry)
      assertEquals(kind,kind=="confirmed",route.followed)
      assertEquals(kind,kind=="confirmed",route.record(book,"failed",false,now))
    }
    save(book)
    assertNull(hints(load()))
    rehearse("new-version",5)
    assertNull(AppReading.suggestions(load(),apps,{5L},now,::sign))
    rehearse("confirmed-version",5)
    assertNotNull(AppReading.suggestions(load(),apps,{5L},now,::sign))
    assertNull(hints(load()))
  }

  @Test fun privateGoalsNamedLookupsAndUntrustedInputNeverReachTheSigner(){
    val base=empty()
    val invalid=listOf(plan.copy(steps=listOf(first.copy(lookup=LookupTarget("contact","林")))),
      plan.copy(steps=listOf(first.copy(lookup=LookupTarget("item","草稿")))),
      plan.copy(steps=listOf(first.copy(tool="message"))),plan.copy(steps=listOf(first.copy(value="open"))),
      plan.copy(steps=listOf(first.copy(objective="只限这次使用，不要记住"))),plan.copy(steps=listOf(first,first)),
      plan.copy(imageAfterRead=true),plan.copy(tail=GoalStep("timer")),plan.copy(continues=true),
      plan.copy(format="private words"))
    var calls=0
    for(task in invalid)assertNull(AppReading.prepare(base,task,topic,app,4L){calls++;sign(it)})
    for(value in listOf("","series","series.a","lookup.__","unknown.test","lookup.test_123",
        "detail.user@example.org","series.a\nb","series."+"a".repeat(41))){
      assertNull(AppReading.prepare(base,plan,value,app,4L){calls++;sign(it)})
    }
    assertEquals(0,calls)
    assertNull(prepare(base,v=0))
    assertNull(prepare(MobileSkills.empty()))
    assertNull(AppReading.prepare(base,plan,topic,app,4L){"raw secret"})
    val saved=repeated()
    val records=records(saved)
    records.getJSONObject(records.keys().next()).getJSONArray("moves").put("tap 10 20")
    assertNull(hints(saved))
    assertTrue(MobileSkills.prune(saved,now))
    assertFalse(saved.toString().contains("tap 10 20"))
  }
}
