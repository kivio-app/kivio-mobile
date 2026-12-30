package app.kivio.agent

/** An exact, local author filter. Never carry this grant to a result page,
 * editor, web search, or another task. The display name must be the user's. */
@ConsistentCopyVisibility
internal data class PostAuthor private constructor(val name:String,val handle:String){
  fun matches(value:String)=value.equals("from:$handle",ignoreCase=true)

  companion object {
    private val account=Regex("""@[a-zA-Z0-9_]{1,15}""")
    val selector=Regex("""(?i)\bfrom\s*[:：]""")

    fun read(page:ObservedPage,goal:String):PostAuthor?{
      if('@' in goal || selector.containsMatchIn(goal) || page.idleReply || page.searchFeedback!=SearchFeedback.UNKNOWN ||
         !PostExcerpt.scoped(page,goal) || !PostExcerpt.publicDetail(page))return null
      // This control belongs to the app outside the feed. Generic search,
      // a post mentioning the user and a whole-screen text match do not count.
      if(page.nodes.singleOrNull{it.kind=="tap" && VisibleNavigation.profileSearch(page.app,it.kind,
          it.role,it.key,listOf(it.label),it.inCollection)}==null)return null
      // Frame.values excludes collection rows, editable and interactive nodes.
      // Never scan the biography or borrow a handle from a later row.
      val labels=PageFacts.observation(page)?.values?:return null
      val name=labels.firstOrNull()?:return null
      val token=labels.getOrNull(1)?:return null
      if(!account.matches(token) || labels.count(account::matches)!=1 ||
         PostAttempts.requestedTerm(name,page.app,goal)==null || !PublicQuery.safeRecoveryText(token.drop(1)) ||
         !RunTrace.validQuery("X","from:"+token.drop(1)) ||
         page.rows.any{name in it || token in it})return null
      val title=page.positions.singleOrNull{it.text==name}?:return null
      val user=page.positions.singleOrNull{it.text==token}?:return null
      if(title.paired || user.paired || title.top>=title.bottom || user.top>=user.bottom ||
         page.positions.any{it!==user && it.top<=user.top && '@' in it.text} ||
         user.top<title.bottom || user.top-title.bottom>maxOf(title.bottom-title.top,user.bottom-user.top) ||
         title.left>=user.right || user.left>=title.right)return null
      return PostAuthor(name,token.drop(1))
    }
  }
}
