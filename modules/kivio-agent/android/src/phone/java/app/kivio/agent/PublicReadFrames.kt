package app.kivio.agent

/** One task's public observations for independent review. The caller owns
 * the read grant and frame check. No entry is a citation or an action. */
internal class PublicReadFrames {
  private class Buffer(val goal:String,val app:String){
    val pages=linkedSetOf<String>()
  }
  private val steps=mutableMapOf<Int,Buffer>()

  @Synchronized fun clear()=steps.clear()

  @Synchronized fun snapshot(step:Int,goal:String,page:ObservedPage):List<String>{
    val buffer=steps[step]?:return emptyList()
    if(buffer.goal!=goal || buffer.app!=page.app || !eligible(page,goal))return emptyList()
    return buffer.pages.toList()
  }

  @Synchronized fun record(step:Int,goal:String,before:ObservedPage,now:ObservedPage,
                           reading:ScreenReading?=null,stableImage:Boolean=false){
    if(before.app!=now.app || before.window!=now.window || before.selectedTabs!=now.selectedTabs ||
        before.viewport!=now.viewport || !eligible(before,goal) || !eligible(now,goal))return
    val query=PostResultPage.query(before)
    if(query!=PostResultPage.query(now) || before.lookupEcho!=now.lookupEcho ||
        before.nodes.filter{it.kind=="search"}.map{it.context}!=
        now.nodes.filter{it.kind=="search"}.map{it.context})return
    val omit=excluded(before)+excluded(now)+listOfNotNull(query)
    val blocks=linkedSetOf<String>()
    var remaining=4000
    fun keep(lines:List<String>){
      if(lines.none{it.count(Char::isLetter)>=5 && !it.startsWith('@')})return
      var available=remaining+1
      val text=lines.takeWhile{available-=it.length+1;available>=0}.joinToString("\n")
      if(text.isBlank() || text.count(Char::isLetter)<5)return
      if(text.length<=remaining && blocks.add(text))remaining-=text.length+2
    }

    // Prefer native card boundaries. Never borrow a body from a different
    // card, even when the surrounding list changes during the second read.
    fun rows(page:ObservedPage)=page.rows.filter{row->row.all{it in page.text}}
      .map{row->clean(row,omit)}.filter{it.isNotEmpty()}
    val next=rows(now).toSet()
    val grouped=(before.rows+now.rows).flatten().toSet()
    for(row in rows(before))if(row in next)keep(row)

    // An ungrouped accessibility tree still has reading order. A changed
    // line ends the run, so that unrelated neighbours aren't joined.
    val old=clean(before.text,omit+grouped)
    val fresh=clean(now.text,omit+grouped)
    var cursor=0
    val run=mutableListOf<String>()
    for(line in old){
      if(fresh.getOrNull(cursor)!=line){
        keep(run)
        run.clear()
        val found=(cursor until fresh.size).firstOrNull{fresh[it]==line}?:continue
        cursor=found
      }
      run.add(line)
      cursor++
    }
    keep(run)

    // Only a separately verified frame may contribute OCR. Avoid an
    // editor's pixels entirely, including a partially recognised query.
    if(stableImage && reading!=null && reading.complete && !reading.privateImage &&
        reading.width>0 && reading.height>0 && reading.lines.size<=320){
      val bars=(before.nodes+now.nodes).filter{it.kind=="search" || it.role=="EditText" ||
        it.imeSearch.isNotEmpty() || PostResultPage.priority(it)}
      val bottoms=bars.mapNotNull{it.bounds.split(' ').getOrNull(3)?.toIntOrNull()?.takeIf{y->y>0}}
      if(bottoms.size==bars.size && (bars.isEmpty() || query!=null || before.lookupEcho!=null)){
        val cutoff=bottoms.maxOrNull()?:0
        val lines=reading.lines.filter{it.top>=cutoff}.sortedWith(compareBy<ScreenLine>{it.top}.thenBy{it.left})
          .map{it.text}.filterNot{it in omit && VisibleNavigation.messageSection(it)}
        if(lines.none(::restricted) && PostNavigation.readable(before.copy(text=lines)))keep(clean(lines,omit))
      }
    }
    if(blocks.isEmpty())return
    val buffer=steps[step]?.takeIf{it.goal==goal && it.app==before.app}
      ?:Buffer(goal,before.app).also{steps[step]=it}
    val pages=buffer.pages
    if(!pages.add(blocks.joinToString("\n\n")))return
    while(pages.size>6 || pages.sumOf{it.length}>8000)pages.remove(pages.first())
  }

  private fun eligible(page:ObservedPage,goal:String):Boolean{
    if(page.window<0 || page.idleReply || page.searchFeedback!=SearchFeedback.UNKNOWN ||
        !PostExcerpt.scoped(page,goal) || page.passiveSearchResults)return false
    if(page.nodes.any{historyKey.containsMatchIn(it.key) || history.matches(it.label.trim()) ||
        it.kind=="search" && it.context.isNotBlank() &&
          !PublicQuery.allowed(page.app,goal,it.context) && it.context!=page.lookupEcho})return false
    val idle=page.nodes.filter{!it.selected && !it.inCollection && it.kind=="tap" &&
      VisibleNavigation.messageSection(it.label)}.map{it.label}
    return (page.text+page.headings+page.selectedTabs).none{it !in idle && restricted(it)}
  }

  private fun excluded(page:ObservedPage)=page.nodes.filter{it.kind=="search" ||
    it.role in setOf("Tab","Button","ImageButton","EditText") || it.kind=="tap" && !it.inCollection}
    .flatMap{it.label.split(" · ")+it.label+it.context}.toSet()+page.headings+page.selectedTabs+
    listOfNotNull(page.lookupEcho)

  private fun clean(lines:List<String>,omit:Set<String>)=lines.map{it.trim()}.filter{
    it.isNotEmpty() && it !in omit && !restricted(it) && !counter.matches(it) &&
      !VisibleNavigation.messageSection(it) && !PublicWeb.privateScope(it)
  }
  private fun restricted(text:String)=ScreenPrivacy.scrub(text)!=text ||
    ScreenPrivacy.sensitiveCaption.containsMatchIn(text) || PublicWeb.looksRestricted(text) ||
    privateText.containsMatchIn(text) || history.matches(text.trim())

  private companion object {
    val historyKey=Regex("""(?i)(?:history|recent_query|recent_search|search_recent|typeahead|suggestion)""")
    val history=Regex("""(?i)(?:最近(?:的)?搜索|搜索历史|历史记录|搜索记录|最近|recent(?:s| searches)?|search history|saved searches)""")
    val privateText=Regex("""(?i)草稿|私密|仅关注者|受保护|验证码|密码|已隐藏|私信|收件箱|\b(?:drafts?|followers only|protected|private|inbox|password|passcode|otp|sign in|log in)\b|[\w.+-]+@[\w.-]+\.|(?:\d[ ()+-]*){9,}""")
    val counter=Regex("""(?i)[\d.,]+\s*(?:likes?|views?|reposts?|赞|次浏览|次转发)?""")
  }
}
