package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** The model exchange is simulated. Each decision goes through the real
 * production wire parser, options, history and evidence gates. */
class ReplanningTest {
  private val files=TargetApp("com.android.documentsui","Files")
  private val clock=TargetApp("com.android.deskclock","Clock")
  private val social=TargetApp("com.twitter.android","X")
  private val publicGoal="帮我看看ardia更新到什么版本了，网上搜一下，还有x上找一下"
  private val more=Control(3,"More","Button","menu",false,"10 20 100 150","tap")
  private val search=Control(4,"Search","EditText","search",false,"10 30 100 200","search")
  private val appPage=ObservedPage(files.packageId,22,listOf(more),listOf("Files"))
  private val field=ObservedPage(social.packageId,45,listOf(search),listOf("Search"))
  private val profile=JSONObject().put("model","fixture")
  private class Exchange(private val answer:String){
    lateinit var state:JSONObject
    lateinit var policy:String
    val planner=AgentPlanner{body->
      val messages=body.getJSONArray("messages")
      state=JSONObject(messages.getJSONObject(1).getString("content"))
      policy=messages.getJSONObject(0).getString("content")
      JSONObject().put("choices",JSONArray().put(JSONObject().put("message",JSONObject().put("content",answer))))
    }
  }
  private fun choose(exchange:Exchange,trail:PageProgress,here:ObservedPage=appPage,app:TargetApp=files,
                     goal:String="Find a PDF",foreground:Boolean=false,canLook:Boolean=false)=
    exchange.planner.decide(profile,goal,listOf(app),app,here,emptyList(),canLook,null,
      foreground=foreground,trail=trail)

  @Test fun aReplyWithEvidenceAllowsOneFreshReviewButDoesNotStandInForPermissionOrANewAnswer(){
    val trail=PageProgress().apply{
      clarification=JSONObject().put("step",1).put("question","Use the saved folder?").put("reply","Yes")
    }
    fun ask(reason:String?,question:String="Use the saved folder?",step:Int=1):Decision{
      val raw=JSONObject().put("type","ask").put("reason",reason).put("value",question)
      val exchange=Exchange(raw.toString())
      return exchange.planner.decide(profile,"Find a PDF",listOf(files),files,appPage,
        emptyList(),false,null,references=listOf(TaskEvidence.Claim(step,"sample.pdf")),trail=trail)
    }
    for(reason in listOf("auth","restricted","unexpected"))assertFalse(trail.reconsider(ask(reason)))
    assertFalse(trail.reconsider(ask("user","Which file?")))
    assertFalse(trail.reconsider(ask(null,step=2)))
    assertEquals(PageProgress.REVISIT,ask("user").reason)
    assertFalse(trail.answeredAgain(ask(null)))
    assertTrue(trail.reconsider(ask(null)))
    assertFalse(trail.reconsider(ask(null)))
    assertTrue(trail.answeredAgain(ask(null)))
    assertFalse(trail.answeredAgain(ask("auth")))
    assertFalse(trail.answeredAgain(ask(null,"Which file?")))
    trail.clear()
    assertFalse(trail.reconsider(ask(null)))
  }

  @Test fun invalidProposalsGiveOneCorrectionOnTheFreshPageWithoutReplayingAnything(){
    for(foreground in listOf(false,true)){
      for(raw in listOf("not json SECRET", "{}","""{"type":"select","id":3}""","""{"type":"tap","id":404}""",
          """{"type":"scroll","id":3}""","""{"type":"open","id":1}""",
          """{"type":"done","value":""}""")){
        val trail=PageProgress()
        val failure=runCatching{choose(Exchange(raw),trail,foreground=foreground)}.exceptionOrNull()
        assertTrue(raw,trail.repair(failure))
        assertFalse(trail.repair(failure))
        val updated=appPage.copy(nodes=listOf(more.copy(id=87)))
        val second=Exchange("""{"type":"tap","id":87}""")
        val step=choose(second,trail,updated,foreground=foreground)
        assertEquals(Decision("tap",87),step)
        val past=second.state.getJSONArray("pastPages")
        assertEquals(1,past.length())
        assertTrue(past.getJSONObject(0).getBoolean("unresolved"))
        assertTrue(past.toString().contains("not executed"))
        assertFalse(past.toString().contains("SECRET") || past.toString().contains("404"))
        assertTrue(past.toString().length<180)
        assertEquals(87,second.state.getJSONArray("controls").getJSONObject(0).getInt("id"))
        trail.progressed(step)
        assertFalse(JSONObject().also{trail.include(it)}.toString().contains("unresolved"))
        assertTrue(trail.repair(failure))
      }
    }
  }

  @Test fun noPolicyOrServiceFailureCanAskForAnAutomaticCorrection(){
    val trail=PageProgress()
    val unsafe=appPage.copy(nodes=listOf(more.copy(label="Delete")))
    for((raw,page) in listOf(
      """{"type":"look"}""" to appPage, """{"type":"shell","value":"x"}""" to appPage,
      """{"type":"tap","id":3}""" to unsafe, """{"type":"tap","id":3}""" to appPage.copy(blocked=true),
      """{"type":"type","id":4,"value":"other"}""" to appPage.copy(nodes=listOf(search)))){
      val error=runCatching{choose(Exchange(raw),trail,page)}.exceptionOrNull()
      assertNotNull(error)
      assertFalse(trail.repair(error))
    }
    for(status in listOf(401,403,429,503)){
      assertFalse(trail.repair(DecisionError("fixture","service",status)))
    }
    assertFalse(trail.repair(IllegalStateException("cancelled")))
    assertFalse(trail.repair(null))
    assertEquals(0,JSONObject().also{trail.include(it)}.length())
  }

  @Test fun missingDetailsReconsiderCurrentNavigationOnceWithoutChoosingForTheModel(){
    val app=TargetApp("example.reader","Reader")
    val page=ObservedPage(app.packageId,22,listOf(more.copy(label="Search",key="search")),listOf("Home"))
    val goal="Find the release notes"
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(app,goal)));observe(app,page)}
    for(main in listOf(true,false)){
      val trail=PageProgress()
      fun decide(x:Exchange,p:ObservedPage=page)=x.planner.decide(profile,goal,listOf(app),app,p,emptyList(),false,null,
        foreground=main,trail=trail,requirements=proof.requirements(listOf(app)))
      val gap="当前页面没有该地点的可用详情入口，因此无法核实"
      fun ask(reason:String="user",text:String=gap)=Exchange("""{"type":"ask","reason":"$reason","value":"$text"}""")
      for(r in listOf("auth","restricted","other"))assertFalse(trail.reconsider(decide(ask(r))))
      assertFalse(trail.reconsider(decide(ask(text=gap+"，请提供用户名"))))
      assertFalse(trail.reconsider(decide(ask(),page.copy(nodes=emptyList()))))
      assertTrue(trail.reconsider(decide(ask())))
      val next=ask()
      assertFalse(trail.reconsider(decide(next,page.copy(text=listOf("New banner"),nodes=listOf(page.nodes.single().copy(id=76))))))
      assertEquals("[76]",next.state.getJSONArray("readOptions").toString())
      assertEquals(AgentContext.MAX_REPLANS-1,next.state.getInt("replansLeft"))
    }
  }

  @Test fun onlyAnExplicitEvidenceGapWithAnAvailableOptionCanBeReconsidered(){
    val gap="""{"type":"ask","reason":"not_found","value":"Where else should I look?"}"""
    for(foreground in listOf(true,false)){
      val trail=PageProgress()
      for(raw in listOf("""{"type":"ask","value":"Which account?"}""",
        """{"type":"ask","reason":"auth","value":"Sign in"}""",
        """{"type":"ask","value":"没有读到，请提供用户名"}""")){
        assertFalse(trail.reconsider(choose(Exchange(raw),trail,foreground=foreground)))
      }
      val empty=appPage.copy(nodes=emptyList())
      for(page in listOf(empty,appPage.copy(hasDraft=true),appPage.copy(hasEditor=true),
        appPage.copy(nodes=listOf(more.copy(label="Allow"))))){
        assertFalse(trail.reconsider(choose(Exchange(gap),trail,page,foreground=foreground)))
      }
      val first=choose(Exchange(gap),trail,foreground=foreground)
      assertTrue(trail.reconsider(first))
      assertFalse(trail.reconsider(first))
      val next=Exchange("""{"type":"tap","id":3}""")
      val action=choose(next,trail,foreground=foreground)
      val record=next.state.getJSONArray("pastPages")
      assertTrue(record.getJSONObject(record.length()-1).getBoolean("unresolved"))
      assertFalse("Where else" in record.toString())
      trail.progressed(action)
      assertTrue(trail.reconsider(choose(Exchange(gap),trail,empty,foreground=foreground,canLook=true)))
      repeat(AgentContext.MAX_REPLANS-2){
        trail.progressed(action)
        assertTrue(trail.reconsider(first))
      }
      trail.progressed(action)
      assertFalse(trail.reconsider(first))
    }
  }

  @Test fun changedRoutesAreReplannedWithoutReplayingTheSameFailureOrResettingTheBudget(){
    for(main in listOf(true,false)){
      val trail=PageProgress()
      val gap="""{"type":"ask","reason":"not_found","value":"give up"}"""
      val first=Exchange(gap)
      assertTrue(trail.reconsider(choose(first,trail,foreground=main)))
      assertTrue(first.state.has("clock"))
      val renumbered=appPage.copy(nodes=appPage.nodes.map{it.copy(id=it.id+90)})
      assertFalse(trail.reconsider(choose(Exchange(gap),trail,renumbered,foreground=main)))
      val update=Exchange(gap)
      val changed=appPage.copy(nodes=listOf(more.copy(id=42,label="Other files")))
      assertTrue(trail.reconsider(choose(update,trail,changed,foreground=main)))
      assertEquals(AgentContext.MAX_REPLANS-1,update.state.getInt("replansLeft"))
      assertTrue(trail.waitMiss())
      assertFalse(trail.waitMiss())
      assertTrue(trail.repair(PageProgress.Rejected(PageProgress.Issue.FORMAT)))
      assertTrue(trail.repair(PageProgress.Rejected(PageProgress.Issue.TARGET)))
      assertFalse(trail.repair(PageProgress.Rejected(PageProgress.Issue.TARGET)))
      val other=trail.anotherPage()
      val out=JSONObject().also(other::include)
      assertEquals(AgentContext.MAX_REPLANS-5,out.getInt("replansLeft"))
      assertFalse(out.has("pastPages"))
      repeat(AgentContext.MAX_REPLANS-5){assertTrue(other.inconclusive(listOf(1)))}
      assertFalse(other.inconclusive(listOf(1)))
      assertFalse(other.repair(PageProgress.Rejected(PageProgress.Issue.QUERY)))
    }
  }

  @Test fun mixedFailuresShareOneTaskAllowanceAcrossPagesPausesAndNormalActions(){
    val budget=PageProgress.Retries()
    val owner=Any()
    val first=PageProgress(owner,budget)
    assertTrue(first.retry()) // a stale observation
    assertTrue(first.searchMiss())
    assertTrue(first.returnMiss())
    val next=first.anotherPage().afterPause(owner)
    assertTrue(next.appSearchMiss())
    assertTrue(next.repair(PageProgress.Rejected(PageProgress.Issue.FORMAT)))
    repeat(16){next.progressed(Decision("tap",more.id))}
    val anotherReader=PageProgress(Any(),budget)
    assertEquals(AgentContext.MAX_REPLANS-5,budget.left)
    repeat(AgentContext.MAX_REPLANS-5){assertTrue(anotherReader.inconclusive(listOf(1)))}
    assertFalse(first.retry())
    assertFalse(next.searchMiss())
    assertFalse(next.returnMiss())
    assertFalse(anotherReader.appSearchMiss())
    assertFalse(next.afterPause(owner).retry())
    assertEquals(0,JSONObject().also(next::include).getInt("replansLeft"))
    // The cap applies only to automatic retries. Normal progress remains valid.
    assertEquals(Decision("tap",3),choose(Exchange("""{"type":"tap","id":3}"""),next))
    assertEquals(0,budget.left)
    assertTrue(PageProgress().retry())
  }

  @Test fun anOccupiedPublicFieldNeverGrantsAWriteOrLeaksItsValueIntoCorrections(){
    for(main in listOf(false,true)){
      val trail=PageProgress()
      val occupied=field.copy(nodes=listOf(search.copy(context="other text")))
      val raw="""{"type":"type","id":4,"value":"Ardia update"}"""
      val error=runCatching{choose(Exchange(raw),trail,occupied,social,publicGoal,main)}.exceptionOrNull()
      assertEquals(PageProgress.Issue.EDITOR,(error as PageProgress.Rejected).issue)
      assertTrue(trail.repair(error))
      assertFalse(trail.tried("Ardia update"))
      val fresh=Exchange(raw)
      assertEquals(Decision("type",4,"Ardia update"),choose(fresh,trail,field,social,publicGoal,main))
      val records=fresh.state.getJSONArray("pastPages").toString()
      assertTrue("do not overwrite" in records)
      assertFalse("other text" in records)
    }
  }

  @Test fun anUnverifiedDoneMustAcquireEvidenceBeforeCompletion(){
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(files,"Find a PDF")))}
    proof.observe(files,appPage)
    val trail=PageProgress()
    val wrong=choose(Exchange("""{"type":"done","value":"found","checks":[{"step":1,"quote":"absent"}]}"""),trail)
    proof.accept(files,appPage,appPage,wrong.checks)
    val review=proof.review(wrong.value)
    assertEquals(listOf(1),review.missing)
    assertTrue(review.retry)
    assertEquals(0,proof.count)
    trail.inconclusive(review.missing)
    val next=Exchange("""{"type":"tap","id":3}""")
    val action=choose(next,trail)
    val failed=next.state.getJSONArray("pastPages").getJSONObject(0)
    assertTrue(failed.getString("step").contains("not verified for steps 1"))
    assertTrue(failed.getBoolean("unresolved"))
    trail.progressed(action)
    val found=appPage.copy(text=listOf("Schedule.pdf"))
    val verified=choose(Exchange("""{"type":"done","value":"Schedule.pdf","checks":[{"step":1,"quote":"Schedule.pdf"}]}"""),trail,found)
    proof.accept(files,found,found,verified.checks)
    assertTrue(proof.review(verified.value).missing.isEmpty())
    assertEquals(1,proof.count)
  }

  @Test fun recoverOnlyTheUnverifiedAppAndUseOneExistingReceiptFirst(){
    val proof=TaskEvidence()
    val second=ObservedPage(clock.packageId,31,emptyList(),listOf("Alarm 08:42"))
    for(offer in listOf(false,true)){
      proof.start(listOf(TaskEvidence.Item(files,"Read downloads"),TaskEvidence.Item(clock,"Read alarm")))
      proof.observe(files,appPage)
      val pending=proof.review()
      assertEquals(clock,proof.recoveryApp(files,pending,emptyList()))
      proof.observe(clock,second)
      proof.accept(clock,second,second,listOf(TaskEvidence.Claim(2,"Alarm 08:42")))
      val gap=proof.review()
      assertEquals(listOf(1),gap.missing)
      assertNull(gap.pending)
      assertNull(proof.recoveryApp(files,gap,emptyList()))
      val refs=if(offer)listOf(TaskEvidence.Claim(1,"Report.pdf",1)) else emptyList()
      assertEquals(if(offer)null else files,proof.recoveryApp(clock,gap,refs))
      assertEquals(files,proof.recoveryApp(clock,proof.review(),refs))
      assertNull(proof.recoveryApp(clock,proof.review(),refs))
      assertEquals(1,proof.count)
      val updated=appPage.copy(text=listOf("Report.pdf"))
      proof.accept(files,updated,updated,listOf(TaskEvidence.Claim(1,"Report.pdf")))
      assertTrue(proof.review().missing.isEmpty())
      assertNull(proof.recoveryApp(clock,gap,refs))
    }
  }

  @Test fun sameImageIsDeduplicatedOnlyAfterAResponseAndUntilProgress(){
    val trail=PageProgress()
    val input=byteArrayOf(1,2,3)
    val hash=trail.fingerprint(input)
    assertFalse(trail.seenImage(hash))
    trail.answeredImage(hash)
    hash.fill(0)
    assertTrue(trail.seenImage(trail.fingerprint(input)))
    assertFalse(trail.seenImage(trail.fingerprint(input+4.toByte())))
    trail.inconclusive(listOf(1))
    assertTrue(trail.seenImage(trail.fingerprint(input)))
    trail.progressed(Decision("scroll",3))
    assertFalse(trail.seenImage(trail.fingerprint(input)))
  }

  @Test fun publicSearchUsesOnlyConfirmedQueriesAndTakesAnAlternativeOnTheNextPage(){
    for(foreground in listOf(true,false)){
      val trail=PageProgress()
      fun type(query:String)=Exchange("""{"type":"type","id":4,"value":"$query"}""")
      fun propose(exchange:Exchange)=choose(exchange,trail,field,social,publicGoal,foreground)
      val original=type("ardia")
      val first=propose(original)
      assertTrue(original.state.getBoolean("publicSearch"))
      assertFalse(original.state.has("triedQueries"))
      assertFalse(trail.tried("ardia"))
      trail.discarded(first)
      assertFalse(trail.tried("ardia"))
      trail.progressed(propose(type("ardia")))
      assertTrue(trail.tried("ARDIA"))
      trail.searchMiss()
      val alternative=type("Ardia update lang:en")
      assertEquals("Ardia update lang:en",propose(alternative).value)
      assertTrue("lang:" in alternative.policy)
      assertEquals("ardia",alternative.state.getJSONArray("triedQueries").getString(0))
      assertTrue("no new result" in alternative.state.getJSONArray("pastPages").toString())
      assertTrue(trail.repair(runCatching{propose(type("ARDIA"))}.exceptionOrNull()))
      val revised=type("Ardia 更新")
      val accepted=propose(revised)
      assertTrue("query already tried" in revised.state.getJSONArray("pastPages").toString())
      trail.progressed(accepted)
      assertTrue(trail.tried("Ardia 更新"))
      assertFalse(JSONObject().also{trail.include(it)}.has("triedQueries"))
      trail.clear()
      assertFalse(trail.tried("Ardia 更新"))
      assertFalse(trail.tried("ardia"))
    }
  }

  @Test fun publicSearchCannotGrantFreeInputToOtherEditorsOrAReplacementAccount(){
    for((app,page) in listOf(files to field.copy(app=files.packageId), social to field.copy(hasEditor=true),
      social to field.copy(hasDraft=true),social to field.copy(nodes=listOf(search.copy(inCollection=true))),
      social to field.copy(nodes=listOf(search,search.copy(id=5))))){
      val request=Exchange("""{"type":"type","id":4,"value":"Ardia update"}""")
      assertTrue(runCatching{choose(request,PageProgress(),page,app,publicGoal)}.isFailure)
    }
    for(value in listOf("otherapp release","Ardia password 123456789")){
      val request=Exchange("""{"type":"type","id":4,"value":"$value"}""")
      assertTrue(runCatching{choose(request,PageProgress(),field,social,publicGoal)}.isFailure)
    }
  }

  @Test fun aRelatedPublicSearchCanUseAnUnquotedTermOnBothDisplays(){
    for(foreground in listOf(false,true)){
      val raw="""{"type":"type","id":4,"value":"Ardia update"}"""
      val next=choose(Exchange(raw),PageProgress(),field,social,publicGoal,foreground)
      assertEquals(Decision("type",4,"Ardia update"),next)
    }
  }

  @Test fun searchMissThenNewTermThenVersionMustUseSeparateObservations(){
    val proof=TaskEvidence().apply{start(listOf(TaskEvidence.Item(social,publicGoal)))}
    val edits=SearchEdit<Any>()
    val editor=Any()
    val loop=LoopWatch()
    val trail=PageProgress()
    val actions=mutableListOf<String>()
    var now=field
    fun next(raw:String):Decision{
      proof.observe(social,now)
      val refs=proof.references(social,now,emptyList())
      val turn=Exchange(raw)
      val d=turn.planner.decide(profile,publicGoal,listOf(social),social,edits.offer(now,publicGoal),
        listOf("其他只读来源已独立处理。"),false,null,requirements=proof.requirements(listOf(social)),references=refs,trail=trail)
      assertEquals(publicGoal,turn.state.getString("goal"))
      assertTrue(turn.state.getBoolean("publicSearch"))
      assertTrue("posted result needs version",turn.state.getJSONArray("requirements").getJSONObject(0)
        .getBoolean("postVersion"))
      if(d.type=="done")proof.accept(social,now,now,d.checks)
      else {
        assertTrue(loop.accept(now.routeState(d),d))
        assertTrue(edits.dispatch(now,d,publicGoal,editor){actions.add(d.value.ifBlank{d.type});true})
      }
      return d
    }
    fun type(term:String){
      val d=next("""{"type":"type","id":4,"value":"$term"}""")
      val typed=now.copy(nodes=listOf(search.copy(context=term,imeSearch="Search")))
      assertTrue(typed.changedSince(now,d))
      trail.progressed(d)
      now=typed
    }
    type("ardia")
    val submit="""{"type":"tap","id":4}"""
    val original=next(submit)
    assertFalse(now.changedSince(now,original))
    assertTrue(edits.canRefine(now,publicGoal))
    trail.searchMiss()
    val partial=next("""{"type":"done","value":"没有找到版本号","checks":[{"step":1,"quote":"ardia"}]}""")
    val review=proof.review(partial.value)
    assertTrue(review.retry)
    assertEquals(listOf(1),review.missing)
    assertEquals(0,proof.count)
    trail.inconclusive(review.missing)
    type("Ardia update lang:en")
    val revised=next(submit)
    // A synthetic post, never a statement about the real product.
    val body="Ardia release v1.2.3 is now available."
    val row=listOf("@Ardia","2h",body)
    val found=now.copy(text=row,rows=listOf(row),nodes=emptyList())
    assertTrue(found.changedSince(now,revised))
    trail.progressed(revised)
    now=found
    val result=next("""{"type":"done","value":"Ardia v1.2.3","checks":[{"step":1,"ref":1}]}""")
    assertEquals(listOf(body),result.checks.map{it.quote})
    assertTrue(proof.review(result.value).missing.isEmpty())
    assertEquals(listOf("ardia","tap","Ardia update lang:en","tap"),actions)
  }
}
