package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** Evidence that this invocation resolved a single, explicitly named launcher.
 * Kept with the short-lived UI ticket, never serialized into a chat or skill.
 * This only permits asking for focus. ToolApproval still decides at dispatch. */
internal class WakeAppLaunch private constructor(
  private val command:JSONObject,val packageId:String,val title:String
){
  fun matches(action:JSONObject)=command===action && action.optString("kind")=="visibleApp" &&
    action.optString("value")==packageId && !action.optBoolean("manual") && !action.optBoolean("sent")
  fun receipt(english:Boolean)=if(english)"Asked Android to open $title." else "已请求系统打开 $title"

  companion object {
    fun bind(plan:GoalPlan,prompt:String,action:JSONObject?):WakeAppLaunch?{
      val step=plan.steps.singleOrNull()?:return null
      if(action==null || step.target.isBlank() || !prompt.contains(step.target,true) || plan.continues ||
        plan.tail!=null || step.surface !in setOf("","visible","auto") ||
        step!=GoalStep("open",step.target,surface=step.surface))return null
      val id=action.optString("value")
      if(!id.matches(Regex("""[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+""")))return null
      return WakeAppLaunch(action,id,step.target).takeIf{it.matches(action)}
    }
  }
}

/** One independent invocation owns one conversation. Android can reuse the
 * session and its views even after hide. Only live work or a live decision
 * may claim a new window. Opening the microphone never creates a DB row. */
internal class WakeConversation {
  data class Target(val chat:String,val bot:String,val profile:String)
  class Window(val bot:String,val resumed:Boolean,internal var target:Target){
    internal var attached=resumed
  }
  enum class Route { NEW, CONTINUE, CHANGED }
  enum class Start { ACCEPTED, NO_MODEL, CHANGED }

  private var visible:Window?=null

  // Voice receipts stay restricted on disk. Keep only projected Q/A for this
  // exact window and contiguous turn sequence. No ticket, event or SDK state.
  private var dialogue=JSONArray()
  private var previous=""
  private var owner:WakeGoal.Owner?=null
  fun forget(){
    dialogue=JSONArray()
    previous=""
    owner=null
  }
  fun history(window:Window,current:WakeGoal.Owner,last:String):JSONArray? {
    if(window!==visible || !window.attached || window.target.chat!=current.chat ||
       window.target.profile!=current.profile || owner!=current || last.isBlank() || last!=previous)return null
    return JSONArray(dialogue.toString())
  }
  fun answered(window:Window,current:WakeGoal.Owner,last:String,record:String,answer:RecentDialogue?) {
    if(window!==visible)return
    val pair=answer?.read(current.profile)?.takeIf{it.length()==1}?.getJSONObject(0)
    if(pair==null || record.isBlank() || !window.attached || window.target.chat!=current.chat ||
       window.target.profile!=current.profile)return forget()
    if(history(window,current,last)==null)forget()
    dialogue.put(pair)
    while(dialogue.length()>16 || MemoryShelf.bytes(dialogue.toString())>24_000)dialogue.remove(0)
    previous=record
    owner=current
  }

  fun owns(target:Target)=target.chat.isNotEmpty() && visible?.let{it.attached && it.target==target}==true

  fun show(preferred:String,current:Target,held:Boolean):Window {
    forget()
    return Window(if(held)current.bot else preferred,held,current).also{visible=it}
  }

  fun current(window:Window,target:Target)=visible===window && window.target==target

  fun route(window:Window,target:Target,bot:String,held:Boolean):Route {
    if(!current(window,target))return Route.CHANGED
    if(owns(target) && target.bot==bot)return Route.CONTINUE
    // Work or a review can arrive after the microphone was opened.
    if(held)return Route.CHANGED
    return Route.NEW
  }

  fun bound(window:Window,target:Target){
    check(visible===window)
    if(window.target!=target)forget()
    window.target=target
    window.attached=true
  }

  fun release(window:Window){
    if(visible!==window)return
    visible=null
    forget()
  }
}

/** A writing preference can stay in the chat while a new invocation listens.
 * Keep a text-only anchor, never a chat, a screen ticket or a live callback. */
internal class WakePreference private constructor(
  val chat:String,private val scope:String,val help:TaskHelp,private val anchor:TurnQuestion
){
  @Volatile var inChatOnly=false
    private set

  fun leaveInChat(current:String,explicitReview:Boolean,busy:Boolean):Boolean {
    if(current!=chat || explicitReview || busy || inChatOnly)return false
    inChatOnly=true
    return true
  }

  fun resume(current:String,stamp:String,last:JSONObject,provider:String,bot:String,selector:String,now:Long):TurnQuestion? {
    if(!inChatOnly || current!=chat || stamp!=scope || !plain(last))return null
    return anchor.answerCopy(last)?.takeIf{it.current(last,provider,bot,selector,now)}
  }

  companion object {
    private fun plain(turn:JSONObject)=turn.opt("receipt")==true && turn.opt("completed")==false &&
      turn.optJSONArray("calls")?.length()==0 && turn.optString("file").isEmpty() &&
      listOf("action","device","draft","task","webResult","privateResult","error","batch","originalPrompt").none(turn::has)
    fun create(chat:String,stamp:String,turn:JSONObject,help:TaskHelp,owner:TurnQuestion):WakePreference?{
      if(!help.answerOnly || help.retry || chat.isBlank() || stamp.isBlank() || !plain(turn) ||
        turn.opt("text")!=help.title || turn.optString("prompt").isBlank())return null
      val copy=JSONObject().put("recordId",turn.opt("recordId")).put("prompt",turn.opt("prompt")).put("text",help.title)
      return WakePreference(chat,stamp,help,owner.answerCopy(copy)?:return null)
    }
  }
}
