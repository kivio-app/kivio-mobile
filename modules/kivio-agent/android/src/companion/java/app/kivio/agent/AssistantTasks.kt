package app.kivio.agent
import android.content.Context

internal object AssistantTasks {
  fun mini(root:android.widget.FrameLayout,key:String,chat:String,expand:()->Unit):MiniDisplay?=null
  fun preview(panel:AssistantPanel,key:String,closed:()->Unit):WakePreview?=null
  fun startVisible(activity:android.app.Activity,q:String,plan:GoalPlan,ticket:SetupTicket,report:PhoneHost.TaskTurn)="手机任务未启用"
  fun visible(c:Context,id:String):android.content.Intent=error("unavailable")
  fun canSearchInBackground(c:Context,surface:String,preference:String)=false
  fun messageRoute(c:Context,draft:MessageRequest,preference:String)=MessageRoute()
  fun unresolved(c:Context,q:String,plan:GoalPlan,english:Boolean):TaskHelp?=null
  fun direct(c:Context,q:String,plan:GoalPlan,profile:String):org.json.JSONObject?=null
  fun messengers(c:Context,explicit:String="")=emptyList<MessageChannel>()
  fun canCheckApps()=false
  fun availableCandidates(c:Context,names:List<String>)=emptyList<String>()
  fun options(c:Context,names:List<String>)=emptyList<String>()
  fun appMatches(c:Context,names:List<String>)=emptyMap<String,List<String>>()
  fun confirmedApp(c:Context,name:String):String?=null
  fun mentionsCapability(text:String,target:String)=false
  fun readCapability(c:Context,name:String,id:String):String?=null
  fun readApps(c:Context,prompt:String="")=emptyList<Pair<String,String>>()
  fun readApp(c:Context,target:String,prompt:String):String?=null
  fun permitsOpen(c:Context,packageId:String,edits:List<String>)=false
  fun appLabels(c:Context)=emptyList<String>()
  fun controlConnected()=false
  fun canReadPosts(c:Context,target:String,prompt:String)=false
  fun prepareVisible(ticket:SetupTicket)=Unit
  fun capabilities(c:Context)=org.json.JSONObject()
  fun start(c:Context,q:String,plan:GoalPlan,report:PhoneHost.TaskTurn,expected:String)="手机任务未启用"
  fun guide(key:String?,text:String)=false
  fun command(command:String,key:String?)=Unit
}
