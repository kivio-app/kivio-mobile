package app.kivio.agent

/** Interpret only explicit restrictions on the apps already in this read.
 * An empty result stops the read. It is never a request to switch apps. */
internal object ReadScope {
  private const val only = """(?:只|仅)(?:查看|查阅|看|查)|(?:only|just)\s+(?:check|read|look at|use|open)\s+"""
  private const val exclude = """(?:不要|别|不用)(?:再)?(?:打开|查看|看)|(?:do not|don['’]t)\s+(?:open|check|use)\s+|skip\s+"""
  private val directive = Regex("""^(?:请\s*|please\s+)?(?:($only)|($exclude))\s*(.+)$""",RegexOption.IGNORE_CASE)
  private val clauses = Regex("""[，,；;。！？!?\n]|\.\s+""")
  private val continuation = Regex("""(?:\s+and\s+|(?<=\S)\s*)(?=$exclude)""",RegexOption.IGNORE_CASE)
  private val together = Regex("""、|和|与|\s+and\s+""",RegexOption.IGNORE_CASE)
  private val again = Regex("""\s+again$""",RegexOption.IGNORE_CASE)

  data class Edit(val apps:List<TargetApp>,val subject:String)

  fun permitsOpen(available:List<TargetApp>,packageId:String,changes:List<String>):Boolean{
    val app=available.singleOrNull{it.packageId==packageId}?:return false
    return changes.all{app in revise(available,app,it).apps}
  }

  // A pre-dispatch plan is already bound to its ticket. Reject a proposal
  // that would undo an explicit limit instead of changing its app IDs.
  fun accepts(apps:List<TargetApp>,change:LocalConversation.Update?,available:List<TargetApp> = apps):Boolean{
    if(change==null)return true
    return apps.isNotEmpty() && change.parts.drop(1).all{revise(available,apps.first(),it).apps.containsAll(apps)}
  }

  fun revise(apps:List<TargetApp>,current:TargetApp,extra:String):Edit{
    val titles=apps.filter{it.title.isNotBlank()}.groupBy{it.title.trim().lowercase()}
    val removed=mutableSetOf<TargetApp>()
    val subject=mutableListOf<String>()
    val stop=Edit(emptyList(),"")
    var kept:Set<TargetApp>?=null
    // Dictation may omit a comma. Never search for restrictions in quoted prose.
    val commands=extra.splitToSequence(clauses).map{it.trim().trimEnd('.')}
      .filter{it.isNotEmpty()}.flatMap{if(directive.matches(it))it.splitToSequence(continuation) else sequenceOf(it)}
    for(part in commands){
      val match=directive.matchEntire(part)
      if(match==null){subject.add(part);continue}
      val positive=match.groups[1]!=null
      val raw=match.groupValues[3].trim().lowercase()
      val name=if(positive || raw in titles)raw else raw.replace(again,"")
      // Prefer a whole title, including any conjunction inside its name.
      val names=if(name in titles)listOf(name) else name.split(together).map{it.trim()}
      if(names.none{it in titles}){subject.add(part);continue}
      val targets=names.map{titles[it]?.singleOrNull()?:return stop}.toSet()
      if(positive){
        if(kept!=null && kept!=targets)return stop
        kept=targets
      }else removed.addAll(targets)
    }
    val allowed=kept
    if(allowed==null && removed.isEmpty())return Edit(apps,extra)
    if(allowed!=null && allowed.any{it in removed})return stop
    val result=apps.filter{(allowed==null || it in allowed) && it !in removed}
    return if(current in result)Edit(result,subject.joinToString("，")) else stop
  }
}
