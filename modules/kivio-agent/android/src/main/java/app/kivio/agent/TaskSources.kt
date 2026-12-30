package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Model evidence, per-source receipts and the short user answer have different
 * lifetimes. The service only receives these in memory for its matching turn.
 * None of them belong in a launch intent or a reusable skill. */
@ConsistentCopyVisibility
internal data class TaskSources private constructor(
  val text:String,val verified:Boolean,val missing:String,
  private val pages:List<Row> = emptyList(),private val other:String="",private val gap:String="",
  val deferred:Boolean=false
) {
  // Assigned only by PhoneHost, after binding a fresh parent turn. Never
  // serialize a live child, provider, observation or cancellation capability.
  var subject:DeviceSubject?=null
    private set
  fun withSubject(value:DeviceSubject?):TaskSources {
    if(value==null || deferred || research!=null || this!=NONE)return this
    // Never mutate NONE or expose the subject in the serializable fields.
    return copy().also{it.subject=value}
  }
  var research:TaskResearch?=null
    private set
  fun bind(run:TaskResearch):TaskSources{
    check(deferred && research==null)
    research=run
    return this
  }
  private data class Row(val source:String,val term:String,val done:Boolean,val reason:String,
                         val brief:String,val url:String,val version:String="",
                         val project:String="",val date:String="",val reportEn:String="") {
    fun encode()=JSONObject().put("source",source).put("term",term).put("done",done)
      .put("reason",reason).put("brief",brief).put("url",url).put("version",version)
      .put("project",project).put("date",date).apply{if(reportEn.isNotEmpty())put("reportEn",reportEn)}
    fun label(english:Boolean)=if(english && source=="网页")"Web" else source
    fun summary(english:Boolean):String{
      // A complete, localized catalog sentence carries its own scope and
      // direct citation. It must survive a pending/partial hand-off intact.
      if(version.isNotEmpty() && reportEn.isNotEmpty())return if(english)reportEn else brief
      val why=PublicLookup.Failure.message(reason,english)
      if(source=="X (Web)" && !done && url.isEmpty() && reason.isNotBlank())
        return (if(english)"X (Web) · " else "X 公开检索 · ")+why
      val state=if(done)"" else if(english)"Unverified source · " else "未核实 · "
      val heading=label(english)+" · "+state
      if(reportEn.isNotEmpty()){
        val details=if(english)reportEn else brief
        // Show confirmed platform/date/version fields before the scope
        // caveat. A single release entry does not cover every platform.
        val limitation=if(reason=="目前只核实了仓库的单项记录"){
          if(english)"This is one confirmed release. Other channels have not been checked."
          else "已核实这条发布记录，其他渠道尚待核对。"
        }else why
        return listOf(details,limitation).filter{it.isNotBlank()}.joinToString("\n")
      }
      if(!done && source=="网页" && brief.isNotBlank() && url.isNotBlank()){
        val scope=if(english)"Search snippet only" else "搜索摘要"
        return listOf("$scope · $brief",url).joinToString("\n")
      }
      val explanation=when{
        !done->why
        version.isEmpty()->brief
        project.isNotBlank() && date.isNotBlank()->if(english)"$project · Current version $version · Released $date"
          else "$project 当前版本 $version · $date 发布"
        else->(if(english)"Current version " else "当前版本 ")+version+"\n"+brief
      }
      return listOf(heading+explanation,url).filter{it.isNotBlank()}.joinToString("\n")
    }
  }

  val hasPages get()=pages.isNotEmpty() || gap.isNotBlank()
  val reportedPostGap get()=pages.any{it.source=="X (Web)" && !it.done && it.reason.isNotBlank()}
  val count get()=pages.count{it.done}
  val size get()=pages.size+(if(gap.isNotBlank() || !verified && pages.isEmpty())1 else 0)
  fun running(english:Boolean):String{
    if(deferred)return if(english)"Checking the web and the app in parallel…" else "正在同时查网页和应用…"
    val status=if(english)"Checking the app…" else "正在执行手机任务…"
    return if(hasPages)report(status,english) else status
  }

  // The live task and the permission card can each replace normal chat
  // text. Give those two views just the public result, without the status
  // or the approval question. The transcript still has a complete answer.
  fun publish(turn:JSONObject,english:Boolean,question:String?=null){
    turn.put("text",if(question==null)running(english) else report(question,english))
    turn.put("webResult",if(!deferred && hasPages)report("",english).ifBlank{null} else null)
  }

  // Permission and clarification cards may show the public portion while
  // the rest of the answer still belongs to the current device task.
  fun publicReport(english:Boolean):String?=pages.map{it.summary(english)}.distinct()
    .joinToString("\n\n").ifBlank{null}

  fun attach(result:JSONObject)=result.put("sources",text).put("sourcesVerified",verified)
    .put("sourcesMissing",missing).put("sourceRows",JSONArray(pages.map{it.encode()}))
    .put("sourceOther",other).put("sourceGap",gap).put("researchPending",deferred)

  private fun reason(english:Boolean)=missing.ifBlank {
    if(english)"A required source was unavailable." else "未取得本次任务需要的资料。"
  }

  /** Preserve a verified answer if another app cannot finish. Long excerpts
   * stay in the model input. The activity log already carries further links. */
  fun report(device:String,english:Boolean):String{
    if(this==NONE)return device
    val rows=pages.map{it.summary(english)}.distinct()
    val note=when{
      gap.isNotBlank()->gap
      !verified && pages.isEmpty()->(if(english)"Unverified source · " else "未核实的来源 · ")+reason(english)
      else->""
    }
    val supplement=other.ifBlank{if(!hasPages && verified)text.take(520) else ""}
    return (rows+listOf(supplement,device,note)).filter{it.isNotBlank()}.distinct().joinToString("\n\n")
  }

  // Evidence has a lifetime independent of task success. A mixed read
  // is not a phone receipt and cannot be joined again or authorize actions.
  class JoinedRead(val displayed:String,val answer:String,val complete:Boolean,val usesDevice:Boolean,
                   private val states:List<String>):RunTrace.ReadEvidence {
    fun matches(row:JSONObject,steps:JSONArray)=row.opt("text")==displayed &&
      steps.length()==states.size && states.indices.all{i->steps.optJSONObject(i)?.opt("state")==states[i]}
  }
  private fun Row.visibleText(english:Boolean)=RecentDialogue.safeQuestion(summary(english).lineSequence()
    .filterNot{it==url || it.trim().startsWith("https://")}.joinToString("\n"))

  // The host has already isolated one inspection and independent public reads.
  // Project each completed result from the same material used for display.
  // Neither failed output nor the raw search packet is a source of facts.
  fun joinRead(proof:RunTrace.ReadEvidence?,device:String,english:Boolean,deviceDone:Boolean,
               deviceSteps:JSONArray):JoinedRead?{
    if(deferred || proof is JoinedRead || deviceSteps.length()!=1)return null
    val step=deviceSteps.optJSONObject(0)?:return null
    val state=step.optString("state")
    if(state !in setOf("done","pending","active") || (state=="done")!=deviceDone)return null
    val complete=verified && deviceDone
    if(complete && (pages.isEmpty() || gap.isNotBlank() || pages.any{!it.done}))return null
    val parts=mutableListOf<String>()
    for(row in pages){
      if(!row.done)continue
      val excerpt=row.visibleText(english)
      if(excerpt==null){
        if(complete)return null
        continue
      }
      if(excerpt !in parts)parts+=excerpt
    }
    if(deviceDone){
      if(proof !is RunTrace.VerifiedRead || device.isBlank())return null
      parts+=RecentDialogue.readText(MobilePresentation.present(device).body)?.value?:return null
    }
    if(parts.isEmpty())return null
    if(!complete)parts.add(0,when {
      deviceDone && english->"Only verified results follow. Public research was incomplete."
      deviceDone->"仅保留已核实的结果，公开资料未全部查到。"
      english->"Only verified public results follow. The device observation was not verified."
      else->"仅保留已核实的公开资料，手机查阅未完成。"
    })
    var room=RecentDialogue.SAFE_TEXT_LIMIT-2*(parts.size-1)
    if(room<parts.size)return null
    val answer=if(parts.sumOf{it.length}<=room)parts.joinToString("\n\n") else parts.mapIndexed{i,part->
      val excerpt=RecentDialogue.excerpt(part,room/(parts.size-i))
      room-=excerpt.length
      excerpt
    }.joinToString("\n\n")
    val expected=steps(JSONArray().put(step),english)
    return JoinedRead(report(device,english),answer,complete,deviceDone,
      List(expected.length()){expected.getJSONObject(it).getString("state")})
  }

  // For an already synthesized answer, never append the same evidence twice.
  fun finish(device:String,english:Boolean)=if(verified)device else report(device,english)

  // The active card renders its question separately. Strip only the
  // identical last paragraph, keeping earlier results and all source links.
  fun reviewBody(device:String,detail:String,english:Boolean):String{
    val body=when{
      detail.isEmpty()->device
      device==detail->""
      device.endsWith("\n"+detail)->device.dropLast(detail.length).trimEnd()
      else->device
    }
    return report(body,english)
  }

  /** Public steps are displayed separately from the numbered phone goals.
   * Never insert a public result into the model's device evidence. */
  fun steps(device:JSONArray,english:Boolean):JSONArray {
    if(!hasPages)return checklist(device,english)
    val out=JSONArray()
    for(row in pages)out.put(JSONObject().put("app",row.label(english))
      .put("goal",row.term.ifBlank{row.source}.take(320))
      .put("state",if(row.done)"done" else if(deferred)"active" else "pending"))
    for(i in 0 until device.length())out.put(device.get(i))
    if(gap.isNotBlank())out.put(JSONObject().put("app",if(english)"Sources" else "其他来源")
      .put("goal",gap.take(320)).put("state","pending"))
    return out
  }

  fun checklist(device:JSONArray,english:Boolean):JSONArray {
    if(!verified)device.put(JSONObject().put("app",if(english)"Sources" else "其他来源")
      .put("goal",reason(english).take(320)).put("state","pending"))
    return device
  }

  companion object {
    val NONE=TaskSources("",true,"")
    fun waiting(queries:List<PublicLookup.Query>)=TaskSources("",false,"",
      queries.map{Row(it.source,it.text,false,"","","")},deferred=true)
    private fun compact(value:String):String{
      val s=value.replace(Regex("""\s+""")," ").trim()
      if(s.length<=220)return s
      val stop=s.lastIndexOfAny(charArrayOf('。','！','？','!','?',' '),219)
      return s.take(if(stop>=100)stop+1 else 219).dropLastWhile{it.isHighSurrogate()}.trimEnd()+"…"
    }
    private fun row(page:PublicPage,versionOnly:Boolean):Row{
      if(page.publicationSet){
        fun report(english:Boolean):String{
          val text=PublicationReview.format(page.hits,english,!versionOnly)
          val installed=page.installedVersion
          if(installed.isBlank())return text
          return text+"\n\n"+(if(english)"Installed on this phone · " else "本机已安装 · ")+installed
        }
        return Row(page.source,page.term,page.verified,page.unavailable,report(false),"",reportEn=report(true))
      }
      if(!page.selectedByModel)CatalogEvidence.from(page)?.takeIf{it.channel==CatalogEvidence.Channel.MACOS ||
        versionOnly && it.channel==CatalogEvidence.Channel.CHANGELOG}?.let{fact->
        return Row(page.source,page.term,page.verified,if(page.verified)"" else compact(page.reason),
          fact.answer(false,page.verified),fact.url,fact.version,reportEn=fact.answer(true,page.verified))
      }
      // A mixed task may finish while a page is still blocked. Give the
      // user a labelled, relevant excerpt instead of discarding all of
      // the public text. Never quote a preview as a release or X post.
      if(page.source=="网页" && !page.hasReadableContent && !versionOnly && !PublicWeb.isPostQuery(page.term)){
        val candidates=if(page.selectedByModel)page.hits else PublicDocument.targets(page.term,page.hits).map{it.hit}
        val candidate=candidates.firstOrNull{
          it.snippet.isNotBlank() && !PublicWeb.looksRestricted(it.snippet) &&
            ResearchReview.publicExtract(it.snippet,220).isNotBlank() &&
            SourceCitations.link(page.source,it)!=null
        }
        if(candidate!=null)return Row(page.source,page.term,false,compact(page.reason),
          ResearchReview.excerpt(candidate.snippet.removePrefix("Exa 摘要 · "),220),candidate.url)
      }
      // Retain the actual decision from the review. A page can have several
      // hits, and the selected passage need not be in the first window.
      if(page.verified && page.selectedByModel && !versionOnly){
        val selected=page.hits.mapNotNull{hit->
          val link=SourceCitations.link(page.source,hit)?.getString("url")?:return@mapNotNull null
          val read=hit.passages?:return@mapNotNull null
          val quotes=read.selected(hit)
          if(quotes.isEmpty())null else quotes.joinToString(" … ") to link
        }.distinct()
        if(selected.isNotEmpty()){
          val (last,link)=selected.last()
          val brief=(selected.dropLast(1).map{(text,url)->"$text\n$url"}+last).joinToString("\n")
          return Row(page.source,page.term,true,"",brief,link)
        }
      }
      val hit=page.hits.firstOrNull{it.currentVersion!=null && it.currentVersion in ReleaseEvidence.versions(it.body)}
        ?:page.hits.firstOrNull{it.body.isNotBlank()}?:page.hits.firstOrNull()
      val body=hit?.body.orEmpty().ifBlank{hit?.label.orEmpty()}
      val link=hit?.url.orEmpty().takeIf{it.startsWith("https://") && it.length<=400}.orEmpty()
      val version=hit?.currentVersion?.takeIf{page.verified && it==ResearchReview.versions(page).singleOrNull()}.orEmpty()
      val release=hit?.release?.takeIf{versionOnly && version.isNotBlank() && link.isNotBlank()}
      return Row(page.source,page.term,page.verified,if(page.verified)"" else compact(page.reason),
        if(page.verified && release==null)compact(body) else "",link,version,
        release?.project.orEmpty(),release?.date.orEmpty())
    }
    @JvmOverloads fun collect(evidence:GoalEvidence,gap:String?=null,versionOnly:Boolean=false):TaskSources{
      if(evidence.isEmpty() && gap.isNullOrBlank())return NONE
      val pages=evidence.assessmentPages()
      val coverage=evidence.coverage()
      val missing=listOf(evidence.missing(),gap.orEmpty(),coverage.gaps(pages,false)).filter{it.isNotBlank()}.joinToString(" ")
      return TaskSources(evidence.render(7000),missing.isBlank() && evidence.hasFacts,missing,
        pages.mapIndexed{i,page->
          val original=row(page,versionOnly)
          if(coverage.missing.none{it.index==i})original else {
            val checks=coverage.forPage(i)
            fun report(english:Boolean)=listOf(original.summary(english),checks.gaps(pages,english))
              .filter{it.isNotBlank()}.joinToString("\n")
            original.copy(done=false,version="",reason="",brief=report(false),reportEn=report(true))
          }
        },evidence.shortOther(),gap.orEmpty())
    }
    fun restore(result:JSONObject):TaskSources{
      val rows=result.optJSONArray("sourceRows")?:JSONArray()
      val pages=List(rows.length()){i->
        val row=rows.getJSONObject(i)
        Row(row.optString("source"),row.optString("term"),row.optBoolean("done"),row.optString("reason"),
          row.optString("brief"),row.optString("url"),row.optString("version"),
          row.optString("project"),row.optString("date"),row.optString("reportEn"))
      }
      return TaskSources(result.optString("sources"),result.opt("sourcesVerified")==true,
        result.optString("sourcesMissing"),pages,result.optString("sourceOther"),result.optString("sourceGap"),
        result.optBoolean("researchPending"))
    }

    fun resolve(required:Boolean,received:TaskSources?):TaskSources=when{
      received!=null && (received.gap.isNotBlank() || required && received.research!=null)->received
      !required->received?.takeIf{it.subject!=null}?:NONE
      received==null || received.text.isBlank()->TaskSources("",false,"")
      else->received
    }
  }
}
