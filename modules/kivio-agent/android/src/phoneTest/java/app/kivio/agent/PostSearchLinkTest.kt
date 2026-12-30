package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Real planner, route selection and result receipts. The Android resolver
 * and remote model are the test doubles. */
class PostSearchLinkTest {
  private val goal="帮我去查一下Aside最新的版本，也可以用X一起查一查"
  private val app=TargetApp("com.twitter.android","X")
  private val blank=ObservedPage(app.packageId,14,emptyList(),listOf("Explore"))
  private val query="Aside (release OR 更新)"
  private val ask="""{"type":"ask","reason":"user","value":"当前搜索框没有可用的输入控件，请接管并搜索 Aside。"}"""
  private fun result(value:String,window:Int=31)=blank.copy(window=window,
    headings=setOf("Search results for $value"),searchFeedback=SearchFeedback.EMPTY)
  private fun decide(trail:PageProgress,answer:String,page:ObservedPage=blank,
                     foreground:Boolean=false,inspect:(JSONObject)->Unit={}):Decision {
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)))}
    val planner=AgentPlanner(exchange={request->
      val messages=request.getJSONArray("messages")
      inspect(JSONObject(messages.getJSONObject(1).getString("content")))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",answer))))
    })
    return planner.decide(JSONObject().put("model","fixture"),goal,listOf(app),app,page,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),foreground=foreground,trail=trail)
  }
  private fun search(term:String)=JSONObject().put("type","search").put("value",term).toString()

  @Test fun aBlockedPublicReadCanUseTheRemainingRouteRegardlessOfTheDescription(){
    val down=Control(9,"Posts","RecyclerView","list",false,"0 60 240 520","down")
    val page=blank.copy(nodes=listOf(down))
    for(main in listOf(true,false))for(note in listOf(
        "当前搜索框没有可用的输入控件","已查看一条，当前缺少可用控件，无法继续核实第二条。",
        "One item found. I cannot reach the rest of the list.")){
      val trail=PageProgress()
      val blocked=JSONObject().put("type","ask").put("reason","user").put("value",note).toString()
      val first=decide(trail,blocked,page,main)
      assertEquals(note,PageProgress.Recovery.ALTERNATIVE,trail.resolveAsk(first,false))
      assertFalse(trail.reconsider(decide(trail,blocked,page,main)))
      val scroll=decide(trail,"""{"type":"scroll","id":9}""",page,main){state->
        assertTrue("scroll" in state.getJSONArray("pastPages").toString())
        assertFalse(note in state.getJSONArray("pastPages").toString())
      }
      assertEquals("scroll",scroll.type)
      assertFalse(trail.appSearch.checking)
    }
  }

  @Test fun aChoiceOrPrivateBoundaryDoesNotBecomeANavigationRetry(){
    val page=blank.copy(nodes=listOf(Control(9,"Posts","RecyclerView","list",false,"0 60 240 520","down")))
    for((reason,note) in listOf("user" to "这两个来源中你要看哪个？","auth" to "Sign in",
        "restricted" to "No access","confirm" to "Continue?","user" to "需要登录并选择账号")){
      val trail=PageProgress()
      val raw=JSONObject().put("type","ask").put("reason",reason).put("value",note).toString()
      assertEquals(PageProgress.Recovery.ASK,trail.resolveAsk(decide(trail,raw,page),false))
    }
  }

  @Test fun aChangedConstraintIsNotARepeatOfTheEarlierSearch(){
    val trail=PageProgress()
    val link=trail.appSearch
    val term="Aside filter:replies"
    link.prepare(blank,goal){true}
    assertNotNull(link.take(blank,goal,term))
    link.started()
    val page=result(term)
    repeat(2){trail.searches.observeLink(link,page,goal)}
    link.prepare(page,goal){true}
    assertFalse(trail.canSearch(page,goal,"ＡＳＩＤＥ   filter:replies"))
    val opposite="Aside -filter:replies"
    assertTrue(trail.canSearch(page,goal,opposite))
    assertEquals(opposite,decide(trail,search(opposite),page).value)
    assertEquals(PublicQuery.attemptKey("North-Ridge"),PublicQuery.attemptKey("North Ridge"))
  }

  @Test fun rejectedSearchRetainsTheReasonAndOtherVisibleRoutesWithoutLeakingTheInput(){
    val trail=PageProgress()
    val down=Control(3,"Posts","RecyclerView","timeline",false,"0 90 240 500","down")
    val page=blank.copy(nodes=listOf(down))
    trail.appSearch.prepare(page,goal){true}
    val secret="Aside secret@example.org"
    fun refused(on:ObservedPage)=runCatching{decide(trail,search(secret),on)}.exceptionOrNull()
    assertTrue(trail.repair(refused(page)))
    val renumbered=page.copy(nodes=listOf(down.copy(id=8)))
    assertTrue(trail.repair(refused(renumbered)))
    val step=decide(trail,"""{"type":"scroll","id":8}""",renumbered){state->
      val history=state.getJSONArray("pastPages")
      assertFalse("example.org" in history.toString())
      val record=history.getJSONObject(history.length()-1)
      assertEquals("appSearch",record.getString("route"))
      assertEquals("OUT_OF_SCOPE",record.getString("reason"))
      assertTrue("scroll" in record.getString("step"))
      assertFalse("appSearch" in record.getString("step"))
      assertTrue(state.getJSONObject("searchProgress").getBoolean("appSearch"))
    }
    assertEquals("scroll",step.type)
    assertFalse(trail.tried(secret))
    trail.progressed(step)
    assertEquals("Aside",decide(trail,search("Aside"),page).value)
  }

  @Test fun aNewCauseOnTheSameScreenCanRecoverButAnIdenticalFailureStillStops(){
    val trail=PageProgress()
    val link=trail.appSearch
    val term="Aside release"
    link.prepare(blank,goal){true}
    assertNotNull(link.take(blank,goal,term))
    link.started()
    val page=result(term)
    repeat(2){trail.searches.observeLink(link,page,goal)}
    link.prepare(page,goal){true}
    fun retry(term:String)=trail.repair(runCatching{decide(trail,search(term),page)}.exceptionOrNull())
    repeat(2){assertTrue(retry(term))}
    assertFalse(retry(term))
    assertTrue(retry("secret@example.org"))
    assertEquals("Aside history",decide(trail,search("Aside history"),page){state->
      val history=state.getJSONArray("pastPages")
      assertEquals("CURRENT",history.getJSONObject(1).getString("reason"))
      assertTrue("different approach" in history.getJSONObject(1).getString("step"))
      assertEquals("OUT_OF_SCOPE",history.getJSONObject(2).getString("reason"))
      assertEquals(AgentContext.MAX_REPLANS-3,state.getInt("replansLeft"))
    }.value)
    assertEquals(PublicQuery.Refusal.UNAVAILABLE,trail.searchRefusal(page.copy(window=99),goal,"Aside"))
  }

  @Test fun onlyTheModelMayChooseWhetherToReuseAnAuthorizedPlanOrChangeTerms(){
    val trail=PageProgress()
    val link=trail.appSearch
    trail.postQuery="Aside release"
    val gap="""{"type":"ask","reason":"not_found","value":"Search another product"}"""
    link.prepare(blank,goal){true}
    for(reason in listOf("auth","restricted","user","unknown",""))
      assertEquals("ask",decide(trail,gap.replace("not_found",reason)).type)
    val missing=decide(trail,gap)
    assertEquals("ask",missing.type)
    assertTrue(trail.reconsider(missing))
    val first=decide(trail,search("Aside release")){state->
      assertEquals("Aside release",state.getJSONObject("searchProgress").getString("queryOption"))
      assertFalse("Search another product" in state.toString())
    }
    assertEquals(Decision("search",value="Aside release"),first)
    assertNotNull(link.take(blank,goal,first.value))
    link.started()
    val result=result(first.value)
    repeat(2){trail.searches.observeLink(link,result,goal)}
    trail.progressed(first)
    link.prepare(result,goal){true}
    val stop=decide(trail,gap,result)
    assertEquals("ask",stop.type)
    assertTrue(trail.reconsider(stop))
    val second=decide(trail,search("Aside history"),result)
    assertEquals(Decision("search",value="Aside history"),second)
    assertFalse(trail.searches.tried(second.value))
    assertEquals(Decision("search",value="Aside changelog"),decide(trail,search("Aside changelog"),result))
    trail.clear()
    assertNull(trail.postQuery)
  }

  @Test fun aFreshProposalGetsOneDistinctAlternativeAndCannotReplayAnIssuedTermAfterPause(){
    val owner=Any()
    val trail=PageProgress(owner)
    trail.appSearch.prepare(blank,goal){true}
    fun invalid()=runCatching{decide(trail,"""{"type":"select","id":44}""")}.exceptionOrNull()
    val first=invalid()
    assertTrue(trail.repair(first))
    assertFalse(trail.repair(first))
    assertTrue(trail.repair(invalid()))
    assertFalse(trail.repair(invalid()))
    assertFalse(trail.appSearch.checking)
    val step=decide(trail,search(query)){state->
      val past=state.getJSONArray("pastPages")
      assertEquals(2,past.length())
      assertTrue("invalid response" in past.getJSONObject(0).getString("step"))
      assertTrue("appSearch" in past.getJSONObject(1).getString("step"))
      assertEquals(AgentContext.MAX_REPLANS-2,state.getInt("replansLeft"))
    }
    assertNotNull(trail.appSearch.take(blank,goal,step.value))
    trail.appSearch.started()
    val resumed=trail.afterPause(owner)
    assertFalse(resumed.appSearch.checking)
    assertFalse(resumed.appSearch.available(blank,goal))
    resumed.appSearch.prepare(blank,goal){true}
    assertFalse(resumed.canSearch(blank,goal,query.lowercase()))
    assertTrue(resumed.tried(query.lowercase()))
    val field=Control(7,"Search X","EditText","search_box",false,"0 0 90 25","search")
    val repeated=JSONObject().put("type","type").put("id",field.id).put("value",query).toString()
    val denied=runCatching{decide(resumed,repeated,blank.copy(nodes=listOf(field)))}.exceptionOrNull()
    assertEquals(PageProgress.Issue.QUERY,(denied as PageProgress.Rejected).issue)
    assertEquals(PageProgress.SearchRoute.QUERY,denied.query?.route)
    assertEquals(PublicQuery.Refusal.REPEATED,denied.query?.reason)
    assertEquals("Aside",decide(resumed,search("Aside")){state->
      assertEquals(query,state.getJSONObject("searchProgress").getJSONArray("unconfirmedLinks").getString(0))
      assertFalse(state.has("pastPages"))
    }.value)
  }

  @Test fun eitherSearchToolCanUseThePublicSubjectAloneWithoutReplyOrDeviceInstructions(){
    for((request,subject) in listOf(
        "Use the virtual display to check X for the newest public post about Lumen browser updates. Summarize changes and date in Chinese. Read only." to "Lumen",
        "在 X 上查星海浏览器的最新更新" to "星海")){
      assertTrue(request,PublicQuery.allowed(app.packageId,request,subject))
      assertTrue(request,PostSearchLink.valid(blank,request,subject))
      assertFalse(PostSearchLink.valid(blank,request,"OtherTool"))
      assertFalse(PostSearchLink.valid(blank,request,"$subject password"))
      assertFalse(PostSearchLink.valid(blank,request,"$subject @private"))
    }
  }

  private val linkTerm="\"Aside\" browser release"
  private val box=Control(1,"Search X","EditText","search_src_text",false,"0 0 200 46","search",
    context=linkTerm,imeSearch="Search")
  private val person=Control(2,"Aside","View","profile",false,"0 48 220 90","tap",inCollection=true)
  private val key=Control(3,"搜索","ImageButton","search_button",false,"204 0 248 46","tap")
  private val hints=blank.copy(window=22,nodes=listOf(box,person),text=listOf("Aside","@Aside"))
  private fun beginLink(start:Boolean=true)=PageProgress().apply{
    appSearch.prepare(blank,goal){true}
    assertNotNull(appSearch.take(blank,goal,linkTerm))
    if(start)appSearch.started()
  }
  private fun settleInput(trail:PageProgress,edits:SearchEdit<Any>,page:ObservedPage,native:Any):PostSearchLink.Landing?{
    repeat(5){
      assertNull(edits.observeLanding(trail.appSearch,page,goal,box.id,native))
      assertNull(trail.searches.observeLink(trail.appSearch,page,goal))
      assertTrue(trail.appSearch.checking)
    }
    return edits.observeLanding(trail.appSearch,page,goal,box.id,native)
  }

  @Test fun linkThatOnlyFilledTheEditorMayOfferOneNamedSearchButNoCandidateOrWrite(){
    for(ime in listOf(true,false)){
      val trail=beginLink()
      val native=Any()
      val edits=SearchEdit<Any>()
      val page=if(ime)hints else hints.copy(nodes=listOf(box.copy(imeSearch=""),person,key))
      val landing=checkNotNull(settleInput(trail,edits,page,native))
      assertFalse(trail.appSearch.checking)
      trail.searches.entered(landing)
      assertFalse(trail.searches.tried(linkTerm))
      assertEquals(0,trail.searches.submittedCount)
      assertFalse(edits.canRefine(page,goal))
      val offered=edits.offer(page,goal)
      val id=if(ime)box.id else key.id
      assertEquals(id,offered.nodes.single().id)
      val tap=decide(trail,"""{"type":"tap","id":$id}""",offered){state->
        val progress=state.getJSONObject("searchProgress")
        assertEquals(id,progress.getInt("submitSearch"))
        assertEquals(linkTerm,progress.getString("enteredOnly"))
        assertFalse(progress.has("appSearch") || progress.has("typeQuery") || progress.has("observedTerms"))
      }
      assertEquals(Decision("tap",id),tap)
      assertTrue(if(ime)edits.dispatch(page,tap,goal,native){true} else edits.consumeSubmit(page,tap,goal,native))
      assertEquals(linkTerm,trail.searches.sent(page,tap,goal))
      assertEquals(1,trail.searches.submittedCount)
      assertFalse(edits.consumeSubmit(page,tap,goal,native))
      assertFalse(edits.dispatch(page,tap,goal,native){error("duplicate submission")})
      assertFalse(edits.dispatch(page,Decision("type",1,"Aside"),goal,native){error("edit")})
      val result=result(linkTerm)
      trail.searches.observe(result,goal,false,result)
      assertEquals(linkTerm,trail.searches.feedback(result,goal)!!.getJSONArray("observedTerms").getString(0))
    }
  }

  @Test fun aGenericEnterOrAnUnstablePrivateOrUnlaunchedSearchCannotAcquireSubmission(){
    val native=Any()
    val other=Any()
    val plain=box.copy(imeSearch="")
    for(page in listOf(hints.copy(nodes=listOf(plain,person)),hints.copy(nodes=listOf(box.copy(imeSearch="Enter"))),
        hints.copy(nodes=listOf(plain,person.copy(label=linkTerm,key="typeahead_query"))),
        hints.copy(nodes=listOf(plain,key,key.copy(id=4))),hints.copy(nodes=listOf(plain,key.copy(inCollection=true))),
        hints.copy(nodes=listOf(box,box.copy(id=5))),hints.copy(nodes=listOf(box.copy(context="Aside"))),
        hints.copy(nodes=listOf(box.copy(inCollection=true))),hints.copy(hasEditor=true),hints.copy(hasDraft=true),
        hints.copy(headings=setOf("Messages")),hints.copy(text=listOf("Sign in")),hints.copy(blocked=true),
        hints.copy(searchFeedback=SearchFeedback.LOADING),hints.copy(searchFeedback=SearchFeedback.EMPTY),
        hints.copy(headings=setOf("Search results for $linkTerm")))){
      assertNull(page.toString(),beginLink().appSearch.landing(page,goal))
    }
    assertNull(beginLink(false).appSearch.landing(hints,goal))
    val trail=beginLink()
    val edits=SearchEdit<Any>()
    repeat(5){
      edits.observeLanding(trail.appSearch,hints,goal,1,native)
      trail.searches.observeLink(trail.appSearch,hints,goal)
    }
    assertNull(edits.observeLanding(trail.appSearch,hints,goal,1,other))
    assertFalse(edits.awaitingSubmit)
    assertNull(trail.appSearch.receipts().landing(hints,goal))
    for((page,action,target) in listOf(
        Triple(hints,Decision("tap",1),other),Triple(hints.copy(window=33),Decision("tap",1),native),
        Triple(hints.copy(hasDraft=true),Decision("tap",1),native),
        Triple(hints.copy(nodes=listOf(box.copy(context="Aside"))),Decision("tap",1),native),
        Triple(hints,Decision("tap",2),native),Triple(hints,Decision("type",1,"Aside"),native))){
      val lease=SearchEdit<Any>()
      assertNotNull(settleInput(beginLink(),lease,hints,native))
      assertFalse(lease.dispatch(page,action,goal,target){error("changed target")})
      assertFalse(lease.awaitingSubmit)
    }
  }

  @Test fun lateResultsRequireAnActualLaunchAndTwoMatchingTrees(){
    val page=result(query)
    for(launched in listOf(false,true)){
      val trail=PageProgress()
      val link=trail.appSearch
      link.prepare(blank,goal){false}
      assertTrue("未找到" in link.status(goal,false)!!)
      link.prepare(blank,goal){true}
      val refresh=blank.copy(nodes=listOf(Control(2,"Posts","RecyclerView","timeline",false,"0 10 100 420","down")))
      val d=Decision("search",value=query)
      assertTrue(link.current(blank,refresh,goal,d))
      assertFalse(link.current(blank,refresh.copy(hasDraft=true),goal,d))
      assertFalse(link.current(blank,refresh.copy(window=45),goal,d))
      assertFalse(link.current(blank,refresh,goal,Decision("tap",2)))
      assertNotNull(link.take(blank,goal,query))
      if(launched)link.started()
      link.missed()
      assertEquals(launched,query in link.status(goal,false)!!)
      val receipts=mutableListOf<String>()
      trail.searches.observe(page,goal,false,result("Aside")){receipts.add(it)}
      assertTrue(receipts.isEmpty())
      repeat(2){trail.searches.observe(page,goal,false,page,link){receipts.add(it)}}
      assertEquals(if(launched)listOf(query) else emptyList(),receipts)
    }
  }

  @Test fun lateStaticResultHeadersRetireTheSameSearchReceiptAsAnImmediateResult(){
    val first=Control(3,"Top","Tab","",true,"0 82 140 156","tap")
    val second=first.copy(id=4,label="Latest",selected=false,bounds="140 82 280 156")
    val title=ScreenLine(query,20,12,330,70)
    val content=blank.copy(nodes=listOf(first,second),positions=listOf(title),viewport=listOf(0,0,360,780))
    val input=content.copy(positions=listOf(title.copy(text="Another search")))
    val field=Control(6,"Search X","EditText","search_src_text",false,"0 0 280 74","search",query)
    for(late in listOf(true,false)){
      val trail=PageProgress()
      val link=trail.appSearch
      link.prepare(blank,goal){true}
      assertNotNull(link.take(blank,goal,query))
      link.started()
      if(late){
        link.missed()
        val seen=mutableListOf<String>()
        for(page in listOf(input,content.copy(hasDraft=true),content.copy(window=92),
          content.copy(nodes=listOf(field)),content.copy(searchFeedback=SearchFeedback.LOADING),
          content.copy(positions=listOf(title.copy(top=190,bottom=230))))){
          trail.searches.observe(content,goal,false,page,link){seen.add(it)}
        }
        assertTrue(seen.isEmpty())
        assertEquals(listOf(query),link.unconfirmed(goal))
        // A changing feed and an inert text title do not invalidate the same verified search.
        repeat(2){trail.searches.observe(content,goal,false,content.copy(text=listOf("6 likes")),link){seen.add(it)}}
        assertEquals(listOf(query),seen)
      }else{
        repeat(2){trail.searches.observeLink(link,content,goal)}
      }
      assertEquals(listOf(query),trail.searches.observedTerms)
      assertEquals(0,trail.searches.submittedCount)
      assertTrue(link.unconfirmed(goal).isEmpty())
      assertNull(link.status(goal,false))
      assertTrue(link.attempted(query))
      assertNull(PostResultPage.reopen(content,goal))
      assertTrue(trail.searches.report(false).contains("尚未核实到符合要求的帖文"))
    }
  }

  @Test fun aRejectedNextChoiceCannotEraseAResultOrCauseAReplay(){
    val trace=RunTrace()
    val trail=PageProgress()
    val link=trail.appSearch
    link.prepare(blank,goal){true}
    assertNotNull(link.take(blank,goal,query))
    link.started()
    link.missed()
    val results=result(query)
    val rejected=runCatching{decide(trail,"""{"type":"tap","id":400}""",results)}.exceptionOrNull()
    assertTrue(rejected is PageProgress.Rejected)
    for(changed in listOf(results.copy(hasDraft=true),results.copy(window=91),
      results.copy(headings=setOf("Direct messages")),results.copy(app="other.app"))){
      trail.observeResults(results,changed,goal,false,trace)
    }
    assertEquals(0,trace.live().length())
    trail.observeResults(results,results,goal,false,trace)
    assertTrue(trail.repair(rejected))
    trail.observeResults(results,results,goal,false,trace)
    assertEquals(1,trace.live().length())
    assertEquals("empty",trace.live().getJSONObject(0).getString("state"))
    assertEquals(listOf(query),trail.searches.observedTerms)
    assertTrue(link.unconfirmed(goal).isEmpty())
    assertTrue(link.attempted(query))
    assertFalse(link.checking)
  }

  @Test fun lateReceiptIsScopedAndSurvivesPauseWithoutReplayingTheRequest(){
    val link=PostSearchLink()
    link.prepare(blank,goal){true}
    assertNotNull(link.take(blank,goal,query))
    link.started()
    val resumed=link.receipts()
    val search=PostAttempts()
    val page=result(query)
    search.observe(page,goal+"，换一个任务",false,page,resumed)
    assertTrue(search.observedTerms.isEmpty())
    search.observe(page,goal,false,page,resumed)
    assertEquals(listOf(query),search.observedTerms)
    assertTrue(resumed.unconfirmed(goal).isEmpty())
    assertTrue(resumed.receipts().unconfirmed(goal).isEmpty())
    assertTrue(link.checking)
  }

  @Test fun aNonClickableTitleMustBeAboveTwoAlignedResultTabs(){
    val top=Control(3,"热门","Tab","top",true,"0 72 120 124","tap")
    val latest=Control(4,"最新","Tab","latest",false,"120 72 240 124","tap")
    val line=ScreenLine(query,12,16,225,60)
    val page=blank.copy(nodes=listOf(top,latest),positions=listOf(line),viewport=listOf(0,0,280,660))
    assertTrue(PostResultPage.matches(page,query))
    assertNull(PostResultPage.query(page))
    assertFalse(PostResultPage.matches(page,"Aside"))
    assertFalse(PostResultPage.matches(page.copy(positions=listOf(line.copy(top=135,bottom=170))),query))
    assertFalse(PostResultPage.matches(page.copy(nodes=listOf(top)),query))
    assertFalse(PostResultPage.matches(page.copy(searchFeedback=SearchFeedback.LOADING),query))
  }

  @Test fun aMissingEditorCanUseOtherOfferedControlsButNeverSuppliesAQuery(){
    for(main in listOf(true,false)){
      val page=blank.copy(nodes=listOf(Control(9,"Posts","RecyclerView","list",false,"0 60 240 520","down")))
      // Without any alternative, wording alone cannot turn a user handoff
      // into a tool request. An explicit evidence gap still permits a reread.
      val empty=PageProgress()
      assertEquals(PageProgress.Recovery.ASK,empty.resolveAsk(decide(empty,ask,blank,main),false))
      val missing=PageProgress()
      assertTrue(missing.reconsider(decide(missing,ask.replace("user","not_found"),blank,main)))
      val trail=PageProgress()
      val first=decide(trail,ask,page,main)
      assertEquals(PostNavigation.GAP,first.reason)
      assertTrue(trail.reconsider(first))
      assertTrue(trail.searches.observedTerms.isEmpty())
      assertFalse(trail.appSearch.checking)
      assertFalse(trail.reconsider(decide(trail,ask,page,main)))
      for(reason in listOf("auth","restricted","confirm"))assertNotEquals(PostNavigation.GAP,
        decide(PageProgress(),ask.replace("user",reason),page,main).reason)
      val choice=ask.replace("请接管并搜索 Aside。","需要登录并选择账号。")
      assertNotEquals(PostNavigation.GAP,decide(PageProgress(),choice,page,main).reason)
      assertNotEquals(PostNavigation.GAP,decide(PageProgress(),ask,page.copy(text=listOf("Log in")),main).reason)
    }
  }

  @Test fun noEditorCanUseInstalledXAndTheModelChoosesASecondQuery(){
    val trail=PageProgress()
    val link=trail.appSearch
    link.prepare(blank,goal){it==PostSearchLink.Route.X}
    val first=decide(trail,ask){assertTrue(it.getJSONObject("searchProgress").getBoolean("appSearch"))}
    assertTrue(trail.reconsider(first))
    val next=decide(trail,search(query)){state->
      assertTrue(state.getJSONObject("searchProgress").getBoolean("replan"))
      assertFalse(state.has("evidence"))
    }
    assertEquals(Decision("search",value=query),next)
    assertEquals(PostSearchLink.Route.X,link.take(blank,goal,query))
    assertNull(link.take(blank,goal,query))
    val page=result(query)
    assertNull(trail.searches.observeLink(link,page,goal))
    assertFalse(trail.searches.tried(query))
    assertEquals(query,trail.searches.observeLink(link,page,goal))
    assertEquals(0,trail.searches.submittedCount)
    assertTrue(trail.searches.tried(query))
    assertFalse(link.checking)
    trail.progressed(next)
    link.prepare(page,goal){true}
    val refined="Aside browser lang:en"
    val second=decide(trail,search(refined),page){state->
      val search=state.getJSONObject("searchProgress")
      assertEquals(query,search.getJSONArray("observedTerms").getString(0))
      assertFalse(search.has("submittedTerms"))
      assertFalse(state.has("evidence"))
    }
    assertEquals(refined,second.value)
    assertNotNull(link.take(page,goal,refined))
    val events=RunTrace()
    events.postLinkResults(query,true)
    val receipt=events.snapshot().getJSONObject(0)
    assertEquals("empty",receipt.getString("state"))
    assertEquals(query,receipt.getJSONArray("queries").getString(0))
    assertEquals("X",receipt.getString("target"))
  }

  @Test fun failedLaunchOrWrongResultNeverClaimsASearchAndAnotherRouteCanBeUsed(){
    val trail=PageProgress()
    val link=trail.appSearch
    link.prepare(blank,goal){true}
    assertEquals(PostSearchLink.Route.NATIVE,link.take(blank,goal,query))
    for(page in listOf(blank,result("Aside"),result(query),result(query,32),
      result(query).copy(searchFeedback=SearchFeedback.LOADING),blank)){
      assertNull(trail.searches.observeLink(link,page,goal))
    }
    assertFalse(link.checking)
    assertTrue(trail.searches.observedTerms.isEmpty())
    assertFalse(query in trail.searches.report(false))
    trail.appSearchMiss()
    link.prepare(blank,goal){true}
    assertFalse(link.permits(blank,goal,query.lowercase()))
    val alternate="Aside release"
    decide(trail,search(alternate)){state->
      val progress=state.getJSONObject("searchProgress")
      assertEquals(query,progress.getJSONArray("unconfirmedLinks").getString(0))
      assertFalse(progress.has("observedTerms"))
    }
    assertEquals(PostSearchLink.Route.X,link.take(blank,goal,alternate))
    assertNull(trail.searches.observeLink(link,result(alternate).copy(hasDraft=true),goal))
    assertFalse(link.checking)
    trail.clear()
    assertFalse(trail.appSearch.available(blank,goal))
    assertTrue(trail.appSearch.unconfirmed(goal).isEmpty())
  }

  @Test fun onlyPublicTopicTermsAndAnExplicitLiveAppMayUseTheRoute(){
    val trail=PageProgress()
    val link=trail.appSearch
    val action=search(query)
    fun rejected(raw:String,page:ObservedPage=blank,main:Boolean=false){
      val error=runCatching{decide(trail,raw,page,main)}.exceptionOrNull()
      assertTrue(error.toString(),error is PageProgress.Rejected)
    }
    rejected(action)
    link.prepare(blank,goal){false}
    rejected(action)
    link.prepare(blank,goal){true}
    rejected(action,main=true)
    rejected(action,blank.copy(window=30))
    rejected(action,blank.copy(hasEditor=true))
    rejected(action,blank.copy(hasDraft=true))
    rejected(action,blank.copy(text=listOf("请登录后查看")))
    rejected(JSONObject(action).put("url","https://x.com").toString())
    for(value in listOf("unrelated release","Aside @someone","Aside https://other.test","Aside&redirect=chat",
        "Aside 私信","Aside password","Aside\nquery",goal,"Aside"+"a".repeat(120)))rejected(search(value))
    for(task in listOf("查一下 Aside 最新版本","不要在 X 上搜索 Aside 更新","在 X 上查看 Aside 私信","浏览 X"))
      assertFalse(PostSearchLink.eligible(blank,task))
    assertFalse(PostSearchLink.eligible(blank.copy(app="other.app"),goal))
    assertTrue(PostSearchLink.eligible(blank,"上网和在 X 上查 Ardia 更新到什么版本了"))
    assertEquals("twitter://search?query=Aside%20lang%3Aen",PostSearchLink.Route.NATIVE.url("Aside lang:en"))
    assertEquals("https://x.com/search?q=Ardia%20%E6%9B%B4%E6%96%B0",PostSearchLink.Route.X.url("Ardia 更新"))
  }

  @Test fun busyFeedDoesNotMakeAnIneffectiveSearchTabTheOnlyOption(){
    val trail=PageProgress()
    val tab=Control(1,"Search X","Tab","explore",false,"0 60 80 90","tap")
    val list=Control(2,"Posts","RecyclerView","timeline",false,"0 100 260 440","down")
    val page=blank.copy(nodes=listOf(tab,list))
    val step=Decision("tap",tab.id)
    assertTrue(trail.stalledEntry(page,step,goal))
    assertEquals(listOf(list),trail.options(page.copy(nodes=listOf(tab.copy(id=4),list),text=listOf("New post"))))
    assertEquals(page.nodes,trail.options(page.copy(window=99)))
    assertFalse(trail.stalledEntry(page,step,goal))
    assertFalse(trail.stalledEntry(page.copy(hasDraft=true),step,goal))
    assertFalse(trail.stalledEntry(page.copy(app="other.app"),step,goal))
    trail.appSearch.prepare(page,goal){true}
    assertEquals(Decision("search",value=query),decide(trail,search(query),page))
    trail.appSearch.unavailable()
    trail.appSearch.prepare(page,goal){true}
    assertFalse(trail.appSearch.available(page,goal))
    assertTrue(trail.appSearch.unconfirmed(goal).isEmpty())
    assertFalse(trail.searches.tried(query))
  }

  @Test fun anEditorEchoDuringLoadingDoesNotProveOrInvalidateAResult(){
    val trail=PageProgress()
    val link=trail.appSearch
    link.prepare(blank,goal){true}
    assertNotNull(link.take(blank,goal,query))
    val field=Control(1,"Search","EditText","search_box",false,"0 0 90 25","search",context=query)
    val loading=blank.copy(nodes=listOf(field),searchFeedback=SearchFeedback.LOADING)
    assertFalse(PostSearchLink.eligible(loading,goal))
    repeat(5){assertNull(trail.searches.observeLink(link,loading,goal))}
    assertTrue(link.checking)
    assertNull(trail.searches.observeLink(link,result(query),goal))
    assertTrue(trail.searches.observedTerms.isEmpty())
    assertEquals(query,trail.searches.observeLink(link,result(query),goal))
    assertFalse(link.checking)
  }
}
