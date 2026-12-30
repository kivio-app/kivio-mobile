package app.kivio.agent

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/**
 * A hint about a verified read, never a runnable plan. The host binds the
 * actual launcher after planning and commits once, with the final receipt.
 * No history, coordinates, page content or package names leave this class.
 */
internal class AppReading private constructor(
  private val scope:String,private val revision:Int,private val tags:Tags,
  private val kind:String,private val topic:String,private val app:String,
  private val version:Long,private val recipe:String
) {
  private val moves=mutableListOf<String>()
  // Match navigation anchors locally. Persist only per-scope tags, never
  // raw labels, query values, row contents or coordinates.
  private val anchors=mutableListOf<String>()
  private var proposal=0L
  private var expected:String?=null
  @Volatile var followed=false
    private set
  private var consumed=false

  // Called only after a verified transition. A repeated swipe depends on
  // the current viewport, so remember the direction, never a repeat count.
  fun step(move:String)=step(move,null)
  @Synchronized fun step(move:String,anchor:String?) {
    if(consumed || moves.size>=MAX_MOVES)return
    val action=move.removePrefix("scroll_")
    val key=if(action=="tap" && !anchor.isNullOrBlank())tags.of("entry",anchor) else ""
    if(expected==action+key)followed=true
    expected=null
    if(action !in actions || moves.lastOrNull()==action && anchors.lastOrNull()==key)return
    moves.add(action)
    anchors.add(key)
  }

  @Synchronized fun hint(book:JSONObject,now:Long=System.currentTimeMillis(),
                         available:Map<Int,String> = emptyMap()):JSONObject? {
    if(consumed || !enabled(book) || book.optString("scope")!=scope || book.optInt("revision")!=revision)return null
    val row=rows(book,now).singleOrNull{it.data.optString("topic")==topic}?:return null
    if(!row.ready || !follows(row) || "|:" in recipe && recipe.substringAfter("|:")!=row.format)return null
    val remaining=moves.size<row.moves.size
    if(!remaining && row.format.isBlank())return null
    return JSONObject().put("moves",if(remaining)JSONArray(row.moves) else JSONArray()).apply {
      if(row.format.isNotBlank())put("format",row.format)
      val learned=row.entries?:return@apply
      if(!remaining || available.isEmpty())return@apply
      val local=available.entries.groupBy({tags.of("entry",it.value)},{it.key})
      val hints=JSONArray()
      for(i in moves.size until row.moves.size){
        val key=learned.optString(i)
        if(row.moves[i]!="tap" || !tag.matches(key))continue
        val id=local[key]?.singleOrNull()?:continue
        hints.put(JSONObject().put("move",i+1).put("id",id))
      }
      if(hints.length()>0)put("visibleSteps",hints)
    }
  }

  // Preparing a hint does not mean the planner saw it or followed it.
  // Match a validated selection to this packet and a later verified move.
  class Offer(val content:JSONObject,val move:Int=1,val selected:(String,Int)->Unit) {
    // An entry for a later screen is not a recommendation for this one.
    fun currentTap():Int? {
      val visible=content.optJSONArray("visibleSteps")?:return null
      return (0 until visible.length()).mapNotNull{i->
        visible.optJSONObject(i)?.takeIf{it.optInt("move")==move}?.optInt("id")
      }.singleOrNull()
    }
  }
  @Synchronized fun offer(book:JSONObject,available:Map<Int,String>,now:Long=System.currentTimeMillis()):Offer? {
    val ticket=++proposal
    expected=null
    val content=hint(book,now,available)?:return null
    val index=moves.size
    val action=content.getJSONArray("moves").optString(index)
    return Offer(content,index+1){kind,id->
      synchronized(this){
        if(!consumed && proposal==ticket && moves.size==index && kind.removePrefix("scroll_")==action){
          if(action!="tap")expected=action
          else {
            // The planner can filter hidden controls after preparing the hint.
            val visible=content.optJSONArray("visibleSteps")
            if(visible!=null && (0 until visible.length()).any{
                visible.getJSONObject(it).let{step->step.optInt("move")==index+1 && step.optInt("id")==id}
              })expected=available[id]?.let{"tap"+tags.of("entry",it)}
          }
        }
      }
    }
  }

  // A tap in a different section can have exactly the same action name.
  // Compare the verified prefix, including any local navigation identities.
  private fun follows(row:Row):Boolean {
    if(row.data.optString("app")!=app || row.data.optLong("v")!=version || row.data.optString("kind")!=kind)return false
    return moves.indices.all{i->row.moves.getOrNull(i)==moves[i] && row.entries?.optString(i).orEmpty()==anchors[i]}
  }

  @Synchronized fun record(learned:JSONObject,receipt:String,completed:Boolean,now:Long=System.currentTimeMillis()):Boolean {
    if(consumed)return false
    consumed=true
    if(!enabled(learned) || learned.optString("scope")!=scope || now<=0L ||
      learned.optInt("revision")!=(if(completed)revision+1 else revision))return false
    val rows=rows(learned,now)
    val previous=rows.singleOrNull{it.data.optString("topic")==topic}
    if(!completed){
      if(!followed || previous==null || !follows(previous))return false
      previous.owner.optJSONObject(FIELD)?.remove(topic)
      return true
    }
    val observed=learned.optJSONArray("patterns")?.optJSONObject(0)?:return false
    val key=observed.optString("key")
    val owner=when{
      key==recipe->observed
      key!=MobileSkills.withSearchRecovery(recipe.split('|')).joinToString("|")->return false
      // A selected guide plus an independent web refinement can put the
      // new combination under review. Keep the phone evidence with the
      // original verified guide, without approving the new combination.
      observed.optBoolean("review")->patterns(learned).singleOrNull{
        it.optString("key")==recipe && it.optBoolean("made")
      }?:return false
      else->observed
    }
    if(receipt.isBlank() || receipt.length>160 || !eligible(learned,owner))return false
    val id=tags.of("turn",receipt)
    if(rows.any{id in it.receipts})return false
    // Independent searches can change strategy or disappear. Only their
    // own workflow needs separate evidence, not the unchanged phone leg.
    val consistent=previous?.takeIf{it.moves.size==moves.size && follows(it) && it.format==key.substringAfter("|:","")}
    // Changing the route or source invalidates the old association. It
    // takes two independent successes again before suggesting either one.
    for(row in rows.filter{it.data.optString("topic")==topic}+
        rows.filterNot{it.data.optString("topic")==topic}.drop(LIMIT-1)){
      row.owner.optJSONObject(FIELD)?.remove(row.data.getString("topic"))
    }
    val receipts=listOfNotNull(id,consistent?.receipts?.firstOrNull())
    val data=JSONObject().put("topic",topic).put("kind",kind).put("app",app).put("v",version).put("at",now)
      .put("receipts",JSONArray(receipts)).put("moves",JSONArray(moves))
    if(anchors.any{it.isNotEmpty()}){
      data.put("lastEntries",JSONArray(anchors))
      if(consistent!=null)data.put("anchors",JSONArray(anchors))
    }
    val records=owner.optJSONObject(FIELD)?:JSONObject().also{owner.put(FIELD,it)}
    records.put(topic,data)
    return true
  }

  private class Row(val owner:JSONObject,val data:JSONObject,val receipts:List<String>,val moves:List<String>){
    val key=owner.optString("key")
    val format=key.substringAfter("|:","")
    val entries=data.optJSONArray("lastEntries")
    // Older books could count the same gestures at different entrances.
    // Keep their last observation for relearning, but don't suggest it yet.
    val ready:Boolean get() {
      if(receipts.size!=2 || owner.optInt("count")<=0)return false
      val shared=data.optJSONArray("anchors")
      if(entries==null || shared==null)return entries==null && shared==null
      return entries.length()==moves.size && shared.length()==moves.size &&
        moves.indices.all{entries.optString(it)==shared.optString(it)}
    }
  }

  // One Keystore operation per lookup, even with hundreds of launcher
  // entries. The derived key is never persisted or sent to a model.
  private class Tags(secret:String) {
    private val mac=Mac.getInstance("HmacSHA256").apply{init(SecretKeySpec(secret.toByteArray(),"HmacSHA256"))}
    fun of(domain:String,input:String):String {
      val bytes=mac.doFinal((domain+"\n"+input).toByteArray())
      val hex="0123456789abcdef"
      return buildString(64){for(b in bytes){val n=b.toInt() and 255;append(hex[n shr 4]);append(hex[n and 15])}}
    }
  }

  companion object {
    const val RULE="\n一项只读 phone/inspect 可与独立的 search 并行，在顶层给这项查阅的 topic。仅描述可复用的查询方法。公开读数按时刻或日期分列时用字符串 \"topic\":\"series.hourly_readings\"，其他按实际目的用 kind.subject（kind 选 series/lookup/compare/detail/latest/summary，subject 是 2–40 个英文小写字母或下划线）。日期、地名和数值是临时参数，均不写入 topic。涉及私人资料、用户拒绝记忆或确认不了是否公开时才给 topic=false。previousSources 只作候选，不代替授权，优先当前要求并重新核对。"
    internal const val FIELD="appReadings"
    private const val LIMIT=8
    private const val MAX_MOVES=12
    private const val LIFETIME=14L*86400000
    private val kinds=setOf("series","lookup","compare","detail","latest","summary")
    private const val EXACT="exact"
    // A list of several HH:mm values can resemble a long contact number
    // to the generic note filter. The match tag still uses the full input.
    private val clock=Regex("""(?<!\d)(?:[01]?\d|2[0-3])[:：][0-5]\d(?!\d)""")
    private val calendar=Regex("""(?<![0-9A-Za-z_+./-])\d{4}-\d{2}-\d{2}(?![0-9A-Za-z_+./-])""")
    private fun safeRepeat(value:String):Boolean {
      if(RecentDialogue.safeQuestion(value)==null)return false
      // Only the local number check recognizes ISO dates. Keep the original
      // request for equality, and reject malformed dates and longer IDs.
      val checked=calendar.replace(value){match->
        try{java.time.LocalDate.parse(match.value);"date"}catch(_:java.time.DateTimeException){match.value}
      }
      return MemoryShelf.safe(checked.replace(clock,"time"))
    }
    private val actions=setOf("tap","left","right","up","down")
    private val subject=Regex("[a-z][a-z_]{0,38}[a-z]")
    private val pkg=Regex("[a-zA-Z_]\\w*(?:\\.[a-zA-Z_]\\w*)+")
    private val tag=Regex("[0-9a-f]{64}")
    private fun enabled(book:JSONObject)=book.opt("remember")==true && book.opt("auto")==true
    private fun tags(book:JSONObject,sign:(String)->String):Tags?=runCatching{
      val scope=book.getString("scope")
      val keys=JSONArray(scope)
      require(keys.length()==3 && (0..2).all{keys.opt(it) is String} && keys.getString(0).isNotBlank() &&
        PhoneIdentity.enabled(keys.getString(1)))
      Tags(sign("app-reading-v1\n"+scope).also{require(tag.matches(it))})
    }.getOrNull()

    // A parallel web task never supplies a phone target, a subject or an
    // approval. There must be exactly one independent read-only app leg.
    fun branch(steps:List<GoalStep>):GoalStep? =
      steps.singleOrNull{it.tool!="search"}?.takeIf{
        it.tool=="phone" && it.value=="inspect" && it.lookup==null
      }

    private fun readKey(key:String):Boolean {
      val codes=key.split('|')
      return SkillRecipes.valid(codes) && codes.count{it=="inspect"}==1 &&
        codes.all{it in setOf("inspect","search","search.refine") || it.startsWith(":")} &&
        ("search.refine" !in codes || "search" in codes)
    }

    fun prepare(book:JSONObject,plan:GoalPlan,topic:String,app:String,version:Long,sign:(String)->String)=
      prepare(book,plan,topic,app,version,"",sign)

    fun prepare(book:JSONObject,plan:GoalPlan,topic:String,app:String,version:Long,request:String,
                sign:(String)->String):AppReading? {
      if(!enabled(book) || version<=0L || app.length>255 || !pkg.matches(app) || plan.tail!=null || plan.readTopicDeclined ||
        plan.imageAfterRead || plan.imageAfterSearch || plan.continues || plan.fromMemory || plan.messagePicker)return null
      val step=branch(plan.steps)?:return null
      if(step.target.isBlank() || plan.subject?.playback==true ||
        step.objective.isBlank() || step.contactDetail.isNotBlank() || step.coverage !in setOf("","single") ||
        !MemoryPolicy.mayLearn(step.objective,request))return null
      // A missing topic permits only a local equality check on a public
      // request, never a new suggestion or a broader category match.
      val exact=topic.isEmpty()
      val kind=if(exact)EXACT else topic.substringBefore('.')
      if(exact){
        if(request.length !in 2..320 || !safeRepeat(request) || !safeRepeat(step.objective))return null
      }else if(kind !in kinds || !subject.matches(topic.substringAfter('.',"")) || "__" in topic)return null
      val recipe=MobileSkills.recipe(plan)
      if(!readKey(recipe.joinToString("|")) || plan.format.isNotEmpty() && !SkillRecipes.format(plan.format))return null
      val tags=tags(book,sign)?:return null
      val match=if(exact)tags.of("request",request) else tags.of("topic",topic)
      return AppReading(book.getString("scope"),book.optInt("revision"),tags,kind,match,
        tags.of("app",app),version,recipe.joinToString("|"))
    }

    // Avoid even querying the launcher for an unconfirmed or expired source.
    fun ready(book:JSONObject,now:Long=System.currentTimeMillis())=enabled(book) && rows(book,now).any{it.ready}
    fun canSuggest(book:JSONObject,now:Long=System.currentTimeMillis())=enabled(book) &&
      rows(book,now).any{it.ready && it.data.optString("kind")!=EXACT}

    fun suggestions(book:JSONObject,apps:List<Pair<String,String>>,version:(String)->Long,
                    sign:(String)->String):JSONArray?=suggestions(book,apps,version,System.currentTimeMillis(),sign)

    internal fun suggestions(book:JSONObject,apps:List<Pair<String,String>>,version:(String)->Long,now:Long,
                             sign:(String)->String):JSONArray? {
      if(!enabled(book) || apps.isEmpty())return null
      val ready=rows(book,now).filter{it.ready && it.data.optString("kind")!=EXACT}
      if(ready.isEmpty())return null
      val tags=tags(book,sign)?:return null
      // Only current launchable labels are eligible. Never resolve an
      // ambiguous package, alias or display name on behalf of the planner.
      val installed=apps.distinct()
      fun name(entry:Pair<String,String>)=java.text.Normalizer.normalize(entry.second.trim(),
        java.text.Normalizer.Form.NFKC).lowercase()
      val counts=installed.groupingBy(::name).eachCount()
      val available=installed.groupBy{it.first}.values.mapNotNull{it.singleOrNull()}.filter{
        counts[name(it)]==1 && MessageChannel.validLabel(it.second) && it.first.length<=255 && pkg.matches(it.first)
      }.associateBy{tags.of("app",it.first)}
      val result=JSONArray()
      val used=mutableSetOf<String>()
      for(row in ready){
        val (id,label)=available[row.data.optString("app")]?:continue
        if(id in used || runCatching{version(id)}.getOrNull()!=row.data.optLong("v"))continue
        used.add(id)
        result.put(JSONObject().put("app",label).put("kind",row.data.getString("kind")).apply{
          if(row.format.isNotBlank())put("format",row.format)
        })
        if(result.length()==2)break
      }
      return result.takeIf{it.length()>0}
    }

    private fun eligible(book:JSONObject,owner:JSONObject):Boolean {
      val key=owner.optString("key")
      if(owner.optBoolean("review") || !readKey(key))return false
      return !owner.optBoolean("made") || MobileSkills.reusable(book,key.split('|'))!=null
    }

    private fun parse(owner:JSONObject,key:String,record:JSONObject?,now:Long):Row? {
      if(record==null || !tag.matches(key) || record.optString("topic")!=key ||
        !tag.matches(record.optString("app")) || record.optLong("v")<=0L ||
        record.optString("kind")!=EXACT && record.optString("kind") !in kinds)return null
      val at=record.optLong("at")
      if(at<=0 || at>now || now-at>=LIFETIME)return null
      val runs=record.optJSONArray("receipts")?:return null
      val steps=record.optJSONArray("moves")?:return null
      if(runs.length() !in 1..2 || steps.length()>MAX_MOVES)return null
      val receipts=List(runs.length()){runs.optString(it)}
      val moves=List(steps.length()){steps.optString(it)}
      if(receipts.distinct().size!=receipts.size || receipts.any{!tag.matches(it)} || moves.any{it !in actions})return null
      return Row(owner,record,receipts,moves)
    }

    private fun patterns(book:JSONObject):List<JSONObject>{
      val rows=book.optJSONArray("patterns")?:return emptyList()
      return (0 until minOf(12,rows.length())).mapNotNull{rows.optJSONObject(it)}
    }
    private fun rows(book:JSONObject,now:Long):List<Row> = patterns(book).flatMap{owner->
      val records=owner.optJSONObject(FIELD)
      if(records==null || !eligible(book,owner))emptyList() else
        records.keys().asSequence().take(LIMIT).mapNotNull{parse(owner,it,records.optJSONObject(it),now)}.toList()
    }.sortedByDescending{it.data.optLong("at")}

    fun clear(book:JSONObject):Boolean {
      var changed=false
      for(owner in patterns(book))if(owner.remove(FIELD)!=null)changed=true
      return changed
    }
    fun prune(book:JSONObject,now:Long):Boolean {
      if(!enabled(book))return clear(book)
      var changed=false
      for(owner in patterns(book)){
        val records=owner.optJSONObject(FIELD)?:continue
        for(key in records.keys().asSequence().toList())if(parse(owner,key,records.optJSONObject(key),now)==null){
          records.remove(key)
          changed=true
        }
        if(records.length()==0){owner.remove(FIELD);changed=true}
      }
      return changed
    }
  }
}
