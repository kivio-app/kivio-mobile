package app.kivio.agent

import org.json.JSONObject

/** A short-lived reference to the user's own public question. The model
 * decides whether it applies. Never replay a tool call or old permission. */
internal class ResearchFollowUp private constructor(
  private val owner:JSONObject,private val scope:String,private val planner:String,
  private val at:Long,private val subject:String,private val terms:String,private val ownerOnly:Boolean
){
  fun next(last:JSONObject?,currentScope:String,configured:String,now:Long,prompt:String):Read?{
    if(last!==owner || scope!=currentScope || planner!=configured ||
        now-at !in 0L until SetupTicket.TTL || !eligible(owner))return null
    return Read(subject,terms,prompt,owner.opt("completed")==false,ownerOnly)
  }

  class Read(val subject:String,private val terms:String,private val prompt:String,val unresolved:Boolean=false,
             val ownerOnly:Boolean=false){
    fun reference()=JSONObject().put("request",subject).put("unresolved",unresolved)
      .apply{if(terms.isNotBlank())put("query",terms)}
    fun bind(plan:GoalPlan):GoalPlan{
      if(!plan.continues)return plan
      // Reusing a subject in a reviewable proposal is not permission to
      // repeat an old lookup or to inherit the previous method.
      if(plan.tail==null && plan.steps.singleOrNull()?.tool==ArtPlan.TOOL)return plan.copy(continues=false)
      PlanRepair.SOURCE.ensure(plan.tail==null && plan.steps.all{step->
        when(step.tool){
          "phone"->step.value=="inspect" && step.lookup==null && step.objective.isNotBlank() &&
            AgentContext.namedApp(prompt,step.target)
          "search","chat","ask"->true
          else->false
        }
      })
      return plan
    }
    fun request(plan:GoalPlan):String?{
      if(!plan.continues || plan.steps.none{it.tool=="search" || it.tool=="phone"})return null
      return PublicWeb.compact(prompt,8000)+" "+if(terms.isBlank() || subject==terms)subject else "$subject ($terms)"
    }
    fun rebind(turn:JSONObject,scope:String,planner:String,now:Long,viaChat:Boolean=false)=
      ResearchFollowUp(turn,scope,planner,now,subject,terms,ownerOnly || viaChat)
  }

  companion object {
    const val RULE="""researchReference 是同一对话上一轮的公开问题，可附实际检索词。unresolved=true 表示尚缺能回答该问题的证据。结合本轮 goal 自行判断是否延续、修正途径、改要其他交付物、停止或换题。只补充查阅途径时保留原主题和核实标准，不重复询问已有信息。继续查证时在顶层写 "continues":true，合并原主题与最新要求，重新选择查法。用户要求换到应用查证用 phone，target 照录本轮应用名，value=inspect，objective 写完整独立的主题和证据要求，普通话题省略 lookup。应用和权限交本机核验，不要凭空拒绝或要求截图。只打开首页用 open。新任务、仅打开、取消或基于原主题另做创作都不继承查证步骤或授权。"""
    private fun eligible(turn:JSONObject)=turn.optString("file").isBlank() && !turn.optBoolean("chatOnly") &&
      !turn.optBoolean("priorProvider") && !turn.optBoolean("contextRestricted") &&
      listOf("privateResult","error","action","draft","batch","originalPrompt","art","attachment","document","guidance")
        .none{turn.has(it)}
    private fun publicReceipt(turn:JSONObject):Boolean{
      val trace=turn.optJSONArray("activity")?:return false
      var searched=false
      for(i in 0 until trace.length()){
        val event=trace.optJSONObject(i)?:return false
        when(event.optString("kind")){
          "plan","retry"->Unit
          "search"->{
            if(event.optString("target") !in setOf("网页","Web","X (Web)") ||
               event.optString("state") !in setOf("done","partial","empty","failed"))return false
            searched=true
          }
          else->return false
        }
      }
      return searched
    }
    fun remember(turn:JSONObject,scope:String,planner:String,now:Long,query:PublicLookup.Query,route:SearchRoute,
                 previous:Read?=null,viaChat:Boolean=false):ResearchFollowUp?{
      if(!eligible(turn) || query.source!="网页" || query.siteDenied)return null
      val attempted=route.history(listOf(query.text)).isNotEmpty()
      if(turn.has("activity") && !publicReceipt(turn) || !attempted && !turn.has("activity"))return null
      val prompt=RecentDialogue.safeQuestion(turn.optString("prompt"))?:return null
      val subject=previous?.subject?:PublicWeb.compact(prompt,320)
      val terms=query.text.takeIf{attempted && query.requiredSite.isBlank() &&
        query.posts!=PublicLookup.PostAccess.REQUIRED_X && PublicWeb.indexTerm(it)}.orEmpty()
      return ResearchFollowUp(turn,scope,planner,now,subject,terms,viaChat || previous?.ownerOnly==true)
    }
  }
}
