package app.kivio.agent

import org.json.JSONObject

/** No launch capability is stored in the plan. This is the current local
 * assessment of the requested display and whether it requires a user choice. */
internal data class MessageRoute(val step:String="",val offer:Boolean=false){
  val visible get()=step.isNotBlank()
  val needsControls get()=visible && step!="READY"
  fun resolved(draft:MessageRequest)=draft.copy(surface=if(visible)"visible" else "background")
}

/** A launchable app bound on this device. Model output contains only a name.
 * The legacy aliases reserve localized spellings against similarly named apps.
 * They are not the installed application list or a default destination. */
internal data class MessageChannel(val label:String,val packageId:String) {
  private fun fold(text:String)=java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFKC).lowercase()
  fun accepts(value:String)=from(value)?.let{it==this}?:fold(value.trim()).equals(fold(label))
  fun namedIn(words:String):Boolean {
    val text=fold(words)
    return when(this){
      QQ->qq.containsMatchIn(text)
      WECHAT->wechat.containsMatchIn(text)
      else->{
        val literal=Regex.escape(fold(label))
        Regex("(?<![a-z0-9_])"+literal+"(?![a-z0-9_])").containsMatchIn(text)
      }
    }
  }
  fun title(english:Boolean)=if(english && this==WECHAT)"WeChat" else label
  // Maintain compatibility with previously recorded scoped equality tags.
  val memoryKey get()=if(this in aliases)label else packageId
  companion object {
    val QQ=MessageChannel("QQ","com.tencent.mobileqq")
    val WECHAT=MessageChannel("微信","com.tencent.mm")
    val aliases=listOf(QQ,WECHAT)
    private val qq=Regex("""(?<![a-z0-9_])q *q(?![a-z0-9_])""")
    private val wechat=Regex("""微信|(?<![a-z0-9_])(?:wechat|weixin)(?![a-z0-9_])""")
    private val packageName=Regex("""[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+""")
    fun validLabel(value:String)=value.length in 1..48 && value.trim()==value &&
      value.any(Char::isLetterOrDigit) && !packageName.matches(value) &&
      value.none{it in "/\\:@<>;" || it.isISOControl() || Character.getType(it)==Character.FORMAT.toInt()}
    fun from(target:String)=when(java.text.Normalizer.normalize(target.trim(),java.text.Normalizer.Form.NFKC).lowercase()){
      "qq","q q"->QQ
      "微信","wechat","weixin"->WECHAT
      else->null
    }
  }
}

/** An additional check to perform on the live search results, before a
 * conversation is selected. This is never accepted from the planning model. */
internal data class MessageCheck(val edited:Boolean=false,val spelling:MessageBinding.Spelling?=null)

/** Recipients come from user input. Proposed wording can be reviewed with
 * the live recipient, but a model cannot approve a message on the user's behalf. */
internal data class MessageRequest(val recipient:String,val content:String,val learnChoice:Boolean=false,val surface:String="",val dictated:Boolean=false,
  val channel:MessageChannel,val check:MessageCheck?=null,val detail:String="",
  val searchApps:List<MessageChannel> = emptyList(),val fromMemory:Boolean=false){
  val packageId get()=channel.packageId
  val app get()=channel.label
  companion object {
    const val KIND="reviewMessage"
    const val CANCEL="cancelMessage"
    const val REVIEW="MESSAGE"
    private val invisible=Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]")
    // After semantic classification, a free-form, conditional or qualified
    // answer still cannot authorize an external effect. The button never needs
    // another network request.
    private val signedReply=setOf("确认","确认发送","发送","确认发出","可以发送","是的，发送","确定发送",
      "confirm","send","send it","confirm send","yes, send it")
    fun approves(plan:GoalPlan,text:String)=plan.steps.singleOrNull()?.tool=="approve_message" &&
      text.trim().trimEnd('。','!','！','.').lowercase() in signedReply
    fun validDraft(name:String,body:String)=name.isNotBlank() && name.length<=48 &&
      body.isNotBlank() && body.length<=220 && !invisible.containsMatchIn(name+body) &&
      name==name.trim() && body==body.trim() && !name.contains("@") && !name.contains("、")
    fun decode(plan:GoalPlan):MessageRequest? {
      val s=plan.steps.singleOrNull()?.takeIf{it.tool=="message"}?:return null
      val channel=(plan.localChannel?:MessageChannel.from(s.target))?.takeIf{it.accepts(s.target)}?:return null
      return if(validDraft(s.objective,s.value))MessageRequest(s.objective,s.value,plan.learnChoice,s.surface,plan.dictated,channel,if(plan.composed)MessageCheck(true) else plan.contactCheck,s.contactDetail,fromMemory=plan.fromMemory) else null
    }
  }

  fun grounded(text:String,previous:String="")=MessageBinding.resolve(this,text,previous).let{
    it.draft!=null && !it.review
  }
  // A revision keeps the previous display unless the user explicitly changes it.
  fun inherit(previous:MessageRequest?)=if(surface in setOf("","auto") && previous!=null)
    copy(surface=previous.surface) else this
  fun preview()="$app · $recipient\n$content"
  fun plan()=GoalPlan(listOf(GoalStep("message",app,content,recipient,surface,contactDetail=detail)),learnChoice=learnChoice,dictated=dictated,contactCheck=check,localChannel=channel,fromMemory=fromMemory)
  fun hint()=JSONObject().put("app",app).put("recipient",recipient).put("text",content).apply{
    if(surface.isNotBlank())put("surface",surface)
    if(detail.isNotBlank())put("contactDetail",detail)
  }
}

/** One expiring clarification, scoped to the exact in-memory tail. Deliberately
 * not a snapshot of all conversation or tool results. */
internal class TurnQuestion(
  private val turn:JSONObject,private val owner:String,private val actor:String,
  private val model:String, private val at:Long, val goal:String,
  private val question:String, val message:MessageRequest?=null,
  private val configured:String=model, private val additions:List<String> = emptyList(),
  val limit:TaskHelp.Limit?=null, val spoken:String="", val appSlot:Boolean=false,
  val pendingApp:AppContinuation?=null
){
  // The configured selector may have failed before the chat model asked.
  // Keep the original configuration check, but continue with the actual asker.
  fun plannerFor(provider:String,selector:String)=model.takeIf{
    it.isNotBlank() && provider==owner && selector==configured && (it==owner || it==configured)
  }
  fun current(last:JSONObject?,provider:String,bot:String,selector:String,now:Long)=
    last===turn && actor==bot && plannerFor(provider,selector)!=null && now-at in 0L until SetupTicket.TTL

  // Only answer preferences can be rebound after the original chat is loaded
  // again. Preserve the actual asker and original expiry, never an app or draft.
  fun answerCopy(last:JSONObject):TurnQuestion?{
    if(message!=null || limit?.app!=null || words.length>1200 ||
      turn.optString("recordId").isBlank() || last.opt("recordId")!=turn.opt("recordId") ||
      last.opt("prompt")!=turn.opt("prompt") || last.opt("text")!=question)return null
    return TurnQuestion(last,owner,actor,model,at,goal,question,null,configured,additions,TaskHelp.Limit(),spoken)
  }

  val words get()=(listOf(goal)+additions).joinToString("\n")
  // Direct questions do not create an answer-model snapshot. Give that
  // model the user's original words when a response completes the question.
  fun answerPrompt(forProvider:String,plan:GoalPlan,reply:String,picked:Boolean):String{
    if(message!=null || !(picked || plan.continues) || context(forProvider)==null ||
      plan.steps.singleOrNull()?.tool!="chat")return reply
    val combined=if(picked)words+"\n\n用户已完成选择或填写补充，请按以下最新答复直接完成原请求，不再重复询问同一项。\n"+reply
      else guidedPrompt(words,reply)
    return combined.takeIf{it.length<=8000}?:reply
  }
  // Ask choices can be narrower than the original task. They must not
  // become permission to resume a public search.
  fun research(forProvider:String,reply:String):PublicSearch.Sources?{
    if(message!=null || limit!=null || context(forProvider)==null)return null
    return PublicSearch.parallel(reply)?:PublicSearch.clarified(goal,additions+reply)
  }
  fun continuation(forProvider:String,plan:GoalPlan,reply:String):String{
    if(!plan.continues || message!=null || context(forProvider)==null)return reply
    research(forProvider,reply)?.continuedPrompt(plan)?.let{return it}
    if(plan.steps.any{it.tool !in GoalPlan.phoneTools} || PublicSearch.parallel(goal)!=null)return reply
    return guidedPrompt(words,reply).takeIf{it.length<=8000}?:reply
  }

  // Keep the user's own answers only. Don't carry a prior permission,
  // selection, app transcript or proposed tool call into a new question.
  fun further(next:JSONObject,forProvider:String,now:Long,reply:String,ask:String,
               restriction:TaskHelp.Limit?=limit,voice:String="",nextAppSlot:Boolean=false,nextApp:AppContinuation?=null):TurnQuestion?{
    if(message!=null || context(forProvider)==null || additions.size>=3 ||
      words.length+reply.length+1>1200)return null
    val heard=listOf(spoken,voice).filter{it.isNotBlank()}.joinToString("\n")
    return TurnQuestion(next,owner,actor,model,now,goal,ask,null,configured,additions+reply,restriction,heard,nextAppSlot,nextApp)
  }
  fun context(forProvider:String):JSONObject? {
    if(forProvider!=model || words.length>1200)return null
    return JSONObject().put("request",goal).apply{
      if(additions.isNotEmpty())put("answers",org.json.JSONArray(additions))
      if(message!=null)put("pendingMessage",message.hint()) else put("question",question.take(220))
    }
  }
}
