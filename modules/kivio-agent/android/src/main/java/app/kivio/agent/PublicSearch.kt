package app.kivio.agent

import java.util.Locale

/** The planner normally returns a phone inspection directly. Some providers
 * select web search with the requested platform as a site filter. Recover
 * only when the user and the plan both identify the same source. A search
 * result, an app's UI and a remembered choice cannot select an application. */
internal object PublicSearch {
  const val RULE="\n理解用户想得到的结果和允许的来源。用 search 查公共资料，用 phone inspect 在设备应用内查阅。查阅和只打开首页不同。对照原请求，保留查证主题、时间、适用范围及具体交付要求，区分必需、备选与禁止的来源。限定平台或站点的公开检索用 search_web，在该步 requiredSite 写其公开域名（无协议、路径、账号或端口），query 只写主题关键词，不重复平台名、域名或搜索语法，objective 保留要核实的内容、发布者身份和范围。各个必需来源分别建步，不要求限定网站则省略。用户评价、原帖、第三方观点不能用产品介绍或厂商宣传代替。只允许应用内查阅或网页无法取得所需内容时考虑换工具。设备读数、账号、订单、消息和记忆不进入检索词或公开目标。"

  // A site is a filter over search receipts. It never becomes a URL to
  // open. Public-post hosts use the existing canonical post reader only.
  private val domain=Regex("""[a-zA-Z0-9.-]+""")
  fun validSite(raw:String):Boolean{
    if(!domain.matches(raw) || !PublicLookup.valid("网页","site:$raw") || PublicWeb.privateScope(raw))return false
    val host=raw.lowercase()
    return PublicWeb.isPlatformLink("https://$host/") ||
      PublicDocument.url("https://$host/")?.let{it.host==host && it.topPrivateDomain()!=null}==true
  }
  fun matchesSite(host:String,url:String):Boolean{
    if(host.isBlank())return true
    if(!validSite(host))return false
    if(PublicWeb.isPlatformLink("https://$host/"))return PublicWeb.postLink(url)==url
    val actual=PublicDocument.url(url)?.host?:return false
    return actual==host || actual.endsWith(".$host")
  }
  private val filter=Regex("""(?i)(?:^|\s)site:([^\s]+)(?=\s|$)""")
  fun inlineSite(value:String)=filter.findAll(value).singleOrNull()?.groupValues?.get(1)?.lowercase()

  // A DNS suffix cannot tell a file or command from a source. Bind only
  // domains in a source position, including lists governed by one modifier.
  // These spans never supply a search term or an address to open.
  private val bareSite=Regex("""(?i)(?<![a-z0-9_./@+%#?&=-])(?:[a-z0-9-]+\.)+[a-z]{2,63}(?![a-z0-9_/@:+%#&=-]|[.?](?!\s|$))""")
  private val sourceBefore=Regex(
    """(?:[只仅](?:能|允许)?(?:查[询看找]?|搜索?|检索|看|读|使?用|限于?|参考|访问|通过|在|从)|限定[于在为]?|来源[为是]?|网站|站点|官网|从|通过|去|""" +
    """\b(?:sources?|websites?|via|from|according to|(?:limited|restricted) to|(?:only|exclusively)(?:\s+(?:search|check|use|consult|read|on|at))?))\s*[:：]?\s*["“‘'「(（]*$""",RegexOption.IGNORE_CASE)
  // In "term only on site", the qualifier belongs to the following source.
  private val sourceAfter=Regex("""^["”’'」)）]*\s*(?:上(?:的|查|搜|找|看|读|核实|核对)|官网|网站|站内|为准|作为来源|で検索|のみ|だけ|에서|만|\bonly\b(?!\s+(?:on|from|via)\b))""",RegexOption.IGNORE_CASE)
  private val siteJoin=Regex("""\s*(?:[、,，和与及或]|以及|and|or)\s*""",RegexOption.IGNORE_CASE)
  private data class SourcesInText(val sites:Set<String>,val publishers:Set<String>)
  fun sourceNames(text:String)=namedSites(text).let{it.sites+it.publishers}
  private fun namedSites(text:String):SourcesInText{
    val matches=bareSite.findAll(text).filter{validSite(it.value)}.toList()
    val names=mutableSetOf<String>()
    val publishers=mutableSetOf<String>()
    // A user-supplied URL can constrain a source, but never authorizes
    // opening a URL constructed by the planner or a page.
    for(match in link.findAll(text)){
      if(sourceBefore.containsMatchIn(text.take(match.range.first)) ||
        sourceAfter.containsMatchIn(text.drop(match.range.last+1))){
        PublicDocument.url(match.value)?.host?.let(names::add)
      }
    }
    var i=0
    while(i<matches.size){
      val start=i
      while(i+1<matches.size && siteJoin.matches(text.substring(matches[i].range.last+1,matches[i+1].range.first)))i++
      val before=text.take(matches[start].range.first)
      val after=text.drop(matches[i].range.last+1).trimStart()
      if(sourceBefore.containsMatchIn(before) || sourceAfter.containsMatchIn(after) ||
          (before.isBlank() || before.trimEnd().endsWith("在")) && checking.matchesAt(after,0) ||
          before.isBlank() && (after.trimEnd('.','。').isEmpty() || after.startsWith("：")) ||
          matches[start].value.startsWith("www.",true) || platforms.any{it.domainIn(matches[start].value)}){
        for(index in start..i){
          val label=matches[index].value.lowercase()
          // A publisher spelling can resemble a domain without having a
          // delegated suffix. Only a real domain can constrain the host.
          publishers+=label
          if(ReleaseTargets.delegatedSuffix(label))names+=label
        }
      }
      i++
    }
    return SourcesInText(names,publishers)
  }

  // A user-provided source and the question about it have different
  // lifetimes. Only the current turn may use the literal HTTPS address.
  // Ambiguous boundaries, rewritten addresses and mixed origins fail closed.
  private val link=Regex("""(?<![^\s，。；、（(])https://[^\s，。；、）)]+(?=$|[\s，。；、）)])""")
  fun requestedHost(prompt:String):String?{
    if(prompt.length !in 1..8000 || "https://" !in prompt)return null
    val source=link.findAll(prompt).singleOrNull()?:return null
    val host=PublicDocument.url(source.value)?.host?:return null
    return host.takeIf{reading(prompt,source) && question(prompt,it)!=null}
  }
  // Identity for local assessment only. A generic query may describe
  // the page rather than the product. A redirect or another result must
  // not inherit this exception, even under the same publisher.
  fun boundDocument(prompt:String,page:PublicPage):Boolean{
    if(requestedHost(prompt)!=page.requiredSite)return false
    val source=literal(prompt,page.requiredSite)?.value?:return false
    return page.hits.all{it.url==source}
  }
  // The link is a reference to a document. Its path is never evidence of a
  // request to read. Classify the surrounding user text, not URL contents.
  private fun reading(prompt:String,source:MatchResult):Boolean{
    val words=prompt.replaceRange(source.range,"原文 document")
    return !noRead.containsMatchIn(words) && explicitRead.containsMatchIn(words)
  }
  private fun literal(prompt:String,site:String):MatchResult?{
    if(prompt.length !in 1..8000 || !validSite(site) || PublicWeb.isPlatformLink("https://$site/") ||
        PublicWeb.privateScope(prompt) || !permittedSite(constraints(prompt),site,false))return null
    val match=link.findAll(prompt).singleOrNull()?:return null
    val raw=match.value
    if(raw.any{it in "?#@%"} || raw.any{it.isISOControl()})return null
    val address=PublicDocument.url(raw)?:return null
    return match.takeIf{address.toString()==raw && matchesSite(site,raw)}
  }

  // Keep the user's meaning, never a URL or a planner's summary. The
  // ordinary transcript and memory filters still apply before handoff.
  fun question(prompt:String,site:String):String?{
    if(prompt.length !in 1..8000 || !MemoryPolicy.mayLearn(prompt) || PublicWeb.privateScope(prompt))return null
    val words=if("://" in prompt){
      val source=literal(prompt,site)?:return null
      prompt.replaceRange(source.range," ")
    }else prompt
    return RecentDialogue.safeQuestion(ReleaseTargets.publicLabel(words,site,words))
  }

  // The model independently chose a body read on this site. Bind it to
  // the exact document the user asked to read, never a model-generated URL.
  fun requestedSource(prompt:String,q:PublicLookup.Query):PublicHit?{
    if(!q.siteAllowed() || q.requiredSite.isEmpty() || !q.requireBody || q.postSite ||
        q.discoveryOnly || q.otherIndex || q.objective.isNullOrBlank() ||
        prompt.length !in 1..8000)return null
    val match=literal(prompt,q.requiredSite)?:return null
    if(!reading(prompt,match))return null
    val rest=prompt.replaceRange(match.range," ")
    val label=ReleaseTargets.publicLabel(rest,q.requiredSite,rest)
    if(siteOrUrl.containsMatchIn(label) || RecentDialogue.safeQuestion(label)==null)return null
    return PublicHit("",match.value)
  }

  // The publisher must also be named in the user's words. A personal
  // subdomain or a label found only in the URL is never public context.
  fun namedPublisher(prompt:String,host:String):String?{
    val root=PublicDocument.url("https://$host/")?.topPrivateDomain()?:return null
    if(host!=root && host!="www.$root")return null
    val label=root.substringBefore('.')
    val question=question(prompt,host)?:return null
    return label.takeIf{it.length>=3 && PublicWeb.indexTerm(it) && !PublicWeb.genericWord(it) &&
      ReleaseTargets.matches(question,it) && mayClarify(question) && !namedEngine.containsMatchIn(question)}
  }
  // The model may prepare an inexpensive second query before seeing any
  // external content. No new word, source, URL or search operator can be
  // added. More general reformulations still require a fresh model decision.
  fun shorter(original:String,proposal:String?):String?{
    val candidate=proposal?.trim()?.takeIf{it.length in 2 until original.length && PublicWeb.indexTerm(it)}
      ?:return null
    if(!PublicWeb.indexTerm(original))return null
    val split=Regex("""\s+""")
    val words=original.trim().split(split)
    val fewer=candidate.split(split)
    if(fewer.size>=words.size || fewer.none{word->word.any(Char::isLetter)})return null
    var at=0
    for(word in fewer){
      while(at<words.size && !words[at].equals(word,true))at++
      if(at==words.size)return null
      at++
    }
    return fewer.joinToString(" ")
  }
  private val siteMarker=Regex("""(?i)(?<![a-z0-9_])site:""")
  private val literal=Regex("""[\p{L}\p{M}\p{N}._+-]{1,64}""")
  // The model asked to search again. If exactly one term distinguishes
  // this goal from every sibling and is absent from the originals, make
  // that term an exact match. Do not add or remove any public words.
  fun focusedTerms(q:PublicLookup.Query,documents:Collection<PublicHit>,goals:List<PublicLookup.Query>):String?{
    if(q !in goals || q.requiredSite.isBlank() || !q.canSwitchIndex || q.postSite || !q.requireBody ||
        q.otherIndex || q.discoveryOnly || !q.siteAllowed() || documents.isEmpty() || documents.any{it.body.isBlank() || it.remainingText.isNotEmpty() ||
        it.sourceTruncated || it.extracted || it.passages!=null})return null
    val words=q.publicWords?:return null
    val terms=words.split(' ')
    if(terms.size !in 2..12 || terms.any{!literal.matches(it)})return null
    val term=terms.singleOrNull{word->
      word.length>=2 && word.any(Char::isLetterOrDigit) && !PublicWeb.genericWord(word) &&
        goals.all{it==q || !ReleaseTargets.matches(it.publicWords?:return null,word)} &&
        documents.none{ReleaseTargets.matches(it.body,word)}
    }?:return null
    return terms.joinToString(" "){if(it==term)"\"$it\"" else it}.takeIf{PublicWeb.indexTerm(it)}
  }

  // These list separators mean the same thing to the index. Do not
  // strip arbitrary punctuation, operators, or a destination.
  private fun separators(text:String)=text.replace('、',',').replace('，',',')
  fun scopedTerms(text:String,host:String,intent:SearchIntent?=null):String?{
    if(!PublicLookup.valid("网页",text))return null
    val suffix=filter.findAll(text).singleOrNull()
    if(suffix!=null && !suffix.groupValues[1].equals(host,true))return null
    // A model may repeat the exact bound host in prose. Keep only the
    // host-controlled filter. Never strip a path, URL or a different host.
    val raw=if(suffix==null)text else text.removeRange(suffix.range)
    val words=raw.split(' ').filterNot{it.isEmpty() || it.equals(host,true)}.joinToString(" ")
    return separators(words).takeIf{PublicWeb.indexTerm(it,intent)}
  }

  // Retain an explicit reading requirement even when a provider shortens
  // the objective to just its search terms. This flag cannot authorize I/O.
  private val explicitRead=Regex("""(?:阅读|读一读|读一下|通读|读完|读取|查看|核对|打开|读).{0,18}(?:原文|全文|正文|原始文档|文章|发布说明|更新日志|官网|官方网站)|\b(?:read|open|review|consult)\b.{0,48}\b(?:originals?|full text|articles?|pages?|websites?|documents?|release notes|changelogs?)\b""",RegexOption.IGNORE_CASE)
  private val noRead=Regex("""(?:不用|不要|无需|禁止|别)(?:再|去)?(?:阅读|查看|打开|读)|只看摘要|\b(?:do not|don't|without|avoid|skip)\s+(?:read|open|review)|\bsnippets? only\b""",RegexOption.IGNORE_CASE)
  private const val OFFICIAL="""\bofficial\s+(?:[\p{L}\p{N}._+-]+\s+){0,3}(?:sites?|websites?|pages?|docs)\b"""
  private val verifySite=Regex("""(?:官网|官方(?:网站|页面|文档)).{0,14}(?:核实|核对|查证|确认)|(?:核实|核对|查证|确认).{0,14}(?:官网|官方网站)|\b(?:verify|confirm|check)\b.{0,36}"""+OFFICIAL,RegexOption.IGNORE_CASE)

  // This only bypasses the optional closed-choice classifier. That endpoint
  // cannot plan a lookup, inspect the page or answer a question. Leave the
  // full planner in charge even if the request is mixed or quoted.
  private val publisherSite=Regex("官网|官方网站|"+OFFICIAL,RegexOption.IGNORE_CASE)
  fun needsPlanner(prompt:String):Boolean {
    val words=constraints(prompt)
    return !declined.containsMatchIn(words) && !noRead.containsMatchIn(words) &&
      !appOnlyOrPrivate.containsMatchIn(prompt) && !privateTask.containsMatchIn(prompt) &&
        (explicitRead.containsMatchIn(words) || publisherSite.containsMatchIn(words) ||
        web.containsMatchIn(words) || broad.containsMatchIn(words) || requestedHost(prompt)!=null)
  }

  // Multiple ways to identify one thing are not independent deliverables.
  // Let one reviewer see the model's other leads and decide whether they
  // are worth trying. Keep every separate subject and source constraint.
  fun oneInquiry(prompt:String,plan:GoalPlan):GoalPlan{
    if(plan.steps.size<2 || plan!=GoalPlan(plan.steps) ||
        plan.steps.any{it.tool!="search" || it.target!="网页"})return plan
    val subject=PublicName.subject(prompt)?:return plan
    // A separate, scoped source is still an independent obligation.
    // Its presence must not multiply the same unrestricted inquiry.
    val queries=plan.steps.map{planned(it,prompt)}
    val related=queries.indices.filter{i->
      val q=queries[i]
      q.nameKey==subject && q.canSwitchIndex && q.publicWords==q.text &&
        q.requiredSite.isEmpty() && q.siteAllowed() && PublicWeb.indexTerm(q.text) &&
        ReleaseEvidence.versions(q.text).isEmpty()
    }
    if(related.size<2)return plan
    val question=RecentDialogue.safeQuestion(prompt)?:return plan
    val start=related.first()
    val other=related.map{queries[it].text}.distinct().drop(1)
    val primary=plan.steps[start].copy(objective=question,requireBody=related.any{queries[it].requireBody},
      alternativeQueries=other)
    AgentTiming.SEARCH_ALTERNATIVES.mark()
    return plan.copy(steps=plan.steps.mapIndexedNotNull{i,step->
      when{
        i==start->primary
        i in related->null
        else->step
      }
    })
  }

  /** These are the planner's public arguments, separate from the prompt.
   * The host checks disclosure, never guesses a topic or a desired answer. */
  fun planned(step:GoalStep,prompt:String)=planned(step,prompt,emptyList())

  fun planned(step:GoalStep,prompt:String,inspections:List<GoalStep>):PublicLookup.Query{
    require(step.tool=="search" && PublicLookup.valid(step.target,step.value))
    if(step.target!="网页")return PublicLookup.Query(step.target,step.value)
    val inline=inlineSite(step.value)
    // A literal user document can further constrain an otherwise unscoped
    // web proposal. Never replace a different site chosen by the planner.
    val provided=requestedHost(prompt)
    val required=step.requiredSite.lowercase().ifEmpty{inline?:provided.orEmpty()}
    val scoped=required.isNotBlank()
    val publicTerm=if(scoped)separators(ReleaseTargets.publicLabel(step.value,required,prompt)) else step.value
    val publicPrompt=if(scoped)ReleaseTargets.publicLabel(prompt,required,prompt) else prompt
    val (named,publishers)=namedSites(publicPrompt)
    val explicit=inlineSite(publicPrompt)?.takeIf{it==required}
    val bound=explicit!=null || named.any{required==it || required=="www.$it"}
    // A site suggested by the planner can narrow a lookup for user-supplied
    // symbols. It cannot make a publisher name into a search literal.
    val intent=SearchIntent.from(step,publicPrompt,required,inspections.isEmpty(),publishers)
    val words=if(scoped)scopedTerms(publicTerm,required,if(bound)intent else intent?.beforeSiteBinding())
      else publicTerm.takeIf{PublicWeb.indexTerm(it,intent)}
    val term=if(scoped && words!=null)"site:$required $words" else publicTerm
    val objective=step.objective.takeIf{it.isNotBlank() && !PublicWeb.privateScope(it)}
      ?.let{ResearchReview.objective(ReleaseTargets.publicLabel(it,required,prompt),intent)}.orEmpty().ifBlank{term}
    // Parse negatives on the normalized wording. In 分别查 and 分别阅读,
    // 别 belongs to 分别. Disclosure checks still see the unmodified prompt.
    val scope=lookupScope(prompt,inspections,bound)
    val posts=scoped && PublicWeb.isPlatformLink("https://$required/")
    // A malformed or dropped explicit filter must not become an
    // unrestricted query. Do not copy the user's wording to fix it.
    val missing=!scoped && (siteMarker.containsMatchIn(step.value) || siteMarker.containsMatchIn(prompt)) ||
      named.isNotEmpty() && !bound
    // The model supplies independent public terms. A data-category noun
    // in a discussion cannot itself disclose a value. Do not grant a
    // mixed task, private context, a new source or a private argument.
    val privateRequest=PublicWeb.privateScope(prompt) && (inspections.isNotEmpty() ||
      privateTask.containsMatchIn(prompt) || !PublicWeb.categoryOnly(prompt))
    val veto=!scoped && (declined.containsMatchIn(scope) || nativeOnly.containsMatchIn(scope) ||
      appOrPrivate.containsMatchIn(accessWords(scope)) || privateRequest)
    val rejection=when{
      veto->WebRejection.SCOPE
      missing || scoped && !validSite(required) || inline!=null && inline!=required->WebRejection.SITE
      scoped && !permittedSite(scope,required,posts,bound)->WebRejection.SCOPE
      words==null || !PublicLookup.valid("网页",term)->WebRejection.TERMS
      else->null
    }
    if(rejection!=null){
      when(rejection){
        WebRejection.SCOPE->AgentTiming.SEARCH_REJECT_SCOPE
        WebRejection.SITE->AgentTiming.SEARCH_REJECT_SITE
        WebRejection.TERMS->{
          PublicWeb.termIssue(publicTerm,intent)?.let{WebTools.rejection(it).marker.mark()}
          AgentTiming.SEARCH_REJECT_TERMS
        }
      }.mark()
      return PublicLookup.Query("网页",step.value,posts=PublicLookup.PostAccess.DENIED,
        objective=objective,allowService=false,requiredSite=required.takeIf(::validSite).orEmpty(),siteDenied=true,
        rejection=rejection,allowOriginalRead=false)
    }
    val site=PublicWeb.scopedWords(term,intent)?.first
    // Check the actual outbound words separately. A dotted identifier in
    // the question is not itself an outbound URL or a grant to a service.
    val disclosure=bareSite.replace(publicPrompt){if(validSite(it.value))" " else it.value}
    val publicRequest=(!scoped || site!=null) && !engineConstraint(prompt) &&
      !siteOrUrl.containsMatchIn(disclosure) &&
      !appOnlyOrPrivate.containsMatchIn(accessWords(scope)) &&
      !privateTask.containsMatchIn(prompt) && !declined.containsMatchIn(scope)
    val share=publicRequest && !PublicWeb.privateScope(prompt)
    // A category in an explicitly quoted title is not part of a separate
    // public query. Bind only the tool words. Neither that title nor the
    // user's objective grants an extra provider, read or extraction.
    val independent=publicRequest && !share && !scoped && inspections.isEmpty() &&
      intent?.permitsTopic(prompt)==true
    val allowRead=!noRead.containsMatchIn(scope)
    // The configured service can be used for the initial public query only.
    return PublicLookup.Query("网页",term,posts=if(posts)PublicLookup.PostAccess.REQUIRED_X else PublicLookup.PostAccess.DENIED,
      backupTerms=term.takeIf{share && PublicWeb.backupTerm(it)},catalog=PublicLookup.Catalog.EXCLUDED,
      indexTerms=term.takeIf{share || independent},objective=objective,indexSite=site.takeIf{share},
      intent=if(share || scoped)intent else intent?.localOnly(),
      allowOriginalRead=allowRead,requireBody=allowRead &&
        (step.requireBody || provided!=null || explicitRead.containsMatchIn(scope) || verifySite.containsMatchIn(scope) ||
          scoped && !posts && GoalCoverage.Field.DATE in GoalCoverage.fields(scope)),
      allowService=share && !scoped && !siteOrUrl.containsMatchIn(publicPrompt) &&
        (web.containsMatchIn(prompt) || broad.containsMatchIn(prompt)),requiredSite=required,
      ifEmpty=if(share && !scoped)shorter(term,step.ifEmpty) else null,
      // This can reduce optional work only. A request for current, scoped
      // or specifically verified material keeps the ordinary evidence path.
      backgroundSearch=step.backgroundSearch && share && !scoped && site==null &&
        !step.requireBody && !explicitRead.containsMatchIn(scope) && !verifySite.containsMatchIn(scope) &&
        !checking.containsMatchIn(scope) && !web.containsMatchIn(scope) && !broad.containsMatchIn(scope) &&
        !PublicWeb.requiresCurrent(prompt) && GoalCoverage.fields(prompt).isEmpty(),
      alternativeQueries=if(share && !scoped)step.alternativeQueries else emptyList(),
      nameKey=if(share && !scoped && site==null && !explicitRead.containsMatchIn(scope) &&
          allowRead)PublicName.inquiry(prompt,term) else null)
  }

  // A malformed argument can use the owner's one correction. The
  // original site remains a ceiling for the replacement. A model path is
  // never converted to a read grant or silently dropped from an actual query.
  fun termRepair(plan:GoalPlan,prompt:String):List<String>?{
    val only=plan.steps.singleOrNull()
    if(only!=null && only.tool=="search" && only.target=="网页" && only.requiredSite.isEmpty() &&
        !siteMarker.containsMatchIn(only.value) && prompt.isNotBlank() &&
        plan==GoalPlan(plan.steps,continues=plan.continues,replyDepth=plan.replyDepth)){
      // No replacement site, URL or account. Only edit malformed words
      // after the original request passes scope checks, before dispatch.
      val issue=PublicWeb.termIssue(only.value)
      if(issue!=PublicWeb.TermIssue.FORMAT &&
          !(issue==PublicWeb.TermIssue.PRIVATE && PublicWeb.categoryOnly(only.value)))return null
      val query=planned(only,prompt)
      return listOf("").takeIf{query.requiredSite.isEmpty() && query.rejection==WebRejection.TERMS}
    }
    if(prompt.isBlank() || plan!=GoalPlan(plan.steps,continues=plan.continues) ||
        plan.steps.any{it.tool!="search" || it.target!="网页"})return null
    val scope=constraints(prompt)
    val sites=plan.steps.map{step->
      val inline=filter.findAll(step.value).singleOrNull()?.groupValues?.get(1)?.substringBefore('/')?.lowercase()
      val host=step.requiredSite.ifEmpty{inline?:return null}
      if(inline!=null && inline!=host || !validSite(host) || PublicWeb.isPlatformLink("https://$host/") ||
          !permittedSite(scope,host,false))return null
      host
    }
    return sites.takeIf{plan.steps.any{planned(it,prompt).siteDenied}}
  }

  // Historical wording can veto disclosure, never opt into a service.
  fun mayClarify(words:String)=RecentDialogue.safeQuestion(words)!=null &&
    !declined.containsMatchIn(constraints(words)) && !privateTask.containsMatchIn(words) &&
    !appOnlyOrPrivate.containsMatchIn(words)

  // Only a fan-out of independent, read-only tasks can have separate
  // constraints. Never remove a privacy or source boundary. Only project
  // the ambiguous operators in a device clause, never the outbound words.
  private val sentences=Regex("""[。！？；!?;\n]+|(?<=\.)\s+""")
  private val sourceReference=Regex("""源|网站|官网|站点|链接|联网|搜索|检索|原文|摘要|\b(?:sources?|sites?|websites?|links?|internet|search|browse)\b""",RegexOption.IGNORE_CASE)
  private data class ReadClause(val text:String,val linked:Boolean){
    fun binds(step:GoalStep):Boolean{
      if(linked)return false
      if(step.target.isNotBlank() && (text.contains(step.target,true) ||
          AssistantTasks.mentionsCapability(text,step.target)))return true
      // A display name may be localized. The objective can instead quote
      // a complete, independent clause from the user's own request.
      val quotes=step.objective.split(boundary).map{it.trim().trimEnd('.')}.filter{
        it.isNotEmpty() && !prohibition.containsMatchIn(it) && !exclusion.containsMatchIn(it)
      }
      return quotes.isNotEmpty() && text.split(boundary).any{part->
        quotes.any{it.equals(part.trim().trimEnd('.'),true)}
      }
    }
  }

  private fun sourceClause(part:String)=web.containsMatchIn(part) || sourceReference.containsMatchIn(part) ||
    siteOrUrl.containsMatchIn(part) || siteMarker.containsMatchIn(part) || namedEngine.containsMatchIn(part) ||
    noRead.containsMatchIn(part) || platforms.any{it.named(part)!=null} || bareSite.containsMatchIn(part)

  private fun readClauses(full:String,bound:Boolean=false):List<ReadClause>?{
    if(declined.containsMatchIn(full) || privateTask.containsMatchIn(full) ||
      PublicWeb.privateScope(full) || appOrPrivate.containsMatchIn(full) || nativeOnly.containsMatchIn(full))return null
    val parts=full.split(sentences)
    if(parts.size<2 || !bound && parts.none{web.containsMatchIn(it) && !exclusion.containsMatchIn(it)})return null
    return parts.map{ReadClause(it,sourceClause(it))}
  }

  // Missing ownership is a reason to expand the planner, never permission
  // to remove a restriction. No tool has been dispatched at this point.
  fun needsReadBinding(prompt:String):Boolean{
    if(!prohibition.containsMatchIn(prompt) && !exclusion.containsMatchIn(prompt))return false
    return readClauses(constraints(prompt))?.any{!it.linked &&
      (prohibition.containsMatchIn(it.text) || exclusion.containsMatchIn(it.text))}==true
  }

  private fun lookupScope(prompt:String,inspections:List<GoalStep>,bound:Boolean):String{
    val full=constraints(prompt)
    if(inspections.isEmpty())return full
    val parts=readClauses(full,bound)?:return full
    var device=false
    return parts.joinToString("。"){part->
      val local=inspections.any(part::binds)
      val applies=local || device && !part.linked && exclusion.matchesAt(part.text.trimStart(),0)
      device=local
      if(applies)part.text.replace(prohibition," ").replace(exclusion," ") else part.text
    }
  }

  private val positiveConstraint=Regex("""只在|仅限|必须|\bmust\b""",RegexOption.IGNORE_CASE)
  private fun accessWords(prompt:String)=prompt.replace(positiveConstraint," ")
  private fun permittedSite(prompt:String,host:String,post:Boolean,bound:Boolean=false):Boolean{
    // An exclusive source is still a public source. Keep actual app-only
    // restrictions, private goals and explicit search vetoes in force.
    val access=accessWords(prompt)
    val scope=access.replace(Regex("""[只仅](?=查|搜|看|读|从|用)|\bonly\b""",RegexOption.IGNORE_CASE)," ")
    // With a user-named site and matching structured filter, an ambiguous
    // qualifier in a separate sentence need not veto the source. Explicit
    // lookup refusals, private data and app-only boundaries remain global.
    val excluded=if(bound)scope.split(sentences).any{sourceClause(it) && exclusion.containsMatchIn(it)}
      else exclusion.containsMatchIn(scope)
    if(declined.containsMatchIn(scope) || rejected.containsMatchIn(scope) || excluded ||
       privateTask.containsMatchIn(scope) || PublicWeb.privateScope(scope) ||
       appOnlyOrPrivate.containsMatchIn(access) || nativeOnly.containsMatchIn(prompt))return false
    if(siteMarker.containsMatchIn(prompt) && filter.findAll(prompt).none{it.groupValues[1].equals(host,true)})return false
    val platform=platforms.firstOrNull{it.domains.any{d->host==d || host.endsWith(".$d")}}
    if(post && (platform==null || platform.named(prompt)==null && !platform.domainIn(prompt)))return false
    return !post || !namedEngine.containsMatchIn(prompt)
  }

  private class Platform(val names:List<String>,val domains:Set<String>){
    fun matches(label:String)=names.any{it.equals(label,true)}
    private val literal=Regex("(?<![a-z0-9_@.])(?:"+names.joinToString("|"){Regex.escape(it)}+")(?![a-z0-9_]|\\.(?!\\s|$))",RegexOption.IGNORE_CASE)
    fun named(text:String)=literal.find(text)
    private val domain=Regex("(?<![a-z0-9_@.])(?:www\\.)?(?:"+domains.joinToString("|"){Regex.escape(it)}+")(?![a-z0-9_.])",RegexOption.IGNORE_CASE)
    fun domainIn(text:String)=domain.containsMatchIn(text)
    fun requested(text:String):String?{
      val hit=named(text)?:return null
      val prefix=text.take(hit.range.first)
      val suffix=text.drop(hit.range.last+1)
      return if(from.containsMatchIn(prefix) || inside.containsMatchIn(suffix))hit.value else null
    }
    fun identified(query:String):Boolean{
      val sites=site.findAll(query).toList()
      if(sites.isNotEmpty())return sites.all{it.groupValues[1].lowercase().removePrefix("www.") in domains}
      return named(query)!=null || domainIn(query)
    }
  }
  private val from=Regex("""(?:在|去|到|通过|用|\b(?:on|in|from|using|via|search|check|sur|en|auf))\s*$""",RegexOption.IGNORE_CASE)
  private val inside=Regex("""^\s*(?:上|里|内|应用|客户端|app\b|で|에서)""",RegexOption.IGNORE_CASE)
  private val site=Regex("""(?:^|\s)site:([^\s/]+)""",RegexOption.IGNORE_CASE)
  private val restricted=Regex("""网页|网站|别打开|不要|不用|禁止|不许|仅用|别用|不通过|不在|排除|://|(?:在|用|通过)(?:[^，。 ]{0,10})浏览器(?:上|里|中|打开|去)|\b(?:web|website|only|without|never|not|avoid|skip|don't|don’t|instead|except|(?:in|via|using|use|with|through) (?:\w+ )?browser)\b""",RegexOption.IGNORE_CASE)
  private val platforms=listOf(
    Platform(listOf("X","Twitter","推特"),setOf("x.com","twitter.com")),
    Platform(listOf("Reddit"),setOf("reddit.com")),
    Platform(listOf("微博","Weibo"),setOf("weibo.com","weibo.cn")),
    Platform(listOf("小红书","Rednote","Xiaohongshu"),setOf("xiaohongshu.com"))
  )
  private val exclusion=Regex("""不要|不用|不许|别用|不通过|不在|别查|排除|禁止|只(?:查|搜|看|读|从|用)|仅(?:查|搜|看|读|从|用)|\b(?:only|without|never|not|avoid|skip|don't|don’t|instead|except|exclude)\b""",RegexOption.IGNORE_CASE)
  private val rejected=Regex("""(?:别|不)(?:在|去|查|搜|看|打开|从)|拒绝|不包括|跳过|绕开|\b(?:exclude|excluding|no|neither)\b""",RegexOption.IGNORE_CASE)
  private val broad=Regex("""全网|全平台|不限来源|所有公开来源|\b(?:all public sources|across the web)\b""",RegexOption.IGNORE_CASE)
  // “别上网查” mentions the web and a lookup verb but rules that source
  // out. Do not turn a correct single-app proposal into a missing task.
  private val declined=Regex("""(?:不[要用]?|勿|别|无需|无须|禁止|不必)\s*(?:再|再次|重新|重复|另外|另外再|去|允许|使用|通过)?\s*(?:上网|联网|互联网|网络|网上|网页|全网|查|看|搜|找|打开)|""" +
    """\b(?:(?:no|without|skip|avoid)\s+(?:the\s+)?(?:web|online)|no\s+(?:(?:more|further)\s+)?searches|(?:without|avoid|skip)\s+(?:searching|browsing)|(?:do not|don['’]t)\s+(?:search|browse|look up))\b""",RegexOption.IGNORE_CASE)
  fun declinesLookup(prompt:String)=declined.containsMatchIn(constraints(prompt))

  // A general plan may be malformed even when the user only needs public
  // information. Permit the owner to try the read-only contract first in
  // that repair slot. No query or tool is selected by this hint.
  fun canRecoverRead(prompt:String)=checking.containsMatchIn(prompt) && !needsPlanner(prompt) &&
    ResolutionPolicy.eligible(prompt) && !declinesLookup(prompt) && !PublicWeb.privateScope(prompt)

  // A source check only. Do not create a search term or infer an app from
  // a product, a link, an alternative or a conditional fallback.
  private val web=Regex("""(?:互联网|网上|上网|网络上|网页(?!版)|全网)(?:搜索|检索|查询)?|(?:网络|联网)(?:搜索|检索|查询|(?=\s*(?:查|搜|找|和|与|及|、)))|\b(?:(?:the\s+)?web(?!\s+(?:app|page|browser|version)\b)(?:\s+search)?|online)\b""",RegexOption.IGNORE_CASE)
  private val checking=Regex("""查|搜|看|找|核实|检索|\b(?:search|check|look|find|verify|read|compare|get)\b""",RegexOption.IGNORE_CASE)
  private val alternatives=Regex("""或|如果|要是|否则|不到|失败|只在|仅在|仅限|别开|如何|怎[么麼](?:查|搜|在|用|去|让)|为什[么麼]|的方法|翻译|举例|例如|复述|[“”「」"：‘]|(?:^|\s)'[^']+'|://|(?:用|通过)\s*浏览器|\b(?:or|if|either|unless|how (?:to|can|do|would|should)|example|quote|translate|(?:use|in|via|using|through) (?:\w+ )?browser)\b""",RegexOption.IGNORE_CASE)
  // "上网搜和用 X 搜" coordinates two predicates. The words between
  // the sources must themselves be part of those predicates. A bare
  // product followed by "和 X 型号" is not a second source.
  private val together=Regex("""^\s*(?:上|里|内)?\s*(?:(?:查|搜|看|找|核实|检索|搜索|查询)(?:一?(?:下|查|搜|看|找))?\s*)?(?:和|与|及|以及|还有|、|[+&]|and\b)\s*(?:在|用|使用|通过|去|到|(?:on|in|use|check|search|via)\s+)?\s*$""",RegexOption.IGNORE_CASE)
  private val another=Regex("""还有|还要|同时|以及|并且|再|也|另外|然后|\b(?:and|also|then)\b""",RegexOption.IGNORE_CASE)
  // An additive marker can belong to the second clause, after its source.
  // Require a lookup predicate there, not a mere mention of a second site.
  private val additionalRead=Regex("""^\s*(?:上|里|内)?\s*(?:也|再|还要|同时|另外|一并)\s*(?:帮我|去|给我|再|顺便|请|要|得|都|一起|分别|麻烦你|麻烦)?\s*(?:查|搜|看|找|核实|检索)""")
  private val separateRead=Regex("""^\s*(?:上|里|内)?\s*(?:查|搜|看|找|核实|检索)""")
  private val boundary=Regex("""[，,。；;！!？?\n]""")
  // A language on the *answer* is not an exclusive source and must not
  // become a product name. Never remove a source name or a search veto.
  private const val answerVerb="""(?:回复|回覆|回答|作答|答复|輸出|输出|总结)"""
  private const val language="""([\u3400-\u9fff]{1,5}[文语語]|[a-z]{2,24})"""
  private val answerLanguage=Regex(
    """(?:[只仅僅]\s*)?(?:使用|用|以)\s*$language\s*(?:来)?$answerVerb|""" +
    """$answerVerb\s*(?:[只仅僅]\s*)?(?:使用|用|以)\s*$language|""" +
    """\b(?:only\s+)?(?:answer|reply|respond|write)(?:\s+only)?\s+in\s+$language\b(?:\s+only(?=[.,!?\s]*$|[.,!?]))?""",RegexOption.IGNORE_CASE)
  private val shortLanguage=Regex("""(?:[只仅僅]?(?:使用|用|以)|in\s+)?\s*$language(?:\s+only)?""",RegexOption.IGNORE_CASE)
  private val languageNames by lazy {
    buildSet {
      addAll(listOf("简体中文","繁体中文","簡體中文","繁體中文"))
      for(code in Locale.getISOLanguages()){
        val locale=Locale.forLanguageTag(code)
        add(locale.getDisplayLanguage(Locale.ENGLISH).lowercase())
        for(zh in listOf(Locale.SIMPLIFIED_CHINESE,Locale.TRADITIONAL_CHINESE)){
          val name=locale.getDisplayLanguage(zh)
          add(name)
          add(name.replace('语','文').replace('語','文'))
        }
      }
    }
  }
  private fun languageOnly(match:MatchResult)=match.groupValues.drop(1).any{it.isNotBlank() && it.lowercase() in languageNames}
  fun sourceScope(text:String)=answerLanguage.replace(text){if(languageOnly(it))" " else it.value}
  // Normalization is only for recognizing grammar. Keep the original
  // objective and literal app name when dispatching or checking a term.
  private fun constraints(text:String)=sourceScope(text).replace("分别"," ").replace("分別"," ")
    .replace('網','网').replace('絡','络').replace('頁','页').replace('檢','检').replace('詢','询')
    .replace('與','与').replace('別','别').replace('僅','仅').replace('裡','里')

  // A standalone ban on interacting with content limits what can be done
  // after reading it. Never discard a mixed clause or a ban on the lookup.
  private val noInteraction=Regex(
    """(?:^|(?<=[.!?。！？；;，,\n]))\s*(?:(?:do not|don['’]t|never)\s+(?:interact|engage)\s+with\s+(?:(?:any|the|these|those)\s+)?(?:posts?|tweets?|content)|""" +
    """(?:不要|禁止|不准|不得|不许)(?:(?:与|和|跟|对)(?:任何|这些|该)?(?:帖子|帖文|推文|内容))?(?:进行)?互动)(?=\s*(?:[.!?。！？；;，,\n]|$))""",
    RegexOption.IGNORE_CASE)
  fun lookupScope(goal:String)=goal.replace(noInteraction," ")

  // A model can propose an alternative public reader only within the
  // user's original scope. A restriction cannot grant an extra channel.
  fun permitsAppReview(prompt:String):Boolean{
    val scope=constraints(lookupScope(prompt))
    return !restricted.containsMatchIn(scope) && !rejected.containsMatchIn(scope) &&
      !declined.containsMatchIn(scope) && !alternatives.containsMatchIn(scope) && !PublicWeb.privateScope(prompt)
  }

  // A publisher attribution may contain the word "account". For this
  // same-turn decision only, check the rest of the original text (including
  // the entire publisher name). Never rewrite a query, goal or history.
  private val publisher=Regex(
    """(\b(?:from|by)\s+(?:the\s+)?official(?:\s+[\p{L}\p{M}-]+){0,6}\s+)account\b(?=\s*(?:about\b|on\b|regarding\b|[,.!?;]|$))|""" +
    """(官方)(?:账号|帐号|账户)(?=\s*(?:(?:的|所|最新|最近|公开|发布|发表|发的)\s*){0,5}(?:发言|帖子|帖文|推文|原帖|公告|声明|动态|更新日志))""",
    RegexOption.IGNORE_CASE)
  private fun readerQuestion(prompt:String):Boolean{
    if(RecentDialogue.safeQuestion(prompt)!=null)return true
    val check=publisher.replaceFirst(prompt,"$1$2")
    return check!=prompt && !appOnlyOrPrivate.containsMatchIn(lookupScope(check)) &&
      RecentDialogue.safeQuestion(check)!=null
  }

  // Never retry a blocked query with a weaker filter. Only the original
  // planner may reconsider an explicitly requested, matching app.
  fun namedReader(prompt:String,host:String):String?{
    val scope=constraints(lookupScope(prompt))
    if(host.isBlank() || !permitsAppReview(prompt) || !checking.containsMatchIn(scope) ||
       siteOrUrl.containsMatchIn(prompt) || privateTask.containsMatchIn(scope) ||
       exclusion.containsMatchIn(scope) || !readerQuestion(prompt))return null
    val platform=platforms.singleOrNull{it.named(scope)!=null}?:return null
    if(platform.domains.none{it==host || host.endsWith(".$it")})return null
    return platform.requested(scope)?.takeIf{AgentContext.namedApp(prompt,it)}
  }
  private val retryOnly=Regex("""(?:请|请你|麻烦你)?(?:继续(?:查找?|搜索?|试试)?|(?:重新|再)(?:查找?|搜索?|试)(?:一次|一下|试|查|搜)?)|(?:please\s+)?(?:retry|try again|search again|keep looking|continue(?: searching)?)""",RegexOption.IGNORE_CASE)
  private val privateTask=Regex("""转告|发给|发送|私聊|对话|地址|朋友|好友|我的|验证码|口令|代号|备注|\b(?:send|tell my|chat|messages?|friends?|credentials?|code|address)\b""",RegexOption.IGNORE_CASE)
  private val version=Regex("""(?<!\d)\d+(?:\.\d+)+(?!\d)""")
  private val generic=setOf("版本","最新","更新","浏览器","version","latest","update","browser")
  // A public website cannot satisfy an app-only request or obtain anything
  // tied to an account. Only a separately authorized, public update lookup
  // may be supplemented. Never use observed UI text as an outbound term.
  private val appOrPrivate=Regex("""应用内|应用里|客户端|仅限|只在|必须|私信|登录|登入|权限|授权|关注列表|账号|账户|密码|验证码|密钥|联系人|聊天记录|通讯录|隐私|手机号|身份证|个人资料|收藏夹|我的|[@＠]|[0-9]{7}|\b(?:app[- ]only|in[- ]app|native app|must|private|my|login|sign in|log in|account|contacts?|inbox|dm|direct messages?|password|passcode|token|secret|authorization|otp|cookie|credentials?)\b|(?:推特|\b(?:x|twitter)\b)\s*(?:应用|软件|app\b)""",RegexOption.IGNORE_CASE)
  private val prohibition=Regex("""不要|不得|不准|别在|不许""")
  private val appOnlyOrPrivate=Regex(appOrPrivate.pattern+"|"+prohibition.pattern,RegexOption.IGNORE_CASE)
  private val publicTerm=Regex("""[\p{L}\p{M}\p{N}_+ -]{2,72}""")
  private val updateTerms=Regex("""(?:latest|newest|current|recent|official|stable|version|update|release|change|note|browser|changelog)s?""",RegexOption.IGNORE_CASE)
  // Match complete descriptors only. Leave every other character for
  // product validation, including unknown suffixes after a release term.
  private val releaseSuffix=Regex("""(?:版本(?:号|信息)?|最新(?:的)?|更新(?:日志|内容|记录|公告|信息|说明)?|浏览器|发布(?:记录|日志|公告|信息|说明)?|发行说明|正式版|官网|官方)+$""")
  private val splitDescriptor=Regex("""(更新|发布|版本) +(?=日志|记录|公告|内容|信息|号)""")
  private val officialSource=Regex("""优先(?:查找|查看|核实|核对|查|看|从)?\s*官方(?:账号|账户)(?=[，。；,\s]|$|的?(?:发布|帖子|更新))|\b(?:prioritize|prefer)\s+(?:the\s+)?official accounts?\b""",RegexOption.IGNORE_CASE)
  private val nativeOnly=Regex("""(?:只|仅)\s*(?:能|允许)?\s*(?:在|用|通过)?\s*(?:X\s*)?(?:应用|软件|app)|app\s*[内里]""",RegexOption.IGNORE_CASE)
  // An independent public release question can be followed by permission
  // to consult an extra source. A platform mention alone is insufficient.
  private val extraBefore=Regex("""(?:也|还|同时|另外|顺便)\s*(?:可以|可|能)\s*(?:一起|顺便|再|帮我)?\s*(?:去|到|用|使用|通过|在|从|上)?\s*$""")
  private val extraAfter=Regex("""^\s*(?:上|里|内)?\s*(?:也|还)\s*(?:可以|可|能)\s*""")
  private val extraRead=Regex("""^\s*(?:上|里|内)?\s*(?:一起|一并|顺便|再|交叉|帮我|去)?\s*(?:查|搜|看|找|核实|检索|核对|确认|搜索|查找|查看|参考)(?:一?(?:下|查|搜|看|找))?\s*(?:吧|哦|呀|啊)?[\s。.!！?？]*$""")
  private val extraEnglish=Regex("""\b(?:(?:you\s+)?(?:can|could|may)\s+also|also\s+(?:feel free to|you can))\s+(?:check|search|use|look|verify|consult)\s+(?:(?:on|in|at|via)\s+)?$""",RegexOption.IGNORE_CASE)
  private fun optionalRelease(prompt:String,app:MatchResult):Boolean{
    if(appOnlyOrPrivate.containsMatchIn(prompt) || nativeOnly.containsMatchIn(prompt) ||
        PublicWeb.privateScope(prompt) || siteOrUrl.containsMatchIn(prompt))return false
    val before=prompt.take(app.range.first)
    val after=prompt.drop(app.range.last+1)
    if(!PublicWeb.publicUpdate(before) || !PublicWeb.requiresCurrent(before))return false
    if(extraEnglish.containsMatchIn(before))return after.trim(' ','.',',','!','?').isEmpty()
    val head=extraAfter.find(after)
    if(head!=null)return extraRead.matches(after.drop(head.value.length))
    return extraBefore.containsMatchIn(before) && (after.isBlank() || extraRead.matches(after))
  }
  fun parallel(prompt:String):Sources?{
    if(prompt.length !in 1..320)return null
    // 分别查 / 分别找 describe separate reads. Their final two characters
    // must not be interpreted as a prohibition on either source.
    val scope=constraints(prompt)
    if(!checking.containsMatchIn(scope) || exclusion.containsMatchIn(scope) || rejected.containsMatchIn(scope) ||
      declined.containsMatchIn(scope) || alternatives.containsMatchIn(scope))return null
    val platform=platforms.singleOrNull{it.named(scope)!=null}?:return null
    val app=platform.named(scope)?:return null
    val networks=web.findAll(scope).toList()
    if(networks.size<=1 && platform===platforms.first() && optionalRelease(scope,app))
      return Sources(prompt,app.value,optional=true)
    val network=networks.singleOrNull()?:return null
    val (first,last)=listOf(network.range,app.range).sortedBy{it.first}
    val gap=scope.substring(first.last+1,last.first)
    val after=scope.substring(last.last+1)
    if(network.value in setOf("网络","联网") && platform.requested(scope)==null &&
        !separateRead.containsMatchIn(after) && !additionalRead.containsMatchIn(after))return null
    val second=additionalRead.containsMatchIn(after) || separateRead.containsMatchIn(after) &&
      boundary.containsMatchIn(gap) && checking.containsMatchIn(scope.take(last.first))
    if(!together.matches(gap) && (gap.length>60 || !(another.containsMatchIn(gap) || second) ||
        platform.requested(scope)==null || network.value=="网页" &&
        !scope.drop(network.range.last+1).trimStart().startsWith("上")))return null
    return Sources(prompt,app.value)
  }

  // Only a clarification about presentation or a retry of the same
  // public read can keep both sources. A new subject, a withdrawal, a
  // changed source or private details are left to the user's new words.
  fun clarified(original:String,replies:List<String>):Sources?{
    val pair=parallel(original)?:return null
    if(pair.optional || replies.isEmpty() || appOnlyOrPrivate.containsMatchIn(original) ||
        privateTask.containsMatchIn(original) || PublicWeb.privateScope(original) ||
        siteOrUrl.containsMatchIn(original) ||
        ResearchReview.publicExtract(original,320)!=PublicWeb.compact(original,320))return null
    var prompt=original
    for(reply in replies){
      if(reply.length !in 1..80)return null
      val text=reply.trim().trimEnd('。','!','！','.').trim()
      if(retryOnly.matches(text))continue
      val preference=text.removePrefix("请").trim().replaceFirst(Regex("(?i)^please +"),"")
      if(shortLanguage.matchEntire(preference)?.let(::languageOnly)==true){
        prompt=original
        continue
      }
      if(answerLanguage.matchEntire(preference)?.let(::languageOnly)!=true)return null
      // Keep the latest answer preference outside the query vocabulary.
      // Do not introduce a control character into the app's public goal.
      prompt=original+" "+text
    }
    if(prompt.length>320)return null
    return Sources(prompt,pair.literal,continuing=true)
  }

  /** A repair may keep independent read-only steps proposed by the model.
   * Never manufacture an outbound query from the prompt or an app label. */
  class Sources(private val prompt:String,val literal:String,val optional:Boolean=false,
                private val continuing:Boolean=false){
    private val platform=platforms.single{it.matches(literal)}
    private val subject=sourceScope(prompt)
    private val release=ReleaseEvidence.needsVersion(prompt) && PublicWeb.requiresCurrent(prompt)
    private fun namedApp(step:GoalStep)=step.tool in setOf("phone","open") &&
      (platform.matches(step.target) || step.target=="social")
    private fun inspect(step:GoalStep)=namedApp(step) && step.tool=="phone" && step.value=="inspect" &&
      step.lookup==null && step.objective.isNotBlank()
    private fun network(step:GoalStep)=step.tool=="search" && (step.target=="网页" ||
      release && step.target in setOf("GitHub","GitHub 仓库","GitHub Release"))
    private fun eligible(plan:GoalPlan)=plan.tail==null && plan.steps.all{network(it) || inspect(it)}
    fun continuedPrompt(plan:GoalPlan)=prompt.takeIf{continuing && plan.continues && eligible(plan)}
    // Only repair a proposal for the requested reads. Do not silently
    // remove a separate task, a hand-off, a contact lookup or an ask.
    private fun readProposal(plan:GoalPlan):Boolean{
      if(plan.tail!=null)return false
      if(plan.steps.singleOrNull()?.tool=="chat")return true
      if(plan.steps.any(::inspect) && plan.steps.any{it.tool=="open"})return false
      return plan.steps.all{network(it) || namedApp(it) &&
        (it.tool=="open" || it.tool=="phone" && it.value=="inspect" &&
          (it.lookup==null || it.lookup.kind=="item" && !it.lookup.locate))}
    }
    private fun grounded(step:GoalStep):Boolean{
      val query=step.value
      if(platform.identified(query) || site.containsMatchIn(query) || PublicWeb.isPostQuery(query) ||
          version.findAll(query).any{it.value !in prompt})return false
      if(step.target=="GitHub Release" || step.target=="GitHub 仓库")
        return PublicLookup.valid(step.target,query) && PublicWeb.Topic(prompt).namesProduct(query.substringAfter('/'))
      val topic=PublicWeb.Topic(query)
      return if(topic.hasTerms)topic.groundedIn(subject)
        else query.split(' ').any{it.length>=2 && it.lowercase() !in generic && it.any(Char::isLetter) && subject.contains(it,true)}
    }
    /** An immutable, narrowly scoped fallback for the original pair of
     * requests. Never widen the separate web branch's DENIED scope. */
    fun postFallback(plan:GoalPlan):PublicLookup.Query?{
      if(platform!==platforms.first() || !eligible(plan) || !PublicWeb.publicUpdate(prompt) ||
        appOnlyOrPrivate.containsMatchIn(prompt) || nativeOnly.containsMatchIn(prompt))return null
      val phone=plan.steps.singleOrNull(::inspect)?:return null
      // A source preference in the model objective is never an outbound
      // term. Keep the full privacy filter on the original request and query.
      if(phone.objective.isBlank() || nativeOnly.containsMatchIn(phone.objective) ||
        appOnlyOrPrivate.containsMatchIn(phone.objective.replace(officialSource," ")))return null
      val webSteps=plan.steps.filter(::network)
      if(webSteps.isEmpty() || webSteps.any{!grounded(it) || !PublicLookup.valid(it.target,it.value)})return null
      val terms=webSteps.map{step->
        // A GitHub owner is not necessarily the publisher's X handle.
        val term=if(step.target=="GitHub Release" || step.target=="GitHub 仓库")step.value.substringAfter('/') else step.value
        if(!publicTerm.matches(term) || appOnlyOrPrivate.containsMatchIn(term))return null
        val names=term.replace(splitDescriptor,"$1").split(' ').map{it.replace(releaseSuffix,"")}
          .filterNot{it.isBlank() || updateTerms.matches(it)}
        if(names.isEmpty() || names.any{it.length<2 || it.none(Char::isLetter) || !prompt.contains(it,true)})return null
        val topic=PublicWeb.Topic(term)
        if(topic.hasTerms && !topic.groundedIn(prompt))return null
        if(names.any{!phone.objective.contains(it,true)})return null
        names.joinToString(" ") to term
      }
      if(terms.map{it.first.lowercase()}.distinct().size!=1)return null
      // Keep the planner's authorized public wording, including the
      // language. A bare repo identifier only gives us a product name.
      val term=terms.firstOrNull{PublicWeb.publicUpdate(it.second)}?.second?:
        (terms.first().first+" release")
      if(PublicWeb.isPostQuery(term))return null
      if(!PublicLookup.valid("网页","site:x.com $term inurl:status"))return null
      return PublicLookup.Query("网页",term,PublicWeb.requiresCurrent(prompt),PublicLookup.PostAccess.REQUIRED_X)
    }
    fun review(plan:GoalPlan,previous:GoalPlan?):GoalPlan?{
      if(plan.steps.singleOrNull()?.tool=="ask")return null
      if(continuing && (!plan.continues || plan.steps.singleOrNull()?.tool=="chat"))return previous
      if(!readProposal(plan))return previous
      val webSteps=plan.steps.filter{network(it) && grounded(it)}
        .ifEmpty{previous?.steps?.filter(::network).orEmpty()}
      val phoneSteps=plan.steps.filter(::inspect).ifEmpty{previous?.steps?.filter(::inspect).orEmpty()}
        .map{it.copy(target=literal)}.distinct()
      PlanRepair.SOURCES.ensure(webSteps.isNotEmpty() || phoneSteps.isNotEmpty())
      PlanRepair.SEQUENCE.ensure(webSteps.size+phoneSteps.size<=32)
      return plan.copy(steps=webSteps+phoneSteps)
    }
    fun missing(plan:GoalPlan,english:Boolean):String?=when{
      !readProposal(plan) && plan.steps.none{network(it) || namedApp(it)}->null
      plan.steps.none{network(it) && grounded(it)}->if(english)"Web search is still pending." else "网页检索尚未完成。"
      !optional && plan.steps.none(::inspect)->if(english)"I haven't verified the result on $literal." else "尚未从 $literal 核实结果。"
      else->null
    }
  }
  fun missing(plan:GoalPlan,prompt:String,english:Boolean)=parallel(prompt)?.missing(plan,english)

  /** Only the model-selected public terms are transmitted. The original
   * request stays local, including any exclusion or freshness constraint. */
  private val siteOrUrl=Regex("""(?:https?://|www\.|site:|(?:[\w-]+\.)+[a-z]{2,}\b)""",RegexOption.IGNORE_CASE)
  // Topic is intentionally permissive for ranking web pages. Sharing a
  // second query needs a check on *every* part, including Han text adjacent
  // to a Latin product name, digits, and words beyond the ranking limit.
  private val pieces=Regex("""[\u3400-\u9fff]+|[^ \u3400-\u9fff]+""")
  fun backupGrounded(scope:String,term:String):Boolean{
    if(!PublicWeb.backupTerm(term))return false
    var anchored=false
    for(match in pieces.findAll(PublicWeb.topicWords(term))){
      val word=match.value
      if(word.first() in '\u3400'..'\u9fff'){
        val name=word.replace(releaseSuffix,"")
        if(name.isEmpty())continue
        if(name !in scope)return false
        if(name.length>=2)anchored=true
      }else{
        if(PublicWeb.genericWord(word) || updateTerms.matches(word))continue
        val literal=Regex("(?<![a-z0-9_+-])"+Regex.escape(word)+"(?![a-z0-9_+-])",RegexOption.IGNORE_CASE)
        if(!literal.containsMatchIn(scope))return false
        if(word.length>=2 && word.any(Char::isLetter))anchored=true
      }
    }
    return anchored
  }
  // A second free index can receive the same checked public keywords.
  // Optional services have a separate, stricter opt-in below.
  private fun independentWeb(prompt:String,term:String,access:PublicLookup.PostAccess,sources:Sources?):Boolean{
    if(prompt.length !in 1..320 || access==PublicLookup.PostAccess.REQUIRED_X)return false
    val scope=constraints(prompt)
    if(siteOrUrl.containsMatchIn(prompt) || declined.containsMatchIn(scope) ||
       exclusion.containsMatchIn(scope) || rejected.containsMatchIn(scope) ||
       appOnlyOrPrivate.containsMatchIn(prompt) || privateTask.containsMatchIn(prompt) ||
       PublicWeb.privateScope(prompt) || ResearchReview.publicExtract(prompt,320)!=PublicWeb.compact(prompt,320) ||
       platforms.any{it.named(prompt)!=null} && sources==null ||
       namedEngine.containsMatchIn(scope))return false
    return PublicWeb.backupTerm(term)
  }
  // A word shared by a service and the title of a source is not by
  // itself a request to use that service. Keep isolated provider names,
  // quoted commands and explicit search instructions conservative.
  private val namePart=Regex("""^\s+\p{Lu}[\p{L}\p{N}_-]{1,38}(?![\p{L}\p{N}_-])""")
  internal fun engineConstraint(text:String)=namedEngine.findAll(text).any{match->
    val tail=text.substring(match.range.last+1)
    val part=namePart.find(tail)?.value?.trim()
    part==null || part.equals("Search",true) || !match.value.first().isUpperCase()
  }
  private val namedEngine=Regex("""(?i)必应|必應|百度|谷歌|(?<![a-z0-9])(?:bing|duckduckgo|ddg|google|baidu|exa)(?![a-z0-9])""")

  fun query(step:GoalStep,prompt:String,single:Boolean=true):PublicLookup.Query {
    if(step.target=="GitHub 仓库" || step.target=="GitHub"){
      val version=!single && ReleaseEvidence.needsVersion(prompt) && PublicWeb.requiresCurrent(prompt)
      return PublicLookup.Query(step.target,step.value,version)
    }
    if(step.target!="网页")return PublicLookup.Query(step.target,step.value)
    val x=platforms.first()
    val sources=parallel(prompt)
    val scope=constraints(prompt)
    val access=when{
      sources!=null || exclusion.containsMatchIn(scope) || rejected.containsMatchIn(scope) ||
        platforms.drop(1).any{it.named(prompt)!=null || it.domainIn(prompt)} ||
        site.findAll(step.value+" "+prompt).any{it.groupValues[1].lowercase().removePrefix("www.") !in x.domains}->
          PublicLookup.PostAccess.DENIED
      single && !web.containsMatchIn(scope) && !broad.containsMatchIn(prompt) && x.requested(prompt)!=null->PublicLookup.PostAccess.REQUIRED_X
      x.requested(prompt)!=null || x.domainIn(prompt) || broad.containsMatchIn(prompt)->PublicLookup.PostAccess.EMBEDDED
      else->PublicLookup.PostAccess.EXPLICIT
    }
    val current=PublicWeb.requiresCurrent(prompt)
    val catalog=when{
      !current || !ReleaseEvidence.needsVersion(prompt) || ReleaseEvidence.wantsChanges(prompt) ||
        !PublicWeb.catalogAllowed(prompt) || siteOrUrl.containsMatchIn(prompt) ||
        appOnlyOrPrivate.containsMatchIn(prompt) || PublicWeb.privateScope(prompt) ||
        !backupGrounded(sourceScope(prompt),step.value)->PublicLookup.Catalog.EXCLUDED
      PublicWeb.official(prompt)->PublicLookup.Catalog.OFFICIAL
      else->PublicLookup.Catalog.VERSION
    }
    val independent=independentWeb(prompt,step.value,access,sources)
    val anchored=independent && backupGrounded(sourceScope(prompt),step.value)
    val fallback=independent
    val extra=anchored && (web.containsMatchIn(scope) || broad.containsMatchIn(prompt) || sources?.optional==true) &&
      !prompt.filterNot{it.isWhitespace()}.equals(step.value.filterNot{it.isWhitespace()},true)
    return PublicLookup.Query(step.target,step.value,current,access,
      step.value.takeIf{extra},catalog,step.value.takeIf{fallback})
  }
  private fun source(plan:GoalPlan,prompt:String):Pair<Platform,String>? {
    if(plan.tail!=null || plan.steps.size!=1 || prompt.length !in 1..320)return null
    val scope=constraints(prompt)
    if(restricted.containsMatchIn(scope) || rejected.containsMatchIn(scope) || web.containsMatchIn(scope) ||
      alternatives.containsMatchIn(scope) ||
      parallel(prompt)!=null)return null
    val step=plan.steps.single()
    val platform=platforms.singleOrNull{it.named(prompt)!=null}?:return null
    val name=platform.requested(prompt)?:return null
    when(step.tool){
      "search"->{
        if(step.target!="网页")return null
        // A provider may omit the app from otherwise faithful search terms.
        // In that case both the requested platform and the topic must be
        // grounded locally. A competing site or an invented name vetoes it.
        if(!platform.identified(step.value) && (site.containsMatchIn(step.value) ||
            platforms.any{it.named(step.value)!=null || it.domainIn(step.value)} ||
            broad.containsMatchIn(prompt) || !PublicWeb.Topic(step.value).groundedIn(sourceScope(prompt))))return null
      }
      "phone"->if(step.value!="inspect" || step.lookup!=null || step.target.equals(name,true) ||
        !(platform.matches(step.target) || step.target=="social"))return null
      else->return null
    }
    return platform to name
  }

  fun candidates(plan:GoalPlan,prompt:String):List<String> =
    listOfNotNull(source(plan,prompt)?.second)

  fun route(plan:GoalPlan,prompt:String,apps:List<String>):GoalPlan {
    val (platform,literal)=source(plan,prompt)?:return plan
    val step=plan.steps.single()
    // Bind the literal even when it is missing locally. The normal
    // unresolved-app flow must not open a different social network.
    if(step.tool=="phone")return plan.copy(steps=listOf(step.copy(target=literal)))
    if(apps.size!=1 || !platform.matches(apps.single()))return plan
    // Preserve only the user's objective. A provider's search terms are
    // not text the app is allowed to enter. Rebind before any launch.
    return plan.copy(steps=listOf(GoalStep("phone",literal,"inspect",prompt)))
  }
}
