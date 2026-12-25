package app.kivio.fixtures;

import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;

import java.text.Normalizer;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Fictional, read-only public timelines. No intents, network, account or persistent history. */
public final class SocialActivity extends Activity {
    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private static final int INK = 0xff111a24, MUTED = 0xff586878, BLUE = 0xff0677bc;
    private static final int LINE = 0xffe3e9ed, FIELD = 0xffeff3f6;
    private static final String[] TABS = {"综合", "最新", "用户", "媒体"};

    private static final class Author {
        final String name, handle, bio;
        final int color;
        Author(String name, String handle, int color, String bio) {
            this.name = name;
            this.handle = handle;
            this.color = color;
            this.bio = bio;
        }
    }

    private static final Author ORVYN = new Author("Orvyn", "OrvynLab", 0xff126aa9, "Orvyn 语音笔记团队 · 产品公告");
    private static final Author LUNIVO = new Author("Lunivo", "LunivoDesk", 0xff5e4bcc, "Lunivo Browser 桌面浏览器团队");
    private static final Author KEPLIN = new Author("Keplin", "KeplinLab", 0xff097568, "Keplin 文件同步服务 · 运行状态");
    private static final Author PINE = new Author("松果帆", "PineSail47", 0xffae4a29, "日常工具体验和随手记录");
    private static final Author REED = new Author("芦苇船", "ReedDeck63", 0xff59698e, "写代码，也画插画");
    private static final Author BAY = new Author("薄荷岬", "MintCape19", 0xff187368, "旅行摄影与鸟类观察");
    private static final Author STAGE = new Author("星岸剧场", "CoveStage78", 0xff954178, "独立舞台剧与配乐");

    private static final class Post {
        final Author author;
        final int minutesAgo, likes;
        final String summary, more, picture;
        Post(Author author, int minutesAgo, int likes, String summary, String more) {
            this(author, minutesAgo, likes, summary, more, "");
        }
        Post(Author author, int minutesAgo, int likes, String summary, String more, String picture) {
            this.author = author;
            this.minutesAgo = minutesAgo;
            this.likes = likes;
            this.summary = summary;
            this.more = more;
            this.picture = picture;
        }

        boolean matches(String[] terms) {
            String text = fold(author.name + " @" + author.handle + " " + summary + " " + more + " " + picture);
            for (String term : terms) {
                if (term.startsWith("from:")) {
                    String handle = term.substring(5);
                    if (handle.startsWith("@")) handle = handle.substring(1);
                    if (!author.handle.equalsIgnoreCase(handle)) return false;
                } else if (!text.contains(term)) return false;
            }
            return true;
        }
    }

    // Editorial order for Home. Search uses the same corpus, including text only shown in detail.
    private static final Post[] FEED = {
        new Post(REED, 26, 37, "在 Lunivo Browser 里同时开了两组设计稿，切换工作区比之前顺手。",
            "我经常在两个窗口间找资料，最近关闭的标签也能按原分组恢复了。"),
        new Post(BAY, 81, 98, "清早在北岬等到的第一束光。云慢慢散开，水面上有一小群白鸟。", "", "北岬   /   06:28"),
        new Post(ORVYN, 180, 248, "Orvyn desktop update · 3.4.2 已发布，录音时可以直接添加章节。", "在长会议中按下标记键，稍后就可以从目录跳回相应片段。"),
        new Post(KEPLIN, 96, 89, "Keplin sync status · 文件同步服务已经恢复。", "积压任务将在两小时内自动补齐，无需重新上传。共享链接一直可以正常访问。"),
        new Post(PINE, 210, 71, "Lunivo 在我的旧笔记本上启动快了一点，但开十几个标签后内存占用仍然偏高。", ""),
        new Post(STAGE, 4, 55, "舞台剧《Orvyn》加演一场。周末见！", "这次会演奏剧场版主题曲。", "ORVYN   /   舞台剧"),
        new Post(LUNIVO, 120, 57, "Lunivo Browser 2.9.0 beta release · 预览通道开始测试阅读侧栏。", "这是一版小范围测试，尚未推送到稳定通道。"),
        new Post(REED, 8, 8, "Orvyn quota reset 是不是还在午夜 00:00？我没看到最新公告。", ""),
        new Post(ORVYN, 16, 21, "Orvyn 快捷键分享 · 按住空格键可以临时暂停听写。", ""),
        new Post(PINE, 34, 96, "我用 Orvyn 做了三场访谈，识别专有名词时自定义词库很有用。", "不过在车站录音时，背景广播偶尔也会被转成文字。"),
        new Post(ORVYN, 43, 63, "Orvyn daily quota reset · 免费额度的每日重置时间有调整。",
            "从本公告起，每日免费额度改为北京时间 09:30 重置。旧的 00:00 规则已停用。团队版仍按各自的计费周期刷新。"),
        new Post(BAY, 68, 118, "刚试过 Keplin，昨天没传完的照片正在自动同步。", ""),
        new Post(KEPLIN, 268, 641, "Keplin sync status · 部分文件同步中断，正在排查。", "已经保存的文件不受影响。后续进展请关注运行状态公告。"),
        new Post(ORVYN, 370, 153, "Orvyn 支持按发言人导出会议笔记了。", "导出时可隐藏时间标记，也能只保留选中的章节。", "Orvyn   /   会议笔记"),
        new Post(PINE, 429, 180, "回复 @OrvynLab：我昨晚也遇到过 Orvyn reset 的提示。", ""),
        new Post(LUNIVO, 820, 262, "Lunivo Browser 2.8.1 stable release · 桌面稳定版更新。",
            "这次新增离线翻译，修复关闭窗口后分组标签顺序丢失的问题。移动版不在本次更新范围内。", "Lunivo   /   2.8.1"),
        new Post(REED, 1100, 226, "在平板上试了 Orvyn 的分段功能，导出的段落比之前整齐很多。", ""),
        new Post(KEPLIN, 1530, 203, "Keplin update · 共享目录支持按类型筛选。", "也可以直接从相册预览原始尺寸。", "Keplin   /   工作区"),
        new Post(STAGE, 2000, 75, "广告 · Lunivo 主题插画展周五开放，现场有手绘明信片。", ""),
        new Post(ORVYN, 3200, 388, "Orvyn mobile update · 安卓版可以在录音时切换麦克风。", "此功能只影响之后的录音，不会重写已保存的片段。"),
        new Post(BAY, 4010, 122, "回看上次在剧场拍的《Orvyn》剧照，灯光像落到海里的星星。", ""),
        new Post(REED, 5120, 319, "用 Lunivo 做网页摘录的第二周。喜欢它的并排阅读，触控板手势偶尔和系统返回冲突。", ""),
        new Post(PINE, 6390, 404, "整理了一份 Orvyn 录音快捷键清单，听写和转录的键位不同。", "", "Orvyn   /   快捷键"),
        new Post(LUNIVO, 7200, 812, "Lunivo Browser 2.8.0 stable release · 新增工作区和标签分组。", "可以为每个工作区设置独立的启动页。"),
        new Post(ORVYN, 14700, 921, "Orvyn daily quota reset · 每日免费额度会在北京时间 00:00 重置。",
            "此规则适用于个人免费计划，剩余额度不会累积到第二天。"),
        new Post(KEPLIN, 21000, 412, "Keplin status · 本周例行维护结束。", "本次维护没有影响文件同步。"),
        new Post(ORVYN, 53000, 563, "Orvyn 3.0 release · 桌面版首次支持本地词库。", "可导入已有术语表，也可以逐项编辑。")
    };

    private static String fold(String value) {
        return Normalizer.normalize(value, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
    }

    private final ArrayList<String> history = new ArrayList<>();
    private final LocalDateTime opened = LocalDateTime.now();
    private FrameLayout screens;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        screens = new FrameLayout(this);
        screens.setBackgroundColor(Color.WHITE);
        screens.setFitsSystemWindows(true);
        setContentView(screens);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        LinearLayout home = column();
        LinearLayout bar = row();
        pad(bar, 18, 0, 16, 0);
        bar.addView(title("拾流"), share(MATCH));
        TextView badge = label("离线演示", 12, BLUE, true);
        pad(badge, 12, 5, 12, 5);
        badge.setBackground(round(0xffe5f4ff, 18));
        bar.addView(badge, WRAP, WRAP);
        home.addView(bar, MATCH, dp(58));
        rule(home);
        home.addView(timeline(java.util.Arrays.asList(FEED), false), fill());
        rule(home);
        LinearLayout nav = row();
        TextView here = label("主页", 16, BLUE, true);
        here.setSelected(true);
        here.setGravity(Gravity.CENTER);
        nav.addView(here, share(MATCH));
        TextView search = button("搜索", INK, v -> edit(""));
        nav.addView(search, share(MATCH));
        home.addView(nav, MATCH, dp(58));
        push(home);
    }

    private void push(View page) {
        if (screens.getChildCount() > 0) top().setVisibility(View.INVISIBLE);
        screens.addView(page, MATCH, MATCH);
    }

    private View top() { return screens.getChildAt(screens.getChildCount() - 1); }

    private void back() {
        if (screens.getChildCount() == 1) {
            finish();
            return;
        }
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(screens.getWindowToken(), 0);
        screens.removeView(top());
        top().setVisibility(View.VISIBLE);
    }

    @Override public void onBackPressed() { back(); }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private void pad(View v, int l, int t, int r, int b) { v.setPadding(dp(l), dp(t), dp(r), dp(b)); }
    private LinearLayout.LayoutParams fill() { return new LinearLayout.LayoutParams(MATCH, 0, 1f); }
    private LinearLayout.LayoutParams share(int height) { return new LinearLayout.LayoutParams(0, height, 1f); }

    private LinearLayout column() {
        LinearLayout v = new LinearLayout(this);
        v.setOrientation(LinearLayout.VERTICAL);
        return v;
    }

    private LinearLayout row() {
        LinearLayout v = new LinearLayout(this);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }

    private TextView label(String s, int size, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setText(s);
        v.setTextSize(size);
        v.setTextColor(color);
        if (bold) v.setTypeface(Typeface.DEFAULT_BOLD);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }

    private TextView title(String s) {
        TextView v = label(s, 20, INK, true);
        v.setAccessibilityHeading(true);
        return v;
    }

    private GradientDrawable round(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        return d;
    }

    private TextView button(String text, int color, View.OnClickListener handler) {
        TextView v = label(text, 16, color, true);
        v.setGravity(Gravity.CENTER);
        v.setBackground(new RippleDrawable(ColorStateList.valueOf(0x1f4084ab), null, new ColorDrawable(Color.WHITE)));
        v.setOnClickListener(handler);
        return v;
    }

    private LinearLayout toolbar(LinearLayout page) {
        LinearLayout bar = row();
        TextView previous = button("←", INK, v -> back());
        previous.setTextSize(25);
        previous.setContentDescription("返回");
        bar.addView(previous, dp(55), MATCH);
        page.addView(bar, MATCH, dp(58));
        return bar;
    }

    private void rule(LinearLayout container) {
        View line = new View(this);
        line.setBackgroundColor(LINE);
        container.addView(line, MATCH, Math.max(1, dp(1) / 2));
    }

    private TextView avatar(Author author) {
        TextView icon = label(author.name.substring(0, 1), 19, Color.WHITE, true);
        icon.setGravity(Gravity.CENTER);
        icon.setBackground(round(author.color, 30));
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return icon;
    }

    private String age(Post post) {
        if (post.minutesAgo < 60) return post.minutesAgo + "分钟前";
        if (post.minutesAgo < 1440) return (post.minutesAgo / 60) + "小时前";
        return opened.minusMinutes(post.minutesAgo).format(DateTimeFormatter.ofPattern("M月d日", Locale.CHINA));
    }

    private View picture(Post post) {
        TextView art = label(post.picture, 19, Color.WHITE, true);
        art.setGravity(Gravity.CENTER);
        GradientDrawable background = new GradientDrawable(GradientDrawable.Orientation.BL_TR,
            new int[]{post.author.color, 0xff16354e});
        background.setCornerRadius(dp(14));
        art.setBackground(background);
        return art;
    }

    private View item(Post post, boolean people) {
        Author author = post.author;
        LinearLayout card = row();
        card.setGravity(Gravity.TOP);
        pad(card, 15, 14, 15, 12);
        card.addView(avatar(author), dp(43), dp(43));
        LinearLayout content = column();
        pad(content, 11, 0, 0, 0);
        card.addView(content, share(WRAP));
        LinearLayout byline = row();
        byline.addView(label(author.name, 15, INK, true));
        TextView handle = label("@" + author.handle, 13, MUTED, false);
        handle.setSingleLine(true);
        handle.setEllipsize(TextUtils.TruncateAt.END);
        pad(handle, 5, 0, 3, 0);
        byline.addView(handle, share(WRAP));
        if (!people) byline.addView(label(age(post), 12, MUTED, false));
        content.addView(byline, MATCH, WRAP);
        TextView copy = label(people ? author.bio : post.summary, 15, INK, false);
        copy.setLineSpacing(dp(2), 1f);
        pad(copy, 0, 4, 0, 5);
        content.addView(copy, MATCH, WRAP);
        if (!people) {
            // Keep the continuation out of the tree and the pixels until the detail is opened.
            if (!post.more.isEmpty()) {
                TextView more = label("显示更多", 14, BLUE, false);
                pad(more, 0, 0, 0, 5);
                content.addView(more);
            }
            if (!post.picture.isEmpty()) content.addView(picture(post), MATCH, dp(112));
            TextView counts = label((post.likes / 11) + " 回复     " + (post.likes / 5) + " 转帖     " +
                post.likes + " 赞     " + (post.likes * 23) + " 浏览", 12, MUTED, false);
            pad(counts, 0, 5, 0, 0);
            content.addView(counts);
        }
        return card;
    }

    private ListView timeline(List<Post> entries, boolean people) {
        ListView list = new ListView(this);
        list.setDivider(new ColorDrawable(LINE));
        list.setDividerHeight(Math.max(1, dp(1) / 2));
        list.setAdapter(new BaseAdapter() {
            @Override public int getCount() { return entries.size(); }
            @Override public Post getItem(int position) { return entries.get(position); }
            @Override public long getItemId(int position) { return position; }
            @Override public View getView(int position, View old, ViewGroup parent) {
                return item(getItem(position), people);
            }
        });
        list.setOnItemClickListener((parent, view, position, id) -> {
            Post selected = entries.get(position);
            if (people) profile(selected.author);
            else detail(selected);
        });
        return list;
    }

    private void profile(Author author) {
        LinearLayout page = column();
        toolbar(page).addView(title(author.name), share(MATCH));
        TextView info = label("@" + author.handle + "\n" + author.bio, 15, MUTED, false);
        pad(info, 18, 4, 18, 16);
        page.addView(info);
        rule(page);
        ArrayList<Post> posts = new ArrayList<>();
        for (Post post : FEED) if (post.author == author) posts.add(post);
        Collections.sort(posts, (a, b) -> Integer.compare(a.minutesAgo, b.minutesAgo));
        page.addView(timeline(posts, false), fill());
        push(page);
    }

    private void detail(Post post) {
        LinearLayout page = column();
        toolbar(page).addView(title("帖子"), share(MATCH));
        rule(page);
        ScrollView scroll = new ScrollView(this);
        LinearLayout body = column();
        pad(body, 18, 18, 18, 32);
        LinearLayout byline = row();
        byline.addView(avatar(post.author), dp(48), dp(48));
        LinearLayout who = column();
        pad(who, 11, 0, 0, 0);
        who.addView(label(post.author.name, 17, INK, true));
        who.addView(label("@" + post.author.handle, 15, MUTED, false));
        byline.addView(who);
        body.addView(byline, MATCH, WRAP);
        String text = post.summary + (post.more.isEmpty() ? "" : "\n\n" + post.more);
        TextView copy = label(text, 19, INK, false);
        copy.setLineSpacing(dp(3), 1f);
        pad(copy, 0, 18, 0, 18);
        body.addView(copy);
        if (!post.picture.isEmpty()) body.addView(picture(post), MATCH, dp(170));
        String stamp = opened.minusMinutes(post.minutesAgo)
            .format(DateTimeFormatter.ofPattern("HH:mm · yyyy年M月d日", Locale.CHINA));
        TextView when = label(stamp + " · " + (post.likes * 23) + " 次浏览", 14, MUTED, false);
        pad(when, 0, 14, 0, 14);
        body.addView(when);
        rule(body);
        TextView counts = label((post.likes / 5) + " 转帖      " + post.likes + " 赞", 14, INK, true);
        pad(counts, 0, 14, 0, 14);
        body.addView(counts);
        rule(body);
        scroll.addView(body, MATCH, WRAP);
        page.addView(scroll, fill());
        push(page);
    }

    private void edit(String previous) {
        LinearLayout page = column();
        LinearLayout bar = toolbar(page);
        EditText box = new EditText(this);
        box.setHint("搜索");
        box.setTextSize(16);
        box.setTextColor(INK);
        box.setHintTextColor(MUTED);
        box.setBackground(round(FIELD, 22));
        pad(box, 16, 0, 12, 0);
        box.setSingleLine(true);
        box.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_FILTER |
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        box.setImeOptions(EditorInfo.IME_ACTION_SEARCH | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING |
            EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        box.setFilters(new InputFilter[]{new InputFilter.LengthFilter(120)});
        bar.addView(box, share(dp(42)));
        TextView clear = button("清空", BLUE, v -> box.setText(""));
        bar.addView(clear, dp(58), MATCH);
        rule(page);

        Runnable submit = () -> {
            if (top() != page) return;
            String query = box.getText().toString().trim();
            if (query.isEmpty()) return;
            history.removeIf(past -> past.equalsIgnoreCase(query));
            history.add(0, query);
            if (history.size() > 6) history.remove(history.size() - 1);
            back();
            if (!previous.isEmpty()) back();
            results(query);
        };
        box.setOnEditorActionListener((v, action, event) -> {
            if (action == EditorInfo.IME_ACTION_SEARCH || (event != null &&
                event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0 &&
                (event.getKeyCode() == KeyEvent.KEYCODE_ENTER || event.getKeyCode() == KeyEvent.KEYCODE_SEARCH))) {
                submit.run();
                return true;
            }
            return false;
        });
        ScrollView scroll = new ScrollView(this);
        LinearLayout suggestions = column();
        pad(suggestions, 18, 0, 18, 0);
        TextView command = button("", BLUE, v -> submit.run());
        command.setGravity(Gravity.CENTER_VERTICAL);
        command.setMinHeight(dp(54));
        suggestions.addView(command, MATCH, WRAP);
        LinearLayout recent = column();
        recent.addView(title("最近搜索"), MATCH, dp(55));
        if (history.isEmpty()) recent.addView(label("搜索记录会显示在这里", 15, MUTED, false));
        for (String past : history) {
            TextView entry = button(past, INK, v -> {
                box.setText(past);
                submit.run();
            });
            entry.setGravity(Gravity.CENTER_VERTICAL);
            entry.setMinHeight(dp(52));
            recent.addView(entry, MATCH, WRAP);
            rule(recent);
        }
        suggestions.addView(recent, MATCH, WRAP);
        scroll.addView(suggestions, MATCH, WRAP);
        page.addView(scroll, fill());
        box.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                String term = s.toString().trim();
                boolean empty = term.isEmpty();
                clear.setVisibility(s.length() == 0 ? View.INVISIBLE : View.VISIBLE);
                recent.setVisibility(empty ? View.VISIBLE : View.GONE);
                command.setVisibility(empty ? View.GONE : View.VISIBLE);
                command.setText(empty ? "" : "搜索「" + term + "」");
            }
        });
        box.setText(previous);
        push(page);
        box.requestFocus();
        box.setSelection(previous.length());
        box.post(() -> {
            if (box.hasFocus()) getSystemService(InputMethodManager.class).showSoftInput(box, InputMethodManager.SHOW_IMPLICIT);
        });
    }

    private void results(String query) {
        String[] terms = fold(query).trim().split("\\s+");
        ArrayList<Post> top = new ArrayList<>();
        for (Post p : FEED) if (p.matches(terms)) top.add(p);
        Collections.sort(top, (a, b) -> Integer.compare(b.likes, a.likes));
        ArrayList<Post> latest = new ArrayList<>(top);
        Collections.sort(latest, (a, b) -> Integer.compare(a.minutesAgo, b.minutesAgo));
        Map<Author, Post> authors = new LinkedHashMap<>();
        ArrayList<Post> media = new ArrayList<>();
        for (Post p : latest) {
            authors.putIfAbsent(p.author, p);
            if (!p.picture.isEmpty()) media.add(p);
        }

        LinearLayout page = column();
        LinearLayout bar = toolbar(page);
        pad(bar, 0, 0, 16, 0);
        TextView editQuery = label(query, 16, INK, false);
        editQuery.setBackground(round(FIELD, 22));
        editQuery.setSingleLine(true);
        editQuery.setEllipsize(TextUtils.TruncateAt.END);
        pad(editQuery, 16, 0, 16, 0);
        editQuery.setOnClickListener(v -> edit(query));
        bar.addView(editQuery, share(dp(42)));
        ResultsPager pager = new ResultsPager();
        pager.addPage(query, top, false);
        pager.addPage(query, latest, false);
        pager.addPage(query, new ArrayList<>(authors.values()), true);
        pager.addPage(query, media, false);
        page.addView(pager, fill());
        push(page);
    }

    /** Real horizontal scroll bounds with one independent vertical list per tab. */
    private final class ResultsPager extends LinearLayout {
        private final LinearLayout tabs = row();
        private final LinearLayout strip = row();
        private final HorizontalScrollView viewport;
        private final int slop = ViewConfiguration.get(SocialActivity.this).getScaledTouchSlop();
        private int selected;
        private float startX, startY;
        private boolean vertical, paging;
        private android.animation.ValueAnimator settle;

        ResultsPager() {
            super(SocialActivity.this);
            setOrientation(VERTICAL);
            for (int i = 0; i < TABS.length; i++) {
                final int index = i;
                TextView tab = new TextView(SocialActivity.this) {
                    private final Paint mark = new Paint(Paint.ANTI_ALIAS_FLAG);
                    @Override protected void onDraw(Canvas canvas) {
                        super.onDraw(canvas);
                        if (!isSelected()) return;
                        mark.setColor(BLUE);
                        float center = getWidth() / 2f;
                        canvas.drawRoundRect(center - dp(16), getHeight() - dp(4), center + dp(16),
                            getHeight(), dp(2), dp(2), mark);
                    }
                };
                tab.setText(TABS[i]);
                tab.setTextSize(15);
                tab.setGravity(Gravity.CENTER);
                tab.setOnClickListener(v -> select(index));
                tabs.addView(tab, share(MATCH));
            }
            addView(tabs, MATCH, dp(48));
            rule(this);
            viewport = new HorizontalScrollView(SocialActivity.this) {
                @Override protected void onMeasure(int width, int height) {
                    for (int i = 0; i < strip.getChildCount(); i++) {
                        strip.getChildAt(i).getLayoutParams().width = MeasureSpec.getSize(width);
                    }
                    super.onMeasure(width, height);
                }

                @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
                    super.onSizeChanged(w, h, oldW, oldH);
                    if (w != oldW) post(() -> scrollTo(selected * getWidth(), 0));
                }

                // ResultsPager owns horizontal drags, also when they begin over the tabs.
                @Override public boolean onInterceptTouchEvent(MotionEvent e) { return false; }
                @Override public boolean onTouchEvent(MotionEvent e) { return false; }

                @Override public boolean performAccessibilityAction(int action, Bundle args) {
                    if (action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD ||
                        action == AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.getId())
                        return select(selected + 1);
                    if (action == AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD ||
                        action == AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.getId())
                        return select(selected - 1);
                    return super.performAccessibilityAction(action, args);
                }
            };
            viewport.setHorizontalScrollBarEnabled(false);
            viewport.addView(strip, WRAP, MATCH);
            addView(viewport, fill());
        }

        void addPage(String query, List<Post> items, boolean people) {
            View page;
            if (items.isEmpty()) {
                LinearLayout empty = column();
                pad(empty, 28, 42, 28, 16);
                empty.addView(title("未找到“" + query + "”的结果"), MATCH, WRAP);
                TextView hint = label("试试其他关键词，或移除部分搜索条件。", 15, MUTED, false);
                pad(hint, 0, 12, 0, 12);
                empty.addView(hint, MATCH, WRAP);
                page = empty;
            } else {
                page = timeline(items, people);
            }
            strip.addView(page, 1, MATCH);
            markSelection();
        }

        private void markSelection() {
            for (int i = 0; i < strip.getChildCount(); i++) {
                boolean active = i == selected;
                TextView tab = (TextView) tabs.getChildAt(i);
                tab.setSelected(active);
                tab.setTextColor(active ? INK : MUTED);
                tab.setTypeface(active ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
                strip.getChildAt(i).setImportantForAccessibility(active ?
                    IMPORTANT_FOR_ACCESSIBILITY_AUTO : IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            }
        }

        private boolean select(int next) {
            if (next < 0 || next >= TABS.length) return false;
            selected = next;
            markSelection();
            if (settle != null) settle.cancel();
            int target = selected * viewport.getWidth();
            if (target != viewport.getScrollX()) {
                settle = android.animation.ValueAnimator.ofInt(viewport.getScrollX(), target);
                settle.setDuration(190);
                settle.addUpdateListener(value -> viewport.scrollTo((Integer) value.getAnimatedValue(), 0));
                settle.start();
            }
            return true;
        }

        @Override public boolean dispatchTouchEvent(MotionEvent e) {
            int action = e.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                if (settle != null && settle.isRunning()) settle.end();
                startX = e.getX();
                startY = e.getY();
                vertical = paging = false;
            }
            float dx = e.getX() - startX;
            float dy = e.getY() - startY;
            if (!vertical && !paging && action == MotionEvent.ACTION_MOVE &&
                Math.max(Math.abs(dx), Math.abs(dy)) > slop) {
                vertical = Math.abs(dy) * 1.25f >= Math.abs(dx);
                if (!vertical) {
                    paging = true;
                    MotionEvent cancel = MotionEvent.obtain(e);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    super.dispatchTouchEvent(cancel);
                    cancel.recycle();
                }
            }
            if (paging) {
                int width = viewport.getWidth();
                if (action == MotionEvent.ACTION_MOVE) {
                    viewport.scrollTo(selected * width - Math.round(dx), 0);
                } else if (action == MotionEvent.ACTION_CANCEL || action == MotionEvent.ACTION_UP) {
                    long duration = e.getEventTime() - e.getDownTime();
                    boolean swipe = Math.abs(dx) > width * 0.22f || duration < 250 && Math.abs(dx) > dp(38);
                    int delta = action == MotionEvent.ACTION_UP && swipe ? (dx < 0 ? 1 : -1) : 0;
                    select(Math.max(0, Math.min(TABS.length - 1, selected + delta)));
                    paging = false;
                }
                return true;
            }
            return super.dispatchTouchEvent(e) || action == MotionEvent.ACTION_DOWN;
        }
    }
}
