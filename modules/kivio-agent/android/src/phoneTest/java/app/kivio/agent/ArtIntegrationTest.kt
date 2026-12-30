package app.kivio.agent

import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.zip.CRC32
import java.util.zip.DeflaterOutputStream
import java.util.zip.InflaterInputStream
import okhttp3.MultipartReader
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A local provider, real plan decoding, transport and private files.
 * Android's confirmation UI and turn persistence are represented by the
 * approval and JSON round trip below. No account or model is involved. */
class ArtIntegrationTest {
  @get:Rule val temp=TemporaryFolder()
  private val chat="test-chat"
  private val profile=JSONObject().put("id","images").put("model","gpt-image-2.6-flare")
    .put("name","Local fixture").put("key","fixture-only")
    .put("endpoint","https://images.test/v1/chat/completions")
  private val proposal="""{"tool":"generate_image","objective":"画两张方形海报","value":"1024x1024","count":2}"""
  private val firstPrompt="日光下的红色帆船"
  private val secondPrompt="月光下的蓝色灯塔"
  private val separate=JSONObject(proposal).put("objective",firstPrompt).put("secondPrompt",secondPrompt).toString()

  // Two distinct, deterministic grayscale PNGs. The single compressed
  // chunk lets this JVM test exercise decoding without Android or AWT.
  private fun png(shade:Int,height:Int=1024,broken:Boolean=false):ByteArray{
    val out=Buffer().writeLong(0x89504e470d0a1a0aUL.toLong())
    fun chunk(kind:String,bytes:ByteArray){
      val crc=CRC32().apply{update(kind.toByteArray());update(bytes)}
      out.writeInt(bytes.size).writeUtf8(kind).write(bytes).writeInt(crc.value.toInt())
    }
    chunk("IHDR",Buffer().writeInt(1024).writeInt(height).writeByte(8).writeInt(0).readByteArray())
    val payload=ByteArrayOutputStream()
    DeflaterOutputStream(payload).use{stream->
      val row=ByteArray(1025){if(it==0)0 else shade.toByte()}
      repeat(if(broken)1 else height){stream.write(row)}
    }
    chunk("IDAT",payload.toByteArray())
    chunk("IEND",ByteArray(0))
    return out.readByteArray()
  }
  private fun files()=PhoneImageFiles(File(temp.root,"private"),File(temp.root,"cache")){bytes->
    val data=Buffer().write(bytes)
    data.skip(16)
    val width=data.readInt()
    val height=data.readInt()
    data.skip(9)
    val length=data.readInt().toLong()
    check(data.readUtf8(4)=="IDAT")
    DataInputStream(InflaterInputStream(data.readByteArray(length).inputStream())).use{stream->
      val row=ByteArray(width+1)
      repeat(height){stream.readFully(row);check(row[0].toInt()==0)}
      check(stream.read()==-1)
    }
  }
  private fun response(vararg images:ByteArray):MockResponse{
    val data=JSONArray()
    for(bytes in images)data.put(JSONObject().put("b64_json",Base64.getEncoder().encodeToString(bytes)))
    val result=JSONObject().put("data",data).put("usage",JSONObject().put("total_tokens",123))
    return MockResponse().setHeader("Content-Type","application/json").setBody(result.toString())
  }
  private fun client(server:MockWebServer)=ImageService(OkHttpClient.Builder().addInterceptor{chain->
    val request=chain.request()
    check(request.url.host=="images.test")
    chain.proceed(request.newBuilder().url(server.url(request.url.encodedPath)).build())
  }.build())

  private fun review(raw:String,refs:ArtPlan.References=ArtPlan.References(JSONArray())):JSONObject{
    val step=GoalPlan.decode(raw).steps.single()
    val art=checkNotNull(refs.review(step,profile))
    return JSONObject().also{ArtPlan.attach(it,art,false)}
  }
  private fun approve(turn:JSONObject,service:ImageService,store:PhoneImageFiles,
                      allowed:()->Boolean={true},afterSave:(Boolean)->Unit={}):JSONObject{
    val art=turn.getJSONObject("art")
    val ticket=art.getString("ticket")
    assertTrue(ArtPlan.claim(art,ticket,profile))
    assertFalse(ArtPlan.claim(art,ticket,profile))
    val parent=art.optJSONObject("reference")?.getString("id").orEmpty()
    val reference=if(parent.isEmpty())null else checkNotNull(store.file(chat,parent))
    val request=JSONObject(art.toString())
    assertEquals("running",request.getString("status"))
    assertFalse(request.has("ticket"))
    service.runApproved(profile,request,reference,allowed){result,more->
      val saved=store.store(chat,result.images,parent)
      ImageService.record(art,saved,result.usage,more)
      assertEquals(if(more)"running" else "done",art.getString("status"))
      afterSave(more)
    }
    turn.put("completed",true)
    assertFalse(ArtPlan.accepts(art,ticket,profile))
    return request
  }
  private fun generation(server:MockWebServer,prompt:String,count:Int=1,model:String=profile.getString("model")){
    val request=checkNotNull(server.takeRequest(3,TimeUnit.SECONDS))
    assertEquals("POST",request.method)
    assertEquals("/v1/images/generations",request.path)
    assertEquals("Bearer fixture-only",request.getHeader("Authorization"))
    val body=JSONObject(request.body.readUtf8())
    assertEquals(model,body.getString("model"))
    assertEquals(count,body.getInt("n"))
    assertEquals(prompt,body.getString("prompt"))
    assertEquals("1024x1024",body.getString("size"))
    assertFalse(body.has("secondPrompt"))
    assertFalse(body.has("image"))
  }
  private fun upload(request:RecordedRequest,prompt:String="保留画面，改为竖版",model:String=profile.getString("model")):ByteArray{
    assertEquals("POST",request.method)
    assertEquals("/v1/images/edits",request.path)
    assertEquals("Bearer fixture-only",request.getHeader("Authorization"))
    val boundary=checkNotNull(request.getHeader("Content-Type")).substringAfter("boundary=")
    val fields=mutableMapOf<String,String>()
    val images=mutableListOf<ByteArray>()
    MultipartReader(request.body,boundary).use{reader->
      while(true){
        val part=reader.nextPart()?:break
        part.use{
          val form=checkNotNull(it.headers["Content-Disposition"])
          val name=form.substringAfter("name=\"").substringBefore('"')
          if(name=="image"){
            assertEquals("form-data; name=\"image\"; filename=\"reference.png\"",form)
            assertEquals("image/png",it.headers["Content-Type"])
            images+=it.body.readByteArray()
          }else fields[name]=it.body.readUtf8()
        }
      }
    }
    assertEquals("1",fields["n"])
    assertEquals(model,fields["model"])
    assertEquals("1024x1536",fields["size"])
    assertEquals(prompt,fields["prompt"])
    assertFalse(fields.containsKey("secondPrompt"))
    return images.single()
  }

  @Test fun savedImageBindingSurvivesChatSwitchAndNeverUsesTheChatAccountForGenerationOrEdit(){
    val model="tenant/gpt-image-2.5-flare"
    val profiles=JSONObject()
    val data=JSONObject().put("profiles",profiles).put("active",OFFLINE)
    updateModels(data,null,ServiceConfig("Chat","https://chat.test/v1"+completionPath,"chat-only",listOf("chat-model")))
    val chatId=data.getString("active")
    val chosen=updateModels(data,null,ServiceConfig("Pictures",profile.getString("endpoint"),"fixture-only",
      listOf("gpt-image-2",model)))
    updateModels(data,null,ServiceConfig("Another","https://other.test/v1"+completionPath,"other-key",listOf(model)))
    val plan=ChatGptCatalog.profile("chatgpt-fixture","Plan",ChatGptCatalog.Model("plan-chat","Chat"))
    profiles.put(plan.getString("id"),plan)
    val id=serviceGroup(profiles,chosen).single{it.getString("model")==model}.getString("id")
    val file=File(temp.root,"provider.json")
    file.writeText(data.toString())
    val menu=ProviderSettings(temp.root).imageModels()
    val option=(0 until menu.length()).map{menu.getJSONObject(it)}.single{it.getString("id")==id}
    assertEquals(model,option.getString("model"))
    assertFalse(menu.toString().contains("fixture-only"))
    val pref=JSONObject().put(ArtPlan.PREF,option.getString("id")).toString()
    fun current()=checkNotNull(ProviderSettings(temp.root).image(JSONObject(pref).getString(ArtPlan.PREF)))
    val store=files()
    val original=png(63)
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(original))
      server.enqueue(response(png(15,1536)))
      var picture:JSONObject?=null
      for(active in listOf(chatId,plan.getString("id"))){
        file.writeText(data.put("active",active).toString())
        val settings=ProviderSettings(temp.root)
        assertEquals(active,settings.read().getString("id"))
        assertNull(settings.image(active))
        val approved=current()
        val art=ArtPlan.draft(approved,firstPrompt,1,if(picture==null)"1024x1024" else "1024x1536",picture)
        val ticket=art.getString("ticket")
        assertFalse(ArtPlan.claim(art,ticket,settings.read()))
        assertTrue(ArtPlan.claim(art,ticket,current()))
        val parent=picture?.getString("id")
        client(server).runApproved(approved,JSONObject(art.toString()),parent?.let{store.file(chat,it)},
          allowed={current().getString("id")==id}){result,more->
          ImageService.record(art,store.store(chat,result.images,parent.orEmpty()),result.usage,more)
        }
        if(picture==null)generation(server,firstPrompt,model=model)
        else assertArrayEquals(original,upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)),firstPrompt,model))
        picture=art.getJSONArray("images").getJSONObject(0)
      }
      assertEquals(2,server.requestCount)
      profiles.remove(id)
      file.writeText(data.toString())
      assertNull(ProviderSettings(temp.root).image(id))
    }
  }

  @Test fun generateTwoReloadTheConversationAndEditExactlyTheSecondPng(){
    val first=png(31)
    val second=png(176)
    val portrait=png(92,1536)
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(first,second))
      server.enqueue(response(portrait))
      val turn=review(proposal)
      assertEquals(0,server.requestCount)
      approve(turn,client(server),files())
      generation(server,"画两张方形海报",2)
      assertEquals(1,server.requestCount)
      val history=File(temp.root,"history.json")
      history.writeText(JSONArray().put(turn).toString())
      val previous=JSONArray(history.readText())
      assertFalse(previous.toString().contains("fixture-only"))
      val originals=ArtPlan.generated(previous.getJSONObject(0))
      assertEquals(2,originals.size)
      val ids=originals.map{it.getString("id")}
      assertNotEquals(ids.first(),ids.last())
      val restored=files()
      assertNull(restored.file("another-chat",ids.last()))
      val refs=ArtPlan.References(previous)
      val choice=refs.menu.getJSONObject(1)
      assertEquals(1,choice.getInt("group"))
      assertEquals(2,choice.getInt("index"))
      assertFalse(refs.menu.toString().contains(ids.last()))
      val token=choice.getString("id")
      val edit=review("""{"tool":"generate_image","objective":"保留画面，改为竖版",
        "target":"$token","value":"1024x1536"}""",refs)
      assertEquals(ids.last(),edit.getJSONObject("art").getJSONObject("reference").getString("id"))
      assertEquals(1,server.requestCount)
      approve(edit,client(server),restored)
      val sent=upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)))
      assertArrayEquals(second,sent)
      assertFalse(first.contentEquals(sent))
      history.writeText(previous.put(edit).toString())
      val saved=JSONArray(history.readText()).getJSONObject(1)
      assertEquals(123,saved.getJSONObject("art").getJSONObject("usage").getInt("total_tokens"))
      val output=ArtPlan.generated(saved).single()
      assertEquals(ids.last(),output.getString("parent"))
      assertEquals(1536,output.getInt("height"))
      assertFalse(output.getString("id") in ids)
      val reopened=files()
      for((index,image) in listOf(first,second,portrait).withIndex()){
        val id=ids.getOrNull(index)?:output.getString("id")
        assertArrayEquals(image,checkNotNull(reopened.file(chat,id)).readBytes())
      }
      assertEquals(2,server.requestCount)
    }
  }

  @Test fun twoSubjectsUseOrderedSingleImagePostsAndPersistBeforeTheNextRequest(){
    val expected=listOf(png(26),png(174))
    MockWebServer().use{server->
      server.start()
      expected.forEach{server.enqueue(response(it))}
      server.enqueue(MockResponse().setResponseCode(429))
      val service=client(server)
      val turn=review(separate)
      assertEquals(0,server.requestCount)
      val steps=mutableListOf<Boolean>()
      val request=approve(turn,service,files()){more->
        steps+=more
        assertEquals(steps.size,server.requestCount)
        val snapshot=JSONObject(turn.toString())
        val saved=ArtPlan.generated(snapshot)
        assertEquals(steps.size,saved.size)
        assertEquals(123*steps.size,snapshot.getJSONObject("art").getJSONObject("usage").getInt("total_tokens"))
        for((index,picture) in saved.withIndex()){
          val id=picture.getString("id")
          assertFalse(picture.has("parent"))
          assertArrayEquals(expected[index],checkNotNull(files().file(chat,id)).readBytes())
          assertNull(files().file("another-chat",id))
        }
      }
      assertEquals(listOf(true,false),steps)
      generation(server,firstPrompt)
      generation(server,secondPrompt)
      val restored=JSONObject(turn.toString())
      val images=ArtPlan.generated(restored)
      assertNotEquals(images[0].getString("id"),images[1].getString("id"))
      val refs=ArtPlan.References(JSONArray().put(restored))
      for(i in images.indices){
        val option=refs.menu.getJSONObject(i)
        assertEquals(1,option.getInt("group"))
        assertEquals(i+1,option.getInt("index"))
        val next=review(JSONObject(proposal).put("target",option.getString("id")).toString(),refs)
        assertEquals(images[i].getString("id"),next.getJSONObject("art").getJSONObject("reference").getString("id"))
      }
      assertThrows(ImageService.Failure::class.java){
        service.runApproved(profile,request,null,{true}){_,_->fail("An approval cannot be replayed")}
      }
      assertEquals(2,server.requestCount)
    }
  }

  @Test fun secondRequestFailureKeepsTheFirstImageAvailableAfterReloadWithoutRetry(){
    val first=png(35)
    for((failure,code) in listOf(MockResponse().setResponseCode(429) to "limit",
        MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) to "unknown")){
      MockWebServer().use{server->
        server.start()
        server.enqueue(response(first))
        server.enqueue(failure)
        server.enqueue(response(png(95)))
        val turn=review(separate)
        val ticket=turn.getJSONObject("art").getString("ticket")
        val error=assertThrows(ImageService.Failure::class.java){approve(turn,client(server),files())}
        assertEquals(code,error.code)
        ArtPlan.close(turn,error.code,false)
        val restored=JSONObject(turn.toString())
        val art=restored.getJSONObject("art")
        assertEquals("partial",art.getString("status"))
        assertFalse(restored.getBoolean("completed"))
        assertFalse(ArtPlan.claim(art,ticket,profile))
        assertEquals(123,art.getJSONObject("usage").getInt("total_tokens"))
        val id=ArtPlan.generated(restored).single().getString("id")
        assertArrayEquals(first,checkNotNull(files().file(chat,id)).readBytes())
        val refs=ArtPlan.References(JSONArray().put(restored))
        assertEquals(1,refs.menu.length())
        val edit=review(JSONObject(proposal).put("target",refs.menu.getJSONObject(0).getString("id")).toString(),refs)
        assertEquals(id,edit.getJSONObject("art").getJSONObject("reference").getString("id"))
        generation(server,firstPrompt)
        generation(server,secondPrompt)
        assertEquals(2,server.requestCount)
      }
    }
  }

  @Test fun revocationCancellationAndFirstRequestFailureStopBeforeTheNextPaidPost(){
    for(scenario in listOf("declined","stopped","limit","cancelAfterSave","revokeAfterSave")){
      MockWebServer().use{server->
        server.start()
        val first=png(71)
        server.enqueue(if(scenario=="limit")MockResponse().setResponseCode(429) else response(first))
        server.enqueue(response(png(89)))
        val turn=review(separate)
        val service=client(server)
        if(scenario=="stopped")service.cancel()
        var allowed=scenario!="declined"
        val error=assertThrows(ImageService.Failure::class.java){
          approve(turn,service,files(),{allowed}){more->
            assertTrue(more)
            if(scenario=="cancelAfterSave")service.cancel()
            if(scenario=="revokeAfterSave")allowed=false
          }
        }
        assertEquals(if(scenario=="limit")"limit" else "cancelled",error.code)
        ArtPlan.close(turn,error.code,false)
        val partial=scenario.endsWith("AfterSave")
        val status=if(partial)"partial" else if(scenario=="limit")"failed" else "cancelled"
        assertEquals(status,turn.getJSONObject("art").getString("status"))
        if(partial){
          val id=ArtPlan.generated(turn).single().getString("id")
          assertArrayEquals(first,checkNotNull(files().file(chat,id)).readBytes())
        }else assertTrue(ArtPlan.generated(turn).isEmpty())
        assertEquals(if(scenario=="declined" || scenario=="stopped")0 else 1,server.requestCount)
      }
    }
  }

  @Test fun failingToStoreTheFirstImageStopsTheSecondRequest(){
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(png(61,broken=true)))
      server.enqueue(response(png(97)))
      val turn=review(separate)
      assertThrows(IOException::class.java){approve(turn,client(server),files())}
      ArtPlan.close(turn,"storage",false)
      assertTrue(ArtPlan.generated(turn).isEmpty())
      assertTrue(temp.root.walkTopDown().none{it.isFile})
      generation(server,firstPrompt)
      assertEquals(1,server.requestCount)
    }
  }

  @Test fun separateEditsBothUseTheSameSelectedReferenceNotTheFirstResult(){
    val store=files()
    val original=png(117)
    val chosen=store.store(chat,listOf(original)).getJSONObject(0)
    val refs=ArtPlan.References(JSONArray(),chosen)
    val turn=review(JSONObject(separate).put("value","1024x1536").toString(),refs)
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(png(34,1536)))
      server.enqueue(response(png(200,1536)))
      approve(turn,client(server),store)
      for(prompt in listOf(firstPrompt,secondPrompt)){
        val request=checkNotNull(server.takeRequest(3,TimeUnit.SECONDS))
        assertArrayEquals(original,upload(request,prompt))
      }
      val outputs=ArtPlan.generated(turn)
      assertEquals(2,outputs.size)
      assertTrue(outputs.all{it.getString("parent")==chosen.getString("id")})
      assertEquals(2,server.requestCount)
    }
  }

  @Test fun afterReloadThePlannerCanChooseThePreviousResultOrItsOriginalWithoutSeeingPrivateIds(){
    val original=png(14)
    val edited=png(72,1536)
    val history=JSONArray()
    val prompt="Keep the type and change the colours"
    fun edit(refs:ArtPlan.References,token:String)=review(JSONObject(proposal).put("count",1)
      .put("objective",prompt).put("value","1024x1536").put("target",token).toString(),refs)
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(png(12),original))
      server.enqueue(response(edited))
      val initial=review(proposal)
      approve(initial,client(server),files())
      generation(server,"画两张方形海报",2)
      history.put(initial)
      val first=edit(ArtPlan.References(history),"p2")
      approve(first,client(server),files())
      assertArrayEquals(original,upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)),prompt))
      history.put(first)
      for(fromSource in listOf(false,true)){
        val refs=ArtPlan.References(JSONArray(history.toString()))
        val raw=ProposalReview.imageInput(JSONObject().put("goal",prompt).put("imageStudio",refs.menu))
        assertFalse("img_" in raw || "file:" in raw)
        val menu=JSONObject(raw).getJSONArray("imageStudio")
        val previous=menu.getJSONObject(if(fromSource)1 else 0)
        val token=previous.getString(if(fromSource)"parent" else "id")
        val next=edit(refs,token)
        server.enqueue(response(png(86,1536)))
        approve(next,client(server),files())
        val sent=upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)),prompt)
        assertArrayEquals(if(fromSource)original else edited,sent)
        history.put(next)
      }
      assertEquals(4,server.requestCount)
    }
  }

  @Test fun anApprovedEditRejectsAnotherValidFileEvenFromTheSameConversation(){
    val store=files()
    val originals=store.store(chat,listOf(png(70),png(81)))
    val refs=ArtPlan.References(JSONArray(),originals.getJSONObject(0))
    val turn=review(JSONObject(proposal).put("count",1).toString(),refs)
    val art=turn.getJSONObject("art")
    assertTrue(ArtPlan.claim(art,art.getString("ticket"),profile))
    val wrong=checkNotNull(store.file(chat,originals.getJSONObject(1).getString("id")))
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(png(40)))
      val error=assertThrows(ImageService.Failure::class.java){
        client(server).runApproved(profile,art,wrong,{true}){_,_->fail("Unexpected save")}
      }
      assertEquals("reference",error.code)
      assertEquals(0,server.requestCount)
    }
  }

  @Test fun aChangedOrMissingReferenceStopsTheSecondPostAndTheSavedEditCanBeUsedAgain(){
    for(deleted in listOf(false,true)){
      val store=files()
      val original=png(45)
      val first=png(84,1536)
      val chosen=store.store(chat,listOf(original)).getJSONObject(0)
      val input=checkNotNull(store.file(chat,chosen.getString("id")))
      val refs=ArtPlan.References(JSONArray(),chosen)
      val turn=review(JSONObject(separate).put("value","1024x1536").toString(),refs)
      MockWebServer().use{server->
        server.start()
        server.enqueue(response(first))
        server.enqueue(response(png(187,1536)))
        val error=assertThrows(ImageService.Failure::class.java){
          approve(turn,client(server),store,afterSave={more->
            if(more){
              if(deleted)assertTrue(input.delete()) else input.writeBytes(png(46))
            }
          })
        }
        assertEquals("reference",error.code)
        ArtPlan.close(turn,error.code,false)
        val restored=JSONObject(turn.toString())
        assertEquals("partial",restored.getJSONObject("art").getString("status"))
        assertFalse(restored.getBoolean("completed"))
        assertTrue("重新选择" in restored.getString("text"))
        assertArrayEquals(original,upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)),firstPrompt))
        val history=ArtPlan.References(JSONArray().put(restored))
        val saved=history.menu.getJSONObject(0)
        assertTrue(saved.getBoolean("partial"))
        assertFalse(saved.has("parent"))
        val next=review(JSONObject(proposal).put("objective","Crop again").put("count",1)
          .put("value","1024x1536").put("target",saved.getString("id")).toString(),history)
        assertEquals(1,server.requestCount)
        approve(next,client(server),files())
        assertArrayEquals(first,upload(checkNotNull(server.takeRequest(3,TimeUnit.SECONDS)),"Crop again"))
        assertEquals(2,server.requestCount)
      }
    }
  }

  @Test fun aLostOrRejectedResponseDoesNotReplayTheRequestOrPublishAnImage(){
    for(error in listOf(MockResponse().setResponseCode(503).setHeader("Retry-After","0"),
        MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))){
      MockWebServer().use{server->
        server.start()
        server.enqueue(error)
        server.enqueue(response(png(11),png(22)))
        val turn=review(proposal)
        val ticket=turn.getJSONObject("art").getString("ticket")
        val failed=assertThrows(ImageService.Failure::class.java){approve(turn,client(server),files())}
        assertEquals("unknown",failed.code)
        ArtPlan.close(turn,failed.code,false)
        assertFalse(ArtPlan.accepts(turn.getJSONObject("art"),ticket,profile))
        assertTrue(ArtPlan.generated(turn).isEmpty())
        assertTrue(temp.root.walkTopDown().none{it.isFile})
        assertEquals(1,server.requestCount)
      }
    }
  }

  @Test fun validChecksumsButIncompletePixelsRollBackBothImagesWithoutAnotherPost(){
    MockWebServer().use{server->
      server.start()
      server.enqueue(response(png(41),png(86,broken=true)))
      val store=files()
      val prior=png(90)
      val id=store.store(chat,listOf(prior)).getJSONObject(0).getString("id")
      val turn=review(proposal)
      assertThrows(IOException::class.java){approve(turn,client(server),store)}
      ArtPlan.close(turn,"storage",false)
      val old=checkNotNull(files().file(chat,id))
      assertArrayEquals(prior,old.readBytes())
      assertEquals(listOf(old),temp.root.walkTopDown().filter{it.isFile}.toList())
      assertTrue(ArtPlan.generated(turn).isEmpty())
      assertEquals(1,server.requestCount)
    }
  }
}
