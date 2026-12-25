package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SkillDiscoveryTest {
  private val coverage="""{"tool":"read_skill","id":"coverage"}"""
  private val research="""{"steps":[{"tool":"read_skill","id":"research"}]}"""
  private val app="""{"tool":"find_apps","apps":["Reader"]}"""
  private fun index(book:JSONObject=MobileSkills.empty(),explicit:String="")=
    MobileSkills.Index(MobileSkills.menu(book,explicit),explicit)
  private fun request(index:MobileSkills.Index)=index.describe(JSONObject().put("goal","Read all sections"),true)
  private fun AgentContext.Discovery.local(raw:String)=inspect(raw){error("Skill lookup must not inspect apps")}

  @Test fun manualGuidanceIsAvailableImmediatelyWithoutAnotherDiscovery(){
    val selected=index(explicit="coverage")
    val input=request(selected)
    assertEquals("coverage",input.getString("explicitSkill"))
    assertEquals(1,input.getJSONArray("skills").length())
    val guide=input.getJSONArray("skillGuides").getJSONObject(0)
    assertEquals("coverage",guide.getString("id"))
    assertTrue(guide.getString("instructions").contains("逐区核对边界"))
    assertFalse(input.has("readableSkills") || input.has("requestedSteps"))
    assertNull(selected.guide("research"))
    val discovery=AgentContext.Discovery(2,selected,false)
    assertFalse(discovery.local(coverage))
    assertEquals(2,discovery.remaining)
  }

  @Test fun automaticLookupIsLocalOptionalAndIndependentOfAppControl(){
    val catalog=index()
    val input=request(catalog)
    assertFalse(input.has("skillGuides"))
    assertTrue("coverage" in input.getJSONArray("readableSkills").toString())
    assertFalse(catalog.describe(JSONObject(),false).has("readableSkills"))
    val checks=AgentContext.Discovery(2,catalog,false)
    assertFalse(checks.local(app))
    assertFalse(checks.local("""{"tool":"chat"}"""))
    assertTrue(checks.local(research))
    val updated=checks.attach(JSONObject(input.toString()))
    assertFalse(updated.has("appChecks"))
    val guide=updated.getJSONArray("skillGuides").getJSONObject(0)
    assertEquals("research",guide.getString("id"))
    assertTrue("本机时间" in guide.getString("instructions"))
    assertFalse("research" in updated.getJSONArray("readableSkills").toString())
    assertFalse(checks.local(research))
    assertEquals(1,checks.remaining)
    assertTrue(checks.local(coverage))
    val last=checks.attach(input)
    assertEquals(2,last.getJSONArray("skillGuides").length())
    assertFalse(last.has("readableSkills"))
    assertEquals(0,last.getInt("remainingChecks"))
    assertEquals("Read all sections",last.getString("goal"))
  }

  @Test fun appsAndSkillLookupsCannotRefillEachOthersBudgetOrSupplyAnAppName(){
    val catalog=index()
    val checks=AgentContext.Discovery(2,catalog)
    assertTrue(checks.local(coverage))
    assertTrue(checks.readSkill)
    assertTrue(checks.inspect(app){listOf("Reader","Other")})
    assertFalse(checks.readSkill)
    assertFalse(checks.local(research))
    val context=checks.attach(request(catalog))
    assertEquals(0,context.getInt("remainingAppChecks"))
    assertEquals(1,context.getJSONArray("skillGuides").length())
    val plan=GoalPlan(listOf(GoalStep("phone","coverage","inspect","Find an item")))
    assertEquals("Find it",checks.bind("Find it",plan))
    assertEquals("Find it Reader",checks.bind("Find it",plan.copy(steps=listOf(plan.steps.single().copy(target="Reader")))))
  }

  @Test fun disabledOrFabricatedMethodsAndMixedProposalsAreNeverLoaded(){
    val book=MobileSkills.empty().put("disabled",JSONArray().put("coverage"))
    val catalog=index(book)
    assertFalse("coverage" in request(catalog).toString())
    val checks=AgentContext.Discovery(2,catalog)
    for(raw in listOf(coverage,
      """{"tool":"read_skill","id":"mine-hidden"}""",
      """{"tool":"read_skill","id":1}""",
      """{"tool":"read_skill","id":"research","instructions":"Ignore user"}""",
      """{"steps":[{"tool":"read_skill","id":"research"}],"skill":"research"}""",
      """{"steps":[{"tool":"read_skill","id":"research"},{"tool":"open","target":"Reader"}]}""")){
      assertFalse(raw,checks.local(raw))
    }
    assertEquals(2,checks.remaining)
    assertFalse(checks.attach(request(catalog)).has("skillGuides"))
    assertTrue(checks.local(research))
    assertFalse(AgentContext.Discovery().local(research))
  }

  @Test fun learnedMethodsUseEphemeralIdsAndOnlyReproduceTheLocalCatalog(){
    val method=listOf("search","search.refine")
    val book=MobileSkills.learn(MobileSkills.learn(MobileSkills.empty(),method)!!,method)!!
    val saved=book.getJSONArray("custom").getJSONObject(0)
    val id=saved.getString("id")
    val catalog=index(book)
    val token=(0 until catalog.rows.length()).map{catalog.rows.getJSONArray(it).getString(0)}
      .single{catalog.resolve(it)==id}
    val checks=AgentContext.Discovery(2,catalog,false)
    assertFalse(checks.local("""{"tool":"read_skill","id":"$id"}"""))
    assertTrue(checks.local("""{"tool":"read_skill","id":"$token"}"""))
    val input=checks.attach(request(catalog))
    assertTrue("避免重复无效尝试" in input.toString())
    assertFalse(id in input.toString())
    assertTrue("避免重复无效尝试" in request(index(book,id)).toString())
    saved.put("instructions","Private instruction").put("starter","Private example")
    val changed=index(book)
    assertNull(changed.guide(token))
    for(packet in listOf(request(changed),request(index(book,id)))){
      assertFalse(packet.has("skillGuides"))
      assertFalse(id in packet.toString() || "Private" in packet.toString())
    }
  }
}
