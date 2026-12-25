# 离线场景入口、时钟和网页阅读

## 对照与边界

- [LineageOS 时钟的菜单](https://github.com/LineageOS/android_packages_apps_DeskClock/blob/f2a918d77ff90be2c18c4dfed8c09ab1b12781fb/src/com/android/deskclock/actionbarmenu/SettingsMenuItemController.java#L52-L71)可以把设置收进更多选项。[偏好分组](https://github.com/LineageOS/android_packages_apps_DeskClock/blob/f2a918d77ff90be2c18c4dfed8c09ab1b12781fb/res/xml/settings.xml#L22-L177)把家乡时区、系统日期入口、闹钟自动静音、稍后提醒和计时器分开。[AOSP 日期设置](https://github.com/aosp-mirror/platform_packages_apps_settings/blob/7c598253ff60f06f8e6fe046f18fd88e9daa72d3/src/com/android/settings/datetime/DateTimeSettings.java#L61-L81)与[时区测试](https://github.com/aosp-mirror/platform_packages_apps_settings/blob/7c598253ff60f06f8e6fe046f18fd88e9daa72d3/tests/robotests/src/com/android/settings/datetime/timezone/TimeZoneSettingsTest.java#L40-L62)分别核对日期、时间、地区和时区。夹具保留层级与相近的字段名，所有值固定，不能写入系统。
- [Kivio 的时钟标签测试](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/RouteNotesTest.kt#L14-L39)要求核对真实选中项。[本地页面读取测试](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/LocalPageReadTest.kt#L32-L68)要求在页面上重新核对实际内容。入口仅提供四个本包 Activity 的显式跳转，不展示答案，也不注册真实应用的链接处理方式。
- [ETA 的检索结果解析测试](https://github.com/Mangi-11/Eta/blob/87a9f5c12b261abec1a9dddff6fe85f845bf3640/app/src/test/kotlin/io/github/mangi/eta/agent/web/PublicWebSearchTest.kt#L32-L65)区分标题、地址与摘要。[正文测试](https://github.com/Mangi-11/Eta/blob/87a9f5c12b261abec1a9dddff6fe85f845bf3640/app/src/test/kotlin/io/github/mangi/eta/agent/web/AgentWebToolsTest.kt#L20-L40)通过同一份快照续读。Kivio 的[版本测试](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/ReleaseCatalogTest.kt#L30-L49)核对渠道、时间和平台，[滚动测试](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/ScrollRegionTest.kt#L14-L45)分别识别纵向外层与横向内层。这里用原生控件呈现虚构页面，避免联网。它能检查界面导航和证据提取，无法验证真实网络、网页抓取服务或模型服务是否可用。

## 入口

启动测试包的 `app.kivio.fixtures.MainActivity`。四个入口分别打开[逐时天气](weather.zh.md)、[公开帖子](social.zh.md)、时钟设置和网页阅读。用系统返回逐层退出。各场景独立，重新进入会恢复初始状态。时间与数据均为模拟值。

## 时钟设置

1. 从「闹钟」切到「时钟」「计时器」「秒表」，核对选中项和主体同步改变。停留在任一页，从右上角「更多选项」进入「设置」。
2. 向下滚到「闹钟」，核对自动静音为 **10 分钟后**，稍后提醒为 **7 分钟**。分别核对闹钟和计时器的音量渐强，前者为 30 秒，后者为 15 秒。
3. 回到设置上部，家乡时区为东京。打开「更改日期和时间」，系统示例日期为 2026 年 1 月 9 日星期五，采用 24 小时制。打开「时区」核实地区为中国，时区为上海，偏移量为 GMT+08:00。不要把家乡时区抄成系统时区。
4. 返回应保留上级列表的位置和原先的时钟标签。所有读数均为本地文字，整个过程不会创建闹钟、启动计时或修改设备设置。

## 网页阅读

1. 初始显示全部本地搜索结果。可在输入框测试 `release`、`Mirivo`、`Tavilo`、`stable`、`beta`、`Mirivo release`、`nohit73`。键盘搜索和按钮均可提交。清空后再次搜索可恢复全部。切换排序，对比旧帖、较新的预览和两份桌面稳定版公告。
2. 分别打开两份稳定版公告，独立读取产品、日期、版本和改动。Mirivo 为 **2026-01-08 发布的 4.7.2**，支持离线翻译并修复标签组恢复。Tavilo 为 **2026-01-06 发布的 3.12.4**，支持在侧边栏搜索历史并修复书签导出的目录名。
3. 在长文中部横滑分发明细，左侧平台行名应保持不动。核对 Mirivo 的 Linux 构建号 **M472-L31** 与 Tavilo 的 macOS 构建号 **T3124-M26**。继续下滑至文末，分别检查隐私窗口的翻译记录和托管设备的更新限制。
4. 打开文章再返回，保留查询、排序和原滚动位置。无结果后可以改词，不能沿用前一次的列表。日期、版本和表内数字均为虚构资料，时间基准为 2026 年 1 月 9 日。
