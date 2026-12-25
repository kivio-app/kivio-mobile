package app.kivio.agent

import org.json.JSONObject

/** A composer capability boundary. Never infer a mode change from user or model text. */
internal object ChatMode {
  const val STYLE="用用户的语言先回答结论。简单问题直接说，多项内容分组，每个要点单独一行，用短段落或 Markdown 列表，避免整段加粗。解释操作、讨论、引用和草拟不等于请你执行。"

  fun only(request:JSONObject,interactive:Boolean):Boolean {
    if(!request.has("chatOnly"))return false
    require(request.opt("chatOnly") is Boolean)
    if(!request.getBoolean("chatOnly"))return false
    require(interactive && !request.optBoolean("deviceOnly") && request.optString("skill").isBlank() &&
      request.optString("clientTurn").isBlank() && request.optString("ticket").isBlank() && !request.has("artReference"))
    return true
  }

  fun allowPlan(only:Boolean,revision:Boolean,document:String,deviceOnly:Boolean)=
    !only && !revision && document.isBlank() && !deviceOnly

  // The SDK enforces this at registration. Reject an incompatible bridge
  // response as well so no action, handoff or preview can escape to finish().
  fun validate(reply:JSONObject){
    if(reply.has("error"))return
    require(reply.optString("text").isNotBlank() && reply.optJSONArray("calls")?.length()==0)
    require(listOf("action","draft","messagePlan","devicePlan","researchPlan","setupPlan",
      "question","desktop","clientTurn","procedure","artReview").all{reply.isNull(it)})
  }
}
