package app.kivio.agent

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SharedResearchTest {
  private fun query(name:String)=PublicSearch.planned(
    GoalStep("search","网页",name,"Read $name",requireBody=true),"分别查两份公开报告")
  private val left=query("first study")
  private val right=query("second study")
  private val shared="https://publisher.dev/report"
  private fun preview(q:PublicLookup.Query,link:String=shared)=PublicHit(
    "Exa · "+q.text,link,"Preview "+q.text)
  private fun page(q:PublicLookup.Query,vararg hits:PublicHit)=PublicPage(q.source,q.text,hits.toList())
  private abstract class Reader:TaskResearch.Engine{
    override fun cancel(){}
    override fun search(queries:List<PublicLookup.Query>)=queries.map{PublicPage(it.source,it.text)}
  }

  @Test fun singleMixedLegacyAndDuplicateLookupsKeepTheirExistingPath(){
    assertTrue(TaskResearch.canReviewEarly(listOf(left,right)))
    assertFalse(TaskResearch.canReviewEarly(listOf(left)))
    assertFalse(TaskResearch.canReviewEarly(listOf(left,left)))
    assertFalse(TaskResearch.canReviewEarly(listOf(left,PublicLookup.Query("网页","regular"))))
    assertFalse(TaskResearch.canReviewEarly(listOf(left,PublicLookup.Query("GitHub","sample"))))
  }

  @Test fun timeoutDuringDiscoveryKeepsAnAlreadyReviewedSiblingAndIgnoresLateCallbacks(){
    val released=CountDownLatch(1)
    val exited=CountDownLatch(1)
    val calls=CopyOnWriteArrayList<String>()
    val done=page(right,preview(right).copy(body="A real report."))
    val reader=object:Reader(),TaskResearch.EarlySearch{
      override fun discover(queries:List<PublicLookup.Query>,early:(Int,PublicPage)->Unit):List<PublicPage>{
        early(0,done) // Wrong objective.
        early(1,done)
        early(1,done)
        released.await(5,TimeUnit.SECONDS)
        early(0,page(left,preview(left).copy(body="A late result.")))
        exited.countDown()
        return listOf(page(left),done)
      }
      override fun review(input:String):String{
        calls+=JSONObject(input).getString("originalQuery")
        return """{"use":[1]}"""
      }
      override fun cancel(){released.countDown()}
    }
    val log=RunTrace()
    val result=TaskResearch.reviewAll(listOf(left,right),null,reader,1200,log)
    assertTrue(exited.await(2,TimeUnit.SECONDS))
    assertEquals(listOf(right.text),calls.toList())
    assertEquals("网页核对超时",result.first().unavailable)
    assertTrue(result.first().hits.isEmpty())
    assertTrue(result.last().verified && result.last().selectedByModel)
    assertFalse(log.snapshot().getJSONObject(0).has("queries"))
  }

  @Test fun revokedDiscoveryCancelsTheInFlightReviewBeforeItsProposedSearch(){
    val entered=CountDownLatch(1)
    val released=CountDownLatch(1)
    val exited=CountDownLatch(1)
    val calls=CopyOnWriteArrayList<String>()
    val reader=object:Reader(),TaskResearch.EarlySearch{
      override fun discover(queries:List<PublicLookup.Query>,early:(Int,PublicPage)->Unit):List<PublicPage>{
        early(1,page(right,preview(right)))
        entered.await(3,TimeUnit.SECONDS)
        throw java.util.concurrent.CancellationException()
      }
      override fun review(input:String):String{
        entered.countDown()
        released.await(3,TimeUnit.SECONDS)
        exited.countDown()
        return """{"query":"unwanted extra search"}"""
      }
      override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
        calls.addAll(queries.map{it.text})
        return emptyList()
      }
      override fun cancel(){released.countDown()}
    }
    try{
      TaskResearch.reviewAll(listOf(left,right),null,reader,6000,null)
      fail("Revoked batch was delivered")
    }catch(_:java.util.concurrent.CancellationException){}
    assertTrue(exited.await(2,TimeUnit.SECONDS))
    assertTrue(calls.isEmpty())
  }

  @Test fun separateLookupsAndSeparateReadsAreNotNegations(){
    val step=GoalStep("search","网页","publisher report")
    for(prompt in listOf("分别查两家公司的公开资料","分別查两个项目","请分别看两个项目")){
      assertTrue(prompt,PublicSearch.planned(step,prompt).canSwitchIndex)
    }
    for(prompt in listOf("分别阅读两篇文章","分別读两份原文","分别查看更新日志")){
      val q=PublicSearch.planned(step,prompt)
      assertTrue(prompt,q.canSwitchIndex && q.requireBody)
    }
    for(prompt in listOf("别读原文","不要阅读文章","分别查两个公开项目，只看摘要")){
      assertFalse(prompt,PublicSearch.planned(step,prompt).requireBody)
    }
    for(prompt in listOf("别查公开资料","分别查两个项目，别联网","分别查我的聊天记录","分别查 site:publisher.dev 内容")){
      assertFalse(prompt,PublicSearch.planned(step,prompt).canSwitchIndex)
    }
  }

  @Test fun overlappingConcurrentSelectionsReadEachUrlOnceAndRetainEachGoalsOwnReceipts(){
    val calls=CopyOnWriteArrayList<String>()
    val entered=CountDownLatch(2)
    val reader=object:Reader(){
      override fun review(input:String):String{
        val packet=JSONObject(input)
        val rows=packet.getJSONArray("sources")
        return if(packet.getJSONArray("attempts").length()==1)"""{"read":[1,2]}"""
          else if(rows.length()==2 && rows.getJSONObject(0).has("body") && rows.getJSONObject(1).has("body"))
            """{"use":[1,2]}""" else "{}"
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        calls.addAll(hits.map{it.url})
        entered.countDown()
        if(!entered.await(2,TimeUnit.SECONDS))return page(query)
        return PublicPage(query.source,query.text,hits.map{it.copy(body="Original "+it.url)})
      }
    }
    val queries=listOf(left,right)
    val sources=queries.mapIndexed{i,q->page(q,preview(q),preview(q,"https://publisher.dev/report/$i"))}
    val answers=TaskResearch.reviewAll(queries,sources,reader,6000,null)
    assertEquals(3,calls.size)
    assertEquals(1,calls.count{it==shared})
    for((i,answer) in answers.withIndex()){
      assertTrue(answer.verified && answer.selectedByModel)
      assertEquals(queries[i].text,answer.term)
      assertEquals(sources[i].hits.map{it.copy(body="Original "+it.url)},answer.hits)
    }
  }

  @Test fun aSharedFailureUsesEachObjectivesOwnSourceNumberAndTitle(){
    val calls=CopyOnWriteArrayList<String>()
    val observed=java.util.concurrent.ConcurrentHashMap<String,JSONObject>()
    val entered=CountDownLatch(2)
    val reader=object:Reader(){
      override fun review(input:String):String{
        val packet=JSONObject(input)
        val term=packet.getString("originalQuery")
        if(packet.getJSONArray("attempts").length()==1)return """{"read":[1,2]}"""
        observed[term]=packet
        return if(term==left.text)"""{"use":[2]}""" else """{"use":[1]}"""
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        calls.addAll(hits.map{it.url})
        entered.countDown()
        check(entered.await(2,TimeUnit.SECONDS))
        val errors=if(hits.any{it.url==shared})mapOf(shared to PublicLookup.Failure.DOCUMENT_DNS_FAILED) else emptyMap()
        return PublicPage(query.source,query.text,hits.map{
          if(it.url==shared)it else it.copy(body="Original "+query.text)
        },readIssues=errors)
      }
    }
    val pages=listOf(page(left,preview(left),preview(left,"https://publisher.dev/first")),
      page(right,preview(right,"https://publisher.dev/second"),preview(right)))
    val answers=TaskResearch.reviewAll(listOf(left,right),pages,reader,6000,null)
    assertEquals(3,calls.size)
    assertEquals(1,calls.count{it==shared})
    for((i,target) in listOf(left,right).withIndex()){
      val packet=observed.getValue(target.text)
      val failed=packet.getJSONArray("sources").getJSONObject(i)
      assertEquals(i+1,failed.getInt("id"))
      // The adapter retains the provider label. A shared failure must
      // still expose only this objective's own article title to the model.
      assertEquals("Exa · "+target.text,pages[i].hits[i].label)
      assertEquals(target.text,failed.getString("title"))
      assertEquals("DOCUMENT_DNS_FAILED",failed.getString("lastReadIssue"))
      assertEquals("Original "+target.text,answers[i].hits.single().body)
      assertTrue(answers[i].verified && answers[i].readIssues.isEmpty())
    }
  }

  @Test fun aCachedDocumentIsOfferedOnlyAfterSelectionAndOnlyWithinScope(){
    val route=SearchRoute.global()
    val budget=ModelResearch.Budget(listOf(left,right))
    val other=preview(right,"https://publisher.dev/second")
    route.remember(listOf(preview(left),other))
    val seen=mutableListOf<JSONObject>()
    val calls=mutableListOf<String>()
    val reader=object:Reader(){
      override fun review(input:String):String{
        val packet=JSONObject(input)
        seen+=packet
        val id=if(packet.getString("query")==left.text)1 else 2
        return if(packet.getJSONArray("attempts").length()==1)"""{"read":[$id]}""" else """{"use":[$id]}"""
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        val pick=hits.single()
        route.reading(pick.url)
        calls+=pick.url
        return page(query,pick.copy(body="Original "+pick.url))
      }
    }
    fun run(q:PublicLookup.Query,first:PublicPage)=ModelResearch(q,reader,budget,{true},route){_,_->}.run(first)
    assertTrue(run(left,page(left,preview(left))).verified)
    val second=run(right,page(right,preview(right),other))
    val offered=seen[2].getJSONArray("sources").getJSONObject(0)
    assertTrue(offered.getBoolean("canRead"))
    assertFalse(offered.has("body"))
    assertEquals(other.url,second.hits.single().url)
    val restricted=right.copy(text="site:elsewhere.dev report",objective="Another publisher")
    val blocked=run(restricted,page(restricted,other,preview(restricted)))
    assertFalse(blocked.verified)
    assertEquals(listOf(shared,other.url),calls)
  }

  @Test fun independentSelectionsCanReuseOneDirectFailureAndOneSuccessfulExtraction(){
    val route=SearchRoute.indexes(SearchRoute.Engine.EXA,SearchRoute.Engine.BING)
    val budget=ModelResearch.Budget(listOf(left,right))
    route.remember(listOf(preview(left)))
    route.fromExa(listOf(preview(left)))
    var reads=0
    var extracts=0
    val reader=object:Reader(){
      override fun review(input:String):String{
        val row=JSONObject(input).getJSONArray("sources").getJSONObject(0)
        return when{
          row.has("body")->"""{"use":[1]}"""
          row.getBoolean("canRead")->"""{"tool":"read_source","source_id":1,"mode":"original"}"""
          row.optBoolean("canExtract")->"""{"tool":"read_source","source_id":1,"mode":"extract"}"""
          else->"{}"
        }
      }
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
        reads++
        route.reading(hits.single().url)
        return page(query).copy(unavailable=PublicLookup.Failure.DOCUMENT_TIMEOUT.description)
      }
      override fun extract(query:PublicLookup.Query,url:String):PublicPage{
        extracts++
        check(route.claimExtract(url))
        return page(query,preview(query).copy(body="Extracted document",extracted=true))
      }
    }
    for(q in listOf(left,right)){
      val answer=ModelResearch(q,reader,budget,{true},route){_,_->}.run(page(q,preview(q)))
      assertTrue(answer.verified && answer.hits.single().extracted)
      assertEquals(preview(q).label,answer.hits.single().label)
      assertEquals("Extracted document",answer.hits.single().body)
    }
    val unrelated=query("third study")
    val noExa=preview(unrelated).copy(label="Other index")
    assertFalse(ModelResearch(unrelated,reader,budget,{true},route){_,_->}.run(page(unrelated,noExa)).verified)
    assertEquals(1,reads)
    assertEquals(1,extracts)
    assertEquals(AgentContext.MAX_REPLANS-2,budget.remaining())
  }

  @Test fun fastRetriesCannotSpendTheOnlyReadOfAnotherObjective(){
    val budget=ModelResearch.Budget(listOf(left,right))
    var tries=0
    val fast=object:Reader(){
      override fun review(input:String)=if(JSONObject(input).getInt("remaining")==0)"{}"
        else """{"query":"alternate ${++tries}"}"""
    }
    ModelResearch(left,fast,budget,{true}){_,_->}.run(page(left))
    assertTrue(tries>0 && budget.remaining()>0)
    val slow=object:Reader(){
      override fun review(input:String)=if(JSONObject(input).getJSONArray("attempts").length()==1)
        """{"read":[1]}""" else """{"use":[1]}"""
      override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=
        page(query,hits.single().copy(body="Second original"))
    }
    val answer=ModelResearch(right,slow,budget,{true}){_,_->}.run(page(right,preview(right)))
    assertTrue(answer.verified)
    assertEquals(AgentContext.MAX_REPLANS-tries-1,budget.remaining())
  }
}
