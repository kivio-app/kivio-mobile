package app.kivio.agent

import java.time.ZonedDateTime
import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelResearchTest {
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
    val e=Engine{packet->when{
      packet.optBoolean("selectionOnly")->{
        assertTrue(sentence in packet.getJSONArray("sources").getJSONObject(0).getString("body"))
        """{"use":[{"id":1,"quote":"23.75 units"}]}"""
      }
      packet.getJSONArray("attempts").length()==1->"""{"readMore":{"id":1,"passage":3}}"""
      else->"{}"
    }}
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
          assertTrue("未读段落" in p.getString("feedback"))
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
  @Test fun stoppingAfterAReadCanRecoverByChoosingTheBodyWithoutMoreNetworkCalls(){
    val doc=hit(1,"First paragraph. "+"word ".repeat(500)).copy(
      remainingText="Next section. "+"text ".repeat(250)+"Closing fact. "+"more ".repeat(150))
    val source=page(doc,hit(2,snippet="Unselected preview."))
    fun run(select:Boolean):PublicPage{
      val e=Engine{p->when{
        p.has("feedback")->if(select)"""{"use":[1]}""" else "{}"
        p.getJSONArray("attempts").length()==1->"""{"readMore":1}"""
        else->"{}"
      }}
      val result=TaskResearch.reviewAll(listOf(q),listOf(source),e,5000,null).single()
      assertEquals(3,e.packets.size)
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
      3->"{}"
      4->{
        assertTrue(packet.has("feedback") && packet.getBoolean("canSwitchIndex"))
        assertFalse(packet.getBoolean("requireBody"))
        val attempts=packet.getJSONArray("attempts")
        assertEquals(3,attempts.length())
        for(i in 1..2)assertEquals("DOCUMENT_UNVERIFIED",attempts.getJSONObject(i).getString("issue"))
        """{"otherIndex":true}"""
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
    assertEquals(5,step)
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
          assertTrue("excerpts" in packet.getString("feedback"))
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
          assertTrue(packet.getBoolean("selectionOnly"))
          assertEquals(1,packet.getJSONArray("sources").length())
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
  @Test fun decliningAnIrrelevantBodyReopensOrdinarySearchOnlyOnce(){
    val first=page(hit(1,snippet="Old report"),hit(2,snippet="Another possible source"))
    for(retry in listOf(true,false)){
      var step=0
      val e=Engine{packet->when(++step){
        1->"""{"read":[1]}"""
        2->"{}"
        3->{
          assertTrue(packet.getBoolean("selectionOnly"))
          if(retry)"""{"use":[2]}""" else "{}"
        }
        4->{
          assertTrue(packet.has("feedback") && !packet.optBoolean("selectionOnly"))
          if(retry)"""{"query":"updated report"}""" else "{}"
        }
        else->"""{"use":[3]}"""
      }}
      e.read={page(it.single().copy(body="Out of date"))}
      e.fetch={PublicPage(it.source,it.text,listOf(hit(3,"Current publication")))}
      val out=TaskResearch.reviewAll(listOf(q),listOf(first),e,5000,null).single()
      assertEquals(retry,out.verified)
      assertEquals(if(retry)5 else 4,step)
      if(retry)assertEquals("updated report",e.requests.single().text)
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
      assertEquals(if(reason.blocksAlternatives)2 else 3,e.packets.size)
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
    assertTrue(e.packets.any{it.optBoolean("selectionOnly")})
    assertTrue(e.packets.last().has("feedback") && !e.packets.last().optBoolean("selectionOnly"))
    for(p in listOf(partial,initial.copy(requiredSite="forum.dev",selectedByModel=true))){
      assertFalse(p.answerSupported || p.verified)
      assertTrue(p.forAnswer().hits.isEmpty())
      val reply=HostedSearchReply(p,true).resolvePublic(JSONObject(),{true}){error("Irrelevant summary")}
      assertFalse(reply.getBoolean("completed"))
      assertTrue("forum.dev" in reply.getString("text"))
      assertFalse("overview" in reply.toString() || reply.has("snapshot"))
    }
  }

  @Test fun refusingAnIntroductionRestoresTheSearchToolsWithinTheSameSource(){
    val step=GoalStep("search","网页","Atlas views","核实用户评价",requiredSite="forum.dev")
    val query=PublicSearch.planned(step,"请在 forum.dev 核实用户对 Atlas 的评价")
    val intro=PublicHit("Introduction","https://forum.dev/intro",body="Atlas project overview")
    val review=PublicHit("Review","https://forum.dev/post",body="I found Atlas helpful for reading long papers.")
    val first=PublicPage(query.source,query.text,listOf(intro))
    val reader=Engine{packet->
      when{
        packet.getJSONArray("attempts").length()==2->"""{"use":[2]}"""
        packet.optBoolean("selectionOnly")->"{}"
        packet.has("feedback")->"""{"query":"Atlas 体验"}"""
        else->"{}"
      }
    }
    reader.fetch={next->PublicPage(next.source,next.text,listOf(review))}
    val out=TaskResearch.reviewAll(listOf(query),listOf(first),reader,5000,null).single()
    assertTrue(reader.packets.any{it.optBoolean("selectionOnly")})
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

  @Test fun theBudgetIsSharedAndCancellationWins(){
    var i=0
    val e=Engine{"""{"query":"quote """+(++i)+""""}"""}
    val original=page(hit(1,"independent fact"))
    val output=TaskResearch.reviewAll(listOf(q),listOf(original),e,8000,null)
    assertEquals(original.hits,output.single().hits)
    assertFalse(output.single().verified)
    assertFalse(TaskResearch.reviewAll(listOf(q),listOf(original),Engine{"{}"},5000,null).single().verified)
    assertEquals(8,e.requests.size)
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
  @Test fun anEarlyStopAndTransientReviewErrorCanBothRecoverWithoutRepeatingSearches(){
    for(answer in listOf("{}","""{"use":[1]}""")){
      var calls=0
      val e=Engine{packet->when(++calls){
        1->throw PlanFailure("network")
        2->answer
        3->{
          assertTrue(packet.has("feedback"))
          """{"query":"美元 人民币 汇率"}"""
        }
        else->"""{"use":[2]}"""
      }}
      e.fetch={PublicPage(it.source,it.text,listOf(hit(2,"1 USD = 7.12 CNY")))}
      val result=TaskResearch.reviewAll(listOf(q),listOf(page(hit(1,snippet="Game"))),e,5000,null).single()
      assertTrue(result.verified)
      assertEquals(1,e.requests.size)
      assertEquals(4,calls)
    }
    val denied=Engine{throw PlanFailure("auth")}
    TaskResearch.reviewAll(listOf(q),listOf(page()),denied,5000,null)
    assertEquals(1,denied.packets.size)
  }
}
