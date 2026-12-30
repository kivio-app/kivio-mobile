package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PostAuthorTest {
  private val app="com.twitter.android"
  private val goal="在 X 上查看 Lunar Studio 最近的公开帖子"
  private val action=Control(3,"Search posts","ImageButton","profile_search",false,"8 4 35 34","tap")
  private val query="from:ls_lab"
  private fun profile(name:String="Lunar Studio",user:String="@ls_lab"):ObservedPage{
    val labels=listOf(name,user,"Public information")
    val frame=PageFacts.Frame()
    labels.forEach{frame.see(listOf(it),false,false)}
    frame.see(listOf(action.label),false,true)
    return ObservedPage(app,12,listOf(action),labels+action.label,observation=frame.snapshot(),
      positions=listOf(ScreenLine(name,8,60,130,82),ScreenLine(user,8,85,91,102)))
  }
  private fun offer(page:ObservedPage,request:String=goal)=PostSearchLink().apply{prepare(page,request){true}}

  @Test fun plannerReceivesOnlyTheCurrentProfileGrantAndTheExactSearchContract(){
    val target=TargetApp(app,"X")
    fun decide(page:ObservedPage,request:String,author:String?,term:String):Decision{
      val trail=PageProgress()
      trail.appSearch.prepare(page,request){true}
      val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(target,request)))}
      val planner=AgentPlanner(exchange={packet->
        val messages=packet.getJSONArray("messages")
        val policy=messages.getJSONObject(0).getString("content")
        assertTrue("searchProgress.publicAuthor" in policy && "不加 @、空格或其他词" in policy)
        assertTrue("from: 只能用用户明确指定的完整账号" in policy && "不猜测或补全截断账号" in policy)
        assertFalse("until:、from:" in policy)
        val state=JSONObject(messages.getJSONObject(1).getString("content"))
        val progress=state.getJSONObject("searchProgress")
        assertTrue(progress.getBoolean("appSearch"))
        assertEquals(author,progress.opt("publicAuthor"))
        val answer=JSONObject().put("type","search").put("value",term)
        val message=JSONObject().put("content",answer.toString())
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      })
      return planner.decide(JSONObject().put("model","fixture"),request,listOf(target),target,
        SearchEdit<Any>().offer(page,request),emptyList(),false,null,requirements=proof.requirements(listOf(target)),
        trail=trail,observed=page)
    }
    assertEquals(query,decide(profile(),goal,"ls_lab",query).value)
    val results=ObservedPage(app,19,emptyList(),listOf("Lunar Studio","@ls…"),
      headings=setOf("Search results for Lunar"),searchFeedback=SearchFeedback.UNKNOWN)
    assertEquals("Lunar Studio",decide(results,goal,null,"Lunar Studio").value)
    val denied=runCatching{decide(results,goal,null,query)}.exceptionOrNull()
    assertTrue(denied is PageProgress.Rejected && denied.issue==PageProgress.Issue.QUERY)
    assertEquals(query,decide(results,"Find recent public posts from @ls_lab on X",null,query).value)
  }

  @Test fun onlyTheSameVisibleOwnerCanBeChosenOnASecondNativeObservation(){
    for(request in listOf(goal,"Find recent public posts by Lunar Studio on X")){
      val page=profile()
      val link=offer(page,request)
      assertFalse(PublicQuery.allowed(app,request,query))
      assertEquals("ls_lab",link.publicAuthor(page,request))
      assertTrue(link.permits(page,request,"Lunar Studio"))
      assertTrue(PostSearchLink.valid(page,request,query))
      assertNull(link.take(page,request,query))
      assertTrue(link.current(page,profile(),request,Decision("search",value=query)))
      assertNotNull(link.take(profile(),request,query))
      assertNull(link.take(profile(),request,query))
    }
  }

  @Test fun identityCannotComeFromAMentionACollectionOrAnUntrustedField(){
    val p=profile()
    val bio=listOf("About","Lunar Studio","@ls_lab")
    for(page in listOf(p.copy(observation=null),p.copy(nodes=emptyList()),
        p.copy(nodes=listOf(action.copy(inCollection=true))),p.copy(positions=emptyList()),
        p.copy(rows=listOf(p.text)),p.copy(observation=p.observation!!.copy(values=bio),text=bio+action.label),
        p.copy(positions=p.positions+p.positions.last()),p.copy(blocked=true),p.copy(hasDraft=true),
        p.copy(positions=p.positions+ScreenLine("@original",5,20,110,40)),
        p.copy(nodes=p.nodes+action.copy(id=9)),
        p.copy(headings=setOf("Inbox")),p.copy(text=p.text+"Private messages"),
        p.copy(positions=p.positions.map{it.copy(paired=true)}),
        profile("Someone else"),profile(user="@other @ls_lab"),profile(user="@123456789"),
        profile(user="a@ls_lab.org"),profile(user="@password"))){
      assertNull(offer(page).publicAuthor(page,goal))
      assertFalse(offer(page).permits(page,goal,query))
    }
  }

  @Test fun noOtherAccountPayloadOrStaleGrantCanBeDispatched(){
    val p=profile()
    val link=offer(p)
    for(value in listOf("from:Other","from:Other Lunar Studio","from:ls_lab OR from:Other",
        "from:ls_lab https://example.org","from:ls_lab password","@ls_lab","from:ls_lab\n")){
      assertFalse(value,link.permits(p,goal,value))
    }
    for(other in listOf(profile(user="@another"),profile("Someone else"),p.copy(app="other"),
        p.copy(window=55),p.copy(observation=null),p.copy(headings=setOf("Messages")))){
      assertFalse(link.current(p,other,goal,Decision("search",value=query)))
      assertNull(link.take(other,goal,query))
    }
    assertNull(link.take(profile(),goal+" now",query))
    for(other in listOf("$goal @different","$goal from:other")){
      assertNull(offer(p,other).publicAuthor(p,other))
      assertFalse(offer(p,other).permits(p,other,query))
    }
    assertNull(link.receipts().take(profile(),goal,query))
    assertNull(link.take(profile(),goal,"from:Other"))
  }

  @Test fun exactIssuedTermSurvivesNavigationAsAReceiptOnly(){
    val link=offer(profile())
    assertNotNull(link.take(profile(),goal,query))
    link.started()
    val page=ObservedPage(app,19,emptyList(),listOf("Results"),
      headings=setOf("Search results for $query"),searchFeedback=SearchFeedback.EMPTY)
    assertNull(link.observe(page.copy(headings=setOf("Search results for from:other")),goal))
    val attempts=PostAttempts()
    assertNull(attempts.observeLink(link,page,goal))
    assertTrue(attempts.distinctQueries(app,goal).isEmpty())
    assertEquals(query,attempts.observeLink(link,page,goal))
    assertEquals(listOf(query),attempts.receipts().distinctQueries(app,goal))
    assertTrue(attempts.distinctQueries(app,goal+" 修改").isEmpty())
    assertNull(link.publicAuthor(page,goal))
    assertFalse(PostSearchLink.valid(page,goal,query))
    assertTrue(link.attempted(query))
  }
}
