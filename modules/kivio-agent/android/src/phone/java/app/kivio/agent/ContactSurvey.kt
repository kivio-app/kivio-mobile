package app.kivio.agent

/**
 * Gather only displayable identities. No Android node, row index, draft,
 * screen content or send permission survives a switch between applications.
 */
internal class ContactSurvey(val apps:List<MessageChannel>){
  init {
    require(apps.size in 2..MessageDestinations.MAX_APPS && apps.distinctBy{it.packageId}.size==apps.size)
  }
  data class Row(val app:MessageChannel,val person:FriendChoice,val term:String){
    fun display(english:Boolean)=FriendChoice(person.name,
      listOf(app.title(english),person.detail).filter(String::isNotBlank).joinToString(" · "))
  }
  private val found=mutableListOf<Row>()
  private var completed=0
  private var unique:Row?=null
  private val unknown=mutableListOf<MessageChannel>()
  val pending get()=apps.getOrNull(completed)
  val options get()=found.toList()
  val incomplete get()=unknown.toList()
  val automatic get()=unique?.takeIf{pending==null && found.size==1 && unknown.isEmpty()}
  // Missing observations may mark a channel incomplete during discovery
  // only. A changed owner, failed transport, rebind or selected identity
  // must never trigger another app launch.
  fun missing(session:ContactTransfer,gap:DisplayArrival.Gap,window:Int?=null):Boolean=
    pending==session.draft.channel && apps==session.draft.searchApps && session.collecting(window) &&
      (gap==DisplayArrival.Gap.UNREADABLE || gap==DisplayArrival.Gap.EMPTY)
  // A typed app, name or remark can narrow visible options. Ambiguous
  // existing labels must not become a new query or choose a person.
  fun narrow(words:String):MessageChannel?{
    if(pending!=null)return null
    val matches=apps.filter{it.accepts(words)}
    if(matches.isNotEmpty())return matches.singleOrNull()
    return found.singleOrNull{it.person.name==words || it.person.detail==words}?.app
  }
  fun revise(session:ContactTransfer,words:String):ContactTransfer?{
    if(pending!=null || session.draft.searchApps!=apps || session.draft.channel !in apps ||
      apps.any{it.accepts(words)} || MessageChannel.from(words)!=null ||
      found.any{it.person.name==words || it.person.detail==words})return null
    return session.revisedSurvey(words)
  }
  fun add(session:ContactTransfer){
    val app=checkNotNull(pending)
    check(app==session.draft.channel && session.surveying && !session.sent)
    if(!session.reviewing || session.incomplete)unknown.add(app)
    for(c in session.candidates){
      val row=Row(app,FriendChoice(c.name,c.description),session.searchTerm)
      found.add(row)
      if(c==session.automatic && c.source!=null)unique=row
    }
    // Try the remembered app first. Stop early only if a previous
    // identity (including a visible detail) is still in this result.
    // A stale or missing match must not suppress other installed apps.
    val picked=if(completed==0 && session.draft.fromMemory && !session.incomplete)
      session.rememberedRow(session.candidates) else null
    completed=if(picked!=null && picked>=0)apps.size else completed+1
  }
  // When a previous app comes back its window, row positions and node IDs
  // may all have changed. Require a new unique identity in the fresh list.
  fun resume(session:ContactTransfer,row:Row):Boolean{
    if(pending!=null || row !in found || session.draft.channel!=row.app)return false
    return session.resumeSearch(row.term)
  }
  fun rebind(session:ContactTransfer,row:Row,manual:Boolean):Boolean{
    if(pending!=null || row !in found || session.draft.channel!=row.app ||
      !session.surveying || !session.reviewing || session.sent || session.searchTerm!=row.term)return false
    val i=session.candidates.indices.singleOrNull{index->
      val c=session.candidates[index]
      c.source!=null && c.name==row.person.name && c.description==row.person.detail
    }?:return false
    if(!manual && (automatic!=row || session.automatic!=session.candidates[i] || session.incomplete))return false
    session.finishSurvey()
    return session.select(i)
  }
}
