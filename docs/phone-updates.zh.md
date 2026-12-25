# Android 手机版应用内更新

在「设置 → 关于 Kivio」查看当前版本和构建号，下面的「更新」分组提供两种安装来源。打开页面不会自动检查更新。

- 点「检查更新」后，Kivio 查询 [kivio-app/kivio-mobile 的最近 30 条发布记录](https://api.github.com/repos/kivio-app/kivio-mobile/releases?per_page=30)。找到适用安装包后，点「下载并校验」。
- 已有新版 APK 时，可点「选择本机 APK」，使用 Android 文件选择器。应用无需申请共享存储权限。
- 校验通过后，核对版本、构建号、文件大小和 SHA-256，再点「在系统中确认安装」。若 Android 尚未允许 Kivio 请求安装，可点「打开安装权限设置」，自行决定是否允许，返回后再次点按安装。最终由系统确认。取消后不会自动重试。

签名不符、包名不符、构建号相同或更低时会停止。请从原安装来源获取同签名新版，保留现有应用和本机数据。正文中的「已交给系统确认」只表示安装器已打开。更新后可重新打开 Kivio 核对实际版本。

## 发布者约定

手机版包名为 `app.kivio.mobile.local`。公开的 `Kivio-1.0.12-19.apk` 对应另一包名 `app.kivio.mobile`，不进入候选。核对时官方 Releases 仅有 v1.0.12 和 v1.0.11，均未提供手机版 APK。此时可以使用本机选包，或在「查看移动版发布页」核对来源。

稳定发布可使用 `Kivio-1.0.12-phone106-vc123-arm64.apk` 这样的文件名（示例）。`phone106` 是发布序号，`vc123` 表示 Android 构建号，架构可填 `arm64` 或 `universal`。也兼容早期的 `Kivio-Local-` 前缀和省略 `-vc123` 的文件。省略时要下载后才能确定构建号。例如本机归档的 `Kivio-1.0.12-phone105-arm64.apk` 实际构建号为 122。

只接收官方仓库已上传、带 GitHub SHA-256 摘要的稳定发布资产。下载地址根据固定仓库、标签和文件名生成，最多允许一次跳转到 GitHub 为该仓库提供的发布存储路径。单文件上限为 768 MiB。应用将 APK 写入专用私有缓存，核对下载大小与摘要，并在交给系统前再次核对文件内容、实际包名、当前签名证书集合及更高的 `versionCode`。对本机选包也执行相同的身份和构建号检查。Android 安装器只获得所选文件的临时读取权限。

对应实现见 [候选筛选与校验](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/PhoneUpdatePolicy.kt)、[下载与系统交接](../modules/kivio-agent/android/src/phone/java/app/kivio/agent/PhoneUpdates.kt) 和 [关于页面](../src/ui/phoneAbout.tsx)。
