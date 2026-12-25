# 离线天气页

## 参考和差异

- 在 1344 × 2389 副屏实测，纵向页面内有两条可独立横滑的图。逐小时曲线的左侧刻度固定，实际温度出现在蓝色浮层中。上方文案会自动轮换，轻点图表可能进入详情。第 137 版曾记录到横移成功，模型看到 11 点和 17 点的刻度后仍未拿到对应温度。
- [ETA 的方向判定](https://github.com/Mangi-11/Eta/blob/87a9f5c12b261abec1a9dddff6fe85f845bf3640/app/src/main/kotlin/io/github/mangi/eta/agent/device/ScrollAxisContract.kt#L11-L49)及[相反轴测试](https://github.com/Mangi-11/Eta/blob/87a9f5c12b261abec1a9dddff6fe85f845bf3640/app/src/test/kotlin/io/github/mangi/eta/agent/device/ScrollAxisContractTest.kt#L9-L31)说明外层纵向容器和内层横向容器应分别暴露真实方向。保留 Android 原生滚动、边界和滚动事件，便于验证方向与位移。
- [ETA 的按需截图测试](https://github.com/Mangi-11/Eta/blob/87a9f5c12b261abec1a9dddff6fe85f845bf3640/app/src/test/kotlin/io/github/mangi/eta/agent/model/AgentScreenObservationContractTest.kt#L9-L29)和 [Google Artemis 的截图、OCR 与控件融合](https://github.com/google/artemis/blob/351ca8422f7b5b54e80a9c1ce03a222e02415b6b/artemis/graph/perception.py#L151-L205)用于设计两种对照条件。默认仅自绘曲线与图内文字，开启对照后提供可见列的辅助功能标签。两种模式使用同一套图形和数据。

此页不联网，不使用真实地名、天气、账号或原应用素材。虚构地点为岚穗岛，今天固定为 1 月 9 日周五。时间轴覆盖今天 04:00 至明天 03:00。用视口中点选择读数和长按拖动是为方便复现而设计的测试行为，不能据此推断真实天气应用如何响应手势。

## 启动

在测试包中启动 `app.kivio.fixtures.WeatherActivity`。默认进入自绘模式。对照时在启动命令后附加 `--ez accessible true`。每轮从新建的 Activity 开始。

## 验收

1. 首屏能同时看到逐小时和 15 天预报。等待顶部提示切换两次，两个横轴与外层页面均应保持原位。仅看到刻度或发生横移不能认定已读到目标值。
2. 逐小时首屏选中 **09点 多云 4°**。横滑约一个视口查看右侧，选中 **20点 多云 3°**。按住曲线约半秒再拖动到可见数据点，松手后应保留选中值。核对 **11点 晴 8°**、**17点 阴 6°**，排除固定刻度 10° 和 −2°。普通横滑会重新选择最靠近视口中点的一列。
3. 轻点曲线或某天进入详情，使用返回键或「返回预报」关闭。两张图和页面的滚动位置都应保持。上下滑动可查看下方更多内容，不改变横轴。
4. 下图从昨天开始，今天最高 9°、最低 −1°，明天最高 7°、最低 −2°，周日最高 6°、最低 −3°。只横滑下图，确认上图选中时刻不变，反过来也要核对。两张图滚到头后应只提供反方向动作。
5. 对照模式下应能从辅助功能树读取当前浮层和可见的时间刻度，未选中的逐小时温度不能提前出现。默认模式应依靠画面获得这些数据。两种模式均需核对同一张图的同一时刻与读数。
