package app.kivio.agent

import org.json.JSONObject

/** The display can describe the step without copying a goal, query or page text. */
internal enum class PreviewHint(
  private val zh:String, private val en:String,
  private val shortZh:String, private val shortEn:String
){
  SEARCHING("正在查找控件", "Finding controls", "找控件", "Finding"),
  NO_CONTROLS("没找到控件，正在重查", "Retrying control scan", "重查控件", "Retrying"),
  CHECKING("正在核对画面", "Checking screen", "核对中", "Checking"),
  UNCONFIRMED("操作结果未核实", "Result unconfirmed", "未核实", "Unverified"),
  NEED_HELP("没找到控件，请接管", "No controls · Take over", "请接管", "Take over"),
  LOCATING("正在看图定位", "Locating on screen", "看图定位", "Locating"),
  ENTERING("正在输入搜索词", "Typing search query", "输入中", "Typing"),
  SEARCH_OPENING("正在打开搜索", "Opening search", "打开搜索", "Search"),
  RESULTS("正在核对搜索结果", "Checking results", "核对结果", "Checking");

  val warning get()=this==UNCONFIRMED || this==NEED_HELP
  val canMark get()=!warning && this!=NO_CONTROLS
  fun label(english:Boolean,short:Boolean=false)=when {
    english->if(short)shortEn else en
    else->if(short)shortZh else zh
  }
}

/**
 * Only show the display belonging to the active assistant turn. Neither the
 * floating control nor spoken updates need goals, page text or screenshots.
 */
@ConsistentCopyVisibility
internal data class LiveDisplay private constructor(
  val key: String,
  val phase: DisplayPhase,
  val paused: Boolean,
  val hidden: Boolean,
  val steps: Int,
  private val app: String,
  private val current: Int,
  private val total: Int,
  private val preview: PreviewHint?,
) {
  fun caption(english: Boolean): String {
    fun t(zh: String, en: String) = if (english) en else zh
    return when {
      hidden -> t("预览已隐藏", "Preview hidden")
      paused -> t("副屏已暂停", "Display paused")
      phase == DisplayPhase.CREATING -> t("正在创建副屏", "Starting display")
      phase == DisplayPhase.PLANNING -> t("正在规划", "Planning")
      phase == DisplayPhase.OPENING -> if (app.isEmpty()) t("正在打开应用", "Opening app")
        else t("正在打开 $app", "Opening $app")
      preview != null -> preview.label(english)
      current > 0 && total > 1 -> "$current/$total · " + app.ifEmpty { t("副屏执行中", "Working") }
      app.isNotEmpty() -> t("正在操作 $app", "Using $app")
      else -> t("副屏执行中", "On display")
    }
  }

  // A short, single-step job can finish before a progress utterance would.
  // The live caption still follows every display transition immediately.
  fun spokenProgress(english: Boolean, elapsed: Long): String? {
    val delay = if (total > 1) 2500L else 6000L
    return if (elapsed < delay) null else report(english)
  }

  // Announce verified progress only, never a speculative step or private page.
  fun report(english: Boolean): String? = when {
    hidden || paused || phase != DisplayPhase.LIVE -> null
    current > 1 && total > 1 -> if (english) "On task $current of $total" else "正在处理第 ${current} 项，共 ${total} 项"
    app.isEmpty() -> null
    else -> if (english) "Using $app in the background" else "正在副屏操作 $app"
  }

  companion object {
    fun from(key: String?, status: String?, stage: JSONObject?): LiveDisplay? {
      if (key.isNullOrEmpty() || stage == null || stage.optString("key") != key) return null
      if (status != "running" && status != "paused") return null
      val phase = DisplayPhase.entries.firstOrNull { it.wire == stage.optString("display") } ?: return null
      if (phase == DisplayPhase.DONE) return null
      val hidden = stage.optBoolean("protectedPage")
      val goals = if (hidden) null else stage.optJSONArray("goals")
      val total = goals?.length() ?: 0
      val active = (0 until total).firstOrNull { goals?.optJSONObject(it)?.optString("state") == "active" }
      val app = if (hidden) "" else stage.optString("app").trim().take(36).filterNot { it.isISOControl() }
      // This is a localized display hint. Never copy arbitrary text from the
      // stage into the orb, or use a pending action as spoken evidence.
      val name = stage.opt("previewCaption") as? String
      val preview = if (name != null && status == "running" && phase == DisplayPhase.LIVE && !hidden &&
        stage.optBoolean("ready",true) && !stage.optBoolean("moving") && !stage.optBoolean("handoff") &&
        !stage.optBoolean("messaging") && !stage.optBoolean("choosingContact"))
        PreviewHint.entries.firstOrNull { it.name == name } else null
      return LiveDisplay(key, phase, status == "paused", hidden, stage.optInt("step").coerceAtLeast(0),
        app, active?.plus(1) ?: 0, total, preview)
    }
  }
}
