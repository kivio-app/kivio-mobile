package app.kivio.agent

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AppReadingWorkflowTest {
  private val scope="""["test","","project"]"""
  private val topic="lookup.timetable"
  private val app="example.transit"
  private val old="Departures"
  private val updated="Timetable"
  private val now=1_800_000_000_000L
  private val phone=GoalStep("phone","Transit","inspect","Check the northern route")
  private val web=GoalStep("search","网页","northbound timetable")
  private val original=GoalPlan(listOf(web,phone),readTopic=topic)
  private val changed=GoalPlan(listOf(phone.copy(objective="Check the eastern route"),web.copy(value="eastbound hours")),
    readTopic=topic)
  private val method=MobileSkills.recipe(original)
  private fun load(raw:String?=null)=checkNotNull(MobileSkills.learningBook(raw,scope))
  private fun save(book:JSONObject)=JSONObject(book.toString()).apply{remove("scope")}.toString()
  private fun route(book:JSONObject,plan:GoalPlan=changed,subject:String=plan.readTopic)=
    checkNotNull(AppReading.prepare(book,plan,subject,app,4L){"f".repeat(64)})
  private fun path(book:JSONObject,entry:String,plan:GoalPlan=changed)=route(book,plan).apply{
    step("tap","Routes")
    step("tap",entry)
    step("scroll_down")
  }
  private fun success(book:JSONObject,receipt:String,entry:String,plan:GoalPlan=original):JSONObject{
    val reading=path(book,entry,plan)
    val next=checkNotNull(MobileSkills.learn(book,MobileSkills.recipe(plan)))
    assertTrue(reading.record(next,receipt,true,now))
    return load(save(next))
  }
  private fun learned()=success(success(load(),"one",old),"two",old)
  private fun visible(book:JSONObject,entry:String)=route(book).hint(book,now,mapOf(72 to entry))
    ?.optJSONArray("visibleSteps")?.optJSONObject(0)?.getInt("id")

  @Test fun aDifferentVerifiedEntranceOrDirectionStopsTheOldSuggestion(){
    val book=learned()
    for(move in listOf("tap","scroll_left")){
      val reading=route(book)
      reading.step("tap","Routes")
      assertNotNull(reading.offer(book,mapOf(7 to old),now))
      reading.step(move,updated)
      assertNull(move,reading.offer(book,emptyMap(),now))
    }
  }

  @Test fun completedEntrancesAreNotSuggestedAgainOnTheNextPage(){
    val book=learned()
    val reading=route(book)
    reading.step("tap","Routes")
    val hints=checkNotNull(reading.hint(book,now,mapOf(3 to "Routes",9 to old))).getJSONArray("visibleSteps")
    assertEquals(1,hints.length())
    assertEquals(2,hints.getJSONObject(0).getInt("move"))
    assertEquals(9,hints.getJSONObject(0).getInt("id"))
    reading.step("tap",old)
    reading.step("scroll_down")
    assertNull(reading.offer(book,mapOf(3 to "Routes",9 to old),now))
  }

  @Test fun failureOnAnotherPathCannotWithdrawTheSharedPrefix(){
    val book=learned()
    val reading=route(book)
    checkNotNull(reading.offer(book,mapOf(9 to "Routes"),now)).selected("tap",9)
    reading.step("tap","Routes")
    assertTrue(reading.followed)
    reading.step("tap",updated)
    assertFalse(reading.record(book,"other-path",false,now))
    assertEquals(72,visible(book,old))

    val failed=route(book)
    failed.step("tap","Routes")
    checkNotNull(failed.offer(book,mapOf(81 to old),now)).selected("tap",81)
    failed.step("tap",old)
    assertTrue(failed.record(book,"same-path",false,now))
    assertNull(route(book).hint(book,now))
    assertNotNull(MobileSkills.reusable(book,method))
  }

  @Test fun changingJustOneEntranceRequiresTwoNewIndependentSuccesses(){
    val book=success(learned(),"three",updated,changed)
    assertNull(route(book).hint(book,now))
    val duplicate=path(book,updated)
    assertFalse(duplicate.record(checkNotNull(MobileSkills.learn(book,method)),"three",true,now))
    val next=success(book,"four",updated,changed)
    assertEquals(72,visible(next,updated))
    assertNull(visible(next,old))
    assertNull(route(next,subject="lookup.ticket_prices").hint(next,now))
    assertEquals(1,next.getJSONArray("custom").length())
  }

  @Test fun olderReceiptsThatSharedOnlySomeEntrancesNeedAnotherMatchingRun(){
    val book=learned()
    val rows=book.getJSONArray("patterns").getJSONObject(0).getJSONObject(AppReading.FIELD)
    // Older books kept the last entrance but left a gap in the shared list
    // if two verified runs used different controls for the same tap.
    rows.getJSONObject(rows.keys().next()).getJSONArray("anchors").put(1,"")
    val reopened=load(save(book))
    assertFalse(AppReading.ready(reopened,now))
    assertNull(route(reopened).hint(reopened,now))
    assertEquals(72,visible(success(reopened,"three",old),old))
  }

  @Test fun aRefinementCannotUseAnUnavailableOriginalGuide(){
    for(change in listOf("disabled","forgotten","edited","removed")){
      val book=learned()
      val saved=checkNotNull(MobileSkills.reusable(book,method))
      val id=saved.getString("id")
      val reading=path(book,updated)
      val next=checkNotNull(MobileSkills.learn(book,MobileSkills.withSearchRecovery(method),id))
      when(change){
        "disabled"->next.getJSONArray("disabled").put(id)
        "forgotten"->next.getJSONArray("patterns").remove(1)
        "edited"->next.getJSONArray("custom").getJSONObject(0).put("instructions","Manual guide")
        "removed"->next.getJSONArray("custom").remove(0)
      }
      assertFalse(change,reading.record(next,"new",true,now))
      assertNull(change,route(next).hint(next,now))
    }
  }

  @Test fun selectingTheGuideThenRefiningWebResultsStillRelearnsOnlyThePhonePathInBackground(){
    val book=learned()
    val id=checkNotNull(MobileSkills.reusable(book,method)).getString("id")
    val index=MobileSkills.Index(MobileSkills.menu(book,""),"")
    val token=checkNotNull(index.selectedGuide(id)).getString("id")
    val lookup=AgentContext.Discovery(2,index,false)
    val call="""{"tool":"read_skill","id":"$token"}"""
    assertTrue(lookup.inspect(call){error("No app lookup")})
    assertFalse(lookup.inspect(call){error("No app lookup")})
    val request=JSONObject().put("goal",changed.steps.last().value)
    val planner=lookup.attach(index.describe(JSONObject(request.toString()),true))
    val selection=GoalPlan.decode(JSONObject().put("skill",token).put("topic",topic)
      .put("steps",JSONArray(changed.encode())).toString())
    assertEquals(topic,selection.readTopic)
    val chosen=index.resolve(selection.skill)
    assertEquals(id,chosen)
    assertEquals(method,MobileSkills.recipe(selection))
    val review=JSONObject(SourceReview.withGuide(request.toString(),index.selectedGuide(chosen)))
    assertEquals(planner.getJSONArray("skillGuides").toString(),review.getJSONArray("skillGuides").toString())
    assertEquals("eastbound hours",review.getString("goal"))
    for(secret in listOf(id,old,app,web.value,phone.objective))assertFalse(secret in review.toString())

    val host=Any()
    val queue=BackgroundLearning(host)
    val caller=Thread.currentThread()
    var raw=save(book)
    fun background(receipt:String,revoke:Boolean){
      val reading=path(load(raw),updated,selection)
      val turn=JSONObject().put("completed",true).put("procedure",JSONArray(method))
      val recovered=checkNotNull(MobileSkills.recordSearchRecovery(turn,method))
      val prepared=CountDownLatch(1)
      val release=CountDownLatch(1)
      val drained=CountDownLatch(1)
      val before=raw
      var recorded=false
      var worker:Thread?=null
      try{
        assertTrue(queue.submit(queue.stamp,{true},{raw},{snapshot->
          worker=Thread.currentThread()
          val next=checkNotNull(MobileSkills.learn(load(snapshot),recovered,chosen))
          recorded=reading.record(next,receipt,true,now)
          prepared.countDown()
          release.await(5,TimeUnit.SECONDS)
          save(next)
        },{_,next->raw=next}))
        assertTrue(prepared.await(5,TimeUnit.SECONDS))
        assertNotSame(caller,worker)
        synchronized(host){
          assertEquals(before,raw)
          if(revoke)queue.invalidate()
        }
      }finally{release.countDown()}
      assertTrue(queue.submit(queue.stamp,{true},{Unit},{Unit},{_,_->drained.countDown()}))
      assertTrue(drained.await(5,TimeUnit.SECONDS))
      assertTrue(recorded)
      if(revoke)assertEquals(before,raw)
      assertNull(MobileSkills.reusable(load(raw),recovered))
    }
    background("cancelled",true)
    assertEquals(72,visible(load(raw),old))
    background("three",false)
    assertNull(route(load(raw)).hint(load(raw),now))
    background("four",false)
    val reopened=load(raw)
    assertEquals(72,visible(reopened,updated))
    assertNull(visible(reopened,old))
    assertTrue(reopened.getJSONArray("patterns").getJSONObject(0).getBoolean("review"))
    assertEquals(id,MobileSkills.reusable(reopened,method)?.getString("id"))
    assertEquals(1,reopened.getJSONArray("custom").length())
    for(secret in listOf(old,updated,app,topic,web.value,phone.objective))assertFalse(secret in raw)
  }
}
