package app.kivio.agent

import app.kivio.agent.ChatGptAccounts.Failure
import java.io.File
import java.net.Socket
import java.net.URLDecoder
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Synthetic issuer and OS key. Only the loopback callback opens a socket.
 * The fixture interceptor never delegates requests to a network transport. */
class ChatGptAccountsTest {
  @get:Rule val root=TemporaryFolder()
  private val key=KeyGenerator.getInstance("AES").apply{init(256)}.generateKey()
  private var now=1_800_000_000L
  private var client="oaiapp_fixture"
  private var subject="fixture-user"
  private var scope="openid offline_access "+ChatGptOAuth.DIRECT
  private var duration=3600
  private var nonce="fixture-nonce"
  private val browser=mutableListOf<HttpUrl>()
  private var codeFailure=false
  private var callbackCode="fixture-code"
  private var sentCode="fixture-code"
  private var issuerTime:Long?=null
  private var deniedPath:String?=null
  private val region="unsupported_country_region_territory"
  private var refreshStatus=200
  private var revokeStatus=200
  private var keysStatus=200
  private var keysUri=ChatGptOAuth.ISSUER+"/keys"
  private val refreshed=mutableListOf<String>()
  private val revoked=mutableListOf<String>()
  private var refreshId=false
  private val transport=OkHttpClient.Builder().addInterceptor{chain->
    val req=chain.request()
    assertEquals(ChatGptOAuth.ISSUER,req.url.scheme+"://"+req.url.host)
    val body=Buffer()
    req.body?.let{assertTrue(it.isOneShot());it.writeTo(body)}
    val form=body.readUtf8().split('&').associate{pair->
      pair.substringBefore('=') to URLDecoder.decode(pair.substringAfter('='),"UTF-8")
    }
    val (status,result)=if(req.url.encodedPath==deniedPath)403 to JSONObject().put("error",
      JSONObject().put("code",region).put("message","private issuer detail")) else when(req.url.encodedPath){
      "/.well-known/openid-configuration" -> 200 to JSONObject()
        .put("issuer",ChatGptOAuth.ISSUER).put("jwks_uri",keysUri)
        .put("revocation_endpoint",ChatGptOAuth.ISSUER+"/revoke")
      "/keys" -> keysStatus to jwks
      "/api/accounts/oauth/token" -> {
        assertEquals(ChatGptOAuth.RESOURCE,form["resource"])
        assertEquals(client,form["client_id"])
        val grant=JSONObject().put("access_token","access-"+client).put("refresh_token","refresh-"+client)
          .put("token_type","Bearer").put("scope",scope).put("expires_in",duration)
        if(form["grant_type"]=="authorization_code"){
          val url=browser.last()
          assertEquals(url.queryParameter("redirect_uri"),form["redirect_uri"])
          assertEquals(sentCode,form["code"])
          val proof=MessageDigest.getInstance("SHA-256").digest(form.getValue("code_verifier").toByteArray())
          assertEquals(url.queryParameter("code_challenge"),encode(proof))
          if(codeFailure){
            codeFailure=false
            400 to JSONObject().put("error","invalid_grant")
          }else 200 to grant.put("id_token",jwt())
        }else{
          assertEquals("refresh_token",form["grant_type"])
          refreshed.add(form.getValue("refresh_token"))
          if(refreshId)grant.put("id_token",jwt())
          if(refreshStatus!=200)refreshStatus to JSONObject().put("error","invalid_grant")
          else 200 to grant.put("access_token","next-"+refreshed.size).put("refresh_token","rotated-"+refreshed.size)
        }
      }
      "/revoke" -> {
        assertEquals("refresh_token",form["token_type_hint"])
        revoked.add(form.getValue("token"))
        revokeStatus to JSONObject()
      }
      else -> throw AssertionError("Unexpected endpoint")
    }
    Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
      .apply{issuerTime?.let{sec->header("Date",java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME
        .format(java.time.Instant.ofEpochSecond(sec).atZone(java.time.ZoneOffset.UTC)))}}
      .body(result.toString().toResponseBody()).build()
  }.build()
  private fun accounts()=ChatGptAccounts(ChatGptStore(root.root){key},ChatGptOAuth(transport)){now}
  private fun jwt(change:(JSONObject)->Unit={}):String{
    val head=JSONObject().put("alg","RS256").put("kid","fixture")
    val claims=JSONObject().put("iss",ChatGptOAuth.ISSUER).put("aud",client).put("sub",subject)
      .put("email","example@invalid.test").put("nonce",nonce).put("exp",now+3600)
      .apply{issuerTime?.let{put("iat",it);put("nbf",it)}}.also(change)
    val body=encode(head.toString().toByteArray())+"."+encode(claims.toString().toByteArray())
    val signature=Signature.getInstance("SHA256withRSA")
    signature.initSign(pair.private)
    signature.update(body.toByteArray())
    return body+"."+encode(signature.sign())
  }
  private fun open(raw:String){
    val url=raw.toHttpUrl()
    browser.add(url)
    assertEquals(ChatGptOAuth.ISSUER+"/api/accounts/authorize",raw.substringBefore('?'))
    assertEquals("S256",url.queryParameter("code_challenge_method"))
    assertTrue(ChatGptOAuth.DIRECT in url.queryParameter("scope")!!.split(' '))
    nonce=url.queryParameter("nonce")!!
    val state=url.queryParameter("state")!!
    val redirect=url.queryParameter("redirect_uri")!!.toHttpUrl()
    assertEquals("127.0.0.1",redirect.host)
    assertEquals("/auth/callback",redirect.encodedPath)
    val local=redirect.host+":"+redirect.port
    fun send(params:String,host:String=local){
      Socket(redirect.host,redirect.port).use{
        it.getOutputStream().write(("GET /auth/callback?"+params+" HTTP/1.1\r\nHost: "+host+"\r\n\r\n").toByteArray())
      }
    }
    if(browser.size==1){
      send("state=$state&error=access_denied","unrelated.test")
      send("state=wrong&error=access_denied")
      send("state=$state&state=$state&error=access_denied")
    }
    send("code=$callbackCode&state=$state&client_id=$client&scope="+ChatGptOAuth.DIRECT)
  }
  private fun failure(code:String,action:()->Any?){
    assertEquals(code,assertThrows(Failure::class.java){action()}.code)
  }

  @Test(timeout=10000) fun onlyAStateBoundRegionCodeCanEndTheBrowserAttempt(){
    val sessions=accounts()
    val ui=ChatGptConnections(sessions,ChatGptInference({null},sessions::access,{true}),{false})
    fun attempt(fields:String):String=ui.perform("login","""{"id":""}""",{url->
      val request=url.toHttpUrl()
      val callback=request.queryParameter("redirect_uri")!!.toHttpUrl()
      val state=request.queryParameter("state")!!
      fun send(query:String){
        Socket(callback.host,callback.port).use{
          it.getOutputStream().write(("GET /auth/callback?$query HTTP/1.1\r\n"+
            "Host: 127.0.0.1:"+callback.port+"\r\n\r\n").toByteArray())
        }
      }
      send("state=wrong&error=$region")
      send("state=$state&state=$state&error=$region")
      send("state=$state&$fields")
    },{true},{_,_,_->error("unexpected selection")},{_,_->error("unexpected account change")})
    for(fields in listOf("error=$region","error=access_denied&error_code=$region")){
      val response=JSONObject(attempt(fields))
      assertEquals("region",response.getString("status"))
      assertEquals(1,response.length())
    }
    assertEquals("cancelled",JSONObject(attempt("error=access_denied&error_description=$region")).getString("status"))
    assertEquals(0,sessions.accounts().length())
  }

  @Test(timeout=10000) fun regionAtExchangeOrRenewalKeepsRegistrationAndExistingSession(){
    val sessions=accounts()
    val endpoint="/api/accounts/oauth/token"
    deniedPath=endpoint
    failure("region"){sessions.login("",::open)}
    assertEquals(1,browser.size)
    val id=sessions.accounts().getJSONObject(0).getString("id")
    deniedPath=null
    duration=10
    assertEquals(id,sessions.login(id,::open))
    deniedPath=endpoint
    val profile=ChatGptCatalog.profile(id,"Test",ChatGptCatalog.Model("test-model","Test"))
    val inference=ChatGptInference({profile},sessions::access,{false})
    val answer=inference.dispatch(JSONObject().put("provider",profile).toString()){error("no inference")}
    assertEquals("plan_region",PlanWire.failure(JSONObject(answer)))
    assertFalse(PlanFailure("plan_region").canFallback)
    assertFalse(answer.contains("private issuer detail"))
    assertTrue(sessions.accounts().getJSONObject(0).getBoolean("connected"))
    deniedPath=null
    duration=3600
    assertEquals("next-1",sessions.access(id))
    assertEquals(2,browser.size)
  }

  @Test(timeout=10000) fun blockedVerificationAfterRotationDoesNotReplayTheExchange(){
    duration=10
    val sessions=accounts()
    val id=sessions.login("",::open)
    duration=3600
    refreshId=true
    deniedPath="/keys"
    failure("region"){sessions.access(id)}
    deniedPath=null
    assertEquals("next-1",accounts().access(id))
    assertEquals(1,refreshed.size)
  }

  @Test(timeout=10000) fun modelDirectoryDenialKeepsLoginAndOrdinaryForbiddenStillMeansPermission(){
    var status=403
    var body="""{"error":{"code":"$region","message":"private catalog detail"}}"""
    val catalog=ChatGptCatalog(OkHttpClient.Builder().addInterceptor{chain->
      assertEquals(ChatGptCatalog.MODELS,chain.request().url.toString())
      Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(status)
        .message("fixture").body(body.toResponseBody()).build()
    }.build())
    val sessions=accounts()
    var changes=0
    val ui=ChatGptConnections(sessions,ChatGptInference({null},sessions::access,{true}),{false},catalog)
    fun run(op:String,id:String=""):JSONObject{
      val raw=ui.perform(op,JSONObject().put("id",id).toString(),::open,{true},
        {_,_,_->error("unexpected selection")},{_,_->changes++;true})
      assertFalse(raw.contains("private catalog detail"))
      assertFalse(raw.contains(region))
      return JSONObject(raw)
    }
    val login=run("login")
    assertEquals("region",login.getString("status"))
    val id=login.getString("id")
    assertTrue(sessions.accounts().getJSONObject(0).getBoolean("connected"))
    for(error in listOf("""{"error":"$region"}""","""{"error":{"type":"$region"}}""","""{"code":"$region"}""")){
      body=error
      assertEquals("region",run("models",id).getString("status"))
    }
    for(error in listOf("","<html>$region</html>","""{"error":{"message":"$region"}}""",
      """{"error":"$region"}{}""","""{"error":"$region"}"""+" ".repeat(65536))){
      body=error
      assertEquals("permission",run("models",id).getString("status"))
    }
    assertEquals(0,changes)
    status=200
    body="""{"models":[{"slug":"test-model","visibility":"list"}]}"""
    assertEquals("ok",run("models",id).getString("status"))
    assertEquals(1,changes)
    assertEquals(1,browser.size)
  }

  @Test(timeout=12000) fun accountPickerOnlyBindsTheVisibleCatalogAndDisconnectsWithoutAnApiKeyFallback(){
    val sessions=accounts()
    var bound:JSONObject?=null
    var first=true
    var clock=0L
    var code=429
    val inference=ChatGptInference({bound},sessions::access,{false})
    val catalog=ChatGptCatalog(OkHttpClient.Builder().addInterceptor{chain->
      val request=chain.request()
      assertEquals(ChatGptCatalog.MODELS,request.url.toString())
      assertEquals("Bearer access-"+client,request.header("Authorization"))
      Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code)
        .message("fixture").header("Location","https://invalid.test/ignored")
        .body("""{"models":[
          {"slug":"off","visibility":"hide"},
          {"slug":"gpt-image-2","visibility":"list"},
          {"slug":"test-model","display_name":"Test Model","visibility":"list","secret":"raw"},
          {"slug":"test-model","visibility":"list"},
          {"slug":"other","visibility":"list"}]}""".toResponseBody()).build()
    }.build())
    val ui=ChatGptConnections(sessions,inference,{first.also{first=false}},catalog){clock}
    fun act(op:String,id:String="",slug:String?=null):JSONObject{
      val data=JSONObject().put("id",id).put("model",slug)
      val reply=ui.perform(op,data.toString(),::open,{true},
        {owner,label,model->bound=ChatGptCatalog.profile(owner,label,model);true},
        {owner,keep->
          if(bound?.optString(ChatGptCatalog.ACCOUNT)==owner && bound?.optString("model") !in keep)bound=null
          true
        })
      for(secret in listOf("refresh-","access-","oaiapp_","raw","fixture-user","idToken"))assertFalse(secret,secret in reply)
      return JSONObject(reply)
    }
    val login=act("login")
    assertEquals("limit",login.getString("status"))
    val id=login.getString("id")
    assertTrue(ui.view("").getJSONArray("accounts").getJSONObject(0).getBoolean("connected"))
    assertNull(bound)
    code=302
    assertEquals("error",act("models",id).getString("status"))
    code=200
    val menu=act("models",id)
    assertTrue(menu.getBoolean("welcome"))
    val models=menu.getJSONArray("models")
    assertEquals(2,models.length())
    assertEquals("Test Model",models.getJSONObject(0).getString("name"))
    assertEquals("other",models.getJSONObject(1).getString("slug"))
    assertEquals("stale",act("select",id,"off").getString("status"))
    clock=TimeUnit.MINUTES.toNanos(12)
    assertEquals("stale",act("select",id,"other").getString("status"))
    assertFalse(act("models",id).getBoolean("welcome"))
    assertEquals("ok",act("select",id,"test-model").getString("status"))
    val provider=checkNotNull(bound)
    assertEquals("",provider.getString("key"))
    val profiles=JSONObject().put(provider.getString("id"),provider)
    assertTrue(registry(JSONObject().put("profiles",profiles)).isEmpty())
    assertEquals(0,ArtPlan.catalog(profiles).length())
    assertNull(SearchService.bind(provider))
    val raw=JSONObject().put("provider",PlanWire.provider(provider)).put("input","question").toString()
    val answer=inference.dispatch(raw){wire->
      val e=JSONObject(wire)
      assertEquals("question",e.getString("input"))
      val live=e.getJSONObject("provider")
      assertTrue(live.getBoolean("chatgpt"))
      assertEquals(ChatGptCatalog.RESPONSES,live.getString("endpoint"))
      assertEquals("access-"+client,live.getString("key"))
      assertFalse(live.has("chatgptAccount"))
      """{"error":"limit","status":429}"""
    }
    assertEquals("plan_limit",PlanWire.failure(JSONObject(answer)))
    assertFalse(PlanFailure("plan_limit").canFallback)
    assertTrue(ui.view(id).getBoolean("limited"))
    assertFalse(provider.toString().contains("access-"))
    assertEquals("ok",act("logout",id).getString("status"))
    assertNull(bound)
    val stopped=inference.dispatch(raw){error("must not submit after disconnect")}
    assertEquals("plan_auth",PlanWire.failure(JSONObject(stopped)))
    assertFalse(ui.view("").getJSONArray("accounts").getJSONObject(0).getBoolean("connected"))
  }

  @Test fun noTokenIsResolvedForAnotherOwnerOrEndpointAndNoOtherProfileIsRemoved(){
    val model=ChatGptCatalog.Model("fixture","Example")
    val a=ChatGptCatalog.profile("a","A",model)
    val b=ChatGptCatalog.profile("b","B",model)
    val owner=a.getString("id")
    val other=b.getString("id")
    assertNotEquals(owner,other)
    val infer=ChatGptInference({a},{error("credential must stay in the vault")},{true})
    for(row in listOf(b,JSONObject(a.toString()).put("endpoint","https://other.test/v1/responses"),
        JSONObject(a.toString()).put("key","old-key"),JSONObject(a.toString()).put("model","unknown"))){
      val result=infer.dispatch(JSONObject().put("provider",row).toString()){error("unexpected call")}
      assertEquals("plan_auth",PlanWire.failure(JSONObject(result)))
    }
    val normal="""{"provider":{"endpoint":"https://example.test","key":"fixture"},"prompt":"chatgptAccount"}"""
    assertEquals(normal,infer.dispatch(normal){it})
    val catalog=JSONObject().put(owner,a).put(other,b).put("api",JSONObject().put("key","local"))
    val data=JSONObject().put("profiles",catalog).put("active",owner)
    assertTrue(removeUnavailableChatGpt(data,"a",setOf("fixture")).isEmpty())
    assertEquals(setOf(owner),removeUnavailableChatGpt(data,"a",emptySet()))
    assertEquals(OFFLINE,data.getString("active"))
    assertEquals(setOf(other,"api"),catalog.keys().asSequence().toSet())
  }

  @Test(timeout=10000) fun loginBindsProofAndKeepsAccountsSeparateAndEncrypted(){
    val a=accounts()
    val first=a.login("",::open)
    assertEquals("dynamic_agent_client",browser.single().queryParameter("client_id"))
    assertEquals("Kivio",browser.first().queryParameter("agent_name_hint"))
    val b=accounts()
    client="oaiapp_second"
    subject="user-2"
    val second=b.login("",::open)
    assertNotEquals(first,second)
    assertEquals(browser.first().queryParameter("ext_agent_host_id"),browser.last().queryParameter("ext_agent_host_id"))
    val list=a.accounts()
    assertEquals(2,list.length())
    assertNotEquals(list.getJSONObject(0).getString("label"),list.getJSONObject(1).getString("label"))
    assertEquals(setOf("id","label","connected"),list.getJSONObject(0).keys().asSequence().toSet())
    assertEquals("access-oaiapp_fixture",b.access(first))
    assertEquals("access-oaiapp_second",a.access(second))
    val file=File(root.root,"chatgpt-accounts/accounts.v1")
    val bytes=file.readBytes()
    for(text in listOf("refresh-","access-","oaiapp_","example@","fixture-user")){
      assertFalse(String(bytes).contains(text))
    }
    val otherKey=KeyGenerator.getInstance("AES").generateKey()
    failure("storage"){ChatGptStore(root.root){otherKey}.edit{it.put("reset",true)}}
    assertArrayEquals(bytes,file.readBytes())
    subject="wrong-user"
    failure("identity"){b.login(second,::open)}
    assertEquals("access-oaiapp_second",a.access(second))
    assertTrue(a.logout(second))
    assertEquals(listOf("refresh-oaiapp_second"),revoked)
    failure("login"){b.access(second)}
    subject="user-2"
    assertEquals(second,a.login(second,::open))
    assertEquals(client,browser.last().queryParameter("client_id"))
    assertNull(browser.last().queryParameter("id_token_hint"))
    revokeStatus=400
    assertFalse(b.logout(second))
    failure("login"){a.access(second)}
    assertEquals("access-oaiapp_fixture",b.access(first))
  }

  @Test(timeout=10000) fun permissionComesFromGrantAndRetryReusesOnlyRegistration(){
    val a=accounts()
    codeFailure=true
    scope="openid"
    failure("permission"){a.login("",::open)}
    assertEquals(2,browser.size)
    assertEquals(client,browser.last().queryParameter("client_id"))
    for(name in listOf("state","nonce","code_challenge"))
      assertNotEquals(browser.first().queryParameter(name),browser.last().queryParameter(name))
    val row=a.accounts().getJSONObject(0)
    assertFalse(row.getBoolean("connected"))
    val id=row.getString("id")
    failure("permission"){a.access(id)}
    scope+=" "+ChatGptOAuth.DIRECT
    assertEquals(id,a.login(id,::open))
    assertEquals("consent",browser.last().queryParameter("prompt"))
    assertNotNull(browser.last().queryParameter("id_token_hint"))
  }

  @Test(timeout=10000) fun simultaneousAccessSharesRotationAndTerminalFailureClearsOnlyThisSession(){
    val a=accounts()
    duration=10
    val id=a.login("",::open)
    duration=3600
    val pool=Executors.newFixedThreadPool(2)
    try{
      val tasks=List(2){pool.submit<String>{accounts().access(id)}}
      tasks.forEach{assertEquals("next-1",it.get(4,TimeUnit.SECONDS))}
    }finally{pool.shutdownNow()}
    assertEquals(listOf("refresh-oaiapp_fixture"),refreshed)
    now+=3600
    refreshStatus=503
    failure("network"){a.access(id)}
    assertTrue(a.accounts().getJSONObject(0).getBoolean("connected"))
    refreshStatus=400
    failure("login"){a.access(id)}
    failure("login"){a.access(id)}
    assertEquals(listOf("refresh-oaiapp_fixture","rotated-1","rotated-1"),refreshed)
    assertFalse(a.accounts().getJSONObject(0).getBoolean("connected"))
  }

  @Test(timeout=10000) fun jwksOutageDoesNotReplaySpentRefreshToken(){
    val a=accounts()
    duration=10
    val id=a.login("",::open)
    duration=3600
    refreshId=true
    keysStatus=503
    failure("network"){a.access(id)}
    keysStatus=200
    assertEquals("next-1",accounts().access(id))
    assertEquals(1,refreshed.size)
    subject="different"
    now+=3600
    failure("identity"){a.access(id)}
    failure("login"){a.access(id)}
    assertEquals(2,refreshed.size)
  }

  @Test(timeout=10000) fun logoutFromAnotherInstanceWinsOverInFlightSignIn(){
    val a=accounts()
    val id=a.login("",::open)
    failure("cancelled"){
      a.login(id){raw->
        assertTrue(accounts().logout(id))
        open(raw)
      }
    }
    failure("login"){a.access(id)}
    assertFalse(a.accounts().getJSONObject(0).getBoolean("connected"))
  }

  @Test(timeout=10000) fun denyOrCancelBeforeExchangeNeverCreatesAccount(){
    val a=accounts()
    failure("cancelled"){a.login(""){throw Failure("cancelled")}}
    failure("browser"){a.login(""){throw IllegalStateException()}}
    failure("declined"){
      a.login(""){raw->
        val url=raw.toHttpUrl()
        val local=url.queryParameter("redirect_uri")!!.toHttpUrl()
        val state=url.queryParameter("state")!!
        Socket(local.host,local.port).use{
          it.getOutputStream().write(("GET /auth/callback?error=access_denied&state=$state HTTP/1.1\r\n"+
            "Host: 127.0.0.1:"+local.port+"\r\n\r\n").toByteArray())
        }
      }
    }
    assertEquals(0,a.accounts().length())
  }

  @Test fun renewalRetainsScopeOnlyWhenAbsentAndRequiresReplacement(){
    val previous=JSONObject().put("scope",scope).put("idToken","verified-id")
    val reply=JSONObject().put("access_token","new-access").put("token_type","Bearer")
      .put("expires_in",900).put("earliest_refresh_at",java.time.Instant.ofEpochSecond(now+840).toString())
    failure("identity"){ChatGptOAuth.grant(reply,previous,now)}
    reply.put("refresh_token","new-refresh")
    val next=ChatGptOAuth.grant(reply,previous,now)
    assertEquals(now+840,next.getLong("earliest"))
    assertEquals(now+900,next.getLong("expires"))
    assertEquals("verified-id",next.getString("idToken"))
    assertTrue(ChatGptOAuth.permitted(next))
    assertFalse(ChatGptOAuth.permitted(ChatGptOAuth.grant(reply.put("scope","openid"),previous,now)))
    val identityOnly=JSONObject().put("id_token","verified-id").put("scope","openid profile")
    assertFalse(ChatGptOAuth.permitted(ChatGptOAuth.grant(identityOnly,null,now)))
  }

  @Test(timeout=10000) fun cancelClosesLoopbackAndDoesNotLockDirectory(){
    val a=accounts()
    val pool=Executors.newSingleThreadExecutor()
    val started=CountDownLatch(1)
    try{
      val task=pool.submit<String>{
        try{a.login(""){started.countDown()}}catch(e:Failure){e.code}
      }
      assertTrue(started.await(4,TimeUnit.SECONDS))
      assertEquals(0,accounts().accounts().length())
      failure("busy"){a.login("",::open)}
      a.cancel()
      assertEquals("cancelled",task.get(3,TimeUnit.SECONDS))
      assertEquals(0,a.accounts().length())
    }finally{a.cancel();pool.shutdownNow()}
  }

  @Test(timeout=10000) fun callbackAcceptsLiteralOrEncodedPlusWithoutDoubleDecoding(){
    val sessions=accounts()
    sentCode="part+plus%2B"
    callbackCode="part+plus%252B"
    val id=sessions.login("",::open)
    callbackCode="part%2Bplus%252B"
    assertEquals(id,sessions.login(id,::open))
  }

  @Test(timeout=10000) fun expiredIdentityIsNotOfferedToTheBrowserButConsentCanBeRequested(){
    val sessions=accounts()
    scope="openid"
    failure("permission"){sessions.login("",::open)}
    val id=sessions.accounts().getJSONObject(0).getString("id")
    now+=3601
    scope+=" "+ChatGptOAuth.DIRECT
    assertEquals(id,sessions.login(id,::open))
    assertNull(browser.last().queryParameter("id_token_hint"))
    assertEquals("consent",browser.last().queryParameter("prompt"))
  }

  @Test(timeout=10000) fun signedDatesUseBoundedIssuerTimeWithoutExtendingAccessLifetime(){
    issuerTime=now+60
    duration=10
    val sessions=accounts()
    val id=sessions.login("",::open)
    duration=3600
    refreshId=true
    assertEquals("next-1",sessions.access(id))
    issuerTime=now+121
    failure("identity"){sessions.login(id,::open)}
    assertEquals("next-1",sessions.access(id))
  }

  @Test(timeout=10000) fun expiredPendingSessionRenewsOnceAfterItsIdentityIsVerified(){
    val sessions=accounts()
    duration=10
    val id=sessions.login("",::open)
    refreshId=true
    duration=3600
    keysStatus=503
    failure("network"){sessions.access(id)}
    now+=3700
    keysStatus=200
    assertEquals("next-2",accounts().access(id))
    assertEquals("next-2",sessions.access(id))
    assertEquals(listOf("refresh-oaiapp_fixture","rotated-1"),refreshed)
  }

  @Test(timeout=10000) fun transientClockSkewDuringRefreshPreservesRotatedPendingGrant(){
    val sessions=accounts()
    duration=10
    val id=sessions.login("",::open)
    now+=20
    refreshId=true
    duration=3600
    // Simulate a local device clock lagging 5 minutes behind the issuer's iat.
    issuerTime=now+300
    failure("identity"){sessions.access(id)}
    // Once the device clock syncs via NTP, the saved pending grant verifies and recovers cleanly.
    now+=300
    assertEquals("next-1",sessions.access(id))
    assertEquals(listOf("refresh-oaiapp_fixture"),refreshed)
  }

  @Test(timeout=10000) fun retrySignInReusesUnverifiedDynamicClientSlot(){
    val sessions=accounts()
    deniedPath="/api/accounts/oauth/token"
    failure("region"){sessions.login("",::open)}
    assertEquals(1,sessions.accounts().length())
    val firstId=sessions.accounts().getJSONObject(0).getString("id")
    deniedPath=null
    assertEquals(firstId,sessions.login("",::open))
    assertEquals(1,sessions.accounts().length())
    assertTrue(sessions.accounts().getJSONObject(0).getBoolean("connected"))
  }

  @Test fun invalidationBetweenReadAndPublicationDiscardsTheStaleDirectory(){
    val cache=ChatGptConnections.Directory()
    var loads=0
    val rows=cache.rows{
      if(++loads==1){cache.invalidate();JSONArray().put("previous")}else JSONArray()
    }
    assertEquals(2,loads)
    assertEquals(0,rows.length())
    assertSame(rows,cache.rows{error("expected current cache")})
  }

  @Test fun signatureAndClaimsAndIssuerEndpointsAreChecked(){
    fun verify(value:String)=ChatGptOAuth.verify(value,client,nonce,now,jwks)
    val signed=jwt()
    assertEquals(subject,verify(signed).subject)
    failure("identity"){verify(signed.substringBeforeLast('.')+".AA")}
    for(field in listOf("iss","aud","nonce","azp","sub")){
      failure("identity"){verify(jwt{it.put(field,if(field=="sub")"" else "mismatch")})}
    }
    failure("identity"){verify(jwt{it.put("exp",now)})}
    failure("identity"){verify(jwt{it.put("aud",JSONArray().put(client).put("other"))})}
    keysUri="https://untrusted.invalid/keys"
    failure("network"){ChatGptOAuth(transport).identity(signed,client,nonce,now)}
  }

  companion object {
    private val pair=KeyPairGenerator.getInstance("RSA").apply{initialize(2048)}.generateKeyPair()
    private fun encode(bytes:ByteArray)=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    private fun unsigned(bytes:ByteArray)=encode(if(bytes[0].toInt()==0)bytes.copyOfRange(1,bytes.size) else bytes)
    private val jwks=(pair.public as RSAPublicKey).let{key->
      JSONObject().put("keys",JSONArray().put(JSONObject().put("kid","fixture").put("use","sig")
        .put("alg","RS256").put("kty","RSA").put("n",unsigned(key.modulus.toByteArray()))
        .put("e",unsigned(key.publicExponent.toByteArray()))))
    }
  }
}
