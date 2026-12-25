package app.kivio.agent

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Text-only handoff. Do not deserialize PC message objects as phone turns:
 * a remote record cannot be an Android action, task, snapshot or consent. */
internal object DesktopCopy {
  private val fingerprint=Regex("[a-f0-9]{64}")
  private fun JSONObject.token(key:String)=getString(key).also{require(fingerprint.matches(it))}
  private fun JSONObject.title(key:String,max:Int)=getString(key).trim().also {
    require(it.isNotEmpty() && it.codePointCount(0,it.length)<=max && it.none(Char::isISOControl))
  }
  fun plainTurns(input:JSONArray):JSONArray {
    require(input.length() in 1..2600)
    val turns=JSONArray()
    for(i in 0 until input.length()){
      val row=input.getJSONObject(i)
      val prompt=row.getString("prompt")
      val text=row.getString("text")
      require(prompt.isNotBlank()||text.isNotBlank())
      turns.put(JSONObject().put("prompt",prompt).put("text",text)
        .put("imported",true).put("recordId",UUID.randomUUID().toString()))
    }
    require(turns.toString().toByteArray().size<=340000)
    return turns
  }
  fun onlyCopy(turns:JSONArray)=turns.length()>0 && turns.optJSONObject(turns.length()-1)?.optBoolean("imported")==true

  /** The Rust session takes a bounded tail once. After the first successful
   * reply its own native snapshot contains that context. */
  fun seed(turns:JSONArray):JSONArray?=seed(turns){row->
    row.takeIf{it.optBoolean("imported") || it.optBoolean("contextText")}
  }
  fun seed(turns:JSONArray,visible:(JSONObject)->JSONObject?):JSONArray?{
    if(turns.length()==0)return null
    val recent=ArrayList<JSONObject>()
    var left=14400
    for(i in turns.length()-1 downTo 0){
      val raw=turns.optJSONObject(i)?:continue
      if(raw.optBoolean("priorProvider"))continue
      val turn=visible(raw)?:continue
      val reply=turn.optString("text")
      val prompt=turn.optString("prompt")
      // Keep complete recent turns, or both ends of a single oversized turn.
      if(recent.isNotEmpty() && reply.length+prompt.length>left)break
      val answer=RecentDialogue.excerpt(reply, left-minOf(prompt.length,left/3))
      val q=RecentDialogue.excerpt(prompt,left-answer.length)
      recent.add(JSONObject().put("prompt",q).put("text",answer))
      left-=q.length+answer.length
      if(left<=0 || recent.size>=16)break
    }
    return if(recent.isEmpty())null else JSONArray(recent.asReversed())
  }

  // REPLACE during phone turn persistence must leave this index intact.
  fun install(db:SQLiteDatabase) {
    db.execSQL("""CREATE TABLE IF NOT EXISTS copied_desktop (
      source TEXT NOT NULL, version TEXT NOT NULL, local_id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL, PRIMARY KEY(source,version))""")
  }
  fun drop(db:SQLiteDatabase,id:String){
    db.delete("copied_desktop","local_id=?",arrayOf(id))
  }
  fun save(db:SQLiteDatabase,body:JSONObject,provider:JSONObject):String {
    db.beginTransaction()
    try{
      val result=copy(db,body,provider)
      db.setTransactionSuccessful()
      return result.toString()
    }finally{db.endTransaction()}
  }

  private fun copy(db:SQLiteDatabase,body:JSONObject,provider:JSONObject):JSONObject {
    val chat=body.optJSONObject("chat")
    val folder=body.optJSONObject("folder")
    val mode=body.getString("onChange")
    require((chat!=null || folder!=null) && mode in listOf("copy","keep"))
    val answer=JSONObject().put("folderCreated",false).put("id","").put("result","existing")
    val origin=chat?.token("source")
    val version=chat?.token("version")
    var changed=false
    if(chat!=null){
      db.rawQuery("""SELECT local_id, version FROM copied_desktop JOIN chats ON id=local_id
        WHERE source=? AND kind='chat' ORDER BY updated DESC""",arrayOf(requireNotNull(origin))).use { rows->
        var prior=""
        while(rows.moveToNext()){
          if(rows.getString(1)==version)return answer.put("id",rows.getString(0))
          if(prior.isEmpty())prior=rows.getString(0)
        }
        changed=prior.isNotEmpty()
        if(changed && mode=="keep")return answer.put("id",prior).put("result","kept")
      }
    }
    var group=""
    if(folder!=null){
      val key=folder.token("source")
      val kind=folder.getString("kind")
      require(kind=="project"||kind=="set")
      group=db.rawQuery("""SELECT local_id FROM copied_desktop d JOIN phone_groups g ON g.id=d.local_id
        WHERE d.source=? AND d.kind=? AND g.kind=?""",arrayOf(key,kind,kind)).use{if(it.moveToFirst())it.getString(0) else ""}
      if(group.isBlank()){
        group=UUID.randomUUID().toString()
        db.execSQL("INSERT INTO phone_groups(id,kind,name) VALUES(?,?,?)",arrayOf(group,kind,folder.title("name",48)))
        db.execSQL("INSERT INTO copied_desktop VALUES(?,'',?,?)",arrayOf(key,group,kind))
        answer.put("folderCreated",true).put("result","created")
      }
    }
    if(chat==null)return answer
    val text=plainTurns(chat.getJSONArray("turns")).toString()
    val id=UUID.randomUUID().toString()
    val name=chat.title("title",105)+if(changed)" · PC" else ""
    val now=System.currentTimeMillis()
    val stamp=chat.optLong("updated",now).coerceIn(0L,now)
    db.execSQL("""INSERT INTO chats (id,title,provider,model,updated,turns,bot,pending)
      VALUES(?,?,?,?,?,?,'',0)""",arrayOf(id,name,provider.getString("id"),provider.getString("model"),stamp,text))
    if(group.isNotEmpty())db.execSQL("INSERT INTO chat_filing(chat,folder) VALUES(?,?)",arrayOf(id,group))
    db.execSQL("INSERT INTO copied_desktop VALUES(?,?,?,'chat')",arrayOf(origin,version,id))
    return answer.put("result","created").put("id",id)
  }
}
