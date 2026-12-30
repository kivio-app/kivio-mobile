package app.kivio.agent

/**
 * One unresolved part of a live request. A prompt carries no permission,
 * screen text, contacts list, package id, model credential or executable plan.
 * Its owner is the same short-lived TurnQuestion as a typed follow-up.
 */
internal data class TaskHelp(
  val title:String,
  val detail:String="",
  val hint:String="",
  val retry:Boolean=false,
  val choices:List<FriendChoice> = emptyList(),
  val answerOnly:Boolean=false,
  val appSlot:Boolean=false
) {
  init {
    require(title.isNotBlank() && choices.size<=5 && (!retry || choices.isEmpty()))
    require(choices.map{it.name}.distinct().size==choices.size)
    require(!answerOnly || choices.size>=2)
    require(!appSlot || !answerOnly && !retry)
  }
  fun supplement(index:Int,words:String?):String? {
    if(index==ReviewSpec.DECLINE)return null
    if(words!=null)return words.trim().takeIf{it.length in 1..1200 && it.none{ch->ch=='\u0000'}}
    return choices.getOrNull(index)?.name
  }
  // A free-form replacement for a writing preference stays on the same
  // answer-only path. A verified app row can only fill the app slot.
  fun pick(owner:TurnQuestion,words:String?):Pick?=when {
    answerOnly->Pick(owner,true)
    words==null && choices.isNotEmpty()->Pick(owner,false)
    appSlot && owner.appSlot && owner.pendingApp!=null && choices.any{it.name==words?.trim()}->Pick(owner,false)
    else->null
  }
  class Pick(val owner:TurnQuestion,private val answerOnly:Boolean,val app:AppContinuation?=owner.pendingApp){
    fun limit(reply:String)=if(answerOnly || owner.limit?.answerOnly==true)Limit() else Limit(reply)
    fun accepts(plan:GoalPlan,reply:String,resolve:(String)->String?)=limit(reply).accepts(plan,resolve)
  }
  // A second missing field must not erase the first choice. Carry the
  // restriction only, never a permission, package, or executable action.
  data class Limit(val app:String?=null){
    val answerOnly get()=app==null
    fun accepts(plan:GoalPlan,resolve:(String)->String?):Boolean {
      if(AskChoices.informational(plan))return true
      if(answerOnly || !plan.continues || plan.tail!=null)return false
      return plan.steps.isNotEmpty() && plan.steps.all{step->
        step.tool in GoalPlan.phoneTools || step.tool=="message"
      } && plan.steps.map{it.target}.distinct().all{it.isNotBlank() && resolve(it)==app}
    }
  }
  companion object {
    fun appChoice(question:String,labels:List<String>,english:Boolean):TaskHelp{
      val choices=labels.filter{it.isNotBlank() && it.length<=48 && it.none(Char::isISOControl)}
        .distinct().take(5).map{FriendChoice(it,"")}
      val title=if(choices.size==1){
        val name=choices.single().name
        if(english)"Continue in $name?" else "用「$name」继续吗？"
      }else question
      return TaskHelp(title,hint=if(english)"App name" else "补充应用名称",choices=choices,appSlot=true)
    }
    fun planning(failure:PlanFailure,english:Boolean):TaskHelp?{
      if(failure is PlanFailure.InterruptedAnswer || failure.kind in setOf("cancelled","locked"))return null
      val title=when(failure.kind){
        "format","empty"->if(english)"Retry this request?" else "重新规划这次请求？"
        "context"->if(english)"What should I focus on?" else "最需要我完成哪一步？"
        else->if(english)"I couldn’t start this task" else "任务还没开始"
      }
      return TaskHelp(title,failure.describe(english),
        if(english)"Add context or retry" else "补充细节，或直接重试",retry=true)
    }
    fun lookup(contact:Boolean,reason:String,english:Boolean):TaskHelp {
      val title=if(contact) {
        if(english)"Which contact should I look for?" else "要找的联系人备注是什么？"
      }else if(english)"Which item should I look for?" else "要找的条目叫什么？"
      return TaskHelp(title,reason,if(english)"Add a name or a clue" else "补充名称或其他线索")
    }
    fun read(reason:String,english:Boolean)=TaskHelp(
      if(english)"Where should I look next?" else "接下来去哪里查？",reason,
      if(english)"Add a page or other clue" else "补充页面、位置或线索")
    fun clarification(reason:String,english:Boolean):TaskHelp{
      val short=reason.isNotBlank() && reason.length<=48 && '\n' !in reason
      return TaskHelp(if(short)reason else if(english)"One detail to check" else "还需确认一件事",
        if(short)"" else reason,if(english)"Answer or correct the request" else "补充或更正要求")
    }
  }
}
