package app.kivio.agent

/** A turn-local association. The answer may name a subject, but can never add
 * a document, promote a snippet, or choose the text against which we check. */
internal class ClaimSources(pages:List<PublicPage>,private val english:Boolean,private val goal:String="") {
  private class Source(val page:PublicPage,val hit:PublicHit){
    val preview=page.source=="网页" && hit.body.isBlank() && hit.snippet.isNotBlank()
    val content=hit.body.ifBlank{hit.evidenceSnippet}.let{if(hit.extracted)it.removePrefix(hit.extractPrefix) else it}
    val text=hit.evidenceTitle+" "+content
    val versions=ReleaseEvidence.versions(content)
    val names=listOfNotNull(hit.evidenceTitle,page.term.takeIf{page.hits.size==1})
      .filter{it.length in 2..88 && it.any(Char::isLetter)}
    // A title may contain the name plus a description, without spaces.
    // Repeated spans in title AND body identify competing documents.
    val anchors by lazy {
      han.findAll(hit.evidenceTitle.take(160)).flatMap{match->
        val title=match.value
        title.indices.asSequence().mapNotNull{start->
          if(start+2>title.length)null else (minOf(12,title.length-start) downTo 2)
            .firstOrNull{title.substring(start,start+it) in content}?.let{title.substring(start,start+it)}
        }
      }.toSet()
    }
    val bodyTerms by lazy{words.findAll(content).map{it.value.lowercase()}.toHashSet()}
    val identifiers=names.flatMap{words.findAll(it).map{m->m.value.lowercase()}}.toSet()
  }
  // One displayed URL can have several independently selected windows.
  // Never concatenate them to prove a claim or promote a preview to a read.
  private val targets:Set<String> = ReleaseTargets.byTerm(goal,pages).keys
  private val sources:Map<String,List<Source>> = ReleaseTargets.assessment(goal,pages).flatMap{page->
    val owner=targets.singleOrNull{ReleaseTargets.matches(page.term,it)}
    ReleaseTargets.rows(page,owner,targets).forAnswer().hits.map{Source(page,it)}
  }
    .groupBy{it.hit.url}.mapValues{(_,entries)->entries.filter{it.hit.body.isNotBlank()}.ifEmpty{entries}}
  private val rows:List<Source> = sources.values.flatten()
  private val unique=rows.flatMap{s->s.identifiers.map{it to s}}.groupBy({it.first},{it.second})
    .filter{(word,owners)->word !in general && owners.size==1}
  private val mixed=rows.any{it.preview} && rows.any{!it.preview && it.content.isNotBlank()}
  var rejected=false
    private set
  var cited=false
    private set
  var hasCitedStatement=false
    private set
  var checkedMarkers=0
    private set
  fun invalid():String {rejected=true;return ""}

  private fun belongs(text:String,source:Source):Boolean {
    val owner=targets.singleOrNull{ReleaseTargets.matches(source.page.term,it)}
    if(owner!=null && targets.any{it!=owner && ReleaseTargets.matches(text,it)})return false
    val tokens=words.findAll(text).map{it.value.lowercase()}.distinct().toList()
    // Title terms are a disambiguation hint. The cited passage itself
    // may explicitly discuss the same subject under a different heading.
    val named=tokens.filterNot{it in source.bodyTerms}.mapNotNull{unique[it]?.singleOrNull()}.distinct()
    if(named.any{it!=source && it.identifiers.none{key->key in source.identifiers && key in tokens && key !in general}})return false
    if(rows.any{other->other!==source && other.names.any{name->
        name.length in 2..48 && name.any{it.code>127} && text.contains(name) && !source.text.contains(name)
      }})return false
    if(rows.any{other->other!==source && other.hit.url!=source.hit.url &&
        other.anchors.any{it in text && it !in source.text}})return false
    // A heading is not evidence for the version or date in its body.
    if(source.page.source=="网页" && source.content.isBlank())return false
    val versions=ReleaseEvidence.versions(text)
    if(!source.versions.containsAll(versions))return false
    val days=ReleaseDates.stated(text)?:return false
    val requested=ReleaseEvidence.versions(source.page.term).singleOrNull()
    val target=versions.singleOrNull()?:requested
    val publication=days.isNotEmpty() && ReleaseDates.published(text).isNotEmpty()
    val scoped=source.hit.release==null && target!=null &&
      (source.versions.size>1 || days.isNotEmpty() && requested!=null)
    val term=if(scoped)ReleaseTargets.evidenceTerm(source.page.term,source.page.requiredSite,goal) else source.page.term
    val evidence=if(scoped)ReleaseDates.section(source.content,term,target) else source.content
    // Release dates and versions have their own normalized comparisons.
    // For ordinary quantitative claims require the value in the same
    // passage, never in the URL, another result, or a longer number.
    if(versions.isEmpty() && days.isEmpty()){
      val values=quantities(text)
      if(values.isNotEmpty() && !quantities(evidence).containsAll(values))return false
    }
    val dimensions=ReleaseEvidence.dimensions(text)
    if(dimensions.isNotEmpty() && !ReleaseEvidence.dimensions(evidence).containsAll(dimensions))return false
    if(days.isNotEmpty()){
      if(versions.size>1 && source.hit.release==null){
        if(requested!=null)return false
        if(source.versions.size>1){
          val multiTerm=ReleaseTargets.evidenceTerm(source.page.term,source.page.requiredSite,goal)
          val allMatch=versions.all{v->
            val section=ReleaseDates.section(source.content,multiTerm,v)
            val perVersion=ReleaseDates.publications(source.hit,multiTerm,v,section)
            perVersion.containsAll(days) && perVersion.size==1
          }
          if(!allMatch)return false
        }
      }
      if(requested!=null && target!=requested)return false
      val scope=if(scoped || publication)
        ReleaseDates.publications(source.hit,term,target,evidence)
        else ReleaseDates.stated(evidence).orEmpty()
      if(!scope.containsAll(days) || target!=null && scope.size>1)return false
    }
    if((versions.isNotEmpty() || source.versions.isNotEmpty() || ReleaseChanges.capability(text)) &&
        !ReleaseChanges.supported(text,listOf(evidence),false))return false
    val quoted=quote.findAll(text).map{it.groupValues[1]}
    if(quoted.any{it !in source.text})return false
    val platforms=ResearchBrief.forRequest(text).platforms
    if(platforms.isNotEmpty() && !ResearchBrief.forRequest(source.text).platforms.containsAll(platforms))return false
    return true
  }

  // A weaker reference can be omitted only when one selected original
  // contains the entire standalone statement. Never join separate windows.
  fun supportedGroup(prefix:String,links:List<String>):Set<String>?{
    val claim=prefix.trim().removeSuffix(".").removeSuffix("。")
    if(claim.length !in 4..640 || !claim.any(Char::isLetter) || compound.containsMatchIn(claim) ||
        targets.size>1 || links.distinct().size!=links.size)return null
    var original=false
    val kept=mutableSetOf<String>()
    for(url in links){
      val candidates=sources[url]?:return null
      for(source in candidates){
        if(!belongs(claim,source))continue
        kept.add(url)
        if(source.page.verified && source.page.selectedByModel && source.page.disputedFields.isEmpty() &&
            source.hit.body.isNotBlank() && !source.hit.extracted && !source.hit.sourceTruncated &&
            sentences.splitToSequence(source.content).any{it.trim()==claim})original=true
      }
    }
    return kept.takeIf{original && it.size<links.size}
  }

  fun citation(line:String,at:Int,url:String):String {
    val candidates=sources[url]
    if(candidates!=null)checkedMarkers++
    val prefix=line.take(at).takeLast(640)
    val claim=clause(prefix)
    val parts=ReleaseDates.statements(claim)
    val accepted=when{
      candidates==null->false
      parts.size==1->candidates.any{belongs(claim,it)}
      quote.containsMatchIn(claim)->false
      else->parts.all{part->candidates.any{s->
        s.page.selectedByModel && s.page.verified && s.hit.body.isNotBlank() && belongs(part,s)
      }}
    }
    if(!accepted){
      rejected=true
      return if(english)" (citation not verified)" else "（引用未核实）"
    }
    cited=true
    if(claim.any(Char::isLetterOrDigit))hasCitedStatement=true
    return "<$url>"
  }

  // Covers unnumbered answers too. Keep code, literal links and other lines
  // untouched. Never copy material from a page into the user's prose.
  fun annotate(line:String):String {
    if(!mixed || line.isBlank())return line
    val pieces=boundary.split(line)
    if(pieces.size>128)return line
    return pieces.joinToString(""){part->
      if(GoalEvidence.disclosed(part) || part.trimStart().startsWith("https://"))return@joinToString part
      val candidate=rows.filter{it.preview}.firstOrNull{s->
        "<${s.hit.url}>" in part || s.content.isNotBlank() && part.contains(s.content,true) ||
          s.names.any{it.length>=2 && part.contains(it,true) && rows.none{other->!other.preview && other.text.contains(it,true)}}
      }?:return@joinToString part
      if(part.contains("<${candidate.hit.url}>") || belongs(part,candidate)){
        val trimmed=part.trimEnd()
        val body=trimmed.trimEnd(',','，','。',';','；','、','|')
        body+(if(english)" (search snippet only)" else "（仅据搜索摘要）")+part.substring(body.length)
      }else part
    }
  }
  companion object {
    private val han=Regex("""\p{IsHan}{2,}""")
    private val number=Regex("""(?<![\d.])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*%)?(?!\d)""")
    private val listPrefix=Regex("""^\s*\d+[.)、]\s+""")
    private fun quantities(text:String):Set<String>{
      val normalized=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC).replaceFirst(listPrefix,"")
      return number.findAll(normalized).map{m->
        val raw=m.value.filterNot{it==',' || it.isWhitespace()}
        val value=raw.removeSuffix("%")
        val decimal=if('.' in value)value.trimEnd('0').trimEnd('.') else value
        if(raw.endsWith('%'))"$decimal%" else decimal
      }.toSet()
    }
    private val compound=Regex("""[|,，、。;；!?！？<>\[\]&/与和及或并]|\.(?=\s|$)|\b(?:and|or|but|while|vs)\b""",RegexOption.IGNORE_CASE)
    private val sentences=Regex("""[。\r\n]|\.(?=\s|$)""")
    private val afterClaim=Regex("""\[\[S\d+\]\]\s*(?:[，,。;；|、]|\.\s)\s*""")
    private val literal=Regex("""\x60[^\x60\n]+\x60""")
    private fun clause(prefix:String):String{
      val line=afterClaim.split(prefix).last().replace(markers,"").trimEnd()
        .trimEnd('。','!','！','；',';')
      // Find prose boundaries without splitting on punctuation inside a
      // code span. Check the original text, including every numeric value.
      val prose=literal.replace(line){" ".repeat(it.value.length)}
      val cut=maxOf(prose.lastIndexOfAny(charArrayOf('。','；',';')),
        monthPeriod.replace(prose,"$1 ").lastIndexOf(". "))
      return line.substring(cut+1).trim()
    }
    // Only old callers lack claim metadata. A URL alone cannot verify a
    // specific version or date. Examples never enter this branch.
    fun requiresMaterial(prefix:String):Boolean {
      val text=clause(prefix.takeLast(640))
      return ReleaseEvidence.versions(text).isNotEmpty() || ReleaseDates.contains(text)
    }
    private val monthPeriod=Regex("""\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.\s+(?=\d)""",RegexOption.IGNORE_CASE)
    private val markers=Regex("""\[\[S\d+\]\]|<https://[^>]+>""")
    private val quote=Regex("""[“「]([^”」\n]{4,180})[”」]""")
    private val boundary=Regex("""(?<=[,，。;；、|])""")
    private val words=Regex("""[A-Za-z][A-Za-z0-9_-]{1,42}|[\u3400-\u9fff]{2,12}""")
    private val general=setOf("the","for","and","app","version","latest","release","date","new","changes","notes","stable","official","changelog","update","download","current","search","web","android","ios","windows","linux","macos")
  }
}
