package app.kivio.agent

/**
 * A one-shot local receipt, not an execution capability. Only fixed outcomes
 * can update the originating turn. No host, folder, transcript or credentials.
 */
internal class ComputerReceipt(
  val id:String,private val turn:Any,private val delivery:String,private val created:Long,
) {
  private var closed=false
  fun complete(key:String,current:Any?,outcome:String,now:Long,english:Boolean):String? {
    if(closed || key.isBlank() || id!=key || turn!==current || now-created !in 0..300_000L)return null
    fun t(zh:String,en:String)=if(english)en else zh
    val line=when(outcome){
      "missing"->t("没有找到对应的电脑或工作区。原指令已保留。","No matching computer or workspace. Your request is still here.")
      "changed"->t("未完成交接，请核对电脑连接和目标会话。","Handoff stopped. Check the connection and destination.")
      "cancelled"->t("已取消交接，未发送。","Handoff cancelled. Nothing sent.")
      "failed"->if(delivery in setOf("","request","inspect"))
          t("电脑收到消息，但执行失败。请查看电脑会话。","The computer received the message but execution failed.")
        else return null
      "unknown"->t("交接未确认，请在电脑会话中核对。","Handoff unconfirmed. Check the chat on your computer.")
      "submitted"->if(delivery in setOf("","request","inspect"))
          t("已提交到电脑对话。可在「电脑」查看进度。","Submitted to the desktop chat. Check Computer for progress.")
        else return null
      "opened"->when(delivery){
        "terminal"->t("已转到电脑终端，未输入命令。","Switched to the desktop terminal. No commands entered.")
        "diff"->t("已转到电脑上的项目改动。","Switched to the project's changes.")
        "files"->t("已转到电脑上的项目文件。","Switched to the project's files.")
        "open"->t("已定位到电脑工作区。","Located the workspace on your computer.")
        else->return null
      }
      else->return null
    }
    closed=true
    return line
  }
}
