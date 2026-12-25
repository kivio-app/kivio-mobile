package app.kivio.agent

import android.app.Activity
import android.app.ActivityManager
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

internal object PhoneActions {
  fun device(context: Context, base: String): String {
    val m = ActivityManager.MemoryInfo()
    context.getSystemService(ActivityManager::class.java).getMemoryInfo(m)
    fun gb(bytes: Long) = String.format(Locale.ROOT, "%.1f GB", bytes / 1073741824.0)
    val psi = runCatching { File("/proc/pressure/memory").useLines { it.firstOrNull()?.substringAfter("avg10=")?.substringBefore(" ") } }.getOrNull()
    return "设备内存" + (if (m.lowMemory) "紧张，建议关闭不用的应用。" else "充足。") +
      "\n\n- 可用内存 " + gb(m.availMem) + " / " + gb(m.totalMem) +
      "\n- 已使用约 " + ((m.totalMem-m.availMem)*100/m.totalMem.coerceAtLeast(1)) + "%" +
      (if (psi != null) "\n- 近 10 秒内存压力 $psi%" else "") + "\n- 可用存储 " + gb(context.filesDir.usableSpace) +
      "\n\n" + base.replace("\n", "  \n")
  }

  // Only the current visible assistant may request an early progress check.
  // The callback carries an opaque id, never page contents or a reply.
  internal var displayEnded: ((String,Boolean) -> Unit)? = null
  internal var researchReady: ((String,String) -> Unit)? = null
  @Volatile var background:String? = null
  @Volatile var reportedInChat=false
  @Volatile var lastTask:String? = null
    set(value){if(value==null)reportedInChat=false;field=value}
  @Volatile var taskPhase:String? = null
  @Volatile var taskKey:String? = null
  // Immutable after publication. No screen pixels, window text or access tokens.
  @Volatile var stage:JSONObject? = null
  fun currentStage()=stage?.takeIf{it.optString("key")==taskKey && background!=null}
  fun taskStatus()=JSONObject().put("taskStage",currentStage()).put("background",background).put("taskResult",lastTask.takeUnless{reportedInChat}).put("taskPhase",taskPhase).put("taskKey",taskKey)
  const val TASK_CHANNEL="kivio-navigation"
  private fun channelBlocked(context:Context)=Build.VERSION.SDK_INT>=26 &&
    context.getSystemService(NotificationManager::class.java).getNotificationChannel(TASK_CHANNEL)?.importance==NotificationManager.IMPORTANCE_NONE

  fun taskNotifications(context:Context)=context.getSystemService(NotificationManager::class.java).areNotificationsEnabled() &&
    !channelBlocked(context)

  fun openNotifications(activity:Activity) {
    val app=Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,activity.packageName)
    if(channelBlocked(activity) && activity.getSystemService(NotificationManager::class.java).areNotificationsEnabled()){
      val channel=Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE,activity.packageName).putExtra(Settings.EXTRA_CHANNEL_ID,TASK_CHANNEL)
      if(runCatching{ activity.startActivity(channel) }.isSuccess)return
    }
    activity.startActivity(app)
  }
  // Android can keep the user's switch on after disconnecting the service.
  // Read only our own entry. Never change the system setting from the app.
  fun controlsEnabled(context:Context):Boolean {
    val own=ComponentName(context,"app.kivio.agent.ClickService")
    return runCatching{
      Settings.Secure.getString(context.contentResolver,Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        .orEmpty().splitToSequence(':').any{ComponentName.unflattenFromString(it)==own}
    }.getOrDefault(false) || runCatching{
      context.getSystemService(android.view.accessibility.AccessibilityManager::class.java)
        .getEnabledAccessibilityServiceList(android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
        .any { val s=it.resolveInfo.serviceInfo; s.packageName==own.packageName && s.name==own.className }
    }.getOrDefault(false)
  }
  fun status(context:Context,profile:String):JSONObject {
    val enabled=controlsEnabled(context)
    val device=ConnectionPermission.status(context,profile)
    val task=taskStatus()
    task.keys().forEach {key->device.put(key,task.get(key))}
    return device.put("accessibility",enabled)
      .put("camera",context.checkSelfPermission(android.Manifest.permission.CAMERA)==0)
      .put("backgroundAllowed",context.getSystemService(android.os.PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName))
      .put("voiceReady",KivioVoiceService.ready())
      .put("voiceWindow",KivioVoiceService.windowState())
      .put("voiceActive",runCatching { android.service.voice.VoiceInteractionService.isActiveService(
        context,ComponentName(context,KivioVoiceService::class.java)) }.getOrDefault(false))
      .put("microphone",context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==0)
      .put("speech", VoicePolicy.local(context))
      .put("systemSpeech",VoicePolicy.system(context))
      .put("cloudSpeech",VoiceOptions.name(context,false))
      .put("cloudRead",VoiceOptions.name(context,true))
      .put("promoted",LiveStatus.canPromote(context))
      .put("promotionSettings",LiveStatus.settings(context)!=null)
      .put("notification",taskNotifications(context))
  }

  fun assistantEnabled(context: Context) = if (Build.VERSION.SDK_INT >= 29)
    context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true
  else Settings.Secure.getString(context.contentResolver, "assistant")?.startsWith(context.packageName + "/") == true

  private fun activities(context: Context) = context.packageManager.queryIntentActivities(
    Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0
  ).filter { it.activityInfo.exported && it.activityInfo.packageName != context.packageName }

  fun installedVersion(context:Context,product:String):String?{
    val pm=context.packageManager
    val id=InstalledRelease.resolve(product,activities(context).asSequence().map{
      it.activityInfo.packageName to it.loadLabel(pm).toString()
    })?:return null
    return InstalledRelease.clean(pm.getPackageInfo(id,0).versionName)
  }

  fun applications(context: Context): String {
    val result = JSONArray()
    activities(context).distinctBy { it.activityInfo.packageName }.sortedBy { it.loadLabel(context.packageManager).toString() }.forEach {
      result.put(JSONObject().put("name",it.loadLabel(context.packageManager).toString()).put("id",it.activityInfo.packageName))
    }
    return result.toString()
  }

  // Some system settings apps only expose the list. In that case ask the list to
  // highlight our own service, leaving the switch entirely under the user's control.
  fun openAccessibility(activity:Activity) {
    val id=ComponentName(activity,"app.kivio.agent.ClickService").flattenToString()
    val detail=Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS").putExtra(Intent.EXTRA_COMPONENT_NAME,id)
    if(runCatching{activity.startActivity(detail)}.isSuccess)return
    val key=":settings:fragment_args_key"
    val args=Bundle().apply{putString(key,id)}
    activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      .putExtra(key,id).putExtra(":settings:show_fragment_args",args))
  }

  fun setupIntent(context:Context, token:String):Intent {
    val ticket=checkNotNull(PhoneHost.get(context).setupFor(token)){"EXPIRED_PHONE_SETUP"}.first
    AssistantTasks.prepareVisible(ticket)
    return Intent().setClassName(context,"app.kivio.agent.BackgroundActivity").putExtra("setupTurn",token)
  }

  fun perform(activity: Activity, kind: String, value: String) {
    if(kind==MessageRequest.KIND || kind==MessageRequest.CANCEL){
      check(activity.hasWindowFocus() && !activity.isFinishing && !activity.isDestroyed &&
        PhoneHost.get(activity).reviewMessage(value,kind==MessageRequest.KIND))
      return
    }
    val intent = when (kind) {
      "linux" -> Intent().setClassName(activity,"app.kivio.agent.LinuxActivity")
      "automation" -> Intent().setClassName(activity,"app.kivio.agent.AutomationActivity").putExtra("draft",value)
      "prepareTask" -> setupIntent(activity,value)
      "lsposed" -> return ConnectionPermission.manageModule(activity)
      "pauseTask","resumeTask","stopTask","allowTask","rememberTask","forgetAccess","allowElements","allowImages","visibleText","visibleImage","visibleOff" -> return ConnectionPermission.control(activity,kind,value)
      "power" -> Intent().setClassName(activity,"app.kivio.agent.DeviceActivity")
      // ROLE_ASSISTANT can be available but not requestable (including on AOSP 15).
      // Open the assistant picker directly instead of launching a role prompt that
      // immediately cancels. The JS caller falls back to the default apps list.
      "testVoice" -> return KivioVoiceService.test(activity)
      "tryAssistant" -> Intent(activity,TryAssistantActivity::class.java)
      "assistant" -> Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)
      "shizuku" -> return ConnectionPermission.open(activity)
      "permissions" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+activity.packageName))
      "accessibility" -> return openAccessibility(activity)
      "notifications" -> return openNotifications(activity)
      "powerGesture","navigationGesture" -> return AssistantRoutes.open(activity,kind=="powerGesture")
      "batteryAccess" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
      "liveSettings" -> {
        val settings=LiveStatus.settings(activity)
        if(settings!=null && runCatching { activity.startActivity(settings) }.isSuccess)return
        return openNotifications(activity)
      }
      "tts" -> Intent("com.android.settings.TTS_SETTINGS")
      "system" -> Intent(Settings.ACTION_SETTINGS)
      "defaults" -> Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
      else -> plannedIntent(activity,kind,value)
    }
    activity.startActivity(intent)
  }

  private fun systemPage(context:Context,key:String):Intent {
    SystemPage.label(key)
    val modern=Build.VERSION.SDK_INT>=29
    val page=when(key){
      "volume" -> if(modern)Settings.Panel.ACTION_VOLUME else Settings.ACTION_SOUND_SETTINGS
      "internet" -> if(modern)Settings.Panel.ACTION_INTERNET_CONNECTIVITY else Settings.ACTION_WIRELESS_SETTINGS
      "nfc" -> if(modern)Settings.Panel.ACTION_NFC else Settings.ACTION_NFC_SETTINGS
      "sound" -> Settings.ACTION_SOUND_SETTINGS
      "display" -> Settings.ACTION_DISPLAY_SETTINGS
      "storage" -> Settings.ACTION_INTERNAL_STORAGE_SETTINGS
      "language" -> Settings.ACTION_LOCALE_SETTINGS
      "time" -> Settings.ACTION_DATE_SETTINGS
      "location" -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
      "keyboard" -> Settings.ACTION_INPUT_METHOD_SETTINGS
      "notifications" -> if(Build.VERSION.SDK_INT>=33) Settings.ACTION_ALL_APPS_NOTIFICATION_SETTINGS else Settings.ACTION_SETTINGS
      "alarms" -> return Intent(AlarmClock.ACTION_SHOW_ALARMS)
      else -> error("Unknown settings destination")
    }
    // OEMs may omit a quick panel; use the corresponding settings page.
    val settings=Intent(Settings.ACTION_SETTINGS).resolveActivity(context.packageManager)?.packageName
    val first=Intent(page).setPackage(settings)
    if(first.resolveActivity(context.packageManager)!=null)return first
    val fallback=when(key){
      "volume"->Settings.ACTION_SOUND_SETTINGS
      "internet"->Settings.ACTION_WIRELESS_SETTINGS
      "nfc"->Settings.ACTION_NFC_SETTINGS
      else->page
    }
    return Intent(fallback).setPackage(settings)
  }

  // The selector cannot construct an arbitrary Intent or request a permission.
  fun plannedIntent(context:Context,kind:String,value:String):Intent = when(kind){
    // The voice overlay has no Activity. Keep these user-tapped, legacy
    // tool actions identical to the main chat and out of the system panel path.
    "background" -> {
      require(value.isNotBlank() && value.length<=8000)
      Intent().setClassName(context,"app.kivio.agent.BackgroundActivity").putExtra("draft",value)
    }
    "app" -> {
      val channel=MessageChannel.from(value)
      val target=activities(context).filter {
        if(channel!=null)it.activityInfo.packageName==channel.packageId
        else it.activityInfo.packageName==value || it.loadLabel(context.packageManager).toString().equals(value,true)
      }.distinctBy{it.activityInfo.packageName}.singleOrNull()?:error("NO_APP")
      AssistantTasks.visible(context,target.activityInfo.packageName)
    }
      "onScreen" -> setupIntent(context,value)
      "visibleApp" -> AssistantTasks.visible(context,value)
      "panel" -> systemPage(context,value)
      "linux" -> Intent().setClassName(context,"app.kivio.agent.LinuxActivity")
      "map" -> Intent(Intent.ACTION_VIEW,Uri.parse("geo:0,0?q="+Uri.encode(value)))
      "alarm" -> {
        val time=ClockValue.dispatchTime(value)
        Intent(AlarmClock.ACTION_SET_ALARM)
          .putExtra(AlarmClock.EXTRA_HOUR,time.hour)
          .putExtra(AlarmClock.EXTRA_MINUTES,time.minute)
          .putExtra(AlarmClock.EXTRA_SKIP_UI,false)
      }
      "timer" -> Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, ClockValue.seconds(value))
        .putExtra(AlarmClock.EXTRA_SKIP_UI,false)
      "calendar" -> Intent(Intent.ACTION_INSERT,CalendarContract.Events.CONTENT_URI)
        .putExtra(CalendarContract.Events.TITLE, value.take(180))
      "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
      "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
      "battery" -> Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS)
      else -> error("Unknown action")
  }
}
