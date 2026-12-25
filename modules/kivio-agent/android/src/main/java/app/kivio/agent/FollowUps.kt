package app.kivio.agent

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** A queue entry holds only the user's text. No attachment, screenshot,
 * one-shot permission, session token, or model-generated action is reusable. */
internal data class FollowUp(
  val id:String,
  val text:String,
  val scope:String,
  val skill:String="",
  val priority:Boolean=false
) {
  fun publicValue()=JSONObject().put("id",id).put("text",text).put("priority",priority)
  fun stored()=publicValue().put("scope",scope).put("skill",skill)
  companion object {
    fun make(text:String,scope:String,skill:String="")=FollowUp(UUID.randomUUID().toString(),
      text.trim().also{require(it.length in 1..8000)},scope,skill.also{require(it.length<=128)})
  }
}

internal fun guidedPrompt(previous:String,extra:String)=
  previous.trim()+"\n\n用户追加引导（如有冲突，以最新要求为准）\n"+extra.trim()

// Only a whole user utterance can stop the task it was addressed to.
private val cancelWords=Regex("""(?:算了|取消|停下|停止|别查了|不用了|别继续了|不用查了|取消发送|(?:别|不要|不用)(?:再)?发(?:送)?|cancel|stop|never mind|nevermind|(?:do not|don['’]t) send)[吧啊了\s。.!！]*""",RegexOption.IGNORE_CASE)
internal fun cancelsTask(text:String)=cancelWords.matches(text.trim())

/** Immutable, so a failed SQLite statement never consumes a message. */
internal class FollowUps(val entries:List<FollowUp> = emptyList()) {
  fun publicValues()=JSONArray(entries.map{it.publicValue()})
  fun encode()=JSONArray(entries.map{it.stored()}).toString()
  fun contains(id:String)=entries.any{it.id==id}
  fun drop(id:String)=FollowUps(entries.filterNot{it.id==id})
  fun add(item:FollowUp):FollowUps {
    require(!contains(item.id))
    return FollowUps(entries+item)
  }
  fun first(id:String):FollowUps {
    val item=entries.first{it.id==id}
    return FollowUps(listOf(item.copy(priority=true))+entries.filterNot{it.id==id})
  }
  fun available(scope:String)=entries.firstOrNull()?.takeIf{it.scope==scope}
  companion object {
    fun decode(raw:String):FollowUps{
      val array=JSONArray(raw)
      return FollowUps(List(array.length()){
        val row=array.getJSONObject(it)
        FollowUp(row.getString("id"),row.getString("text"),row.getString("scope"),
          row.optString("skill"),row.optBoolean("priority"))
      })
    }
  }
}

internal class FollowUpStore(private val db:SQLiteDatabase) {
  var revision=0L
    private set
  init{db.execSQL("CREATE TABLE IF NOT EXISTS phone_queue (chat TEXT PRIMARY KEY, entries TEXT NOT NULL)")}
  fun forChat(id:String)=db.rawQuery("SELECT entries FROM phone_queue WHERE chat=?",arrayOf(id)).use{
    if(it.moveToFirst())FollowUps.decode(it.getString(0)) else FollowUps()
  }
  fun write(id:String,queue:FollowUps){
    if(queue.entries.isEmpty()){delete(id);return}
    val value=queue.encode()
    require(value.toByteArray().size<=420000)
    db.execSQL("INSERT OR REPLACE INTO phone_queue(chat,entries) VALUES(?,?)",arrayOf(id,value))
    revision++
  }
  fun delete(id:String){db.delete("phone_queue","chat=?",arrayOf(id));revision++}
}

/** Never resume old work from disk automatically. A completion must be for
 * the specific turn that was in flight when a message was queued. */
internal class FollowUpRun {
  private var owner=""
  private var record=""
  private var guideId=""
  fun arm(chat:String,turn:String,guide:String=""){
    require(chat.isNotEmpty() && turn.isNotEmpty())
    owner=chat
    record=turn
    guideId=guide
  }
  fun owns(chat:String,turn:String)=owner==chat && record==turn && record.isNotEmpty()
  fun guide(chat:String,turn:String)=guideId.takeIf{it.isNotEmpty() && owns(chat,turn)}
  fun clear(){owner="";record="";guideId=""}
}
