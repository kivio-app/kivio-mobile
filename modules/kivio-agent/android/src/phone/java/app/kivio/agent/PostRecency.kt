package app.kivio.agent

import java.time.LocalDate

/** Compare only live fields from the same observation. Timestamps on saved
 * pages were relative to a different clock. A later post is a candidate,
 * not evidence that it addresses the same topic or release channel. */
internal object PostRecency {
  const val GUIDE="compare_dates 表示同一作者有时间可区分的候选。newerRefs 是同一步当前页发布时间更近的编号。先核对主题、对象、发布范围和日期，不按排序或时间盲选。recheckPostDate 表示上次只引用了较早一条。若较新内容是预告、其他渠道或不同话题，仍可引用较早的相关原文并简述适用范围。证据充分就答复，不必翻页。"

  private fun date(value:String):LocalDate?{
    if(value.length!=10 || value[4]!='-')return null
    return try{LocalDate.parse(value)}catch(_:java.time.format.DateTimeParseException){null}
  }

  fun newerRefs(refs:List<TaskEvidence.Claim>,steps:Set<Int>):Map<Int,List<Int>>{
    if(steps.isEmpty() || refs.size<2)return emptyMap()
    val live=refs.indices.filter{i->
      val c=refs[i]
      c.step in steps && c.page==null && !c.retained && c.observation==null &&
        c.author.isNotBlank() && c.posted.isNotBlank() && c.quote.isNotBlank()
    }
    if(live.size<2)return emptyMap()
    val ages=live.associateWith{PostEvidence.relativeAgeBounds(refs[it].posted)}
    val dates=live.associateWith{date(refs[it].posted)}
    return buildMap{
      for(i in live){
        val newer=live.filter{j->
          if(i==j || refs[i].step!=refs[j].step || !refs[i].author.equals(refs[j].author,true) ||
              refs[i].quote==refs[j].quote)return@filter false
          val age=ages[i]
          val other=ages[j]
          if(age!=null && other!=null)other.last<age.first
          else dates[i]?.isBefore(dates[j]?:return@filter false)==true
        }
        if(newer.isNotEmpty())put(i+1,newer.map{it+1})
      }
    }
  }
}
