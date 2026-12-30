package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class ReadBranchTest {
  private val web=GoalStep("search","网页","Observatory visitor hours","核实开放时间",requiredSite="station.dev")
  private val read=GoalStep("phone","日历","inspect","只列出底部导航",surface="background")
  private val prompt="在日历里只列出底部导航。同时上网查天文台开放时间。"
  private val label="Agenda"
  private val id="org.example.agenda"

  @Test fun translatedCategoriesRequireUniqueKnownHandlersAndRoundTrip(){
    val agenda=TargetApp("com.android.calendar",label)
    val maps=TargetApp("com.google.android.apps.maps","Maps")
    val inventory=listOf(agenda,maps)
    assertEquals(agenda,TaskRouter.uniqueReadHandler("日历",inventory))
    assertEquals(maps,TaskRouter.uniqueReadHandler("地图",inventory))
    assertNull(TaskRouter.uniqueReadHandler("日历",inventory+TargetApp("com.google.android.calendar","Calendar")))
    assertNull(TaskRouter.uniqueReadHandler("日历",inventory+TargetApp("elsewhere",label)))
    assertNull(TaskRouter.uniqueReadHandler("日历",listOf(TargetApp("unverified","Calendar"))))
    assertNull(TaskRouter.uniqueReadHandler("百度地图",inventory))
    assertNull(TaskRouter.uniqueReadHandler("微博",listOf(TargetApp("com.twitter.android","X"))))
  }

  @Test fun independentWebWorkCannotDisableLocalResolution(){
    for(steps in listOf(listOf(web,read),listOf(read,web))){
      val recovery=AppNameRecovery()
      val plan=GoalPlan(steps)
      val resolved=recovery.resolve(prompt,plan,{false},{assertEquals(read.target,it);label},
        {error("already resolved")},{error("no additional model request")})
      assertEquals(read.copy(target=label),resolved.device.single())
      assertSame(web,resolved.steps[steps.indexOf(web)])
      assertTrue(label in recovery.bind(prompt,resolved))
      assertEquals(prompt,recovery.bind(prompt,plan))
    }
  }

  @Test fun selectionBindsOnlyTheOutstandingReadInEitherOrder(){
    val help=TaskHelp.appChoice("choose",listOf(label,"Other"),false)
    for(steps in listOf(listOf(web,read),listOf(read,web))){
      val slot=checkNotNull(AppContinuation.capture(GoalPlan(steps),prompt,"owner",help){
        if(it==label)id else "other.app"
      })
      assertNull(slot.bind("owner",label){_,_->"other.app"})
      assertNull(slot.bind("other",label){_,_->id})
      val chosen=checkNotNull(slot.bind("owner",label){_,_->id})
      assertEquals(listOf(read.copy(target=label)),chosen.steps)
      assertTrue(chosen.continues)
      assertTrue(TaskHelp.Limit(label).accepts(chosen){it})
    }
  }

  private fun lookup(place:String)=PublicSearch.planned(GoalStep("search","网页","$place river levels",
    "Check $place water levels",requiredSite="station.dev",requireBody=true),"Compare river levels")
  private val towns=listOf(lookup("Eastvale"),lookup("Westford"))
  private fun receipt(i:Int)=PublicPage("网页",towns[i].text,listOf(
    PublicHit("Observation","https://station.dev/station/$i",body="Observed river level 2 metres.")),
    selectedByModel=true,requiredSite="station.dev")

  @Test fun retryOnlyUnansweredGoalsAndRetainReceiptOrder(){
    val done=receipt(0)
    val gap=PublicPage("网页",towns[1].text,requiredSite="station.dev")
    var attempts=0
    val result=SourceReview.fill("Compare river levels",towns,listOf(done,gap)){q,page,missing->
      assertSame(towns[1],q)
      assertSame(gap,page)
      assertTrue(missing.isEmpty())
      attempts++
      val revised=checkNotNull(SourceReview.revised(q,page){packet->
        assertFalse("Eastvale" in packet || "https" in packet)
        """{"retry":true,"query":"Westford river levels today"}"""
      })
      assertTrue(revised.siteAllowed() && revised.requireBody && revised.canSwitchIndex)
      assertEquals("site:station.dev Westford river levels today",revised.text)
      receipt(1).copy(term=revised.text)
    }
    assertEquals(1,attempts)
    assertSame(done,result.first())
    assertEquals(receipt(1),result.last())
    SourceReview.fill("Compare river levels",towns,result){_,_,_->error("already answered")}
    assertNull(SourceReview.revised(towns[1],gap){"""{"retry":true,"query":"site:other.org Westford"}"""})
  }

  @Test fun aRetryCannotRelabelAnUnrelatedPageOrReopenClosedWork(){
    val done=receipt(0)
    val gap=PublicPage("网页",towns[1].text,requiredSite="station.dev")
    for(page in listOf(gap.copy(reviewClosed=true),gap.copy(requestBlocked=true),
        gap.copy(needsSource=true),gap.copy(term="other"))){
      SourceReview.fill("Compare river levels",towns,listOf(done,page)){_,_,_->error("closed")}
    }
    val result=SourceReview.fill("Compare river levels",towns,listOf(done,gap)){_,_,_->
      receipt(1).copy(hits=listOf(PublicHit("wrong","https://outside.example/place",body="Wrong site")))
    }
    assertSame(gap,result.last())
  }

  @Test fun partialBodyRetainsOldFieldsWhenASecondSourceSuppliesTheGap(){
    val goal="请查 Alpha 和 Beta 的版本号、发布日期和更新内容"
    val queries=listOf("Alpha","Beta").map{PublicSearch.planned(GoalStep("search","网页",it,"$it releases"),goal)}
    fun page(i:Int,value:String,slug:String="release")=PublicPage("网页",queries[i].text,listOf(
      PublicHit(queries[i].text,"https://"+queries[i].text.lowercase()+".dev/"+slug,body=value)),selectedByModel=true)
    val original=listOf(page(0,"Alpha 1.0 发布于 2026-12-20。修复启动闪退。"),page(1,"Beta 2.0 发布于 2026-12-19。"))
    val supplement=page(1,"Beta 2.0 修复了登录错误。","changes")
    val filled=SourceReview.fill(goal,queries,original){q,_,missing->
      assertSame(queries[1],q)
      assertEquals(listOf(GoalCoverage.Field.NOTES),missing)
      supplement
    }
    assertSame(original.first(),filled.first())
    assertEquals(original.last().hits+supplement.hits,filled.last().hits)
    assertTrue(GoalCoverage.public(goal,filled).complete)
    val worse=SourceReview.fill(goal,queries,original){_,_,_->page(1,"Beta 3.0 发布于 2026-12-21。修复新问题。","other")}
    assertEquals(original,worse)
  }

  @Test fun mixedWritesAndDependentReadsCannotBeResumedAsAnAppPick(){
    val help=TaskHelp.appChoice("choose",listOf(label),false)
    for(unsafe in listOf(read.copy(tool="message"),read.copy(value="open"),read.copy(lookup=LookupTarget("contact","A")))){
      val plan=GoalPlan(listOf(web,unsafe))
      assertSame(plan,AppNameRecovery().resolve(prompt,plan,{false},{error("unsafe")},{error("unsafe")},{error("unsafe")}))
      assertNull(AppContinuation.capture(plan,prompt,"owner",help){error("unsafe")})
    }
  }
}
