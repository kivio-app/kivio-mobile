package app.kivio.agent

/** Public tool arguments are distinct from the private review objective.
 * Index text never grants access to a site or expands a review objective. */
@ConsistentCopyVisibility
internal data class SearchIntent private constructor(
  val purpose:String?,private val literals:Set<String>,private val standalone:Boolean,
  private val publishers:Set<String>,private val titles:Set<String>
){
  class PriorTerms(private val request:String,private val query:String,private val host:String,
                   private val symbols:Set<String>){
    fun matching(prompt:String,value:String,site:String)=
      if(request==prompt && value==query && site==host)symbols else emptySet()
  }
  // Exempt only exact user-supplied symbols from address detection.
  // Sensitive data checks still run against the unmodified text.
  fun forAddressCheck(value:String)=if(literals.isEmpty())value else identifier.replace(value){
    if(it.value.lowercase() in literals)it.value.replace('.',' ') else it.value
  }

  // In a standalone public search, a bare identifier is data in an
  // encoded query parameter. Its casing and suffix say nothing about
  // where a request may go. Keep the stricter user binding for mixed
  // tasks and for private review text.
  // A proposed destination cannot authorize other address-like data in
  // the same call. After the site is bound, further terms are just data.
  fun beforeSiteBinding()=if(standalone)copy(standalone=false,titles=emptySet()) else this

  // A query restricted to the current index may still need the user's
  // exact name after a refinement. Keep no purpose or permission to
  // introduce another address-like symbol.
  fun localOnly()=if(!standalone || literals.isEmpty() && titles.isEmpty())null
    else SearchIntent(null,literals,false,emptySet(),titles)
  fun permitsTopic(term:String)=PublicWeb.publicTopic(titles,term)
  fun categoryFeedback(term:String)=PublicWeb.categoryFeedback(term,titles)
  val localTitlesOnly get()=!standalone && titles.isNotEmpty()

  fun forIndexCheck(value:String):String{
    if(!standalone)return forAddressCheck(value)
    return identifier.replace(value){match->
      val name=match.value.lowercase()
      if(name in publishers || name.startsWith("www.") || PublicDocument.reservedName(name))match.value
      else match.value.replace('.',' ')
    }
  }

  companion object {
    // A final question mark belongs to the sentence. A query string,
    // path, port or larger identifier must never borrow the same grant.
    private val identifier=Regex("""(?i)(?<![a-z0-9_./@:+%#?&=-])[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+(?![a-z0-9_/@:+%#&=-]|\.[a-z0-9_]|\?(?=[^\s\p{Pe}\p{Pf}"']))""")
    private fun words(text:String)=identifier.findAll(text).map{it.value.lowercase()}
      .filterNot{it.startsWith("www.") || PublicWeb.isPlatformLink("https://$it/")}.toSet()

    // A failed public lookup can have several independent terms. Keep the
    // user's own words for that owner, without turning a dotted subject
    // into a URL or copying a rejected model argument into the next call.
    fun topic(text:String,terms:List<String>):String?{
      val labels=terms.flatMap(::words).toSet().intersect(words(text))
      if(labels.isEmpty() || !MemoryPolicy.mayLearn(text) || PublicWeb.privateScope(text))return null
      val projected=identifier.replace(text){m->
        if(m.value.lowercase() in labels)m.value.replace("."," . ") else m.value
      }
      return RecentDialogue.safeQuestion(projected)
    }

    // An incomplete, public-only turn can have a missing query receipt.
    // The owner may still read their own wording in its original order.
    // This projection creates neither an outbound intent nor a URL grant.
    fun historyTopic(text:String):String?{
      if(RecentDialogue.readText(text)==null || topic(text,listOf(text))==null)return null
      return PublicWeb.compact(text,text.length)
    }

    // The model must independently select both a literal from the visible
    // user question and a source authorized by the current request.
    fun bindPrevious(step:GoalStep,previous:String,request:String):GoalStep{
      val site=step.requiredSite.ifEmpty{PublicSearch.inlineSite(step.value)?:return step}
      if(site !in PublicSearch.sourceNames(request) && PublicSearch.inlineSite(request)!=site)return step
      if(historyTopic(previous)==null || PublicSearch.declinesLookup(previous))return step
      val shared=words(step.value).intersect(words(previous))-PublicSearch.sourceNames(previous)-words(request)-site
      if(shared.isEmpty())return step
      return step.copy(priorTerms=PriorTerms(request,step.value,site,shared))
    }

    fun from(step:GoalStep,prompt:String,site:String,standalone:Boolean,publishers:Set<String> = emptySet()):SearchIntent?{
      val mentioned=words(step.value)
      val previous=step.priorTerms?.matching(prompt,step.value,site).orEmpty()
      val literals=if(mentioned.isEmpty())emptySet() else mentioned.intersect(words(prompt)+previous)-site-publishers
      val purpose=step.purpose.takeIf{standalone && site.isEmpty() && it.isNotBlank() &&
        it!=step.value && it!=prompt.trim() && PublicWeb.publicPurpose(it)}
      val titles=if(standalone && site.isEmpty())PublicWeb.literalTopics(prompt) else emptySet()
      return if(standalone || literals.isNotEmpty())SearchIntent(purpose,literals,standalone,publishers,titles) else null
    }
  }
}
