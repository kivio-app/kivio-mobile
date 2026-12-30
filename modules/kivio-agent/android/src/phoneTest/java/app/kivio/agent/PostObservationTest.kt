package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Synthetic posts pass through the normal planner, navigation and receipts.
 * No account, web request or real post is used. */
class PostObservationTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查 Lumen 更新到什么版本了"
  private val other="在 X 上查 Lumen 更新了哪些内容"
  private val author="@LumenLab"
  private val body="Lumen added nested tab groups."
  private val card=listOf(author,"2h",body)
  private val bar=Control(1,"Lumen","TextView","search_query",false,"0 0 320 50","tap")
  private val top=Control(2,"Top","Tab","top",true,"0 52 150 92","tap")
  private val latest=Control(3,"Latest","Tab","latest",false,"151 52 310 92","tap")
  private val cell=Control(4,card.joinToString(" · "),"View","tweet",false,"0 94 320 300","tap",inCollection=true)
  private val down=Control(5,"Posts","RecyclerView","timeline",false,"0 94 320 600","down")
  private val results=ObservedPage(app.packageId,9,listOf(bar,top,latest,cell,down),card,
    rows=listOf(card),viewport=listOf(0,0,320,640))
  private val field=Control(6,"Search X","EditText","search_src_text",false,"0 0 270 52","search")
  private val editor=results.copy(nodes=listOf(field),text=emptyList(),rows=emptyList())
  private val gap="""{"type":"ask","reason":"not_found","value":"Need a version"}"""
  private val missingId="""{"type":"ask","reason":"user","value":"当前搜索框没有可用的控件编号，无法提交搜索"}"""
  private fun response(page:ObservedPage,trail:PageProgress,answer:String,main:Boolean=false,
                       request:String=goal,owned:VisibleQuery?=null,
                       check:(JSONObject)->Unit={}):Decision{
    val planner=AgentPlanner(exchange={payload->
      val messages=payload.getJSONArray("messages")
      val policy=messages.getJSONObject(0).getString("content")
      assertTrue("from:" in policy && "priorPosts" in policy)
      check(JSONObject(messages.getJSONObject(1).getString("content")))
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",answer))))
    })
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,request)));observe(app,page)}
    val exposed=if(main)page.copy(nodes=page.nodes.mapNotNull{VisibleNavigation.offered(page,it,request,owned)})
      else SearchEdit<Any>().offer(page,request)
    return planner.decide(JSONObject().put("model","fixture"),request,listOf(app),app,exposed,emptyList(),false,null,
      requirements=proof.requirements(listOf(app)),references=proof.references(app,page,emptyList()),
      foreground=main,trail=trail)
  }

  // Start with an actual submission and two matching observations. Merely
  // putting the product in an editor must never trigger another search.
  private fun submitted(page:ObservedPage,request:String=goal):PageProgress{
    val trail=PageProgress()
    val value=bar.label
    assertEquals(value,trail.searches.sent(editor,Decision("type",field.id,value),request))
    val entered=editor.copy(nodes=listOf(field.copy(context=value,imeSearch="Search")))
    assertEquals(value,trail.searches.sent(entered,Decision("tap",field.id),request))
    trail.searches.observe(page,request,false,page)
    assertEquals(1,trail.searches.submittedCount)
    assertTrue(trail.searches.feedback(page,request)!!.has("observedTerms"))
    trail.appSearch.prepare(page,request){true}
    return trail
  }

  @Test fun aReadOnlyBoundaryDoesNotRemoveTheAuthorizedSourceWhenTheFieldHasNoId(){
    val task="In X find the latest public release post from the official Android Developers account about Android Studio. " +
      "Provide the date and feature name in Chinese. Do not interact with posts."
    val page=ObservedPage(app.packageId,14,emptyList(),listOf("Explore"))
    val trail=PageProgress()
    trail.appSearch.prepare(page,task){true}
    val first=response(page,trail,missingId,request=task){state->
      assertEquals(task,state.getString("goal"))
      assertTrue(state.getJSONArray("requirements").getJSONObject(0).getBoolean("postDate"))
      assertTrue(state.getJSONObject("searchProgress").getBoolean("appSearch"))
      assertFalse(state.getJSONObject("searchProgress").has("typeQuery"))
      assertFalse(state.has("evidence"))
    }
    assertEquals(PostNavigation.GAP,first.reason)
    assertTrue(trail.reconsider(first))
    assertFalse(trail.reconsider(first))
    assertTrue(trail.reconsider(response(page,trail,missingId,request=task)))
    assertFalse(trail.reconsider(response(page,trail,missingId,request=task)))
    assertFalse(trail.appSearch.checking)
    assertTrue(trail.searches.observedTerms.isEmpty())
    val action="""{"type":"search","value":"Android Studio"}"""
    val next=response(page,trail,action,request=task){state->
      assertTrue(state.getJSONObject("searchProgress").getBoolean("replan"))
      assertTrue("no control id" in state.getJSONArray("pastPages").toString())
      assertEquals(AgentContext.MAX_REPLANS-2,state.getInt("replansLeft"))
    }
    assertEquals(Decision("search",value="Android Studio"),next)
    assertFalse(trail.appSearch.checking)
    assertNotNull(trail.appSearch.take(page,task,next.value))
    assertNull(trail.appSearch.take(page,task,next.value))
    assertTrue(trail.searches.observedTerms.isEmpty())
  }

  @Test fun anUnavailableIdCanBeRecheckedAgainstAFreshEmptyFieldWithoutReplayingAnEdit(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val first=response(editor,trail,missingId,main)
      assertEquals(PostNavigation.GAP,first.reason)
      assertTrue(trail.reconsider(first))
      val fresh=editor.copy(nodes=listOf(field.copy(id=33)))
      val next=response(fresh,trail,"""{"type":"type","id":33,"value":"Lumen"}""",main){state->
        val progress=state.getJSONObject("searchProgress")
        assertFalse(progress.has("appSearch"))
        assertEquals(33,progress.getInt("typeQuery"))
      }
      assertEquals(Decision("type",33,"Lumen"),next)
      assertFalse(trail.tried("Lumen"))
      for(reason in listOf("auth","restricted","confirm")){
        val denied=response(fresh,trail,missingId.replace("user",reason),main)
        assertFalse(trail.reconsider(denied))
      }
      val choice=missingId.replace("无法提交搜索","需要登录并选择账号")
      assertFalse(trail.reconsider(response(fresh,trail,choice,main)))
    }
  }

  @Test fun interactionConstraintsCannotCreateAnAppOrOverrideARefusalOrExposePersonalData(){
    val guard="Do not interact with posts."
    val task="Find the latest public Lumen release post on X. "+guard
    val page=ObservedPage(app.packageId,14,emptyList(),listOf("Explore"))
    for(request in listOf(task,"在 X 查 Lumen 最新公开帖子，不要和帖子互动。","Read Lumen posts on X. Never engage with any content.")){
      assertTrue(request,PostSearchLink.valid(page,request,"Lumen"))
      assertFalse(request,PostSearchLink.valid(page,request,"interact"))
    }
    for(request in listOf(guard,"X. "+guard,"Find Lumen updates. "+guard,
        "Do not search on X for Lumen releases. "+guard,"Don't look for Lumen posts on X. "+guard,
        "Explain how to find Lumen posts on X. "+guard,"Find posts on X in my account. "+guard,
        "Find private posts about Lumen on X. "+guard,"Only explain Lumen release posts on X. "+guard,
        "Find Lumen posts on X. Do not interact with posts or search.",
        "不要在 X 搜 Lumen 更新，不要互动。","教我怎么在 X 查 Lumen 的帖子，禁止互动。",
        "在 X 查他人私信里的 Lumen 帖子，不要互动。")){
      assertFalse(request,PostSearchLink.eligible(page,request))
    }
    for(other in listOf(page.copy(app="different.app"),page.copy(hasEditor=true),page.copy(hasDraft=true),
        page.copy(text=listOf("Log in")),page.copy(blocked=true))){
      assertFalse(PostSearchLink.eligible(other,task))
    }
    val trail=PageProgress()
    trail.appSearch.prepare(page,task){true}
    response(page,trail,missingId,true,task){state->
      assertFalse(state.getJSONObject("searchProgress").has("appSearch"))
    }
  }

  @Test fun aVisibleLeadWithoutTheRequestedVersionCannotDisableANewQuery(){
    val page=results.copy(nodes=results.nodes-cell)
    val trail=submitted(page)
    val missing=response(page,trail,gap){state->
      val progress=state.getJSONObject("searchProgress")
      val row=progress.getJSONArray("visiblePosts").getJSONObject(0)
      assertFalse(row.has("openPost"))
      assertFalse(row.getBoolean("versionMentioned"))
      assertTrue(progress.getJSONArray("stillNeeded").toString().contains("postVersion"))
      assertFalse(state.has("evidence"))
    }
    assertEquals("ask",missing.type)
    assertTrue(trail.reconsider(missing))
    val next=response(page,trail,"""{"type":"search","value":"Lumen history"}""")
    assertEquals("search",next.type)
    assertNotEquals(bar.label,next.value)
    assertTrue(PublicQuery.allowed(app.packageId,goal,next.value))
    assertNotNull(trail.appSearch.take(page,goal,next.value))
    trail.appSearch.started()
    val updated=page.copy(nodes=page.nodes-bar+bar.copy(label=next.value))
    assertNull(trail.searches.observeLink(trail.appSearch,updated,goal))
    assertEquals(next.value,trail.searches.observeLink(trail.appSearch,updated,goal))
    trail.progressed(next)
    trail.appSearch.prepare(updated,goal){true}
    assertEquals("ask",response(updated,trail,gap).type)
    assertEquals(1,trail.searches.submittedCount)
    assertEquals(listOf(bar.label,next.value),trail.searches.observedTerms)
  }

  @Test fun primaryDisplayRefinesAnOwnedSearchWithoutLaunchingAnAppLink(){
    val populated=field.copy(context=bar.label,imeSearch="Search")
    val page=results.copy(nodes=listOf(populated,top,latest))
    val owned=VisibleQuery(editor,Decision("type",field.id,bar.label)).submitted()
    for(task in listOf("在网上和 X 上查 Lumen 最新版本，只用英文回复",
        "Search the web and X for the latest version of Lumen. Reply in English only.")){
      val trail=submitted(page,task)
      assertTrue(trail.reconsider(response(page,trail,gap,true,task,owned)))
      val next=response(page,trail,"""{"type":"type","id":6,"value":"Lumen release"}""",true,task,owned){state->
        val progress=state.getJSONObject("searchProgress")
        assertFalse(progress.has("appSearch"))
        assertTrue(progress.has("visiblePosts"))
        assertTrue(progress.has("stillNeeded"))
        assertEquals(field.id,progress.getInt("typeQuery"))
        assertFalse(state.has("evidence"))
      }
      assertEquals(task,"type",next.type)
      assertNotEquals(bar.label,next.value)
      assertTrue(next.value.contains(bar.label))
      assertFalse(next.value.contains("English"))
      assertTrue(VisibleNavigation.allowed(page,next,task,owned))
      assertFalse(VisibleNavigation.allowed(page,next,task,null))
      assertFalse(VisibleNavigation.allowed(page.copy(hasDraft=true),next,task,owned))
      assertFalse(VisibleNavigation.allowed(page.copy(window=42),next,task,owned))
      assertFalse(VisibleNavigation.allowed(page,Decision("tap",field.id),task,owned))
    }
  }

  @Test fun letTheModelReadAnOpenablePostBeforeOfferingAnotherQuery(){
    val trail=submitted(results)
    val first=response(results,trail,gap){state->
      val progress=state.getJSONObject("searchProgress")
      assertEquals(cell.id,progress.getJSONArray("visiblePosts").getJSONObject(0).getInt("openPost"))
      assertFalse(progress.has("queryOption"))
    }
    assertEquals(PostNavigation.GAP,first.reason)
    assertTrue(trail.reconsider(first))
    val next=response(results,trail,gap)
    assertEquals("ask",next.type)
    assertFalse(trail.reconsider(next))
    assertEquals(Decision("tap",cell.id),response(results,trail,"""{"type":"tap","id":4}"""))
    assertFalse(trail.appSearch.checking)
  }

  @Test fun anExplicitHandoffOrUsableEvidenceDoesNotTriggerAnotherSearch(){
    val page=results.copy(nodes=results.nodes-cell)
    for(reason in listOf("auth","restricted","user","unknown","")){
      val trail=submitted(page)
      assertEquals(reason,"ask",response(page,trail,gap.replace("not_found",reason)).type)
      assertFalse(trail.appSearch.checking)
    }
    val row=listOf(author,"2h","Lumen updated to v4.2.1.")
    val enough=page.copy(rows=listOf(row),text=row)
    val trail=submitted(enough)
    assertEquals("ask",response(enough,trail,gap){state->
      assertTrue(state.getJSONArray("evidence").length()>0)
      val progress=state.getJSONObject("searchProgress")
      assertFalse(progress.has("stillNeeded"))
      assertFalse(progress.has("queryOption"))
    }.type)
  }

  @Test fun aReleaseHeadingAloneDoesNotProveTheChanges(){
    val changes="在网上和 X 上查 Lumen 更新了什么"
    val both="在网上和 X 上查 Lumen 最新版本和更新内容"
    val request="Search X and the web for Lumen release notes."
    for(title in listOf("Lumen released version 4.2.1.","Lumen 新版已发布，版本号 v4.2.1。",
        "Lumen v4.2.1-beta2 is now available!")){
      val row=listOf(author,"2h",title)
      val page=results.copy(nodes=results.nodes-cell,rows=listOf(row),text=row)
      assertTrue(PostEvidence.evidence(page,goal).containsKey(title))
      for(timing in listOf("在 X 上查 Lumen 发布时间","When was Lumen released on X?")){
        assertTrue(timing,PostEvidence.evidence(page,timing).containsKey(title))
      }
      for(task in listOf(changes,both,request)){
        val trail=submitted(page,task)
        val next=response(page,trail,gap,request=task){state->
          assertFalse(task,state.has("evidence"))
          assertTrue(task,state.getJSONObject("searchProgress").has("stillNeeded"))
        }
        assertEquals(task,"ask",next.type)
        assertTrue(task,trail.reconsider(next))
        val retry=response(page,trail,"""{"type":"search","value":"Lumen changelog"}""",request=task)
        assertEquals(task,Decision("search",value="Lumen changelog"),retry)
        assertFalse(PostEvidence.prose(title,task))
        for(detail in listOf(" Added nested tab groups."," 标签页能分组了。"," Onglets groupés.")){
          val detailed=title+detail
          val full=listOf(author,"2h",detailed)
          assertTrue(detailed,PostEvidence.evidence(page.copy(rows=listOf(full),text=full),task).containsKey(detailed))
        }
      }
    }
  }

  @Test fun bothDisplaysCanOpenTheCurrentMatchingPostOrChooseProvidedSortAndScroll(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val open=response(results,trail,"""{"type":"tap","id":4}""",main){state->
        val progress=state.getJSONObject("searchProgress")
        val row=progress.getJSONArray("visiblePosts").getJSONObject(0)
        assertEquals(author,row.getString("author"))
        assertEquals("2h",row.getString("posted"))
        assertEquals(body,row.getString("text"))
        assertFalse(row.getBoolean("versionMentioned"))
        assertEquals(cell.id,row.getInt("openPost"))
        assertEquals(latest.id,progress.getInt("changeSort"))
        assertEquals(down.id,progress.getInt("moreResults"))
        assertTrue(progress.getJSONArray("stillNeeded").toString().contains("postVersion"))
        assertFalse(state.has("evidence"))
        assertFalse(row.has("ref"))
      }
      assertEquals(Decision("tap",4),open)
      assertTrue(VisibleNavigation.allowed(results,open,goal))
      assertFalse(VisibleNavigation.allowed(results.copy(text=emptyList()),open,goal))
      assertFalse(VisibleNavigation.allowed(results.copy(nodes=results.nodes-cell),open,goal))
    }
  }

  @Test fun bothDisplaysOfferEveryVisibleOrderingDirectionAndListWithoutPickingOne(){
    val up=down.copy(id=7,kind="up")
    val trend=latest.copy(id=8,label="Trending",key="trending")
    val otherList=down.copy(id=9,bounds="330 94 600 600",key="search_results_list")
    val page=results.copy(nodes=results.nodes+listOf(trend,up,otherList),viewport=listOf(0,0,640,640))
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val action=response(page,trail,"""{"type":"scroll","id":7}""",main){state->
        val progress=state.getJSONObject("searchProgress")
        assertFalse(progress.has("changeSort") || progress.has("moreResults"))
        assertEquals("[3,8]",progress.getJSONArray("sortOptions").toString())
        assertEquals("[5,7,9]",progress.getJSONArray("scrollOptions").toString())
        val areas=state.getJSONArray("scrollAreas")
        assertEquals(2,areas.length())
        assertEquals("[5,7]",areas.getJSONObject(0).getJSONArray("ids").toString())
        assertEquals("[9]",areas.getJSONObject(1).getJSONArray("ids").toString())
      }
      assertEquals(Decision("scroll",up.id),action)
      assertTrue(VisibleNavigation.allowed(page,action,goal))
      assertEquals(Decision("tap",trend.id),response(page,trail,"""{"type":"tap","id":8}""",main))
      val onlyUp=page.copy(nodes=results.nodes-down+up)
      assertEquals(action,response(onlyUp,trail,"""{"type":"scroll","id":7}""",main){
        assertEquals(up.id,it.getJSONObject("searchProgress").getInt("moreResults"))
      })
    }
  }

  @Test fun aNewDirectionCanReopenTheSameEvidenceGapButRenumberingCannot(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      assertTrue(trail.reconsider(response(results,trail,gap,main)))
      val more=results.copy(nodes=results.nodes+down.copy(id=7,kind="up"))
      assertTrue(trail.reconsider(response(more,trail,gap,main){state->
        val hint=state.getJSONArray("pastPages").getJSONObject(0).getString("step")
        assertTrue("openPost" in hint && "sort" in hint && "scroll" in hint)
      }))
      val rerender=more.copy(nodes=more.nodes.map{it.copy(id=it.id+20)})
      assertFalse(trail.reconsider(response(rerender,trail,gap,main)))
      assertEquals(AgentContext.MAX_REPLANS-2,JSONObject().also(trail::include).getInt("replansLeft"))
    }
  }

  @Test fun conflictingScrollDirectionReturnsForCorrectionWithoutExecutingOrReversingIt(){
    val page=results.copy(nodes=results.nodes+down.copy(id=7,kind="up"))
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val failure=runCatching{response(page,trail,"""{"type":"scroll","id":5,"direction":"up"}""",main)}.exceptionOrNull()
      assertEquals(PageProgress.Issue.KIND,(failure as PageProgress.Rejected).issue)
      assertTrue(trail.repair(failure))
      val next=response(page,trail,"""{"type":"scroll","id":7,"direction":"up"}""",main){state->
        assertTrue("not executed" in state.getJSONArray("pastPages").toString())
      }
      assertEquals(Decision("scroll",7),next)
    }
  }

  @Test fun twoMatchingObservationsCarryAnAuthorToTheNextSearchButNoOldActionOrProof(){
    val trail=PageProgress()
    val first=response(results,trail,gap)
    assertTrue(trail.reconsider(first))
    assertFalse(trail.reconsider(first))
    trail.searches.observe(results,goal,false,results)
    val newQuery="from:LumenLab Lumen release"
    val next=response(editor,trail,"""{"type":"type","id":6,"value":"$newQuery"}"""){state->
      val progress=state.getJSONObject("searchProgress")
      val old=progress.getJSONArray("priorPosts").getJSONObject(0)
      assertEquals(author,old.getString("author"))
      assertEquals(body,old.getString("text"))
      assertFalse(old.has("openPost") || old.has("ref") || state.has("evidence"))
      assertFalse(progress.has("visiblePosts"))
      assertEquals(field.id,progress.getInt("typeQuery"))
    }
    assertEquals(Decision("type",field.id,newQuery),next)
    assertTrue(VisibleNavigation.allowed(editor,next,goal))
    assertFalse(VisibleNavigation.allowed(editor,next.copy(value="from:Someone unrelated"),goal))
    assertTrue(trail.searches.previous(editor,other,emptyList()).isEmpty())
    assertTrue(trail.searches.previous(editor.copy(headings=setOf("Direct messages")),goal,emptyList()).isEmpty())
    trail.clear()
    response(editor,trail,gap){state->assertFalse(state.getJSONObject("searchProgress").has("priorPosts"))}
  }

  @Test fun aChangingNeighbourDoesNotEraseTheMatchingCardOrBecomeAReference(){
    val history=PostAttempts()
    fun feed(value:String):ObservedPage {
      val row=listOf("@Bay","3h",value)
      return results.copy(text=card+row,rows=listOf(card,row))
    }
    history.observe(feed("Lumen changed ordering."),goal,false,feed("Lumen improved grouping."))
    val previous=history.previous(editor,goal,emptyList())
    assertEquals(listOf(body),previous.map{it.text})
    assertEquals(author,previous.single().author)
    assertFalse(previous.single().summary().has("ref"))
    assertFalse(previous.single().summary().has("openPost"))
    val otherWindow=PostAttempts()
    otherWindow.observe(results.copy(window=20),goal,false,results)
    otherWindow.observe(results,goal,false,results.copy(headings=setOf("Direct messages")))
    assertTrue(otherWindow.previous(editor,goal,emptyList()).isEmpty())
  }

  @Test fun actualNewEvidenceCanReopenAGapWhileRenumberingCannot(){
    val trail=PageProgress()
    assertTrue(trail.reconsider(response(results,trail,gap)))
    val renumbered=results.copy(nodes=results.nodes.map{it.copy(id=it.id+8)})
    assertFalse(trail.reconsider(response(renumbered,trail,gap)))
    val next=card.dropLast(1)+"Lumen improved selection and fixed a crash."
    val newer=results.copy(nodes=results.nodes-cell+cell.copy(label=next.joinToString(" · ")),rows=listOf(next),text=next)
    assertTrue(trail.reconsider(response(newer,trail,gap)))
    assertFalse(trail.reconsider(response(newer,trail,gap)))
  }

  @Test fun noPrivateSurfaceQueryEchoOrUnrelatedControlCanBecomeAnOpenPost(){
    fun denied(page:ObservedPage,node:Control=cell,task:String=goal){
      assertFalse(node.toString(),VisibleNavigation.permits(page,node,task))
    }
    for(node in listOf(cell.copy(role="Button"),cell.copy(selected=true),cell.copy(inCollection=false),
      cell.copy(key="profile"),cell.copy(key="menu"),cell.copy(key="image"),cell.copy(key="reply"),
      cell.copy(label=body),cell.copy(label=author),cell.copy(label=cell.label+" · Follow"))){
      denied(results.copy(nodes=results.nodes-cell+node),node)
    }
    for(page in listOf(results.copy(app="other"),results.copy(blocked=true),results.copy(nodes=results.nodes-bar),
      results.copy(nodes=results.nodes-bar+bar.copy(label="unrelated")),results.copy(hasDraft=true),
      results.copy(hasEditor=true),results.copy(headings=setOf("私信")),results.copy(text=card+"Sign in"),
      results.copy(searchFeedback=SearchFeedback.EMPTY),results.copy(searchFeedback=SearchFeedback.LOADING),
      results.copy(rows=listOf(card+"Promoted"),text=card+"Promoted"),
      results.copy(nodes=results.nodes+cell.copy(id=8)),results.copy(selectedTabs=setOf("Direct messages")))){
      denied(page)
    }
    for(task in listOf("在网上查 Lumen 的新版本","不要在 X 上查 Lumen 的更新","在 X 私信里找 Lumen 更新",
      "在 X 查另一款名为 Nimbus 的浏览器更新","打开 X"))denied(results,task=task)
  }

  @Test fun privateNavigationAndPostsOutsideTheRequestedResultsCannotSupplyOpenHints(){
    val inbox=Control(9,"Direct messages","Tab","dm",false,"0 600 320 640","tap")
    val unexpected=results.copy(nodes=results.nodes-bar+bar.copy(label="Some other search")+inbox)
    assertFalse(VisibleNavigation.allowed(unexpected,Decision("tap",inbox.id),goal))
    for(main in listOf(true,false)){
      response(unexpected,PageProgress(),gap,main){state->
        val controls=state.getJSONArray("controls")
        assertTrue((0 until controls.length()).none{controls.getJSONObject(it).getInt("id")==inbox.id})
        val cards=state.getJSONObject("searchProgress").getJSONArray("visiblePosts")
        assertFalse(cards.getJSONObject(0).has("openPost"))
      }
    }
  }

  @Test fun aClockTickIsNotANewLeadAndTheVisibleCardOwnsItsAction(){
    val trail=PageProgress()
    assertTrue(trail.reconsider(response(results,trail,gap)))
    val later=listOf(author,"3h",body)
    val next=results.copy(nodes=results.nodes-cell+cell.copy(label=later.joinToString(" · ")),text=later,rows=listOf(later))
    assertFalse(trail.reconsider(response(next,trail,gap)))
    val collapsed=results.copy(text=card+cell.label)
    assertTrue(VisibleNavigation.allowed(collapsed,Decision("tap",cell.id),goal))
    val result=results.copy(nodes=results.nodes+cell.copy(id=9,role="TextView"))
    assertFalse(VisibleNavigation.allowed(result,Decision("tap",cell.id),goal))
  }

  @Test fun versionlessDetailsRemainUsefulWithoutClaimingAVersionOrCompletingAnotherGoal(){
    val detail=listOf(author,body,"2h")
    val view=results.copy(nodes=emptyList(),rows=listOf(detail),text=detail)
    val partial=PostAttempts()
    partial.observe(view,goal,false,view)
    assertTrue(partial.report(false).contains(body))
    assertTrue(partial.report(false).contains("未注明版本号"))
    val updates=PostAttempts()
    updates.observe(view,other,true,view)
    assertTrue(updates.report(true).contains(body))
    assertFalse(updates.report(true).contains("version number"))
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,view)}
    assertTrue(proof.references(app,view,emptyList()).isEmpty())
    assertEquals(listOf(1),proof.review(partial.report(false)).missing)
    val changed=PostAttempts()
    changed.observe(view,goal,false,view.copy(rows=emptyList()))
    assertTrue(changed.previous(editor,goal,emptyList()).isEmpty())
    assertFalse(changed.report(false).contains(body))
  }
}
