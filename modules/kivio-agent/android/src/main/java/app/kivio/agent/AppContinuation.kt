package app.kivio.agent

import org.json.JSONObject

/** An in-memory hole in one validated action. Only the expiring question
 * owns this object. No screen handle or prior grant survives. */
internal class AppContinuation private constructor(
  val provider:String,val request:String,private val step:GoalStep,
  private val subject:DeviceSubject?,private val format:String,
  private val packages:Map<String,String>,val web:PublicRead
){
  fun typed(label:String,lookup:(String)->String?):AppContinuation?{
    if(packages.isNotEmpty() || !MessageChannel.validLabel(label) || MessageChannel.from(label)!=null ||
      !NavigationSafety.safe(label))return null
    val id=lookup(label)?.takeIf{it.isNotBlank()}?:return null
    return AppContinuation(provider,request,step,subject,format,mapOf(label to id),web)
  }

  fun bind(owner:String,label:String,resolve:(String,String)->String?):GoalPlan?{
    if(owner!=provider)return null
    val expected=packages[label]?:return null
    val prompt=guidedPrompt(request,label)
    if(prompt.length>8000 || resolve(label,prompt)!=expected)return null
    val bound=subject?.inApp(provider,request,label,prompt,expected)
    if(subject!=null && bound==null)return null
    return GoalPlan(listOf(step.copy(target=label)),format=format,continues=true,subject=bound)
  }

  // The selected label fills a slot. It does not replace the subject of
  // the read. Only the bound, still read-only step can claim this request.
  fun readRequest(owner:String,choice:String,plan:GoalPlan):String?{
    if(owner!=provider || choice !in packages || !ImageHandoff.eligible(plan) ||
       plan.steps.single()!=step.copy(target=choice))return null
    return request
  }

  // Owned by the live question, never decoded from the transcript. PhoneHost
  // serializes transfer and publication. A selection can move only the
  // already-started public read, not create another search or edit its terms.
  class PublicRead {
    private var owner:JSONObject?=null
    private var record=""
    private var waiting:TaskSources?=null
    var moved=false
      private set
    fun attach(turn:JSONObject,sources:TaskSources){
      check(owner==null && sources.research!=null)
      owner=turn
      record=turn.getString("recordId")
      waiting=sources
    }
    fun owns(turn:JSONObject?)=turn!=null && turn===owner && record==turn.optString("recordId") &&
        !turn.has("reported")
    fun move(from:JSONObject?,to:JSONObject,active:TaskResearch?):TaskSources?{
      if(moved || !owns(from) || from===to || to.optString("recordId").isBlank())return null
      val child=waiting?.research?:return null
      if(child.cancelled || child.detached || child.pending && child!==active)return null
      moved=true
      owner=to
      record=to.getString("recordId")
      // Transfer the live handle even when the HTTP result won the race.
    // observe() immediately delivers its snapshot and detach() joins it
    // once, without another search or a second source of truth.
    return waiting
    }
  }

  companion object {
    fun capture(plan:GoalPlan,prompt:String,provider:String,help:TaskHelp,
                resolve:(String)->String?):AppContinuation?{
      val step=plan.steps.singleOrNull()?:plan.independentReads.singleOrNull()?:return null
      if(!help.appSlot || prompt.isBlank() || provider.isBlank() ||
         plan.tail!=null || plan.imageAfterRead || plan.imageAfterSearch || plan.remember!=null ||
         plan.note!=null || plan.recall!=null || plan.contactCheck!=null || step.lookup?.contact==true ||
         step.lookup?.grounded(prompt)==false || plan.subject?.playback==true ||
         !(step.tool=="phone" && step.value=="inspect" || step.tool=="open" && step.value.isBlank()))return null
      val packages=help.choices.mapNotNull{choice->
        val label=choice.name
        if(MessageChannel.from(label)!=null)null else resolve(label)?.takeIf{it.isNotBlank()}?.let{label to it}
      }.toMap()
      if(packages.isEmpty() && help.choices.isNotEmpty())return null
      return AppContinuation(provider,prompt,step,plan.subject,plan.format,packages,PublicRead())
    }
  }
}
