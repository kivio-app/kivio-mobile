package app.kivio.agent

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class MobileSkillsTest {
  private fun fresh()=MobileSkills.empty()
  @Test fun removedProjectsCannotAdoptPersonalSkillsEvenByExplicitId(){
    val source=fresh().put("scope","personal").put("revision",23)
    source.getJSONArray("custom").put(JSONObject().put("id","personal-rule"))
    source.getJSONArray("patterns").put(JSONObject().put("key","inspect"))
    source.getJSONArray("disabled").put("numbers").put("personal-disabled")
    val detached=MobileSkills.detached(source)
    assertNull(MobileSkills.find(detached,"personal-rule"))
    assertNull(MobileSkills.find(detached,"numbers"))
    assertNotNull(MobileSkills.find(detached,ArtPlan.SKILL))
    assertEquals(0,detached.getJSONArray("patterns").length())
    assertFalse(detached.getBoolean("remember") || detached.getBoolean("auto"))
    assertEquals(MobileSkills.DETACHED,detached.getString("scope"))
    assertFalse(detached.toString().contains("personal"))
    assertEquals(1,source.getJSONArray("custom").length())
  }
  private val route=listOf("files.downloads","files.inspect","search")
  @Test fun parallelRecoveryUpgradesOnlyTheOriginalCompletedPublicProcedure(){
    val plan=listOf("search","inspect",":compare")
    fun turn()=JSONObject().put("procedure",JSONArray(plan)).put("completed",true)
    val method=listOf("search","search.refine","inspect",":compare")
    val manual=turn()
    assertEquals(method,MobileSkills.recordSearchRecovery(manual,null))
    assertEquals(JSONArray(method).toString(),manual.getJSONArray("procedure").toString())
    assertNull(MobileSkills.recordSearchRecovery(manual,null))
    val once=MobileSkills.learn(fresh(),MobileSkills.recordSearchRecovery(turn(),plan)!!)!!
    val twice=MobileSkills.learn(once,MobileSkills.recordSearchRecovery(turn(),plan)!!)!!
    assertEquals(method.joinToString("|"),twice.getJSONArray("custom").getJSONObject(0).getString("from"))
    for(invalid in listOf(turn().put("completed",false),turn().put("error","stopped"),
        turn().put("privateResult",true),turn().put("procedure",JSONArray(listOf("search"))),JSONObject())){
      val before=invalid.toString()
      assertNull(MobileSkills.recordSearchRecovery(invalid,plan))
      assertEquals(before,invalid.toString())
    }
  }
  @Test fun verifiedSearchRecoveryIsLearnedSeparatelyAndAvailableToThePlanner(){
    val plan=GoalPlan(listOf(GoalStep("search","网页","OneOffTopic","OneOffQuestion")))
    val plain=MobileSkills.recipe(plan)
    assertEquals(listOf("search"),plain)
    val method=MobileSkills.withSearchRecovery(plain)
    assertEquals(listOf("search","search.refine"),method)
    val initial=MobileSkills.learn(fresh(),plain)!!
    val once=MobileSkills.learn(initial,method)!!
    assertEquals(0,once.getJSONArray("custom").length())
    val book=MobileSkills.learn(once,method)!!
    val saved=book.getJSONArray("custom").getJSONObject(0)
    assertEquals(1,book.getJSONArray("custom").length())
    assertEquals("search|search.refine",saved.getString("from"))
    assertFalse(book.toString().contains("OneOff"))
    val id=saved.getString("id")
    assertEquals(id,MobileSkills.reusable(book,method)?.getString("id"))
    assertNull(MobileSkills.reusable(book,plain))
    val index=MobileSkills.Index(MobileSkills.menu(book,""),"")
    val learned=(0 until index.rows.length()).map{index.rows.getJSONArray(it)}
      .single{index.resolve(it.getString(0))==id}
    assertEquals(JSONArray(method).toString(),learned.getJSONArray(2).toString())
    assertTrue(learned.getString(1).contains("换词"))
    assertFalse(index.rows.toString().contains(id))
    assertFalse(MobileSkills.menu(book,"",false).toString().contains(id))
    val explicit=MobileSkills.menu(book,id,false)
    assertTrue(explicit.getJSONObject(0).getJSONArray("stepsToVerify").getString(1).contains("已有依据"))
    assertNull(MobileSkills.requestedSteps(explicit,id))
  }
  @Test fun searchRecoveryPreservesOtherStepsAndNeverOverflowsOrRepeats(){
    val codes=listOf("time","search","inspect",":compare")
    val method=MobileSkills.withSearchRecovery(codes)
    assertEquals(listOf("time","search","search.refine","inspect",":compare"),method)
    assertEquals(method,MobileSkills.withSearchRecovery(method))
    val full=List(7){"inspect"}+listOf("search",":summary")
    assertEquals(full,MobileSkills.withSearchRecovery(full))
    assertEquals(listOf("inspect"),MobileSkills.withSearchRecovery(listOf("inspect")))
    assertNull(MobileSkills.template(MobileSkills.withSearchRecovery(listOf("search","bad code"))))
    val candidate=MobileSkills.template(method)!!.put("id","mine-manual").put("from",method.joinToString("|"))
    val raw=fresh().put("custom",JSONArray().put(candidate))
    val saved=MobileSkills.reconcile(raw,fresh())
    assertTrue(MobileSkills.menu(saved,"mine-manual").getJSONObject(0).has("method"))
    assertEquals(1,MobileSkills.learn(MobileSkills.learn(saved,method)!!,method)!!.getJSONArray("custom").length())
  }
  @Test fun simpleCorrectionStaysSmallAndMultiStepReuseNeedsExactVerifiedUneditedMatch(){
    for(single in listOf(listOf("clock.timers"),listOf("search"),listOf("battery","battery"))){
      var book=fresh()
      repeat(6){book=MobileSkills.learn(book,single)!!}
      assertEquals(1,book.getJSONArray("patterns").length())
      assertEquals(6,book.getJSONArray("patterns").getJSONObject(0).getInt("count"))
      assertEquals(0,book.getJSONArray("custom").length())
      assertNull(MobileSkills.reusable(book,single))
    }
    for(pair in listOf(route,listOf("battery","storage"),listOf("search",":release"))){
      val first=MobileSkills.learn(fresh(),pair)!!
      val second=MobileSkills.learn(first,pair)!!
      val id=second.getJSONArray("custom").getJSONObject(0).getString("id")
      assertNull(MobileSkills.reusable(first,pair))
      assertEquals(id,MobileSkills.reusable(second,pair)?.optString("id"))
      assertNull(MobileSkills.reusable(second,pair.dropLast(1)))
      if(pair==route)assertNull(MobileSkills.reusable(second,pair.reversed()))
      if("battery" in pair)assertEquals(id,MobileSkills.reusable(second,pair.reversed())?.optString("id"))
      for(flag in listOf("remember","auto"))assertNull(MobileSkills.reusable(JSONObject(second.toString()).put(flag,false),pair))
      assertNull(MobileSkills.reusable(JSONObject(second.toString()).put("disabled",JSONArray().put(id)),pair))
      for(field in listOf("instructions","name","starter","brief")){
        val edit=JSONObject(second.toString())
        edit.getJSONArray("custom").getJSONObject(0).put(field,"personal edit")
        assertNull(MobileSkills.reusable(edit,pair))
      }
    }
    assertNull(MobileSkills.template(listOf(":release")))
    assertNull(MobileSkills.template(listOf("battery",":release")))
  }
  @Test fun newBooksLearnByDefaultButOptOutAndDeletedRecipesAreRespected(){
    val initial=MobileSkills.empty()
    assertTrue(initial.getBoolean("remember") && initial.getBoolean("auto"))
    val paused=MobileSkills.reconcile(MobileSkills.view(initial).put("remember",false),initial)
    assertFalse(paused.getBoolean("auto"))
    assertNull(MobileSkills.learn(paused,route))
    assertNull(MobileSkills.learn(fresh(),listOf("payment")))
    val first=MobileSkills.learn(fresh(),route)!!
    assertEquals(0,first.getJSONArray("custom").length())
    assertTrue(MobileSkills.template(listOf("storage"))!!.getString("starter").contains("还剩多少"))
    val twice=MobileSkills.learn(first,route)!!
    val recipe=twice.getJSONArray("custom").getJSONObject(0)
    assertTrue(recipe.getString("instructions").contains("下载目录"))
    assertEquals(1,MobileSkills.learn(twice,route)!!.getJSONArray("custom").length())
    val deleted=MobileSkills.reconcile(JSONObject(twice.toString()).put("custom",JSONArray()),twice)
    assertEquals(0,MobileSkills.learn(deleted,route)!!.getJSONArray("custom").length())
    val forget=MobileSkills.reconcile(JSONObject(deleted.toString()).put("patterns",JSONArray()).put("remember",false),deleted)
    assertFalse(forget.getBoolean("auto"))
    assertEquals(0,forget.getJSONArray("patterns").length())
  }
  @Test fun savedProcedureSurvivesEditingWithoutSilentlyReapplyingOldSteps(){
    val first=MobileSkills.learn(fresh(),route)!!
    val key=route.joinToString("|")
    val draft=MobileSkills.template(route)!!.put("id","mine-123").put("from",key)
    val changed=JSONObject(first.toString()).put("custom",JSONArray().put(draft))
    val saved=MobileSkills.reconcile(changed,first)
    assertTrue(saved.getJSONArray("patterns").getJSONObject(0).getBoolean("made"))
    assertTrue(MobileSkills.menu(saved,"mine-123").getJSONObject(0).has("stepsToVerify"))
    assertEquals(1,MobileSkills.learn(saved,route)!!.getJSONArray("custom").length())
    val edit=JSONObject(saved.toString())
    edit.getJSONArray("custom").getJSONObject(0).put("instructions","改为先询问用户")
    val after=MobileSkills.reconcile(edit,saved)
    assertFalse(MobileSkills.menu(after,"mine-123").getJSONObject(0).has("method"))
    val deleted=MobileSkills.reconcile(JSONObject(after.toString()).put("custom",JSONArray()),after)
    assertEquals(0,MobileSkills.learn(deleted,route)!!.getJSONArray("custom").length())
  }
  @Test fun onlyExplicitLocalRoutinesCanStandForTheRequest(){
    fun args(vararg codes:String,manual:String="mine-case"):JSONArray?{
      val row=MobileSkills.template(codes.toList())!!.put("id","mine-case").put("from",codes.joinToString("|"))
      val menu=MobileSkills.menu(fresh().put("custom",JSONArray().put(row)),manual)
      return MobileSkills.requestedSteps(menu,manual)
    }
    assertNull(args("calculate","clock.stopwatch",manual=""))
    val selected=args("calculate","clock.stopwatch")!!
    assertEquals(2,selected.length())
    assertTrue(selected.getString(0).contains("计算器"))
    assertTrue(selected.getString(1).contains("不启动"))
    for(kind in listOf("search","screen_text","screen_image","files.inspect","phone","open")){
      assertNull(args("calculate",kind))
    }
  }
  @Test fun cleanupIsLimitedToDeletedOwnerAndPartition(){
    val owner="""["p","b","g"]"""
    for((part,key)in listOf("p","b","g").withIndex()){
      assertTrue(MobileSkills.deletedScope(owner,part,setOf(key)))
      assertFalse(MobileSkills.deletedScope(owner,(part+1)%3,setOf(key)))
      assertFalse(MobileSkills.deletedScope(owner,part,setOf("other")))
    }
    assertFalse(MobileSkills.deletedScope("""["p","",""]""",2,setOf("")))
  }
  @Test fun noRawParametersAndNoUnknownTool(){
    val p=GoalPlan(listOf(GoalStep("phone","personal bank","read","sensitive"),GoalStep("status","","battery"),
      GoalStep("calculate","","1234"),GoalStep("search","wiki","address"),GoalStep("calendar","","family")))
    val codes=MobileSkills.recipe(p)
    assertEquals(listOf("phone","battery","calculate","search"),codes)
    val raw=MobileSkills.learn(MobileSkills.learn(fresh(),codes)!!,codes).toString()
    for(secret in listOf("sensitive","1234","address","personal bank","family"))assertFalse(raw.replace(Regex("learn-[a-f0-9-]+"),"").contains(secret))
    val request=GoalPlan.decode("""{"skill":"numbers","steps":[{"tool":"chat"}]}""")
    assertEquals("numbers",request.skill)
    assertEquals(emptyList<String>(),MobileSkills.recipe(request))
  }
  @Test fun availabilityRevisionAndInstructionIsolation(){
    assertTrue(MobileSkills.bundled.length()>=10)
    val edit=fresh().put("custom",JSONArray().put(
      JSONObject().put("id","mine-ab").put("name","示例").put("instructions","我的私人要求")))
      .put("disabled",JSONArray().put("files"))
    val next=MobileSkills.reconcile(edit,fresh())
    assertTrue(runCatching{MobileSkills.reconcile(edit,next)}.isFailure)
    assertTrue(runCatching{MobileSkills.menu(next,"files")}.isFailure)
    assertNull(MobileSkills.find(next,"files"))
    assertFalse(MobileSkills.menu(next,"").toString().contains("私人要求"))
    assertEquals(1,MobileSkills.menu(next,"mine-ab").length())
    assertTrue(MobileSkills.instructions(MobileSkills.find(next,"mine-ab"),true).contains("私人要求"))
    assertFalse(MobileSkills.instructions(null,false).contains("kivio"))
  }
  @Test fun pauseExcludesLearnedTemplatesFromSuggestionsButKeepsManualUse(){
    val book=MobileSkills.learn(MobileSkills.learn(fresh(),route)!!,route)!!
    val id=book.getJSONArray("custom").getJSONObject(0).getString("id")
    assertTrue(MobileSkills.menu(book,"",true).toString().contains(id))
    assertFalse(MobileSkills.menu(book,"",false).toString().contains(id))
    assertEquals(id,MobileSkills.menu(book,id,false).getJSONObject(0).getString("id"))
  }
  @Test fun learnedGuidesCannotBypassTheAutomaticReuseChecksDuringDiscovery(){
    val method=listOf("search","inspect")
    val book=MobileSkills.learn(MobileSkills.learn(fresh(),method)!!,method)!!
    val id=book.getJSONArray("custom").getJSONObject(0).getString("id")
    for(change in listOf("remember","auto","review","unverified","forgotten","edited")){
      val altered=JSONObject(book.toString())
      val pattern=altered.getJSONArray("patterns").getJSONObject(0)
      when(change){
        "remember","auto"->altered.put(change,false)
        "review"->pattern.put("review",true)
        "unverified"->pattern.put("count",1)
        "forgotten"->altered.put("patterns",JSONArray())
        "edited"->altered.getJSONArray("custom").getJSONObject(0).put("brief","personal wording")
      }
      assertNull(change,MobileSkills.reusable(altered,method))
      assertFalse(change,id in MobileSkills.menu(altered,"").toString())
      assertEquals(id,MobileSkills.menu(altered,id).getJSONObject(0).getString("id"))
    }
  }
  @Test fun activityIsBoundedAndSourceLabelsDoNotLeakQueries(){
    val events=RunTrace()
    repeat(38){events.add("tap",count=it)}
    val before=events.snapshot()
    events.page(PublicPage("网页","sensitive query",listOf(PublicHit("Web","https://docs.acme.dev/a"),
      PublicHit("Unsafe","javascript:1"))))
    val after=events.snapshot()
    assertEquals(32,after.length())
    assertEquals(40,RunTrace.concat(before,after).length())
    assertFalse(before.toString().contains("docs.acme.dev"))
    assertFalse(after.toString().contains("sensitive"))
    assertEquals(1,after.getJSONObject(31).getJSONArray("links").length())
  }
}
