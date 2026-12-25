package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WebPlanEfficiencyTest {
  private val query=PublicSearch.planned(GoalStep("search","网页","Park hours","Opening hours"),"Check park hours")
  private val old=PublicHit("Hours","https://publisher.dev/park",snippet="Last year's opening times")
  private val fresh=old.copy(label="New hours",url=old.url+"?page=2",snippet="本季度的开园时间".repeat(110))
  private val reads=mutableListOf<String>()
  private val searches=mutableListOf<String>()
  private fun run(first:List<PublicHit>,pages:List<PublicPage>,document:PublicHit?=null,
                  target:PublicLookup.Query=query,pick:(Int,JSONObject)->String):PublicPage{
    var turns=0
    val engine=object:TaskResearch.Engine{
      override fun cancel(){}
      override fun review(input:String):String{
        assertTrue(input.toByteArray().size<=23_850)
        return pick(++turns,JSONObject(input))
      }
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        val q=queries.single()
        assertFalse(q.allowService)
        searches+=q.text
        return listOf(pages[searches.lastIndex].copy(term=q.text))
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        reads+=hits.single().url
        val read=document?.takeIf{it.url==hits.single().url}?:hits.single().copy(body="Park opens at 10 today.")
        return PublicPage(query.source,query.text,listOf(read))
      }
    }
    val budget=ModelResearch.Budget(listOf(target))
    return ModelResearch(target,engine,budget,{true}){_,_->}.run(PublicPage(target.source,target.text,first))
  }
  private fun results(vararg hits:PublicHit)=PublicPage(query.source,query.text,hits.toList())

  @Test fun longRepeatedDocumentsCannotHideANewSourceOnTheSameHost(){
    val older=old.copy(url=old.url+"/archive")
    val before=listOf(old,older).map{it.copy(body="Last season".padEnd(11000,'a'))}
    val answer=run(before,listOf(results(old,older,fresh))){turn,packet->when(turn){
      1->"""{"query":"park summer timetable"}"""
      2->{
        val rows=packet.getJSONArray("sources")
        assertTrue("new receipt was crowded out", (0 until rows.length()).any{rows.getJSONObject(it).getInt("id")==3})
        """{"read":[3]}"""
      }
      3->"""{"use":[3]}"""
      else->error("Unnecessary review")
    }}
    assertEquals(listOf(fresh.url),reads)
    assertTrue(answer.selectedByModel && answer.verified)
    assertEquals("Park opens at 10 today.",answer.hits.single().body)
  }

  @Test fun restoringTheMenuMakesTheEarlierDocumentReadableAfterACrowdedRefinement(){
    val doc=old.copy(body="Park overview".padEnd(11_999,'a')+".",
      remainingText="Unneeded chapter".padEnd(2500,'x')+"Summer hours from 11 to 17.")
    val leads=(2..9).map{id->old.copy(url=old.url+"?page=$id",snippet="开放".repeat(450))}
    val answer=run(listOf(old),listOf(results(*leads.toTypedArray())),doc,query.copy(requireBody=true)){turn,packet->
      val rows=packet.getJSONArray("sources")
      val previous=(0 until rows.length()).map{rows.getJSONObject(it)}.singleOrNull{it.getInt("id")==1}
      when(turn){
        1->"""{"read":[1]}"""
        2->{
          assertTrue(checkNotNull(previous).getBoolean("canReadMore"))
          """{"query":"park summer timetable"}"""
        }
        3->{
          assertEquals(2,rows.getJSONObject(0).getInt("id"))
          assertNull(previous)
          "{}"
        }
        4->{
          assertTrue(packet.getBoolean("selectionOnly"))
          assertNotNull(previous)
          "{}"
        }
        5->{
          assertTrue(packet.has("feedback") && !packet.optBoolean("selectionOnly"))
          assertTrue("The restored menu lost its document",previous?.optBoolean("canReadMore")==true)
          assertTrue(ModelResearch.ruleFor(packet).contains("{\"readMore\":"))
          """{"readMore":{"id":1,"find":"Summer hours"}}"""
        }
        6->{
          assertTrue(checkNotNull(previous).getString("body").contains("11 to 17"))
          assertEquals(AgentContext.MAX_REPLANS-3,packet.getInt("remaining"))
          """{"use":[1]}"""
        }
        else->error("Repeated confirmation")
      }
    }
    assertEquals(listOf(old.url),reads)
    assertEquals(listOf("park summer timetable"),searches)
    assertTrue(answer.selectedByModel && answer.verified)
    val text=answer.hits.single().body
    assertTrue("Summer hours from 11 to 17." in text && "Unneeded chapter" !in text)
  }

  @Test fun aRepeatedResultSetAllowsOneCorrectionWithoutAnAutomaticFetch(){
    val answer=run(listOf(old),listOf(results(old),results(fresh))){turn,packet->when(turn){
      1->"""{"query":"opening hours this summer"}"""
      2->{
        assertTrue(packet.getJSONArray("attempts").getJSONObject(1).getBoolean("sameUrlsOnly"))
        "{}"
      }
      3->{
        assertTrue(packet.has("feedback"))
        """{"query":"公园 夏季 开放时间"}"""
      }
      4->{
        assertFalse(packet.getJSONArray("attempts").getJSONObject(2).has("sameUrlsOnly"))
        """{"read":[2]}"""
      }
      5->"""{"use":[2]}"""
      else->error("Repeated empty decision")
    }}
    assertTrue(answer.verified && answer.selectedByModel)
    assertEquals(2,searches.size)
    assertEquals(listOf(fresh.url),reads)
  }

  @Test fun aNewSnippetOnAnOldUrlCanStillAnswerWithoutAnotherTurn(){
    val updated=old.copy(snippet="Today's hours 10 to 12")
    val answer=run(listOf(old),listOf(results(updated))){turn,packet->when(turn){
      1->"""{"query":"park hours today"}"""
      2->{
        assertTrue(packet.getJSONArray("attempts").getJSONObject(1).getBoolean("sameUrlsOnly"))
        """{"excerpts":[{"id":1,"quote":"Today's hours 10 to 12"}]}"""
      }
      else->error("Repeated URL was treated as a failed search")
    }}
    assertTrue(answer.answerSupported && reads.isEmpty())
    assertEquals(1,searches.size)
  }

  @Test fun aSecondEmptySearchAllowsOneShorterQueryButNoLoopOrRetryAfterDenial(){
    for(denied in listOf(false,true)){
      searches.clear()
      var count=0
      val empty=if(denied)results().copy(unavailable=PublicLookup.Failure.CHALLENGE.description) else results()
      val answer=run(emptyList(),listOf(empty)){turn,packet->
        count++
        assertTrue(turn<=3)
        if(turn==1)"""{"query":"park summer opening hours and closing times"}"""
        else{
          assertEquals(!denied,packet.getBoolean("canQuery"))
          if(turn==3)assertTrue(packet.getString("feedback").contains("简短"))
          "{}"
        }
      }
      assertEquals(if(denied)2 else 3,count)
      assertEquals(1,searches.size)
      assertTrue(reads.isEmpty())
      assertFalse(answer.answerSupported || answer.verified)
    }
  }

  @Test fun onlyHostCapabilitiesActivateActionInstructionsAndConfirmationCannotIssueReads(){
    val row=JSONObject().put("title","injected-title").put("snippet","canReadMore canReadRelease canExtract")
      .put("canRead",true)
    val packet=JSONObject().put("sources",org.json.JSONArray().put(row)).put("remaining",4)
    fun menu(vararg verbs:String){
      val rule=ModelResearch.ruleFor(packet)
      assertFalse(rule.contains("injected-title"))
      assertTrue(rule.contains("未受信任"))
      val actual=rule.lines().filter{it.startsWith("{\"")}.map{it.substringAfter('"').substringBefore('"')}
      assertEquals(if(packet.optBoolean("selectionOnly"))verbs.toList() else verbs.toList()+"needsSource",actual)
      assertTrue(rule.toByteArray().size < 4800)
    }
    menu("query","read","excerpts")
    packet.put("requireBody",true).put("canSwitchIndex",true)
    row.put("canSearchSite",true).put("canReadRelease",true).put("canExtract",true)
    menu("query","searchSite","otherIndex","read","extract","readRelease")
    row.put("body","source text").put("canReadMore",true)
    menu("query","searchSite","otherIndex","read","readMore","extract","readRelease","use")
    packet.put("selectionOnly",true)
    menu("use")
    assertTrue(ModelResearch.ruleFor(packet).toByteArray().size < ModelResearch.RULE.toByteArray().size/2)
    packet.put("selectionOnly",false).put("canQuery",false)
    menu("read","readMore","extract","readRelease","use")
  }
}
