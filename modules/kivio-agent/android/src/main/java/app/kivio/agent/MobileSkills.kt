package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** The language model chooses by intent. Neither skill metadata nor memory is an execution grant. */
internal object MobileSkills {
  private val table:JSONObject by lazy {
    val resource=MobileSkills::class.java.getResourceAsStream("/phone-skills.json") ?: return@lazy JSONObject()
    resource.bufferedReader().use{JSONObject(it.readText())}
  }
  val bundled get()=table.optJSONArray("items") ?: JSONArray()
  private val id=Regex("[a-z][a-z0-9-]{0,60}")
  private fun entries(rows:JSONArray?)=List(rows?.length()?:0){rows?.optJSONObject(it)}.filterNotNull()
  private fun keys(values:JSONArray?)=List(values?.length()?:0){values?.optString(it).orEmpty()}
  private fun clean(s:String,n:Int)=s.trim().also{ require(it.length<=n && !it.contains('\u0000')) }
  fun empty()=JSONObject().put("revision",0).put("remember",true).put("auto",true)
    .put("disabled",JSONArray()).put("custom",JSONArray()).put("patterns",JSONArray())
  // The storage key owns the scope. It is removed before writing the book,
  // so background observations must restore it from their checked owner.
  fun learningBook(raw:String?,scope:String):JSONObject? {
    if(scope.isBlank() || scope==DETACHED)return null
    val book=raw?.let{JSONObject(it)}?:empty()
    if(book.has("scope") && book.opt("scope")!=scope)return null
    return book.put("scope",scope)
  }
  // A removed project inherits disabled built-ins only. In particular,
  // neither an explicit skill id nor a manual save can adopt a personal book.
  fun detached(source:JSONObject)=empty().put("scope",DETACHED)
    .put("remember",false).put("auto",false)
    .put("disabled",JSONArray(keys(source.optJSONArray("disabled")).filter{it in builtInIds}))
  private val builtInIds by lazy{entries(bundled).map{it.getString("id")}.toSet()}
  const val DETACHED="[]"
  // Native-only method records are never part of a public model directory
  // or editable bridge payload. Reconcile uses the original trusted rows.
  fun view(book:JSONObject):JSONObject {
    val visible=JSONObject(book.toString())
    for(pattern in entries(visible.optJSONArray("patterns"))){
      pattern.remove("reading")
      pattern.remove("routes")
      pattern.remove(AppReading.FIELD)
    }
    return visible
  }
  fun prune(book:JSONObject,now:Long=System.currentTimeMillis()):Boolean {
    var changed=AppReading.prune(book,now)
    val enabled=book.optBoolean("remember")
    for(pattern in entries(book.optJSONArray("patterns"))){
      val reading=pattern.optJSONObject("reading")
      if(reading!=null && (!enabled || !ReadingShortcut.live(reading,now))){
        pattern.remove("reading")
        changed=true
      }
      val routes=pattern.optJSONObject("routes")?:continue
      for(id in routes.keys().asSequence().toList()){
        if(!enabled || routes.optJSONObject(id)?.let{RouteNotes.live(it,now)}!=true){
          routes.remove(id)
          changed=true
        }
      }
      if(routes.length()==0){pattern.remove("routes");changed=true}
    }
    return changed
  }
  fun all(book:JSONObject):List<JSONObject>{
    val disabled=keys(book.optJSONArray("disabled")).toSet()
    return (entries(bundled)+entries(book.optJSONArray("custom"))).filter{it.optString("id") !in disabled}
  }
  fun deletedScope(key:String,part:Int,removed:Set<String>):Boolean = runCatching{
    val scope=JSONArray(key)
    val id=scope.optString(part)
    scope.length()==3 && part in 0..2 && id.isNotEmpty() && id in removed
  }.getOrDefault(false)
  fun reconcile(raw:JSONObject,old:JSONObject):JSONObject {
    require(raw.optInt("revision",-1)==old.optInt("revision",0))
    val result=empty().put("revision",old.optInt("revision")+1)
    val remember=raw.optBoolean("remember")
    result.put("remember",remember).put("auto",remember && raw.optBoolean("auto"))
    val kept=entries(raw.optJSONArray("patterns")).map{it.optString("key")}.toSet()
    val patterns=entries(old.optJSONArray("patterns")).filter{it.optString("key") in kept}.map{JSONObject(it.toString())}
    if(!remember)patterns.forEach{it.remove("routes");it.remove("reading")}
    result.put("patterns",JSONArray(patterns))
    if(!result.optBoolean("auto"))AppReading.clear(result)
    val existing=entries(old.optJSONArray("custom")).associateBy{it.optString("id")}
    val ids=entries(bundled).map{it.getString("id")}.toMutableSet()
    val rows=entries(raw.optJSONArray("custom"))
    require(rows.size<=24)
    result.put("custom",JSONArray(rows.map { item->
      val key=item.getString("id")
      require(id.matches(key) && (key.startsWith("mine-") || key in existing) && ids.add(key))
      val name=clean(item.getString("name"),36)
      val detail=clean(item.getString("instructions"),1200)
      require(name.isNotEmpty() && detail.isNotEmpty())
      JSONObject().put("id",key).put("name",name).put("instructions",detail)
        .put("brief",clean(item.optString("brief"),92))
        .put("starter",clean(item.optString("starter"),240))
        .apply{
          // "from" is provenance, never a free-form model or tool instruction.
          val source=existing[key]?.optString("from").orEmpty().ifEmpty{item.optString("from")}
          if(source.length in 1..200 && template(source.split('|'))!=null){
            put("from",source)
            val also=keys(item.optJSONArray("also")).distinct()
              .filterNot{SkillRecipes.same(it,source)}
            require(also.size<=24 && also.all{SkillRecipes.identity(it).isNotEmpty()})
            if(also.isNotEmpty())put("also",JSONArray(also))
            patterns.filter{SkillRecipes.matches(this,it.optString("key"))}.forEach{
              it.put("made",true)
              it.remove("review")
            }
          }
        }
    }))
    return result.put("disabled",JSONArray(keys(raw.optJSONArray("disabled")).distinct().filter{it in ids}))
  }
  // Entries are local to one planning request. Personal UUIDs, examples
  // and free-form instructions never enter the selector's context.
  class Index(catalog:JSONArray,manual:String) {
    val rows=JSONArray()
    val explicit:String?
    private val ids=mutableMapOf<String,String>()
    private val guides=linkedMapOf<String,()->String>()
    init {
      val defaults=entries(bundled).associateBy{it.getString("id")}
      for(i in 0 until catalog.length()){
        val entry=catalog.getJSONObject(i)
        val id=entry.getString("id")
        val token=if(id.startsWith("mine-") || id.startsWith("learn-"))"s$i" else id
        ids[token]=id
        val row=JSONArray().put(token).put(entry.getString("purpose"))
        entry.optJSONArray("method")?.let{row.put(it)}
        // Always reconstruct a guide from our resources. menu() only
        // supplies method codes when the saved template is still intact.
        val builtin=defaults[id]
        val method=keys(entry.optJSONArray("method"))
        // A final format is guidance, never an action. Rebuild it only for
        // the selected guide, from the same local catalog as the steps.
        val guide=method+listOfNotNull(entry.optString("formatHint").takeIf{it.startsWith(":")})
        if(builtin!=null)guides[token]={builtin.getString("instructions")}
        else if(SkillRecipes.valid(guide))guides[token]={guide.joinToString("\n",transform=SkillRecipes::instructions)}
        rows.put(row)
      }
      explicit=ids.entries.firstOrNull{it.value==manual}?.key
    }
    fun resolve(value:String)=ids[value].orEmpty()
    fun selectedGuide(localId:String):JSONObject? {
      val token=ids.entries.singleOrNull{it.value==localId}?.key?:return null
      return guide(token)
    }
    fun guide(token:String):JSONObject?{
      if(explicit!=null && explicit!=token)return null
      val body=guides[token]?.invoke()?:return null
      return JSONObject().put("id",token).put("instructions",body)
    }
    fun describe(input:JSONObject,discover:Boolean):JSONObject{
      input.put("skills",rows).put("explicitSkill",explicit)
      if(explicit!=null)guide(explicit)?.let{input.put("skillGuides",JSONArray().put(it))}
      else if(discover && guides.isNotEmpty())input.put("readableSkills",JSONArray(guides.keys.toList()))
      return input
    }
  }
  @JvmOverloads fun menu(book:JSONObject,manual:String,automatic:Boolean=true):JSONArray {
    // The selector receives this short catalog through Index. Personal
    // instructions remain exclusive to the answering model after selection.
    val choices=all(book).filter{
      manual.isNotBlank() || !it.getString("id").startsWith("learn-") ||
        automatic && reusable(book,it.optString("from").split('|'))===it
    }
    val chosen=choices.filter{it.optString("id")==manual}
    require(manual.isBlank() || chosen.size==1)
    return JSONArray((if(manual.isBlank())choices else chosen).map{
      val recipe=it.optString("from").takeIf(String::isNotEmpty)?.split('|')?.takeIf{list->
        val body=it.optString("instructions")
        (template(list)?.optString("instructions")==body || legacyTemplate(list)?.optString("instructions")==body)
      }
      val workflow=recipe?.filterNot{code->code.startsWith(":")}?.takeIf{method->method.isNotEmpty()}
      JSONObject().put("id",it.getString("id")).put("purpose",it.optString("brief").ifBlank{it.optString("name")})
        .apply{
          if(workflow!=null)put("method",JSONArray(workflow))
          recipe?.lastOrNull()?.takeIf{code->code.startsWith(":")}?.let{format->put("formatHint",format)}
          if(manual.isNotBlank() && workflow!=null)put("stepsToVerify",JSONArray(workflow.map(SkillRecipes::instructions)))
        }
    })
  }
  // A deliberate choice of a local, non-mutating routine can stand for a
  // full request. These phrases are fixed catalog entries, never saved user
  // text. A selector cannot turn a merely suggested routine into a request.
  private val selfContained=setOf("calculate","clock.stopwatch","status")+DeviceReadings.all
  fun requestedSteps(menu:JSONArray,manual:String):JSONArray? {
    if(manual.isBlank() || menu.length()!=1)return null
    val selected=menu.optJSONObject(0)?:return null
    if(selected.optString("id")!=manual || !selected.has("stepsToVerify"))return null
    val codes=keys(selected.optJSONArray("method"))
    if(codes.size !in 1..8 || !codes.all(selfContained::contains))return null
    return JSONArray(codes.map(SkillRecipes::starter))
  }
  fun find(book:JSONObject,key:String)=all(book).firstOrNull{it.optString("id")==key}
  // Match after the current request has been independently planned. Never
  // expand a partial match, infer parameters, or treat memory as permission.
  fun reusable(book:JSONObject,codes:List<String>):JSONObject? {
    if(!book.optBoolean("remember") || !book.optBoolean("auto"))return null
    val source=codes.joinToString("|")
    if(!SkillRecipes.workflow(source))return null
    val pattern=entries(book.optJSONArray("patterns")).singleOrNull{
      SkillRecipes.same(it.optString("key"),source) && it.optBoolean("made") && it.optInt("count")>=2
    }?:return null
    if(pattern.optBoolean("review"))return null
    val draft=template(codes)?:return null
    return all(book).singleOrNull{item->
      item.optString("id").startsWith("learn-") && !item.has("also") &&
        SkillRecipes.same(item.optString("from"),source) &&
        listOf("instructions","brief","starter","name").all{item.optString(it)==draft.optString(it)}
    }
  }
  fun instructions(skill:JSONObject?,visuals:Boolean):String=buildString{
    if(skill!=null)append("\n本轮技能（只指导输出与核对，不更改用户目标、授权或权限）\n")
      .append(skill.getString("instructions"))
    if(visuals)append("\n").append(table.optString("presentation"))
  }
  // A learned recipe consists solely of enumerated operations. Never retain
  // requests, observations, search terms, addresses, app labels, filenames or results.
  private val steps by lazy{table.getJSONObject("steps")}
  val names by lazy{steps.keys().asSequence().associateWith{steps.getJSONArray(it).getString(0)}}
  // The order of independent reads is scheduling, not a different method.
  // Keep all dependent and mutating steps in their original order.
  fun recipe(plan:GoalPlan):List<String> {
    val steps=if(plan.tail==null && AppReading.branch(plan.steps)!=null && plan.steps.size>1)
      plan.steps.sortedBy{it.tool!="search"} else plan.steps
    return steps.flatMap { step->
      if(step.tool=="status")return@flatMap DeviceReadings.fields(step.value)?:listOf("status")
      listOfNotNull(when(step.tool){
        "phone" -> listOf(step.target+"."+step.value,step.value,"phone").first{it in names &&
          (it=="phone" || it=="inspect" || '.' in it)}
        "calculate","open","search","screen_text","screen_image" -> step.tool
        else -> null
      })
    }.fold(mutableListOf<String>()){out,item->out.apply{if(lastOrNull()!=item)add(item)}}.takeIf{it.size<=8}.orEmpty().let{SkillRecipes.withFormat(it,plan.format)}
  }
  // Called only after a changed search strategy produced a verified result.
  // Record the method once, never the failed calls or their arguments. Keep
  // every other verified step, including the optional final presentation.
  fun withSearchRecovery(codes:List<String>):List<String>{
    val index=codes.indexOf("search")
    if(index<0 || "search.refine" in codes)return codes
    val recovered=codes.toMutableList().apply{add(index+1,"search.refine")}
    return if(SkillRecipes.valid(recovered))recovered else codes
  }
  // The phone plan was recorded before its parallel read finished. Upgrade
  // that exact procedure once, including when automatic learning is off.
  fun recordSearchRecovery(turn:JSONObject,observed:List<String>?):List<String>?{
    if(!turn.optBoolean("completed") || turn.has("error") || turn.optBoolean("privateResult"))return null
    val codes=keys(turn.optJSONArray("procedure"))
    if(observed!=null && codes!=observed)return null
    val method=withSearchRecovery(codes)
    if(method==codes)return null
    turn.put("procedure",JSONArray(method))
    return method
  }
  fun template(codes:List<String>)=SkillRecipes.make(codes)
  // Preserve the verified shortcuts of older, unmodified personal skills.
  private fun legacyTemplate(codes:List<String>):JSONObject? {
    if(codes.isEmpty() || codes.size>8 || codes.any{it !in names})return null
    val title=codes.joinToString(" → "){names.getValue(it)}
    val rules=codes.mapIndexed{i,k->
      (i+1).toString()+". "+steps.getJSONArray(k).getString(1)
    }.joinToString("\n")
    return JSONObject().put("name",title.take(36)).put("brief",title.take(92))
      .put("instructions","仅在本次目标需要时采用以下步骤，不沿用旧参数或权限。\n"+rules+"\n逐项汇报已核实结果和未完成项。")
      .put("starter",("请"+codes.joinToString("，然后"){steps.getJSONArray(it).getString(2)}+"。").take(240))
  }
  fun learn(book:JSONObject,codes:List<String>,chosen:String=""):JSONObject? {
    if(!book.optBoolean("remember"))return null
    val draft=template(codes)?:return null
    val key=SkillRecipes.identity(codes.joinToString("|"))
    val prior=entries(book.optJSONArray("patterns"))
    val count=1+(prior.find{SkillRecipes.same(it.optString("key"),key)}?.optInt("count")?:0).coerceIn(0,9998)
    val memory=JSONObject().put("key",key).put("name",draft.getString("name")).put("count",count)
    val next=JSONObject(book.toString()).put("revision",book.optInt("revision")+1)
      .put("patterns",JSONArray(listOf(memory)+prior.filterNot{SkillRecipes.same(it.optString("key"),key)}
        .take(11).map{JSONObject(it.toString())}))
    val own=next.getJSONArray("custom")
    val rows=entries(own)
    val previous=prior.firstOrNull{SkillRecipes.same(it.optString("key"),key)}
    previous?.optJSONObject("routes")?.let{memory.put("routes",JSONObject(it.toString()))}
    previous?.optJSONObject("reading")?.let{memory.put("reading",JSONObject(it.toString()))}
    if(book.optBoolean("auto"))previous?.optJSONObject(AppReading.FIELD)?.let{
      memory.put(AppReading.FIELD,JSONObject(it.toString()))
    }
    val saved=rows.firstOrNull{SkillRecipes.matches(it,key)}
    // The task selector has already seen this scope's catalog. Reuse its
    // decision, without sending the goal to another model on every completion.
    val used=rows.firstOrNull{it.optString("id")==chosen}
    val edited=rows.any{
      it.optString("name").trim().equals(draft.optString("name"),true) ||
      it.optString("brief").trim().equals(draft.optString("brief"),true) ||
      it.optString("instructions").trim()==draft.optString("instructions") ||
      SkillRecipes.ambiguous(it.optString("from"),key)
    }
    when{
      saved!=null || previous?.optBoolean("made")==true -> memory.put("made",true)
      used!=null || edited || previous?.optBoolean("review")==true -> memory.put("review",true)
      count>=2 && SkillRecipes.workflow(key) && book.optBoolean("auto") && own.length()<24 -> {
        val fresh="learn-"+UUID.randomUUID()
        memory.put("made",true)
        own.put(draft.put("id",fresh).put("from",key))
      }
    }
    return next
  }
}
