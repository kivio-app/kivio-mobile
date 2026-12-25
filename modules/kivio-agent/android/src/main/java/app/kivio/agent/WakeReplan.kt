package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

/** One tool-free decision by the chat owner. The only possible tool proposal
 * is a new public lookup. No screen, prior tool output or grant is an input. */
internal object WakeReplan {
  const val RULE="""读屏没有取得可用于回答的证据。只按用户原话规划，不假设看到了任何画面。只返回一个 JSON 对象。
goal 是最新一句。若有 recentDialogue，按先后结合其中的问题、交付要求和本轮更正。取消返回 {"tool":"cancel"}，独立的新任务返回 {"tool":"new"} 交给手机重新规划。没有 recentDialogue 时这两项不可用。
只有原话已足够确定一个公开查证目标、允许公开检索且不依赖画面内容时，用 {"tool":"search","target":"网页","value":"原话中的主体 关键词"}。只摘用户给出的公开关键词，详细查证可加 "requireBody":true。手机另行保留所有原始要求。
缺少必要信息、只有画面才能证实、涉及个人资料或指定渠道时，用 {"tool":"ask","value":"只问缺失信息的一个简短问句？"}。不得输出答案、授权、操作或其他字段。"""
  private val limited=Regex("""取消|停止|算了|别继续|不再|不准|不可以|不允许|别联网|仅限|只能|仅凭|仅根据|只根据|只允许|只用|仅用|只从|仅从|限于|拒绝|\b(?:cancel|stop|offline|solely|exclusively|never mind|nevermind|no internet|no search)\b""",RegexOption.IGNORE_CASE)

  private fun safe(text:String)=MemoryShelf.safe(text) && RecentDialogue.safeQuestion(text)==text

  fun decide(goal:String,recent:JSONArray?,ask:(String)->String):GoalStep? {
    if(!safe(goal))return null
    val request=JSONObject().put("goal",goal)
    val words=mutableListOf<String>()
    if(recent==null)request.put("status",RecentDialogue.SCREEN_INCOMPLETE)
    else {
      if(recent.length() !in 1..3)return null
      for(i in 0 until recent.length()){
        val row=recent.optJSONObject(i)?:return null
        val prompt=row.opt("prompt") as? String?:return null
        if(row.length()!=2 || row.opt("text")!=RecentDialogue.SCREEN_INCOMPLETE || !safe(prompt))return null
        words+=prompt
      }
      if(cancelsTask(goal))return GoalStep("cancel")
      request.put("recentDialogue",recent)
    }
    words+=goal
    // Keep transport errors and cancellation outside the protocol parser.
    val raw=ask(request.toString())
    val response=runCatching{PlanWire.envelope(raw) as? JSONObject}.getOrNull()?:return null
    val tool=response.opt("tool") as? String?:return null
    when(tool){
      "new","cancel"->return if(recent!=null && response.length()==1)GoalStep(tool) else null
      "ask"->if(response.length()!=2 || response.opt("value") !is String)return null
      "search"->{
        if(response.opt("target")!="网页" || response.opt("value") !is String ||
           response.has("requireBody") && response.opt("requireBody") !is Boolean ||
           response.keys().asSequence().any{it !in setOf("tool","target","value","requireBody")})return null
      }
      else->return null
    }
    val step=runCatching{GoalPlan.decode(raw).steps.singleOrNull()}.getOrNull()?:return null
    if(tool=="ask")return step.takeIf{safe(it.value) && it.value.last() in "?？"}
    // Reconstruct the verification goal locally. Do not let a shorter query
    // replace a requested deliverable, a correction or a source restriction.
    val objective=words.joinToString(" ")
    if(objective.length>320 || limited.containsMatchIn(objective) || PublicSearch.parallel(objective)!=null ||
       !PublicSearch.backupGrounded(PublicSearch.sourceScope(objective),step.value) ||
       !PublicSearch.query(step,objective).canSwitchIndex)return null
    val search=step.copy(objective=objective)
    return search.takeIf{PublicSearch.planned(it,objective).canSwitchIndex}
  }
}
