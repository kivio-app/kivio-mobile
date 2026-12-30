package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Calls belong to the observation in which the model made them. Issue
 * independent slots together. Within one slot the host can admit adjacent
 * independent searches or reads against the same capability snapshot. */
internal class WebCallBatch(
  calls:JSONArray,packet:JSONObject,private val intent:(Int)->SearchIntent?
){
  // First reads decode to page IDs. The reader also honors a locator
  // and whether an unavailable original can fall back to a copy.
  private data class Operation(val decoded:String,val find:String?,val originalOnly:Boolean,val local:Boolean)
  private class Entry(val index:Int,val slot:Int,val action:JSONObject,val operation:Operation){
    val copies=mutableListOf<Int>()
  }
  private val parallel=packet.has("observations")
  // The SDK exposes flat, typed calls without provider IDs. Compare the
  // submitted operations independently of JSON key order and sibling order.
  // Keep no rejected words in retry state or telemetry.
  val decisionKey:List<Byte> = run {
    val operations=(0 until calls.length()).map{i->
      val call=calls.optJSONObject(i)?:return@map "null"
      val fields=JSONArray()
      for(key in call.keys().asSequence().sorted()){
        val value=call.get(key)
        fields.put(key).put(if(value is String)value.trim() else value)
      }
      fields.toString()
    }.toSortedSet()
    MessageDigest.getInstance("SHA-256").digest(JSONArray(operations).toString().toByteArray()).toList()
  }
  private val queue=mutableListOf<Entry>()
  val hasQueued get()=queue.isNotEmpty()
  // Only the current single objective owns these handles. Retain no old
  // capabilities or rows: the new observation must authorize every action.
  val queuedSources:Set<Int> get()=if(parallel)emptySet() else buildSet{
    for(entry in queue){
      val action=entry.action
      (action.opt("source_id") as? Int)?.let{add(it)}
      (action.opt("site_source") as? Int)?.let{add(it)}
      action.optJSONArray("source_ids")?.let{ids->
        for(i in 0 until ids.length())(ids.opt(i) as? Int)?.let{add(it)}
      }
    }
  }
  private val issued=mutableMapOf<Entry,Int>()
  // Keep diagnostics separate from the public model transcript, including
  // sibling calls that reuse a result or never reach the dispatcher.
  private val timing=AgentTiming.calls()?.let{trace->
    List(calls.length()){i->trace.Call(when(calls.optJSONObject(i)?.opt("tool")){
      WebTools.READ->CallTiming.Kind.READ_SOURCE
      WebTools.SEARCH->CallTiming.Kind.SEARCH_WEB
      else->CallTiming.Kind.INVALID
    })}
  }
  fun close(){timing?.forEach{it.finish(CallTiming.Result.UNCONFIRMED)}}
  val receipts=JSONArray()
  private fun slots(input:JSONObject):Map<Int,JSONObject>{
    val rows=input.optJSONArray("observations")?:return mapOf(1 to input)
    return (0 until rows.length()).map{rows.getJSONObject(it)}.associateBy{it.getInt("slot")}
  }
  private fun reject(index:Int,why:WebTools.Rejection,slot:Int?=null,query:String=""){
    val scope=if(why==WebTools.Rejection.PRIVATE)slot?.let(intent) else null
    val privacy=if(why==WebTools.Rejection.PRIVATE && slot!=null)PublicWeb.privateIssue(query,scope) else null
    timing?.get(index)?.finish(CallTiming.Result.REJECTED,privacy?.let{"PRIVATE_"+it.name}?:why.name)
    why.marker.mark()
    val reason=when(privacy){
      PublicWeb.PrivacyIssue.CATEGORY->scope?.categoryFeedback(query)?:PublicWeb.categoryFeedback(query,emptySet())
      PublicWeb.PrivacyIssue.CONTEXT->"未发送。检索词引用了私人上下文。可仅查公开主题或阅读已有来源。"
      else->why.reason
    }
    receipts.put(index,JSONObject().put("status","rejected").put("issue",why.name)
      .put("reason",reason).put("detail",privacy?.name))
  }

  init{
    val offered=slots(packet)
    val unique=mutableMapOf<Pair<Int,Operation>,Entry>()
    for(i in 0 until calls.length()){
      receipts.put(JSONObject.NULL)
      val action=calls.optJSONObject(i)
      if(action==null || action.opt("tool") !in setOf(WebTools.SEARCH,WebTools.READ)){
        reject(i,WebTools.Rejection.SHAPE)
        continue
      }
      val args=JSONObject(action.toString())
      val explicit=args.remove("slot")
      var issue=WebTools.Rejection.CAPABILITY
      // Compare permitted operations, not model JSON spelling. A rejected
      // parameter never gets the receipt of a similar, valid sibling.
      val allowed=offered.mapNotNull{(s,view)->
        if(explicit!=null && explicit!=s)null else
          WebTools.decode(args,view,intent(s)){issue=it}?.let{decoded->
            val find=if(decoded.has("read") || decoded.has("extract"))(args.opt("find") as? String)?.trim() else null
            s to Operation(decoded.toString(),find,args.opt("mode")=="original",decoded.has("readMore"))
          }
      }
      val key=allowed.singleOrNull()
      if(key==null){
        val failure=if(allowed.isEmpty())issue else WebTools.Rejection.CAPABILITY
        val slot=explicit as? Int ?: offered.keys.singleOrNull()
        reject(i,failure,slot,(args.opt("query") as? String).orEmpty().trim())
        continue
      }
      val first=unique[key]
      if(first!=null){
        first.copies.add(i)
        timing?.get(i)?.finish(CallTiming.Result.REUSED)
        AgentTiming.SEARCH_CALL_COALESCED.mark()
      }else{
        val entry=Entry(i,key.first,args,key.second)
        unique[key]=entry
        queue.add(entry)
      }
    }
    // Drain independent lookups in the current snapshot before an I/O
    // action can replace the view or use the last download. Stable within
    // each group. Receipts still use the provider's original call indices.
    queue.sortBy { !it.operation.local }
  }

  // A joined read may have succeeded for only one source. A later copy
  // attempt can change the result of that source alone.
  private fun outcome(steps:JSONArray,start:Int,id:Int):String?{
    for(i in steps.length()-1 downTo start){
      val reads=steps.optJSONObject(i)?.optJSONArray("read")?:continue
      for(j in 0 until reads.length()){
        val read=reads.optJSONObject(j)?:continue
        if(read.opt("id")==id || read.opt("attemptedSource")==id)return read.opt("outcome") as? String
      }
    }
    return null
  }

  // Siblings share the last live observation. Save a short result against
  // each call before another query can replace that observation. The SDK
  // limits each receipt (including its envelope) to 1024 UTF-8 bytes.
  private fun searchPreview(note:JSONObject,attempt:JSONObject,view:JSONObject){
    val matches=attempt.optJSONArray("matches")?:return
    val rows=view.optJSONArray("sources")?:return
    val byId=(0 until rows.length()).map{rows.getJSONObject(it)}.associateBy{it.opt("id")}
    val previews=JSONArray()
    note.put("indexOnly",previews)
    for(i in 0 until matches.length()){
      val row=byId[matches.opt(i)]?:continue
      val preview=WebTools.preview(row)
      if(preview.optString("title").isBlank() && !preview.has("snippet"))continue
      previews.put(preview)
      if(note.toString().toByteArray().size>1024){
        previews.remove(previews.length()-1)
        break
      }
    }
    if(previews.length()==0)note.remove("indexOnly")
  }

  // A query has exactly one discovery receipt. Claim the credit before
  // advancing the queue. A site selection, index switch or document read
  // must wait for its own capability check on the next observation.
  fun joinSearches(accept:(JSONObject)->Boolean){
    val first=issued.keys.singleOrNull()?:return
    fun plain(e:Entry)=e.action.opt("tool")==WebTools.SEARCH && e.action.length()==2 && e.action.has("query")
    if(parallel || !plain(first))return
    val start=issued.getValue(first)
    while(issued.size<PublicLookup.PARALLEL_LIMIT){
      val sibling=queue.firstOrNull()?:break
      if(!plain(sibling) || !accept(sibling.action))break
      queue.removeAt(0)
      issued[sibling]=start+issued.size
      timing?.get(sibling.index)?.issued()
    }
  }

  fun next(packet:JSONObject):String?{
    val current=slots(packet)
    for((item,start) in issued){
      val view=current[item.slot]
      val steps=view?.optJSONArray("attempts")
      val shared=issued.keys.count{it.slot==item.slot}>1
      val search=item.action.opt("tool")==WebTools.SEARCH
      val length=steps?.length()?:0
      val end=if(shared && search)minOf(length,start+1) else length
      val note=JSONObject().put("slot",item.slot)
      if(end>start){
        // Index into the current public attempts, never duplicate sources.
        // A discovery and an optional document read have independent
        // outcomes. A failed download must not reject a returned index.
        val discovery=if(search)
          (start until end).firstNotNullOfOrNull{i->steps?.optJSONObject(i)?.takeIf{it.has("searched")}}
          else null
        val last=discovery?:steps?.optJSONObject(end-1)
        val joined=shared && !search
        val result=if(joined)outcome(checkNotNull(steps),start,item.action.getInt("source_id")) else null
        val issue=if(joined && last?.opt("tool")!="rejected")result else last?.opt("issue")
        val status=when{
          result=="PASSAGE"->"returned"
          issue!=null || last?.opt("tool")=="rejected"->"rejected"
          joined->"unconfirmed"
          else->"returned"
        }
        note.put("status",status).put("from",start).put("until",end)
        if(status=="rejected")note.put("issue",issue)
        else if(discovery!=null && view!=null)searchPreview(note,discovery,view)
      }else note.put("status","unconfirmed")
      timing?.get(item.index)?.finish(when(note.opt("status")){
        "returned"->CallTiming.Result.RETURNED
        "rejected"->CallTiming.Result.REJECTED
        else->CallTiming.Result.UNCONFIRMED
      },note.opt("issue") as? String)
      receipts.put(item.index,note)
      for(copy in item.copies)receipts.put(copy,note)
    }
    issued.clear()
    val actions=linkedMapOf<Int,JSONObject>()
    val it=queue.iterator()
    while(it.hasNext()){
      val entry=it.next()
      val slot=entry.slot
      val view=current[slot]
      var issue=WebTools.Rejection.CAPABILITY
      // Only an explicit locator can continue locally after another
      // call opened the page. A plain read cannot turn into pagination.
      val decoded=view?.let{WebTools.decode(entry.action,it,intent(slot)){reason->issue=reason}}
      val find=entry.operation.find
      val local=find!=null && decoded?.optJSONObject("readMore")?.opt("find")==find &&
        view.getJSONArray("sources").let{rows->
          (0 until rows.length()).any{i->
            val row=rows.getJSONObject(i)
            row.opt("id")==entry.action.opt("source_id") && row.optBoolean("canReadMore")
          }
        }
      if(view==null || !local && decoded?.toString()!=entry.operation.decoded){
        // A sibling can use the last credit. A valid shared-cache read
        // still decodes above, even with no credits for new requests.
        if(decoded==null && view?.optInt("remaining",-1)==0 &&
            (issue==WebTools.Rejection.SOURCE || issue==WebTools.Rejection.CAPABILITY))
          issue=WebTools.Rejection.BUDGET
        reject(entry.index,issue)
        for(copy in entry.copies)receipts.put(copy,receipts.get(entry.index))
        it.remove()
        continue
      }
      val prior=actions[slot]
      val currentAction=entry.action
      if(prior==null)actions[slot]=currentAction
      else{
        fun simple(a:JSONObject)=a.length()==2 && a.opt("tool")==WebTools.READ && a.has("source_id")
        if(!simple(prior) || !simple(currentAction))continue
        val pair=JSONObject().put("tool",WebTools.READ).put("source_ids",
          JSONArray().put(prior.get("source_id")).put(currentAction.get("source_id")))
        if(WebTools.decode(pair,view,intent(slot))==null)continue
        actions[slot]=pair
      }
      issued[entry]=view.optJSONArray("attempts")?.length()?:0
      timing?.get(entry.index)?.issued()
      it.remove()
    }
    if(actions.isEmpty())return null
    if(!parallel)return actions.values.single().toString()
    return JSONArray(actions.map{(slot,action)->JSONObject(action.toString()).put("slot",slot)}).toString()
  }
}
