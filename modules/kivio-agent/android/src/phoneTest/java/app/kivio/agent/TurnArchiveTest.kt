package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TurnArchiveTest {
  private val owner="active"
  private fun pair(q:String,a:String)=JSONObject().put("prompt",q).put("text",a).put("calls",JSONArray())
  private fun history()=JSONArray().apply{
    repeat(60){i->put(pair("第 $i 次讨论，安排展览", "第 $i 份说明。"+"材料".repeat(150)))}
    put(pair("周日改到周六","最后的安排在周六。"))
  }

  @Test fun providerCatalogBindsCapacityToTheModelAndEndpoint(){
    val catalog=parseCatalog("""{"data":[{"id":"small","context_length":32768},{"id":"large","context_window":1000000},{"id":"other","max_tokens":4096},{"id":"invalid","context_window":-1}]}""")
    assertEquals(mapOf("small" to 32768,"large" to 1000000),catalog.windows)
    val vault=JSONObject().put("profiles",JSONObject()).put("active",OFFLINE)
    val config=ServiceConfig("provider","https://provider.test/v1","key",listOf("small","large"),catalog)
    val group=updateModels(vault,null,config)
    fun sizes()=serviceGroup(vault.getJSONObject("profiles"),group).associate{
      it.getString("model") to DialogueArchive.tokens(it)
    }
    assertEquals(catalog.windows,sizes())
    updateModels(vault,group,config.copy(catalog=null))
    assertEquals(catalog.windows,sizes())
    updateModels(vault,group,config.copy(catalog=null,url="https://another.test/v1"))
    assertEquals(setOf(DialogueArchive.DEFAULT_WINDOW),sizes().values.toSet())
  }

  @Test fun sameHistoryUsesTheDeclaredWindowAndRetainsTheLastCorrection(){
    val english=DialogueArchive(listOf(DialogueArchive.Entry("q","a".repeat(14500))))
    assertEquals(14500,english.forModel(8192,"").getJSONObject(0).getString("text").length)
    assertEquals(6144,DialogueArchive.budget(4096))
    val history=history()
    fun projected(size:Int):JSONArray{
      val input=JSONObject().put("provider",JSONObject().put("id",owner).put("contextWindowTokens",size))
        .put("prompt","继续按最新时间排期")
      val prior=RecentDialogue.project(input,history,false)!!
      assertEquals(prior.read(owner).toString(),input.getJSONArray("imported").toString())
      return input.getJSONArray("imported")
    }
    val large=projected(1_000_000)
    assertEquals(61,large.length())
    assertEquals(history.getJSONObject(0).getString("text"),large.getJSONObject(0).getString("text"))
    val small=projected(8192)
    assertTrue(MemoryShelf.bytes(small.toString())<=DialogueArchive.budget(8192))
    assertTrue(small.length()<large.length())
    assertEquals("最后的安排在周六。",small.getJSONObject(small.length()-1).getString("text"))
    assertEquals(61,history.length())
  }

  @Test fun olderHistoryCannotTruncateANewerTurnThatFitsTheModel(){
    val old=DialogueArchive.Entry("Earlier work","以前的讨论".repeat(1600))
    for(unit in listOf("abcd","🪁")){
      val revision=unit.repeat(1750)+" corrected time 16:30 "+unit.repeat(1750)
      val last=DialogueArchive.Entry("Revised schedule",revision)
      val single=DialogueArchive(listOf(last)).forModel(8192,"")
      val archive=DialogueArchive(listOf(last,old))
      val projected=archive.forModel(8192,"")
      assertTrue(single.getJSONObject(0).getString("text")==revision)
      assertTrue(unit,projected.getJSONObject(projected.length()-1).getString("text")==revision)
      assertTrue(MemoryShelf.bytes(archive.window(4096).toString())<=4096)
    }
  }

  @Test fun escapedHistoryFitsTheWireEvenWhenTheModelCouldAcceptEveryPair(){
    val text="A\"".repeat(80_000)
    val archive=DialogueArchive(List(18){DialogueArchive.Entry("Turn $it",text)})
    val rows=archive.forModel(2_000_000,"")
    assertTrue(MemoryShelf.bytes(rows.toString())<=DialogueArchive.MAX_BYTES)
    assertTrue(rows.getJSONObject(rows.length()-1).getString("text")==text)
  }

  @Test fun literalSearchKeepsSeparatedCorrectionsInOneOriginalMessageAfterCompaction(){
    val gap="一段说明🪁".repeat(1600)
    val text=gap+"Cedar departure 07:10"+gap+"Cedar corrected to 09:20"+gap
    val prior=RecentDialogue.captureSized(JSONArray().put(pair("Travel notes",text)),owner,false,"",4096)!!
    assertFalse("Cedar" in prior.read(owner).toString())
    fun find(profile:String=owner,role:String="assistant")=prior.search(profile,"Find Cedar","Cedar",role,true)
    val result=checkNotNull(find())
    assertTrue("Cedar departure 07:10" in result)
    assertTrue(result.indexOf("Cedar corrected to 09:20")>result.indexOf("Cedar departure 07:10"))
    assertEquals(result,result.toByteArray().decodeToString())
    assertNull(find(role="user"))
    assertNull(find(profile="other"))
    assertNull(prior.search(owner,"Find another","Cedar","assistant",true))
  }

  @Test fun clusteredMatchesShareAnExcerptAndTheFiveHitLimitKeepsTheLatest(){
    val text=(1..8).joinToString(".".repeat(900)){"Blue $it, Blue again"}
    val hits=DialogueArchive(listOf(DialogueArchive.Entry("notes",text))).search("Find Blue","Blue","assistant",true)!!
    assertEquals(5,hits.split("\n\n").size)
    assertFalse("Blue 1," in hits)
    assertTrue("Blue 8, Blue again" in hits)
  }

  @Test fun aLongQuestionCannotHideTheAnswerOrItsUnverifiedLabel(){
    val question=(1..7).joinToString("🪁".repeat(300)){"Harbor draft $it."}
    val correction="Harbor now leaves at noon."
    for(verified in listOf(true,false)){
      val entry=if(verified)DialogueArchive.Entry(question,correction)
        else DialogueArchive.Entry(question,"Harbor hidden status",false,correction)
      val archive=DialogueArchive(listOf(entry))
      fun find(role:String)=checkNotNull(archive.search("Find Harbor","Harbor",role,true))
      val hits=find("").split("\n\n")
      assertEquals(5,hits.size)
      for(i in 0..3)assertTrue("Harbor draft ${i+4}." in hits[i])
      assertEquals(find("assistant"),hits.last())
      assertTrue(hits.last().endsWith(correction))
      assertEquals(!verified,"(unverified quote)" in hits.last())
      assertFalse("hidden status" in hits.last())
      assertTrue("Harbor draft 3." in find("user"))
      assertFalse(correction in find("user"))
    }
  }

  @Test fun theNewestMatchingMessagesEachGetAPlaceBeforeExtraPassages(){
    val rows=(3 downTo 1).map{i->DialogueArchive.Entry("问海岸 $i","答海岸 $i")}
    val hits=DialogueArchive(rows).search("查找海岸","海岸","",false)!!.split("\n\n")
    assertEquals(listOf("答海岸 1","问海岸 2","答海岸 2","问海岸 3","答海岸 3"),
      hits.map{it.substringAfter("\n")})
  }

  @Test fun originalMiddleRemainsSearchableAfterCompactionWithRoleAndOwnerChecks(){
    val archive=history()
    archive.put(20,pair("雨天改去南厅","旧稿".repeat(12000)+"仅此原句：青石拱桥。"+"段落".repeat(12000)))
    val prior=RecentDialogue.captureSized(archive,owner,false,"找原文",8192)!!
    assertFalse("青石拱桥" in prior.read(owner).toString())
    val q="把你提到青石拱桥的原文找回来"
    assertTrue("仅此原句：青石拱桥。" in prior.search(owner,q,"青石拱桥","assistant",false)!!)
    assertNull(prior.search("other",q,"青石拱桥","assistant",false))
    assertNull(prior.search(owner,q,"青石拱桥","user",false))
    assertNull(prior.search(owner,q,"南厅","user",false))
    assertTrue("雨天改去南厅" in prior.search(owner,"我提过南厅吗","南厅","user",false)!!)
    val tool=GoalPlan.decode("""{"tool":"search_context","target":"assistant","value":"青石拱桥"}""")
    assertTrue(prior.permits(tool))
    assertTrue(runCatching{GoalPlan.decode("""{"steps":[{"tool":"search_context","value":"青石拱桥"},{"tool":"open","target":"地图"}]}""")}.isFailure)
  }

  @Test fun receiptsStayLocalAndOnlyOurLookupIsTransparent(){
    val receipt=pair("找原文","本地摘录").put("receipt",true).put("privateResult",true).put("contextLookupOwner",owner)
    val rows=JSONArray().put(pair("早期项目","公开说明")).put(receipt).put(pair("继续","新计划"))
    fun lookup(key:String)=RecentDialogue.capture(rows,owner)!!.search(owner,"找$key",key,"",false)
    assertNotNull(lookup("公开说明"))
    assertNull(lookup("本地摘录"))
    receipt.put("contextLookupOwner","other")
    assertNull(lookup("公开说明"))
    receipt.remove("contextLookupOwner")
    assertNull(lookup("公开说明"))
    assertNotNull(lookup("新计划"))
  }

  @Test fun smallerServerWindowUsesOnlyTheExistingRepairSlot(){
    val prior=RecentDialogue.capture(history(),owner)!!
    val sizes=mutableListOf<Int>()
    val plan=GoalPlan.decide(owner,owner,{false},{false},null,null,prior,"继续排期"){_,_,rows->
      assertTrue("最后的安排在周六" in rows.toString())
      sizes.add(MemoryShelf.bytes(rows.toString()))
      if(sizes.size==1)throw PlanFailure("context")
      """{"tool":"chat","replyTo":0}"""
    }
    assertEquals("chat",plan.steps.single().tool)
    assertEquals(2,sizes.size)
    assertTrue(sizes.last()<sizes.first())
    assertEquals(61,prior.read(owner)!!.length())
  }

  @Test fun cursorPagesDoNotSplitUnicodeOrLoseAnExactMultiple(){
    for(text in listOf("a".repeat(262143)+"🌍天气".repeat(250000),"b".repeat(524288))){
      val bytes=text.toByteArray()
      assertEquals(text,DialogueArchive.readPages{at,n->bytes.copyOfRange(at,minOf(at+n,bytes.size))})
    }
  }
}
