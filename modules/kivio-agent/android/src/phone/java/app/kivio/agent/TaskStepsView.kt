package app.kivio.agent

import android.animation.ValueAnimator
import android.os.Build
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import app.kivio.agent.TaskArtwork.Mark

/** One centred 24-unit mark. Only the icon rotates, never the clickable row. */
internal object TaskDisclosure {
  const val SIZE = 15
  const val INSET = 10
  const val TARGET = 48
  fun draw(line: (Int, Int, Int, Int) -> Unit) {
    line(6, 9, 12, 15)
    line(12, 15, 18, 9)
  }
  fun angle(open: Boolean) = if (open) 180f else 0f
  fun action(open: Boolean) = if (open) AccessibilityNodeInfo.ACTION_COLLAPSE else AccessibilityNodeInfo.ACTION_EXPAND
  fun state(open: Boolean, t: (String, String) -> String) =
    if (open) t("已展开", "Expanded") else t("已收起", "Collapsed")
  fun label(open: Boolean, activity: Boolean, t: (String, String) -> String) =
    if (activity) {
      if (open) t("收起操作记录", "Hide activity") else t("展开操作记录", "Show activity")
    } else {
      if (open) t("收起步骤", "Hide steps") else t("展开步骤", "Show steps")
    }
}

/** Keep one header and one live surface as the task advances. Expanding the
 * steps reveals the evidence in place, never detaches the display. */
internal class TaskStepsView(
  private val ui: SheetViews,
  parent: LinearLayout,
  opened: Boolean,
  private val compact: Boolean,
  heightLimit: Int,
  private val position: StepWindow.Position,
  private val changed: (Boolean) -> Unit,
  close: () -> Unit,
) {
  private val art = TaskArtwork(ui)
  private val face = VoiceMark(ui.context, ui.blue, ui.onBlue)
  private val title = ui.label("", 17, ui.ink, true)
  private val caption = ui.label("", 12, ui.secondary)
  private val index = ui.label("", 13, ui.blue, true)
  private val arrow = art.mark(Mark.DOWN, ui.blue)
  private val zoom = FrameLayout(ui.context)
  private val trigger = ui.row()
  private val sheet = StepWindow(ui, ui.px(heightLimit), position)
  private val body = ui.column()
  private val list = ui.column()
  private var expanded = opened
  private val actions = ui.column()
  private val logToggle = ui.row()
  private val logCount = ui.label("", 13, ui.secondary)
  private val logArrow = art.mark(Mark.DOWN, ui.faint)
  private val entries = ui.column()
  private var events: Boolean
    get() = position.logOpen
    set(value) { position.logOpen = value }
  private var task: BackgroundService? = null
  private var model = emptyList<Step>()
  private var log = emptyList<String>()
  private var held = false
  private var lastHeading = ""
  private var lastManual = false
  private val ease = PathInterpolator(.19f, .83f, .25f, 1f)
  private var motion: ValueAnimator? = null
  private data class Step(val title: String, val state: String, val app: String)

  private fun LinearLayout.disclosure(open: () -> Boolean, toggle: () -> Unit) {
    minimumHeight = maxOf(minimumHeight, ui.px(TaskDisclosure.TARGET))
    isFocusable = true
    setKivioClickListener { toggle() }
    accessibilityDelegate = object : View.AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = android.widget.Button::class.java.name
        info.addAction(AccessibilityNodeInfo.AccessibilityAction(TaskDisclosure.action(open()), null))
        if (Build.VERSION.SDK_INT >= 30) info.stateDescription = TaskDisclosure.state(open(), ui::t)
      }
      override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean =
        if (action == TaskDisclosure.action(open())) host.performClick()
        else super.performAccessibilityAction(host, action, args)
    }
  }

  init {
    with(ui) {
      val bar = parent.put(row().apply { minimumHeight = px(if(compact) 48 else 56) })
      bar.put(trigger, -2, 0, 1f)
      trigger.minimumHeight = px(if(compact) 48 else 52)
      trigger.put(face, 37, 37)
      trigger.disclosure({expanded}) { expand(!expanded) }
      val words = trigger.put(column(), -2, 0, 1f, start = 10)
      words.put(title)
      words.put(caption, top = 1)
      for (label in listOf(title, caption)) {
        label.maxLines = 1
        label.ellipsize = TextUtils.TruncateAt.END
      }
      val tag = trigger.put(row().apply {
        background = fill(soft, Corners.PILL)
        val inset = px(TaskDisclosure.INSET)
        setPadding(inset, px(6), inset, px(6))
      }, -2, -2, start = 6)
      // The gap belongs to the count and disappears with it for a single step.
      index.setPaddingRelative(0, 0, px(2), 0)
      tag.put(index, -2, -2)
      tag.put(arrow, TaskDisclosure.SIZE, TaskDisclosure.SIZE)
      arrow.rotation = TaskDisclosure.angle(expanded)
      bar.put(zoom,44,44).visibility=View.GONE
      bar.put(FrameLayout(ui.context).apply {
        addView(art.mark(Mark.CLOSE, secondary),FrameLayout.LayoutParams(px(20),px(20),Gravity.CENTER))
        contentDescription = t("收起副屏", "Hide display")
        setKivioClickListener { close() }
      }, 46, 40)
      parent.put(sheet)
      sheet.visibility = if (expanded) View.VISIBLE else View.GONE
      sheet.addView(body)
      body.setPadding(px(3), px(if(compact) 3 else 8), px(3), px(if(compact) 1 else 5))
      body.put(list)
      body.put(actions)
      actions.put(logToggle, start = 4)
      logToggle.disclosure({events}) {
        sheet.pin()
        events = !events
        drawLog()
      }
      logToggle.put(logCount, -2, -2)
      logToggle.put(logArrow, TaskDisclosure.SIZE, TaskDisclosure.SIZE, start = 5)
      entries.background = fill(soft, Corners.FIELD)
      entries.setPadding(px(13), px(8), px(13), px(9))
      actions.put(entries)
      actions.visibility = View.GONE
    }
  }

  fun zoomButton(large:Boolean,toggle:()->Unit) = with(ui) {
    zoom.visibility=View.VISIBLE
    zoom.contentDescription=if(large)t("缩小预览","Zoom out") else t("放大预览","Zoom in")
    zoom.addView(art.mark(if(large)Mark.SMALL else Mark.FULL,secondary),
      FrameLayout.LayoutParams(px(18),px(18),Gravity.CENTER))
    zoom.setKivioClickListener{toggle()}
  }

  fun update(owner: BackgroundService, heading: String, manual: Boolean) = with(ui) {
    task = owner
    lastHeading = heading
    lastManual = manual
    val source = owner.displaySteps
    val steps = (0 until (source?.length() ?: 0)).mapNotNull { n ->
      source?.optJSONObject(n)?.let { Step(it.optString("goal"), it.optString("state"), it.optString("app")) }
    }
    val active = steps.indexOfFirst { it.state == "active" }
    val cursor = if (active >= 0) active else steps.indexOfFirst { it.state != "done" }
    val focus = steps.getOrNull(cursor)
    val paused = owner.isPaused
    val ready = owner.displayPhase == DisplayPhase.LIVE || owner.displayPhase == DisplayPhase.OPENING
    val primary = when {
      expanded && ready && !manual && focus != null && !owner.protectedPage && !owner.needsAccess -> t("任务步骤", "Task steps")
      ready && !manual && focus != null && !owner.protectedPage && !owner.needsAccess -> focus.title
      else -> heading
    }
    val secondary = when {
      manual -> ""
      owner.protectedPage || owner.needsAccess -> t("独立副屏", "Background display")
      paused && ready && focus != null -> listOf(t("已暂停", "Paused"), owner.submitted).filter { it.isNotBlank() && !primary.contains(it) }.joinToString(" · ")
      paused -> owner.submitted
      !ready -> t("独立副屏", "Background display")
      focus != null && focus.app.isNotBlank() && !primary.contains(focus.app) ->
        t("独立副屏", "Background display") + " · " + focus.app
      else -> t("独立副屏", "Background display")
    }
    if (title.text != primary) {
      val animate = title.isLaidOut && ValueAnimator.areAnimatorsEnabled()
      title.text = primary
      if (animate) {
        title.animate().cancel()
        title.alpha = .36f
        title.translationY = px(4).toFloat()
        title.animate().alpha(1f).translationY(0f).setDuration(185).setInterpolator(ease).start()
      }
    }
    face.busy = !paused && !manual
    caption.text = secondary
    caption.visibility = if(secondary.isEmpty())View.GONE else View.VISIBLE
    index.visibility = if(steps.size==1)View.GONE else View.VISIBLE
    index.text = if (steps.isEmpty()) t("步骤", "Steps") else
      (if (cursor < 0) steps.size else cursor + 1).toString() + " / " + steps.size
    index.setTextColor(if (paused) warning else blue)
    trigger.contentDescription = listOf(primary, secondary, index.text,
      TaskDisclosure.label(expanded, false, ::t)).filter{it.isNotEmpty()}.joinToString(" · ")
    val privacy = owner.protectedPage || owner.needsAccess || owner.choosingContact
    val history = if (privacy) emptyList() else owner.actions
    if (steps != model || paused != held) {
      model = steps
      held = paused
      if (expanded) drawList(sheet.isLaidOut)
    }
    if (history != log || privacy) {
      log = history
      if (privacy) events = false
      if (expanded) drawLog()
    }
  }

  private fun drawList(animate: Boolean = false) = with(ui) {
    list.removeAllViews()
    if (model.isEmpty()) {
      list.put(label(t("等待任务步骤", "Waiting for steps"), 14, secondary), 36, start = 10)
    }
    val multi = model.any { it.app != model.first().app }
    model.forEachIndexed { i, item ->
      val done = item.state == "done"
      val active = item.state == "active"
      val tone = if (held) warning else blue
      val lineItem = list.put(row().apply { minimumHeight = px(if(compact) 31 else 38) })
      val left = lineItem.put(FrameLayout(ui.context), -1, 31)
      left.addView(object : View(ui.context) {
        private val paint = android.graphics.Paint().apply { color = ui.line; strokeWidth = px(1).toFloat() }
        override fun onDraw(canvas: android.graphics.Canvas) {
          val mid = height * .5f
          val x = width * .5f
          if (i > 0) canvas.drawLine(x, 0f, x, mid-px(13), paint)
          if (i + 1 < model.size) canvas.drawLine(x, mid+px(13), x, height.toFloat(), paint)
        }
      })
      val dot = FrameLayout(ui.context).apply {
        background = if (active) fill(tone, Corners.PILL) else fill(soft, Corners.PILL)
      }
      val symbol = if (done) art.mark(Mark.DONE, success) else
        label((i+1).toString(), 12, if (active) onBlue else faint, true).apply { gravity = Gravity.CENTER }
      dot.addView(symbol,FrameLayout.LayoutParams(if (done) px(17) else -1, if (done) px(17) else -1, Gravity.CENTER))
      left.addView(dot, FrameLayout.LayoutParams(px(22), px(22), Gravity.CENTER))
      val text = if (item.app.isBlank() || item.title.contains(item.app) || !multi)
        item.title else item.app + " · " + item.title
      lineItem.put(label(text,14,if(active) ink else secondary,active).apply {
        val inset = px(if(compact) 4 else 7)
        setPadding(0,inset,0,inset)
        contentDescription = when {
          done -> t("已完成", "Done")
          active && held -> t("已暂停", "Paused")
          active -> t("进行中", "In progress")
          else -> t("待处理", "Pending")
        } + " · " + text
      }, -2, 0, 1f, start = 9)
    }
    val index = model.indexOfFirst { it.state == "active" }.takeIf { it >= 0 }
      ?: model.indexOfFirst { it.state != "done" }.takeIf { it >= 0 } ?: model.lastIndex
    if (index >= 0) sheet.focusStep(list.getChildAt(index), animate)
  }

  private fun drawLog(): Unit = with(ui) {
    entries.removeAllViews()
    actions.visibility = if (log.isEmpty()) View.GONE else View.VISIBLE
    if (log.isEmpty()) return@with
    logCount.text = t("操作记录", "Activity") + "  ·  " + log.size
    logToggle.contentDescription = logCount.text.toString() + " · " + TaskDisclosure.label(events, true, ::t)
    logArrow.rotation = TaskDisclosure.angle(events)
    entries.visibility = if (events) View.VISIBLE else View.GONE
    if (events) {
      log.forEach { entries.put(label(it, 13).apply{setPadding(0,px(4),0,px(4))}) }
      task?.summary?.let { entries.put(label(it, 12, secondary), top = 5) }
    }
  }

  private val resetCaption = Runnable {
    if (task != null && caption.isAttachedToWindow && lastManual) caption.visibility=View.GONE
  }

  fun gestureMiss() {
    caption.visibility=View.VISIBLE
    caption.text = ui.t("画面有变化，请重试","Screen changed. Try again.")
    caption.removeCallbacks(resetCaption)
    caption.postDelayed(resetCaption,2000)
  }

  fun release() {
    caption.removeCallbacks(resetCaption)
    motion?.cancel()
    motion = null
    arrow.animate().cancel()
    task = null
  }

  fun expand(open: Boolean) {
    if (expanded == open) return
    motion?.cancel()
    expanded = open
    position.follow()
    changed(open)
    task?.let { update(it,lastHeading,lastManual) }
    if (open) {
      drawList()
      drawLog()
    }
    val width = (sheet.parent as View).width
    val angle = TaskDisclosure.angle(open)
    val startHeight = if (sheet.visibility == View.VISIBLE) sheet.height else 0
    fun settle() {
      sheet.visibility = if (open) View.VISIBLE else View.GONE
      sheet.layoutParams = sheet.layoutParams.apply { height = -2 }
      arrow.rotation = angle
      sheet.translationY = 0f
      sheet.alpha = 1f
    }
    arrow.animate().cancel()
    if (!ValueAnimator.areAnimatorsEnabled() || width == 0 || !trigger.isShown) {
      settle()
      return
    }
    sheet.visibility = View.VISIBLE
    sheet.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED))
    val full = sheet.measuredHeight.coerceAtLeast(1)
    val endHeight = if (open) full else 0
    val durationMs = if (open) 285L else 220L
    arrow.animate().rotation(angle).setInterpolator(ease).setDuration(durationMs).start()
    motion = ValueAnimator.ofInt(startHeight,endHeight).apply {
      duration = durationMs
      interpolator = ease
      addUpdateListener {
        val value = it.animatedValue as Int
        val fraction = (value.toFloat() / full).coerceIn(0f,1f)
        sheet.layoutParams = sheet.layoutParams.apply { height = value }
        sheet.alpha = (fraction * 1.35f).coerceAtMost(1f)
        sheet.translationY = (fraction - 1f) * ui.px(7)
      }
      addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) {
          if (expanded == open) settle()
        }
      })
      start()
    }
  }
}
