package app.kivio.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProviderCatalogTest {
  private val base="https://example.org/api/v1"
  private val url=base+completionPath
  private val first=ServiceConfig("Example",url,"test-value",listOf("first","other"))
  private fun empty()=JSONObject().put("profiles",JSONObject()).put("active",OFFLINE)

  @Test fun groupPresetsAreUniqueCredentialFreeTemplates(){
    assertEquals(presets.size,presets.distinctBy{it.id}.size)
    assertEquals(presets.size,presets.distinctBy{it.url}.size)
    val groups=providerPresets()
    for((i,p) in presets.withIndex()){
      assertEquals(setOf("name","id","url"),groups.getJSONObject(i).keys().asSequence().toSet())
      assertEquals(p.url+"/models",modelListUrl(completionEndpoint(p.url)!!,null).toString())
    }
  }

  @Test fun officialUrlsResolveToOneServiceWithoutRewritingGateways(){
    for (path in listOf("", "/responses/", "/decisions", completionPath)){
      val endpoint=completionEndpoint("https://API.OPENAI.COM:443/v1"+path)!!
      assertEquals("https://api.openai.com/v1"+completionPath,endpoint)
      assertEquals("https://api.openai.com/v1/models",modelListUrl(endpoint,null).toString())
      assertEquals("https://api.openai.com/v1/decisions",DecisionRoute.url(endpoint).toString())
    }
    assertEquals(base+"/responses"+completionPath,completionEndpoint(base+"/responses"))
    assertNull(completionEndpoint("https://api.openai.com/v1/responses?key=foo"))
  }

  @Test fun onlyUnambiguousHttpsEndpointsAreAccepted(){
    assertEquals(url,completionEndpoint(base+"/"))
    assertEquals(url,completionEndpoint(url))
    for(preset in presets) assertEquals(preset.url+completionPath,completionEndpoint(preset.url))
    for(bad in listOf("http://example.org","https://a@example.org",base+"?secret=x",base+"#key","https://example.org:0/")) {
      assertNull(completionEndpoint(bad))
    }
    val old=JSONObject().put("endpoint",url).put("key","old")
    assertNull(apiKey("","https://other.example.org/chat/completions",old))
    assertNull(apiKey("bad\nline",url,old))
    assertEquals("old",apiKey("",url,old))
    assertEquals("new",apiKey("new",url,old))
  }

  @Test fun catalogAcceptsUniqueStringIdsAndNoMalformedValues() {
    assertEquals(listOf("a","b/c"),parseCatalog("""{"data":[{"id":"b/c"},{"id":"a"},{"id":"a"},{"id":true},{"id":"a b"},{}]}""").ids)
    assertFalse(modelIdValid("x".repeat(161)))
    assertFalse(modelIdValid("\u0000name"))
  }

  @Test fun preservesChatsOnModelReorderButNotOnCredentialOrEndpointChange(){
    val data=empty()
    val profiles=data.getJSONObject("profiles")
    updateModels(data,null,first)
    val id=data.getString("active")
    val peer=serviceGroup(profiles,id)[1].getString("id")
    val reordered=first.copy(name="renamed",models=listOf("other","first","third"))
    updateModels(data,id,reordered)
    assertEquals(peer,data.getString("active"))
    assertEquals(3,serviceGroup(profiles,id).size)
    updateModels(data,peer,first.copy(key="rotated"))
    assertFalse(profiles.has(peer))
    assertFalse(profiles.has(id))
    val changed=data.getString("active")
    updateModels(data,changed,first.copy(key="rotated",url="https://other.example.org/chat/completions"))
    assertFalse(profiles.has(changed))
  }

  @Test fun olderSingleProfilesAreIsolatedAndDeletingAnInactiveServiceDoesNotSwitchModels(){
    val data=empty()
    val profiles=data.getJSONObject("profiles")
    for(id in listOf("a","b")) profiles.put(id,JSONObject().put("id",id).put("endpoint",url).put("key",first.key).put("model","first"))
    updateModels(data,"a",first)
    assertEquals("a",data.getString("active"))
    assertEquals(2,serviceGroup(profiles,"a").size)
    updateModels(data,"b",null)
    assertEquals("a",data.getString("active"))
    updateModels(data,"a",null)
    assertEquals(OFFLINE,data.getString("active"))
    assertEquals(0,profiles.length())
  }
}
