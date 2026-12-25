package app.kivio.agent

import java.time.DateTimeException
import java.time.LocalDate
import java.time.Month
import org.json.JSONArray
import org.json.JSONObject

/** A local projection of an already checked reply, never a source of evidence.
 * The host owns task verification, the numbers skill switch and the raw reply. */
internal object ReadingPresentation {
  private val relative=mapOf("昨天" to -1,"昨日" to -1,"yesterday" to -1,"今天" to 0,"今日" to 0,
    "today" to 0,"明天" to 1,"明日" to 1,"tomorrow" to 1,"后天" to 2)
  private val months=Month.values().flatMap{m->listOf(m.name,m.name.take(3)).map{it.lowercase() to m.value}}.toMap()
  private val month="(?:"+months.keys.joinToString("|")+")"
  private val day=relative.keys.joinToString("|")+
    """|(?:\d{4} *年 *)?\d{1,2} *月 *\d{1,2} *[日号]|\d{4}-\d{2}-\d{2}""" +
    """|(?:$month +\d{1,2}|\d{1,2} +$month)(?:,? +\d{4})?(?![a-z\d])"""
  private val clock=Regex(
    """(?<![\d.a-z])(?<!\d[:：])(?:($day) *[,，]? *(?:at +)?)?""" +
    """(?:(凌晨|早上|上午|中午|下午|傍晚|晚上|晚) *)?(\d{1,2}) *(?:""" +
    """[:：] *(\d{2})(?!\d)(?: *([ap])\.?m\.?(?![a-z]))?|""" +
    """[点时](?: *(\d{1,2}) *分)?|([ap])\.?m\.?(?![a-z]))""",RegexOption.IGNORE_CASE)
  private val digits=Regex("""[0-9]+""")
  private val spaces=Regex("""[\p{Zs}\t]+""")
  // Keep units case-sensitive (mW and MW, Mb and MB). Arbitrary words from
  // the screen cannot become identifiers in a later model's readings menu.
  private const val unit="""(?:°(?: *[CcFf])?|[%％‰℃℉度]|USD|CNY|EUR|GBP|JPY|""" +
    """(?:[kMGTP]i?|[mcdnuµμ])?(?:Wh|Hz|Pa|bit|bps|g|m[²³]?|s|W|A|V|L|B|b|J)|""" +
    """min|h|bpm|rpm|dB|mmHg|mph|mi|ft|lb|[亿万]?[元人]|次|件|个|杯|台|套|份|步|公里|千克|克|米|秒|分钟|小时)""" +
    """(?:/(?:min|[smh]|人|杯|次|件|秒|小时|天|月|年))?(?![a-zA-Z0-9/²³])"""
  private val amount=Regex("""^ *(?:(?:[：:，,=·≈]|为|是|约|is|at) *){0,2}([+\-−]?[0-9]{1,6}(?:\.[0-9]{1,4})?) *($unit)""")
  private const val current="""(?:当前|now|current)"""
  private val qualifier=Regex("""^ *(?:[：:，,] *)?(?:（ *$current *）|\( *$current *\)|$current(?![a-z]))""",RegexOption.IGNORE_CASE)
  private val seconds=Regex("""^[:：]\d""")
  private val listJoin=Regex(""" *(?:[,，、] *(?:(?:and|和|及|与) *)?|(?:and|和|及|与) *)""",RegexOption.IGNORE_CASE)
  private val other=Regex("""\d *$unit""")
  private val heading=Regex("""(?<![\da-z])($day) *(?:[:：] *|[:：]? *\r?\n *[-•]? *)""" +
    """(?=(?:凌晨|早上|上午|中午|下午|傍晚|晚上|晚)? *\d{1,2} *(?:[:：点时]|[ap]m))""",RegexOption.IGNORE_CASE)
  private val lineJoin=Regex(""" *\r?\n *[-•]? *""")
  private val update=Regex("""(?:更新(?:时间|于)?|updated(?: at)?) *[:：]? *$""",RegexOption.IGNORE_CASE)
  private val updateEnd=Regex(""" *[）)]? *[,，;；。:：]? *(?:\r?\n *[-•]? *)?""")
  private val conversion=Regex(""" *[,，。;；]? *单位(?:均)?为 *(华氏度|摄氏度) *[（(] *(?:约等于|约合|折合|相当于) *([^()（）]+)[）)] *[。.]? *""")
  private val converted=Regex(""" *([+\-−]?\d{1,6}(?:\.\d{1,4})?) *(℃|℉|°[FC]) *""")
  private val unsafe=Regex("""```|~~~|[<>\u0000\u202a-\u202e\u2066-\u2069|]|://""")

  private data class Time(val basis:String,val minute:Long)
  private fun time(stamp:MatchResult,dayLabel:String):Time? {
    val v=stamp.groupValues
    val date=dayLabel.lowercase()
    var hour=v[3].toIntOrNull()?:return null
    val minute=(v[4]+v[6]).toIntOrNull()?:0
    val period=(v[2]+v[5]+v[7]).lowercase()
    if(hour>23 || minute>59 || period.isNotEmpty() && hour !in 1..12)return null
    hour=when(period){
      ""->hour
      "凌晨","a"->hour%12
      "早上","上午"->if(hour==12)return null else hour
      "中午"->when(hour){11,12->hour;1,2->hour+12;else->return null}
      "下午","傍晚","晚上","晚"->if(hour==12)return null else hour+12
      "p"->hour%12+12
      else->return null
    }
    val at=hour*60L+minute
    if(date.isEmpty())return Time("clock",at)
    relative[date]?.let{return Time("relative",it*1440L+at)}
    val values=digits.findAll(date).map{it.value.toInt()}.toList()
    val named=date.split(' ').firstNotNullOfOrNull{months[it.trimEnd(',')]}
    if(values.isEmpty() || named==null && values.size<2)return null
    val year=if(named!=null)values.getOrNull(1) else values.first().takeIf{values.size==3}
    val m=named?:values[values.lastIndex-1]
    val d=if(named!=null)values.first() else values.last()
    // A month/day label has no implied current year. Only compare it to
    // another month/day in the same order, including a possible leap day.
    val calendar=try{LocalDate.of(year?:2000,m,d)}catch(_:DateTimeException){return null}
    return Time(if(year==null)"month" else "date",calendar.toEpochDay()*1440L+at)
  }

  // An explicit conversion footer is safe to omit only if every original
  // value agrees, in order, at the precision printed by the author.
  private fun originals(rows:List<List<String>>,footer:MatchResult):List<List<String>> {
    val fahrenheit=footer.groupValues[1]=="华氏度"
    val source=if(fahrenheit)"°F" else "°C"
    val destination=if(fahrenheit)"°C" else "°F"
    val parts=footer.groupValues[2].split('、',',','，')
    if(parts.size!=rows.size || rows.first()[2] !in listOf("°","度",source,if(fahrenheit)"℉" else "℃"))return emptyList()
    for((i,part) in parts.withIndex()){
      val v=converted.matchEntire(part)?.groupValues?:return emptyList()
      if(v[2]!=destination && v[2]!=(if(fahrenheit)"℃" else "℉"))return emptyList()
      val original=rows[i][1].toDouble()
      val expected=if(fahrenheit)(original-32)*5/9 else original*9/5+32
      val shown=v[1].replace('−','-').toBigDecimal()
      if(kotlin.math.abs(shown.toDouble()-expected)>shown.ulp().toDouble()/2+1e-9)return emptyList()
    }
    return rows.map{listOf(it[0],it[1],source)}
  }

  /** Each entry is [time label, signed decimal, unit]. Preserve the original
   * order and date, and reject the entire series if any slot is ambiguous. */
  fun points(report:String):List<List<String>> {
    if(report.length !in 1..1800 || unsafe.containsMatchIn(report))return emptyList()
    val headings=mutableSetOf<Int>()
    var removed=0
    val text=heading.replace(spaces.replace(report.replace("**"," ")," ")) {
      headings.add(it.range.first-removed)
      val label=it.groupValues[1]+" "
      removed+=it.value.length-label.length
      label
    }
    val slots=clock.findAll(text).take(22).toList()
    if(slots.size !in 1..21)return emptyList()
    val rows=mutableListOf<List<String>>()
    var previous:Time?=null
    var hasCurrent=false
    var sharedDate=""
    var underHeading=false
    var i=0
    val first=slots.first()
    if(slots.size>1 && update.containsMatchIn(text.take(first.range.first))){
      val between=text.substring(first.range.last+1,slots[1].range.first)
      if(time(first,first.groupValues[1])==null || between.isBlank() || !updateEnd.matches(between))return emptyList()
      i++
    }
    while(i<slots.size){
      if(rows.size>=10)return emptyList()
      val stamp=slots[i++]
      val explicit=stamp.groupValues[1]
      if(explicit.isNotEmpty())underHeading=stamp.range.first in headings
      val date=explicit.ifEmpty{sharedDate}
      val now=time(stamp,date)?:return emptyList()
      if(previous!=null && (now.basis!=previous.basis || now.minute<=previous.minute))return emptyList()
      var start=stamp.range.last+1
      // Two clock notations for one slot, e.g. 16:00 (4 pm). Never
      // collapse a different date, a conflicting time or a second value.
      val alias=slots.getOrNull(i)
      if(alias!=null){
        val open=text.substring(start,alias.range.first).trim()
        if(open=="（" || open=="("){
          if(alias.groupValues[1].isNotEmpty() || time(alias,"")!=time(stamp,""))return emptyList()
          start=alias.range.last+1
          while(text.getOrNull(start)==' ')start++
          if(text.getOrNull(start)!=(if(open=="（")'）' else ')'))return emptyList()
          start++
          i++
        }
      }
      val tail=text.substring(start,slots.getOrNull(i)?.range?.first?:text.length)
      if(stamp.groupValues[4].isNotEmpty() && seconds.containsMatchIn(tail))return emptyList()
      val mark=qualifier.find(tail)?.value.orEmpty()
      if(mark.isNotEmpty()){
        if(hasCurrent)return emptyList()
        hasCurrent=true
      }
      val value=tail.drop(mark.length)
      val reading=amount.find(value)?:return emptyList()
      val rest=value.substring(reading.range.last+1)
      val footer=if(i==slots.size)conversion.matchEntire(rest.trimEnd()) else null
      if(footer==null && other.containsMatchIn(rest))return emptyList()
      // Carry a date across adjacent list items only. A sentence or a
      // new clause needs its own date, and a clock rollback never adds a day.
      sharedDate=if(listJoin.matches(rest) || underHeading && lineJoin.matches(rest))date else ""
      val prefix=if(explicit.isEmpty() && date.isNotEmpty())"$date " else ""
      val label=(prefix+stamp.value+mark).trim()
      val number=reading.groupValues[1].replace('−','-')
      val measure=reading.groupValues[2].replace(" ","").replace('％','%')
      if(label.length>40 || rows.isNotEmpty() && rows.first()[2]!=measure)return emptyList()
      rows.add(listOf(label,number,measure))
      if(footer!=null)return originals(rows,footer)
      previous=now
    }
    return rows
  }

  fun enrich(report:String,english:Boolean):String {
    val rows=points(report)
    if(rows.size<2)return report
    val chart=JSONObject().put("type","line").put("title",if(english)"Readings by time" else "分时读数")
      .put("axis",if(english)"Time" else "时刻").put("metric",if(english)"Reading" else "读数")
      .put("unit",rows.first()[2]).put("items",JSONArray(rows.map{JSONArray().put(it[0]).put(it[1].toDouble())}))
    return report+"\n\n```kivio\n"+chart+"\n```"
  }
}
