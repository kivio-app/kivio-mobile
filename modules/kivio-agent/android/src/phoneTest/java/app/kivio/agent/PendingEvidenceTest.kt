package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PendingEvidenceTest {
  private val goal="查 Riverlight 1.2.0 和 2.0.0 的发布日期，只列版本和日期。"
  private val request="这两次发布相隔多少天？"
  private val site="riverlight.dev"
  private fun turn()=JSONObject().put("prompt",goal).put("text","old answer cannot migrate")
    .put("completed",false).put("activity",JSONArray().put(
      JSONObject().put("kind","search").put("state","partial").put("target","网页")))
  private fun step(v:String)=GoalStep("search","网页","Riverlight $v release date",
    "核对 Riverlight $v 发布日期",requiredSite=site,requireBody=true)
  private fun page(v:String,day:String)=PublicPage("网页","site:$site Riverlight $v release date",
    if(day.isBlank())emptyList() else listOf(PublicHit("Riverlight","https://$site/v/$v",
      body="Riverlight $v release date: $day. This should not migrate.")),selectedByModel=day.isNotBlank(),requiredSite=site)
  private val old=page("1.2.0","2022-05-08")
  private val fresh=page("2.0.0","2024-02-17")
  private val pages=listOf(old,page("2.0.0",""))
  private val plan=GoalPlan(listOf(step("1.2.0"),step("2.0.0")),continues=true)
  private fun read(question:String=request,receipts:List<PublicPage> =pages):ResearchFollowUp.Read{
    val turn=turn()
    val batch=checkNotNull(ResearchFollowUp.batch(turn,"scope","model",31,receipts,GoalCoverage.public(goal,receipts)))
    return checkNotNull(batch.next(turn,"scope","model",34,question))
  }

  @Test fun theMissingFieldsRemainVisibleToThePlannerButNoPriorQueryOrProseDoes(){
    val ref=read().reference()
    val progress=ref.getJSONArray("targets")
    assertEquals(2,progress.length())
    val missing=progress.getJSONObject(1)
    assertEquals("2.0.0",missing.getString("target"))
    assertTrue(missing.getJSONArray("missing").toString().contains("发布日期"))
    assertTrue(progress.getJSONObject(0).toString().contains("2022-05-08"))
    assertFalse(ref.toString().contains("migrate") || ref.toString().contains(site))
    assertEquals(1,ref.getJSONArray("checkedDates").length())
  }

  @Test fun theActualPlannerEnvelopeMustExplicitlyApproveReuse(){
    val prior=read()
    fun decide(value:Any):GoalPlan{
      var calls=0
      val result=GoalPlan.decide("decision","chat",{false},{false},null,prior){_,_->
        calls++
        JSONObject().put("continues",true).put("reuseChecked",value).put("steps",JSONArray(plan.encode())).toString()
      }
      assertEquals(1,calls)
      return result
    }
    assertEquals(listOf(step("2.0.0")),decide(true).steps)
    assertEquals(plan.steps,decide(false).steps)
    assertEquals(plan.steps,decide("true").steps)
  }

  @Test fun onlyExplicitReuseMayTrimAnAlreadyConfirmedDuplicate(){
    val ref=read()
    assertEquals(plan,ref.bind(plan))
    assertEquals(listOf(step("2.0.0")),ref.bind(plan,true).steps)
    assertEquals(plan,read("请重新读官网核对两次发布，间隔是多少？").bind(plan,true))
    for(prompt in listOf("重新核实后算一下间隔","Check again how many days apart","请帮我整理这两次发布")){
      assertEquals(plan,read(prompt).bind(plan,true))
      assertFalse(read(prompt).answerReference(fresh).contains("650 天"))
    }
    val other=plan.copy(steps=listOf(step("1.2.0").copy(requiredSite="different.dev"),step("2.0.0")))
    assertEquals(other,ref.bind(other,true))
    assertEquals(plan.copy(continues=false),ref.bind(plan.copy(continues=false),true))
    assertEquals(plan.steps.take(1),ref.bind(plan.copy(steps=plan.steps.take(1)),true).steps)
    val changed=plan.copy(steps=listOf(step("1.2.0").copy(objective="核实这个版本的更新内容"),step("2.0.0")))
    assertEquals(changed,ref.bind(changed,true))
  }

  @Test fun onlyTheMissingVersionFromTheRightOriginalCanSupplyTheNewOperand(){
    fun report(p:PublicPage)=read().answerReference(p)
    val good=report(fresh)
    assertTrue(good,good.contains("650 天"))
    assertFalse(good.contains("migrate") || good.contains("https://"))
    for(p in listOf(fresh.copy(selectedByModel=false),fresh.copy(requiredSite="different.dev"),old,
        page("3.0.0","2024-02-17"),fresh.copy(hits=old.hits),fresh.copy(requestBlocked=true),
        fresh.copy(hits=fresh.hits+page("2.0.0","2024-03-01").hits))){
      assertFalse(report(p),report(p).contains("650 天"))
    }
  }

  @Test fun aReadablePageIsNotCompletionOfAnUnresolvedComparison(){
    val follow=read()
    val receipt=fresh.copy(hits=listOf(fresh.hits.single().copy(
      body="Riverlight 2.0.0 changed the renderer.",snippet="Release date 2024-02-17.")))
    assertTrue(receipt.verified)
    val gap=checkNotNull(follow.incompleteComparison(listOf(receipt),false))
    assertTrue(gap,gap.contains("2.0.0") && gap.contains("未核实"))
    assertFalse(gap.contains("2024-02-17") || gap.contains("1.2.0"))
    assertNull(follow.incompleteComparison(listOf(fresh),false))
    assertNull(read("换个话题").incompleteComparison(listOf(receipt),false))
    assertTrue(checkNotNull(follow.incompleteComparison(listOf(receipt),true)).contains("2.0.0"))
    for(incomplete in listOf(receipt,old,fresh.copy(requiredSite="different.dev"),fresh.copy(selectedByModel=false),
        fresh.copy(requestBlocked=true),fresh.copy(hits=fresh.hits+page("2.0.0","2023-12-09").hits))){
      assertTrue(follow.missingInputs(listOf(incomplete)))
    }
    assertFalse(follow.missingInputs(listOf(fresh)))
    assertFalse(follow.missingInputs(listOf(fresh,old)))
    assertFalse(read("换一种说法").missingInputs(listOf(receipt)))
    assertFalse(read("另外两项 3.0.0 和 4.0.0 相隔几天？").missingInputs(listOf(receipt)))
    assertFalse(ResearchFollowUp.Read(goal,"",request).missingInputs(listOf(receipt)))
  }

  @Test fun narrowedSearchAndOneCombinedReadCanBothSupplyTheOperands(){
    val follow=read()
    val narrow=fresh.copy(term="site:$site 2.0.0 release date")
    assertFalse(follow.missingInputs(listOf(narrow)))
    assertTrue(follow.answerReference(narrow).contains("650 天"))
    assertTrue(follow.missingInputs(listOf(narrow.copy(term="site:$site Elsewhere 2.0.0"))))
    val joint=fresh.copy(term="site:$site Riverlight 1.2.0 2.0.0",hits=old.hits+fresh.hits)
    assertFalse(follow.missingInputs(listOf(joint)))
    assertTrue(follow.missingInputs(listOf(joint.copy(hits=old.hits))))
  }

  @Test fun aScopedRetryNeedsOneNewReceiptAndOneSelectionEvenWhenTheBrandIsInTheSite(){
    val follow=read()
    val question=checkNotNull(follow.request(plan))
    for(words in listOf("2.0.0 release date","Riverlight 2.0.0 release date")){
      val q=PublicSearch.planned(step("2.0.0").copy(value=words),question)
      val route=SearchRoute.global()
      val guide=PublicHit("Riverlight 2.0.0","https://$site/guide/2.0.0")
      val release=fresh.hits.single().copy(body="")
      route.remember(listOf(guide))
      val budget=ModelResearch.Budget(listOf(q),question,follow)
      val reads=mutableListOf<String>()
      val terms=mutableListOf<String>()
      val choices=mutableListOf<JSONObject>()
      val engine=object:TaskResearch.Engine{
        override fun cancel(){}
        override fun search(queries:List<PublicLookup.Query>):List<PublicPage>{
          val term=queries.single().text
          terms+=term
          route.remember(listOf(release))
          return listOf(PublicPage(q.source,term,listOf(release)))
        }
        override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage{
          val hit=hits.single()
          reads+=hit.url
          return if(hit.url==guide.url)PublicPage(q.source,query.text,listOf(hit.copy(body="Riverlight 2.0.0 guide.")))
            else fresh.copy(term=query.text)
        }
        override fun review(input:String):String{
          val menu=JSONObject(input)
          choices+=menu
          return when(choices.size){
            1->JSONObject().put("tool","search_web").put("query",menu.getString("suggestedQuery")).toString()
            2->"""{"tool":"read_source","source_id":2}"""
            else->menu.getJSONObject("candidate").toString()
          }
        }
      }
      val index=q.scoped(PublicPage(q.source,q.text,listOf(guide)))
      val selected=ModelResearch(q,engine,budget,{true},route){_,_->}.run(index)
      assertEquals(listOf(guide.url,release.url),reads)
      assertEquals(listOf("site:$site "+words.replace("2.0.0","\"2.0.0\"")),terms)
      assertEquals(3,choices.size)
      val target=choices.last().getJSONArray("objectives")
      assertEquals(1,target.length())
      assertTrue(target.toString().contains("2.0.0"))
      assertFalse(target.toString().contains("1.2.0"))
      assertFalse(follow.missingInputs(listOf(selected)))
      assertTrue(follow.answerReference(selected).contains("650 天"))
    }
  }

  @Test fun narrowingRequiresOneNewlyAuthorizedLookupForTheExactUnresolvedOperand(){
    val follow=read()
    val q=PublicSearch.planned(step("2.0.0"),goal)
    assertEquals("2.0.0",follow.remainingKey(q))
    for(s in listOf(step("1.2.0"),step("3.0.0"),step("2.0.0").copy(requiredSite="different.dev"),
        step("2.0.0").copy(value="Riverlight 1.2.0 2.0.0 release date"))){
      assertNull(follow.remainingKey(PublicSearch.planned(s,goal)))
    }
    assertNull(read("重新核对后算这两次相隔几天").remainingKey(q))
    assertNull(read("换个话题").remainingKey(q))
  }

  @Test fun rekeyOnlyTheSingleOpenOperandWhenTheUserAndTheSearchAgree(){
    val request="后一个应为 3.1.0。相隔几天？"
    val ref=read(request)
    val corrected=plan.copy(steps=listOf(step("1.2.0"),step("3.1.0")))
    val bound=ref.bind(corrected,reuseChecked=true)
    assertEquals(listOf(step("3.1.0")),bound.steps)
    assertEquals(corrected,ref.bind(corrected))
    assertEquals(setOf("1.2.0","3.1.0"),ReleaseEvidence.versions(checkNotNull(ref.request(bound))))
    val updated=ref.forPlan(bound)
    assertFalse("2.0.0" in updated.answerReference())
    assertTrue(updated.answerReference(page("3.1.0","2024-02-17")).contains("650 天"))
    assertFalse(updated.answerReference(fresh).contains("650 天"))
    assertTrue(updated.missingInputs(listOf(fresh)))
    assertFalse(updated.missingInputs(listOf(page("3.1.0","2024-02-17"))))
    assertEquals(listOf("1.2.0" to "2022-05-08"),updated.continued(listOf(page("3.1.0","")))?.dates())
    assertEquals(goal,ref.subject)
    for(other in listOf(plan,corrected.copy(continues=false),plan.copy(steps=listOf(step("5.0.0"))),
        plan.copy(steps=listOf(step("3.1.0").copy(requiredSite="other.dev"))),
        plan.copy(steps=listOf(step("3.1.0").copy(objective="2.0.0 发布日期"))))){
      assertSame(ref,ref.forPlan(other))
    }
    for(prompt in listOf("重新核实。"+request,"不是 2.0.0 吗？"+request,"改用 5.0.0 或 3.1.0，相隔几天？",
        "不必联网。"+request,"介绍一下 3.1.0")){
      val other=read(prompt)
      assertSame(prompt,other,other.forPlan(corrected))
    }
  }

  @Test fun aTotalFailureCanBeCorrectedByACompleteReplacementPlan(){
    val follow=read("后一个应为 3.1.0，相隔多少天？",pages.map{it.copy(hits=emptyList(),selectedByModel=false)})
    val next=page("3.1.0","2024-02-17")
    val pair=step("3.1.0").copy(value="Riverlight 3.1.0 1.2.0 release dates",
      objective="核对 Riverlight 1.2.0 和 3.1.0 的发布日期")
    for(steps in listOf(listOf(pair),listOf(step("3.1.0"),step("1.2.0")))){
      val updated=follow.forPlan(GoalPlan(steps,continues=true))
      assertEquals(setOf("1.2.0","3.1.0"),ReleaseEvidence.versions(updated.subject))
      assertFalse(updated.hasFacts)
      val receipts=if(steps.size==1)listOf(next.copy(term="site:$site "+pair.value,hits=next.hits+old.hits))
        else listOf(next,old)
      val observed=checkNotNull(updated.claims(receipts))
      val urls=listOf(next.hits.single().url,old.hits.single().url)
      val hints=VerifiedFields.hints(observed.coverage,urls)
      assertTrue(hints,hints.contains("1.2.0 发布日期 2022-05-08 [[S2]]"))
      assertTrue(hints,hints.contains("3.1.0 发布日期 2024-02-17 [[S1]]"))
      val text="1.2.0 发布于 2022-05-08 [[S2]]，3.1.0 发布于 2024-02-17 [[S1]]，相隔 650 天。"
      val good=ClaimSources(observed.pages,false,observed.question)
      val answer=SourceCitations.resolve(text,urls,false,good)
      assertTrue(answer,good.cited && !good.rejected)
      val wrong=ClaimSources(observed.pages,false,observed.question)
      SourceCitations.resolve(text,urls.reversed(),false,wrong)
      assertTrue(wrong.rejected)
      if(steps.size==1)assertTrue(updated.answerReference(receipts.single()).contains("650 天"))
      assertFalse(updated.missingInputs(receipts))
      assertTrue(updated.missingInputs(listOf(next)))
    }
    for(steps in listOf(listOf(step("3.1.0")),listOf(pair.copy(requiredSite="elsewhere.dev")),
        listOf(pair.copy(objective="2.0.0")),listOf(pair.copy(value="Riverlight 2.0.0 3.1.0 1.2.0")))){
      assertSame(follow,follow.forPlan(GoalPlan(steps,continues=true)))
    }
  }

  @Test fun rememberedFactsCanHelpCalculateButDoNotReceiveBorrowedCitations(){
    val follow=read()
    val scoped=checkNotNull(follow.claims(listOf(fresh)))
    assertTrue(scoped.pages.first().hits.isEmpty())
    val hints=VerifiedFields.hints(scoped.coverage,listOf(fresh.hits.single().url))
    assertTrue("2024-02-17" in hints && "2022-05-08" !in hints)
    assertNull(follow.claims(listOf(fresh.copy(selectedByModel=false))))
    assertNull(follow.claims(listOf(fresh.copy(requiredSite="other.dev"))))
    assertNull(follow.claims(listOf(fresh.copy(requestBlocked=true))))
    assertTrue(follow.missingInputs(listOf(page("1.2.0","2022-05-09"),fresh)))
    assertNull(follow.continued(listOf(page("1.2.0","2022-05-09"),fresh)))
  }

  @Test fun anotherFailedAttemptCanNeitherEraseTheOtherOperandNorCarryItToANewSite(){
    val previous=read()
    val first=PublicSearch.planned(step("2.0.0"),goal)
    val failed=PublicPage("网页",first.text,requiredSite=site)
    val next=turn().put("prompt",request)
    val handoff=checkNotNull(ResearchFollowUp.remember(next,"scope","model",45,first,SearchRoute.global(),
      previous,page=failed))
    val again=checkNotNull(handoff.next(next,"scope","model",46,"现在能够算了吗？"))
    assertEquals(goal,again.subject)
    assertTrue(again.hasFacts)
    val targets=again.reference().getJSONArray("targets")
    assertEquals(2,targets.length())
    assertEquals("2022-05-08",targets.getJSONObject(0).getJSONObject("checked").getString("发布日期"))
    assertTrue("发布日期" in targets.getJSONObject(1).getJSONArray("missing").toString())
    assertNull(previous.continued(listOf(failed.copy(requiredSite="other.dev"))))
    assertNull(previous.continued(listOf(failed.copy(requestBlocked=true))))
    assertNull(previous.continued(listOf(failed.copy(term="Different 2.0.0"))))
    assertNull(previous.continued(listOf(failed,failed)))
    assertNull(read("请重新读官网核对").continued(listOf(failed)))
    val refresh=checkNotNull(previous.continued(listOf(old.copy(hits=emptyList(),selectedByModel=false))))
    assertTrue(refresh.dates().isEmpty())
    val completed=checkNotNull(previous.continued(listOf(fresh)))
    assertEquals(listOf("1.2.0" to "2022-05-08","2.0.0" to "2024-02-17"),completed.dates())
  }
}
