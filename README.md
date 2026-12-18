# Kivio Mobile

在手机上继续电脑里的 Agent 对话、处理 Bot 事项、查看项目改动与任务运行。手机同时连接多台电脑，每条消息、草稿和操作都绑定原电脑和原话题。电脑上的 Kivio 负责运行，手机退出后工作仍可继续。请保持对应电脑开机且 Host 在线。

当前版本为 **1.0.11（18）**。同一台电脑可以同时使用 Link 和可信 HTTPS（支持 Tailscale HTTPS 与局域网 mDNS `_kivio._tcp.local.` 自动发现），首次联网核验环境和宿主密钥后只显示一次。点开电脑详情可选择线路；多设备环境下使用与桌面端一致的确定性配色与几何徽章区分电脑。已打开的会话、待核对操作和草稿各自保留原授权，离线缓存按目录与单会话独立分区增量落盘。未上传商店或发布。

## 第一次使用

1. 在 Android 7.0 及以上设备安装 `artifacts/Kivio-1.0.11-18.apk`（历史验收参考 [apk13.txt](docs/evidence/apk13.txt)）。使用同一签名的较早内部版可直接覆盖，保留配对、历史和草稿。不要卸载旧版来解决签名不一致。
2. 暂时没有电脑时，点「先体验一下」即可完成一轮离线示例。需要远程连接时，在电脑端「设置 → 远程访问 → Kivio Link」登录并开启「允许远程访问本机」。只有具备相应能力和授权的电脑才提供条件停止、群组、分段读取和任务取消等功能。[独立 Host 启动与配对指南](docs/host-start.md)附 Apple 芯片 Mac 用法。请勿同时让两个进程写同一份桌面数据。
3. 手机点「登录并连接」，使用与电脑相同的账号。如需批准，核对两端验证码，在电脑上点「批准设备」。也可通过「扫码配对」扫描电脑生成的二维码，或手动输入可信 HTTPS 地址，核对电脑后输入一次性配对码。直连需能访问原电脑，且网关要转发 WebSocket。手机上的 localhost 指手机自身。
4. 在「工作台 → 项目」选择原电脑的项目，选择可用代理和模型，创建对话。对话内支持 `@` 引用文件、历史会话上下文（`@[标题](chat:id)`）、Bot 与插件，支持重命名、置顶、分叉（含独立 Git Worktree）、压缩/清空上下文、归档与删除；开发面板支持文件、工作区改动、提交历史、分支与交互终端。已有 Bot 从「Bots」进入，沿用它的配置。「首页」处理待回复问题并查看结果。「任务」可区分计划、运行和送达。「设置 → 诊断与排查」可一键复制或分享脱敏诊断报告。
5. 点击电脑标记检查授权、在线状态和设备名。没有推送权限也能回到首页补读。系统推送依赖 Link 和可用的分发服务，详见[通知限制](docs/transport-checks.md)。[自托管 Link 服务](docs/link-service.md)是可选组件。

### 断网或操作未确认时

短断线仅续发已明确发送且确定未出站的既有会话普通文本。进程重启后会暂停，检查后移回草稿再发送。已出站但回执未知时，请用「查询原回执」。App 只查询原编号。不要将同一操作当作新消息重复提交。附件、终端按键、回答、停止和任务触发都不会离线自动重放。已保存用户消息、模型执行完成和结果送达对应不同状态。

## 工程与构建

依赖锁定在 package-lock.json。应用可从本仓库独立构建。移动端使用 Expo 58、React Native 0.88、React 19、TypeScript 6。此轮用 Node 26、JDK 21、Android SDK 37.0、Build Tools 37.0.0 和 36.0.0、NDK 27.1.12297006、CMake 3.22.1。配置好 JAVA_HOME、ANDROID_HOME 和 PATH 后执行以下命令。

```sh
npm ci
npm run typecheck
npm test
npm run protocol:generate
node scripts/terminal.mjs
```

Android 第一次建立自己的签名身份时单独运行 `bash scripts/apk.sh init`。本机已有内部身份的环境不要重建。身份和口令在仓库外的独立目录中，默认位于 `~/.local/share/kivio-mobile/signing`，请限制权限并妥善离线备份。新身份无法覆盖其他签名的包。CI 使用临时身份。

```sh
KIVIO_CLEAN=1 npm run android:apk
bash scripts/verify-apk.sh
adb install -r artifacts/Kivio-1.0.11-18.apk
```

正式包包含三种 ABI、Hermes 字节码、字体与图标，不依赖 Expo Go 或 Metro。实验室包另用 .lab.integration 应用 ID，仅对受控回环测试地址使用临时证书。正常构建不要设置 KIVIO_TEST_CERT。生成的 android/ 和 ios/ 目录可重建，只修改配置插件、原生模块及源文件。

在 macOS 上运行 `bash scripts/ios.sh check` 生成工程并核验配置。在具备 iOS SDK、完整 Xcode、CocoaPods 和已安装 iPhone 与 iPad 模拟器的环境中运行 `bash scripts/ios.sh simulator`。真机导出和推送条件见[验收报告](docs/verification.md)。构建脚本仅允许本地导出。

|位置|职责|
|---|---|
|[src/core](src/core)|每份授权独立的会话、同步游标、投递日志、回执核对、任务与协作规则|
|[src/generated](src/generated)|固定桌面版本的类型、模式、Hermes 可用的静态校验器和本地 xterm 资源|
|[src/ui](src/ui)、[src/development](src/development)|共享导航、界面组件、项目文件、Diff、原话题绑定的 PTY 和服务预览|
|[modules](modules)、[platform/apple](platform/apple)|原生网络与身份、私有文件、语音、通知、持续活动和小组件|
|[host](host/README.md)、[scripts](scripts)|主仓整合基线、构建和隔离测试|
|[docs](docs/acceptance.md)|原始 PRD、验收矩阵、自动化结果和复现步骤|

常规应用构建使用已入库的协议产物。更新协议基线时才需要桌面源码和 `npm run protocol:generate -- ../Kivio`。当前整合基线为 [`7f0ce7a9`](host/desktop-revision)。独立 Host 和 Link 从指定工作区的实际源码构建，脚本也支持传入现成二进制。[联调步骤](host/README.md)包括双 Host、回执核对、预览和通知验证。iOS 构建提供[未签名侧载工作流](.github/workflows/ios-sideload-ipa.yml)与[签名发布/TestFlight 工作流](.github/workflows/ios-release-ipa.yml)。

## 验证入口

- [主仓整合版（13）](docs/integration-13.md) · [界面截图](docs/integration-13.html) · [APK 验签](docs/evidence/apk13.txt)
- [首次使用界面对照（12）](docs/ui-1.0.5-12.html) · [安装与签名校验](docs/evidence/ui-apk12.txt) · [类型检查与测试](docs/evidence/ui-tests12.txt)
- [手机界面对照（11）](docs/ui-1.0.5-11.html) · [设计调研](docs/research/mobile-layout-comparison.md) · [安装与签名校验](docs/evidence/ui-apk11.txt) · [类型检查与测试](docs/evidence/ui-tests11.txt)
- [交互优化候选版（10）](docs/interaction.md) · [Android 安装校验](docs/evidence/interaction-apk10.txt) · [双宿主联调](docs/evidence/interaction-core10.txt)
- [1.0.5 排版与实测](docs/ui-1.0.5.md) · [6 组界面对照](docs/ui-1.0.5.html) · [Android 安装校验](docs/evidence/ui-apk9.txt)
- [1.0.4 UI 复测](docs/ui-1.0.4.md) · [10 组界面对照](docs/ui-1.0.4.html) · [Android 安装校验](docs/evidence/ui-apk8.txt)
- [移动端功能和安装](docs/verification.md) · [场景矩阵](docs/acceptance.md) · [界面复审](docs/ui-review.md) · [截图浏览](docs/screens.html)
- [双宿主与故障注入](docs/core-checks.md) · [目录性能](docs/core-performance.md) · [真实本地模型](docs/local-model.md)
- [传输与系统通知](docs/transport-checks.md) · [持续集成](.github/workflows/mobile.yml)
