package app.kivio.fixtures;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** The only launches in this catalog are explicit activities inside the fixture APK. */
public final class MainActivity extends FixtureActivity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout body = column();
        pad(body, 19, 34, 19, 26);
        body.addView(label("KIVIO   /   手机测试", 13, BLUE, true));
        TextView name = heading("离线场景", 32);
        pad(name, 0, 6, 0, 5);
        body.addView(name);
        body.addView(label("虚构数据，无需登录。返回这里可重新开始。", 15, SUB, false));
        card(body, WeatherActivity.class, "逐时天气", "查看逐小时曲线和多日预报", "天", 0xff2368b7);
        card(body, SocialActivity.class, "公开帖子", "搜索、筛选作者和阅读原帖", "帖", 0xff0f7865);
        card(body, SettingsActivity.class, "时钟设置", "浏览闹钟、日期和时区设置", "时", 0xff8d5527);
        card(body, ReaderActivity.class, "网页阅读", "查阅发布记录和长文表格", "读", 0xff6650a4);
        push(scroll(body));
    }

    private void card(LinearLayout body, Class<? extends Activity> activity, String title,
                      String hint, String initial, int accent) {
        LinearLayout row = row();
        pad(row, 16, 20, 14, 20);
        clickable(row, Color.WHITE, 22, v -> startActivity(new Intent(this, activity)));
        TextView tile = label(initial, 18, accent, true);
        tile.setGravity(Gravity.CENTER);
        tile.setBackground(round(0xffe8edf5, 14));
        row.addView(tile, dp(45), dp(45));
        LinearLayout copy = column();
        pad(copy, 14, 0, 8, 0);
        copy.addView(label(title, 18, INK, true));
        TextView subtitle = label(hint, 13, SUB, false);
        pad(subtitle, 0, 4, 0, 0);
        copy.addView(subtitle);
        row.addView(copy, share(WRAP));
        row.addView(chevron(), WRAP, WRAP);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(MATCH, WRAP);
        layout.topMargin = dp(16);
        body.addView(row, layout);
    }
}

/** Shared primitive views for the catalog, clock and reader. Back reveals the original view. */
abstract class FixtureActivity extends Activity {
    static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT, WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    static final int INK = 0xff162136, SUB = 0xff55647a, BLUE = 0xff245fa5;
    static final int CANVAS = 0xfff1f4f8, LINE = 0xffdfe5ec;
    private FrameLayout screens;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        screens = new FrameLayout(this);
        screens.setFitsSystemWindows(true);
        screens.setBackgroundColor(CANVAS);
        setContentView(screens);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
    }

    final void push(View page) {
        int count = screens.getChildCount();
        if (count > 0) screens.getChildAt(count - 1).setVisibility(View.INVISIBLE);
        screens.addView(page, MATCH, MATCH);
    }

    final void hideKeyboard() {
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(screens.getWindowToken(), 0);
    }

    final void back() {
        int count = screens.getChildCount();
        if (count <= 1) {
            finish();
            return;
        }
        screens.removeViewAt(count - 1);
        screens.getChildAt(count - 2).setVisibility(View.VISIBLE);
    }

    @Override public void onBackPressed() { back(); }

    final int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    final void pad(View v, int l, int t, int r, int b) { v.setPadding(dp(l), dp(t), dp(r), dp(b)); }
    final LinearLayout.LayoutParams fill() { return new LinearLayout.LayoutParams(MATCH, 0, 1f); }
    final LinearLayout.LayoutParams share(int height) { return new LinearLayout.LayoutParams(0, height, 1f); }

    final LinearLayout column() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        return box;
    }

    final LinearLayout row() {
        LinearLayout box = new LinearLayout(this);
        box.setGravity(Gravity.CENTER_VERTICAL);
        return box;
    }

    final ScrollView scroll(View content) {
        ScrollView scroll = new ScrollView(this);
        scroll.addView(content, MATCH, WRAP);
        return scroll;
    }

    final TextView label(String value, int size, int color, boolean bold) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        if (bold) text.setTypeface(Typeface.DEFAULT_BOLD);
        text.setGravity(Gravity.CENTER_VERTICAL);
        return text;
    }

    final TextView heading(String value, int size) {
        TextView title = label(value, size, INK, true);
        title.setAccessibilityHeading(true);
        return title;
    }

    final GradientDrawable round(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(radius));
        return background;
    }

    final void clickable(View target, int bg, int radius, View.OnClickListener click) {
        target.setBackground(new RippleDrawable(ColorStateList.valueOf(0x1e245fa5),
            round(bg, radius), round(Color.WHITE, radius)));
        target.setOnClickListener(click);
    }

    final TextView button(String name, int color, View.OnClickListener click) {
        TextView text = label(name, 16, color, true);
        text.setGravity(Gravity.CENTER);
        text.setMinHeight(dp(48));
        clickable(text, Color.TRANSPARENT, 20, click);
        return text;
    }

    final TextView chevron() {
        TextView v = label("›", 24, SUB, false);
        v.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return v;
    }

    final LinearLayout toolbar(LinearLayout page, String title) {
        LinearLayout bar = row();
        TextView arrow = button("←", INK, v -> back());
        arrow.setContentDescription("返回");
        arrow.setTextSize(24);
        bar.addView(arrow, dp(55), MATCH);
        bar.addView(heading(title, 20), share(MATCH));
        page.addView(bar, MATCH, dp(60));
        return bar;
    }

    final void rule(LinearLayout container) {
        View line = new View(this);
        line.setBackgroundColor(LINE);
        container.addView(line, MATCH, Math.max(1, dp(1) / 2));
    }
}
