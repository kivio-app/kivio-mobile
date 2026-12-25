# 断线、补充和任务验收的源码对照

对照时间为 2026 年 12 月 25 日。GitHub 星数是查询时的近似热度。以下核对指定提交的实现和仓库测试，没有让四款产品以相同账号、网络和机型完成同一道题。不同项目的任务边界不同。

## ETA，Android 对话和工具，3,867 星

- [可见工具目录](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/provider/AgentModelClient.kt#L143-L166)按配置和实际能力生成。[主循环](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/AgentLoop.kt#L153-L197)检查取消、合并用户补充、准备本轮可见工具及上下文，再调用模型。[执行工具](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/AgentLoop.kt#L387-L489)后将每个结果与调用配对写回，下一轮继续判断。结束前再检查新补充。重复工具保护和回合上限受配置约束。无工具调用时仍然可以返回普通文字，不能保证每次都有答案。
- [联网策略](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/AgentPromptBuilder.kt#L331-L349)区分模型服务托管搜索和本地检索。可用时静态页读正文，动态、登录或交互页面可走浏览器。[同一次任务的网页分页](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/web/AgentWebTools.kt#L166-L215)保留文档编号和续读位置。[模型重试](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/model/provider/AgentModelRetry.kt#L27-L64)区分可重试故障及已开始执行的托管工具。
- [运行历史合并](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/ui/state/AgentRuntimeHistoryReducer.kt#L15-L48)根据运行编号、快照已覆盖的记录数和补充序号拼接，防止重记或漏记。[已结束回合的续接](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/main/kotlin/io/github/mangi/eta/agent/runtime/AgentContinuationBuilder.kt#L13-L51)有上下文快照时取快照，否则将历史、首问及本轮记录合并。[测试](https://github.com/Mangi-11/Eta/blob/043e9e95571525499cc735f75f8da79133a8d10b/app/src/test/kotlin/io/github/mangi/eta/agent/runtime/AgentContinuationBuilderTest.kt#L27-L93)核实了原始提问、工具结果和补充消息的身份。

## Google Artemis，手机操作和验收，19,562 星

- [规划和验收图](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/artemis/graph/graph.py#L1025-L1055)从规划进入进度判断，按需感知、决定动作、检查、执行验证、总结，回到进度判断。退出检查也可以返回重新感知。
- [Flash 模式](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/artemis/agents/flash/runner.py#L1126-L1174)采用另一种更短的流程。非最后一轮只有文本没有工具时给提醒再循环，最后一轮仍缺任务状态报告则标失败。[测试](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/tests/unit/agents/test_flash_runner_ledger.py#L594-L638)覆盖上述两种出口。此机制适用于已确定的操作任务，不能要求普通闲聊或取消也调用工具。

## Open-AutoGLM，手机操作，26,840 星

[单次运行](https://github.com/zai-org/Open-AutoGLM/blob/86f55382982fb054e8fc98ca80609dff8a2cdc3c/phone_agent/agent.py#L84-L110)从空上下文开始，写入目标，每一步[重新观察界面、选动作、删旧图保留文字与执行动作](https://github.com/zai-org/Open-AutoGLM/blob/86f55382982fb054e8fc98ca80609dff8a2cdc3c/phone_agent/agent.py#L139-L227)。达到结束条件或步数上限停止。模型异常会提前结束，解析异常也可能触发结束。[部署脚本](https://github.com/zai-org/Open-AutoGLM/blob/86f55382982fb054e8fc98ca80609dff8a2cdc3c/scripts/check_deployment_en.py#L92-L116)只能核对模型响应，不能替代断线续接的测试。可借鉴其单步观察和节省截图开销，另起 run 不保留此前任务。

## Browser Use，网页任务，124,307 星

[同一实例显式续接时传入此前记录](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/service.py#L549-L572)，[本轮失败不借用旧答案充当交付](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L1549-L1605)。[交付检查](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L264-L299)对占位符或不存在的文件进行一次有界纠正。[测试](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_loop.py#L710-L818)也展示了部分结果可被接受。[可选事后评估](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/tests/ci/test_judge.py#L61-L88)记录完成判断，和在任务内继续执行是两件事。

## Kivio 160 的对应位置和改动前验收计划

1. [输入框](../src/ui/phoneAgent.tsx#L1653)提交， [PhoneHost](../modules/kivio-agent/android/src/main/java/app/kivio/agent/PhoneHost.kt#L2499)取出旧记录后先持久化本轮用户原话。回复快照和界面聊天记录分开。
2. [RecentDialogue](../modules/kivio-agent/android/src/main/java/app/kivio/agent/RecentDialogue.kt)只给同一主模型有限的近期记录。错误、普通设备任务和私有回执都可能终止回溯。公开检索、已核实读数和补充问题分别有自己的条件。独立决策模型不读完整聊天。
3. [GoalWorker](../modules/kivio-agent/android/src/main/java/app/kivio/agent/GoalWorker.kt)按角色及可用工具调度，[GoalPlan](../modules/kivio-agent/android/src/main/java/app/kivio/agent/GoalPlan.kt)纠正部分错误计划。[DialogueTurn](../modules/kivio-agent/android/src/main/java/app/kivio/agent/DialogueTurn.kt)能直接交付普通文字。搜索与读屏的独立验收无法约束没有进入工具的普通文字或提问。
4. [PhoneHost](../modules/kivio-agent/android/src/main/java/app/kivio/agent/PhoneHost.kt#L3053)处理检索、改查、证据汇总及最终回执。失败可能在 SDK、规划、唤醒读屏或设备操作中发生。截图的三步和用量不能定位具体断点，不能据此诊断用户网络。
5. 移动端应只保留当前聊天同一模型可用的原话、用户后续更正和未完成状态。不能把历史操作、诊断、私人读屏、来源摘要或授权拼进新的公开检索。已中断任务优先让能看到首问的模型判断是否继续。用户换题、取消、真正缺少区分信息时允许正常结束或澄清。核对对话、模型和权限边界，不重放会产生副作用的操作。
6. 验收覆盖第一轮失败、第二轮只补平台和所属作品、第三轮追问交付物。检查规划模型实际收到的字段和下一步动作，不能只检查聊天列表中的文本。反例覆盖更换模型、账户、涉密内容、拒绝或取消、旧屏幕、附件和已经完成任务，不额外保存为长期记忆。以上对照先于本轮本机逻辑调整。

## 模型实际收到什么

| 阶段 | 消息和工具 | 对失败续接的影响 |
| --- | --- | --- |
| [普通对话](../modules/kivio-agent/android/src/main/java/app/kivio/agent/DialogueTurn.kt)与 [SDK 工具注册](../modules/kivio-agent/rust/src/dialogue.rs) | 没有快照、导入历史和自定义指令时，`dialogue.system` 组合对话规则、任务参数规范和偏好，`context` 移除已作为用户消息发送的 `goal`。可用 `propose_tasks` 提议步骤。有历史或指令时，通用任务入口改为无参 `request_current_task`，再由手机规划。 | 两种模式都允许直接回复文字。仅写「结合上文」无法补回未送入 SDK 的目标。 |
| [规划](../modules/kivio-agent/android/src/main/java/app/kivio/agent/GoalWorker.kt)与 [解码](../modules/kivio-agent/android/src/main/java/app/kivio/agent/GoalPlan.kt) | 独立规划使用 `system = GoalPlan.rule + extra`，按本轮能力追加技能、记忆、唤醒、近期对话与纠错规则。实际材料在 `input` 的 `goal`、`previous`、`recentDialogue` 等字段里。单独的选择模型不能读取主模型历史。 | 有历史的提示不代表能看到失败原话。把缺原话的补充先交给快捷分类或普通对话，可能先得到无关答案。 |
| [唤醒](../modules/kivio-agent/android/src/main/java/app/kivio/agent/WakeReading.kt) | 规划时只提供 `wakeContext` 标志。取得许可后，独立读屏请求才带当次材料，可返回回答、澄清或请求查看本次图片。 | 旧路径直接结束失败回合，私有回执又被历史过滤。保留过滤，改由主机在释放画面后发起一次独立判断。 |
| [研究复核](../modules/kivio-agent/android/src/main/java/app/kivio/agent/ResearchReview.kt)与 [正文选择](../modules/kivio-agent/android/src/main/java/app/kivio/agent/ModelResearch.kt) | 复核区分原查询、本次查法、工具结果和原文。正文选择按可执行动作组装规则，选择阶段只提供已读片段，`remaining=0`。 | 遇到 `needsSource` 先检查来源限制、读取进度和预算。已有正文时至多再选一次，未选中的正文只留本次查阅，不进入回答、引用或成功判定。 |

## 失败后的执行边界与验证

[WakeGoal](../modules/kivio-agent/android/src/main/java/app/kivio/agent/WakeGoal.kt) 只接收单独、无副作用的唤醒读屏计划。失败时 [WakeReplan](../modules/kivio-agent/android/src/main/java/app/kivio/agent/WakeReplan.kt) 用主模型和剩余预算检查用户原话与本机未完成标记。只接受澄清或有原话依据的公开查询。续接时还允许取消和换题。主机校验会话、配置、项目、前一条记录与时效，每次间隔须短于五分钟，最多携带三条旧提问。拒绝读屏、私密输入和混合操作不能进入这条路径。

[回归测试](../modules/kivio-agent/android/src/phoneTest/java/app/kivio/agent/WakeGoalTest.kt) 在规划和 [公开回答](../modules/kivio-agent/android/src/main/java/app/kivio/agent/HostedSearchReply.kt) 的发送边界检查请求。清掉旧快照和导入历史后，只有允许公开查证时才把筛选后的问答对交给 [SDK](../modules/kivio-agent/rust/src/lib.rs) 作为临时 user 和 assistant 消息。回答阶段禁用工具，核对证据已读回执，不保存临时快照。隔离模拟器用脚本回复回放目标恢复、决策协议和正文续接，两轮各 20 项通过。真实云端模型的选路与回答质量仍需在线验证。
