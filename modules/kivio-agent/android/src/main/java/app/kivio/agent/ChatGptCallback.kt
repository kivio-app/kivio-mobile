package app.kivio.agent

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrl
import okio.buffer
import okio.source
import org.json.JSONObject
import app.kivio.agent.ChatGptAccounts.Failure

/** One cancellable browser operation. A new authorization always gets fresh
 * proof, even on the single recovery attempt after an expired code. */
internal class ChatGptLogin(val id:String){
  val deadline=System.nanoTime()+TimeUnit.MINUTES.toNanos(5)
  private var stopped=false
  private var abort:(()->Unit)?=null
  @Synchronized fun check(){
    if(stopped || Thread.currentThread().isInterrupted)throw Failure("cancelled")
  }
  @Synchronized fun cancel(){
    stopped=true
    abort?.let{runCatching{it()}}
    abort=null
  }
  @Synchronized fun watch(cancel:(()->Unit)?){
    check()
    abort=cancel
  }
  @Synchronized fun <T> commit(block:()->T):T {
    check()
    return block()
  }
}

internal class ChatGptCallback(private val login:ChatGptLogin,private val registration:JSONObject?,
    private val now:Long=System.currentTimeMillis()/1000,private val allowHint:Boolean=true){
  var usedHint=false
    private set
  private val client=registration?.getString("client")?:DYNAMIC
  private val state=random()
  val nonce=random()
  val verifier=random()
  lateinit var redirect:String
    private set
  class Code(val client:String,val value:String)

  fun waitForCode(host:String,open:(String)->Unit):Code {
    val local=InetAddress.getByName("127.0.0.1")
    try {
      ServerSocket(0,4,local).use{server->
        login.watch{server.close()}
        val authority="127.0.0.1:"+server.localPort
        redirect="http://$authority/auth/callback"
        val url=authorization(host)
        try{open(url)}catch(e:Failure){throw e}catch(_:Exception){throw Failure("browser")}
        val deadline=login.deadline
        while(true){
          login.check()
          val left=TimeUnit.NANOSECONDS.toMillis(deadline-System.nanoTime())
          if(left<=0)throw Failure("timeout")
          server.soTimeout=left.coerceAtMost(1000).toInt()
          val socket=try{server.accept()}catch(_:SocketTimeoutException){continue}
          socket.use{
            login.watch{server.close();socket.close()}
            val request=try{
              if(socket.inetAddress!=local)null else read(socket,authority)
            }catch(_:IOException){null}
            val code=try{request?.let(::parse)}catch(e:Failure){
              respond(socket,false)
              throw e
            }
            respond(socket,code!=null)
            login.watch{server.close()}
            if(code!=null)return code
          }
        }
      }
    }catch(_:IOException){
      login.check()
      throw Failure("callback")
    }finally{login.watch(null)}
  }

  private fun authorization(host:String):String{
    val digest=MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
    val url=(ChatGptOAuth.ISSUER+"/api/accounts/authorize").toHttpUrl().newBuilder()
      .addQueryParameter("client_id",client).addQueryParameter("response_type","code")
      .addQueryParameter("ext_agent_host_id",host).addQueryParameter("redirect_uri",redirect)
      .addQueryParameter("scope","openid profile email offline_access resource.invoke "+ChatGptOAuth.DIRECT)
      .addQueryParameter("resource",ChatGptOAuth.RESOURCE).addQueryParameter("state",state)
      .addQueryParameter("nonce",nonce).addQueryParameter("code_challenge_method","S256")
      .addQueryParameter("code_challenge",encoder.encodeToString(digest))
    if(client==DYNAMIC)url.addQueryParameter("agent_name_hint","Kivio")
    else {
      val session=registration?.optJSONObject("session")
      val hint=session?.optString("idToken").orEmpty()
      if(hint.isNotEmpty() && !ChatGptOAuth.permitted(session))url.addQueryParameter("prompt","consent")
      if(allowHint && hint.isNotEmpty() && session!=null && session.optLong("hintExpires")>now){
        usedHint=true
        url.addQueryParameter("id_token_hint",hint)
      }
    }
    return url.build().toString()
  }

  // Invalid requests (including favicon or foreign state) never consume the
  // pending authorization. Accept only the exact loopback origin and path.
  private fun read(socket:Socket,authority:String):String? {
    socket.soTimeout=2000
    val stream=socket.source().buffer()
    stream.timeout().deadline(2,TimeUnit.SECONDS)
    val line=stream.readUtf8LineStrict(16384).split(' ')
    if(line.size!=3 || line[0]!="GET" || line[2] !in setOf("HTTP/1.0","HTTP/1.1") ||
      !line[1].startsWith("/auth/callback?") || '#' in line[1])return null
    var budget=16384L
    var matched=false
    while(budget>0){
      val header=stream.readUtf8LineStrict(budget)
      if(header.isEmpty())return if(matched)line[1].substringAfter('?') else null
      if(header.substringBefore(':').equals("host",true)){
        if(matched || header.substringAfter(':').trim()!=authority)return null
        matched=true
      }
      budget-=header.length+2
    }
    return null
  }

  private fun parse(query:String):Code?{
    val values=mutableMapOf<String,String>()
    try{
      for(pair in query.split('&')){
        val key=URLDecoder.decode(pair.substringBefore('='),"UTF-8")
        // Preserve a literal plus in a URI authorization code. State,
        // client and errors keep their strict original decoding rules.
        val raw=pair.substringAfter('=',"")
        val value=URLDecoder.decode(if(key=="code")raw.replace("+","%2B") else raw,"UTF-8")
        if(values.put(key,value)!=null)return null
      }
    }catch(_:IllegalArgumentException){return null}
    if(values["state"]!=state)return null
    if(values["error"]==ChatGptOAuth.REGION_CODE || values["error_code"]==ChatGptOAuth.REGION_CODE)
      throw Failure("region")
    if("error" in values)throw Failure("declined")
    val issued=values["client_id"]?:client
    if(client!=DYNAMIC && issued!=client)throw Failure("identity")
    if(issued==DYNAMIC || !clientId.matches(issued))throw Failure("callback")
    val code=values["code"]?.takeIf{it.length in 1..8192 && it.all{ch->ch in '!'..'~'}}
      ?:throw Failure("callback")
    return Code(issued,code)
  }

  private fun respond(socket:Socket,ok:Boolean){
    val status=if(ok)"200 OK" else "400 Bad Request"
    val body=if(ok)"Return to Kivio to finish signing in. 请返回 Kivio 完成登录。"
      else "Return to Kivio to check sign-in. 请返回 Kivio 检查登录状态。"
    val bytes=body.toByteArray()
    runCatching {
      val out=socket.getOutputStream()
      out.write(("HTTP/1.1 $status\r\nContent-Type: text/plain; charset=utf-8\r\n"+
        "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\n"+
        "Content-Length: "+bytes.size+"\r\nConnection: close\r\n\r\n").toByteArray())
      out.write(bytes)
      out.flush()
    }
  }

  companion object {
    private const val DYNAMIC="dynamic_agent_client"
    private val clientId=Regex("[a-zA-Z0-9._-]{1,512}")
    private val entropy=SecureRandom()
    private val encoder=Base64.getUrlEncoder().withoutPadding()
    private fun random()=encoder.encodeToString(ByteArray(32).also(entropy::nextBytes))
  }
}
