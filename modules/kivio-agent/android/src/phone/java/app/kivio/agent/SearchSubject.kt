package app.kivio.agent

import org.json.JSONObject

/** Grant just one exact search string for one bound app and unchanged goal.
 * The Android editor and window still have to match at dispatch. */
internal class SearchSubject private constructor(
  private val subject:DeviceSubject,private val packageId:String,private val request:String,private val position:Int=0
){
  fun matches(app:String,goal:String,value:String)=
    app==packageId && goal==request && value==name
  fun owns(app:String)=app==packageId

  val name get()=subject.waypoints.getOrNull(position)?:subject.name
  val intermediate get()=position<subject.waypoints.size
  val destination get()=subject.name
  fun advance():SearchSubject?=if(intermediate)SearchSubject(subject,packageId,request,position+1) else null

  fun onDetail(page:ObservedPage)=page.app==packageId && page.window>=0 && !page.blocked &&
    !page.hasEditor && !page.hasDraft && !page.idleReply && page.lookupEcho==null &&
    page.searchFeedback!=SearchFeedback.LOADING && page.entries.none{it.equals(name,true)} &&
    (page.headings+page.detailLabels).any{it in page.text && it.equals(name,true)}

  val creator get()=subject.creator
  val playback get()=subject.playback
  val openDetail get()=subject.openDetail

  fun sameRequest(other:SearchSubject)=subject===other.subject && position==other.position && request==other.request &&
    packageId==other.packageId
  fun forSubject(item:DeviceSubject,app:String)=item===subject && app==packageId

  // Search terms are retrieval keys, never replacement identities. Prefer
  // the independently grounded creator, or one distinct literal word, for
  // a second index pass. Neither is valid as a free-form editor grant.
  fun alternate():String? {
    val key=PublicQuery.attemptKey(name)
    subject.creator?.takeIf{PublicQuery.safeRecoveryText(it) && NavigationGoal.safe(it) &&
      PublicQuery.attemptKey(it)!=key}?.let{return it}
    val parts=name.split(' ').filter{part->part.length>=3 && part.any(Char::isLetter) &&
      PublicQuery.attemptKey(part)!=key && DeviceSubject.publicName(part) && NavigationGoal.safe(part) &&
      PublicQuery.safeRecoveryText(part) && !PublicWeb.genericWord(part)}
    return parts.maxByOrNull{it.length}
  }

  /** A read-only location query, not directions or a model-provided URI. */
  fun locationQuery(app:TargetApp,goal:String):String?{
    if(subject.playback || !matches(app.packageId,goal,name) ||
        !TaskRouter.knownHandler("maps",app))return null
    return "geo:0,0?q="+java.net.URLEncoder.encode(name,"UTF-8").replace("+","%20")
  }

  fun json()=JSONObject().put("name",name).put("playback",subject.playback)
    .put("destination",destination.takeIf{intermediate})
    .put("creator",subject.creator).put("origin",if(!intermediate)subject.origin.name.lowercase()
      else if(ProposalReview.literal(request,name)!=null)"request" else "dialogue")
    .put("operation",when{
      openDetail->"inspect_detail"
      !playback->"inspect"
      subject.titleOnly->"play_track"
      else->"play_by"
    })

  companion object {
    fun bind(subject:DeviceSubject,profile:String,goal:String,app:TargetApp):SearchSubject? {
      if(!subject.matches(profile,goal) || app.packageId.isBlank() || !subject.permitsPackage(app.packageId) ||
         !subject.viaCapability && !app.title.equals(subject.target,true) && !NavigationGoal.alias(app,subject.target) ||
         MessageChannel.aliases.any{it.packageId==app.packageId} ||
         listOf("mail","social","files","gallery","notes","calendar").any{TaskRouter.knownHandler(it,app)} ||
         (subject.waypoints+subject.name).any{!NavigationGoal.safe(it) || !PublicQuery.safeRecoveryText(it)} ||
         !PublicQuery.safeRecoveryRequest(goal))return null
      return SearchSubject(subject,app.packageId,goal)
    }
  }
}
