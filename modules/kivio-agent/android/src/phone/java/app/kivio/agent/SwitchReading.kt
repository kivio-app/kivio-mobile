package app.kivio.agent

/** Native facts from one window. Neither a Control nor a reusable page excerpt. */
internal data class SwitchReading(val label:String,val on:Boolean?,val bounds:ScreenLine,val key:String){
  /** A switch may have a label or share a single row with a passive title.
   * Only its immediate parent can supply that title. Every clickable ancestor
   * is excluded as a tap target, even if the value is unknown. */
  class Scan{
    private data class Entry(val parent:Int,val labels:List<String>,val value:SwitchReading)
    private val entries=mutableListOf<Entry>()
    val size get()=entries.size
    fun add(parent:Int,labels:List<String>,checked:Boolean?,bounds:ScreenLine,key:String){
      entries.add(Entry(parent,labels,SwitchReading("",checked,bounds,key)))
    }
    fun wraps(id:Int,start:Int,words:List<String>,eligible:Boolean):Boolean{
      if(start==size)return false
      if(words.isNotEmpty())for(i in start until size){
        val child=entries[i]
        if(child.parent!=id || child.labels.isNotEmpty())continue
        val value=child.value
        entries[i]=child.copy(labels=words,value=if(eligible && size==start+1)value else value.copy(on=null))
      }
      return true
    }
    fun readings()=entries.flatMap{entry->
      // Retain ambiguous names as exclusions. They cannot become text evidence.
      entry.labels.map{entry.value.copy(label=it,on=entry.value.on.takeIf{entry.labels.size==1})}
    }
  }

  private fun readable(page:ObservedPage):Boolean{
    if(on==null || label.length !in 2..80 || label.none(Char::isLetterOrDigit) ||
       label.any{!it.isLetterOrDigit() && it !in " -_.()/+"} || "..." in label ||
       !NavigationGoal.safe(label) || ScreenPrivacy.scrub(label)!=label ||
       ScreenPrivacy.sensitiveCaption.containsMatchIn(label) || label !in page.text)return false
    val area=page.viewport
    fun inside(line:ScreenLine)=area.size==4 && line.left>=area[0] && line.top>=area[1] &&
      line.right<=area[2] && line.bottom<=area[3] && line.right>line.left && line.bottom>line.top
    val title=page.positions.singleOrNull{it.text.equals(label,true)}?:return false
    if(title.text!=label || title.paired || !inside(title) || !inside(bounds))return false
    val overlap=minOf(title.bottom,bounds.bottom)-maxOf(title.top,bounds.top)
    return overlap*2>=minOf(title.bottom-title.top,bounds.bottom-bounds.top)
  }

  // This is a projection for selecting native evidence only. Keep the full
  // request (including constraints) for the planner and authorization checks.
  class Question(private val request:String,private val scope:String?=null,
                 private val inheritedState:Boolean=false){
    val text get()=scope?:request
    val state get()=inheritedState || asksState(request)
    fun scoped(objective:String?)=Question(request,objective,inheritedState)

    fun guided(extra:String):Question{
      val words=extra.trim()
      if(continueRead.matches(words))return this
      val replacement=replaceRead.matchEntire(words)?.groupValues?.get(1)?.trim()
      if(!replacement.isNullOrEmpty())return Question(replacement,inheritedState=state && !asksState(replacement))
      return Question(request+"\n"+words,scope?.let{it+"\n"+words},inheritedState)
    }

    fun names(page:ObservedPage):Set<String>{
      if(page.switches.isEmpty() || !state)return emptySet()
      return retained(page.switches.map{it.label.lowercase()}.filter{it.length>=2})
    }

    fun retained(labels:Collection<String>):Set<String>{
      if(!state)return emptySet()
      val user=mentioned(request,labels)
      val names=if(scope==null || user.isEmpty())user else mentioned(scope,user)
      // A short replacement can inherit the question "is it on?". A new
      // request about the schedule of a named setting must not inherit it.
      return if(inheritedState && !asksState(request) && needsText(text,names))emptySet() else names
    }
  }

  companion object{
    val roles=setOf("Switch","SwitchCompat","SwitchMaterial","MaterialSwitch","ToggleButton")
    // A named setting can also be the subject of a different question (e.g.
    // its schedule). Never replace an ordinary read solely on a name match.
    private val state=Regex("""开关|开启|关闭|开着|关着|开了|关了|开没开|关没关|开吗|关吗|启用|停用|禁用|是否(?:打开|开|关)|状态|\b(?:switch(?:es)?|enabled|disabled|status|off)\b|\bon(?=\s*(?:$|[?？.,，]|and\b))""",RegexOption.IGNORE_CASE)
    fun asksState(text:String)=state.containsMatchIn(text)
    private val join=Regex("""[,，、;；?？]|以及|还有|同时|和|与|并且|\b(?:and|also|plus)\b""",RegexOption.IGNORE_CASE)
    private val detail=Regex("""多少|几点|何时|多久|多长|为什么|怎么|\b(?:how|when|why|which)\b""",RegexOption.IGNORE_CASE)
    private val filler=Regex("""\b(?:is|are|check|read|the|shown|please|what|how|much)\b|请|帮我|(?:也|再|顺便)?(?:查看|看看|看下|检查|核对)|是多少|多少""")
    private val replaceRead=Regex("""(?:请\s*)?(?:(?:改|只|仅)(?:查看|看|查|核对)|(?:改为|改成|换成)(?:只|仅)?(?:看看|查看|看|查|核对)?|(?:instead[ ,]+|only\s+)(?:check|read|look at)\s+)(.+)""",RegexOption.IGNORE_CASE)
    private val continueRead=Regex("""(?:请)?(?:继续|再试一次|往[上下]滑|向[上下]滚动|continue|try again|scroll (?:up|down))[\s。.!！]*""",RegexOption.IGNORE_CASE)
    private fun subjects(question:String,names:Set<String>):List<String>{
      val rest=names.sortedByDescending{it.length}.fold(question.lowercase()){text,name->text.replace(name," ")}
      return rest.split(join).filterNot(::asksState).map{it.replace(filler,"").trim()}.filter{it.any(Char::isLetterOrDigit)}
    }
    fun needsText(question:String,names:Set<String>)=detail.containsMatchIn(question) || subjects(question,names).isNotEmpty()
    // When the page supplies an exact label for another requested subject,
    // an unrelated stable line must not stand in for that read.
    fun covers(question:String,names:Set<String>,lines:List<String>,quotes:List<String>)=
      subjects(question,names).all{part->
        lines.none{it.contains(part,true)} || quotes.any{it.contains(part,true)}
      }
    // Match complete Latin tokens and individual Chinese characters. A long
    // name wins at its position, without hiding a separate mention of a short one.
    private val tokens=Regex("[a-z0-9_]+|\\S")
    private fun mentioned(text:String,labels:Collection<String>):Set<String>{
      val words=tokens.findAll(text.lowercase()).map{it.value}.toList()
      val choices=labels.associateWith{tokens.findAll(it).map{token->token.value}.toList()}
        .filterValues{it.isNotEmpty()}.entries.sortedByDescending{it.value.size}.groupBy{it.value.first()}
      val found=mutableSetOf<String>()
      var i=0
      while(i<words.size){
        val match=choices[words[i]]?.firstOrNull{(_,parts)->
          i+parts.size<=words.size && parts.indices.all{words[i+it]==parts[it]}
        }
        if(match==null)i++ else {found.add(match.key);i+=match.value.size}
      }
      return found
    }
    fun resolve(page:ObservedPage,names:Set<String>):List<SwitchReading>{
      if(names.size !in 1..8 || page.window<0 || page.positions.size>=256 || page.text.size>=110 ||
         page.idleReply || page.headings.any{!NavigationGoal.safe(it)})return emptyList()
      val found=page.switches.filter{it.label.lowercase() in names}
      return if(found.size==names.size && found.map{it.label.lowercase()}.toSet()==names &&
        found.all{it.readable(page)})found else emptyList()
    }
  }
}
