package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Public model protocol. The host supplies capabilities for the *current*
 * packet. A model cannot supply a URL, provider, offset or cached body. */
internal object WebTools {
  const val SEARCH="search_web"
  const val SEARCH_WORDS="query 用资料原语言写简短关键词，保留关键标识符，站点单独填写。可用你推断的专业名称或实现方法找原文，候选答案须有资料支持。另用 purpose 写一句可公开的检索目标，说明要区分的条件，不复述关键词或对话，不含个人、设备或账号信息。objective 供本轮核对，按用户语言写清完整问题、限制和交付格式。"

  const val READ="read_source"

  // Offer the same typed proposal with a smaller catalogue. A task beyond
  // this menu can request the ordinary planner in the existing second slot.
  const val HANDOFF="""{"tool":"request_current_task"}"""
  private const val PLAN=ResolutionPolicy.SEARCH_PURPOSE+"""按 goal 提议查阅方式。只返回 JSON {"steps":[{"tool":"search_web","query":"","objective":"","requireBody":true}]}。${WebTools.SEARCH_WORDS}优先一手来源。同一问题先用一种查法，缺证据再换。并列步骤仅用于独立目标。只需摘要时 requireBody 为 false。需实际制图时顶层加 "deliverable":"image"。"""
  private const val OPTIONS="""查官网或指定网站时用 site 填域名，query 只写公开关键词。需要其他能力时返回 """+HANDOFF
  private const val DOCUMENT="""用户指定了原文。选这份原文回答 goal 时原样返回 {"tool":"read_source","source_id":1}。如需其他操作或不应读取，返回 """+HANDOFF

  private const val RETRY="""根据 goal 生成独立公开检索词，返回 {"tool":"search_web","query":"","requireBody":true}。"""
  private const val CONTINUE="""若延续上次查阅，保留 goal 的主体和来源要求，按 update 只查仍缺的项，返回 {"tool":"search_web","continues":true,"query":"","objective":"","requireBody":true}。换题省略 continues。"""

  // One invalid keyword argument. The model gets the user's task, never
  // the previous proposal or its destination.
  // Only the keyword value can change. The result still goes through
  // normal plan decoding, scope binding and the public query checks.
  class KeywordEdit @JvmOverloads constructor(private val site:String,private val requireBody:Boolean,
                                             private val continued:Boolean,private val replyDepth:Int=0,
                                             private val issue:PublicWeb.TermIssue?=null){
    val unscoped get()=site.isEmpty()

    // Give the same chat model the actual exchange, including the answer
    // being corrected. Keep that context out of the search argument.
    fun question(turn:JSONObject):JSONObject{
      val goal=turn.getString("goal")
      val input=JSONObject().put("goal",goal)
      issue?.let{input.put("correction",rejection(it).reason)}
      val prior=turn.optJSONObject("researchReference")
      if(continued){
        val original=prior?.optString("request").orEmpty()
        PlanRepair.WEB_FORMAT.ensure(original.isNotBlank())
        input.put("goal",original).put("update",goal)
        prior?.opt("unanswered")?.let{input.put("unanswered",it)}
      }
      return JSONObject().put("input",input.toString()).also(::prepare)
    }
    fun prepare(packet:JSONObject){
      val input=JSONObject(packet.getString("input"))
      // This packet edits a search, never a direct read or a new topic
      // using the previous topic's subject.
      PlanRepair.WEB_FORMAT.ensure(!input.has("providedDocumentSite") && !input.has("source_id") &&
        (!continued || input.has("update")))
      if(!continued && input.has("update")){
        input.put("goal",input.remove("update"))
        input.remove("researchReference")
        packet.put("input",input.toString())
      }
      packet.put("system",if(unscoped)
        """上次检索词尚未发送。结合对话和 correction 换一种查法，以用户最新更正为准。只返回 JSON {"tool":"search_web","query":""}。使用简短的公开关键词或别名，保留主体和缺项，省略网址、站点、搜索语法及私人信息。"""
        else """按 goal 和 update 填站内查询。只返回 JSON {"tool":"search_web","query":""}。query 填独立公开关键词，包含主体和缺项，站点已固定。""")
      AgentTiming.PLAN_WEB_TERMS.mark()
    }
    fun proposal(text:String):String{
      val reply=runCatching{PlanWire.envelope(text) as? JSONObject}.getOrNull()
      val words=(reply?.opt("query") as? String)?.trim()
      if(reply?.length()!=2 || reply.opt("tool")!=SEARCH || words==null || !PublicLookup.valid("网页",words))
        throw PlanRepair.Invalid(PlanRepair.WEB_FORMAT)
      return JSONObject().put("tool",SEARCH).put("query",words)
        .apply{if(!unscoped)put("site",site) else if(replyDepth>0)put("replyTo",replyDepth)}
        .put("requireBody",requireBody).apply{if(continued)put("continues",true)}.toString()
    }
  }

  fun planning(turn:JSONObject,repair:Boolean=false):JSONObject?{
    val goal=turn.optString("goal")
    if(goal.length !in 2..800 || turn.optBoolean("wakeContext") || PublicWeb.privateScope(goal) ||
        listOf("previous","speech","requestedSteps","explicitSkill","recentDialogue","appChecks",
          "skillGuides","localReadings","previousReadingFields","routeHint").any(turn::has))return null
    val prior=turn.optJSONObject("researchReference")
    if(prior==null){
      if(!PublicSearch.needsPlanner(goal))return null
    }else if(!prior.optBoolean("unresolved") || !prior.has("targets") || !PublicSearch.mayClarify(goal) ||
        prior.has("calendar"))return null
    val document=if(prior==null)PublicSearch.requestedHost(goal) else null
    val input=JSONObject().put("goal",document?.let{PublicSearch.question(goal,it)}?:goal)
      .put("clock",turn.opt("clock")).put("researchReference",prior).put("providedDocumentSite",document)
    val system=when{
      document!=null && original(goal)!=null->{input.put("source_id",1);DOCUMENT}
      prior!=null->{
        // A short correction can be meaningless on its own. Present
        // the goal and the update separately without mutating the
        // reference used for ownership, binding or a subsequent turn.
        val reference=JSONObject(prior.toString())
        val request=(reference.remove("request") as? String)?.takeIf{it.isNotBlank()}?:return null
        input.put("goal",request).put("update",goal).put("researchReference",reference)
        CONTINUE+OPTIONS
      }
      repair->RETRY+OPTIONS
      else->PLAN+OPTIONS
    }
    return JSONObject().put("system",system).put("input",input.toString())
  }

  // The initial read uses the same local representation as a typed lookup.
  // Only the current user request supplies the address and the objective.
  private fun original(goal:String):String?{
    val site=PublicSearch.requestedHost(goal)?:return null
    val publisher=PublicSearch.namedPublisher(goal,site)?:return null
    val objective=PublicSearch.question(goal,site)?.takeIf{it.length<=320}?:return null
    val step=GoalStep("search","网页",publisher,objective,requiredSite=site,requireBody=true)
    val q=PublicSearch.planned(step,goal)
    if(q.canSwitchIndex || q.allowService || PublicSearch.requestedSource(goal,q)==null)return null
    return JSONObject().put("tool",SEARCH).put("site",site).put("query",publisher)
      .put("objective",objective).put("requireBody",true).toString()
  }

  fun proposal(raw:String,continued:Boolean,images:Boolean,documentGoal:String?=null):String{
    fun rejected(mark:AgentTiming=AgentTiming.PLAN_WEB_FORMAT):Nothing{
      mark.mark()
      throw PlanRepair.Invalid(PlanRepair.WEB_FORMAT)
    }
    if(documentGoal!=null){
      val envelope=runCatching{PlanWire.envelope(raw) as? JSONObject}.getOrNull()
      // The general planner wraps its choice in steps. Accept the same
      // single action, without discarding any extra fields or actions.
      val choice=envelope?.takeIf{it.length()==1}?.optJSONArray("steps")
        ?.takeIf{it.length()==1}?.optJSONObject(0)?.takeIf{it.opt("tool")==READ}?:envelope
      val tool=choice?.opt("tool") as? String
      if(!continued && tool!="request_current_task" && (tool==null || !GoalPlan.otherCapability(tool))){
        original(documentGoal)?.let{
          if(choice?.length()==2 && choice.opt("tool")==READ && choice.opt("source_id")==1)return it
          rejected(AgentTiming.PLAN_WEB_ARGUMENT)
        }
      }
      AgentTiming.PLAN_WEB_HANDOFF.mark()
      return HANDOFF
    }
    val plan=try{GoalPlan.decode(raw)}catch(e:Exception){
      val tool=runCatching{(PlanWire.envelope(raw) as? JSONObject)?.opt("tool")}.getOrNull()
      // Only the capability request survives. Never pass a destination
      // or any other rejected argument into a broader plan.
      if(tool=="request_current_task" || tool==READ || tool is String && GoalPlan.otherCapability(tool)){
        AgentTiming.PLAN_WEB_HANDOFF.mark()
        return HANDOFF
      }
      rejected(if((e as? PlanRepair.Invalid)?.issue==PlanRepair.SOURCE)AgentTiming.PLAN_WEB_ARGUMENT
        else AgentTiming.PLAN_WEB_FORMAT)
    }
    if(continued && plan.continues && ProposalReview.plain(plan.copy(continues=false)))return raw
    if(plan.continues && !continued || plan.imageAfterSearch && !images ||
        plan!=GoalPlan(plan.steps,continues=plan.continues,imageAfterSearch=plan.imageAfterSearch) ||
        plan.steps.any{it.tool!="search" || it.target!="网页"}){
      AgentTiming.PLAN_WEB_HANDOFF.mark()
      return HANDOFF
    }
    return raw
  }

  // Canonical form keeps persisted plans, approvals and phone/PC clients
  // compatible. There are no document handles before initial discovery.
  fun initial(step:JSONObject){
    if(step.opt("tool")!=SEARCH)return
    PlanRepair.SOURCE.ensure(listOf("url","source_id","source_ids","source","fallback","site_source",
      "mode","find","passage","keep").none(step::has) && step.opt("target") in listOf(null,"网页"))
    fun alias(name:String,key:String){
      if(!step.has(name))return
      val value=step.opt(name)
      PlanRepair.SOURCE.ensure(value is String && value.isNotBlank() && (!step.has(key) || step.opt(key)==value))
      step.put(key,value)
      step.remove(name)
    }
    alias("query","value")
    alias("site","requiredSite")
    PlanRepair.SOURCE.ensure(step.opt("value") is String &&
      (!step.has("requireBody") || step.opt("requireBody") is Boolean))
    step.put("tool","search").put("target","网页")
  }

  // Project a fresh, model-bound copy. Internal receipt names and spent
  // handles are useful to the host, but are not callable tool examples.
  fun present(packet:JSONObject):JSONObject{
    val attempts=packet.optJSONArray("attempts")?:return packet
    if(packet.optBoolean("selectionOnly"))return packet
    val rows=packet.optJSONArray("sources")?:return packet
    // Keep the link between a successful read and the text that can
    // still be cited. A spent handle alone is not an available action.
    val bodies=mutableSetOf<Int>()
    val live=mutableSetOf<Int>()
    val inactive=mutableMapOf<Int,JSONObject>()
    val available=JSONArray()
    val originals=packet.optBoolean("requireBody") && !packet.optBoolean("identify")
    for(i in 0 until rows.length()){
      val row=rows.getJSONObject(i)
      val id=row.opt("id") as? Int?:continue
      val body=row.optString("body").isNotBlank()
      if(body)bodies+=id
      if(!originals || body || row.optBoolean("canSearchSite") || row.optBoolean("canFindSnippet") ||
          readModes.keys.any{row.optBoolean(it)}){
        live+=id
        available.put(row)
      }else if(row.optString("snippet").isNotBlank())inactive[id]=row
    }
    if(originals)packet.put("sources",available)
    val history=JSONArray()
    for(i in 0 until attempts.length()){
      val past=attempts.optJSONObject(i)?:continue
      val action=JSONObject()
      if(past.opt("tool") in setOf("rejected","selected","readMore","findSnippet","partial")){
        // Local, typed receipts contain no model-provided arguments.
        history.put(past)
        continue
      }
      if(past.opt("tool")=="search"){
        action.put("searched",past.opt("query"))
        // Only current handles can be used for reading. A failed read
        // does not erase the index preview or make it a citation.
        val ids=past.optJSONArray("sources")
        if(ids!=null){
          val matches=JSONArray()
          val previews=JSONArray()
          for(j in 0 until ids.length()){
            val id=ids.opt(j) as? Int?:continue
            if(id in live)matches.put(id)
            else inactive.remove(id)?.let{previews.put(preview(it))}
          }
          if(matches.length()>0)action.put("matches",matches)
          if(previews.length()>0)action.put("indexOnly",previews)
        }
        for(key in listOf("engines","sameUrlsOnly","noNewEvidence"))action.put(key,past.opt(key))
      }else{
        val results=past.optJSONArray("results")
        val outcomes=JSONArray()
        if(results!=null)for(j in 0 until results.length()){
          val record=results.optJSONObject(j)?:continue
          val status=record.opt("outcome")?:continue
          val id=record.opt("id") as? Int
          if(status=="PASSAGE" && id!=null && id in bodies)outcomes.put(JSONObject().put("id",id).put("outcome",status))
          else if(id!=null && status!="PASSAGE")
            outcomes.put(JSONObject().put("attemptedSource",id).put("outcome",status))
          else outcomes.put(status)
        }
        action.put("read",outcomes)
      }
      history.put(action.put("issue",past.opt("issue")))
    }
    packet.put("attempts",history)
    return packet
  }

  // A preview is an untrusted lead only. Never carry forward a URL,
  // document body, source handle or permission from an old observation.
  fun preview(row:JSONObject)=JSONObject()
    .put("title",ResearchReview.publicExtract(row.optString("title"),80))
    .put("snippet",ResearchReview.publicExtract(row.optString("snippet"),160).ifBlank{null})

  private val readModes=mapOf("canRead" to "auto","canReadMore" to "auto",
    "canExtract" to "extract","canReadRelease" to "release")

  // Errors describe the capability that failed. Do not echo a rejected
  // parameter, an arbitrary tool name or a page-supplied value into a retry.
  enum class Rejection(val marker:AgentTiming,val reason:String){
    SHAPE(AgentTiming.SEARCH_TOOL_SHAPE,"需要当前工具的一项 JSON 动作"),
    FIELDS(AgentTiming.SEARCH_TOOL_FIELDS,"参数缺失、多余或互斥"),
    SOURCE(AgentTiming.SEARCH_TOOL_SOURCE,"来源编号应为当前列表内的整数"),
    CAPABILITY(AgentTiming.SEARCH_TOOL_CAPABILITY,"所选操作已不可用"),
    BUDGET(AgentTiming.SEARCH_TOOL_CAPABILITY,"本轮剩余预算不足，未执行，可用已有证据作答"),
    QUERY(AgentTiming.SEARCH_TOOL_QUERY,"站点范围由本机保留。只写检索词，缩小范围可选已开放的 site_source"),
    LENGTH(AgentTiming.SEARCH_TERM_LENGTH,"query 需要 1 至 ${PublicWeb.MAX_QUERY_CHARS} 字，请只保留主体和缺项"),
    PRIVATE(AgentTiming.SEARCH_TERM_PRIVATE,"检索词触发隐私检查，未发送。换用公开原名、译名或独立术语，省略个人信息及其类别，或使用已有来源"),
    FORMAT(AgentTiming.SEARCH_TERM_FORMAT,"query 含不支持的符号。请改用公开检索词"),
    ADDRESS(AgentTiming.SEARCH_TERM_ADDRESS,"query 含疑似地址。查网页可用已有来源编号")
  }

  fun rejection(issue:PublicWeb.TermIssue)=when(issue){
    PublicWeb.TermIssue.LENGTH->Rejection.LENGTH
    PublicWeb.TermIssue.FORMAT->Rejection.FORMAT
    PublicWeb.TermIssue.PRIVATE->Rejection.PRIVATE
    PublicWeb.TermIssue.ADDRESS->Rejection.ADDRESS
    PublicWeb.TermIssue.SCOPE->Rejection.QUERY
  }

  // Shared documents can still be read from the session cache when
  // another objective has used the last network slot.
  fun hasAction(packet:JSONObject):Boolean{
    if(packet.optBoolean("selectionOnly"))return false
    val credit=packet.optInt("remaining")>0
    if(credit && packet.optBoolean("canQuery"))return true
    val rows=packet.optJSONArray("sources")?:return false
    return (0 until rows.length()).any{i->
      val row=rows.getJSONObject(i)
      row.optBoolean("canRead") || row.optBoolean("canExtract") ||
        credit && (row.optBoolean("canReadMore") || row.optBoolean("canFindSnippet") || row.optBoolean("canReadRelease"))
    }
  }

  // Advertise only operations that this same packet can actually execute.
  fun targets(packet:JSONObject):Map<Int,String>{
    if(!packet.optBoolean("canQuery") || packet.optInt("remaining")<2 || packet.optBoolean("selectionOnly"))return emptyMap()
    val rows=packet.optJSONArray("openObjectives")?:return emptyMap()
    val offers=linkedMapOf<Int,String>()
    for(i in 0 until rows.length()){
      val row=rows.optJSONObject(i)?:continue
      val id=row.opt("target_id") as? Int?:continue
      val words=row.opt("suggestedQuery") as? String?:continue
      if(id !in 1..5 || !PublicWeb.indexTerm(words) || offers.put(id,words)!=null)return emptyMap()
    }
    return offers
  }
  // Strict schemas may fill unused alternatives with null. Keep unknown
  // fields, even null ones, for the ordinary per-action shape checks.
  private fun supplied(action:JSONObject):JSONObject{
    val optional=when(action.opt("tool")){
      SEARCH->setOf("query","site_source","fallback","target_id")
      READ->setOf("source_id","source_ids","mode","find","passage","keep")
      else->return action
    }
    val query=action.opt("query") as? String
    val out=JSONObject()
    for(key in action.keys()){
      if(key in optional && action.isNull(key))continue
      if(key=="fallback" && key in optional && action.opt(key)==false && !query.isNullOrBlank())continue
      out.put(key,action.get(key))
    }
    return out
  }

  fun decode(proposal:JSONObject,packet:JSONObject,intent:SearchIntent?=null,rejected:(Rejection)->Unit={}):JSONObject?{
    val action=supplied(proposal)
    fun refuse(reason:Rejection):JSONObject?{rejected(reason);return null}
    if(action.opt("tool")=="invalid")
      return refuse(Rejection.values().firstOrNull{it.name==action.opt("issue")}?:Rejection.SHAPE)
    if(!action.has("tool"))return action
    if(packet.optBoolean("selectionOnly"))return refuse(Rejection.CAPABILITY)
    val rows=packet.getJSONArray("sources")
    fun lookup(id:Any?):JSONObject?{
      if(id !is Int || id<1)return null
      return (0 until rows.length()).map{rows.getJSONObject(it)}.singleOrNull{it.opt("id")==id}
    }
    fun only(vararg keys:String)=action.keys().asSequence().all{it=="tool" || it in keys}
    val out=JSONObject()
    when(action.opt("tool")){
      SEARCH->{
        if(!packet.optBoolean("canQuery") || packet.optInt("remaining")<=0)return refuse(Rejection.CAPABILITY)
        if(action.has("target_id")){
          val id=action.opt("target_id") as? Int?:return refuse(Rejection.FIELDS)
          if(!only("target_id"))return refuse(Rejection.FIELDS)
          return out.put("query",targets(packet)[id]?:return refuse(Rejection.CAPABILITY))
        }
        if(action.has("fallback"))return if(only("fallback") && action.opt("fallback")==true &&
          packet.optBoolean("canSwitchIndex"))out.put("otherIndex",true) else refuse(Rejection.CAPABILITY)
        if(!only("query","site_source"))return refuse(Rejection.FIELDS)
        val raw=(action.opt("query") as? String)?.trim()?:return refuse(Rejection.FIELDS)
        // The site is a capability, not a topic constraint. The same
        // query with or without an echoed site must have the same effect.
        val host=packet.optString("site")
        if(host.isNotBlank() && !action.has("site_source")){
          PublicSearch.scopedTerms(raw,host,intent)?.let{return out.put("query",it)}
        }
        val issue=PublicWeb.termIssue(raw,intent)
        if(issue==null && host.isNotBlank() && !action.has("site_source"))return refuse(Rejection.QUERY)
        if(issue!=null){
          // A site operator is another spelling of an offered capability,
          // never a grant. Use a current, visible host and recheck its ID
          // in the session before dispatch. A pinned scope stays pinned.
          if(host.isBlank() && !action.has("site_source")){
            val filter=PublicWeb.scopedWords(raw,intent)
            if(filter!=null){
              val row=(0 until rows.length()).map{rows.getJSONObject(it)}.firstOrNull{
                it.optBoolean("canSearchSite") && it.optString("host")==filter.first
              }
              if(row!=null)return out.put("searchSite",JSONObject().put("id",row.getInt("id")).put("query",filter.second))
            }
          }
          return refuse(rejection(issue))
        }
        if(!action.has("site_source"))return out.put("query",raw)
        val row=lookup(action.opt("site_source"))?:return refuse(Rejection.SOURCE)
        if(!row.optBoolean("canSearchSite"))return refuse(Rejection.CAPABILITY)
        return out.put("searchSite",JSONObject().put("id",row.getInt("id")).put("query",raw))
      }
      READ->{
        if(action.has("source_ids")){
          if(!only("source_ids"))return refuse(Rejection.FIELDS)
          val ids=action.optJSONArray("source_ids")?:return refuse(Rejection.FIELDS)
          // Submit the complete, ordered pair or nothing. Independent
          // articles can be reserved atomically by the existing reader.
          if(ids.length()!=2 || ids.opt(0)==ids.opt(1) ||
              (0..1).any{lookup(ids.opt(it))?.optBoolean("canRead")!=true})return refuse(Rejection.CAPABILITY)
          return out.put("read",ids)
        }
        if(!only("source_id","find","passage","keep","mode"))return refuse(Rejection.FIELDS)
        val id=action.opt("source_id") as? Int?:return refuse(Rejection.SOURCE)
        val row=lookup(id)?:return refuse(Rejection.SOURCE)
        val mode=if(action.has("mode"))action.opt("mode") else "auto"
        // A first read may include a local find. A find on a cached
        // snippet must stay offline unless a document read is explicit.
        if(action.has("find") && only("source_id","mode","find") &&
            !row.optBoolean("canReadMore") && (!row.optBoolean("canFindSnippet") || mode!="auto")){
          val phrase=(action.opt("find") as? String)?.trim()?:return refuse(Rejection.FIELDS)
          if(phrase.length !in 2..100 || phrase.none(Char::isLetterOrDigit))return refuse(Rejection.FIELDS)
          if(packet.optInt("remaining")<=0 || mode=="release")return refuse(Rejection.CAPABILITY)
          return decode(JSONObject(action.toString()).apply{remove("find")},packet,intent,rejected)
        }
        val more=action.has("find") || action.has("passage") || action.has("keep")
        if(more || mode=="auto" && row.optBoolean("canReadMore")){
          val findCached=row.optBoolean("canFindSnippet") && action.has("find") && !action.has("keep")
          if(mode!="auto" || packet.optInt("remaining")<=0 || !row.optBoolean("canReadMore") && !findCached ||
              action.has("find") && action.has("passage"))return refuse(Rejection.CAPABILITY)
          val next=JSONObject().put("id",id)
          for(key in listOf("find","keep"))if(action.has(key)){
            val value=(action.opt(key) as? String)?.trim()?:return refuse(Rejection.FIELDS)
            if(value.length !in 1..180)return refuse(Rejection.FIELDS)
            next.put(key,value)
          }
          if(action.has("passage")){
            val number=action.opt("passage") as? Int?:return refuse(Rejection.FIELDS)
            if(number<1)return refuse(Rejection.FIELDS)
            next.put("passage",number)
          }
          return out.put("readMore",next)
        }
        return when{
          mode=="release" && packet.optInt("remaining")>0 && row.optBoolean("canReadRelease")->out.put("readRelease",id)
          mode in setOf("auto","original") && row.optBoolean("canRead")->out.put("read",JSONArray().put(id))
          mode in setOf("auto","extract") && row.optBoolean("canExtract")->out.put("extract",id)
          else->refuse(Rejection.CAPABILITY)
        }
      }
    }
    return refuse(Rejection.SHAPE)
  }
}
