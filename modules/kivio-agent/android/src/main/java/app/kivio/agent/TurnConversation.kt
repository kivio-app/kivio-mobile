package app.kivio.agent

import java.security.MessageDigest
import java.util.concurrent.CancellationException
import org.json.JSONArray
import org.json.JSONObject

/** One pre-turn transcript. The host decides who can read it. Tools get
 * their own arguments and observations, never this object. */
internal class TurnConversation(profile:JSONObject,val recent:RecentDialogue?,private val question:String?) {
  private val owner=stamp(profile)
  private val id=profile.optString("id")
  private val full=recent?.conversation(id)?.takeIf{it.length()>0}?.toString()
  @Volatile private var reduced:String?=null

  private fun checkOwner(profile:JSONObject){
    if(!MessageDigest.isEqual(owner,stamp(profile)))throw CancellationException()
  }
  private fun rows()=(reduced?:full)?.let{JSONArray(it)}?:JSONArray()

  // A valid SDK snapshot can include a summary and paired tool receipts.
  // Never double-seed it. A host-side answer can supersede that snapshot.
  fun restore(input:JSONObject,stale:Boolean){
    if(full==null)return
    checkOwner(input.getJSONObject("provider"))
    if(!stale && (input.has("snapshot") || input.has("imported")))return
    input.remove("snapshot")
    input.put("imported",rows())
  }

  // The tool-facing projection is for binding permissions, not a second
  // copy of the user's dialogue. Only the completed model request receives
  // role messages. Empty, foreign and explicitly isolated packets stay empty.
  fun plan(profile:JSONObject,packet:JSONObject,repair:PlanRepair?=null):JSONObject{
    checkOwner(profile)
    val task=JSONObject(packet.getString("input"))
    val projected=task.remove("recentDialogue") as? JSONArray
    if(projected!=null)packet.put("input",task.toString())
    if(packet.optBoolean("selector") || task.has("snapshot") || task.has("imported"))return packet
    if(projected==null && (repair==PlanRepair.FALLBACK || repair==PlanRepair.REFERENCE))return packet
    if(repair==PlanRepair.FALLBACK && projected!=null && recent!=null &&
        projected.toString()!=recent.read(id)?.toString()){
      // GoalPlan has already folded the prefix on context rejection.
      // Keep the same window for the rest of this turn.
      reduced=RecentDialogue.rolePairs(projected).toString()
    }
    attach(packet,task)
    if(projected!=null && packet.has("conversation") && packet.has("system"))
      packet.put("system",GoalPlan.roleSystem(packet.getString("system")))
    return packet
  }

  fun observe(profile:JSONObject,packet:JSONObject,asTool:Boolean=false):JSONObject{
    checkOwner(profile)
    val task=JSONObject(packet.getString("input"))
    val request=if(asTool && !question.isNullOrBlank()){
      // The latest user message precedes the original assistant call. Only
      // the observation belongs in the tool result, even on later reads.
      if(task.opt("userQuestion")==question)task.remove("userQuestion")
      packet.put("input",task.toString())
        .put("conversation",rows().put(JSONObject().put("prompt",question).put("text","")))
    }else attach(packet,task)
    request.optJSONArray("conversation")?.let{history->
      AgentTiming.SEARCH_DIALOGUE.mark()
      val current=history.optJSONObject(history.length()-1)?.opt("text")==""
      AgentTiming.history(history.length()-(if(current)1 else 0),asTool)
    }
    return request
  }

  private fun attach(packet:JSONObject,task:JSONObject):JSONObject{
    val history=rows()
    val current=question
    fun containsQuestion(obj:JSONObject)=listOf("goal","update","userQuestion","prompt").any{obj.opt(it)==current}
    val observations=task.optJSONArray("observations")
    if(!current.isNullOrBlank() && !containsQuestion(task) &&
       (observations==null || (0 until observations.length()).none{observations.optJSONObject(it)?.let(::containsQuestion)==true}))
      history.put(JSONObject().put("prompt",current).put("text",""))
    return packet.put("conversation",history.takeIf{it.length()>0})
  }

  // The current turn and tool evidence are not part of the folded prefix.
  // Only an actual context overflow can spend this existing retry slot.
  @Synchronized fun shrink():Boolean{
    val original=full?:return false
    if(reduced!=null)return false
    val roles=JSONArray(original)
    val archive=DialogueArchive((roles.length()-1 downTo 0).map{i->
      val row=roles.getJSONObject(i)
      DialogueArchive.Entry(row.getString("prompt"),row.getString("text"))
    })
    val size=MemoryShelf.bytes(original)
    val shorter=archive.window(size/3,question.orEmpty()).toString()
    if(MemoryShelf.bytes(shorter)>=size)return false
    reduced=shorter
    return true
  }

  // An answer based on the exchange rather than a quoted document
  // belongs only to the same turn. It grants neither evidence nor tools.
  private data class Discussion(val page:PublicPage,val text:String)
  private val discussion=java.util.concurrent.atomic.AtomicReference<Discussion?>()

  fun offerDiscussion(page:PublicPage,text:String){
    if(question.isNullOrBlank() || page.source!="网页" || !page.reviewClosed ||
       page.requestBlocked || page.needsSource || page.requiredSite.isNotEmpty() ||
       page.selectedByModel || page.answerSupported || page.verified)return
    discussion.compareAndSet(null,Discussion(page,text))
  }

  fun takeDiscussion(current:String,pages:List<PublicPage>):String?{
    val result=discussion.getAndSet(null)?:return null
    return result.text.takeIf{current==question && pages.singleOrNull()==result.page}
  }

  companion object{
    fun stamp(profile:JSONObject):ByteArray{
      val fields=JSONArray()
      for(key in profile.keys().asSequence().sorted())fields.put(key).put(profile.get(key))
      return MessageDigest.getInstance("SHA-256").digest(fields.toString().toByteArray())
    }
  }
}
