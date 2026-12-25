package app.kivio.fixtures;

import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.TextView;

/** Fixed read-only clock preferences. No system setting, clock or alarm APIs are used. */
public final class SettingsActivity extends FixtureActivity {
    private static final String[] TABS = {"闹钟", "时钟", "计时器", "秒表"};
    private final TextView[] buttons = new TextView[TABS.length];
    private TextView title;
    private FrameLayout content;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout page = column();
        LinearLayout bar = row();
        pad(bar, 22, 0, 6, 0);
        title = heading(TABS[0], 24);
        bar.addView(title, share(MATCH));
        TextView menu = button("⋮", INK, this::menu);
        menu.setContentDescription("更多选项");
        menu.setTextSize(26);
        bar.addView(menu, dp(52), MATCH);
        page.addView(bar, MATCH, dp(64));
        content = new FrameLayout(this);
        page.addView(content, fill());
        LinearLayout nav = row();
        pad(nav, 8, 8, 8, 8);
        nav.setBackgroundColor(Color.WHITE);
        for (int i = 0; i < TABS.length; i++) {
            int index = i;
            buttons[i] = button(TABS[i], SUB, v -> select(index));
            nav.addView(buttons[i], share(dp(50)));
        }
        page.addView(nav, MATCH, WRAP);
        select(0);
        push(page);
    }

    private void menu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor, Gravity.END);
        menu.getMenu().add("设置").setOnMenuItemClickListener(item -> {
            settings();
            return true;
        });
        menu.getMenu().add("关于时钟").setOnMenuItemClickListener(item -> {
            LinearLayout body = subpage("关于时钟");
            group(body, "离线演示");
            entry(body, "示例版本", "1.0");
            entry(body, "数据来源", "固定示例，不读取或修改系统设置。");
            return true;
        });
        menu.show();
    }

    private void select(int tab) {
        title.setText(TABS[tab]);
        for (int i = 0; i < buttons.length; i++) {
            boolean selected = i == tab;
            buttons[i].setSelected(selected);
            buttons[i].setTextColor(selected ? BLUE : SUB);
            buttons[i].setBackground(round(selected ? 0xffdfebfd : Color.TRANSPARENT, 24));
        }
        LinearLayout body = column();
        pad(body, 17, 8, 17, 18);
        if (tab == 0) {
            group(body, "下一个闹钟");
            display(body, "07:15", "工作日 · 起床", "已开启");
            display(body, "09:45", "周六、周日 · 晨跑", "已关闭");
            display(body, "18:30", "每天 · 浇花", "已开启");
        } else if (tab == 1) {
            display(body, "09:24", "本地 · 1 月 9 日星期五", "上午");
            group(body, "世界时钟");
            entry(body, "东京", "10:24 · 快 1 小时");
            entry(body, "伦敦", "01:24 · 慢 8 小时");
            entry(body, "洛杉矶", "17:24 · 昨天");
        } else if (tab == 2) {
            display(body, "12:00", "泡茶 · 计时器", "已暂停");
            group(body, "最近使用");
            entry(body, "短休息", "5 分钟");
            entry(body, "专注", "25 分钟");
        } else {
            display(body, "03:24.16", "秒表", "已暂停");
            group(body, "分段记录");
            entry(body, "第 2 段", "01:38.12");
            entry(body, "第 1 段", "01:46.04");
        }
        content.removeAllViews();
        content.addView(scroll(body), MATCH, MATCH);
    }

    private void display(LinearLayout parent, String value, String name, String state) {
        LinearLayout panel = column();
        panel.setBackground(round(Color.WHITE, 25));
        pad(panel, 20, 15, 20, 20);
        panel.addView(label(value, 40, INK, false));
        LinearLayout line = row();
        line.addView(label(name, 15, SUB, false), share(WRAP));
        line.addView(label(state, 14, BLUE, true));
        panel.addView(line);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH, WRAP);
        params.bottomMargin = dp(12);
        parent.addView(panel, params);
    }

    private LinearLayout subpage(String name) {
        LinearLayout page = column();
        toolbar(page, name);
        LinearLayout body = column();
        pad(body, 15, 0, 15, 32);
        page.addView(scroll(body), fill());
        push(page);
        return body;
    }

    private void group(LinearLayout body, String name) {
        TextView section = label(name, 14, BLUE, true);
        section.setAccessibilityHeading(true);
        pad(section, 15, 17, 0, 9);
        body.addView(section, MATCH, WRAP);
    }

    private void entry(LinearLayout body, String key, String value) {
        entry(body, key, value, null);
    }

    private void entry(LinearLayout body, String key, String value, Runnable open) {
        LinearLayout row = row();
        pad(row, 17, 12, 16, 12);
        LinearLayout pair = column();
        pair.addView(label(key, 16, INK, false));
        TextView status = label(value, 14, SUB, false);
        pad(status, 0, 3, 0, 0);
        pair.addView(status);
        row.addView(pair, share(WRAP));
        if (open != null) {
            row.addView(chevron(), WRAP, WRAP);
            clickable(row, Color.WHITE, 12, v -> open.run());
        } else {
            row.setBackground(round(Color.WHITE, 12));
        }
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH, WRAP);
        params.bottomMargin = dp(2);
        body.addView(row, params);
    }

    private void settings() {
        LinearLayout body = subpage("设置");
        group(body, "时钟");
        entry(body, "样式", "数字时钟");
        entry(body, "显示秒数", "已关闭");
        entry(body, "自动显示家乡时钟", "已开启");
        entry(body, "家乡时区", "东京 · GMT+09:00");
        entry(body, "更改日期和时间", "查看日期、时区和时间格式", this::dateTime);
        group(body, "闹钟");
        entry(body, "自动静音", "10 分钟后");
        entry(body, "稍后提醒时长", "7 分钟");
        entry(body, "闹钟音量", "65%");
        entry(body, "音量渐强", "30 秒");
        entry(body, "音量按钮", "稍后提醒");
        entry(body, "每周第一天", "星期一");
        group(body, "计时器");
        entry(body, "计时器提示音", "海风");
        entry(body, "音量渐强", "15 秒");
        entry(body, "振动", "已开启");
    }

    private void dateTime() {
        LinearLayout body = subpage("日期和时间");
        group(body, "时间");
        entry(body, "自动设置时间", "已开启");
        entry(body, "日期", "2026 年 1 月 9 日 星期五");
        entry(body, "时间", "09:24");
        group(body, "时区");
        entry(body, "自动设置时区", "已关闭");
        entry(body, "时区", "中国标准时间", this::zone);
        group(body, "时间格式");
        entry(body, "使用地区默认设置", "已关闭");
        entry(body, "使用 24 小时制", "已开启");
    }

    private void zone() {
        LinearLayout body = subpage("时区");
        group(body, "当前时区");
        entry(body, "地区", "中国");
        entry(body, "城市", "上海");
        entry(body, "时区名称", "中国标准时间");
        entry(body, "与格林尼治标准时间的偏移量", "GMT+08:00");
        entry(body, "夏令时", "不使用");
    }
}
