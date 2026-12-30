package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/** All coordinates come from the same clipped observation. Never use a
 * position, a previous control ID or a layout hint to dispatch an action. */
internal object ScrollRegion {
  // Local observations only. A strip never supplies a control or a gesture.
  data class Content(val left:Int,val top:Int,val right:Int,val bottom:Int)
  data class Motion(val owner:Any,val direction:String,val x:Int)
  /** For framework HorizontalScrollView only. View.getDrawingRect starts
   * at scrollX/scrollY. Some providers instead return a constant local
   * origin, so require agreement with the advertised physical edges. */
  data class Drawing(val x:Int,val y:Int,val width:Int,val height:Int,val left:Boolean,val right:Boolean){
    val reliable get()=width>0 && height>0 && x>=0 && y==0 && (left || right) && left==(x>0)
    fun moved(next:Drawing,direction:String):Boolean?{
      if(width!=next.width || height!=next.height || y!=next.y)return false
      if(!reliable || !next.reliable)return null
      return when(direction){
        "right"->right && next.left && next.x.toLong()-x>=6
        "left"->left && next.right && x.toLong()-next.x>=6
        else->false
      }
    }
  }
  data class Strip(val key:String,val bounds:String,val top:Int,val bottom:Int,val child:Content?,
                   val motion:Motion?=null,val drawing:Drawing?=null){
    val token=Any()
  }
  private fun strip(page:ObservedPage,node:Control):Strip?{
    if(!node.horizontalScroll || node.role!="HorizontalScrollView")return null
    return page.nativeStrips.singleOrNull{it.bounds==node.bounds && it.key==node.key}
  }
  private fun child(page:ObservedPage,node:Control):Content?{
    val region=strip(page,node)?:return null
    val area=box(node)?:return null
    return region.child?.takeIf{
      it.left<=area.left && it.right>=area.right && (it.left<area.left || it.right>area.right) &&
        it.top<area.bottom && it.bottom>area.top && it.bottom>it.top
    }
  }
  // An offset is a loop hint only. It must never be used as an action permit.
  fun offset(page:ObservedPage,node:Control):Int?{
    val area=strip(page,node)?:return null
    return area.drawing?.takeIf{it.reliable}?.x?:child(page,node)?.left?:area.motion?.x
  }

  /** A null result means only the ordinary positioned labels can be used. */
  private fun nativeMove(before:ObservedPage,after:ObservedPage,node:Control):Boolean?{
    if(!after.sameReadSurface(before) || !VisibleNavigation.horizontalRead(before) ||
        !VisibleNavigation.horizontalRead(after))return false
    val a=strip(before,node)?:return null
    val b=strip(after,node)?:return false
    if(a.top!=b.top || a.bottom!=b.bottom)return false
    if(a.child?.top!=b.child?.top || a.child?.bottom!=b.child?.bottom)return false
    // Android clips both screen and window bounds to the parent. Reading
    // the parent's own drawing origin still works between two interior
    // positions, where neither the labels nor the actions have changed.
    if(a.drawing!=null && b.drawing!=null)a.drawing.moved(b.drawing,node.kind)?.let{return it}
    val start=child(before,node)
    val end=child(after,node)
    if(start==null || end==null){
      if(b.motion?.let{it.owner===a.token && it.direction==node.kind}==true)return true
      return if(start==null && end==null)null else false
    }
    val moved=start.left.toLong()-end.left
    if(start.top!=end.top || start.bottom!=end.bottom || start.right.toLong()-end.right!=moved)return false
    return if(node.kind=="right")moved>=6 else moved<=-6
  }

  private data class Box(val left:Int,val top:Int,val right:Int,val bottom:Int){
    fun encloses(line:ScreenLine)=line.left>=left && line.right<=right &&
      line.top>=top && line.bottom<=bottom && line.right>line.left && line.bottom>line.top
    fun overlaps(line:ScreenLine)=line.left<right && line.right>left && line.top<bottom && line.bottom>top
    fun covers(other:Box)=left<=other.left && top<=other.top && right>=other.right && bottom>=other.bottom
    fun contains(line:ScreenLine):Boolean{
      val x=line.left+(line.right-line.left)/2
      val y=line.top+(line.bottom-line.top)/2
      return line.right>line.left && line.bottom>line.top && x in left until right && y in top until bottom
    }
  }
  // A direction can identify one offered action without a synthetic id.
  // Do not guess a panel or reinterpret an explicit but stale target.
  fun resolve(call:JSONObject,offered:List<Control>):Int? {
    if(call.has("id"))return call.opt("id") as? Int
    val direction=call.opt("direction") as? String?:return null
    if(call.keys().asSequence().any{it !in setOf("type","direction","amount","checks")})return null
    return offered.singleOrNull{it.scrollDirection && it.kind==direction}?.id
  }

  // Build examples only from the current observation, never a rejected proposal.
  fun includeChoices(state:JSONObject,simple:Boolean=false):Map<String,JSONObject>{
    val choices=mutableMapOf<String,JSONObject>()
    val controls=state.getJSONArray("controls")
    val areas=state.getJSONArray("scrollAreas")
    val byId=(0 until controls.length()).map{controls.getJSONObject(it)}.groupBy{it.getInt("id")}
    val rows=JSONArray()
    for(i in 0 until areas.length()){
      val directions=areas.getJSONObject(i).getJSONObject("directions")
      for(kind in directions.keys()){
        val id=directions.getInt(kind)
        val item=byId[id]?.singleOrNull()?:continue
        if(item.getString("kind")!=kind)continue
        val amounts=JSONArray().put("page")
        if(item.optBoolean("smallScroll"))amounts.put("small")
        if(item.optBoolean("fineScroll"))amounts.put("fine")
        val action=JSONObject().put("type","scroll").put("id",id)
        if(simple){
          val key="$kind-$id"
          choices[key]=action
          rows.put(JSONArray().put(i+1).put(kind).put(JSONObject().put("pickScroll",key)))
        }else rows.put(JSONArray().put(i+1).put(kind).put(action).put(amounts))
      }
    }
    if(rows.length()>0)state.put("scrollChoices",rows)
    return choices
  }

  private fun box(node:Control):Box?{
    val parts=node.bounds.split(' ')
    if(parts.size!=4)return null
    val (l,t,r,b)=parts.map{it.toIntOrNull()?:return null}
    return if(l>=r || t>=b)null else Box(l,t,r,b)
  }
  private fun lines(page:ObservedPage,node:Control):List<ScreenLine>{
    if(page.blocked || page.positions.isEmpty())return emptyList()
    val area=box(node)?:return emptyList()
    return page.positions.filter{area.contains(it) && it.text.isNotBlank() && it.text!=node.label}
  }

  // A hint about the visible part of *this* list, not a source of
  // facts or control ids. Keep native labels in geometric reading order.
  fun verticalRange(page:ObservedPage,node:Control):List<String>{
    if(node.kind!="up" && node.kind!="down" || page.positions.isEmpty() ||
       node !in page.nodes || !node.navigationSafe(page.app) || ScreenPrivacy.shouldHideImage(page))return emptyList()
    val area=box(node)?:return emptyList()
    val allowed=page.text.toHashSet()
    val labels=lines(page,node).asSequence().filter{area.encloses(it) && it.text in allowed &&
      it.text.length<=40 && it.text.none{c->c.isISOControl() || c=='=' || c=='；'} &&
      ScreenPrivacy.scrub(it.text)==it.text
    }.sortedWith(compareBy<ScreenLine>{it.top}.thenBy{it.left}).map{it.text}.toList()
    if(labels.isEmpty())return emptyList()
    return listOf(labels.first(),labels.last()).distinct()
  }

  // Whole OCR lines only. A sampled cell, a partially clipped tooltip or
  // text shared by overlapping canvases cannot establish a point reading.
  fun callouts(page:ObservedPage,node:Control,reading:ScreenReading):List<ScreenLine>{
    if(!reading.complete || reading.privateImage || !VisibleNavigation.horizontalRead(page) ||
       ScreenPrivacy.shouldHideImage(page) || !node.horizontalScroll || node !in page.nodes)return emptyList()
    val area=box(node)?:return emptyList()
    val v=page.viewport
    if(v.size!=4 || v[2]-v[0] !in 1..reading.width || v[3]-v[1] !in 1..reading.height ||
       !Box(v[0],v[1],v[2],v[3]).covers(area))return emptyList()
    val strips=page.nodes.filter{it.horizontalScroll}.distinctBy{it.bounds to it.key}.mapNotNull(::box)
    return reading.lines.filter{line->
      area.encloses(line) && line.top>area.top && line.bottom<area.bottom && line.left>area.left &&
      line.right<area.right && strips.count{it.overlaps(line)}==1 &&
      line.text.length in 3..56 && line.text.none(Char::isISOControl) &&
      reading.chartCells(line).singleOrNull()==line
    }
  }
  private fun center(line:ScreenLine,horizontal:Boolean)=
    if(horizontal)line.left+(line.right-line.left)/2 else line.top+(line.bottom-line.top)/2

  // A single clock or view count is volatile. Repeated numeric labels at
  // different positions on the same axis can be the indices of a strip.
  private fun stable(lines:List<ScreenLine>,horizontal:Boolean):List<ScreenLine>{
    val counters=lines.filter{ResultProgress.counter.matches(it.text)}
    if(counters.map{center(it,horizontal)}.distinct().size>=2 &&
       counters.map{it.text}.distinct().size>=2)return lines
    return lines-counters.toSet()
  }
  // Negative navigation history only. A reused collection view may now
  // display a different record. Require native item labels entirely inside
  // this target. A missing location, a clock or a banner proves nothing.
  fun itemLabels(page:ObservedPage,node:Control):Set<Int>{
    if(node.kind!="tap" || !node.inCollection || node.imeSearch.isNotEmpty() ||
       page.hasDraft || page.hasEditor || page.blocked || page.entries.isEmpty())return emptySet()
    val area=box(node)?:return emptySet()
    return page.positions.asSequence().filter{it.text!=node.label && it.text in page.entries &&
      it.text in page.text && it.right>it.left && it.bottom>it.top && area.encloses(it) &&
      !ResultProgress.counter.matches(it.text.trim())}.map{PublicQuery.key(it.text)}
      .filter{it.isNotBlank()}.map{it.hashCode()}.toSet()
  }
  fun anchors(page:ObservedPage,node:Control):Set<String>{
    val local=lines(page,node)
    if(local.isNotEmpty())return stable(local,node.horizontalScroll).mapTo(linkedSetOf()){PublicQuery.key(it.text)}
    if(node.listSwipe || strip(page,node)!=null)return emptySet()
    return page.text.map(PublicQuery::key).filterNot{it.isBlank() || ResultProgress.counter.matches(it)}.toSet()
  }

  /** Only an observation of movement. Completion still requires live proof.
   * Match unique labels first, then handle a non-overlapping page turn. */
  fun changed(before:ObservedPage,after:ObservedPage,node:Control):Boolean{
    val moved=detectMove(before,after,node)
    if(node.horizontalScroll){
      if(moved)AgentTiming.HORIZONTAL_MOVED.mark() else AgentTiming.HORIZONTAL_UNVERIFIED.mark()
    }
    return moved
  }

  // The task may inspect the same observation for chart hints after the
  // dispatcher logged it. Only changed() owns the movement receipt.
  fun detectMove(before:ObservedPage,after:ObservedPage,node:Control):Boolean{
    if(!node.scrollDirection || before.blocked || after.blocked || before.app!=after.app ||
       before.window!=after.window || before.viewport!=after.viewport)return false
    val horizontal=node.horizontalScroll
    if(horizontal && node.role=="HorizontalScrollView")nativeMove(before,after,node)?.let{return it}
    val old=lines(before,node)
    val fresh=lines(after,node)
    if(old.isEmpty() || fresh.isEmpty()){
      // A touch dispatch alone cannot attribute activity elsewhere on
      // the screen to this list. Preserve fallback for native actions on
      // older providers that supply no positioned labels.
      if(horizontal || node.listSwipe)return false
      return old.isEmpty() && fresh.isEmpty() && anchors(before,node)!=anchors(after,node)
    }
    fun unique(items:List<ScreenLine>)=items.groupBy{it.text}.mapNotNull{(label,group)->
      group.singleOrNull()?.let{label to center(it,horizontal)}
    }.toMap()
    val area=box(node)?:return false
    // A nested carousel can replace several rows of text while its
    // outer page is stationary. Match the region independently of IDs.
    val fixed=if(horizontal)emptyList() else before.nodes.asSequence().filter{it.horizontalScroll}
      .distinctBy{it.key to it.bounds}.filter{oldStrip->after.nodes.any{
        it.horizontalScroll && it.key==oldStrip.key && it.role==oldStrip.role && it.bounds==oldStrip.bounds
      }}.mapNotNull(::box).filter{area.covers(it) && (it.top>area.top || it.bottom<area.bottom)}.toList()
    fun eligible(items:List<ScreenLine>)=if(fixed.isEmpty())items else
      items.filterNot{line->fixed.any{it.contains(line)}}
    val sign=if(node.kind=="down" || node.kind=="right")-1 else 1
    val threshold=maxOf(6,(if(horizontal)area.right-area.left else area.bottom-area.top)/40)
    if(horizontal && after.sameReadSurface(before) && after.nodes.any{
        it.horizontalScroll && it.role==node.role && it.key==node.key && it.bounds==node.bounds
      })columnMotion(old,fresh,sign,threshold)?.let{return it}
    val first=stable(eligible(old),horizontal)
    val second=stable(eligible(fresh),horizontal)
    val start=unique(first)
    val end=unique(second)
    val shifts=start.mapNotNull{(label,pos)->end[label]?.let{(it-pos)*sign}}.filter{abs(it)>=threshold}
    if(shifts.isNotEmpty()){
      val correct=shifts.count{it>0}
      return correct>shifts.size-correct && (correct>=2 || start.keys!=end.keys)
    }
    val oldNames=first.mapTo(hashSetOf()){it.text}
    val newNames=second.mapTo(hashSetOf()){it.text}
    // One rotating caption, a new badge, or a whole carousel changing
    // inside an otherwise stationary vertical list is not a page turn.
    fun spread(items:List<ScreenLine>,known:Set<String>):Boolean{
      val positions=items.filter{it.text !in known}.map{center(it,horizontal)}
      return positions.size>=2 && positions.max()-positions.min()>=threshold
    }
    return spread(first,newNames) && spread(second,oldNames)
  }

  // A value unique in each frame can belong to two different columns.
  // Prefer a stack of labels moving together over unrelated single hits.
  // A clipped stack can track motion, but never proves a complete reading.
  private fun columnMotion(old:List<ScreenLine>,fresh:List<ScreenLine>,sign:Int,threshold:Int):Boolean?{
    fun anchors(lines:List<ScreenLine>)=aligned(lines).filter{it.size>=2}
      .groupBy{column->column.map{it.text}}.filter{(labels,groups)->groups.size==1 && labels.distinct().size>=2}
      .mapValues{it.value.single()}
    val start=anchors(old)
    if(start.size<2)return null
    val end=anchors(fresh)
    if(end.size<2)return null
    val matches=start.keys.intersect(end.keys)
    if(matches.isEmpty())return null
    for(key in matches){
      val pairs=start.getValue(key).zip(end.getValue(key))
      val shifts=pairs.map{(a,b)->(center(b,true)-center(a,true))*sign}
      if(pairs.any{(a,b)->a.top>=b.bottom || b.top>=a.bottom} ||
          shifts.any{it<threshold} || shifts.max()-shifts.min()>threshold)return false
    }
    return true
  }

  // Map by spatial alignment only. Skip overlapping columns and long,
  // private or unoffered labels. Do not infer missing cells or units.
  fun columns(page:ObservedPage,node:Control,completeOnly:Boolean=false):List<List<String>>{
    if(!node.horizontalScroll || !VisibleNavigation.horizontalRead(page))return emptyList()
    val area=box(node)?:return emptyList()
    val others=if(completeOnly)page.nodes.filter{it.horizontalScroll && (it.bounds!=node.bounds || it.key!=node.key)}
      .mapNotNull(::box) else emptyList()
    val allowed=page.text.toHashSet()
    fun offered(line:ScreenLine)=line.text in allowed && line.text.length<=36 &&
      ScreenPrivacy.scrub(line.text)==line.text && line.text.none(Char::isISOControl)
    val local=lines(page,node)
    val cells=local.filterTo(mutableListOf()){!it.paired && offered(it)}
    // A view can expose the short display form and a spoken unit. Keep
    // the originals for evidence and movement. Do not infer aliases from
    // unrelated views sharing a rectangle, or from a partial pair.
    for(group in local.filter{it.paired}.groupBy{Box(it.left,it.top,it.right,it.bottom)}.values){
      if(group.size!=2 || !group.all(::offered))continue
      val label=StripReadings.coalesce(group.map{it.text})
      if(label==null)cells.addAll(group) else cells.add(group.first().copy(text=label,paired=false))
    }
    return aligned(cells).filterNot{ordered->
      completeOnly && ordered.any{line->
        !area.encloses(line) || others.any{it.overlaps(line)} ||
          (line.left==area.left || line.right==area.right) && !edgeTick(area,ordered,line)
      }
    }.map{column->column.map{it.text}}.takeIf{it.size>=2}.orEmpty()
  }

  // Android may clip a wide tick label to the exact viewport edge even
  // though the number above it is entirely visible. Allow only a complete
  // native time string centred over a narrower, inset cell. Never rescue
  // an edge value, a relative label or a neighbouring column this way.
  private fun edgeTick(area:Box,column:List<ScreenLine>,tick:ScreenLine):Boolean{
    if(!StripReadings.isClockLabel(tick.text))return false
    return column.any{cell->
      cell.left>area.left && cell.right<area.right &&
        tick.left<=cell.left && tick.right>=cell.right &&
        abs(center(cell,true)-center(tick,true))<=maxOf(2,(cell.right-cell.left)/8)
    }
  }

  private fun aligned(lines:List<ScreenLine>):List<List<ScreenLine>>{
    val cells=lines.distinct().sortedBy{center(it,true)}
    val groups=mutableListOf<MutableList<ScreenLine>>()
    for(cell in cells){
      val column=groups.lastOrNull()
      if(column==null || column.any{other->
        val width=minOf(other.right-other.left,cell.right-cell.left)
        abs(center(other,true)-center(cell,true))>maxOf(3,width/3)
      })groups.add(mutableListOf(cell)) else column.add(cell)
    }
    return groups.mapNotNull{group->
      val ordered=group.sortedBy{it.top}
      if(ordered.size>6 || ordered.zipWithNext().any{(a,b)->a.bottom>b.top})null else ordered
    }
  }

  private fun describeStrip(item:JSONObject,page:ObservedPage,node:Control){
    if(!VisibleNavigation.horizontalRead(page))return
    val area=box(node)?:return
    val viewport=page.viewport
    if(viewport.size!=4 || viewport[3]<=viewport[1])return
    val raw=strip(page,node)
    val margin=(viewport[3]-viewport[1])/6
    // Nearby labels are navigation hints, never facts or new selectors.
    val labels=page.positions.filter{line->
      line.text in page.text && line.text.length in 1..36 && line.text.none(Char::isISOControl) &&
        ScreenPrivacy.scrub(line.text)==line.text && line.top>=viewport[1] && line.bottom<=viewport[3] &&
        line.right>viewport[0] && line.left<viewport[2] && line.bottom>line.top
    }
    fun nearby(key:String,above:Boolean){
      fun gap(line:ScreenLine)=if(above)area.top-line.bottom else line.top-area.bottom
      val names=labels.filter{gap(it) in 0..margin}.sortedWith(compareBy<ScreenLine>{gap(it)}.thenBy{it.left})
        .map{it.text}.distinct().take(3)
      if(names.isNotEmpty())item.put(key,JSONArray(names))
    }
    nearby("above",true)
    nearby("below",false)
    item.put("visibleBounds",node.bounds)
    if(raw!=null && raw.bottom>raw.top){
      val full=maxOf(raw.bottom.toLong()-raw.top,raw.drawing?.height?.toLong()?:0L)
      item.put("visiblePercent",((area.bottom-area.top)*100L/full).coerceIn(0,100))
      if(raw.top<area.top)item.put("clippedTop",true)
      if(raw.bottom>area.bottom)item.put("clippedBottom",true)
    }
    if(area.top==viewport[1])item.put("atTopEdge",true)
    if(area.bottom==viewport[3])item.put("atBottomEdge",true)
    if(lines(page,node).isEmpty())item.put("noNativeText",true)
  }

  // Project only current-frame OCR, never cells from another strip or a
  // previous observation. Keep both edges of a scale and isolated readouts
  // near the top. A sample is neither an action target nor a receipt.
  private fun samples(cells:List<ScreenLine>,budget:Int,limit:Int):JSONArray?{
    if(cells.isEmpty())return null
    val ordered=cells.sortedWith(compareBy<ScreenLine>{center(it,false)}.thenBy{it.left})
    val low=ordered.last()
    val baseline=ordered.filter{center(it,false) in low.top until low.bottom}
    val priority=listOf(ordered.first(),baseline.minBy{it.left},baseline.maxBy{it.right},
      ordered.minBy{it.left},ordered.maxBy{it.right})+baseline+ordered
    val rows=JSONArray()
    var left=budget-2
    for(line in priority.distinct().take(limit)){
      val row=JSONArray().put(line.text).put(center(line,true)).put(center(line,false))
      val size=row.toString().length+1
      if(size>left)continue
      rows.put(row)
      left-=size
    }
    return rows.takeIf{it.length()>0}
  }

  // A small projection of the existing labels, grouped by the actions that
  // share a viewport. No extra screen read, screenshot or model round trip.
  fun describe(page:ObservedPage,controls:List<Control>,reading:ScreenReading?=null):JSONArray {
    val result=JSONArray()
    val (horizontal,vertical)=controls.filter{it.scrollDirection && it.navigationSafe(page.app) && box(it)!=null}
      .groupBy{Triple(it.bounds,it.horizontalScroll,it.key)}.values.partition{it.first().horizontalScroll}
    // A long stack of carousels should not crowd out the containing page.
    val rows=horizontal.take(if(vertical.isEmpty())6 else 5)
    val bounds=rows.mapNotNull{box(it.first())}
    val areas=rows+vertical.sortedByDescending{group->
      val area=checkNotNull(box(group.first()))
      bounds.count{area.covers(it)}
    }.take(6-rows.size)
    fun base(group:List<Control>)=JSONObject().put("axis",if(group.first().horizontalScroll)"x" else "y")
      .put("ids",JSONArray(group.map{it.id}))
      .put("directions",JSONObject().apply{
        for((kind,nodes) in group.groupBy{it.kind})nodes.singleOrNull()?.let{put(kind,it.id)}
      })
    // Reserve every direction first. A long row of cells must not hide
    // the enclosing scroll action or the next chart.
    var extra=850-2-areas.sumOf{base(it).toString().length+1}
    for(group in areas){
      val node=group.first()
      val item=base(group)
      val original=item.toString().length
      if(node.horizontalScroll)describeStrip(item,page,node) else item.put("visibleBounds",node.bounds)
      val hints=item.toString().length-original
      if(hints>extra){
        result.put(base(group))
        continue
      }
      extra-=hints
      result.put(item)
    }
    // Reserve each axis and its nearby headings before attaching data.
    // Keep both ends visible when several lists share the same screen.
    for((i,group) in rows.withIndex()){
      val item=result.getJSONObject(i)
      if(!item.has("visibleBounds"))continue
      val columns=columns(page,group.first())
      val budget=extra/(rows.size-i)
      for(n in minOf(12,columns.size) downTo 2){
        val values=JSONArray(columns.take(n-1)+listOf(columns.last()))
        val size=values.toString().length+12+if(n<columns.size)15 else 0
        if(size>budget)continue
        item.put("columns",values)
        if(n<columns.size)item.put("sampled",true)
        extra-=size
        break
      }
    }
    // Preserve chart data and all directions before adding optional list context.
    if(rows.isEmpty())for((i,group) in areas.withIndex()){
      val edge=verticalRange(page,group.first())
      if(edge.isEmpty())continue
      val hint=JSONArray(edge)
      val size=hint.toString().length+16
      if(size<=extra){
        result.getJSONObject(i).put("visibleRange",hint)
        extra-=size
      }
    }
    // Reserve the original region metadata before sharing the remaining
    // budget. One dense chart must not hide another chart's controls.
    if(reading==null || extra<30 || !reading.complete || !VisibleNavigation.horizontalRead(page) ||
       ScreenPrivacy.shouldHideImage(page) || reading.privateImage)return result
    val viewport=page.viewport
    if(viewport.size!=4 || viewport[2]-viewport[0] !in 1..reading.width ||
       viewport[3]-viewport[1] !in 1..reading.height)return result
    val frame=Box(viewport[0],viewport[1],viewport[2],viewport[3])
    val observed=reading.lines.filter(frame::encloses).flatMap(reading::chartCells).filter{line->
      line.text.length in 1..28 && line.text.any(Char::isDigit) && line.text.none(Char::isISOControl)
    }
    val strips=page.nodes.filter{it.horizontalScroll}.distinctBy{it.bounds to it.key}.mapNotNull(::box)
    val canvases=rows.indices.filter{index->
      val item=result.getJSONObject(index)
      val labels=item.optJSONArray("columns")
      item.has("visibleBounds") && (labels==null || (0 until labels.length()).none{labels.getJSONArray(it).length()>1})
    }
    for((i,index) in canvases.withIndex()){
      val node=areas[index].first()
      val area=box(node)?:continue
      fun local(line:ScreenLine)=frame.encloses(line) && area.encloses(line) && strips.count{it.overlaps(line)}==1
      val cells=observed.filter(::local)
      if(cells.isEmpty())continue
      val native=lines(page,node).filter{it.text in page.text && local(it)}
      val aligned=ChartObservation.columns(cells,native)
      val budget=extra/(canvases.size-i)
      val item=result.getJSONObject(index)
      val before=item.toString().length
      samples(cells,budget-14,if(aligned.isEmpty())6 else 3)?.let{item.put("ocrSample",it)}
      val remaining=budget-(item.toString().length-before)
      for(n in minOf(12,aligned.size) downTo 3){
        // Keep both ends of the observed range even when space is tight.
        val values=JSONArray(aligned.take(n-1)+listOf(aligned.last()))
        if(values.toString().length+12>remaining)continue
        item.put("alignedX",values)
        break
      }
      extra-=item.toString().length-before
    }
    return result
  }
}
