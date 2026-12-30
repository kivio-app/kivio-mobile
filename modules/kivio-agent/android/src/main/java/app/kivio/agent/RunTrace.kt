package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Inert receipts from Kivio and the OS. The model cannot supply or update these records. */
internal class RunTrace(scoped:Boolean=false,private val changed:(()->Unit)?=null) {
  private val events=mutableListOf<JSONObject>()
  val timing=if(scoped)AgentTiming.sample() else null
  // Stream visibility is a replay boundary even when timings are off.
  @Volatile var textShown=false
    private set
  fun onTextShown(){textShown=true;timing?.text()}
  // Never derive an id from a chat, app name, typed text or a screenshot.
  private val scope=if(scoped)java.util.UUID.randomUUID().toString() else null
  private var sequence=0
  private var retries=0
  // A verified reader can remind the owner of the requested delivery.
  // Do not persist the hint or treat it as an image-service authorization.
  sealed interface ReadEvidence
  class VerifiedRead(val image:Boolean,val brief:String):ReadEvidence
  @Volatile var reading:VerifiedRead?=null
    private set
  fun verifiedRead(image:Boolean,brief:String=""){
    timing?.evidence()
    reading=VerifiedRead(image,if(image)brief else "")
  }
  @Synchronized fun screen(read:WakeRead,success:Boolean){
    read.sources.forEach{add(it.key)}
    if(!success)add("screen_read","failed")
  }
  @Synchronized fun add(kind:String,state:String="done",target:String="",count:Int?=null,ms:Long?=null,
                        reason:String="",attempt:Int?=null){
    if(events.size==32){
      // Preserve pending checks and executed lookup terms before old gestures.
      val discard=events.indexOfFirst{it.optString("state")!="checking" && !it.has("queries") &&
        it.optString("kind")!="submit_text"}
      val old=events.removeAt(discard.coerceAtLeast(0))
      timing?.observed(old.optString("id"),null)
    }
    val item=JSONObject().put("kind",kind).put("state",state)
    if(scope!=null)item.put("id",scope+"-"+(++sequence))
    if(target.isNotBlank() && (kind!="personal_search" || target in personal))item.put("target",target.take(48))
    if(count!=null)item.put("count",count.coerceIn(0,9999))
    if(ms!=null)item.put("ms",ms.coerceAtLeast(0))
    if(reason in reasons)item.put("reason",reason)
    if(attempt!=null && attempt in 1..9999)item.put("attempt",attempt)
    events.add(item)
    if(state=="sent" || state=="failed")
      timing?.dispatched(item.optString("id"),kind,state=="sent",reason=="stale_content")
    if(state=="done")when(kind){
      "open","navigate","tap","scroll","type"->timing?.action()
      "inspect","calculate","message_verified"->timing?.evidence()
    }
    changed?.invoke()
  }
  @Synchronized fun retry(reason:String){
    AgentTiming.RETRY.mark()
    add("retry",reason=reason,attempt=2+retries++)
  }
  // Opening a profile and then tapping its message action is one check.
  // Aborting before the next observation must not produce a green tick.
  @Synchronized fun checking(kind:String,target:String){
    if(pending(kind,target)==null)add(kind,"checking",target)
  }
  @Synchronized fun verified(kind:String,target:String,ms:Long?=null){
    val item=pending(kind,target)?:return
    item.put("state","done")
    if(ms!=null)item.put("ms",ms.coerceAtLeast(0))
    changed?.invoke()
  }
  @Synchronized fun failed(kind:String,target:String,reason:String=""){
    val item=pending(kind,target)?:return
    item.put("state","failed")
    if(reason in reasons)item.put("reason",reason)
    changed?.invoke()
  }
  // Keep "message_verified" reserved for positive evidence. A pending
  // check must not turn into that event when the task is cancelled.
  @Synchronized fun confirmedMessage(app:String){
    val item=pending("verify",app)?:return add("message_verified",target=app)
    item.put("kind","message_verified").put("state","done")
    changed?.invoke()
  }
  // A model read, local OCR or a retry can finish between an operation
  // and its check. Neither should consume the other operation's receipt.
  private fun pending(kind:String,target:String)=events.lastOrNull{
    it.optString("kind")==kind && it.optString("target")==target.take(48)
  }?.takeIf{it.optString("state")=="checking"}

  // Dispatch only records a request. Only its owner may confirm the change,
  // after observing the same app and (for text) the same editor again.
  @Synchronized fun observed(kind:String,target:String,changedPage:Boolean,publicTerm:String?=null){
    val item=events.lastOrNull{it.optString("kind")==kind || kind=="tap" && it.optString("kind")=="search"}?:return
    if(item.optString("kind")!=kind)return
    if(item.optString("target")!=target.take(48) || item.optString("state")!="sent")return
    item.put("state",if(changedPage)"done" else "failed")
    timing?.observed(item.optString("id"),changedPage)
    if(changedPage)timing?.action()
    if(changedPage)item.remove("reason") else item.put("reason","no_change")
    if(changedPage && kind=="type" && publicTerm!=null && validQuery("网页",publicTerm))
      item.put("queries",JSONArray(listOf(publicTerm)))
    changed?.invoke()
  }
  // Retitle the actual control tap instead of counting it twice. The only
  // accepted terms come from PostAttempts after an owned editor submission.
  @Synchronized fun postSubmitted(app:String,term:String){
    val item=events.lastOrNull()?:return
    if(item.optString("kind")!="tap" || item.optString("state")!="sent" || item.has("reason") ||
        item.optString("target")!=app.take(48) || !validQuery("网页",term))return
    item.put("kind","search").put("target","X").put("queries",JSONArray(listOf(term)))
    changed?.invoke()
  }
  /** An explicit app search link is not an IME submission. Record only after
   * two matching observations of the query on the results page. */
  @Synchronized fun postLinkResults(term:String,empty:Boolean){
    if(!validQuery("X",term))return
    add("search",if(empty)"empty" else "done","X")
    events.last().put("queries",JSONArray(listOf(term)))
    changed?.invoke()
  }
  @Synchronized fun postResults(term:String,empty:Boolean){
    val item=events.lastOrNull{it.optString("kind")=="search"}?:return
    if(item.optString("target")!="X" || item.optString("state")!="sent" ||
        item.optJSONArray("queries")?.optString(0)?.equals(term,true)!=true)return
    item.put("state",if(empty)"empty" else "done")
    timing?.observed(item.optString("id"),true)
    changed?.invoke()
  }
  fun page(page:PublicPage)=page(page,emptyList())
  @Synchronized fun planning(ms:Long,role:String,fallback:String){
    add("plan",ms=ms)
    if(role in setOf("chat","decision","rule"))events.last().put("role",role)
    if(fallback in setOf("chat","no_tools"))events.last().put("fallback",fallback)
    changed?.invoke()
  }
  fun page(page:PublicPage,queries:List<String>)=page(page,queries,null)
  @Synchronized fun page(page:PublicPage,queries:List<String>,route:SearchRoute?){
    if(page.verified || page.answerSupported)timing?.evidence()
    val state=when{
      page.verified->"done"
      page.source=="网页" && page.hits.any{it.body.isNotBlank() || it.snippet.isNotBlank()}->"partial"
      page.hits.isEmpty() && page.unavailable.isBlank()->"empty"
      else->"failed"
    }
    add("search",state,page.source,if(page.source=="网页")page.hits.count{it.body.isNotBlank() || state=="partial" && it.snippet.isNotBlank()} else page.hits.size)
    // Only record actual, validated public requests provided by the
    // lookup owner. The first hit's title is never a search term.
    val attempted=if(page.requestBlocked)emptyList() else
      queries.distinct().take(1+AgentContext.MAX_REPLANS).filter{validQuery(page.source,it)}
    if(attempted.isNotEmpty())events.last().put("queries",JSONArray(attempted))
    val engines=if(!page.requestBlocked && (page.source=="网页" || page.source=="X (Web)"))
      route?.history(queries).orEmpty() else emptyList()
    if(engines.isNotEmpty())events.last().put("engines",JSONArray(engines.map{
      JSONObject().put("name",it.engine.name).put("issue",it.issue?.name)
    }))
    val issue=PublicLookup.Failure.from(page)
      if(page.answerSupported)events.last().put("answerSupported",true)
    if(issue!=null)events.last().put("issue",issue.name)
    val links=(if(page.sourceGap(false)==null)page.hits else emptyList()).sortedByDescending{it.body.isNotBlank()}.asSequence()
      .mapNotNull{SourceCitations.link(page.source,it)}.distinctBy{it.optString("url")}.take(4).toList()
    if(links.isNotEmpty())events.last().put("links",JSONArray(links))
    if(links.isNotEmpty() || attempted.isNotEmpty() || engines.isNotEmpty() || issue!=null)changed?.invoke()
  }
  @Synchronized fun live()=copy("running")
  @Synchronized fun snapshot()=copy("failed")
  private fun copy(checking:String)=JSONArray(events.map{event->
    JSONObject(event.toString()).also{if(it.optString("state")=="checking")it.put("state",checking)}
  })
  companion object {
    private val personal=setOf("contacts","notifications","recent","memory")
    private val reasons=setOf("stale_content","no_match","no_results","no_change","unverified",
      "network","timeout","permission","protected","ambiguous","unsupported")
    private val privateTerm=Regex("""验证码|password|secret|bearer|authorization|(?:sk-|gh[pousr]_)[\w-]{12,}|[<>]""",RegexOption.IGNORE_CASE)
    fun validQuery(source:String,text:String)=PublicLookup.valid(if(source=="X (Web)" || source=="X")"网页" else source,text) &&
      text.none{Character.getType(it)==Character.FORMAT.toInt()} && !privateTerm.containsMatchIn(text)
    fun concat(first:JSONArray?,next:JSONArray):JSONArray {
      // A finished display can hand off its receipts while a parallel
      // lookup is still running. Replace those rows in their old positions.
      // Legacy events have no id and must always keep their multiplicity.
      val all=mutableListOf<JSONObject>()
      val index=mutableMapOf<String,Int>()
      for(source in listOfNotNull(first,next))for(i in 0 until source.length()){
        val row=source.optJSONObject(i)?:continue
        val id=(row.opt("id") as? String)?.takeIf{it.length in 1..96}
        val at=id?.let(index::get)
        if(at!=null)all[at]=row
        else{
          if(id!=null)index[id]=all.size
          all.add(row)
        }
      }
      return JSONArray(all.takeLast(40))
    }
  }
}
