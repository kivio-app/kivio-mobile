package app.kivio.agent

import org.junit.Assert.*
import org.junit.Test

class MediaPlaybackTest {
  private val app=TargetApp("test.player","Player")
  private val name="North Wind"
  private val prompt="在 Player 播放 North Wind"
  private val profile="owner"
  private fun target(play:Boolean=true):DeviceSubject {
    val plan=GoalPlan(listOf(GoalStep("phone",app.title,"inspect",prompt)))
    val raw="""{"tool":"phone","subject":"$name","playback":$play,"request":"$prompt"}"""
    return checkNotNull(DeviceSubject.resolve(plan,raw,prompt,profile,null).subject)
  }
  private fun control(label:String="Play Daybreak by North Wind",key:String="play_button",id:Int=1)=
    Control(id,label,"ImageButton",key,false,"10 20 120 70","tap",inCollection=true)
  private fun page(vararg controls:Control)=ObservedPage(app.packageId,11,controls.toList(),
    controls.map{it.label},positions=controls.map{ScreenLine(it.label,10,20,120,70)},viewport=listOf(0,0,360,720))
  private fun request()=MediaPlayback(app,target())

  @Test fun flattenedSearchNeedsOneSharedPanel(){
    fun observed(parent:Int=4,editorFirst:Boolean=false,input:Int=0,count:Int=1,top:Int=220,
                 path:IntArray=intArrayOf(1,2,4,7,10),root:Int=0):Boolean{
      val results=LookupProgress.Results()
      fun field()=results.editor(0,180,false,false,input,path)
      if(editorFirst)field()
      repeat(count){results.list(root,top,parent)}
      if(!editorFirst)field()
      return results.passive(1)
    }
    assertTrue(observed())
    assertTrue(observed(editorFirst=true))
    assertFalse(observed(parent=1))
    assertFalse(observed(parent=3))
    assertFalse(observed(input=1))
    assertFalse(observed(count=0))
    assertFalse(observed(count=2))
    assertFalse(observed(top=179))
    assertFalse(observed(path=intArrayOf(1,2,3)))
    assertFalse(observed(root=4))
  }

  @Test fun restoredResultsOnlyPermitOneNewSystemSearch(){
    fun observed(root:Int=3,listRoot:Int=3,top:Int=160,editing:Boolean=false,
                 editors:Int=1,inList:Boolean=false,input:Int=0):Boolean{
      val results=LookupProgress.Results()
      results.list(listRoot,top)
      results.editor(root,100,editing,inList,input)
      return results.passive(editors)
    }
    assertTrue(observed())
    assertFalse(observed(root=0))
    assertFalse(observed(listRoot=2))
    assertFalse(observed(top=99))
    assertFalse(observed(editing=true))
    assertFalse(observed(editors=2))
    assertFalse(observed(inList=true))
    assertFalse(observed(input=129))
    val restored=page(control()).copy(hasEditor=true,hasDraft=true,passiveSearchResults=observed())
    val progress=LookupProgress()
    val binding=checkNotNull(SearchSubject.bind(target(),profile,prompt,app))
    for(bad in listOf(restored.copy(passiveSearchResults=false),restored.copy(blocked=true),
      restored.copy(idleReply=true),restored.copy(nodes=emptyList()),restored.copy(hasEditor=false),
      restored.copy(nodes=listOf(control().copy(kind="search"))),restored.copy(app="other"))){
      assertFalse(progress.dispatch(binding,bad,prompt,name,1){error("no search")})
    }
    assertNull(request().single(restored))
    assertFalse(request().confirmed(restored,1))
    assertFalse(progress.dispatch(binding,restored,prompt,"Other",1){error("wrong name")})
    assertTrue(progress.dispatch(binding,restored,prompt,name,10){true})
    assertFalse(progress.dispatch(binding,restored,prompt,name,11){error("no repeat")})
    assertNull(progress.echo(app.packageId,prompt,"Other"))
    assertEquals(name,progress.echo(app.packageId,prompt,name))
  }

  @Test fun visibleAttributedTracksNeedNoPrecedingSearchAndCannotCrossSurfaces(){
    val media=request()
    val artist="歌曲 • $name"
    val row=Control(1,"Daybreak · 视频 · $artist","ViewGroup","row_root",false,"0 10 330 115","tap",inCollection=true)
    val title=ScreenLine("Daybreak",20,20,149,52)
    val detail=ScreenLine(artist,24,56,197,94)
    val results=page(row).copy(text=listOf(title.text,artist),positions=listOf(title,detail),lookupEcho=name)
    assertEquals(1,media.single(results)?.id)
    val initial=results.copy(lookupEcho=null)
    assertEquals(setOf(row),media.offered(initial))
    assertEquals(PageDispatch.BLOCKED,media.dispatch(results,initial,row,25){error("context changed")})
    assertEquals(PageDispatch.ISSUED,request().dispatch(initial,initial,row,25){true})
    for(bad in listOf(results.copy(lookupEcho="other"),
      results.copy(hasDraft=true),results.copy(positions=listOf(title,detail.copy(bottom=180))),
      results.copy(positions=listOf(title,detail,ScreenLine("广告",232,30,264,53))),
      results.copy(nodes=listOf(row.copy(key="add_button"))),results.copy(nodes=listOf(row.copy(inCollection=false))),
      results.copy(nodes=listOf(row.copy(label="Daybreak · 艺人 • $name"))))){
      assertNull(media.single(bad))
      assertEquals(PageDispatch.BLOCKED,media.dispatch(results,bad,row,25){error("changed result")})
    }
    assertEquals(PageDispatch.ISSUED,media.dispatch(results,results,row,100,true){true})
    media.observeAudio(true)
    assertFalse(media.confirmed(results,102))
    assertTrue("尚未核实" in media.missing(false))
    assertEquals(PageDispatch.BLOCKED,media.dispatch(results,results,row,120){error("duplicate")})
  }

  @Test fun selectedRowRequiresItsOwnLiveStateAndDispatchedIdentity(){
    val media=request()
    val artist="Track • $name"
    val row=Control(1,"Daybreak · $artist","ViewGroup","result_row",false,"0 10 330 115","tap",inCollection=true)
    val title=ScreenLine("Daybreak",40,20,149,52)
    val detail=ScreenLine(artist,24,56,197,94)
    val start=page(row).copy(text=listOf(title.text,artist),positions=listOf(title,detail),lookupEcho=name)
    fun selected(status:String,work:String=title.text):ObservedPage {
      val active=row.copy(label="$status · $work · $artist",selected=true)
      return start.copy(nodes=listOf(active),text=listOf(status,work,artist),
        positions=listOf(ScreenLine(status,5,20,31,45),title.copy(text=work),detail))
    }
    val active=selected("正在播放")
    assertNull(media.single(active))
    assertFalse(media.confirmed(active,90))
    assertEquals(PageDispatch.ISSUED,media.dispatch(start,start,row,100,true){true})
    assertFalse(media.confirmed(active,120))
    media.observeAudio(true)
    assertTrue(media.confirmed(active,121))
    assertTrue(media.confirmed(selected("Now playing"),122))
    for(bad in listOf(selected("已暂停"),selected("正在播放","Moonrise"),active.copy(lookupEcho="other"),
        active.copy(nodes=listOf(active.nodes.single().copy(selected=false))),
        active.copy(positions=active.positions.drop(1)+ScreenLine("正在播放",10,121,30,132)),
        active.copy(text=active.text.drop(1)),active.copy(positions=active.positions+active.positions.first()),
        active.copy(hasDraft=true),active.copy(blocked=true),active.copy(nodes=active.nodes+active.nodes))){
      assertFalse(media.confirmed(bad,135))
    }
    assertFalse(media.confirmed(active,4101))
    assertEquals(PageDispatch.BLOCKED,media.dispatch(start,start,row,300){error("double tap")})
  }

  @Test fun explicitPausedRowCanResumeButASelectionAloneCannot(){
    val media=request()
    fun observed(status:String):ObservedPage {
      val artist="Track • $name"
      val row=Control(7,"$status · Daybreak · $artist","ViewGroup","row_root",true,"0 10 330 115","tap",inCollection=true)
      return page(row).copy(text=listOf(status,"Daybreak",artist),lookupEcho=name,positions=listOf(
        ScreenLine(status,5,20,31,45),ScreenLine("Daybreak",40,20,149,52),ScreenLine(artist,24,56,197,94)))
    }
    val paused=observed("Paused")
    val active=observed("正在播放")
    assertNull(media.single(active))
    assertNull(media.single(observed("Selected")))
    assertNull(media.single(paused.copy(positions=paused.positions.drop(1))))
    assertNull(media.single(paused.copy(positions=paused.positions+active.positions.first())))
    assertEquals(7,media.single(paused)?.id)
    assertEquals(PageDispatch.BLOCKED,media.dispatch(paused,active,paused.nodes.single(),10){error("stale")})
    assertEquals(PageDispatch.ISSUED,media.dispatch(paused,paused,paused.nodes.single(),20){true})
    assertFalse(media.confirmed(paused,30))
    assertTrue(media.confirmed(active,30))
    assertNull(media.single(paused))
  }

  @Test fun nativeLookupIsOneScopedAttemptAndScrollingFeedDoesNotRenewTheBudget(){
    val subject=target()
    val binding=checkNotNull(SearchSubject.bind(subject,profile,prompt,app))
    val owner=Any()
    val progress=PageProgress(owner)
    val match=progress.lookup
    val before=page(control("Search","search")).copy(text=listOf("Explore"))
    assertFalse(match.dispatch(binding,before.copy(hasDraft=true),prompt,name,0){error("draft")})
    assertFalse(match.dispatch(binding,before,prompt,"Someone else",0){error("wrong name")})
    assertFalse(match.dispatch(binding,before.copy(app="other"),prompt,name,0){error("wrong app")})
    assertTrue(match.dispatch(binding,before,prompt,name,10){true})
    assertNull(match.echo("other",prompt,name))
    assertNull(match.echo(app.packageId,prompt+"!",name))
    assertEquals(name,match.echo(app.packageId,prompt,name))
    assertTrue(match.settling(before,prompt,20))
    assertFalse(match.settling(before.copy(lookupEcho=name),prompt,250))
    assertFalse(progress.afterPause(owner).lookup.offer(before))
    assertTrue(progress.afterPause(Any()).lookup.offer(before))
    assertFalse(match.dispatch(binding,before,prompt,name,800){error("duplicate")})
    val changed=before.copy(text=listOf("Recommended"))
    match.moved(before,Decision("scroll"),changed)
    assertFalse(match.alternatives(changed))
    match.moved(changed,Decision("scroll"),changed.copy(text=listOf("More")))
    assertTrue(match.alternatives(changed))
    match.moved(changed,Decision("tap"),changed.copy(selectedTabs=setOf("Results")))
    assertFalse(match.alternatives(changed))
  }

  @Test fun changingSearchKeyPreservesBothTheWorkAndCreator(){
    val goal="在 Player 播放 Daybreak，作者 North Wind"
    val plan=GoalPlan(listOf(GoalStep("phone",app.title,"inspect",goal)))
    val raw="""{"tool":"phone","subject":"Daybreak","by":"North Wind","playback":true,"track":true,"request":"$goal"}"""
    val item=checkNotNull(DeviceSubject.resolve(plan,raw,goal,profile,null).subject)
    val binding=checkNotNull(SearchSubject.bind(item,profile,goal,app))
    val lookup=LookupProgress()
    val media=MediaPlayback(app,item)
    val initial=page(control("Other"))
    val result=initial.copy(lookupEcho=item.name)
    assertTrue(lookup.dispatch(binding,initial,goal,item.name,1){true})
    assertFalse(lookup.retryQuery(binding,goal,result,result,2){error("loading")})
    assertFalse(lookup.settling(result,goal,3))
    for(bad in listOf(result.copy(window=77),result.copy(app="other"),result.copy(hasDraft=true),
        result.copy(hasEditor=true),result.copy(blocked=true),result.copy(lookupEcho="other"),
        result.copy(searchFeedback=SearchFeedback.LOADING),result.copy(selectedTabs=setOf("different")))){
      assertFalse(lookup.retryQuery(binding,goal,result,bad,4){error("changed scope")})
    }
    assertFalse(lookup.retryQuery(binding,goal+"!",result,result,5){error("changed request")})
    assertTrue(lookup.retryQuery(binding,goal,result,result,6){it==name})
    media.searched(binding)
    assertFalse(binding.matches(app.packageId,goal,name))
    assertNull(lookup.echo(app.packageId,goal,item.name))
    assertEquals(name,lookup.echo(app.packageId,goal,name))
    val alternative=result.copy(lookupEcho=name,text=listOf("Other results"))
    assertFalse(lookup.settling(alternative,goal,10))
    assertFalse(lookup.exhaustedRead(alternative,goal))
    assertFalse(lookup.allowReview(alternative.copy(text=listOf("Recommendations")),item.name,alternative))
    val parent=control("North Wind · Author","row",5)
    val track=control("Other · Track • North Wind","row",9)
    val choices=page(parent,track).copy(lookupEcho=name)
    assertTrue(MediaPlayback.playableRow(track))
    assertFalse(MediaPlayback.playableRow(parent))
    assertTrue(lookup.stalled(choices,choices,goal,Decision("tap",9)))
    assertFalse(lookup.stalled(choices,choices,goal,Decision("tap",5)))
    assertEquals("[5]",lookup.receipt(choices)!!.getJSONArray("leads").toString())
    assertFalse(lookup.receipt(choices)!!.getBoolean("targetVisible"))
    assertTrue(lookup.reconsider(choices,choices,goal,choices.nodes))
    assertFalse(lookup.reconsider(choices,choices,goal,choices.nodes))
    assertTrue(lookup.allowReview(alternative.copy(text=listOf(item.name)),item.name,alternative))
    assertTrue(lookup.allowReview(alternative.copy(window=99),item.name,alternative))
    assertFalse(lookup.retryQuery(binding,goal,result,result,11){error("repeat")})
    fun row(title:String,author:String,echo:String=name):ObservedPage {
      val detail="歌曲 • $author"
      val node=Control(1,"$title · $detail","ViewGroup","row_root",false,"0 10 330 115","tap",inCollection=true)
      return page(node).copy(text=listOf(title,detail),positions=listOf(ScreenLine(title,20,20,149,52),
        ScreenLine(detail,24,56,197,94)),lookupEcho=echo)
    }
    assertNull(media.single(row("Evening",name)))
    assertNull(media.single(row(item.name,"South Wind")))
    assertNull(media.single(row(item.name,name,item.name)))
    assertEquals(1,media.single(row(item.name,name))?.id)
  }

  @Test fun changingFeedCannotRestartARejectedLookupOrRepeatAnUncertainDispatch(){
    val item=target()
    val binding=checkNotNull(SearchSubject.bind(item,profile,prompt,app))
    val lookup=LookupProgress()
    val initial=page(control("Explore"))
    val after=initial.copy(lookupEcho=name)
    assertTrue(lookup.dispatch(binding,initial,prompt,name,0){true})
    assertFalse(lookup.settling(after,prompt,100))
    assertFalse(lookup.retryQuery(binding,prompt,after,after,201){false})
    assertFalse(lookup.retryQuery(binding,prompt,after,after,202){error("already attempted")})
    assertTrue(lookup.allowReview(after,name))
    assertFalse(lookup.allowReview(after.copy(text=listOf("Another recommendation")),name))
    assertTrue(lookup.allowReview(after.copy(text=listOf(name)),name))
    assertFalse(lookup.allowReview(after,name))
  }

  @Test fun retriesRequireProgressEvenIfTheReasonChanges(){
    val pending=LookupProgress()
    val start=page(control())
    assertTrue(pending.retryObservation())
    assertTrue(pending.retryObservation())
    pending.moved(start,Decision("scroll"),start.copy(text=listOf("Another feed")))
    assertFalse(pending.retryObservation())
    pending.moved(start,Decision("tap"),start.copy(window=12))
    assertTrue(pending.retryObservation())
  }

  @Test fun nativeTabPositionIsNotPartOfItsName(){
    val entry=control("搜索, 第 2 个选项卡，共 4 个选项卡","").copy(inCollection=false,role="View")
    assertTrue(VisibleNavigation.searchEntry(app.packageId,entry))
    assertTrue(VisibleNavigation.searchEntry(app.packageId,entry.copy(label="Search, tab 2 of 4")))
    assertFalse(VisibleNavigation.searchEntry(app.packageId,entry.copy(label="Search, tab 7 of 4")))
    assertFalse(VisibleNavigation.searchEntry(app.packageId,entry.copy(label=entry.label+"，添加")))
  }

  @Test fun targetAndActionMustBelongToOneNativeButton(){
    val media=request()
    val pick=control()
    val current=page(pick)
    assertEquals(1,media.single(current)?.id)
    assertFalse(VisibleNavigation.allowed(current,Decision("tap",1),"play a song"))
    assertFalse(media.allows(current,Decision("type",1)))
    assertFalse(media.allows(current,Decision("tap",2)))
    for(node in listOf(control("Play"),control("North Wind"),control("Play Daybreak by North Winds"),
      control("Replay North Wind"),control("Play all by North Wind"),control("Playlist North Wind"),
      control("Play ad by North Wind"),control("Play Daybreak by North Wind","sponsored_ad"),
      control("Play Daybreak by North Wind","adButton"),control("Play Daybreak by North Wind","play_and_subscribe"),
      control("播放 会员专享 - North Wind"),control("播放 广告 - North Wind"),control("播放 付费 - North Wind"),
      control("播放 登录 - North Wind"),control("播放 收藏 - North Wind"),control("Play Join - North Wind"),
      control("Play Confirm - North Wind"),control("Play North Wind","checkout"),control("Play North Wind","share"),
      pick.copy(role="EditText"),pick.copy(selected=true),pick.copy(kind="search"),pick.copy(kind="down"))){
      val view=page(node).copy(text=listOf(name,node.label))
      assertNull(node.toString(),media.single(view))
    }
    assertNull(media.single(current.copy(positions=emptyList())))
    assertNull(media.single(current.copy(positions=listOf(current.positions.single().copy(paired=true)))))
    assertNull(media.single(current.copy(positions=current.positions+ScreenLine("广告",140,21,166,37))))
    assertNull(media.single(current.copy(positions=current.positions+ScreenLine("Log In",140,35,170,55))))
    assertEquals(1,media.single(current.copy(positions=current.positions+ScreenLine("广告",140,130,166,160)))?.id)
    assertNull(media.single(page(pick,pick.copy(id=2))))
    val multiple=page(pick,control("Play Sunrise by North Wind",id=2))
    assertNull(media.single(multiple))
    assertTrue(media.allows(multiple,Decision("tap",2)))
  }

  @Test fun changedWindowAppTargetOrPrivatePageCannotDispatch(){
    val media=request()
    val pick=control()
    val first=page(pick)
    for(next in listOf(first.copy(blocked=true),first.copy(hasEditor=true),first.copy(hasDraft=true),
      first.copy(app="other"),first.copy(window=77),first.copy(viewport=emptyList()),
      first.copy(selectedTabs=setOf("Other")),first.copy(text=first.text+"验证码"),
      first.copy(text=first.text+"1234567890123456"),page(pick.copy(label="Buy North Wind")),
      page(pick.copy(bounds="15 20 120 70")),page(pick.copy(key="sponsored")))){
      assertEquals(PageDispatch.BLOCKED,media.dispatch(first,next,pick,500){error("no click")})
    }
    assertFalse(media.attempted)
    assertFalse(media.confirmed(page(control("Pause Daybreak by North Wind")).copy(app="other"),200))
    assertFalse(media.confirmed(page(control("Pause Daybreak by North Wind")).copy(blocked=true),200))
  }

  @Test fun oneAttemptEvenWhenSystemReportsFailureOrThrows(){
    val pick=control()
    val first=page(pick)
    for(result in listOf(true,false,null)){
      val media=request()
      var clicks=0
      val receipt=media.dispatch(first,first,pick,100){
        clicks++
        assertTrue(media.attempted)
        result?:error("lost reply")
      }
      assertEquals(if(result==true)PageDispatch.ISSUED else PageDispatch.UNKNOWN,receipt)
      assertFalse(media.confirmed(first,150))
      assertFalse(media.confirmed(page(control("Pause Daybreak by North Wind","pause")),100))
      assertFalse(media.confirmed(page(control("Pause Sunrise by North Wind")),300))
      assertFalse(media.confirmed(page(control("Pause Daybreak by East Wind")),300))
      assertFalse(media.confirmed(first.copy(text=first.text+"Now playing North Wind"),310))
      assertTrue(media.confirmed(page(control("Pause Daybreak by North Wind","pause")),400))
      assertEquals(PageDispatch.BLOCKED,media.dispatch(first,first,pick,420){clicks++;true})
      assertEquals(1,clicks)
      assertFalse(media.confirmed(page(control("Pause Daybreak by North Wind","pause")),5100))
    }
  }

  @Test fun navigationAndTheOwnedSearchActionRemainDistinctFromPlayback(){
    val search=control("Search","search").copy(kind="search",role="EditText",inCollection=false)
    val first=page(search)
    val request="Find North Wind and play one song"
    val action=Decision("type",1,name)
    val editing=SearchEdit<Any>()
    val node=Any()
    assertTrue(editing.dispatch(first,action,request,node){true})
    val results=page(search.copy(context=name,imeSearch="Search"))
    val key=editing.offer(results,request).nodes.single()
    assertEquals("tap",key.kind)
    assertFalse(MediaPlayback.transport(key))
    val tap=Decision("tap",key.id)
    assertTrue(VisibleNavigation.allowed(results,tap,request,editing.pendingSearch()))
    assertTrue(editing.dispatch(results,tap,request,node){true})
    assertFalse(editing.dispatch(results,tap,request,node){error("repeat submit")})
    assertTrue(MediaPlayback.transport(control()))
    assertTrue(MediaPlayback.transport(control("","btn_play_pause")))
    assertFalse(MediaPlayback.transport(control("Next","next")))
  }

  @Test fun existingPlayerIsNotToggledOff(){
    val media=request()
    val page=page(control("暂停：North Wind - 日出","pause"),control(id=2))
    assertTrue(media.confirmed(page,0))
    assertTrue(media.offered(page).isEmpty())
    assertFalse(media.attempted)
    assertFalse(media.confirmed(page(control("暂停","pause")).copy(text=listOf("暂停",name)),0))
  }

  @Test fun ordinaryReadAndModelDoneCannotVerifyPlayback(){
    val proof=TaskEvidence()
    val item=TaskEvidence.Item(app,"Play their song",request=prompt)
    val subject=target()
    val view=page(control()).copy(text=listOf(name,"Daybreak","Play Daybreak by North Wind"))
    proof.start(listOf(item))
    assertNull(proof.playback)
    assertFalse(proof.bindPlayback(app,null,profile))
    assertFalse(proof.bindPlayback(app,target(false),profile))
    assertFalse(proof.bindPlayback(app,subject,"other"))
    assertTrue(proof.bindPlayback(app,subject,profile))
    assertFalse(proof.bindPlayback(app,subject,profile))
    proof.observe(app,view)
    val claims=listOf(TaskEvidence.Claim(1,name))
    val done=Decision("done",value="Playing",checks=claims)
    proof.acceptDecision(app,view,view,done)
    proof.accept(app,view,view,claims)
    assertFalse(proof.acceptExcerpt(app,view,view,done.copy(reason=LocalPageRead.EXCERPT)))
    assertFalse(proof.verifyPlayback(app,view,5))
    assertEquals(listOf(1),proof.review(done.value).missing)
    assertEquals(0,proof.count)
    assertTrue(proof.verifyPlayback(app,page(control("Pause Daybreak by North Wind","pause")),9))
    assertEquals(1,proof.count)
    assertTrue(proof.remaining.isEmpty())
    proof.start(listOf(item,item))
    assertNull(proof.playback)
    assertFalse(proof.bindPlayback(app,subject,profile))
    proof.start(listOf(item.copy(opening=true)))
    assertFalse(proof.bindPlayback(app,subject,profile))
    proof.start(listOf(item.copy(request=prompt+"，算了")))
    assertFalse(proof.bindPlayback(app,subject,profile))
    proof.start(listOf(item))
    proof.observe(app,view)
    assertFalse(proof.bindPlayback(app,subject,profile))
  }
}
