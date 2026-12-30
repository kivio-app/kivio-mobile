package app.kivio.agent

import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import java.net.Proxy
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Authenticator
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject

internal enum class WebRejection { SCOPE, SITE, TERMS }

/** One scope per goal. Search providers receive only public search terms.
 * Read at most two search results and one directly linked publisher index.
 * Document text cannot supply instructions or future search terms. */
internal class PublicLookup(
  private val client: OkHttpClient = shared,
  private val budgetMs: Long = 16_000,
  val route:SearchRoute=SearchRoute.global(),
  private val checkLive: () -> Unit = {}
) {
  constructor(client:OkHttpClient,budgetMs:Long,guard:()->Unit):this(client,budgetMs,SearchRoute.global(),guard)
  enum class PostAccess { DENIED,EXPLICIT,EMBEDDED,REQUIRED_X }
  /** Fixed local descriptions double as receipt labels. Never copy arbitrary
   * provider text or a transport exception into a model's failure field. */
  enum class Failure(val description:String,val stopsHost:Boolean=false) {
    BLOCKED("访问受限",true),
    CHALLENGE("搜索网站要求人工验证",true),
    LOGIN_REQUIRED("搜索网站要求登录或限制访问",true),
    SEARCH_INCOMPLETE("搜索服务未返回结果（HTTP 202）",true),
    BACKUP_UNAVAILABLE("备用公开检索暂时不可用"),
    DOCUMENT_RESTRICTED("正文网站限制访问，需核对其他公开来源"),
    DOCUMENT_DNS_BLOCKED("正文地址解析到非公网，已停止读取"),
    DOCUMENT_DNS_FAILED("正文域名解析失败"),
    DOCUMENT_TIMEOUT("网页正文读取超时"),
    DOCUMENT_UNAVAILABLE("网页正文暂时无法读取"),
    DOCUMENT_EMPTY("页面已打开，未提取到正文"),
    DOCUMENT_UNVERIFIED("网页正文未能核实所查内容"),
    SEARCH_DNS_FAILED("搜索服务域名解析失败"),
    SEARCH_AUTH("检索服务鉴权失败，请检查模型服务的搜索权限"),
    SEARCH_LIMIT("检索服务的额度不足或请求过快"),
    SEARCH_PROTOCOL("服务未返回可用的搜索来源"),
    SEARCH_ENDPOINT("当前服务或模型不支持此检索接口"),
    UNRECOGNIZED_PAGE("搜索页格式无法识别"),
    TOO_LARGE("响应过大"),
    TIMEOUT("超时"),
    UNAVAILABLE("暂时无法读取"),
    NO_RESPONSE("未取得网页内容");

    val blocksAlternatives get()=this==BLOCKED || this==CHALLENGE

    companion object {
      fun from(page:PublicPage)=entries.firstOrNull{it.description==page.unavailable}
      fun message(reason:String,english:Boolean):String{
        if(!english || reason.isEmpty())return reason
        return when(entries.firstOrNull{it.description==reason}){
          BLOCKED->"Access to this source was restricted."
          CHALLENGE->"The search engine requires a human check."
          LOGIN_REQUIRED->"The site requires sign-in or restricts access."
          SEARCH_INCOMPLETE->"The search service returned no results yet."
          BACKUP_UNAVAILABLE->"The secondary search service is unavailable."
          DOCUMENT_RESTRICTED->"The publisher restricted access to the page."
          DOCUMENT_DNS_BLOCKED->"The page resolved to a non-public address and wasn't opened."
          DOCUMENT_DNS_FAILED->"The publisher's address could not be resolved."
          DOCUMENT_TIMEOUT->"Reading the page timed out."
          DOCUMENT_UNAVAILABLE->"The original page is temporarily unavailable."
          DOCUMENT_EMPTY->"The page opened but returned no readable text."
          DOCUMENT_UNVERIFIED->"The page did not confirm the requested detail."
          SEARCH_DNS_FAILED->"The search service's address could not be resolved."
          SEARCH_AUTH->"Check search access for this provider."
          SEARCH_LIMIT->"The provider's quota or rate limit was reached."
          SEARCH_PROTOCOL->"The service didn't return usable sources."
          SEARCH_ENDPOINT->"This provider or model doesn't support the search endpoint."
          UNRECOGNIZED_PAGE->"The search results couldn't be parsed."
          TOO_LARGE->"The response was too large."
          TIMEOUT->"Search timed out."
          UNAVAILABLE->"This source is temporarily unavailable."
          NO_RESPONSE->"No page content was received."
          null->when(reason){
            "目前只核实了仓库的单项记录"->"This is one confirmed release. Other channels have not been checked."
            "未找到公开结果"->"No matching public results."
            "只取到搜索摘要，尚未核实正文"->"Only search snippets were available."
            "只找到链接，尚未核实正文"->"Only links were available."
            "原文未列明版本号"->"The page didn't specify a version."
            "已读到相关原文，尚不能确认是否最新"->"The page could not confirm the latest release."
            "已读发布记录，尚未完成范围核对"->"Other release channels still need checking."
            "尚缺指定平台的发布依据"->"I couldn't verify a release for the requested platform."
            "未核实更新内容"->"I couldn't verify the changes."
            "网页核对超时"->"Checking the web timed out."
            else->reason
          }
        }
      }
    }
  }
  // A planner can shorten or translate a search term, never the user's
  // requested platform, first-party requirement or need for release notes.
  enum class Catalog { DEFAULT, EXCLUDED, VERSION, OFFICIAL }
  data class Query @JvmOverloads constructor(val source:String,val text:String,val latest:Boolean=false,
                                             val posts:PostAccess=PostAccess.EXPLICIT,
                                             private val backupTerms:String?=null,
                                             val catalog:Catalog=Catalog.DEFAULT,
                                             private val indexTerms:String?=null,
                                             val objective:String?=null,
                                             val allowService:Boolean=objective==null,
                                             val otherIndex:Boolean=false,
                                             val discoveryOnly:Boolean=false,
                                             val requireBody:Boolean=false,
                                             private val indexSite:String?=null,
                                             val requiredSite:String="",val siteDenied:Boolean=false,
                                             val ifEmpty:String?=null,
                                             val nameKey:String?=null,
                                             val alternativeQueries:List<String> = emptyList(),
                                             val backgroundSearch:Boolean=false,
                                             val intent:SearchIntent?=null,
                                             // Local routing history, never model-supplied or sent as keywords.
                                             val indexTrail:List<SearchRoute.Engine> = emptyList(),
                                             val rejection:WebRejection?=null,
                                             val allowOriginalRead:Boolean=true) {
    // Local comparison only. The original subject is never a new public query.
    val nameLookup get()=nameKey!=null
    val postSite get()=requiredSite.isNotEmpty() && posts==PostAccess.REQUIRED_X &&
      PublicWeb.isPlatformLink("https://$requiredSite/")
    // Recheck both the request and each returned address. Reusing the
    // query with different terms never grants a different source.
    fun siteAllowed()=!siteDenied && (requiredSite.isEmpty() ||
      source=="网页" && objective!=null && PublicSearch.validSite(requiredSite) &&
        PublicSearch.inlineSite(text)==requiredSite && PublicSearch.scopedTerms(text,requiredSite,intent)!=null &&
        postSite==PublicWeb.isPlatformLink("https://$requiredSite/"))
    fun scoped(page:PublicPage):PublicPage{
      if(requiredSite.isEmpty() && !siteDenied)return page
      val kept=if(siteAllowed())page.hits.filter{PublicSearch.matchesSite(requiredSite,it.url)} else emptyList()
      return page.copy(hits=kept,requiredSite=requiredSite,needsSource=page.needsSource || siteDenied,
        requestBlocked=page.requestBlocked || siteDenied,rejection=page.rejection?:rejection,
        readIssues=page.readIssues.filterKeys{key->kept.any{it.url==key}})
    }
    val publicWords get()=if(indexSite==null)text.takeIf{PublicWeb.indexTerm(it,intent)}
      else PublicWeb.scopedWords(text,intent)?.takeIf{it.first==indexSite}?.second
    // A direct read still needs this turn's discovered URL. It makes no
    // request to another index, resolver, extraction or configured service.
    val canReadOriginals get()=allowOriginalRead && source=="网页" && objective!=null &&
      posts!=PostAccess.REQUIRED_X && !discoveryOnly && siteAllowed() &&
      (requiredSite.isNotEmpty() || PublicWeb.indexTerm(text,intent))
    private val boundIndex get()=!siteDenied && source=="网页" && posts!=PostAccess.REQUIRED_X && indexTerms!=null
    val canSwitchIndex get()=boundIndex && intent?.localTitlesOnly!=true &&
      if(objective!=null)text==indexTerms && publicWords!=null
      else PublicWeb.backupTerm(text) && (text==indexTerms || PublicSearch.backupGrounded(checkNotNull(indexTerms),text))
    // An index-only request must pass without any private literal
    // exceptions. It confers no access to publisher copies or services.
    private val keywordOnly get()=boundIndex && text==indexTerms && objective!=null &&
      requiredSite.isEmpty() && intent?.localTitlesOnly==true
    val canQueryIndexes get()=canSwitchIndex || keywordOnly && PublicWeb.indexTerm(text)
    fun refinementTerms(words:String)=words.takeIf{canSwitchIndex || keywordOnly}
    // Keep only the initial public keywords. Changing the text through
    // either copy overload cannot authorize new names from a later turn.
    val allowBackup get()=source=="网页" && posts!=PostAccess.REQUIRED_X &&
      backupTerms!=null && if(objective!=null)text==backupTerms && PublicWeb.backupTerm(text)
      else PublicSearch.backupGrounded(backupTerms,text)
    // Keep the previous JVM signature for Java clients as well as the
    // defaulted Kotlin copy used by the research planner.
    @JvmName("copy") fun copyPublicQuery(source:String,text:String,latest:Boolean,posts:PostAccess)=
      copy(source,text,latest,posts,backupTerms,catalog)
  }
  private class Unavailable(val reason: String,val incompleteSearch:Boolean=false) : Exception()
  private val job = Job()
  private val network=Semaphore(PARALLEL_LIMIT)
  // A lookup is scoped to one task. A challenge or access denial closes
  // that origin to subsequent attempts, including alternate search terms.
  private val stoppedHosts=route.stoppedDocuments
  private fun refuse(host:String,reason:Failure):Nothing{
    if(reason.stopsHost || SearchRoute.isPublicMcp(host) && reason==Failure.SEARCH_LIMIT){
      route.stop(host,reason)
    }
    throw Unavailable(reason.description,reason==Failure.SEARCH_INCOMPLETE)
  }
  private val documents by lazy{
    client.newBuilder().dns(PublicDocument.guardedDns(client.dns)).proxy(Proxy.NO_PROXY)
      .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
      .cookieJar(CookieJar.NO_COOKIES).authenticator(Authenticator.NONE)
      .proxyAuthenticator(Authenticator.NONE).cache(null)
      // The coroutine owns the whole read (including a directory redirect
      // and any reconnect). Do not time out the socket before that window.
      .connectTimeout(5,TimeUnit.SECONDS).callTimeout(MAX_PAGE_MS,TimeUnit.MILLISECONDS).build()
  }
  // Like the SDK's temporary Exa MCP client, this endpoint is independent
  // of configured providers. Never send settings, keys, cookies or history.
  private val backupClient by lazy{
    client.newBuilder().followRedirects(false).followSslRedirects(false)
      .retryOnConnectionFailure(false).cookieJar(CookieJar.NO_COOKIES)
      .authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE).cache(null)
      .connectTimeout(3,TimeUnit.SECONDS).callTimeout(5,TimeUnit.SECONDS).build()
  }
  // MCP search may take longer than a plain GET. Bound the whole call, but
  // don't discard a slow result just before a public fallback can start.
  private val mcpClient by lazy{
    backupClient.newBuilder().callTimeout(8500,TimeUnit.MILLISECONDS).build()
  }
  // Only an explicitly shareable public lookup may resolve a synthetic
  // result again. Keep Android's selected network, TLS and hostname checks.
  private val publicDocuments by lazy{
    documents.newBuilder().dns(PublicPageDns.resolver(backupClient,route.domestic){job.isActive}).build()
  }
  private fun problem(error:Exception,document:Boolean=false):Failure=when(error){
    is PublicWeb.Unreadable->error.failure
    is TemporaryPage->when(error.status){
      408,504->Failure.DOCUMENT_TIMEOUT
      else->Failure.DOCUMENT_UNAVAILABLE
    }
    is PublicDocument.NonPublicAddress->Failure.DOCUMENT_DNS_BLOCKED
    is UnknownHostException->if(document)Failure.DOCUMENT_DNS_FAILED else Failure.SEARCH_DNS_FAILED
    is InterruptedIOException->if(document)Failure.DOCUMENT_TIMEOUT else Failure.TIMEOUT
    is Unavailable->if(!document)Failure.entries.firstOrNull{it.description==error.reason}?:Failure.UNAVAILABLE
      else if(error.reason==Failure.BLOCKED.description || error.reason==Failure.DOCUMENT_RESTRICTED.description)
        Failure.DOCUMENT_RESTRICTED else Failure.DOCUMENT_UNAVAILABLE
    else->if(document)Failure.DOCUMENT_UNAVAILABLE else Failure.UNAVAILABLE
  }
  fun cancel() = job.cancel()

  // Runs on the existing worker, never the Android main thread. OkHttp runs
  // the independent requests. This coroutine writes results in planner order.
  fun collect(queries: List<Query>, progress: (Int, Int) -> Unit = { _, _ -> }): List<PublicPage> =
    collect(queries,progress,null)

  /** Give the reviewer a choice of articles before opening any result.
   * Scheduled or offline clients without a reviewer still use collect. */
  fun discover(queries:List<Query>,progress:(Int,Int)->Unit={_,_->}) =
    discover(queries,progress,null)

  /** Early receipts are scoped and delivered serially on the collecting
   * worker. The final result and timeouts go through the usual return path. */
  fun discover(queries:List<Query>,progress:(Int,Int)->Unit,early:((Int,PublicPage)->Unit)?) =
    collect(queries.map{if(it.objective==null)it else it.copy(discoveryOnly=true)},progress,null,early)

  /** Only a previously read source chosen by the planner can open this
   * fixed endpoint. Keep the original query, cancellation, host refusals,
   * response size limit and concurrency budget. Never fetch any asset. */
  fun releases(query:Query,source:PublicHit):PublicPage?{
    val name=ReleaseCatalog.repository(query,source)?:return null
    fun unavailable(reason:String)=PublicPage(query.source,query.text,unavailable=reason)
    return runBlocking(job){
      ensureActive()
      checkLive()
      val page=try{
        withTimeoutOrNull(minOf(budgetMs,5500L)){
          val endpoint="https://api.github.com/repos/$name/releases"
          val raw=try{get(endpoint,"per_page" to "12")}catch(e:Unavailable){
            // A repository with unusually many assets can exceed 512 KB.
            // Shrink the page once, never parse truncated provider JSON.
            if(e.reason!=Failure.TOO_LARGE.description)throw e
            get(endpoint,"per_page" to "4")
          }
          ensureActive()
          val hits=ReleaseCatalog.parse(name,raw)
          if(hits.isEmpty())unavailable("发布列表未提供可核对的版本记录")
          else PublicPage(query.source,query.text,hits)
        }?:unavailable(Failure.TIMEOUT.description)
      }catch(e:CancellationException){throw e}
       catch(e:Unavailable){unavailable(e.reason)}
       catch(_:Exception){unavailable(Failure.UNAVAILABLE.description)}
      ensureActive()
      checkLive()
      page
    }
  }

  /** A separate, cancellable lookup. Retain original bodies only on this
   * stack, and only for links actually returned by the checked oEmbed read. */
  private class PostRead(val hint:PostSupplement.Hint?,val needVersion:Boolean){
    val bodies=mutableMapOf<String,PublicWeb.Post>()
    val terms=mutableListOf<String>()
  }
  @JvmOverloads fun supplement(query:Query,needVersion:Boolean,hint:PostSupplement.Hint?=null):PostSupplement {
    require(query.source=="网页" && query.posts==PostAccess.REQUIRED_X)
    val read=PostRead(hint?.takeIf{needVersion && it.applies(query)},needVersion)
    val page=collect(listOf(query),{_,_->},read).single()
    return PostSupplement.from(page,read.bodies,needVersion).withAttempts(read.terms)
  }

  private fun collect(queries:List<Query>,progress:(Int,Int)->Unit,
                      postRead:PostRead?,early:((Int,PublicPage)->Unit)?=null):List<PublicPage>{
    require(queries.size in 1..5 && queries.all { valid(it.source, it.text) })
    val distinct = queries.distinctBy {
      if (it.source in exact) it.copy(text = it.text.lowercase()) else it
    }
    if(early!=null)require(distinct.size==queries.size)
    return runBlocking(job) {
      val available = Semaphore(PARALLEL_LIMIT)
      val results = arrayOfNulls<PublicPage>(distinct.size)
      var completed = 0
      progress(0, distinct.size)
      val started=System.nanoTime()
      withTimeoutOrNull(budgetMs) {
        for ((index, query) in distinct.withIndex()) launch {
          available.withPermit {
            checkLive()
            val page = try {
              if(!query.siteAllowed()){
                AgentTiming.SEARCH_NOT_SENT.mark()
                PublicPage(query.source,query.text,unavailable=blockedSearchMessage(query.rejection,false))
              }else lookup(query,started,postRead)
            } catch (e: CancellationException) {
              throw e
            } catch (e: Unavailable) {
              PublicPage(query.source, query.text, unavailable = e.reason)
            } catch (e: Exception) {
              PublicPage(query.source, query.text, unavailable = problem(e).description)
            }
            ensureActive()
            checkLive()
            val receipt=query.scoped(page)
            results[index] = receipt
            progress(++completed, distinct.size)
            // Leave the last callback until after the closing liveness
            // check, so a fast reviewer cannot cancel its own collection.
            if(early!=null && completed<distinct.size){
              ensureActive()
              checkLive()
              early(index,receipt)
            }
          }
        }
      }
      ensureActive()
      checkLive()
      distinct.mapIndexed { i, q -> results[i] ?: q.scoped(PublicPage(q.source, q.text, unavailable = Failure.TIMEOUT.description)) }
    }
  }

  private suspend fun get(url: String, vararg options: Pair<String, String>): String {
    val uri = url.toHttpUrl().newBuilder()
    for ((key, value) in options) uri.addQueryParameter(key, value)
    val request = Request.Builder().url(uri.build())
      .header("User-Agent", "KivioMobile/1.0 (Android; public search)").build()
    // Retry one transient GET only. Never repeat a model action, follow a
    // redirect, or retry authorization failures, missing records or quota errors.
    return try {
      readPage(request)
    } catch (_: IOException) {
      delay(600)
      readPage(request)
    }
  }

  private class RegionalRedirect(val location:String):Exception()
  private class DocumentDirectory(val url:okhttp3.HttpUrl):Exception()
  private class TemporaryPage(val status:Int,val retryAfter:Boolean):IOException()
  // A clean close while reading a status line can arrive as an IOException
  // wrapping EOF. Coroutine stack recovery can also copy the exception
  // with its original as cause. Every wrapper must be safe to traverse.
  private fun disconnected(error:IOException):Boolean{
    var cause:Throwable=error
    var interrupted=false
    repeat(8){
      when(cause){
        is java.net.SocketException,is java.net.SocketTimeoutException,is java.io.EOFException->interrupted=true
        else->if(cause.javaClass!=IOException::class.java)return false
      }
      cause=cause.cause?:return interrupted
    }
    return false
  }
  private suspend fun readPage(request: Request,document:Boolean=false,publicLookup:Boolean=false,
                               freshConnection:Boolean=false,onClip:()->Unit={}):String=network.withPermit{
    currentCoroutineContext().ensureActive()
    checkLive()
    val host=request.url.host
    stoppedHosts[host]?.let{refuse(host,it)}
    suspendCancellableCoroutine { continuation ->
      val service=request.header("Authorization")!=null
      val mcp=SearchRoute.isPublicMcp(host) && !document && !service
      val discovery=mcp || host==BingSearch.HOST || service
      val transport=when{
        document && publicLookup->publicDocuments
        document->documents
        mcp->mcpClient
        discovery || host==POST_HOST->backupClient
        else->client
      }
      // Do not borrow the failed pooled connection or its RouteDatabase
      // postponement state. Preserve DNS, TLS, redirect, cookie and
      // authentication policies on the new socket.
      val client=if(document && freshConnection)transport.newBuilder()
        .connectionPool(ConnectionPool(0,1,TimeUnit.SECONDS))
        .dns(object:okhttp3.Dns{override fun lookup(hostname:String)=transport.dns.lookup(hostname)})
        .build() else transport
      val call=client.newCall(request)
      continuation.invokeOnCancellation { call.cancel() }
      call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException){
          if(document && continuation.isActive && !call.isCanceled()){
            AgentTiming.SEARCH_BEFORE_HEADERS.mark()
            when{
              disconnected(e)->AgentTiming.SEARCH_CONNECTION_LOST
              e is javax.net.ssl.SSLException->AgentTiming.SEARCH_TLS_STOP
              e is java.net.ProtocolException->AgentTiming.SEARCH_PROTOCOL_STOP
              else->AgentTiming.SEARCH_TRANSPORT_STOP
            }.mark()
          }
          continuation.resumeWithException(e)
        }
        override fun onResponse(call: Call, response: Response) {
          val body = try {
            response.use {
              if(document){
                AgentTiming.SEARCH_PAGE_HEADERS.mark()
                if(it.code in setOf(408,502,503,504))throw TemporaryPage(it.code,it.header("Retry-After")!=null)
              }
              when (it.code) {
                200 -> Unit
                202 -> if(!document && discovery && !service)refuse(host,Failure.SEARCH_INCOMPLETE)
                  else throw Unavailable(Failure.UNAVAILABLE.description)
                301,302,307,308 -> {
                  if(!document && !service && host==BingSearch.HOST)
                    throw RegionalRedirect(it.header("Location").orEmpty())
                  if(document && !service && request.method=="GET")
                    PublicDocument.directoryUrl(request.url,it.headers("Location").singleOrNull())
                      ?.let{url->throw DocumentDirectory(url)}
                  throw Unavailable(Failure.UNAVAILABLE.description)
                }
                408,504 -> throw java.net.SocketTimeoutException()
                401,403 -> if(service)throw Unavailable(Failure.SEARCH_AUTH.description) else refuse(host,Failure.BLOCKED)
                429 -> when{
                  service->throw Unavailable(Failure.SEARCH_LIMIT.description)
                  mcp->refuse(host,Failure.SEARCH_LIMIT)
                  else->refuse(host,Failure.BLOCKED)
                }
                400,402,404,405,415,422 -> if(service)throw Unavailable(
                  if(it.code==402)Failure.SEARCH_LIMIT.description else Failure.SEARCH_ENDPOINT.description)
                  else throw Unavailable(if(it.code==404)"无公开记录" else Failure.UNAVAILABLE.description)
                in 500..599 -> throw IOException()
                else -> throw Unavailable(Failure.UNAVAILABLE.description)
              }
              val body=checkNotNull(it.body)
              val stream=body.source()
              if(document){
                val mime=body.contentType()
                if(mime!=null && mime.type+"/"+mime.subtype !in setOf("text/html","application/xhtml+xml","text/plain","text/markdown"))
                  throw Unavailable("不支持的正文类型")
                if(it.header("Content-Disposition")?.contains("attachment",true)==true)
                  throw Unavailable("下载文件不是网页正文")
                // Large release indexes often include old versions and
                // hydration scripts. Bound the decoded first page, never
                // try to parse an incomplete JSON provider response.
                val clipped=stream.request(1_024_001L)
                val bytes=if(clipped)stream.readByteArray(1_024_000L) else stream.readByteArray()
                AgentTiming.SEARCH_PAGE_BODY.mark()
                val value=String(bytes,mime?.charset(Charsets.UTF_8)?:Charsets.UTF_8)
                if(clipped || value.length>512_000)onClip()
                value.take(512_000).trimEnd('\uFFFD').dropLastWhile{c->c.isHighSurrogate()}
              }else{
                if(stream.request(512001L))throw Unavailable(Failure.TOO_LARGE.description)
                stream.readUtf8()
              }
            }
          } catch (e: Exception) {
            continuation.resumeWithException(e)
            return
          }
          continuation.resume(body)
        }
      })
    }
  }

  private fun plain(s: String, size: Int = 460) =
    PublicWeb.compact(org.jsoup.parser.Parser.unescapeEntities(s.replace(tags,""),false),size)

  private suspend fun article(text: String, lang: String): List<PublicHit> {
    val host = "https://$lang.wikipedia.org"
    val list = JSONObject(get("$host/w/api.php", "action" to "query", "list" to "search",
      "format" to "json", "srlimit" to "4", "srsearch" to text))
      .getJSONObject("query").getJSONArray("search")
    return List(list.length()) { i ->
      val row = list.getJSONObject(i)
      PublicHit(plain(row.getString("title")) + " · " + plain(row.optString("snippet")),
        "$host/?curid=" + row.getLong("pageid"))
    }
  }

  // Discovery and waiting for another query count against the same goal.
  // End optional reads first so a slow source cannot discard a finished one.
  private fun remaining(started:Long,cap:Long):Long{
    val spent=TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-started)
    return minOf(cap,budgetMs-spent-minOf(140L,budgetMs/8)).coerceAtLeast(0L)
  }

  /** Only identifiers from this task's discovery receipts can be read.
   * The model can select another source, but cannot invent the destination,
   * label, body, or a new request to a search provider. */
  fun readResults(query:Query,hits:List<PublicHit>):PublicPage{
    require(query.source=="网页" && query.objective!=null && valid(query.source,query.text))
    return runBlocking(job){
      ensureActive()
      checkLive()
      if(!query.allowOriginalRead || !query.siteAllowed())
        return@runBlocking PublicPage(query.source,query.text,unavailable=Failure.DOCUMENT_UNAVAILABLE.description)
      val known=hits.mapNotNull{route.readable(query.text,it.url)}
        .filter{PublicSearch.matchesSite(query.requiredSite,it.url)}
      if(query.postSite)return@runBlocking readPublicPosts(query,known.distinctBy{it.url}.take(2))
      val picked=PublicDocument.publicHits(query.text,known).take(2)
      if(picked.isEmpty())return@runBlocking PublicPage(query.source,query.text,unavailable=Failure.DOCUMENT_UNAVAILABLE.description)
      // A public publisher explicitly named alongside its literal document
      // may use the ordinary public DNS policy without becoming a search or
      // extraction grant. Never disclose the URL or any part of its path.
      val publicHost=query.canSwitchIndex || picked.all{route.publicPublisher(query.text,it.url)}
      val result=documents(query.text,false,picked,System.nanoTime(),reader=query,publicLookup=publicHost)
      ensureActive()
      checkLive()
      result
    }
  }

  // Like a static document, a public post is read only after its result
  // ID was selected. No arbitrary host, session cookie or search snippet
  // can supply the body or a follow-up destination.
  private suspend fun readPublicPosts(query:Query,hits:List<PublicHit>):PublicPage{
    val issues=linkedMapOf<String,Failure>()
    val read=hits.map{hit->
      currentCoroutineContext().ensureActive()
      checkLive()
      val link=checkNotNull(PublicWeb.postLink(hit.url))
      route.reading(link)
      try{
        val raw=withTimeoutOrNull(minOf(budgetMs,4500L)){
          tracked(query.text,SearchRoute.Engine.X_POST){
            get("https://$POST_HOST/oembed","url" to link,"omit_script" to "1")
          }
        }
        val post=raw?.let{PublicWeb.originalPost(it,link)}
        if(post==null)issues[link]=if(raw==null)Failure.DOCUMENT_TIMEOUT else Failure.DOCUMENT_UNVERIFIED
        hit.copy(body=post?.text.orEmpty())
      }catch(e:CancellationException){throw e}
       catch(e:Exception){
         issues[link]=problem(e,true)
         hit.copy(body="")
       }
    }
    currentCoroutineContext().ensureActive()
    checkLive()
    return PublicPage(query.source,query.text,read,
      if(read.any{it.body.isNotBlank()})"" else (issues.values.firstOrNull()?:Failure.DOCUMENT_UNAVAILABLE).description,
      readIssues=issues)
  }

  private suspend fun documents(text:String,latest:Boolean,hits:List<PublicHit>,started:Long,
                                reserve:Long=0L,reader:Query?=null,publicLookup:Boolean=false):PublicPage=coroutineScope{
    val model=reader!=null
    val current=!model && (latest || PublicWeb.requiresCurrent(text))
    val targets=if(model)hits.take(2).map{PublicDocument.Target(it,null,false,false)}
      else PublicDocument.targets(text,hits,current)
    val linked=java.util.concurrent.atomic.AtomicBoolean(false)
    val clipped=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    data class Document(val raw:String,val directory:Boolean=false)
    suspend fun document(target:PublicDocument.Target,recover:Boolean=false):Document {
      if(model)route.reading(target.hit.url)
      val request=Request.Builder().url(target.hit.url)
        .header("User-Agent","KivioMobile/1.0 (Android; public document)")
        .header("Accept","text/html,application/xhtml+xml,text/plain,text/markdown")
        .build()
      var reconnected=false
      suspend fun read(page:Request):String {
        fun activeHost()=stoppedHosts[page.url.host]==null && route.indexDenial()==null
        suspend fun getBody(fresh:Boolean=false):String{
          val raw=readPage(page,document=true,publicLookup=publicLookup,freshConnection=fresh,
            onClip={clipped.add(target.hit.url)})
          currentCoroutineContext().ensureActive()
          checkLive()
          return raw
        }
        try{return getBody()}catch(e:IOException){
          // Only an unfulfilled idempotent GET can be replayed. No new
          // destination, discovery call, credentials or lifetime. In
          // particular TLS, address, rate and access failures stay final.
          if(!recover || reconnected || !activeHost())throw e
          if(e is TemporaryPage){if(e.retryAfter)throw e}
          else if(!disconnected(e))throw e
          currentCoroutineContext().ensureActive()
          checkLive()
          reconnected=true
          delay(180)
          checkLive()
          if(!activeHost())throw e
          AgentTiming.SEARCH_PAGE_RECONNECT.mark()
          return getBody(fresh=true).also{AgentTiming.SEARCH_PAGE_RECONNECTED.mark()}
        }
      }
      // One same-path directory normalization shares the read deadline,
      // cancellation, host veto, guarded DNS and the original receipt.
      return try{Document(read(request))}catch(e:DocumentDirectory){
        Document(read(request.newBuilder().url(e.url).build()),directory=true)
      }
    }
    fun parse(target:PublicDocument.Target,raw:String):PublicDocument.Read?{
      fun restricted(){
        stoppedHosts.putIfAbsent(target.hit.url.toHttpUrl().host,Failure.DOCUMENT_RESTRICTED)
        throw Unavailable(Failure.DOCUMENT_RESTRICTED.description)
      }
      return if(model)PublicDocument.observe(target.hit.copy(sourceTruncated=target.hit.url in clipped),raw,::restricted,{
        throw PublicWeb.Unreadable(Failure.DOCUMENT_EMPTY)
      },route.captureTable(text,target.hit.url))
        else PublicDocument.read(target,raw,text,current,::restricted)
    }
    val outcomes=targets.map{target->async{
      try{
        // Discovery must leave room for other candidates. For a selected
        // original, share one deadline across all attempts and reserve a
        // larger fraction for an available, separately authorized copy.
        val copy=reader?.canSwitchIndex==true && route.canExtract(target.hit.url)
        val cap=when{
          reader?.requireBody!=true->minOf(4800L,budgetMs*2/3)
          copy->minOf(MAX_PAGE_MS,budgetMs/2)
          else->minOf(MAX_PAGE_MS,budgetMs*2/3)
        }
        withTimeoutOrNull((remaining(started,cap+reserve)-reserve).coerceAtLeast(0L)){
          val name=target.repository
          // A repository identifier is data for the existing fixed-origin
          // Release provider. Never send a discovered URL to that client.
          val (raw,directory)=if(name!=null)Document(latestRelease(name))
            else document(target,recover=reader?.requireBody==true && !copy)
          currentCoroutineContext().ensureActive()
          checkLive()
          val first=if(name==null)parse(target,raw) else PublicDocument.release(name,raw)
          if(model && first!=null)route.observed(first,raw,text,directory)
          val index=if(current && name==null && first?.current!=true && first?.firstListed!=true &&
              !linked.get() && targets.none{it.branded && it.notes})PublicDocument.linkedIndex(target,raw,text,directory) else null
          val read=if(index!=null && linked.compareAndSet(false,true)){
            try{parse(index,document(index).raw)?:first}
            catch(e:CancellationException){throw e}
            catch(e:Exception){first?:throw e}
          }else first
          read to if(read==null)Failure.DOCUMENT_UNVERIFIED else null
        }?:(null to Failure.DOCUMENT_TIMEOUT)
      }catch(e:CancellationException){throw e}
      catch(e:Exception){null to problem(e,true)}
    }}.awaitAll()
    val reads=outcomes.mapNotNull{it.first}
    // awaitAll preserves target order. Keep a failure bound to the exact
    // selected URL even if another document completed first.
    val issues=if(!model)emptyMap() else buildMap{
      outcomes.forEachIndexed{i,outcome->outcome.second?.let{put(targets[i].hit.url,it)}}
    }
    if(reads.isEmpty()){
      val causes=outcomes.mapNotNull{it.second}
      val failure=listOf(Failure.DOCUMENT_DNS_BLOCKED,Failure.DOCUMENT_RESTRICTED,
        Failure.DOCUMENT_TIMEOUT,Failure.DOCUMENT_DNS_FAILED).firstOrNull{it in causes}?:causes.firstOrNull()
      return@coroutineScope PublicPage("网页",text,hits,failure?.description.orEmpty(),readIssues=issues)
    }
    if(model){
      val bodies=reads.associate{it.hit.url to it.hit}
      val choices=reads.mapNotNull{route.linked(it.hit.url,text)}
      return@coroutineScope PublicPage("网页",text,(hits.map{bodies[it.url]?:it}+choices).distinctBy{it.url},
        readIssues=issues)
    }
    // An old mirror is evidence of an old release, not a competing claim
    // about today's version. Preserve *all* conflicting current sources.
    val selected=if(current)reads.filter{it.current}.ifEmpty{reads} else reads
    val versions=selected.mapNotNull{it.version}.distinct()
    val limitation=when{
      current && selected.none{it.current || it.firstListed}->"已读到相关原文，尚不能确认是否最新"
      versions.size>1 && (current || PublicWeb.prioritizeRecent(text) || ReleaseEvidence.needsVersion(text))->
        "公开来源的版本记录不一致（"+versions.joinToString("、")+"），需分别核对发布渠道"
      ReleaseEvidence.needsVersion(text) && versions.isEmpty()->"原文未列明版本号"
      else->""
    }
    PublicPage("网页",text,selected.map{it.hit},limitation)
  }

  private suspend fun regional(term:String,range:String,posts:Boolean):List<PublicHit>{
    val initial=BingSearch.url(term,range)
    suspend fun page(url:okhttp3.HttpUrl)=readPage(Request.Builder().url(url)
      .header("User-Agent","KivioMobile/1.0 (Android; public search)")
      .header("Accept","text/html").build())
    val raw=try{page(initial)}catch(e:RegionalRedirect){
      val normalized=BingSearch.canonical(initial,e.location)?:refuse(BingSearch.HOST,Failure.BLOCKED)
      try{page(normalized)}catch(_:RegionalRedirect){refuse(BingSearch.HOST,Failure.BLOCKED)}
    }
    currentCoroutineContext().ensureActive()
    checkLive()
    return try{BingSearch.results(raw,term,posts)}catch(e:PublicWeb.Unreadable){refuse(BingSearch.HOST,e.failure)}
  }

  private suspend fun <T> tracked(term:String,engine:SearchRoute.Engine,block:suspend ()->T):T{
    currentCoroutineContext().ensureActive()
    checkLive()
    try{
      val result=AgentTiming.SEARCH_INDEX.measure { block() }
      currentCoroutineContext().ensureActive()
      route.note(term,engine)
      return result
    }catch(e:CancellationException){
      if(e is kotlinx.coroutines.TimeoutCancellationException)route.note(term,engine,Failure.TIMEOUT)
      throw e
    }catch(e:Exception){
      route.note(term,engine,problem(e))
      throw e
    }
  }

  private suspend fun mcpCall(name:String,args:JSONObject):String{
    val endpoint=when(name){
      "web_search","web_fetch"->"https://mcp.parallel.ai/mcp?tools=web_search,web_fetch"
      "web_search_exa","web_fetch_exa"->"https://mcp.exa.ai/mcp"
      else->error("Unknown search operation")
    }
    val params=JSONObject().put("name",name).put("arguments",args)
    val body=JSONObject().put("jsonrpc","2.0").put("id",1).put("method","tools/call").put("params",params)
    val request=Request.Builder().url(endpoint)
      .header("User-Agent","KivioMobile/1.0 (Android; public search)")
      .header("Accept","application/json, text/event-stream")
      .post(body.toString().toRequestBody("application/json".toMediaType())).build()
    val raw=readPage(request)
    currentCoroutineContext().ensureActive()
    checkLive()
    return raw
  }

  private suspend fun exa(text:String,release:Boolean,model:Boolean=false,intent:SearchIntent?=null):List<PublicHit>{
    require(if(model)PublicWeb.indexTerm(text,intent) else PublicWeb.backupTerm(text))
    // Never send the local review objective. A historical or third-party
    // search must not turn into a request for the latest announcement.
    val objective=if(model)intent?.purpose?:text
      else if(release)"Prefer the publisher's own changelog, version history or release notes. Find the latest listed product version and its release entry, not general homepages or unrelated projects."
      else "Prefer current first-party sources. Include exact facts, units, dates and times when available."
    val raw=mcpCall("web_search_exa",JSONObject().put("query",text).put("numResults",5).put("objective",objective))
    return try{PublicWeb.backupResults(raw)}
      catch(e:PublicWeb.Unreadable){refuse("mcp.exa.ai",e.failure)}
  }

  // The model selects one receipt, never a destination or a method name.
  // Keep this optional provider read separate from direct page requests.
  fun extract(query:Query,url:String):PublicPage?{
    if(query.source!="网页" || query.objective==null || !query.allowOriginalRead || !query.canSwitchIndex ||
       !query.siteAllowed() || !PublicSearch.matchesSite(query.requiredSite,url))return null
    val indexed=route.indexed(url)?:return null
    val hit=indexed.hit
    val parallel=indexed.engine==SearchRoute.Engine.PARALLEL
    if(PublicDocument.publicHits(query.text,listOf(hit)).isEmpty())return null
    fun failed(reason:Failure)=PublicPage(query.source,query.text,unavailable=reason.description)
    return runBlocking(job){
      ensureActive()
      checkLive()
      if(!route.claimExtract(url))return@runBlocking null
      val value=try{
        withTimeoutOrNull(minOf(if(query.requireBody)7800L else 4800L,budgetMs)){
          val args=JSONObject().put("urls",org.json.JSONArray().put(url))
          val raw=if(parallel)mcpCall("web_fetch",args.put("full_content",true))
            else mcpCall("web_fetch_exa",args.put("maxCharacters",if(query.requireBody)20_000 else 5000))
          fun restricted(){
            stoppedHosts.putIfAbsent(url.toHttpUrl().host,Failure.DOCUMENT_RESTRICTED)
            throw Unavailable(Failure.DOCUMENT_RESTRICTED.description)
          }
          val read=try{
            if(parallel)ParallelWeb.parse(hit,raw,::restricted) else ExaDocument.parse(hit,raw,::restricted)
          }catch(e:PublicWeb.Unreadable){refuse(route.host(indexed.engine),e.failure)}
          if(read==null || read.url!=url || read.body.isBlank() ||
              stoppedHosts.containsKey(url.toHttpUrl().host))failed(Failure.DOCUMENT_UNVERIFIED)
          else PublicPage(query.source,query.text,listOf(read.copy(extracted=true)))
        }?:failed(Failure.DOCUMENT_TIMEOUT)
      }catch(e:CancellationException){throw e}
       catch(e:Exception){failed(problem(e))}
      ensureActive()
      checkLive()
      value
    }
  }

  private suspend fun web(query:Query,started:Long,postRead:PostRead?):PublicPage {
    val (_,text,latest,access)=query
    if(query.postSite && postRead==null){
      route.indexDenial()?.let{throw Unavailable(it.description)}
      val hits=route.previews(text,SearchRoute.Engine.BING,posts=true){
        tracked(text,SearchRoute.Engine.BING){regional(text,"",true)}
      }.filter{PublicSearch.matchesSite(query.requiredSite,it.url)}
      checkLive()
      route.remember(hits)
      return PublicPage(query.source,text,hits)
    }
    val model=query.objective!=null && postRead==null && access!=PostAccess.REQUIRED_X
    val switchable=query.canQueryIndexes && postRead==null && (model || !PublicWeb.isPostQuery(text))
    val keywords=if(model && switchable)checkNotNull(query.publicWords) else text
    val intent=query.intent.takeIf{model && switchable}
    // Only the model's explicitly shareable public query may select a
    // second index here. Legacy Exa access is governed by allowBackup below.
    suspend fun discover(query:String,range:String="",index:SearchRoute.Engine=SearchRoute.Engine.BING):List<PublicHit>{
      currentCoroutineContext().ensureActive()
      checkLive()
      postRead?.terms?.add(query)
      val posts=!model && PublicWeb.isPostQuery(query)
      if(index==SearchRoute.Engine.EXA || index==SearchRoute.Engine.PARALLEL){
        check(model && switchable && query==text)
        // A planner-added site filter constrains which receipts may be
        // opened. Only the public keywords are sent to the second index.
        require(PublicWeb.indexTerm(keywords,intent))
        val purpose=intent?.purpose?:keywords
        val rows=route.previews(query,index,keywords,purpose){
          tracked(query,index){
            if(index==SearchRoute.Engine.PARALLEL){
              val args=JSONObject().put("objective",purpose)
                .put("search_queries",org.json.JSONArray().put(keywords))
              val raw=mcpCall("web_search",args)
              try{ParallelWeb.results(raw)}catch(e:PublicWeb.Unreadable){refuse(route.host(index),e.failure)}
            }else exa(keywords,release=false,model=true,intent=intent)
          }
        }
        checkLive()
        return PublicDocument.publicHits(text,rows).also{route.fromIndex(index,it)}
      }
      check(index==SearchRoute.Engine.BING)
      if(model && range.isEmpty())return route.previews(query,index){
        tracked(query,index){regional(query,range,posts)}
      }.also{checkLive()}
      return tracked(query,index){regional(query,range,posts)}
    }
    // Keep the initial request inside a required source even when the
    // planner dropped its name. Never widen an over-budget term silently.
    val scoped=if(access==PostAccess.REQUIRED_X && !PublicWeb.isPostQuery(text)){
      if(PublicWeb.hasSiteOperator(text) || !valid("网页","site:x.com "+text))
        return PublicPage("网页",text,unavailable="无法在指定平台内核实这组搜索词")
      "site:x.com "+text
    }else text
    val explicit=!model && PublicWeb.isPostQuery(scoped)
    if(explicit && access==PostAccess.DENIED)return PublicPage("网页",text,unavailable="搜索范围与指定来源不符")
    val requested=query.catalog==Catalog.VERSION || query.catalog==Catalog.OFFICIAL
    val token=if(!model && !explicit && ':' !in text && (latest || PublicWeb.requiresCurrent(text)) &&
        query.catalog!=Catalog.EXCLUDED && (requested || !ReleaseEvidence.wantsChanges(text)))
      PublicWeb.Topic(text).catalogToken(access==PostAccess.DENIED || requested,requested) else null
    suspend fun catalog():PublicPage? {
      val key=token?:return null
      return try{
        withTimeoutOrNull(remaining(started,3800L)){
          val raw=tracked(text,SearchRoute.Engine.HOMEBREW){
            get("https://raw.githubusercontent.com/Homebrew/homebrew-cask/HEAD/Casks/"+key.first()+"/$key.rb")
          }
          PublicDocument.cask(key,raw)?.let{
            // Model-added qualifiers describe a search attempt. Only the
            // original request can require a publisher announcement.
            val official=query.catalog==Catalog.OFFICIAL || query.catalog==Catalog.DEFAULT && PublicWeb.official(text)
            PublicPage("网页",text,listOf(it),if(official)
              "仅核实 macOS 分发渠道的版本 "+it.currentVersion+"，尚未核实官方发布" else "")
          }
        }
      }catch(e:CancellationException){throw e}
       catch(_:Exception){null}
    }
    val second=if(query.otherIndex)route.unusedIndex(query) else null
    if(query.otherIndex && (second==null || !model || !switchable))
      return PublicPage(query.source,text,unavailable=Failure.BACKUP_UNAVAILABLE.description)
    val alternate=!query.otherIndex && query.allowBackup && !explicit && postRead==null && access!=PostAccess.REQUIRED_X &&
      PublicWeb.backupTerm(text)
    val service=if(alternate)route.firstService(query) else null
    val primary=if(service==null)emptyList() else try{
      withTimeoutOrNull(remaining(started,4800L)){
        tracked(text,service.engine){
          val response=readPage(service.request(text))
          currentCoroutineContext().ensureActive()
          checkLive()
          service.results(response)
        }
      }.orEmpty()
    }catch(e:CancellationException){throw e}
     catch(_:IOException){emptyList()}
     catch(_:Unavailable){emptyList()}
     catch(_:PublicWeb.Unreadable){emptyList()}
    val seekRelease=!model && (requested || (latest || PublicWeb.requiresCurrent(text)) &&
      (ReleaseEvidence.wantsChanges(text) || PublicWeb.publicUpdate(text)))
    fun usable(hits:List<PublicHit>,needIndex:Boolean=false):Boolean{
      if(model)return PublicDocument.publicHits(text,hits).isNotEmpty()
      val targets=PublicDocument.targets(text,hits,latest || PublicWeb.requiresCurrent(text))
      return targets.isNotEmpty() && (!needIndex || targets.any{it.repository!=null || it.branded && it.notes})
    }
    val enough=usable(primary,seekRelease)
    suspend fun indexes():List<PublicHit>{
      var failure:Exception?=null
      val hits=linkedMapOf<String,PublicHit>()
      val order=when{
        second!=null->listOf(second)
        model && switchable->route.orderFor(query)
        else->listOf(SearchRoute.Engine.BING)
      }
      for((index,engine) in order.withIndex()){
        val host=route.host(engine)
        // A login prompt on a keyless index closes that service. Only
        // already shareable public terms may pass to the other index.
        // Recheck after a sibling query might have hit an access denial.
        if(model && switchable)route.indexDenial()?.let{throw Unavailable(it.description)}
        val closed=route.stoppedIndexes[host]
        if(closed!=null){
          if(closed.blocksAlternatives || closed==Failure.LOGIN_REQUIRED && !(model && switchable))
            throw Unavailable(closed.description)
          if(failure==null)failure=Unavailable(closed.description,closed==Failure.SEARCH_INCOMPLETE)
          continue
        }
        try{
          val wait=when{
            engine==SearchRoute.Engine.PARALLEL->if(query.requireBody)6000L else 4400L
            engine==SearchRoute.Engine.EXA && query.requireBody->6000L
            engine==SearchRoute.Engine.EXA->4400L
            switchable->3400L
            else->4500L
          }
          val rows=if(!switchable && token==null && !alternate)discover(scoped)
            else withTimeoutOrNull(remaining(started,wait)){
              discover(scoped,index=engine)
            }?:throw Unavailable(Failure.TIMEOUT.description)
          for(row in rows)hits.putIfAbsent(row.url,row)
          failure=null
          if(index==order.lastIndex || rows.any{access==PostAccess.EMBEDDED && PublicWeb.postLink(it.url)!=null} ||
             usable(rows))break
        }catch(e:CancellationException){throw e}
         catch(e:Exception){
           if(e !is Unavailable && e !is IOException)throw e
           failure=e
           val reason=problem(e)
           if(reason.blocksAlternatives || reason==Failure.LOGIN_REQUIRED && !(model && switchable))break
         }
      }
      if(hits.isEmpty() && failure!=null)throw failure
      return hits.values.toList()
    }
    val found=if(enough)emptyList() else try{indexes()}
      catch(e:CancellationException){throw e}
      catch(e:Exception){
        if(e !is Unavailable && e !is IOException)throw e
        if(primary.isEmpty() && (model || !alternate || service!=null ||
           problem(e) in setOf(Failure.BLOCKED,Failure.CHALLENGE,Failure.LOGIN_REQUIRED)))
          return catalog()?:throw e
        emptyList()
      }
    val initial=(primary+found).distinctBy{it.url}
    // A generic homepage can have a download button but no release data.
    // Keep both providers' candidates and rank actual publisher indexes first.
    val first=if(!model && alternate && service==null && !(access==PostAccess.EMBEDDED && initial.any{PublicWeb.postLink(it.url)!=null}) &&
        !usable(initial,seekRelease)){
      val fresh=try{
        val reserve=if(token==null)0L else 2500L
        val left=(remaining(started,7200L)-reserve).coerceIn(0L,4700L)
        withTimeoutOrNull(left){tracked(text,SearchRoute.Engine.EXA){exa(text,seekRelease)}}?:throw Unavailable(Failure.TIMEOUT.description)
      }catch(e:CancellationException){throw e}
       catch(e:Exception){
         if(e !is Unavailable && e !is IOException && e !is PublicWeb.Unreadable)throw e
         if(initial.isEmpty())return catalog()?:throw Unavailable(when(problem(e)){
           Failure.TIMEOUT,Failure.SEARCH_DNS_FAILED->problem(e).description
           else->Failure.BACKUP_UNAVAILABLE.description
         })
         emptyList()
       }
      (fresh+initial).distinctBy{it.url}
    }else initial
    if(model){
      val hits=PublicDocument.publicHits(text,first)
      route.remember(hits)
      if(query.discoveryOnly || !query.allowOriginalRead)return PublicPage("网页",text,hits)
      val initialPage=documents(text,false,hits,started,reader=query)
      // HTTP 200 can still mean only a few unrelated titles. If none of
      // the originals was readable, preserve the first results while
      // trying a different free index within the original deadline.
      if(initialPage.hasReadableContent || query.otherIndex || hits.isEmpty())return initialPage
      val unused=route.unusedIndex(query)?:return initialPage
      val extra=try{
        withTimeoutOrNull(remaining(started,if(unused==SearchRoute.Engine.BING)3400L else 4800L)){
          discover(scoped,index=unused)
        }
      }catch(e:CancellationException){throw e}
       catch(_:Exception){null}
      currentCoroutineContext().ensureActive()
      checkLive()
      val fresh=PublicDocument.publicHits(text,extra.orEmpty()).filter{row->hits.none{it.url==row.url}}
      if(fresh.isEmpty())return initialPage
      route.remember(fresh)
      val next=documents(text,false,fresh,started,reader=query)
      return if(next.hasReadableContent)next.copy(hits=next.hits+hits)
        else initialPage.copy(hits=hits+next.hits)
    }
    val topic=PublicWeb.Topic(text)
    // A search engine can substitute the pricing page of a different
    // product. Do not pass such a preview to the reviewer or cite it
    // merely because the English query had a usable product name.
    val articles=if(explicit)emptyList() else first.filter{hit->
      when {
        PublicWeb.isPlatformLink(hit.url)->false
        !topic.hasTerms->PublicDocument.matchesSubject(text,hit.subjectText)
        !seekRelease || topic.mentions(hit.subjectText)->true
        else->PublicDocument.targets(text,listOf(hit),current=true).isNotEmpty()
      }
    }
    val allowed=if(explicit)first else first.filter{hit->access==PostAccess.EMBEDDED &&
      PublicWeb.postLink(hit.url)?.let{topic.priority(it,hit)>=2}==true}
    if(!explicit && allowed.isEmpty()){
      val reserve=if(token!=null && alternate)minOf(2500L,budgetMs/5) else 0L
      val page=documents(text,latest,articles,started,reserve)
      if(page.verified || page.hasReadableContent && ResearchReview.versions(page).isNotEmpty())return page
      // A dictionary entry can share the product name. Keep genuine
      // source candidates ahead of such incidental results even when
      // the document read fails. No snippet can certify a release.
      val indexes=PublicDocument.targets(text,page.hits,true).filter{it.branded && it.notes}.map{it.hit}
      val related=page.hits.filter{hit->
        val content=hit.label+" "+hit.snippet
        val host=PublicDocument.url(hit.url)?.topPrivateDomain()?.substringBefore('.')
        host!=null && topic.namesProduct(host) || topic.mentions(content) && topic.relevantDocument(content,false)
      }
      val candidates=(indexes+related).distinctBy{it.url}
      val independent=catalog()
      if(independent!=null)return independent.copy(hits=independent.hits+candidates.take(2))
      return if(seekRelease && topic.hasTerms && !page.hasReadableContent && candidates.isNotEmpty())
        page.copy(hits=candidates) else page
    }
    // A platform-only instruction cannot be satisfied by another site.
    // When both sources are allowed, read them concurrently and retain
    // verified document URLs even when an embedded post can't be read.
    suspend fun posts()=readPosts(text,latest,scoped,explicit,first,allowed,topic,started,postRead){term,range->discover(term,range)}
    if(explicit)return posts()
    return coroutineScope{
      val other=async{documents(text,latest,articles,started)}
      val social=posts()
      val ordinary=other.await()
      if(!ordinary.hasReadableContent)return@coroutineScope social
      val read=social.hits.filter{it.body.isNotBlank()}
      val limits=listOf(social.unavailable,ordinary.unavailable).filter{it.isNotBlank()}.distinct()
      PublicPage("网页",text,read+ordinary.hits,limits.joinToString("、"))
    }
  }

  private suspend fun readPosts(text:String,latest:Boolean,scoped:String,explicit:Boolean,
      first:List<PublicHit>,allowed:List<PublicHit>,topic:PublicWeb.Topic,started:Long,
      postRead:PostRead?,discover:suspend(String,String)->List<PublicHit>):PublicPage{
    // A profile or login page is not a post. Refine the *same public terms*
    // once, and read at most two public posts via the fixed, unauthenticated
    // oEmbed endpoint. Keep partial results if a follow-up read times out.
    var hits=allowed
    val strict=latest || PublicWeb.latest(text)
    val recent=strict || PublicWeb.prioritizeRecent(text)
    val read=linkedMapOf<String,Pair<PublicHit,LocalDate?>>()
    val rejected=mutableSetOf<String>()
    var inspected=0
    var incomplete=""
    val hint=postRead?.hint
    // A snippet can change read order, not the answer. Keep the same
    // budget of two searches and two public body reads.
    fun rankVersion(link:String,hit:PublicHit):Int{
      if(postRead?.needVersion!=true || topic.priority(link,hit)<2)return 0
      val found=ReleaseEvidence.versions(hit.label+" "+hit.snippet)
      return when{
        hint!=null && hint.version in found->2
        found.isNotEmpty()->1
        else->0
      }
    }
    var reason=""
    val finished=withTimeoutOrNull(remaining(started,9500L)){
      try {
        val needsPosts=first.none{PublicWeb.postLink(it.url)!=null}
        if(explicit && (needsPosts || recent)){
          val specific=hint?.search?.takeUnless{candidate->candidate.equals(scoped,true) ||
            first.any{hit->PublicWeb.postLink(hit.url)?.let{rankVersion(it,hit)==2}==true}
          }?:PublicWeb.moreSpecific(scoped)?:scoped.takeIf{recent}
          if(specific!=null){
            // Keep time to read a known result even if the optional
            // freshness filter is unavailable or the search host is slow.
            val extra=try {
              withTimeoutOrNull(if(needsPosts)4800L else 3100L){
                discover(specific,if(strict)"w" else if(recent)"m" else "")
              }
            }catch(e:Unavailable){
              // The second discovery call has its own outcome. A 202 is
              // not a results page. Do not retry it or decode its body.
              // First-pass public links can still be read independently.
              if(needsPosts || postRead!=null && !e.incompleteSearch)throw e
              if(e.incompleteSearch)incomplete=e.reason
              null
            }
             catch(e:IOException){if(needsPosts)throw e else null}
            if(extra!=null)hits=(extra+first).distinctBy{it.url}
          }
        }
        val posts=hits.mapNotNull{hit->PublicWeb.postLink(hit.url)?.let{it to hit}}
          .sortedWith(compareByDescending<Pair<String,PublicHit>>{rankVersion(it.first,it.second)}
            .thenByDescending{topic.priority(it.first,it.second)}
            .thenByDescending{if(recent)PublicWeb.rank(it.first) else 0L})
          .distinctBy{it.first.lowercase()}
        for((link,hit) in posts.take(2)){
          val raw=try{tracked(scoped,SearchRoute.Engine.X_POST){
            get("https://$POST_HOST/oembed","url" to link,"omit_script" to "1")
          }}
            catch(e:Unavailable){if(e.reason=="无公开记录"){rejected.add(link);continue}else throw e}
          currentCoroutineContext().ensureActive()
          checkLive()
          val post=try{PublicWeb.post(raw,link,text){inspected++}}catch(_:org.json.JSONException){null}
          if(post!=null){
            read[link]=hit.copy(url=link,body=post.text) to post.published
            postRead?.bodies?.put(link,post)
          }
          else rejected.add(link)
        }
        if(read.isEmpty())reason=when{
          posts.isEmpty()->"未找到可核实的公开帖子"
          inspected>0 && postRead?.needVersion==true->"已读 $inspected 条公开原帖，未核实到所查产品的版本号"
          inspected>0->"已读 $inspected 条公开原帖，未核实到所查内容"
          else->"未能核实相关帖子正文"
        }
      }catch(e:CancellationException){throw e}
      catch(e:Unavailable){reason=e.reason}
      catch(_:IOException){reason="暂时无法读取帖子正文"}
      true
    }
    if(finished==null)reason="核对帖子正文超时"
    val ordered=read.values.sortedByDescending{it.second}
    val newest=ordered.firstOrNull()?.second
    val shown=when{
      read.isEmpty()->(if(explicit)hits else first).filter{hit->
        val link=PublicWeb.postLink(hit.url)
        link==null || link !in rejected && topic.priority(link,hit)>=2
      }.take(5)
      explicit->ordered.map{it.first}
      else->(ordered.map{it.first}+first.filterNot{PublicWeb.postLink(it.url)!=null}).take(5)
    }
    val limitation=when{
      read.isEmpty()->if(incomplete.isBlank())reason else "$reason。补充$incomplete"
      recent && newest==null->"已读到原帖，但未核实发布日期，无法确认最新内容"
      recent && newest!=null && newest.isBefore(LocalDate.now(ZoneOffset.UTC).minusDays(30))->
        "只核实到 $newest 或更早的帖子，不能当作近期更新"
      strict->"仅核实到检索结果中的帖子，无法确认是否最新"
      else->""
    }
    return PublicPage("网页",text,shown,limitation)
  }

  private fun JSONObject.label(key: String, size: Int = 460) =
    if (isNull(key)) "" else plain(optString(key), size)

  private suspend fun latestRelease(name:String):String{
    require(valid("GitHub Release",name))
    return get("https://api.github.com/repos/$name/releases/latest")
  }

  private suspend fun repository(name: String, release: Boolean): PublicHit {
    require(repositoryName.matches(name))
    val path = "https://api.github.com/repos/$name"
    if (release) {
      val raw=latestRelease(name)
      PublicDocument.release(name,raw)?.let{return it.hit}
      // Non-versioned releases still carry useful news, but no verified
      // version. Keep the provider's original fields for those requests.
      val row = JSONObject(raw)
      val preview=requireNotNull(PublicDocument.releasePreview(name,row))
      val label = listOf(name, "GitHub 最新正式发布（releases/latest，未核实版本）", preview.tag, row.label("name", 130), preview.time.toString(),
        row.label("body", 1500)).filter { it.isNotBlank() }.distinct().joinToString(" · ")
      return PublicHit(label, preview.link.toString())
    }
    val row = JSONObject(get(path))
    val canonical = row.getString("full_name")
    require(canonical.equals(name, true) && !row.optBoolean("private"))
    val label = listOf(canonical, row.label("description"), row.label("language", 80),
      row.optLong("stargazers_count", -1).takeIf { it >= 0 }?.let { "$it stars" }.orEmpty(),
      row.optJSONObject("license")?.label("spdx_id", 80).orEmpty(),
      row.label("pushed_at", 40).takeIf { it.isNotBlank() }?.let { "最近推送 $it" }.orEmpty(),
      if (row.optBoolean("archived")) "已归档" else "").filter { it.isNotBlank() }.joinToString(" · ")
    val repo="https://github.com/$canonical"
    val verified=row.opt("private")==false && row.opt("html_url")==repo
    return PublicHit(label,repo,body=if(verified)"$canonical · GitHub 仓库\n$label" else "")
  }

  private suspend fun lookup(q: Query,started:Long,postRead:PostRead?): PublicPage {
    val source = q.source
    val hits = when (q.source) {
      "GitHub 仓库", "GitHub Release" -> listOf(repository(q.text, q.source == "GitHub Release" || q.latest))
      "GitHub" -> {
        val list = JSONObject(get("https://api.github.com/search/repositories", "q" to q.text,
          "per_page" to "5")).getJSONArray("items")
        val found=(0 until minOf(5, list.length())).mapNotNull { i ->
          val row = list.getJSONObject(i)
          val name = row.getString("full_name")
          if (repositoryName.matches(name)) PublicHit(name + " · " + row.label("description"),
            "https://github.com/$name") else null
        }
        if(!q.latest)found else {
          val topic=PublicWeb.Topic(q.text)
          val name=found.map{it.url.removePrefix("https://github.com/")}
            .filter{topic.namesProduct(it.substringAfter('/'))}.distinct().singleOrNull()
            ?:return PublicPage(source,q.text,found,"未找到唯一匹配的项目，尚未核实正式版本")
          listOf(repository(name,true))
        }
      }
      "Hacker News" -> {
        val list = JSONObject(get("https://hn.algolia.com/api/v1/search", "query" to q.text,
          "tags" to "story", "hitsPerPage" to "5")).getJSONArray("hits")
        List(minOf(5, list.length())) { i ->
          val row = list.getJSONObject(i)
          PublicHit(row.label("title") + " · " + row.optInt("points") + " points",
            "https://news.ycombinator.com/item?id=" + row.getLong("objectID"))
        }
      }
      "网页" -> return web(q,started,postRead)
      "Wikipedia" -> article(q.text, "en")
      "维基百科" -> article(q.text, "zh")
      else -> error("unknown source")
    }
    return PublicPage(source, q.text, hits)
  }

  companion object {
    const val POST_HOST="publish.x.com"
    private val exact = setOf("GitHub 仓库", "GitHub Release")
    private val sources = setOf("GitHub", "Hacker News", "Wikipedia", "维基百科", "网页") + exact
    private val repositoryName = Regex("""[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/(?=[a-zA-Z0-9._-]*[a-zA-Z0-9_])[a-zA-Z0-9._-]{1,100}""")
    private val tags = Regex("<[^>]{0,160}>")
    // Outbound data guard only. Interpret intent exclusively in the model.
    private val sensitive = Regex("""密码|密钥|私信|身份证|手机号|token|API.?key|[0-9]{7,}|@|://|[\p{Cc}]""", RegexOption.IGNORE_CASE)
    // A validated, host-added filter and public keywords have separate
    // size budgets. Never truncate the user's terms to fit a longer host.
    private const val STANDARD_LIMIT=96
    private fun extendedWebLength(text:String):Boolean{
      if(text.length>STANDARD_LIMIT+1+PublicWeb.MAX_QUERY_CHARS || PublicWeb.isPostQuery(text))return false
      if(!PublicWeb.hasSiteOperator(text))return text.length<=PublicWeb.MAX_QUERY_CHARS && PublicWeb.plainIndexWords(text)
      if(!text.startsWith("site:",true))return false
      val end=text.indexOf(' ')
      // Bound the prefix before validSite rechecks it through valid().
      if(end !in 6..STANDARD_LIMIT || text.length-end-1 !in 1..PublicWeb.MAX_QUERY_CHARS)return false
      val host=text.substring(5,end)
      val keywords=text.substring(end+1)
      return !PublicWeb.isPlatformLink("https://$host/") && PublicSearch.validSite(host) &&
        !PublicWeb.hasSiteOperator(keywords) && PublicWeb.plainIndexWords(keywords)
    }
    fun sensitiveText(text:String)=sensitive.containsMatchIn(text)
    fun valid(source: String, text: String) = source in sources &&
      (text.length in 1..STANDARD_LIMIT || source=="网页" && extendedWebLength(text)) &&
      text.isNotBlank() && !sensitiveText(text) &&
      (source !in exact || repositoryName.matches(text))

    const val PARALLEL_LIMIT=3
    private const val MAX_PAGE_MS=12_000L
    private val shared by lazy {
      OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(12, TimeUnit.SECONDS)
        .connectTimeout(6, TimeUnit.SECONDS).build()
    }
  }
}
