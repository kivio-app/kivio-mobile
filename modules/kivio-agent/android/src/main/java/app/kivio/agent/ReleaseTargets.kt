package app.kivio.agent

/** A narrow reading of explicit product lists. Only local verification uses
 * this list. It cannot add a search, a link, or a document to a model prompt. */
internal object ReleaseTargets {
  // A dotted product label can look like an address. Only collapse it
  // when the user wrote it, the planner independently constrained the
  // publisher and the registrable brand agrees exactly. No new host,
  // path, operator, platform, or user text is added to a search.
  private val dotted=Regex("""(?i)(?<![a-z0-9_./@:-])([a-z][a-z0-9]{1,23})\.([a-z]{2,8})(?![a-z0-9_./@:?#-])""")
  // https://data.iana.org/TLD/tlds-alpha-by-domain.txt (version in the file).
  // A registrable-domain function has an implicit wildcard for unknown
  // suffixes. It cannot tell an identifier from a delegated DNS suffix.
  // Missing resource disables this optional normalization.
  private val roots by lazy {
    runCatching{ReleaseTargets::class.java.getResourceAsStream("/kivio/root-domains.txt")
      ?.bufferedReader()?.useLines{lines->lines.drop(1).map{it.trim().lowercase()}.toHashSet()}
      ?.takeIf{it.containsAll(listOf("com","org","net"))}}.getOrNull()
  }
  fun delegatedSuffix(host:String)=roots?.contains(host.substringAfterLast('.').lowercase())==true
  // An unavailable root list proves neither delegation nor its absence.
  fun nonDelegatedSuffix(host:String)=roots?.contains(host.substringAfterLast('.').lowercase())==false
  fun mentions(topic:PublicWeb.Topic,text:String)=topic.mentions(text) ||
    dotted.findAll(text).any{topic.namesProduct(it.value.replace(".",""))}

  // A local receipt for an already approved spelling, never a destination
  // or an additional query. Do not expose the original spelling to the model.
  class Spelling private constructor(private val name:String,private val host:String,private val versions:Set<String>){
    fun normalize(step:GoalStep):GoalStep{
      if(step.tool!="search" || step.target!="网页")return step
      val site=step.requiredSite.ifEmpty{PublicSearch.inlineSite(step.value)?:return step}
      if(!site.equals(host,true))return step
      // The same public name can qualify a subset or the whole set. Never
      // extend the spelling receipt to an unrelated key or another site.
      val keys=ReleaseEvidence.versions(step.value)
      if(keys.isEmpty() || !versions.containsAll(keys) ||
          !versions.containsAll(ReleaseEvidence.versions(step.objective)))return step
      val proof=name+" "+keys.joinToString(" ")
      return step.copy(value=publicLabel(step.value,host,proof),objective=publicLabel(step.objective,host,proof))
    }
    companion object {
      fun from(question:String,host:String):Spelling?{
        val name=dotted.findAll(question).map{it.value}.distinctBy{it.lowercase()}
          .singleOrNull{publicLabel(it,host,question)!=it}?:return null
        return Spelling(name,host,ReleaseEvidence.versions(question))
      }
    }
  }

  fun publicLabel(value:String,site:String,goal:String):String {
    if('.' !in value || site.isBlank() || !dotted.containsMatchIn(goal) ||
        ReleaseEvidence.versions(goal).isEmpty() || !PublicSearch.validSite(site))return value
    val host=PublicDocument.url("https://$site/")?.topPrivateDomain()?:return value
    val brand=host.substringBefore('.')
    val delegated=roots?:return value
    return dotted.replace(value){m->
      val word=m.value
      val joined=word.replace(".","")
      if(!joined.equals(brand,true) || PublicWeb.genericWord(brand) ||
          !dotted.findAll(goal).any{it.value.equals(word,true)} ||
          m.groupValues[2].lowercase() in delegated || PublicWeb.privateScope(word) ||
          PublicDocument.url("https://$word/")==null)
        word else joined
    }
  }
  // A site filter can displace the product from a version-only query.
  // Restore a matching, user-supplied brand locally for verification.
  // Never use a hostname by itself to certify a release or change I/O.
  private val qualifiers=Regex("""(?i)\b(?:dates?|when|was|were|of|on|stable|final|(?:web)?sites?|pages?|give|just|only|list|provide)\b""")
  fun evidenceTerm(term:String,site:String,goal:String):String {
    if(site.isBlank() || !PublicSearch.validSite(site))return term
    val version=ReleaseEvidence.versions(term).singleOrNull()?:return term
    if(version !in ReleaseEvidence.versions(goal))return term
    val words=PublicSearch.scopedTerms(term,site)?:return term
    if(PublicWeb.Topic(words.replace(qualifiers," ")).hasTerms)return term
    val host=PublicDocument.url("https://$site/")?.topPrivateDomain()?:return term
    val brand=host.substringBefore('.')
    if(brand.length<3 || PublicWeb.genericWord(brand) || !matches(publicLabel(goal,site,goal),brand))return term
    return "$brand $version"
  }
  private val prefix=Regex("""^(?:请|帮我|分别|查询|查一下|查查|查|比较|对比|核对|核实|看看|搜索|\b(?:please|find|check|compare)\b|\s){1,15}""",RegexOption.IGNORE_CASE)
  private val product=Regex("""(?:[a-zA-Z][a-zA-Z0-9_+-]{0,39}|[\u3400-\u9fff]{1,12})""")
  private val split=Regex("""\s*(?:、|和|与|及|\band\b|&)\s*""",RegexOption.IGNORE_CASE)
  private val clauses=Regex("""[，,；;\n]""")
  private val criteria=Regex("""\s*(?:的|只要|只查|仅查|仅需|只需|仅要|只看|['’]s\s+)\s*""")
  private val limit=Regex("""^(?:只要|只查|仅查|仅需|只需|仅要|只看)""")
  private val platform=setOf("ios","android","windows","linux","macos","安卓","苹果","桌面端","手机端")

  private fun requests(goal:String):Map<String,String>{
    val items=linkedMapOf<String,String>()
    // Treat a comma as a subject change only when the new clause names a
    // product and its own criteria. Otherwise keep a comma-separated field list.
    var names=emptyList<String>()
    for(part in clauses.split(goal)){
      val raw=part.trim().replaceFirst(prefix,"")
      val marker=criteria.find(raw)
      val labels=if(marker==null)emptyList() else split.split(raw.take(marker.range.first))
      if(marker!=null && labels.all{product.matches(it) && it.lowercase() !in platform}){
        names=labels
        for(name in labels){
          if(name in items || items.size>=6)return emptyMap()
          items[name]=raw.substring(marker.range.last+1).replaceFirst(limit,"")
        }
      }else if(names.isNotEmpty())for(name in names)items[name]=items.getValue(name)+"，"+part
    }
    return items.takeIf{it.size>=2 && it.values.all{v->GoalCoverage.fields(v,individual=true).isNotEmpty()}}.orEmpty()
  }

  fun byTerm(goal:String,pages:List<PublicPage>):Map<String,String>{
    val items=requests(goal)
    return if(items.keys.any{name->pages.any{matches(it.term,name)}})items else emptyMap()
  }
  fun matches(term:String,name:String)=Regex("(?<![a-z0-9_])"+Regex.escape(name)+"(?![a-z0-9_])",
    RegexOption.IGNORE_CASE).containsMatchIn(term)

  // Bind one selected table to one explicit subject. This local view must
  // never be used for navigation, quotation outside the row or discovery.
  fun rows(page:PublicPage,owner:String?,names:Set<String>):PublicPage{
    if(owner==null || !page.selectedByModel || !page.verified || page.source!="网页")return page
    return page.copy(hits=page.hits.map{hit->
      if(hit.extracted || hit.release!=null || names.none{it!=owner && matches(hit.body,it)})hit
      else PublicTable.rowsFor(hit.body,owner,names)?.let{row->
        hit.copy(body=row,remainingText="",passages=null)
      }?:hit
    })
  }

  // The user can have several goals even when the planner proposes one
  // query or no document has been obtained. This yields keys, not evidence.
  fun objectives(goal:String,page:PublicPage):List<String>?{
    if(page.source!="网页" || page.requestBlocked)return null
    val label=PublicSearch.question(goal,page.requiredSite)?:return null
    val names=byTerm(label,listOf(page)).keys
    if(names.isNotEmpty())return names.toList().takeIf{it.size in 2..5 && it.all{name->matches(page.term,name)}}
    if(page.requiredSite.isBlank())return null
    val keys=ReleaseEvidence.versions(label)
    if(keys.size !in 2..5 || GoalCoverage.Field.DATE !in GoalCoverage.fields(label))return null
    val publisher=PublicDocument.url("https://"+page.requiredSite+"/")?.topPrivateDomain()?:return null
    val name=publisher.substringBefore('.')
    if(name.length<3 || PublicWeb.genericWord(name) || !matches(label,name))return null
    // A publisher can maintain several products. An additional named
    // subject makes the association ambiguous; keep the original scope.
    val other=label.replace(Regex("(?i)(?<![a-z0-9_])"+Regex.escape(name)+"(?![a-z0-9_])")," ")
      .replace(qualifiers," ")
    if(PublicWeb.Topic(other).hasTerms)return null
    val words=PublicSearch.scopedTerms(page.term,page.requiredSite)?:return null
    val asked=ReleaseEvidence.versions(words)
    if(!keys.containsAll(asked))return null
    // A scoped query may contain only the user's exact keys. An extra
    // subject still prevents a publisher-wide association.
    val generic=!matches(words,name) && (asked!=keys || PublicWeb.Topic(words.replace(qualifiers," ")).hasTerms)
    if(generic && !(asked.isEmpty() && PublicSearch.boundDocument(goal,page) &&
        PublicSearch.namedPublisher(goal,page.requiredSite)==name))return null
    return keys.map{version->"$name $version"}
  }

  // Preserve whole rows (including disagreements) and literal sentences.
  // Never splice a number from one subject into a second subject's text.
  private val sentence=Regex("""(?<=[。！？\n])|(?<=\.)\s+""")
  fun passages(body:String,terms:List<String>,keep:Set<String>,tableOnly:Boolean=false):String?{
    if(body.length>200_000 || terms.size !in 2..5 || keep.isEmpty())return null
    val keys=terms.associateWith{ReleaseEvidence.versions(it).singleOrNull()}
    if(keys.values.all{it==null}){
      val rows=keep.map{PublicTable.rowsFor(body,it,terms.toSet())?:return null}
      return rows.joinToString(" ")
    }
    if(null in keys.values || keys.values.distinct().size!=terms.size)return null
    val wanted=keep.mapTo(mutableSetOf()){keys[it]?:return null}
    val found=mutableSetOf<String>()
    val selected=mutableListOf<String>()
    val table=PublicTable.END in body
    if(tableOnly && !table)return null
    val parts=if(table)body.split(PublicTable.END) else sentence.split(body)
    for((i,piece) in parts.withIndex()){
      val at=if(table)piece.indexOf("| ") else -1
      if(at>=0 && ReleaseEvidence.versions(piece.take(at)).any{it in wanted})return null
      val versions=if(at>=0 && i<parts.lastIndex)PublicTable.rowVersions(piece.substring(at))
        else ReleaseEvidence.versions(piece)
      if(versions.none{it in wanted})continue
      if(versions.size!=1)return null
      if(table){
        if(at<0 || i==parts.lastIndex)return null
        selected+=piece.substring(at)+PublicTable.END
      }else selected+=piece.trim()
      found.add(versions.single())
    }
    // The reader can show a partial table. When committing a selection
    // every approved key must actually occur in the chosen passages.
    return selected.takeIf{found==wanted || tableOnly && found.isNotEmpty()}?.joinToString(" ")
  }

  fun assessment(goal:String,pages:List<PublicPage>):List<PublicPage>{
    if(pages.isEmpty() || pages.any{it.source !in setOf("网页","GitHub Release","GitHub Releases")} ||
       GoalCoverage.fields(goal).isEmpty())return pages
    val names=byTerm(goal,pages).keys
    val page=pages.singleOrNull()
    if(names.isEmpty() && page!=null){
      val terms=objectives(goal,page)
      if(terms!=null){
        if(page.verified && page.selectedByModel && page.hits.isNotEmpty() && page.hits.all{it.body.isNotBlank()})
          return terms.map{page.copy(term=it)}
        // A failed lookup still owns all the user's objectives. These
        // placeholders cannot give titles, snippets or rejected bodies
        // the status of a read, or authorize a lookup in the next turn.
        if(!page.selectedByModel && !page.verified && !page.needsSource && page.hits.none{it.body.isNotEmpty()})
          return terms.map{PublicPage(page.source,it,requiredSite=page.requiredSite)}
      }
    }
    if(page!=null && names.size in 2..5 && page.source=="网页" && page.verified &&
        page.selectedByModel && names.all{matches(page.term,it)}){
      val projected=names.map{name->
        val selected=page.hits.mapNotNull{hit->
          if(hit.extracted || hit.release!=null || hit.body.isBlank())return@mapNotNull null
          PublicTable.rowsFor(hit.body,name,names)?.let{hit.copy(body=it,remainingText="",passages=null)}
        }
        page.copy(term=name,hits=selected)
      }
      // Keep the public receipt intact. A missing row stays missing. Do
      // not discard separate unstructured evidence or conflict signals.
      if(page.hits.size==1 && projected.any{it.hits.isNotEmpty()})return projected
    }
    val found=pages.mapNotNull{p->names.singleOrNull{matches(p.term,it)}}
    val missing=names.filterNot{it in found}
    return if(missing.isEmpty())pages else pages+missing.map{PublicPage("网页",it)}
  }
}
