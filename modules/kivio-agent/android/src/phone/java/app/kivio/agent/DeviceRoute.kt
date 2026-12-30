package app.kivio.agent

import org.json.JSONArray
import org.json.JSONObject

internal data class ScreenSharing(val model:String,val mode:String)

/** A model chooses the goal. This boundary decides what this particular phone can
 * do without extra privileges. Never take over the foreground for a background job. */
internal object DeviceRoute {
  // The planner describes the user's requested display. A stored preference
  // only applies to *unspecified* work. Auto never moves a task onto a
  // person's screen silently when the separate display is unavailable.
  enum class Entry { BACKGROUND, OFFER, VISIBLE }
  fun entry(surface:String,preference:String,setup:SetupStep):Entry = when {
    surface=="background" -> Entry.BACKGROUND
    surface=="visible" -> Entry.VISIBLE
    preference=="visible" -> Entry.VISIBLE
    preference=="background" || setup==SetupStep.READY -> Entry.BACKGROUND
    else -> Entry.OFFER
  }

  private fun answer(text:String, kind:String="", value:String="", label:String="", manual:Boolean=false)=
    JSONObject().put("text",text).put("direct",true).put("calls",JSONArray()).apply {
      if(kind.isNotBlank())put("action",JSONObject().put("kind",kind).put("value",value)
        .put("label",label).put("manual",manual))
      // Early replies either hand off to an action or explain why no device
      // operation ran. A local estimate is not proof of a device action.
      else put("completed",false)
    }

  fun missing(setup:SetupStep,english:Boolean=false):String=if(english)when(setup){
    SetupStep.UNSUPPORTED -> "The background display requires Android 14 or later"
    SetupStep.GET_SERVICE -> "Connect LSPosed, authorized root access or Shizuku to use a background display"
    SetupStep.START_SERVICE -> "Start the service in Shizuku"
    SetupStep.LINK -> "Authorize Shizuku to use a background display"
    SetupStep.ROOT -> "Verify root access to use a background display"
    SetupStep.CONTROLS -> "Enable Phone control to read app controls"
    SetupStep.RECONNECT -> "Phone control disconnected. Turn it off and back on in Settings"
    SetupStep.NOTIFICATIONS -> "Enable task notifications to track and stop background tasks"
    SetupStep.READY -> ""
  }else when(setup){
    SetupStep.UNSUPPORTED -> "独立后台需要 Android 14 或更高版本"
    SetupStep.GET_SERVICE -> "独立后台需要连接 LSPosed 系统框架、已授权的 Root 或 Shizuku"
    SetupStep.START_SERVICE -> "Shizuku 服务未运行，请在 Shizuku 中启动服务"
    SetupStep.LINK -> "授权 Shizuku 后即可使用独立后台"
    SetupStep.ROOT -> "请验证 Root 授权后继续使用独立副屏"
    SetupStep.CONTROLS -> "开启「手机操控」后才能读取应用控件"
    SetupStep.RECONNECT -> "手机操控已断开，请在设置中关闭后再开启"
    SetupStep.NOTIFICATIONS -> "开启任务通知后才能在后台查看进度和停止任务"
    SetupStep.READY -> ""
  }

  private fun setupHint(setup:SetupStep,english:Boolean,prefix:String=""):JSONObject {
    val hint=prefix+missing(setup,english)+(if(english)"." else "。")
    val label=when(setup){
      SetupStep.UNSUPPORTED,SetupStep.READY -> return answer(hint)
      SetupStep.CONTROLS -> if(english)"Enable Phone control" else "开启手机操控并继续"
      SetupStep.RECONNECT -> if(english)"Reconnect and continue" else "重新连接并继续"
      SetupStep.NOTIFICATIONS -> if(english)"Enable task notifications" else "开启任务通知并继续"
      SetupStep.START_SERVICE -> if(english)"Start Shizuku" else "启动 Shizuku 并继续"
      SetupStep.LINK -> if(english)"Authorize Shizuku" else "授权 Shizuku 并继续"
      SetupStep.ROOT,SetupStep.GET_SERVICE -> if(english)"Set up and continue" else "设置并继续"
    }
    return answer(hint,"prepareTask",label=label,manual=true).put("setupStep",setup.name)
  }

  private fun onScreen(plan:GoalPlan,prompt:String,apps:List<TargetApp>,
                       controls:SetupStep,reader:ScreenSharing?,entry:Entry,english:Boolean):JSONObject?{
    if(entry==Entry.BACKGROUND)return null
    val offer=entry==Entry.OFFER
    val goals=OnScreenGoal.resolve(plan,apps,prompt,reader!=null)?:return null
    val access=reader?.takeIf{goals.any{it.inspect}}
    val needsConsent=access?.mode=="once"
    val summary=goals.joinToString(" → "){it.caption(english)}
    val available=controls==SetupStep.READY
    fun t(zh:String,en:String)=if(english)en else zh
    val label=when(controls){
      SetupStep.READY->if(offer)t("在主屏继续","Continue on main screen") else t("在主屏执行","Run on main screen")
      SetupStep.CONTROLS->t("开启手机操控并继续","Enable Phone control")
      SetupStep.RECONNECT->t("重新连接并继续","Reconnect and continue")
      else->return null
    }
    val text=when(controls){
      SetupStep.READY->if(offer)t("可以在主屏完成「$summary」。","You can run $summary on the main screen.")
        else t("在主屏执行 · ","Run on main screen · ")+summary
      SetupStep.RECONNECT->t("手机操控已断开，重新连接后可在主屏继续。","Reconnect Phone control to continue on the main screen.")
      else->t("开启「手机操控」后，可在主屏完成「$summary」。","Enable Phone control to run $summary on the main screen.")
    }
    val disclosure=if(needsConsent)t("\n本次将把指定应用的可见文字发给 "+access!!.model+"，不含图片。",
      "\nThis will share visible text from the selected app with "+access.model+" once. Images are excluded.") else ""
    val button=if(needsConsent)if(available)t("本次允许并在主屏执行","Allow once on main screen")
      else t("本次允许并开启手机操控","Allow once and enable Phone control") else label
    return answer(text+disclosure,if(available)"onScreen" else "prepareTask",label=button,
      manual=offer || needsConsent || !available).put("setupStep",controls.name).put("sharing",access?.mode.orEmpty())
      .put("visibleApps",JSONArray(goals.map{it.app.packageId}))
  }

  fun direct(prompt:String, plan:GoalPlan, apps:List<TargetApp>, setup:SetupStep,
             controls:SetupStep=SetupStep.CONTROLS,reader:ScreenSharing?=null,
             preference:String="auto",english:Boolean=false,primaryApp:String?=null):JSONObject? {
    if(plan.device.isEmpty())return null
    fun t(zh:String,en:String)=if(english)en else zh
    fun open(app:TargetApp)=t("打开 ","Open ")+app.title
    val only=plan.steps.singleOrNull()
    if(only?.tool=="open"){
      val app=TaskRouter.bind(only.target,apps,prompt)
        ?:return answer(t("没有找到唯一可打开的应用。请告诉我桌面上显示的应用名。","I couldn't identify a single app. What name appears on your home screen?"))
      // "open" is the planner's hand-off verb. Only an explicit background
      // plan keeps an open-only target away from the user.
      if(only.surface!="background")return answer(open(app),"visibleApp",app.packageId,open(app))
    }
    if(plan.device.any{it.surface=="visible"} && plan.device.any{it.surface=="background"})
      return answer(t("这组步骤要求不同的屏幕，请分开执行。未切换前台应用。","These steps use different displays. Run them separately. No apps were switched."))
    val requested=plan.device.firstOrNull{it.surface=="visible"||it.surface=="background"}?.surface.orEmpty()
    // A launch on another display can move an existing task, or be rejected as ACTIVE.
    // Only offer to continue an ordinary read in place. A named display always wins.
    val inPlace=preference=="auto" && requested.isEmpty() && controls==SetupStep.READY &&
      primaryApp!=null && reader!=null && only?.tool=="phone" && only.value=="inspect" &&
      only.lookup==null && TaskRouter.bind(only.target,apps,prompt)?.packageId==primaryApp
    val entry=if(inPlace)Entry.OFFER else entry(requested,preference,setup)
    when(requested){
      "background"->AgentTiming.ROUTE_ISOLATED
      "visible"->AgentTiming.ROUTE_PRIMARY
      else->AgentTiming.ROUTE_DEFAULT
    }.mark()
    when(entry){
      Entry.OFFER->AgentTiming.ROUTE_OFFER
      Entry.VISIBLE->AgentTiming.ROUTE_VISIBLE
      Entry.BACKGROUND->AgentTiming.ROUTE_BACKGROUND
    }.mark()
    onScreen(plan,prompt,apps,controls,reader,entry,english)?.let{answer->
      if(entry==Entry.OFFER && only?.tool=="calculate"){
        CalculatorGoal.formula(only.value)?.let{calc->
          answer.put("text",calc.summary+"\n"+t("已在本机计算，可在主屏用计算器核对。","Calculated locally. You can check it in Calculator on the main screen."))
        }
      }
      return answer
    }
    if(only?.tool=="calculate"){
      val calc=CalculatorGoal.formula(only.value)
      if(calc!=null){
        val app=calc.target(apps)
        val summary=calc.summary+"\n"+t("已在本机计算，未操作计算器。","Calculated locally without opening Calculator.")
        if(app==null)return answer(summary+t("未找到可用的计算器应用。"," No calculator app was found."))
        if(entry==Entry.VISIBLE)return answer(summary,"visibleApp",app.packageId,open(app),true)
        // Missing and auto surfaces use the same isolated display as an
        // explicit background request. Resume this plan once after setup.
        if(setup!=SetupStep.READY)return setupHint(setup,english,summary+"\n")
      }
    }
    val visible=entry==Entry.VISIBLE
    if(setup==SetupStep.READY && !visible)return null
    if(only?.tool=="phone" && visible){
      val app=TaskRouter.bind(only.target,apps,prompt)
        ?:return answer(t("没有找到唯一可操作的应用，请核对应用名。","I couldn't identify a single app. Please check the name."))
      return answer(t("可以直接打开应用，由你继续操作。","You can open the app and continue manually."),"visibleApp",app.packageId,open(app),true)
    }
    if(!visible && setup==SetupStep.UNSUPPORTED)
      return answer(missing(setup,english)+t("。可以明确说“在前台操作”。",". You can ask to use the main screen."))
    if(visible)return answer(t("这组操作需要切换前台应用。请拆开操作，或让我在独立后台完成。","This requires switching apps. Split the steps or use a background display."))
    return setupHint(setup,english,if(plan.steps.size>1)t("应用操作尚未开始。","No app actions have started. ") else "")
  }
}
