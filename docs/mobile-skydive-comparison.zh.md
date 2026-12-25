# Kivio 与 DSH Go Skydive 实验室的 Android 对照

2026 年 12 月 25 日。参考 [DSH Go 固定提交](https://github.com/ccch1mneyyy/dsh-go/tree/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2)、[实验室进入主线](https://github.com/ccch1mneyyy/dsh-go/pull/4235)和[后台屏预览](https://github.com/ccch1mneyyy/dsh-go/pull/4315)。Kivio 基线为 `30de622`。只阅读了对方源码和测试，未调用其实时服务。下列差距由代码路径和测试定义判断，不能当作两端实机成功率或速度对比。

## 从发出目标到交付

| 环节 | DSH Go 的实现与验证入口 | Kivio 的现状与本轮取舍 |
| --- | --- | --- |
| 目标、模式和权限 | [启动参数](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/lib/state/skydive_state.dart#L924-L985)区分实时和单次操作。实时语音可以先启动再提问。[权限测试](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveVoiceControlTest.kt)覆盖麦克风与前台服务。 | [唤醒会话](../modules/kivio-agent/android/src/main/java/app/kivio/agent/WakeConversation.kt)按会话绑定用户，文字和语音共用手机任务入口。保留按任务授权，本轮不新增后台采集或持久授权。 |
| 主屏和副屏 | [控制器](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveController.kt#L856-L956)区分主屏投影和虚拟屏。[实时会话](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveWebRtcSession.kt)传视频和可选语音。[预览](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydivePreview.kt#L119-L172)不阻塞传输，掉帧后等关键帧。 | [主屏](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/VisibleFrame.kt)按窗口取图，[副屏](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt#L602-L655)在本机保留最新帧。模型按步看树和按需看图。尚无等价的持续视频通道，未经在线验证不能假设帧率或延迟相同。 |
| 看懂控件 | [树格式化](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/a11y/ScreenFormat.kt#L570-L634)合并单独文字和开关，[指令提示](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveControls.kt#L61-L94)只带用户点名、无歧义的控件和状态。[测试](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveControlsTest.kt#L24-L108)覆盖同名、英文词界、遮挡、隐私和开关变化。 | [树采集](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/ClickService.kt#L651-L775)会读到名称，普通开关状态未进入证据。可点击的外层行还可能作为普通按钮出现。优先修正这条共用路径，状态仅供读，不能派生点击。 |
| 操作与反馈 | [协议](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveProtocol.kt#L598-L653)支持坐标、多指、键盘和绘制。[控制器](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveController.kt#L2012-L2055)在指针移动后再查环境，失败撤销指针。[控件快照](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveUiAssist.kt#L19-L83)随事件、几何或动作失效。 | [行动规划](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/AgentPlanner.kt)以本轮控件编号为主，每次派发后再读页面。不引入自由坐标或整批动作。副屏在系统响应不明时也会画成功派发的轨迹，需区分显示。 |
| 语音、字幕与插话 | [字幕](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveSpeechFlow.kt#L42-L60)保留已显示内容的行界，[测试](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveSpeechTest.kt#L78-L105)检查更正，[控制器](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveController.kt#L1557-L1625)按命令编号合并和撤销预览。 | [语音助手](../modules/kivio-agent/android/src/main/java/app/kivio/agent/Assistant.kt#L745-L849)根据回声消除和转写处理插话。[胶囊](../modules/kivio-agent/android/src/main/java/app/kivio/agent/AssistantOrb.kt)单行尾部省略会藏住最后的改口。先让听写期间最新内容可见，保持完整提交文本和按钮位置。 |
| 暂停、断线与接管 | [重连与确认测试](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/test/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveReconnectTest.kt#L193-L326)验证更换传输、拒绝后中止及批准后重新采样。[副屏移交](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/background/SkydiveStreamSession.kt#L462-L498)处理应用任务迁移。 | [预览接管](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt#L943-L1003)先暂停再交给用户，代次隔离旧回调。保留安全的本机预览供手动操作。Kivio 按步请求模型，网络重试只允许重新观察，未知派发不重放。 |
| 交付 | [单次任务报告](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveTaskReport.kt)取正式字幕，任务标题可兜底。[命令批处理](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveReconnect.kt#L720-L792)区分执行回执和终止。标题和返回成功本身都不能验证内容。 | [证据核对](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/TaskEvidence.kt)按目标、页面和引用验收。保留双次观察与逐项校验，新增的开关状态也要在返回时重新核对。 |

## 本地实施顺序和验收条件

1. 先复现同名开关开和关给出相同模型输入的情况。验证直接标注、同行唯一名称、同名歧义、截断、私密页、页面切换或状态改变。核对主副屏请求及最终引用，拒绝用标题、旧状态或无关控件证明目标。不得为读值点击开关或外层行。
2. 区分已派发、结果不明、拦截、过期四种结果。轨迹只表达已获系统接收，保留结果不明时的重新观察和防重放逻辑。
3. 在长听写和待发送时检查末尾修订、语言切换、插话和新一轮重置，保留提交和无障碍文本，普通状态提示不受影响。
4. 汇总 JVM、Android 构建和隔离模拟器结果。单列尚未测试的网络音视频、系统授权及依赖真机环境的场景。

普通对话的补充检查沿用上表的语音更正、命令撤销与重新观察方法。DSH Go 用命令编号处理预览。Kivio 需要同时核对对话、当前任务和原先批准的应用。先在规划前和副屏运行中分别回放改口，再检查模型收到的目标、证据和可用应用，并尝试让自动恢复找回已排除的应用。分别验证替换、补充、取消和切换任务。新指令不能恢复旧截图或扩大授权。

## 实施后的逐项核对

### 长按电源键后的普通语音

Android 默认数字助理设为 Kivio 且系统将长按动作交给助理时，[系统会话](../modules/kivio-agent/android/src/main/java/app/kivio/agent/Assistant.kt#L368-L405)打开同一个唤醒控制器。普通听写默认进入可编辑的输入框。打开「系统助手唤起时直接连续对话」或点面板的声波才会进小胶囊。二者使用同一套识别回调、[提交入口](../modules/kivio-agent/android/src/main/java/app/kivio/agent/Assistant.kt#L1228-L1255)和 [PhoneHost.startQuestion](../modules/kivio-agent/android/src/main/java/app/kivio/agent/PhoneHost.kt#L2418-L2441)。

| 用户怎样问 | 实际路径和边界 |
| --- | --- |
| 普通闲聊或查资料 | 共用对话、工具和当前会话的续问处理。单纯谈话不产生读屏权限。未完成目标沿用[此前的安全续接](mobile-agent-loop-comparison.zh.md)，结束会话后再唤起不会自动带回旧屏幕。 |
| 询问唤起时已经显示的内容 | 系统送来的[一次性画面](../modules/kivio-agent/android/src/main/java/app/kivio/agent/WakeScreen.kt)走 `screen_text` 或 `screen_image`。只有本次材料，不能凭此声称已实时复读。 |
| 明确要求去应用里查，且已获准开始手机查阅 | 进入[主屏](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/VisibleReader.kt)或[副屏](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt)的查阅循环。两种语音入口都可以使用本轮新增的原生开关核验。具体选路仍取决于本次任务、模型和授权。 |

### 在聊天和语音中改口

[文字聊天](../src/ui/phoneAgent.tsx)里的「引导」和[普通语音](../modules/kivio-agent/android/src/main/java/app/kivio/agent/Assistant.kt)在录音开始、结束时仍指向同一任务的补充，都交给 [PhoneHost.followup](../modules/kivio-agent/android/src/main/java/app/kivio/agent/PhoneHost.kt)。普通聊天里选择「排队」仍会等当前任务结束。切换对话、模型或任务不能把旧指令带给新的执行者。

| 时机 | 要核对的行为 |
| --- | --- |
| 工具计划尚未派发 | 同一轮的更正从 [LocalConversation.Update](../modules/kivio-agent/android/src/main/java/app/kivio/agent/LocalConversation.kt) 核对原句和历次用户补充。用户在正文里写出相同的分隔文字不会生成引导。主副屏的查阅都按校验后的原话选择控件。语音唤醒仅能由原同一次唤醒撤换未发布的计划，保留权限有效期。 |
| 已授权的副屏查阅正在进行 | 原实现把引导直接拼进原问，实测「夜间模式开了吗」后补「改看同步提醒」会同时引用两项。现在先作废上次推理，再按新目标重新观察。改口只取新项，「也看看」保留两项，「继续」不丢失目标。长目标的步骤摘要保留开头和末尾改口。 |
| 用户明确缩小应用范围 | [ReadScope](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/ReadScope.kt) 识别已有应用的完整名称。普通多应用查阅会同步移除被排除的步骤、模型可选应用和自动重试目标，保留仍相关的已核实步骤。明确排除当前应用、同名歧义或无法安全拆分时停止原任务。独立于查阅步骤的[末尾打开应用](../modules/kivio-agent/android/src/main/java/app/kivio/agent/PlanSequence.kt)在交付前也要复核用户引导，已排除的目标不再弹出或自动打开。 |
| 明确停止当前任务 | 匹配同一轮的整句取消指令可中止规划或正在执行的副屏任务。消息准备中允许取消，不能通过引导改写收件人或正文。已尝试派发而未得到回执时保留未核实状态，不宣称撤回，不重发。 |

测试使用[规划器实际发出的消息](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/DialogueControlTest.kt)、[应用范围与末步交接](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/ReadScopeTest.kt)和[模拟消息回执](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/ContactReceiptTest.kt)。引导匹配覆盖明确的中英文表达，省略、别名、复杂否定和同一句里的多次反转仍可能需要澄清。已派发的主屏任务没有新增实时改写入口。

### 从观察到答案

1. 基线复现时，页面只有 `Night mode`，规划请求里也只有这段文字。脚本模型引用标题并答「已开启」，手机把它计为完成。加入开启、关闭两种样本后，同一标题需要给出不同结果。现在仅有标题无法证明新增的开关状态断言。
2. [树采集](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/ClickService.kt)按窗口取原生值。[开关读取](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/SwitchReading.kt)只认自身名称或直接父节点内同一行的唯一标题。部分选中、裁切、重复名称、敏感页、草稿和不匹配目标都不能提供确定值。滚动控件照常保留，开关及其可点击祖先行不提供点击编号。
3. [模型消息](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/AgentPlanner.kt)在当前步骤的 `evidence` 中提供一组 `switches`，每项仅有名称和布尔值。例如 `{"ref":1,"step":1,"switches":[{"label":"Night mode","checked":false}]}`。控件位置和资源标识只供本机比对。迟到的 OCR 隐私信号会在组装请求及解码回复前撤下这组引用。普通页面历史里不写入新采集的布尔值。
4. [结案](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/TaskEvidence.kt)在模型返回后重新取树，复核窗口、视口、位置、名称和所有点名值。新目标延迟出现或某项变化都要重读。另一项需要正文时，开关引用不能单独交付。只问定时范围的读数不改写成开关状态。最终状态由本机生成，模型即使把开关说反也不会覆盖。详见[覆盖两种模型输入和实际验收逻辑的测试](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/SwitchReadingTest.kt)。

开关识别目前依赖原生节点和用户点名，中英文状态问法及复合问题的识别有边界。自绘控件、只给图片的界面、未点名或别名没有经过同等验证。多项开关要在同一有效观察里齐全，不把翻页前的状态当作当前值。

### 保留原设计的地方

- DSH Go [按关键帧长度推测保护画面](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveController.kt#L1110-L1122)。这个信号取决于视频编码，无法证明 Kivio 这一次采集的窗口没有敏感内容。保留当前窗口、文字与图像检查。
- DSH Go [拒绝确认时取消同批余项](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveReconnect.kt#L690-L719)，[普通操作失败后仍可能继续下一项](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveReconnect.kt#L767-L793)。Kivio 保留逐步观察、重新规划和未确认操作不重放。副屏只有系统接收本次输入后才显示轨迹，任务完成仍须另外核验。
- 本轮没有引入持续视频上传、任意坐标操作、多指控制或新授权。若以后评估实时传输，应在同一设备和任务上分别测首帧延迟、语音改口到停止动作的耗时、网络中断后重复派发次数、答案完整性和传出数据量。

## 本轮验收

- 离线模拟器从最终调试构建载入 19 个测试类，连续两轮各 159 项全部通过，无跳过。涵盖唤醒、引导、改口、取消、授权过期、开关、应用范围、步骤交接和消息回执。这些测试与 JVM 套件有重叠。临时包已卸载并核对。
- Android 手机构建使用离线 Gradle 的 `:kivio-agent:testDebugUnitTest` 和 `:app:assembleRelease`。Agent 的 1,959 项 JVM 测试全部通过，无失败、错误或跳过。ARM64 和 x86_64 未签名发布包 56,972,266 字节，包含两份 DEX 和 JS，16 KB 对齐、ZIP CRC 均通过。SHA-256 为 `89f34929de892024c09004ef36685987f04f913d63872f2aad12ecd96bce1b54`。
- API 36 离线模拟器的独立前台窗口包含一个有文字的原生开关、一个靠可点击同行标题命名的原生开关和一个普通按钮。两项值互换后，上次引用被拒绝，只有普通按钮有可点击编号，点击次数为零。引导「只看 Fixture，改看同步提醒」后实际模型请求只保留一个应用和一个开关值。脚本模型回答「同步提醒已关闭」，再次读树核实后最终返回「同步提醒 · 已开启」。临时测试包已卸载。
- 使用生产面板、模拟转写检查普通听写 6 组、连续语音胶囊 14 组。108 字长句在普通面板显示末三行，修改后的末尾可见，编辑框与无障碍节点保留全文。胶囊窄时开头可能从英文单词中间截断。使用模拟服务和实际预览画布检查自动轨迹和手动接管 10 组，全部通过。
- 没有替换用户安装包、修改系统助手、录音、实际长按电源键、向在线模型发送屏幕或向联系人发消息。主副屏路由和模型协议由脚本回放验证。真实设备上的系统唤醒、音频识别、受授权的虚拟屏操作和在线推理仍需单独验证。
