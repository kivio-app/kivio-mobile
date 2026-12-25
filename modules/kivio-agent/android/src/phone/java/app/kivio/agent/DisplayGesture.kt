package app.kivio.agent

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.SystemClock
import android.view.View
import kotlin.math.min
import kotlin.math.sin

/** Draw only a gesture already accepted by the isolated display. Positions
 * are local to the current virtual display. Never replay touches or retain labels. */
internal class DisplayGesture(context: Context, private val tint: Int, private val spec:DisplaySpec) : View(context) {
  private val brush = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
  private var start = 0L
  private var x0 = 0f
  private var y0 = 0f
  private var dx = 0f
  private var dy = 0f
  private var moving = false
  private var manual = false
  private val dp = resources.displayMetrics.density

  init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

  fun control(bounds: Rect, direction: String) {
    if (bounds.isEmpty || width < 1 || height < 1) return
    val x = bounds.exactCenterX() / spec.width * width
    val y = bounds.exactCenterY() / spec.height * height
    val horizontal = direction == "left" || direction == "right"
    val distance = if (horizontal) min(.14f * width, bounds.width().toFloat() / spec.width * width * .32f)
      else min(.14f * height, bounds.height().toFloat() / spec.height * height * .32f)
    val shift = when (direction) {
      "down", "right" -> distance
      "up", "left" -> -distance
      else -> 0f
    }
    if (horizontal) trace(x+shift, y, x-shift, y, false)
    else trace(x, y+shift, x, y-shift, false)
  }

  fun trace(x: Float, y: Float, endX: Float, endY: Float, touched: Boolean) {
    if (!ValueAnimator.areAnimatorsEnabled()) return
    manual = touched
    x0 = x
    y0 = y
    dx = endX-x
    dy = endY-y
    moving = dx*dx+dy*dy > 9f*dp*dp
    start = SystemClock.uptimeMillis()
    invalidate()
  }

  fun clear() { start = 0L; invalidate() }

  override fun onDraw(canvas: Canvas) {
    if (start == 0L || !ValueAnimator.areAnimatorsEnabled()) return
    val elapsed = (SystemClock.uptimeMillis() - start) / if (moving) 540f else 370f
    if (elapsed >= 1f) { start = 0L; return }
    val u = if (moving) (elapsed*1.3f).coerceAtMost(1f) else 0f
    val position = u * u * (3f-2f*u)
    val x = x0 + dx*position
    val y = y0 + dy*position
    val alpha = (1f-elapsed*elapsed)
    if (moving) {
      brush.style = Paint.Style.STROKE
      brush.strokeWidth = 4f * dp
      brush.color = tint
      brush.alpha = (130 * alpha).toInt()
      val trail = (position - .45f).coerceAtLeast(0f)
      canvas.drawLine(x0 + dx*trail, y0 + dy*trail, x, y, brush)
    }
    val radius = dp * (if (manual) 8f else 6f)
    brush.style = Paint.Style.FILL
    brush.color = Color.WHITE
    brush.alpha = (240 * alpha).toInt()
    canvas.drawCircle(x, y, radius + dp * 1.4f, brush)
    brush.color = tint
    brush.alpha = (230 * alpha).toInt()
    canvas.drawCircle(x, y, radius, brush)
    brush.style = Paint.Style.STROKE
    brush.strokeWidth = 2f * dp
    brush.alpha = (172f * (1f-elapsed)).toInt()
    canvas.drawCircle(x, y, radius + dp * (3f + sin(elapsed * 1.57f) * 11f), brush)
    postInvalidateOnAnimation()
  }
}
