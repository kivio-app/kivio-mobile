package app.kivio.agent

import org.json.JSONObject

/** Presentation data for a single voice turn. Only a URL returned by an
 * adapter for that turn can become a shortcut. Model text is not authority. */
internal data class OverlayReply(
  val raw:String, val sources:Map<String,String> = emptyMap(), val visual:MobilePresentation.Visual?=null,
  val after:String="",val selected:DisplayState=DisplayState(), val owner:Owner?=null,
  val receipts:List<Entry> = emptyList(), val skill:String="", val complete:Boolean?=null, val ticket:SkillTicket?=null, val stream:String="",val speed:String="",
  val checklist:List<Objective> = emptyList(),
  val messageOutcome:String?=null,
) {
  data class Owner(val chat:String,val record:String)
  data class DisplayState(val marked:Set<Int> = emptySet(),val index:Int=0,val table:Boolean=false,val expanded:Boolean=false,val details:Set<Int> = emptySet(),val servings:Int=0,val metrics:Map<String,TableMetrics.Selection> = emptyMap())
  data class Source(val url:String,val label:String)
  data class Objective(val app:String,val goal:String,val done:Boolean)
  val checkedCount get()=checklist.count{it.done}
  data class Entry(val kind:String,val title:String,val detail:String,val state:String,val status:String,
                   val target:String,val count:Int=0,val sources:List<Source> = emptyList())
  // A stream can complete while the user is interacting with a finished card.
  // Carry only display choices for that exact response and validated data.
  fun continuing(previous:OverlayReply?,current:DisplayState):DisplayState? {
    if(stream.isBlank() || previous?.stream!=stream || visual==null || previous.visual!=visual || previous.owner!=null)return null
    if(current==previous.selected)return null
    return selected.copy(index=current.index,table=current.table,marked=current.marked,servings=current.servings)
  }
  fun copyText(state:DisplayState)=MobilePresentation.Result(raw,visual,after).plain(state.marked,state.servings)

  data class Link(val start: Int, val end: Int, val url: String, val footnote:Boolean=false)
  data class Content(val text: String, val links: List<Link>)

  // Follow the native citation order for the entire answer, including tables
  // and text after a card. A printed "[1]" in model text is never a link.
  fun footnotes()=sources.mapNotNull{(url,label)->
    val number=numbered.matchEntire(label)?.groupValues?.get(1)?.toIntOrNull()?:return@mapNotNull null
    number to Source(url,label)
  }.sortedBy{it.first}.map{it.second}

  fun directSource(url:String)=sources[url]?.let(numbered::matches)==true

  // Replace an entire recognized list. Between sections, keep a single
  // group of superscripts next to the claims. The footer owns the full list.
  fun visibleProse(value:String):String {
    if(sources.isEmpty() || '\n' !in value)return value
    val rows=value.lines()
    val result=mutableListOf<String>()
    var i=0
    var block=""
    var changed=false
    while(i<rows.size){
      val line=rows[i++]
      val fence=blockMarker.find(line)?.groupValues?.get(1)
      if(fence!=null || block.isNotEmpty()){
        if(block.isEmpty())block=fence.orEmpty()
        else if(fence!=null && fence.first()==block.first() && fence.length>=block.length && line.trim()==fence)block=""
        result.add(line)
        continue
      }
      if(result.isEmpty() || !sourceHeading.matches(line.trim())){
        result.add(line)
        continue
      }
      val known=linkedSetOf<String>()
      var end=i
      var next=i
      while(next<rows.size){
        val row=rows[next].trim()
        if(row.isBlank()){next++;continue}
        val item=url.matchEntire(row.replaceFirst(itemPrefix,""))?:break
        if(item.value.startsWith('!') || item.value.startsWith('\u0060'))break
        val address=item.groupValues[2].ifBlank{item.value.removeSurrounding("<",">")}
        if(!directSource(address))break
        known.add(address)
        end=++next
      }
      val following=rows.getOrNull(next)?.trim()
      if(known.isEmpty() || following!=null && (itemPrefix.containsMatchIn(following) ||
          next==end && !following.startsWith('#') && !(following.startsWith("**") && following.endsWith("**")))){
        result.add(line)
        continue
      }
      while(result.lastOrNull()?.isBlank()==true)result.removeAt(result.lastIndex)
      if(result.isEmpty())return value
      if(following!=null){
        val group=known.joinToString(""){"<$it>"}
        if('|' in result.last() || blockMarker.containsMatchIn(result.last()))result.add(group)
        else result[result.lastIndex]+=group
      }
      changed=true
      i=if(following==null)rows.size else end
    }
    return if(changed)result.joinToString("\n") else value
  }

  fun compact(limit: Int = 8000): Content {
    val text = raw.take(limit + 1)
    val content = StringBuilder()
    val links = mutableListOf<Link>()
    var cursor = 0
    fun append(s: String) { content.append(s.replace("**", "")) }
    for (match in url.findAll(text)) {
      if (match.range.last >= limit) break
      if(match.value.startsWith('`') || match.value.startsWith('!') ||
         text.getOrNull(match.range.first-1)=='\\')continue
      append(text.substring(cursor, match.range.first))
      val label = match.groupValues[1]
      val token = match.groupValues[2].ifEmpty { match.value }
      val address = if (label.isNotEmpty()) token else if(token.startsWith('<'))token.drop(1).dropLast(1)
        else token.trimEnd('.', ',', ';', ':', '!', ')', ']')
      val trusted = sources[address]
      if (trusted == null) {
        if (label.isNotEmpty()) append(label + "\n")
        content.append(token)
      } else {
        val footnote=directSource(address)
        if (label.isNotEmpty() && label != address && !label.startsWith("https://") && label != trusted &&
            !(footnote && referenceLabel.matches(label))) {
          append(label + " ")
        }
        if(footnote && links.lastOrNull()?.end==content.length)content.append('\u2009')
        val start = content.length
        if(footnote)content.append(trusted.substringBefore(' ')) else content.append(trusted).append(" ↗")
        links.add(Link(start, content.length, address,footnote))
        if(!token.startsWith('<'))content.append(token.substring(address.length))
      }
      cursor = match.range.last + 1
    }
    append(text.take(limit).substring(cursor))
    if (raw.length > limit) content.append('…')
    return Content(content.toString(), links)
  }

  companion object {
    private val labels:JSONObject by lazy{
      OverlayReply::class.java.getResourceAsStream("/phone-tools.json")?.bufferedReader()?.use{
        JSONObject(it.readText())
      }?:JSONObject()
    }
    fun entries(turn:JSONObject,live:Boolean=false,english:Boolean=false):List<Entry> {
      fun t(zh:String,en:String)=if(english)en else zh
      val catalog=if(english)labels.optJSONObject("en")?:labels else labels
      val rows=mutableListOf<Entry>()
      val aliases=labels.optJSONObject("aliases")
      val hide=turn.optBoolean("privateResult")
      fun add(name:String,state:String,target:String="",count:Int=0,links:List<Source> = emptyList(),note:String=""){
        val key=aliases?.optString(name)?.ifBlank{null}?:name
        val item=catalog.optJSONObject("tools")?.optJSONArray(key)
        val status=note.ifBlank{catalog.optJSONObject("states")?.optString(state).orEmpty()}
        val prev=rows.lastOrNull()
        if(prev!=null && key in setOf("tap","scroll","type","find_contact","open_chat") && key==prev.kind &&
            state==prev.state && target==prev.target){
          rows[rows.lastIndex]=prev.copy(count=prev.count.coerceAtLeast(1)+count.coerceAtLeast(1))
        }else{
          val readings=if(key=="status" && english)catalog.optJSONObject("readingLabels") else null
          val subtitle=if(readings==null)target else target.split("、").joinToString(", "){readings.optString(it,it)}
          rows.add(Entry(key,item?.optString(0)?:t("使用工具","Use tool"),item?.optString(1).orEmpty(),state,status,subtitle,count,links))
        }
      }
      turn.optJSONArray("activity")?.let{events->
        for(i in 0 until minOf(events.length(),40)){
          val row=events.optJSONObject(i)?:continue
          val name=row.optString("kind")
          val source=if(hide)"" else row.optString("target").take(96)
          val target=when(name){
            "personal_search"->when(source){
              "contacts"->t("联系人","Contacts")
              "notifications"->t("通知记录","Notifications")
              "recent"->t("最近记录","Recent activity")
              "memory"->t("记忆","Memory")
              else->""
            }
            "type"->source.substringBefore(" · ")
            "search"->when(source){
              "网页"->t("网页","Web")
              "GitHub Releases"->t("GitHub 发布记录","GitHub releases")
              else->source
            }
            else->source
          }
          val linkLabel=if(!hide && name=="search")row.optJSONArray("links")?.optJSONObject(0)?.optString("label").orEmpty() else ""
          val prefix=linkLabel.split(Regex("""\s+(?:·|[-–—])\s+""")).first().take(44)
          val queries=if(!hide && (name=="search" || name=="type"))row.optJSONArray("queries") else null
          val terms=queries?.let{q->List(minOf(4,q.length())){q.optString(it)}.filter{
            RunTrace.validQuery(if(name=="type")"网页" else source,it)
          }}
          val subtitle=when{
            !terms.isNullOrEmpty()->listOf(target,terms.joinToString(" → ")).filter{it.isNotBlank()}.joinToString(" · ")
            source=="GitHub Releases"->target
            prefix.isBlank()->target
            else->prefix+if(target=="GitHub Release")t(" · 最新正式版"," · Latest release") else ""
          }
          val sources=row.optJSONArray("links")?.takeIf{!hide}?.let{links->
            (0 until minOf(links.length(),16)).mapNotNull{j->
              val link=links.optJSONObject(j)?:return@mapNotNull null
              val url=link.optString("url")
              if(url.isBlank() || url.length>400)null else Source(url,link.optString("label").take(180))
            }.distinctBy{it.url}.take(4)
          }.orEmpty()
          val state=row.optString("state")
          val note=when{
            state=="sent" && row.optString("reason")=="unverified"->t("已请求，结果待核对","Requested, awaiting verification")
            state=="sent" && name=="submit_text"->t("已点按发送","Tapped Send")
            state=="sent" && name=="search" && source=="X"->t("已提交搜索","Search submitted")
            state=="done" && name=="search" && source=="X"->t("已看到搜索结果页","Results page visible")
            state=="done" && name=="type" && !terms.isNullOrEmpty()->t("已填入搜索词","Query entered")
            else->""
          }
          add(name,state,subtitle,row.optInt("count"),sources,note)
        }
      }
      turn.optJSONArray("calls")?.let{calls->
        for(i in 0 until minOf(32,calls.length())){
          val call=calls.optString(i)
          if(call=="phone_status" && rows.any{it.kind=="status"} ||
             call=="read_document" && rows.any{it.kind=="document"})continue
          val kind=if(call=="read_document" && rows.any{it.kind in setOf("status","search","screen_image","screen_text",
              "screen_system","screen_ocr","screen_vision")})
            "review" else call
          add(kind,when{
            live->"running"
            turn.has("error")->"failed"
            call in setOf("prepare_action","draft_file","prepare_phone_task")->"ready"
            else->"done"
          },if(!hide && call=="read_document")turn.optString("file").take(96) else "")
        }
      }
      if(!turn.isNull("task") && turn.optString("task").isNotBlank() && !turn.optBoolean("reported"))add("phone","running")
      return rows.take(72)
    }
    fun stateFor(card:MobilePresentation.Visual?) = DisplayState(
      index=card?.focus?:0,table=card?.table?:false,servings=card?.count?:0)
    // The saved evidence, not the number of taps, is the source of truth
    // for both the chat and the assistant's completed-task summary.
    private fun checklist(turn:JSONObject):List<Objective>{
      if(!turn.optBoolean("reported"))return emptyList()
      val rows=turn.optJSONArray("checklist")?:return emptyList()
      if(rows.length() !in 1..256)return emptyList()
      return List(rows.length()){i->
        val row=rows.optJSONObject(i)?:return emptyList()
        val name=(row.opt("app") as? String)?.trim()?.take(80)?:return emptyList()
        if(name.isBlank())return emptyList()
        Objective(name,(row.opt("goal") as? String).orEmpty().trim().take(320),row.optString("state")=="done")
      }
    }
    // Match phoneVisual.messageOutcome for historical records. A dispatch
    // without a verified bubble cannot establish either success or failure.
    private fun messageOutcome(turn:JSONObject,rows:List<Entry>):String? {
      if(!turn.optBoolean("reported") || turn.opt("completed")!=false)return null
      return when(val result=turn.optString("messageOutcome")){
        "unverified","failed"->result
        else->if(rows.any{it.kind=="submit_text" && (it.state=="sent" || it.state=="done")} &&
          rows.none{it.kind=="message_verified" && it.state=="done"})"unverified" else null
      }
    }
    fun fromTurn(chat:String,turn:JSONObject,sources:Map<String,String>,english:Boolean=false):OverlayReply {
      val body=turn.optString("error").ifBlank{turn.optString("text")}.ifBlank{if(english)"Open the chat for the result." else "请打开对话查看结果"}
      val view=if(turn.has("error"))MobilePresentation.Result(body) else MobilePresentation.present(body)
      val record=turn.optString("recordId")
      val card=view.chart
      val state=DisplayState(MobilePresentation.marks(turn.optJSONArray("marked")),
        turn.optInt("chartIndex",card?.focus?:0).coerceIn(0,card?.items?.lastIndex?:0),
        turn.optBoolean("chartTable",card?.table?:false),turn.optBoolean("toolsExpanded"),
        turn.optJSONArray("toolDetails")?.let{list->(0 until minOf(72,list.length())).map{list.optInt(it,-1)}.filter{it in 0..71}.toSet()}.orEmpty(),
        turn.optInt("servings",0).takeIf{card?.type=="recipe" && it in 1..99}?:card?.count?:0,
        runCatching{TableMetrics.validated(view,turn.optJSONObject("metrics"))}.getOrDefault(emptyMap()))
      val rows=entries(turn,english=english)
      // Batch history has no live shortcut cache. Restore this record's
      // validated evidence only, including the authoritative empty list.
      val links=when{
        turn.has("error") || turn.optBoolean("privateResult")->emptyMap()
        turn.has("citations")->SourceCitations.shortcuts(turn)
        else->sources
      }
      return OverlayReply(view.body,links,card,view.suffix,state,
        record.takeIf{it.isNotBlank()}?.let{Owner(chat,it)}, rows,
        turn.optJSONObject("skill")?.optString("name").orEmpty(),
        if(turn.has("completed"))turn.optBoolean("completed") else null,speed=ReplyMeter.label(turn),
        checklist=checklist(turn),messageOutcome=messageOutcome(turn,rows))
    }
    private val numbered=Regex("""\[([1-9][0-9]?)\] [a-zA-Z0-9.-]+""")
    private val referenceLabel=Regex("""\^?\d{1,3}""")
    private val itemPrefix=Regex("""^(?:[-*+]|\d+[.)、]|\[\d{1,3}\])\s+""")
    private val blockMarker=Regex("""^ {0,3}(\x60{3,}|~{3,})""")
    private val sourceHeading=Regex("""(?:#{1,6}\s*)?(?:\*\*)?(?:sources?|references?|参考来源|参考资料|来源|资料来源|来源链接|参考链接|出处)[:：]?(?:\*\*)?[:：]?""",RegexOption.IGNORE_CASE)
    private val url = Regex("""`+[^`\n]*`+|!?\[([^\]\n]{1,180})\]\((https://[^\s)]{1,500})\)|<https://[^\s<>]+>|https://[^\s<>"`|。；，、！：）】」』]+""")
  }
}
