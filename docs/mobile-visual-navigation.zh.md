# 无控件时如何继续查阅和向用户说明进度

## 构建 161 的实际分支

用户报告副屏已进入搜索页，未找到可用的搜索框，出现「还需确认一件事」。卡片由 [TaskHelp.clarification](../modules/kivio-agent/android/src/main/java/app/kivio/agent/TaskHelp.kt) 生成。[副屏](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt) 的 ask 分支在 reconsider 失效后调用 askRead 和 needDetails。画面没有模型调用记录，因此无法证明当时使用了哪种读屏授权、是否已发图、是否存在搜索输入节点。

对照 [早期版本](https://github.com/DieDust/kivio-mobile/blob/a765e45/modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt) 与 [161](https://github.com/DieDust/kivio-mobile/blob/6dd2ea3/modules/kivio-agent/android/src/phone/java/app/kivio/agent/BackgroundService.kt)，两者均有看图识别无名按钮的路径，派发仍须命中可操作节点。即使页面有很多其他文字，缺少下一步所需的入口仍然会卡住。已授权看图、真正发送了图、可以操作图片上的位置是三件事。

## 先查实现，再选方案

- [DSH Go 的完整调用路径](mobile-dshgo-control-path.zh.md)中，[协议](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveProtocol.kt#L639-L719)区分预览、执行和撤销。[派发](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/skydive/SkydiveController.kt#L2009-L2055)既能按文本找唯一目标，也能按映射位置操作。移动指针后再查环境，失败清指针。远端模型怎样决策并未在客户端公开。[普通搜索输入](https://github.com/ccch1mneyyy/dsh-go/blob/9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/phone/a11y/NativeSearchInput.kt#L12-L25)通过 SearchView 或搜索键绑定目标，和实时会话的特权输入有区别。
- ETA 的 [观察元数据](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/device/ScreenObservationMetadata.kt#L16-L46)及[测试](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/test/kotlin/io/github/mangi/eta/agent/device/ScreenObservationMetadataTest.kt#L85-L148)区分空树、查询失败、窗口缺失和图像能力。[执行工具](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/tool/device/GuiInteractionTools.kt#L94-L189)按显示屏换算点或区域，成功后附新观察。观察失败让旧编号和坐标失效。[回退测试](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/test/kotlin/io/github/mangi/eta/agent/device/GestureFallbackPolicyTest.kt#L8-L24)区分未派发和结果不明。
- Artemis 的[感知工具](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/artemis/agents/explorer/perception_tools.py#L165-L230)将同帧 OCR 和原生结果分开编号并提供坐标复查。[像素校验](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/artemis/agents/validator/precondition_pixel.py#L155-L219)对比决策与当前区域，[测试](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/tests/unit/agents/test_precondition_pixel_target.py#L31-L128)分别覆盖已命名、无名节点和纯画面目标。[验收测试](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/tests/unit/agents/test_validator.py#L392-L525)覆盖首步失败停止后续动作和从新观察恢复。
- Open-AutoGLM 的[模型循环](https://github.com/zai-org/Open-AutoGLM/blob/86f55382982fb054e8fc98ca80609dff8a2cdc3c/phone_agent/agent.py#L136-L227)每步取图、去旧图，[执行器](https://github.com/zai-org/Open-AutoGLM/blob/86f55382982fb054e8fc98ca80609dff8a2cdc3c/phone_agent/actions/handler.py#L110-L173)按 0–1000 的相对位置点击。动作返回成功不保证页面已变化。该版本的部署脚本不覆盖真实业务完成。本轮不切输入法、不清空任意文本框。
- Browser Use 的[工具异常回传](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L719-L738)让模型有机会补救，[结束检查](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_loop.py#L759-L791)限制空结果重试。[标注测试](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_highlight.py#L54-L102)检查点击提示不会进入下一张截图。Kivio 在预览层绘制，模型只看原始授权帧。

上面是固定版本源码和测试的审阅记录。没有运行这些项目的在线服务，也没有以客户端行为推断模型内部实现。

## 本地实施与验收顺序

1. 在真实模型消息中重放缺入口、缺资料与需要用户选择的不同回复。已有文字、无编号、不能发图、授权变化和重复图片分别测试。把界面阻碍与用户能回答的问题分开。
2. 先利用已有控件。已授权的副屏查阅在找不到入口时使用单帧视觉定位。分开处理同帧文字与无文字图标，执行前复查应用、显示屏、窗口、遮挡、任务代次、画面和权限。主屏沿用自己的窗口图授权和可见操作范围。图片不授权登录、输入、支付或其他操作。
3. 打开搜索与输入、提交分步验收。验证唯一安全且真正获得焦点的编辑框，按原话输入，写后核对，未知派发不重试。变更应用、手动接管、撤销授权、无回执或未取得结果都不能当成完成。
4. 在预览上检查文字、定位框、点击回执和暂停状态。遮挡、缩放、无帧、取消和切换时清理，标注不能遮住目标、拦截用户操作或写回截图。以隔离模拟器和 Android 回归验证，单列尚未真机验证的场景。

## 构建 162 的执行路径

1. [执行模型的输入](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/AgentPlanner.kt)分为两条消息。系统消息由当前动作规则、交还条件和读屏说明组成。用户消息带原始目标、当前应用、逐项要求、现有证据、可用控件与有界的失败记录。授权的整图随这条消息传入。只有 JPEG 实际进入请求且属于当前普通副屏查阅时才提供视觉操作。局部读图、只在本机做 OCR、重复帧和前台窗口都不提供坐标操作。请求计数在图片去重后记录。
2. [失败后的处理](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/PageProgress.kt)把找不到入口、找不到证据、需要用户决定和需要授权分开。看不到目标所需控件时，已有很多其他文字也可以消耗一次纠错机会看图。已经看过这张图时检查其他可用入口。没有新依据就明确保留未完成状态。旧位置、已花掉的搜索动作和截图不会成为下一轮的操作凭据。
3. [视觉定位](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/VisualNavigation.kt)用同帧 OCR 为唯一的搜索或普通导航文字单独编号。无文字放大镜可由模型给出归一化位置，再用同一模型单独检查该处裁剪图。该次复核只能回答图标类型。输入框、已选项、受保护页面、被裁切的文字、与其他目标重叠的位置和已过滤的原生按钮均不能借图像绕过检查。副屏派发前复查任务、模型、授权、应用、显示屏、窗口、遮挡、原生树和完整画面。画面变化时舍弃位置，即使只是动画也可能要重新观察。
4. [搜索入口](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/SearchOpening.kt)只在 Android 接受打开搜索的动作后短暂查找唯一空白编辑框。无提示框还须获得焦点并有可识别的原生搜索特征。输入限用户原话中的连续词，回显核对同一节点的完整值，只有明确的搜索键可以提交。键盘消失后只读回显可随列表重新编号。用户改词、换窗或换节点会让回执失效。未知派发不能触发重放。
5. [预览标注](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/PreviewFeedback.kt)只画在用户看到的全屏预览和小窗。四角表示候选位置，实框和触点表示 Android 接受了派发，未核实时另行提示。语音胶囊按任务标识展示固定短语，用户正在说的话优先。没有连续视频上传、远端任意画笔或新音频权限。搜索框出现、已输入、已提交、已看到结果和目标核实分别处理，无法用点击证明媒体已播放。

回归用例见[定位和恢复](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/VisualNavigationTest.kt)、[搜索输入和提交](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/SearchOpeningTest.kt)、[预览](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/PreviewHintTest.kt)与[语音胶囊](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/LiveDisplayTest.kt)。

## 本轮验收

- Android Agent 全量 1,991 项通过，无跳过项。首轮列表刷新后的只读回显用例失败，复查后将新编号与同一原生节点的完整回显分开处理。前端 1,026 项、类型检查、协议检查与 Android Release 构建通过。ARM64 本地包与 161 版本同签名，已校验 v2、v3、16 KB 对齐、DEX、资源和内嵌版本号。
- Android 16 模拟器上使用独立包与 720 × 1280 私有显示。起始页没有可点击控件，在画布上画出搜索入口。脚本模型核对生产规划器的 JPEG 消息后选择文字编号，重复帧不再发送图片，旧编号被拒绝。独立测试检查无字图标的裁剪与错误回复。进程内触摸一次，170 毫秒后认出已聚焦且无提示的原生搜索框，原生节点输入 Northwind，搜索键只提交一次，再读到 Northwind · Coastal Sessions。另有预览绘制和触摸回调 16 组通过。两套临时包均已卸载。
- 原模拟器有系统弹窗，保留了现场。系统无障碍窗口列表未返回测试窗口，使用测试进程自身的已挂载视图核对节点，静态画布提供 OCR 边界，模型回复由脚本给出。未测试线上模型判断、真实 OCR 准确率、跨进程手势、真实媒体应用播放和语音录入。真机复测时还要核实这些环节，尤其是页面持续动画、搜索键缺失和切换模型后的中止。
