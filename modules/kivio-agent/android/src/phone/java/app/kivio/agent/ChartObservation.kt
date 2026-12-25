package app.kivio.agent

import kotlin.math.abs

/** Layout hints for one clipped frame. No app or task vocabulary, inferred
 * values, gesture targets, or memory of a previously highlighted point. */
internal object ChartObservation {
  private val number=Regex("""[+−-]?\p{Nd}+(?:[.,]\p{Nd}+)?""")
  private fun shape(line:ScreenLine)=number.replace(line.text.filterNot(Char::isWhitespace),"#")
  private val ScreenLine.x get()=left+(right-left)/2
  private fun eligible(line:ScreenLine)=line.right>line.left && line.bottom>line.top &&
    line.text.length in 1..28 && line.text.any(Char::isDigit) && line.text.none(Char::isISOControl) &&
    ScreenPrivacy.scrub(line.text)==line.text && !ScreenPrivacy.sensitiveCaption.containsMatchIn(line.text)

  // ML Kit sometimes returns an entire scale as a line. Never estimate
  // equally spaced positions from its text or split a multi-word callout.
  fun split(line:ScreenLine,parts:List<ScreenLine>):List<ScreenLine>?{
    if(parts.size !in 3..24 || ScreenPrivacy.scrub(line.text)!=line.text ||
       ScreenPrivacy.sensitiveCaption.containsMatchIn(line.text))return null
    val ordered=parts.sortedBy{it.left}
    if(ordered.any{!eligible(it) || it.left<line.left || it.right>line.right ||
          it.top<line.top || it.bottom>line.bottom} ||
       ordered.joinToString(""){it.text}.filterNot(Char::isWhitespace)!=line.text.filterNot(Char::isWhitespace) ||
       ordered.map(::shape).distinct().size!=1)return null
    if(ordered.zipWithNext().any{(a,b)->
      a.bottom<=b.top || b.bottom<=a.top ||
        b.left-a.right<maxOf(2,minOf(a.bottom-a.top,b.bottom-b.top)/2)
    })return null
    return ordered
  }

  private fun aligned(a:ScreenLine,b:ScreenLine)=
    abs(a.x-b.x)<=maxOf(2,minOf(a.right-a.left,b.right-b.left)/3)

  // Require several independent columns with the same pattern and at
  // least one common horizontal band. The other labels may follow a curve.
  // One tooltip next to a tick or the two ends of an axis cannot qualify.
  fun columns(ocr:List<ScreenLine>,native:List<ScreenLine>):List<List<Any>>{
    if(ocr.isEmpty() || ocr.size+native.size>320)return emptyList()
    val labels=native.filter(::eligible).distinct()
    val observed=ocr.filter(::eligible).distinct().filterNot{cell->
      labels.any{it.text==cell.text && aligned(it,cell) && it.top<cell.bottom && cell.top<it.bottom}
    }
    if(observed.isEmpty())return emptyList()
    val groups=mutableListOf<MutableList<ScreenLine>>()
    for(cell in (labels+observed).sortedBy{it.x}){
      val last=groups.lastOrNull()
      if(last!=null && last.all{aligned(it,cell)})last.add(cell) else groups.add(mutableListOf(cell))
    }
    val columns=groups.mapIndexedNotNull{index,group->
      if(group.size !in 2..4)return@mapIndexedNotNull null
      val column=group.sortedBy{it.top}
      if(column.zipWithNext().any{(upper,lower)->upper.bottom>lower.top})null else IndexedValue(index,column)
    }
    val series=columns.groupBy{it.value.map(::shape)}.values.mapNotNull{matches->
      // Sparse fixed edge labels plus an isolated numeric tooltip can
      // share a shape. Require neighboring ticks to carry readings too.
      if(matches.size<3 || matches.zipWithNext().none{(a,b)->b.index==a.index+1})return@mapNotNull null
      val set=matches.map{it.value}
      set.takeIf{set.any{column->column.any{it in observed}} &&
        set.first().indices.any{row->set.maxOf{it[row].top}<set.minOf{it[row].bottom}} &&
        set.zipWithNext().none{(a,b)->a.maxOf{it.right}>b.minOf{it.left}}}
    }
    // Different patterns in one box may be separate, overlapping charts.
    return series.singleOrNull().orEmpty().map{group->
      listOf(group.sumOf{it.x}/group.size)+group.map{it.text}
    }
  }
}
