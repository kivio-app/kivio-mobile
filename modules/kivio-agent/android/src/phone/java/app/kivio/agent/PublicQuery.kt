package app.kivio.agent

import java.text.Normalizer

/** What may be entered in an already verified search field. A query is data,
 * not a button caption. "更新" and "release" must work as search terms.
 * The model picks the query, language and native search operators. */
internal object PublicQuery {
  private val privateText=Regex("""验证码|密码|密钥|身份证|手机号|私信|通讯录|联系人|聊天记录|\b(?:password|passcode|secret|token|otp|authorization|api.?key|direct messages?|inbox|private messages?)\b|\d{7,}|[\p{Cc}\p{Cf}]|://|[\w.+-]+@[\w.-]+\.""",RegexOption.IGNORE_CASE)
  private val word=Regex("""[a-z0-9][a-z0-9_+.-]{1,48}|[\p{L}\p{M}&&[^\p{IsHan}]]{2,48}""",RegexOption.IGNORE_CASE)
  private val han=Regex("""\p{IsHan}{2,}""")
  private val common=setOf("search","look","for","find","check","the","it","from","on","in","what","and","of","new","is","or","to","this","please","me","latest","recent","version","update","updates","release","releases","notes","twitter","web","app","about","browser")
  private val emptyHan=setOf("帮我","查找","一下","搜索","看看","版本","更新","最新","网上","还有","什么","浏览","帖子","功能")
  private val filter=Regex("""(?:^|\s)-?(?:lang|since|until|filter|is|has|min_faves|min_replies|min_retweets):\S+""",RegexOption.IGNORE_CASE)

  fun supports(app:String,request:String)=request.isNotBlank() &&
    TaskRouter.knownHandler("social",TargetApp(app,"")) && !privateText.containsMatchIn(request)

  // A local search receipt cannot grant access to private terms or a web
  // index. Ordinary titles may contain words such as "My" and "Me".
  fun safeRecoveryText(text:String)=text.isNotBlank() && !privateText.containsMatchIn(text) &&
    !PublicWeb.privateScope(text) && ScreenPrivacy.scrub(text)==text &&
    !ScreenPrivacy.sensitiveCaption.containsMatchIn(text)

  // Voice guidance appends a new line to the in-flight goal. Only relax
  // line breaks for scope checks. A typed term must still be one literal.
  fun safeRecoveryRequest(request:String)=safeRecoveryText(request.replace('\n',' ').replace('\r',' '))

  private val spaces=Regex("""[\s\p{Zs}]+""")
  fun key(v:String)=v.lowercase().trim().replace(spaces," ")

  // Used only for repeat detection. Keep the actual spelling for receipts,
  // ownership of an editor and verification of a result heading.
  // A token-leading minus changes the request. A hyphen inside a name
  // is still a separator. Preserve the former as a mathematical minus.
  private val exclusion=Regex("""(?<![^\s\p{Z}])-(?=[\p{L}\p{N}_"])""")
  private val separators=Regex("""[\s\p{Z}\p{P}]+""")
  fun attemptKey(value:String)=Normalizer.normalize(value,Normalizer.Form.NFKC)
    .lowercase().replace(exclusion,"−").replace(separators,"").ifEmpty{key(value)}

  enum class Refusal(val hint:String,val timing:AgentTiming){
    UNAVAILABLE("search route no longer available on this page",AgentTiming.QUERY_UNAVAILABLE),
    REPEATED("query already tried. Review the prior results or change the query",AgentTiming.QUERY_REPEATED),
    CURRENT("this query is already open. Inspect the current results",AgentTiming.QUERY_CURRENT),
    OUT_OF_SCOPE("use public terms from the requested subject without private data or links",AgentTiming.QUERY_SCOPE)
  }

  private val operator=Regex("""(?i)(?<![a-z0-9_])-?[a-z_]+[:：]\S+""")
  private val tokens=Regex("""[\p{L}\p{M}\p{N}_+-]+""")
  private val quoted=Regex("""["“‘「『《]([^"”’」』》]{2,48})["”’」』》]""")
  private val spaced=Regex("""(?<=\s)\p{IsHan}{2,8}(?=\s)""")

  // Keep adjacent scripts separate without guessing how to translate a name
  // or which qualifiers to join it with. Every part is an original substring.
  private fun parts(source:String)=sequence{
    for(match in tokens.findAll(source)){
      val token=match.value
      var start=0
      var script:Character.UnicodeScript?=null
      var end=0
      while(end<token.length){
        val i=end
        val code=token.codePointAt(i)
        end+=Character.charCount(code)
        if(!Character.isLetter(code))continue
        val next=Character.UnicodeScript.of(code)
        if(next==Character.UnicodeScript.COMMON)continue
        if(script!=null && script!=next){
          yield(token.substring(start,i))
          start=i
        }
        script=next
      }
      yield(token.substring(start))
    }
  }

  // Hints are optional planning input even before the first search. A
  // confirmed query can delimit a name in unsegmented text, but cannot
  // introduce a new subject, account selector or user preference.
  fun termHints(app:String,goal:String,verified:List<String> = emptyList()):List<String>{
    if(!supports(app,goal) || PublicWeb.privateScope(goal) || ScreenPrivacy.scrub(goal)!=goal ||
       ScreenPrivacy.sensitiveCaption.containsMatchIn(goal))return emptyList()
    fun clean(text:String)=ResearchReview.publicExtract(text,text.length).replace(operator," ")
    val original=PublicSearch.sourceScope(PostExcerpt.lookupScope(goal))
    val subject=clean(original)
    if(subject.isBlank())return emptyList()
    val hints=linkedMapOf<String,String>()
    fun offer(raw:String){
      val term=raw.trim(' ','-','_')
      if(hints.size>=6 || term.length !in 2..48 || term.none(Char::isLetter) ||
         term.lowercase() in common || term in emptyHan || PublicWeb.genericWord(term) ||
         term !in original || !PublicWeb.indexTerm(term) || !allowed(app,goal,term))return
      hints.putIfAbsent(attemptKey(term),term)
    }
    for(part in parts(subject))if(!han.containsMatchIn(part))offer(part)
    quoted.findAll(subject).forEach{offer(it.groupValues[1])}
    // An entire run of Han characters can be the user's whole instruction.
    // Reuse only delimited portions or a confirmed term found in that run.
    if(hints.isEmpty())spaced.findAll(subject).forEach{offer(it.value)}
    for(query in verified){
      if(!allowed(app,goal,query) || PublicWeb.privateScope(query))continue
      for(part in parts(clean(query))){
        if(!han.matches(part))continue
        val exact=Regex("(?<![a-z0-9_])"+Regex.escape(part)+"(?![a-z0-9_])",RegexOption.IGNORE_CASE)
        if(exact.containsMatchIn(subject))offer(part)
      }
    }
    return hints.values.toList()
  }

  fun allowed(app:String,request:String,step:Decision)=
    allowed(app,request,step.value) || step.type=="type" && step.subject?.matches(app,request,step.value)==true

  fun allowed(app:String,request:String,value:String):Boolean{
    if(value.length !in 1..120 || value.isBlank() || value.any(Char::isISOControl))return false
    if(!supports(app,request))return value in request && NavigationGoal.safe(value)
    if(privateText.containsMatchIn(value) || ScreenPrivacy.scrub(value)!=value)return false
    // Privacy and app eligibility use the full goal. A reply-language
    // preference alone cannot anchor the text typed into a search field.
    val subject=PublicSearch.sourceScope(PostExcerpt.lookupScope(request))
    if(subject.contains(value,true))return true
    // Keep a topical anchor when combining/translating terms. Page content
    // cannot redirect a search to an unrelated account or a private value.
    val topic=key(value).replace(filter," ")
    val original=key(subject)
    val names=word.findAll(original).map{it.value.trim('.','-')}.filter{it.length>1 && it !in common && it.any(Char::isLetter)}
    if(names.any{name->Regex("(?<![a-z0-9_])"+Regex.escape(name)+"(?![a-z0-9_])").containsMatchIn(topic)})return true
    return han.findAll(topic).any{part->part.value.windowed(2).any{it !in emptyHan && it in original}}
  }
}
