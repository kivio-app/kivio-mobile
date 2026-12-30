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
  var ownerDialogue=false
  var allowRecovery=false
  var recoveredChat=false
    private set
  var proposedWeb=false
    private set
  var unplannedAnswer=false
    private set
  @Volatile var dialogue:DialogueTurn?=null
  var messageReference:MessageFollowUp?=null
  var research:ResearchFollowUp.Read?=null
  var conversation:TurnConversation?=null
  val recent get()=conversation?.recent
  // Available only for a new, explicit image proposal. Ordinary dialogue
  // always sees the host's transcript, independently of this expiring handle.
  var lastReading:ImageHandoff.Reading?=null
  var canResearchImage=false
  var learnReads=false
  var suggestedReads:JSONArray?=null
  private val resolveSubject get()=artReferences!=null && recent?.publicTopic==true
  private fun imageRules(turn:JSONObject)=
    (if(turn.has("localReadings"))ImageHandoff.GUIDE else "")+
      (if(turn.optBoolean("canResearchImage"))ImageHandoff.RESEARCH else "")
  var previousMethod=false
  var artReferences:ArtPlan.References?=null
  var needsMemory=false
  var memoryPlanning=false
  private var imageReviewed=false
  private var textChosen=false
  private var selectedDocument:PublicLookup.Query?=null
  private var discovery:AgentContext.Discovery?=null
  private var remainingChecks=AgentContext.MAX_REPLANS
  private val appNames=AppNameRecovery()
  fun deviceGoal(prompt:String,plan:GoalPlan)=appNames.bind(discovery?.bind(prompt,plan)?:prompt,plan)
  fun appQuestion(gap:TaskHelp)=appNames.question(gap,english)
  var textQuestion:String?=null
    private set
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
  fun visibleStage()=webReview?.activity?.label(english)?:stage
  var searchEvents:RunTrace?=null
  var revision:SearchRevision?=null
  var retained:SearchRevision?=null
  var searchRecovered=false
    private set
  var searchRecorded=false
    private set
  private val offline get()=selected==OFFLINE
  @Volatile var selected=selector.getString("id")
    private set
  var confirmedApp:String?=null
  fun resumeApp(pick:TaskHelp.Pick,pending:AppContinuation,label:String):GoalPlan?{
    checkLive()
    val owner=pick.owner
    if(!owner.appSlot || owner.pendingApp==null || pick.app!==pending || owner.message!=null ||
        owner.plannerFor(chat.getString("id"),selector.getString("id"))!=pending.provider)return null
    val plan=pending.bind(pending.provider,label){name,q->AssistantTasks.readApp(context,name,q)}?:return null
    checkLive()
    selected=pending.provider
    AgentTiming.APP_RESUMED.mark()
    return plan
  }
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
  private fun ask(provider:JSONObject,body:String,repair:PlanRepair?,afterCompletion:Boolean,historyAvailable:Boolean,
                  edit:WebTools.KeywordEdit?=null):String{
    checkLive()
    selectedDocument=null
    usage.model(provider.getString("id"),chat.getString("id"),classifier?.failed==true)
    if(provider.getString("id")==OFFLINE){
      LocalModel.prepare()
      checkLive()
      val followUp=historyAvailable && chat.optString("id")==OFFLINE && !afterCompletion && !steering &&
        !needsMemory && ticket.isEmpty() && scheduledGuard==null
      val localPlan=LocalModel.planGoal(context,JSONObject(body).getString("goal"),afterCompletion,steering,followUp){zh,en->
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
    val session=conversation?.takeIf{selected==chat.getString("id")}
    fun send(packet:JSONObject)=textStep(session?.plan(provider,packet,repair)?:packet)
    if(edit?.unscoped==true){
      // A query correction has a closed response shape even when the
      // original search came from ordinary dialogue with recent history.
      val packet=edit.question(turn).put("provider",PlanWire.provider(provider))
      val text=send(packet)
      checkLive()
      return edit.proposal(text).also{textChosen=true}
    }
    // No classifier, tool inventory or image re-decision for an explicit
    // public read. A request for broader capabilities uses the same repair
    // budget as all other plans and never carries partial arguments.
    if((!ownerDialogue || repair!=null || PublicSearch.requestedHost(turn.optString("goal"))!=null) &&
       (repair==null || repair==PlanRepair.WEB_QUERY || repair==PlanRepair.WEB_FORMAT) && !afterCompletion && scheduledGuard==null && !steering && ticket.isBlank() &&
        !needsMemory && artReferences?.selected==null && !resolveSubject &&
        dialogue?.requestedTools!=true && (research?.unresolved==true || !historyAvailable && recent==null)){
      WebTools.planning(turn,repair==PlanRepair.WEB_FORMAT)?.let{args->
        AgentTiming.PLAN_WEB.mark()
        proposedWeb=true
        if(edit!=null)edit.prepare(args)
        else if(repair!=null)args.put("system",args.getString("system")+repair.instruction)
        args.put("provider",PlanWire.provider(provider))
        if(selected!=chat.getString("id"))args.put("selector",true)
        val document=turn.optString("goal").takeIf{JSONObject(args.getString("input")).has("source_id")}
        val text=try{send(args)}catch(e:PlanFailure){
          if(repair==null && e.kind=="network")throw PlanFailure.InterruptedWeb()
          if(!e.canRepair)throw e
          AgentTiming.PLAN_WEB_FORMAT.mark()
          throw PlanRepair.Invalid(PlanRepair.WEB_FORMAT)
        }
        val raw=edit?.proposal(text)?:WebTools.proposal(text,turn.has("researchReference"),canResearchImage,document)
        checkLive()
        if(document!=null && edit==null && raw!=WebTools.HANDOFF)
          selectedDocument=PublicSearch.planned(GoalPlan.decode(raw).steps.single(),document)
        if(raw!=WebTools.HANDOFF)textChosen=!ImageHandoff.imageIntent(raw)
        return raw
      }
    }
    // A different profile may lack the original public reference. It
    // must not receive a broader task or the previous provider's input.
    if(repair==PlanRepair.WEB_FORMAT)throw PlanFailure("web_format")
    val memory=when{
      !allowRecall->""
      selected==chat.getString("id")->Recall.RULE+MemoryShelf.RULE
      chat.getString("id")==OFFLINE->Recall.RULE
      else->MemoryTurn.ROUTING
    }
    val extra=GoalPlan.extra(turn,repair,afterCompletion,historyAvailable,recent!=null && selected!=chat.getString("id"),
      previousMethod,if(turn.has("imageStudio"))ArtPlan.RULE+ProposalReview.DELIVERY_RULE+imageRules(turn) else "",
      memory,offerReading,learnReads)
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
      // The compact dialogue already selected a text-only public read.
      // Return the whole proposal to the ordinary decoder and scope checks.
      textChosen=proposed && dialogue?.proposedTextSearch==true
      if(textChosen)return raw
      textChosen=ProposalReview.textChosen(raw)
      if(artReferences==null || imageReviewed)return raw
      val fallback=proposed || resolveSubject || needsMemory || dialogue?.withoutTools==true || dialogue?.requestedTools==true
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
    val reconsider=ownerDialogue && dialogue?.canReconsider(repair)==true && !proposedWeb &&
      recent==null && research==null && !historyAvailable && !imageReviewed && !needsMemory
    if((repair==null || reconsider) && dialogue?.requestedTools!=true && recent?.requiresResolution!=true && !resolveSubject &&
        (ownerDialogue || !DialogueReply.needsPlan(turn)) &&
        !turn.has("appChecks") && !turn.has("skillGuides") && (research==null || ownerDialogue) &&
        scheduledGuard==null && !steering && !afterCompletion && !turn.has("previous") &&
        classifier==null && selected==chat.getString("id")){
      dialogue?.let { first->
        if(reconsider){
          // A format correction for JSON output conflicts with a streamed
          // answer. Supply the normal SDK tool definitions without that suffix.
          val rules=GoalPlan.taskRules+extra.removeSuffix(checkNotNull(repair).instruction)
          val result=first.reconsider(body,rules,meter,repair){
            checkLive()
            PhoneInference.run(it)
          }
          checkLive()
          return if(first.reply!=null)result else inspect(result,proposed=true)
        }
        val attempt=first.first(body,GoalPlan.taskRules+extra,meter,owner=ownerDialogue,
            reference=research?.takeIf{ownerDialogue && it.unresolved}){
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
    val args=GoalPlan.request(if(prior==null)body else turn.put("messageReference",prior).toString(),
      repair=repair,extra=if(prior==null)extra else extra+"\n"+MessageFollowUp.RULE,
      canRead=selected!=chat.getString("id"))
      .put("provider",PlanWire.provider(provider))
    // Only a separate first pass can time out into the configured chat model.
    // Rust owns this deadline and reports "timeout". stopDecision stays a
    // terminal cancellation (including replacement by another task).
    if(repair==null && provider.getString("id")!=chat.getString("id"))args.put("selector",true)
    if(turn.optJSONObject("researchReference")?.has("documents")==true)AgentTiming.SEARCH_REVISIT_OFFERED.mark()
    return inspect(send(args))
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
    val answer=DialogueTurn(source,preferences+research?.takeIf{it.unresolved}?.checkedContext().orEmpty())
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
    val owner=chat.getString("id")
    val reference=research
    val mayResolve=allowRecovery && question==null && !afterCompletion && explicitSkill.isBlank() &&
      !steering && scheduledGuard==null && ticket.isBlank() && !resolveSubject &&
      !needsMemory && artReferences?.selected==null && owner!=OFFLINE && selector.optString("id")!=OFFLINE &&
      recent?.requiresResolution!=true && recent?.publicTopic!=true && reference?.unrestricted!=false
    val clue=recent?.clue(owner)
    var checkedOnce=false
    fun recover(localOnly:Boolean=false,failure:PlanFailure?=null):GoalPlan?{
      if(!mayResolve || checkedOnce || localOnly && clue==null ||
          imageReviewed || dialogue?.reply!=null || referenced!=null)return null
      val history=recent?.read(owner)
      val prior=reference?.subject?:history?.optJSONObject(history.length()-1)?.optString("prompt")
      if(history!=null && (0 until history.length()).any{!PublicSearch.mayClarify(history.getJSONObject(it).optString("prompt"))})return null
      checkLive()
      val direct=failure?.let{ResolutionPolicy.unplannedAnswer(prompt,it,
        historyAvailable || prior!=null || clue!=null || reference!=null)}
      val resolved=direct?:ResolutionPolicy.recover(prompt,prior,clue){packet->
        // Resolving an already supplied public subject is local. Only
        // another model check consumes a discovery slot.
        if(localOnly || remainingChecks<=0)return@recover ""
        checkedOnce=true
        remainingChecks--
        checkLive()
        usage.model(owner,owner,false)
        try{
          val args=JSONObject().put("provider",PlanWire.provider(chat))
            .put("system",ResolutionPolicy.RECOVER).put("input",packet.toString())
          textStep(conversation?.plan(chat,args)?:args)
        }
        catch(e:PlanFailure){if(!e.canFallback)throw e else ""}
      }
      checkLive()
      if(resolved!=null){
        if(direct!=null){
          unplannedAnswer=true
          AgentTiming.PLAN_TEXT_RECOVERY.mark()
          usage.direct(rule=true)
        }
        selected=owner
        textQuestion=null
        recoveredChat=resolved.steps.single().tool=="chat"
        textChosen=true
      }
      return resolved
    }
    val confirmed=if(!ownerDialogue && mayResolve && reference?.unresolved==true && reference.unrestricted &&
        ResolutionPolicy.confirmation(prompt,reference.subject,clue))recover(localOnly=true) else null
    if(confirmed!=null){
      AgentTiming.SEARCH_CONFIRMATION.mark()
      usage.direct(rule=true)
    }
    val initial=confirmed?:try{selectPlan(prompt,skills,explicitSkill,afterCompletion,historyAvailable,question){repair->
      // Try the small, read-only proposal before sending another copy of
      // the full tool catalogue. Never carry arguments from a broken plan.
      val simple=repair in setOf(PlanRepair.FORMAT,PlanRepair.EMPTY) &&
        !historyAvailable && recent==null && reference==null && PublicSearch.canRecoverRead(prompt)
      recover(localOnly=!simple)?.steps?.singleOrNull()?.json()?.toString()
    }}
    catch(e:PlanFailure){
      if(dialogue?.reconsidered==true)throw e
      if(e.canRepair && mayResolve)recover(failure=e)?.let{return it}
      // Both general passes may fail without naming a tool. Only when
      // there is live material to illustrate, offer the owner one narrow
      // check. A negative result cannot silently turn failure into success.
      val data=lastReading
      if(!e.canRepair || data==null || data.textOnly || imageReviewed || !canResearchImage || remainingChecks<=0 ||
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
    val plan=when{
      ResolutionPolicy.answered(initial,reference,clue)->recover(localOnly=true)?:initial
      ResolutionPolicy.informationOnly(initial)->recover()?:initial
      else->initial
    }
    val goals=if(ownerDialogue && recent==null && reference==null && mayResolve)
      PublicSearch.oneInquiry(prompt,plan) else plan
    val scoped=publicScope(goals,research?.request(goals)?:prompt)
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
    if(!hinted && (textChosen || scoped.subject?.singleRead==true || remainingChecks<=0))return scoped
    if(!hinted){
      checkLive()
      remainingChecks--
      val reply=try{
        AgentTiming.CHECK_OUTPUT.mark()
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
      AgentTiming.CHECK_READ_SCOPE.mark()
      try{textStep(JSONObject().put("provider",PlanWire.provider(provider))
        .put("system",PublicScope.REVIEW).put("input",packet).put("selector",true))}
      catch(e:PlanFailure){if(!e.canFallback)throw e else ""}
    }.also{checkLive()}
  }

  private fun selectPlan(prompt:String,skills:JSONArray,explicitSkill:String,afterCompletion:Boolean,historyAvailable:Boolean,
                         question:TurnQuestion?,resume:(PlanRepair?)->String?):GoalPlan{
    checkLive()
    val prior=research
    if(ownerDialogue && prior!=null && prior.canCompare && question==null && !afterCompletion &&
        explicitSkill.isEmpty() && !steering && scheduledGuard==null && ticket.isBlank() && !resolveSubject &&
        !needsMemory && artReferences?.selected==null && classifier==null &&
        chat.optString("id")!=OFFLINE && remainingChecks>0){
      if(dialogue?.distance(prompt,prior){packet->
          checkLive()
          selected=chat.getString("id")
          usage.model(selected,selected,false)
          remainingChecks--
          try{textStep(JSONObject().put("provider",PlanWire.provider(chat))
            .put("system",DayDistance.REVIEW).put("input",packet.toString()))}
          catch(e:PlanFailure){if(!e.canFallback)throw e else ""}
            .also{checkLive()}
        }==true){
        AgentTiming.SEARCH_INTERVAL.mark()
        return GoalPlan(listOf(GoalStep("chat")))
      }
    }
    // Resolve text-only work before enumerating installed apps or composing
    // the tool catalogue. No tool, grant, or historic argument is accepted.
    if(question==null && !afterCompletion && explicitSkill.isEmpty() && !steering && scheduledGuard==null &&
        ticket.isBlank() && !resolveSubject && (research==null || dialogue?.quotedCalculation(recent)==true) &&
        recent?.requiresResolution!=true &&
        chat.optString("id")!=OFFLINE && selector.optString("id")!=OFFLINE && artReferences?.selected==null){
      if(memoryPlanning && allowRecall && needsMemory){
        MemoryTurn.directRead(prompt,directory)?.let{
          selected=chat.getString("id")
          usage.direct(rule=true)
          return it
        }
      }
    }
    val controls=AssistantTasks.controlConnected()
    val capabilities=AgentContext.availableApps{AssistantTasks.capabilities(context)}
    checkLive()
    val handoff=dialogue?.requestedTools==true && dialogue?.requestedImage!=true
    // A closed choice can't see a private project's directory. Skip both
    // blind passes, but only in the original standalone conversation.
    val needsOwner=ownerDialogue || handoff || recent!=null || resolveSubject || research?.ownerOnly==true ||
      (memoryPlanning && allowRecall && needsMemory)
    val profiles=PlanProfiles(selector,chat,question,needsOwner)
    val sources=when{
      profiles.first!=OFFLINE || explicitSkill.isNotEmpty() || scheduledGuard!=null->null
      question==null->PublicSearch.parallel(prompt)
      else->question.research(profiles.first,prompt)
    }
    // Closed routing choices only see the latest words. Do not let them
    // bypass a planning turn which has referents from this conversation.
    if(!profiles.ownerFirst && recent==null && research==null && sources==null && question==null && !afterCompletion && explicitSkill.isEmpty() && scheduledGuard==null){
      val quick=classifier?.let{
        if(PublicSearch.needsPlanner(prompt)){
          AgentTiming.PLAN_DIRECT.mark()
          null
        }else AgentTiming.CHOICE.measure{it.tryPlan(prompt,capabilities,artReferences!=null)}
      }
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
    val route by lazy(LazyThreadSafetyMode.NONE){
      // Bind a locally available tool, not an inferred intent. The owner
      // decides whether the current goal calls for this tool at all.
      if(!controls || afterCompletion || steering || scheduledGuard!=null || ticket.isNotBlank() ||
           needsMemory || resolveSubject ||
           artReferences?.selected!=null || explicitSkill.isNotBlank() ||
          normal==OFFLINE || (question!=null && !question.appSlot) || !AssistantTasks.canCheckApps()){
        (if(controls)AgentTiming.SUBJECT_DEFERRED else AgentTiming.SUBJECT_UNAVAILABLE).mark()
        null
      }else try{
        DeviceSubject.Route.bind(normal,prompt,question,AssistantTasks.readApps(context,prompt)){
          AssistantTasks.readApp(context,"music",prompt)
        }.also{if(it==null)AgentTiming.SUBJECT_NO_APP.mark()}
      }catch(_:SecurityException){null}
    }
    fun propose(issue:DeviceSubject.Issue?,rows:JSONArray):DeviceSubject.Proposal? {
      val history=recent?:return null
      // Unnamed capabilities belong to the ordinary model turn. Do not
      // classify every conversational follow-up with a player-only call.
      if(ownerDialogue && dialogue?.requestedTools!=true && issue==null)return null
      return route?.takeUnless{it.implicit}?.propose(rows,history,issue){rule,input->
        checkLive()
        discovery=null
        selectedDocument=null
        selected=normal
        usage.model(normal,normal,classifier?.failed==true)
        AgentTiming.PLAN_APP.mark()
        textStep(JSONObject().put("provider",PlanWire.provider(chat)).put("system",rule).put("input",input))
      }
    }
    val observations=AgentContext.TurnChecks()
    val resolved=GoalPlan.decideWithEdits(profiles.first,profiles.retry,{cancelled},::reconnect,sources,research,recent,prompt,::propose,{route},{dialogue?.reply!=null},
      ownsWeb={step->ownerDialogue && textChosen && conversation!=null && !steering &&
        ticket.isBlank() && scheduledGuard==null && dialogue?.ownsWeb(step)==true}){id,repair,dialogueRows,edit->
      if(id==normal && dialogue?.canReconsider(repair)!=true &&
          repair in setOf(PlanRepair.EMPTY,PlanRepair.FORMAT,PlanRepair.RESUME)){
        resume(repair)?.let{return@decideWithEdits it}
      }
      val retry=repair!=null
      val switched=profiles.first!=id
      if(retry && (switched || repair!=PlanRepair.FALLBACK))stage=if(switched){if(english)"Checking with the chat model" else "正在用对话模型复核"}
        else if(english)"Checking proposed steps" else "正在复核任务步骤"
      selected=id
      val provider=profiles.provider(id)
      val sections=if(allowRecall && id==normal && directory.isNotEmpty())MemoryShelf.headings(directory) else null
      val previous=question?.context(id)?.apply{
        if(question.appSlot && confirmedApp!=null)put("selectedApp",confirmedApp)
      }
      val evidence=if(!speech.dictated)null else if(id==normal)speech.hints()
        else JSONObject().apply{if(speech.offset>0)put("mixed",true)}
      val reference=research?.takeIf{!it.ownerOnly || id==normal}?.reference(recent,id)
      if(reference?.optBoolean("unresolved")==true)AgentTiming.SEARCH_INTENT_OFFERED.mark()
      val input=if(previous==null && sections==null && evidence==null && reference==null && dialogueRows==null)base else
        DialogueReply.attach(JSONObject(base),dialogueRows,if(research==null && sources==null)recent?.replyWindow?:0 else 0)
          .put("defaultPlayer",if(dialogueRows!=null && id==normal && edit==null)route?.takeIf{it.implicit}?.target else null)
          .put("researchReference",reference).put("previous",previous).put("memory",sections).put("speech",evidence)
          .put("localReadings",if(dialogueRows!=null && id==normal)lastReading?.menu() else null).toString()
      discovery=null
      val readSkills=id!=OFFLINE && JSONObject(input).has("readableSkills")
      val appCheck=allowApps
      val proposal=if(id!=OFFLINE && edit?.unscoped!=true && (appCheck || readSkills)){
        // Repairs may see this turn's completed read-only checks, but never
        // those of a different provider or an isolated, re-planned action.
        val checks=observations.forAttempt(id,dialogueRows!=null,remainingChecks){
          AgentContext.Discovery(remainingChecks,index.takeIf{readSkills},appCheck,
            namedIn=prompt.takeIf{recent!=null || reference!=null || !controls},goal=prompt)
        }
        var raw=ask(provider,checks.resume(input),repair,afterCompletion,historyAvailable,edit)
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
      }else if(retry || id==normal || id!=OFFLINE)ask(provider,input,repair,afterCompletion,historyAvailable,edit)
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
      textQuestion=if(id==normal)DialogueReply.directQuestion(proposal) else null
      proposal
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
    if(resolved.continues && research?.unresolved==true){
      research=research?.forPlan(resolved)
      AgentTiming.SEARCH_INTENT_BOUND.mark()
    }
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
        if(offline || remainingChecks<=0 || discovery==null)return@resolve null
        val input=AppNameRecovery.request(name,java.util.Locale.getDefault().toLanguageTag(),capabilities)
        val args=JSONObject().put("provider",PlanWire.provider(profiles.provider(selected)))
          .put("system",AppNameRecovery.RULE).put("input",input).put("selector",true)
        val answer=try{textStep(args)}catch(e:PlanFailure){
          if(!e.canFallback)throw e
          return@resolve null
        }
        AppNameRecovery.selection(answer,capabilities,{id->
          checkLive()
          AssistantTasks.readCapability(context,name,id)
        }){names->
          checkLive()
          AssistantTasks.options(context,names)
        }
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

  fun reviewSource(prompt:String,page:PublicPage,guide:JSONObject?=null):GoalPlan?{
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
          .put("system",SourceReview.RULE+PublicScope.RULE)
          .put("input",SourceReview.withGuide(packet,guide)).put("selector",true))
      }?.let{publicScope(it,prompt)}
    }catch(e:PlanFailure){if(!e.canFallback)throw e else null}
      catch(_:SecurityException){null}
      .also{checkLive()}
  }

  // Keep the exact normalized (and possibly refocused) requests alongside
  // their results. A follow-up must not infer them a second time.
  data class SearchResult(val requests:List<PublicLookup.Query>,val pages:List<PublicPage>)

  fun search(steps:List<GoalStep>,prompt:String,single:Boolean=steps.size==1,
             current:(()->JSONObject?)?=null,userPrompt:String?=null,
             continuation:ResearchFollowUp.Read?=null):SearchResult{
    checkLive()
    val started=SystemClock.elapsedRealtime()
    val live=current?.takeIf{scheduledGuard==null && !offline}
    val turn=conversation?.takeIf{live!=null && selected==chat.getString("id") && !steering && ticket.isBlank()}
    val rejected=if(turn!=null && single && ownerDialogue && textChosen)
      dialogue?.takeRejected(steps.singleOrNull(),prompt) else null
    return try{
      val revised=if(rejected==null)steps else{
        val engine=TaskResearch.Online(searchRoute){checkLive();checkNotNull(live)()}
        webReview=engine
        engine.bindConversation(checkNotNull(turn),rejected)
        val original=steps.single()
        val corrected=engine.correct(original,prompt)
        if(corrected==null){
          AgentTiming.SEARCH_NOT_SENT.mark()
          val denied=PublicSearch.planned(original,prompt)
          val page=PublicPage(denied.source,denied.text,unavailable=blockedSearchMessage(denied.rejection,english),
            requestBlocked=true,rejection=denied.rejection)
          return SearchResult(listOf(denied),listOf(page))
        }
        listOf(corrected)
      }
      discover(revised,prompt,single,live,userPrompt,continuation,turn,started)
    }finally{
      val engine=webReview
      webReview=null
      engine?.cancel()
      meter.add(engine?.performance())
    }
  }

  private fun discover(steps:List<GoalStep>,prompt:String,single:Boolean,current:(()->JSONObject?)?,
                       userPrompt:String?,continuation:ResearchFollowUp.Read?,turn:TurnConversation?,
                       started:Long):SearchResult{
    val interactive=current!=null
    val owner=turn?.takeIf{single && ownerDialogue && textChosen && continuation?.hasFacts!=true}
    val requested=steps.map{
      if(interactive){
        val query=PublicSearch.planned(it,prompt)
        when{
          owner!=null->query.copy(nameKey=null)
          single->research?.focus(query)?:query
          else->query
        }
      }else PublicSearch.query(it,prompt,single)
    }.distinct()
    val kept=if(interactive)retained?.matching(requested).orEmpty() else emptyMap()
    retained=null
    revision?.begin(requested)
    for((query,page) in kept){
      checkLive()
      revision?.accept(query,page)
      searchEvents?.page(page)
    }
    val queries=requested.filterNot{it in kept}
    if(queries.isEmpty())return SearchResult(requested,requested.map{kept.getValue(it)}).also{searchRecorded=true}
    fun progress(done:Int,count:Int){
      stage=when {
        done==count -> words("正在核对查询结果","Checking results")
        count==1 -> words("正在检索 "+queries.first().source,"Searching public sources")
        else -> words("查询公开资料 · $done/$count","Searching public sources · $done/$count")
      }
    }
    // Only independent model-led web objectives can overlap discovery and
    // review. Hand the entire batch to one client before any request starts.
    val supplied=if(interactive && !steering && continuation==null && userPrompt!=null && userPrompt==prompt && "https://" in userPrompt)
      searchRoute.originals(userPrompt,queries,selectedDocument.takeIf{single}) else null
    val revisit=if(interactive && single && !steering && userPrompt!=null && continuation!=null &&
        continuation.answerQuestion()==userPrompt && steps.size==1 && queries.size==1)
      continuation.reopen(steps.single().revisit,queries.single(),searchRoute) else null
    if(revisit==null && steps.any{it.revisit.isNotEmpty()})AgentTiming.SEARCH_REVISIT_DENIED.mark()
    if(queries.any{it.siteAllowed()})AgentTiming.currentSample()?.dispatchSearch()
    val pages=if(revisit!=null)listOf(revisit)
      else if(supplied!=null)supplied.also{AgentTiming.SEARCH_DIRECT_SOURCE.mark()}
      else if(interactive && TaskResearch.canReviewEarly(queries))null
      else AgentTiming.SEARCH.measure{lookup.discover(queries,::progress)}.also{checkLive()}
    if(!interactive || queries.none{it.objective!=null})return SearchResult(requested,checkNotNull(pages))
    val engine=webReview?:TaskResearch.Online(searchRoute,::progress){checkLive();current()}.also{
      if(turn!=null){
        val call=if(single && ownerDialogue && textChosen)
          dialogue?.opening(steps.singleOrNull(),queries.singleOrNull()) else null
        it.bindConversation(turn,call)
      }
    }
    engine.revision=revision
    if(queries.size==1 && queries.single().objective!=null){
      // Search scope may include a previous public subject. Bind an
      // answer to the current user turn, never to those expanded terms.
      val question=userPrompt?.takeIf{single && textChosen && !steering &&
        if(continuation==null)it==prompt else it==continuation.answerQuestion()}
      engine.actionBudget=ModelResearch.Budget(queries,question?:prompt,continuation.takeIf{single},
        answerReview=question!=null,
        readWithDiscovery=!steering && textChosen).also{budget->
        budget.conversation=owner
      }
    }else if(TaskResearch.canReviewEarly(queries)){
      val budget=ModelResearch.Budget(queries,prompt,readWithDiscovery=!steering && textChosen)
      engine.actionBudget=budget
      // Same-document field extraction already has a single shared reader.
      // Independent calls report their outcomes together, including misses.
      if(budget.readWithDiscovery && budget.shared==null && queries.none{it.postSite || it.nameLookup || it.backgroundSearch}){
        val direct=prompt.takeIf{userPrompt==prompt && kept.isEmpty() && continuation==null &&
          !PublicWeb.privateScope(it) && GoalCoverage.fields(it).isEmpty() && queries.none{q->q.siteDenied}}
        budget.session=WebToolSession(queries,direct,engine::planBatch)
      }
    }
    // A fingerprint alone can only reorder freshly rediscovered results.
    engine.actionBudget?.priorSources=research
    webReview=engine
    checkLive()
    if(pages!=null)stage=words("正在核对检索结果","Reviewing search results")
    // Charge the opening correction to the same investigation deadline.
    val limit=if(single && queries.singleOrNull()?.let{it.nameLookup || it.backgroundSearch}==true)24_000L else 65_000L
    val left=limit-(SystemClock.elapsedRealtime()-started)
    val reviewed=TaskResearch.reviewAll(queries,pages,engine,left,searchEvents,{
      stage=words("正在补查并核对来源","Checking additional sources")
    },{searchRecovered=true})
    checkLive()
    engine.actionBudget?.session?.publish(searchRoute,reviewed)
    searchRecorded=searchEvents!=null
    return SearchResult(requested,if(kept.isEmpty())reviewed else {
      val fresh=queries.zip(reviewed).toMap()
      requested.map{kept[it]?:fresh.getValue(it)}
    })
  }
}
