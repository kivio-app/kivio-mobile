package app.kivio.agent

/** Losing the accessibility session is distinct from losing a virtual
 * display. Neither a new service nor a new display inherits earlier work. */
internal enum class DisplayLoss(private val zh:String,private val en:String) {
  DISABLED("手机操控已关闭，请在无障碍设置中重新开启。","Phone control was turned off in Accessibility."),
  REBOUND("手机操控服务已重新连接，旧操作已停止。","Phone control reconnected. The previous operation was stopped."),
  DISCONNECTED("手机操控服务连接中断，请等服务恢复后重试。","Phone control disconnected. Retry when the service reconnects."),
  HOST("副屏服务已断开，需要重新建立副屏。","The display service disconnected. A new display is required."),
  ACCESS("副屏授权服务不可用，请检查连接。","Display authorization is unavailable. Check the connection."),
  DISPLAY("独立副屏已关闭，需要重新建立副屏。","The virtual display closed. A new display is required."),
  OWNER("副屏已更换，本次操作已停止。","The virtual display changed. This task was stopped."),
  LOCKED("手机已锁定，任务已停止。","Phone locked. Task stopped.");

  fun message(english:Boolean)=if(english)en else zh
  // This only exposes an explicit new request. Never replay a gesture.
  fun mayRetry(readOnly:Boolean,uncertain:Boolean)=readOnly && !uncertain &&
    this in setOf(REBOUND,DISCONNECTED,HOST,DISPLAY)
  companion object {
    fun controls(enabled:Boolean,reconnected:Boolean)=when{
      !enabled->DISABLED
      reconnected->REBOUND
      else->DISCONNECTED
    }
  }
}
