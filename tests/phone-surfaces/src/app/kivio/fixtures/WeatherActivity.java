package app.kivio.fixtures;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.Locale;

/** Offline, deterministic nested scroll surfaces. Only the banner changes with time. */
public final class WeatherActivity extends Activity {
    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private static final int INK = 0xff20324b, SUB = 0xff627997, BLUE = 0xff2679f6;
    private static final int[] HOURLY = {
        0, -1, 0, 1, 2, 4, 6, 8, 8, 9, 9, 8, 7, 6, 5, 4, 3, 2, 2, 1, 0, -1, -1, -2
    };
    private static final int[] HIGH = {8, 9, 7, 6, 5, 7, 8, 10, 9, 8, 6, 7, 9, 8, 7};
    private static final int[] LOW = {-2, -1, -2, -3, -4, -3, -1, 0, 1, 0, -1, -2, 0, 1, -1};
    private static final String[] DAYS = {
        "昨天", "今天", "明天", "周日", "周一", "周二", "周三", "周四",
        "周五", "周六", "周日", "周一", "周二", "周三", "周四"
    };
    private static final String[] SKY = {"阴", "多云", "晴", "多云", "阴", "晴"};
    private static final String[] HINTS = {
        "今天白天云量渐少，傍晚转阴", "早晚温差较大，出门记得添衣", "午后适合散步，夜间气温下降"
    };

    private float scale;
    private boolean accessible;
    private TextView banner;
    private int hint;
    private final Runnable rotate = new Runnable() {
        @Override public void run() {
            hint = (hint + 1) % HINTS.length;
            banner.setText(HINTS[hint]);
            banner.postDelayed(this, 3200);
        }
    };

    private static int hour(int i) { return (4 + i) % 24; }
    private static String tick(int i) { return String.format(Locale.ROOT, "%02d:00", hour(i)); }
    private static String date(int i) { return String.format(Locale.ROOT, "01/%02d", i + 8); }
    private static String sky(int i) {
        int h = hour(i);
        if (h >= 10 && h < 16) return "晴";
        if (h >= 16 && h < 19) return "阴";
        return "多云";
    }
    private static String reading(int i) {
        return String.format(Locale.ROOT, "%02d点 %s %d°", hour(i), sky(i), HOURLY[i]);
    }
    private static String dayReading(int i) {
        return DAYS[i] + " " + date(i) + " " + SKY[i % SKY.length] + " " + HIGH[i] + "° / " + LOW[i] + "°";
    }

    private int px(float units) { return Math.round(units * scale); }

    private LinearLayout stack() {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    private TextView label(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_PX, px(size));
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        view.setPadding(px(16), 0, px(12), 0);
        return view;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(px(radius));
        return shape;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        scale = getResources().getDisplayMetrics().widthPixels / 390f;
        accessible = getIntent().getBooleanExtra("accessible", false);
        ScrollView page = new ScrollView(this);
        page.setFitsSystemWindows(true);
        page.setVerticalScrollBarEnabled(false);
        page.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
            new int[]{0xff579ce0, 0xffbadbf7, 0xffeaf2fa, 0xffeef4fb}));
        LinearLayout body = stack();
        body.setPadding(px(12), px(12), px(12), px(24));
        body.addView(label("岚穗岛     ·     1 月 9 日  周五", 16, Color.WHITE, true), MATCH, px(34));
        body.addView(label("4°   多云", 35, Color.WHITE, false), MATCH, px(52));
        banner = label(HINTS[0], 13, Color.WHITE, false);
        body.addView(banner, MATCH, px(32));
        addForecast(body, true);
        addForecast(body, false);
        LinearLayout extra = card(body, "生活指数");
        extra.addView(label("穿衣     建议搭配厚外套", 14, INK, false), MATCH, px(36));
        extra.addView(label("运动     午后适合户外活动", 14, INK, false), MATCH, px(36));
        extra.addView(label("紫外线   较弱", 14, INK, false), MATCH, px(36));
        body.addView(label("离线演示   ·   天气和地点均为虚构", 12, SUB, false), MATCH, px(44));
        page.addView(body, MATCH, WRAP);
        setContentView(page);
    }

    @Override protected void onStart() {
        super.onStart();
        banner.postDelayed(rotate, 3200);
    }

    @Override protected void onStop() {
        banner.removeCallbacks(rotate);
        super.onStop();
    }

    private LinearLayout card(LinearLayout body, String title) {
        LinearLayout card = stack();
        card.setBackground(rounded(Color.WHITE, 18));
        card.setPadding(0, 0, 0, px(10));
        card.addView(label(title, 16, INK, true), MATCH, px(46));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH, WRAP);
        params.topMargin = px(12);
        body.addView(card, params);
        return card;
    }

    private void addForecast(LinearLayout body, boolean hourly) {
        LinearLayout card = card(body, hourly ? "逐小时预报" : "15天预报");
        LinearLayout row = new LinearLayout(this);
        card.addView(row, MATCH, px(hourly ? 212 : 256));
        if (hourly) {
            View fixed = new View(this) {
                @Override protected void onDraw(Canvas canvas) {
                    canvas.scale(scale, scale);
                    Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                    p.setTextSize(12);
                    p.setColor(SUB);
                    p.setTextAlign(Paint.Align.CENTER);
                    canvas.drawText("10°", 23, 72, p);
                    canvas.drawText("−2°", 23, 128, p);
                    canvas.drawText("空气", 23, 153, p);
                    canvas.drawText("风力", 23, 176, p);
                }
            };
            if (accessible) fixed.setContentDescription("刻度 10° −2° 空气 风力");
            row.addView(fixed, px(44), MATCH);
        }
        HorizontalScrollView strip = new HorizontalScrollView(this);
        strip.setHorizontalScrollBarEnabled(false);
        strip.setOverScrollMode(View.OVER_SCROLL_NEVER);
        strip.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        row.addView(strip, new LinearLayout.LayoutParams(0, MATCH, 1f));
        Chart chart = new Chart(strip, hourly);
        strip.addView(chart, px(chart.step * chart.count), MATCH);
        strip.setOnScrollChangeListener((v, x, y, oldX, oldY) -> chart.moved(x));
    }

    private void showDetails(boolean hourly, int i) {
        int day = hourly ? (i < 20 ? 1 : 2) : i;
        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout panel = stack();
        panel.setBackground(rounded(Color.WHITE, 20));
        panel.setPadding(px(8), px(12), px(8), px(16));
        panel.addView(label("岚穗岛   ·   " + DAYS[day] + " " + date(day), 16, SUB, false), MATCH, px(40));
        panel.addView(label(hourly ? reading(i) : SKY[day % SKY.length], 24, INK, true), MATCH, px(50));
        panel.addView(label("最高 " + HIGH[day] + "°     最低 " + LOW[day] + "°", 15, INK, false), MATCH, px(44));
        TextView back = label("返回预报", 16, BLUE, true);
        back.setGravity(Gravity.CENTER);
        back.setOnClickListener(v -> dialog.dismiss());
        panel.addView(back, MATCH, px(48));
        dialog.setContentView(panel);
        dialog.getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        dialog.show();
        dialog.getWindow().setLayout(px(306), WRAP);
    }

    private final class Chart extends FrameLayout {
        private final HorizontalScrollView strip;
        private final boolean hourly;
        private final int count;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final int slop;
        private final Runnable hold;
        private final float step;
        private int selected = 5;
        private float startX, startY;
        private boolean dragged, scrubbing;

        Chart(HorizontalScrollView strip, boolean hourly) {
            super(WeatherActivity.this);
            this.strip = strip;
            this.hourly = hourly;
            count = hourly ? HOURLY.length : HIGH.length;
            step = hourly ? 322f / 11 : 366f / 6;
            // HorizontalScrollView measures with UNSPECIFIED width. In the
            // canvas-only variant no accessible child supplies a minimum.
            setMinimumWidth(px(step * count));
            slop = ViewConfiguration.get(getContext()).getScaledTouchSlop();
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
            setWillNotDraw(false);
            paint.setTextAlign(Paint.Align.CENTER);
            hold = () -> {
                scrubbing = true;
                getParent().requestDisallowInterceptTouchEvent(true);
                select(index(startX));
            };
            if (!accessible) return;
            for (int i = 0; i < count; ++i) {
                View cell = new View(getContext());
                FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(px(step), MATCH);
                params.leftMargin = px(step * i);
                addView(cell, params);
                describe(i);
            }
        }

        private void describe(int i) {
            if (!accessible || getChildCount() <= i) return;
            // Keep the control condition honest. Hidden hourly temperatures stay hidden.
            String description = !hourly ? dayReading(i) : (i == selected ? reading(i) :
                (hour(i) % 2 == 1 ? tick(i) : null));
            getChildAt(i).setContentDescription(description);
        }

        private int index(float x) {
            return Math.max(0, Math.min(count - 1, (int) (x / scale / step)));
        }

        private void select(int next) {
            if (selected != next) {
                int previous = selected;
                selected = next;
                describe(previous);
                describe(selected);
            }
            invalidate();
        }

        void moved(int x) {
            if (hourly && !scrubbing) select(index(x + strip.getWidth() / 2f));
        }

        @Override public boolean onTouchEvent(MotionEvent event) {
            float x = event.getX();
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = x;
                    startY = event.getY();
                    scrubbing = dragged = false;
                    if (hourly) postDelayed(hold, ViewConfiguration.getLongPressTimeout());
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (scrubbing) select(index(x));
                    else if (Math.abs(x - startX) > slop || Math.abs(event.getY() - startY) > slop) {
                        dragged = true;
                        removeCallbacks(hold);
                    }
                    break;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    removeCallbacks(hold);
                    if (scrubbing) {
                        scrubbing = false;
                        getParent().requestDisallowInterceptTouchEvent(false);
                    } else if (!dragged && event.getActionMasked() == MotionEvent.ACTION_UP) {
                        showDetails(hourly, index(x));
                    }
                    break;
            }
            return true;
        }

        @Override protected void onDetachedFromWindow() {
            removeCallbacks(hold);
            super.onDetachedFromWindow();
        }

        @Override protected void onDraw(Canvas c) {
            super.onDraw(c);
            int save = c.save();
            c.scale(scale, scale);
            if (hourly) drawHourly(c);
            else drawDaily(c);
            c.restoreToCount(save);
        }

        private void text(Canvas c, String value, float x, float y, float size, int color) {
            paint.setColor(color);
            paint.setTextSize(size);
            c.drawText(value, x, y, paint);
        }

        private float center(int i) { return (i + 0.5f) * step; }
        private float temperature(int i) { return 66 + (10 - HOURLY[i]) * 4.75f; }

        private void drawHourly(Canvas c) {
            float width = step * count;
            paint.setColor(0xffedf2fa);
            paint.setStrokeWidth(0.75f);
            for (int n = 0; n <= 3; n++) c.drawLine(0, 66 + n * 19, width, 66 + n * 19, paint);
            path.rewind();
            path.moveTo(center(0), temperature(0));
            for (int i = 1; i < count; i++) {
                float mid = i * step;
                path.cubicTo(mid, temperature(i - 1), mid, temperature(i), center(i), temperature(i));
            }
            paint.setColor(BLUE);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(1.7f);
            c.drawPath(path, paint);
            path.lineTo(center(count - 1), 137);
            path.lineTo(center(0), 137);
            path.close();
            paint.setStyle(Paint.Style.FILL);
            paint.setShader(new LinearGradient(0, 66, 0, 137, 0x332679f6, 0x002679f6, Shader.TileMode.CLAMP));
            c.drawPath(path, paint);
            paint.setShader(null);
            for (int i = 0; i < count; i++) {
                float x = center(i);
                paint.setColor(BLUE);
                c.drawCircle(x, temperature(i), i == selected ? 4.5f : 2.5f, paint);
                paint.setColor(Color.WHITE);
                c.drawCircle(x, temperature(i), i == selected ? 2.4f : 1.2f, paint);
                text(c, i % 5 == 0 ? "良" : "优", x, 153, 11, 0xff218466);
                text(c, (i % 3 + 1) + "级", x, 176, 10.5f, SUB);
                if (hour(i) % 2 == 1) text(c, tick(i), x, 202, 11.5f, INK);
            }
            float point = center(selected);
            float left = strip.getScrollX() / scale;
            float middle = Math.max(left + 58, Math.min(left + strip.getWidth() / scale - 58, point));
            paint.setColor(BLUE);
            c.drawRoundRect(middle - 56, 5, middle + 56, 35, 15, 15, paint);
            path.rewind();
            path.moveTo(point - 5, 34);
            path.lineTo(point + 5, 34);
            path.lineTo(point, 41);
            path.close();
            c.drawPath(path, paint);
            paint.setStrokeWidth(1);
            c.drawLine(point, 40, point, temperature(selected) - 4, paint);
            text(c, reading(selected), middle, 25, 14, Color.WHITE);
        }

        private void icon(Canvas c, float x, String sky) {
            if (!"阴".equals(sky)) {
                paint.setColor(0xffffba36);
                c.drawCircle(x - ("晴".equals(sky) ? 0 : 5), 77, 9, paint);
            }
            if (!"晴".equals(sky)) {
                paint.setColor("阴".equals(sky) ? 0xff95a9c3 : 0xffb2d3ef);
                c.drawCircle(x + 3, 78, 8, paint);
                c.drawRoundRect(x - 11, 77, x + 14, 88, 6, 6, paint);
            }
        }

        private void drawDaily(Canvas c) {
            paint.setColor(0xffeef6ff);
            c.drawRoundRect(step + 2, 0, 2 * step - 2, 252, 10, 10, paint);
            for (int i = 0; i < count; i++) {
                float x = center(i);
                String sky = SKY[i % SKY.length];
                text(c, DAYS[i], x, 20, 14, i == 1 ? BLUE : INK);
                text(c, date(i), x, 39, 11, SUB);
                icon(c, x, sky);
                text(c, sky, x, 108, 12, INK);
                text(c, (i % 2 == 1 ? "北风" : "东风") + (i % 3 + 1) + "级", x, 242, 11, SUB);
            }
            drawRange(c, HIGH, 174, 0xffed8c31, -10);
            drawRange(c, LOW, 189, 0xff4594eb, 20);
        }

        private void drawRange(Canvas c, int[] values, int y, int color, int offset) {
            paint.setStrokeWidth(1.5f);
            for (int i = 0; i < values.length; ++i) {
                float x = center(i), point = y - values[i] * 3;
                paint.setColor(color);
                if (i > 0) c.drawLine(center(i - 1), y - values[i - 1] * 3, x, point, paint);
                c.drawCircle(x, point, 2.7f, paint);
                text(c, values[i] + "°", x, point + offset, 13, INK);
            }
        }
    }
}
