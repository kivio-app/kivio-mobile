package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PostReferencesTest {
  private val app=TargetApp("com.twitter.android","X")
  private val goal="在 X 上查看 Mira 最新的公开帖子"
  private val common="Mira 公布了周末活动的安排。"+"市集开放，欢迎大家带上各自的作品。".repeat(26)
  private val first=common+"周六在南门集合。"
  private val second=common+"周日在北门集合。"
  private fun page(text:String,age:String="2h",owner:String="@Mira"):ObservedPage{
    val row=listOf(owner,age,text)
    return ObservedPage(app.packageId,12,emptyList(),row,rows=listOf(row))
  }
  private val original=page(first)
  private val next=page(second,"15m")
  private val blank=ObservedPage(app.packageId,12,emptyList(),listOf("Explore"))
  private fun tracker()=TaskEvidence().apply{
    start(listOf(TaskEvidence.Item(app,goal)))
    observe(app,original)
  }

  @Test fun longPostsRemainDistinctAcrossPageEvictionAndBothRefsMustSurvive(){
    val proof=tracker()
    val old=proof.references(app,original,emptyList()).single()
    assertEquals(first,old.quote)
    assertEquals(first.take(400),second.take(400))
    proof.record(app,original,original)
    repeat(6){proof.record(app,blank.copy(text=listOf("Explore $it")))}
    val refs=proof.plannerReferences(app,next,emptyList(),null)
    assertEquals(listOf(second,first),refs.map{it.quote})
    assertEquals(old.copy(retained=true),refs.last())
    val checks=TaskEvidence.claims(JSONObject("""{"checks":[{"step":1,"ref":2},{"step":1,"ref":1}]}"""),refs)
    assertEquals(refs.reversed(),checks)
    val done=Decision("done",value="周六南门，周日北门。",checks=checks)
    for(changed in listOf(page(first,"15m"),page(second,"14m"),page(second,"15m","@Other"))){
      proof.acceptDecision(app,next,changed,done)
      assertEquals(0,proof.count)
    }
    proof.acceptDecision(app,next,next,done)
    assertTrue(proof.review(done.value).missing.isEmpty())
  }

  @Test fun noPartialReceiptWhenOneOfTheOfferedReferencesIsWrong(){
    val proof=tracker()
    val refs=proof.references(app,original,emptyList())
    assertTrue(TaskEvidence.claims(JSONObject("""{"checks":[{"step":1,"ref":1},{"step":1,"ref":2}]}"""),refs).isEmpty())
    for(wrong in listOf(refs.single().copy(author="@Other"),refs.single().copy(quote=second),
        refs.single().copy(retained=true),refs.single().copy(quote=first.take(120)))){
      proof.accept(app,original,original,listOf(wrong))
      assertEquals(0,proof.count)
    }
    proof.accept(app,original,original,refs)
    assertEquals(1,proof.count)
  }

  @Test fun aPreviewCannotSupplyOrReplaceALongBody(){
    val proof=TaskEvidence()
    proof.start(listOf(TaskEvidence.Item(app,"在 X 查看 Mira 的两条公开帖子")))
    val body=first+common+common
    val source=page(body)
    proof.observe(app,source)
    val memory=TaskMemory().apply{remember(app,source)}.read(listOf(app),blank)
    assertFalse(memory.single().text.contains(body))
    proof.record(app,source,source)
    val ref=proof.references(app,blank,memory).single()
    assertTrue(ref.retained)
    assertEquals(body,ref.quote)
    assertEquals("2h",ref.posted)
    proof.start(listOf(TaskEvidence.Item(app,goal)))
    proof.observe(app,blank)
    proof.accept(app,blank,blank,listOf(ref),memory)
    assertEquals(0,proof.count)
  }

  @Test fun aChangedOrProtectedPageCannotSeedAnotherObservation(){
    for(other in listOf(page(second),page(first,"1h"),page(first,owner="@Other"),
        original.copy(window=99),original.copy(hasDraft=true),original.copy(blocked=true),
        original.copy(searchFeedback=SearchFeedback.LOADING))){
      val proof=tracker()
      proof.record(app,original,other)
      assertTrue(proof.references(app,blank,emptyList()).isEmpty())
    }
    val proof=tracker()
    proof.record(app,original,original)
    val retained=proof.references(app,blank,emptyList()).single()
    assertTrue(proof.references(app,blank.copy(hasDraft=true),emptyList()).isEmpty())
    proof.forgetPages()
    proof.accept(app,blank,blank,listOf(retained))
    assertEquals(0,proof.count)
    assertTrue(proof.references(app,blank,emptyList()).isEmpty())
  }
}
