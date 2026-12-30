package app.kivio.agent

import java.text.Normalizer

/** A small, closed form of extractive reading. Match the whole requested
 * label, not a substring, a common suffix, or a model-generated value. */
internal object LocalReadCoverage {
  private val prefix=Regex("""^(?:(?:请|帮我|麻烦)*(?:查看|查询|读取|查找|看|查)(?:一下)?|(?:please )?(?:read|show|check|find) (?:the )?)""")
  private val quantity=Regex("""(?:还有多少|还剩多少|剩余多少)""")
  private val separator=Regex("""\s*(?:和|与|、|及|\band\b)\s*""")
  private val field=Regex("""^([^\d:;=?!,，。！？；、|]{2,68}?)(?:\s*[:=]\s*|\s+)([+−-]?\d{1,10}(?:[.:]\d{1,6})?(?:\s*[%°℃℉\p{L}/²³]{1,8})?)$""")
  private val simple=Regex("""[\p{L}\p{N} ._-]{2,64}""")
  private val scope=Regex("""(?:不含|除外|排除|不要|比较|相差|合计|以及|或者|并且|分别|多少个|是否|哪个|哪些|\b(?:except|not|or|compare|total|difference|which|why)\b)""")
  private fun plain(s:String)=Normalizer.normalize(s,Normalizer.Form.NFKC).lowercase().trim()
  private val spacing=Regex("""(?<=\p{IsHan})\s+(?=\p{IsHan})""")
  private fun key(s:String)=s.replace("的","").replace(spacing,"").trim()

  private fun targets(request:String):List<String>{
    val text=prefix.replace(plain(request),"").trimEnd('。','?','.')
    if(scope.containsMatchIn(text))return emptyList()
    val part=quantity.replace(text,"剩余")
    val en=part.split(" of ")
    val labels=when{
      en.size==2->en[1].split(separator).map{it+" "+en[0]}
      "的" in part && separator.containsMatchIn(part.substringBeforeLast('的'))->
        part.substringBeforeLast('的').split(separator).map{it+part.substringAfterLast('的')}
      else->part.split(separator)
    }
    val keys=labels.map(::key)
    return keys.takeIf{it.size in 1..6 && it.distinct().size==it.size && it.all(simple::matches)}.orEmpty()
  }

  data class Match(val proof:List<TaskEvidence.Claim>,val missing:List<String>)

  /** Retrieve an optional citation, never infer completion. Use an entire
   * leading field in a table of distinct keys, keeping the original claim.
   * A key embedded in a longer identifier is not the same object. */
  fun referencedRow(request:String,visible:List<TaskEvidence.Claim>):TaskEvidence.Claim? {
    if(visible.size<2 || targets(request).size!=1)return null
    val goal=plain(request)
    fun part(c:Char?)=c!=null && (c=='_' || c.isLetterOrDigit() && !c.isIdeographic())
    val rows=visible.mapNotNull{claim->
      val text=plain(claim.quote)
      val label=text.takeWhile{!it.isWhitespace()}
      if(label.length<2 || label.length==text.length || label.none(Char::isLetterOrDigit))null
      else label to claim
    }
    if(rows.size<2)return null
    return rows.singleOrNull{(label,_)->
      val index=goal.indexOf(label)
      index>=0 && !(part(label.first()) && part(goal.getOrNull(index-1))) &&
        !(part(label.last()) && part(goal.getOrNull(index+label.length)))
    }?.second
  }

  private fun Char.isIdeographic()=Character.isIdeographic(code)

  /** null leaves prose and unrecognised layouts to the model. A partial
   * match, by contrast, must not be promoted to complete by a yes vote. */
  fun inspect(request:String,visible:List<TaskEvidence.Claim>):Match? {
    val keys=targets(request)
    if(keys.isEmpty())return null
    val rows=visible.mapNotNull{c->
      val match=field.matchEntire(plain(c.quote))?:return@mapNotNull null
      key(match.groupValues[1]) to c
    }
    val hits=rows.filter{it.first in keys}
    // A shared field on a different named row can identify a gap, never
    // establish an answer. Keep prose and mixed layouts with the model.
    if(hits.isEmpty() && (rows.size!=visible.size || rows.none{(label,_)->keys.any{need->
        val suffix=label.commonSuffixWith(need)
        suffix.length>=3 && suffix.length<minOf(label.length,need.length)
      }}))return null
    val missing=keys.filter{label->hits.count{it.first==label}!=1}
    return Match(hits.map{it.second},missing)
  }
}
