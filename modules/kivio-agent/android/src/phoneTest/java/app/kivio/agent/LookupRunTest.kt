package app.kivio.agent

import app.kivio.agent.LookupRun.Action
import org.junit.Assert.*
import org.junit.Test

class LookupRunTest{
  // Fictional, unrelated package. No intent, model, network or real contacts.
  private val app=TargetApp("example.address","园地")
  private val target=LookupTarget("contact","小笨")
  private fun roman(s:String)=when(s){
    "小","肖"->"xiao"
    "苯","本","笨","奔"->"ben"
    "小苯","小笨","小本","肖奔"->"xiaoben"
    "小明"->"xiaoming"
    "松木计划","松木计画"->"songmujihua"
    "季度报表"->"jidubaobiao"
    else->s.lowercase()
  }
  private fun session(type:LookupTarget=target)=LookupRun(app,type,::roman)
  private fun button(id:Int,name:String,detail:String="",section:String="",kind:String="tap",context:String="")=
    Control(id,name,"TextView","",false,"0 ${id*44} 88 ${id*44+44}",kind,context,
      title=name,detail=detail,section=section)
  private fun page(vararg controls:Control)=ObservedPage(app.packageId,8,controls.toList(),emptyList())
  private val home=page(button(1,"搜索"),button(2,"Contacts"),button(3,"小明","小笨给我发的"))
  private val index=page(button(1,"搜索"),button(2,"A"),button(3,"X"),button(4,"Y"),button(5,"小明","小笨给我发的"))
  private val book=index.copy(nodes=index.nodes+listOf(button(6,"小本","同事"),button(7,"小笨","群聊","other")))
  private val chat=page().copy(window=9,hasEditor=true,headings=setOf("小本"),text=listOf("小本","下午见"))
  private val blank=page(button(2,"搜索",kind="search"))
  private fun search(text:String)=page(button(2,"搜索",kind="search",context=text))
  private fun LookupRun.settle(p:ObservedPage):Action{
    repeat(15){val next=next(p);if(next!=Action.Wait)return next}
    fail("No bounded result")
    return Action.Wait
  }
  private fun LookupRun.atX(){
    val contact=settle(home) as Action.Use
    assertEquals(Decision("tap",2),contact.decision)
    assertEquals(Decision("tap",3),(settle(index) as Action.Use).decision)
  }
  @Test fun aMismatchedDetailRetiresOnlyItsRowAndKeepsTheOriginalTarget(){
    val file="季报.pdf"
    val listing=page(button(1,file,"缓存"),button(2,"搜索"))
    val wrong=page(button(8,"返回")).copy(window=9,headings=setOf("年报.pdf"))
    fun opened():LookupRun=session(LookupTarget("file",file)).also{
      assertEquals(1,(it.settle(listing) as Action.Use).decision.id)
    }
    val run=opened()
    assertEquals(8,(run.settle(wrong) as Action.Use).decision.id)
    val reordered=page(button(4,file,"缓存"),button(5,file,"已归档"))
    assertEquals(5,(run.settle(reordered) as Action.Use).decision.id)
    assertEquals(Action.Read,run.settle(wrong.copy(headings=setOf(file))))
    assertEquals(file,run.wanted)
    val retry=opened()
    assertTrue(retry.settle(wrong) is Action.Use)
    assertEquals(2,(retry.settle(listing) as Action.Use).decision.id)
    for(p in listOf(wrong.copy(hasDraft=true),wrong.copy(hasEditor=true),wrong.copy(blocked=true),
        wrong.copy(app="other"),wrong.copy(nodes=listOf(button(2,"返回"),button(3,"返回"))))){
      assertFalse((opened().settle(p) as Action.Stop).needsName)
    }
    val stuck=opened()
    assertTrue(stuck.settle(wrong) is Action.Use)
    assertFalse((stuck.settle(wrong) as Action.Stop).needsName)
  }

  @Test fun localLookupRanksExistingFormsFromTheActualEditorNotTheUsersWords(){
    val run=session()
    val first=page(button(2,"可用首字母搜索",kind="search"))
    assertEquals("小笨",(run.settle(first) as Action.Use).decision.value)
    val initials=run.settle(search("小笨")) as Action.Use
    assertEquals("xb",initials.decision.value)
    assertEquals("按首字母查找",initials.title)
    assertEquals("xiaoben",(run.settle(search("xb")) as Action.Use).decision.value)
    assertEquals(Action.Ask,run.settle(search("xiaoben")))
    assertNull(run.approvedIdentity)
  }
  @Test fun plannerOwnsIntentAndNameMustBeQuoted(){
    val raw="""{"tool":"phone","target":"园地","value":"inspect","objective":"查看资料","lookup":{"kind":"contact","name":"小笨"}}"""
    val plan=GoalPlan.decode(raw)
    assertEquals(target,GoalPlan.decode(plan.encode()).device.single().lookup)
    val prompt="在园地看看小笨"
    assertEquals(target,TaskRouter.resolve(plan.device,listOf(app),prompt).single().lookup)
    assertEquals(target,OnScreenGoal.resolve(plan,listOf(app),prompt,true)!!.single().lookup)
    assertTrue(TaskRouter.resolve(plan.device,listOf(app),"园地看看小明").isEmpty())
    assertNull(OnScreenGoal.resolve(plan,listOf(app),"园地看看小明",true))
    for(bad in listOf(raw.replace("inspect","open").replace("phone","open"),raw.replace("小笨","  "),raw.replace("contact","shell")))
      assertTrue(runCatching{GoalPlan.decode(bad)}.isFailure)
  }
  @Test fun namesAreNeverAKeywordOrSubtitleGuess(){
    val e=NameEvidence("小笨",::roman)
    assertEquals(listOf("小笨","xiaoben","xb"),e.queries)
    assertEquals("X",e.section)
    assertEquals(NameEvidence.Match.EXACT,e.match("小笨"))
    assertEquals(NameEvidence.Match.SOUND,e.match("肖奔"))
    assertEquals(NameEvidence.Match.SOUND,e.match("小本"))
    assertEquals(NameEvidence.Match.NONE,e.match("小明"))
    assertEquals(NameEvidence.Match.NONE,e.match("有人提到了小笨"))
    assertEquals(NameEvidence.Match.NONE,NameEvidence("Record11",::roman).match("Record12"))
    assertEquals(NameEvidence.Match.NONE,NameEvidence("报告.pdf",::roman,true).match("报告.exe"))
    assertEquals("小本" to "读书会",LookupRun.row(listOf("小本 读书会 13:29"),listOf("小","小本","读书会","13:29")))
    assertEquals("阿甲" to "小笨",LookupRun.row(emptyList(),listOf("阿甲","小笨")))
  }
  @Test fun indexBeforeRomanizationNeverOpensNamesakeGroup(){
    val run=session()
    run.atX()
    assertEquals(Action.Ask,run.settle(book))
    assertEquals(listOf(FriendChoice("小本","同事")),run.choices)
    assertFalse(run.select(1,null))
    assertTrue(run.select(0,null))
    assertFalse(run.select(0,null))
    assertEquals(Decision("tap",6),(run.next(book) as Action.Use).decision)
    assertEquals(Action.Read,run.settle(chat))
    assertTrue(run.valid(chat))
    assertFalse(run.valid(chat.copy(window=16)))
    assertFalse(run.valid(chat.copy(headings=setOf("小明"))))
    assertEquals(run.choices.single(),run.approvedIdentity)
  }
  @Test fun locateOnlySummarizesAmbiguityWithoutOpeningADetail(){
    val run=session(target.copy(locate=true))
    run.atX()
    val two=book.copy(nodes=book.nodes+button(8,"肖奔","同学"))
    assertEquals(Action.Ask,run.settle(two))
    val answer=run.directoryResult(false)
    assertTrue(answer.contains("园地") && answer.contains("小本 · 同事") && answer.contains("肖奔 · 同学"))
    assertFalse(answer.contains("群聊"))
    assertNull(run.approvedIdentity)
    assertFalse(run.verified)
    assertEquals(Action.Ask,run.next(two))
  }
  @Test fun identityIsBoundAtEveryTransition(){
    val run=session()
    run.atX()
    val two=book.copy(nodes=book.nodes+button(8,"肖奔","同学"))
    assertEquals(Action.Ask,run.settle(two))
    assertEquals(2,run.choices.size)
    assertTrue(run.select(1,null))
    assertTrue(run.next(two.copy(nodes=two.nodes.reversed())) is Action.Stop)
    val other=session()
    other.atX()
    assertEquals(Action.Ask,other.settle(book))
    other.select(0,null)
    other.next(book)
    assertTrue(other.settle(chat.copy(headings=setOf("小明"))) is Action.Stop)
    assertNull(other.approvedIdentity)
  }
  @Test fun exactDoesNotAskAndDuplicateRequiresAPick(){
    val hit=button(8,"小笨","跑团")
    val exact=book.copy(nodes=book.nodes+hit)
    val run=session()
    run.atX()
    assertEquals(8,(run.settle(exact) as Action.Use).decision.id)
    val other=session()
    other.atX()
    assertEquals(Action.Ask,other.settle(exact.copy(nodes=exact.nodes+hit.copy(id=9,detail="项目"))))
    assertEquals(listOf("跑团","项目"),other.choices.map{it.detail})
    val ambiguous=session()
    ambiguous.atX()
    assertEquals(Action.Ask,ambiguous.settle(exact.copy(nodes=exact.nodes+hit.copy(id=9))))
    assertTrue(ambiguous.choices.isEmpty())
  }
  @Test fun onlyOwnSearchFieldMayBeRefined(){
    val run=session()
    run.atX()
    assertEquals(1,(run.settle(index) as Action.Use).decision.id)
    assertEquals("小笨",(run.settle(blank) as Action.Use).decision.value)
    assertEquals("xiaoben",(run.settle(search("小笨")) as Action.Use).decision.value)
    assertEquals("xb",(run.settle(search("xiaoben")) as Action.Use).decision.value)
    val empty=search("xb")
    assertEquals(Action.Ask,run.settle(empty))
    assertTrue(run.choices.isEmpty())
    assertTrue(run.select(-2,"小本"))
    assertEquals("小本",(run.settle(empty) as Action.Use).decision.value)
    assertTrue(run.settle(search("已有内容")) is Action.Stop)
    assertTrue(session().settle(search("小笨")) is Action.Stop)
    assertTrue(session().settle(home.copy(blocked=true)) is Action.Stop)
    assertTrue(session().settle(chat.copy(hasDraft=true)) is Action.Stop)
    val shifted=session()
    shifted.settle(blank)
    assertTrue(shifted.settle(search("小笨").copy(window=22)) is Action.Stop)
  }
  @Test fun replacementIsBoundToOurFieldEvenAsTheOldResultIsRecycled(){
    val run=session()
    val old=button(4,"肖奔","旧分组","people")
    val prior=search("小笨").let{it.copy(nodes=it.nodes+old)}
    assertEquals("小笨",(run.settle(blank) as Action.Use).decision.value)
    assertEquals(Action.Ask,run.settle(prior))
    assertFalse(run.select(-2,"备注叫小本或者小苯"))
    assertTrue(run.select(-2,"备注叫小本"))
    assertEquals("小本",(run.settle(search("小笨")) as Action.Use).decision.value)
    assertEquals("小本",run.memoryTarget.name)
    assertSame(target,run.target)
    val next=search("小本")
    val echo=next.copy(nodes=next.nodes+old.copy(id=6))
    repeat(4){assertEquals(Action.Wait,run.next(echo))}
    val hit=next.copy(nodes=next.nodes+button(7,"小本","同学","people"))
    assertEquals(Action.Wait,run.next(hit))
    assertEquals(Action.Ask,run.settle(next))
    assertEquals(ContactRefresh.CHANGED,run.refresh)
    assertTrue(run.choices.isEmpty())
    assertTrue(run.select(0,null))
    assertEquals(Action.Ask,run.settle(hit))
    assertNull(run.refresh)
    assertEquals(listOf(FriendChoice("小本","同学")),run.choices)
    assertTrue(run.select(0,null))
    assertEquals(Decision("tap",7),(run.next(hit) as Action.Use).decision)
    assertEquals(Action.Read,run.settle(chat))
    assertEquals(FriendChoice("小本","同学"),run.approvedIdentity)
  }
  @Test fun aRecheckCannotWriteOrOpenOnAChangedSearchField(){
    val original=search("小笨")
    for(other in listOf(original.copy(window=12),search("我正在打字"),original.copy(hasDraft=true),
        original.copy(nodes=original.nodes.map{it.copy(bounds="0 0 88 44")}))){
      val run=session()
      run.settle(blank)
      assertEquals(Action.Wait,run.next(original.copy(nodes=original.nodes+button(6,"小本","组员","people"))))
      assertEquals(Action.Ask,run.settle(original))
      assertEquals(ContactRefresh.CHANGED,run.refresh)
      assertTrue(run.select(0,null))
      assertTrue(run.next(other) is Action.Stop)
      assertNull(run.approvedIdentity)
    }
  }
  @Test fun sharedPathFindsFilesAndItemsWithoutOpeningArbitraryFiles(){
    val found=session(LookupTarget("file","季度报表.pdf",true))
    val row=button(1,"季度报表.pdf","文档")
    val result=found.settle(page(row,button(2,"季度报表.exe","应用"))) as Action.Located
    assertTrue(result.text.contains("季度报表.pdf"))
    val item=session(LookupTarget("item","松木计划"))
    val listing=page(button(1,"松木计画","讨论板"))
    assertEquals(Action.Ask,item.settle(listing))
    assertTrue(item.select(0,null))
    assertEquals(1,(item.next(listing) as Action.Use).decision.id)
    assertNull(item.approvedIdentity)
    assertEquals(Action.Read,item.settle(page().copy(headings=setOf("松木计画"))))
    assertEquals(FriendChoice("松木计画","讨论板"),item.approvedIdentity)
    val file=LookupTarget("file","季度报表.pdf",true)
    assertNotEquals(file.memoryKey("example.one"),file.copy(kind="item").memoryKey("example.one"))
    assertNotEquals(file.memoryKey("example.one"),file.memoryKey("example.two"))
    val chooseFile=session(file)
    val versions=page(row,button(2,"季度报表.pdf","往期"))
    assertEquals(Action.Ask,chooseFile.settle(versions))
    assertTrue(chooseFile.select(1,null))
    assertNull(chooseFile.approvedIdentity)
    assertTrue(chooseFile.next(versions) is Action.Located)
    assertEquals(FriendChoice("季度报表.pdf","往期"),chooseFile.approvedIdentity)
    assertFalse(chooseFile.verified)
  }
  @Test fun aContactListCannotBeEvidenceForAnUnreadConversation(){
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,"查看消息",lookup=target)))
    val run=session()
    proof.observe(app,chat)
    val msg=listOf(TaskEvidence.Claim(1,"下午见"))
    proof.accept(app,chat,chat,msg)
    assertEquals(0,proof.count)
    run.atX();run.settle(book);run.select(0,null);run.next(book);run.settle(chat)
    assertTrue(proof.bindLookup(run,chat))
    proof.accept(app,chat,chat.copy(headings=setOf("小笨")),msg)
    proof.accept(app,chat,chat,listOf(TaskEvidence.Claim(1,"小本")))
    assertEquals(0,proof.count)
    proof.accept(app,chat,chat,msg)
    assertEquals(1,proof.count)
  }
  @Test fun eachNamedResultMustProveItsOwnStep(){
    val one=LookupTarget("contact","小本")
    val two=LookupTarget("contact","肖奔")
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,"查第一条",lookup=one),TaskEvidence.Item(app,"查第二条",lookup=two)))
    val member=session(one)
    proof.observe(app,chat)
    assertEquals(Action.Read,member.settle(chat))
    assertTrue(proof.bindLookup(member,chat))
    val checked=Decision("done",value="下午见",checks=listOf(TaskEvidence.Claim(1,"下午见")))
    assertFalse(proof.acceptLookup(app,chat,chat.copy(text=listOf("晚上见")),checked))
    assertFalse(proof.acceptLookup(app,chat,chat,checked.copy(checks=checked.checks+TaskEvidence.Claim(1,"不存在"))))
    assertFalse(proof.acceptLookup(app,chat,chat,checked.copy(checks=listOf(TaskEvidence.Claim(2,"下午见")))))
    assertFalse(proof.acceptLookup(app,chat,chat.copy(readingRows=listOf(listOf("我","下午见"))),checked))
    assertTrue(proof.acceptLookup(app,chat,chat,checked))
    assertNull(proof.directResult())
    val other=chat.copy(headings=setOf("肖奔"),text=listOf("肖奔","下午见"))
    val next=session(two)
    assertEquals(Action.Read,next.settle(other))
    assertTrue(proof.bindLookup(next,other))
    assertEquals("查第二条",proof.readGoal(app,"原来有两个要求"))
    assertEquals(2,proof.requirements(listOf(app),app).getJSONObject(0).getInt("step"))
    assertFalse(proof.acceptLookup(app,chat,chat,checked))
    assertTrue(proof.acceptLookup(app,other,other,checked.copy(checks=listOf(TaskEvidence.Claim(2,"下午见")))))
    val result=proof.directResult()!!
    assertTrue(result.contains("小本"))
    assertTrue(result.contains("肖奔"))
  }
}
