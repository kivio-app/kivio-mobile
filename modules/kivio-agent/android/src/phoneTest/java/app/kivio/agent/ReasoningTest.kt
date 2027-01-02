package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReasoningTest {
  private val url="https://api.openai.com/v1/chat/completions"
  private fun profile(name:String)=JSONObject().put("model",name).put("endpoint",url)

  @Test fun bundledIdsAreExactAndUnknownModelsHaveNoSlider(){
    val known=Efforts.resolve(profile("gpt-5.2"))
    assertEquals(listOf("low","medium","high","xhigh"),known.values)
    assertEquals(known,Efforts.resolve(profile("gpt-5.2-2025-12-11")))
    assertTrue(Efforts.resolve(profile("my-gpt-5.2-proxy")).values.isEmpty())
    assertTrue(Efforts.resolve(profile("gpt-5.2").put("endpoint","device")).values.isEmpty())
    assertEquals(listOf("none","low","high","max"),Efforts.resolve(profile("deepseek-v4-flash")
      .put("endpoint","https://api.deepseek.com/v1/chat/completions")).values)
  }

  @Test fun independentOffAndProviderLevelsUseTheirRealWireValues(){
    assertEquals(listOf("none","low","medium","high","xhigh","max"),
      Efforts.resolve(profile("gateway/gpt-5.6")).values)
    assertFalse("none" in Efforts.resolve(profile("gpt-6.1-terra")).values)
    assertEquals(listOf("none"),Efforts.resolve(profile("glm-5.1")).values)
    assertEquals("none",activeProvider(profile("gpt-5.6").put("effort","none")).getString("effort"))
    val catalog=parseCatalog("""{"data":[
      {"id":"a","effort":{"supported_levels":["low","max"]},"thinkingOff":true},
      {"id":"b","capabilities":{"supports":{"reasoning_effort":["medium","xhigh"]}}},
      {"id":"c","capabilities":{"effort":{"high":{"supported":true},"low":{"supported":false}}}},
      {"id":"d","reasoning_effort_levels":["none","high"],"thinkingOff":false},
      {"id":"e","capabilities":{"effort":{"supported":false}}}
    ]}""")
    assertEquals(listOf("none","low","max"),catalog.efforts["a"]?.values)
    assertEquals(listOf("medium","xhigh"),catalog.efforts["b"]?.values)
    assertEquals(listOf("high"),catalog.efforts["c"]?.values)
    assertEquals(listOf("high"),catalog.efforts["d"]?.values)
    assertEquals(Efforts.unavailable,catalog.efforts["e"])
  }

  @Test fun catalogOverridesBundledAndDoesNotInventNames(){
    val catalog=parseCatalog("""{"data":[
      {"id":"gpt-5.2","reasoningEfforts":[]},
      {"id":"custom","capabilities":{"reasoning":true},"supported_reasoning_levels":[
        {"reasoningEffort":"low"},{"effort":"turbo"},"turbo",null,"bad value",""],"default_reasoning_level":"low"},
      {"id":"o3","capabilities":{"reasoning":false}}]}""")
    assertEquals(Efforts(listOf("low","turbo"),"low"),catalog.efforts["custom"])
    for(model in listOf("gpt-5.2","o3")){
      val p=profile(model).put("efforts",catalog.efforts.getValue(model).encode()).put("effort","high")
      assertEquals(Efforts.unavailable,Efforts.resolve(p))
      assertFalse(activeProvider(p).has("effort"))
    }
  }

  @Test fun explicitEnumKeepsCustomWordsAndHonorsModelDefaults(){
    val catalog=parseCatalog("""{"data":[
      {"id":"a","capabilities":{"reasoning_effort":{"enum":["low",{"value":"MAX"},{"level":"Ultra"},"default",true,"bad word","persistent"],"default":"MAX"}}},
      {"id":"b","reasoning":{"effort":{"values":["off","x-high","turbo"],"default":"absent"}}},
      {"id":"c","reasoning":{"enabled":true},"levels":["bad"]}]}""")
    assertEquals(Efforts(listOf("low","MAX","Ultra"),"MAX"),catalog.efforts["a"])
    assertEquals(Efforts(listOf("off","x-high","turbo"),null,true),catalog.efforts["b"])
    assertEquals(Efforts.unavailable,catalog.efforts["c"])
    val p=profile("a").put("efforts",catalog.efforts.getValue("a").encode()).put("effort","Ultra")
    assertEquals("Ultra",activeProvider(p).getString("effort"))
    assertFalse(activeProvider(p.put("effort","default")).has("effort"))
  }

  @Test fun nestedParametersKeepTheirProviderWireFormat(){
    val catalog=parseCatalog("""{"data":[
      {"id":"a","reasoning":{"supported_efforts":["high","max"],"default_effort":"high"}},
      {"id":"b","reasoning":{"supported_efforts":null}},
      {"id":"c","reasoning":{"supported_efforts":[]}}]}""",true)
    val options=catalog.efforts.getValue("a")
    assertEquals(Efforts(listOf("high","max"),"high",true),options)
    assertTrue(catalog.efforts.getValue("b").values.contains("medium"))
    assertTrue(catalog.efforts.getValue("c").values.isEmpty())
    val p=profile("a").put("efforts",options.encode()).put("effort","max")
    assertTrue(activeProvider(p).getBoolean("nested_effort"))
    assertEquals("max",p.getString("effort"))
  }

  @Test fun updateRevalidatesChoicesPerModelAndCredentials(){
    val data=JSONObject().put("profiles",JSONObject()).put("active",OFFLINE)
    val catalog=parseCatalog("""{"data":[{"id":"a","reasoningEfforts":["low","high"]}]}""")
    val config=ServiceConfig("Example",url,"fake",listOf("a","b"),catalog)
    updateModels(data,null,config)
    val id=data.getString("active")
    val profiles=data.getJSONObject("profiles")
    profiles.getJSONObject(id).put("effort","high")
    updateModels(data,id,config.copy(catalog=null))
    assertEquals("high",profiles.getJSONObject(id).getString("effort"))
    assertFalse(serviceGroup(profiles,id).last().has("effort"))
    updateModels(data,id,config.copy(catalog=parseCatalog("""{"data":[{"id":"a","reasoningEfforts":["low"]}]}""")))
    assertFalse(profiles.getJSONObject(id).has("effort"))
    profiles.getJSONObject(id).put("effort","low")
    updateModels(data,id,config.copy(key="rotated"))
    assertFalse(profiles.has(id))
    assertFalse(profiles.getJSONObject(data.getString("active")).has("effort"))
  }
}
