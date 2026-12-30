package app.kivio.agent

import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import org.jsoup.nodes.Entities

/** Each Parallel MCP message has one text block containing a JSON object.
 * Only the extract result's full_content may become a document. */
internal object ParallelWeb {
  const val PREFIX="Parallel 提取的网页正文（可能缓存） · "
  private const val LABEL="Parallel · "
  private val heading=Regex("""^#{1,6}\s+""")
  private val navigation=Regex("""(?i)^(?:https?://\S+|!?\[[^\]]*]\([^)]+\)|skip to content|read more|next page|下一页|阅读更多)$""")
  private val failure=Regex("""(?i)^(?:HTTP(?:/\d(?:\.\d)?)?\s+)?(?:30[12378]\b|4\d\d\b|5\d\d\b|redirect(?:ing|ed)?\b|moved permanently\b|forbidden\b|not found\b|unauthori[sz]ed\b|access blocked\b|too many requests\b|rate limit\b|(?:internal server )?error\b|(?:failed|unable) to (?:fetch|read|load|access|extract|retrieve)\b|no (?:content|text|results?)\b|页面跳转|正在跳转|请求失败|无法读取|无法提取|网页不存在)""")
  private fun invalid():Nothing=throw PublicWeb.Unreadable(PublicLookup.Failure.UNRECOGNIZED_PAGE)

  private fun payload(raw:String):JSONObject?{
    // Preserve the same typed transport failures for JSON and SSE. Don't
    // merge structuredContent (a second copy) into the text results.
    val parts=PublicWeb.exaParts(raw)
    if(parts.length()!=1)return null
    val block=parts.optJSONObject(0)?:return null
    if(block.opt("type")!="text")return null
    val text=block.opt("text") as? String?:return null
    return try{
      val tokens=JSONTokener(text)
      val data=tokens.nextValue() as? JSONObject?:return null
      if(tokens.nextClean()!='\u0000' || !data.isNull("error") || data.optBoolean("isError"))return null
      data
    }catch(_:JSONException){null}
  }
  private fun url(value:String)=PublicDocument.url(value)?.takeUnless{
    it.host=="parallel.ai" || it.host.endsWith(".parallel.ai")
  }
  private fun JSONObject.failed()=!isNull("error") || optBoolean("isError") ||
    (!isNull("errors") && optJSONArray("errors")?.length()!=0)
  private fun JSONObject.title(host:String)=if(isNull("title"))host else opt("title") as? String

  fun results(raw:String):List<PublicHit>{
    val data=payload(raw)?:invalid()
    if(data.failed() || data.has("extract_id"))invalid()
    val rows=data.optJSONArray("results")?:invalid()
    val hits=linkedMapOf<String,PublicHit>()
    for(i in 0 until minOf(50,rows.length())){
      val row=rows.optJSONObject(i)?:continue
      if(row.failed() || !row.isNull("full_content"))continue
      val link=url(row.opt("url") as? String?:continue)?:continue
      val path=link.toString()
      if(path in hits)continue
      val title=PublicWeb.compact(row.title(link.host)?:continue,240)
      if(title.isBlank() || PublicWeb.looksRestricted(title) || PublicWeb.accessGate(title))continue
      val excerpts=row.optJSONArray("excerpts")?:continue
      val preview=PublicWeb.indexPreview(PublicWeb.indexParts(excerpts),PublicWeb.indexTruncated(row))
      hits[path]=PublicHit(LABEL+title,path,preview.snippet,indexExcerpts=preview.excerpts,indexTruncated=preview.truncated)
      if(hits.size==8)break
    }
    return hits.values.toList()
  }

  fun parse(hit:PublicHit,raw:String,restricted:()->Unit={}):PublicHit?{
    val link=url(hit.url)?:return null
    if(link.toString()!=hit.url || link.query!=null || !hit.label.startsWith(LABEL) ||
        hit.label.removePrefix(LABEL).isBlank() ||
        hit!=PublicHit(hit.label,hit.url,hit.snippet,indexExcerpts=hit.indexExcerpts,indexTruncated=hit.indexTruncated))return null
    val data=payload(raw)?:return null
    if(data.has("search_id"))return null
    val rows=data.optJSONArray("results")?:return null
    // A per-page error belongs to the publisher only when this was the
    // sole URL. Never interpret error content as a readable document.
    val errors=data.optJSONArray("errors")
    if(rows.length()==0 && errors?.length()==1){
      val error=errors.optJSONObject(0)?:return null
      if(error.opt("url")==hit.url && (error.optInt("http_status_code") in setOf(401,403,429) ||
          PublicWeb.accessGate(error.optString("error_type")+" "+error.optString("content").take(400))))restricted()
      return null
    }
    if(rows.length()!=1 || data.failed())return null
    val row=rows.optJSONObject(0)?:return null
    if(row.opt("url")!=hit.url || row.failed())return null
    val title=row.title(link.host)?.trim()?:return null
    val content=(row.opt("full_content") as? String)?.replace("\r\n","\n")?.replace('\u000C','\n')?:return null
    if(title.length !in 1..512 || title.none(Char::isLetterOrDigit) || title.any{it.isISOControl()} ||
        content.isBlank() || content.any{it.isISOControl() && it!='\n' && it!='\t'})return null
    val html=StringBuilder("<title>").append(Entities.escape(title)).append("</title><main>")
    for(rawLine in content.lineSequence()){
      val line=rawLine.trim()
      val plain=line.replaceFirst(heading,"").trim().trim('*','_').trim()
      if(plain.isBlank() || plain.equals(title,true) || navigation.matches(plain))continue
      if(heading.containsMatchIn(line))html.append("<h2>").append(plain).append("</h2>")
      else html.append(line).append('\n')
    }
    val observed=PublicDocument.observe(hit,html.append("</main>").toString(),restricted)?.hit?:return null
    for(prefix in listOf(title,observed.body.take(400))){
      if(PublicWeb.accessGate(prefix)){restricted();return null}
      if(failure.containsMatchIn(prefix))return null
    }
    val first=PublicWeb.compact(observed.body,3200-PREFIX.length)
    return PublicHit(LABEL+PublicWeb.compact(title,240),hit.url,body=PREFIX+first,
      extracted=true,remainingText=observed.body.drop(first.length)+observed.remainingText)
  }
}
