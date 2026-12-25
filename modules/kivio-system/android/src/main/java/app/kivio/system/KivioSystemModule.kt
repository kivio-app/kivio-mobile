package app.kivio.system

import android.Manifest
import android.app.*
import android.appwidget.*
import android.content.*
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.*
import android.provider.OpenableColumns
import android.speech.*
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.ActionMode
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.EditText
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.lang.ref.WeakReference
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.Executors

private const val channel = "kivio_activity"
private const val activityId = 6192
private const val dismissRequestCode = 6193
private const val MAX_PASTED_IMAGE_RAW_BYTES = 12 * 1024 * 1024
private const val MAX_PASTED_IMAGES_PER_CLIP = 8
private val IMAGE_MIME_TYPES = arrayOf("image/*")

private fun isImageUri(context: Context, uri: Uri, description: ClipDescription): Boolean {
  val resolved = try {
    context.contentResolver.getType(uri)
  } catch (_: Exception) {
    null
  }
  if (resolved != null && resolved.startsWith("image/", ignoreCase = true)) return true
  if (description.hasMimeType("image/*")) return true
  val lower = uri.lastPathSegment?.lowercase() ?: return false
  return lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") ||
    lower.endsWith(".webp") || lower.endsWith(".gif") || lower.endsWith(".heic") ||
    lower.endsWith(".heif") || lower.endsWith(".bmp") || lower.endsWith(".avif")
}

private fun resolveImageMime(resolver: ContentResolver, uri: Uri, description: ClipDescription): String {
  val resolved = try {
    resolver.getType(uri)
  } catch (_: Exception) {
    null
  }
  if (resolved != null && resolved.startsWith("image/", ignoreCase = true) && !resolved.endsWith("/*")) {
    return resolved.lowercase()
  }
  for (i in 0 until description.mimeTypeCount) {
    val t = description.getMimeType(i)
    if (t.startsWith("image/", ignoreCase = true) && !t.endsWith("/*")) {
      return t.lowercase()
    }
  }
  val lower = uri.lastPathSegment?.lowercase() ?: ""
  return when {
    lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
    lower.endsWith(".webp") -> "image/webp"
    lower.endsWith(".gif") -> "image/gif"
    lower.endsWith(".heic") -> "image/heic"
    lower.endsWith(".heif") -> "image/heif"
    lower.endsWith(".bmp") -> "image/bmp"
    lower.endsWith(".avif") -> "image/avif"
    else -> "image/png"
  }
}

private fun extensionForMime(mime: String): String = when (mime.lowercase()) {
  "image/jpeg" -> "jpg"
  "image/webp" -> "webp"
  "image/gif" -> "gif"
  "image/heic" -> "heic"
  "image/heif" -> "heif"
  "image/bmp" -> "bmp"
  "image/avif" -> "avif"
  else -> "png"
}

private fun resolveDisplayName(resolver: ContentResolver, uri: Uri): String? {
  return try {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (idx >= 0) cursor.getString(idx)?.substringAfterLast('/')?.substringAfterLast('\\')?.trim() else null
      } else {
        null
      }
    }
  } catch (_: Exception) {
    null
  }
}

private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)
private fun store(c: Context) = c.getSharedPreferences("activity-summary", Context.MODE_PRIVATE)
private fun allowed(c: Context) = manager(c).areNotificationsEnabled() &&
  (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
  (Build.VERSION.SDK_INT < 26 || manager(c).getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE)

private data class ActivityRow(
  val title: String,
  val context: String,
  val phase: String,
  val status: String,
)

private data class ParsedPayload(
  val summary: String,
  val attention: String,
  val compactLabel: String,
  val activeCount: Int,
  val startedAtSec: Long?,
  val rows: List<ActivityRow>,
)

private fun parsePayload(raw: String?, fallbackSummary: String, active: Boolean): ParsedPayload {
  if (raw.isNullOrBlank()) {
    return ParsedPayload(
      summary = fallbackSummary.ifBlank { "Kivio" },
      attention = "",
      compactLabel = "",
      activeCount = if (active) 1 else 0,
      startedAtSec = null,
      rows = emptyList(),
    )
  }
  return try {
    val obj = JSONObject(raw)
    val rowsJson = obj.optJSONArray("rows")
    val rows = buildList {
      if (rowsJson != null) {
        val max = minOf(rowsJson.length(), 5)
        for (i in 0 until max) {
          val item = rowsJson.optJSONObject(i) ?: continue
          val title = item.optString("title").trim()
          if (title.isEmpty()) continue
          add(
            ActivityRow(
              title = title.take(64),
              context = item.optString("context").trim().take(32),
              phase = item.optString("phase", "running").trim(),
              status = item.optString("status").trim().take(24),
            ),
          )
        }
      }
    }
    val startedAt = if (obj.has("startedAt") && !obj.isNull("startedAt")) {
      val v = obj.optDouble("startedAt", 0.0)
      if (v > 0.0) v.toLong() else null
    } else {
      null
    }
    ParsedPayload(
      summary = obj.optString("summary").ifBlank { fallbackSummary.ifBlank { "Kivio" } },
      attention = obj.optString("attention").trim(),
      compactLabel = obj.optString("compactLabel").trim(),
      activeCount = obj.optInt("activeCount", if (active) maxOf(1, rows.size) else 0),
      startedAtSec = startedAt,
      rows = rows,
    )
  } catch (_: Exception) {
    ParsedPayload(
      summary = fallbackSummary.ifBlank { "Kivio" },
      attention = "",
      compactLabel = "",
      activeCount = if (active) 1 else 0,
      startedAtSec = null,
      rows = emptyList(),
    )
  }
}

private fun phaseColorRes(phase: String?): Int = when (phase) {
  "waiting_for_approval" -> R.color.kivio_phase_approval
  "waiting_for_input" -> R.color.kivio_phase_input
  "failed" -> R.color.kivio_phase_failed
  "completed" -> R.color.kivio_phase_done
  "stale" -> R.color.kivio_phase_muted
  else -> R.color.kivio_phase_working
}

private fun isChineseLocale(context: Context): Boolean {
  val lang = context.resources.configuration.locales[0]?.language ?: return false
  return lang.equals("zh", ignoreCase = true)
}

class KivioActivityDismissReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    store(context).edit().putBoolean("dismissed", true).apply()
    manager(context).cancel(activityId)
  }
}

class KivioWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) = update(context)

  companion object {
    fun update(context: Context) {
      val prefs = store(context)
      val fallbackSummary = prefs.getString("summary", "") ?: ""
      val time = prefs.getString("time", "") ?: ""
      val route = prefs.getString("route", "") ?: ""
      val active = prefs.getBoolean("active", false)
      val payload = parsePayload(prefs.getString("payload", null), fallbackSummary, active)

      val open = Intent(Intent.ACTION_VIEW, Uri.parse("kiviomobile://activity/$route")).apply {
        setPackage(context.packageName)
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.component?.let(::setComponent)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      val tap = PendingIntent.getActivity(
        context,
        0,
        open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

      val hero = payload.rows.firstOrNull()
      val heroColor = ContextCompat.getColor(
        context,
        if (active) phaseColorRes(hero?.phase) else R.color.kivio_widget_title,
      )

      val views = RemoteViews(context.packageName, R.layout.kivio_status).apply {
        setTextViewText(R.id.summary, payload.summary)
        setTextViewText(R.id.time, time)
        setInt(R.id.mark, "setColorFilter", heroColor)
        setOnClickPendingIntent(R.id.panel, tap)

        val rowSlots = listOf(
          Triple(R.id.row0, R.id.row0_title, R.id.row0_status),
          Triple(R.id.row1, R.id.row1_title, R.id.row1_status),
          Triple(R.id.row2, R.id.row2_title, R.id.row2_status),
        )
        rowSlots.forEachIndexed { index, (rowId, titleId, statusId) ->
          val row = payload.rows.getOrNull(index)
          if (row != null) {
            setViewVisibility(rowId, View.VISIBLE)
            setTextViewText(titleId, row.title)
            setTextViewText(statusId, row.status)
            setTextColor(statusId, ContextCompat.getColor(context, phaseColorRes(row.phase)))
          } else {
            setViewVisibility(rowId, View.GONE)
          }
        }
        if (payload.rows.isEmpty()) {
          setViewVisibility(R.id.empty_hint, View.VISIBLE)
          setTextViewText(R.id.empty_hint, time.ifBlank { "Kivio" })
        } else {
          setViewVisibility(R.id.empty_hint, View.GONE)
        }
      }
      AppWidgetManager.getInstance(context).updateAppWidget(ComponentName(context, KivioWidget::class.java), views)

      val nm = manager(context)
      if (!prefs.getBoolean("enabled", false) || !active || prefs.getBoolean("dismissed", false) || !allowed(context)) {
        nm.cancel(activityId)
        return
      }

      val zh = isChineseLocale(context)
      val builder = if (Build.VERSION.SDK_INT >= 26) {
        nm.createNotificationChannel(
          NotificationChannel(channel, if (zh) "Kivio · 实时状态" else "Kivio · Working", NotificationManager.IMPORTANCE_LOW),
        )
        Notification.Builder(context, channel)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(context)
      }

      val dismissIntent = PendingIntent.getBroadcast(
        context,
        dismissRequestCode,
        Intent(context, KivioActivityDismissReceiver::class.java),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

      val needsUser = hero?.phase == "waiting_for_approval" || hero?.phase == "waiting_for_input"
      val contentTitle = when {
        payload.rows.size == 1 && hero != null -> hero.title
        payload.attention.isNotEmpty() -> "${payload.summary} · ${payload.attention}"
        else -> payload.summary
      }
      val body = buildNotificationBody(context, payload, time)
      val firstLine = body.toString().substringBefore('\n')

      builder
        .setSmallIcon(R.drawable.kivio_activity)
        .setColor(heroColor)
        .setContentTitle(contentTitle)
        .setContentText(firstLine)
        .setStyle(Notification.BigTextStyle().bigText(body))
        .setOnlyAlertOnce(true)
        .setContentIntent(tap)
        .setDeleteIntent(dismissIntent)
        .setOngoing(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE)

      if (payload.rows.size > 1 && hero != null) {
        builder.setSubText(hero.context.ifBlank { payload.summary })
      } else if (hero != null && hero.context.isNotBlank()) {
        builder.setSubText(hero.context)
      }

      val startedMs = payload.startedAtSec?.times(1000L)
      if (startedMs != null && startedMs > 0 && !needsUser) {
        builder.setShowWhen(true).setWhen(startedMs).setUsesChronometer(true)
      } else {
        builder.setShowWhen(false).setUsesChronometer(false)
      }

      if (Build.VERSION.SDK_INT >= 26) {
        builder.setColorized(false)
        builder.setTimeoutAfter(4 * 60 * 60 * 1000L)
      }

      // AndroidX writes a compat extra on 36.0 where the platform setter isn't available.
      if (Build.VERSION.SDK_INT >= 36 &&
        context.getSharedPreferences("kivio-device", 0).getString("island", "1") != "0" &&
        runCatching { nm.canPostPromotedNotifications() &&
          nm.getNotificationChannel(channel).importance >= NotificationManager.IMPORTANCE_LOW }.getOrDefault(false)) {
        val chip = buildShortChip(payload, hero, zh)
        builder.extras.putBoolean(androidx.core.app.NotificationCompat.EXTRA_REQUEST_PROMOTED_ONGOING, true)
        if (chip.isNotEmpty()) builder.setShortCriticalText(chip)
      }

      val primaryAction = when (hero?.phase) {
        "waiting_for_approval" -> if (zh) "审批" else "Approve"
        "waiting_for_input" -> if (zh) "回答" else "Answer"
        else -> if (zh) "打开" else "Open"
      }
      val dismissAction = if (zh) "关闭" else "Dismiss"
      builder.addAction(Notification.Action.Builder(null, primaryAction, tap).build())
      builder.addAction(Notification.Action.Builder(null, dismissAction, dismissIntent).build())

      try {
        nm.notify(activityId, builder.build())
      } catch (_: SecurityException) {
        nm.cancel(activityId)
      }
    }

    private fun buildShortChip(payload: ParsedPayload, hero: ActivityRow?, zh: Boolean): String {
      val raw = when {
        hero?.phase == "waiting_for_approval" -> if (zh) "待审批" else "Approve"
        hero?.phase == "waiting_for_input" -> if (zh) "待回答" else "Answer"
        hero?.phase == "failed" -> if (zh) "失败" else "Failed"
        payload.compactLabel.isNotEmpty() && payload.activeCount > 1 ->
          if (zh) "${payload.activeCount}进行中" else "${payload.activeCount} live"
        else -> if (zh) "工作中" else "Working"
      }
      return raw.take(7)
    }

    private fun buildNotificationBody(context: Context, payload: ParsedPayload, time: String): CharSequence {
      if (payload.rows.isEmpty()) {
        return listOf(payload.summary, time).filter { it.isNotBlank() }.joinToString(" · ")
      }
      val mutedColor = ContextCompat.getColor(context, R.color.kivio_phase_muted)
      val sb = SpannableStringBuilder()
      val singleRow = payload.rows.size == 1
      payload.rows.forEachIndexed { index, row ->
        if (index > 0) sb.append("\n")
        val statusStart = sb.length
        sb.append(row.status)
        val phaseColor = ContextCompat.getColor(context, phaseColorRes(row.phase))
        sb.setSpan(ForegroundColorSpan(phaseColor), statusStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sb.setSpan(StyleSpan(Typeface.BOLD), statusStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

        val detail = if (singleRow) row.context else row.title
        if (detail.isNotBlank()) {
          sb.append("  ").append(detail)
        }
        if (!singleRow && row.context.isNotBlank()) {
          val ctxStart = sb.length
          sb.append(" · ").append(row.context)
          sb.setSpan(ForegroundColorSpan(mutedColor), ctxStart, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
      }
      return sb
    }
  }
}

class KivioSystemModule : Module() {
  companion object {
    @Volatile
    private var activeInstance: WeakReference<KivioSystemModule>? = null

    /**
     * Called from MainActivity.dispatchKeyEvent for Ctrl+V / Meta+V / KEYCODE_PASTE while an
     * EditText is focused. Checks primaryClipDescription (no paste toast on Android 12+) and
     * only intercepts when the clipboard holds an image and an image-paste composer is active.
     */
    @JvmStatic
    fun tryHandleImagePasteShortcut(context: Context, execute: Boolean): Boolean {
      val module = activeInstance?.get() ?: return false
      if (!module.imagePasteEnabled) return false
      val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
      val desc = cm.primaryClipDescription ?: return false
      if (!desc.hasMimeType("image/*")) return false
      if (!execute) return true
      val clip = cm.primaryClip ?: return false
      val payload = ContentInfoCompat.Builder(clip, ContentInfoCompat.SOURCE_CLIPBOARD).build()
      module.handleImagePayload(context, payload)
      return true
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val pasteExecutor = Executors.newSingleThreadExecutor()
  private var recognizer: SpeechRecognizer? = null
  private var waiting: Promise? = null
  @Volatile
  private var imagePasteEnabled = false
  private val attachedEditors = Collections.newSetFromMap(WeakHashMap<EditText, Boolean>())
  private var observedDecor: WeakReference<View>? = null
  private val context get() = checkNotNull(appContext.reactContext)

  private data class PendingPasteStream(
    val stream: InputStream,
    val name: String,
    val mimeType: String,
    val ext: String,
  )

  private fun handleImagePayload(appCtx: Context, payload: ContentInfoCompat): ContentInfoCompat? {
    val split = payload.partition { item ->
      val uri = item.uri ?: return@partition false
      isImageUri(appCtx, uri, payload.clip.description)
    }
    val uriContent = split.first ?: return payload
    val remaining = split.second

    val resolver = appCtx.contentResolver
    val clip = uriContent.clip
    val count = minOf(clip.itemCount, MAX_PASTED_IMAGES_PER_CLIP)
    val pending = ArrayList<PendingPasteStream>(count)
    var openFailed = false
    for (i in 0 until count) {
      val uri = clip.getItemAt(i)?.uri ?: continue
      val mime = resolveImageMime(resolver, uri, clip.description)
      val ext = extensionForMime(mime)
      val rawName = resolveDisplayName(resolver, uri)
      val name = if (!rawName.isNullOrBlank()) {
        if (rawName.contains('.')) rawName else "$rawName.$ext"
      } else {
        "pasted-image-${i + 1}.$ext"
      }
      val stream = try {
        resolver.openInputStream(uri)
      } catch (_: Exception) {
        null
      }
      if (stream != null) {
        pending.add(PendingPasteStream(stream, name, mime, ext))
      } else {
        openFailed = true
      }
    }

    if (pending.isEmpty()) {
      if (openFailed) sendEvent("imagePaste", mapOf("error" to "UNREADABLE"))
      return remaining
    }

    pasteExecutor.execute {
      val dir = File(appCtx.cacheDir, "kivio-pasted").apply { mkdirs() }
      val cutoff = System.currentTimeMillis() - 10 * 60 * 1000L
      dir.listFiles()?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }

      val emitted = ArrayList<Map<String, Any>>(pending.size)
      var tooLarge = false
      var unreadable = openFailed
      val stamp = System.currentTimeMillis()
      val buf = ByteArray(16 * 1024)

      pending.forEachIndexed { idx, item ->
        val dest = File(dir, "paste-$stamp-$idx.${item.ext}")
        var total = 0L
        var overflow = false
        try {
          item.stream.use { input ->
            FileOutputStream(dest).use { output ->
              while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > MAX_PASTED_IMAGE_RAW_BYTES) {
                  overflow = true
                  break
                }
                output.write(buf, 0, n)
              }
            }
          }
          if (overflow || total <= 0L) {
            dest.delete()
            if (overflow) tooLarge = true else unreadable = true
          } else {
            emitted.add(
              mapOf(
                "uri" to Uri.fromFile(dest).toString(),
                "name" to item.name,
                "mimeType" to item.mimeType,
                "size" to total.toDouble(),
              ),
            )
          }
        } catch (_: Exception) {
          dest.delete()
          unreadable = true
        }
      }

      if (emitted.isNotEmpty()) {
        sendEvent("imagePaste", mapOf("files" to emitted))
      } else if (tooLarge) {
        sendEvent("imagePaste", mapOf("error" to "SIZE"))
      } else if (unreadable) {
        sendEvent("imagePaste", mapOf("error" to "UNREADABLE"))
      }
    }

    return remaining
  }

  private val receiveContentListener = OnReceiveContentListener { _, payload ->
    if (!imagePasteEnabled) return@OnReceiveContentListener payload
    val appCtx = appContext.reactContext ?: return@OnReceiveContentListener payload
    handleImagePayload(appCtx, payload)
  }

  private val focusListener = ViewTreeObserver.OnGlobalFocusChangeListener { _, newFocus ->
    if (imagePasteEnabled && newFocus is EditText) {
      attachEditor(newFocus)
    }
  }

  private fun wrapPasteActionMode(editText: EditText, delegate: ActionMode.Callback?): ActionMode.Callback {
    return object : ActionMode.Callback {
      override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean =
        delegate?.onCreateActionMode(mode, menu) ?: true

      override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean =
        delegate?.onPrepareActionMode(mode, menu) ?: false

      override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
        if (
          imagePasteEnabled &&
          (item.itemId == android.R.id.paste || item.itemId == android.R.id.pasteAsPlainText) &&
          tryHandleImagePasteShortcut(editText.context, true)
        ) {
          mode.finish()
          return true
        }
        return delegate?.onActionItemClicked(mode, item) ?: false
      }

      override fun onDestroyActionMode(mode: ActionMode) {
        delegate?.onDestroyActionMode(mode)
      }
    }
  }

  private fun attachEditor(editText: EditText) {
    if (attachedEditors.add(editText)) {
      ViewCompat.setOnReceiveContentListener(editText, IMAGE_MIME_TYPES, receiveContentListener)
      editText.customInsertionActionModeCallback =
        wrapPasteActionMode(editText, editText.customInsertionActionModeCallback)
      editText.customSelectionActionModeCallback =
        wrapPasteActionMode(editText, editText.customSelectionActionModeCallback)
    }
  }

  private fun attachAllEditors(view: View) {
    if (view is EditText) {
      attachEditor(view)
      return
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        attachAllEditors(view.getChildAt(i))
      }
    }
  }

  private fun detachFocusListener() {
    val prev = observedDecor?.get()
    if (prev != null && prev.viewTreeObserver.isAlive) {
      prev.viewTreeObserver.removeOnGlobalFocusChangeListener(focusListener)
    }
    observedDecor = null
  }

  private fun syncImagePasteHooks() {
    if (!imagePasteEnabled) {
      detachFocusListener()
      return
    }
    val decor = appContext.currentActivity?.window?.decorView ?: return
    if (observedDecor?.get() !== decor) {
      detachFocusListener()
      if (decor.viewTreeObserver.isAlive) {
        decor.viewTreeObserver.addOnGlobalFocusChangeListener(focusListener)
        observedDecor = WeakReference(decor)
      }
    }
    attachAllEditors(decor)
  }

  override fun definition() = ModuleDefinition {
    Name("KivioSystem")
    Events("imagePaste")
    OnCreate { activeInstance = WeakReference(this@KivioSystemModule) }
    AsyncFunction("setImagePasteEnabled") { enabled: Boolean ->
      activeInstance = WeakReference(this@KivioSystemModule)
      main.post {
        imagePasteEnabled = enabled
        syncImagePasteHooks()
      }
      Unit
    }
    AsyncFunction("haptic") { confirm: Boolean ->
      main.post {
        val view = appContext.currentActivity?.window?.decorView ?: return@post
        val effect = when {
          confirm && Build.VERSION.SDK_INT >= 30 -> HapticFeedbackConstants.CONFIRM
          !confirm && Build.VERSION.SDK_INT >= 34 -> HapticFeedbackConstants.SEGMENT_FREQUENT_TICK
          !confirm && Build.VERSION.SDK_INT >= 27 -> HapticFeedbackConstants.CLOCK_TICK
          else -> HapticFeedbackConstants.KEYBOARD_TAP
        }
        // Respect the system's touch feedback setting, including in split screen.
        if (view.isShown) view.performHapticFeedback(effect)
      }
      Unit
    }
    AsyncFunction("navigationAppearance") { dark: Boolean, _: Boolean? ->
      main.post {
        val window = appContext.currentActivity?.window ?: return@post
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        val bg = if (dark) 0xFF0C0C0E.toInt() else 0xFFFCFBF9.toInt()
        window.decorView.setBackgroundColor(bg)
        val controller = androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
      }
    }
    AsyncFunction("notificationState") {
      val prefs = store(context)
      when {
        !prefs.getBoolean("requested", false) -> "available"
        !allowed(context) -> "denied"
        prefs.getBoolean("enabled", false) -> "granted"
        else -> "available"
      }
    }
    AsyncFunction("enable") { enabled: Boolean ->
      store(context).edit()
        .putBoolean("requested", true)
        .putBoolean("enabled", enabled)
        .apply { if (enabled) putBoolean("dismissed", false) }
        .apply()
      KivioWidget.update(context)
    }
    AsyncFunction("publish") { summary: String, time: String, route: String, active: Boolean, payloadJson: String? ->
      require(route.isEmpty() || route.matches(Regex("[a-f0-9]{64}")))
      val prefs = store(context)
      val wasActive = prefs.getBoolean("active", false)
      val prevAttention = prefs.getString("attention", "") ?: ""
      val parsed = parsePayload(payloadJson, summary, active)
      val editor = prefs.edit()
        .putString("summary", summary)
        .putString("time", time)
        .putString("route", route)
        .putBoolean("active", active)
        .putString("attention", parsed.attention)
      if (payloadJson != null) editor.putString("payload", payloadJson) else editor.remove("payload")
      // Re-arm notification whenever a new active run begins or new attention arrives.
      if ((active && !wasActive) || (parsed.attention.isNotEmpty() && parsed.attention != prevAttention) || !active) {
        editor.putBoolean("dismissed", false)
      }
      editor.apply()
      KivioWidget.update(context)
    }
    AsyncFunction("dictation") { promise: Promise ->
      main.post {
        if (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
          promise.reject("UNAVAILABLE", "On-device speech unavailable", null)
        } else if (waiting != null) {
          promise.reject("BUSY", "Already listening", null)
        } else {
          waiting = promise
          try {
            val listener = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer = listener
            listener.setRecognitionListener(object : RecognitionListener {
              override fun onReadyForSpeech(params: Bundle?) {}
              override fun onBeginningOfSpeech() {}
              override fun onRmsChanged(rmsdB: Float) {}
              override fun onBufferReceived(buffer: ByteArray?) {}
              override fun onEndOfSpeech() {}
              override fun onPartialResults(partialResults: Bundle?) {}
              override fun onEvent(eventType: Int, params: Bundle?) {}
              override fun onError(error: Int) { if (recognizer === listener) finish(null) }
              override fun onResults(results: Bundle?) {
                if (recognizer === listener) finish(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull())
              }
            })
            listener.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
              putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
              val tag = context.getSharedPreferences("kivio-device", 0).getString("speechLanguage", null)
              if (!tag.isNullOrBlank()) {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, tag)
              } else if (android.os.Build.VERSION.SDK_INT >= 34) {
                putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
              }
              putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L)
              putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            })
            main.postDelayed({ if (recognizer === listener) finish(null) }, 60000L)
          } catch (_: Exception) {
            finish(null)
          }
        }
      }
    }
    AsyncFunction("cancelDictation") { main.post { finish("") }; Unit }
    OnActivityEntersForeground { main.post { if (imagePasteEnabled) syncImagePasteHooks() } }
    OnActivityEntersBackground { main.post { finish("") } }
    OnDestroy {
      if (activeInstance?.get() === this@KivioSystemModule) activeInstance = null
      main.post {
        imagePasteEnabled = false
        detachFocusListener()
        finish("")
      }
      pasteExecutor.shutdown()
    }
  }

  private fun finish(text: String?) {
    val old = recognizer
    recognizer = null
    old?.destroy()
    val promise = waiting
    waiting = null
    if (text == null) promise?.reject("FAILED", "On-device recognition failed", null) else promise?.resolve(text)
  }
}
