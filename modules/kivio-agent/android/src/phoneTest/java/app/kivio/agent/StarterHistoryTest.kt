package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StarterHistoryTest {
  private fun row()=JSONObject().put("prompt","Bicycle gearing").put("text","Details")
  @Test fun ordinaryTextDoesNotRequireAProcedureButActionReceiptsRequireCompletion(){
    assertFalse(StarterHistory.eligible(JSONArray()))
    assertTrue(StarterHistory.eligible(JSONArray().put(row())))
    val receipt=row().put("receipt",true)
    assertFalse(StarterHistory.eligible(JSONArray().put(receipt)))
    assertTrue(StarterHistory.eligible(JSONArray().put(receipt.put("completed",true))))
    val task=receipt.put("task","running")
    assertFalse(StarterHistory.eligible(JSONArray().put(task)))
    assertTrue(StarterHistory.eligible(JSONArray().put(task.put("reported",true))))
  }
  @Test fun privateTitlesAndIncompleteOrOldProfileOutcomesNeverEnterStarters(){
    val blocks=listOf("error" to "interrupted","art" to JSONObject().put("status","done"),"file" to "notes",
      "completed" to false,"privateResult" to true,"priorProvider" to true,"action" to JSONObject(),
      "draft" to JSONObject(),"imported" to true,"text" to "","chatOnly" to true)
    for((key,value) in blocks){
      val rejected=row().put(key,value)
      assertFalse(key,StarterHistory.eligible(JSONArray().put(row()).put(rejected)))
      assertFalse(key,StarterHistory.eligible(JSONArray().put(rejected).put(row())))
    }
  }

  private val short="How much is 100 USDT in CNY now?"
  private val prompt="$short Check current rates online and cite the source. Answer in Chinese."
  private val title=prompt.take(30)
  private val now=2_000_000_000_000L
  private val scope=StarterHistory.Scope("provider","model","","project")
  private fun opening(words:String=prompt):JSONObject{
    val trace=RunTrace()
    trace.planning(10,"decision","")
    trace.page(PublicPage("网页","tool terms",listOf(PublicHit("Other subject",
      "https://docs.acme.dev/rates",body="Published data"))),listOf("tool terms"))
    return JSONObject().put("prompt",words).put("text","Model answer").put("completed",true)
      .put("calls",JSONArray().put("read_observations")).put("procedure",JSONArray().put("search"))
      .put("activity",trace.snapshot()).also{SourceCitations.attach(it)}
  }
  private fun item(id:String="a")=JSONObject().put("id",id).put("title",title)
    .put("profile",scope.profile).put("model",scope.model).put("bot",scope.bot).put("folder",scope.folder)
    .put("updated",now).put("archived",false).put("starterEligible",true)

  @Test fun expandedQuestionsRetainTheOriginalNumbersAndNeverUseAnAnswerOrToolArgument(){
    assertEquals(short,StarterHistory.question(title,opening()))
    val zh="目前一百美元按公开市场的最新汇率计算究竟可以兑换多少人民币呢？"
    assertEquals(zh,StarterHistory.question(zh.take(30),opening(zh+"请用中文回答。")))
    val data=opening()
    assertNull(StarterHistory.question("Other title",data))
    assertNull(StarterHistory.question("A"+title.drop(1),data))
    assertNull(StarterHistory.question(title,data.put("completed",false)))
    val topic=JSONObject().put("memoryScope","local").put("generation",1).put("lang","en")
      .put("topics",JSONArray().put("search"))
    assertNull(StarterPrompts.input(topic.put("starterQuestion",short).toString(),"local",1,JSONObject()))
    assertNull(StarterPrompts.projectInput(topic.put("kind","project").toString(),"local",1))
  }

  @Test fun incompleteMixedPrivateOrRestrictedFirstTurnsAreNotRestored(){
    for(extra in listOf("Use only the exchange website.","Exclude the official website.",
      "Do not remember this.","Send it to my friend.","Read the file first.","Check the price again tomorrow.",
      "What about another currency?","Answer in Chinese and do not cite sources.","只看指定平台。","查完发给朋友。")){
      assertNull(extra,StarterHistory.question(title,opening("$short $extra")))
    }
    for(words in listOf("How much is currently in my bank balance?",
      "What is the latest news about Alice Johnson?",
      "How do you install a new version of this app?",
      "How much is that one we discussed earlier?",
      "How much does it cost to open the membership page?",
      "What is "+("a long question ".repeat(7))+"?","How much is 100 USDT? Cite sources.",
      "请告诉我其他人的联系人和身份证号码是否可以在这个应用里面直接公开查询？")){
      assertNull(words,StarterHistory.question(words.take(30),opening(words)))
    }
    for(key in listOf("privateResult","contextRestricted","priorProvider","device","imported",
      "chatOnly","task","draft","art","action","batch","attachment","habitExcluded","originalPrompt")){
      assertNull(key,StarterHistory.question(title,opening().put(key,true)))
    }
    for(key in listOf("activity","procedure","calls","citations","completed")){
      val data=opening().apply{remove(key)}
      assertNull(key,StarterHistory.question(title,data))
    }
    assertNull(StarterHistory.question(title,opening().put("procedure",JSONArray().put("search").put("open"))))
    for((key,value) in listOf("target" to "X","state" to "failed","state" to "partial","count" to 0,
        "links" to JSONArray(),"kind" to "personal_search")){
      val data=opening()
      data.getJSONArray("activity").getJSONObject(1).put(key,value)
      assertNull(key,StarterHistory.question(title,data))
    }
    val mismatched=opening()
    mismatched.getJSONArray("citations").getJSONObject(0).put("url","https://docs.acme.dev/unrelated")
    assertNull(StarterHistory.question(title,mismatched))
  }

  @Test fun cacheUsesOnlyTheCurrentDirectoryAndDropsChangedOrOutOfScopeEntries(){
    val cache=StarterHistory.Questions()
    val prefix="["+opening().toString()+",{"
    val first=item()
    cache.attach(JSONArray().put(first),scope,now){id,stamp->
      assertEquals("a",id)
      assertEquals(now,stamp)
      prefix
    }
    assertEquals(short,first.optString("starterQuestion"))
    for(hidden in listOf("Model answer","tool terms","Other subject","docs.acme.dev"))assertFalse(hidden in first.toString())
    val visible=item()
    cache.attach(JSONArray().put(visible),scope,now){_,_->error("Repeat read")}
    assertEquals(short,visible.optString("starterQuestion"))
    var reads=0
    val updated=item().put("updated",now+1)
    cache.attach(JSONArray().put(updated),scope,now+1){_,_->reads++;prefix.take(30)}
    assertEquals(1,reads)
    assertFalse(updated.has("starterQuestion"))
    cache.attach(JSONArray().put(updated),scope,now+1){_,_->reads++;prefix}
    assertEquals(1,reads)
    val ignored=JSONArray()
    for((key,value) in listOf("updated" to now+1,"updated" to now-StarterHistory.WINDOW-1,
        "archived" to true,"starterEligible" to false,"title" to "Short","model" to "other",
        "profile" to "other","bot" to "other","folder" to ""))ignored.put(item().put(key,value))
    cache.attach(ignored,scope,now){_,_->reads++;prefix}
    cache.attach(JSONArray().put(item()),null,now){_,_->reads++;prefix}
    assertEquals(1,reads)
    assertFalse("starterQuestion" in ignored.toString())
    val many=JSONArray((1..70).map{item(it.toString())})
    cache.attach(many,scope,now){_,_->reads++;prefix}
    assertEquals(9,reads)
    cache.attach(many,scope,now){_,_->reads++;prefix}
    assertEquals(9,reads)
  }
}
