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
  private var offered=false
  private var consumed=false

  // Called only after a verified transition. A repeated swipe depends on
  // the current viewport, so remember the direction, never a repeat count.
  @Synchronized fun step(move:String) {
    if(consumed || moves.size>=MAX_MOVES)return
    val action=move.removePrefix("scroll_")
    if(action in actions && moves.lastOrNull()!=action)moves.add(action)
  }

  @Synchronized fun hint(book:JSONObject,now:Long=System.currentTimeMillis()):JSONObject? {
    if(consumed || !enabled(book) || book.optString("scope")!=scope || book.optInt("revision")!=revision)return null
    val row=rows(book,now).singleOrNull{it.data.optString("topic")==topic}?:return null
    if(!row.ready || !matches(row) || recipe!="inspect" && recipe!=row.key)return null
    val method=row.data.getJSONArray("moves")
    if(method.length()==0 && row.format.isBlank())return null
    offered=true
    return JSONObject().put("moves",JSONArray(method.toString())).apply {
      if(row.format.isNotBlank())put("format",row.format)
    }
  }

  private fun matches(row:Row)=row.data.optString("app")==app && row.data.optLong("v")==version &&
    row.data.optString("kind")==kind

  @Synchronized fun record(learned:JSONObject,receipt:String,completed:Boolean,now:Long=System.currentTimeMillis()):Boolean {
    if(consumed)return false
    consumed=true
    if(!enabled(learned) || learned.optString("scope")!=scope || now<=0L ||
      learned.optInt("revision")!=(if(completed)revision+1 else revision))return false
    val rows=rows(learned,now)
    val previous=rows.singleOrNull{it.data.optString("topic")==topic}
    if(!completed){
      if(!offered || previous==null || !matches(previous))return false
      previous.owner.optJSONObject(FIELD)?.remove(topic)
      return true
    }
    val owner=learned.optJSONArray("patterns")?.optJSONObject(0)?:return false
    if(owner.optString("key")!=recipe || receipt.isBlank() || receipt.length>160 || !eligible(learned,owner))return false
    val id=tags.of("turn",receipt)
    if(rows.any{id in it.receipts})return false
    val consistent=previous?.takeIf{matches(it) && it.key==recipe && it.moves==moves}
    // Changing the route or source invalidates the old association. It
    // takes two independent successes again before suggesting either one.
    for(row in rows.filter{it.data.optString("topic")==topic}+
        rows.filterNot{it.data.optString("topic")==topic}.drop(LIMIT-1)){
      row.owner.optJSONObject(FIELD)?.remove(row.data.getString("topic"))
    }
    val receipts=listOfNotNull(id,consistent?.receipts?.firstOrNull())
    val data=JSONObject().put("topic",topic).put("kind",kind).put("app",app).put("v",version).put("at",now)
      .put("receipts",JSONArray(receipts)).put("moves",JSONArray(moves))
    val records=owner.optJSONObject(FIELD)?:JSONObject().also{owner.put(FIELD,it)}
    records.put(topic,data)
    return true
  }

  private class Row(val owner:JSONObject,val data:JSONObject,val receipts:List<String>,val moves:List<String>){
    val key=owner.optString("key")
    val format=key.substringAfter("|:","")
    val ready get()=receipts.size==2 && owner.optInt("count")>=2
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
    const val RULE="\n单应用只读 phone/inspect 在顶层给 topic。仅描述可复用的查询方法。公开读数按时刻或日期分列时用字符串 \"topic\":\"series.hourly_readings\"，其他按实际目的用 kind.subject（kind 选 series/lookup/compare/detail/latest/summary，subject 是 2–40 个英文小写字母或下划线）。日期、地名和数值是临时参数，均不写入 topic。涉及私人资料、用户拒绝记忆或确认不了是否公开时才给 topic=false。previousSources 只作候选，不代替授权，优先当前要求并重新核对。"
    internal const val FIELD="appReadings"
    private const val LIMIT=8
    private const val MAX_MOVES=6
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

    fun prepare(book:JSONObject,plan:GoalPlan,topic:String,app:String,version:Long,sign:(String)->String)=
      prepare(book,plan,topic,app,version,"",sign)

    fun prepare(book:JSONObject,plan:GoalPlan,topic:String,app:String,version:Long,request:String,
                sign:(String)->String):AppReading? {
      if(!enabled(book) || version<=0L || app.length>255 || !pkg.matches(app) || plan.tail!=null || plan.readTopicDeclined ||
        plan.imageAfterRead || plan.imageAfterSearch || plan.continues || plan.fromMemory || plan.messagePicker)return null
      val step=plan.steps.singleOrNull()?:return null
      if(step.tool!="phone" || step.value!="inspect" || step.target.isBlank() || step.lookup!=null ||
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
      if(recipe.firstOrNull()!="inspect" || plan.format.isNotEmpty() && !SkillRecipes.format(plan.format))return null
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
      if(owner.optBoolean("review") || key!="inspect" && !(key.startsWith("inspect|:") &&
        SkillRecipes.format(key.removePrefix("inspect|:"))))return false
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
