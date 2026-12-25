package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PostQueryProgressTest {
  private val app="com.twitter.android"
  private val goal="在 X 上查看 Ardia浏览器 的公开讨论"
  private val field=Control(1,"Search X","EditText","search_src_text",false,"0 0 200 80","search")
  private val page=ObservedPage(app,81,listOf(field),emptyList())
  private val tap=Decision("tap",1)
  private fun input(value:String)=page.copy(nodes=listOf(field.copy(context=value,imeSearch="Search")))
  private fun result(value:String)=page.copy(nodes=emptyList(),headings=setOf("Search results for $value"))
  private fun submit(trail:PostAttempts,value:String){
    assertEquals(value,trail.sent(page,Decision("type",1,value),goal))
    assertEquals(value,trail.sent(input(value),tap,goal))
  }

  @Test fun initialHintsAreDataAndSurviveAnOverlySpecificSearch(){
    val trail=PostAttempts()
    val initial=trail.feedback(page,goal)!!
    assertEquals("Ardia",initial.getJSONArray("termHints").getString(0))
    assertEquals(0,initial.getInt("distinctQueryCount"))
    assertFalse(initial.has("enteredOnly"))
    assertFalse(trail.tried("Ardia"))
    submit(trail,"Ardia浏览器")
    val next=trail.feedback(page,goal)!!
    assertEquals("Ardia",next.getJSONArray("termHints").getString(0))
    assertEquals(1,next.getInt("distinctQueryCount"))
    assertFalse(trail.tried("Ardia"))
    submit(trail,"Ardia")
    assertEquals(listOf("Ardia浏览器","Ardia"),trail.distinctQueries(app,goal))
  }

  @Test fun multilingualRootsAreOriginalFragmentsAndNoQueryIsComposed(){
    for(name in listOf("Étoile","Аврора","누리","ミライ","ヘリオスコープ","Luma2")){
      assertEquals(listOf(name),PublicQuery.termHints(app,"在 X 上查"+name+"近期的变化"))
    }
    assertEquals(listOf("星舟"),PublicQuery.termHints(app,"在 X 看看「星舟」的相关讨论"))
    assertEquals(listOf("星舟"),PublicQuery.termHints(app,"在 X 搜 星舟 的公开讨论"))
    assertEquals(listOf("星舟"),PublicQuery.termHints(app,"查一下星舟的最新动态",listOf("星舟")))
    assertEquals(listOf("Аврора"),PublicQuery.termHints(app,"看看Аврора",listOf("Авро")))
    assertEquals(listOf("Nora","Studio"),PublicQuery.termHints(app,"Check Nora Studio on X"))
  }

  @Test fun eitherDisplayGetsHintsWithoutReadingHistoryOrAppSuggestions(){
    val history=page.copy(text=listOf("Recent searches","Mira private search"))
    for(foreground in listOf(true,false)){
      val progress=PageProgress()
      val state=JSONObject()
      progress.includeSearch(state,history,"在 X 查「Étoile音乐」",history.nodes,foreground)
      val search=state.getJSONObject("searchProgress")
      assertEquals("Étoile",search.getJSONArray("termHints").getString(0))
      assertFalse(search.toString().contains("Mira"))
      assertEquals(0,search.getInt("distinctQueryCount"))
      assertFalse(search.has("submittedTerms"))
      assertFalse(search.has("observedTerms"))
    }
  }

  @Test fun hintsNeverMineAnAccountReplyLanguageOrUnrelatedQuery(){
    val request="Check Mira updates on X and the web. Reply in English only."
    val hints=PublicQuery.termHints(app,request,listOf("Mira lang:fr","from:other Mira","Mira Other",
      "Mira password","Mira @Nobody","Mira 123456789","Mira English","Mir"))
    assertEquals(listOf("Mira"),hints)
    assertEquals(listOf("Mira"),PublicQuery.termHints(app,"Check Mira from:Other @More lang：en on X"))
    for(text in listOf("私信","my password","my account","my address","one-time code","123456789",
        "foo@example.net","4111 1111 1111 1111","https://example.com")){
      assertTrue(text,PublicQuery.termHints(app,"Check Mira $text",listOf("Mira")).isEmpty())
    }
    assertTrue(PublicQuery.termHints("com.example",goal).isEmpty())
    assertNull(PostAttempts().feedback(page.copy(blocked=true),goal))
  }

  @Test fun cosmeticVariantsDoNotCountButNeverRelaxAReceiptMatch(){
    val trail=PostAttempts()
    val first="Ardia浏览器"
    val variant="“ARDIA， 浏览器！”"
    submit(trail,first)
    assertTrue(trail.tried("ＡＲＤＩＡ　浏览器"))
    assertTrue(trail.tried(variant))
    assertNotEquals(PublicQuery.key(first),PublicQuery.key(variant))
    trail.observe(result(variant),goal,false,result(first))
    assertFalse(trail.feedback(page,goal)!!.has("observedTerms"))
    submit(trail,variant)
    assertEquals(2,trail.submittedCount)
    assertEquals(listOf(first),trail.distinctQueries(app,goal))
    assertEquals(1,trail.feedback(page,goal)!!.getInt("distinctQueryCount"))
    assertFalse(trail.tried("Ardia lang:en"))
  }

  @Test fun onlyRealReceiptsCountAndAreScopedToTheSameRead(){
    val trail=PostAttempts()
    val edit="Ardia release"
    assertEquals(edit,trail.sent(page,Decision("type",1,edit),goal))
    assertTrue(trail.feedback(page,goal)!!.has("enteredOnly"))
    assertFalse(trail.tried(edit))
    assertTrue(trail.distinctQueries(app,goal).isEmpty())
    trail.unconfirmed(input(edit),tap,goal)
    assertTrue(trail.feedback(page,goal)!!.has("unconfirmedSearch"))
    assertTrue(trail.tried("Ardia-release"))
    assertTrue(trail.distinctQueries(app,goal).isEmpty())
    val results=result(edit)
    trail.observe(results,goal,false,results)
    assertEquals(listOf(edit),trail.distinctQueries(app,goal))
    assertEquals(0,trail.submittedCount)
    val again=trail.receipts()
    assertEquals(listOf(edit),again.distinctQueries(app,goal))
    assertTrue(again.distinctQueries(app,"$goal 和另一个话题").isEmpty())
    assertTrue(again.distinctQueries("com.example",goal).isEmpty())
    assertEquals(0,again.feedback(page,"$goal 和另一个话题")!!.getInt("distinctQueryCount"))
    val prior=result("Ardia")
    again.observe(prior,goal,false,prior)
    assertEquals(listOf(edit,"Ardia"),again.distinctQueries(app,goal))
    assertEquals(1,trail.distinctQueries(app,goal).size)
  }
}
