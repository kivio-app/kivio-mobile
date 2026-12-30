package app.kivio.agent

/** A check is a receipt for one field of one objective. It never confers
 * authority to read an app, change an objective or launch a new request. */
internal class GoalCoverage private constructor(val checks:List<Check>) {
  enum class Level { BODY, SNIPPET, MISSING, CONFLICT, OMITTED }
  enum class Field(val zh:String,val en:String){
    VERSION("版本号","version"), DATE("发布日期","release date"), NOTES("更新内容","changes"),
    DEVICE("设备观察","device observation")
  }
  data class Check(val index:Int,val field:Field,val level:Level,val urls:Set<String> = emptySet(),
                   val value:String?=null,val disclosed:Boolean=false,val target:String="",val version:String?=null)
  val confirmed get()=checks.count{it.level==Level.BODY}
  val missing get()=checks.filter{it.level!=Level.BODY}
  val complete get()=checks.isNotEmpty() && missing.isEmpty()
  fun improves(previous:GoalCoverage):Boolean = confirmed>previous.confirmed &&
    missing.none{it.level==Level.CONFLICT} && previous.checks.filter{it.level==Level.BODY}.all{old->
      checks.any{it.index==old.index && it.field==old.field && it.level==Level.BODY && it.value==old.value}
    }
  fun forPage(index:Int)=GoalCoverage(checks.filter{it.index==index})
  /** Keep source coverage and answer coverage separate. A paragraph for A
   * cannot satisfy B just because both versions happened to be 1.0. */
  fun delivered(pages:List<PublicPage>,answer:String):GoalCoverage {
    if(checks.isEmpty())return this
    val topics=pages.mapIndexed{i,page->PublicWeb.Topic(checks.firstOrNull{it.index==i}?.target?.ifBlank{page.term}?:page.term)}
    val byVersion=checks.filter{it.version!=null}.groupBy{it.version}.mapValues{(_,fields)->
      fields.map{it.index}.distinct().singleOrNull()
    }
    val sections=Array(pages.size){StringBuilder()}
    val shared=Array(pages.size){StringBuilder()}
    var owner=pages.indices.singleOrNull()
    val prose=answer.replace(Regex("""https?://[^\s>]+""")," ")
    val lines=prose.split(Regex("""\n|(?<=[。；;])|(?<=\.)\s+(?=[A-Z])"""))
    for(line in if(byVersion.size>1)lines.flatMap(ReleaseDates::statements) else lines){
      val mentioned=topics.indices.filter{ReleaseTargets.mentions(topics[it],line)}
      // A single product can have several requested releases. A row that
      // names one version belongs only to that release. Never zip by order.
      val versions=if(byVersion.size>1)ReleaseEvidence.versions(line) else emptySet()
      val pinned=versions.singleOrNull()?.let{byVersion[it]}
      // A note about a successor or about several sources does not
      // continue the previous release row. Keep ambiguous dated claims
      // subject to the strict conflict checks below.
      if(pinned==null && versions.isNotEmpty() && !ReleaseDates.contains(line)){
        owner=null
        continue
      }
      val named=if(pinned!=null && (pinned in mentioned ||
          mentioned.isEmpty() && versionRow.containsMatchIn(line)))listOf(pinned) else mentioned
      // An explicit change of key ends the previous row even when this
      // clause cannot establish a new owner (for example, a prose footnote).
      if(pinned!=null && pinned!=owner)owner=null
      if(named.isNotEmpty())owner=named.singleOrNull()
      if(named.size>1 && jointStatement(line,named,topics)){
        for(i in named)shared[i].appendLine(line)
      }
      owner?.let{sections[it].appendLine(line)}
    }
    return GoalCoverage(checks.map{check->
      val individual=sections.getOrNull(check.index)?.toString().orEmpty()
      val section=if(check.level==Level.BODY && check.field in setOf(Field.VERSION,Field.DATE))
        individual+shared.getOrNull(check.index)?.toString().orEmpty() else individual
      if(check.level!=Level.BODY){
        val stated=when(check.level){
          Level.SNIPPET->GoalEvidence.disclosed(section) && when(check.field){
            Field.VERSION->ReleaseEvidence.versions(section).isNotEmpty()
            Field.DATE->ReleaseDates.contains(section)
            Field.NOTES->ReleaseChanges.change(section)!=null
            else->false
          }
          Level.MISSING->section.lineSequence().any{line->
            (line.contains(check.field.zh) || line.contains(check.field.en,true)) && unverified.containsMatchIn(line)
          }
          else->false
        }
        return@map check.copy(disclosed=stated)
      }
      val stated=when(check.field){
        Field.VERSION->check.value!=null && ReleaseEvidence.versions(section)==setOf(check.value.lowercase())
        Field.DATE->check.value!=null && ReleaseDates.stated(section,release=true)==setOf(check.value) &&
          (check.version==null || ReleaseEvidence.versions(section).all{it==check.version})
        Field.NOTES->{
          val page=pages.getOrNull(check.index)?:return@map check.copy(level=Level.OMITTED)
          val sources=page.forAnswer().hits.filter{it.url in check.urls && it.body.isNotBlank()}.map{hit->
            hit.release?.notes?.takeIf{it.isNotBlank()}?:material(hit,check.target.ifBlank{page.term},check.version)
          }
          val direct=sources.any{it.isNotBlank() && it in section}
          ReleaseChanges.supported(section,sources,required=!direct)
        }
        Field.DEVICE->true
      }
      if(stated)check else check.copy(level=Level.OMITTED)
    })
  }
  /** A joint subject never establishes a shared source. Only an explicit
   * common value, already verified separately for every named objective,
   * can satisfy a field. Never inherit ownership into the next sentence. */
  private fun jointStatement(line:String,named:List<Int>,topics:List<PublicWeb.Topic>):Boolean{
    if(line.length>512 || ambiguous.containsMatchIn(line) || unverified.containsMatchIn(line))return false
    val marker=joint.find(line)?:return false
    val subject=if(line.take(marker.range.first).isBlank())predicate.split(line,limit=2).first()
      else line.take(marker.range.first)
    if(!conjunction.containsMatchIn(subject) || !named.all{topics[it].mentions(subject)} ||
      ReleaseEvidence.versions(subject).isNotEmpty() || ReleaseDates.contains(subject))return false
    val versions=ReleaseEvidence.versions(line)
    val dates=ReleaseDates.stated(line,release=true)?:return false
    if(versions.size>1 || dates.size>1 || versions.isEmpty() && dates.isEmpty())return false
    fun confirms(i:Int,field:Field,value:String)=checks.any{
      it.index==i && it.field==field && it.level==Level.BODY && it.value.equals(value,true)
    }
    return named.all{i->versions.all{confirms(i,Field.VERSION,it)} && dates.all{confirms(i,Field.DATE,it)}}
  }
  fun gaps(pages:List<PublicPage>,english:Boolean):String=missing.filterNot{it.disclosed}.groupBy{it.index}.mapNotNull{(i,items)->
    val term=items.first().version?.takeIf{checks.mapNotNull{it.version}.distinct().size>1}
      ?:pages.getOrNull(i)?.term?:items.first().target
    val label=term.take(72).trim().dropLastWhile{it.isHighSurrogate()}.ifEmpty{if(english)"Source ${i+1}" else "来源 ${i+1}"}
    label+" · "+items.groupBy{it.level}.map{(level,rows)->
      val names=rows.joinToString(if(english)", " else "、"){if(english)it.field.en else it.field.zh}
      when(level){
        Level.OMITTED->if(english)"Not confirmed in the answer · $names" else "$names 未在回答中核对到"
        Level.CONFLICT->if(english)"Conflicting sources for $names" else "$names 的来源相互冲突"
        Level.SNIPPET->if(english)"Snippet only · $names" else "$names 仅见搜索摘要"
        else->if(english)"Unverified · $names" else "$names 尚未核实"
      }
    }.joinToString(if(english)". " else "，")
  }.joinToString("\n")

  companion object {
    private val joint=Regex("""(?i)均|都|同为|同于|\b(?:both|all)\b""")
    private val conjunction=Regex("""(?i)[和及与、,&]|\band\b""")
    private val predicate=Regex("""(?i)\b(?:are|were|have|released?|launched?|published|versions?)\b""")
    private val ambiguous=Regex("""(?i)[?？]|未|不|非|否|无|或|但|分别|可能|预计|仅|只有|\b(?:not|neither|nor|or|only|except|but|maybe|may|might|respectively|expected|possibly|uncertain)\b""")
    private val unverified=Regex("""未核实|未能核实|无法核实|未提供|未找到|未查到|未确认|(?:not |could not be )(?:verified|confirmed|available|found)|unverified|unknown""",RegexOption.IGNORE_CASE)
    private val dateRequest=Regex("""发布(?:的)?(?:时间|日期)|哪天发布|何时发布|什么时候发布|上线日期|\b(?:release dates?|date of release|when (?:was|were).{0,50}released)\b""",RegexOption.IGNORE_CASE)
    private val notesRequest=Regex("""更新(?:内容|日志|了什么|了哪些|记录|详情)|改动|变更|新功能|新特性|\b(?:changes?|changelog|what['’]s new|release notes|improvements?)\b""",RegexOption.IGNORE_CASE)
    private val versionRow=Regex("""^[\s|>*#\x60-]*(?:v(?:ersion)?\s*|版本\s*)?\d+\.\d""",RegexOption.IGNORE_CASE)
    private val versionRequest=Regex("""版本(?:号)?\s*(?:[、，,和及与]|以及)|稳定版|正式版|\bversions?\b""",RegexOption.IGNORE_CASE)
    private val stable=Regex("""稳定版|正式版|穩定版|\bstable\b""",RegexOption.IGNORE_CASE)
    private val finalRelease=Regex("""(?i)\b(?:final|stable|production|general availability)\s+(?:release|version)\b""")
    private val pendingRelease=Regex("""(?i)\b(?:not|isn't|never|planned|upcoming|expected|scheduled|future|will|draft|candidate)\b""")
    private fun publishedFinal(text:String,official:Boolean)=text.split(Regex("""[.!?。\n]""")).any{
      (stable.containsMatchIn(it) || official && finalRelease.containsMatchIn(it)) &&
        !pendingRelease.containsMatchIn(it)
    }
    private val unstable=Regex("""预览版|测试版|预发布|\b(?:nightly|preview|canary|pre[- ]?release|rc\s*\d+)\b|\d[-. ](?:beta|alpha)\d*""",RegexOption.IGNORE_CASE)
    private val officialOnly=Regex("""(?:只|仅|限定|必须).{0,8}(?:官网|官方)|\bofficial (?:sources?|site|website)s? only\b""",RegexOption.IGNORE_CASE)
    // Discovery hints only. The text of a preview is never a field receipt.
    fun suggests(text:String,fields:List<Field>)=
      Field.DATE in fields && ReleaseDates.published(text).isNotEmpty() ||
        Field.NOTES in fields && ReleaseChanges.change(text)!=null
    fun fields(goal:String,individual:Boolean=false):List<Field> {
      if(goal.isBlank())return emptyList()
      val version=ReleaseEvidence.needsVersion(goal) || versionRequest.containsMatchIn(goal) ||
        individual && goal.trim().trimEnd('。','？','?')=="版本"
      val date=dateRequest.containsMatchIn(goal)
      val changes=notesRequest.containsMatchIn(goal)
      // Ordinary prose and the existing single-version verifier keep their own semantics.
      if(!individual && !date && !(version && changes))return emptyList()
      return buildList{
        if(version)add(Field.VERSION)
        if(date)add(Field.DATE)
        if(changes)add(Field.NOTES)
      }
    }
    fun device(count:Int,accepted:Set<Int>)=GoalCoverage(List(count){i->
      Check(i,Field.DEVICE,if(i in accepted)Level.BODY else Level.MISSING)
    })
    private fun material(hit:PublicHit,term:String,version:String?):String{
      val raw=hit.body.ifBlank{hit.evidenceSnippet}.let{if(hit.extracted)it.removePrefix(hit.extractPrefix) else it}
      if(version==null)return raw
      if(hit.release!=null && hit.currentVersion==version && version in ReleaseEvidence.versions(hit.body))return raw
      return ReleaseDates.section(raw,term,version)
    }

    fun public(goal:String,pages:List<PublicPage>):GoalCoverage {
      val requested=fields(goal)
      if(requested.isEmpty())return GoalCoverage(emptyList())
      val targets=ReleaseTargets.byTerm(goal,pages)
      val requestedVersions=ReleaseEvidence.versions(goal)
      val pinned=requestedVersions.singleOrNull()
      // A search key can locate a neighbouring release or be repeated.
      // In an explicit split, keep the user's checklist even then. Preserve
      // exact matches first. An unmatched slot must still prove a missing
      // requested version from its own body, never the search key.
      val byQuery=if(targets.isEmpty() && requestedVersions.size>1 && pages.size==requestedVersions.size){
        val keys=pages.map{ReleaseEvidence.versions(it.term).singleOrNull()}
        if(null in keys)null else{
          val remaining=requestedVersions.toMutableSet()
          val pinnedKeys=keys.map{key->key?.takeIf{remaining.remove(it)}}
          val unmatched=remaining.iterator()
          pinnedKeys.map{it?:unmatched.next()}
        }
      }else null
      val global=ResearchBrief.forRequest(goal)
      return GoalCoverage(pages.flatMapIndexed{i,page->
        if(page.source !in setOf("网页","GitHub Release","GitHub Releases"))return@flatMapIndexed emptyList()
        val owner=targets.keys.singleOrNull{ReleaseTargets.matches(page.term,it)}
        val local=owner?.let{targets.getValue(it)}
        val fields=if(local==null)requested else fields(local,individual=true).ifEmpty{requested}
        val version=byQuery?.get(i)?:pinned?.takeIf{targets.isEmpty()}
        val term=if(version!=null)ReleaseTargets.evidenceTerm(page.term,page.requiredSite,goal) else page.term
        val topic=PublicWeb.Topic(term)
        val platforms=ResearchBrief.forRequest(page.term).platforms.ifEmpty{global.platforms}
        val hits=ReleaseTargets.rows(page,owner,targets.keys).forAnswer().hits.filter{hit->
          val text=hit.subjectText
          // A misleading title cannot assign the other requested product's
          // version, date or changes to this row.
          if(owner!=null && targets.keys.any{it!=owner && ReleaseTargets.matches(hit.body.ifBlank{hit.snippet},it)})
            return@filter false
          // A later beta or a historical stable release elsewhere on the
          // page says nothing about the requested version's channel.
          val channel=if(version!=null)material(hit,term,version) else text
          (!topic.hasTerms || ReleaseTargets.mentions(topic,text) || hit.release!=null && topic.mentions(hit.release.project)) &&
            (!stable.containsMatchIn(goal) || hit.release?.prerelease==false ||
              hit.release?.prerelease==null && !unstable.containsMatchIn(channel) &&
                publishedFinal(channel,version!=null && page.requiredSite.isNotEmpty())) &&
            (platforms.isEmpty() || platforms.all{it in hit.release?.platforms.orEmpty() || it in ResearchBrief.forRequest(text).platforms}) &&
            (!officialOnly.containsMatchIn(goal) || page.requiredSite.isNotBlank() || hit.release!=null)
        }
        val contents=hits.associateWith{material(it,term,version)}
        val versions=hits.associateWith{hit->
          val all=ReleaseEvidence.versions(contents.getValue(hit))
          (version?:hit.currentVersion)?.takeIf{it in all}?.let{setOf(it)}?:all
        }
        val unique=versions.filterKeys{it.body.isNotBlank()}.values.flatten().distinct()
        fields.map{field->
          val values=hits.flatMap{hit->
            val body=contents.getValue(hit)
            val facts=when{
              body.isBlank()->emptySet()
              field==Field.VERSION->versions.getValue(hit)
              field==Field.DATE->ReleaseDates.publications(hit,term,version,body)
              field==Field.NOTES->setOfNotNull(hit.release?.notes?.takeIf{it.isNotBlank()}?:ReleaseChanges.change(body))
              else->emptySet()
            }
            facts.map{hit to it}
          }
          val full=values.filter{it.first.body.isNotBlank()}
          val level=when{
            !page.verified && !page.selectedByModel && !page.requestBlocked && !page.needsSource &&
              field in page.disputedFields->Level.CONFLICT
            unique.size>1 || field==Field.DATE && full.map{it.second}.distinct().size>1->Level.CONFLICT
            full.isNotEmpty() && page.verified->Level.BODY
            values.isNotEmpty() && full.isEmpty()->Level.SNIPPET
            else->Level.MISSING
          }
          Check(i,field,level,(if(level==Level.SNIPPET)values else full).mapTo(linkedSetOf()){it.first.url},
            full.firstOrNull()?.second,target=term,version=version)
        }
      })
    }
  }
}
