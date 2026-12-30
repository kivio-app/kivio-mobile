package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReadTargetTest {
  private val reader=TargetApp("org.example.reader","Reader")
  private val maps=TargetApp("com.google.android.apps.maps","Maps")
  private fun goal(app:TargetApp,name:String)="请用 "+app.title+" 查找 "+name
  private fun bind(app:TargetApp,name:String):SearchSubject{
    val prompt=goal(app,name)
    val plan=GoalPlan(listOf(GoalStep("phone",app.title,"inspect",prompt)))
    val raw="""{"tool":"phone","subject":"$name","playback":false}"""
    val item=checkNotNull(DeviceSubject.resolve(plan,raw,prompt,"owner",null).subject)
    return checkNotNull(SearchSubject.bind(item,"owner",prompt,app))
  }
  private fun page(vararg text:String)=ObservedPage(reader.packageId,8,emptyList(),text.toList())
  private fun verified(name:String,page:ObservedPage,quote:String,current:ObservedPage=page):Boolean{
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(reader,goal(reader,name))),target=bind(reader,name))
    proof.observe(reader,page)
    proof.accept(reader,page,current,listOf(TaskEvidence.Claim(1,quote)))
    return proof.review("已核实 "+name).missing.isEmpty()
  }

  @Test fun lateResultsDoNotRestartPollingOrReviveASupersededQuery(){
    val name="Atlas Market"
    val prompt=goal(reader,name)
    val binding=bind(reader,name)
    val lookup=LookupProgress()
    val row=Control(1,"Gallery","ViewGroup","row",false,"10 20 120 70","tap",inCollection=true)
    val start=page("Gallery").copy(nodes=listOf(row))
    val list=start.copy(lookupEcho=name)
    assertTrue(lookup.dispatch(binding,start,prompt,name,10){true})
    assertFalse(lookup.settling(start,prompt,4000))
    for(unready in listOf(list.copy(app="elsewhere"),list.copy(hasEditor=true),list.copy(blocked=true),
        list.copy(nodes=emptyList()),list.copy(searchFeedback=SearchFeedback.LOADING))){
      assertFalse(lookup.settling(unready,prompt,5000))
      assertFalse(lookup.stableMiss(list,list,prompt))
    }
    assertFalse(lookup.settling(list,prompt+"!",6000))
    assertFalse(lookup.stableMiss(list,list,prompt))
    assertFalse(lookup.settling(list,prompt,8000))
    assertFalse(lookup.stableMiss(list,list.copy(text=listOf(name)),prompt))
    assertTrue(lookup.stableMiss(list,list,prompt))
    assertTrue(lookup.retryQuery(binding,prompt,list,list,8100){true})
    val other=list.copy(lookupEcho=binding.alternate())
    assertFalse(lookup.settling(list,prompt,12000))
    assertFalse(lookup.stableMiss(other,other,prompt))
    assertFalse(lookup.settling(other,prompt,16000))
    assertTrue(lookup.stableMiss(other,other,prompt))
    assertFalse(lookup.retryQuery(binding,prompt,other,other,17000){fail();false})
  }

  @Test fun stableMissChangesTheRetrievalKeyAndStopsWhenTheSameGapPersists(){
    for(name in listOf("North Ridge","青空 Market","Museo del Sol")){
      val prompt=goal(reader,name)
      val binding=bind(reader,name)
      val lookup=LookupProgress()
      val row=Control(1,"River","ViewGroup","row",false,"10 20 120 70","tap",inCollection=true)
      val initial=page("River").copy(nodes=listOf(row))
      val results=initial.copy(lookupEcho=name)
      val next=results.copy(nodes=listOf(row.copy(id=19,label="Mountain")),text=listOf("Mountain"))
      val queries=mutableListOf<String>()
      assertTrue(lookup.dispatch(binding,initial,prompt,name,1){queries.add(name)})
      assertFalse(lookup.stableMiss(results,next,prompt))
      assertTrue(lookup.settling(results.copy(searchFeedback=SearchFeedback.LOADING),prompt,10))
      assertFalse(lookup.settling(results,prompt,20))
      assertFalse(lookup.receipt(results)!!.getBoolean("targetVisible"))
      val labelled=results.copy(text=listOf(name))
      assertTrue(lookup.receipt(labelled)!!.getBoolean("targetVisible"))
      assertFalse(lookup.stableMiss(results,labelled,prompt))
      assertFalse(verified(name,labelled,name))
      assertTrue(lookup.stableMiss(results,next,prompt))
      assertFalse(lookup.stableMiss(results,next,prompt+"!"))
      assertTrue(lookup.retryQuery(binding,prompt,results,next,30){queries.add(it)})
      val other=next.copy(lookupEcho=queries.last())
      assertEquals(2,queries.distinctBy(PublicQuery::attemptKey).size)
      assertFalse(lookup.stableMiss(other,other,prompt))
      assertFalse(lookup.settling(other,prompt,50))
      assertFalse(lookup.receipt(results)!!.has("targetVisible"))
      assertFalse(lookup.retryQuery(binding,prompt,results,results,60){error("duplicate")})
      assertTrue(lookup.stableMiss(other,other,prompt))
      assertFalse(lookup.allowReview(other,name,other))
      val late=other.copy(text=listOf(name,"Overview"),headings=setOf(name))
      assertFalse(lookup.stableMiss(other,late,prompt))
      assertTrue(lookup.allowReview(late,name,other))
      assertEquals(name,binding.name)
      assertFalse(verified(name,other,"Mountain"))
    }
  }

  private fun list(vararg labels:String)=page(*labels).copy(nodes=labels.mapIndexed{i,label->
    Control(i+1,label,"ViewGroup","row",false,"10 20 120 70","tap",inCollection=true)
  })
  private fun loaded(name:String,p:ObservedPage)=LookupProgress().apply{
    val task=goal(reader,name)
    assertTrue(dispatch(bind(reader,name),p.copy(lookupEcho=null),task,name,1){true})
    assertFalse(settling(p,task,10))
  }
  @Test fun scrollDistinguishesNewContentFromAReorderedOrPreviouslySeenList(){
    val name="North Ridge"
    val task=goal(reader,name)
    val first=list("River · 4 views","Forest").copy(lookupEcho=name)
    val lookup=loaded(name,first)
    val same=list("Forest","River · 9 views","11:45").copy(lookupEcho=name)
    val scroll=Decision("scroll")
    assertTrue(lookup.stalled(first,same,task,scroll))
    val next=list("Forest","Museum","Coffee").copy(lookupEcho=name)
    assertFalse(lookup.stalled(first,next,task,scroll))
    lookup.moved(first,scroll,next)
    val menu=lookup.receipt(next,next.nodes.take(2))!!
    assertEquals("[2]",menu.getJSONArray("newRows").toString())
    assertFalse(menu.getBoolean("targetVisible"))
    assertTrue(lookup.stalled(next,same,task,scroll))
    assertTrue(lookup.stalled(first,next,task,scroll))
    assertFalse(verified(name,next,"Coffee"))
  }

  @Test fun realNewPagesHaveRoomToAdvanceButAnInfiniteFeedStillStops(){
    val name="青空 Market"
    val task=goal(reader,name)
    var p=list("Gallery").copy(lookupEcho=name)
    val lookup=loaded(name,p)
    // The task budget, not the fourth screen, bounds unrelated feed content.
    for(i in 1..AgentContext.MAX_REPLANS){
      val next=list("Gallery $i").copy(lookupEcho=name)
      val scroll=Decision("scroll")
      assertFalse(lookup.stalled(p,next,task,scroll))
      lookup.moved(p,scroll,next)
      assertEquals(i==AgentContext.MAX_REPLANS,lookup.alternatives(next))
      p=next
    }
  }

  @Test fun modelCanInspectARealBranchWithoutChangingTargetOrTreatingItAsProof(){
    val name="Museo del Sol"
    val task=goal(reader,name)
    val p=list("River","Expositions").copy(lookupEcho=name)
    val lookup=loaded(name,p)
    val tap=Decision("tap",2)
    assertTrue(lookup.stalled(p,p,task,Decision("wait")))
    assertFalse(lookup.stalled(p,p,task,tap))
    val detail=list("Courtyard").copy(headings=setOf("Expositions"))
    lookup.moved(p,tap,detail)
    assertTrue(lookup.receipt(detail)!!.getString("search").contains("another view"))
    assertFalse(verified(name,detail,"Courtyard"))
    val back=list("Expositions","River").copy(lookupEcho=name)
    lookup.moved(detail,Decision("back"),back)
    assertEquals("[1]",lookup.receipt(back)!!.getJSONArray("visited").toString())
    assertTrue(lookup.stalled(back,back,task,Decision("tap",1)))
    assertFalse(lookup.stalled(back,back,task,Decision("tap",2)))
  }

  @Test fun onlyLiveExposedChoicesMayReopenAnUnresolvedReviewOnce(){
    val name="Atlas Market"
    val task=goal(reader,name)
    val tab=Control(9,"Shops","Tab","filter",false,"0 0 100 30","tap")
    val rows=list("Atlas").copy(lookupEcho=name)
    val p=rows.copy(nodes=rows.nodes+tab)
    val lookup=loaded(name,p)
    for(other in listOf(p.copy(lookupEcho="elsewhere"),p.copy(window=55),p.copy(hasEditor=true),
        p.copy(app="other"),p.copy(blocked=true),p.copy(hasDraft=true),p.copy(text=listOf("验证码")),
        p.copy(searchFeedback=SearchFeedback.LOADING),rows)){
      assertFalse(lookup.reconsider(p,other,task,p.nodes))
    }
    assertFalse(lookup.reconsider(p,p,task+"!",p.nodes))
    assertFalse(lookup.reconsider(p,p,task,rows.nodes))
    assertFalse(lookup.receipt(p,rows.nodes)!!.has("leads"))
    assertEquals("[9]",lookup.receipt(p)!!.getJSONArray("leads").toString())
    assertTrue(lookup.reconsider(p,p,task,p.nodes))
    assertFalse(lookup.reconsider(p,p,task,p.nodes))
    assertFalse(lookup.stalled(p,p,task,Decision("tap",9)))
    assertFalse(lookup.receipt(p.copy(app="other"))!!.has("leads"))
  }

  @Test fun modelSelectsAnIndexButCannotInventAQueryOrReplayTheChoice(){
    val name="Atlas Market"
    val task=goal(reader,name)
    val binding=bind(reader,name)
    val p=list("Gallery").copy(lookupEcho=name)
    val lookup=LookupProgress()
    assertTrue(lookup.dispatch(binding,p.copy(lookupEcho=null),task,name,1){true})
    assertNull(lookup.nextQuery(p,task))
    assertFalse(lookup.settling(p,task,5))
    val proposal=JSONObject().put("type","search")
    val pick=checkNotNull(lookup.pick(p,task,proposal))
    assertEquals(binding.alternate(),pick.value)
    assertNull(lookup.pick(p,task,proposal.put("id",1)))
    proposal.remove("id")
    assertNull(lookup.pick(p,task,proposal.put("value","another query")))
    assertEquals(pick,lookup.pick(p,task,proposal.put("value",pick.value)))
    assertTrue(lookup.selected(p,p,task,pick))
    assertFalse(lookup.selected(p,p,task+"!",pick))
    assertFalse(lookup.selected(p,p,task,pick.copy(value="forged")))
    for(stale in listOf(p.copy(app="wrong"),p.copy(lookupEcho=null),p.copy(window=12),
        p.copy(text=listOf(name)),p.copy(hasDraft=true),p.copy(blocked=true),p.copy(hasEditor=true))){
      assertFalse(lookup.selected(p,stale,task,pick))
    }
    val other=list("Books")
    assertNull(lookup.nextQuery(other,task))
    lookup.moved(p,Decision("tap",1),other)
    assertTrue(lookup.selected(other,other,task,pick))
    assertFalse(lookup.selected(other,other.copy(text=listOf("Changed")),task,pick))
    assertTrue(lookup.retryQuery(binding,task,other,other,20){it==pick.value})
    assertNull(lookup.scopeNote(false))
    val new=other.copy(lookupEcho=pick.value)
    assertFalse(lookup.settling(new,task,50))
    assertTrue(lookup.scopeNote(false)!!.contains(pick.value))
    assertNull(lookup.pick(new,task,proposal))
    assertFalse(lookup.retryQuery(binding,task,other,other,70){error("replay")})
  }

  @Test fun disallowedTransitionsBreakTheLinkToTheResults(){
    val name="North Ridge"
    val task=goal(reader,name)
    val p=list("Hiking").copy(lookupEcho=name)
    val other=list("Trails")
    for(bad in listOf(other.copy(window=77),other.copy(hasEditor=true),other.copy(lookupEcho="stale"),
        other.copy(blocked=true),other.copy(app="other"),other.copy(hasDraft=true))){
      val lookup=loaded(name,p)
      lookup.moved(p,Decision("tap",1),bad)
      assertNull(lookup.nextQuery(bad,task))
      assertNull(lookup.nextQuery(other,task))
    }
  }

  @Test fun parentEvidenceOnlyDescribesTheScopeOfAnUnresolvedLookup(){
    val task="在 Reader 查作者 North Wind 的 Daybreak"
    val plan=GoalPlan(listOf(GoalStep("phone",reader.title,"inspect",task)))
    val raw="""{"tool":"phone","subject":"Daybreak","by":"North Wind","playback":false}"""
    val subject=checkNotNull(DeviceSubject.resolve(plan,raw,task,"owner",null).subject)
    val binding=checkNotNull(SearchSubject.bind(subject,"owner",task,reader))
    val lookup=LookupProgress()
    val p=list("North Wind")
    val result=p.copy(lookupEcho=binding.name)
    assertTrue(lookup.dispatch(binding,p,task,binding.name,1){true})
    assertFalse(lookup.settling(result,task,10))
    val detail=page("North Wind","Works").copy(detailLabels=setOf("North Wind"))
    lookup.noteDetail(detail,detail,task)
    assertNull(lookup.scopeNote(false))
    lookup.moved(result,Decision("tap",1),detail)
    for(bad in listOf(detail.copy(text=listOf("South Wind")),detail.copy(entries=setOf("North Wind")),
        detail.copy(hasDraft=true),detail.copy(detailLabels=emptySet()),detail.copy(window=22))){
      lookup.noteDetail(detail,bad,task)
      assertNull(lookup.scopeNote(false))
    }
    lookup.noteDetail(detail,detail,task)
    assertTrue(lookup.scopeNote(false)!!.contains("North Wind"))
    assertNull(lookup.nextQuery(detail,task))
    assertFalse(verified("Daybreak",detail,"Works"))
  }

  @Test fun aResolvedReferenceDoesNotReuseItsOrdinalInTheNextList(){
    val name="North Ridge"
    val task=goal(reader,name)
    val binding=bind(reader,name)
    val lookup=LookupProgress()
    val peer=list("South Ridge").nodes.single().copy(detail="Museum")
    val target=peer.copy(label="North Ridge · Museum",title=name)
    val rows=listOf(target,peer,peer.copy(label="Archive",detail="Books"),
      peer.copy(label="More",role="Tab"),peer.copy(label="Next",kind="down"))
    val initial=page(name,"Museum").copy(nodes=rows)
    assertTrue(lookup.dispatch(binding,initial,task,name,1){true})
    assertFalse(lookup.settling(initial.copy(lookupEcho=name),task,3))
    repeat(36){seed->
      val controls=rows.shuffled(kotlin.random.Random(seed)).mapIndexed{i,n->n.copy(id=seed*10+i+1)}
      val p=initial.copy(nodes=controls,lookupEcho=name)
      val allowed=lookup.align(p,task,binding,controls)
      assertEquals(controls.filter{it.title==name || it.role=="Tab" || it.kind=="down"},allowed)
      val turn=checkNotNull(lookup.offerTurn(binding,task,p,controls))
      assertEquals(allowed,turn.controls)
      assertTrue(turn.explore.isEmpty())
      assertEquals(setOf("Archive","South Ridge"),(controls-turn.controls.toSet()).map{it.label}.toSet())
      assertEquals(controls.single{it.title==name}.id,lookup.receipt(p,allowed)!!.getJSONArray("exactRows").getInt(0))
      assertSame(controls,lookup.align(p,task+"!",binding,controls))
      assertSame(controls,lookup.align(p.copy(lookupEcho=null),task,binding,controls))
      assertSame(controls,lookup.align(p.copy(hasDraft=true),task,binding,controls))
      assertSame(controls,lookup.align(p,task,bind(reader,name),controls))
      val reduced=controls.filter{it.title!=name}
      assertSame(reduced,lookup.align(p,task,binding,reduced))
      val namesakes=controls+target.copy(id=1002)
      assertEquals(2,lookup.align(p.copy(nodes=namesakes),task,binding,namesakes).count{it.title==name})
    }
  }

  @Test fun decorationsAndCategoriesCannotOverrideIdentityOrHideOtherExplorationRoutes(){
    val name="North Ridge"
    val task=goal(reader,name)
    val binding=bind(reader,name)
    val lookup=LookupProgress()
    val initial=list("Gallery")
    assertTrue(lookup.dispatch(binding,initial,task,name,1){true})
    assertFalse(lookup.settling(initial.copy(lookupEcho=name),task,3))
    fun nativeRow(id:Int,vararg words:String):Control{
      val parts=words.toList()
      val (title,detail)=LookupRun.row(emptyList(),parts)
      return initial.nodes.single().copy(id=id,title=title,detail=detail,label=parts.joinToString(" · "))
    }
    for((category,badge) in listOf("Museum" to "Awarded","文库" to "公开","図書館" to "新着")){
      val plain=nativeRow(1,name,category)
      val left=nativeRow(2,"West",badge,category)
      val right=nativeRow(3,"East",category,badge)
      val counter=nativeRow(4,"Other","20 views")
      val unrelated=nativeRow(5,"Other","Park")
      val twin=nativeRow(6,name,category,badge)
      val menu=listOf(plain,left,right,counter,unrelated,twin)
      val p=initial.copy(nodes=menu,lookupEcho=name)
      for(options in listOf(menu,menu.dropLast(1))){
        val offer=checkNotNull(lookup.offerTurn(binding,task,p.copy(nodes=options),options))
        assertEquals(options.filter{it.title==name},offer.controls)
        assertTrue(offer.explore.isEmpty())
        assertEquals(listOf(left,right,counter,unrelated),options-offer.controls.toSet())
        assertTrue(offer.controls.intersect(offer.explore.toSet()).isEmpty())
      }
    }
  }

  @Test fun plannerSeesTheBoundRowAndCannotSendASiblingTap(){
    val name="Atlas Market"
    val task=goal(reader,name)
    val plan=GoalPlan(listOf(GoalStep("phone",reader.title,"inspect",task)))
    val raw="""{"tool":"phone","subject":"$name","playback":false}"""
    val subject=checkNotNull(DeviceSubject.resolve(plan,raw,task,"owner",null).subject)
    val binding=checkNotNull(SearchSubject.bind(subject,"owner",task,reader))
    val profile=JSONObject().put("id","owner").put("model","fixture")
    val rows=list(name+" · Business","Meadow Market · Open · Business")
    val initial=rows.copy(nodes=rows.nodes.map{n->
      val (title,detail)=LookupRun.row(emptyList(),n.label.split(" · "))
      n.copy(title=title,detail=detail)
    })
    val p=initial.copy(lookupEcho=name)
    val trail=PageProgress()
    assertTrue(trail.lookup.dispatch(binding,initial,task,name,1){true})
    assertFalse(trail.lookup.settling(p,task,3))
    fun choose(id:Int):Decision{
      val planner=AgentPlanner(exchange={payload->
        val state=JSONObject(payload.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertEquals("[1]",state.getJSONObject("lookupProgress").getJSONArray("exactRows").toString())
        assertEquals(1,state.getJSONArray("controls").length())
        assertTrue(state.getString("visibleText").contains("Meadow Market"))
        val message=JSONObject().put("content","""{"type":"tap","id":$id}""")
        JSONObject().put("choices",JSONArray().put(JSONObject().put("message",message)))
      })
      return planner.decide(profile,task,listOf(reader),reader,p,emptyList(),false,null,
        requirements=JSONArray().put(JSONObject().put("app",1).put("step",1).put("goal",task)),
        trail=trail,subject=subject)
    }
    assertEquals(1,choose(1).id)
    assertThrows(PageProgress.Rejected::class.java){choose(2)}
  }

  @Test fun aLateClueOrUnusableObservationCannotTriggerAChangeOfRoute(){
    val name="North Ridge"
    val prompt=goal(reader,name)
    val lookup=LookupProgress()
    val row=Control(1,"Other","ViewGroup","row",false,"1 2 3 4","tap",inCollection=true)
    val base=page("Other").copy(nodes=listOf(row))
    val result=base.copy(lookupEcho=name)
    assertTrue(lookup.dispatch(bind(reader,name),base,prompt,name,1){true})
    assertFalse(lookup.settling(result,prompt,10))
    for(changed in listOf(result.copy(window=9),result.copy(app=maps.packageId),
        result.copy(selectedTabs=setOf("New")),result.copy(lookupEcho=null),result.copy(viewport=listOf(2)),
        result.copy(searchFeedback=SearchFeedback.LOADING),result.copy(blocked=true),result.copy(hasDraft=true),
        result.copy(idleReply=true),result.copy(hasEditor=true),result.copy(nodes=listOf(row.copy(label=""))),
        result.copy(text=listOf("1234567890123456")),result.copy(text=listOf("Passcode")),
        result.copy(rows=listOf(listOf(name,"Bookshop"))),result.copy(detailLabels=setOf(name)),
        result.copy(nodes=listOf(row.copy(label="North-Ridge"))),result.copy(text=listOf("ＮＯＲＴＨ  RIDGE")))){
      assertFalse(lookup.stableMiss(result,changed,prompt))
      assertFalse(lookup.stableMiss(changed,result,prompt))
    }
    assertTrue(lookup.stableMiss(result,result,prompt))
  }

  @Test fun explicitEmptyResultDoesNotNeedFakeListItems(){
    val name="Star Cloud"
    val prompt=goal(reader,name)
    val binding=bind(reader,name)
    val lookup=LookupProgress()
    assertTrue(lookup.dispatch(binding,page(),prompt,name,1){true})
    val empty=page().copy(lookupEcho=name,searchFeedback=SearchFeedback.EMPTY)
    assertFalse(lookup.settling(empty,prompt,100))
    assertTrue(lookup.stableMiss(empty,empty,prompt))
    assertTrue(lookup.retryQuery(binding,prompt,empty,empty,101){it==binding.alternate()})
    assertFalse(lookup.exhaustedRead(empty,prompt))
  }

  @Test fun failedReadSurvivesNavigationWithoutGrantingAccessToAnOldEditor(){
    val name="North Ridge"
    val prompt=goal(reader,name)
    val binding=bind(reader,name)
    val lookup=LookupProgress()
    val row=Control(1,"Elsewhere","Button","row",false,"10 20 120 70","tap",inCollection=true)
    val initial=page("Elsewhere").copy(nodes=listOf(row))
    val result=initial.copy(lookupEcho=name)
    assertFalse(lookup.exhaustedRead(result,prompt))
    assertTrue(lookup.dispatch(binding,initial,prompt,name,1){true})
    assertFalse(lookup.exhaustedRead(result,prompt))
    assertFalse(lookup.settling(result,prompt,2))
    assertTrue(lookup.retryQuery(binding,prompt,result,result,3){true})
    assertFalse(lookup.exhaustedRead(result,prompt))
    assertFalse(lookup.settling(result.copy(lookupEcho=binding.alternate()),prompt,4))
    val back=initial.copy(hasDraft=true,hasEditor=true)
    assertNull(lookup.echo(reader.packageId,prompt,name))
    assertFalse(lookup.offer(back))
    assertTrue(lookup.exhaustedRead(back,prompt))
    assertFalse(lookup.exhaustedRead(back,prompt+"!"))
    for(other in listOf(back.copy(app=maps.packageId),back.copy(blocked=true),back.copy(window=-1),
        back.copy(idleReply=true),back.copy(searchFeedback=SearchFeedback.LOADING))){
      assertFalse(lookup.exhaustedRead(other,prompt))
    }
    val failed=LookupProgress()
    assertFalse(failed.dispatch(binding,initial,prompt,name,1){false})
    assertFalse(failed.exhaustedRead(back,prompt))
  }

  @Test fun aRealCitationForAnotherObjectIsStillWrong(){
    assertFalse(verified("科学技術館",page("国立科学博物館","上野公園"),"国立科学博物館"))
    assertFalse(verified("Pine",page("Pineapple"),"Pineapple"))
    assertFalse(verified("Blue Lake",page("Blue Lake","Other Hill"),"Other Hill"))
    assertTrue(verified("Blue Lake",page("BLUE LAKE · 2024"),"BLUE LAKE"))
    assertTrue(verified("科学技術館",page("科学技術館","東京都"),"科学技術館"))
  }

  @Test fun resultCardMustIndependentlySurviveTheQueryEcho(){
    val name="North Ridge"
    val row=listOf(name,"Bookshop")
    val result=page(*row.toTypedArray()).copy(lookupEcho=name,entries=row.toSet(),rows=listOf(row))
    val quote=row.joinToString(" · ")
    assertTrue(verified(name,result,quote))
    assertFalse(verified(name,result,quote,result.copy(rows=emptyList())))
    assertFalse(verified(name,result,quote,result.copy(text=listOf(name))))
    assertFalse(verified(name,result,quote,result.copy(hasDraft=true)))
  }

  @Test fun searchInputAndEchoAreNotResults(){
    val name="North Ridge"
    val echo=page(name,"South Ridge").copy(lookupEcho=name)
    assertFalse(verified(name,echo,name))
    val field=Control(2,"Search","EditText","field",false,"1 2 3 4","search",context=name)
    assertFalse(verified(name,echo.copy(lookupEcho=null,nodes=listOf(field)),name))
    assertFalse(verified(name,echo.copy(hasEditor=true),name))
  }

  @Test fun translatedDetailAndQueryMayShareTheSameText(){
    val name="北风书店"
    val field=Control(2,name,"EditText","field",false,"1 2 3 4","search",context=name)
    val detail=page(name,"North Wind Books","营业中").copy(nodes=listOf(field),lookupEcho=name,
      detailLabels=setOf(name,"North Wind Books","营业中"))
    assertTrue(verified(name,detail,"North Wind Books"))
    assertTrue(verified(name,detail,name))
    val stale=detail.copy(detailLabels=setOf("North Wind Books","营业中"))
    assertFalse(verified(name,detail,"North Wind Books",stale))
    assertFalse(verified(name,stale,"North Wind Books"))
    assertFalse(verified(name,detail,"并未显示的内容"))
    assertFalse(verified(name,detail.copy(entries=setOf(name)),"North Wind Books"))
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(reader,goal(reader,name))),target=bind(reader,name))
    proof.observe(reader,detail)
    assertTrue(proof.references(reader,detail,emptyList()).any{it.quote==name})
    assertFalse(proof.references(reader,stale,emptyList()).any{it.quote==name})
  }

  @Test fun clickableCardsAndEditorsHaveIndependentSubtreesInEitherOrder(){
    val name="北风书店"
    for(reverse in listOf(false,true)){
      val root=PageFacts.Detail()
      val found=linkedSetOf<String>()
      for(role in if(reverse)listOf("EditText","LinearLayout") else listOf("LinearLayout","EditText")){
        val card=root.child(role,true,role=="EditText")
        val inner=card.child("LinearLayout",false,false)
        val text=inner.child("TextView",false,false)
        found.addAll(text.observe("TextView",listOf("North Wind Books"),false,false,false))
        assertTrue(card.labels().isEmpty())
        found.addAll(text.observe("TextView",listOf(name),false,false,false))
        if(role=="EditText")assertTrue(card.labels().isEmpty())
        found.addAll(card.labels())
      }
      assertEquals(setOf(name,"North Wind Books"),found)
      assertTrue(root.labels().isEmpty())
      for(excluded in listOf(root.child("Button",true,false),root.child("LinearLayout",true,true))){
        for(label in found)assertTrue(excluded.observe("TextView",listOf(label),false,false,true).isEmpty())
        assertTrue(excluded.labels().isEmpty())
      }
    }
  }

  @Test fun headerAndClaimBothSurviveTheModelRoundTrip(){
    val detail=page("North Ridge","三楼开放").copy(headings=setOf("North Ridge"))
    assertTrue(verified("North Ridge",detail,"三楼开放"))
    assertFalse(verified("North Ridge",detail,"三楼开放",page("South Ridge","三楼开放")))
    assertFalse(verified("North Ridge",detail,"三楼开放",detail.copy(window=12)))
    assertFalse(verified("North Ridge",detail,"三楼开放",detail.copy(text=listOf("North Ridge","已关闭"))))
  }

  @Test fun locationQueryIsReadOnlyAndScopedToTheExactRequestAndPackage(){
    val name="North Wind"
    val target=bind(maps,name)
    assertEquals("geo:0,0?q=North%20Wind",target.locationQuery(maps,goal(maps,name)))
    assertNull(target.locationQuery(maps,goal(maps,"South Ridge")))
    assertNull(target.locationQuery(maps.copy(packageId="com.baidu.BaiduMap"),goal(maps,name)))
    assertNull(bind(reader,name).locationQuery(reader,goal(reader,name)))
    assertTrue(bind(maps,"金色花园").locationQuery(maps,goal(maps,"金色花园"))!!.startsWith("geo:0,0?q=%"))
  }
}
