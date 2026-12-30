package app.kivio.agent

import java.net.InetAddress
import java.net.UnknownHostException
import java.time.Instant
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import org.jsoup.Jsoup

/** A result may identify a public document and a publisher's own release
 * index, never another search, an authenticated endpoint or a different redirect target.
 * As in ETA's AgentWebTools, snippets and downloaded text stay separate. */
internal object PublicDocument {
  private val hostPattern=Regex("""(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}""")
  private val reserved=setOf("localhost","local","localdomain","internal","home","lan","invalid","test",
    "example","onion","arpa","duckduckgo.com",
    "twitter.com","x.com","t.co","twimg.com","api.github.com","githubusercontent.com")
  private val placeholders=setOf("example.com","example.net","example.org")
  private val privatePath=Regex("""(?:^|/)(?:login|log-in|logout|sign[-_]?in|sign[-_]?out|session|auth|oauth2?|profile|accounts?|admin|settings|api|callback|verify|reset|invites?|payment|checkout|subscribe|unsubscribe|redirect|token|password|secret|api[-_]?key|access[-_]?token)(?:[/.;_-]|$)|[\\@\p{Cc}]|(?:^|/)[a-z0-9_]{40,}(?:/|$)""",RegexOption.IGNORE_CASE)
  private val binaries=Regex("""\.(?:apk|zip|exe|dmg|tar|gz|bin|deb|rpm|iso|jpg|png|gif|mp4|pdf|css|js)/?$""",RegexOption.IGNORE_CASE)
  // Public catalogue keys are not arbitrary query data. Preserve the exact
  // object (and locale) in discovery, the GET and the citation alike.
  private val catalogueId=Regex("""[a-zA-Z][a-zA-Z0-9_]{0,30}(?:\.[a-zA-Z][a-zA-Z0-9_]{0,30}){1,7}""")
  private val locale=Regex("""[a-z]{2,3}(?:[-_][A-Za-z]{2,4}){0,2}""")
  private val tracking=Regex("""utm_[a-z_]+|gclid|fbclid""",RegexOption.IGNORE_CASE)
  private val release=Regex("""^/([^/]+)/([^/]+)/releases(?:/latest|/tag/[a-z0-9._+-]{1,100})?/?$""",RegexOption.IGNORE_CASE)
  private val releasePath=Regex("""(?:^|/)(?:changelog|change-log|releases?|release[-_]?notes|updates?|versions?|whats-new)(?:[./_-]|$)""",RegexOption.IGNORE_CASE)
  // Component and extension streams can publish their own version numbers
  // on the very same domain. Keep them out of a product-level release read.
  private val component=Regex("""(?i)(?<![a-z0-9])(?:components?|extensions?|plugins?|add[-_]?ons?|dependencies|sdk|libraries)(?![a-z0-9])|组件|扩展程序|插件|依赖库""")
  private fun otherStream(path:String,query:String)=component.containsMatchIn(path) && !component.containsMatchIn(query)
  private val site=Regex("""(?:^|\s)site:([^\s]+)""",RegexOption.IGNORE_CASE)
  private val blocker=Regex("""\b(?:captcha|just a moment|checking your browser|unusual traffic|attention required|human verification|are you a robot|robot check|page not found|javascript is required|enable cookies|security check|access forbidden|request blocked|not authorized)\b|人机验证|访问验证|安全验证|验证您是人类|页面不存在|请先登录""",RegexOption.IGNORE_CASE)
  private val current=Regex("""(?:\b(?:latest|current|most recent)\b\s*(?:stable\s*)?(?:release|version|build)?|(?:最新|当前|现行|目前|當前)(?:正式|稳定|穩定)?(?:版(?:本[号號]?)?|发布|發佈)?)\s*(?:is|是|为|為)?\s*[:：·-]?\s*(?=v?\d)""",RegexOption.IGNORE_CASE)
  private val newestFirst=Regex("""\b(?:newest|latest|most recent) first\b|倒序|从新到旧""",RegexOption.IGNORE_CASE)
  private val unstable=Regex("""(?<![a-z])(?:nightl(?:y|ies)|canary|preview|alpha|beta|rc|dev)(?![a-z])|预览版|测试版|開發版|开发版""",RegexOption.IGNORE_CASE)
  private val archived=Regex("""\b(?:archived?|previous|older|obsolete|withdrawn|deprecated|superseded)\b|旧版|已撤回|已弃用|历史版本""",RegexOption.IGNORE_CASE)
  private val productRelease=Regex("""^(?:(?:release|version|build|正式版|版本)\s*[:：]?\s*)?v?\d""",RegexOption.IGNORE_CASE)
  private val headingNumber=Regex("""\d{1,8}\.\d{1,8}""")

  private fun reservedHost(host:String)=reserved.any{host==it || host.endsWith("."+it)}
  private fun placeholder(host:String)=placeholders.any{host==it || host.endsWith("."+it)}
  fun reservedName(host:String)=reservedHost(host) || placeholder(host)
  private fun namedHost(host:String)=host.length<=253 && hostPattern.matches(host) && !reservedHost(host)
  fun publicHost(host:String)=namedHost(host) && !placeholder(host)
  // Enforce the address policy in the resolver used by the actual socket.
  // Checking DNS separately and then resolving again would race a DNS change.
  fun publicAddress(address:InetAddress):Boolean{
    if(address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress ||
        address.isSiteLocalAddress || address.isMulticastAddress)return false
    val b=address.address.map{it.toInt() and 255}
    if(b.size==4){
      val (x,y,z)=b
      return x in 1..223 && x!=127 && x!=10 &&
        !(x==100 && y in 64..127 || x==169 && y==254 || x==172 && y in 16..31 ||
          x==192 && (y==168 || y==0 && z in setOf(0,2) || y==88 && z==99) ||
          x==198 && (y in 18..19 || y==51 && z==100) || x==203 && y==0 && z==113)
    }
    // Public IPv6 unicast only, excluding special-purpose, transition
    // and documentation ranges. This also excludes IPv4-compatible data.
    return b.size==16 && b[0] in 0x20..0x3f &&
      !(b[0]==0x20 && (b[1]==2 || b[1]==1 && (b[2]<2 || b[2]==13 && b[3]==184)) ||
        b[0]==0x3f && b[1]==255 && b[2]<16)
  }
  class NonPublicAddress:UnknownHostException()
  fun guardedDns(delegate:Dns)=object:Dns{
    override fun lookup(hostname:String):List<InetAddress>{
      if(!publicHost(hostname))throw NonPublicAddress()
      val addresses=delegate.lookup(hostname)
      if(addresses.isEmpty())throw UnknownHostException()
      if(!addresses.all(::publicAddress))throw NonPublicAddress()
      return addresses
    }
  }

  /** Only stable public paths. Discard analytics before a request or citation.
   * Other query strings can contain signed links, user data or instructions. */
  fun url(raw:String):HttpUrl?=preview(raw)?.takeIf{publicHost(it.host)}
  // Build the only permitted destination locally. Compare the literal
  // Location before any URL resolution could hide credentials, dot
  // segments, a fragment, or a query normally stripped from citations.
  fun directoryUrl(source:HttpUrl,location:String?):HttpUrl?{
    val path=source.encodedPath
    if(location==null || source.query!=null || source.fragment!=null || path.endsWith('/') ||
        "//" in path || '%' in path || url(source.toString())!=source)return null
    val destination="$source/"
    if(location!=destination && location!="$path/")return null
    return url(destination)?.takeIf{it.toString()==destination}
  }
  fun preview(raw:String):HttpUrl?{
    if(raw.length !in 10..400 || raw.any{it.isISOControl() || it=='\\'})return null
    val u=raw.toHttpUrlOrNull()?:return null
    if(!u.isHttps || u.port!=443 || u.username.isNotEmpty() || u.password.isNotEmpty() ||
        !namedHost(u.host) || u.encodedPath.startsWith("//") || '%' in u.pathSegments.joinToString("/") ||
        u.pathSegments.any{it.any{c->c=='/' || c=='?' || c=='#' || c==';' || c=='='}})return null
    val path=u.pathSegments.joinToString("/")
    if(privatePath.containsMatchIn(path) || binaries.containsMatchIn(path))return null
    val clean=u.newBuilder().fragment(null).query(null)
    val keys=u.queryParameterNames.filterNot(tracking::matches)
    if("id" in keys){
      if(path.isBlank() || keys.any{it !in setOf("id","lang","hl","gl")})return null
      for(key in keys){
        val value=u.queryParameterValues(key).singleOrNull()?:return null
        if(when(key){
          "id" -> value.length>120 || !catalogueId.matches(value)
          "gl" -> value.length!=2 || value.any{it !in 'A'..'Z' && it !in 'a'..'z'}
          else -> !locale.matches(value)
        })return null
        clean.addQueryParameter(key,value)
      }
      return clean.build()
    }
    if(keys.any{it!="page"})return null
    if("page" in u.queryParameterNames){
      val page=u.queryParameterValues("page").singleOrNull()?:return null
      if(page.length !in 1..4 || page.any{it !in '0'..'9'})return null
      clean.addQueryParameter("page",page)
    }
    return clean.build()
  }

  data class Target(val hit:PublicHit,val repository:String?,val branded:Boolean,val notes:Boolean)
  data class Read(val hit:PublicHit,val version:String?=null,val current:Boolean=false,
                  val firstListed:Boolean=false,val documentTitle:String="")
  // GitHub tags prove a release of owner/project, not the identity of an
  // unrelated product with the same name. Do not promote a discovered
  // repository from its title, snippet or position in the search results.
  private val publisherSuffix=setOf("browser","app","project","team","org","labs","hq","dev","foundation")
  private fun matchingRepository(query:String,topic:PublicWeb.Topic,name:String):Boolean{
    if(!PublicLookup.valid("GitHub Release",name))return false
    val owner=name.substringBefore('/').lowercase()
    val project=name.substringAfter('/').lowercase()
    if(!topic.namesProduct(project))return false
    if(owner==project || owner.startsWith("$project-") && owner.drop(project.length+1) in publisherSuffix)return true
    // A fully specified public path can identify a differently named owner.
    // A site filter by itself cannot. Never extract this path from a hit.
    return Regex("(?<![a-z0-9_./-])"+Regex.escape(name)+"(?![a-z0-9_./-])",RegexOption.IGNORE_CASE)
      .containsMatchIn(query)
  }
  @JvmOverloads
  fun targets(query:String,hits:List<PublicHit>,current:Boolean=PublicWeb.requiresCurrent(query)):List<Target> =
    targets(query,hits,current,null)

  // Discovery needs independent publisher evidence. An already validated
  // release record may re-open its own repository, still subject to the
  // original topic, site and exact path. Never infer this name from a snippet.
  fun sameRepository(query:String,hit:PublicHit,name:String)=
    targets(query,listOf(hit),true,name).singleOrNull()?.repository?.equals(name,true)==true

  private fun targets(query:String,hits:List<PublicHit>,current:Boolean,verified:String?):List<Target>{
    if(PublicWeb.isPostQuery(query))return emptyList()
    val topic=PublicWeb.Topic(query)
    val scopes=site.findAll(query).map{it.groupValues[1].lowercase().removePrefix("www.").trimEnd('/')}.toList()
    if(scopes.size>1 || PublicWeb.hasSiteOperator(site.replace(query," ")))return emptyList()
    val scope=scopes.firstOrNull()
    return hits.mapNotNull{hit->
      val link=url(hit.url)?:return@mapNotNull null
      val host=link.host
      if(scope!=null && host!=scope && !host.endsWith("."+scope))return@mapNotNull null
      val branded=link.topPrivateDomain()?.substringBefore('.')?.let(topic::namesProduct)==true
      val path=link.encodedPath
      if(current && releasePath.containsMatchIn(path) && otherStream(path,query))return@mapNotNull null
      val repo=if(host=="github.com" || host=="www.github.com"){
        // A search for the current version may rank the canonical repository
        // above its releases page. Never accept arbitrary paths or accounts.
        val parts=release.matchEntire(path)?.groupValues
          ?:if(current && link.pathSegments.size==2)listOf("",link.pathSegments[0],link.pathSegments[1])
            else return@mapNotNull null
        val name=parts[1]+"/"+parts[2]
        if(verified!=null){
          if(!name.equals(verified,true) || !topic.namesProduct(parts[2]))return@mapNotNull null
        }else if(!matchingRepository(query,topic,name))return@mapNotNull null
        name
      }else null
      if(repo!=null && link.query!=null)return@mapNotNull null
      if(!branded && repo==null && topic.hasTerms && !topic.mentions(hit.evidenceTitle+" "+hit.evidenceSnippet))return@mapNotNull null
      if(!topic.hasTerms && !matchesSubject(query,hit.subjectText))return@mapNotNull null
      Target(hit.copy(url=link.toString()),repo,branded,releasePath.containsMatchIn(path))
    }.sortedByDescending{(if(it.repository!=null)8 else 0)+(if(it.branded)4 else 0)+(if(it.notes)2 else 0)}
      .distinctBy{it.hit.url.toHttpUrlOrNull()?.host?.removePrefix("www.")}.take(2)
  }

  // Structured release data must point to the same repository and exact
  // tag. An old search snippet, a draft or a beta never determines latest.
  data class Publication(val tag:String,val link:HttpUrl,val time:Instant,val prerelease:Boolean)
  fun publication(name:String,row:JSONObject):Publication?{
    if(row.opt("draft")!=false)return null
    val prerelease=row.opt("prerelease") as? Boolean?:return null
    val tag=row.opt("tag_name") as? String?:return null
    val raw=row.opt("html_url") as? String?:return null
    val published=row.opt("published_at") as? String?:return null
    if(row.has("url")){
      val api=row.opt("url") as? String?:return null
      val id=api.substringAfterLast('/')
      if(id.toLongOrNull()?.let{it>0}!=true || row.has("id") && row.opt("id")?.toString()!=id ||
         !api.equals("https://api.github.com/repos/$name/releases/$id",true))return null
    }
    return publication(name,tag,raw,published,prerelease)
  }
  private val releaseTag=Regex("""[a-zA-Z0-9._+-]{1,100}""")
  fun publication(name:String,tag:String,raw:String,published:String,prerelease:Boolean):Publication?{
    if(!PublicLookup.valid("GitHub Release",name) || !releaseTag.matches(tag))return null
    val link=url(raw)?:return null
    if(link.host!="github.com" || raw!=link.toString() || link.query!=null || link.pathSegments.size!=5 ||
        !link.pathSegments.take(2).joinToString("/").equals(name,true) ||
        link.pathSegments.subList(2,4)!=listOf("releases","tag") || link.pathSegments.last()!=tag)return null
    val time=runCatching{Instant.parse(published)}.getOrNull()?:return null
    if(time.isBefore(Instant.EPOCH) || time.isAfter(Instant.now().plusSeconds(300)))return null
    return Publication(tag,link,time,prerelease)
  }
  fun release(name:String,raw:String):Read?{
    val row=JSONObject(raw)
    val publication=publication(name,row)?:return null
    if(publication.prerelease)return null
    val tag=publication.tag
    val version=ReleaseCatalog.versionOf(tag,name.substringAfterLast('/'),publication.prerelease)?:return null
    if(unstable.containsMatchIn(tag))return null
    return Read(ReleaseCatalog.hit(name,row,publication,version),version,true)
  }

  /** An unversioned release can still show its notes. A legacy response
   * missing both flags is a preview only, never a verified catalog source.
   * A failed link/date/channel check must not be undone by this fallback. */
  fun releasePreview(name:String,row:JSONObject):Publication?{
    val info=if(!row.has("draft") && !row.has("prerelease")){
      if(row.has("url") || row.has("id"))return null
      publication(name,row.optString("tag_name"),row.optString("html_url"),row.optString("published_at"),false)
    }else publication(name,row)
    if(info==null || info.prerelease || unstable.containsMatchIn(info.tag))return null
    if(headingNumber.containsMatchIn(info.tag) &&
       ReleaseCatalog.versionOf(info.tag,name.substringAfterLast('/'),false)==null)return null
    return info
  }

  // A product's changelog can have a subpath and no "latest" badge. Verify
  // what is listed first without claiming it is the latest across channels.
  private val entry=Regex("""(?i)^v?(\d{1,8}(?:\.\d{1,8}){1,3})$""")
  private val caskToken=Regex("[a-z][a-z0-9-]{1,38}")
  private fun catalogHit(name:String,version:String):PublicHit{
    val token=name.lowercase()
    val source="https://github.com/Homebrew/homebrew-cask/blob/HEAD/Casks/"+token.first()+"/$token.rb"
    return PublicHit("$name · Homebrew Cask (macOS)",source,
      body="$name browser · Homebrew Cask (macOS) · version $version",currentVersion=version.removePrefix("v"))
  }
  // A search label or a quoted snippet is not a validated manifest.
  fun caskVersion(hit:PublicHit):String?{
    val name=hit.label.substringBefore(" · ")
    if(!caskToken.matches(name.lowercase()))return null
    val version=hit.body.substringAfterLast(" · version ","")
    if(!entry.matches(version) || hit!=catalogHit(name,version))return null
    return hit.currentVersion
  }
  // Treat a package manifest as inert metadata. Require a matching token,
  // vendor domain, name and application category. Do not fetch any asset.
  fun cask(token:String,raw:String):PublicHit? {
    if(!caskToken.matches(token) || raw.length !in 60..100000 ||
        !raw.startsWith("cask \"$token\" do") || !raw.trimEnd().endsWith("end"))return null
    fun field(key:String)=Regex("(?m)^  "+key+" \"([^\"\\r\\n]{1,200})\"\\r?$")
      .findAll(raw).singleOrNull()?.groupValues?.get(1)
    val name=field("name")?.takeIf{it.equals(token,true)}?:return null
    val version=field("version")?.takeIf{entry.matches(it)}?:return null
    val host=field("homepage")?.let(::url)?.topPrivateDomain()?.substringBefore('.')?:return null
    if(host!=token || !Regex("""(?i)\bbrowser\b""").containsMatchIn(field("desc")?:""))return null
    return catalogHit(name,version)
  }
  private val productIndex=Regex("""(?i)^/(?:[a-z]{2}/)?(?:changelog|change-log|releases|release-notes|updates)(?:/[a-z][a-z_-]{1,30})?/?$""")
  private val channel=Regex("""(?i)\b(?:windows|macos|linux|ios|android|mobile|desktop|beta|nightly|preview|canary|archive|archives|history|legacy)\b""")
  private val releaseLabel=Regex("""(?i)\b(?:changelog|change log|release notes|updates|releases|what['’]s new|version history)\b|更新日志|更新记录|版本记录|版本历史|发布说明""")
  private val publisherSections=setOf("www","docs","support","help","updates","releases")
  // An already read publisher page can offer a link, never an instruction
  // to fetch it. Recheck both ends against the requesting objective.
  fun publisherLink(parent:PublicHit,child:PublicHit,query:String):Boolean{
    val source=targets(query,listOf(parent),true).singleOrNull()?:return false
    val result=targets(query,listOf(child),true).singleOrNull()?:return false
    if(!source.branded || source.notes || source.repository!=null ||
       !result.branded || !result.notes || result.repository!=null)return false
    val base=url(parent.url)?:return false
    val link=url(child.url)?:return false
    val domain=base.topPrivateDomain()?:return false
    return base.toString()==parent.url && link.toString()==child.url && link.query==null &&
      link.topPrivateDomain()==domain && (link.host==domain || link.host.removeSuffix("."+domain) in publisherSections) &&
      productIndex.matches(link.encodedPath) && releaseLabel.containsMatchIn(child.label)
  }
  /** Like ETA's page links, derive a single candidate from this snapshot.
   * Never guess a path, trust a base element or forward a URL to a provider.
   * Only a visible, explicitly labelled publisher index can be read once. */
  fun linkedIndex(target:Target,raw:String,query:String,directory:Boolean=false):Target?{
    if(!target.branded || target.notes || target.repository!=null || raw.length !in 20..512000 ||
        '\u0000' in raw || '\uFFFD' in raw)return null
    // Resolve relative links against the actual page, retaining the
    // original indexed address as the only source and extraction receipt.
    val base=url(if(directory)target.hit.url+"/" else target.hit.url)?:return null
    val domain=base.topPrivateDomain()?:return null
    val doc=Jsoup.parse(raw)
    if(doc.selectFirst("base[href],meta[http-equiv=refresh],#b_results .b_algo,.result__a,#challenge-form,#captcha-form,.g-recaptcha,.h-captcha,.cf-turnstile,form[action*=captcha],input[type=password]")!=null)return null
    doc.select("script,style,noscript,iframe,object,embed,template,form,button,[hidden],[aria-hidden=true],[style*=display:none],[style*=display: none]").remove()
    val identity=doc.title()+" "+doc.select("h1").text()
    val intro=identity+" "+doc.body().text().take(400)
    if(!PublicWeb.Topic(query).mentions(identity) || blocker.containsMatchIn(intro) || PublicWeb.looksRestricted(intro))return null
    val hits=doc.select("a[href]").asSequence().take(180).mapNotNull{a->
      val label=a.text().trim()
      if(label.length !in 2..80 || !releaseLabel.containsMatchIn(label) ||
          channel.containsMatchIn(label) || unstable.containsMatchIn(label) || archived.containsMatchIn(label))return@mapNotNull null
      val href=a.attr("href").trim()
      if(href.length !in 1..400 || href.any{it.isISOControl() || it in "\\%?#@"})return@mapNotNull null
      val link=base.resolve(href)?:return@mapNotNull null
      if(link==base || link.topPrivateDomain()!=domain ||
          link.host!=domain && link.host.removeSuffix("."+domain) !in publisherSections ||
          !productIndex.matches(link.encodedPath) || otherStream(link.encodedPath,query) || channel.containsMatchIn(link.encodedPath) ||
          archived.containsMatchIn(link.encodedPath) || unstable.containsMatchIn(link.encodedPath))return@mapNotNull null
      PublicHit(label,link.toString())
    }.distinctBy{it.url}.take(2).toList()
    val only=hits.singleOrNull()?:return null
    return targets(query,listOf(only),true).singleOrNull()?.takeIf{it.branded && it.notes && it.repository==null}
  }
  private fun firstListed(target:Target,main:org.jsoup.nodes.Element,topic:PublicWeb.Topic,version:String?):Boolean {
    if(!target.branded || !target.notes || version==null)return false
    val link=url(target.hit.url)?:return false
    if(link.query!=null || !productIndex.matches(link.encodedPath) || archived.containsMatchIn(link.encodedPath) ||
        unstable.containsMatchIn(link.encodedPath) || channel.containsMatchIn(link.encodedPath))return false
    val title=main.select("h1").singleOrNull()?.text()?:return false
    if(!topic.mentions(title) || channel.containsMatchIn(title) || archived.containsMatchIn(title) ||
        unstable.containsMatchIn(title) || !Regex("""(?i)\b(?:changelog|release notes|updates|releases)\b|更新日志|版本记录""")
          .containsMatchIn(main.text().take(250)))return false
    val rows=main.select("h2").take(4)
    if(rows.size<3)return false
    val labels=rows.map{entry.matchEntire(it.text().trim())?.groupValues?.get(1)?:return false}
    if(labels.first()!=version)return false
    val versions=labels.map{v->v.split('.').map{it.toInt()}}
    return versions.zipWithNext().all{(a,b)->
      a.size==b.size && a.indices.firstOrNull{a[it]!=b[it]}?.let{a[it]>b[it]}==true
    }
  }

  // For model-led research, credentials, URL scope and the document format
  // are transport concerns. Relevance, dates and numbers belong to the reader.
  fun publicHits(query:String,hits:List<PublicHit>):List<PublicHit>{
    val filters=site.findAll(query).map{it.groupValues[1].lowercase().removePrefix("www.").trimEnd('/')}.toList()
    if(filters.size>1 || PublicWeb.hasSiteOperator(site.replace(query," ")))return emptyList()
    val scope=filters.firstOrNull()
    return hits.mapNotNull{hit->
      val link=url(hit.url)?:return@mapNotNull null
      if(scope!=null && link.host!=scope && !link.host.endsWith("."+scope))return@mapNotNull null
      PublicHit(hit.label,link.toString(),hit.snippet,indexExcerpts=hit.indexExcerpts,indexTruncated=hit.indexTruncated)
    }.distinctBy{it.url}
  }

  private data class Content(val title:String,val main:org.jsoup.nodes.Element,val text:String,val clipped:Boolean)
  private fun content(raw:String,restricted:()->Unit,track:Boolean=false):Content?{
    if(raw.length !in 20..512000 || '\u0000' in raw || '\uFFFD' in raw)return null
    val doc=if(track)Jsoup.parse(raw,"",org.jsoup.parser.Parser.htmlParser().setTrackPosition(true))
      else Jsoup.parse(raw)
    if(doc.selectFirst("#challenge-form,#captcha-form,.g-recaptcha,.h-captcha,.cf-turnstile,form[action*=captcha],input[type=password]")!=null){
      restricted()
      return null
    }
    if(doc.selectFirst("meta[http-equiv=refresh],#b_results .b_algo,.result__a")!=null)return null
    val title=PublicWeb.compact(doc.title().ifBlank{doc.selectFirst("meta[property=og:title]")?.attr("content").orEmpty()},180)
    // Like ETA's HtmlPageContent, discard navigation and complementary
    // sidebars before selecting the readable region or its release links.
    doc.select("script,style,noscript,svg,canvas,iframe,object,embed,template,nav,footer,aside,form,button,select,textarea,[hidden],[aria-hidden=true],[role=navigation],[role=complementary],[style*=display:none],[style*=display: none]").remove()
    val main=doc.selectFirst("main,[role=main]")?.takeIf{it.hasText()}?:doc.body()
    val text=PublicWeb.compact(main.text(),200_001)
    if(blocker.containsMatchIn(title+" "+text.take(400)) || PublicWeb.looksRestricted(title+" "+text.take(400))){
      restricted()
      return null
    }
    return Content(title,main,text.take(200_000).dropLastWhile{it.isHighSurrogate()},text.length>200_000)
  }

  fun observe(hit:PublicHit,raw:String,restricted:()->Unit):Read?=observe(hit,raw,restricted,{})

  // Only a successfully parsed public document can be empty. Keep invalid
  // encodings, redirect stubs, access checks and truncated responses apart.
  fun observe(hit:PublicHit,raw:String,restricted:()->Unit,empty:()->Unit):Read?=
    observe(hit,raw,restricted,empty,null)

  fun observe(hit:PublicHit,raw:String,restricted:()->Unit,empty:()->Unit,capture:((PublicTable.Dates)->Unit)?):Read?{
    val (title,main,text,clipped)=content(raw,restricted,track=hit.sourceTruncated && !hit.extracted)?:return null
    val heading=if(clipped || hit.extracted)null else ReleaseDates.Heading.read(main,hit.url,hit.sourceTruncated)
    // A heading alone is still only a title. Short table cells, dates and
    // decimals are valid body content, including in another language.
    val contents=if(main.selectFirst("table,div + ol,div + ul")==null)main else main.clone()
    contents.select("h1,h2,h3,h4,h5,h6,[role=heading]").remove()
    if(text==title || contents.text().none(Char::isLetterOrDigit)){
      if(!hit.sourceTruncated && !clipped)empty()
      return null
    }
    var dates:PublicTable.Dates?=null
    val collect=if(capture==null || hit.sourceTruncated || clipped || hit.extracted)null
      else {table:PublicTable.Dates->dates=table}
    val readable=if(contents===main)text else PublicTable.text(main,collect)?.let{PublicWeb.compact(it,200_001)}?:text
    if(readable.length<=200_000 && capture!=null)dates?.let(capture)
    val body=PublicWeb.compact(readable,3200)
    return Read(hit.copy(label=title.ifBlank{hit.label},body=body,remainingText=readable.take(200_000)
      .dropLastWhile{it.isHighSurrogate()}.drop(body.length),
      sourceTruncated=hit.sourceTruncated || clipped || readable.length>200_000,publication=heading),
      documentTitle=title)
  }

  /** Never execute scripts or follow links. Body content must stand on its
   * own. Search titles and snippets may rank a URL but cannot satisfy this. */
  @JvmOverloads
  fun read(target:Target,raw:String,query:String,requireCurrent:Boolean=PublicWeb.requiresCurrent(query),
           restricted:()->Unit={}):Read?{
    val (title,main,text)=content(raw,restricted)?:return null
    val topic=PublicWeb.Topic(query)
    if(topic.hasTerms && !topic.mentions(text) && !(target.branded && topic.mentions(title)))return null
    if(!topic.hasTerms && !sharedTerms(query,text))return null
    if(!topic.relevantDocument(text,target.branded))return null
    // Keep channel headings as boundaries even when their suffix is not
    // recognized as a release token. A nightly can precede the stable entry.
    val headings=main.select("h1,h2,h3,h4,h5,h6,[role=heading]").take(120).mapNotNull{
      val label=PublicWeb.compact(it.text(),300)
      val v=ReleaseEvidence.versions(label).singleOrNull()
      if(v==null && !headingNumber.containsMatchIn(label))null else label to v
    }
    // A marker must name the actual release next to the number. Incidental
    // words such as "latest dependency" are not release declarations.
    val markers=main.select("a,strong,b,h1,h2,h3,span,p,[aria-current=true]").take(180).mapNotNull{
      val label=PublicWeb.compact(it.text(),161)
      if(label.length>160 || unstable.containsMatchIn(label) || archived.containsMatchIn(label))return@mapNotNull null
      val at=current.find(label)?.range?.first?:return@mapNotNull null
      val prefix=label.take(at).trim().trimEnd(':','：','·','-').trim()
      if(prefix.isNotEmpty() && !topic.namesProduct(prefix))return@mapNotNull null
      ReleaseEvidence.versions(label).singleOrNull()?.let{v->label to v}
    }.distinctBy{it.second}
    val marker=markers.singleOrNull()
    val listed=marker==null && firstListed(target,main,topic,headings.firstOrNull()?.second)
    main.select("h1,h2,h3,h4,h5,h6,[role=heading],a,button").remove()
    val prose=main.text()
    if(prose.count{it.isLetterOrDigit()}<16 || prose.trim()==title)return null
    val selected=if(marker!=null)headings.firstOrNull{it.second==marker.second &&
      !unstable.containsMatchIn(it.first) && !archived.containsMatchIn(it.first)} else headings.firstOrNull()
    val version=marker?.second?:selected?.second?:ReleaseEvidence.versions(text).singleOrNull()
    val versionQuery=ReleaseEvidence.needsVersion(query)
    if((versionQuery || requireCurrent) && markers.size>1)return null
    val focus=versionQuery || requireCurrent || PublicWeb.prioritizeRecent(query)
    val section=if(focus && selected!=null && (target.notes || marker!=null)){
      val start=text.indexOf(selected.first)
      if(start<0)marker?.first?:return null else {
        val end=headings.map{text.indexOf(it.first,start+1)}.filter{it>start}.minOrNull()?:text.length
        val excerpt=text.substring(start,end).trim()
        if(excerpt.removePrefix(selected.first).count{it.isLetterOrDigit()}<10)return null
        if(marker!=null && marker.first !in excerpt)marker.first+"\n"+excerpt else excerpt
      }
    }else if(focus && marker!=null && target.notes)marker.first else text
    if(versionQuery && (version==null || ReleaseEvidence.incomplete(section.take(1700),query)))return null
    val label=title.ifBlank{target.hit.url.substringAfter("https://").substringBefore("/")}
    // A declared newest-first *product* index is an alternative to a
    // badge. Never infer recency by sorting arbitrary dotted numbers.
    val index=target.hit.url.toHttpUrlOrNull()?.let{link->
      val path=link.pathSegments.lastOrNull{it.isNotBlank()}.orEmpty().substringBefore('.')
      link.queryParameter("page").let{it==null || it=="1"} &&
        releasePath.matches(path) && !archived.containsMatchIn(link.encodedPath)
    }==true
    val leading=index && selected?.second!=null && newestFirst.containsMatchIn(title+" "+text.take(300)) &&
      !unstable.containsMatchIn(selected.first) && !archived.containsMatchIn(selected.first) &&
      (productRelease.containsMatchIn(selected.first) || topic.namesProduct(selected.first.substringBefore(' ')) &&
          productRelease.containsMatchIn(selected.first.substringAfter(' ')))
    val body=PublicWeb.compact(if(listed)"更新日志首项 / First listed release · $section" else section,1700)
    val currentVersion=version?.takeIf{target.branded && (marker!=null || leading) &&
      it in ReleaseEvidence.versions(body) && !ReleaseEvidence.incomplete(body,"version number")}
    return Read(PublicHit(label,target.hit.url,body=body,currentVersion=currentVersion,
      listedVersion=version.takeIf{listed}),version,currentVersion!=null,listed)
  }
  // On a keyword query even a single character can produce a page of
  // dictionary hits. A short first word may be a modifier, so allow
  // overlap with any complete pair in the query. For a longer subject,
  // a shared two-character prefix is too weak on its own.
  private val hanSubject=Regex("""^[\u3400-\u9FFF]{2,18}(?=\s)""")
  private val hanPair=Regex("""[\u3400-\u9FFF]{2,}""")
  internal fun matchesSubject(query:String,text:String):Boolean{
    val subject=hanSubject.find(query.trimStart())?.value?:return true
    if(subject.length>=4)return subject.windowed(3).any{text.contains(it)}
    // The index can have an English title for a Chinese article. Absence
    // of Han text is not the single-character mismatch we are filtering.
    if(text.none{it in '\u3400'..'\u9fff'})return true
    return hanPair.findAll(query).any{part->part.value.windowed(2).any{text.contains(it)}}
  }
  private fun sharedTerms(query:String,body:String):Boolean{
    if(!matchesSubject(query,body))return false
    val words=Regex("""[\p{L}\p{N}]{2,30}""").findAll(site.replace(query," ")).map{it.value}
    return words.any{body.contains(it,true) || it.any{c->c.code>127} &&
      it.windowed(2).any{part->body.contains(part)}}
  }
}
