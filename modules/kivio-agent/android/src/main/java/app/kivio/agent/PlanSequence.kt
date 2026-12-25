package app.kivio.agent

/** The assistant can finish a checked device task with a hand-off to a
 * specific app or system timer. No new authority travels to the display
 * process. A scheduled task, saved skill or restored chat cannot arm this. */
internal object PlanSequence {
  fun tail(steps:List<GoalStep>):GoalStep?{
    if(steps.size<2)return null
    val last=steps.last()
    val work=steps.dropLast(1)
    val device=work.all{it.tool=="calculate" || it.tool=="phone"}
    if(last.tool=="timer"){
      require(device || work.singleOrNull()?.tool=="message")
      require(last.target.isBlank() && last.objective.isNotBlank())
      return last
    }
    if(last.tool=="open" && last.surface!="background" && device &&
      work.none{it.surface=="visible"})return last
    return null
  }

  fun timer(step:GoalStep,original:String,primary:GoalStep?,timeLocale:String=""):String?{
    if(step.tool!="timer")return null
    // A duration which occurs only in quoted message text is not an
    // independent request to set a timer. No invented durations.
    if(primary?.tool=="message" && primary.value.contains(step.objective,true))return null
    val literal=ClockValue.timerArgument(original,step.objective,timeLocale,step.value)?:return null
    return literal.takeIf{ClockValue.seconds(it)==ClockValue.seconds(step.value)}
  }

  /** Only the exact completed owner can consume the transient next step. */
  class Pending(val turn:Any,val step:GoalStep,val kind:String,val value:String,val label:String,
                val profile:String,val actor:String,val selector:String,val approval:String,val at:Long,
                val scope:String=""){
    init{
      require(kind=="timer" && step.tool=="timer" || kind=="visibleApp" && step.tool=="open")
      require(label.isNotBlank() && value.isNotBlank())
    }
    private var used=false
    // A final app launch lives outside the display's step list. Recheck the
    // complete set of user edits before offering it or handing it to Android.
    fun afterEdits(edits:List<String>,permits:(String,List<String>)->Boolean):Pending?{
      if(used)return null
      if(kind=="visibleApp" && edits.isNotEmpty() && !permits(value,edits)){
        consume()
        return null
      }
      return this
    }
    fun available(last:Any?,provider:String,bot:String,model:String,policy:String,now:Long,expectedScope:String="")=
      !used && turn===last && provider==profile && bot==actor && model==selector &&
        policy==approval && now-at in 0L until SetupTicket.TTL &&
        (scope.isEmpty() || expectedScope.isEmpty() || scope==expectedScope)

    fun consume():Boolean{
      if(used)return false
      used=true
      return true
    }
  }
}
