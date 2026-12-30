package app.kivio.agent

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** A single user-selected, read-only preview. No model, search, cache or
 * tool dispatch. The caller supplies the active profile, never the picker. */
internal object ChatExcerpt {
  private const val MAX_PAIRS=6
  private const val MAX_CHARS=6000
  // Unlike automatic retrieval, an explicit reference can cross projects.
  // Verify ownership, version and availability in the very same read.
  private const val CONTENT="""SELECT c.turns FROM chats c LEFT JOIN chat_filing f ON f.chat=c.id
    WHERE c.id=? AND c.updated=? AND c.provider=? AND c.bot=? AND c.pending=0
      AND coalesce(f.archived,0)=0 AND length(CAST(c.turns AS BLOB))<=640000
      AND NOT EXISTS (SELECT 1 FROM copied_desktop d WHERE d.kind='chat' AND d.local_id=c.id)"""

  fun read(id:String,updated:Double,current:String?,profile:String,english:Boolean,
           fetch:(String,Array<String>)->String?):String {
    if(id.isBlank() || id==current || id.length>128 || profile.isBlank() ||
       updated !in 1.0..9_007_199_254_740_991.0 || updated.toLong().toDouble()!=updated)return ""
    val raw=fetch(CONTENT,arrayOf(id,updated.toLong().toString(),profile,PhoneIdentity.KIVIO))?:return ""
    val rows=try{JSONArray(raw)}catch(_:JSONException){return ""}
    return render(rows,english)
  }

  private val hidden=listOf("error","action","task","reported","draft","question","retryTask","procedureResult",
    "snapshot","imported","recalled","attachment","attachments","document","image","images","art",
    "artReference","editReference","editProfile","publicTopicOwner","webResult","messageOutcome",
    "messagePolicy","desktop","tool","toolCalls","toolResult","role")
  private val restricted=listOf("privateResult","contextRestricted","priorProvider","private","sensitive",
    "hidden","pending","deleted")
  private val publicSources=setOf("网页","Web","X (Web)","GitHub","GitHub 仓库","GitHub Release",
    "Hacker News","Wikipedia","维基百科")
  private val sensitive=Regex("""私密|私人|隐私|(?:sk-|gh[pousr]_)[\w-]{12,}""",RegexOption.IGNORE_CASE)
  fun sensitive(value:String)=sensitive.containsMatchIn(value)
  private fun safe(value:String):Boolean {
    val plain=PublicWeb.compact(value,value.length)
    if(plain.isBlank() || !MemoryShelf.safe(plain) || !MemoryPolicy.mayLearn(plain) ||
       sensitive.containsMatchIn(plain) || PublicWeb.privateScope(plain))return false
    // Keep the address matcher bounded on long unbroken text. Overlap
    // windows so a sensitive word crossing the cut still blocks the pair.
    return plain.windowedSequence(640,576,partialWindows=true).all{part->
      val text=part.trim().dropLastWhile{it.isHighSurrogate()}
      ResearchReview.publicExtract(text,text.length)==text
    }
  }

  // Plain chat also records planning events. A completed public lookup
  // may contribute its visible answer, never its raw observations or URLs.
  private fun visible(row:JSONObject):Boolean {
    if(hidden.any(row::has) || restricted.any{row.has(it) && row.opt(it)!=false} ||
       row.optString("file").isNotBlank() || row.has("completed") && row.opt("completed")!=true ||
       row.has("contextText") && (row.opt("contextText")!=true || !row.has("calls")))return false
    val calls=if(row.has("calls"))row.optJSONArray("calls")?:return false else null
    val events=if(row.has("activity"))row.optJSONArray("activity")?:return false else null
    var search=false
    if(events!=null)for(i in 0 until events.length()){
      val event=events.optJSONObject(i)?:return false
      when(event.opt("kind")){
        "plan","retry"->Unit
        "search"->{
          if(event.optString("target") !in publicSources ||
             !(event.opt("state")=="done" || event.opt("state")=="partial" && event.opt("answerSupported")==true))return false
          search=true
        }
        else->return false
      }
    }
    if(row.optBoolean("device") && (calls?.length()!=0 || search))return false
    if(row.optBoolean("receipt") && !(search && row.opt("publicAnswer")==true))return false
    if(calls!=null && calls.length()!=0 && !(search && calls.length()==1 && calls.opt(0)=="read_observations"))return false
    if(row.has("procedure")){
      val steps=row.optJSONArray("procedure")?:return false
      if(!search || (0 until steps.length()).any{
          val name=steps.optString(it)
          name!="search" && name!="search.refine" && !name.startsWith(":")
        })return false
    }
    return !search || row.opt("completed")==true || row.opt("publicAnswer")==true
  }

  private fun pair(row:JSONObject,english:Boolean):String? {
    if(!visible(row))return null
    val prompt=(row.opt("prompt") as? String)?.trim()?:return null
    val raw=(row.opt("text") as? String)?.trim()?:return null
    val question=if(row.has("originalPrompt") || row.has("guidance"))
      LocalConversation.Update.from(row)?.latest?:return null else prompt
    var answer=MobilePresentation.plain(raw,row.optJSONArray("marked"),row.optInt("servings"))
    if(row.has("citations"))for(url in SourceCitations.shortcuts(row).keys)answer=answer.replace("<"+url+">","")
    answer=answer.trim()
    // Check the complete text before shortening either side. A sensitive
    // suffix must not turn into an apparently harmless partial quote.
    if(!safe(prompt) || !safe(answer))return null
    return (if(english)"You  " else "你  ")+RecentDialogue.excerpt(question,640)+
      "\nKivio  "+RecentDialogue.excerpt(answer,1800)
  }

  internal fun render(rows:JSONArray,english:Boolean):String {
    val gap=if(english)"[… omitted …]" else "[… 已省略 …]"
    val entries=mutableListOf<String>()
    var remaining=MAX_CHARS-gap.length-2
    var expected=rows.length()-1
    for(i in expected downTo 0){
      if(entries.size>=MAX_PAIRS)break
      val text=pair(rows.optJSONObject(i)?:continue,english)?:continue
      val entry=if(i==expected)text else text+"\n\n"+gap
      if(entry.length+2>remaining)break
      entries.add(entry)
      remaining-=entry.length+2
      expected=i-1
    }
    if(entries.isEmpty())return ""
    if(expected>=0)entries.add(gap)
    return entries.asReversed().joinToString("\n\n")
  }
}
