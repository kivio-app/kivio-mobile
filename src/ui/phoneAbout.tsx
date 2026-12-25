import React, { useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import {
  ArrowUpRight, BookOpen, Boxes, ChevronDown, ChevronRight, Copy, Cpu, Download,
  FileText, FolderOpen, RefreshCw, Settings2, ShieldCheck, type LucideIcon,
} from 'lucide-react-native'
import { corners } from './corners'
import { animateLayout } from './gestures'
import { Logo, useKit, type Translate } from './kit'
import { Group, settingsColumn } from './phoneKit'
import { MotionPress } from './pressMotion'
import { useOpenReplyLink } from './phoneSources'
import { phone } from '../../modules/kivio-agent'
import {
  bundledEfforts, installedBuild, mobileLicense, mobileReleases, modelLibrary, readPhoneUpdate, updateActions,
  type PhoneUpdate, type UpdateCommand,
} from './phoneAboutInfo'

function AboutRow({ title, detail, icon: Icon, end: End = ChevronRight, onPress, expanded, external, disabled }: {
  title: string
  detail?: string
  icon: LucideIcon
  end?: LucideIcon
  onPress: () => void
  expanded?: boolean
  external?: boolean
  disabled?: boolean
}) {
  const { c } = useKit()
  return (
    <MotionPress
      accessibilityRole={external ? 'link' : 'button'}
      accessibilityLabel={[title, detail].filter(Boolean).join(' · ')}
      disabled={disabled}
      accessibilityState={{ expanded, disabled }}
      onPress={onPress}
      style={({ pressed }) => [s.row, { backgroundColor: pressed ? c.hover : 'transparent', borderTopColor: c.border }]}
    >
      <Icon color={c.secondary} size={18} strokeWidth={1.8} />
      <View style={s.body}>
        <Text style={[s.label, { color: c.text }]}>{title}</Text>
        {!!detail && <Text style={[s.detail, { color: c.secondary }]}>{detail}</Text>}
      </View>
      <End color={c.secondary} size={16} />
    </MotionPress>
  )
}

function updateMessage(status: string, t: Translate) {
  switch (status) {
    case 'none': return t('近期发布中没有适用的手机版 APK。可从原安装来源获取新版，在下方选择文件。', 'No compatible phone APK in recent releases. You can select a newer APK from the original distributor below.')
    case 'current': return t('发布的手机版构建号没有高于当前版本。', 'The published phone build is no newer than this one.')
    case 'offer': return t('找到手机版安装包。下载后将核对实际构建号和签名。', 'Phone APK found. Its build and signature will be checked after download.')
    case 'ready': return t('已核验包名、签名和更高的构建号。安装前需在系统中确认。', 'Package, signature and newer build verified. Android will ask you to confirm.')
    case 'permission': return t('Android 尚未允许 Kivio 请求安装。可自行在系统设置中允许，再返回此处继续。', 'Android has not allowed Kivio to request installs. You can allow it in Settings and return here.')
    case 'settings': return t('如已在系统中允许安装，请点按下方按钮继续。', 'If you allowed installs in Settings, tap below to continue.')
    case 'launched': return t('已交给系统确认。更新完成后重新打开 Kivio 查看版本。', 'Android is handling confirmation. Reopen Kivio after updating to check the version.')
    case 'wrongApp': return t('包名不符。手机版无法使用电脑伴侣版的 APK。', 'Wrong package. A companion APK cannot update the phone app.')
    case 'signature': return t('签名与已安装版本不一致。请保留当前应用，向原安装来源获取同签名 APK。', 'Signing keys differ. Keep the installed app and get a matching APK from its distributor.')
    case 'notNewer': return t('所选 APK 的构建号没有高于已安装版本，无法更新。', 'The APK build is equal to or older than the installed build.')
    case 'incompatible': return t('此 APK 需要更高的 Android 版本。', 'This APK requires a newer Android version.')
    case 'invalid': return t('安装包校验失败。请重新获取完整的手机版 APK。', 'APK verification failed. Get a complete phone APK and retry.')
    case 'expired': return t('安装包已过期，请重新检查或选择文件。', 'Update expired. Check again or select the file again.')
    case 'network': return t('连接 GitHub 失败，请检查网络后重试。', 'Could not reach GitHub. Check the connection and try again.')
    case 'limited': return t('GitHub 暂时限制了检查频率，请稍后重试。', 'GitHub rate limit reached. Try again later.')
    case 'picker': return t('无法打开系统文件选择器。', 'Could not open the Android file picker.')
    case 'installer': return t('无法打开系统安装界面，请检查设备的安装限制。', 'Could not open the system installer. Check device restrictions.')
    case 'busy': return t('请在当前操作完成后回到此页重试。', 'Return here and retry when the current action finishes.')
    default: return t('暂时无法检查更新，可查看发布页。', 'Updates are unavailable. You can check the releases page.')
  }
}

function AppUpdate() {
  const { t, c } = useKit()
  const [result, setResult] = useState<PhoneUpdate>()
  const [busy, setBusy] = useState<UpdateCommand>()
  const active = useRef(false)
  async function run(op: UpdateCommand) {
    if (active.current) return
    active.current = true
    setBusy(op)
    try {
      const raw = await phone?.phoneUpdate?.(op, result?.ticket ?? '')
      const update = readPhoneUpdate(raw ?? '')
      if (update.status !== 'cancelled') setResult(update)
    } catch {
      setResult({ status: 'unavailable' })
    } finally {
      active.current = false
      setBusy(undefined)
    }
  }
  const meta = [
    result?.version && 'v' + result.version,
    result?.build && t('构建号 ', 'Build ') + result.build,
    result?.size && (result.size / 1048576).toFixed(1) + ' MiB',
  ].filter(Boolean).join(' · ')
  const next = updateActions(result)
  return (
    <>
      <AboutRow icon={RefreshCw} title={t('检查更新', 'Check for updates')} disabled={!!busy}
        detail={t('点按查询 GitHub 上的手机版发布', 'Tap to check GitHub for phone releases')} onPress={() => run('check')} />
      {busy ? (
        <View style={[s.updating, { borderTopColor: c.border }]} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={c.secondary} />
          <Text style={[s.body, s.detail, { color: c.secondary }]}>
            {busy === 'check' ? t('正在检查更新…', 'Checking for updates…')
              : busy === 'download' ? t('正在下载并校验 APK…', 'Downloading and verifying APK…')
              : t('正在核验安装包…', 'Verifying APK…')}
          </Text>
        </View>
      ) : result && (
        <View style={[s.highlights, { backgroundColor: c.surface, borderColor: c.border }]} accessibilityLiveRegion="polite">
          {!!meta && <Text style={[s.title, { color: c.text }]}>{meta}</Text>}
          <Text style={[s.detail, { color: c.secondary }]}>{updateMessage(result.status, t)}</Text>
          {!!result.sha256 && <Text selectable style={[s.digest, { color: c.secondary }]}>SHA-256 · {result.sha256}</Text>}
          {next.includes('download') && <AboutRow icon={Download} title={t('下载并校验', 'Download and verify')} onPress={() => run('download')} />}
          {next.includes('settings') && <AboutRow icon={Settings2} title={t('打开安装权限设置', 'Open install settings')} onPress={() => run('settings')} />}
          {next.includes('install') && <AboutRow icon={ShieldCheck} title={t('在系统中确认安装', 'Confirm in Android')} onPress={() => run('install')} />}
        </View>
      )}
      <AboutRow icon={FolderOpen} title={t('选择本机 APK', 'Select a local APK')} disabled={!!busy}
        detail={t('仅接受同包名、同签名且构建号更高的版本', 'Requires the same package and signing key, with a higher build number')}
        onPress={() => run('pick')} />
    </>
  )
}

function Highlights() {
  const { t, c } = useKit()
  const items = [
    [t('网页来源', 'Web sources'),
      t('点回答里的脚注查看出处。展开来源，可区分网页原文、搜索摘要和仅标题的结果。',
        'Tap a footnote to open its source. Expand the source list to distinguish page text, search snippets and titles.')],
    [t('继续处理任务', 'Follow up on a task'),
      t('需要你补充线索时，已查到的网页结果会留在问题上方。',
        'When Kivio asks for more details, the web results it already found stay above the question.')],
    [t('电脑对话', 'Computer conversations'),
      t('在「电脑」里切换设备，再按最近、项目或集浏览对话。',
        'Switch devices in Computers, then browse conversations by recent activity, project or set.')],
  ]
  return (
    <View style={[s.highlights, { backgroundColor: c.surface, borderColor: c.border }]}>
      {items.map(([name, text]) => (
        <View key={name} style={s.highlight}>
          <Text style={[s.title, { color: c.text }]}>{name}</Text>
          <Text style={[s.detail, { color: c.secondary }]}>{text}</Text>
        </View>
      ))}
    </View>
  )
}

export function PhoneAbout({ buildLabel, installed, models, resources, check }: {
  buildLabel?: string
  installed: boolean
  models: () => void
  resources: () => void
  check: () => void
}) {
  const { t, c, feedback, notice, reduceMotion } = useKit()
  const [expanded, show] = useState(false)
  const [fallback, useFallback] = useState(false)
  const open = useOpenReplyLink()
  const build = installedBuild(buildLabel)
  const library = useMemo(bundledEfforts, [])
  const version = [
    build?.version && 'v' + build.version,
    build && t('构建号 ', 'Build ') + build.build,
  ].filter(Boolean).join(' · ')
  const copy = () => Clipboard.setStringAsync('Kivio · Android · ' + version)
    .then(() => notice(t('已复制版本信息', 'Version copied')))
    .catch(() => notice(t('复制失败', 'Could not copy')))
  return (
    <ScrollView contentContainerStyle={[settingsColumn, s.content]}>
      <Group title={t('应用', 'Application')}>
        <View style={s.identity}>
          {fallback ? <Logo size={52} /> : (
            <Image source={require('../../assets/icon.png')} accessible={false} style={s.icon}
              onError={() => useFallback(true)} />
          )}
          <View style={s.body}>
            <Text accessibilityRole="header" style={[s.name, { color: c.text }]}>Kivio</Text>
            <Text style={[s.detail, { color: c.secondary }]}>{t('Android 手机 AI 助手', 'AI assistant for Android')}</Text>
          </View>
        </View>
        <MotionPress
          accessibilityRole={version ? 'button' : 'text'}
          accessibilityHint={version ? t('点按复制版本信息', 'Tap to copy version details') : undefined}
          disabled={!version}
          onPress={copy}
          style={({ pressed }) => [s.info, { borderTopColor: c.border, backgroundColor: pressed ? c.hover : 'transparent' }]}
        >
          <Text style={[s.label, { color: c.text }]}>{t('当前版本', 'Current version')}</Text>
          <View style={s.version}>
            <Text style={[s.badge, { color: c.text, backgroundColor: c.soft }]}>
              {version || t('未读取到版本信息', 'Version unavailable')}
            </Text>
            {!!version && <Copy color={c.secondary} size={14} />}
          </View>
        </MotionPress>
        <AboutRow icon={BookOpen} title={t('版本导览', 'Release highlights')}
          detail={t('查看本版新特性', 'Explore this release')} expanded={expanded}
          end={expanded ? ChevronDown : ChevronRight} onPress={() => {
            feedback('select')
            animateLayout(reduceMotion)
            show(!expanded)
          }} />
        {expanded && <Highlights />}
        <View style={[s.info, { borderTopColor: c.border }]}>
          <Text style={[s.label, { color: c.text }]}>{t('开发者', 'Developer')}</Text>
          <Text style={[s.label, { color: c.secondary }]}>ZM</Text>
        </View>
      </Group>
      <Group title={t('更新', 'Updates')}>
        <AppUpdate />
        <AboutRow icon={Download} external end={ArrowUpRight} title={t('查看移动版发布页', 'View mobile releases')}
          detail="GitHub · kivio-app/kivio-mobile" onPress={() => open(mobileReleases)} />
        <Text style={[s.note, { color: c.secondary }]}>
          {t('更新无需卸载。卸载会清除本机对话和文件。', 'Keep Kivio installed. Uninstalling removes local chats and files.')}
        </Text>
        <AboutRow icon={Boxes} external end={ArrowUpRight} title={t('模型库', 'Model library')}
          detail={library.version + ' · ' + t(`${library.models} 个模型的推理强度资料，随应用更新。`,
            `Reasoning levels for ${library.models} models. Updated with the app.`)}
          onPress={() => open(modelLibrary)} />
        <AboutRow icon={Settings2} title={t('模型管理', 'Manage models')} onPress={models} />
      </Group>
      <Group title={t('本机与许可', 'Device and licenses')}>
        <AboutRow icon={Cpu} title={t('离线模型', 'On-device model') + ' · ' +
          (installed ? t('已安装', 'Installed') : t('未安装', 'Not installed'))}
          detail="Qwen2.5-0.5B-Instruct Q4_K_M · llama.cpp" onPress={resources} />
        <AboutRow icon={ShieldCheck} title={t('本机工具自检', 'Check device tools')} onPress={check} />
        <AboutRow icon={FileText} external end={ArrowUpRight} title={t('开源许可', 'Open-source license')}
          detail="GNU GPL v3" onPress={() => open(mobileLicense)} />
      </Group>
      <Text selectable style={[s.detail, { color: c.secondary }]}>
        {t('本机对话和文件保存在应用私有目录。使用在线模型会将消息和授权内容发送给相应服务商。离线模型与运行库的许可见 APK 中的 assets/notices。',
          'Local chats and files stay in app storage. Online models receive messages and content you authorize. See assets/notices in the APK for model and runtime licenses.')}
      </Text>
    </ScrollView>
  )
}

const s = StyleSheet.create({
  content: { paddingBottom: 28 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 13, padding: 15 },
  icon: { width: 52, height: 52, borderRadius: corners.field, borderCurve: 'continuous' },
  name: { fontSize: 19, lineHeight: 26, fontWeight: '600' },
  body: { flex: 1, minWidth: 0, gap: 3 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 11, paddingVertical: 11,
    paddingHorizontal: 15, borderTopWidth: StyleSheet.hairlineWidth },
  info: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    minHeight: 48, gap: 8, paddingHorizontal: 15, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  version: { flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '100%' },
  badge: { flexShrink: 1, fontSize: 13, lineHeight: 19, paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: corners.inset, fontVariant: ['tabular-nums'] },
  label: { fontSize: 15.5, lineHeight: 22, fontWeight: '500' },
  detail: { fontSize: 13, lineHeight: 19 },
  updating: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 15, borderTopWidth: StyleSheet.hairlineWidth },
  digest: { fontSize: 11, lineHeight: 16, fontFamily: 'monospace' },
  note: { fontSize: 13, lineHeight: 19, paddingHorizontal: 15, paddingBottom: 12 },
  highlights: { marginHorizontal: 12, marginBottom: 12, padding: 12, gap: 13,
    borderRadius: corners.field, borderWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  highlight: { gap: 3 },
})
