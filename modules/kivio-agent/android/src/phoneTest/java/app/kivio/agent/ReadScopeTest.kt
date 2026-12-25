package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ReadScopeTest {
  private val clock=TargetApp("com.google.android.deskclock","时钟")
  private val weather=TargetApp("fixture.weather","墨迹天气")
  private val files=TargetApp("com.google.android.documentsui","Files")
  private val calendar=TargetApp("fixture.calendar","Google Calendar")
  private val apps=listOf(weather,clock,files,calendar)

  private fun restrict(apps:List<TargetApp>,current:TargetApp,text:String)=ReadScope.revise(apps,current,text).apps

  @Test fun aLimitAndASubjectCorrectionCanShareOneUtterance(){
    val words="只看时钟，改看同步提醒"
    val edit=ReadScope.revise(apps,clock,words)
    assertEquals(listOf(clock),edit.apps)
    assertEquals("改看同步提醒",edit.subject)
    val original="在时钟和 Files 核对开关"
    val turn=org.json.JSONObject().put("originalPrompt",original).put("guidance",org.json.JSONArray().put(words))
      .put("prompt",guidedPrompt(original,words))
    val update=checkNotNull(LocalConversation.Update.from(turn))
    assertFalse(ReadScope.accepts(listOf(clock,files),update))
    assertFalse(ReadScope.accepts(listOf(files),update,apps))
    assertTrue(ReadScope.accepts(listOf(clock),update))
    assertTrue(ReadScope.accepts(listOf(clock,files),null))
  }

  @Test fun anExcludedFinalAppCannotReappearAfterTheReadCompletes(){
    val plan=GoalPlan.decide("owner","owner",{false}){_,_->
      """[{"tool":"phone","target":"clock","value":"inspect","objective":"查看闹钟"},{"tool":"open","target":"Files"}]"""
    }
    assertEquals(1,plan.device.size)
    val owner=Any()
    fun job()=PlanSequence.Pending(owner,checkNotNull(plan.tail),"visibleApp",files.packageId,"打开 Files",
      "owner","bot","owner","sensitive",10)
    for(edit in listOf("只看时钟","不要再打开 Files","只看时钟，不要再打开 Files")){
      val next=job()
      assertNull(next.afterEdits(listOf(edit,"继续")){id,edits->ReadScope.permitsOpen(apps,id,edits)})
      assertFalse(next.available(owner,"owner","bot","owner","sensitive",11))
      assertFalse(next.consume())
    }
    val next=job()
    assertSame(next,next.afterEdits(listOf("往下滑")){id,edits->ReadScope.permitsOpen(apps,id,edits)})
    assertTrue(next.consume())
  }

  @Test fun explicitLimitsKeepTheOriginalOrderAndNeverAddAnApp(){
    for(text in listOf("只看时钟","请只看 时钟，不要再打开墨迹天气。","只看时钟不要再打开 Files","只看时钟 不要再打开 Files")){
      assertEquals(text,listOf(clock),restrict(apps,clock,text))
    }
    assertEquals(listOf(weather,clock),restrict(apps,clock,"只看时钟和墨迹天气"))
    assertEquals(listOf(weather,clock,calendar),restrict(apps,clock,"不要再打开 Files"))
    val narrowed=restrict(apps,clock,"别再打开墨迹天气")
    assertEquals(listOf(clock,files,calendar),narrowed)
    assertEquals(narrowed,restrict(narrowed,clock,"只看墨迹天气"))
  }

  @Test fun englishNamesAreLiteralAndCaseInsensitive(){
    for(text in listOf("Only check Files","Please only look at FILES.","Just read files, don't open Google Calendar again.",
        "Only check Files and don't open Google Calendar")){
      assertEquals(text,listOf(files),restrict(apps,files,text))
    }
    assertEquals(listOf(weather,clock,files),restrict(apps,files,"Do not open Google Calendar again."))
    assertEquals(listOf(files,calendar),restrict(apps,calendar,"Only use Google Calendar and Files"))
    val named=TargetApp("fixture.reader","News and Weather")
    assertEquals(listOf(named),restrict(apps+named,named,"Only check News and Weather"))
  }

  @Test fun removingTheCurrentAppOrAnAmbiguousChoiceStopsTheRead(){
    for(text in listOf("只看墨迹天气","不要再打开时钟","只看时钟，别再打开时钟","只看时钟，只看 Files")){
      assertTrue(text,restrict(apps,clock,text).isEmpty())
    }
    assertTrue(restrict(listOf(files),files,"Don't open Files again").isEmpty())
    val duplicate=apps+TargetApp("fixture.files","files")
    assertTrue(restrict(duplicate,files,"Only check Files").isEmpty())
    assertTrue(restrict(duplicate,weather,"不要再打开 Files").isEmpty())
    assertTrue(restrict(apps,calendar,"Only check Files and Unknown").isEmpty())
  }

  @Test fun topicChangesAndPartialTitlesDoNotChangeAuthority(){
    val scope=apps+TargetApp("com.twitter.android","X")
    for(text in listOf("只看同步提醒","也看看时钟","往下滑","只看天气","只看时钟的同步提醒",
        "只看世界时钟","只看 Xcode","Only check profiles","Only check Files Pro","Also check Files",
        "不要再打开 Files 的设置","我没说不要再打开时钟","Only checking Files","只看 com.google.android.deskclock","")){
      assertSame(text,scope,restrict(scope,clock,text))
    }
  }
}
