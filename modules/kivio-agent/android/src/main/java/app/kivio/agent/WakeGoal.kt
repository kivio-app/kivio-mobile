package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Only a live, failed single read can create this reference. It holds no
 * transcript, provider object, screen material, step or consent handle. */
internal class WakeGoal private constructor(
  private val owner:Owner,private val words:List<String>,private val record:String="",private val at:Long=0L
){
  data class Owner(val chat:String,val profile:String,val scope:String,val selector:String)

  private fun eligible(turn:JSONObject)=turn.opt("completed")==false && turn.opt("receipt")==true &&
    turn.opt("privateResult")==true && turn.opt("contextRestricted")==true &&
    turn.optString("file").isBlank() && turn.optJSONArray("calls")?.length()==0 &&
    forbidden.none(turn::has) && turn.opt("prompt")==words.last()

  fun saved(turn:JSONObject,current:Owner,now:Long):WakeGoal? {
    val id=turn.optString("recordId")
    if(current!=owner || id.isBlank() || !eligible(turn) || words.size>3)return null
    return WakeGoal(owner,words,id,now)
  }

  fun next(last:JSONObject?,current:Owner,now:Long,prompt:String):WakeGoal? {
    if(current!=owner || record.isEmpty() || last==null || last.opt("recordId")!=record ||
        now-at !in 0L until SetupTicket.TTL || !eligible(last) || !safe(prompt))return null
    return WakeGoal(owner,words+prompt)
  }

  // Neither the ordinary SDK dialogue nor a selector may decide this turn.
  // The only history offered to the owner is also the answer projection.
  fun review(input:JSONObject,invoke:(JSONObject)->String):GoalStep? {
    input.remove("snapshot")
    input.remove("imported")
    val profile=input.optJSONObject("provider")?:return null
    if(profile.opt("id")!=owner.profile || input.opt("prompt")!=words.last())return null
    val prior=words.dropLast(1).takeIf{it.isNotEmpty()}?.let{questions->JSONArray(questions.map{
      JSONObject().put("prompt",it).put("text",RecentDialogue.SCREEN_INCOMPLETE)
    })}
    val step=WakeReplan.decide(words.last(),prior){packet->
      invoke(JSONObject().put("provider",PlanWire.provider(profile)).put("system",WakeReplan.RULE).put("input",packet))
    }
    if(step?.tool=="search" && prior!=null)input.put("imported",prior)
    return step
  }

  companion object {
    private val forbidden=listOf("action","task","draft","batch","originalPrompt","guidance","error","chatOnly",
      "attachment","document","art","image","images","priorProvider","recalled","imported","snapshot","contextText")
    // Reject a whole mixed request. Removing a verb or negation would change
    // its meaning. This guard is additional to the single-step capability check.
    private val unsafe=Regex("""发送|发给|转发|转账|付款|购买|下单|删除|打开|启动|点击|点按|输入|粘贴|复制|安装|拨打|打给|提醒|计时|闹钟|日程|保存|记住|记下|允许|同意|批准|授权|权限|确认执行|我的|隐私|私密|私聊|好友|登录|登陆|\b(?:send|forward|pay|transfer|buy|order|delete|open|launch|click|tap|type|paste|copy|install|call|remind|timer|alarm|save|remember|allow|approve|consent|permission|grant|my|login|sign in)\b""",RegexOption.IGNORE_CASE)
    private fun safe(value:String)=value.length in 1..480 && MemoryShelf.safe(value) &&
      RecentDialogue.safeQuestion(value)==value &&
      !unsafe.containsMatchIn(java.text.Normalizer.normalize(value,java.text.Normalizer.Form.NFKC))

    fun failed(owner:Owner,prompt:String,plan:GoalPlan):WakeGoal? {
      val step=plan.steps.singleOrNull()?:return null
      if(owner.profile.isBlank() || owner.profile==OFFLINE || owner.selector==OFFLINE || owner.chat.isBlank() ||
         step.tool !in setOf("screen_text","screen_image") || step.value !in setOf("","text_only") ||
         step!=GoalStep(step.tool,value=step.value) || plan!=GoalPlan(listOf(step)) || !safe(prompt))return null
      return WakeGoal(owner,listOf(prompt))
    }
  }
}
