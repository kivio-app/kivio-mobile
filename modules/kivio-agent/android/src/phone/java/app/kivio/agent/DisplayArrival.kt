package app.kivio.agent

/** A valid display is a prerequisite here. A window may lag the launch,
 * disappear during navigation or be covered by another app. Never retry a
 * launch or a click just because its result hasn't become readable. */
internal class DisplayArrival {
  enum class Gap { NO_GROUP, EMPTY, COVERED, UNREADABLE, QUERY_FAILED }
  private var deadline:Long?=null
  var misses=0
    private set
  fun clear(){
    deadline=null
    misses=0
  }
  // Arm before dispatch or the first passive read. Polls, queued work and
  // Binder calls consume the same elapsed-time budget until verification.
  fun dueBy(now:Long,launching:Boolean):Long =
    deadline ?: (now + if(launching)12000L else 5200L).also{deadline=it}
  fun readable(launching:Boolean){
    if(launching)misses=0 else clear()
  }
  // The first protected-window check stays early. Once it returns a tree,
  // schedule the next check at the first instant the launch can be used.
  fun launchDelay(elapsed:Long,calculator:Boolean):Long?=when{
    calculator && elapsed<1250L->if(elapsed<600L)108L else 165L
    elapsed<610L->610L-elapsed.coerceAtLeast(0L)
    else->null
  }
  fun waitFor(now:Long,launching:Boolean,calculator:Boolean):Long?{
    val remaining=dueBy(now,launching)-now
    misses++
    if(remaining<=0L)return null
    val delay=when{
      calculator->CalculatorProgress.launchDelay(misses)
      misses<=3->240L
      else->420L
    }
    return minOf(delay,remaining)
  }
  fun mayOfferMain(code:Int)=code in setOf(DisplayTasks.ACTIVE,DisplayTasks.BLOCKED,
    DisplayTasks.NO_COMMAND,DisplayTasks.TASK_QUERY)

  fun launchFailure(app:String,mode:String,code:Int,english:Boolean):String{
    val host=when(mode){"shizuku"->"Shizuku";"lsposed"->"LSPosed";"root"->"Root";else->"ADB"}
    val detail=when(code){
      DisplayTasks.STALE->if(english)"Display or app changed before launch." else "启动前副屏或应用已变化"
      DisplayTasks.NO_ENTRY->if(english)"Launcher entry unavailable. Check that the app is enabled." else "桌面入口已失效，请检查应用是否启用"
      DisplayTasks.DENIED->if(english)"Android denied launch permission." else "系统拒绝了启动权限，请检查授权"
      DisplayTasks.BLOCKED->if(english)"Android declined to open this app on the display." else "系统未允许应用在副屏打开"
      DisplayTasks.NO_COMMAND->if(english)"The activity command could not start." else "无法运行系统的应用启动命令"
      DisplayTasks.COMMAND_ERROR->if(english)"The activity command returned an error." else "系统启动命令返回异常，已停止"
      DisplayTasks.COMMAND_TIMEOUT->if(english)"The activity command timed out. Launch not repeated." else "系统启动命令超时，未重复启动"
      DisplayTasks.NO_ACK->if(english)"Launch not acknowledged. Could not verify the task." else "未收到启动确认，也未核实副屏任务"
      DisplayTasks.TRANSPORT->if(english)"The display service did not confirm the request." else "未收到副屏服务的启动答复，请检查连接"
      DisplayTasks.TASK_QUERY->if(english)"Couldn't verify the main screen. Launch stopped." else "无法核对主屏正在使用的应用，已停止启动"
      DisplayTasks.DISPLAY_CHECK->if(english)"Couldn't validate the display. Launch stopped." else "无法核验副屏状态，未启动应用"
      DisplayTasks.USER_CHECK->if(english)"Couldn't verify the active Android user." else "无法核验当前 Android 用户，未启动应用"
      DisplayTasks.LOCK_CHECK->if(english)"Couldn't verify that the device is unlocked." else "无法核验解锁状态，未启动应用"
      DisplayTasks.CLIENT_CHECK->if(english)"Couldn't verify Kivio's identity." else "无法核验 Kivio 身份，未启动应用"
      DisplayTasks.ENTRY_QUERY->if(english)"Couldn't verify the launcher entry." else "无法核验应用的桌面入口，未启动应用"
      DisplayTasks.DISPATCH_ERROR->if(english)"Display launch interrupted. Not repeated." else "副屏启动请求中断，未重复启动"
      DisplayTasks.REPLY_ERROR->if(english)"Couldn't read the launch response. Not repeated." else "无法读取启动命令的答复，未重复启动"
      DisplayTasks.VERIFY_ERROR->if(english)"Couldn't verify the launched task. Not repeated." else "启动后无法核验副屏任务，未重复启动"
      DisplayTasks.APP_LAUNCH_ERROR->if(english)"Android launch interrupted. Not repeated." else "应用端启动请求中断，未重复启动"
      DisplayTasks.INACTIVE_USER->if(english)"Switch to the primary Android user to continue." else "请切换到机主用户后再试"
      DisplayTasks.LOCKED->if(english)"Unlock your phone to continue." else "请解锁手机后再试"
      else->if(english)"The display service failed during launch." else "副屏服务处理启动时出错"
    }
    return (if(english)"Display ready" else "副屏已创建")+" · $host · $app · $detail"
  }
  fun report(app:String,gap:Gap,launching:Boolean,english:Boolean):String{
    val detail=when(gap){
      Gap.NO_GROUP->if(english)"Accessibility didn't list the display for $app" else "无障碍服务未返回${app}所在的副屏，请检查手机操控连接"
      Gap.QUERY_FAILED->if(english)"Could not query windows for $app" else "查询${app}窗口时无障碍服务出错"
      Gap.EMPTY->if(english)if(launching)"No $app window appeared" else "$app closed its window"
        else if(launching)"未等到${app}窗口" else "${app}窗口已离开副屏"
      Gap.COVERED->if(english)"A different app is on top" else "当前窗口不属于${app}"
      Gap.UNREADABLE->if(english)"Could not read the $app window" else "暂时无法读取${app}窗口"
    }
    return if(english)"Display ready · $detail. To continue on your phone, ask to use the main screen."
      else "副屏已创建，$detail。若要改用主屏，请在指令中指定「在主屏」。"
  }
}
