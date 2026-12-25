package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Only the title or a verified public first question can seed a local prompt.
 * Check the opening turn (source of the title) and the current outcome.
 * The answer text and file contents never become recommendation inputs. */
internal object StarterHistory {
  const val WINDOW=14L*24*60*60*1000
  private fun finished(row:JSONObject?):Boolean{
    if(row==null || row.optString("prompt").isBlank() || row.optString("text").isBlank() ||
        row.has("error") || row.has("action") || row.has("draft") || row.has("art") ||
        row.optString("file").isNotBlank() || row.optBoolean("priorProvider") ||
        row.optBoolean("privateResult") || row.optBoolean("imported") || row.optBoolean("chatOnly") ||
        !row.optBoolean("completed",true))return false
    if(row.has("task") && !row.optBoolean("reported"))return false
    return !row.optBoolean("receipt") || row.optBoolean("completed")
  }

  fun eligible(turns:JSONArray):Boolean=turns.length()>0 && finished(turns.optJSONObject(0)) &&
    (turns.length()==1 || finished(turns.optJSONObject(turns.length()-1)))

  private val excluded=setOf("task","question","batch","guidance","originalPrompt","attachment","document",
    "snapshot","contextText","webResult","publicTopicOwner","recalled","image","images","artReference",
    "editReference","messageOutcome","messagePolicy")
  private val publicSources=setOf("网页","Web","X (Web)","GitHub","GitHub 仓库","GitHub Release","Wikipedia","维基百科","Hacker News")
  private fun publicRead(row:JSONObject):Boolean{
    if(!finished(row) || row.opt("completed")!=true || row.optBoolean("device") ||
       row.optBoolean("contextRestricted") || excluded.any(row::has))return false
    val calls=row.optJSONArray("calls")?:return false
    if(calls.length()!=0 && !(calls.length()==1 && calls.opt(0)=="read_observations"))return false
    val steps=SkillTrail.previous(row)
    if("search" !in steps || steps.any{it!="search" && it!="search.refine" && !it.startsWith(":")})return false
    val events=row.optJSONArray("activity")?:return false
    val sources=SourceCitations.shortcuts(row)
    if(sources.isEmpty() || events.length() !in 1..40)return false
    var found=false
    for(i in 0 until events.length()){
      val event=events.optJSONObject(i)?:return false
      when(event.opt("kind")){
        "plan","retry"->continue
        "search"->{
          if(event.optString("target") !in publicSources || event.optInt("count")<1 ||
             !(event.opt("state")=="done" || event.opt("state")=="partial" && event.opt("answerSupported")==true))return false
          val links=event.optJSONArray("links")?:return false
          if((0 until minOf(4,links.length())).none{at->
              val link=links.optJSONObject(at)?:return@none false
              link.optString("url") in sources && link.optString("kind") in setOf("body","snippet","unknown")
            })return false
          found=true
        }
        else->return false
      }
    }
    return found
  }

  // Keep a literal, independent question. Any extra topic, source
  // restriction or unrecognized instruction disqualifies the entire row.
  private val ask=Regex("""^(?:what|which|when|where|why|how)\b|什么|多少|哪些|如何|为何|为什么|怎么|几时|何时|吗[？?]$""",RegexOption.IGNORE_CASE)
  private val sentence=Regex("""[\p{L}\p{M}\p{N} +%-]+(?:\.\d+[\p{L}\p{M}\p{N} +%-]*)?[?？]""")
  private val unsuitable=Regex(
    """\b(?:i|me|my|mine|we|our|you|your|his|her|their|it|this|that|these|those|them|who|whose|person|personal|friends?|family|contacts?|home|workplace|orders?|balance|wallet|location|only|without|except|previous|again|above|remember|save|send|share|open|call|click|install|download|delete|order|buy|pay|book|set|change|create|remind|schedule|screen|device|files?|apps?)\b|""" +
    """我|你|他|她|本人|个人|谁|姓名|朋友|同事|客户|家人|地址|订单|余额|钱包|隐私|位置|附近|这[个些份款次]|那[个些份款次]|上次|之前|继续|仅|只用|不要|保存|记住|发给|联系|打开|点击|安装|下载|删除|买|付款|下单|修改|提醒|设置|屏幕|设备|文件|应用内""",
    RegexOption.IGNORE_CASE)
  private val person=Regex("""\b[A-Z][a-z]{1,24} [A-Z][a-z]{1,24}\b""")
  private val tail=Regex(
    """(?:(?:check|verify)(?: (?:the )?(?:current|latest|live) (?:rates?|facts?|figures?|data|prices?|information))? online(?: and cite (?:the )?sources?)?|""" +
    """cite (?:the )?sources?|(?:answer|reply|respond) in (?:Chinese|English)|(?:上网|联网)(?:查询|查证|核实|核对)(?:并(?:附上|注明)来源)?|(?:附上|注明|列出)(?:资料|参考)?(?:来源|出处)|(?:请)?用(?:中文|英文)(?:回答|回复))""",
    RegexOption.IGNORE_CASE)
  fun question(title:String,row:JSONObject):String?{
    val raw=row.opt("prompt") as? String?:return null
    if(title.length!=30 || raw.length !in 31..320 || !raw.startsWith(title))return null
    val end=raw.indexOfFirst{it=='?' || it=='？'}+1
    if(end !in 31..80 || !MemoryShelf.safe(raw) || RecentDialogue.safeQuestion(raw)!=raw)return null
    val first=raw.take(end)
    if(!sentence.matches(first) || !ask.containsMatchIn(first) || unsuitable.containsMatchIn(first) ||
       person.containsMatchIn(first))return null
    val rest=raw.drop(end).trim().trimEnd('.','。')
    if(rest.isNotEmpty() && rest.split('.','。').any{!tail.matches(it.trim())})return null
    return first.takeIf{publicRead(row)}
  }

  data class Scope(val profile:String,val model:String,val bot:String,val folder:String)
  // The bridge builds fresh metadata in descending timestamp order.
  // Cache only the accepted question or a miss. Never retain a transcript.
  class Questions{
    private data class Key(val id:String,val updated:Long)
    private var scope:Scope?=null
    private var cache=mutableMapOf<Key,String?>()
    fun attach(history:JSONArray,current:Scope?,now:Long,prefix:(String,Long)->String?){
      if(current!=scope){cache.clear();scope=current}
      if(current==null)return
      val next=mutableMapOf<Key,String?>()
      var eligible=0
      for(i in 0 until history.length()){
        val row=history.optJSONObject(i)?:continue
        val updated=row.optLong("updated")
        if(row.opt("starterEligible")!=true || row.opt("archived")!=false || updated !in (now-WINDOW)..now ||
          row.opt("profile")!=current.profile || row.opt("model")!=current.model ||
          row.opt("bot")!=current.bot || row.opt("folder")!=current.folder)continue
        if(++eligible>48)break
        val title=row.optString("title")
        val key=Key(row.optString("id"),updated)
        if(title.length!=30 || key.id.isBlank())continue
        val value=if(key in cache)cache[key]?.takeIf{it.startsWith(title)} else runCatching{
          val input=JSONTokener(prefix(key.id,updated)?:return@runCatching null)
          if(input.nextClean()!='[')return@runCatching null
          val first=input.nextValue() as? JSONObject?:return@runCatching null
          if(input.nextClean() !in ",]")return@runCatching null
          question(title,first)
        }.getOrNull()
        next[key]=value
        if(value!=null)row.put("starterQuestion",value)
        if(next.size>=8)break
      }
      cache=next
    }
  }
}
