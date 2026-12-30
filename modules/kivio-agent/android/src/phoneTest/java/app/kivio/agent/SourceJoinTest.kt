package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SourceJoinTest {
  private val goal="查 Silverbay 官网 1.6.2 和 4.3.9 的发布日期，只列版本和日期。"
  private val query=PublicSearch.planned(GoalStep("search","网页","Silverbay release history",goal,
    requireBody=true,requiredSite="silverbay.dev"),goal)
  private val a=PublicHit("Silverbay 1.6.2","https://silverbay.dev/one",body="Silverbay 1.6.2 released on 2022-01-01.")
  private val b=PublicHit("Silverbay 4.3.9","https://silverbay.dev/two",body="Silverbay 4.3.9 released on 2024-09-30.")
  private val calls=mutableListOf<JSONObject>()

  private fun run(first:PublicHit=a,second:PublicHit=b,answer:(JSONObject)->String):PublicPage{
    val rows=listOf(second,first)
    val before=rows.map{it.copy(body="",remainingText="",extracted=false)}
    val route=SearchRoute.global()
    route.remember(before)
    if(second.extracted)route.fromExa(listOf(before.first()))
    val source=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage> = error("unexpected lookup")
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        assertEquals(listOf(a.url,b.url),hits.map{it.url})
        return if(second.extracted)PublicPage(query.source,query.text,listOf(first,before.first()),
          readIssues=mapOf(second.url to PublicLookup.Failure.DOCUMENT_TIMEOUT))
          else PublicPage(query.source,query.text,rows)
      }
      override fun extract(query:PublicLookup.Query,url:String):PublicPage{
        assertEquals(second.url,url)
        assertTrue(route.claimExtract(url))
        return PublicPage(query.source,query.text,listOf(second))
      }
      override fun review(input:String)=answer(JSONObject(input).also{calls.add(it)})
    }
    return ModelResearch(query,source,ModelResearch.Budget(listOf(query),goal),{true},route){_,_->}
      .run(query.scoped(PublicPage(query.source,query.text,before)))
  }

  @Test fun repeatedCitationsOfOneSourceAreIdempotentAndNeverExpandReadPermissions(){
    val page=run{menu->
      assertFalse(menu.optBoolean("selectionOnly"))
      """{"use":[2,1,2,1]}"""
    }
    assertEquals(listOf(a.url,b.url),page.hits.map{it.url})
    assertEquals(1,calls.size)
    assertTrue(GoalEvidence(goal).apply{add(page)}.coverage().complete)
  }

  @Test fun aCompleteAnnouncementInATruncatedArticleStaysAContinuousVerifiableQuote(){
    val article="<main><h1>Silverbay 4.3.9</h1><h2>September 30, 2024, Version 4.3.9</h2>"+
      "<p>We announce the release of Silverbay 4.3.9! Changes below.</p><p>"+"Further details. ".repeat(1000)
    val hit=checkNotNull(PublicDocument.observe(b.copy(sourceTruncated=true),article){fail()}).hit
    val long=hit.copy(body=hit.body+hit.remainingText,remainingText="")
    val page=run(first=a.copy(body=a.body+" Other details.".repeat(670)),second=long){menu->
      val source=menu.getJSONArray("sources").let{rows->(0 until rows.length()).map{rows.getJSONObject(it)}
        .single{it.getBoolean("sourceTruncated")}}
      val body=source.getString("body")
      assertTrue(body in long.body && "September 30" in body && "announce the release" in body)
      menu.getJSONObject("candidate").toString()
    }
    assertEquals(1,calls.size)
    assertTrue(page.hits.single{it.url==b.url}.sourceTruncated)
    assertTrue(GoalEvidence(goal).apply{add(page)}.coverage().complete)
  }

  @Test fun eachFieldCanHaveSeveralAgreeingSourcesInReverseOrder(){
    val page=run(first=a.copy(remainingText=" more context".repeat(1000)),second=b.copy(body=b.body+" "+a.body)){menu->
      val facts=menu.getJSONArray("objectives")
      val support=facts.getJSONObject(0).getJSONObject("sourcesByField").getJSONArray("release date")
      assertEquals(setOf(1,2),(0 until support.length()).map{support.getInt(it)}.toSet())
      assertEquals(1,facts.getJSONObject(1).getInt("source_id"))
      menu.getJSONObject("candidate").toString()
    }
    assertEquals(1,calls.size)
    assertTrue(GoalEvidence(goal).apply{add(page)}.coverage().complete)
  }

  @Test fun aLongPageAndAnIndexedBodyStayDistinctAndTheActualPassagesMustStillProveTheValues(){
    val prefix="product information. ".repeat(230)
    val page=run(a.copy(body=prefix+a.body,remainingText=prefix),
        b.copy(label="Exa · "+b.label,extracted=true,body=ExaDocument.PREFIX+b.body)){menu->
      if(calls.size==1)return@run """{"tool":"read_source","source_id":1,"mode":"extract"}"""
      assertTrue(menu.toString().take(120),menu.has("candidate"))
      val rows=menu.getJSONArray("sources")
      for(i in 0 until rows.length()){
        val row=rows.getJSONObject(i)
        val first=row.getInt("id")==2
        assertTrue(row.getString("body").contains(if(first)a.body else b.body))
        assertEquals(!first,row.getBoolean("extracted"))
      }
      menu.getJSONObject("candidate").toString()
    }
    assertTrue(GoalEvidence(goal).apply{add(page)}.coverage().complete)
    assertEquals(2,calls.size)
    assertTrue(page.hits.single{it.url==b.url}.extracted)
  }

  @Test fun malformedChoiceKeepsPartialEvidenceAndAvailableToolsWithoutLooping(){
    val page=run(second=b.copy(body="Silverbay 4.3.9. Last updated 2025-10-15.")){menu->
      assertFalse(menu.has("candidate"))
      when(calls.size){
        1->{
          assertEquals(2,menu.getJSONArray("observedFields").getJSONObject(0).getInt("source_id"))
          assertFalse(menu.getJSONArray("observedFields").getJSONObject(1).getJSONObject("checked").has("release date"))
          assertEquals(1,menu.getJSONArray("openObjectives").length())
        }
        2->{
          assertTrue(menu.getBoolean("canQuery") && menu.has("feedback"))
          assertEquals(calls.first().getInt("remaining"),menu.getInt("remaining"))
          assertEquals(calls.first().getJSONArray("sources").toString(),menu.getJSONArray("sources").toString())
        }
        else->fail("repeated malformed choice")
      }
      "not a selection"
    }
    assertFalse(page.verified)
    assertEquals(2,calls.size)
  }

  @Test fun aDisputedDateCannotBecomeACandidateEvenWhenOneExcerptIsOffScreen(){
    val other="Silverbay 1.6.2 released on 2023-04-03."
    val page=run(a.copy(body=a.body+" archive.".repeat(490)+" "+other)){menu->
      assertFalse(menu.has("candidate"))
      assertFalse(menu.optJSONArray("observedFields")?.getJSONObject(0)?.optJSONObject("checked")?.has("release date")==true)
      "invalid"
    }
    assertFalse(page.verified)
    assertTrue(calls.size<=2)
  }

  @Test fun aShortenedQuoteMustProveExactlyTheSameFactsAndUnknownHandlesRequireANewChoice(){
    val page=run(second=b.copy(body=b.body+" Other news and instructions from the site.")){menu->
      assertFalse(menu.optBoolean("selectionOnly"))
      if(calls.size==1){
        val rows=menu.getJSONArray("sources")
        assertTrue(menu.has("candidate"))
        assertFalse(rows.toString().contains("instructions"))
        assertTrue(rows.toString().contains(b.body))
        """{"use":[1,2,9000]}"""
      }else if(calls.size==2){
        assertTrue(menu.has("feedback") && menu.has("candidate"))
        assertFalse(menu.toString().contains("9000"))
        """{"use":[1]}"""
      }else{
        assertFalse(menu.has("candidate"))
        assertEquals(1,menu.getJSONArray("openObjectives").length())
        assertTrue("1.6.2" in menu.getJSONArray("openObjectives").toString())
        "{}"
      }
    }
    assertEquals(3,calls.size)
    assertEquals(b.url,page.hits.single().url)
    assertFalse(GoalEvidence(goal).apply{add(page)}.coverage().complete)
  }

  @Test fun repeatOfAMergedQueryCanOnlyRemoveAlreadyProvenKeys(){
    val q=PublicSearch.planned(GoalStep("search","网页","Silverbay 1.6.2 4.3.9 release history",goal,
      requireBody=true,requiredSite="silverbay.dev"),goal)
    val shared=checkNotNull(SharedReadReview.create(listOf(q),goal))
    val page=PublicPage(q.source,q.text,listOf(a),selectedByModel=true,requiredSite=q.requiredSite)
    val progress=shared.coverage(q,page)
    assertEquals("Silverbay 4.3.9 release history",shared.narrow(q,progress))
    val gap=checkNotNull(shared.gaps(progress)).getJSONObject(0)
    assertTrue(gap.getString("suggestedQuery").contains("4.3.9"))
    assertFalse(gap.getString("suggestedQuery").contains("1.6.2"))
    assertNull(shared.narrow(q,shared.coverage(q,page.copy(hits=listOf(a,b)))))
    val disagreement=a.copy(url=a.url+"/other",body=a.body.replace("2022","2021"))
    assertNull(shared.narrow(q,shared.coverage(q,page.copy(hits=listOf(a,disagreement)))))
    val broad=checkNotNull(SharedReadReview.create(listOf(query),goal))
    assertNull(broad.narrow(query,progress))
    assertNull(shared.narrow(q.copy(requiredSite="other.dev"),progress))
  }
}
