package app.kivio.agent

import java.time.ZonedDateTime
import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelResearchTest {
  @Test fun aLongerWordCannotDisplaceAnIndependentNameOrCloseTheReviewEarly(){
    for((name,other) in listOf("Elm" to "Elmwood","Atlas" to "Atlassian")){
      val goal="What is $name?"
      val query=PublicSearch.planned(GoalStep("search","网页",name,goal),goal)
      val noise=(1..4).map{hit(it,snippet="$other hosts a design retrospective in gallery $it.")}
      val exact=hit(5,snippet="$name is a public garden with a glass conservatory.")
      val engine=Engine{"""{"action":"stop"}"""}
      fun review(hits:List<PublicHit>):PublicPage {
        val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
        return ModelResearch(query,engine,budget,{true}){_,_->}.run(PublicPage("网页",name,hits))
      }
      for(order in listOf(noise+exact,listOf(exact)+noise))assertEquals(listOf(exact),review(order).hits)
      assertTrue(engine.packets.isEmpty())
      assertFalse(review(noise).reviewSnippets)
      assertTrue(engine.packets.isNotEmpty())
    }
  }

  @Test fun shortTextQuestionCarriesMatchingSnippetsDirectlyToTheAnswerWithLocalSourceIds(){
    val goal="What is Elmwood?"
    val query=PublicSearch.planned(GoalStep("search","网页","Elmwood",goal),goal)
    val other=hit(1,snippet="Pine Hill is a sculpture collection.").copy(label="Elmwood")
    val entry=hit(2,snippet="Elmwood is a public garden with a glass conservatory.")
    val first=PublicPage("网页",query.text,listOf(other,entry))
    val engine=Engine{error("no additional reviewer")}
    val budget=ModelResearch.Budget(listOf(query),goal,answerReview=true)
    val result=ModelResearch(query,engine,budget,{true}){_,_->}.run(first)
    assertTrue(result.reviewSnippets)
    assertEquals(listOf(entry),result.hits)
    assertFalse(result.verified || result.answerSupported || result.selectedByModel)
    assertTrue(engine.requests.isEmpty() && engine.packets.isEmpty())
    val trace=RunTrace().apply{page(first)}
    val host=HostedSearchReply(result,true,goal)
    val input=JSONObject().put("provider",JSONObject()).put("prompt",goal)
    val answer=host.resolvePublic(input,{true}){req->
      assertTrue(req.optBoolean("public_evidence"))
      val urls=SourceCitations.prepare(req,trace.snapshot(),listOf(result))
      assertEquals(listOf(entry.url),urls)
      val doc=req.getJSONObject("context").getString("document")
      assertTrue(entry.snippet in doc && "[[S1]]" in doc)
      assertFalse(other.snippet in doc || other.url in doc)
      val claims=ClaimSources(listOf(result),true,goal)
      val text=SourceCitations.resolve("Elmwood is a public garden. [[S1]]",urls,false,claims)
      JSONObject().put("text",text).put("snapshot","discard").put("calls",org.json.JSONArray())
        .put("citationAccepted",claims.cited).put("publicEvidenceRead",true)
    }
    assertTrue(entry.url in answer.getString("text"))
    assertFalse(answer.optBoolean("completed") || answer.has("snapshot"))
    assertFalse(ModelResearch.Budget(listOf(query,query.copy(text="Other")),goal,answerReview=true).reviewInAnswer)
    val current=ModelResearch.Budget(listOf(query),"What is Elmwood's latest version?",answerReview=true)
    assertFalse(current.allowPreview)
    assertTrue(current.reviewInAnswer)
  }

  @Test fun aNewlyProposedAliasNeedsNoAdditionalSelectionBeforeAnswering(){
    val goal="你听说过云杉塔吗？"
    val query=PublicSearch.planned(GoalStep("search","网页","云杉塔",goal),goal)
    val engine=Engine{"""{"tool":"search_web","query":"Spruce Tower"}"""}
    val other=hit(1,snippet="Old newspaper about an unrelated local museum.")
    val alias=hit(2,snippet="Spruce Tower houses an astronomical observatory.")
    val second=hit(3,snippet="Spruce Tower offers telescope making workshops.")
    engine.fetch={q->PublicPage("网页",q.text,listOf(alias,second))}
    val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query),goal,answerReview=true),
      {true}){_,_->}.run(PublicPage("网页",query.text,listOf(other)))
    assertEquals(1,engine.packets.size)
    assertEquals(1,engine.requests.size)
    assertEquals("Spruce Tower",result.candidateName)
    assertEquals(listOf(alias,second),result.hits)
    val host=HostedSearchReply(result,false,goal)
    assertFalse(host.conversational)
    host.resolvePublic(JSONObject().put("provider",JSONObject()),{true}){req->
      val doc=req.getJSONObject("context").getString("document")
      assertTrue("hypothesis" in doc && alias.snippet in doc && second.snippet in doc && other.url !in doc)
      assertTrue(req.optBoolean("public_evidence"))
      JSONObject().put("error","timeout")
    }
  }

  @Test fun optionalDiscoveryDoesNotStartASecondReviewOrSpendAnotherSearch(){
    val goal="聊聊 Aurora 的设计理念"
    val raw="""{"tool":"search_web","query":"Aurora","objective":"Aurora design","searchPriority":"optional"}"""
    val step=GoalPlan.decode(raw).steps.single()
    assertTrue(step.backgroundSearch)
    assertEquals(step,GoalPlan.decode(step.json().toString()).steps.single())
    val query=PublicSearch.planned(step,goal)
    assertTrue(query.backgroundSearch)
    val engine=Engine{error("optional discovery must not schedule a second planner")}
    val budget=ModelResearch.Budget(listOf(query),goal)
    val before=budget.remaining()
    val result=ModelResearch(query,engine,budget,{true}){_,_->}.run(PublicPage("网页",query.text,
      listOf(PublicHit("Aurora Studio","https://example.org/a",snippet="Aurora design"))))
    assertEquals(0,engine.packets.size)
    assertEquals(before,budget.remaining())
    assertFalse(result.verified || result.answerSupported)
    for(request in listOf("请联网核实 Aurora 的设计理念","Aurora 最新版本是多少？","Read the original article for Aurora")){
      assertFalse(PublicSearch.planned(step,request).backgroundSearch)
    }
    assertFalse(PublicSearch.planned(step.copy(requireBody=true),goal).backgroundSearch)
    assertFalse(GoalPlan.decode(raw.replace("optional","required")).steps.single().backgroundSearch)
  }

  @Test fun optionalQueryWordsAreNotAnEntityOrAnExactQuote(){
    val goal="聊聊 Aurora 的设计理念"
    val term="Aurora design philosophy"
    val query=PublicSearch.planned(GoalStep("search","网页",term,goal,backgroundSearch=true),goal)
    assertTrue(query.backgroundSearch && !query.nameLookup)
    val title="A heading without additional information"
    val noise=hit(1,snippet="An unrelated collection of classical sculpture.")
    val source=hit(2,snippet="Design at Aurora focuses on legibility and accessible contrast.")
    val first=PublicPage("网页",term,listOf(hit(3,snippet=title).copy(label=title),noise,
      hit(4,snippet=noise.snippet),source))
    val engine=Engine{error("background needs no separate review")}
    fun preview(page:PublicPage,allow:Boolean=true):PublicPage{
      val budget=ModelResearch.Budget(listOf(query),goal,answerReview=allow)
      return ModelResearch(query,engine,budget,{true}){_,_->}.run(page)
    }
    val result=preview(first)
    assertTrue(result.reviewSnippets && result.reviewClosed)
    assertFalse(result.verified || result.selectedByModel || result.answerSupported)
    assertEquals(listOf(noise,source),result.hits)
    val search=HostedSearchReply(result,false,goal,term,backgroundSearch=true)
    assertTrue(search.supplementary && !search.conversational)
    val trace=RunTrace().apply{page(first)}
    val reply=search.resolvePublic(JSONObject().put("provider",JSONObject()).put("prompt",goal),{true}){req->
      assertTrue(req.getBoolean("public_background") && req.getBoolean("public_evidence"))
      val urls=SourceCitations.prepare(req,trace.snapshot(),listOf(result))
      assertEquals(listOf(noise.url,source.url),urls)
      val document=req.getJSONObject("context").getString("document")
      assertTrue(source.snippet in document && title !in document && "[[S2]]" in document)
      val claims=ClaimSources(listOf(result),false,goal)
      val text=SourceCitations.resolve("Aurora 重视易读性和对比度。[[S2]]",urls,false,claims)
      JSONObject().put("text",text).put("snapshot","discard").put("calls",org.json.JSONArray())
        .put("publicEvidenceRead",true).put("citationAccepted",claims.cited)
    }
    assertTrue(source.url in reply.getString("text") && noise.url !in reply.getString("text"))
    assertFalse(reply.has("snapshot") || reply.optBoolean("completed"))
    assertFalse(preview(first,false).reviewSnippets)
    assertFalse(preview(first.copy(hits=first.hits.take(1))).reviewSnippets)
    assertFalse(preview(first.copy(hits=emptyList())).reviewSnippets)
    assertFalse(HostedSearchReply(result,false,goal,term).supplementary)
    assertFalse(HostedSearchReply(result,false,"Aurora 最新版本是多少？",term,backgroundSearch=true).supplementary)
    assertTrue(engine.requests.isEmpty() && engine.packets.isEmpty())
  }

  private fun release(name:String)=PublicLookup.Query("网页",name,objective="$name 的版本号、发布日期和更新内容",requireBody=true)
  private val alpha=release("Aurora")
  private val beta=release("Borealis")
  private val releasePage=PublicPage("网页",beta.text,listOf(
    hit(2,"Borealis 2.4。修复蓝牙连接。").copy(label=beta.text),
    hit(3,snippet="Borealis 2.4 发布于 2026-12-21。").copy(label=beta.text)))

  @Test fun separateLocalWindowsCloseDifferentFieldsBeforeAnyFurtherRequest(){
    val first=hit(1,"Aurora 1.4。").copy(label=alpha.text,
      remainingText="发布日期 2026-12-21。".padEnd(2500,'x')+"新增离线地图。")
    val engine=Engine{"""{"use":[1]}"""}
    val budget=ModelResearch.Budget(listOf(alpha,beta))
    val before=budget.remaining()
    val result=ModelResearch(alpha,engine,budget,{true}){_,_->}.run(PublicPage("网页",alpha.text,listOf(first)))
    assertTrue(GoalCoverage.public(alpha.objective!!,listOf(result)).complete)
    assertEquals("local windows must not spend the network budget",before,budget.remaining())
    assertEquals(1,engine.packets.size)
    assertTrue(engine.requests.isEmpty())
    val changed=first.copy(remainingText="发布日期 2026-12-21。".padEnd(2500,'x')+"Aurora 2.9 新增离线地图。")
    val partial=ModelResearch(alpha,engine,budget,{true}){_,_->}.run(PublicPage("网页",alpha.text,listOf(changed)))
    assertEquals(2,GoalCoverage.public(alpha.objective!!,listOf(partial)).confirmed)
    assertEquals(before,budget.remaining())
  }

  @Test fun onlyTheUnfinishedReleaseRequestsTheDateAndTheCompletedQueryCannotRestart(){
    for(decision in listOf("both","duplicate","original")){
      val budget=ModelResearch.Budget(listOf(alpha,beta))
      val initial=budget.remaining()
      val engine=Engine{packet->
        if(packet.getString("originalQuery")==alpha.text)return@Engine """{"use":[1]}"""
        assertEquals(beta.text,packet.getString("originalQuery"))
        assertFalse(packet.optBoolean("selectionOnly"))
        val history=packet.getJSONArray("attempts")
        when{
          history.length()==1->{
            assertEquals("""["发布日期"]""",packet.getJSONArray("openFields").toString())
            """{"tool":"read_source","source_id":2}"""
          }
          decision=="both"->"""{"use":[1,2]}"""
          decision=="duplicate" && history.length()==2->"""{"tool":"search_web","query":"Aurora"}"""
          else->{
            if(decision=="duplicate")assertRejected(packet)
            """{"use":[1]}"""
          }
        }
      }
      var reads=0
      engine.read={
        reads++
        assertEquals(listOf(releasePage.hits.last().url),it.map{hit->hit.url})
        releasePage.copy(hits=listOf(it.single().copy(body="Borealis 2.4 发布于 2026-12-21。")))
      }
      val done=PublicPage("网页",alpha.text,listOf(hit(1,"Aurora 1.4 发布于 2026-12-20。新增地图。")))
      val a=ModelResearch(alpha,engine,budget,{true}){_,_->}.run(done)
      val b=ModelResearch(beta,engine,budget,{true}){_,p->
        assertFalse(p.selectedByModel || p.verified)
        assertTrue(p.hits.any{it.body==releasePage.hits.first().body})
      }.run(releasePage)
      assertEquals(1,reads)
      assertEquals(1,engine.packets.count{it.optString("originalQuery")==alpha.text})
      assertTrue(engine.requests.isEmpty())
      assertEquals(initial-1,budget.remaining())
      val coverage=GoalCoverage.public(alpha.objective!!,listOf(a,b))
      assertEquals(if(decision=="both")6 else 5,coverage.confirmed)
      assertEquals(if(decision=="both")2 else 1,b.hits.size)
      assertTrue(b.verified && b.selectedByModel)
      assertEquals(a.hits.single().url,done.hits.single().url)
    }
  }

  @Test fun wrongVersionAmbiguityFailureAndCancellationDoNotRestartTheBatch(){
    val source=releasePage.hits.last()
    for(mode in listOf("wrong","duplicate","network","cancel","declined","noBody")){
      val q=if(mode=="noBody")beta.copy(requireBody=false) else beta
      val budget=ModelResearch.Budget(listOf(alpha,q))
      var live=true
      val engine=Engine{packet->
        if(mode=="cancel")live=false
        val history=packet.getJSONArray("attempts")
        if(mode in listOf("network","cancel") && history.length()==1)
          """{"tool":"read_source","source_id":2}"""
        else{
          if(mode=="network")assertEquals("NO_RESPONSE",history.getJSONObject(1).getString("issue"))
          """{"use":[1]}"""
        }
      }
      var reads=0
      engine.read={reads++;null}
      val page=when(mode){
        "wrong"->releasePage.copy(hits=listOf(releasePage.hits.first(),source.copy(snippet="Borealis 3.0 发布于 2026-12-20。")))
        "duplicate"->releasePage.copy(hits=releasePage.hits+source.copy(url=hit(4).url))
        "declined"->releasePage.copy(hits=listOf(releasePage.hits.first(),source.copy(snippet="Aurora 2.4 发布于 2026-12-20。",label="Aurora")))
        else->releasePage
      }
      val run=ModelResearch(q,engine,budget,{live}){_,p->
        assertEquals(releasePage.hits.first().body,p.hits.single{it.body.isNotBlank()}.body)
        assertFalse(p.verified)
      }
      if(mode=="cancel")assertThrows(CancellationException::class.java){run.run(page)}
      else assertEquals(releasePage.hits.first().body,run.run(page).hits.single().body)
      assertEquals(mode,if(mode=="network")1 else 0,reads)
      assertTrue(engine.requests.isEmpty())
      assertEquals(if(mode=="network")2 else 1,engine.packets.size)
    }
  }

  @Test fun missingReleaseFieldsUseAnExistingWindowWithoutAnotherSearchOrModelCall(){
    val query=PublicLookup.Query("网页","Aurora",objective="Aurora 的版本号、发布日期和更新内容")
    val doc=hit(1,"Aurora 2.4。").copy(label="Aurora",remainingText="发布日期 2026-12-21。修复蓝牙连接。")
    val engine=Engine{"""{"use":[1]}"""}
    val budget=ModelResearch.Budget(listOf(query))
    val before=budget.remaining()
    val answer=ModelResearch(query,engine,budget,{true}){_,_->}.run(PublicPage("网页",query.text,listOf(doc)))
    assertTrue(answer.verified)
    assertTrue("2026-12-21" in answer.hits.single().body)
    assertEquals(before,budget.remaining())
    assertEquals(1,engine.packets.size)
    assertTrue(engine.requests.isEmpty())
  }
  @Test fun noDeviceAccessStillAllowsPublicSearchAndConversation(){
    assertEquals(0,AgentContext.availableApps{throw SecurityException()}.length())
    for(reply in listOf("""{"tool":"chat"}""","""{"tool":"search","target":"网页","value":"weather forecast"}""")){
      val plan=GoalPlan.decode(reply)
      assertTrue(plan.device.isEmpty())
      assertNull(DeviceRoute.direct("ordinary request",plan,emptyList(),SetupStep.CONTROLS))
    }
  }
  @Test fun onlyAnExactExcerptCanCompleteAPreviewWithoutAnOriginal(){
    val preview=page(hit(1,snippet="USD/CNY 7.1 at 09:15 UTC today."))
    for(quote in listOf("USD/CNY 7.1 at 09:15 UTC","USD/CNY 7.1 at 12:45 UTC")){
      val e=Engine{"""{"excerpts":[{"id":1,"quote":"$quote"}]}"""}
      val log=RunTrace()
      val answer=TaskResearch.reviewAll(listOf(q),listOf(preview),e,5000,log).single()
      assertFalse(answer.verified)
      assertEquals(quote.contains("09:15"),answer.answerSupported)
      assertEquals(answer.answerSupported,log.snapshot().getJSONObject(0).optBoolean("answerSupported"))
      assertFalse(answer.copy(hits=listOf(hit(2,snippet=quote))).answerSupported)
    }
  }
  @Test fun explicitReadingNeverSettlesForAMatchingPreview(){
    val step=GoalStep("search","网页","publisher report")
    val raw=PublicSearch.planned(step,"Read their official release notes.")
    assertTrue(raw.requireBody)
    assertTrue(PublicSearch.planned(step,"帮我读一下网页正文").requireBody)
    assertFalse(PublicSearch.planned(step,"不要读原文，只看摘要").requireBody)
    val planned=GoalPlan.decode("""{"tool":"search","target":"网页","value":"publisher report","requireBody":true}""")
    assertTrue(PublicSearch.planned(GoalPlan.decode(planned.encode()).steps.single(),"核实细节").requireBody)
    val preview=PublicPage(raw.source,raw.text,listOf(hit(1,snippet="short summary")))
    for(reply in listOf("""{"use":[1]}""","""{"excerpts":[{"id":1,"quote":"short summary"}]}""")){
      val answers=Engine{p->
        assertTrue(p.getBoolean("requireBody"))
        if(p.getJSONArray("attempts").length()==1)reply else """{"use":[1]}"""
      }
      answers.read={preview.copy(hits=listOf(it.single().copy(body="original material")))}
      val answer=TaskResearch.reviewAll(listOf(raw),listOf(preview),answers,5000,null).single()
      assertTrue(answer.verified && !answer.answerSupported)
      assertEquals("original material",answer.hits.single().body)
      val miss=TaskResearch.reviewAll(listOf(raw),listOf(preview),Engine{reply},5000,null).single()
      assertFalse(miss.verified || miss.answerSupported)
    }
  }
  @Test fun aLaterPassageCanSupplyTheAnswerWithoutAnotherNetworkRead(){
    val source=hit(1)
    val original=PublicDocument.observe(source,
      "<main>Title "+ "More prose ".repeat(315)+"Final finding 173. "+"Appendix ".repeat(500)+"</main>"){error("blocked")}!!.hit
    assertFalse("173" in original.body)
    var n=0
    val reader=Engine{p->
      val row=p.getJSONArray("sources").getJSONObject(0)
      if(++n==1){
        assertTrue(row.getBoolean("canReadMore"))
        """{"readMore":1}"""
      }else{
        assertTrue("Final finding 173" in row.getString("body"))
        """{"use":[1]}"""
      }
    }
    val result=TaskResearch.reviewAll(listOf(q),listOf(page(original)),reader,5000,null).single()
    assertTrue(result.verified && result.hits.single().remainingText.isEmpty())
    assertTrue("Final finding 173" in result.render(4000))
    assertTrue(reader.requests.isEmpty())
  }
  @Test fun ordinaryReadsFinishShortSentencesInBothDocumentsBeforeAskingForASelection(){
    assertFalse(q.requireBody)
    assertTrue(ModelResearch.RULE.toByteArray().size<=4800)
    val e=Engine{packet->
      assertTrue(packet.toString().toByteArray().size<=23_850)
      if(packet.getJSONArray("attempts").length()==1)"""{"read":[1,2]}"""
      else{
        val sources=packet.getJSONArray("sources")
        assertEquals(2,sources.length())
        for(i in 0..1){
          val row=sources.getJSONObject(i)
          val label="研究 "+row.getInt("id")
          assertTrue(row.getString("body").endsWith(label+" 每单位为 7.125 美元。"))
          assertTrue(row.getBoolean("canReadMore"))
          assertFalse(row.getBoolean("sourceTruncated"))
        }
        """{"use":[{"id":1,"quote":"研究 1"},{"id":2,"quote":"研究 2"}]}"""
      }
    }
    var reads=0
    e.read={items->
      reads++
      val hits=items.map{source->
        val start=("。研究 "+source.label.last()).padStart(3200,'文')
        val html="<main>"+start+" 每单位为 7.125 美元。未展示的其他内容。</main>"
        checkNotNull(PublicDocument.observe(source,html){error("blocked")}).hit
      }
      PublicPage(q.source,q.text,hits)
    }
    val result=TaskResearch.reviewAll(listOf(q),listOf(page(hit(1),hit(2))),e,5000,null).single()
    assertTrue(result.verified)
    assertEquals(1,reads)
    assertEquals(2,e.packets.size)
    val rendered=result.render(1000)
    for(i in 1..2){
      assertTrue(hit(i).url in rendered)
      assertTrue("研究 "+i+" 每单位为 7.125 美元。" in rendered)
    }
    assertFalse("未展示" in rendered)
  }

  @Test fun aFinalSelectionCanKeepAnEarlierSentenceButCannotPromoteASkippedPassage(){
    val sentence="The opening figure was 23.75 units."
    val doc=hit(1,"Background. ".repeat(100)+sentence+" Other data. ".repeat(100)).copy(
      remainingText="Unreviewed material".padEnd(2500,'x')+"Last paragraph.")
    val e=Engine{packet->
      val row=packet.getJSONArray("sources").getJSONObject(0)
      if(row.getInt("passage")==1){
        assertTrue(sentence in row.getString("body"))
        """{"tool":"read_source","source_id":1,"passage":3,"keep":"23.75 units"}"""
      }else{
        assertEquals(3,row.getInt("passage"))
        assertEquals("23.75 units",row.getJSONArray("kept").getString(0))
        assertFalse("Unreviewed" in packet.toString())
        """{"use":[1]}"""
      }
    }
    val result=TaskResearch.reviewAll(listOf(q),listOf(page(doc)),e,5000,null).single()
    assertTrue(result.verified)
    assertEquals(listOf("23.75 units"),result.hits.single().passages?.saved)
    assertTrue(sentence in result.render(500))
    assertFalse("Unreviewed" in result.hits.single().body)
    assertTrue(e.requests.isEmpty())
  }
  @Test fun readingTheEndPreservesEarlierFindingsAndNeverIncludesSkippedMaterial(){
    val source=hit(1,"Intro "+"x".repeat(2500)+" Original date 1972.").copy(
      remainingText="a".repeat(1200)+"Middle event in May."+"b".repeat(1280)+
        "Unreviewed passage.".padEnd(2500,'c')+"d".repeat(1100)+"Final count is 307."+"e".repeat(1200))
    var n=0
    val reader=Engine{p->
      val row=p.getJSONArray("sources").getJSONObject(0)
      assertEquals(4,row.getInt("passages"))
      assertTrue(row.getString("body").length<=3200)
      when(++n){
        1->"""{"readMore":{"id":1,"keep":"Original date 1972."}}"""
        2->{
          assertEquals(2,row.getInt("passage"))
          assertTrue(row.getString("body").contains("Middle event in May."))
          """{"readMore":{"id":1,"passage":4,"keep":"Middle event in May."}}"""
        }
        else->{
          assertEquals("[3]",row.getJSONArray("unread").toString())
          assertEquals(4,row.getInt("passage"))
          """{"use":[{"id":1,"quote":"Final count is 307."}]}"""
        }
      }
    }
    val result=TaskResearch.reviewAll(listOf(q),listOf(page(source)),reader,5000,null).single()
    assertTrue(result.verified && result.hits.single().remainingText.isEmpty())
    for(limit in listOf(500,10400)){
      val answer=result.render(limit)
      assertTrue(answer.length<=limit)
      assertTrue("Original date 1972." in answer && "Middle event in May." in answer && "Final count is 307." in answer)
      assertFalse(answer.contains("Unreviewed passage"))
    }
    assertTrue(reader.requests.isEmpty())
  }
  @Test fun aLocalPhraseLocatesAnUnreadSectionWithoutSendingThePhraseOrSkippedText(){
    val doc=hit(1,"Report opening.").copy(remainingText="Skipped material.".padEnd(2500,'a')+
      "Practical limitations. The device weighs six kilograms.")
    var turn=0
    val reader=Engine{p->
      val row=p.getJSONArray("sources").getJSONObject(0)
      when(++turn){
        1->"""{"readMore":{"id":1,"find":"wrong term"}}"""
        2->{
          assertRejected(p)
          assertFalse("wrong term" in p.toString() || "Skipped material" in p.toString())
          """{"readMore":{"id":1,"find":"practical LIMITATIONS"}}"""
        }
        else->{
          assertEquals(3,row.getInt("passage"))
          assertTrue("six kilograms" in row.getString("body"))
          """{"use":[1]}"""
        }
      }
    }
    val result=TaskResearch.reviewAll(listOf(q),listOf(page(doc)),reader,5000,null).single()
    assertTrue(result.verified && "six kilograms" in result.render(1500))
    assertFalse("Skipped material" in result.render(1500))
    assertTrue(reader.requests.isEmpty())
  }
  @Test fun fabricatedOrUnseenHighlightsAndInvalidOffsetsCannotEnterAReceipt(){
    val article=ArticleWindows(hit(1,"Intro "+"x".repeat(2500)).copy(
      remainingText="a".repeat(2499)+"🐟Here is the last finding."))
    article.keep("Made up")
    article.keep("last finding")
    for(no in listOf(0,1,4,99))assertNull(article.next(JSONObject().put("passage",no)))
    article.show(2)
    assertNull(article.next(JSONObject().put("passage",2)))
    assertFalse(article.receipt().body.contains("last finding"))
    assertTrue(article.show(3).body.contains("🐟Here is"))
    assertTrue(article.receipt().passages!!.saved.isEmpty())
    assertNull(article.next(null))
    for(limit in 1..500){
      val text=page(article.receipt()).render(limit)
      assertTrue(text.length<=limit)
      assertEquals(text,text.toByteArray().toString(Charsets.UTF_8))
    }
  }
  @Test fun twoIndependentQuestionsAreBothReadAndIncludedWhenOneNeedsAnotherSearch(){
    val left=q.copy(text="left",objective="Left publication",requireBody=true)
    val right=q.copy(text="right",objective="Right publication",requireBody=true)
    val engine=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>)=queries.map{
        PublicPage(it.source,it.text,listOf(hit(2,snippet="second")))
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=
        PublicPage(query.source,query.text,hits.map{it.copy(body="Read "+it.label)})
      override fun review(input:String):String{
        val rows=JSONObject(input).getJSONArray("sources")
        return when{
          rows.length()==0->"""{"query":"alternate public source"}"""
          rows.getJSONObject(0).has("body")->"""{"use":[1]}"""
          else->"""{"read":[1]}"""
        }
      }
    }
    val pages=TaskResearch.reviewAll(listOf(left,right),listOf(
      PublicPage(left.source,left.text,listOf(hit(1,snippet="first"))),
      PublicPage(right.source,right.text,unavailable=PublicLookup.Failure.LOGIN_REQUIRED.description)),engine,5000,null)
    assertTrue(pages.all{it.verified && it.selectedByModel})
    val evidence=GoalEvidence()
    pages.forEach(evidence::add)
    assertTrue(evidence.multiplePublicOnly)
    val rendered=evidence.render(1000)
    assertTrue("Read source1" in rendered && "Read source2" in rendered)
    evidence.add("phone data")
    assertFalse(evidence.multiplePublicOnly)
  }
  private val q=PublicSearch.planned(GoalStep("search","网页","USD CNY","今天 175 美元能换多少人民币？"),"帮我查今天的兑换比例")
  private fun hit(n:Int,text:String="",snippet:String="")=PublicHit("source$n","https://publisher.dev/doc/$n",snippet,text)
  private fun page(vararg hits:PublicHit)=PublicPage(q.source,q.text,hits.toList())
  private fun assertRejected(packet:JSONObject){
    assertFalse(packet.optBoolean("selectionOnly"))
    assertTrue(packet.getString("feedback").isNotBlank())
    val history=packet.getJSONArray("attempts")
    val last=history.getJSONObject(history.length()-1)
    assertEquals("rejected",last.getString("tool"))
    assertTrue(last.getString("issue").isNotBlank())
  }
  private class Engine(val decide:(JSONObject)->String):TaskResearch.Engine{
    val requests=mutableListOf<PublicLookup.Query>()
    val packets=mutableListOf<JSONObject>()
    var fetch:(PublicLookup.Query)->PublicPage={PublicPage(it.source,it.text)}
    var read:(List<PublicHit>)->PublicPage?={null}
    override fun search(queries:List<PublicLookup.Query>)=queries.map{requests+=it;fetch(it)}
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=read(hits)
    override fun review(input:String):String{
      val packet=JSONObject(input)
      packets+=packet
      return decide(packet)
    }
    override fun cancel(){}
  }
  @Test fun alternativeSpellingsBelongToOneInquiryAndRemainModelChoices(){
    val prompt="你听说过青山湖剧院吗？"
    val initial=GoalStep("search","网页","青山湖剧院","查原名")
    val alternative=initial.copy(value="Verdant Hall",objective="核对外文名称")
    val proposals=GoalPlan(listOf(initial,alternative))
    val grouped=PublicSearch.oneInquiry(prompt,proposals)
    val step=grouped.steps.single()
    assertEquals(prompt,step.objective)
    assertFalse(step.json().has("alternativeQueries"))
    val query=PublicSearch.planned(step,prompt)
    for(accept in listOf(true,false)){
      val engine=Engine{packet->
        if(packet.getString("query")==initial.value){
          assertEquals(alternative.value,packet.getJSONArray("alternativeQueries").getString(0))
          assertEquals(0,packet.getJSONArray("sources").length())
          if(accept)"""{"tool":"search_web","query":"Verdant Hall"}""" else "{}"
        }else "{}"
      }
      val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
        .run(PublicPage(query.source,query.text))
      assertFalse(result.verified || result.answerSupported)
      assertEquals(if(accept)listOf(alternative.value) else emptyList<String>(),engine.requests.map{it.text})
    }
    assertTrue(PublicSearch.oneInquiry(prompt,GoalPlan(listOf(initial,alternative.copy(requireBody=true))))
      .steps.single().requireBody)
    val scoped=initial.copy(value="Verdant calendar",requiredSite="hall.dev",requireBody=true)
    val mixed=PublicSearch.oneInquiry(prompt,GoalPlan(listOf(initial,scoped,alternative)))
    assertEquals(2,mixed.steps.size)
    assertEquals(listOf(alternative.value),mixed.steps.first().alternativeQueries)
    assertFalse(mixed.steps.first().requireBody)
    assertSame(scoped,mixed.steps.last())
    val reversed=PublicSearch.oneInquiry(prompt,GoalPlan(listOf(scoped,initial,alternative)))
    assertSame(scoped,reversed.steps.first())
    assertEquals(mixed.steps.first(),reversed.steps.last())
    for(other in listOf("介绍青山湖剧院和城市剧院","青山湖剧院的官网和地址","你知道两个版本的发布日期吗？",
        "不要联网，介绍青山湖剧院","介绍青山湖剧院的最新演出")){
      assertSame(other,proposals,PublicSearch.oneInquiry(other,proposals))
    }
    for(plan in listOf(proposals.copy(continues=true),proposals.copy(skill="named"),
        GoalPlan(listOf(initial,alternative.copy(requiredSite="hall.dev"))),
        GoalPlan(listOf(initial,alternative.copy(value="site:hall.dev Verdant"))),
        GoalPlan(listOf(initial,alternative.copy(value="Verdant 3.2.1"))),
        GoalPlan(listOf(initial,GoalStep("phone","Gallery"))))){
      assertSame(plan,PublicSearch.oneInquiry(prompt,plan))
    }
  }

  @Test fun similarTitlesReachTheNextDecisionAndSurviveAnEmptyOrInterruptedRewrite(){
    val goal="你听说过青山湖剧院吗？"
    val query=PublicSearch.planned(GoalStep("search","网页","青山湖剧院","辨认青山湖剧院"),goal)
    val related=hit(1,snippet="unverified biography").copy(label="Parallel · 青山湖艺术中心 (Verdant Hall)")
    val unrelated=hit(2,snippet="unrelated").copy(label="海湾剧院")
    for(interrupted in listOf(true,false)){
      val engine=Engine{input->
        assertTrue(input.getBoolean("identify"))
        assertEquals(listOf(related.evidenceTitle),input.getJSONArray("possibleTitles").let{List(it.length(),it::getString)})
        assertEquals(0,input.getJSONArray("sources").length())
        assertFalse(listOf("Parallel",unrelated.label,related.snippet,related.url).any{it in input.toString()})
        if(interrupted)throw java.net.SocketTimeoutException()
        if(input.getJSONArray("attempts").length()>1){
          assertEquals("Verdant Theatre",input.getString("query"))
          assertTrue(input.getBoolean("canQuery"))
          return@Engine "{}"
        }
        """{"tool":"search_web","query":"Verdant Theatre"}"""
      }
      engine.read={error("Similar titles do not qualify a source for reading")}
      val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
        .run(PublicPage(query.source,query.text,listOf(related,unrelated)))
      assertEquals(if(interrupted)0 else 1,engine.requests.size)
      assertEquals(2,engine.packets.size)
      if(interrupted)assertTrue(engine.packets.all{it.getJSONArray("attempts").length()==1})
      assertTrue(result.hits.isEmpty() && result.reviewClosed && result.unresolvedIdentity(goal))
      assertFalse(result.verified || result.answerSupported || related.evidenceTitle in result.render(3000))
      var delivered=false
      val reply=HostedSearchReply(result,false,goal).resolvePublic(JSONObject().put("provider",JSONObject()),{true}){request->
        val document=request.getJSONObject("context").getString("document")
        assertTrue(related.evidenceTitle in document)
        assertFalse(listOf(unrelated.label,related.snippet,related.url,"Parallel").any{it in document})
        delivered=true
        JSONObject().put("text","可能是 Verdant Hall。[[S1]]").put("snapshot","discard")
          .put("calls",org.json.JSONArray()).put("publicEvidenceRead",true)
      }
      assertTrue(delivered)
      assertFalse(reply.getBoolean("completed") || reply.has("snapshot") || "[[S1]]" in reply.getString("text"))
    }
  }

  @Test fun anEmptyRewordingCanBeCorrectedWithoutGrantingAccessToUnrelatedDocuments(){
    val q=PublicSearch.planned(GoalStep("search","网页","Orreo","Identify Orreo"),"What is Orreo?")
    for(cancel in listOf(false,true)){
      var active=true
      val engine=Engine{packet->
        when(packet.getJSONArray("attempts").length()){
          1->"""{"tool":"search_web","query":"Orrio"}"""
          2->{
            assertEquals(0,packet.getJSONArray("sources").length())
            assertFalse("Private guess" in packet.toString())
            if(cancel)active=false
            """{"tool":"search_web","query":"Orion"}"""
          }
          3->"""{"tool":"read_source","source_id":2}"""
          else->"""{"use":[2]}"""
        }
      }
      engine.fetch={q2->PublicPage(q2.source,q2.text,if(q2.text=="Orion")
        listOf(hit(2).copy(label="Orion")) else emptyList())}
      engine.read={picks->
        assertEquals(hit(2).url,picks.single().url)
        PublicPage("网页","Orion",listOf(picks.single().copy(body="Orion is a constellation.")))
      }
      val first=PublicPage(q.source,q.text,listOf(hit(1,snippet="Private guess")))
      val result=runCatching{ModelResearch(q,engine,ModelResearch.Budget(listOf(q)),{active}){_,_->}.run(first)}
      if(cancel){
        assertTrue(result.exceptionOrNull() is CancellationException)
        assertEquals(listOf("Orrio"),engine.requests.map{it.text})
      }else{
        assertEquals("Orion",result.getOrThrow().supportedCandidate())
        assertEquals(listOf("Orrio","Orion"),engine.requests.map{it.text})
      }
    }
  }

  @Test fun aMatchingTitleReturnsToTheReviewerWhoMayDeclineItWithoutCreatingAReceipt(){
    val query=PublicSearch.planned(GoalStep("search","网页","Voyagr","Identify Voyagr"),"What is Voyagr?")
    val engine=Engine{p->
      if(p.getJSONArray("sources").length()==0)"""{"tool":"search_web","query":"Voyager"}"""
      else{
        assertTrue("read_source" in ModelResearch.ruleFor(p))
        assertEquals("Voyager",p.getString("candidate"))
        "{}"
      }
    }
    engine.fetch={PublicPage(it.source,it.text,listOf(hit(2,snippet="space mission").copy(label="Parallel · Voyager | Archive")))}
    val page=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
      .run(PublicPage(query.source,query.text,listOf(hit(1,snippet="Other material"))))
    assertEquals(2,engine.packets.size)
    assertTrue(page.unresolvedIdentity("What is Voyagr?") && page.reviewClosed)
    assertFalse(page.answerSupported || page.verified || page.selectedByModel)
    assertEquals("Voyager | Archive",page.hits.single().evidenceTitle)
    assertNull(page.supportedCandidate())
  }

  @Test fun aModelCanInspectMoreThanOneCandidatePassageAndChooseOnlyTheUsefulOne(){
    val query=PublicSearch.planned(GoalStep("search","网页","Voyagr","Identify Voyagr"),"What is Voyagr?")
    val engine=Engine{p->
      when(p.getJSONArray("attempts").length()){
        1->"""{"tool":"search_web","query":"Voyager"}"""
        2->"""{"tool":"read_source","source_id":1}"""
        3->{
          assertFalse(p.optBoolean("selectionOnly"))
          assertTrue("read_source" in ModelResearch.ruleFor(p))
          """{"tool":"read_source","source_id":2}"""
        }
        else->"""{"use":[2]}"""
      }
    }
    engine.fetch={PublicPage(it.source,it.text,(1..2).map{n->hit(n).copy(label="Voyager | Archive $n")})}
    engine.read={picks->
      val h=picks.single()
      PublicPage("网页","Voyager",listOf(h.copy(body=if(h.url.endsWith("/1"))"Voyager home" else "Voyager is a probe.")))
    }
    val page=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(PublicPage("网页",query.text))
    assertEquals(4,engine.packets.size)
    assertEquals(1,engine.requests.size)
    assertTrue(page.verified && page.unresolvedIdentity("What is Voyagr?"))
    assertEquals("Voyager",page.supportedCandidate())
    assertEquals(hit(2).url,page.hits.single().url)
  }

  @Test fun aPinnedReleaseOnTheRequiredSiteCanBeReadBeforeTheFirstReview(){
    val step=GoalStep("search","网页","Atlas 4.5.6","Atlas 4.5.6 发布日期",requiredSite="atlas.dev",requireBody=true)
    val query=PublicSearch.planned(step,"从 Atlas 官网核实 4.5.6 的发布日期")
    val page=PublicPage(query.source,query.text,listOf(
      PublicHit("Exa · Atlas 4.5.6","https://atlas.dev/releases/4","Exa 摘要 · Summary"),
      PublicHit("Atlas 4.5.5","https://atlas.dev/releases/3","Other version")))
    val engine=Engine{p->
      assertFalse("Exa · " in p.toString())
      assertTrue(p.getJSONArray("sources").getJSONObject(0).has("body"))
      """{"use":[1]}"""
    }
    engine.read={items->
      assertEquals(page.hits.first().url,items.single().url)
      page.copy(hits=listOf(items.single().copy(body="Atlas 4.5.6 released on 2025-12-03.")))
    }
    val data=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(page)
    assertTrue(data.verified)
    assertEquals(1,engine.packets.size)
  }

  @Test fun verificationOnAnOfficialWebsiteRequiresAReadEvenIfThePlannerOmitsTheFlag(){
    val step=GoalStep("search","网页","Observation telescope","核实望远镜")
    assertTrue(PublicSearch.planned(step,"查观测设备，从官网核实。").requireBody)
    assertFalse(PublicSearch.planned(step,"只看摘要，不用读官网核实。").requireBody)
  }

  @Test fun aRequiredReadDoesNotPreemptIndependentIdentificationOrReadTheWrongSubject(){
    val query=PublicSearch.planned(GoalStep("search","网页","莫奈花圆","核对莫奈花圆",requireBody=true),"你知道莫奈花圆吗？")
    assertTrue(query.nameLookup && query.requireBody)
    val wrong=hit(1,snippet="An unrelated biography")
    val target=hit(2,snippet="Jardin de Monet in France")
    val engine=Engine{p->
      when{
        p.getJSONArray("attempts").length()==1->{
          assertTrue(p.getBoolean("identify"))
          assertEquals(0,p.getJSONArray("sources").length())
          assertFalse("unrelated" in p.toString())
          assertTrue(p.getBoolean("requireBody"))
          """{"tool":"search_web","query":"Jardin de Monet"}"""
        }
        p.getJSONArray("attempts").length()==3->"""{"use":[2]}"""
        else->{
          assertEquals("Jardin de Monet",p.getString("candidate"))
          assertEquals(1,p.getJSONArray("sources").length())
          assertEquals(2,p.getJSONArray("sources").getJSONObject(0).getInt("id"))
          assertFalse("unrelated" in p.toString())
          """{"tool":"read_source","source_id":2}"""
        }
      }
    }
    engine.fetch={PublicPage(it.source,it.text,listOf(target))}
    engine.read={picks->
      assertEquals(listOf(target),picks)
      PublicPage("网页","Jardin de Monet",listOf(target.copy(body="Jardin de Monet in Giverny")))
    }
    val data=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
      .run(PublicPage(query.source,query.text,listOf(wrong)))
    assertEquals(1,engine.requests.size)
    assertEquals(3,engine.packets.size)
    assertTrue(data.verified && data.reviewClosed && data.unresolvedIdentity("你知道莫奈花圆吗？"))
    assertEquals("Jardin de Monet",data.candidateName)
    assertEquals(target.url,data.hits.single().url)
  }

  @Test fun aMissAndAnUnrelatedSecondIndexDoNotTriggerAnotherPassOrAnUnrelatedRead(){
    val query=PublicSearch.planned(GoalStep("search","网页","Monstone","Identify Monstone",requireBody=true),"What is Monstone?")
    val engine=Engine{packet->
      assertEquals(0,packet.getJSONArray("sources").length())
      assertFalse("Something else" in packet.toString())
      if(packet.getJSONArray("attempts").length()==1)"""{"tool":"search_web","query":"Moonstone"}""" else "{}"
    }
    engine.fetch={PublicPage(it.source,it.text,listOf(hit(1,snippet="Something else")))}
    engine.read={error("No matching subject")}
    val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
      .run(PublicPage(query.source,query.text))
    assertEquals(2,engine.packets.size)
    assertEquals(listOf("Moonstone"),engine.requests.map{it.text})
    assertTrue(result.hits.isEmpty() && result.reviewClosed && !result.verified && !result.answerSupported)
    assertNull(SourceReview.revised(query,result){error("Do not start a new search loop")})
  }

  @Test fun planningMayAlreadyHaveResolvedTheSpellingWithoutLosingTheUsersUncertainty(){
    val step=GoalStep("search","网页","The Louvre","Verify the subject")
    val query=PublicSearch.planned(step,"你听说过露浮宫吗？")
    val engine=Engine{"""{"excerpts":[{"id":1,"quote":"The Louvre in Paris"}]}"""}
    val data=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}
      .run(PublicPage(query.source,query.text,listOf(hit(1,snippet="The Louvre in Paris"))))
    assertTrue(data.answerSupported && data.unresolvedIdentity("你听说过露浮宫吗？"))
    assertEquals("The Louvre",data.candidateName)
    assertEquals(1,engine.packets.size)
    assertTrue(engine.requests.isEmpty())
    assertTrue(PublicSearch.planned(step,"我指的是 The Louvre").nameLookup)
    assertFalse(PublicSearch.planned(step,"我指的是 The Louvre 的官网").nameLookup)
    assertFalse(PublicSearch.planned(step,"抓取 The Louvre 官网原文").nameLookup)
    assertFalse(PublicSearch.planned(step,"介绍 The Louvre 和 Prado").nameLookup)
  }

  @Test fun aSearchPlateauStillPermitsAReadButNotMoreSynonymsOrAnOuterRestart(){
    val doc=hit(1,snippet="Currency desk")
    val engine=Engine{p->
      when(p.getJSONArray("attempts").length()){
        1->"""{"query":"today exchange market"}"""
        2->"""{"query":"current exchange data"}"""
        3->{
          assertFalse(p.getBoolean("canQuery"))
          assertTrue(p.getJSONArray("sources").getJSONObject(0).getBoolean("canRead"))
          """{"tool":"search_web","query":"another new spelling"}"""
        }
        else->{
          assertRejected(p)
          assertFalse(p.getBoolean("canQuery"))
          assertTrue(p.getJSONArray("sources").getJSONObject(0).getBoolean("canRead"))
          "{}"
        }
      }
    }
    engine.fetch={PublicPage(it.source,it.text,listOf(doc))}
    val data=ModelResearch(q,engine,ModelResearch.Budget(listOf(q)),{true}){_,_->}.run(page(doc))
    assertEquals(2,engine.requests.size)
    assertEquals(4,engine.packets.size)
    assertTrue(data.reviewClosed && !data.verified)
    assertNull(SourceReview.revised(q,data){error("Evidence has stopped changing")})
  }

  @Test fun anUnreadPassageCanDisproveTheOriginalLeadAfterSearchStalls(){
    val doc=hit(1,"Winter ferry notice.").copy(remainingText="The replacement is the Alder shuttle.")
    reopenAfterLocalRead("Winter ferry","Check the replacement service",doc,"Alder shuttle","body")
  }

  @Test fun aNewWindowInACachedIndexCanReopenDiscoveryButAMissCannot(){
    val lead="Archive catalogue. ".repeat(120)
    val index=hit(1,snippet=lead.take(900)).copy(indexExcerpts=listOf(lead,"New venue: Cedar Hall."))
    reopenAfterLocalRead("Archive catalogue","Find the collection",index,"Cedar Hall","snippet")
  }

  private fun reopenAfterLocalRead(first:String,goal:String,old:PublicHit,clue:String,field:String){
    val query=PublicLookup.Query("网页",first,objective=goal)
    val terms=listOf("$first bulletin","$first guide",clue)
    fun search(i:Int)="""{"tool":"search_web","query":"${terms[i]}"}"""
    var turn=0
    val engine=Engine{packet->
      val canQuery=packet.getBoolean("canQuery")
      when(++turn){
        1,2->search(turn-1)
        3,4->{
          assertFalse(canQuery)
          assertFalse(clue in packet.toString())
          val locator=if(turn==3)"Absent phrase" else clue.substringAfter(' ')
          """{"tool":"read_source","source_id":1,"find":"$locator"}"""
        }
        5->{
          assertTrue(clue in packet.getJSONArray("sources").getJSONObject(0).getString(field))
          assertEquals(AgentContext.MAX_REPLANS-2,packet.getInt("remaining"))
          assertTrue("New $field evidence must permit a different query",canQuery)
          search(0)
        }
        6->{assertRejected(packet);search(2)}
        7->"""{"use":[2]}"""
        else->error("unexpected decision")
      }
    }
    engine.read={error("cached text must stay local")}
    engine.fetch={request->
      PublicPage(request.source,request.text,listOf(if(request.text==clue)hit(2,"$clue confirmed.") else old))
    }
    val budget=ModelResearch.Budget(listOf(query))
    val page=ModelResearch(query,engine,budget,{true}){_,_->}.run(PublicPage(query.source,first,listOf(old)))
    assertEquals(terms,engine.requests.map{it.text})
    assertEquals(AgentContext.MAX_REPLANS-terms.size,budget.remaining())
    assertTrue(page.verified && clue in page.hits.single().body)
  }

  @Test fun changedEvidenceOnAnOldUrlResetsTheStallCounter(){
    val engine=Engine{p->
      val n=p.getJSONArray("attempts").length()
      when(n){
        1->"""{"query":"today exchange market"}"""
        2->"""{"query":"current exchange data"}"""
        else->{
          assertTrue(p.getBoolean("canQuery"))
          """{"excerpts":[{"id":1,"quote":"Complete quote"}]}"""
        }
      }
    }
    engine.fetch={PublicPage(it.source,it.text,listOf(hit(1,snippet=if(engine.requests.size==2)"Complete quote" else "Old")))}
    val data=ModelResearch(q,engine,ModelResearch.Budget(listOf(q)),{true}){_,_->}.run(page(hit(1,snippet="Old")))
    assertTrue(data.answerSupported && data.reviewClosed)
    assertEquals("Complete quote",data.hits.single().snippet)
    assertEquals(2,engine.requests.size)
  }

  @Test fun inferAnAlternateNameBeforeSelectingAmongUnrelatedHits(){
    val query=PublicSearch.planned(GoalStep("search","网页","Monstone","Identify Monstone"),"Have you heard of Monstone?")
    assertTrue(query.nameLookup)
    val initial=PublicPage("网页",query.text,listOf(hit(1,snippet="First unrelated profile"),hit(2,snippet="An unrelated biography")))
    val engine=Engine{p->
      if(p.getJSONArray("attempts").length()==1){
        assertFalse(p.toString().contains("unrelated"))
        assertEquals(0,p.getJSONArray("sources").length())
        assertTrue("search_web" in ModelResearch.ruleFor(p))
        assertFalse("read_source" in ModelResearch.ruleFor(p))
        """{"tool":"search_web","query":"Moonstone"}"""
      }else{
        assertEquals(1,p.getJSONArray("sources").length())
        assertEquals(3,p.getJSONArray("sources").getJSONObject(0).getInt("id"))
        assertFalse("unrelated" in p.toString())
        """{"excerpts":[{"id":3,"quote":"Moonstone profile"}]}"""
      }
    }
    engine.fetch={next->PublicPage("网页",next.text,listOf(hit(3,snippet="Moonstone profile")))}
    val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(initial)
    assertEquals(listOf("Moonstone"),engine.requests.map{it.text})
    assertEquals(2,engine.packets.size)
    assertTrue(result.answerSupported)
    assertEquals(hit(3).url,result.hits.single().url)
    assertTrue(result.unresolvedIdentity("Have you heard of Monstone?"))
  }

  @Test fun oneMissIsNotAReasonToForceAChoiceOrTrustThePage(){
    val query=PublicSearch.planned(GoalStep("search","网页","Monstone","Identify Monstone"),"What is Monstone?")
    val engine=Engine{p->
      if(p.getJSONArray("attempts").length()==1){
        assertTrue(p.getBoolean("canQuery"))
        assertEquals(0,p.getJSONArray("sources").length())
        """{"tool":"search_web","query":"Moonstone"}"""
      }else "{}"
    }
    val first=PublicPage("网页",query.text,listOf(hit(1,snippet="An unrelated biography")))
    val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(first)
    assertEquals(listOf("Moonstone"),engine.requests.map{it.text})
    assertFalse(result.verified || result.answerSupported)
  }

  @Test fun literalIdentityAndNonIdentityTasksKeepTheirFirstReadOptions(){
    val step=GoalStep("search","网页","夜航博物馆","核对夜航博物馆名称")
    val query=PublicSearch.planned(step,"你知道夜航博物馆吗？")
    assertTrue(query.nameLookup)
    assertFalse(PublicSearch.planned(step,"夜航博物馆的开放时间").nameLookup)
    assertFalse(PublicSearch.planned(step,"你知道夜航博物馆和天文台吗？").nameLookup)
    val first=PublicPage("网页",query.text,listOf(hit(1,snippet="夜航博物馆成立"),hit(2,snippet="其他场馆")))
    val engine=Engine{"""{"excerpts":[{"id":1,"quote":"夜航博物馆成立"}]}"""}
    val result=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(first)
    assertTrue(result.answerSupported)
    assertFalse(result.unresolvedIdentity("你知道夜航博物馆吗？"))
    assertTrue(engine.requests.isEmpty())
    val rows=engine.packets.single().getJSONArray("sources")
    assertEquals(1,rows.length())
    assertEquals(1,rows.getJSONObject(0).getInt("id"))
    assertFalse("其他场馆" in rows.toString())
  }

  @Test fun aFullInitialIndexCannotCrowdOutRefinementsOrChangeASelection(){
    val first=page(*(1..6).map{hit(it,snippet="initial preview $it")}.toTypedArray())
    for(selected in listOf(false,true)){
      val engine=Engine{packet->
        if(packet.getJSONArray("attempts").length()==1)"""{"tool":"search_web","query":"daily conversion reference"}"""
        else if(selected)"""{"excerpts":[{"id":8,"quote":"alternate evidence 8"}]}""" else "{}"
      }
      engine.fetch={next->PublicPage(next.source,next.text,(7..12).map{hit(it,snippet="alternate evidence $it")})}
      val query=q.copy(requireBody=false)
      val answer=ModelResearch(query,engine,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(first)
      assertEquals(1,engine.requests.size)
      assertEquals(selected,answer.answerSupported)
      assertFalse(answer.verified)
      val expected=if(selected)listOf(8) else listOf(1,2,3,7,8,9)
      assertEquals(expected.map{hit(it).url},answer.hits.map{it.url})
    }
  }

  @Test fun evenReadableBodiesCanBeRejectedByTheModelAndTheQueryCanChangeLanguage(){
    val first=page(hit(1,"Reference 7.02, bid 7.01, ask 7.03"))
    val e=Engine{packet->
      assertTrue(packet.getJSONObject("clock").has("zone"))
      assertFalse(packet.has("requestVersion") || packet.has("latest"))
      assertEquals(q.objective,packet.getString("goal"))
      if(packet.getJSONArray("attempts").length()==1)"""{"query":"今日 美元兑人民币 中间价"}""" else """{"use":[2]}"""
    }
    e.fetch={next->PublicPage(next.source,next.text,listOf(hit(2,"日期，单位，参考值 7.21，对照 7.22")))}
    var recovered=false
    val out=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null,recovered={recovered=true}).single()
    assertTrue(out.verified && recovered)
    val next=e.requests.single()
    assertTrue(next.canSwitchIndex && !next.allowBackup)
    assertFalse(q.allowService || next.allowService)
    assertTrue(PublicSearch.planned(GoalStep("search","网页","A public term"),"请上网查资料").allowService)
    assertTrue("7.21" in out.hits.single().body)
    assertFalse("7.02" in out.render(800))
    assertEquals(q.text,out.term)
  }
  @Test fun anEmptyToolResultOrInvalidProposalCanLeadToAUsefulDocument(){
    var n=0
    val e=Engine{when(++n){
      1->"""{"query":" USD   cny "}"""
      2->"""{"query":"central bank quote"}"""
      3->"""{"read":[1]}"""
      else->"""{"use":[1]}"""
    }}
    e.fetch={PublicPage(it.source,it.text,listOf(hit(4,snippet="preview")))}
    e.read={PublicPage(q.source,"central bank quote",listOf(it.single().copy(body="independent document")))}
    val log=RunTrace()
    val out=TaskResearch.reviewAll(listOf(q),listOf(page()),e,5000,log).single()
    assertEquals(4,e.packets.size)
    assertEquals("NO_RESULTS",e.packets[0].getJSONArray("attempts").getJSONObject(0).getString("issue"))
    assertTrue(e.packets[1].has("feedback"))
    assertEquals(1,e.requests.size)
    assertEquals("independent document",out.hits.single().body)
    assertEquals(2,log.snapshot().getJSONObject(0).getJSONArray("queries").length())
  }
  @Test fun theModelCanSelectOrStopImmediatelyAfterALocalRead(){
    val doc=hit(1,"First paragraph. "+"word ".repeat(500)).copy(
      remainingText="Next section. "+"text ".repeat(250)+"Closing fact. "+"more ".repeat(150))
    val source=page(doc,hit(2,snippet="Unselected preview."))
    fun run(select:Boolean):PublicPage{
      val e=Engine{p->
        if(p.getJSONArray("attempts").length()==1)"""{"tool":"read_source","source_id":1}"""
        else{
          assertFalse(p.optBoolean("selectionOnly"))
          assertTrue("Closing fact." in p.getJSONArray("sources").toString())
          if(select)"""{"use":[1]}""" else "{}"
        }
      }
      val result=TaskResearch.reviewAll(listOf(q),listOf(source),e,5000,null).single()
      assertEquals(2,e.packets.size)
      assertTrue(e.requests.isEmpty())
      return result
    }
    assertTrue(run(true).verified)
    val partial=run(false)
    assertFalse(partial.verified || partial.forAnswer().verified)
    assertEquals(2,partial.hits.size)
    val body=partial.forAnswer().render(7000)
    assertTrue("Closing fact." in body && "Unselected preview" !in body)
  }
  @Test fun anEmptyReceiptAllowsTheModelToChooseAnUntriedPublicChannel(){
    val route=SearchRoute.global()
    route.note(q.text,SearchRoute.Engine.EXA)
    val query=q.copy(requireBody=true)
    val e=Engine{packet->
      if(packet.getJSONArray("sources").length()==0){
        assertTrue(packet.getBoolean("canSwitchIndex"))
        """{"tool":"search_web","fallback":true}"""
      }else{
        assertTrue("Published observation" in packet.getJSONArray("sources").toString())
        """{"use":[1]}"""
      }
    }
    e.fetch={request->
      assertEquals(query.text,request.text)
      assertEquals(query.objective,request.objective)
      assertTrue(request.otherIndex && !request.allowService)
      page(hit(1,"Published observation"))
    }
    val budget=ModelResearch.Budget(listOf(query))
    val answer=ModelResearch(query,e,budget,{true},route){_,_->}.run(page())
    assertTrue(answer.verified)
    assertEquals(2,e.packets.size)
    assertEquals("Published observation",answer.hits.single().body)
    assertEquals(1,e.requests.size)
    assertEquals(AgentContext.MAX_REPLANS-1,budget.remaining())
  }

  @Test fun afterAFruitlessRewordingTheModelCanStillReadTheOriginalCandidate(){
    val query=q.copy(requireBody=true)
    val e=Engine{packet->
      when(packet.getJSONArray("attempts").length()){
        1->"""{"tool":"search_web","query":"USD CNY rate"}"""
        2->{
          val row=packet.getJSONArray("sources").getJSONObject(0)
          assertTrue(row.getInt("id")==1 && row.getBoolean("canRead") && !row.has("body"))
          """{"tool":"read_source","source_id":1}"""
        }
        else->{
          assertTrue(packet.getJSONArray("sources").getJSONObject(0).has("body"))
          """{"use":[1]}"""
        }
      }
    }
    val doc=hit(1,snippet="Publisher figures")
    e.read={page(it.single().copy(body="Published observation")).copy(term=e.requests.single().text)}
    val answer=ModelResearch(query,e,ModelResearch.Budget(listOf(query)),{true}){_,_->}.run(page(doc))
    assertTrue(answer.verified)
    assertEquals(1,e.requests.size)
    assertEquals(3,e.packets.size)
    assertEquals("Published observation",answer.hits.single().body)
  }

  @Test fun ordinaryFailedReadsCanLeadToAModelChosenIndexChange(){
    val first=page(hit(1,snippet="Preview one"),hit(2,snippet="Preview two"))
    val route=SearchRoute.global().apply{
      remember(first.hits)
      note(q.text,SearchRoute.Engine.PARALLEL)
    }
    var step=0
    val e=Engine{packet->when(++step){
      1->"""{"read":[1]}"""
      2->"""{"read":[2]}"""
      3->{
        assertTrue(packet.getBoolean("canSwitchIndex"))
        assertFalse(packet.optBoolean("selectionOnly"))
        assertFalse(packet.getBoolean("requireBody"))
        val attempts=packet.getJSONArray("attempts")
        assertEquals(3,attempts.length())
        for(i in 1..2)assertEquals("DOCUMENT_UNVERIFIED",attempts.getJSONObject(i).getString("issue"))
        """{"tool":"search_web","fallback":true}"""
      }
      else->"""{"use":[3]}"""
    }}
    val reads=mutableListOf<String>()
    e.read={items->
      reads+=items.single().url
      page().copy(unavailable=PublicLookup.Failure.DOCUMENT_UNVERIFIED.description)
    }
    e.fetch={page(hit(3,"Published observation"))}
    val budget=ModelResearch.Budget(listOf(q))
    val answer=ModelResearch(q,e,budget,{true},route){_,_->}.run(first)
    assertEquals(4,step)
    assertEquals(first.hits.map{it.url},reads)
    assertTrue(e.requests.single().otherIndex && !e.requests.single().allowService)
    assertEquals(AgentContext.MAX_REPLANS-3,budget.remaining())
    assertTrue(answer.verified && answer.selectedByModel)
    assertEquals(hit(3).url,answer.hits.single().url)
  }
  @Test fun aPreviewSelectionOrInvalidQuoteCanBeCorrectedWithoutOpeningAnOriginal(){
    val goal="只看摘要，查阅展览时间"
    val search=PublicSearch.planned(GoalStep("search","网页","exhibition hours",goal),goal)
    val preview=hit(1,snippet="展览周三下午开放。")
    for(action in listOf("""{"use":[1]}""","""{"excerpts":[{"id":1,"quote":"周四下午开放"}]}""",
        """{"excerpts":[{"id":2,"quote":"周三下午开放"}]}""")){
      var reads=0
      val e=Engine{packet->
        if(!packet.has("feedback"))action else{
          assertRejected(packet)
          assertTrue("excerpts" in ModelResearch.ruleFor(packet))
          assertEquals(goal,packet.getString("goal"))
          """{"excerpts":[{"id":1,"quote":"周三下午开放"}]}"""
        }
      }
      e.read={reads++;null}
      val source=PublicPage(search.source,search.text,listOf(preview))
      val out=TaskResearch.reviewAll(listOf(search),listOf(source),e,5000,null).single()
      assertTrue(out.answerSupported && !out.verified && !out.hasReadableContent)
      assertEquals(2,e.packets.size)
      assertEquals(0,reads)
      assertTrue(e.requests.isEmpty())
    }
  }
  @Test fun anInvalidExcerptOrOnlyAPreviewIdCanStillSelectTheBodyOnce(){
    val first=page(hit(1,snippet="Short preview"),hit(2,snippet="Not read"))
    for(action in listOf("""{"use":[2]}""","""{"excerpts":[{"id":1,"quote":"Not in this source"}]}""")){
      var step=0
      val e=Engine{packet->when(++step){
        1->"""{"read":[1]}"""
        2->action
        else->{
          assertRejected(packet)
          val rows=packet.getJSONArray("sources")
          val bodies=(0 until rows.length()).map{rows.getJSONObject(it)}.filter{it.has("body")}
          assertEquals(1,bodies.single().getInt("id"))
          assertEquals("Actual source text",bodies.single().getString("body"))
          """{"use":[1]}"""
        }
      }}
      var reads=0
      e.read={reads++;page(it.single().copy(body="Actual source text"))}
      val out=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null).single()
      assertTrue(out.verified && out.selectedByModel && !out.answerSupported)
      assertEquals("Actual source text",out.hits.single().body)
      assertEquals(3,step)
      assertEquals(1,reads)
      assertTrue(e.requests.isEmpty())
    }
  }
  @Test fun anIrrelevantBodyAllowsAnExplicitSearchOrAnImmediateStop(){
    val first=page(hit(1,snippet="Old report"),hit(2,snippet="Another possible source"))
    for(retry in listOf(true,false)){
      var step=0
      val e=Engine{packet->when(++step){
        1->"""{"read":[1]}"""
        2->{
          assertFalse(packet.optBoolean("selectionOnly"))
          assertTrue(packet.getBoolean("canQuery"))
          assertTrue("Out of date" in packet.getJSONArray("sources").toString())
          if(retry)"""{"tool":"search_web","query":"updated report"}""" else "{}"
        }
        else->"""{"use":[3]}"""
      }}
      e.read={page(it.single().copy(body="Out of date"))}
      e.fetch={PublicPage(it.source,it.text,listOf(hit(3,"Current publication")))}
      val out=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null).single()
      assertEquals(retry,out.verified)
      assertEquals(if(retry)3 else 2,step)
      if(retry){
        assertEquals("updated report",e.requests.single().text)
        assertEquals("Current publication",out.hits.single().body)
      }
      else{
        assertTrue(e.requests.isEmpty())
        assertFalse(out.answerSupported || out.selectedByModel)
        assertEquals("Out of date",out.hits.first().body)
      }
    }
  }
  @Test fun failedReadsNeverForceARequestOrOverrideADenial(){
    for(reason in listOf(PublicLookup.Failure.DOCUMENT_TIMEOUT,PublicLookup.Failure.CHALLENGE,
        PublicLookup.Failure.BLOCKED)){
      var reads=0
      val e=Engine{packet->if(packet.getJSONArray("attempts").length()==1)"""{"read":[1]}""" else "{}"}
      e.read={reads++;page().copy(unavailable=reason.description)}
      val first=page(hit(1,snippet="Preview"),hit(2,snippet="Do not fetch automatically"))
      val out=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null).single()
      assertEquals(if(reason.blocksAlternatives)1 else 2,e.packets.size)
      if(!reason.blocksAlternatives)
        assertEquals(reason.name,e.packets.last().getJSONArray("attempts").getJSONObject(1).getString("issue"))
      assertEquals(1,reads)
      assertTrue(e.requests.isEmpty())
      assertFalse(out.verified || out.selectedByModel || out.answerSupported)
      assertEquals(reason,PublicLookup.Failure.from(out))
    }
  }
  @Test fun aLaterFailureDoesNotEraseEarlierSourcesOrCreateNewOnes(){
    val first=page(hit(1,snippet="initial observation"))
    val e=Engine{if(it.getJSONArray("attempts").length()==1)"""{"query":"市场中间价"}""" else """{"use":[999]}"""}
    val answer=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null).single()
    assertFalse(answer.verified)
    assertEquals(first.hits,answer.hits)
    assertEquals(1,e.requests.size)
    for(bad in listOf("""{"query":"secret token"}""","""{"query":"https://fake.dev"}""",
        """{"query":"q","tool":"send"}""","""{"read":[999]}""")){
      val x=Engine{bad}
      assertEquals(first.hits,TaskResearch.reviewAll(listOf(q),listOf(first),x,5000,null).single().hits)
      assertTrue(x.requests.isEmpty())
    }
  }
  @Test fun siteSearchAndIndexChangesRequireExplicitInScopeChoices(){
    val route=SearchRoute.global()
    val known=hit(1,snippet="Details at another site")
    route.remember(listOf(known))
    route.note(q.text,SearchRoute.Engine.EXA)
    for(proposal in listOf(
      """{"searchSite":{"id":999,"query":"report"}}""",
      """{"searchSite":{"id":1,"query":"private messages"}}""",
      """{"searchSite":{"id":1,"query":"site:another.dev report"}}""",
      """{"searchSite":{"id":1,"query":"report","host":"another.dev"}}""",
      JSONObject().put("query",q.text).toString()
    )){
      val e=Engine{when{
        it.getJSONArray("sources").getJSONObject(0).has("body")->"""{"use":[1]}"""
        it.has("feedback")->"""{"read":[1]}"""
        else->proposal
      }}
      e.read={PublicPage(q.source,q.text,listOf(it.single().copy(body="Publication")))}
      val budget=ModelResearch.Budget(listOf(q))
      assertTrue(ModelResearch(q,e,budget,{true},route){_,_->}.run(page(known)).verified)
      assertTrue(proposal,e.requests.isEmpty())
      assertTrue(proposal,e.packets[1].has("feedback"))
      assertEquals(AgentContext.MAX_REPLANS-1,budget.remaining())
    }
    route.stoppedDocuments["publisher.dev"]=PublicLookup.Failure.DOCUMENT_RESTRICTED
    val e=Engine{
      assertFalse(it.getJSONArray("sources").getJSONObject(0).has("canSearchSite"))
      """{"searchSite":{"id":1,"query":"report"}}"""
    }
    ModelResearch(q,e,ModelResearch.Budget(listOf(q)),{true},route){_,_->}.run(page(known))
    assertTrue(e.requests.isEmpty())
  }

  @Test fun aWrongPublisherAndAnUnselectedOverviewCannotStandInForTheRequiredReport(){
    val step=GoalStep("search","网页","sample experiences","实际使用者的报告",requiredSite="forum.dev")
    val query=PublicSearch.planned(step,"在 forum.dev 查实际使用者的报告")
    val wrong=PublicHit("Review","https://forum.dev.other.dev/user",body="Wrong site")
    val intro=PublicHit("Introduction","https://forum.dev/intro",body="Unrelated project overview")
    val initial=PublicPage(query.source,query.text,listOf(wrong,intro))
    val e=Engine{packet->
      assertEquals("forum.dev",packet.getString("site"))
      assertFalse("Wrong site" in packet.toString())
      "{}"
    }
    val partial=TaskResearch.reviewAll(listOf(query),listOf(initial),e,5000,null).single()
    assertFalse(e.packets.single().optBoolean("selectionOnly"))
    assertTrue(e.packets.single().getBoolean("canQuery"))
    assertTrue(e.requests.isEmpty())
    for(p in listOf(partial,initial.copy(requiredSite="forum.dev",selectedByModel=true))){
      assertFalse(p.answerSupported || p.verified)
      assertTrue(p.forAnswer().hits.isEmpty())
      val reply=HostedSearchReply(p,true).resolvePublic(JSONObject(),{true}){error("Irrelevant summary")}
      assertFalse(reply.getBoolean("completed"))
      assertTrue("forum.dev" in reply.getString("text"))
      assertFalse("overview" in reply.toString() || reply.has("snapshot"))
    }
  }

  @Test fun anExplicitStopWithAvailableToolsDoesNotStartAnotherSelectionCycle(){
    val step=GoalStep("search","网页","Atlas guide","核实开放时间",requiredSite="forum.dev")
    val lookup=PublicSearch.planned(step,"请查 forum.dev 核实开放时间")
    val doc=PublicHit("Introduction","https://forum.dev/intro",body="Atlas project overview")
    val first=PublicPage(lookup.source,lookup.text,listOf(doc))
    var stopped=false
    val reader=Engine{packet->
      assertFalse("an explicit stop must be terminal",stopped)
      assertFalse(packet.optBoolean("selectionOnly"))
      assertTrue(packet.getBoolean("canQuery"))
      stopped=true
      "{}"
    }
    val out=TaskResearch.reviewAll(listOf(lookup),listOf(first),reader,5000,null).single()
    assertTrue(stopped)
    assertEquals(1,reader.packets.size)
    assertFalse(out.verified)
    assertTrue(reader.requests.isEmpty())
  }

  @Test fun aModelCanSkipAnIntroductionAndSearchWithinTheSameSource(){
    val step=GoalStep("search","网页","Atlas views","核实用户评价",requiredSite="forum.dev")
    val query=PublicSearch.planned(step,"请在 forum.dev 核实用户对 Atlas 的评价")
    val intro=PublicHit("Introduction","https://forum.dev/intro",body="Atlas project overview")
    val review=PublicHit("Review","https://forum.dev/post",body="I found Atlas helpful for reading long papers.")
    val first=PublicPage(query.source,query.text,listOf(intro))
    val reader=Engine{packet->
      when{
        packet.getJSONArray("attempts").length()==2->"""{"use":[2]}"""
        else->{
          assertTrue(packet.getBoolean("canQuery"))
          assertEquals("forum.dev",packet.getString("site"))
          """{"tool":"search_web","query":"Atlas 体验"}"""
        }
      }
    }
    reader.fetch={next->PublicPage(next.source,next.text,listOf(review))}
    val out=TaskResearch.reviewAll(listOf(query),listOf(first),reader,5000,null).single()
    assertEquals(2,reader.packets.size)
    assertTrue(reader.packets.none{it.optBoolean("selectionOnly")})
    assertEquals("site:forum.dev Atlas 体验",reader.requests.single().text)
    assertEquals(review,out.hits.single())
    assertTrue(out.verified && out.selectedByModel)
    assertFalse("overview" in out.render(1000))
  }

  @Test fun twoRequiredSourcesStayIndependentAndAnExactSnippetCanSupportOneOfThem(){
    val steps=listOf("reviews.dev","discuss.dev").map{site->
      GoalStep("search","网页","Atlas feedback","Read public opinions",requiredSite=site)
    }
    val queries=steps.map{PublicSearch.planned(it,"Compare reviews.dev and discuss.dev for Atlas")}
    val good=PublicHit("Review","https://forum.reviews.dev/one","Atlas opens quickly in my tests.")
    val wrong=PublicHit("About","https://atlas.dev/about",body="Overview of Atlas")
    val first=queries.map{PublicPage(it.source,it.text,listOf(wrong,good))}
    val reader=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("Unexpected request")
      override fun review(input:String):String{
        val packet=JSONObject(input)
        assertFalse("Overview of Atlas" in input)
        if(packet.getString("site")=="discuss.dev"){
          assertEquals(0,packet.getJSONArray("sources").length())
          return "{}"
        }
        return """{"excerpts":[{"id":1,"quote":"opens quickly in my tests"}]}"""
      }
    }
    val results=TaskResearch.reviewAll(queries,first,reader,5000,null)
    assertTrue(results[0].answerSupported && !results[0].verified)
    assertNull(results[0].sourceGap(false))
    assertTrue(results[1].hits.isEmpty() && results[1].sourceGap(true)!=null)
    val evidence=GoalEvidence().apply{results.forEach{add(it)}}
    val text=evidence.render(2000)
    assertTrue("opens quickly" in text && "discuss.dev" in text)
    assertFalse("Overview of Atlas" in text || "atlas.dev/about" in text)
  }

  @Test fun theReviewerCanReturnAMissingSourceToTheParentWithoutGrantingAnyAction(){
    val step=GoalStep("search","网页","Atlas","核实指定社区中真实体验")
    val target=PublicSearch.planned(step,"核实社区对 Atlas 的评价")
    val overview=PublicPage(target.source,target.text,listOf(hit(1,"Project overview")))
    val reader=Engine{packet->
      assertEquals(step.objective,packet.getString("goal"))
      """{"needsSource":true}"""
    }
    val log=RunTrace()
    val gap=TaskResearch.reviewAll(listOf(target),listOf(overview),reader,5000,log).single()
    assertTrue(gap.needsSource && gap.sourceGap(false)!=null && reader.requests.isEmpty())
    assertFalse(gap.verified || gap.answerSupported || gap.selectedByModel)
    assertEquals(overview.hits,gap.hits)
    assertTrue(gap.forAnswer().hits.isEmpty())
    assertFalse(log.snapshot().getJSONObject(0).has("links"))
    assertFalse("Project overview" in GoalEvidence().apply{add(gap)}.render(2000))
    val answer=HostedSearchReply(gap,false).resolvePublic(JSONObject(),{true}){error("No summary")}
    assertFalse(answer.getBoolean("completed") || "Project overview" in answer.toString())
  }

  @Test fun needsSourceReturnsTheExistingBodyToTheCallerWithoutAnotherDecision(){
    val step=GoalStep("search","网页","Atlas","核实指定社区中真实体验")
    val target=PublicSearch.planned(step,"核实社区对 Atlas 的评价")
    val first=PublicPage(target.source,target.text,listOf(hit(1,snippet="Atlas preview")))
    var reviews=0
    val reader=Engine{packet->
      reviews++
      when(reviews){
        1->"""{"read":[1]}"""
        2->{
          assertFalse(packet.optBoolean("selectionOnly"))
          assertEquals("Already read Atlas body",packet.getJSONArray("sources").getJSONObject(0).getString("body"))
          assertEquals(AgentContext.MAX_REPLANS-1,packet.getInt("remaining"))
          """{"needsSource":true}"""
        }
        else->error("Unbounded source retry")
      }
    }
    reader.read={items->PublicPage(target.source,target.text,listOf(items.single().copy(body="Already read Atlas body")))}
    val gap=ModelResearch(target,reader,ModelResearch.Budget(listOf(target)),{true}){_,_->}.run(first)
    assertTrue(gap.needsSource)
    assertEquals("Already read Atlas body",gap.hits.single().body)
    assertEquals(2,reviews)
    assertTrue(reader.requests.isEmpty())
    assertTrue(gap.forAnswer().hits.isEmpty())
    val output=GoalEvidence().apply{add(gap)}.render(2000)
    assertFalse("Already read Atlas body" in output || "publisher.dev/doc/1" in output)
  }

  @Test fun theBudgetIsSharedAndCancellationWins(){
    var i=0
    val e=Engine{"""{"query":"quote """+(++i)+""""}"""}
    val original=page(hit(1,"independent fact"))
    val output=TaskResearch.reviewAll(listOf(q),listOf(original),e,8000,null)
    assertEquals(original.hits,output.single().hits)
    assertFalse(output.single().verified)
    assertFalse(TaskResearch.reviewAll(listOf(q),listOf(original),Engine{"{}"},5000,null).single().verified)
    assertEquals(2,e.requests.size)
    val growing=Engine{"""{"query":"new quote """+(++i)+""""}"""}
    growing.fetch={proposal->PublicPage(q.source,proposal.text,listOf(hit(i,snippet=proposal.text)))}
    TaskResearch.reviewAll(listOf(q),listOf(original),growing,8000,null)
    assertEquals(AgentContext.MAX_REPLANS,growing.requests.size)
    val cancelled=Engine{throw CancellationException()}
    assertThrows(CancellationException::class.java){
      TaskResearch.reviewAll(listOf(q),listOf(original),cancelled,5000,null)
    }
  }
  @Test fun datesAreLocalAndDiscoverySupportsOnlyFreshReadOnlySteps(){
    val clock=AgentContext.clock(ZonedDateTime.parse("2028-03-01T00:02:00+08:00[Asia/Shanghai]"))
    assertEquals("2028-02-29",clock.getString("yesterday"))
    val discovery=AgentContext.Discovery()
    val raw="""{"tool":"find_apps","apps":["Place","Other"]}"""
    assertTrue(discovery.inspect("""{"steps":[$raw]}"""){listOf("Place","NotRequested")})
    assertFalse(discovery.inspect(raw){error("duplicate")})
    val text="找昨天的订单"
    assertFalse("NotRequested" in discovery.attach(JSONObject()).toString())
    val step=GoalStep("phone","Place","inspect",text)
    assertTrue(discovery.bind(text,GoalPlan(listOf(step))).contains("Place"))
    assertEquals(text,discovery.bind(text,GoalPlan(listOf(step.copy(tool="open")))))
    assertEquals(text,discovery.bind(text,GoalPlan(listOf(step.copy(target="Other")))))
    val repaired=AgentContext.Discovery(1)
    assertTrue(repaired.inspect(raw){listOf("Place")})
    assertEquals(0,repaired.remaining)
    assertFalse(repaired.inspect(raw.replace("Place","Third")){error("over budget")})
  }
  @Test fun aTransientReviewErrorAllowsOneRetryAndTheModelCanStopOrRecover(){
    val revised="""{"tool":"search_web","query":"美元 人民币 汇率"}"""
    for(answer in listOf("{}",revised,"""{"use":[1]}""")){
      var calls=0
      val e=Engine{packet->when(++calls){
        1->throw PlanFailure("network")
        2->{
          assertEquals(q.objective,packet.getString("goal"))
          assertEquals(1,packet.getJSONArray("attempts").length())
          answer
        }
        3->if(answer==revised)"""{"use":[2]}""" else{
          assertRejected(packet)
          revised
        }
        else->"""{"use":[2]}"""
      }}
      e.fetch={PublicPage(it.source,it.text,listOf(hit(2,"1 USD = 7.12 CNY")))}
      val result=TaskResearch.reviewAll(listOf(q),listOf(page(hit(1,snippet="Game"))),e,5000,null).single()
      if(answer=="{}"){
        assertFalse(result.verified || result.selectedByModel || result.answerSupported)
        assertEquals(2,calls)
        assertTrue(e.requests.isEmpty())
      }else{
        assertTrue(result.verified)
        assertEquals("1 USD = 7.12 CNY",result.hits.single().body)
        assertEquals("美元 人民币 汇率",e.requests.single().text)
        assertEquals(if(answer==revised)3 else 4,calls)
      }
    }
    val denied=Engine{throw PlanFailure("auth")}
    TaskResearch.reviewAll(listOf(q),listOf(page()),denied,5000,null)
    assertEquals(1,denied.packets.size)
  }
}
