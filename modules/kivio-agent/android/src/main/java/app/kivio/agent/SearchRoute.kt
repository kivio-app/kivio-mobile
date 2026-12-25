package app.kivio.agent

import java.net.URI
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/** One route per user request, shared by the phone/web fork and its reviews.
 * Only public query terms enter a search request. No device permission or
 * chat tool-calling extension is needed for the ordinary search route. */
internal class SearchRoute private constructor(val domestic:Boolean,private val optIn:SearchService?,
                                              val freeIndexes:List<Engine> = worldwide) {
  enum class Engine { PARALLEL,BING,EXA,HOMEBREW,DEEPSEEK,QWEN,ZHIPU,KIMI,X_POST }
  data class Attempt(val engine:Engine,val issue:PublicLookup.Failure?=null)
  // Only approved public keywords can be shared across indexes.
  fun host(index:Engine)=when(index){
    Engine.PARALLEL->PARALLEL_HOST
    Engine.EXA->"mcp.exa.ai"
    Engine.BING->BingSearch.HOST
    else->error("Not a public index")
  }
  // GoalWorker and later review clients share this route. An HTTP 202
  // or provider quota closes only that index, including across HTTP clients.
  val stoppedIndexes=java.util.concurrent.ConcurrentHashMap<String,PublicLookup.Failure>()
  // A sign-in screen on a keyless index closes that index. An explicit
  // denial or human check must also veto sending terms to another index.
  // Concurrent responses can arrive in any order. Keep the stronger stop.
  @Synchronized fun stop(host:String,reason:PublicLookup.Failure){
    if(host==BingSearch.HOST || isPublicMcp(host)){
      val current=stoppedIndexes[host]
      val stop=when{
        current==null || reason.blocksAlternatives->reason
        current.blocksAlternatives || reason!=PublicLookup.Failure.LOGIN_REQUIRED->current
        else->reason
      }
      stoppedIndexes[host]=stop
      stoppedDocuments[host]=stop
    }else stoppedDocuments.putIfAbsent(host,reason)
  }
  fun indexDenial()=stoppedIndexes.values.firstOrNull{it.blocksAlternatives}
  // The first search and a later read can use different HTTP clients.
  // Retain only the public links returned in this turn, never a model URL.
  private val discovered=java.util.concurrent.ConcurrentHashMap<String,PublicHit>()
  fun remember(hits:List<PublicHit>){for(hit in hits)discovered.putIfAbsent(hit.url,hit)}
  fun discovered(url:String)=discovered[url]
  // A publisher link is a separate local capability. It never becomes a
  // search-index receipt and can never authorize a provider extraction.
  private val publisherLinks=java.util.concurrent.ConcurrentHashMap<String,PublicHit>()
  private val pageTitles=java.util.concurrent.ConcurrentHashMap<String,String>()
  fun pageTitle(url:String)=pageTitles[url]
  fun observed(read:PublicDocument.Read,raw:String,term:String,directory:Boolean=false){
    val url=read.hit.url
    if(!hasRead(url) || read.hit.body.isBlank() || read.hit.extracted)return
    if(read.documentTitle.isNotBlank())pageTitles.putIfAbsent(url,read.documentTitle)
    val parent=discovered(url)?:return
    val source=PublicDocument.targets(term,listOf(parent),true).singleOrNull()?:return
    val candidate=PublicDocument.linkedIndex(source,raw,term,directory)?.hit?:return
    if(PublicDocument.publisherLink(parent,candidate,term))publisherLinks.putIfAbsent(url,candidate)
  }
  fun linked(parent:String,term:String):PublicHit?{
    val child=publisherLinks[parent]?:return null
    val origin=discovered(parent)?:return null
    if(!hasRead(parent) || !PublicDocument.publisherLink(origin,child,term))return null
    if(listOf(parent,child.url).any{url->PublicDocument.url(url)?.let{stoppedDocuments.containsKey(it.host)}!=false})return null
    return child
  }
  fun readable(term:String,url:String):PublicHit?=discovered(url)?:publisherLinks.entries.firstNotNullOfOrNull{
    if(it.value.url==url)linked(it.key,term) else null
  }
  // Only the provider that first returned this exact public URL may read
  // its indexed text. Never disclose a URL from the phone or another index.
  data class Indexed(val engine:Engine,val hit:PublicHit)
  private val providers=java.util.concurrent.ConcurrentHashMap<String,Indexed>()
  private val extracted=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  fun fromExa(hits:List<PublicHit>)=fromIndex(Engine.EXA,hits)
  fun fromIndex(engine:Engine,hits:List<PublicHit>){
    require(engine==Engine.PARALLEL || engine==Engine.EXA)
    for(hit in hits)PublicDocument.url(hit.url)?.takeIf{it.query==null && it.toString()==hit.url}
      ?.let{providers.putIfAbsent(hit.url,Indexed(engine,hit))}
  }
  fun indexed(url:String)=providers[url]
  fun exaResult(url:String)=indexed(url)?.takeIf{it.engine==Engine.EXA}?.hit
  fun canExtract(url:String):Boolean{
    val provider=providers[url]?:return false
    if(url in extracted || discovered(url)==null || stoppedIndexes.containsKey(host(provider.engine)))return false
    val link=PublicDocument.url(url)?:return false
    return !stoppedDocuments.containsKey(link.host)
  }
  fun claimExtract(url:String)=canExtract(url) && extracted.add(url)
  private val opened=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  fun reading(url:String){opened.add(url)}
  fun hasRead(url:String)=url in opened
  val stoppedDocuments=java.util.concurrent.ConcurrentHashMap<String,PublicLookup.Failure>()
  private val used=AtomicBoolean(false)
  private val attempts=mutableMapOf<String,MutableList<Attempt>>()
  @Synchronized fun note(term:String,engine:Engine,issue:PublicLookup.Failure?=null){
    val rows=attempts.getOrPut(term){mutableListOf()}
    if(rows.size<8)rows.add(Attempt(engine,issue))
  }
  @Synchronized fun history(terms:List<String>):List<Attempt> =
    terms.flatMap{attempts[it].orEmpty()}.distinct().take(10)

  // The reviewer can ask for a second opinion, never supply an endpoint.
  // A timeout never returned a result. If the user needs the document,
  // allow one retry after the other free index has also been consulted.
  @Synchronized fun unusedIndex(query:PublicLookup.Query):Engine?{
    if(query.objective==null || !query.canSwitchIndex || indexDenial()!=null)return null
    val prior=history(listOf(query.text))
    if(prior.isEmpty() || prior.any{it.issue?.blocksAlternatives==true})return null
    val unused=freeIndexes.firstOrNull{index->
      prior.none{it.engine==index} && !stoppedIndexes.containsKey(host(index))
    }
    if(unused!=null || !query.requireBody)return unused
    val tried=attempts[query.text].orEmpty()
    // No untried, available index remains. A sibling lookup can have
    // closed one for quota before this term ever reached it. Do not
    // require a request to that closed service to unlock a timeout retry.
    return freeIndexes.firstOrNull{index->
      tried.singleOrNull{it.engine==index}?.issue==PublicLookup.Failure.TIMEOUT &&
        !stoppedIndexes.containsKey(host(index))
    }
  }

  // A paid service is optional and can never be selected by an LLM.
  // Only the initial, grounded public web query is eligible. App reads,
  // a variant suggested by a page and the scheduled runner cannot spend it.
  fun firstService(query:PublicLookup.Query):SearchService?{
    if(optIn==null || !query.allowService || !query.allowBackup || !PublicWeb.backupTerm(query.text) ||
      query.posts==PublicLookup.PostAccess.REQUIRED_X)return null
    return optIn.takeIf{used.compareAndSet(false,true)}
  }
  companion object {
    const val PARALLEL_HOST="mcp.parallel.ai"
    fun isPublicMcp(host:String)=host==PARALLEL_HOST || host=="mcp.exa.ai"
    private val worldwide=listOf(Engine.PARALLEL,Engine.EXA,Engine.BING)
    fun indexes(vararg engines:Engine):SearchRoute{
      require(engines.isNotEmpty() && engines.all{it in worldwide} && engines.distinct().size==engines.size)
      return SearchRoute(engines.first()==Engine.BING,null,engines.toList())
    }
    const val PREF="webSearch"
    const val PREFIX="profile:"
    val choices=setOf("auto","cn","global")
    fun global()=SearchRoute(false,null)
    fun resolve(mode:String,locale:Locale,service:SearchService?=null):SearchRoute{
      val local=when(mode){
        "cn"->true
        "global"->false
        else->locale.country.equals("CN",true) || locale.language=="zh" &&
          (locale.script=="Hans" || locale.script.isEmpty() && locale.country.isEmpty())
      }
      return SearchRoute(local,service?.takeIf{mode==PREFIX+it.id},if(mode=="cn")worldwide.reversed() else worldwide)
    }
  }
}

/** Same-origin bindings only. An OpenAI-compatible relay with a familiar
 * model ID is still a relay. Keep the credentials on the native side and
 * never guess an API from a user-supplied hostname or model name. */
internal class SearchService private constructor(
  val id:String,val engine:SearchRoute.Engine,private val endpoint:String,
  private val model:String,private val key:String
) {
  private fun payload(term:String):JSONObject=when(engine){
    SearchRoute.Engine.DEEPSEEK->JSONObject().put("query",term).put("count",5).put("need_content",false)
    SearchRoute.Engine.ZHIPU->JSONObject().put("search_query",term).put("search_engine","search_std")
      .put("search_intent",false).put("count",5).put("content_size","medium")
    SearchRoute.Engine.KIMI->JSONObject().put("text_query",term).put("limit",5)
      .put("enable_page_crawling",false).put("timeout_seconds",6)
    SearchRoute.Engine.QWEN->JSONObject().put("model",model)
      .put("input",JSONObject().put("messages",JSONArray().put(JSONObject().put("role","user").put("content",term))))
      .put("parameters",JSONObject().put("enable_search",true).put("result_format","message").put("max_tokens",96)
        .put("search_options",JSONObject().put("forced_search",true).put("enable_source",true).put("search_strategy","turbo")))
    else->error("No service selected")
  }
  fun request(term:String):Request{
    require(PublicWeb.backupTerm(term))
    return Request.Builder().url(endpoint).header("Authorization","Bearer $key")
      .header("Accept","application/json").header("Cache-Control","no-store")
      .post(payload(term).toString().toRequestBody("application/json".toMediaType())).build()
  }
  fun results(raw:String):List<PublicHit>{
    fun invalid():Nothing=throw PublicWeb.Unreadable(PublicLookup.Failure.SEARCH_PROTOCOL)
    if(raw.length !in 2..512000)invalid()
    val json=try{JSONObject(raw)}catch(_:org.json.JSONException){invalid()}
    if(!json.isNull("error"))invalid()
    val records=when(engine){
      SearchRoute.Engine.DEEPSEEK->json.optJSONArray("results")
      SearchRoute.Engine.KIMI->json.optJSONArray("search_results")
      SearchRoute.Engine.ZHIPU->json.optJSONArray("search_result")
      SearchRoute.Engine.QWEN->json.optJSONObject("output")?.optJSONObject("search_info")?.optJSONArray("search_results")
      else->null
    }?:invalid()
    // Empty is a valid search. A non-empty array with no record of
    // the expected shape is a protocol failure, even on HTTP 200.
    val hits=linkedMapOf<String,PublicHit>()
    var recognized=records.length()==0
    for(i in 0 until minOf(records.length(),10)){
      val row=records.optJSONObject(i)?:continue
      val url=row.opt(if(engine==SearchRoute.Engine.ZHIPU)"link" else "url") as? String?:continue
      val title=PublicWeb.compact(row.opt("title") as? String?:continue,240)
      recognized=true
      val link=PublicDocument.url(url)?:continue
      if(title.isBlank() || PublicWeb.looksRestricted(title))continue
      // Even a provider's "content" field is a discovery excerpt. Only
      // an independently read page may supply a body, version or date.
      val preview=listOf("summary","snippet","content").firstNotNullOfOrNull{
        (row.opt(it) as? String)?.takeIf{value->value.isNotBlank()}
      }.orEmpty()
      val snippet=PublicWeb.compact(preview,540).takeUnless(PublicWeb::looksRestricted).orEmpty()
      val path=link.toString()
      hits.putIfAbsent(path,PublicHit(title,path,snippet))
      if(hits.size==5)break
    }
    if(!recognized)invalid()
    return hits.values.toList()
  }

  companion object {
    private data class Binding(val engine:SearchRoute.Engine,val host:String,val paths:Set<String>,val path:String)
    private val services=listOf(
      Binding(SearchRoute.Engine.DEEPSEEK,"api.deepseek.com",setOf("","/v1"),"/v1/tools/search"),
      Binding(SearchRoute.Engine.ZHIPU,"open.bigmodel.cn",setOf("/api/paas/v4"),"/api/paas/v4/web_search"),
      Binding(SearchRoute.Engine.KIMI,"api.moonshot.cn",setOf("","/v1"),"/v1/search"),
      Binding(SearchRoute.Engine.KIMI,"api.moonshot.ai",setOf("","/v1"),"/v1/search"),
      Binding(SearchRoute.Engine.KIMI,"api.kimi.com",setOf("/coding","/coding/v1"),"/coding/v1/search"),
      Binding(SearchRoute.Engine.QWEN,"dashscope.aliyuncs.com",setOf("/compatible-mode/v1"),
        "/api/v1/services/aigc/text-generation/generation")
    )
    private fun binding(p:JSONObject):Binding?{
      if(p.has(ChatGptCatalog.ACCOUNT))return null
      val uri=runCatching{URI(p.getString("endpoint"))}.getOrNull()?:return null
      if(uri.scheme!="https" || uri.host==null || uri.rawUserInfo!=null || uri.port !in setOf(-1,443) ||
        uri.rawQuery!=null || uri.rawFragment!=null || uri.rawAuthority.lowercase() !in
        setOf(uri.host.lowercase(),uri.host.lowercase()+":443"))return null
      val base=uri.rawPath.removeSuffix("/").removeSuffix("/chat/completions")
      val match=services.singleOrNull{uri.host.equals(it.host,true) && base in it.paths}?:return null
      if(match.engine==SearchRoute.Engine.QWEN &&
         !p.optString("model").matches(Regex("qwen[a-zA-Z0-9._-]{1,100}")))return null
      return match
    }
    fun options(profiles:JSONArray):JSONArray=JSONArray().apply{
      for(i in 0 until profiles.length()){
        val p=profiles.optJSONObject(i)?:continue
        val engine=binding(p)?.engine?:continue
        val id=p.optString("id").takeIf{it.isNotBlank()}?:continue
        put(JSONObject().put("profile",id).put("engine",engine.name))
      }
    }
    fun bind(profile:JSONObject):SearchService?{
      val match=binding(profile)?:return null
      val key=(profile.opt("key") as? String)?.takeIf{it.isNotBlank() && it.all{c->c.code in 33..126}}?:return null
      val id=(profile.opt("id") as? String)?.takeIf{it.isNotBlank()}?:return null
      return SearchService(id,match.engine,"https://"+match.host+match.path,profile.optString("model"),key)
    }
  }
}
