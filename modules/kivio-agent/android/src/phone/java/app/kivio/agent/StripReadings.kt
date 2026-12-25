package app.kivio.agent

import java.text.Normalizer
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/** A bounded set of original, independently rechecked callouts. Lives for
 * one ordinary read on one strip, never a memory, selector or action permit. */
internal class StripReadings(private val elapsed:()->Long={System.nanoTime()/1_000_000L}){
  data class Review(val step:Int,val goal:String,val verified:Boolean,val unstructured:Set<Int>?=null)
  private data class Scope(val app:String,val window:Int,val viewport:List<Int>,val headings:Set<String>,
    val tabs:Set<String>,val selected:Set<Int>,val key:String,val bounds:String,val step:Int,val goal:String)
  private data class Tip(val time:Int,val value:String,val unit:String,val line:String)
  private data class Record(val tip:Tip,val x:Int,val at:Long)
  private data class Surface(val scope:Scope,val drawing:ScrollRegion.Drawing)
  private data class Candidate(val area:Int,val surface:Surface,val tip:Tip?)
  private var current:Candidate?=null
  private var expected:ScrollRegion.Drawing?=null
  private var wanted=emptyMap<Int,String>()
  private var pending:Record?=null
  private val saved=linkedMapOf<Int,Record>()
  private var confirmed=false
  private var gap=false
  private var incomplete:Review?=null
  private val columns=NativeColumns()
  @Synchronized fun discard(){
    columns.pending=emptyMap()
    columns.settling=null
    pending=null
    confirmed=false
  }
  @Synchronized fun clear(){
    columns.clear()
    current=null
    expected=null
    pending=null
    wanted=emptyMap()
    saved.clear()
    confirmed=false
    gap=false
    incomplete=null
  }

  private fun surface(page:ObservedPage,key:String,bounds:String,step:Int,goal:String):Surface?{
    if(!VisibleNavigation.horizontalRead(page) || ScreenPrivacy.shouldHideImage(page) ||
       page.searchFeedback!=SearchFeedback.UNKNOWN || page.nodes.none{it.horizontalScroll &&
        it.role=="HorizontalScrollView" && it.key==key && it.bounds==bounds && it.navigationSafe(page.app)})return null
    val drawing=page.nativeStrips.singleOrNull{it.key==key && it.bounds==bounds}?.drawing?.takeIf{it.reliable}?:return null
    val selected=page.nodes.filter{it.selected}.mapTo(mutableSetOf()){it.copy(id=0).hashCode()}
    return Surface(Scope(page.app,page.window,page.viewport,page.headings,page.selectedTabs,selected,
      key,bounds,step,goal),drawing)
  }
  private fun surface(page:ObservedPage,scope:Scope)=surface(page,scope.key,scope.bounds,scope.step,scope.goal)
  private fun expire(){saved.entries.removeAll{elapsed()-it.value.at !in 0..120_000L}}

  // Only activate on an explicit list of points and a self-contained,
  // unambiguous measurement on this canvas. Other read tasks keep their
  // normal evidence protocol, including ranges and single readings.
  @Synchronized fun prepare(state:JSONObject,page:ObservedPage,reading:ScreenReading?,appIndex:Int){
    confirmed=false
    incomplete=null
    pending=null
    val areas=state.optJSONArray("scrollAreas")?:return clear()
    val requirements=state.optJSONArray("requirements")?:return clear()
    val item=(0 until requirements.length()).map{requirements.getJSONObject(it)}
      .firstOrNull{it.optInt("app")==appIndex && !it.optBoolean("checked")}?:return clear()
    if(item.optBoolean("openOnly") || item.optBoolean("postBody") || item.has("resolvedTarget") ||
       reading?.privateImage==true)return clear()
    val step=item.optInt("step")
    val goal=item.optString("goal")
    val planned=targets(goal)
    // A lone requirement can abbreviate or rephrase the user's list.
    // Neither its punctuation nor a partial plan may drop requested points.
    val original=if(requirements.length()==1)targets(state.optString("goal")) else null
    val targets=when{
      original!=null && (planned==null || original.keys.containsAll(planned.keys))->original
      else->planned?:return clear()
    }
    if(columns.prepare(page,areas,step,goal,targets,state)){
      current=null
      saved.clear()
      expected=null
      return
    }
    columns.clear()
    val old=current?.surface?.scope
    val options=(0 until areas.length()).mapNotNull{i->
      val area=areas.getJSONObject(i)
      if(!area.optBoolean("noNativeText") || area.optString("axis")!="x")return@mapNotNull null
      val node=page.nodes.singleOrNull{it.id==area.getJSONArray("ids").optInt(0)}?:return@mapNotNull null
      val here=surface(page,node.key,node.bounds,step,goal)?:return@mapNotNull null
      val tips=reading?.let{ScrollRegion.callouts(page,node,it).mapNotNull{row->tip(row.text)}}.orEmpty()
      if(tips.size!=1 && old!=here.scope)return@mapNotNull null
      Candidate(i+1,here,tips.singleOrNull())
    }
    val candidate=options.singleOrNull()
    if(candidate==null){
      // Losing a column clears evidence, not the request. An unverified
      // series must not fall through to the ordinary single-quote check.
      clear()
      if(VisibleNavigation.horizontalRead(page) && !ScreenPrivacy.shouldHideImage(page) &&
          (0 until areas.length()).any{areas.getJSONObject(it).optString("axis")=="x"}){
        incomplete=Review(step,goal,false,targets.keys)
        AgentTiming.COLUMN_UNBOUND.mark()
        state.put("stillNeeded",JSONArray(targets.values))
      }
      return
    }
    val drawing=candidate.surface.drawing
    val last=expected
    if(candidate.surface.scope!=old || last!=null && (last.width!=drawing.width || last.height!=drawing.height ||
       abs(last.x-drawing.x)>maxOf(6,drawing.width/24)))clear()
    current=candidate
    expected=drawing
    wanted=targets
    expire()
    val now=candidate.tip
    if(now!=null){
      // Never fall back to an earlier value when the current callout disagrees.
      val prior=saved[now.time]
      if(prior!=null && (prior.tip!=now || abs(prior.x-drawing.x)>maxOf(6,drawing.width/24)) ||
          saved.values.any{it.tip.unit!=now.unit || it.tip.time!=now.time && abs(it.x-drawing.x)<6})
        saved.clear()
    }
    val previous=saved.filterKeys{it!=now?.time}
    val missing=wanted.filterKeys{it !in previous && it!=now?.time}.values
    state.put("pointReadings",JSONObject().put("area",candidate.area).put("step",step)
      .put("current",now?.line).put("previous",JSONArray(previous.values.map{it.tip.line}))
      .put("missing",JSONArray(missing)).apply{if(gap)put("recheck",true)})
  }

  @Synchronized fun needsFrame(d:Decision)=d.type in setOf("done","scroll") && current?.tip?.time in wanted.keys
  @Synchronized fun active()=current!=null || columns.view!=null || incomplete!=null
  @Synchronized fun confirm(unchanged:Boolean){confirmed=unchanged}

  // Called only after the existing screen-source and permission checks.
  // The old and new native views must still refer to this exact position.
  @Synchronized fun review(before:ObservedPage,now:ObservedPage,d:Decision):Review?{
    columns.view?.let{return columns.review(it,before,now,d)}
    val candidate=current?:return incomplete
    val view=candidate.surface
    val scope=view.scope
    val rejected=Review(scope.step,scope.goal,false)
    if(!now.sameReadSurface(before) || surface(before,scope)!=view || surface(now,scope)!=view){
      clear()
      return rejected
    }
    expire()
    val observed=candidate.tip
    val record=if(confirmed && observed!=null && observed.time in wanted)
      Record(observed,view.drawing.x,elapsed()) else null
    confirmed=false
    if(d.type=="scroll"){
      val target=before.nodes.singleOrNull{it.id==d.id && it.horizontalScroll}
      if(target?.key==scope.key && target.bounds==scope.bounds)pending=record
      return rejected
    }
    if(d.type!="done")return rejected
    // A visible target needs a fresh check. An unrelated tick (or no
    // bubble) does not invalidate points verified during earlier moves.
    val all=if(record==null)saved else saved+(record.tip.time to record)
    val lines=all.values.map{TaskEvidence.Claim(scope.step,it.tip.line)}
    val checks=d.checks.filter{it.step==scope.step}
    val matched=(record!=null || observed?.time !in wanted) && all.keys==wanted.keys &&
      checks.size==lines.size && checks.toSet()==lines.toSet() && agrees(d.value,all)
    if(matched && record!=null)save(record)
    gap=!matched
    return Review(scope.step,scope.goal,matched)
  }

  // A proposed scroll or a second model call alone cannot preserve a row.
  @Synchronized fun moved(before:ObservedPage,step:Decision,after:ObservedPage){
    columns.view?.let{return columns.moved(it,before,step,after)}
    val old=current?.surface?:return
    val scope=old.scope
    val node=before.nodes.singleOrNull{it.id==step.id && it.horizontalScroll}
    val fresh=surface(after,scope)
    if(step.type!="scroll" || node?.key!=scope.key || node.bounds!=scope.bounds ||
       surface(before,scope)!=old || fresh?.scope!=scope ||
       !ScrollRegion.detectMove(before,after,node))return clear()
    expected=fresh.drawing
    pending?.let(::save)
    pending=null
    confirmed=false
  }
  private fun save(record:Record){
    saved[record.tip.time]=record
  }
  private fun agrees(answer:String,records:Map<Int,Record>):Boolean{
    val text=normalized(answer)
    val times=clock.findAll(text).toList()
    if(times.size!=wanted.size || times.map{clockMinute(it.value)}.toSet()!=wanted.keys)return false
    return times.withIndex().all{(i,found)->
      val tail=text.substring(found.range.last+1,times.getOrNull(i+1)?.range?.first?:text.length)
      val value=measure.findAll(tail).singleOrNull()?:return@all false
      amount(value)==records[clockMinute(found.value)]?.tip?.value
    }
  }

  // A native column may expose several values, e.g. a quantity and a
  // percentage. Preserve the literal labels. Never pick a metric for the
  // model, combine separate columns or derive a reading from a gesture.
  private data class Column(val label:String,val values:List<String>,val at:Long,val current:Boolean,val cells:List<String>)
  private data class Table(val scope:Scope,val entries:Map<Int,Column>,val role:String,val anchors:List<Control>){
    // The first scroll receipt can precede the final, stationary frame.
    // Require a contiguous overlap in the dispatched direction, including
    // every value and ancillary label. Never learn a new point in transit.
    fun settlesAt(next:Table,direction:String?):Boolean{
      if(direction==null || scope!=next.scope || role!=next.role || anchors!=next.anchors)return false
      val a=entries.keys.toList()
      val b=next.entries.keys.toList()
      val common=a.filter{it in next.entries}
      if(common.size<2 || common.any{entries[it]!=next.entries[it]})return false
      return when(direction){
        "right"->a.takeLast(common.size)==common && b.take(common.size)==common
        "left"->a.take(common.size)==common && b.takeLast(common.size)==common
        else->false
      }
    }
  }
  private inner class NativeColumns {
    var view:Table?=null
    var pending=emptyMap<Int,Column>()
    var settling:String?=null
    private var previous=emptyMap<Int,Column>()
    private var required=emptyMap<Int,String>()
    private var observed:OffsetDateTime?=null
    private var allowCurrent=false
    private var direct=false
    fun clear(){
      view=null
      settling=null
      pending=emptyMap()
      previous=emptyMap()
      required=emptyMap()
      observed=null
      allowCurrent=false
      direct=false
    }
    private fun observe(page:ObservedPage,node:Control,step:Int,goal:String):Table?{
      if(!node.horizontalScroll || !node.navigationSafe(page.app) || ScreenPrivacy.shouldHideImage(page) ||
          page.searchFeedback!=SearchFeedback.UNKNOWN || !VisibleNavigation.horizontalRead(page))return null
      val rows=linkedMapOf<Int,Column>()
      val groups=ScrollRegion.columns(page,node,completeOnly=true)
      val labels=groups.map{group->group.singleOrNull{clockMinute(it)!=null || currentLabel.matches(normalized(it))}}
      val minutes=labels.map{it?.let(::clockMinute)}
      val values=groups.mapIndexed{i,group->group.filter{it!=labels[i] && measure.matches(normalized(it))}}
      for(i in groups.indices){
        val label=labels[i]?:continue
        if(values[i].isEmpty())continue
        // A current value is an observation, not a forecast at the top
        // of the hour. Bind only a complete edge column with two adjacent
        // hourly ticks consistent with the phone's own observation time.
        val now=observed?.takeIf{stamp->
          val hour=stamp.hour*60
          val stride=if(i==0)1 else -1
          allowCurrent && minutes[i]==null && (i==0 || i==groups.lastIndex) && hour !in minutes &&
            (1..2).all{n->
              val tick=i+n*stride
              minutes.getOrNull(tick)==(hour+60*n)%1440 && values[tick].isNotEmpty()
            } && currentAllowed(goal,hour,stamp)
        }
        val at=minutes[i]?:now?.hour?.times(60)?:continue
        if(at in rows)return null
        rows[at]=Column(label,values[i],0,now!=null,groups[i])
      }
      if(rows.size<2)return null
      val selected=page.nodes.filter{it.selected}.mapTo(mutableSetOf()){it.copy(id=0).hashCode()}
      return Table(Scope(page.app,page.window,page.viewport,page.headings,page.selectedTabs,selected,
        node.key,node.bounds,step,goal),rows,node.role,page.readAnchors())
    }
    private fun observe(page:ObservedPage,s:Scope):Table?{
      val node=page.nodes.firstOrNull{it.horizontalScroll && it.key==s.key && it.bounds==s.bounds}?:return null
      return observe(page,node,s.step,s.goal)?.takeIf{it.scope==s}
    }
    fun prepare(page:ObservedPage,areas:JSONArray,step:Int,goal:String,targets:Map<Int,String>,state:JSONObject):Boolean{
      val stamp=state.optJSONObject("clock")?.optString("now")?.let{runCatching{OffsetDateTime.parse(it)}.getOrNull()}
      val raw=if(state.optJSONArray("requirements")?.length()==1)state.optString("goal") else ""
      val allowed=stamp!=null && currentAllowed(raw,stamp.hour*60,stamp)
      if(observed?.truncatedTo(ChronoUnit.HOURS)!=stamp?.truncatedTo(ChronoUnit.HOURS) || allowed!=allowCurrent)clear()
      allowCurrent=allowed
      // Keep the actual observation time when the current label has
      // left the viewport. A later model turn cannot retime that value.
      if(previous.values.none{it.current})observed=stamp
      val options=(0 until areas.length()).mapNotNull{i->
        val area=areas.getJSONObject(i)
        if(area.optString("axis")!="x")return@mapNotNull null
        val id=area.getJSONArray("ids").optInt(0)
        val node=page.nodes.singleOrNull{it.id==id}?:return@mapNotNull null
        observe(page,node,step,goal)?.let{i to it}
      }
      val (index,table)=options.singleOrNull()?:options.singleOrNull{it.second.scope==view?.scope}?:return false
      if(required!=targets || view!=table && view?.settlesAt(table,settling)!=true)previous=emptyMap()
      settling=null
      required=targets
      view=table
      pending=emptyMap()
      previous=previous.filterValues{elapsed()-it.at in 0..120_000L}.filterKeys{it !in table.entries}
      val visible=previous+table.entries
      val readings=JSONArray()
      val missing=JSONArray()
      val report=JSONObject().put("area",index+1).put("step",step)
      for((minute,key) in required){
        val row=visible[minute]
        if(row==null)missing.put(key)
        else{
          readings.put(JSONArray().put(key).put(row.label).put(JSONArray(row.values)))
          if(row.current)observed?.let{stamp->
            report.put("current",JSONObject().put("asked",key).put("label",row.label)
              .put("observedAt",stamp.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)))
          }
        }
      }
      // An aggregate selector, never a receipt. Recheck every column and
      // every answer value locally, even when the model copies this option.
      // A single series of explicit ticks can be its own structured source.
      // The model supplies the actual answer. Avoid asking it to transcribe
      // the same readings a second time into free-form page citations.
      direct=step==1 && state.optJSONArray("requirements")?.length()==1 && missing.length()==0 &&
        unambiguous(visible.filterKeys{it in required})
      if(direct)report.put("direct",true)
      if(missing.length()==0)report.put("check",JSONObject().put("step",step).put("quote",COLUMN_CHECK))
      (if(missing.length()==0)AgentTiming.COLUMN_READY else AgentTiming.COLUMN_MISSING).mark()
      state.put("columnReadings",report.put("readings",readings).put("missing",missing))
      return true
    }
    private fun unambiguous(rows:Map<Int,Column>):Boolean{
      if(rows.keys!=required.keys)return false
      val units=rows.values.map{row->
        if(row.current)return false
        val value=row.values.singleOrNull()?:return false
        measure.matchEntire(normalized(value))?.groupValues?.get(2)?.filterNot(Char::isWhitespace)?:return false
      }
      return units.distinct().size==1
    }
    fun review(table:Table,before:ObservedPage,now:ObservedPage,d:Decision):Review{
      settling=null
      val s=table.scope
      val reject=Review(s.step,s.goal,false)
      if(!now.sameReadSurface(before) || observe(before,s)!=table || observe(now,s)!=table){
        AgentTiming.COLUMN_STALE.mark()
        clear()
        return reject
      }
      val visible=table.entries.filterKeys{it in required}
      if(d.type=="scroll"){
        val target=before.nodes.singleOrNull{it.id==d.id && it.horizontalScroll}
        if(target?.key==s.key && target.bounds==s.bounds)pending=visible.mapValues{it.value.copy(at=elapsed())}
        return reject
      }
      if(d.type!="done")return reject
      val records=previous.filterValues{elapsed()-it.at in 0..120_000L}+visible
      val checks=d.checks.filter{it.step==s.step}
      fun fail(stage:AgentTiming):Review{stage.mark();return reject}
      if(records.keys!=required.keys)return fail(AgentTiming.COLUMN_MISSING)
      val text=answerText(d.value,records.size)
      // Do not trust a quoted page, a reference number or the model's own
      // assertion. Match every explicit time/value pair below against the
      // complete set of recent, independently verified native columns.
      val native=direct && unambiguous(records) && d.checks.isEmpty() &&
        pairs(text).keys==required.keys && measure.findAll(text).count()==records.size
      if(!native && (checks.isEmpty() || checks.any{it!=TaskEvidence.Claim(s.step,it.quote,it.page)}))
        return fail(AgentTiming.COLUMN_QUOTE)
      val compact=native || checks.singleOrNull()==TaskEvidence.Claim(s.step,COLUMN_CHECK)
      val times=clock.findAll(text).toList()
      if(times.size!=records.size || times.map{clockMinute(it.value)}.toSet()!=required.keys)return fail(AgentTiming.COLUMN_TIME)
      val anchor=observed?.takeIf{records.values.any{it.current}}
      for((i,found) in times.withIndex()){
        val minute=clockMinute(found.value)?:return reject
        val row=records[minute]?:return reject
        val prefix=text.substring(0,found.range.first)
        if(anchor!=null && !dateMatches(prefix,minute,anchor))return reject
        val tail=text.substring(found.range.last+1,times.getOrNull(i+1)?.range?.first?:text.length)
        if(row.current && !currentWord.containsMatchIn(tail) &&
           !currentPrefix.containsMatchIn(prefix))return reject
        val stated=measure.findAll(tail).map(::amount).toList()
        val values=row.values.mapNotNull{measure.matchEntire(normalized(it))?.let(::amount)}
        if(stated.isEmpty() || stated.any{value->values.none{supports(it,value)}})return fail(AgentTiming.COLUMN_VALUE)
        if(!compact && checks.none{claim->
          val quote=normalized(claim.quote).trim()
          val cited=measure.matchEntire(quote)?.let(::amount)?:pairs(quote)[minute]
          quote==normalized(row.label) || cited!=null && values.any{value->
            supports(value,cited) && stated.any{supports(value,it)}
          }
        })return fail(AgentTiming.COLUMN_QUOTE)
      }
      AgentTiming.COLUMN_VERIFIED.mark()
      return Review(s.step,s.goal,true)
    }
    fun moved(table:Table,before:ObservedPage,d:Decision,after:ObservedPage){
      val s=table.scope
      val node=before.nodes.singleOrNull{it.id==d.id && it.horizontalScroll}
      val next=observe(after,s)
      if(d.type!="scroll" || node?.key!=s.key || node.bounds!=s.bounds || next==null ||
         observe(before,s)!=table || !after.sameReadSurface(before) || !ScrollRegion.detectMove(before,after,node))return clear()
      // A point can still be visible in the first moving frame, then
      // leave the screen before prepare(). Keep its original timestamp.
      val history=previous+pending
      if(history.any{(time,row)->next.entries[time]?.let{it!=row.copy(at=0)}==true})return clear()
      previous=history
      settling=node.kind
      pending=emptyMap()
      view=next
    }
  }

  companion object {
    private const val COLUMN_CHECK="columnReadings"
    // A scale may be omitted in a quote, never added to a bare degree
    // mark or inferred from the number, locale, app or a neighbouring cell.
    private fun supports(original:String,claim:String)=original==claim ||
      claim.endsWith("°") && (original==claim+"F" || original==claim+"C")

    private val temperature=Regex("""(?:(摄氏|华氏) *)?([+-]?[0-9]{1,6}(?:\.[0-9]{1,4})?) *""" +
      """(°(?: *[CF])?|度|摄氏度|华氏度|degrees?(?: +(?:Celsius|Fahrenheit))?)""",RegexOption.IGNORE_CASE)

    // ScrollRegion already checked visibility and that both strings came
    // from the same accessibility node. Parse each complete label separately.
    fun coalesce(labels:List<String>):String?{
      if(labels.size!=2)return null
      var number=""
      var scale=""
      for(label in labels){
        val parts=temperature.matchEntire(normalized(label).trim())?.groupValues?:return null
        val raw=parts[2]
        if(number.isEmpty())number=raw
        else if(number.toBigDecimal().compareTo(raw.toBigDecimal())!=0)return null
        val unit=parts[3].lowercase().replace(" ","")
        if(parts[1].isNotEmpty() && unit!="度" && unit!="°")return null
        val explicit=when{
          parts[1]=="摄氏" || unit=="摄氏度" || unit=="°c" || unit.endsWith("celsius")->"C"
          parts[1]=="华氏" || unit=="华氏度" || unit=="°f" || unit.endsWith("fahrenheit")->"F"
          else->continue
        }
        if(scale.isNotEmpty() && scale!=explicit)return null
        scale=explicit
      }
      return number+"°"+scale
    }
    private val time=Regex("""(?<!\d)(?<!\d[.:])(?:(凌晨|上午|清晨|早上|中午|下午|傍晚|晚上|午夜)\s*)?([01]?\d|2[0-3])\s*(?::([0-5]\d)(?!\d)|[点时](?!半|间|段|\s*\d{1,2}\s*分))""")
    private val twelve=Regex("""(?<!\d)(?<!\d[.:])(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?(?![a-z])""",RegexOption.IGNORE_CASE)
    private val clock=Regex(twelve.pattern+"|"+time.pattern,RegexOption.IGNORE_CASE)
    internal fun isClockLabel(label:String)=clockMinute(label)!=null
    private fun clockMinute(raw:String):Int?{
      val value=normalized(raw)
      twelve.matchEntire(value)?.groupValues?.let{
        return (it[1].toInt()%12+if(it[3].equals("p",true))12 else 0)*60+(it[2].toIntOrNull()?:0)
      }
      val match=time.matchEntire(value)?.groupValues?:return null
      val hour=match[2].toInt()
      val h=when(match[1]){
        "下午","晚上","傍晚"->if(hour==0)return null else if(hour<12)hour+12 else hour
        "中午"->when(hour){1,2->hour+12;11,12,13,14->hour;else->return null}
        "凌晨","上午","清晨","早上","午夜"->if(hour<=12)hour%12 else return null
        else->hour
      }
      return h*60+(match[3].toIntOrNull()?:0)
    }
    private val currentLabel=Regex("""Now|当前|现在|此刻""",RegexOption.IGNORE_CASE)
    private val currentWord=Regex("""\b(?:now|current|currently)\b|当前|现在|此刻|当下""",RegexOption.IGNORE_CASE)
    private val currentPrefix=Regex(currentWord.pattern+"""[\s(:，,]*$""",RegexOption.IGNORE_CASE)
    private val datePrefix=Regex("""(?:(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]|(今天|今日|明天|明日|昨天|昨日|次日|today|tomorrow|yesterday))\s*(?:at\s*)?$""",RegexOption.IGNORE_CASE)
    private fun dateMatches(prefix:String,minute:Int,stamp:OffsetDateTime):Boolean{
      val date=datePrefix.find(prefix)?.groupValues?:return true
      val next=minute<stamp.hour*60
      val day=stamp.toLocalDate().plusDays(if(next)1L else 0L)
      return when(date[4].lowercase()){
        "今天","今日","today"->!next
        "明天","明日","次日","tomorrow"->next
        ""->(date[1].isEmpty() || date[1].toInt()==day.year) &&
          date[2].toInt()==day.monthValue && date[3].toInt()==day.dayOfMonth
        else->false
      }
    }
    private fun currentAllowed(goal:String,hour:Int,stamp:OffsetDateTime):Boolean{
      val text=normalized(goal)
      val requested=clock.findAll(text).singleOrNull{clockMinute(it.value)==hour}?:return true
      return dateMatches(text.substring(0,requested.range.first),hour,stamp)
    }
    private val join=Regex("""(?:[、,;和及与&]|以及|and|\s)+""",RegexOption.IGNORE_CASE)
    private const val day="""(?:(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{2}-\d{2}|今天|今日|明天|明日|昨天|昨日|次日|today|tomorrow|yesterday)"""
    private val annotatedDay=Regex("""\(\s*$day\s*\)""",RegexOption.IGNORE_CASE)
    private val beforeTime=Regex("""(?:\(\s*)?$day\s*(?:at\s*|[:：]\s*)?$""",RegexOption.IGNORE_CASE)
    private val measure=Regex("""(?<![\d.+-])([+-]?\d{1,6}(?:\.\d+)?)\s*(?!(?i:[ap]\.?m)(?![a-zA-Z]))(°(?:\s*[CF])?|%|‰|[A-Za-z]{1,6}(?:/[A-Za-z]{1,4})?|度)(?![a-zA-Z\d])""")
    private fun normalized(text:String)=Normalizer.normalize(text,Normalizer.Form.NFKC).replace('−','-')
    private fun amount(match:MatchResult)=match.groupValues[1]+match.groupValues[2].filterNot(Char::isWhitespace)
    private fun targets(goal:String):Map<Int,String>?{
      val text=annotatedDay.replace(normalized(goal),"")
      val all=clock.findAll(text).toList()
      if(all.size !in 2..6 || all.zipWithNext().any{(a,b)->
          val between=text.substring(a.range.last+1,b.range.first).removePrefix(")")
          !join.matches(beforeTime.replace(between,""))
        })return null
      return all.associate{(clockMinute(it.value)?:return null) to it.value}.takeIf{it.size==all.size}
    }
    private fun answerText(raw:String,count:Int):String{
      val text=normalized(raw)
      if(clock.findAll(text).count()<=count)return text
      val rows=ReadingPresentation.points(raw)
      return if(rows.size==count)normalized(rows.joinToString("\n"){it[0]+" "+it[1]+it[2]}) else text
    }
    private fun pairs(text:String):Map<Int,String>{
      val times=clock.findAll(text).toList()
      val rows=mutableMapOf<Int,String>()
      for((i,found) in times.withIndex()){
        val at=clockMinute(found.value)?:return emptyMap()
        val tail=text.substring(found.range.last+1,times.getOrNull(i+1)?.range?.first?:text.length)
        val value=measure.findAll(tail).singleOrNull()?:return emptyMap()
        if(rows.put(at,amount(value))!=null)return emptyMap()
      }
      return rows
    }
    // An ordinary quote may be the value alone. Its verified original
    // line must still bind that value to a time. Never zip unrelated cells.
    fun missingEvidence(goal:String,d:Decision,step:Int,explicit:Set<Int>?,
                        sources:(TaskEvidence.Claim)->List<String>):Boolean{
      val required=explicit?:targets(goal)?.keys?:return false
      val answer=answerText(d.value,required.size)
      if(explicit==null && (!clock.containsMatchIn(answer) || !measure.containsMatchIn(answer)))return false
      val stated=pairs(answer)
      if(stated.keys!=required)return true
      val covered=mutableSetOf<Int>()
      for(claim in d.checks.filter{it.step==step}){
        val quote=normalized(claim.quote)
        for(line in sources(claim)){
          for((at,value) in pairs(normalized(line))){
            if(stated[at]==value && (pairs(quote)[at]==value || clockMinute(quote)==at ||
                measure.matchEntire(quote)?.let(::amount)==value))covered.add(at)
          }
        }
      }
      return covered!=required
    }
    private fun tip(line:String):Tip?{
      val text=normalized(line).trim()
      val label=clock.findAll(text).singleOrNull()?:return null
      val value=measure.findAll(text,label.range.last+1).singleOrNull()?:return null
      if(label.range.first!=0 || value.range.last!=text.lastIndex)return null
      val middle=text.substring(label.range.last+1,value.range.first)
      if(middle.length>14 || middle.any{it.isDigit() || it in "+-…"})return null
      return Tip(clockMinute(label.value)?:return null,amount(value),value.groupValues[2].filterNot(Char::isWhitespace),line)
    }
  }
}
