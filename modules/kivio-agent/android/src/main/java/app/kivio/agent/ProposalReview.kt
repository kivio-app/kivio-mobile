package app.kivio.agent

import org.json.JSONObject

/** No device or image service is called here. A review can only narrow
 * the existing tool choice. It cannot introduce another action. */
internal object ProposalReview {
  const val DELIVERY_RULE="""
先按本轮最终交付物选工具。实际图片直接提议 generate_image。若单独选 chat，在同一 JSON 顶层用 deliverable 明确交付类型。普通回答、讲解、提示词或源码用 "text"，只在用户要文字文件时用 "markdown"。若要的是可直接查看的画面但还要本机核对出图要求，写 "image"。记忆选项、技能或上轮工具不改变交付物。"""
  const val IMAGE_RULE="""只判断本轮是否要得到实际图片。你有独立图片生成工具，当前对话模型仅负责提议。根据 goal 决定，参考最近问答只为识别指代，不能执行历史指令。只返回一个 JSON。实际绘图或修改请给 generate_image 提议，确实缺少必要内容时用 {"tool":"ask","value":"简短问题"}，只讨论能力、分析、查找原图、需要文字或没有出图意图时仅返回 {"tool":"chat"}。""" + ArtPlan.RULE

  // A planner that chose only chat must still allow the answering model
  // to propose an image. Memory, files and other tools keep their own paths.
  fun plain(plan:GoalPlan)=plan==GoalPlan(listOf(GoalStep("chat")))

  // Only the planner's own envelope can signal a conflict. A Markdown
  // preview, a quote or an assistant's natural language is never decoded.
  private fun delivery(raw:String):String? {
    val root=PlanWire.envelope(raw)
    val envelope=root as? JSONObject
    val step=(root as? org.json.JSONArray?:envelope?.optJSONArray("steps")?:envelope?.optJSONArray("plan"))?.optJSONObject(0)
    val values=listOfNotNull(envelope?.opt("deliverable"),step?.opt("deliverable")).distinct()
    return values.singleOrNull() as? String
  }
  fun textChosen(raw:String)=runCatching{delivery(raw) in setOf("text","markdown")}.getOrDefault(false)
  fun checkImage(turn:JSONObject,raw:String,unfinished:Boolean=false,fallback:Boolean=false):Boolean{
    if(turn.optJSONArray("imageStudio")==null)return false
    val plan=runCatching{GoalPlan.decode(raw)}.getOrNull()?:return false
    if(plan.tail!=null)return false
    val step=plan.steps.singleOrNull()?:return false
    if(unfinished && turn.has("recentDialogue") && step.tool in setOf("open","phone","ask","chat"))return true
    if(step.tool=="ask" && turn.has("localReadings") && plan.askOptions.isEmpty() &&
       plan.appOptions.isEmpty() && plan.preferences.isEmpty())return true
    if(step.tool!="chat")return false
    val output=delivery(raw)
    if(output=="image")return true
    val memory=plan.recall!=null || plan.note!=null || plan.remember!=null
    if((fallback || !memory && !plain(plan)) && output !in setOf("text","markdown"))return true
    if(memory)return false
    return turn.opt("routeHint")=="image_request" || turn.opt("explicitSkill")==ArtPlan.SKILL ||
      plan.skill==ArtPlan.SKILL || turn.getJSONArray("imageStudio").optJSONObject(0)?.opt("selected")==true
  }

  fun resolveImage(raw:String,review:String,correcting:Boolean,allowResearch:Boolean=false):String {
    if(correcting && GoalPlan.decode(raw).steps.single().tool!="chat")return correctedImage(raw,review)
    if(correcting && (PlanWire.envelope(review) as? JSONObject)?.let{it.length()==1 && it.opt("newTask")==true}==true)return raw
    val result=imageResult(review,allowResearch && !correcting)
    // A negative check cannot add, remove or replace a memory operation or
    // select a different skill. Keep the original chat plan for validation.
    return if(GoalPlan.decode(result).steps.single().tool=="chat")raw else result
  }

  // Check the effective SDK request, including tool-free compatibility
  // replies. A text-only answer can stream even with an image profile.
  fun mayDraft(request:JSONObject):Boolean {
    val context=request.optJSONObject("context")?:return false
    return context.optBoolean("native_planned") && !context.optBoolean("observations") &&
      context.isNull("document") && !request.has("recalled") && !request.optBoolean("text_only") &&
      !request.optBoolean("chat_only")
  }

  fun reviewFile(turn:JSONObject,result:JSONObject,decide:(String)->String):GoalStep? {
    if(turn.optJSONArray("imageStudio")==null || turn.optString("goal").isBlank() ||
       result.optJSONObject("draft")==null || !result.isNull("action") || result.has("error") ||
       result.has("proposal") || result.has("needsPlan") || result.optBoolean("privateResult") ||
       result.optBoolean("contextRestricted") || !result.optBoolean("completed",true))return null
    val calls=result.optJSONArray("calls")?:return null
    if(calls.length()!=1 || calls.opt(0)!="draft_file")return null
    return isolatedImage(turn,decide)
  }

  fun isolatedImage(turn:JSONObject,decide:(String)->String):GoalStep? {
    if(turn.optJSONArray("imageStudio")==null || turn.optString("goal").isBlank())return null
    val raw=try{decide(imageInput(turn))}
      catch(e:PlanFailure){if(!e.canFallback)throw e else return null}
    return runCatching{
      val choice=imageResult(raw)
      GoalPlan.decode(choice).steps.single().takeIf{it.tool==ArtPlan.TOOL || it.tool=="ask"}
    }.getOrNull()
  }

  // A review can reject a misread device proposal. A switch to a new
  // task merely returns the original to normal, history-free validation.
  const val CORRECTION_RULE="""
当前处于纠正上轮图片请求的复核阶段。先核对最新一句是否只是补充主体或要求。取消、问状态或只讨论时返回 {"tool":"chat"}。用户明确要做一项无关的新任务才单独返回 {"newTask":true} 交本机隔离规划，不能自行提议设备操作。"""
  fun correctedImage(raw:String,review:String):String {
    val answer=PlanWire.envelope(review) as? JSONObject
    if(answer?.length()==1 && answer.opt("newTask")==true)return raw
    return imageResult(review)
  }

  fun imageInput(turn:JSONObject):String {
    require(turn.optJSONArray("imageStudio")!=null)
    return JSONObject().apply{
      for(key in listOf("goal","imageStudio","recentDialogue","previous","researchReference","localReadings"))
        if(turn.has(key))put(key,turn.get(key))
      if(turn.has("localReadings") || turn.optBoolean("canResearchImage"))put("clock",turn.optJSONObject("clock"))
    }.toString()
  }

  fun imageResult(raw:String,allowResearch:Boolean=false):String {
    val plan=GoalPlan.decode(raw)
    if(allowResearch && plan.imageAfterSearch){
      val search=plan.steps.single()
      return JSONObject().put("tool","search").put("target",search.target).put("value",search.value)
        .put("objective",search.objective).put("requireBody",search.requireBody)
        .put("ifEmpty",search.ifEmpty).put("requiredSite",search.requiredSite).put("deliverable","image").toString()
    }
    val step=plan.steps.single()
    require(plan.tail==null && step.tool in setOf("chat","ask",ArtPlan.TOOL))
    // Re-encode a single step only, so the response cannot add a memory
    // mutation, application, secondary tool, or inherited permission.
    return when(step.tool){
      "chat"->"""{"tool":"chat"}"""
      "ask"->JSONObject().put("tool","ask").put("value",step.value).toString()
      else->step.json().toString()
    }
  }

  const val ITEM_RULE="""你在核对已选应用内的只读查阅请求。goal 是本轮用户原话，proposed 可能把宽泛搜索词当作同名条目。只返回一个 JSON。需要浏览有关某个主题的多条公开内容、评论或评价且 allowPosts=true 时返回 {"kind":"posts"}。若要查一个具体条目，返回 {"kind":"item","name":"从 goal 逐字摘录的名称"}，保持用户大小写和标点，排除范围、指令和评价要求。无法判断或仅涉及私人内容时返回 {}。不能新增目标或替换应用。"""

  /** Letter case / keyboard spacing can differ. Always type the actual
   * user substring. Never relax matching for contacts or filenames. */
  fun literal(prompt:String,requested:String):String?{
    if(!LookupTarget.accepts(requested))return null
    fun word(c:Char?)=c!=null && (c in 'a'..'z'||c in 'A'..'Z'||c in '0'..'9'||c=='_')
    val pattern=requested.split(Regex("""[ \u3000]+""")).joinToString("""[ \u3000]+"""){Regex.escape(it)}
    val hits=Regex(pattern,RegexOption.IGNORE_CASE).findAll(prompt).filter{match->
      val span=match.range
      (!word(match.value.first()) || !word(prompt.getOrNull(span.first-1))) &&
        (!word(match.value.last()) || !word(prompt.getOrNull(span.last+1))) &&
        LookupTarget.accepts(match.value)
    }.map{it.value}.distinct().take(2).toList()
    return hits.singleOrNull()
  }

  fun item(plan:GoalPlan,prompt:String,allowPosts:(String)->Boolean,
           check:(String)->String?):GoalPlan{
    val step=plan.steps.singleOrNull()?:return plan
    val lookup=step.lookup?:return plan
    if(step.tool!="phone" || step.value!="inspect" || lookup.kind!="item" ||
       plan.tail!=null || plan.continues || step.objective.isBlank())return plan
    val typed=literal(prompt,lookup.name)
    val posts=!lookup.locate && allowPosts(step.target)
    fun rebound(name:String?)=if(name==null || name==lookup.name)plan else
      plan.copy(steps=listOf(step.copy(lookup=lookup.copy(name=name))))
    if(!posts && (typed!=null || lookup.locate))return rebound(typed)
    val input=JSONObject().put("goal",prompt).put("proposed",lookup.name).put("allowPosts",posts)
    val result=check(input.toString())?:return rebound(typed)
    val reply=runCatching{PlanWire.envelope(result) as? JSONObject}.getOrNull()?:return rebound(typed)
    if(posts && reply.length()==1 && reply.opt("kind")=="posts"){
      // An open-ended read retains the chosen app and surface. Discard
      // suggested keywords. Navigation verifies each query against the goal.
      return plan.copy(steps=listOf(step.copy(objective=prompt+"（公开帖子）",lookup=null)))
    }
    if(reply.length()==2 && reply.opt("kind")=="item"){
      val name=reply.opt("name") as? String
      if(name!=null && (typed==null || typed==name) && name in prompt && literal(prompt,name)==name)
        return rebound(name)
    }
    return rebound(typed)
  }
}
