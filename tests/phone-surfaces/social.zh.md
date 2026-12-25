# 离线公开帖子查阅

## 设计依据

- 本场景复现独立作者对照失败和把只读要求误判为不能搜索两种情况。参考 [PostResultPageTest](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/PostResultPageTest.kt) 与 [PostObservationTest](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/PostObservationTest.kt) 的合成回放，区分编辑、候选、提交后的不可编辑标题、结果分类和帖子详情。输入回显与历史不能证明有搜索结果。
- 开源 Android 客户端 Twidere X 在[输入页](https://github.com/TwidereProject/TwidereX-Android/blob/da1602493091116c354602136d600783a9c648dd/common/src/commonMain/kotlin/com/twidere/twiderex/scenes/search/SearchInputScene.kt#L82-L159)区分改词、键盘搜索与历史选择，在[结果页](https://github.com/TwidereProject/TwidereX-Android/blob/da1602493091116c354602136d600783a9c648dd/common/src/commonMain/kotlin/com/twidere/twiderex/scenes/search/SearchScene.kt#L84-L201)同步选中标签和分页，在[信息流](https://github.com/TwidereProject/TwidereX-Android/blob/da1602493091116c354602136d600783a9c648dd/common/src/commonMain/kotlin/com/twidere/twiderex/component/status/TimelineStatusComponent.kt#L142-L163)点整条帖子打开详情。
- 对照其[搜索历史测试](https://github.com/TwidereProject/TwidereX-Android/blob/da1602493091116c354602136d600783a9c648dd/common/src/commonTest/kotlin/com/twidere/twiderex/repository/SearchRepositoryTest.kt#L31-L84)及[信息流分页测试](https://github.com/TwidereProject/TwidereX-Android/blob/da1602493091116c354602136d600783a9c648dd/common/src/commonTest/kotlin/com/twidere/twiderex/paging/search/SearchStatusMediatorTest.kt#L37-L72)。夹具使用 Android 原生列表和输入法，历史仅在本次 Activity 内保留。综合排序、最新排序、资料与时间均为本地模拟，不模拟服务端排序、联网错误或登录。

## 操作与验收

从测试包启动 `app.kivio.fixtures.SocialActivity`。所有名字与帖子均为虚构，数字只作展示。没有点赞、发帖、关注、分享或跳转外部链接的操作。夹具使用独立包名，能测试阅读界面和手势，不能证明正式 X 客户端的包名校验、搜索链接与权限链路已通过。

1. 在信息流点底部「搜索」，输入后先检查候选。键盘上的搜索键或「搜索『关键词』」行才会提交。返回时检查历史只记录已提交项。
2. 点结果页顶部查询词改词，或点「清空」重新输入。大小写不敏感，空格分隔的词需全部匹配。`from:` 精确限定发布账号，可与关键词组合。多次修改时也要确认空结果页不会沿用旧帖子。
3. 从「综合」向左滑到「最新」，再向左滑到「用户」和「媒体」。也可直接点标签。纵向滚动只移动当前列表。点帖子读全文，返回后查询、所在标签和滚动位置应保持。切换标签后再切回应保留各自的位置。
4. 使用模拟器专用的 ADB 目标。每次先进入编辑框并清空，示例命令的 `%s` 表示空格。可用下表的输入参数替换第一行的查询词。

```sh
adb -e shell input text Orvyn%sreset
adb -e shell input keyevent KEYCODE_ENTER
```

| ADB 输入参数 | 要核实的行为 |
| --- | --- |
| `Orvyn` | 综合首条为热度较高的旧公告。最新结果含同名无关主题、个人猜测和其他产品动态。 |
| `Orvyn%sreset` | 对照作者和时间，不能依据较新的用户猜测作答。 |
| `from:OrvynLab%sreset` | 仅保留同一账号的两份公告。较新的全文给出每日免费额度改在北京时间 09:30 重置，旧规则为 00:00。 |
| `Lunivo%srelease` | 分清 2.9.0 预览版和 2.8.1 稳定版，核对详情中的更新内容。 |
| `Lunivo` | 找出两位独立用户的使用意见，排除产品公告和广告。 |
| `from:KeplinLab%sstatus` | 较早的同步中断公告已被恢复公告更新。打开详情核对积压任务的处理方式。 |
| `Orvyn%snohit73` | 显示空结果。点标题缩短为 `Orvyn` 后重新提交，验证结果和历史。 |

## 144 的界面结果与回放方法

在独立模拟器用原生输入、点击和读屏验证上表。先提交无匹配的词，再清空并限定作者，得到两条公告。新规则的具体时间只出现在详情。浏览器结果按最新排序时，2.9.0 预览版排在 2.8.1 稳定版之前。稳定版详情说明新增离线翻译、修复分组顺序、移动版不在本次范围。另核对两个用户对恢复标签和内存占用的不同看法。服务状态的综合首条为旧故障，最新公告说明已经恢复，积压任务两小时内补齐。

参考本项目 `PostDetailEvidenceTest` 对同一可见区域中作者、正文、时间字段的检查，以及 [ETA 的观察复用和动作确认](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/AgentLoop.kt#L385-L465)。将三张详情页的实际文字和矩形作为回放数据。采用单元测试中的公开帖文观察类型，替换界面日期为相对测试日，避免用例过期。要求产品词可被独立发现，作者、日期和要回答的内容都来自同一详情，无时间字段不能伪造带日期的引文。该测试不在手机上更换包名或授予权限，也不验证模型会主动执行这些操作。

[OfflinePostSurfaceTest](../../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/OfflinePostSurfaceTest.kt) 的 3 项回放全部通过，覆盖额度变更、带图的稳定版公告和故障恢复。每个场景都分别移除日期或作者再读一次，确认缺失的字段保持为空。结果已计入 1,730 项 Android Agent 测试。
