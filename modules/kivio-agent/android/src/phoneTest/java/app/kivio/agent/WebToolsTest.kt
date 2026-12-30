package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebToolsTest {
  @Test fun aWebPlanUsesTheExistingDecoderWithoutPassingUnrelatedToolState(){
    val turn=JSONObject().put("goal","从官网核对 Mistral 两个版本的发布日期")
      .put("capabilities",JSONObject().put("app","never share")).put("memory","never share")
    val request=checkNotNull(WebTools.planning(turn))
    assertTrue(request.getString("system").length<GoalPlan.taskRules.length/3)
    assertFalse("never share" in request.toString())
    val proposal="""{"tool":"search_web","query":"Mistral releases","objective":"两版发布日期","site":"mistral.dev","requireBody":true}"""
    assertEquals(proposal,WebTools.proposal(proposal,false,false))
    val step=GoalPlan.decode(proposal).steps.single()
    val q=PublicSearch.planned(step,turn.getString("goal"))
    assertEquals("mistral.dev",q.requiredSite)
    assertTrue(q.requireBody && q.siteAllowed())
    for(key in listOf("previous","explicitSkill","speech","appChecks","recentDialogue","skillGuides"))
      assertNull(WebTools.planning(JSONObject(turn.toString()).put(key,true)))
    for(goal in listOf("打开浏览器","不要联网，改一下文字","用我的家庭地址查官网","我喜欢咖啡"))
      assertNull(goal,WebTools.planning(turn.put("goal",goal)))
    val prior=JSONObject().put("request","核对两个日期").put("unresolved",true).put("targets",org.json.JSONArray())
    assertTrue("核对两个日期" in checkNotNull(WebTools.planning(turn.put("goal","哪个更早？")
      .put("researchReference",prior))).getString("input"))
    assertNull(WebTools.planning(turn.put("goal","不要联网")))
  }

  @Test fun publicExamplesDoNotInventSiteOrSubjectPlaceholders(){
    val turn=JSONObject().put("goal","从官网核实 Borealis 的开放日期")
    val prior=JSONObject().put("request",turn.getString("goal")).put("unresolved",true)
      .put("targets",org.json.JSONArray().put(JSONObject().put("target","Borealis")))
    for(resume in listOf(false,true)){
      if(resume)turn.put("researchReference",prior).put("goal","哪天？")
      for(repair in listOf(false,true)){
        val menu=checkNotNull(WebTools.planning(turn,repair))
        val system=menu.getString("system")
        assertFalse(system.contains("\"site\""))
        assertTrue(system.contains("\"query\":\"\""))
        assertTrue("site" in system && WebTools.HANDOFF in system)
        assertEquals(resume,system.contains("\"continues\":true"))
        val input=JSONObject(menu.getString("input"))
        assertEquals(resume,input.has("researchReference"))
        if(resume){
          assertEquals(prior.getString("request"),input.getString("goal"))
          assertFalse(input.getJSONObject("researchReference").has("request"))
          assertEquals(turn.getString("goal"),input.getString("update"))
        }else assertFalse(input.has("update"))
      }
    }
  }

  @Test fun continuingTheOriginalQuestionIsAnExplicitPartOfTheFirstChoice(){
    val original="查 Northwind 美术馆的票价和开放日"
    val update="两个人周末去要多少钱？"
    val read=ResearchFollowUp.Read(original,"",update,true,true)
    val ref=read.reference().put("targets",org.json.JSONArray().put(JSONObject().put("target","Northwind")))
    val turn=JSONObject().put("goal",update).put("researchReference",ref)
    val args=checkNotNull(WebTools.planning(turn))
    val input=JSONObject(args.getString("input"))
    assertEquals(update,input.getString("update"))
    assertEquals(original,input.getString("goal"))
    assertEquals(original,ref.getString("request"))
    assertFalse(input.getJSONObject("researchReference").has("request"))
    val example=args.getString("system").let{it.substring(it.indexOf('{'),it.indexOf('}')+1)}
    val proposal=JSONObject(example)
    proposal.put("query","Northwind admission weekend")
      .put("objective","Northwind 周末票价和开放日期")
    val continued=GoalPlan.decode(WebTools.proposal(proposal.toString(),true,false))
    assertEquals("$update $original",read.request(read.bind(continued)))
    assertEquals(WebTools.HANDOFF,WebTools.proposal(proposal.toString(),false,false))
    proposal.remove("continues")
    val separate=GoalPlan.decode(WebTools.proposal(proposal.toString(),true,false))
    assertNull(read.request(read.bind(separate)))
  }

  @Test fun aBroaderTurnConsumesOnlyTheExistingRepairOpportunityAndNoNarrowProposalCanExecuteIt(){
    for(raw in listOf("""{"tool":"message","value":"hello","target":"Sam"}""",
        WebTools.HANDOFF,
        """{"tool":"search_web","query":"city","continues":true}""",
        """{"tool":"search_web","query":"city","deliverable":"image"}""")){
      assertEquals(WebTools.HANDOFF,WebTools.proposal(raw,false,false))
    }
    val calls=mutableListOf<String>()
    val plan=GoalPlan.decide("aux","owner",{false}){id,repair->
      calls+=id
      if(id=="aux")WebTools.HANDOFF else {
        assertEquals(PlanRepair.FALLBACK,repair)
        """{"tool":"chat"}"""
      }
    }
    assertEquals(listOf("aux","owner"),calls)
    assertTrue(ProposalReview.plain(plan))
  }
  private val topic="Borealis"
  @Test fun badProposalsStayInTheCurrentMenuWithoutReplayingRejectedValues(){
    val goal="Which of these happened first?"
    val prior=JSONObject().put("request","Check two release dates").put("unresolved",true)
      .put("targets",org.json.JSONArray().put(JSONObject().put("target","Borealis")))
    val turn=JSONObject().put("goal",goal).put("researchReference",prior)
    val read=ResearchFollowUp.Read("Check two release dates","",goal,true)
    for(raw in listOf("bad json","[]","", """{"tool":"search_web","query":"city","url":"https://city.dev/"}""",
        """{"tool":"search_web","query":{},"site":"do-not-replay.dev"}""")){
      var count=0
      val result=GoalPlan.decide("owner","owner",{false},{false},null,read){_,repair->
        if(++count==1)WebTools.proposal(raw,true,false)
        else {
          assertEquals(PlanRepair.WEB_FORMAT,repair)
          val args=checkNotNull(WebTools.planning(turn,true))
          assertFalse(args.toString().contains("do-not-replay"))
          assertTrue(args.getString("input").contains("Check two release dates"))
          WebTools.proposal("""{"tool":"search_web","query":"Borealis releases","continues":true,"requireBody":true}""",true,false)
        }
      }
      assertEquals(2,count)
      assertTrue(result.continues)
      assertEquals("Borealis releases",result.steps.single().value)
      assertNull(WebTools.planning(JSONObject(turn.toString()).put("goal","不要再联网了"),true))
    }
  }
  @Test fun invalidPublicRequestHasABoundedFailureAndCancellationWins(){
    for(cancel in listOf(false,true)){
      var count=0
      val e=runCatching{GoalPlan.decide("selector","owner",{cancel && count==1}){_,_->
        count++
        WebTools.proposal("{",false,false)
      }}.exceptionOrNull()
      assertEquals(if(cancel)1 else 2,count)
      assertEquals(if(cancel)"cancelled" else "web_format",(e as PlanFailure).kind)
    }
  }
  @Test fun onlyVisibleReadBodiesCarryAUsableEvidenceId(){
    val packet=JSONObject("""{"attempts":[{"tool":"read","results":[{"id":1,"outcome":"PASSAGE"},
      {"id":5,"outcome":"PASSAGE"},{"id":7,"outcome":"DOCUMENT_EMPTY"}]}],"requireBody":true,
      "sources":[{"id":5,"body":"Available public text"},{"id":7,"canRead":false}]}""")
    val history=WebTools.present(packet).getJSONArray("attempts").getJSONObject(0).getJSONArray("read")
    assertEquals(5,history.getJSONObject(1).getInt("id"))
    assertEquals("PASSAGE",history.getString(0))
    val failed=history.getJSONObject(2)
    assertFalse(failed.has("id"))
    assertEquals(7,failed.getInt("attemptedSource"))
    assertEquals("DOCUMENT_EMPTY",failed.getString("outcome"))
  }
  private val original=PublicLookup.Query("网页",topic,indexTerms=topic,objective="Borealis 的版本号、发布日期和更新内容",requireBody=true)
  private val site=PublicHit("Borealis","https://borealis.dev/releases","Borealis release notes")
  private val mirror=PublicHit("Other","https://newstoday.dev/signals","Other products")
  private val body="Borealis 2.4。修复蓝牙连接。"
  private val date="Borealis 2.4 发布于 2026-12-21。"
  private val doc=site.copy(body=body)
  private val select="""{"use":[1]}"""
  private val pair="""{"tool":"read_source","source_ids":[2,1]}"""
  private class Fixture(val decide:(JSONObject)->String):TaskResearch.Engine {
    var live=true
    var reviews=0
    val searches=mutableListOf<String>()
    val reads=mutableListOf<List<String>>()
    var searchFor:(String)->List<PublicHit> = {emptyList()}
    var readFor:(PublicHit)->PublicHit={it.copy(body="Body")}
    override fun cancel(){live=false}
    override fun review(input:String):String{
      reviews++
      check(reviews<=5)
      return decide(JSONObject(input))
    }
    override fun search(queries:List<PublicLookup.Query>)=queries.map{
      searches+=it.text
      PublicPage(it.source,it.text,searchFor(it.text))
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
      reads+=hits.map{it.url}
      return PublicPage(query.source,query.text,hits.map(readFor))
    }
  }
  private fun run(f:Fixture,vararg hits:PublicHit,q:PublicLookup.Query=original)=
    ModelResearch(q,f,ModelResearch.Budget(listOf(q)),{f.live}){_,_->}.run(PublicPage(q.source,q.text,hits.toList()))

  @Test fun planningAndReadCapabilitiesAreSeparate(){
    val step=GoalPlan.decode("""{"tool":"search_web","query":"Borealis","objective":"发布内容","requireBody":true}""").steps.single()
    assertEquals(GoalStep("search","网页",topic,"发布内容",requireBody=true),step)
    for(bad in listOf(pair,"""{"tool":"read_source","source_id":1}""",
        """{"tool":"search_web","query":"Borealis","target":"other"}""",
        """{"tool":"search_web","query":"Borealis","url":"https://a.dev"}""",
        """{"tool":"search_web","query":"Borealis","requireBody":"false"}"""))
      assertTrue(bad,runCatching{GoalPlan.decode(bad)}.isFailure)
  }

  @Test fun obsoleteReadsAreHistoryAndCannotBeCopiedAsAvailableActions(){
    val receipt=JSONObject("""{"attempts":[
      {"tool":"search","query":"Durable library","sources":[1,8]},
      {"tool":"read","query":"Durable library","results":[{"id":1,"outcome":"DOCUMENT_EMPTY"}]}],
      "remaining":2,"canQuery":true,"requireBody":true,"goal":"Durable library hours",
      "sources":[{"id":1,"title":"spent","canRead":false},{"id":8,"title":"open","canRead":true}]}""")
    val shown=WebTools.present(JSONObject(receipt.toString()))
    assertEquals(2,receipt.getJSONArray("sources").length())
    assertEquals(1,shown.getJSONArray("sources").length())
    assertEquals(8,shown.getJSONArray("sources").getJSONObject(0).getInt("id"))
    assertTrue("DOCUMENT_EMPTY" in shown.toString() && "spent" !in shown.toString())
    assertFalse(shown.getJSONArray("attempts").toString().contains("\"tool\""))
    val read=JSONObject("""{"tool":"read_source","source_id":8}""")
    assertEquals(8,WebTools.decode(read,receipt)!!.getJSONArray("read").getInt(0))
    assertNull(WebTools.decode(read.put("source_id",1),receipt))
    assertEquals(2,WebTools.present(receipt.put("requireBody",false)).getJSONArray("sources").length())
  }

  @Test fun repairsExplainRejectionsWithoutCopyingRejectedDataOrBroadeningScope(){
    val question=original.copy(text="潮汐表公告",indexTerms="潮汐表公告",objective="查看潮汐表时间")
    fun check(action:String,expected:WebTools.Rejection){
      var turn=0
      val f=Fixture{p->
        assertEquals(question.objective,p.getString("goal"))
        assertEquals(question.text,p.getString("originalQuery"))
        assertFalse("hidden.example" in p.toString())
        when(++turn){
          1->action
          2->{
            val receipt=p.getJSONArray("attempts").getJSONObject(1)
            assertEquals("rejected",receipt.getString("tool"))
            assertEquals(expected.name,receipt.getString("issue"))
            assertTrue(expected.reason in p.getString("feedback"))
            assertFalse("untrusted" in p.getString("feedback"))
            assertNull(WebTools.decode(JSONObject("""{"tool":"read_source","source_id":1}"""),p))
            assertNull(WebTools.decode(JSONObject("""{"tool":"search_web","fallback":true}"""),p))
            assertNull(WebTools.decode(JSONObject("""{"tool":"search_web","query":"https://hidden.example"}"""),p))
            """{"tool":"search_web","query":"潮汐 时间"}"""
          }
          else->"{}"
        }
      }
      val result=run(f,doc.copy(body="untrusted"),q=question)
      assertFalse(result.verified)
      assertEquals(3,turn)
      assertEquals(listOf("潮汐 时间"),f.searches)
      assertTrue(f.reads.isEmpty())
    }
    check("""{"tool":"read_source","url":"https://hidden.example"}""",WebTools.Rejection.FIELDS)
    check("""{"tool":"read_source","source_id":2}""",WebTools.Rejection.SOURCE)
    check("""{"tool":"read_source","source_id":1}""",WebTools.Rejection.CAPABILITY)
    check("""{"tool":"search_web","query":"site:hidden.example text"}""",WebTools.Rejection.QUERY)
    check("""{"tool":"read"}""",WebTools.Rejection.SHAPE)
    val packet=JSONObject("""{"canQuery":false,"remaining":2,"sources":[]}""")
    val query=JSONObject("""{"tool":"search_web","query":"潮汐 时间"}""")
    assertNull(WebTools.decode(query,packet))
    assertNull(WebTools.decode(query,packet.put("canQuery",true).put("remaining",0)))
  }

  @Test fun playableChoicesKeepTheirOriginalHandlesAndTheHostCanStillValidateThem(){
    for(key in listOf("canExtract","canReadRelease","canRead","canReadMore","canSearchSite")){
      val row=JSONObject().put("id",19).put(key,true)
      val packet=JSONObject().put("goal","受限目标").put("requireBody",true).put("canQuery",true)
        .put("attempts",org.json.JSONArray()).put("sources",org.json.JSONArray().put(row)).put("remaining",2)
      packet.getJSONArray("attempts").put(JSONObject("""{"tool":"rejected","issue":"SOURCE"}"""))
      val retry=WebTools.present(packet)
      assertEquals(19,retry.getJSONArray("sources").getJSONObject(0).getInt("id"))
      val action=if(key=="canSearchSite")JSONObject("""{"tool":"search_web","site_source":19,"query":"catalogue"}""")
        else JSONObject("""{"tool":"read_source","source_id":19}""")
      if(key=="canReadRelease")action.put("mode","release")
      if(key=="canExtract")action.put("mode","extract")
      assertNotNull(key,WebTools.decode(action,retry))
      assertNull(key,WebTools.decode(action.put(if(key=="canSearchSite")"site_source" else "source_id",1),retry))
    }
  }

  @Test fun unusedStructuredArgumentsAreEquivalentToOmissionOnlyForTheDeclaredTool(){
    val packet=JSONObject("""{"canQuery":true,"canSwitchIndex":true,"remaining":3,
      "openObjectives":[{"target_id":2,"suggestedQuery":"museum timetable"}],
      "sources":[{"id":7,"canRead":true,"canSearchSite":true},{"id":8,"canReadMore":true}]}""")
    fun search(fields:String)=WebTools.decode(JSONObject(fields).put("tool",WebTools.SEARCH),packet)
    fun read(fields:String)=WebTools.decode(JSONObject(fields).put("tool",WebTools.READ),packet)
    for(value in listOf("null","false")){
      val args="""{"query":"museum hours","fallback":$value,"target_id":null,"site_source":null}"""
      assertEquals("museum hours",search(args)?.opt("query"))
    }
    assertEquals(7,search("""{"query":"museum","fallback":false,"site_source":7}""")?.getJSONObject("searchSite")?.opt("id"))
    assertEquals(true,search("""{"fallback":true,"query":null,"target_id":null,"site_source":null}""")?.opt("otherIndex"))
    assertEquals("museum timetable",search("""{"target_id":2,"query":null,"fallback":null}""")?.opt("query"))
    assertEquals(7,read("""{"source_id":7,"mode":null,"passage":null,"keep":null,"find":null}""")?.getJSONArray("read")?.getInt(0))
    assertEquals(2,read("""{"source_id":8,"mode":"auto","passage":2,"find":null,"keep":null}""")?.getJSONObject("readMore")?.opt("passage"))
    for(fields in listOf("""{"query":null}""","""{"query":" ","fallback":false}""","""{"query":"","fallback":true}""",
        """{"query":"museum","fallback":true}""","""{"query":"museum","target_id":2}""",
        """{"query":"museum","fallback":"false"}""","""{"query":"museum","extra":null}""",
        """{"query":"museum","source_id":null}""","""{"query":null,"fallback":false,"target_id":2}"""))
      assertNull(fields,search(fields))
    for(fields in listOf("""{"source_id":null,"mode":null}""","""{"source_id":"7","find":null}""",
        """{"source_id":99,"mode":null}""","""{"source_id":7,"query":null}""","""{"source_id":7,"url":null}""",
        """{"source_id":8,"passage":2,"find":"time"}""","""{"source_id":7,"source_ids":[7,8]}"""))
      assertNull(fields,read(fields))
  }

  @Test fun noPartialReadOrFallbackOnUnadvertisedIds(){
    for(bad in listOf("""{"tool":"read_source","source_id":"1"}""","""{"tool":"read_source","source_id":4}""",
      """{"tool":"read_source","source_id":1,"find":"a"}""","""{"tool":"read_source","url":"https://a.dev"}""",
      pair.replace("2,1","1,1"),pair.replace("2,1","1,3"),pair.replace("2,1","2,1,3"),
      """{"tool":"search_web","site_source":2,"query":"text"}""")){
      val f=Fixture{bad}
      val output=run(f,mirror,mirror.copy(url=mirror.url+"/2"))
      assertFalse(output.verified)
      assertTrue(f.searches.isEmpty() && f.reads.isEmpty())
      assertEquals(2,f.reviews)
    }
  }

  @Test fun aFailedReadCanBeReplannedOnlyFromTheSameRemainingCapabilities(){
    // One document answers the complete goal. A missing release date in
    // the multi-field fixture would legitimately cause a separate lookup.
    val question=original.copy(objective="Explain Borealis")
    val second=PublicHit("Borealis archive",site.url+"/archive","Borealis archive")
    val firstRead="""{"tool":"read_source","source_id":1}"""
    val another="""{"tool":"read_source","source_id":2}"""
    val invalid="""{"tool":"read_source","source_id":1,"url":"https://not-advertised.dev/"}"""
    val byId="""{"read":[2]}"""
    for(next in listOf(another,"{}",invalid,firstRead,byId,"not json","cancel")){
      var count=0
      var previous=JSONObject()
      val authorized=next==another || next==byId
      lateinit var f:Fixture
      f=Fixture{packet->
        when(++count){
          1->firstRead
          2->{previous=packet;invalid}
          3->{
            assertTrue("未执行" in packet.getString("feedback"))
            assertFalse("not-advertised" in packet.toString())
            for(key in listOf("goal","originalQuery","remaining","canQuery","sources"))
              assertEquals(key,previous.get(key).toString(),packet.get(key).toString())
            val receipt=packet.getJSONArray("attempts").getJSONObject(2)
            assertEquals("rejected",receipt.getString("tool"))
            assertEquals("FIELDS",receipt.getString("issue"))
            assertNotNull(WebTools.decode(JSONObject(another),packet))
            assertNull(WebTools.decode(JSONObject(firstRead),packet))
            if(next=="cancel"){f.cancel();another}else next
          }
          else->if(authorized)"""{"use":[2]}""" else "{}"
        }
      }
      f.readFor={if(it.url==second.url)it.copy(body=body) else it}
      if(next=="cancel")assertThrows(CancellationException::class.java){run(f,site,second,q=question)}
      else{
        val answer=run(f,site,second,q=question)
        assertEquals(next,authorized,answer.verified)
        if(answer.verified)assertEquals(second.url,answer.hits.single().url)
      }
      assertEquals(next, emptyList<String>(),f.searches)
      assertEquals(next,if(authorized)listOf(site.url,second.url) else listOf(site.url),f.reads.flatten())
      assertEquals(next,if(next in listOf("{}","cancel",invalid))3 else 4,count)
    }
  }

  @Test fun aRefinementCanEchoOnlyTheAlreadyAuthorizedSite(){
    val packet=JSONObject("""{"canQuery":true,"remaining":2,"sources":[],"site":"catalogue.dev","originalQuery":"site:catalogue.dev museum"}""")
    fun choose(text:String)=WebTools.decode(JSONObject().put("tool","search_web").put("query",text),packet)
    assertEquals("museum hours",choose("site:catalogue.dev museum hours")?.opt("query"))
    for(terms in listOf("opening times","öffnungszeiten","visitor guide 1.2.3")){
      assertEquals(terms,choose(terms)?.opt("query"))
      assertEquals(terms,choose("site:catalogue.dev $terms")?.opt("query"))
    }
    assertNull(choose("catalogue.dev"))
    for(text in listOf("site:outside.dev museum hours","site:catalogue.dev site:outside.dev museum",
      "site:catalogue.dev private messages","site:catalogue.dev https://example.org"))assertNull(text,choose(text))
  }

  @Test fun malformedToolAfterReadPreservesTheBodyAndTheSameSiteBoundary(){
    val read="""{"tool":"read_source","source_id":1}"""
    val invalid="""{"tool":"read_source","source_ids":[1,99]}"""
    val scoped=original.copy(objective="Explain Borealis",requiredSite="borealis.dev",
      text="site:borealis.dev Borealis",indexTerms="site:borealis.dev Borealis")
    val search="""{"tool":"search_web","query":"unrelated"}"""
    val outside="""{"tool":"search_web","query":"site:outside.dev unrelated"}"""
    for(final in listOf(select,invalid,"{}","""{"use":[99]}""",outside,search)){
      var count=0
      val f=Fixture{packet->
        when(++count){
          1->read
          2->invalid
          3->{
            assertTrue(packet.getBoolean("canQuery"))
            assertTrue(packet.getInt("remaining")>0)
            assertEquals("borealis.dev",packet.getString("site"))
            assertEquals("rejected",packet.getJSONArray("attempts").getJSONObject(2).getString("tool"))
            assertTrue("未执行" in packet.getString("feedback"))
            val sources=packet.getJSONArray("sources")
            assertEquals(1,sources.length())
            assertEquals(1,sources.getJSONObject(0).getInt("id"))
            assertFalse(sources.getJSONObject(0).getBoolean("canRead"))
            assertTrue("Borealis" in sources.getJSONObject(0).getString("body"))
            final
          }
          else->{
            assertFalse("outside.dev" in packet.toString())
            assertEquals(if(final==search)"search" else "rejected",
              packet.getJSONArray("attempts").getJSONObject(3).getString("tool"))
            "{}"
          }
        }
      }
      f.readFor={it.copy(body="Borealis handbook, first edition.")}
      val result=run(f,site,mirror,q=scoped)
      assertEquals(final,if(final in listOf(select,invalid,"{}"))3 else 4,count)
      assertEquals(listOf(listOf(site.url)),f.reads)
      assertEquals(final,if(final==search)listOf("site:borealis.dev unrelated") else emptyList<String>(),f.searches)
      assertEquals(final==select,result.verified)
      if(result.verified)assertEquals(site.url,result.hits.single().url)
      else assertTrue(result.hits.isEmpty())
    }
  }

  @Test fun oneFirstPartyReadBeforeReviewSavesOneDecision(){
    val f=Fixture{p->
      val row=p.getJSONArray("sources").getJSONObject(0)
      assertTrue(row.getBoolean("publisherCandidate"))
      assertEquals(2,row.getInt("id"))
      assertEquals(0,p.getJSONArray("openFields").length())
      """{"use":[2]}"""
    }
    f.readFor={it.copy(body=body+date)}
    val answer=run(f,mirror,site)
    assertTrue(answer.verified && answer.hits.single().url==site.url)
    assertEquals(listOf(listOf(site.url)),f.reads)
    assertTrue(f.searches.isEmpty())
    assertEquals(1,f.reviews)
  }

  @Test fun aBadQueryAfterReadingCanBeReplacedWithoutForcingOldEvidenceOrLeakingArguments(){
    val rejected="""{"tool":"search_web","query":"https://rejected.dev/ignored"}"""
    val read="""{"tool":"read_source","source_id":1}"""
    val next=site.copy(url=site.url+"/transfer")
    for(retry in listOf(true,false)){
      var n=0
      val f=Fixture{p->when(++n){
        1->read
        2->rejected
        3->{
          assertTrue(p.optBoolean("canQuery"))
          assertTrue(p.has("feedback"))
          assertFalse("rejected.dev" in p.toString())
          assertTrue("Borealis guide" in p.toString())
          if(retry)"""{"tool":"search_web","query":"Borealis import"}""" else rejected
        }
        4->"""{"tool":"read_source","source_id":2}"""
        else->"""{"use":[2]}"""
      }}
      f.searchFor={listOf(next)}
      f.readFor={it.copy(body=if(it==next)"Borealis import procedure" else "Borealis guide")}
      val result=run(f,site,q=original.copy(objective="Check how to transfer an existing project"))
      assertEquals(if(retry)listOf("Borealis import") else emptyList<String>(),f.searches)
      assertEquals(if(retry)5 else 3,n)
      assertEquals(retry,result.verified)
      if(retry)assertEquals(next.url,result.hits.single().url)
    }
  }

  @Test fun requiredReadingKeepsTheLastActionForTheOriginal(){
    val q=original.copy(objective="Look for a reference handbook")
    val budget=ModelResearch.Budget(listOf(q))
    val owner=budget.Objective(q)
    while(owner.remaining()>1)assertTrue(owner.claim())
    val f=Fixture{p->
      if(p.getJSONArray("attempts").length()==1){
        assertFalse(p.optBoolean("canQuery"))
        assertTrue(p.getJSONArray("sources").getJSONObject(0).getBoolean("canRead"))
        """{"tool":"read_source","source_id":1}"""
      }else select
    }
    val result=ModelResearch(q,f,budget,{true}){_,_->}.run(PublicPage(q.source,q.text,listOf(site)))
    assertTrue(result.verified)
    assertEquals(listOf(listOf(site.url)),f.reads)
    assertTrue(f.searches.isEmpty())
  }

  @Test fun independentOriginalsReturnTogetherInRequestedOrder(){
    val second=mirror.copy(url=mirror.url+"/2")
    val f=Fixture{if(it.getJSONArray("attempts").length()==1)pair else """{"use":[2,1]}"""}
    val answer=run(f,mirror,second,q=original.copy(objective="Compare the two articles"))
    assertEquals(listOf(listOf(second.url,mirror.url)),f.reads)
    assertEquals(f.reads.single(),answer.hits.map{it.url})
    assertEquals(2,f.reviews)
  }

  @Test fun findInAnExistingDocumentDoesNotFetchItAgain(){
    val f=Fixture{p->if(p.getJSONArray("attempts").length()==1)
      """{"tool":"read_source","source_id":1,"find":"seasons"}""" else select}
    val answer=run(f,doc.copy(remainingText="Chapter one. ".repeat(210)+"Summer seasons."),
      q=original.copy(objective="Explain the seasons"))
    assertTrue(answer.verified && "Summer seasons" in answer.hits.single().body)
    assertTrue(f.reads.isEmpty() && f.searches.isEmpty())
    assertEquals(2,f.reviews)
  }

  @Test fun aNewResultLeavesDiscoveryReadAndSelectionAvailable(){
    val f=Fixture{p->when(p.getJSONArray("attempts").length()){
      1->"""{"tool":"search_web","query":"Borealis manual"}"""
      2->{assertTrue(p.getBoolean("canQuery"));"""{"tool":"read_source","source_id":2}"""}
      else->"""{"use":[2]}"""
    }}
    f.searchFor={listOf(site)}
    val answer=run(f,mirror,q=original.copy(objective="Look for a manual"))
    assertTrue(answer.verified)
    assertEquals(listOf("Borealis manual"),f.searches)
    assertEquals(listOf(listOf(site.url)),f.reads)
    assertEquals(3,f.reviews)
  }

  @Test fun aRelatedButDifferentResultCanBeFollowedByAnotherHypothesisAndAnOriginalRead(){
    val found=site.copy(url=site.url+"/archive",snippet="Transfer an existing archive")
    val f=Fixture{p->when(p.getJSONArray("attempts").length()){
      1->"""{"tool":"search_web","query":"Borealis backup"}"""
      2->{
        assertTrue(p.getBoolean("canQuery"))
        """{"tool":"search_web","query":"Borealis migrate archive"}"""
      }
      3->"""{"tool":"read_source","source_id":3}"""
      else->"""{"use":[3]}"""
    }}
    f.searchFor={if(it.endsWith("backup"))listOf(site) else listOf(found)}
    f.readFor={it.copy(body="Transfer the archive using the migration wizard.")}
    val answer=run(f,mirror,q=original.copy(objective="Move an existing archive between workspaces"))
    assertEquals(listOf("Borealis backup","Borealis migrate archive"),f.searches)
    assertEquals(listOf(listOf(found.url)),f.reads)
    assertTrue(answer.verified)
    assertEquals(found.url,answer.hits.single().url)
    assertEquals(4,f.reviews)
  }

  @Test fun newWordsWithoutNewEvidenceDoNotReopenDiscovery(){
    val f=Fixture{p->when(p.getJSONArray("attempts").length()){
      1->"""{"tool":"search_web","query":"Borealis handbook"}"""
      2->"""{"tool":"search_web","query":"Borealis manual"}"""
      3->{
        assertFalse(p.getBoolean("canQuery"))
        """{"tool":"read_source","source_id":1}"""
      }
      else->select
    }}
    f.searchFor={listOf(site)}
    val answer=run(f,site,q=original.copy(objective="Check the manual",requireBody=false))
    assertEquals(2,f.searches.size)
    assertTrue(answer.verified)
    assertEquals(listOf(listOf(site.url)),f.reads)
  }

  @Test fun targetedGapUsesKnownVersionAndSkipsUnrelatedPreviews(){
    val next=site.copy(url=site.url+"/2.4",snippet=date)
    val f=Fixture{p->when(p.getJSONArray("attempts").length()){
      1->{
        assertEquals("""["发布日期"]""",p.getJSONArray("openFields").toString())
        assertTrue(body in p.toString())
        """{"tool":"search_web","query":"Borealis 2.4 release date"}"""
      }
      2->"""{"tool":"read_source","source_id":3}"""
      else->{
        assertEquals(0,p.getJSONArray("openFields").length())
        assertTrue(body in p.toString() && date in p.toString())
        """{"use":[1,3]}"""
      }
    }}
    f.searchFor={listOf(next)}
    f.readFor={it.copy(body=date)}
    val answer=run(f,doc,mirror)
    assertEquals(listOf("borealis 2.4 release date"),f.searches.map{it.lowercase()})
    assertEquals(listOf(listOf(next.url)),f.reads)
    assertTrue(GoalCoverage.public(original.objective!!,listOf(answer)).complete)
    assertEquals(3,f.reviews)
  }

  @Test fun aDifferentVersionOrCancelledGoalCannotRewriteTheFirstReceipt(){
    val f=Fixture{p->
      if(p.getJSONArray("attempts").length()==1)"""{"tool":"search_web","query":"Borealis 2.4 release date"}"""
      else {
        assertTrue("Borealis 3.0" in p.toString())
        select
      }
    }
    f.searchFor={listOf(site.copy(url=site.url+"/3",snippet="Borealis 3.0 发布于 2026-12-21。"))}
    val answer=run(f,doc)
    assertEquals(body,answer.hits.single().body)
    assertTrue(f.reads.isEmpty())
    assertEquals(1,f.searches.size)
    f.searchFor={f.cancel();listOf(site)}
    assertThrows(CancellationException::class.java){run(f,doc)}
  }

  @Test fun openingTheToolMenuDoesNotSpendTheOnlySchemaCorrection(){
    for(menu in listOf(DeviceSubject.EXPAND,WebTools.HANDOFF)){
      val calls=mutableListOf<PlanRepair?>()
      val plan=GoalPlan.decide("owner","owner",{false}){_,repair->
        calls+=repair
        when(calls.size){
          1->menu
          2->"""{"tool":"made_up"}"""
          else->"""{"tool":"chat"}"""
        }
      }
      assertTrue(ProposalReview.plain(plan))
      assertEquals(listOf(null,PlanRepair.FALLBACK,PlanRepair.TOOL),calls)
      var failures=0
      assertThrows(PlanFailure::class.java){
        GoalPlan.decide("owner","owner",{false}){_,_->if(++failures==1)menu else """{"tool":"made_up"}"""}
      }
      assertEquals(3,failures)
    }
  }

  @Test fun classificationsDoNotEchoUnsupportedArgumentsOrRevealAnyPrivateField(){
    val packet=JSONObject("""{"canQuery":true,"remaining":3,"sources":[]}""")
    for((words,expected) in listOf(
        "h".repeat(PublicWeb.MAX_QUERY_CHARS+1) to WebTools.Rejection.LENGTH,
        "guide \\path" to WebTools.Rejection.FORMAT,
        "library orbit.dev" to WebTools.Rejection.ADDRESS,
        "private guest@hidden.dev" to WebTools.Rejection.PRIVATE,
        "guide site:other.dev" to WebTools.Rejection.QUERY)){
      var issue:WebTools.Rejection?=null
      val action=JSONObject().put("tool","search_web").put("query",words)
      assertNull(WebTools.decode(action,packet){issue=it})
      assertEquals(expected,issue)
      assertFalse(words in packet.toString() || words in expected.reason)
      assertFalse(PublicWeb.indexTerm(words))
    }
  }

  @Test fun inlineSiteSearchCanOnlySelectTheSameOfferedHostAndVisibleHandle(){
    val packet=JSONObject("""{"canQuery":true,"remaining":4,"sources":[{"id":21,"host":"park.dev","canSearchSite":true}]}""")
    fun decode(words:String)=WebTools.decode(JSONObject().put("tool","search_web").put("query",words),packet)
    val request=checkNotNull(decode("trail hours site:park.dev")).getJSONObject("searchSite")
    assertEquals(21,request.getInt("id"))
    assertEquals("trail hours",request.getString("query"))
    for(word in listOf("site:parks.dev hours","site:path.park.dev hours","site:park.dev site:park.dev trail",
        "site:park.dev a@b.dev","site:park.dev/route hours"))assertNull(word,decode(word))
    packet.put("site","other.dev")
    assertNull(decode("trail hours site:park.dev"))
    packet.remove("site")
    packet.getJSONArray("sources").getJSONObject(0).put("canSearchSite",false)
    assertNull(decode("trail hours site:park.dev"))
  }
}
