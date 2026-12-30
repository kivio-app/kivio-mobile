package app.kivio.agent

import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

/**
 * One web branch of a phone turn. Unlike the surface queue, it has no
 * display, permission ticket or path to an Android action. Only the
 * original chat model can receive a read-only dialogue prefix.
 * The app reader and this child can both be inside the SDK at once.
 * All delivery and cancellation is serialized on the host's main handler.
 */
internal class TaskResearch(
  private val queries:List<PublicLookup.Query>,private val requestVersion:Boolean,
  private val engine:Engine,private val dispatch:(()->Unit)->Unit,
  private val budgetMs:Long=35_000L,private val inlineAnswer:Boolean=false
){
  interface Engine {
    fun search(queries:List<PublicLookup.Query>):List<PublicPage>
    // Only the owner of a live tool batch can offer siblings. A model
    // reply cannot manufacture a group or bypass per-query admission.
    fun joinSearches(accept:(JSONObject)->Boolean){}
    val webRound:WebResearchSession.Round? get()=null
    fun review(input:String):String
    fun planResearch(input:String):String=review(input)
    fun shrinkConversation(failure:Exception):Boolean=false
    fun readResults(query:PublicLookup.Query,hits:List<PublicHit>):PublicPage?=null
    fun extract(query:PublicLookup.Query,url:String):PublicPage?=null
    fun cancel()
    fun performance():JSONObject?=null
  }
  /** Optional, read-only follow-up on a source chosen from this turn. */
  interface RelatedReads {
    fun releases(query:PublicLookup.Query,source:PublicHit):PublicPage?
  }
  /** Discovery and follow-up reads must share one cancellable lookup and
   * its network permits. Early callbacks are serialized by the collector. */
  interface EarlySearch:Engine {
    fun discover(queries:List<PublicLookup.Query>,early:(Int,PublicPage)->Unit):List<PublicPage>
  }

  /** One public tool transcript per investigation. Detached selectors and
   * non-web reviews retain their isolated one-shot cancellation slots. */
  class Online @JvmOverloads constructor(val route:SearchRoute=SearchRoute.global(),
      private val progress:(Int,Int)->Unit={_,_->},private val provider:()->JSONObject?):EarlySearch,RelatedReads{
    // Bind the prompt and any public continuation to this one batch.
    var actionBudget:ModelResearch.Budget?=null
    private val handles=mutableSetOf<Long>()
    @Volatile private var cancelled=false
    private fun active(){if(cancelled || provider()==null)throw CancellationException()}
    private val client=PublicLookup(route=route,checkLive=::active)
    private val timing=AgentTiming.currentSample()
    private val web=WebResearchSession(intent={slot->actionBudget?.intents?.getOrNull(slot-1)})
    override val webRound get()=web.round
    fun bindConversation(turn:TurnConversation,webCall:JSONObject?=null)=web.bind(turn,webCall)
    fun correct(step:GoalStep,prompt:String):GoalStep?{
      val profile=provider()?:throw CancellationException()
      return AgentTiming.measured(timing){web.correct(profile,step,prompt,meter::add,::active)}
    }
    // A batched decision propagates the same exception to every waiting
    // objective. All of them must see the same change to the role prefix.
    private var shortenedAt:Exception?=null
    @Synchronized override fun shrinkConversation(failure:Exception):Boolean{
      if(shortenedAt===failure)return true
      if(!web.shrink())return false
      shortenedAt=failure
      return true
    }
    val meter=ReplyMeter()
    val activity=WebActivity()
    var revision:SearchRevision?=null
    override fun performance()=meter.values("research")
    private fun discovery(work:()->List<PublicPage>):List<PublicPage>{
      val trace=timing?.calls?:return work()
      return trace.track(CallTiming.Kind.DISCOVER,trace::pages,work)
    }
    private fun <T:PublicPage?> document(kind:CallTiming.Kind,work:()->T):T{
      val trace=timing?.calls?:return work()
      return trace.track(kind,{trace.pages(listOfNotNull(it))},work)
    }
    override fun search(queries:List<PublicLookup.Query>)=activity.during(WebActivity.Step.SEARCH){
      AgentTiming.SEARCH.measure{discovery{client.discover(queries)}}
    }
    override fun joinSearches(accept:(JSONObject)->Boolean){
      active()
      web.joinSearches(provider()?:throw CancellationException(),accept)
    }
    override fun discover(queries:List<PublicLookup.Query>,early:(Int,PublicPage)->Unit)=
      AgentTiming.SEARCH.measure{discovery{client.discover(queries,progress,early)}}
    override fun releases(query:PublicLookup.Query,source:PublicHit)=activity.reading(WebActivity.Step.RELEASE){
      document(CallTiming.Kind.RELEASES){client.releases(query,source)}
    }
    override fun review(input:String)=activity.during(WebActivity.Step.REVIEW){interpret(input,ResearchReview.RULE)}
    override fun planResearch(input:String):String{
      val packet=WebTools.present(JSONObject(input))
      val phase=if(packet.optBoolean("selectionOnly"))WebActivity.Step.SELECT else WebActivity.Step.REVIEW
      return activity.during(phase){
        val compatible={interpret(packet.toString(),ModelResearch.ruleFor(packet))}
        if(actionBudget?.singleWeb==true && !packet.optBoolean("selectionOnly") &&
            !packet.optBoolean("inlineAnswer"))decideWeb(packet,compatible)
        else compatible()
      }
    }
    fun planBatch(input:String,rule:String)=activity.during(WebActivity.Step.REVIEW){
      decideWeb(JSONObject(input)){interpret(input,rule)}
    }
    private fun decideWeb(packet:JSONObject,compatible:()->String):String{
      active()
      val profile=provider()?:throw CancellationException()
      return AgentTiming.measured(timing){web.decide(profile,packet,meter::add,::active,compatible)}
    }
    override fun readResults(query:PublicLookup.Query,hits:List<PublicHit>)=activity.reading(WebActivity.Step.READ){
      AgentTiming.SEARCH_READ.measure{document(CallTiming.Kind.OPEN_PAGES){client.readResults(query,hits)}}
    }
    override fun extract(query:PublicLookup.Query,url:String)=activity.reading(WebActivity.Step.COPY){
      AgentTiming.SEARCH_EXTRACT.measure{document(CallTiming.Kind.OPEN_COPY){client.extract(query,url)}}
    }
    fun interpret(input:String,rule:String):String{
      if(input.isBlank() || !NativeAgent.available || cancelled)return ""
      val profile=provider()?:return ""
      val args=web.attach(JSONObject().put("provider",PlanWire.provider(profile))
        .put("system",rule).put("input",input),profile).toString()
      val id=synchronized(handles){
        if(cancelled)return ""
        NativeAgent.prepareResearch().takeIf{it>0L}?.also{handles.add(it)}?:return ""
      }
      return try{
        active()
        val reply=JSONObject(AgentTiming.measured(timing){PhoneInference.research(id,args)})
        active()
        meter.add(reply.optJSONObject("performance"))
        if(reply.has("error") || !reply.isNull("errorKind"))
          AgentTiming.researchFailure(PlanWire.failure(reply)).mark()
        PlanWire.answer(reply)
      }finally{
        synchronized(handles){handles.remove(id)}
        NativeAgent.stopResearch(id)
      }
    }
    override fun cancel(){
      cancelled=true
      web.close()
      activity.close()
      client.cancel()
      val ids=synchronized(handles){handles.toList().also{handles.clear()}}
      for(id in ids)NativeAgent.stopResearch(id)
    }
  }

  init {require(queries.isNotEmpty() && queries.all{PublicLookup.valid(it.source,it.text)})}
  private val budget=(engine as? Online)?.actionBudget?:ModelResearch.Budget(queries)
  private val refined=mutableSetOf<Int>()
  private var selectedNewBody=false
  val searchRecovered get()=!pending && !stopped && current.verified && selectedNewBody
  private var onProgress:(()->Unit)?=null
  private val work=CoroutineScope(SupervisorJob()+Dispatchers.IO)
  private val listeners=mutableListOf<(TaskSources)->Unit>()
  private var started=false
  private var startedNanos=0L
  @Volatile private var stopped=false
  val cancelled get()=stopped
  var includeReleaseNotes=false
  private var brief=ResearchBrief(requestVersion)
  private var criteria=""
  private var installed:((String)->String?)?=null
  private var parentTrace:RunTrace?=null
  fun configure(prompt:String,compare:((String)->String?)?=null){
    check(!started)
    val goal=ResearchBrief.forRequest(prompt)
    criteria=prompt
    includeReleaseNotes=goal.changes
    brief=goal.copy(version=requestVersion,allowLocalComparison=goal.allowLocalComparison &&
      compare!=null && queries.size==1)
    if(brief.allowLocalComparison && compare!=null)installed={product->
      if(InstalledRelease.bound(product,prompt,queries.single()))compare(product) else null
    }
  }

  // Prepare a capability while the original request and plan are together.
  // The app can spend it once, only after an unsuccessful read. The caller
  // cannot pass an account, a query or any part of the observed screen.
  private class PostRequest(val query:PublicLookup.Query,val valid:()->Boolean,
                            val client:(()->Unit)->PublicLookup)
  private var prepared:PostRequest?=null
  private var requested:PostRequest?=null
  @Volatile private var closedSearch:PublicLookup.Failure?=null
  private var postClient:PublicLookup?=null
  private var supplement:PostSupplement?=null
  private var optionalPost=false
  // Only the original grounded public pair can make this read optional.
  // This never upgrades the native task or a failed source to "verified".
  val optionalReadAnswered get()=optionalPost && !pending && !stopped && requestVersion &&
    results.isNotEmpty() && results.all{it?.verified==true}
  var postFallbackStarted=false
    private set
  val hasVersionedPost get()=!stopped && supplement?.hasVersion==true
  fun preparePostFallback(plan:GoalPlan,prompt:String,valid:()->Boolean)=
    preparePostFallback(plan,prompt,valid){guard->PublicLookup(budgetMs=10_000L,
      route=(engine as? Online)?.route?:SearchRoute.global(),checkLive=guard)}

  internal fun preparePostFallback(plan:GoalPlan,prompt:String,valid:()->Boolean,client:(()->Unit)->PublicLookup){
    if(started || stopped || detached || prepared!=null || queries!=queries(plan,prompt,queries.any{it.objective!=null}))return
    val sources=PublicSearch.parallel(prompt)?:return
    val query=sources.postFallback(plan)?:return
    optionalPost=sources.optional
    prepared=PostRequest(query,valid,client)
  }

  // The X reader can reuse only the grounded public query while this
  // matching run owns it. No screen text or subsequent term is accepted.
  private fun activePost(packageId:String):PostRequest? {
    val request=prepared?:return null
    if(packageId!="com.twitter.android" || !started || stopped || detached || postFallbackStarted ||
        !runCatching{request.valid()}.getOrDefault(false))return null
    return request
  }
  fun postQuery(packageId:String):String?=activePost(packageId)?.query?.text

  // A web result may suggest a keyword only for this authorized pair.
  fun postHint(packageId:String):PostSupplement.Hint? {
    if(!requestVersion || webPending)return null
    val request=activePost(packageId)?:return null
    return PostSupplement.Hint.from(request.query,results.filterNotNull())
  }

  /** Like ETA's fetch_url fallback, retain provenance and never recover a
   * cancellation. The primary engine may already have released its client. */
  fun requestPostFallback(packageId:String):Boolean{
    val request=prepared?:return false
    if(packageId!="com.twitter.android" || !started || stopped || detached || postFallbackStarted)return false
    if(!runCatching{request.valid()}.getOrDefault(false))return false
    prepared=null
    requested=request
    postFallbackStarted=true
    postPending=true
    // The phone and primary web read run in parallel. This optional follow-up
    // uses the same discovery host as the web read. Claim it before the
    // display detaches, then use the final hint or respect a provider denial.
    if(!webPending)startRequestedPost()
    return true
  }

  private fun startRequestedPost(){
    val request=requested?:return
    requested=null
    fun allowed()=!stopped && runCatching{request.valid()}.getOrDefault(false)
    if(!allowed())return cancel()
    closedSearch?.let{failure->
      supplement=PostSupplement.missing(request.query.text,failure.description)
      current=snapshot(webReason)
      postPending=false
      return deliver()
    }
    val hint=if(requestVersion)PostSupplement.Hint.from(request.query,results.filterNotNull()) else null
    val client=request.client{if(!allowed())throw CancellationException()}
    postClient=client
    CoroutineScope(Dispatchers.IO).launch{
      val extra=try{client.supplement(request.query,requestVersion,hint)}
        catch(_:CancellationException){null}
        catch(_:Exception){PostSupplement.missing(request.query.text,"暂时无法核对公开帖文")}
        finally{client.cancel()}
      dispatch{
        if(postClient===client){
          if(extra==null || !allowed())this@TaskResearch.cancel()
          else {
            postClient=null
            supplement=extra
            trace.page(extra.page,extra.attempts,client.route)
            current=snapshot(webReason)
            postPending=false
            deliver()
          }
        }
      }
    }
  }

  // A host finalizer carries plain task data only. The display service
  // must be able to stop and release its surface before HTTP completes.
  private var finalizer:((TaskSources)->Unit)?=null
  var detached=false
    private set
  private var recorded=0
  fun takeEvents():JSONArray{
    if(pending)return JSONArray()
    val all=events
    // The first web result may have been published before the app failed.
    return JSONArray(List(all.length()-recorded){all.get(recorded+it)}).also{recorded=all.length()}
  }
  fun performance(device:JSONObject?):JSONObject? {
    val web=engine.performance()?:return device
    if(device==null)return web
    return ReplyMeter().apply { add(device);add(web) }.values("actions")
  }

  /** First device outcome wins, even if the web child was already stopped.
   * Cancellation suppresses view observers, never this one local receipt. */
  fun detach(commit:(TaskSources)->Unit):Boolean{
    if(detached)return false
    detached=true
    prepared=null
    if(pending)finalizer=commit else commit(current)
    return true
  }
  @Volatile private var webPending=true
  @Volatile private var postPending=false
  val pending get()=webPending || postPending
  private var webReason="正在核对网页"
  @Volatile var current=TaskSources.waiting(queries)
    private set
  private val results=arrayOfNulls<PublicPage>(queries.size)
  // Record validated searches in worker order without posting a separate
  // handler message for each retry. Only the host publishes results. Freeze
  // attempts with the web branch, even if a subsequent review times out.
  private val tried=Array(queries.size){mutableListOf<String>()}
  private fun attempted(index:Int,text:String)=synchronized(tried){
    if(webPending)tried[index].add(text)
  }
  private var completed=0
  private val trace=RunTrace()
  private val log get()=parentTrace?:trace
  val events:JSONArray get()=trace.snapshot()
  private fun checked(page:PublicPage):PublicPage{
    if(page.source=="网页")PublicLookup.Failure.from(page)?.takeIf{it.stopsHost}?.let{closedSearch=it}
    if(!requestVersion || !page.verified || page.publicationSet)return page
    if(page.source!="网页" && page.hits.none{it.currentVersion!=null && it.currentVersion in ReleaseEvidence.versions(it.body)})
      return page.copy(unavailable="只读到检索结果，尚未核实正式版本")
    val versions=ResearchReview.versions(page)
    return when(versions.size){
      0->page.copy(unavailable="原文未列明版本号")
      1->page
      else->page.copy(unavailable="原文含有多个版本，尚未核实当前版本")
    }
  }

  private fun snapshot(reason:String)=TaskSources.collect(GoalEvidence(criteria).apply{
    for((i,q) in queries.withIndex())add(results[i]?:PublicPage(q.source,q.text,unavailable=reason))
    supplement?.page?.let{add(it)}
  },versionOnly=requestVersion && !includeReleaseNotes)

  private fun catalog(original:PublicLookup.Query,term:PublicLookup.Query,page:PublicPage,
                      seen:Set<String> = emptySet())=
    if(engine is RelatedReads)PublicationReview.prepare(original,term,page,brief,seen) else null

  // Never publish a single stable tag as the answer for an unspecified
  // platform while the model is deciding what else needs checking.
  private fun incomplete(page:PublicPage)=if(page.verified && page.source=="网页" && !page.selectedByModel)
    page.copy(unavailable=PublicLookup.Failure.DOCUMENT_UNVERIFIED.description) else page
  private fun scoped(original:PublicLookup.Query,term:PublicLookup.Query,page:PublicPage):PublicPage {
    if(original.objective!=null)return original.scoped(page)
    val verified=checked(page)
    if(!verified.verified || catalog(original,term,verified)==null)return verified
    val records=verified.hits.filter{ReleaseCatalog.version(it)!=null}
    return verified.copy(unavailable="目前只核实了仓库的单项记录",
      publicationSet=records.isNotEmpty() && records.size==verified.hits.size)
  }

  fun observe(listener:(TaskSources)->Unit){
    if(stopped)return
    if(pending)listeners.add(listener) else listener(current)
  }

  // The initial public fetch is independent of the model. Never lose an
  // already read document when an optional reviewer or another source stalls.
  fun start()=startWith(null)
  private fun startWith(prefetched:List<PublicPage>?){
    if(started || !webPending)return
    started=true
    if(budgetMs<=0L){
      prefetched?.forEachIndexed{i,page->
        val query=queries[i]
        val scoped=scoped(query,query,page)
        results[i]=if(query.objective!=null)incomplete(scoped) else scoped
        attempted(i,query.text)
      }
      finish("网页核对超时")
      return
    }
    startedNanos=System.nanoTime()
    work.launch {
      delay(budgetMs)
      dispatch{finish("网页核对超时")}
    }
    work.launch {
      fun submit(i:Int,page:PublicPage?){
        if(!isActive || !webPending)return
        val q=queries[i]
        val raw=page?.takeIf{it.term==q.text && it.source==q.source}
          ?:PublicPage(q.source,q.text,unavailable=PublicLookup.Failure.NO_RESPONSE.description)
        val initial=scoped(q,q,raw)
        if(raw===page)attempted(i,q.text)
        val pendingPage=if(q.objective!=null)incomplete(initial) else initial
        dispatch{
          if(webPending){
            results[i]=pendingPage
            current=snapshot("正在核对网页")
          }
        }
        launch reviewPage@{
          val reviewed=try{review(q,initial,i)}
            catch(_:CancellationException){
              if(isActive)dispatch{if(webPending)this@TaskResearch.cancel()}
              return@reviewPage
            }catch(_:Exception){null}
            finally{budget.session?.done(i)}
          if(isActive)dispatch{
            if(webPending){
              // Tool observations are posted in order. A failed final call
              // must not replace a newer observation with the initial page.
              val result=reviewed?:results[i]?:pendingPage
              // Credit only a selected document added by a real follow-up.
              // A new URL or title carrying the original text isn't a gain.
              if(i in refined && result.verified && result.selectedByModel && result.hits.any{hit->
                  hit.body.isNotBlank() && initial.hits.none{it.body.trim()==hit.body.trim()}
                })selectedNewBody=true
              results[i]=result
              (engine as? Online)?.revision?.accept(q,result)
              current=snapshot("正在核对网页")
              if(++completed==queries.size)finish(PublicLookup.Failure.NO_RESPONSE.description)
            }
          }
        }
      }
      // Submit each objective only once. Child reviews run on the task's
      // IO scope, never inside PublicLookup's discovery timeout or permit.
      val startedEarly=if(prefetched==null && engine is EarlySearch && canReviewEarly(queries))
        BooleanArray(queries.size) else null
      val pages=prefetched?:try{
        if(startedEarly!=null && engine is EarlySearch)engine.discover(queries){i,page->
          val q=queries.getOrNull(i)
          if(q!=null && !startedEarly[i] && q.source==page.source && q.text==page.term){
            startedEarly[i]=true
            submit(i,page)
          }
        }else engine.search(queries)
      }catch(e:Exception){
        // PublicLookup reports ordinary search failures as pages. A guard
        // failure during the batch cannot become a fresh model request.
        if(e is CancellationException || startedEarly!=null){
          if(isActive)dispatch{if(webPending)this@TaskResearch.cancel()}
          return@launch
        }
        emptyList()
      }
      for(i in queries.indices)if(startedEarly?.get(i)!=true)submit(i,pages.getOrNull(i))
    }
  }

  private fun evidence(page:PublicPage)=when{
    page.verified->5
    CatalogEvidence.from(page)!=null->4
    page.hasReadableContent->3
    page.hits.any{it.snippet.isNotBlank()}->2
    page.hits.isNotEmpty()->1
    else->0
  }

  // With equally incomplete reads, prefer the publisher's dated or
  // versioned index to a generic landing page. It stays unverified.
  private fun hasReleaseLead(page:PublicPage)=!page.hasReadableContent &&
    (requestVersion || includeReleaseNotes) && PublicDocument.targets(page.term,page.hits,true).any{
      it.branded && it.notes && ReleaseEvidence.versions(it.hit.snippet).isNotEmpty()
    }

  private fun review(query:PublicLookup.Query,first:PublicPage,index:Int):PublicPage{
    if(query.source!="网页" && queries.any{it.objective!=null})return first
    if(query.objective!=null){
      if(first.reviewClosed){
        budget.Objective(query).finish()
        return incomplete(first)
      }
      // The session owns tool choice and recovery. All its turns share the
      // branch deadline and the same cancellation handle.
      val reviewed=ModelResearch(query,engine,budget,{webPending && !stopped},plan={input->
        if(!webPending || stopped)throw CancellationException()
        if((System.nanoTime()-startedNanos)/1_000_000L>=budgetMs)throw PlanFailure("timeout")
        // Only a caller displaying raw quotations needs a verbatim excerpt.
        // A multi-query answer can select IDs and cite the actual documents.
        val request=if(inlineAnswer)JSONObject(input).put("inlineAnswer",true).toString() else input
        engine.planResearch(request)
      }){term,partial->
        if(term.isNotBlank())attempted(index,term)
        dispatch{
          if(webPending){
            onProgress?.invoke()
            refined.add(index)
            results[index]=partial
            current=snapshot("正在核对网页")
          }
        }
      }.run(first)
      if(inlineAnswer && reviewed.verified && reviewed.hits.none{!it.passages?.selected(it).isNullOrEmpty()})
        AgentTiming.SEARCH_NO_QUOTE.mark()
      return reviewed
    }
    var term=query
    var material=first
    var best=first
    val whitespace=Regex("""\s+""")
    fun key(text:String)=text.trim().lowercase().replace(whitespace," ")
    val attempted=queries.mapTo(mutableSetOf()){key(it.text)}
    val previous=mutableListOf<String>()
    val outcomes=mutableListOf<String>()
    val catalogs=mutableSetOf<String>()
    val seen=mutableSetOf<String>()
    fun observe(page:PublicPage):Boolean{
      val before=seen.size
      for(hit in page.hits){
        val text=hit.body.ifBlank{hit.snippet}
        if(text.isNotBlank())seen.add(key(text))
      }
      return seen.size>before
    }
    observe(first)
    // A narrower follow-up may change which site or language is useful.
    // On a tie keep the original subject ahead of an unrelated preview,
    // while still showing the new observation to the research model.
    fun supportsOriginal(page:PublicPage)=page.hits.any{hit->
      PublicDocument.matchesSubject(query.text,hit.subjectText)
    }
    var stalled=0
    var sameLevel=0
    var correctedAt:String?=null
    var missingEvidence=false
    // As in ETA's loop, report the actual observation, including failures.
    // A single empty reformulation is not a repeated action. A second
    // consecutive miss or a repeated request gives no basis for more calls.
    while(webPending){
      if(closedSearch!=null && !material.verified)return best
      val scope=catalog(query,term,material,catalogs)
      // The verified catalog has already been read and the app can use its
      // exact version immediately. A required publisher check still replans.
      if(scope==null && requestVersion && !includeReleaseNotes && material.verified &&
          CatalogEvidence.from(material)!=null)return material
      if(scope==null && requestVersion && material.verified && material.hits.any{
          it.currentVersion!=null && it.currentVersion in ReleaseEvidence.versions(it.body) &&
          it.url.startsWith("https://github.com/") && "/releases/tag/" in it.url
        })return material // already validated a structured release and the exact tag
      val packet=ResearchReview.input(term,material,requestVersion)
      if(packet.isBlank() && scope==null)return best
      val correction=correctedAt==term.text
      val input=brief.attach(scope?.request(packet)?:JSONObject(packet),query).apply{
        if(scope!=null)put("originalQuery",PublicationReview.subject(query))
        if(previous.isEmpty() && !correction)return@apply
        put("previous",JSONArray(previous))
        put("outcomes",JSONArray(outcomes))
        if(best!==material)put("lead",ResearchReview.lead(best))
        if(correction)put("feedback",if(scope!=null)"当前只有一个范围的证据。核对原目标缺少什么，选择可用的相关工具或新的查法。"
          else if(missingEvidence)"原目标尚未核实。检查 outcome 和已有线索，摘要或标题不能当作已读正文。围绕同一对象和缺失的事实，尝试不同公开来源、用途描述或合适的语言，返回新的检索词。不要扩大授权或推测版本。"
          else "上个建议未执行，检索词重复或超出原查询范围。请保留原主题，换一种尚未尝试的公开查法，不加入网址、账号、额外平台或推测的版本。")
        else if(stalled>0)put("feedback","本次未新增有效证据。若还有不同的可行查法，换个角度核对。")
      }.toString()
      var response=try{engine.review(input)}catch(e:CancellationException){throw e}catch(_:Exception){return best}
      if(!webPending || stopped)return best
      val chosen=ResearchReview.releaseSource(response)?.let{scope?.source(it)}
      if(scope!=null && chosen!=null && engine is RelatedReads){
        val owner=ReleaseCatalog.repository(term,chosen)?:return best
        if(!catalogs.add(owner.lowercase()))return best
        val page=try{engine.releases(term,chosen)}
          catch(e:CancellationException){throw e}catch(_:Exception){null}
        if(!webPending || stopped)return best
        val rows=scope.read(chosen,page)
        val receipt=PublicPage("GitHub Releases",term.text,rows.filter{it.url!=chosen.url},
          if(rows.isEmpty())"未读到可核对的发布记录" else "")
        dispatch{if(webPending)log.page(receipt)}
        if(rows.isNotEmpty()){
          val partial=scope.partial(rows)
          if(!best.verified && partial.hits.isNotEmpty()){
            best=partial
            dispatch{if(webPending){results[index]=partial;current=snapshot("正在核对发布范围")}}
          }
          val observations=scope.observation(rows,previous,outcomes)
          response=try{engine.review(observations.toString())}
            catch(e:CancellationException){throw e}catch(_:Exception){return best}
          if(!webPending || stopped)return best
          var decision=scope.select(rows,response)
          if(decision==null && !ResearchReview.requestedRetry(response) && response.contains("\"use\"")){
            observations.put("feedback","选择没有覆盖原请求、遗漏了不同范围的证据或引用了旧记录。仅选与用户目标相符、时间可核对的真实编号。证据不足请换查法。")
            response=try{engine.review(observations.toString())}
              catch(e:CancellationException){throw e}catch(_:Exception){return best}
            if(!webPending || stopped)return best
            decision=scope.select(rows,response)
          }
          if(decision!=null){
            val selected=decision.page
            val product=selected.hits.mapNotNull{it.release?.project}.distinct().singleOrNull()
            val compare=installed
            if(!decision.compareInstalled || product==null || compare==null)return selected
            val found=try{InstalledRelease.clean(compare(product))}
              catch(e:CancellationException){throw e}catch(_:Exception){null}
            if(!webPending || stopped)return best
            dispatch{if(webPending)log.add("app_search",if(found==null)"empty" else "done",
              if(found==null)"" else product,if(found==null)0 else 1)}
            return selected.copy(installedVersion=found.orEmpty())
          }
        }else{
          // A failed document request is an observation, not the end of
          // the original query. Do not offer the same endpoint again.
          if(packet.isEmpty())return best
          val failed=JSONObject(input).apply{
            remove("releaseSources")
            put("feedback","该发布列表没有取得可核对的记录。可改用其它公开来源或更合适的查询。")
            put("outcome","RELEASES_UNAVAILABLE")
          }
          response=try{engine.review(failed.toString())}
            catch(e:CancellationException){throw e}catch(_:Exception){return best}
          if(!webPending || stopped)return best
        }
      }
      ResearchReview.accept(term,material,requestVersion,response)?.let{return it}
      if(!webPending || closedSearch!=null)return best
      // Conflicting current records cannot be resolved by replacing one.
      if(material.hasReadableContent && !material.verified && ResearchReview.versions(material).size>1)return material
      val next=ResearchReview.refine(term,material,response)?.takeIf{
        ResearchReview.anchored(query.text,it.text) && attempted.add(key(it.text))
      }
      if(next==null){
        // A first empty decision or unsupported quote is not evidence of
        // completion. Offer the observed gap once, never a fabricated query.
        if(correctedAt!=null || best.verified)return best
        val proposed=ResearchReview.requestedRetry(response)
        missingEvidence=!proposed && scope==null && previous.isEmpty() &&
          ResearchReview.outcome(material,requestVersion) in setOf("NO_HITS","LINKS_ONLY","SNIPPETS_ONLY",
            "VERSION_MISSING","UNVERIFIED_BODY","DOCUMENT_UNVERIFIED","DOCUMENT_EMPTY","DOCUMENT_UNAVAILABLE","DOCUMENT_DNS_FAILED",
            "DOCUMENT_DNS_BLOCKED","DOCUMENT_TIMEOUT","DOCUMENT_RESTRICTED")
        if(!missingEvidence && !proposed && !(scope!=null && chosen==null && response.contains("\"answer\"")))return best
        correctedAt=term.text
        continue
      }
      if(!webPending || closedSearch!=null)return best
      val pages=try{engine.search(listOf(next))}catch(e:CancellationException){throw e}catch(_:Exception){return best}
      val retry=pages.singleOrNull()
        ?.takeIf{it.term==next.text && it.source==next.source}?.let{scoped(query,next,it)}?:return best
      attempted(index,next.text)
      if(best.verified && retry.verified && requestVersion &&
          ResearchReview.versions(best).intersect(ResearchReview.versions(retry)).isEmpty())
        return best.copy(hits=best.hits+retry.hits,unavailable="两次核实的版本不一致")
      if(retry.verified)return retry
      if(best.verified)return best
      if(requestVersion && CatalogEvidence.from(best)!=null && CatalogEvidence.from(retry)!=null &&
          ResearchReview.versions(best)!=ResearchReview.versions(retry))
        return best.copy(hits=best.hits+retry.hits,unavailable="两次读取的版本记录不一致，无法确认当前版本")
      val gain=evidence(retry)-evidence(best)
      val novel=observe(retry)
      stalled=if(gain>0 || novel)0 else stalled+1
      sameLevel=if(gain>0)0 else sameLevel+1
      previous.add(term.text)
      outcomes.add(ResearchReview.outcome(material,requestVersion || ReleaseEvidence.needsVersion(term.text)))
      if(gain>0 || gain==0 && (novel || best.hits.isEmpty()) &&
          (!hasReleaseLead(best) || hasReleaseLead(retry)) &&
          (!supportsOriginal(best) || supportsOriginal(retry)))best=retry
      // A genuinely stronger source restores the opportunity to replan.
      // Different snippets forever are still only snippets. Save useful
      // progress before waiting for another, potentially slow model call.
      if(stalled>=2 || sameLevel>=3 || closedSearch!=null)return best
      if(best===retry && retry.hits.isNotEmpty())dispatch{
        if(webPending){
          results[index]=retry
          current=snapshot("正在核对网页")
        }
      }
      material=retry
      term=next
    }
    return best
  }

  private fun finish(reason:String){
    synchronized(tried){
      if(!webPending)return
      webPending=false
    }
    webReason=reason
    current=snapshot(reason)
    for((i,q) in queries.withIndex()){
      val page=results[i]
      // Cancelling before the initial delivery must publish no unreceived data.
      log.page(page?:PublicPage(q.source,q.text,unavailable=reason),if(page==null)emptyList() else tried[i],(engine as? Online)?.route)
    }
    budget.session?.cancel()
    work.cancel()
    runCatching{engine.cancel()}
    if(postPending)startRequestedPost() else deliver()
  }
  private fun deliver(){
    val callbacks=listeners.toList()
    listeners.clear()
    val commit=finalizer
    finalizer=null
    if(!stopped)for(listener in callbacks)runCatching{listener(current)}
    commit?.invoke(current)
  }
  fun cancel(){
    stopped=true
    prepared=null
    requested=null
    if(!pending)return
    listeners.clear()
    postClient?.cancel()
    postClient=null
    postPending=false
    if(webPending)finish("已停止网页核对") else deliver()
  }

  // A live, single-use hand-off. The Android result can describe a
  // pending search, but deserializing that result cannot authorize one.
  class Prepared private constructor(private val encoded:String,private val goal:String,
    private val batch:List<PublicLookup.Query>){
    val waiting=TaskSources.waiting(batch)
    private var consumed=false
    @Synchronized fun claim(plan:GoalPlan,prompt:String):List<PublicLookup.Query>?{
      if(consumed)return null
      consumed=true
      return batch.takeIf{prompt==goal && plan.tail==null && plan.encode()==encoded}
    }
    companion object {
      fun create(plan:GoalPlan,prompt:String):Prepared?{
        val batch=queries(plan,prompt,planned=true)
        return if(batch.isEmpty())null else Prepared(plan.encode(),prompt,batch)
      }
    }
  }

  companion object {
    // Exact repositories can be coalesced case-insensitively. Keep them,
    // offline and scheduled lookups on the existing batch path.
    fun canReviewEarly(queries:List<PublicLookup.Query>)=queries.size in 2..5 &&
      queries.all{it.source=="网页" && it.objective!=null && !it.discoveryOnly} && queries.distinct().size==queries.size

    /** Review public observations even after a successful fetch. Parallel
     * objectives share a deadline, cancellation and action budget.
     * With no prefetched pages the same engine also owns discovery. */
    fun reviewAll(queries:List<PublicLookup.Query>,pages:List<PublicPage>?,engine:Engine,
                  budgetMs:Long,log:RunTrace?,progress:()->Unit={},recovered:()->Unit={}):List<PublicPage>{
      if(pages==null)require(engine is EarlySearch && canReviewEarly(queries))
      else require(queries.size==pages.size && queries.indices.all{
        queries[it].source==pages[it].source && queries[it].text==pages[it].term
      })
      val queue=kotlinx.coroutines.channels.Channel<()->Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
      val task=TaskResearch(queries,false,engine,{queue.trySend(it)},budgetMs)
      try{
        task.parentTrace=log
        task.onProgress=progress
        task.startWith(pages)
        runBlocking{while(task.pending)queue.receive().invoke()}
        if(task.cancelled)throw CancellationException()
        val collected=queries.mapIndexed{i,q->q.scoped(task.results[i]?:pages?.get(i)?.let(task::incomplete)
          ?:PublicPage(q.source,q.text,unavailable=task.webReason))}
        if(task.searchRecovered)recovered()
        return collected
      }finally{
        task.cancel()
        queue.close()
      }
    }

    // Standalone web calls already fetched this page on GoalWorker. Reuse
    // that observation and the same bounded review loop. The caller is a
    // worker thread, never the Android main thread or a display service.
    @JvmOverloads fun recover(query:PublicLookup.Query,page:PublicPage,needVersion:Boolean,
                engine:Engine,budgetMs:Long,prompt:String?=null,
                compare:((String)->String?)?=null,log:RunTrace?=null):PublicPage{
      require(page.source==query.source && page.term==query.text)
      if(query.objective!=null)return reviewAll(listOf(query),listOf(page),engine,budgetMs,log).single()
      val queue=kotlinx.coroutines.channels.Channel<()->Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
      val task=TaskResearch(listOf(query),needVersion,engine,{queue.trySend(it)},budgetMs)
      try{
        if(prompt!=null)task.configure(prompt,compare)
        val checked=task.scoped(query,query,page)
        if(checked.verified || budgetMs<=0L || ResearchReview.input(query,checked,needVersion).isBlank() &&
            task.catalog(query,query,checked)==null){
          log?.page(checked,listOf(query.text),(engine as? Online)?.route)
          return checked
        }
        task.parentTrace=log
        task.startWith(listOf(checked))
        runBlocking{while(task.pending)queue.receive().invoke()}
        return task.results[0]?:checked
      }finally{
        task.cancel()
        queue.close()
      }
    }

    // The plan, not the order of the Android callbacks, determines the
    // fan-out. An independent public read never queues behind a display.
    fun queries(plan:GoalPlan,prompt:String,planned:Boolean=false):List<PublicLookup.Query>{
      val reads=plan.independentReads
      if(reads.isEmpty())return emptyList()
      return plan.steps.filter{it.tool=="search"}.map{
        if(planned)PublicSearch.planned(it,prompt,reads) else PublicSearch.query(it,prompt,false)
      }.distinct()
    }
  }
}
