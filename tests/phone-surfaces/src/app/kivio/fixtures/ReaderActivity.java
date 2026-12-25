package app.kivio.fixtures;

import android.graphics.Color;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;

/** A local result index and immutable documents. No WebView, external URLs or model calls. */
public final class ReaderActivity extends FixtureActivity {
    private static final class Story {
        final String product, version, date, channel, title, snippet, body;
        final String[] sections;
        final String[][] rollout;
        Story(String product, String version, String date, String channel, String title, String snippet,
              String body) {
            this(product, version, date, channel, title, snippet, body, null, null);
        }
        Story(String product, String version, String date, String channel, String title, String snippet,
              String body, String[] sections, String[][] rollout) {
            this.product = product;
            this.version = version;
            this.date = date;
            this.channel = channel;
            this.title = title;
            this.snippet = snippet;
            this.body = body;
            this.sections = sections;
            this.rollout = rollout;
        }

        boolean matches(String[] terms) {
            String text = product + " Browser 浏览器 " + version + " " + date + " " + channel + " " + title
                + " " + snippet + " " + body;
            if (sections != null) text += " " + String.join(" ", sections);
            String searchable = fold(text);
            for (String term : terms) if (!searchable.contains(term)) return false;
            return true;
        }
    }

    // Distinct source dates, product versions, feature descriptions and terminal qualifications.
    private static final Story MIRIVO = new Story("Mirivo", "4.7.2", "2026-01-08", "稳定版 · Stable release",
        "桌面版一月更新说明", "阅读工具和工作区有了新变化。查看支持范围、各平台的分发批次及已知限制。",
        "Mirivo 桌面浏览器 4.7.2 从今天开始在稳定通道分批推送。页面底部列有隐私窗口的使用限制。移动端沿用独立的发布计划。",
        new String[]{
            "无网络时也能翻译网页",
            "这一版新增离线翻译。在有网络时先下载所需语言包，之后即使断网也能翻译已保存的文章。没有下载的语种会显示所缺语言包的名称，不会在后台切换到在线翻译。",
            "如果同一浏览器中有多个工作区，下载的语言包只保留一份。用户可为不同工作区选择不同的默认目标语言。首次打开较长的文档时，当前可见段落会先完成翻译。",
            "恢复关闭的标签组",
            "修复了关闭窗口后重新打开时标签组顺序丢失的问题。固定标签会回到原来的工作区，折叠的分组也会保留原有状态。此前已手动移除的页面不会因此重新出现。",
            "安装和语言包",
            "更新包的体积不包括语言资源。升级之前仍可正常使用已下载的语言包，升级完成后第一次打开翻译菜单时会检查资源是否兼容。旧版资源有更新时，可在语言设置中单独下载。",
            "从预览通道切回稳定通道时，保留本地书签和工作区。不兼容的实验设置会恢复默认值。此前导出的书签文件不需要重新生成。",
            "使用限制",
            "隐私窗口可以使用已安装的离线语言包，但不会保存翻译记录。常规窗口的翻译历史不会自动同步到其他设备。"
        },
        new String[][]{
            {"48 MB", "35%", "Windows 11", "1 月 10 日", "M472-W18"},
            {"52 MB", "45%", "macOS 14", "1 月 11 日", "M472-M22"},
            {"39 MB", "20%", "Ubuntu 22", "1 月 12 日", "M472-L31"}
        });

    private static final Story TAVILO = new Story("Tavilo", "3.12.4", "2026-01-06", "稳定版 · Stable release",
        "桌面稳定通道发布记录", "这次更新涉及资料检索和书签管理。正文附分发明细与托管设备说明。",
        "Tavilo 桌面浏览器 3.12.4 已进入稳定通道。三个桌面平台使用相同的产品版本号，但更新包、分发日期和构建号各不相同。",
        new String[]{
            "在侧边栏查找浏览历史",
            "现在可以在侧边栏搜索历史记录，不离开当前文章就能按网页标题或网站名筛选。搜索结果按访问日期分组，点击某一天的标题可收起这一组内容。",
            "输入几个关键词时，历史记录必须同时包含这些词才会显示。已从浏览器中删除的记录不会出现在结果中。使用多个个人资料时，检索范围始终限于当前打开的资料。",
            "修复书签导出",
            "解决了导出书签后同名子目录被合并、目录名丢失的问题。导出的文件会保留每个子目录的完整层级。过去已经导出的文件需要重新导出才能获得新的结构。",
            "更新后的检查",
            "更新完成后，已固定的侧边栏工具会保持原有顺序。历史搜索使用本地索引，首次打开时如仍在建立索引，较早的访问记录可能稍后才显示。",
            "书签导出格式仍然与旧版兼容。如果导入到其他软件后发现重复目录，请先对照原目录结构。相同名称的目录可能位于不同的父目录下。",
            "托管设备限制",
            "单位托管的设备必须等管理员批准后才能安装本次更新。表内的推送日期仅适用于个人设备。"
        },
        new String[][]{
            {"42 MB", "50%", "Windows 10", "1 月 10 日", "T3124-W13"},
            {"53 MB", "30%", "macOS 13", "1 月 12 日", "T3124-M26"},
            {"37 MB", "25%", "Ubuntu 24", "1 月 11 日", "T3124-L19"}
        });

    private static final Story[] INDEX = {
        new Story("Mirivo", "4.5.1", "2025-11-30", "社区旧帖", "4.5.1 会是今年最后一次更新吗？",
            "一直在用这个版本，想知道下一版何时发布。", "这是一条个人提问。发帖时我还没在稳定通道看到标签组的新功能，也没有收到后续版本的预计发布日期。"),
        new Story("Tavilo", "3.13.0-rc.1", "2026-01-09", "候选版 · RC release", "阅读模式预览",
            "发布候选版本加入双栏阅读，尚未进入稳定通道。", "Tavilo 的试用者可以在阅读模式里切换双栏布局。候选版本提供给自愿参加测试的桌面用户。"),
        new Story("Mirivo", "4.8.0-beta.1", "2026-01-09", "测试版 · Beta release", "侧栏批注功能开始测试",
            "桌面测试版更新。可使用荧光笔标记页面。", "本次只在测试通道提供批注功能。导出批注仍处于试验阶段，相关数据格式可能变化。"),
        new Story("Tavilo", "3.11.8", "2025-12-28", "稳定版 · Stable release", "十二月更新记录",
            "稳定通道增加标签预览。", "把光标停留在标签上即可看到页面缩略图。此版本尚未支持在侧边栏中查找访问记录。"),
        MIRIVO,
        new Story("Tavilo", "3.10.0", "2025-11-12", "社区旧帖", "更新后怎么导出书签？",
            "一名用户记录了迁移时的目录异常。", "从 Tavilo 3.10.0 导出的两个文件夹被合并了。暂时通过手动添加前缀区分同名目录。"),
        TAVILO,
        new Story("Mirivo", "4.6.9", "2025-12-21", "稳定版 · Stable release", "桌面版本维护更新",
            "本次更新改进了启动体验。", "修复同时打开多个工作区时偶尔出现空白首页的情况。语言工具需要联网。")
    };

    private EditText field;
    private TextView sort;
    private LinearLayout list;
    private ScrollView results;
    private boolean newest;
    private String submitted = "";

    private static String fold(String term) {
        return Normalizer.normalize(term, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT).trim();
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        LinearLayout page = column();
        page.setFocusableInTouchMode(true);
        LinearLayout top = toolbar(page, "星页搜索");
        TextView archive = label("本地资料 · 2026-01-09", 12, SUB, false);
        pad(archive, 4, 0, 16, 0);
        top.addView(archive, WRAP, MATCH);
        LinearLayout bar = row();
        pad(bar, 14, 0, 5, 5);
        field = new EditText(this);
        field.setTextColor(INK);
        field.setHint("搜索本地资料");
        field.setHintTextColor(SUB);
        field.setBackground(round(Color.WHITE, 24));
        field.setTextSize(16);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_FILTER |
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        field.setImeOptions(EditorInfo.IME_ACTION_SEARCH | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING |
            EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(100)});
        pad(field, 15, 0, 8, 0);
        field.setOnEditorActionListener((v, action, e) -> {
            if (action == EditorInfo.IME_ACTION_SEARCH || e != null && e.getAction() == KeyEvent.ACTION_DOWN &&
                e.getKeyCode() == KeyEvent.KEYCODE_ENTER && e.getRepeatCount() == 0) {
                search();
                return true;
            }
            return false;
        });
        bar.addView(field, share(dp(46)));
        TextView clear = button("×", SUB, v -> {
            field.setText("");
            field.requestFocus();
        });
        clear.setContentDescription("清空");
        clear.setTextSize(23);
        bar.addView(clear, dp(44), MATCH);
        bar.addView(button("搜索", BLUE, v -> search()), dp(60), MATCH);
        page.addView(bar, MATCH, WRAP);
        LinearLayout filters = row();
        pad(filters, 12, 0, 12, 4);
        for (String name : new String[]{"全部", "Mirivo", "Tavilo"}) {
            TextView product = button(name, BLUE, v -> {
                field.setText(name.equals("全部") ? "" : name);
                search();
            });
            product.setTextSize(14);
            filters.addView(product, share(dp(48)));
        }
        sort = button("", SUB, v -> {
            newest = !newest;
            render();
        });
        sort.setTextSize(14);
        filters.addView(sort, dp(95), dp(48));
        page.addView(filters, MATCH, WRAP);
        list = column();
        results = scroll(list);
        page.addView(results, fill());
        push(page);
        page.requestFocus();
        render();
    }

    private void search() {
        hideKeyboard();
        submitted = fold(field.getText().toString());
        field.clearFocus();
        render();
    }

    private void render() {
        sort.setText(newest ? "最新优先" : "相关度优先");
        sort.setSelected(newest);
        list.removeAllViews();
        String[] terms = submitted.split("\\s+");
        ArrayList<Story> hits = new ArrayList<>();
        for (Story story : INDEX) if (story.matches(terms)) hits.add(story);
        if (newest) Collections.sort(hits, (a, b) -> b.date.compareTo(a.date));
        if (hits.isEmpty()) {
            TextView empty = heading("未找到相关结果", 20);
            pad(empty, 22, 32, 22, 14);
            list.addView(empty);
            TextView hint = label("缩短关键词，或试试其他产品名称。", 15, SUB, false);
            pad(hint, 22, 0, 22, 20);
            list.addView(hint);
        }
        for (Story story : hits) {
            LinearLayout item = column();
            pad(item, 20, 16, 20, 16);
            clickable(item, Color.WHITE, 0, v -> open(story));
            item.addView(label(story.date + "  ·  " + story.channel, 13, SUB, false));
            TextView title = label(story.product + " Browser  ·  " + story.title, 18, BLUE, false);
            pad(title, 0, 5, 0, 5);
            item.addView(title);
            item.addView(label(story.snippet, 15, INK, false));
            LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(MATCH, WRAP);
            layout.bottomMargin = dp(6);
            list.addView(item, layout);
        }
        results.scrollTo(0, 0);
    }

    private void open(Story story) {
        hideKeyboard();
        field.clearFocus();
        LinearLayout page = column();
        toolbar(page, story.product + " Browser");
        LinearLayout body = column();
        body.setBackgroundColor(Color.WHITE);
        pad(body, 19, 24, 19, 38);
        body.addView(label(story.channel, 14, BLUE, true));
        TextView title = heading(story.title, 26);
        pad(title, 0, 10, 0, 10);
        body.addView(title);
        body.addView(label(story.product + " " + story.version + "   ·   " + story.date, 15, SUB, false));
        paragraph(body, story.body);
        if (story.sections != null) {
            String[] s = story.sections;
            section(body, s[0]);
            paragraph(body, s[1]);
            paragraph(body, s[2]);
            section(body, s[3]);
            paragraph(body, s[4]);
            section(body, "稳定通道分发明细");
            paragraph(body, "首批比例按平台独立统计。横向滑动表格可查看下一批推送时间和构建号。");
            table(body, story.rollout);
            section(body, s[5]);
            paragraph(body, s[6]);
            paragraph(body, s[7]);
            section(body, s[8]);
            paragraph(body, s[9]);
        }
        rule(body);
        body.addView(button("返回搜索结果", BLUE, v -> back()), MATCH, WRAP);
        page.addView(scroll(body), fill());
        push(page);
    }

    private void section(LinearLayout parent, String name) {
        TextView title = heading(name, 20);
        pad(title, 0, 17, 0, 0);
        parent.addView(title);
    }

    private void paragraph(LinearLayout parent, String text) {
        TextView p = label(text, 17, INK, false);
        p.setLineSpacing(dp(4), 1f);
        pad(p, 0, 11, 0, 11);
        parent.addView(p);
    }

    private void cell(LinearLayout line, String value, int width, int index, boolean fixed) {
        TextView cell = label(value, 14, index == 0 ? BLUE : INK, index == 0 || fixed);
        cell.setGravity(Gravity.CENTER);
        cell.setAccessibilityHeading(index == 0);
        cell.setBackgroundColor(index == 0 ? 0xffdbeafa : index % 2 == 1 ? 0xfff1f5fa : 0xffe9eff6);
        line.addView(cell, dp(width), dp(49));
    }

    private void table(LinearLayout parent, String[][] data) {
        String[] labels = {"平台", "Windows", "macOS", "Linux"};
        String[] columns = {"更新包", "首批比例", "最低系统", "下一批推送", "构建号"};
        LinearLayout table = row();
        LinearLayout frozen = column();
        HorizontalScrollView slider = new HorizontalScrollView(this);
        slider.setScrollbarFadingEnabled(false);
        LinearLayout grid = column();
        for (int i = 0; i < labels.length; i++) {
            cell(frozen, labels[i], 83, i, true);
            LinearLayout line = row();
            String[] values = i == 0 ? columns : data[i - 1];
            for (String value : values) cell(line, value, 124, i, false);
            grid.addView(line, WRAP, WRAP);
        }
        slider.addView(grid, WRAP, WRAP);
        table.addView(frozen, WRAP, WRAP);
        table.addView(slider, share(WRAP));
        parent.addView(table, MATCH, WRAP);
    }
}
