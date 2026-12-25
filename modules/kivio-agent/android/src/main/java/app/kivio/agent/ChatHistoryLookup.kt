package app.kivio.agent

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** One explicit, read-only search on this phone. Only the literal request is
 * planned. Retrieved text is quoted directly to the user, never a tool input,
 * a model transcript, an action, a permission, or a memory candidate. */
internal object ChatHistoryLookup {
  const val RULE="\n仅明确要求找以前其他 Kivio 对话的内容时，单独用 history，objective 从原话照抄指向旧会话的短语，value 照抄最有区分度的连续主题词（至少两字），只问上一段对话聊了什么时 value 留空。当前对话的上文、讨论历史功能、否定、引述用 chat。不要把其他应用的聊天当成本机历史。"
  private const val MAX_CHATS=128
  private const val MAX_HITS=2

  // Only sort IDs, never large transcripts. Recheck scope on each lazy
  // read, including moves/deletions that happened after the directory read.
  // No native snapshots, files or app-private storage outside this DB.
  private const val SCOPE=""" FROM chats c LEFT JOIN chat_filing f ON f.chat=c.id
    WHERE c.provider=? AND c.bot=? AND coalesce(f.folder,'')=? AND c.id<>?
      AND c.pending=0 AND coalesce(f.archived,0)=0 AND coalesce(f.detached,0)=0
      AND EXISTS (SELECT 1 FROM chats owner LEFT JOIN chat_filing home ON home.chat=owner.id
        WHERE owner.id=? AND owner.provider=? AND owner.bot=? AND coalesce(home.folder,'')=?
          AND coalesce(home.detached,0)=0)
      AND NOT EXISTS (SELECT 1 FROM copied_desktop d WHERE d.kind='chat' AND d.local_id=c.id)"""
  private const val RECENT="SELECT c.id,c.updated"+SCOPE+" ORDER BY c.updated DESC,c.rowid DESC LIMIT $MAX_CHATS"
  private const val CONTENT="SELECT c.title,c.turns"+SCOPE+" AND c.id=? AND c.updated=? AND length(CAST(c.turns AS BLOB))<=640000"

  // The model interprets the language. Require the actual source phrase as
  // well as the topic and reject contrary instructions or quoted examples.
  private val quoted=Regex("""“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|«[^»]*»|"[^"]*"|(?<![A-Za-z0-9])'[^']*'""")
  private val contrary=Regex("""(?:不[要用许想]|别|禁止)(?:再|去|帮我|使用|翻阅|查看|读取|检索|查|看|搜|找|回忆)|(?:历史|旧)(?:对话|会话|聊天)(?:搜索|检索)?功能|(?:怎么|如何)(?:查找|搜索|开启)|\b(?:don't|don’t|do not|never|how (?:do|can) I)\b""",RegexOption.IGNORE_CASE)
  private val here=Regex("""当前(?:对话|会话)|本(?:轮|次对话|对话|会话)|这(?:段|次|个)对话|\b(?:this|current) (?:chat|conversation)\b""",RegexOption.IGNORE_CASE)
  fun accepts(prompt:String,query:String,reference:String):Boolean {
    if(prompt.length !in 2..8000 || reference.length !in 2..100 ||
        reference.none{it.isLetterOrDigit()} || reference!=reference.trim())return false
    if(query.isNotEmpty() && (query.length !in 2..80 || query.none{it.isLetterOrDigit()} ||
        query.equals(reference,true) || !MemoryShelf.safe(query) || match(prompt,query)<0))return false
    val unquoted=quoted.replace(prompt," ")
    return match(unquoted,reference)>=0 && !here.containsMatchIn(reference) && !contrary.containsMatchIn(unquoted)
  }

  fun lookup(db:SQLiteDatabase,provider:String,bot:String,folder:String,current:String,
             prompt:String,query:String,english:Boolean,reference:String):String? {
    if(provider.isBlank() || current.isBlank() || !accepts(prompt,query,reference))return null
    val scope=arrayOf(provider,bot,folder,current,current,provider,bot,folder)
    return db.rawQuery(RECENT,scope).use{cursor->
      render(query,english,sequence{
        while(cursor.moveToNext()){
          val updated=cursor.getLong(1)
          val args=scope+arrayOf(cursor.getString(0),updated.toString())
          val chat=db.rawQuery(CONTENT,args).use{row->
            if(row.moveToFirst())Source(row.getString(0),updated,row.getString(1)) else null
          }
          if(chat!=null)yield(chat)
        }
      })
    }
  }

  internal data class Source(val title:String,val updated:Long,val turns:String)
  private data class Exchange(val question:String,val answer:String)
  private val date=DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
  private val spacing=Regex("""[\t\r\n ]+""")
  private fun plain(text:String)=spacing.replace(text," ").trim()
  private fun eligible(row:JSONObject):Exchange? {
    // A branch may keep display text but lose attribution to an attachment
    // or desktop copy. Only ordinary turns with their own response qualify.
    if(row.has("imported") || row.has("snapshot") || row.has("contextText") && !row.has("calls") ||
       !LocalConversation.available(JSONArray().put(row)))return null
    val prompt=if(row.has("guidance") || row.has("originalPrompt"))
      LocalConversation.Update.from(row)?.latest?:return null else row.getString("prompt")
    val question=plain(prompt)
    val answer=plain(row.getString("text"))
    if(!MemoryShelf.safe(question) || !MemoryShelf.safe(answer))return null
    return Exchange(question,answer)
  }

  // A short Latin name must not select a different product by substring.
  // Chinese labels can sit next to other characters without a space.
  private fun match(text:String,query:String):Int {
    if(query.isEmpty())return 0
    fun latin(c:Char?)=c!=null && (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c=='_')
    var from=0
    while(from<text.length){
      val at=text.indexOf(query,from,ignoreCase=true)
      if(at<0)return -1
      if(!(latin(query.first()) && latin(text.getOrNull(at-1))) &&
         !(latin(query.last()) && latin(text.getOrNull(at+query.length))))return at
      from=at+1
    }
    return -1
  }

  private fun clip(text:String,at:Int,limit:Int):String {
    if(text.length<=limit)return text
    var start=(at-limit/3).coerceIn(0,text.length-limit)
    var end=start+limit
    if(text[start].isLowSurrogate())start++
    if(text[end-1].isHighSurrogate())end--
    return (if(start>0)"…" else "")+text.substring(start,end)+(if(end<text.length)"…" else "")
  }

  /** Most recently updated eligible chat first. The timestamp belongs to
   * the conversation, not necessarily to the matched exchange. */
  internal fun render(query:String,english:Boolean,sources:Sequence<Source>):String? {
    val hits=mutableListOf<String>()
    for(source in sources.take(MAX_CHATS)){
      if(query.isNotEmpty() && !source.turns.contains(query,true) && !source.title.contains(query,true))continue
      val turns=try{JSONArray(source.turns)}catch(_:JSONException){continue}
      val title=plain(source.title)
      val original=turns.optJSONObject(0)?:continue
      val first=eligible(original)
      // Titles often derive from the first prompt, which can itself be private.
      val named=first!=null && !original.has("guidance") && title.isNotBlank() && MemoryShelf.safe(title)
      val inTitle=if(named)match(title,query) else -1
      var found:String?=null
      var byTitle:String?=null
      for(index in turns.length()-1 downTo 0){
        val row=if(index==0)first else turns.optJSONObject(index)?.let(::eligible)
        if(row==null)continue
        val q=match(row.question,query)
        val a=match(row.answer,query)
        val hit=q>=0 || a>=0
        // A user can name a renamed chat. A partial title alone must not
        // surface its unrelated latest exchange.
        if(!hit && (byTitle!=null || inTitle!=0 || title.length!=query.length))continue
        val pair=(if(english)"You" else "你")+"  "+clip(row.question,q,150)+
          "\nKivio  "+clip(row.answer,a,390)
        if(!hit){
          byTitle=(if(english)"Title match · Recent excerpt" else "标题匹配 · 近期片段")+"\n"+pair
          continue
        }
        found=pair
        break
      }
      val body=found?:byTitle?:continue
      val label=if(named)clip(title,inTitle,60) else if(english)"Chat" else "对话"
      val stamp=Instant.ofEpochMilli(source.updated).atZone(ZoneId.systemDefault()).format(date)
      hits+=label+(if(english)" · Updated " else " · 更新于 ")+stamp+"\n"+body
      if(query.isEmpty() || hits.size==MAX_HITS)break
    }
    return hits.takeIf{it.isNotEmpty()}?.joinToString("\n\n")
  }
}
