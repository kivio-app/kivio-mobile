package app.kivio.agent

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/** Public evidence owned by the native adapter, never parsed out of generated prose.
 * Keep the answer and its code blocks unchanged for speech, copying and export. */
internal object SourceCitations {
  private val levels=listOf("unknown","title","snippet","body")
  private val news=Regex("""https://news\.ycombinator\.com/item\?id=[1-9][0-9]{0,17}""")
  private val wiki=Regex("""https://(?:zh|en)\.wikipedia\.org/\?curid=[1-9][0-9]{0,17}""")
  private val hidden=Regex("""[\p{Cf}\p{Cc}]|[<>@]|://|密码|验证码|密钥|私信|手机号|身份证|password|secret|token|authorization|bearer|api.?key|signature|session|(?:sk-|gh[pousr]_)[\w-]{12,}|\d{7,}""",RegexOption.IGNORE_CASE)
  private val privateSegment=Regex("""(?:^|/)(?:messages|inbox|private)(?:[/.;_-]|$)|\.(?:msi|sh|bat)/?$""",RegexOption.IGNORE_CASE)
  private val whitespace=Regex("""\s+""")
  private val host=Regex("""https://[A-Za-z0-9.-]+(?:[/?#].*)?""")

  private fun title(raw:String):String {
    if(raw.length>480 || hidden.containsMatchIn(raw))return ""
    return raw.trim().replace(whitespace," ").take(88).dropLastWhile{it.isHighSurrogate()}
  }

  private fun destination(source:String,raw:String):String?{
    if(raw.length !in 10..400 || !host.matches(raw) || raw.any{it.isWhitespace() || it=='\\' ||
        it.isISOControl() || Character.getType(it)==Character.FORMAT.toInt()})return null
    return when(source){
      "Hacker News"->raw.takeIf{news.matches(it)}
      "Wikipedia","维基百科"->raw.takeIf{wiki.matches(it)}
      "X","X (Web)"->raw.takeIf{it==PublicWeb.postLink(it)}
      "GitHub","GitHub 仓库","GitHub Release","GitHub Releases","网页","Web"->{
        if(source=="网页" || source=="Web"){
          if(raw==PublicWeb.postLink(raw))return raw
        }else if(!raw.startsWith("https://github.com/"))return null
        val url=PublicDocument.url(raw)?:return null
        if(url.toString()!=raw && url.toString()!=raw+"/")return null
        val path=url.pathSegments.joinToString("/")
        if("//" in path || privateSegment.containsMatchIn(path) ||
            path.any{it.isWhitespace() || it=='<' || it=='>' || it=='"' || Character.getType(it)==Character.FORMAT.toInt()})return null
        raw
      }
      else->null
    }
  }

  fun link(source:String,hit:PublicHit):JSONObject? {
    val url=destination(source,hit.url)?:return null
    val kind=when{
      hit.body.isNotBlank()->"body"
      hit.snippet.isNotBlank()->"snippet"
      source=="网页" || source=="Web"->"title"
      else->"unknown"
    }
    return JSONObject().put("url",url).put("label",title(hit.label)).put("kind",kind)
  }

  // This index exists for one inference only. Use the final evidence after
  // passage selection, intersected with this turn's own native search receipts.
  // The model need not reproduce a URL or determine the visible numbering.
  fun prepare(request:JSONObject,activity:JSONArray,pages:List<PublicPage>):List<String>{
    val context=request.optJSONObject("context")?:return emptyList()
    if(!context.optBoolean("observations"))return emptyList()
    val document=context.optString("document")
    val available=pages.flatMap{it.forAnswer().hits}.mapTo(hashSetOf()){it.url}
    val receipts=recorded(activity)?.keys?.intersect(available).orEmpty()
    if(receipts.isEmpty())return emptyList()
    val urls=mutableListOf<String>()
    var extra=32768-document.toByteArray().size
    val labeled=document.lineSequence().joinToString("\n"){line->
      if(line !in receipts || extra<8 || (urls.size>=12 && line !in urls))line else {
        if(line !in urls)urls.add(line)
        val marker="[[S"+(urls.indexOf(line)+1)+"]] "
        extra-=marker.length
        marker+line
      }
    }
    if(urls.isNotEmpty()){
      context.put("document",labeled)
      request.put("instructions",request.optString("instructions")+
        "\n用网址行前的 [[S数字]] 代号引用该来源。只在有依据的结论末尾照抄对应代号，同一来源复用代号。不要输出网址、来源标签、脚注清单或自编编号，客户端会自动显示角标和文末来源。")
    }
    return urls
  }

  private val marker=Regex("""\[\[S([0-9]{1,6})\]\]""")
  private val incomplete=Regex("""\[\[(?:S[0-9]{0,6}\]?)?$""")
  private val fence=Regex("""^ {0,3}(\x60{3,}|~{3,})""")
  private val examples=Regex("""\x60+[^\x60\n]*\x60+|!?\[[^\]\n]{0,320}\]\([^)\n]{0,520}\)|\\\[\[S[0-9]+\]\]""")

  // Leave examples alone. Store normal Markdown autolinks for existing
  // copy/export, history and overlay readers. A plain [1] is never resolved.
  fun resolve(text:String,urls:List<String>,preview:Boolean=false):String{
    if("[[" !in text || (!preview && urls.isEmpty()))return text
    var block=""
    var count=0
    val body=text.split('\n').joinToString("\n"){line->
      val boundary=fence.find(line)?.groupValues?.get(1)
      if(boundary!=null || block.isNotEmpty()){
        if(block.isEmpty())block=boundary.orEmpty()
        else if(boundary!=null && boundary.first()==block.first() && boundary.length>=block.length &&
          line.trim()==boundary)block=""
        line
      }else if("[[" !in line || line.startsWith("    ") || line.startsWith('\t'))line
      else {
        val skip=examples.findAll(line).map{it.range}.iterator()
        var next=if(skip.hasNext())skip.next() else null
        marker.replace(line){match->
          while(next!=null && next!!.last<match.range.first)next=if(skip.hasNext())skip.next() else null
          val number=match.groupValues[1]
          when{
            next?.contains(match.range.first)==true->match.value
            preview || number.startsWith('0') || count++>=64->""
            else->urls.getOrNull(number.toInt()-1)?.let{"<$it>"}.orEmpty()
          }
        }
      }
    }
    return if(preview)body.replace(incomplete,"") else body
  }

  // Call only on the turn receiving native receipts. A pending web task can
  // add evidence after the virtual display has finished or been released.
  fun attach(turn:JSONObject) {
    if(turn.optBoolean("privateResult") || turn.has("error")){
      turn.remove("citations")
      return
    }
    val sources=recorded(turn.optJSONArray("activity")?:return)?:return
    val answer=turn.optString("webResult")+"\n"+turn.optString("text")
    val ordered=sources.values.sortedBy{row->
      answer.indexOf(row.getString("url")).takeIf{it>=0}?:Int.MAX_VALUE
    }.take(12)
    turn.put("citations",JSONArray(ordered))
  }

  private fun recorded(activity:JSONArray):Map<String,JSONObject>? {
    val sources=linkedMapOf<String,JSONObject>()
    var recorded=false
    for(i in maxOf(0,activity.length()-40) until activity.length()){
      val event=activity.optJSONObject(i)?:continue
      if(event.optString("kind")!="search" || event.optString("state") !in setOf("done","failed","partial"))continue
      val links=event.optJSONArray("links")?:continue
      for(j in 0 until minOf(links.length(),4)){
        val item=links.optJSONObject(j)?:continue
        val level=item.optString("kind")
        if(level !in levels)continue // Pre-citation history retains its legacy rendering.
        recorded=true
        val url=destination(event.optString("target"),item.optString("url"))?:continue
        val old=sources[url]
        val label=title(item.optString("label"))
        if(old==null)sources[url]=JSONObject().put("url",url).put("title",label).put("kind",level)
        else{
          if(old.optString("title").isBlank() && label.isNotBlank())old.put("title",label)
          if(levels.indexOf(level)>levels.indexOf(old.optString("kind")))old.put("kind",level)
        }
      }
    }
    return sources.takeIf{recorded}
  }

  fun shortcuts(turn:JSONObject):Map<String,String> {
    if(turn.optBoolean("privateResult") || turn.has("error"))return emptyMap()
    val rows=turn.optJSONArray("citations")?:return emptyMap()
    val result=linkedMapOf<String,String>()
    for(i in 0 until minOf(rows.length(),12)){
      val row=rows.optJSONObject(i)?:continue
      val raw=row.optString("url")
      val url=destination("网页",raw)?:raw.takeIf{news.matches(it) || wiki.matches(it)}?:continue
      val name=url.toHttpUrlOrNull()?.host?:continue
      result[url]="[${i+1}] $name"
    }
    return result
  }
}
