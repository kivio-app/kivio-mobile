package app.kivio.agent

import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReleaseGapTest {
  private val goal="查 Northwood 官网 2.1.0 与 1.4.1 的发布日期，只列版本和日期。"
  private val site="northwood.dev"
  private val step=GoalStep("search","网页","Northwood 2.1.0 1.4.1 release date",goal,
    requireBody=true,requiredSite=site)
  private val q=PublicSearch.planned(step,goal)
  private val a=PublicHit("Northwood 2.1.0","https://$site/one",body="Northwood 2.1.0 released on 2022-05-10.")
  private val b=PublicHit("Northwood 1.4.1","https://$site/two",body="Northwood 1.4.1 changes.")
  private val c=PublicHit("All public archives","https://$site/log/v1.4.1",body="Northwood 1.4.1 released on 2021-07-09.")
  private val manual=PublicHit("User guide","https://$site/guide/v1.4.1",body="Northwood 1.4.1 installation.")
  private val invalid=c.copy(label="Northwood 1.4.2",url="https://$site/other",snippet="Northwood 1.4.1 replaced")
  private inner class Reader(
    val issue:PublicLookup.Failure?=null,val existing:Boolean=false,val decline:Boolean=false,
    val denied:Boolean=false,val stop:Boolean=false,val manualFirst:Boolean=false,
    val modelRead:Boolean=false,val stopAfterManual:Boolean=false,val manualIssue:PublicLookup.Failure?=null,
    val narrow:List<PublicHit>?=null,val retry:List<PublicHit> = listOf(c)
  ):TaskResearch.Engine {
    val route=SearchRoute.global()
    val reads=mutableListOf<List<String>>()
    val terms=mutableListOf<String>()
    val switched=mutableListOf<Boolean>()
    val copies=mutableListOf<String>()
    val reviews=mutableListOf<JSONObject>()
    var live=true
    override fun cancel(){}
    override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
      val lookup=queries.single()
      assertTrue(lookup.siteAllowed() && lookup.canSwitchIndex && !lookup.allowService)
      assertEquals(site,lookup.requiredSite)
      terms.add(lookup.text)
      if(stop)live=false
      switched.add(lookup.otherIndex)
      if(narrow!=null)route.note(lookup.text,if(lookup.otherIndex)SearchRoute.Engine.EXA else SearchRoute.Engine.PARALLEL)
      val added=(when{
        narrow==null->listOf(invalid,c,c.copy(url="https://other.dev/log/1.4.1"))
        lookup.otherIndex->retry
        else->narrow
      }).map{it.copy(body="")}
      route.remember(added)
      return listOf(PublicPage(q.source,lookup.text,added,requestBlocked=denied))
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
      assertTrue(hits.all{it.body.isBlank()})
      reads.add(hits.map{it.url})
      if(narrow!=null && reads.size>1){
        val docs=hits.map{hit->(narrow+retry).first{it.url==hit.url}}
        return PublicPage(q.source,query.text,docs)
      }
      if(reads.last()==listOf(manual.url)){
        if(stopAfterManual)live=false
        return if(manualIssue==null)PublicPage(q.source,query.text,listOf(manual))
          else PublicPage(q.source,query.text,hits,readIssues=mapOf(manual.url to manualIssue))
      }
      return if(reads.size>1)PublicPage(q.source,query.text,listOf(c))
        else if(issue==null)PublicPage(q.source,query.text,listOf(a,b))
        else PublicPage(q.source,query.text,listOf(a,b.copy(body="")),readIssues=mapOf(b.url to issue))
    }
    override fun extract(query:PublicLookup.Query,url:String):PublicPage{
      assertTrue(route.claimExtract(url))
      copies+=url
      return PublicPage(q.source,query.text,listOf(b.copy(body=ExaDocument.PREFIX+c.body,extracted=true)))
    }
    override fun review(input:String):String {
      val packet=JSONObject(input)
      reviews.add(packet)
      if(modelRead && reviews.size==1)return """{"tool":"read_source","source_ids":[1,2]}"""
      assertFalse(packet.optBoolean("selectionOnly"))
      if(decline)return "{}"
      packet.optJSONObject("candidate")?.let{return it.toString()}
      val rows=packet.getJSONArray("sources")
      val sources=(0 until rows.length()).map{rows.getJSONObject(it)}
      if(sources.any{it.optString("lastReadIssue")=="DOCUMENT_RESTRICTED"})return "{}"
      val copy=sources.firstOrNull{it.optBoolean("canExtract")}
      if(copy!=null)return JSONObject().put("tool","read_source").put("source_id",copy.getInt("id"))
        .put("mode","extract").toString()
      packet.optJSONArray("suggestedReads")?.let{ids->
        return if(ids.length()==1)JSONObject().put("tool","read_source").put("source_id",ids.getInt(0)).toString()
          else JSONObject().put("tool","read_source").put("source_ids",ids).toString()
      }
      if(packet.has("suggestedQuery"))return JSONObject().put("tool","search_web")
        .put("query",packet.getString("suggestedQuery")).toString()
      if(packet.optBoolean("canSwitchIndex"))return """{"tool":"search_web","fallback":true}"""
      return "{}"
    }
    fun run(remaining:Int=AgentContext.MAX_REPLANS):PublicPage{
      val rows=listOf(if(modelRead)a.copy(label="First release") else a,b.copy(label="Exa · "+b.label))+
        when{manualFirst->listOf(manual);existing->listOf(c,invalid);else->emptyList()}
      val index=rows.map{it.copy(body="")}
      route.remember(index)
      route.fromExa(listOf(index[1]))
      val initial=q.scoped(PublicPage(q.source,q.text,index))
      val budget=ModelResearch.Budget(listOf(q),goal)
      repeat(AgentContext.MAX_REPLANS-remaining){assertTrue(budget.Objective(q).claim())}
      return ModelResearch(q,this,budget,{live},route){_,_->}.run(initial)
    }
  }

  @Test fun anAlternativeQueryCanFindAnArchiveButDoesNotChangeTheRequestedVersions(){
    val packet=JSONObject().put("canQuery",true).put("remaining",1)
      .put("sources",org.json.JSONArray()).put("site",site).put("originalQuery",q.text)
    val owner=ModelResearch.Budget(listOf(q),goal.replace("Northwood","North.wood")).Objective(q)
    fun decode(text:String,extra:Boolean=false):String?{
      val action=JSONObject().put("tool",WebTools.SEARCH).put("query",text)
      if(extra)action.put("extra",true)
      return WebTools.decode(owner.normalize(action),packet)?.optString("query")
    }
    val words="Northwood 1.4.1 history"
    assertEquals(words,decode("site:$site $words"))
    assertEquals("\"v1.4.1\"",decode("site:$site \"v1.4.1\""))
    for(terms in listOf("1.4.2","1.4.1 other","Northwood 1.4.2 history","Another 1.4.1 history")){
      assertEquals(terms,decode(terms))
      assertEquals(terms,decode("site:$site $terms"))
    }
    assertEquals(words,decode("North.wood 1.4.1 history site:$site"))
    assertNull(decode("site:another.dev $words"))
    assertNull(decode("site:$site site:$site $words"))
    assertNull(decode("site:$site $words",true))
    val different=c.copy(label="Northwood 1.4.2",url="https://$site/log/v1.4.2",
      body="Northwood 1.4.2 released on 2021-08-06.")
    fun coverage(last:PublicHit)=GoalCoverage.public(goal,listOf(a,last).map{
      PublicPage(q.source,it.label,listOf(it),selectedByModel=true,requiredSite=site)
    })
    assertEquals(setOf("1.4.1"),coverage(different).missing.map{it.version}.toSet())
    assertFalse(coverage(a).complete)
    assertTrue(coverage(c.copy(label="Northwood 1.4.1")).complete)
    assertNull(decode("site:$site Northwood 1.4.1 https://another.dev"))
    assertNull(decode("site:$site Northwood 1.4.1 me@example.org"))
  }

  @Test fun refinementKeepsEveryQualifierOfTheChosenQueryAndOnlyItsMissingKey(){
    val pages=listOf(a,b).map{PublicPage(q.source,it.label,listOf(it),selectedByModel=true,requiredSite=site)}
    val coverage=GoalCoverage.public(goal,pages)
    fun gap(value:String)=if(PublicLookup.valid("网页",value))
      ReleaseGap.from(goal,PublicSearch.planned(step.copy(value=value),goal),coverage) else null
    assertEquals("Northwood \"v1.4.1\" stable date",gap("Northwood v2.1.0 v1.4.1 stable date")?.terms)
    assertEquals("Northwood \"1.4.1\" stable",gap("Northwood \"2.1.0\" \"1.4.1\" stable")?.terms)
    assertEquals("\"1.4.1\"",gap("2.1.0 1.4.1")?.terms)
    val directory=checkNotNull(gap("Northwood release list"))
    assertNull(directory.terms)
    assertEquals(c,directory.candidate(listOf(c,invalid)))
    assertNull(directory.candidate(listOf(c.copy(label="Northwood 1.4.1",url=c.url.replace("1.4.1","1.4.0")))))
    for(words in listOf("Another 1.4.1","Northwood 2.1.0 1.4.2","Northwood 2.1.0",
        "Northwood 1.4.1 v1.4.1","Northwood \"1.4.1 stable\"","Northwood 1.4.1 https://example.org"))
      assertNull(words,gap(words))
  }

  @Test fun anAvailableAlternateForTheGapWinsBeforeAnyNewSearch(){
    val r=Reader(existing=true)
    val selected=r.run()
    assertEquals(listOf(listOf(a.url,b.url),listOf(c.url)),r.reads)
    assertTrue(r.terms.isEmpty() && r.copies.isEmpty())
    assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
    assertEquals(setOf(a.url,c.url),selected.hits.map{it.url}.toSet())
    assertEquals(3,r.reviews.last().getJSONArray("sources").let{rows->
      (0 until rows.length()).count{rows.getJSONObject(it).has("body")}
    })
    assertEquals(2,r.reviews.size)
  }
  @Test fun oneNarrowQueryCanOnlyUseApprovedWordsAndOneNewReceipt(){
    val r=Reader()
    val selected=r.run()
    assertEquals(listOf("site:$site Northwood \"1.4.1\" release date"),r.terms)
    assertEquals(listOf(listOf(a.url,b.url),listOf(c.url)),r.reads)
    assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
    assertEquals(3,r.reviews.size)
  }
  @Test fun reviewerAndInitialReaderResolveTheSameMissingFieldBeforeSelecting(){
    val r=Reader(existing=true,modelRead=true)
    val selected=r.run()
    assertEquals(listOf(listOf(a.url,b.url),listOf(c.url)),r.reads)
    assertEquals(3,r.reviews.size)
    assertTrue(r.terms.isEmpty())
    assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
  }
  @Test fun aReadableButUnhelpfulAlternateDoesNotEndRecoveryOrRepeatTheOtherGoal(){
    for(byModel in listOf(false,true)){
      val r=Reader(manualFirst=true,modelRead=byModel)
      val selected=r.run()
      assertEquals(listOf(listOf(a.url,b.url),listOf(manual.url),listOf(c.url)),r.reads)
      assertEquals(listOf("site:$site Northwood \"1.4.1\" release date"),r.terms)
      assertEquals(setOf(a.url,c.url),selected.hits.map{it.url}.toSet())
      assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
    }
  }
  @Test fun revokedOrCancelledAlternateCannotLeadToARefinement(){
    val stopped=Reader(manualFirst=true,stopAfterManual=true)
    assertThrows(CancellationException::class.java){stopped.run()}
    assertTrue(stopped.terms.isEmpty())
    val denied=Reader(manualFirst=true,manualIssue=PublicLookup.Failure.DOCUMENT_RESTRICTED)
    denied.run()
    assertTrue(denied.terms.isEmpty())
    assertEquals(2,denied.reads.size)
  }
  @Test fun doNotSpendTheLastReadOnAnIndexOrTakeASiblingsReservation(){
    val limited=Reader(manualFirst=true)
    limited.run(remaining=3)
    assertEquals(listOf(listOf(a.url,b.url),listOf(manual.url)),limited.reads)
    assertTrue(limited.terms.isEmpty())
    val other=PublicSearch.planned(step.copy(value="Northwood 2.1.0"),goal)
    val budget=ModelResearch.Budget(listOf(q,other),goal)
    val one=budget.Objective(q)
    val two=budget.Objective(other)
    val share=one.remaining()
    repeat(share-1){assertTrue(one.claim())}
    assertFalse(one.claim("site:$site Northwood 1.4.1",keepRead=true))
    assertTrue(two.remaining()>=2)
    assertTrue(two.claim("site:$site Northwood 1.4.1",keepRead=true))
    assertTrue(two.claim())
  }
  @Test fun continuationMayOnlyNarrowItsOwnOriginalKeyEvenWithTwoLocalMissingRows(){
    val rows=listOf(a,b).map{PublicPage(q.source,it.label,requiredSite=site)}
    val coverage=GoalCoverage.public(goal,rows)
    fun gap(s:String)=ReleaseGap.from(goal,PublicSearch.planned(step.copy(value=s),goal),coverage)
    assertEquals("Northwood \"1.4.1\" date",gap("Northwood 1.4.1 date")?.terms)
    assertEquals("\"2.1.0\" date",gap("2.1.0 date")?.terms)
    assertNull(gap("Different 2.1.0 date"))
    assertNull(gap("Northwood 4.0.0 date"))
    assertNull(gap("Northwood 1.4.1 2.1.0"))
  }
  @Test fun aFailedSiblingUsesOnlyItsOwnIndexedCopy(){
    val r=Reader(issue=PublicLookup.Failure.DOCUMENT_TIMEOUT)
    val selected=r.run()
    assertEquals(listOf(b.url),r.copies)
    assertTrue(r.terms.isEmpty())
    assertEquals(listOf(listOf(a.url,b.url)),r.reads)
    assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
    assertTrue(selected.hits.single{it.url==b.url}.extracted)
  }
  @Test fun twoEquallyGoodHandlesAreOneReadAndOnlyTheSupportingBodyIsSelected(){
    for(pair in listOf(listOf(c,manual),listOf(manual,c))){
      val r=Reader(narrow=pair)
      val selected=r.run()
      assertEquals(listOf(listOf(a.url,b.url),pair.map{it.url}),r.reads)
      assertEquals(listOf(false),r.switched)
      assertEquals(setOf(a.url,c.url),selected.hits.map{it.url}.toSet())
      assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
      assertEquals(3,r.reviews.size)
      assertEquals(2,r.reviews[1].getJSONArray("suggestedReads").length())
      assertTrue(r.reviews.last().has("candidate"))
    }
  }
  @Test fun repeatedOrIrrelevantHitsUseOnlyTheSamePublicWordsOnOneUnusedIndex(){
    for(seen in listOf(listOf(a,b),listOf(invalid),emptyList(),listOf(c.copy(url="https://other.dev/log/v1.4.1")))){
      val r=Reader(narrow=seen)
      val selected=r.run()
      assertEquals(listOf(false,true),r.switched)
      assertEquals(List(2){"site:$site Northwood \"1.4.1\" release date"},r.terms)
      assertEquals(listOf(listOf(a.url,b.url),listOf(c.url)),r.reads)
      assertEquals(setOf(a.url,c.url),selected.hits.map{it.url}.toSet())
      assertTrue(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
    }
  }
  @Test fun aSecondIndexCannotSpendTheLastReadEscapeADenialOrLoop(){
    val limited=Reader(narrow=listOf(a,b))
    limited.run(remaining=3)
    assertEquals(listOf(false),limited.switched)
    val rejected=Reader(narrow=listOf(a,b),denied=true)
    rejected.run()
    assertEquals(listOf(false),rejected.switched)
    val repeated=Reader(narrow=listOf(a,b),retry=listOf(b,a))
    val outcome=repeated.run()
    assertEquals(listOf(false,true),repeated.switched)
    assertEquals(1,repeated.reads.size)
    assertFalse(GoalEvidence(goal).apply{add(outcome)}.coverage().complete)
  }
  @Test fun aMultiKeyIndexIsReadableButOnlyItsOwnBodyCanFillTheGap(){
    val table=c.copy(label="History",url="https://$site/history",
      snippet="1.4.2 · 2021-10-01 • 1.4.1 · 2021-10-02")
    val r=Reader(narrow=listOf(manual,table))
    val selected=r.run()
    assertEquals(listOf(listOf(a.url,b.url),listOf(table.url)),r.reads)
    val coverage=GoalEvidence(goal).apply{add(selected)}.coverage()
    assertTrue(coverage.complete)
    assertEquals("2021-07-09",coverage.checks.single{it.version=="1.4.1" && it.field==GoalCoverage.Field.DATE}.value)
    val misleading=Reader(narrow=listOf(table.copy(body="Northwood 1.4.2 released on 2021-10-02.")),retry=emptyList())
    assertFalse(GoalEvidence(goal).apply{add(misleading.run())}.coverage().complete)
  }
  @Test fun readingAnUndatedManualIsNotEvidenceThatOtherIndexesAreExhausted(){
    val r=Reader(narrow=listOf(manual))
    val selected=r.run()
    assertEquals(listOf(false,true),r.switched)
    assertEquals(listOf(listOf(a.url,b.url),listOf(manual.url),listOf(c.url)),r.reads)
    assertEquals(setOf(a.url,c.url),selected.hits.map{it.url}.toSet())
  }
  @Test fun equalHandlesDoNotResolveAConflictOrConferAuthorityOnAPreview(){
    val second=manual.copy(body="Northwood 1.4.1 released on 2021-09-07.")
    for(pair in listOf(listOf(c,second),listOf(second,c))){
      val r=Reader(narrow=pair)
      val selected=r.run()
      assertEquals(pair.map{it.url},r.reads.last())
      assertFalse(GoalEvidence(goal).apply{add(selected)}.coverage().complete)
      assertFalse(r.reviews.first().has("objectives"))
    }
    val original=listOf(a,b).map{PublicPage(q.source,it.label,listOf(it),selectedByModel=true,requiredSite=site)}
    val gap=checkNotNull(ReleaseGap.from(goal,q,GoalCoverage.public(goal,original)))
    val preview=listOf(a,b).map{it.copy(label="Guide",body="",snippet="Northwood 1.4.1, 2020-02-04")}
    assertTrue(gap.leads(preview).isEmpty())
    assertTrue(gap.leads(listOf(c,manual,c.copy(url=c.url+"/third"))).isEmpty())
    assertEquals(listOf(c),gap.leads(listOf(c,c)))
  }
  @Test fun suggestionsCannotAdvertiseSpentTermsOrStealTheLastRead(){
    val budget=ModelResearch.Budget(listOf(q),goal)
    val one=budget.Objective(q)
    val original=listOf(a,b).map{PublicPage(q.source,it.label,listOf(it),selectedByModel=true,requiredSite=site)}
    val coverage=GoalCoverage.public(goal,original)
    fun missing()=checkNotNull(budget.shared?.gaps(coverage){one.canOffer("site:$site $it")}).getJSONObject(0)
    val fresh=missing()
    val term="site:$site "+fresh.getString("suggestedQuery")
    assertTrue(fresh.has("target_id"))
    assertTrue(one.claim(term.uppercase(),keepRead=true))
    assertFalse(missing().has("target_id"))
    assertFalse(missing().has("suggestedQuery"))
    assertEquals(fresh.getString("target"),missing().getString("target"))
    while(one.remaining()>1)assertTrue(one.claim())
    assertFalse(one.canOffer("new words"))
  }
  @Test fun cancellationRevocationAndDeclinesNeverAuthorizeAReadOrSelectOnBehalfOfTheModel(){
    val stop=Reader(stop=true)
    assertThrows(CancellationException::class.java){stop.run()}
    assertEquals(1,stop.reads.size)
    val rejected=Reader(denied=true)
    rejected.run()
    assertEquals(1,rejected.reads.size)
    val r=Reader(issue=PublicLookup.Failure.DOCUMENT_RESTRICTED)
    r.run()
    assertTrue(r.terms.isEmpty() && r.copies.isEmpty())
    val declined=Reader(decline=true)
    assertFalse(declined.run().verified)
    assertTrue(declined.terms.isEmpty())
    assertEquals(1,declined.reviews.size)
  }
}
