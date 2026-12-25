package app.kivio.agent

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Keep filing independent of turn rewrites. In particular, REPLACE of a chat must not lose its folder. */
internal class ChatLibrary(private val db:SQLiteDatabase) {
  init {
    db.execSQL("""CREATE TABLE IF NOT EXISTS phone_groups(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
      instructions TEXT NOT NULL DEFAULT '', collapsed INTEGER NOT NULL DEFAULT 0)""")
    db.execSQL("""CREATE TABLE IF NOT EXISTS chat_filing(
      chat TEXT PRIMARY KEY, folder TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0)""")
    // Losing a project must not silently make its old history eligible
    // for personal suggestions. Keep provenance across REPLACE of chats.
    val hasDetached=db.rawQuery("PRAGMA table_info(chat_filing)",null).use{rows->
      generateSequence{if(rows.moveToNext())rows.getString(1) else null}.any{it=="detached"}
    }
    if(!hasDetached)db.execSQL("ALTER TABLE chat_filing ADD COLUMN detached INTEGER NOT NULL DEFAULT 0")
    db.execSQL("CREATE INDEX IF NOT EXISTS filing_folder ON chat_filing(folder)")
    DesktopCopy.install(db)
  }
  var draft=""
    private set
  fun reset(){draft=""}
  data class Location(val folder:String,val detached:Boolean=false)
  fun location(id:String)=db.rawQuery("SELECT folder,detached FROM chat_filing WHERE chat=?",arrayOf(id)).use{
    if(it.moveToFirst())Location(it.getString(0),it.getInt(1)!=0) else Location("")
  }
  fun group(id:String)=location(id).folder
  fun detached(id:String)=location(id).detached
  fun instructions(id:String)=if(id.isEmpty())"" else db.rawQuery(
    "SELECT instructions FROM phone_groups WHERE id=? AND kind='project'",arrayOf(id)).use{
    if(it.moveToFirst())it.getString(0) else ""
  }
  fun folders()=JSONArray().apply {
    db.rawQuery("SELECT id,kind,name,pinned,collapsed,instructions FROM phone_groups ORDER BY pinned DESC,rowid DESC",null).use{
      while(it.moveToNext())put(JSONObject().put("id",it.getString(0)).put("kind",it.getString(1))
        .put("name",it.getString(2)).put("pinned",it.getInt(3)==1).put("collapsed",it.getInt(4)==1)
        .put("instructions",it.getString(5)))
    }
  }
  private fun exists(id:String)=db.rawQuery("SELECT 1 FROM phone_groups WHERE id=?",arrayOf(id)).use{it.moveToFirst()}
  fun start(id:String){require(exists(id));draft=id}
  fun enter(chat:String){
    if(draft.isEmpty())return
    db.execSQL("INSERT INTO chat_filing(chat,folder) VALUES (?,?)",arrayOf(chat,draft))
  }
  fun fork(source:String,target:String){
    val folder=group(source)
    if(folder.isNotEmpty())move(folder,listOf(target))
    else db.execSQL("""INSERT INTO chat_filing(chat,detached)
      SELECT ?,detached FROM chat_filing WHERE chat=? AND detached<>0""",arrayOf(target,source))
  }
  fun forget(ids:List<String>){
    for(id in ids){
      check(db.delete("chats","id=?",arrayOf(id))==1)
      db.delete("chat_filing","chat=?",arrayOf(id))
      DesktopCopy.drop(db,id)
    }
  }
  fun change(op:String,body:JSONObject,ids:List<String>):String {
    var id=body.optString("id")
    val value=body.optBoolean("value")
    when(op){
      "create","edit"->{
        val name=body.getString("name").trim()
        val kind=body.getString("kind")
        val instructions=if(kind=="project")body.optString("instructions").trim() else ""
        require(kind in listOf("project","set") && name.length in 1..48 && instructions.length<=500)
        require(name.none{it.isISOControl()})
        if(op=="create"){
          id=UUID.randomUUID().toString()
          db.execSQL("INSERT INTO phone_groups(id,kind,name,instructions) VALUES(?,?,?,?)",arrayOf(id,kind,name,instructions))
        }else{
          require(exists(id))
          db.execSQL("UPDATE phone_groups SET name=?,instructions=? WHERE id=? AND kind=?",arrayOf(name,instructions,id,kind))
        }
        if(ids.isNotEmpty())move(id,ids)
      }
      "pinGroup","collapse"->{
        require(exists(id))
        val column=if(op=="pinGroup")"pinned" else "collapsed"
        db.execSQL("UPDATE phone_groups SET $column=? WHERE id=?",arrayOf(if(value)1 else 0,id))
      }
      "remove"->{
        check(db.delete("phone_groups","id=?",arrayOf(id))==1)
        DesktopCopy.drop(db,id)
        db.execSQL("UPDATE chats SET snapshot=NULL WHERE id IN (SELECT chat FROM chat_filing WHERE folder=?)",arrayOf(id))
        db.execSQL("UPDATE chat_filing SET folder='',detached=1 WHERE folder=?",arrayOf(id))
      }
      "move"->move(id,ids)
      "archive"->for(chat in ids){
        db.execSQL("INSERT OR IGNORE INTO chat_filing(chat) VALUES(?)",arrayOf(chat))
        db.execSQL("UPDATE chat_filing SET archived=? WHERE chat=?",arrayOf(if(value)1 else 0,chat))
      }
      "delete"->forget(ids)
      else->error("Unsupported library action")
    }
    return id
  }
  private fun move(id:String,ids:List<String>){
    require(id.isEmpty()||exists(id))
    for(chat in ids){
      db.execSQL("INSERT OR IGNORE INTO chat_filing(chat) VALUES(?)",arrayOf(chat))
      db.execSQL("UPDATE chats SET snapshot=NULL WHERE id=? AND EXISTS(SELECT 1 FROM chat_filing WHERE chat=? AND folder<>?)",
        arrayOf(chat,chat,id))
      // An explicit move into a named destination adopts the new scope.
      db.execSQL("UPDATE chat_filing SET folder=?,detached=CASE WHEN ?<>'' THEN 0 WHEN folder<>'' THEN 1 ELSE detached END WHERE chat=?",
        arrayOf(id,id,chat))
    }
    if(id.isNotBlank())db.execSQL("UPDATE phone_groups SET collapsed=0 WHERE id=?",arrayOf(id))
  }
}

internal fun markdownChat(title:String,turns:JSONArray)=buildString {
  append("# ").appendLine(title)
  for(i in 0 until turns.length()){
    val turn=turns.getJSONObject(i)
    appendLine().appendLine("## 我").appendLine().appendLine(turn.optString("prompt"))
    appendLine().appendLine("## Kivio").appendLine().appendLine(
      turn.optString("error").ifBlank{MobilePresentation.plain(turn.optString("text"),turn.optJSONArray("marked"),turn.optInt("servings",0))})
  }
}
