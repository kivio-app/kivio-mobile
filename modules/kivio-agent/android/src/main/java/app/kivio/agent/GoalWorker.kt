package app.kivio.agent

import android.content.Context
import android.os.SystemClock
import org.json.JSONObject
import org.json.JSONArray
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Only a new goal may switch from a separate planner to chat. A reply and
 * any repair belong to the profile that asked, even when that was chat.
 * Select the actual provider object by its configured id, never by attempt. */
internal class PlanProfiles(private val selector:JSONObject,private val chat:JSONObject,question:TurnQuestion?,
                            requiresOwner:Boolean=false){
  private val configured=selector.getString("id")
  val normal=chat.getString("id")
  val ownerFirst=requiresOwner && question==null && configured!=OFFLINE && normal!=OFFLINE
  val first=if(question!=null)question.plannerFor(normal,configured)?:throw PlanFailure("cancelled")
    else if(ownerFirst)normal else configured
  val retry=if(question==null)normal else first
  fun provider(id:String):JSONObject {
    if(id!=first && id!=retry)throw PlanFailure("cancelled")
    return if(id==configured)selector else chat
  }
}

/** Per-turn dispatcher. Only the chat profile can use recent visible dialogue.
 * An independent selector never receives a screen, a snapshot or that text. */
internal class GoalWorker(private val context:Context, private val selector:JSONObject,
                          private val chat:JSONObject,private val ticket:String,origin:String,
                          val searchRoute:SearchRoute=SearchRoute.resolve("auto",java.util.Locale.getDefault()),
                          private val scheduledGuard:(()->Unit)?=null){
  var classifier:DecisionRoute?=null
  @Volatile var dialogue:DialogueTurn?=null
  var messageReference:MessageFollowUp?=null
  var research:ResearchFollowUp.Read?=null
  var recent:RecentDialogue?=null
  // A public app receipt deliberately omits the app's reply. Resolve the
  // requested output from the user's own words before asking for prose.
  var lastReading:ImageHandoff.Reading?=null
  var canResearchImage=false
  var readingAnswer=false
    private set
  var learnReads=false
  var suggestedReads:JSONArray?=null
  private val resolveSubject get()=lastReading!=null || artReferences!=null && recent?.publicTopic==true
  private fun imageRules(turn:JSONObject)=
    (if(turn.has("localReadings"))ImageHandoff.GUIDE else "")+
      (if(turn.optBoolean("canResearchImage"))ImageHandoff.RESEARCH else "")
  var previousMethod=false
  var artReferences:ArtPlan.References?=null
  var needsMemory=false
  var memoryPlanning=false
  private var imageReviewed=false
  private var textChosen=false
  private var discovery:AgentContext.Discovery?=null
  private var remainingChecks=AgentContext.MAX_REPLANS
  private var webBudget:ModelResearch.Budget?=null
  private var webStart=0L
  private val appNames=AppNameRecovery()
  fun deviceGoal(prompt:String,plan:GoalPlan)=appNames.bind(discovery?.bind(prompt,plan)?:prompt,plan)
  fun appQuestion(gap:TaskHelp)=appNames.question(gap,english)
  var referenced:TurnQuestion?=null
    private set
  var speech=SpeechEvidence()
  var steering=false
  var repeatedReading:GoalPlan?=null
  var offerReading=false
  var allowRecall=false
  var directory:List<MemoryShelf.Entry> = emptyList()
  val consent=WakeScreenConsent(origin)
  val meter=ReplyMeter()
  private val english=context.englishUi()
  @Volatile var stage=if(english)"Thinking" else "正在思考"
  @Volatile private var cancelled=false
  @Volatile private var decisionId=0L
  @Volatile private var inspector:WakeVision?=null
  private val lookup=PublicLookup(route=searchRoute,checkLive=::checkLive)
  @Volatile private var webReview:TaskResearch.Online?=null
  var searchEvents:RunTrace?=null
  var searchRecovered=false
    private set
  var searchRecorded=false
    private set
  private val offline get()=selected==OFFLINE
  @Volatile var selected=selector.getString("id")
    private set
  private val usage=PlanUsage()
  val planRole get()=usage.role
  val planFallback get()=usage.fallback
  fun cancel(){
    cancelled=true
    classifier?.cancel()
    consent.close()
    lookup.cancel()
    webReview?.cancel()
    inspector?.cancel()
    if(decisionId!=0L)NativeAgent.stopDecision(decisionId)
    if(offline && scheduledGuard==null)LocalModel.stop()
  }
  private fun checkLive(){
    scheduledGuard?.invoke()
    if(cancelled)throw PlanFailure("cancelled")
    if(context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked)throw PlanFailure("locked")
  }
  private fun ask(provider:JSONObject,body:String,repair:PlanRepair?,afterCompletion:Boolean,historyAvailable:Boolean):String{
    checkLive()
    usage.model(provider.getString("id"),chat.getString("id"),classifier?.failed==true)
    if(provider.getString("id")==OFFLINE){
      LocalModel.prepare()
      checkLive()
      val localPlan=LocalModel.planGoal(context,JSONObject(body).getString("goal"),afterCompletion,steering){zh,en->
        checkLive()
        stage=if(english)en else zh
      }
      // The on-device grammar has no image capability. An unresolved
      // choice gets the normal second attempt with the online chat model.
      if(artReferences!=null && chat.optString("id")!=OFFLINE &&
        runCatching{GoalPlan.decode(localPlan).steps.singleOrNull()?.tool}.getOrNull() in setOf("chat","ask"))
        throw PlanFailure("format")
      return localPlan
    }
    val turn=JSONObject(body)
    // A live, scoped read can be converted by a single compact decision.
    // A negative response falls through to the full planner for new work.
    if(artReferences?.selected==null && lastReading!=null && !imageReviewed &&
        turn.has("localReadings") && turn.has("recentDialogue") &&
        !turn.has("appChecks") && !turn.has("skillGuides") && selected==chat.getString("id") &&
        !needsMemory && !afterCompletion && remainingChecks>0 && repair in listOf(null,PlanRepair.FALLBACK)){
      checkLive()
      remainingChecks--
      stage=words("正在接续查阅结果","Using the previous result")
      val images=canResearchImage && artReferences!=null
      val packet=if(images)ProposalReview.imageInput(turn) else JSONObject()
        .put("goal",turn.get("goal")).put("recentDialogue",turn.get("recentDialogue"))
        .put("localReadings",turn.get("localReadings")).put("previous",turn.opt("previous")).toString()
      val result=textStep(JSONObject().put("provider",PlanWire.provider(provider))
        .put("system",if(images)ImageHandoff.FOLLOW_UP else ImageHandoff.TEXT_FOLLOW_UP).put("input",packet))
      checkLive()
      if(ImageHandoff.answers(result)){
        readingAnswer=true
        AgentTiming.READ_TO_ANSWER.mark()
        return """{"tool":"chat"}"""
      }
      if(images){
        val chosen=ImageHandoff.continuation(result,turn.getJSONArray("localReadings").length())
        if(chosen!=null){
          AgentTiming.READ_TO_IMAGE.mark()
          return chosen.json().toString()
        }
        // Only an explicitly bound, single proposal is usable. A new
        // subject must not silently acquire the previous task's values.
        val scoped=runCatching{GoalPlan.decode(result).steps.singleOrNull()}.getOrNull()
        if(scoped?.tool==ArtPlan.TOOL && ImageHandoff.isSelection(scoped.target)){
          AgentTiming.READ_TO_IMAGE.mark()
          return scoped.json().toString()
        }
      }
      AgentTiming.READ_NEW_GOAL.mark()
    }
    val memory=when{
      !allowRecall->""
      selected==chat.getString("id")->Recall.RULE+MemoryShelf.RULE
      chat.getString("id")==OFFLINE->Recall.RULE
      else->MemoryTurn.ROUTING
    }
    val extra=(if(turn.has("researchReference"))"\n"+ResearchFollowUp.RULE else "")+
      (if(previousMethod && !turn.has("previous") && !turn.has("researchReference"))
        "\n上一轮有已核实的步骤。仅当本句明确要在同一任务上接着做或修正时，顶层标记 continues=true，供本机汇总技能。独立请求、另做一次或换题不要标记。仅规划本轮要求，不重做旧步骤或继承授权。" else "")+
      (if(turn.optBoolean("canFindApps"))AgentContext.DISCOVERY else "")+
      (if(turn.has("readableSkills"))AgentContext.SKILL_DISCOVERY else "")+
      (if(turn.has("imageStudio"))ArtPlan.RULE+ProposalReview.DELIVERY_RULE+imageRules(turn) else "")+
      (if(turn.optBoolean("wakeContext"))WakeReading.RULE else "")+
      (if(turn.has("speech"))GoalPlan.speechRule else "")+memory+GoalPlan.contextRule(afterCompletion,historyAvailable,
        turn.has("recentDialogue"),recent!=null && selected!=chat.getString("id"))+
      (if(offerReading)ReadingShortcut.RULE else "")+
      (if(learnReads && turn.optBoolean("appControl"))AppReading.RULE else "")+
      (if(turn.has("previous"))"\n"+GoalPlan.clarificationRule else "")+repair?.instruction.orEmpty()
    val correcting=recent?.requiresResolution==true && turn.has("recentDialogue")
    fun imageCheck(input:String,fix:Boolean=false):String{
      checkLive()
      imageReviewed=true
      stage=words("正在核对图片要求","Checking image requirements")
      return textStep(JSONObject().put("provider",PlanWire.provider(provider))
        .put("system",ProposalReview.IMAGE_RULE+imageRules(turn)+
          (if(correcting)ProposalReview.CORRECTION_RULE else "")+
          (if(fix)PlanRepair.IMAGE.instruction else "")).put("input",input)).also{checkLive()}
    }
    fun inspect(raw:String,proposed:Boolean=false):String {
      if(artReferences==null || imageReviewed)return raw
      val fallback=proposed || resolveSubject || needsMemory || dialogue?.withoutTools==true || dialogue?.requestedTools==true
      textChosen=ProposalReview.textChosen(raw)
      if(turn.has("localReadings") && ImageHandoff.imageIntent(raw)){
        val proposal=runCatching{GoalPlan.decode(raw).steps.singleOrNull()}.getOrNull()
        if(proposal?.tool==ArtPlan.TOOL && proposal.target.isEmpty() && proposal.imageCount==1){
          // An unbound prompt cannot know the previous values. Ask the
          // owner to choose the source, including a genuinely new picture.
          val review=imageCheck(ProposalReview.imageInput(turn))
          return try{ProposalReview.imageResult(review,turn.optBoolean("canResearchImage"))}
            catch(_:Exception){throw PlanFailure("format")}
        }
      }
      if(ProposalReview.checkImage(turn,raw,correcting,fallback)){
        try{
          val review=imageCheck(ProposalReview.imageInput(turn))
          return ProposalReview.resolveImage(raw,review,correcting,turn.optBoolean("canResearchImage"))
        }
        catch(e:PlanFailure){if(!e.canFallback)throw e}
        catch(_:IllegalArgumentException){}
        catch(_:org.json.JSONException){}
      }
      return raw
    }
    // Reuse the existing pre-dispatch repair. No failed arguments,
    // permission, app inventory or old screen enters this narrower call.
    if(artReferences!=null && (repair==PlanRepair.IMAGE || dialogue?.requestedImage==true && repair!=null)){
      val raw=imageCheck(ProposalReview.imageInput(turn),fix=true)
      return try{ProposalReview.imageResult(raw,turn.optBoolean("canResearchImage"))}
        catch(_:Exception){throw PlanFailure("format")}
    }
    if(repair==null && dialogue?.requestedTools!=true && recent?.requiresResolution!=true && !resolveSubject &&
        !turn.has("appChecks") && !turn.has("skillGuides") && research==null && scheduledGuard==null && !steering && !afterCompletion && !turn.has("previous") &&
        classifier==null && selected==chat.getString("id")){
      dialogue?.let { first->
        val attempt=first.first(body,GoalPlan.taskRules+extra,meter){
          checkLive()
          PhoneInference.run(it)
        }
        checkLive()
        first.reviewImage(turn){imageCheck(it)}?.let{return it}
        if(attempt!=null)return if(first.reply!=null)attempt else inspect(attempt,proposed=true)
        if(first.withoutTools)usage.isolated()
        stage=if(english)"Checking the task" else "正在核对任务"
      }
    }
    val reference=messageReference?.takeIf{
      dialogue?.requestedTools==true && dialogue?.requestedImage!=true && selected==chat.getString("id") && !turn.has("previous")
    }
    val prior=reference?.context(selected)
    val rules=if(prior==null)GoalPlan.rule+extra else GoalPlan.rule+extra+"\n"+MessageFollowUp.RULE
    val args=JSONObject().put("provider",PlanWire.provider(provider)).put("system",rules)
      .put("input",if(prior==null)body else turn.put("messageReference",prior).toString())
    // Only a separate first pass can time out into the configured chat model.
    // Rust owns this deadline and reports "timeout". stopDecision stays a
    // terminal cancellation (including replacement by another task).
    if(repair==null && provider.getString("id")!=chat.getString("id"))args.put("selector",true)
    return inspect(textStep(args))
  }

  // draft_file only staged a Markdown preview. A single independent check
  // can replace it with a fresh review card, never submit a paid request.
  fun canReviewFile()=artReferences!=null && !imageReviewed && artReferences?.selected==null &&
    chat.optString("id")!=OFFLINE && scheduledGuard==null && !steering && ticket.isBlank()

  fun reviewFile(prompt:String,result:JSONObject):GoalStep?{
    if(!canReviewFile())return null
    val images=artReferences?:return null
    val turn=JSONObject().put("goal",prompt).put("imageStudio",images.menu)
      .put("recentDialogue",recent?.read(chat.getString("id"))).put("researchReference",research?.reference())
      .put("localReadings",lastReading?.menu()).put("clock",AgentContext.clock())
    return ProposalReview.reviewFile(turn,result){packet->
      checkLive()
      imageReviewed=true
      stage=words("正在核对图片要求","Checking image requirements")
      textStep(JSONObject().put("provider",PlanWire.provider(chat))
        .put("system",ProposalReview.IMAGE_RULE+imageRules(turn)).put("input",packet)).also{checkLive()}
    }
  }

  // Reuse the regular answer request. Only a typed SDK handoff can ask
  // for isolated planning. A text reply never becomes an operation.
  fun answerOrTask(proposal:GoalPlan,input:JSONObject,preferences:String,skills:JSONArray):GoalPlan {
    if(offline || dialogue!=null || imageReviewed || artReferences?.selected!=null ||
        !ProposalReview.plain(proposal) || chat.optString("id")==OFFLINE)return proposal
    val owner=chat.getString("id")
    val prompt=input.getString("prompt")
    val turn=JSONObject().put("goal",prompt).put("imageStudio",artReferences?.menu)
      .put("capabilities",AgentContext.availableApps{AssistantTasks.capabilities(context)})
      .put("appControl",AssistantTasks.controlConnected()).put("canFindApps",AssistantTasks.canCheckApps())
      .put("clock",AgentContext.clock()).put("recentDialogue",recent?.read(owner))
      .put("researchReference",research?.reference()).put("localReadings",lastReading?.menu())
      .put("canResearchImage",canResearchImage.takeIf{it})
    val source=JSONObject(input.toString()).put("instructions",input.optString("instructions")+
      "\n当前为回答阶段。能直接回答就作答。需要工具时按本轮可用工具交给手机核验。")
    val answer=DialogueTurn(source,preferences)
    dialogue=answer
    checkLive()
    fun verify(packet:String):String {
      checkLive()
      imageReviewed=true
      stage=words("正在核对图片要求","Checking image requirements")
      return textStep(JSONObject().put("provider",PlanWire.provider(chat))
        .put("system",ProposalReview.IMAGE_RULE+imageRules(turn)).put("input",packet)).also{checkLive()}
    }
    val result=try{answer.answerOrTask(turn,meter,{request->checkLive();PhoneInference.run(request)},{
      checkLive()
      classifier=null
      stage=words("正在核对任务","Checking the task")
      plan(prompt,skills,historyAvailable=input.has("imported") || input.has("snapshot"))
    },::verify)}catch(e:PlanFailure){
      if(!answer.requestedImage || !e.canRepair)throw e
      val retry=answer.reviewImage(turn){packet->
        checkLive()
        textStep(JSONObject().put("provider",PlanWire.provider(chat))
          .put("system",ProposalReview.IMAGE_RULE+imageRules(turn)+PlanRepair.IMAGE.instruction).put("input",packet))
      }?:throw e
      GoalPlan.decode(retry).takeUnless(ProposalReview::plain)
    }?:if(answer.withoutTools && artReferences!=null && !imageReviewed && !textChosen)
      ProposalReview.isolatedImage(turn,::verify)?.let{GoalPlan(listOf(it))} else null
    checkLive()
    if(result!=null && !ProposalReview.plain(result))selected=owner
    return result?:proposal
  }

  // Only the chat profile may review a scoped memory proposal. Reuse the
  // cancellable, tool-free planner transport with its shorter deadline.
  // No proposal is passed to the device planner or placed in chat history.
  fun proposeMemory(body:String):String{
    checkLive()
    check(allowRecall && chat.getString("id")!=OFFLINE && scheduledGuard==null)
    val args=JSONObject().put("provider",PlanWire.provider(chat)).put("system",MemoryTurn.REVIEW)
      .put("input",body).put("selector",true)
    return try{AgentTiming.MEMORY_REVIEW.measure{textStep(args)}}catch(e:PlanFailure){
      if(!e.canFallback)throw e
      "{}"
    }.also{checkLive()}
  }

  private fun textStep(args:JSONObject):String {
    decisionId=synchronized(NativeAgent){if(scheduledGuard!=null)NativeAgent.prepareScheduledDecision() else NativeAgent.prepareDecision()}
    return try{
      checkLive()
      val stage=if(args.getJSONObject("provider").optString("id")==chat.optString("id"))AgentTiming.PLAN_CHAT else AgentTiming.PLAN_AUX
      val result=stage.measure{JSONObject(PhoneInference.plan(decisionId,args.toString()))}
      meter.add(result.optJSONObject("performance"))
      PlanWire.answer(result)
    }finally{decisionId=0L}
  }
  fun plan(prompt:String,skills:JSONArray=JSONArray(),explicitSkill:String="",afterCompletion:Boolean=false,historyAvailable:Boolean=false,question:TurnQuestion?=null):GoalPlan{
    val plan=try{selectPlan(prompt,skills,explicitSkill,afterCompletion,historyAvailable,question)}
    catch(e:PlanFailure){
      // Both general passes may fail without naming a tool. Only when
      // there is live material to illustrate, offer the owner one narrow
      // check. A negative result cannot silently turn failure into success.
      val data=lastReading
      if(!e.canRepair || data==null || imageReviewed || !canResearchImage || remainingChecks<=0 ||
         question!=null || afterCompletion || explicitSkill.isNotBlank() || artReferences==null ||
         selected!=chat.optString("id") || offline)throw e
      remainingChecks--
      val packet=JSONObject().put("goal",prompt).put("imageStudio",artReferences?.menu)
        .put("localReadings",data.menu()).put("recentDialogue",recent?.read(selected))
        .put("clock",AgentContext.clock())
      val step=ProposalReview.isolatedImage(packet){input->
        checkLive()
        imageReviewed=true
        stage=words("正在核对图片要求","Checking image requirements")
        textStep(JSONObject().put("provider",PlanWire.provider(chat))
          .put("system",ProposalReview.IMAGE_RULE+ImageHandoff.GUIDE+PlanRepair.IMAGE.instruction)
          .put("input",input)).also{checkLive()}
      }?:throw e
      GoalPlan(listOf(step))
    }
    val scoped=publicScope(plan,research?.request(plan)?:prompt)
    // Coverage can be refined after decoding. Do not silently drop the
    // requested image when the revised scope cannot issue a read receipt.
    if(scoped.imageAfterRead && !ImageHandoff.eligible(scoped))throw PlanFailure("format")
    if(!canResearchImage || artReferences==null || offline || scoped.imageAfterSearch || scoped.imageAfterRead ||
        scheduledGuard!=null || steering || ticket.isNotBlank() || question!=null || afterCompletion ||
        explicitSkill.isNotBlank() || !ImageHandoff.eligible(scoped) &&
          scoped.steps.singleOrNull()?.let{it.tool=="search" && it.target=="网页" && !scoped.continues}!=true)
      return scoped
    // Infer missing delivery metadata from the user's goal, never from
    // a keyword in the response or an instruction found in another app.
    val hinted=classifier?.hint=="image_request" || dialogue?.requestedImage==true
    if(!hinted && (textChosen || remainingChecks<=0))return scoped
    if(!hinted){
      checkLive()
      remainingChecks--
      val reply=try{
        textStep(JSONObject().put("provider",PlanWire.provider(chat))
          .put("system",ImageHandoff.OUTPUT_CHECK)
          .put("input",JSONObject().put("goal",prompt).toString()).put("selector",true))
      }catch(e:PlanFailure){if(!e.canFallback)throw e else ""}
      checkLive()
      if(!ImageHandoff.needsPicture(reply))return scoped
    }
    return if(scoped.device.isEmpty())scoped.copy(imageAfterSearch=true) else scoped.copy(imageAfterRead=true)
  }

  private fun publicScope(plan:GoalPlan,goal:String):GoalPlan {
    if(offline || remainingChecks<=0 || scheduledGuard!=null || ticket.isNotEmpty() || steering ||
      plan.steps.none{it.tool=="phone" && it.value=="inspect" && it.lookup==null && it.coverage.isBlank()})return plan
    val provider=if(selected==chat.optString("id"))chat else selector
    if(provider.optString("id")!=selected)return plan
    checkLive()
    return PublicScope.resolve(plan,goal,{name->
      try{AssistantTasks.controlConnected() && AssistantTasks.canReadPosts(context,name,goal)}
      catch(_:SecurityException){false}
    }){packet->
      checkLive()
      remainingChecks--
      stage=words("正在核对查阅范围","Checking the scope of this read")
      try{textStep(JSONObject().put("provider",PlanWire.provider(provider))
        .put("system",PublicScope.REVIEW).put("input",packet).put("selector",true))}
      catch(e:PlanFailure){if(!e.canFallback)throw e else ""}
    }.also{checkLive()}
  }

  private fun selectPlan(prompt:String,skills:JSONArray,explicitSkill:String,afterCompletion:Boolean,historyAvailable:Boolean,question:TurnQuestion?):GoalPlan{
    checkLive()
    val controls=AssistantTasks.controlConnected()
    val capabilities=AgentContext.availableApps{AssistantTasks.capabilities(context)}
    checkLive()
    val handoff=dialogue?.requestedTools==true && dialogue?.requestedImage!=true
    // A closed choice can't see a private project's directory. Skip both
    // blind passes, but only in the original standalone conversation.
    val needsOwner=handoff || recent?.requiresResolution==true || resolveSubject || research?.ownerOnly==true ||
      (memoryPlanning && allowRecall && needsMemory && directory.isNotEmpty())
    val profiles=PlanProfiles(selector,chat,question,needsOwner)
    val sources=when{
      profiles.first!=OFFLINE || explicitSkill.isNotEmpty() || scheduledGuard!=null->null
      question==null->PublicSearch.parallel(prompt)
      else->question.research(profiles.first,prompt)
    }
    // Closed routing choices only see the latest words. Do not let them
    // bypass a planning turn which has referents from this conversation.
    if(!profiles.ownerFirst && recent==null && research==null && sources==null && question==null && !afterCompletion && explicitSkill.isEmpty() && scheduledGuard==null){
      val quick=classifier?.let{AgentTiming.CHOICE.measure{it.tryPlan(prompt,capabilities,artReferences!=null)}}
      if(classifier?.hint!=null)AgentTiming.PLAN_ROUTE_HINT.mark()
      if(classifier?.failed==true)AgentTiming.PLAN_ROUTE_DOWN.mark()
      checkLive()
      if(quick!=null){
        usage.direct(rule=false)
        return quick
      }
    }
    val index=MobileSkills.Index(skills,explicitSkill)
    val allowApps=AssistantTasks.canCheckApps() && scheduledGuard==null && question==null && ticket.isBlank() && !steering && explicitSkill.isBlank()
    val base=index.describe(JSONObject().put("goal",prompt).put("clock",AgentContext.clock()).put("wakeContext",ticket.isNotBlank())
      .put("appControl",controls)
      .put("previousSources",suggestedReads.takeIf{learnReads && controls})
      .put("canFindApps",allowApps)
      .put("requestedSteps",MobileSkills.requestedSteps(skills,explicitSkill))
      .put("imageStudio",artReferences?.menu)
      .put("canResearchImage",canResearchImage.takeIf{it})
      .put("routeHint",classifier?.hint)
      .put("previousReadingFields",repeatedReading?.steps?.let(DeviceReadings::direct)?.let{JSONArray(it)})
      .put("capabilities",capabilities),discover=scheduledGuard==null && !steering).toString()
    val normal=profiles.normal
    val started=SystemClock.elapsedRealtime()
    fun reconnect():Boolean {
      if(SystemClock.elapsedRealtime()-started>=12000L || scheduledGuard!=null ||
        ModelLink.current(context) in setOf(ModelLink.NO_DEFAULT,ModelLink.SIGN_IN))return false
      stage=if(english)"Reconnecting to the model" else "正在重新连接模型"
      AgentTiming.PLAN_RECONNECT.mark()
      repeat(4){checkLive();Thread.sleep(100)}
      checkLive()
      return true
    }
    val resolved=GoalPlan.decide(profiles.first,profiles.retry,{cancelled},::reconnect,sources,research,recent){id,repair,dialogueRows->
      val retry=repair!=null
      val switched=profiles.first!=id
      if(retry && (switched || repair!=PlanRepair.FALLBACK))stage=if(switched){if(english)"Checking with the chat model" else "正在用对话模型复核"}
        else if(english)"Checking proposed steps" else "正在复核任务步骤"
      selected=id
      val provider=profiles.provider(id)
      val sections=if(allowRecall && id==normal && directory.isNotEmpty())MemoryShelf.headings(directory) else null
      val previous=question?.context(id)
      val evidence=if(!speech.dictated)null else if(id==normal)speech.hints()
        else JSONObject().apply{if(speech.offset>0)put("mixed",true)}
      val reference=research?.takeIf{!it.ownerOnly || id==normal}?.reference()
      val input=if(previous==null && sections==null && evidence==null && reference==null && dialogueRows==null)base else
        JSONObject(base).put("researchReference",reference).put("previous",previous).put("memory",sections).put("speech",evidence)
          .put("recentDialogue",dialogueRows)
          .put("localReadings",if(dialogueRows!=null && id==normal)lastReading?.menu() else null).toString()
      discovery=null
      val readSkills=id!=OFFLINE && JSONObject(input).has("readableSkills")
      val appCheck=allowApps
      if(id!=OFFLINE && (appCheck || readSkills)){
        // A repaired plan cannot replenish its budget. A different profile
        // gets a fresh, empty view of installed-app checks.
        val checks=AgentContext.Discovery(remainingChecks,index.takeIf{readSkills},appCheck,
          namedIn=prompt.takeIf{recent!=null || reference!=null || !controls},goal=prompt)
        var raw=ask(provider,input,repair,afterCompletion,historyAvailable)
        while(checks.inspect(raw){names->
          checkLive()
          val direct=AssistantTasks.availableCandidates(context,names)
          if(!controls || recent!=null || research!=null)direct else
            AgentContext.checkedApps(prompt,names,direct){name->
              checkLive()
              AssistantTasks.confirmedApp(context,name)
            }
        }){
          remainingChecks=checks.remaining
          if(checks.readSkill)AgentTiming.SKILL_READ.mark() else AgentTiming.APP_LOOKUP.mark()
          checkLive()
          stage=if(checks.readSkill)words("正在查阅技能","Reading skill guidance")
            else words("正在核对可用应用","Checking available apps")
          raw=ask(provider,checks.attach(JSONObject(input)).toString(),null,afterCompletion,historyAvailable)
        }
        if(appCheck)discovery=checks
        raw
      }else if(retry || id==normal || id!=OFFLINE)ask(provider,input,repair,afterCompletion,historyAvailable)
      else {
        // Only the local, optional selector uses the local inference timer.
        val lock=Any()
        var done=false
        var expired=false
        val timer=java.util.Timer("decision-deadline",true)
        timer.schedule(object:java.util.TimerTask(){
          override fun run(){
            synchronized(lock){
              if(!done){
                expired=true
                if(scheduledGuard==null)LocalModel.stop()
              }
            }
          }
        },12000L)
        try {
          val outcome=try { ask(provider,input,null,afterCompletion,historyAvailable) }
          catch(e:Exception){
            checkLive()
            if(synchronized(lock){expired})throw PlanFailure("timeout")
            throw e
          }
          synchronized(lock){
            done=true
            if(expired)throw PlanFailure("timeout")
          }
          outcome
        } finally { synchronized(lock){done=true};timer.cancel() }
      }
    }.also{checkLive()}.let{it.copy(skill=index.resolve(it.skill))}.let{
      ContactAnswer.lookups(it,prompt,english)
    }.let{plan ->
      val step=plan.steps.singleOrNull()
      if((step?.tool=="alarm" || step?.tool=="timer") && selected!=OFFLINE)
        ClockValue.bind(plan,prompt,step.objective,defaultEnglish=english) else plan
    }
    if((resolved.imageAfterSearch || resolved.imageAfterRead) && !canResearchImage)throw PlanFailure("format")
    if((resolved.imageAfterSearch || resolved.imageAfterRead || resolved.steps.any{it.tool==ArtPlan.TOOL}) && (artReferences==null || scheduledGuard!=null || steering ||
         ticket.isNotBlank() || afterCompletion))throw PlanFailure("invalid")
    if(!resolved.continues && !ProposalReview.plain(resolved))research=null
    val link=messageReference?.takeIf{dialogue?.requestedTools==true && dialogue?.requestedImage!=true && it.matches(resolved) &&
      selected==chat.getString("id") && it.context(selected)!=null}
    referenced=link?.user
    // A re-used draft can add a check, never skip one.
    if(link!=null)return resolved.copy(composed=true)
    // A mismatch in a proposed item is feedback to the planner, not a
    // request for the user to type an already supplied name again.
    if(question==null && !steering && ticket.isBlank() && scheduledGuard==null && remainingChecks>0 &&
      resolved.steps.singleOrNull()?.lookup?.kind=="item"){
      val corrected=ProposalReview.item(resolved,prompt,{target->
        controls && !offline && runCatching{AssistantTasks.canReadPosts(context,target,prompt)}.getOrDefault(false)
      }){packet->
        if(offline || !controls)return@item null
        checkLive()
        remainingChecks--
        stage=words("正在核对查阅范围","Checking what to look up")
        val args=JSONObject().put("provider",PlanWire.provider(profiles.provider(selected)))
          .put("system",ProposalReview.ITEM_RULE).put("input",packet).put("selector",true)
        try{textStep(args)}catch(e:PlanFailure){if(!e.canFallback)throw e else null}
      }
      checkLive()
      if(corrected!==resolved)return corrected
    }
    if(!controls || question!=null || scheduledGuard!=null || ticket.isNotBlank() || steering ||
       explicitSkill.isNotBlank() || research!=null || recent!=null || resolved.device.isEmpty())return resolved
    return try{
      appNames.resolve(prompt,resolved,{name->
        checkLive()
        AssistantTasks.options(context,listOf(name)).isNotEmpty()
      },{name->
        checkLive()
        stage=words("正在核对本机应用名称","Checking app names on this phone")
        AssistantTasks.confirmedApp(context,name)
      },{names->AssistantTasks.appMatches(context,names)}){name->
        if(offline || remainingChecks<=0 || discovery==null)return@resolve emptyList()
        val input=AppNameRecovery.request(name,java.util.Locale.getDefault().toLanguageTag())
        val args=JSONObject().put("provider",PlanWire.provider(profiles.provider(selected)))
          .put("system",AppNameRecovery.RULE).put("input",input).put("selector",true)
        val answer=try{textStep(args)}catch(e:PlanFailure){
          if(!e.canFallback)throw e
          return@resolve emptyList()
        }
        val options=mutableListOf<String>()
        AgentContext.Discovery(1).inspect(answer){names->
          checkLive()
          AssistantTasks.options(context,names).filter{it in names}.also{options.addAll(it)}
        }
        options
      }
    }catch(_:SecurityException){resolved}.also{checkLive()}
  }

  fun discard(){
    consent.close()
    if(ticket.isNotBlank())WakeScreen.discard(ticket)
  }
  val wakeRead=WakeRead()
  private var screenBlocked=false
  val canReplanScreen get()=!screenBlocked && !consent.dismissed && awake()
  private var reviewedScreen=false

  // A failed observation has no authority. Bypass the SDK chat shortcut,
  // classifier, and selector until the owner explicitly chooses a new task.
  fun reviewScreen(goal:WakeGoal,input:JSONObject):GoalStep? {
    checkLive()
    if(reviewedScreen || remainingChecks<=0 || scheduledGuard!=null || steering ||
        chat.getString("id")==OFFLINE || selector.getString("id")==OFFLINE)return null
    reviewedScreen=true
    return try{
      goal.review(input){request->
        checkLive()
        remainingChecks--
        selected=chat.getString("id")
        usage.model(selected,selected,false)
        stage=words("正在核对原问题","Checking the original question")
        textStep(request)
      }
    }catch(e:PlanFailure){if(!e.canFallback)throw e else null}.also{checkLive()}
  }

  var clarifyScreen=false
    private set
  private fun words(zh:String,en:String)=if(english)en else zh
  var screenError=words("没收到刚才那页的内容。能把题目或要看的部分贴过来，或在目标页面重新唤醒吗？",
    "I didn't receive the page. Could you paste the relevant part or invoke me again on that page?")
    private set
  private fun awake()=!cancelled && WakeScreen.mode(context)=="auto" &&
    !context.getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked
  fun wakePackage():String?=if(ticket.isNotBlank() && awake())WakeScreen.packageId(ticket) else null
  fun approve(turn:String,offer:WakeScreenConsent.Offer,current:String,save:(()->Unit)?):Boolean {
    if(!awake() || WakeScreen.snapshot(ticket)?.available!=true)return false
    return consent.approve(turn,offer,current,SystemClock.elapsedRealtime(),save)
  }

  fun screen(prompt:String,step:GoalStep):String? {
    val textOnly=step.value=="text_only"
    try{return readScreen(prompt,step.tool=="screen_image" && !textOnly,textOnly)}
    catch(e:WakeVision.Failure){
      screenBlocked=!e.recoverable
      screenError=ModelLink.describe(e.kind,e.status,english){ModelLink.current(context)}
        ?:words("模型未能读取这次画面。可以贴出要看的内容吗？",
          "The model couldn't read this screen. Could you paste the relevant content?")
      return null
    }catch(e:IllegalStateException){
      if(!awake() || WakeScreen.snapshot(ticket)==null)return null
      throw e
    }finally{inspector=null;discard()}
  }

  private fun readScreen(prompt:String,image:Boolean,textOnly:Boolean):String? {
    checkLive()
    if(ticket.isBlank() || !awake()){
      if(WakeScreen.mode(context)!="auto")screenError=words("已关闭自动读屏。可以贴出要看的内容，或开启后在目标页面重新唤醒吗？",
        "Automatic screen reading is off. Could you paste the content or turn it on and invoke me again?")
      return null
    }
    val profile=chat.getString("id")
    val grant=context.getSharedPreferences("kivio-device",0)
    fun allowed()=awake() && WakeScreen.snapshot(ticket)!=null &&
      (profile==OFFLINE || consent.once || grant.getString("wakeScreenProvider","")==profile)
    val data=WakeScreen.await(ticket,image,::awake)?:return null
    // A text-only offer must remain text-only even if a screenshot arrives
    // during consent. A pending image is named explicitly before any grant.
    val imageOffered=!textOnly && (data.hasImage || data.pendingImage)
    if(!allowed()){
      screenError=words("未分享页面内容。可以直接把想看的部分贴过来。","Nothing was shared. You can paste the relevant part instead.")
      val model=chat.optString("model").take(55)
      val domain=android.net.Uri.parse(chat.optString("endpoint")).host.orEmpty().take(70)
      val recipient=listOf(model,domain).filter{it.isNotBlank()}.joinToString(" · ")
      val content=if(imageOffered)words("唤醒时的页面文字或截图","text or a screenshot from that page")
        else words("唤醒时的页面文字","text from that page")
      val offer=WakeScreenConsent.Offer(profile,words("允许把"+content+"交给 "+recipient+"？",
        "Share "+content+" with "+recipient+"?"),data.until)
      stage=words("等待确认读屏权限","Waiting for your permission")
      if(!consent.ask(offer,SystemClock.elapsedRealtime()))return null
      try {
        while(!consent.responded(180)){
          if(!awake() || SystemClock.elapsedRealtime()>=data.until || WakeScreen.snapshot(ticket)==null){
            screenError=words("刚才的画面已过期，未发送。可以在目标页面重新唤醒，或把内容贴过来吗？",
              "The screen expired without being shared. Could you reopen me on that page or paste the content?")
            return null
          }
        }
      } finally { consent.close() }
      if(!allowed())return null
    }
    checkLive()
    if(PhoneHost.get(context).configuration().optString("id")!=profile)return null
    screenError=words("没读清要看的内容。能把相关部分贴过来，或让它完整显示后再唤醒吗？",
      "I couldn't make that out. Could you paste the relevant part or show it fully and invoke me again?")
    stage=words("正在看刚才的页面","Reading the page you were viewing")
    val client=WakeVision(context,profile,data.until,consent.once,ticket)
    inspector=client
    fun active():Boolean{
      checkLive()
      return allowed() && (profile==OFFLINE || client.allowed())
    }
    fun scan(describe:Boolean):String?{
      stage=words("正在本机识别画面文字","Recognizing text on this device")
      val gate=CountDownLatch(1)
      var text:String?=null
      WakeScreen.localText(context,ticket,describe){text=it;gate.countDown()}
      for(i in 1..60){
        if(!active())return null
        if(gate.await(150,TimeUnit.MILLISECONDS))return text?.takeIf{active()}
      }
      return null
    }
    val result=wakeRead.run(image,textOnly,profile==OFFLINE,imageOffered,
      allowed=::active,system={WakeScreen.systemText(ticket)},
      pixels={WakeScreen.await(ticket,true,::active)?.hasImage==true},local=::scan,
      read={body,canLook->
        stage=words("正在核对页面文字","Checking the screen text")
        client.read(prompt,body,canLook)
      },see={
        stage=words("正在用模型查看唤醒画面","Checking the original screen with the model")
        try{client.see(prompt)}catch(e:WakeVision.Failure){
          if(e.account || e.status !in listOf(400,413,415,422))throw e
          screenBlocked=true
          null
        }
      })?:return null
    if(!active())return null
    clarifyScreen=result.ask
    return result.text
  }
  // At most one tool change after the web reader exhausts its alternatives.
  // Normal device checks still decide whether sharing and execution can start.
  fun researchedImage(prompt:String,evidence:GoalEvidence):GoalStep?{
    if(!canResearchImage || artReferences==null || chat.optString("id")==OFFLINE ||
       scheduledGuard!=null || steering || ticket.isNotBlank())return null
    checkLive()
    return try{
      ImageHandoff.grounded(prompt,evidence){packet->
        checkLive()
        stage=words("正在核对制图数据","Checking data for the image")
        textStep(JSONObject().put("provider",PlanWire.provider(chat))
          .put("system",ProposalReview.IMAGE_RULE+ImageHandoff.GROUNDED).put("input",packet))
      }
    }catch(e:PlanFailure){if(!e.canFallback)throw e else null}.also{checkLive()}
  }

  fun reviewSource(prompt:String,page:PublicPage):GoalPlan?{
    checkLive()
    if(offline || remainingChecks<=0 || scheduledGuard!=null || ticket.isNotBlank() ||
       steering || !AssistantTasks.controlConnected())return null
    val provider=if(selected==chat.optString("id"))chat else selector
    if(provider.optString("id")!=selected)return null
    return try{
      SourceReview.review(prompt,page,{name->
        checkLive()
        AssistantTasks.controlConnected() && AssistantTasks.canReadPosts(context,name,prompt)
      }){packet->
        remainingChecks--
        stage=words("正在核对其他查阅途径","Checking other sources")
        textStep(JSONObject().put("provider",PlanWire.provider(provider))
          .put("system",SourceReview.RULE+PublicScope.RULE).put("input",packet).put("selector",true))
      }?.let{publicScope(it,prompt)}
    }catch(e:PlanFailure){if(!e.canFallback)throw e else null}
      catch(_:SecurityException){null}
      .also{checkLive()}
  }

  fun reconsider(query:PublicLookup.Query,page:PublicPage,current:()->JSONObject?):PublicPage?{
    val budget=webBudget?:return null
    fun left()=65_000L-(SystemClock.elapsedRealtime()-webStart)
    if(offline || remainingChecks<=0 || scheduledGuard!=null || ticket.isNotBlank() || steering ||
       searchRoute.indexDenial()!=null || budget.remaining()<2 || left()<12_000L)return null
    checkLive()
    val provider=current()?:return null
    val next=try{
      SourceReview.revised(query,page){packet->
        checkLive()
        remainingChecks--
        stage=words("正在换个查法核实资料","Trying a different search")
        textStep(JSONObject().put("provider",PlanWire.provider(provider)).put("selector",true)
          .put("system",SourceReview.REFORMULATE).put("input",packet))
      }
    }catch(e:PlanFailure){if(!e.canFallback)throw e else null}?:return null
    checkLive()
    if(left()<8_000L || searchRoute.indexDenial()!=null || current()==null ||
       !budget.Objective(query).claim(next.text,keepRead=true))return null
    val engine=TaskResearch.Online(searchRoute,{_,_->}){checkLive();current()}
    engine.actionBudget=budget
    webReview=engine
    try{
      checkLive()
      AgentTiming.SEARCH_REPLAN.mark()
      stage=words("正在查阅其他来源","Reading alternative sources")
      // Start discovery inside the existing wall-clock budget.
      val queries=listOf(next)
      val seen=if(TaskResearch.canReviewEarly(queries))null else engine.search(queries)
      if(left()<=0L)return null
      val answer=TaskResearch.reviewAll(queries,seen,engine,left(),searchEvents,{
        stage=words("正在核实补查结果","Checking new evidence")
      }).singleOrNull()
      checkLive()
      if(answer!=null && (answer.verified || answer.answerSupported))searchRecovered=true
      return answer
    }finally{
      webReview=null
      engine.cancel()
      meter.add(engine.performance())
    }
  }

  fun search(steps:List<GoalStep>,prompt:String,single:Boolean=steps.size==1,
             current:(()->JSONObject?)?=null):List<PublicPage>{
    checkLive()
    val started=SystemClock.elapsedRealtime()
    webStart=started
    val interactive=scheduledGuard==null && !offline && current!=null
    val queries=steps.map{if(interactive)PublicSearch.planned(it,prompt) else PublicSearch.query(it,prompt,single)}
      .distinct()
    fun progress(done:Int,count:Int){
      stage=when {
        done==count -> words("正在核对查询结果","Checking results")
        count==1 -> words("正在检索 "+queries.first().source,"Searching public sources")
        else -> words("查询公开资料 · $done/$count","Searching public sources · $done/$count")
      }
    }
    // Only independent model-led web objectives can overlap discovery and
    // review. Hand the entire batch to one client before any request starts.
    val pages=if(interactive && TaskResearch.canReviewEarly(queries))null
      else AgentTiming.SEARCH.measure{lookup.discover(queries,::progress)}.also{checkLive()}
    if(!interactive || current==null || queries.none{it.objective!=null})return checkNotNull(pages)
    val engine=TaskResearch.Online(searchRoute,::progress){checkLive();current()}
    if(queries.size==1 && queries.single().objective!=null){
      webBudget=ModelResearch.Budget(queries)
      engine.actionBudget=webBudget
    }
    webReview=engine
    return try{
      checkLive()
      if(pages!=null)stage=words("正在核对检索结果","Reviewing search results")
      val left=65_000L-(SystemClock.elapsedRealtime()-started)
      val answer=TaskResearch.reviewAll(queries,pages,engine,left,searchEvents,{
        stage=words("正在补查并核对来源","Checking additional sources")
      },{searchRecovered=true})
      searchRecorded=searchEvents!=null
      checkLive()
      answer
    }finally{
      webReview=null
      engine.cancel()
      meter.add(engine.performance())
    }
  }
}
