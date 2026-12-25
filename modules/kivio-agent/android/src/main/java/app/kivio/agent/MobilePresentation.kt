package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Same inert data contract as phoneVisual.present. Only the local host can add tool receipts. */
internal object MobilePresentation {
  private val fence=Regex("""(?m)^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|\z)""")
  private val unsafe=Regex("""[<>\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|://|www\.""",RegexOption.IGNORE_CASE)
  private fun JSONObject.string(key:String,limit:Int,optional:Boolean=false):String {
    if(optional && isNull(key))return ""
    val text=get(key) as String
    require((optional || text.isNotBlank()) && text.length<=limit && !unsafe.containsMatchIn(text))
    return text
  }

  data class Item(val label:String,val value:Number?=null,val detail:String="",val unit:String="")
  data class Visual(val type:String,val title:String,val items:List<Item>,val unit:String="",
                    val axis:String="",val metric:String="",val table:Boolean=false,
                    val base:Int=0,val count:Int=0) {
    fun quantity(item:Item,servings:Int):String {
      val n=servings.takeIf{it in 1..99}?:count
      val total=Math.round(requireNotNull(item.value).toDouble()*1000)*n
      val milli=Math.round(total.toDouble()/base)
      val value=java.math.BigDecimal.valueOf(milli,3).stripTrailingZeros().toPlainString()
      return when { milli==0L->"＜0.001"; total%base!=0L->"≈$value"; else->value }
    }
    val numeric get()=type=="line" || type=="bar"
    val focus get()=if(type=="line")items.lastIndex else items.indices.maxByOrNull{number(it)}?:0
    fun number(i:Int)=items[i].value?.toDouble()?:0.0
    fun format(amount:String,measure:String=unit,compact:Boolean=false):String {
      val u=measure.trim()
      if(u.isEmpty() || amount=="—")return amount
      if(u.length==1 && u.first() in "￥¥$€£"){
        val sign=amount.take(1).takeIf{it=="-" || it=="+"}.orEmpty()
        return sign+u+amount.drop(sign.length)
      }
      return amount+(if(compact || u.first() in "%‰°℃")"" else " ")+u
    }
    fun label(i:Int)=format(items[i].value.toString())
    fun difference(i:Int):String {
      if(i==0)return "—"
      val a=items[i].value!!.toString().toBigDecimal()
      val b=items[i-1].value!!.toString().toBigDecimal()
      val d=(a-b).stripTrailingZeros()
      val amount=d.toPlainString().takeIf{it.length<=40}?:d.toString()
      return (if(d.signum()>0)"+" else "")+amount
    }
    fun describe(marked:Set<Int>,servings:Int=0):String {
      if(type=="recipe"){
        val n=servings.takeIf{it in 1..99}?:count
        val header=title+" · $n "+unit+if(n==base)"" else "（原配方 $base $unit）"
        return items.joinToString("\n",prefix=header+"\n"){it.label+"  "+quantity(it,n)+" "+it.unit}
      }
      return items.mapIndexed{i,item->
      if(numeric)item.label+"  "+format(item.value.toString(),compact=true) else{
        val prefix=when {type=="timeline"->"";i in marked->"☑ ";else->"☐ "}
        prefix+item.label+if(item.detail.isEmpty())"" else "  "+item.detail
      }
    }.joinToString("\n",prefix=title+"\n")
    }
  }
  data class Result(val body:String,val chart:Visual?=null,val suffix:String=""){
    fun plain(done:Set<Int>,servings:Int=0)=listOf(body,chart?.describe(done,servings).orEmpty(),suffix).filter{it.isNotBlank()}.joinToString("\n\n")
  }
  fun marks(items:JSONArray?)=if(items==null)emptySet() else
    (0 until minOf(10,items.length())).map{items.optInt(it,-1)}.filter{it in 0..9}.toSet()
  fun plain(raw:String,marked:JSONArray?=null,servings:Int=0)=present(raw).plain(marks(marked),servings)
  fun live(raw:String)=render(raw,true)
  fun present(raw:String)=render(raw,false)

  // Examples inside real code belong to the enclosing fence, including longer
  // markers and tilde fences. Only an isolated, top-level kivio tag is special.
  private fun MatchResult.closes(marker:String)=
    groupValues[1].startsWith(marker) && groupValues[2].isBlank()
  private fun opening(raw:String):MatchResult? {
    if(!raw.contains("kivio",ignoreCase=true))return null
    var outer:String?=null
    for(line in fence.findAll(raw)){
      if(outer!=null){
        if(line.closes(outer))outer=null
      }else if(line.groupValues[2].trim().equals("kivio",ignoreCase=true))return line
      else outer=line.groupValues[1]
    }
    return null
  }

  // A provider can omit the closing fence or emit it *after* the answer.
  // Locate the first complete object before asking JSONObject to decode it.
  private fun objectEnd(raw:String):Int? {
    var depth=0
    var quoted=false
    var escaped=false
    for(i in raw.indices){
      val c=raw[i]
      if(quoted){
        if(c=='\n' || c=='\r')return null
        if(escaped)escaped=false else if(c=='\\')escaped=true else if(c=='"')quoted=false
      }else{
        if(depth==0 && c.isWhitespace())continue
        if(depth==0 && c!='{')return null
        when(c){
          '"'->quoted=true
          '{','['->if(++depth>16)return null
          '}',']'->if(--depth==0)return if(c=='}')i+1 else null
        }
      }
    }
    return null
  }

  private val inlineClose=Regex("""^[ \t]*(`{3,}|~{3,})[ \t]*(?:\r?\n|\z)""")
  private fun afterObject(tail:String,marker:String,streaming:Boolean):String? {
    val inline=inlineClose.find(tail)
    if(inline!=null && inline.groupValues[1].startsWith(marker))return tail.substring(inline.range.last+1).trim()
    if(streaming && marker.startsWith(tail.trim()))return ""
    val start=tail.trimStart(' ','\t')
    if(start.isNotBlank() && !start.startsWith("\n") && !start.startsWith("\r\n"))return null
    val line=fence.find(tail)?:return tail.trim()
    // A subsequent language-tagged fence owns its closing marker. Never strip
    // a matching sequence from the prose or from the body of a real example.
    if(!line.closes(marker))return tail.trim()
    // An even number of consecutive bare fences is already paired code.
    // An odd number starts with our delayed closer.
    if(fence.findAll(tail).takeWhile{it.closes(marker)}.count()%2==0)return tail.trim()
    val at=line.range.first
    return tail.removeRange(at,at+line.value.trimEnd('\r','\n').length).trim()
  }

  // For a truncated object, keep JSON properties and continued rows inert.
  private val prose=Regex("""\r?\n(?:[ \t]*\r?\n[ \t]*(?=[^\s",{}\[\]]|[{\[][^"\s])|""" +
    """(?= {0,3}(?:#{1,6}\s|\*\*|[-+*>]\s|\[[^\]\r\n]+]\(|(?!true\b|false\b|null\b|[\p{L}\w.-]+[ \t]*:)\p{L})))""")
  private fun paragraphs(vararg parts:String)=parts.filter{it.isNotBlank()}.joinToString("\n\n")
  private fun render(raw:String,streaming:Boolean):Result {
    val open=opening(raw)?:return Result(raw)
    val before=raw.substring(0,open.range.first).trimEnd()
    val first=open.range.last+1
    val marker=open.groupValues[1]
    val rest=raw.substring(first)
    val end=objectEnd(rest)
    var after=end?.let{afterObject(rest.substring(it),marker,streaming)}
    var payload=end?.let{rest.substring(0,it)}.orEmpty()
    if(after==null){
      val next=fence.find(rest)
      val split=prose.find(rest)?.range?.first
      if(split==null || (next!=null && next.range.first<=split)){
        if(streaming && next==null && rest.length<=6100)return Result(before.ifBlank{"正在整理结果…"})
        return Result(raw)
      }
      payload=rest.substring(0,split)
      after=afterObject(rest.substring(split),marker,streaming).orEmpty()
    }
    if(opening(after)!=null)return Result(raw)
    // Android JSONObject accepts trailing tokens. Never promote an object
    // from the middle of a malformed payload, even if prose was recovered.
    if(end==payload.length && payload.length<=6100){
      val rendered=runCatching {
        val view=JSONObject(payload)
        if(view.opt("type")=="table")Result(paragraphs(before,table(view),after))
        else Result(before,card(view),after)
      }.getOrNull()
      if(rendered!=null)return rendered
    }
    // Invalid JSON stays inert in its own code block. Never copy arbitrary
    // fields into the trusted source list, rich actions or display controls.
    if(after.isEmpty())return Result(raw)
    val isolated=raw.substring(open.range.first,first).trimStart()+payload+"\n"+marker
    return Result(paragraphs(before,isolated,after))
  }

  private val tableMarkup=Regex("""[|`]|\]\s*\(""")
  private fun table(view:JSONObject):String {
    val cols=if(view.has("columns"))"columns" else "headers"
    val data=if(view.has("rows"))"rows" else "items"
    val fields=setOf("title","type",cols,data)
    require(view.keys().asSequence().all{it in fields})
    val headers=view.getJSONArray(cols)
    val rows=view.getJSONArray(data)
    val width=headers.length()
    require(width in 2..12 && rows.length() in 1..58)
    fun label(text:String):String {
      require(text.length<=160 && !unsafe.containsMatchIn(text) && !tableMarkup.containsMatchIn(text))
      return text.trim()
    }
    fun cell(value:Any):String=when(value){
      is String->label(value)
      is Boolean->value.toString()
      is Number->{
        require(kotlin.math.abs(value.toDouble())<=9007199254740991.0)
        JSONObject.numberToString(value)
      }
      JSONObject.NULL->""
      else->error("Invalid cell")
    }
    fun line(values:List<String>)=values.joinToString(" | ","| "," |")
    val title=if(view.has("title"))"**"+label(view.string("title",64))+"**" else ""
    val lines=mutableListOf(line(List(width){label(headers.get(it) as String).also{require(it.isNotEmpty())}}),
      line(List(width){"---"}))
    for(i in 0 until rows.length()){
      val row=rows.getJSONArray(i)
      require(row.length()==width)
      lines+=line(List(width){cell(row.get(it))})
    }
    return paragraphs(title,lines.joinToString("\n"))
  }

  private fun JSONObject.portions(key:String):Int {
    val number=get(key) as Number
    val n=number.toInt()
    require(n in 1..99 && n.toDouble()==number.toDouble())
    return n
  }
  private fun row(data:Any,type:String):JSONObject {
    if(data is JSONObject)return data
    val arr=data as JSONArray
    val item=JSONObject().put("label",arr.get(0))
    when(type){
      "recipe"->{require(arr.length()==3);item.put("value",arr.get(1)).put("unit",arr.get(2))}
      "line","bar"->{require(arr.length()==2);item.put("value",arr.get(1))}
      else->{require(arr.length() in 1..2);if(arr.length()==2)item.put("detail",arr.get(1))}
    }
    return item
  }
  private fun card(view:JSONObject):Visual {
      val type=view.string("type",12)
      val numeric=type in setOf("line","bar")
      val recipe=type=="recipe"
      require(numeric || recipe || type in setOf("timeline","checklist"))
      val fields=when{
        numeric -> setOf("type","title","unit","items","axis","metric","view")
        recipe -> setOf("type","title","unit","items","base","count")
        else -> setOf("type","title","unit","items")
      }
      require(view.keys().asSequence().all{it in fields})
      val base=if(recipe)view.portions("base") else 0
      val count=if(recipe && view.has("count"))view.portions("count") else base
      val unit=if(recipe){if(!view.has("unit") || view.isNull("unit"))"份" else view.string("unit",6)}
        else view.string("unit",14,true)
      val mode=view.string("view",6,true)
      require(mode in setOf("","chart","table") && (numeric || recipe || unit.isEmpty()))
      val items=view.getJSONArray("items")
      require(items.length() in 2..10)
      val labels=mutableSetOf<String>()
      val allowed=when {
        recipe->setOf("label","value","unit")
        numeric->setOf("label","value")
        else->setOf("label","detail")
      }
      val rows=List(items.length()){i->
        val item=row(items.get(i),type)
        require(item.keys().asSequence().all{it in allowed})
        val label=item.string("label",40)
        require(labels.add(label.trim()))
        if(numeric || recipe){
          val value=item.get("value") as Number
          require(kotlin.math.abs(value.toDouble())<=9007199254740991.0)
          val decimal=value.toString().toBigDecimal()
          require(decimal.scale() in -324..350 && decimal.precision()<=40)
          if(recipe){
            require(value.toDouble() in 0.001..1_000_000.0 && decimal.stripTrailingZeros().scale()<=3)
            Item(label,value,unit=item.string("unit",10))
          }else Item(label,value)
        }else Item(label,detail=item.string("detail",160,true))
      }
      return Visual(type,view.string("title",64),rows,unit,
        view.string("axis",12,true),view.string("metric",14,true),mode=="table",base,count)
  }
}
