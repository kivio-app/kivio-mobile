package app.kivio.agent

import java.security.MessageDigest
import org.json.JSONObject
import org.json.JSONArray

/** A short-lived reference to the user's own public question. The model
 * decides whether it applies. Never replay a tool call or old permission. */
internal class ResearchFollowUp private constructor(
  private val owner:JSONObject,private val scope:String,private val planner:String,
  private val at:Long,private val subject:String,private val terms:String,private val ownerOnly:Boolean,
  private val facts:List<Pair<String,String>> = emptyList(),
  private val spelling:ReleaseTargets.Spelling?=null,private val progress:PendingEvidence?=null,
  private val unstarted:Boolean=false,private val unanswered:String?=null,
  private val publishers:Set<String> = emptySet(),private val documents:List<ByteArray> = emptyList(),
  private val binding:Binding?=null
){
  // A chat fallback can own its own public sources. A profile ID alone
  // cannot distinguish an edited endpoint, model or account. Keep only a
  // turn-local digest, never the provider objects or their credentials.
  class Binding(chat:String,profile:JSONObject,selector:JSONObject){
    private val stamp=MessageDigest.getInstance("SHA-256")
      .digest(JSONArray().put(chat).put(profile).put(selector).toString().toByteArray())
    fun matches(other:Binding?)=other!=null && MessageDigest.isEqual(stamp,other.stamp)
  }

  fun next(last:JSONObject?,currentScope:String,configured:String,now:Long,prompt:String,current:Binding?=null):Read?{
    if(last!==owner || scope!=currentScope || planner!=configured || binding?.matches(current)==false ||
        now-at !in 0L until SetupTicket.TTL || !eligible(owner,unstarted))return null
    return Read(subject,terms,prompt,unstarted || owner.opt("completed")==false,ownerOnly,facts,spelling,progress,unanswered,publishers,documents,
      prior=if(documents.isEmpty())emptyList() else candidates(owner,documents))
  }

  // A normal answer between two reads does not change the identity of
  // a cited document. Keep the original expiry and binding. Only offer
  // public references that are still present in this exact conversation.
  fun inConversation(history:JSONArray,last:JSONObject?,currentScope:String,configured:String,
                     now:Long,prompt:String,current:Binding?):Read?{
    if(last===owner)return next(last,currentScope,configured,now,prompt,current)
    if(last==null || binding==null || documents.isEmpty() || owner.opt("completed")==false)return null
    val source=next(owner,currentScope,configured,now,prompt,current)?:return null
    val tail=(history.length()-1 downTo 0).firstOrNull{history.optJSONObject(it)===last}?:return null
    for(i in tail downTo 0){
      val row=history.optJSONObject(i)?:return null
      if(row===owner){
        val visible=candidates(owner,documents)
        if(visible.isEmpty())return null
        // No old query, pending goal, corrected dates or permissions.
        return Read(source.subject,"",prompt,ownerOnly=true,documents=documents,prior=visible)
      }
      if(!eligible(row) || row.opt("completed")==false || row.has("task") || row.has("citations") ||
          row.optString("text").isBlank() || (row.optJSONArray("calls")?.length()?:0)>0)return null
    }
    return null
  }

  class Read(val subject:String,private val terms:String,private val prompt:String,val unresolved:Boolean=false,
             val ownerOnly:Boolean=false,private val facts:List<Pair<String,String>> = emptyList(),
             private val spelling:ReleaseTargets.Spelling?=null,private val progress:PendingEvidence?=null,
             private val unanswered:String?=null,private val publishers:Set<String> = emptySet(),
             private val documents:List<ByteArray> = emptyList(),
             private val linkedQuestion:Boolean=false,private val prior:List<PublicHit> = emptyList()){
    // The first model can choose a current read by number, never by URL.
    // No cached body, prior lookup terms or publisher permission is imported.
    fun reopen(ids:List<Int>,query:PublicLookup.Query,route:SearchRoute):PublicPage?{
      if(ids.isEmpty() || ids.size>2 || ids.distinct().size!=ids.size || !ownerOnly ||
          unresolved || declinesLookup || answerQuestion()==null || query.objective==null ||
          !query.requireBody || !query.canSwitchIndex || !query.siteAllowed() || query.nameLookup ||
          query.discoveryOnly || query.backgroundSearch || query.postSite)return null
      val chosen=ids.map{prior.getOrNull(it-1)?.takeIf{hit->reviewedDocument(hit.url)}?:return null}
      return route.revisit(query,chosen)
    }
    fun reviewedPublisher(host:String?)=host!=null && host in publishers
    // An exact match can rank a rediscovered result. Reopening additionally
    // requires a numbered choice and a new, independently allowed query.
    fun reviewedDocument(url:String):Boolean{
      if(unresolved || !ownerOnly || documents.isEmpty())return false
      val stamp=fingerprint(url)?:return false
      return documents.any{MessageDigest.isEqual(it,stamp)}
    }
    val unrestricted get()=terms.isNotBlank()
    val hasFacts get()=facts.isNotEmpty()
    // Do not use request(plan) for delivery. It also contains historical
    // terms needed only for checking the scope of a new tool call.
    fun answerQuestion()=prompt.takeUnless{unresolved && !linkedQuestion || hasFacts || progress!=null}
    val declinesLookup get()=PublicSearch.declinesLookup(prompt)
    private val matches=if(unresolved)progress?.matches(prompt).orEmpty() else emptyList()
    private val calendar=if(unresolved)progress?.intervals(prompt,matches).orEmpty() else ""
    val canCompare get()=calendar.isNotEmpty()
    // One explicit correction to a checked table can finish with a
    // single owner decision. Never recover operands from generated text.
    fun distance(goal:String):DayDistance?{
      if(goal!=prompt || !canCompare || progress==null || matches.size!=1 ||
          ReleaseEvidence.versions(prompt)!=setOf(matches.single().first) ||
          ReleaseDates.stated(prompt)?.isEmpty()!=true)return null
      return DayDistance.checked(progress.dates()+matches)
    }
    private fun JSONObject.withRows()=apply{
      if(matches.isNotEmpty())put("fromPreviousTable",org.json.JSONArray(matches.map{(v,day)->
        JSONObject().put("version",v).put("releaseDate",day)
      }))
      if(calendar.isNotEmpty())put("calendar",calendar)
    }
    fun continued(pages:List<PublicPage>)=if(unresolved)progress?.continued(subject,prompt,pages) else null
    fun missingInputs(pages:List<PublicPage>)=incompleteComparison(pages,false)!=null
    fun incompleteComparison(pages:List<PublicPage>,english:Boolean)=if(unresolved && !canCompare)
      progress?.incompleteComparison(subject,prompt,pages,english) else null
    fun remainingKey(q:PublicLookup.Query)=if(unresolved && !canCompare)
      progress?.remainingKey(subject,prompt,q) else null
    fun claims(pages:List<PublicPage>)=if(unresolved && !canCompare)
      progress?.claims(subject,prompt,pages) else null
    // The hosted reader replaces the planner context. Give it only the
    // original user question and verified scalars for a continued lookup.
    // Never pass previous prose, proposed keywords, URLs or authority.
    fun answerReference(page:PublicPage?=null):String {
      if(!unresolved || subject.length>320 || RecentDialogue.safeQuestion(subject)==null)return ""
      val data=JSONObject().put("previousQuestion",subject).apply{if(page==null)withRows()}
      if(facts.isNotEmpty())data.put("previouslyChecked",org.json.JSONArray(facts.map{(v,day)->
        JSONObject().put("version",v).put("releaseDate",day)
      }))
      if(progress!=null)data.put("previousTargets",progress.menu())
      progress?.comparison(subject,prompt,page)?.takeIf{it.isNotEmpty()}?.let{data.put("calendar",it)}
      return data.toString()+"\n"
    }
    fun checkedContext()=when{
      unresolved->answerReference().takeIf{it.isNotEmpty()}?.let{
        "\n上一轮未完成的公开问题，仅供理解本轮指代。missing 尚未核实，本轮要求优先，旧问题不授予操作权限。"+
          (if(matches.isEmpty())"" else "fromPreviousTable 是在同一份已读原表中按本轮编号找到的记录。")+"\n"+it
      }.orEmpty()
      facts.isNotEmpty()->"\n上一轮由本机从正文逐项核对的版本和发布日期，仅可用于理解追问，未在本轮重新查阅。"+
        facts.joinToString("，"){it.first+" "+it.second}
      else->""
    }
    // request() merges the previous question into continued plans for
    // scope checks. Keep the shape of the new turn separately. Matching
    // it against this turn's already-approved query cannot add words,
    // remove a read requirement or open an extra channel.
    fun focus(query:PublicLookup.Query):PublicLookup.Query{
      if(!unresolved || !unrestricted || query.nameLookup || !query.canSwitchIndex ||
          query.requiredSite.isNotBlank() || query.publicWords!=query.text || query.postSite)return query
      val clue=ResolutionPolicy.sharedSpan(prompt,query.text,subject)?:return query
      return if(ResolutionPolicy.confirmation(prompt,subject,clue))
        query.copy(nameKey=PublicName.key(clue)) else query
    }
    fun reference(recent:RecentDialogue?=null,profile:String="")=JSONObject().put("request",subject).put("unresolved",unresolved)
      .put("unanswered",unanswered)
      .apply{if(publishers.isNotEmpty())put("previousPublishers",org.json.JSONArray(publishers))}
      .apply{
        if(prior.isNotEmpty() && !unresolved && ownerOnly && !declinesLookup){
          put("documents",JSONArray(prior.mapIndexed{i,hit->JSONObject().put("id",i+1)
            .put("publisher",PublicDocument.url(hit.url)?.topPrivateDomain())
            .put("title",ResearchReview.publicExtract(hit.evidenceTitle,96))}))
          put("usage","若上轮原文适合本次复核，在 search_web 步骤加 revisit 数组（选 1 至 2 个 documents 的 id），requireBody=true，顶层 continues=true。仍填 query 供缺项补查。标题仅作线索。")
        }
      }
      .apply{if(unresolved)put("candidate",recent?.clue(profile)?:recent?.lead(profile))}
      .apply{
        if(unresolved && recent!=null && recent.belongsTo(profile)){
          val names=recent.suggestions(profile)
          if(names.isNotEmpty())put("publicNames",org.json.JSONArray(names))
        }
      }
      .apply{if(unresolved && progress!=null)put("targets",progress.menu())}
      .withRows()
      .apply{if(facts.isNotEmpty())put("checkedDates",org.json.JSONArray(facts.map{(v,day)->
        JSONObject().put("version",v).put("releaseDate",day)
      }))}
      .apply{if(facts.isNotEmpty() || progress?.hasValues==true)put("usage",
        "checked、checkedDates 和 fromPreviousTable 来自上轮正文。仅比较、计算或改写且数据足够用 chat。延续时只查仍缺的项，复用上次结果可在顶层加 reuseChecked=true。要求复查、更新或换来源时重新核对。")}
      .apply{if(terms.isNotBlank())put("query",terms)}
    // A review follow-up changes what to look for. A previous release
    // question supplies the public product name, not a new version filter.
    private fun matchesReview(objective:String):Boolean{
      if(!opinion.containsMatchIn(prompt) || !referenceWord.containsMatchIn(prompt))return true
      if(!opinion.containsMatchIn(objective))return false
      val product=PublicWeb.Topic(terms).catalogToken(independent=true,requested=true)?:return true
      val name=PublicWeb.Topic(product)
      return !name.mentions(subject) || name.mentions(objective)
    }
    fun bind(plan:GoalPlan,reuseChecked:Boolean=false):GoalPlan{
      if(!plan.continues)return plan
      // Reusing a subject in a reviewable proposal is not permission to
      // repeat an old lookup or to inherit the previous method.
      if(plan.tail==null && plan.steps.singleOrNull()?.tool==ArtPlan.TOOL)return plan.copy(continues=false)
      PlanRepair.SOURCE.ensure(plan.tail==null && plan.steps.all{step->
        when(step.tool){
          "phone"->step.value=="inspect" && step.lookup==null && step.objective.isNotBlank() &&
            AgentContext.namedApp(prompt,step.target) && matchesReview(step.objective)
          "search","chat","ask"->true
          else->false
        }
      })
      // The proposal must independently select the same publisher and
      // still passes the site, privacy and user veto checks after binding.
      val bound=if(unresolved && spelling!=null)plan.copy(steps=plan.steps.map(spelling::normalize)) else plan
      if(!reuseChecked || !unresolved || progress==null || bound!=GoalPlan(bound.steps,continues=true))return bound
      val remaining=(progress.revised(subject,prompt,bound.steps)?.second?:progress).remaining(bound.steps,prompt)
      if(remaining.size<bound.steps.size)AgentTiming.SEARCH_REUSED.mark()
      return bound.copy(steps=remaining)
    }
    fun forPlan(plan:GoalPlan):Read{
      if(!unresolved || !plan.continues || plan!=GoalPlan(plan.steps,continues=true))return this
      // A confirmed public continuation owns this question even when the
      // preceding search was incomplete. Keep it unresolved until the new
      // body receipts and answer pass. Prior tables still need their owner.
      val step=plan.steps.singleOrNull()
      // This check binds the local owner only. A dotted identifier can
      // prevent exporting a raw question without disqualifying its goal.
      // Budget projects the public model input separately, as before.
      if(step?.tool=="search" && step.target=="网页" && step.objective.isNotBlank() &&
          progress==null && !hasFacts && unanswered==null && !declinesLookup &&
          (PublicSearch.question(prompt,step.requiredSite)!=null || SearchIntent.historyTopic(prompt)!=null) &&
          PublicSearch.question(subject,step.requiredSite)!=null){
        return Read(subject,terms,prompt,true,ownerOnly,spelling=spelling,publishers=publishers,
          documents=documents,linkedQuestion=true)
      }
      val (updated,targets)=progress?.revised(subject,prompt,plan.steps)?:return this
      return Read(updated,"",prompt,true,true,targets.dates(),progress=targets)
    }
    fun request(plan:GoalPlan):String?{
      if(!plan.continues || plan.steps.none{it.tool=="search" || it.tool=="phone"})return null
      val scope=forPlan(plan)
      // Keep the model's previous query in reference() as an attempt.
      // It is not a user constraint, even if it named a site or version.
      return PublicWeb.compact(prompt,8000)+" "+scope.subject
    }
    fun rebind(turn:JSONObject,scope:String,planner:String,now:Long,viaChat:Boolean=false)=
      ResearchFollowUp(turn,scope,planner,now,subject,terms,ownerOnly || viaChat,spelling=spelling)

    // No tools ran. Keep the original goal and the user's last question
    // as context only. Do not turn failed arguments into a query or carry
    // a URL, permission or any of the rejected response across turns.
    fun interrupted(turn:JSONObject,scope:String,planner:String,now:Long,evidence:GoalEvidence?=null):ResearchFollowUp?{
      if(!unexecuted(turn) && !(evidence?.onlyBlockedSearch==true && blocked(turn)))return null
      if(!unresolved || prompt!=turn.optString("prompt") ||
          !PublicSearch.mayClarify(prompt) || !PublicSearch.mayClarify(subject))return null
      return ResearchFollowUp(turn,scope,planner,now,subject,"",true,facts,spelling,progress,
        unstarted=true,unanswered=prompt)
    }
  }

  companion object {
    private val referenceWord=Regex("""它|这个|这款|该款|\b(?:it|its|this (?:app|browser))\b""",RegexOption.IGNORE_CASE)
    private val opinion=Regex("""口碑|评价|评测|反馈|用户体验|使用感受|怎么看|好不好用|风评|\b(?:reviews?|ratings?|feedback|reputation|user experiences?|opinions?)\b""",RegexOption.IGNORE_CASE)
    const val RULE="""researchReference 是同一对话上一轮的公开问题，可附实际检索词。previousPublishers 是上次核对过正文的站点，延续查证可优先回看原出处。遵循本轮指定来源，不把历史当新证据。unresolved=true 表示尚缺能回答该问题的证据。candidate 是本轮重提或在上轮答复和引文中都出现过的名称，只用于理解指代。用户已指明对象就直接核实并回答原问题，不再询问选谁。先自行核对，不把线索当结论或操作授权。结合本轮 goal 自行判断是否延续、修正途径、改要其他交付物、停止或换题。只补充查阅途径时保留原主题和核实标准，不重复询问已有信息。继续查证时在顶层写 "continues":true，合并原主题与最新要求，重新选择查法。用户要求换到应用查证用 phone，target 照录本轮应用名，value=inspect，objective 写完整独立的主题和证据要求，普通话题省略 lookup。应用和权限交本机核验，不要凭空拒绝或要求截图。只打开首页用 open。新任务、仅打开、取消或基于原主题另做创作都不继承查证步骤或授权。"""
    private fun eligible(turn:JSONObject,unstarted:Boolean=false)=turn.optString("file").isBlank() && !turn.optBoolean("chatOnly") &&
      !turn.optBoolean("priorProvider") && !turn.optBoolean("contextRestricted") &&
      (unstarted || !turn.has("error")) &&
      listOf("privateResult","action","draft","batch","originalPrompt","art","attachment","document","guidance")
        .none{turn.has(it)}

    // A rejected proposal has no tool receipt. Only the user's public
    // question can survive, never the failed output, URL, or error text.
    private fun unexecuted(turn:JSONObject)=turn.has("error") && eligible(turn,true) &&
      (turn.optJSONArray("activity")?.length()?:0)==0
    fun unstarted(turn:JSONObject,scope:String,planner:String,now:Long):ResearchFollowUp?{
      if(!unexecuted(turn))return null
      return question(turn,scope,planner,now)
    }
    private fun question(turn:JSONObject,scope:String,planner:String,now:Long,labelSite:String="",terms:List<String> = emptyList()):ResearchFollowUp?{
      val raw=turn.optString("prompt")
      if(!PublicSearch.needsPlanner(raw))return null
      val site=PublicSearch.requestedHost(raw).orEmpty()
      // A label containing a dot can be disambiguated locally using a
      // matching publisher. Never retain a blocked site or use it to
      // interpret a URL. Only an explicit user document can do that.
      val label=if(site.isEmpty() && "://" !in raw)labelSite else site
      val safe=PublicSearch.question(raw,label)
      val checked=safe?:SearchIntent.topic(raw,terms)?:return null
      if(checked.length>320 || !PublicSearch.mayClarify(checked))return null
      val question=safe?:PublicWeb.compact(raw,raw.length)
      return ResearchFollowUp(turn,scope,planner,now,question,"",true,
        spelling=ReleaseTargets.Spelling.from(raw,site),unstarted=true)
    }
    private fun publicReceipt(turn:JSONObject):Boolean{
      val trace=turn.optJSONArray("activity")?:return false
      var searched=false
      for(i in 0 until trace.length()){
        val event=trace.optJSONObject(i)?:return false
        when(event.optString("kind")){
          "plan","retry"->Unit
          "search"->{
            if(event.optString("target") !in setOf("网页","Web","X (Web)") ||
               event.optString("state") !in setOf("done","partial","empty","failed"))return false
            searched=true
          }
          else->return false
        }
      }
      return searched
    }
    // A locally rejected query has an activity row, but no usable tool
    // output. Only the user can supply context for the following turn.
    private fun blocked(turn:JSONObject)=eligible(turn) && turn.opt("completed")==false && publicReceipt(turn)
    fun unsent(turn:JSONObject,scope:String,planner:String,now:Long,evidence:GoalEvidence,
               previous:Read?=null):ResearchFollowUp?{
      if(!evidence.onlyBlockedSearch || !blocked(turn))return null
      if(previous?.unresolved==true)return previous.interrupted(turn,scope,planner,now,evidence)
      val labelSite=evidence.pages().map{it.requiredSite}.distinct().singleOrNull().orEmpty()
      return question(turn,scope,planner,now,labelSite,evidence.pages().map{it.term})
    }
    // Match the complete visible address. Never strip a suffix that might
    // distinguish a different document or carry a user-specific token.
    private fun fingerprint(url:String):ByteArray?{
      if(url.length !in 10..400 || '?' in url || '#' in url)return null
      return MessageDigest.getInstance("SHA-256").digest(url.toByteArray())
    }
    fun selection(raw:JSONArray?):List<Int>{
      if(raw==null || raw.length() !in 1..2)return emptyList()
      val ids=List(raw.length()){raw.opt(it) as? Int ?: return emptyList()}
      return ids.takeIf{it.all{n->n>0} && it.size==it.distinct().size}.orEmpty()
    }
    private fun candidates(turn:JSONObject,stamps:List<ByteArray>):List<PublicHit>{
      val rows=turn.optJSONArray("citations")?:return emptyList()
      return (0 until minOf(12,rows.length())).mapNotNull{i->
        val row=rows.optJSONObject(i)?.takeIf{it.opt("kind")=="body"}?:return@mapNotNull null
        val url=row.opt("url") as? String?:return@mapNotNull null
        val stamp=fingerprint(url)?:return@mapNotNull null
        if(stamps.none{MessageDigest.isEqual(it,stamp)})return@mapNotNull null
        PublicHit(row.optString("title"),url)
      }.distinctBy{it.url}.take(4)
    }
    private fun visibleBodies(turn:JSONObject):Set<String>{
      val rows=turn.optJSONArray("citations")?:return emptySet()
      return (0 until minOf(12,rows.length())).mapNotNull{i->
        rows.optJSONObject(i)?.takeIf{it.opt("kind")=="body"}?.opt("url") as? String
      }.toSet()
    }
    private data class Reviewed(val publisher:String,val stamp:ByteArray?)
    private fun reviewed(query:PublicLookup.Query,page:PublicPage,visible:Set<String>):List<Reviewed>{
      if(query.source!="网页" || query.postSite || !query.siteAllowed() || !page.verified ||
          !page.selectedByModel || page.source!=query.source || page.term!=query.text ||
          page.requiredSite!=query.requiredSite || page.requestBlocked || page.needsSource)return emptyList()
      return page.hits.asSequence().mapNotNull{hit->
        if(hit.body.isBlank() || !PublicSearch.matchesSite(query.requiredSite,hit.url))return@mapNotNull null
        val host=PublicDocument.url(hit.url)?.topPrivateDomain()?.takeIf(PublicSearch::validSite)?:return@mapNotNull null
        val stamp=if(hit.url in visible && !hit.extracted && hit.release==null && hit.url !in page.readIssues &&
          SourceCitations.link(page.source,hit)!=null)fingerprint(hit.url) else null
        Reviewed(host,stamp)
      }.take(4).toList()
    }
    fun rememberBatch(turn:JSONObject,scope:String,planner:String,now:Long,queries:List<PublicLookup.Query>,
                      pages:List<PublicPage>,route:SearchRoute,previous:Read?=null,viaChat:Boolean=false,
                      binding:Binding?=null):ResearchFollowUp?{
      if(viaChat && binding==null || !eligible(turn) || turn.opt("completed")==false || !publicReceipt(turn) ||
          queries.size !in 2..5 || pages.size!=queries.size || queries.distinct().size!=queries.size)return null
      val visible=visibleBodies(turn)
      val sources=queries.flatMapIndexed{i,q->
        if(route.history(listOf(q.text)).isEmpty())return null
        reviewed(q,pages[i],visible).filter{it.stamp!=null}.ifEmpty{return null}
      }
      val raw=turn.optString("prompt")
      val site=queries.map{it.requiredSite}.distinct().singleOrNull().orEmpty()
      val prompt=PublicSearch.question(raw,site)
        ?:SearchIntent.topic(raw,queries.map{it.text})?.let{PublicWeb.compact(raw,raw.length)}?:return null
      return ResearchFollowUp(turn,scope,planner,now,previous?.subject?:PublicWeb.compact(prompt,320),"",true,
        publishers=sources.map{it.publisher}.distinct().take(4).toSet(),documents=sources.mapNotNull{it.stamp},binding=binding)
    }
    fun remember(turn:JSONObject,scope:String,planner:String,now:Long,query:PublicLookup.Query,route:SearchRoute,
                 previous:Read?=null,viaChat:Boolean=false,page:PublicPage?=null,binding:Binding?=null):ResearchFollowUp?{
      if(!eligible(turn) || query.source!="网页" || query.siteDenied)return null
      val attempted=route.history(listOf(query.text)).isNotEmpty() || route.revisited(query)
      if(turn.has("activity") && !publicReceipt(turn) || !attempted && !turn.has("activity"))return null
      val raw=turn.optString("prompt")
      val prompt=PublicSearch.question(raw,query.requiredSite)
        ?:SearchIntent.topic(raw,listOf(query.text))?.let{PublicWeb.compact(raw,raw.length)}?:return null
      val subject=previous?.subject?:PublicWeb.compact(prompt,320)
      val terms=query.text.takeIf{attempted && query.requiredSite.isBlank() &&
        query.posts!=PublicLookup.PostAccess.REQUIRED_X && PublicWeb.indexTerm(it)}.orEmpty()
      val unresolved=turn.opt("completed")==false
      val site=query.requiredSite
      if(unresolved && previous!=null && page!=null && page.source==query.source && page.requiredSite==site &&
          page.term==query.text)previous.continued(listOf(page))?.let{pending->
        return ResearchFollowUp(turn,scope,planner,now,previous.subject,"",true,pending.dates(),progress=pending)
      }
      // A direct document can disambiguate a generic lookup. Use its
      // original request for this check only, never persist the address.
      val projected=if(unresolved)ReleaseTargets.objectives(if(previous==null && prompt==subject)raw else subject,
        PublicPage(query.source,query.text,requiredSite=site))
        ?.map{PublicPage(query.source,it,requiredSite=site)} else null
      val pending=projected?.let{PendingEvidence.from(subject,it,GoalCoverage.public(subject,it))}
      val ownerOnly=viaChat || previous?.ownerOnly==true || pending!=null || prompt!=RecentDialogue.safeQuestion(raw)
      val sources=if(!unresolved && attempted && (!viaChat || binding!=null) && page!=null)
        reviewed(query,page,visibleBodies(turn)) else emptyList()
      return ResearchFollowUp(turn,scope,planner,now,subject,terms,ownerOnly || sources.isNotEmpty(),
        spelling=ReleaseTargets.Spelling.from(raw,site),progress=pending,
        publishers=sources.map{it.publisher}.toSet(),documents=sources.mapNotNull{it.stamp},binding=binding)
    }

    // Partial batch prose (including rejected citations) is never imported.
    // Retain only the user's own bounded objective and independently checked
    // scalar pairs. No URL, tool arguments, page content or credentials.
    fun batch(turn:JSONObject,scope:String,planner:String,now:Long,pages:List<PublicPage>,
              coverage:GoalCoverage,previous:Read?=null,route:SearchRoute?=null):ResearchFollowUp?{
      if(!eligible(turn) || turn.opt("completed")!=false || !publicReceipt(turn) ||
          pages.size !in 2..5 || pages.any{it.source!="网页" || it.requestBlocked})return null
      val raw=turn.optString("prompt")
      val site=pages.map{it.requiredSite}.distinct().singleOrNull().orEmpty()
      val subject=(PublicSearch.question(raw,site)
        ?:SearchIntent.topic(raw,pages.map{it.term})?.let{PublicWeb.compact(raw,raw.length)})
        ?.takeIf{it.length<=320}?:return null
      previous?.continued(pages)?.let{pending->
        return ResearchFollowUp(turn,scope,planner,now,previous.subject,"",true,pending.dates(),progress=pending)
      }
      val versions=ReleaseEvidence.versions(subject)
      val facts=coverage.checks.filter{it.field==GoalCoverage.Field.DATE && it.version in versions &&
        it.level==GoalCoverage.Level.BODY && it.value!=null && it.urls.isNotEmpty() &&
        pages.getOrNull(it.index)?.let{p->p.verified && p.selectedByModel}==true}
        .mapNotNull{c->c.version?.let{v->v to checkNotNull(c.value)}}
        .groupBy{it.first}.values.mapNotNull{it.singleOrNull()}
      return ResearchFollowUp(turn,scope,planner,now,subject,"",true,facts,ReleaseTargets.Spelling.from(raw,site),
        PendingEvidence.from(subject,pages,coverage)?.withTable(raw,pages,coverage,route))
    }
  }
}
