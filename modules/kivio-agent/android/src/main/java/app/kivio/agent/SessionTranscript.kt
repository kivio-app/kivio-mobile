package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Host-owned invocation records in the existing chat transaction. Only the
 * final, displayable answer crosses into the owner's model context. No action,
 * screen, approval, planner output or renderer trace can be replayed here. */
internal class SessionTranscript(private val chat:String,private val owner:String,scope:String) {
  private val namespace=stamp(chat,owner,scope)
  data class Exchange(val request:String,val result:String,val parent:String)

  // Registered after validation, never constructed from model-provided JSON.
  // A choice fills the previous invocation's slot, not a new user objective.
  fun start(row:JSONObject,plan:GoalPlan,selection:AppContinuation?,previous:JSONObject?):Boolean {
    val read=AppReading.branch(plan.steps)?:return false
    if(plan.subject?.playback==true || plan.tail!=null || plan.imageAfterRead || plan.imageAfterSearch ||
      read.objective.isBlank() || !permitted(row) || row.has(CALL) || row.has(RESULT) || row.has("reported"))return false
    val words=row.optString("prompt")
    val request=if(selection==null)words else selection.readRequest(owner,words,plan)?:return false
    val prompt=RecentDialogue.readText(request)?.value?:return false
    val parent=previous?.takeIf{selection!=null && it.opt("prompt")==request &&
      !it.optBoolean("priorProvider") && !it.optBoolean("contextRestricted") && !it.optBoolean("privateResult")}
      ?.optString("recordId").orEmpty()
    row.put(CALL,JSONObject().put("input",prompt).put("parent",parent)
      .put("identity",stamp(namespace,row.optString("recordId"),words)))
    return true
  }

  // PhoneHost checks the task key before admitting a final callback. A joined
  // read carries independent receipts, so a failed sibling can't erase a fact.
  fun finish(row:JSONObject,task:String,proof:RunTrace.ReadEvidence?):Boolean {
    val call=row.remove(CALL) as? JSONObject?:return false
    if(row.has(RESULT) || task.isBlank() || row.opt("task")!=task || !reported(row) ||
      call.opt("identity")!=stamp(namespace,row.optString("recordId"),row.optString("prompt")))return false
    val delivered=row.opt("text") as? String?:return false
    val body=when(proof){
      is RunTrace.VerifiedRead->if(row.opt("completed")==true)MobilePresentation.present(delivered).body else return false
      is TaskSources.JoinedRead->if(proof.displayed==delivered && proof.complete==row.opt("completed"))
        proof.answer else return false
      null->return false
    }
    val answer=RecentDialogue.readText(body)?.value?:return false
    val result=JSONObject().put("input",call.getString("input")).put("parent",call.getString("parent"))
      .put("output",answer).put("callId",task)
    row.put(RESULT,result.put("binding",binding(row,result)))
    return true
  }

  fun read(row:JSONObject,profile:String):Exchange? {
    if(profile!=owner)return null
    val result=row.optJSONObject(RESULT)?:return null
    if(!reported(row) || result.opt("callId")!=row.opt("task") || row.optString("task").isBlank() ||
      result.opt("binding")!=binding(row,result))return null
    return Exchange(result.optString("input"),result.optString("output"),result.optString("parent"))
  }

  private fun permitted(row:JSONObject)=owner.isNotBlank() && owner!=OFFLINE && chat.isNotBlank() &&
    row.optString("recordId").isNotBlank() && !row.optBoolean("priorProvider") &&
    !row.optBoolean("privateResult") && !row.optBoolean("contextRestricted") &&
    !row.optBoolean("chatOnly") && row.optString("file").isBlank() &&
    listOf("messagePolicy","messageOutcome","guidance","originalPrompt","error","draft",
      "attachment","art","action","document","batch").none(row::has)

  private fun reported(row:JSONObject)=permitted(row) && row.opt("device")==true &&
    row.opt("reported")==true && row.opt("completed") is Boolean

  // Guard against copied, edited or re-bound rows. This is a consistency
  // check on private host storage, never an authentication token.
  private fun binding(row:JSONObject,result:JSONObject)=stamp(namespace,row.optString("recordId"),
    row.optString("task"),row.optString("prompt"),row.optString("text"),row.optString("completed"),
    result.optString("input"),result.optString("output"),result.optString("parent"))

  companion object {
    const val CALL="sessionCall"
    const val RESULT="sessionResult"
    private fun stamp(vararg fields:String)=MessageDigest.getInstance("SHA-256")
      .digest(JSONArray(fields.toList()).toString().toByteArray()).joinToString(""){(it.toInt() and 255).toString(16).padStart(2,'0')}
  }
}
