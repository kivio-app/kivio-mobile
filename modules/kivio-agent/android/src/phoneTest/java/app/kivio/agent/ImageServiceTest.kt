package app.kivio.agent

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.CRC32
import java.util.zip.DeflaterOutputStream
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Synthetic images and a fake provider only. Never use saved accounts. */
class ImageServiceTest {
  @get:Rule val folder=TemporaryFolder()
  private val base="https://images.test/tenant/v1"
  private val endpoint=base+completionPath
  private val square="1024x1024"
  private val prompt="把天空改成蓝色，保留构图"
  private fun profile(model:String="gpt-image-2",url:String=endpoint)=JSONObject()
    .put("model",model).put("key","test-only").put("endpoint",url).put("name","not for transmission")
  private fun failure(code:String,operation:()->Unit){
    val caught=assertThrows(ImageService.Failure::class.java){operation()}
    assertEquals(code,caught.code)
    assertEquals(code,caught.message)
    assertNull(caught.cause)
  }
  private fun fake(reply:(Request)->Response)=ImageService(OkHttpClient.Builder()
    .addInterceptor{reply(it.request())}.build())
  private fun response(request:Request,text:String,status:Int=200,mime:String="application/json")=
    Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
      .body(text.toResponseBody(mime.toMediaType())).build()
  private fun png(width:Int=1024,height:Int=1024,color:Int=0):ByteArray{
    val out=ByteArrayOutputStream()
    val writer=DataOutputStream(out)
    writer.writeLong(0x89504e470d0a1a0aUL.toLong())
    fun chunk(type:String,bytes:ByteArray){
      val crc=CRC32().apply{update(type.toByteArray());update(bytes)}
      writer.writeInt(bytes.size)
      writer.writeBytes(type)
      writer.write(bytes)
      writer.writeInt(crc.value.toInt())
    }
    val dimensions=java.nio.ByteBuffer.allocate(13).putInt(width).putInt(height).put(8).array()
    chunk("IHDR",dimensions)
    val pixels=ByteArrayOutputStream()
    DeflaterOutputStream(pixels).use{
      val row=ByteArray(width+1){if(it==0)0 else color.toByte()}
      repeat(height){_->it.write(row)}
    }
    chunk("IDAT",pixels.toByteArray())
    chunk("IEND",ByteArray(0))
    return out.toByteArray()
  }
  private fun batch(vararg images:ByteArray)=JSONObject().put("data",JSONArray().apply{
    for(image in images)put(JSONObject().put("b64_json",Base64.getEncoder().encodeToString(image)))
  })

  @Test fun modelChecksRespectTheExactEndpointAndNeverSubstituteAProvider(){
    val official="https://api.openai.com/v1"
    for(name in listOf("gpt-image-2","gpt-image-2.6-flare","gpt-image-2.6-sunburst")){
      assertTrue(ImageService.supports(name,official))
      assertTrue(ImageService.supports(name,official+completionPath))
      assertTrue(ImageService.supports("org/$name",base))
      assertFalse(ImageService.supports("org/$name",official))
    }
    for(name in listOf("gpt-image-1","gpt-image-1-mini","gpt-image-1.5","gpt-image-2.5-flare","gpt-image-2.5-sunburst")){
      assertTrue(ImageService.supports(name))
      assertTrue(ImageService.supports(name,endpoint))
      assertFalse(ImageService.supports(name,official))
      assertFalse(ImageService.supports(name,"https://eu.api.openai.com./v1"))
      failure("model"){fake{error("retired model")}.run(profile(name,official+completionPath),prompt,square,1,null)}
    }
    for(name in listOf("gpt-image-1-unsafe","gpt-image-2:latest","other","/gpt-image-2","org//gpt-image-2","../gpt-image-1"))
      assertFalse(name,ImageService.supports(name))
  }

  @Test fun generationIsOnePaidPostForTheEntireBatchAndUsageContainsOnlyTokenCounts(){
    val first=png(1536,1024)
    val second=png(1536,1024,70)
    val model="region/team/gpt-image-2.6-flare"
    val result=batch(first,second).put("usage",JSONObject("""{"input_tokens":15,"output_tokens":201,
      "total_tokens":216,"unsafe":"do not store","input_tokens_details":{"image_tokens":10,"other":"ignored"}}"""))
    result.getJSONArray("data").getJSONObject(0).put("url","https://untrusted.test/ignored")
    val calls=mutableListOf<Request>()
    val api=fake{request->calls+=request;response(request,result.toString())}
    val answer=api.run(profile(model),prompt,"1536x1024",2,null)
    val request=calls.single()
    assertEquals("$base/images/generations",request.url.toString())
    assertEquals("Bearer test-only",request.header("Authorization"))
    assertEquals("POST",request.method)
    assertNull(request.header("Cookie"))
    val body=checkNotNull(request.body)
    assertTrue(body.isOneShot())
    val json=JSONObject(Buffer().also{body.writeTo(it)}.readUtf8())
    assertEquals(6,json.length())
    assertEquals(model,json.getString("model"))
    assertEquals(prompt,json.getString("prompt"))
    assertEquals(2,json.getInt("n"))
    assertEquals("1536x1024",json.getString("size"))
    assertEquals("auto",json.getString("quality"))
    assertEquals("png",json.getString("output_format"))
    assertArrayEquals(first,answer.images.first())
    assertArrayEquals(second,answer.images.last())
    val usage=checkNotNull(answer.usage)
    assertEquals(216,usage.getInt("total_tokens"))
    assertEquals(10,usage.getJSONObject("input_tokens_details").getInt("image_tokens"))
    assertFalse(usage.has("unsafe") || usage.getJSONObject("input_tokens_details").has("other"))
    failure("unknown"){api.run(profile(),prompt,square,1,null)}
    assertEquals(1,calls.size)
  }

  @Test fun editSendsAnAlreadyCheckedSnapshotOfOnePngUnderAGenericFilename(){
    val original=png(64,32)
    val file=folder.newFile("private-name.png").apply{writeBytes(original)}
    val result=png(1024,1536)
    val api=fake{request->
      assertEquals("$base/images/edits",request.url.toString())
      file.writeText("replaced")
      val body=checkNotNull(request.body)
      assertTrue(body.isOneShot() && body.contentType()?.subtype=="form-data")
      val wire=Buffer().also{body.writeTo(it)}.readByteArray()
      val text=String(wire)
      assertFalse(text.contains(file.name) || text.contains("replaced"))
      assertEquals(1,Regex("name=\"image\"").findAll(text).count())
      for(field in listOf("model","prompt","n","quality","output_format","size"))
        assertTrue(text.contains("name=\"$field\""))
      for(part in listOf("reference.png","image/png","1024x1536",prompt,"gpt-image-2.6-sunburst"))
        assertTrue(text.contains(part))
      assertTrue(String(wire,Charsets.ISO_8859_1).contains(String(original,Charsets.ISO_8859_1)))
      response(request,batch(result).toString())
    }
    val answer=api.run(profile("gpt-image-2.6-sunburst"),prompt,"1024x1536",1,file)
    assertArrayEquals(result,answer.images.single())
    assertNull(answer.usage)
  }

  @Test fun invalidBillingInputsAndBadReferenceImagesNeverLeaveTheDevice(){
    fun blocked()=fake{error("unexpected request")}
    failure("config"){blocked().run(profile().put(ChatGptCatalog.ACCOUNT,"fixture"),prompt,square,1,null)}
    for(url in listOf(base,"http://bad.test/chat/completions","$endpoint?debug=true","$endpoint#more",
        "https://user@bad.test/chat/completions","$base/../chat/completions","$base/%2f/chat/completions"))
      failure("config"){blocked().run(profile(url=url),prompt,square,1,null)}
    for(key in listOf(""," ","a\nb"))
      failure("config"){blocked().run(profile().put("key",key),prompt,square,1,null)}
    for(n in listOf(0,3))failure("input"){blocked().run(profile(),prompt,square,n,null)}
    for(text in listOf(" ","x".repeat(32001)))failure("input"){blocked().run(profile(),text,square,1,null)}
    failure("input"){blocked().run(profile(),prompt,"auto",1,null)}
    val file=folder.newFile("image.png")
    for(bytes in listOf("text".toByteArray(),png().dropLast(2).toByteArray(),png(4097,1))){
      file.writeBytes(bytes)
      failure("reference"){blocked().run(profile(),prompt,square,1,file)}
    }
    java.io.RandomAccessFile(file,"rw").use{it.setLength(8*1024*1024+1L)}
    failure("too_large"){blocked().run(profile(),prompt,square,1,file)}
  }

  @Test fun transportAndProviderFailuresAreRedactedAndDistinguishable(){
    val secret="never expose any provider text"
    for((status,code) in listOf(301 to "redirect",401 to "auth",403 to "auth",402 to "limit",429 to "limit",
        404 to "unsupported",408 to "timeout",504 to "timeout",413 to "too_large",502 to "unknown",202 to "unknown")){
      failure(code){fake{response(it,secret,status)}.run(profile(),prompt,square,1,null)}
    }
    for(status in listOf(200,400,403)){
      val refused="""{"error":{"message":"$secret","code":"content_policy_violation"}}"""
      failure("refused"){fake{response(it,refused,status)}.run(profile(),prompt,square,1,null)}
    }
    failure("timeout"){fake{throw SocketTimeoutException(secret)}.run(profile(),prompt,square,1,null)}
    failure("network"){fake{throw UnknownHostException(secret)}.run(profile(),prompt,square,1,null)}
    failure("unknown"){fake{throw IOException(secret)}.run(profile(),prompt,square,1,null)}
  }

  @Test fun compatibleInlineImagesStillRequireValidPngsAndRespectThePrimaryFields(){
    val bytes=png()
    val encoded=Base64.getEncoder().encodeToString(bytes)
    fun load(value:JSONObject)=fake{response(it,value.toString())}.run(profile(),prompt,square,1,null)
    for(array in listOf("data","images"))for(field in listOf("b64_json","b64Json")){
      val row=JSONObject().put(field,"  $encoded\n")
      val root=JSONObject().put(array,JSONArray().put(row))
      assertArrayEquals(bytes,load(root).images.single())
      row.put(field,Base64.getEncoder().encodeToString(png(64,64)))
      failure("invalid"){load(root)}
    }
    val rows=JSONArray().put(JSONObject().put("b64Json",encoded))
    failure("invalid"){load(JSONObject().put("images",rows).put("data","malformed"))}
    rows.getJSONObject(0).put("b64_json","!")
    failure("invalid"){load(JSONObject().put("data",rows))}
    failure("url"){load(JSONObject("""{"images":[{"url":"https://untrusted.test/ignored"}]}"""))}
  }

  @Test fun failedOrFilteredRowsCannotBecomeSuccessAndOnlyKnownCodesAreReturned(){
    val secret="private prompt and credential"
    for((field,reason) in listOf("model_not_found" to "model","invalid_api_key" to "auth",
      "insufficient_quota" to "limit","content_policy_violation" to "refused")){
      val error=JSONObject().put("code",field).put("message",secret)
      failure(reason){fake{response(it,error.toString(),400)}.run(profile(),prompt,square,1,null)}
      val result=batch(png())
      result.getJSONArray("data").getJSONObject(0).put("error",error)
      failure(reason){fake{response(it,result.toString())}.run(profile(),prompt,square,1,null)}
    }
    for(status in listOf("failed","cancelled","incomplete","processing")){
      val result=batch(png()).put("status",status)
      failure("unknown"){fake{response(it,result.toString())}.run(profile(),prompt,square,1,null)}
    }
  }

  @Test fun partialOutputAndUnsafeOrCorruptBodiesCannotPassAsComplete(){
    val bytes=png()
    for((value,code) in listOf("" to "empty","{}" to "empty","{\"data\":[]}" to "empty",
        "bad" to "invalid","{}{}" to "invalid","""{"data":[{"b64_json":"!"}]}""" to "invalid",
        """{"data":[{"url":"https://bad.test/a"}]}""" to "url",
        batch("not an image".toByteArray()).toString() to "invalid",
        batch(png(1024,1536)).toString() to "invalid",
        batch(bytes.clone().apply{this[24]=0}).toString() to "invalid",
        batch(bytes+0.toByte()).toString() to "invalid")){
      var calls=0
      failure(code){fake{calls++;response(it,value)}.run(profile(),prompt,square,1,null)}
      assertEquals(1,calls)
    }
    failure("partial"){fake{response(it,batch(bytes).toString())}.run(profile(),prompt,square,2,null)}
    failure("invalid"){fake{response(it,batch(bytes).toString(),mime="text/html")}.run(profile(),prompt,square,1,null)}
    failure("too_large"){fake{response(it,"x".repeat(12*1024*1024))}.run(profile(),prompt,square,1,null)}
  }

  @Test fun imageSizeAllowanceCannotBeSpentOnDeepOrWideJsonStructures(){
    val deep="[".repeat(20000)+"0"+"]".repeat(20000)
    val wide="["+"0,".repeat(5000)+"0]"
    for(value in listOf(deep,wide))
      failure("invalid"){fake{response(it,"{\"data\":$value}")}.run(profile(),prompt,square,1,null)}
    val body=batch(png()).put("revised_prompt","Quoted, \"nested\" text: "+"[".repeat(150)).toString()
    assertEquals(1,fake{response(it,body)}.run(profile(),prompt,square,1,null).images.size)
  }

  private fun local(server:MockWebServer)=ImageService(OkHttpClient.Builder().addInterceptor{chain->
    val request=chain.request()
    chain.proceed(request.newBuilder().url(server.url(request.url.encodedPath)).build())
  }.build())

  @Test fun evenRetryAfterZeroAndRedirectsCannotReplayAPaidBody(){
    for(status in listOf(503,307))MockWebServer().use{server->
      server.start()
      server.enqueue(MockResponse().setResponseCode(status).setHeader("Retry-After","0")
        .setHeader("Location",server.url("/unexpected")))
      server.enqueue(MockResponse().setBody(batch(png()).toString()))
      failure(if(status==503)"unknown" else "redirect"){local(server).run(profile(),prompt,square,1,null)}
      assertEquals(1,server.requestCount)
    }
  }

  @Test fun cancellationClosesAnInFlightCallAndAStoppedInstanceCannotStart(){
    val stopped=fake{error("cancelled before send")}
    stopped.cancel()
    failure("cancelled"){stopped.run(profile(),prompt,square,1,null)}
    MockWebServer().use{server->
      server.start()
      server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
      val service=local(server)
      val worker=Executors.newSingleThreadExecutor()
      try{
        val operation=worker.submit<String>{
          try{service.run(profile(),prompt,square,1,null);"unexpected success"}
          catch(e:ImageService.Failure){e.code}
        }
        assertNotNull(server.takeRequest(4,TimeUnit.SECONDS))
        service.cancel()
        assertEquals("cancelled",operation.get(3,TimeUnit.SECONDS))
        assertEquals(1,server.requestCount)
      }finally{service.cancel();worker.shutdownNow()}
    }
  }
}
