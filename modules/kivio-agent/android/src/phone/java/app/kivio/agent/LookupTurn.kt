package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/**
 * One offer to the model. The goal outlives a page. Controls, alternate
 * searches and a return route belong only to the observation that offered
 * them. The host still verifies its generation, display and native nodes.
 */
internal class LookupTurn(
  val target:SearchSubject,
  private val observed:ObservedPage,
  val controls:List<Control>,
  val explore:List<Control>,
  val alternate:String?,
  val back:PostNavigation.Routes?,
  private val progress:JSONObject?,
  val sequence:Long,
  private val initial:Boolean=false
) {
  // Only a closed validation code goes into the next tool result.
  var rejection:PageProgress.Issue?=null
    private set
  fun rejected(issue:PageProgress.Issue){rejection=issue}

  // Bind both operation and target to the observation. Translate to the
  // existing wire shape so normal checks still run before dispatch.
  private val tools by lazy {
    buildMap<String,JSONObject>{
      fun offer(type:String,node:Control?=null){
        put("$sequence.$type"+(node?.id?:""),JSONObject().put("type",type).put("id",node?.id))
      }
      if(back!=null)offer("back")
      if(alternate!=null)offer("search")
      for(c in controls)when{
        c.scrollDirection->offer("scroll",c)
        c.kind=="tap" && !c.selected && c.label.isNotBlank() && c.navigationSafe(observed.app) &&
          c.id!=back?.button->offer("tap",c)
      }
      for(c in explore)offer("explore",c)
    }
  }
  fun tool(proposal:JSONObject):JSONObject? {
    if(proposal.length()!=1)return null
    val key=proposal.opt("use") as? String?:return null
    val action=tools[key]?:return null
    AgentTiming.LOOKUP_CHOICE.mark()
    return JSONObject(action.toString())
  }

  // A read is another observation-scoped tool, just like a tap. The model
  // decides relevance. It can cite several lines or continue exploring.
  // Only claim IDs from this exact offer can resolve to native quotes.
  class Reading(val input:JSONObject,private val options:Map<String,Pair<Int,TaskEvidence.Claim>>){
    fun select(proposal:JSONObject):JSONObject? {
      if(proposal.length()!=1)return null
      val chosen=options[proposal.opt("read") as? String?:return null]?:return null
      val (ref,claim)=chosen
      return JSONObject().put("type","done").put("value",claim.quote)
        .put("checks",JSONArray().put(JSONObject().put("step",claim.step).put("ref",ref)))
    }
  }

  fun reading(state:JSONObject,claims:List<TaskEvidence.Claim>):Reading? {
    if(target.playback || target.intermediate || !target.onDetail(observed) ||
       state.optJSONArray("requirements")?.length()!=1)return null
    val options=linkedMapOf<String,Pair<Int,TaskEvidence.Claim>>()
    val facts=JSONArray()
    for((index,claim) in claims.withIndex()){
      if(claim.step!=1 || claim.page!=null || claim.retained || claim.observation!=null ||
          claim.switches.isNotEmpty() || claim.quote.isBlank() || claim.quote.equals(target.name,true) ||
          ScreenPrivacy.scrub(claim.quote)!=claim.quote)continue
      val key="$sequence.read"+(index+1)
      options[key]=(index+1) to claim
      facts.put(JSONObject().put("read",key).put("ref",index+1).put("text",claim.quote))
    }
    if(options.isEmpty())return null
    val input=JSONObject().put("goal",state.getString("goal")).put("resolvedSubject",target.json())
      .put("currentDetail",facts)
    // Keep navigation available in the same call. Past pages and generic
    // navigation advice must not override the current detail or its refs.
    for(key in listOf("clock","current","allowImage","lookupTools","controls","explore","alternateIndex",
        "lookupProgress","visibleText","recent")){
      if(state.has(key))input.put(key,state.get(key))
    }
    return Reading(input,options)
  }

  fun describe(state:JSONObject){
    // Keep the exact user request once, not repeated as a second set of
    // positional instructions in both application and step labels.
    val request=state.optString("goal")
    for(key in listOf("apps","requirements")){
      val rows=state.optJSONArray(key)?:continue
      val field=if(key=="apps")"objective" else "goal"
      val projection=JSONArray(rows.toString())
      for(i in 0 until projection.length()){
        val row=projection.getJSONObject(i)
        if(row.optString(field)==request)row.put(field,target.name)
      }
      state.put(key,projection)
    }
    state.put("resolvedSubject",target.json()).put("observationId",sequence)
      .put("lookupProgress",progress).put("alternateIndex",alternate)
    if(tools.isNotEmpty())state.put("lookupTools",JSONObject().apply{
      for((key,tool) in tools)put(key,tool)
    })
    if(explore.isNotEmpty()){
      val other=ScreenReading.controls(explore,observed)
      for(i in 0 until other.length())other.getJSONObject(i).put("kind","explore")
      state.put("explore",other)
    }
  }

  fun inspect(proposal:JSONObject):Decision? {
    if(proposal.length()!=2 || proposal.opt("type")!="explore")return null
    val id=proposal.opt("id") as? Int?:return null
    val node=explore.singleOrNull{it.id==id}?:return null
    return Decision("tap",node.id,reason="explore")
  }

  // The model sees a filtered view. Validate against the two FULL reads
  // too. A matching control ID alone can never bind a recycled list item.
  fun current(binding:SearchSubject?,goal:String,before:ObservedPage,now:ObservedPage):Boolean {
    if(binding==null || !target.sameRequest(binding) || !target.matches(now.app,goal,target.name) ||
       before!=observed || now.app!=before.app ||
       now.window!=before.window || now.window<0 || now.blocked || now.hasEditor || now.hasDraft ||
       now.idleReply || before.lookupEcho!=now.lookupEcho ||
       before.viewport!=now.viewport || before.selectedTabs!=now.selectedTabs ||
       before.searchFeedback!=now.searchFeedback || now.searchFeedback==SearchFeedback.LOADING)return false
    return before.nodes==now.nodes && before.headings==now.headings && before.rows==now.rows &&
      before.readingRows==now.readingRows && before.text==now.text &&
      before.detailLabels==now.detailLabels && before.entries==now.entries
  }

  fun firstSearch(proposal:JSONObject):Decision?{
    if(!initial || alternate!=target.name || proposal.opt("type")!="search" ||
      proposal.keys().asSequence().any{it!="type" && it!="value"} ||
      proposal.has("value") && proposal.opt("value")!=alternate)return null
    return Decision("search",value=target.name,reason="initial_lookup")
  }

  fun permits(step:Decision):Boolean=when(step.type){
    "tap","scroll","type"->{
      val menu=if(step.reason=="explore")explore else controls
      menu.singleOrNull{it.id==step.id}?.let{if(step.type=="scroll")it.scrollDirection
        else it.kind==if(step.type=="type")"search" else "tap"}==true
    }
    "search"->step.value==alternate && step.reason==(if(initial)"initial_lookup" else "lookup")
    "back"->back?.virtual==true
    "visualTap"->step.visual!=null
    else->false
  }

  fun handoff(reason:Any?,question:String):String {
    return when{
      reason=="auth" || reason=="restricted" || PageProgress.protectedRequest(question)->""
      reason==PageProgress.NOT_FOUND || reason==PageProgress.CONTROL_GAP->PageProgress.NOT_FOUND
      else->CLARIFY
    }
  }

  companion object {
    const val CLARIFY="clarify"
  }

  fun hasRoute()=back!=null || alternate!=null || explore.isNotEmpty() ||
    controls.any{!it.selected && (it.scrollDirection || it.kind=="search" ||
      it.kind=="tap" && it.navigationSafe(observed.app))}
}
