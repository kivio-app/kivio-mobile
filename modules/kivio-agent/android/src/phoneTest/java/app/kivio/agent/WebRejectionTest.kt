package app.kivio.agent

import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Test

class WebRejectionTest {
  @Test fun aTopicMentionIsNotOutboundData(){
    val query=GoalStep("search","网页","Northern Lights radio drama cast")
    for(prompt in listOf("我说的是《午夜电话》这部广播剧，谁演的？",
        "刚才那个节目讲的是电子邮件的历史，查一下主创",
        "Did the lecture about phone design mention the first prototype?",
        "The subject was email. "+ "More context. ".repeat(12))){
      val planned=PublicSearch.planned(query,prompt)
      assertTrue(prompt,planned.siteAllowed())
      assertEquals(query.value,planned.text)
      assertFalse(planned.allowService || planned.allowBackup || planned.canSwitchIndex)
    }
    for(prompt in listOf("不要联网，查这部电话剧","只在应用里看邮件","查询我的电话",
        "查电话 123456789","查电话和私人联系人","查保密的邮件","查私密邮箱","查电话 123-456-7890","查我家附近的电话亭",
        "Read my email","Find the private phone directory")){
      assertEquals(prompt,WebRejection.SCOPE,PublicSearch.planned(query,prompt).rejection)
    }
    assertTrue(PublicSearch.planned(query,"查电话史",listOf(GoalStep("phone","A","inspect"))).siteDenied)
  }

  @Test fun topicDoesNotAuthorizeAValueOrAdditionalDestinations(){
    val request="给我查查《午夜电话》是谁执导的"
    val step=GoalStep("search","网页","午夜电话 导演")
    val query=PublicSearch.planned(step,request)
    assertTrue(query.siteAllowed())
    assertFalse(query.allowBackup || query.canSwitchIndex || query.allowService)
    val intent=SearchIntent.from(step,request,"",true)
    assertTrue(PublicWeb.indexTerm(step.value,intent))
    assertFalse(PublicWeb.indexTerm(step.value+" private",intent))
    assertFalse(PublicWeb.indexTerm("另一部电话剧",intent))
    assertFalse(PublicWeb.indexTerm(step.value,SearchIntent.from(step,request,"",false)))
    for(term in listOf("电话 123-456-7890","电话 我的好友","私人电话","午夜电话 address","电话 555555",
        "电话 010 (1234) 5678","午夜电话 010 (1234) 5678","电话 张某 新华路12号")){
      assertFalse(term,PublicSearch.planned(step.copy(value=term),request).siteAllowed())
    }
    assertTrue(PublicSearch.planned(step.copy(value="Phone Design documentary"),
      "Who made the film “Phone Design”?").siteAllowed())
  }

  @Test fun tokenizedTitlesKeepCompleteClausesWithoutAuthorizingPrivateData(){
    val request="查《北方档案：午夜电话》导演"
    val step=GoalStep("search","网页","午夜电话 导演")
    for(term in listOf("北方档案：午夜电话 导演","北方档案 午夜电话 导演","北方档案,午夜电话 导演","午夜电话 导演")){
      val query=PublicSearch.planned(step.copy(value=term),request)
      assertTrue(term,query.siteAllowed())
      assertFalse(query.canSwitchIndex || query.allowBackup || query.allowService)
    }
    // A title cannot authorize an index operator.
    for(term in listOf("北方档案:午夜电话 导演","电话 导演","午夜电话 555-123-4567","午夜电话 email","另一个电话 导演","午夜电话 我的联系人")){
      assertFalse(term,PublicSearch.planned(step.copy(value=term),request).siteAllowed())
    }
    assertFalse(PublicSearch.planned(step.copy(value="电话 导演"),"查《北方档案：电话》导演").siteAllowed())
    assertFalse(PublicSearch.planned(step,"只在应用里找《北方档案：午夜电话》").siteAllowed())
    assertFalse(PublicSearch.planned(step,"查《北方档案：午夜电话》导演",listOf(GoalStep("phone","A","inspect"))).siteAllowed())
  }

  @Test fun aBadArgumentVetoAndSourceMismatchRemainDistinct(){
    val step=GoalStep("search","网页","Northern | Lights")
    assertEquals(WebRejection.TERMS,PublicSearch.planned(step,"查节目").rejection)
    assertEquals(WebRejection.SITE,PublicSearch.planned(step,"只从 site:sample.org 查节目").rejection)
    assertEquals(WebRejection.SCOPE,PublicSearch.planned(step,"不要联网").rejection)
    for(term in listOf("Northern email","Northern location","Northern | Lights")){
      val invalid=step.copy(value=term)
      assertTrue(PublicSearch.planned(invalid,"查节目").siteDenied)
      assertEquals(listOf(""),PublicSearch.termRepair(GoalPlan(listOf(invalid)),"查节目"))
    }
    for(term in listOf("my private email","private records","Northern user:lin","site:a.dev Northern")){
      val plan=GoalPlan(listOf(step.copy(value=term)))
      assertNull(term,PublicSearch.termRepair(plan,"不要联网"))
    }
    val q=PublicSearch.planned(step,"不要联网")
    val trace=RunTrace()
    trace.page(q.scoped(PublicPage(q.source,q.text)),listOf("unpublished"))
    assertFalse("unpublished" in trace.snapshot().toString())
  }

  @Test fun blockedSearchesKeepTheirReasonThroughDispatchAndDelivery(){
    val cases=listOf(
      Triple(WebRejection.SCOPE,"范围","scope"),
      Triple(WebRejection.SITE,"站点","site"),
      Triple(WebRejection.TERMS,"检索词","search terms"))
    val queries=cases.mapIndexed{i,(reason,_,_)->
      PublicLookup.Query("网页","unpublished-$i",objective="check",siteDenied=true,
        requiredSite=if(reason==WebRejection.SITE)"hidden.dev" else "",rejection=reason)
    }
    val client=OkHttpClient.Builder().addInterceptor{error("blocked lookup reached the network")}.build()
    val lookup=PublicLookup(client)
    val pages=try{lookup.discover(queries)}finally{lookup.cancel()}
    val evidence=GoalEvidence()
    for((i,row) in cases.withIndex()){
      val (reason,zh,en)=row
      val page=pages[i]
      assertTrue(page.requestBlocked && page.needsSource && !page.verified && page.hits.isEmpty())
      assertEquals(reason,page.rejection)
      assertEquals(page.sourceGap(false),page.unavailable)
      evidence.add(page,queries[i].text)
      for(english in listOf(false,true)){
        val reply=HostedSearchReply(page,english).resolve({true}){error("nothing to summarize")}
        val text=reply.getString("text")
        assertFalse(reply.getBoolean("completed"))
        assertEquals(text,page.forAnswer().render(512,english))
        assertTrue(text.contains(if(english)en else zh,true))
        assertTrue(text.contains(if(english)"not sent" else "未发出请求"))
        assertFalse(page.term in text || "hidden.dev" in text)
      }
    }
    assertTrue(evidence.onlyBlockedSearch)
    for(text in listOf(evidence.render(1500),evidence.missing())){
      assertFalse("unpublished-" in text || "hidden.dev" in text)
      assertTrue(cases.all{it.second in text})
    }
  }

  @Test fun anUnclassifiedRejectionDoesNotInventASiteConflict(){
    val query=PublicLookup.Query("网页","unpublished",siteDenied=true)
    val page=query.scoped(PublicPage(query.source,query.text))
    assertNull(page.rejection)
    assertTrue(page.requestBlocked)
    assertEquals("The web search was not sent.",page.sourceGap(true))
    assertFalse("来源" in page.render(512))
  }

  @Test fun lackOfEvidenceAfterAnAllowedSearchIsNotARejection(){
    val query=PublicLookup.Query("网页","guide")
    val page=query.scoped(PublicPage(query.source,query.text,needsSource=true))
    assertFalse(page.requestBlocked)
    assertNull(page.rejection)
    assertTrue("核实" in checkNotNull(page.sourceGap(false)))
    assertFalse("not sent" in checkNotNull(page.sourceGap(true)))
  }
}
