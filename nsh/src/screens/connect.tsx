import {
  Clipboard,
  Notifications,
  Scroll,
  View,
  appInfo,
  cleanup,
  computed,
  effect,
  openUrl,
  platform,
  signal,
} from 'nsh'
import { AppSettings } from 'nsh/mobile'
import {
  Badge,
  ConnectionStatus,
  DeviceEmblem,
  EmptyState,
  Field,
  Glyph,
  Header,
  IconButton,
  KivioButton,
  KivioDialog,
  KivioSheet,
  LoadingView,
  Logo,
  Row,
  Section,
  Segments,
  SurfaceCard,
  ToggleRow,
  Txt,
  useKivioKit,
  useReadingExtraPad,
  confirmDestructive,
} from '../../packages/kivio-ui'
import { formatTokenCount } from '../../packages/kivio-ai-chat'
import { sameDevice } from '../core/devices'
import { formatDiagnosticsReport } from '../core/diagnostics'
import {
  account,
  demoMode,
  enterDemoMode,
  exitDemoMode,
  hosts,
  mobile,
  resetDemo,
  routes,
} from '../core/mobile'
import {
  DEFAULT_NETWORK_PROXY,
  formatProxySummary,
  isProxyAddressValid,
} from '../core/networkProxy'
import {
  defaultLink,
  type Descriptor,
  type DeviceAuth,
  type DiscoveredLanHost,
  type NetworkProxyConfig,
  type NetworkProxyMode,
} from '../core/transport'
import {
  discoverLanHosts,
  getNetworkProxy,
  getTransport,
  parsePairingUrl,
  setNetworkProxy,
  testNetworkProxy,
} from '../core/transportBridge'
import type { Delivery, Host, LanguagePreference, ThemePreference, Usage } from '../core/types'
import {
  allHostEnvIds,
  formatHostError,
  formatRelativeTime,
  formatTimestamp,
  joinMeta,
  useAppNav,
} from './navContext'

// ─── WelcomeView (Onboarding Hero + Demo CTA) ─────────────────────────────────

export interface WelcomeViewProps {
  embedded?: boolean
}

export function WelcomeView(props: WelcomeViewProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()
  const guideOpen = signal(false)

  const handleTryDemo = () => {
    enterDemoMode()
    kit.feedback('confirm')
    kit.notice(kit.t('已进入离线体验模式', 'Offline Demo Mode enabled'), 'success')
    nav.selectTab('Home')
  }

  return (
    <Scroll
      testID="welcome-view"
      style={{ flex: 1, backgroundColor: p().bg }}
      contentStyle={{
        paddingHorizontal: 20 + extraPad(),
        paddingTop: props.embedded ? 20 : 40,
        paddingBottom: 40,
        gap: 20,
        alignItems: 'center',
      }}
    >
      <View style={{ width: '100%', maxWidth: 460, gap: 18 }}>
        {/* Warm Brand Hero */}
        <View style={{ alignItems: 'center', gap: 12, paddingTop: 12, paddingBottom: 4 }}>
          <View
            style={{
              width: 68,
              height: 68,
              borderRadius: 22,
              backgroundColor: p().card,
              borderWidth: 1,
              borderColor: p().border,
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: kit.dark() ? undefined : `0 6px 20px -8px ${p().shadowStrong}`,
            }}
          >
            <Logo size={38} />
          </View>
          <Txt kind="headline" align="center" style={{ fontSize: 25, lineHeight: 32 }}>
            {kit.t('随时随地连接你的 Kivio', 'Your Kivio workspace, anywhere')}
          </Txt>
          <Txt kind="body" color={p().secondary} align="center" style={{ fontSize: 15, lineHeight: 22 }}>
            {kit.t(
              '在手机上查看运行中的 Agent、批准工具调用、浏览代码 Diff 与活看板，所有数据保留在你自己的电脑上。',
              'Monitor running agents, approve tool calls, review diffs, and chat with your Bots — everything stays on your own computers.',
            )}
          </Txt>
        </View>

        {/* Primary Action Card */}
        <SurfaceCard padded style={{ gap: 10 }}>
          <KivioButton
            testID="welcome-demo-btn"
            label={kit.t('先体验一下', 'Try Offline Demo')}
            icon="spark"
            variant="primary"
            fullWidth
            onPress={handleTryDemo}
          />
          <KivioButton
            testID="welcome-link-btn"
            label={kit.t('使用 Kivio Link 登录', 'Sign in with Kivio Link')}
            icon="link"
            variant="secondary"
            fullWidth
            onPress={() => nav.open({ name: 'link' })}
          />
          <KivioButton
            testID="welcome-pair-btn"
            label={kit.t('直接配对 / 局域网发现', 'Direct Pair / LAN Discovery')}
            icon="wifi"
            variant="secondary"
            fullWidth
            onPress={() => nav.open({ name: 'pair' })}
          />
        </SurfaceCard>

        {/* Highlights */}
        <SurfaceCard style={{ paddingVertical: 4 }}>
          <Row
            inset={false}
            icon="shield"
            iconColor={p().success}
            title={kit.t('端到端密钥绑定', 'End-to-end device binding')}
            subtitle={kit.t(
              '独立 P-256 DPoP 密钥与主机公钥指纹校验，随时可在电脑端撤销。',
              'Per-device P-256 DPoP keys with host public-key pinning and instant revocation.',
            )}
            chevron={false}
          />
          <Row
            inset={false}
            icon="bots"
            iconColor={p().accent}
            title={kit.t('Bot 事项、活看板与记忆', 'Bots, Live Pages & Memory')}
            subtitle={kit.t(
              '快速答复待办决策，在原生视图里与活看板交互并随时编辑 MEMORY.md。',
              'Resolve Bot decisions, interact with Live Pages, and edit MEMORY.md on the go.',
            )}
            chevron={false}
          />
          <Row
            inset={false}
            hideBorder
            icon="info"
            iconColor={p().muted}
            title={kit.t('如何开启电脑端远程访问？', 'How to enable remote access?')}
            subtitle={kit.t('查看 3 步快速配置指南', 'View 3-step setup guide')}
            onPress={() => guideOpen.set(true)}
          />
        </SurfaceCard>
      </View>

      <KivioSheet
        open={guideOpen()}
        onClose={() => guideOpen.set(false)}
        title={kit.t('开启电脑端远程访问', 'Set up remote access')}
      >
        <View style={{ gap: 14 }}>
          {(
            [
              [
                '1',
                kit.t('开启电脑端访问', 'Enable on Desktop'),
                kit.t(
                  '打开电脑端 Kivio「设置 → 远程访问」，开启 Kivio Link 或直连配对。',
                  'Open Desktop Kivio → Settings → Remote Access and enable Kivio Link or Direct Pairing.',
                ),
              ],
              [
                '2',
                kit.t('在手机上登录或扫描', 'Sign in or discover on LAN'),
                kit.t(
                  '使用同一账号登录 Kivio Link，或在同一局域网/Tailscale 网络下直接发现并配对。',
                  'Sign in with the same Kivio Link account, or pair directly over LAN / Tailscale HTTPS.',
                ),
              ],
              [
                '3',
                kit.t('核对验证码并批准', 'Verify & approve'),
                kit.t(
                  '核对手机与电脑上的设备验证码一致后点击「批准设备」，即可开始远程协作。',
                  'Confirm the device verification code matches on both screens and approve.',
                ),
              ],
            ] as const
          ).map(([num, title, desc]) => (
            <View class="flex-row items-start gap-3">
              <View
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 13,
                  backgroundColor: p().soft,
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Txt kind="meta" color={p().accent} weight="700">
                  {num}
                </Txt>
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Txt kind="label" weight="600">
                  {title}
                </Txt>
                <Txt kind="meta" color={p().secondary}>
                  {desc}
                </Txt>
              </View>
            </View>
          ))}
          <KivioButton
            label={kit.t('前往 Kivio Link 登录', 'Continue to Kivio Link')}
            fullWidth
            onPress={() => {
              guideOpen.set(false)
              nav.open({ name: 'link' })
            }}
          />
        </View>
      </KivioSheet>
    </Scroll>
  )
}

// ─── LinkLoginScreen (OAuth Device Flow + Optional Password Login) ────────────

export function LinkLoginScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const relayUrl = signal(defaultLink)
  const checking = signal(false)
  const passwordEnabled = signal(false)
  const providers = signal<string[]>([])
  const statusError = signal<string | null>(null)

  const deviceAuth = signal<DeviceAuth | null>(null)
  const startingDevice = signal(false)
  const pollingStatus = signal<'idle' | 'polling' | 'approved' | 'error'>('idle')
  const deviceError = signal<string | null>(null)
  const copiedCode = signal(false)

  const email = signal('')
  const password = signal('')
  const signingIn = signal(false)
  const loginError = signal<string | null>(null)

  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let activeAuthId: string | null = null
  let disposed = false

  const clearPoll = () => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  const cancelCurrentAuth = async () => {
    clearPoll()
    const id = activeAuthId
    activeAuthId = null
    deviceAuth.set(null)
    pollingStatus.set('idle')
    if (id) {
      try {
        await getTransport().cancelDeviceAuth(id)
      } catch {
        // ignore cancel errors
      }
    }
  }

  cleanup(() => {
    disposed = true
    clearPoll()
    if (activeAuthId) {
      const id = activeAuthId
      activeAuthId = null
      void getTransport().cancelDeviceAuth(id).catch(() => {})
    }
  })

  const checkRelay = async () => {
    const base = relayUrl().trim().replace(/\/+$/, '')
    if (!base.startsWith('https://')) {
      statusError.set(kit.t('中继地址必须以 https:// 开头', 'Relay URL must start with https://'))
      return
    }
    checking.set(true)
    statusError.set(null)
    try {
      const st = await getTransport().linkStatus(base)
      if (disposed) return
      passwordEnabled.set(st.passwordAuthEnabled)
      providers.set(st.providers)
    } catch (err) {
      if (disposed) return
      statusError.set(formatHostError(err, kit.t))
    } finally {
      if (!disposed) checking.set(false)
    }
  }

  // Probe default relay once on mount
  effect(() => {
    queueMicrotask(() => {
      if (!disposed) void checkRelay()
    })
  })

  const schedulePoll = (authId: string, intervalSec: number) => {
    clearPoll()
    pollTimer = setTimeout(async () => {
      if (disposed || activeAuthId !== authId) return
      try {
        const res = await getTransport().pollDeviceAuth(authId)
        if (disposed || activeAuthId !== authId) return
        if (res === 'approved') {
          activeAuthId = null
          pollingStatus.set('approved')
          kit.feedback('confirm')
          await mobile.refresh().catch(() => {})
          if (!disposed) {
            kit.notice(kit.t('Kivio Link 登录成功', 'Signed in to Kivio Link'), 'success')
            nav.selectTab('Home')
          }
          return
        }
        const nextDelay = res === 'slow_down' ? Math.min(intervalSec + 3, 15) : intervalSec
        schedulePoll(authId, nextDelay)
      } catch (err) {
        if (disposed || activeAuthId !== authId) return
        activeAuthId = null
        pollingStatus.set('error')
        deviceError.set(formatHostError(err, kit.t))
        kit.feedback('error')
      }
    }, Math.max(1500, intervalSec * 1000))
  }

  const handleStartDeviceAuth = async () => {
    const base = relayUrl().trim().replace(/\/+$/, '')
    if (!base.startsWith('https://')) {
      deviceError.set(kit.t('仅支持 HTTPS 地址', 'Only HTTPS addresses are supported'))
      return
    }
    await cancelCurrentAuth()
    startingDevice.set(true)
    deviceError.set(null)
    copiedCode.set(false)
    try {
      const auth = await getTransport().startDeviceAuth(base)
      if (disposed) return
      activeAuthId = auth.id
      deviceAuth.set(auth)
      pollingStatus.set('polling')
      schedulePoll(auth.id, auth.interval || 5)
    } catch (err) {
      if (disposed) return
      deviceError.set(formatHostError(err, kit.t))
      kit.feedback('error')
    } finally {
      if (!disposed) startingDevice.set(false)
    }
  }

  const handleCopyCode = async (code: string) => {
    try {
      await Clipboard.writeText(code)
      copiedCode.set(true)
      kit.feedback('confirm')
      kit.notice(kit.t('已复制验证码', 'Verification code copied'), 'success')
    } catch {
      kit.notice(kit.t('复制失败', 'Failed to copy'), 'danger')
    }
  }

  const handlePasswordLogin = async () => {
    const base = relayUrl().trim().replace(/\/+$/, '')
    if (!email().trim() || !password()) {
      loginError.set(kit.t('请输入邮箱和密码', 'Enter your email and password'))
      return
    }
    signingIn.set(true)
    loginError.set(null)
    try {
      await getTransport().login(base, email().trim(), password())
      await mobile.refresh().catch(() => {})
      if (!disposed) {
        kit.feedback('confirm')
        kit.notice(kit.t('登录成功', 'Signed in'), 'success')
        nav.selectTab('Home')
      }
    } catch (err) {
      if (!disposed) {
        loginError.set(formatHostError(err, kit.t))
        kit.feedback('error')
      }
    } finally {
      if (!disposed) signingIn.set(false)
    }
  }

  return (
    <View testID="link-login-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={kit.t('Kivio Link 登录', 'Sign in with Kivio Link')}
        onBack={() => {
          void cancelCurrentAuth()
          nav.back()
        }}
      />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 12,
          paddingBottom: 36,
          gap: 16,
        }}
      >
        {/* Relay URL */}
        <SurfaceCard padded style={{ gap: 12 }}>
          <Field
            testID="link-relay-input"
            label={kit.t('中继服务器地址', 'Relay server URL')}
            value={relayUrl()}
            onChange={(v) => relayUrl.set(v)}
            placeholder={defaultLink}
            keyboardType="url"
            error={statusError() ?? undefined}
          />
          <View class="flex-row items-center justify-between">
            <Txt kind="meta" color={p().muted}>
              {providers().length
                ? kit.t(`支持登录方式：${providers().join(' / ')}`, `Providers: ${providers().join(', ')}`)
                : kit.t('默认连接官方 Kivio Link 服务', 'Connects to Kivio Link relay over HTTPS')}
            </Txt>
            <KivioButton
              label={kit.t('检测服务', 'Check')}
              variant="plain"
              size="sm"
              busy={checking()}
              onPress={() => void checkRelay()}
            />
          </View>
        </SurfaceCard>

        {/* OAuth Device Auth Card */}
        <SurfaceCard padded style={{ gap: 14 }}>
          <View style={{ gap: 4 }}>
            <Txt kind="title">{kit.t('浏览器设备授权（推荐）', 'Browser Device Sign-In (Recommended)')}</Txt>
            <Txt kind="meta" color={p().secondary}>
              {kit.t(
                '生成一次性验证码并在浏览器中完成授权，无需在应用内输入账号密码。',
                'Generate a one-time verification code and approve in your browser without typing passwords here.',
              )}
            </Txt>
          </View>

          <If
            when={deviceAuth()}
            else={
              <KivioButton
                testID="link-start-device-auth"
                label={kit.t('获取授权码并登录', 'Start Browser Sign-In')}
                icon="externalLink"
                variant="primary"
                busy={startingDevice()}
                fullWidth
                onPress={() => void handleStartDeviceAuth()}
              />
            }
          >
            {(auth) => (
              <View style={{ gap: 12 }}>
                <View
                  style={{
                    paddingVertical: 18,
                    paddingHorizontal: 16,
                    borderRadius: 16,
                    backgroundColor: p().surface,
                    borderWidth: 1,
                    borderColor: p().border,
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Txt kind="meta" color={p().muted}>
                    {kit.t('请在浏览器中核对此验证码', 'Enter or verify this code in your browser')}
                  </Txt>
                  <Txt
                    testID="link-device-code"
                    kind="headline"
                    selectable
                    style={{
                      fontFamily: 'Menlo, ui-monospace, monospace',
                      fontSize: 28,
                      lineHeight: 36,
                      letterSpacing: 3,
                    }}
                  >
                    {auth().userCode}
                  </Txt>
                  <If when={pollingStatus() === 'polling'}>
                    <Badge label={kit.t('正在等待浏览器确认…', 'Waiting for approval…')} tone="sky" dot />
                  </If>
                </View>

                <View class="flex-row gap-2">
                  <View style={{ flex: 1 }}>
                    <KivioButton
                      testID="link-copy-code-btn"
                      label={copiedCode() ? kit.t('已复制', 'Copied') : kit.t('复制验证码', 'Copy code')}
                      icon={copiedCode() ? 'check' : 'copy'}
                      variant="secondary"
                      selected={copiedCode()}
                      fullWidth
                      onPress={() => void handleCopyCode(auth().userCode)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <KivioButton
                      testID="link-open-browser-btn"
                      label={kit.t('打开浏览器', 'Open browser')}
                      icon="externalLink"
                      variant="primary"
                      fullWidth
                      onPress={() => {
                        void openUrl(auth().verificationUriComplete).catch(() => {
                          kit.notice(kit.t('无法打开浏览器', 'Could not open browser'), 'danger')
                        })
                      }}
                    />
                  </View>
                </View>

                <KivioButton
                  label={kit.t('取消授权', 'Cancel sign-in')}
                  variant="plain"
                  fullWidth
                  onPress={() => void cancelCurrentAuth()}
                />
              </View>
            )}
          </If>

          <If when={Boolean(deviceError())}>
            <Txt kind="meta" color={p().danger}>
              {deviceError()}
            </Txt>
          </If>
        </SurfaceCard>

        {/* Email / Password Fallback when relay allows it */}
        <If when={passwordEnabled()}>
          <SurfaceCard padded style={{ gap: 12 }}>
            <Txt kind="title">{kit.t('邮箱密码登录', 'Email & Password')}</Txt>
            <Field
              testID="link-email-input"
              label={kit.t('邮箱', 'Email')}
              value={email()}
              onChange={(v) => email.set(v)}
              placeholder="name@example.com"
              keyboardType="email-address"
            />
            <Field
              testID="link-password-input"
              label={kit.t('密码', 'Password')}
              value={password()}
              onChange={(v) => password.set(v)}
              placeholder="••••••••"
              masked
              onSubmit={() => void handlePasswordLogin()}
            />
            <If when={Boolean(loginError())}>
              <Txt kind="meta" color={p().danger}>
                {loginError()}
              </Txt>
            </If>
            <KivioButton
              testID="link-password-submit"
              label={kit.t('登录', 'Sign in')}
              variant="secondary"
              busy={signingIn()}
              fullWidth
              onPress={() => void handlePasswordLogin()}
            />
          </SurfaceCard>
        </If>
      </Scroll>
    </View>
  )
}

// ─── DirectPairScreen (LAN mDNS Discovery + Direct HTTPS Pairing) ─────────────

export function DirectPairScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const scanning = signal(false)
  const lanHosts = signal<DiscoveredLanHost[]>([])
  const lanHint = signal<string | null>(null)

  const addressInput = signal('')
  const codeInput = signal('')
  const probing = signal(false)
  const pairing = signal(false)
  const probedBase = signal<string | null>(null)
  const descriptor = signal<Descriptor | null>(null)
  const pairError = signal<string | null>(null)

  const lanEnvIds = computed(() => lanHosts().map((h) => h.environmentId))

  const scanLan = async () => {
    scanning.set(true)
    lanHint.set(null)
    try {
      const found = await discoverLanHosts(1600)
      lanHosts.set(found)
    } catch {
      lanHosts.set([])
    } finally {
      scanning.set(false)
    }
  }

  effect(() => {
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (!cancelled) void scanLan()
    })
  })

  const runProbe = async (rawAddress: string) => {
    const trimmed = rawAddress.trim()
    if (!trimmed) {
      pairError.set(kit.t('请输入电脑的 HTTPS 地址或配对链接', 'Enter an HTTPS address or pairing link'))
      return
    }
    const parsedUrl = parsePairingUrl(trimmed)
    const base = (parsedUrl ? parsedUrl.base : trimmed).replace(/\/+$/, '')
    if (parsedUrl) {
      addressInput.set(parsedUrl.base)
      codeInput.set(parsedUrl.code)
    }
    if (!base.startsWith('https://')) {
      pairError.set(kit.t('直连仅支持 HTTPS 地址（如 Tailscale HTTPS 或反向代理）', 'Direct pairing requires HTTPS (e.g. Tailscale HTTPS).'))
      return
    }
    probing.set(true)
    pairError.set(null)
    try {
      const desc = await getTransport().probe(base)
      probedBase.set(base)
      descriptor.set(desc)
      kit.feedback('select')
    } catch (err) {
      descriptor.set(null)
      probedBase.set(null)
      pairError.set(formatHostError(err, kit.t))
      kit.feedback('error')
    } finally {
      probing.set(false)
    }
  }

  const handlePastePairingLink = async () => {
    try {
      const text = await Clipboard.readText()
      if (!text || !text.trim()) {
        kit.notice(kit.t('剪贴板为空', 'Clipboard is empty'), 'info')
        return
      }
      const parsed = parsePairingUrl(text)
      if (parsed) {
        addressInput.set(parsed.base)
        codeInput.set(parsed.code)
        kit.notice(kit.t('已识别配对链接，正在探测电脑…', 'Pairing link parsed, probing computer…'), 'info')
        await runProbe(parsed.base)
      } else {
        addressInput.set(text.trim())
        if (text.trim().startsWith('https://')) {
          await runProbe(text.trim())
        } else {
          kit.notice(kit.t('已粘贴内容，请确认是有效的 HTTPS 地址或配对链接', 'Pasted text — ensure it is a valid HTTPS URL or pairing link'), 'warning')
        }
      }
    } catch {
      kit.notice(kit.t('无法读取剪贴板', 'Could not read clipboard'), 'danger')
    }
  }

  const handlePair = async () => {
    const desc = descriptor()
    const base = probedBase()
    const code = codeInput().trim()
    if (!desc || !base) {
      pairError.set(kit.t('请先探测并确认电脑身份', 'Probe and verify the computer first'))
      return
    }
    if (!code) {
      pairError.set(kit.t('请输入电脑端显示的一次性配对码', 'Enter the one-time pairing code shown on your computer'))
      return
    }
    pairing.set(true)
    pairError.set(null)
    try {
      await getTransport().pair(base, code, desc.environmentId)
      await mobile.refresh().catch(() => {})
      kit.feedback('confirm')
      kit.notice(kit.t(`已配对 ${desc.label}`, `Paired with ${desc.label}`), 'success')
      nav.selectTab('Home')
    } catch (err) {
      pairError.set(formatHostError(err, kit.t))
      kit.feedback('error')
    } finally {
      pairing.set(false)
    }
  }

  return (
    <View testID="direct-pair-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('直接配对电脑', 'Pair Directly')} onBack={() => nav.back()} />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 12,
          paddingBottom: 36,
          gap: 16,
        }}
      >
        {/* Nearby on LAN mDNS Card */}
        <SurfaceCard style={{ paddingBottom: 6 }}>
          <View
            class="flex-row items-center justify-between"
            style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }}
          >
            <View style={{ gap: 2, flex: 1 }}>
              <Txt kind="title">{kit.t('附近局域网电脑', 'Nearby on LAN')}</Txt>
              <Txt kind="meta" color={p().muted}>
                {kit.t('自动扫描同一 Wi-Fi 下开启远程访问的 Kivio 电脑', 'Auto-discovers Kivio computers on your local network')}
              </Txt>
            </View>
            <KivioButton
              testID="lan-rescan-btn"
              label={kit.t('重新扫描', 'Rescan')}
              icon="refresh"
              variant="secondary"
              size="sm"
              busy={scanning()}
              onPress={() => void scanLan()}
            />
          </View>

          <If
            when={lanHosts().length > 0}
            else={
              <View style={{ paddingHorizontal: 16, paddingVertical: 14 }}>
                <Txt kind="meta" color={p().muted}>
                  {scanning()
                    ? kit.t('正在搜索附近局域网设备…', 'Scanning local network…')
                    : kit.t(
                        '暂未发现附近电脑。请确认电脑端 Kivio 正在运行并处于同一网络。',
                        'No nearby computers found. Make sure Desktop Kivio is running on the same network.',
                      )}
                </Txt>
              </View>
            }
          >
            <Each of={lanHosts()} key={(h) => `${h.environmentId}-${h.tailscaleHttpsUrl ?? h.lanAddress ?? h.label}`}>
              {(host, idx) => {
                const hasHttps = () => Boolean(host().tailscaleHttpsUrl)
                return (
                  <Row
                    inset={false}
                    hideBorder={idx() === lanHosts().length - 1}
                    leading={<DeviceEmblem environmentId={host().environmentId} allIds={lanEnvIds()} size={28} />}
                    leadingWidth={28}
                    title={host().label}
                    subtitle={joinMeta(
                      host().machine || host().os,
                      host().version ? `v${host().version}` : undefined,
                      hasHttps() ? 'Tailscale HTTPS' : kit.t('仅局域网 HTTP', 'LAN HTTP only'),
                    )}
                    right={
                      <Badge
                        label={hasHttps() ? kit.t('一键探测', 'Probe') : kit.t('需 HTTPS', 'HTTPS needed')}
                        tone={hasHttps() ? 'accent' : 'warning'}
                      />
                    }
                    onPress={() => {
                      const tsUrl = host().tailscaleHttpsUrl
                      if (tsUrl) {
                        lanHint.set(null)
                        addressInput.set(tsUrl)
                        void runProbe(tsUrl)
                      } else {
                        lanHint.set(
                          kit.t(
                            `已发现「${host().label}」，但当前仅广播了局域网 HTTP 地址。为保障密钥安全，请在电脑端开启 Tailscale HTTPS 或改用 Kivio Link 连接。`,
                            `Found "${host().label}" on LAN, but direct pairing requires HTTPS. Enable Tailscale HTTPS on the computer or sign in with Kivio Link.`,
                          ),
                        )
                      }
                    }}
                  />
                )
              }}
            </Each>
          </If>

          <If when={Boolean(lanHint())}>
            <View
              style={{
                marginHorizontal: 14,
                marginTop: 4,
                marginBottom: 8,
                padding: 12,
                borderRadius: 12,
                backgroundColor: p().warningSoft,
                gap: 8,
              }}
            >
              <Txt kind="meta" color={p().warning}>
                {lanHint()}
              </Txt>
              <KivioButton
                label={kit.t('改用 Kivio Link 登录', 'Use Kivio Link instead')}
                variant="secondary"
                size="sm"
                onPress={() => nav.replace({ name: 'link' })}
              />
            </View>
          </If>
        </SurfaceCard>

        {/* Step 1: Paste pairing link or enter HTTPS address */}
        <SurfaceCard padded style={{ gap: 12 }}>
          <View class="flex-row items-center justify-between">
            <Txt kind="title">{kit.t('1. 输入地址或粘贴配对链接', '1. Enter Address or Pairing Link')}</Txt>
            <KivioButton
              testID="direct-paste-btn"
              label={kit.t('粘贴链接', 'Paste link')}
              icon="copy"
              variant="plain"
              size="sm"
              onPress={() => void handlePastePairingLink()}
            />
          </View>
          <Field
            testID="direct-address-input"
            value={addressInput()}
            onChange={(v) => {
              const parsed = parsePairingUrl(v)
              if (parsed) {
                addressInput.set(parsed.base)
                codeInput.set(parsed.code)
              } else {
                addressInput.set(v)
              }
            }}
            placeholder="https://mac.tailnet.ts.net/#pair=..."
            keyboardType="url"
            helper={kit.t(
              '支持完整 #pair= 配对链接（自动填充地址和配对码）或纯 HTTPS 地址。',
              'Supports full #pair= links (auto-fills code) or a plain HTTPS host URL.',
            )}
            onSubmit={() => void runProbe(addressInput())}
          />
          <KivioButton
            testID="direct-probe-btn"
            label={kit.t('探测电脑身份', 'Probe computer')}
            variant="secondary"
            busy={probing()}
            fullWidth
            onPress={() => void runProbe(addressInput())}
          />
        </SurfaceCard>

        {/* Step 2: Confirm Identity + Enter Pairing Code */}
        <If when={descriptor()}>
          {(desc) => (
            <SurfaceCard padded style={{ gap: 14 }}>
              <View class="flex-row items-center gap-3">
                <DeviceEmblem environmentId={desc().environmentId} size={38} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Txt kind="title">{desc().label}</Txt>
                  <Txt kind="meta" color={p().secondary}>
                    {joinMeta(
                      desc().platform.machine || desc().platform.os,
                      desc().platform.arch,
                      `v${desc().serverVersion}`,
                    )}
                  </Txt>
                </View>
                <Badge label={kit.t('已验证 HTTPS', 'Verified')} tone="success" />
              </View>

              <View
                style={{
                  padding: 10,
                  borderRadius: 12,
                  backgroundColor: p().surface,
                  gap: 2,
                }}
              >
                <Txt kind="meta" color={p().muted}>
                  {kit.t('设备环境 ID', 'Environment ID')}
                </Txt>
                <Txt kind="mono" color={p().text} selectable>
                  {desc().environmentId}
                </Txt>
              </View>

              <Field
                testID="direct-code-input"
                label={kit.t('2. 一次性配对码', '2. One-time pairing code')}
                value={codeInput()}
                onChange={(v) => codeInput.set(v)}
                placeholder={kit.t('输入 16 或 24 位配对码', 'Enter 16 or 24-char code')}
                onSubmit={() => void handlePair()}
              />

              <KivioButton
                testID="direct-pair-submit"
                label={kit.t('确认并配对', 'Confirm & Pair')}
                icon="shield"
                variant="primary"
                busy={pairing()}
                fullWidth
                onPress={() => void handlePair()}
              />
            </SurfaceCard>
          )}
        </If>

        <If when={Boolean(pairError())}>
          <View
            style={{
              padding: 12,
              borderRadius: 14,
              backgroundColor: p().dangerSoft,
            }}
          >
            <Txt kind="meta" color={p().danger}>
              {pairError()}
            </Txt>
          </View>
        </If>
      </Scroll>
    </View>
  )
}

// ─── SettingsScreen ───────────────────────────────────────────────────────────

const THEME_MODES: readonly ThemePreference[] = ['system', 'light', 'dark']
const LANG_MODES: readonly LanguagePreference[] = ['system', 'zh', 'en']

export function SettingsScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const proxyConfig = signal<NetworkProxyConfig>({ ...DEFAULT_NETWORK_PROXY })
  const diagOpen = signal(false)
  const diagReport = signal('')
  const signingOut = signal(false)

  const envIds = computed(() => allHostEnvIds(hosts()))
  const pendingReceipts = computed(() =>
    hosts().reduce(
      (sum, h) => sum + h.deliveries.filter((d) => d.state !== 'accepted').length,
      0,
    ),
  )

  effect(() => {
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      void getNetworkProxy()
        .then((cfg) => {
          if (!cancelled) proxyConfig.set(cfg)
        })
        .catch(() => {})
    })
  })

  const buildDiagReport = () => {
    const info = (() => {
      try {
        return appInfo()
      } catch {
        return { version: '1.0.0' }
      }
    })()
    return formatDiagnosticsReport(mobile.snapshot(), {
      version: info.version || '1.0.0',
      os: platform.os,
      osVersion: platform.version,
      proxyMode: proxyConfig().mode,
    })
  }

  const handleCopyDiag = async () => {
    const report = buildDiagReport()
    try {
      await Clipboard.writeText(report)
      kit.feedback('confirm')
      kit.notice(kit.t('已复制脱敏诊断报告', 'Sanitized diagnostics copied'), 'success')
    } catch {
      kit.notice(kit.t('复制失败', 'Could not copy report'), 'danger')
    }
  }

  const handlePreviewDiag = () => {
    diagReport.set(buildDiagReport())
    diagOpen.set(true)
  }

  const handleSignOut = async () => {
    const ok = await confirmDestructive({
      title: kit.t('退出 Kivio Link 登录？', 'Sign out of Kivio Link?'),
      description: kit.t(
        '通过 Kivio Link 连接的电脑将被移除；直接配对的本地电脑不受影响。',
        'Computers connected through Kivio Link will be disconnected. Directly paired computers stay intact.',
      ),
      confirmLabel: kit.t('退出登录', 'Sign out'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    signingOut.set(true)
    try {
      await mobile.logout()
      kit.feedback('confirm')
      kit.notice(kit.t('已退出 Kivio Link', 'Signed out of Kivio Link'), 'info')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      signingOut.set(false)
    }
  }

  const themeIndex = computed(() => Math.max(0, THEME_MODES.indexOf(kit.themeMode())))
  const langIndex = computed(() => Math.max(0, LANG_MODES.indexOf(kit.languageMode())))

  return (
    <View testID="settings-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('设置', 'Settings')} />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingBottom: 40,
          paddingHorizontal: extraPad(),
        }}
      >
        {/* Demo Mode Banner */}
        <View style={{ paddingHorizontal: 20, paddingTop: 10 }}>
          <If
            when={demoMode()}
            else={
              <SurfaceCard style={{ paddingVertical: 4 }}>
                <Row
                  testID="settings-enter-demo"
                  inset={false}
                  hideBorder
                  icon="spark"
                  iconColor={p().accent}
                  title={kit.t('进入离线体验模式', 'Enter Offline Demo Mode')}
                  subtitle={kit.t('无需连接电脑，体验完整对话、Bot 与工具视图', 'Explore all screens offline with sample workspace data')}
                  onPress={() => {
                    enterDemoMode()
                    kit.feedback('confirm')
                    kit.notice(kit.t('已开启体验模式', 'Demo Mode active'), 'success')
                  }}
                />
              </SurfaceCard>
            }
          >
            <SurfaceCard
              padded
              style={{
                backgroundColor: p().warningSoft,
                borderColor: p().warning,
                gap: 10,
              }}
            >
              <View class="flex-row items-center gap-2">
                <Glyph name="spark" size={18} color={p().warning} />
                <Txt kind="label" color={p().warning} weight="600">
                  {kit.t('正在运行离线体验模式', 'Offline Demo Mode Active')}
                </Txt>
              </View>
              <Txt kind="meta" color={p().secondary}>
                {kit.t(
                  '当前展示模拟的多设备工作区，所有交互都在本地运行，不会产生网络请求。',
                  'Showing simulated multi-device data locally without connecting to a live computer.',
                )}
              </Txt>
              <View class="flex-row gap-2">
                <KivioButton
                  testID="settings-exit-demo"
                  label={kit.t('退出体验模式', 'Exit Demo Mode')}
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    exitDemoMode()
                    kit.feedback('select')
                    kit.notice(kit.t('已退出体验模式', 'Exited Demo Mode'), 'info')
                  }}
                />
                <KivioButton
                  label={kit.t('重置示例数据', 'Reset Demo')}
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    resetDemo()
                    kit.feedback('confirm')
                    kit.notice(kit.t('体验数据已重置', 'Demo data reset'), 'success')
                  }}
                />
              </View>
            </SurfaceCard>
          </If>
        </View>

        {/* Connected Computers */}
        <Section title={kit.t('已连接的电脑', 'Computers')} count={hosts().length} />
        <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
          <SurfaceCard>
            <Each of={hosts()} key={(h) => h.key}>
              {(host) => (
                <Row
                  testID={`settings-host-${host().key}`}
                  inset={false}
                  leading={
                    <DeviceEmblem
                      environmentId={host().environmentId}
                      allIds={envIds()}
                      online={host().status === 'online'}
                      size={28}
                    />
                  }
                  leadingWidth={28}
                  title={host().label}
                  subtitle={joinMeta(
                    host().kind === 'link' ? 'Kivio Link' : kit.t('HTTPS 直连', 'Direct HTTPS'),
                    host().machine || host().os,
                  )}
                  right={<ConnectionStatus status={host().status} />}
                  onPress={() => nav.open({ name: 'device', hostId: host().key })}
                />
              )}
            </Each>
            <Row
              testID="settings-add-link"
              inset={false}
              icon="link"
              iconColor={p().accent}
              title={
                account()
                  ? kit.t('管理 Kivio Link 连接', 'Manage Kivio Link')
                  : kit.t('添加电脑（Kivio Link）', 'Add computer via Kivio Link')
              }
              subtitle={account()?.email ?? kit.t('通过账号自动发现并远程连接', 'Discover your computers automatically')}
              onPress={() => nav.open({ name: 'link' })}
            />
            <Row
              testID="settings-add-direct"
              inset={false}
              hideBorder
              icon="wifi"
              iconColor={p().accent}
              title={kit.t('添加电脑（直接配对 / 局域网）', 'Add computer (Direct / LAN)')}
              subtitle={kit.t('局域网发现或粘贴 HTTPS 配对链接', 'LAN discovery or HTTPS pairing link')}
              onPress={() => nav.open({ name: 'pair' })}
            />
          </SurfaceCard>
        </View>

        {/* Network */}
        <Section title={kit.t('网络', 'Network')} />
        <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
          <SurfaceCard>
            <Row
              testID="settings-proxy-row"
              inset={false}
              hideBorder
              icon="globe"
              title={kit.t('网络代理', 'Network Proxy')}
              subtitle={formatProxySummary(proxyConfig(), kit.t)}
              onPress={() => nav.open({ name: 'proxy' })}
            />
          </SurfaceCard>
        </View>

        {/* Appearance & Language */}
        <Section title={kit.t('外观与语言', 'Appearance & Language')} />
        <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
          <SurfaceCard padded style={{ gap: 14 }}>
            <View style={{ gap: 6 }}>
              <Txt kind="label">{kit.t('外观主题', 'Appearance')}</Txt>
              <Segments
                testID="settings-theme-segments"
                noMargin
                items={[
                  kit.t('跟随系统', 'System'),
                  kit.t('浅色', 'Light'),
                  kit.t('深色', 'Dark'),
                ]}
                index={themeIndex()}
                onChange={(i) => {
                  const next = THEME_MODES[i]
                  if (next) kit.setThemeMode(next)
                }}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Txt kind="label">{kit.t('界面语言', 'Language')}</Txt>
              <Segments
                testID="settings-lang-segments"
                noMargin
                items={[kit.t('跟随系统', 'System'), '中文', 'English']}
                index={langIndex()}
                onChange={(i) => {
                  const next = LANG_MODES[i]
                  if (next) kit.setLocale(next)
                }}
              />
            </View>
          </SurfaceCard>
        </View>

        {/* Interaction */}
        <Section title={kit.t('交互偏好', 'Interaction')} />
        <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
          <SurfaceCard>
            <ToggleRow
              testID="settings-haptics-toggle"
              inset={false}
              icon="spark"
              title={kit.t('触感反馈', 'Haptic feedback')}
              subtitle={kit.t('操作确认与状态切换时轻微振动提示', 'Subtle tactile feedback on actions')}
              checked={kit.hapticsEnabled()}
              onChange={(v) => kit.setHapticsEnabled(v)}
            />
            <ToggleRow
              testID="settings-resume-toggle"
              inset={false}
              hideBorder
              icon="clock"
              title={kit.t('记住上次浏览位置', 'Resume last place')}
              subtitle={kit.t('重新打开应用时回到上次查看的对话', 'Return to your last open conversation on launch')}
              checked={kit.resumeEnabled()}
              onChange={(v) => kit.setResumeEnabled(v)}
            />
          </SurfaceCard>
        </View>

        {/* Tools & Diagnostics */}
        <Section title={kit.t('工具与诊断', 'Tools & Diagnostics')} />
        <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
          <SurfaceCard>
            <Row
              testID="settings-usage-row"
              inset={false}
              icon="sliders"
              title={kit.t('模型用量统计', 'Token Usage')}
              subtitle={kit.t('查看今天 / 近 7 天 / 近 30 天消耗', 'Today, 7-day, and 30-day token summaries')}
              onPress={() => nav.open({ name: 'usage' })}
            />
            <Row
              testID="settings-receipts-row"
              inset={false}
              icon="send"
              title={kit.t('发送回执与队列', 'Delivery Receipts')}
              subtitle={kit.t('排查未确认、排队中或被拒的离线指令', 'Inspect queued, unknown, or rejected commands')}
              right={
                pendingReceipts() > 0 ? (
                  <Badge label={String(pendingReceipts())} tone="warning" />
                ) : undefined
              }
              onPress={() => nav.open({ name: 'receipts' })}
            />
            <Row
              testID="settings-notifications-row"
              inset={false}
              icon="bell"
              title={kit.t('通知设置', 'Notifications')}
              subtitle={kit.t('查看本机与各电脑的通知状态', 'Manage alerts and notification permissions')}
              onPress={() => nav.open({ name: 'notifications' })}
            />
            <Row
              testID="settings-copy-diag-row"
              inset={false}
              icon="copy"
              title={kit.t('复制脱敏诊断报告', 'Copy Sanitized Diagnostics')}
              subtitle={kit.t('不包含密钥、令牌或聊天内容', 'Redacts URLs and excludes secrets & chat content')}
              onPress={() => void handleCopyDiag()}
            />
            <Row
              testID="settings-preview-diag-row"
              inset={false}
              hideBorder
              icon="eye"
              title={kit.t('预览诊断报告', 'Preview Diagnostics Report')}
              onPress={handlePreviewDiag}
            />
          </SurfaceCard>
        </View>

        {/* Kivio Link Account Sign-out */}
        <If when={account()}>
          {(acc) => (
            <View style={{ paddingHorizontal: 20, marginTop: 18, gap: 10 }}>
              <SurfaceCard padded style={{ gap: 10 }}>
                <View style={{ gap: 2 }}>
                  <Txt kind="meta" color={p().muted}>
                    {kit.t('当前 Kivio Link 账号', 'Signed in to Kivio Link')}
                  </Txt>
                  <Txt kind="label" weight="600">
                    {acc().email}
                  </Txt>
                  <Txt kind="meta" color={p().muted}>
                    {acc().relay}
                  </Txt>
                </View>
                <KivioButton
                  testID="settings-signout-btn"
                  label={kit.t('退出 Kivio Link 登录', 'Sign out of Kivio Link')}
                  variant="danger"
                  busy={signingOut()}
                  fullWidth
                  onPress={() => void handleSignOut()}
                />
              </SurfaceCard>
            </View>
          )}
        </If>
      </Scroll>

      {/* Diagnostics Preview Dialog */}
      <KivioDialog
        testID="diagnostics-dialog"
        open={diagOpen()}
        onClose={() => diagOpen.set(false)}
        title={kit.t('脱敏诊断报告', 'Sanitized Diagnostics')}
        description={kit.t('所有凭证、令牌和对话正文均已排除。', 'All tokens, secrets, and message contents are excluded.')}
        maxWidth={560}
        footer={
          <View class="flex-row gap-2">
            <KivioButton
              label={kit.t('关闭', 'Close')}
              variant="secondary"
              size="sm"
              onPress={() => diagOpen.set(false)}
            />
            <KivioButton
              label={kit.t('复制全文', 'Copy Report')}
              icon="copy"
              variant="primary"
              size="sm"
              onPress={() => {
                void Clipboard.writeText(diagReport())
                  .then(() => {
                    kit.feedback('confirm')
                    kit.notice(kit.t('已复制诊断报告', 'Diagnostics copied'), 'success')
                    diagOpen.set(false)
                  })
                  .catch(() => kit.notice(kit.t('复制失败', 'Copy failed'), 'danger'))
              }}
            />
          </View>
        }
      >
        <Scroll
          style={{
            maxHeight: 340,
            borderRadius: 12,
            backgroundColor: p().surface,
            borderWidth: 1,
            borderColor: p().border,
          }}
          contentStyle={{ padding: 12 }}
        >
          <Txt kind="mono" selectable style={{ fontSize: 11.5, lineHeight: 17 }}>
            {diagReport()}
          </Txt>
        </Scroll>
      </KivioDialog>
    </View>
  )
}

// ─── DeviceDetailsScreen ──────────────────────────────────────────────────────

export interface DeviceDetailsScreenProps {
  hostId: string
}

export function DeviceDetailsScreen(props: DeviceDetailsScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const host = computed<Host | undefined>(() =>
    hosts().find((h) => h.key === props.hostId) ?? routes().find((h) => h.key === props.hostId),
  )
  const peerRoutes = computed<Host[]>(() => {
    const h = host()
    if (!h) return []
    return routes().filter((r) => sameDevice(r, h))
  })
  const envIds = computed(() => allHostEnvIds(hosts()))

  const verificationCode = signal<string | null>(null)
  const busyAction = signal<'retry' | 'remove' | 'revoke' | null>(null)

  effect(() => {
    const h = host()
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      verificationCode.set(null)
      if (!h) return
      void getTransport()
        .verificationCode?.(h.key)
        .then((code) => {
          if (!cancelled) verificationCode.set(code)
        })
        .catch(() => {})
    })
  })

  const handleRetry = async () => {
    const h = host()
    if (!h) return
    busyAction.set('retry')
    try {
      await mobile.retry(h.key)
      kit.feedback('confirm')
      kit.notice(kit.t('正在重新连接…', 'Reconnecting…'), 'info')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      busyAction.set(null)
    }
  }

  const handleRemove = async (revoke: boolean) => {
    const h = host()
    if (!h) return
    const ok = await confirmDestructive({
      title: revoke
        ? kit.t(`撤销「${h.label}」的授权？`, `Revoke access to "${h.label}"?`)
        : kit.t(`移除「${h.label}」？`, `Remove "${h.label}"?`),
      description: revoke
        ? kit.t(
            '将通知电脑端吊销此手机的访问凭证，并清除本地缓存数据。',
            'Revokes this phone on the computer and removes all locally cached data.',
          )
        : kit.t('仅从此手机移除该连接及本地缓存。', 'Removes this route and its local cache from this device.'),
      confirmLabel: revoke ? kit.t('撤销并移除', 'Revoke & Remove') : kit.t('移除', 'Remove'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    busyAction.set(revoke ? 'revoke' : 'remove')
    try {
      await mobile.remove(h.key, revoke)
      kit.feedback('confirm')
      kit.notice(
        revoke ? kit.t('已撤销设备授权', 'Authorization revoked') : kit.t('已移除设备', 'Device removed'),
        'info',
      )
      nav.back()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      busyAction.set(null)
    }
  }

  return (
    <View testID="device-details-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={host()?.label ?? kit.t('设备详情', 'Device Details')}
        onBack={() => nav.back()}
      />
      <If
        when={host()}
        else={
          <EmptyState
            icon="laptop"
            title={kit.t('找不到该电脑', 'Computer not found')}
            primaryLabel={kit.t('返回', 'Go back')}
            onPrimary={() => nav.back()}
          />
        }
      >
        {(h) => (
          <Scroll
            style={{ flex: 1 }}
            contentStyle={{
              paddingHorizontal: 20 + extraPad(),
              paddingTop: 12,
              paddingBottom: 40,
              gap: 16,
            }}
          >
            {/* Identity Card */}
            <SurfaceCard padded style={{ gap: 14 }}>
              <View class="flex-row items-center gap-3">
                <DeviceEmblem
                  environmentId={h().environmentId}
                  allIds={envIds()}
                  online={h().status === 'online'}
                  size={44}
                />
                <View style={{ flex: 1, gap: 4 }}>
                  <Txt kind="title">{h().label}</Txt>
                  <Txt kind="meta" color={p().secondary}>
                    {joinMeta(h().machine || h().os, h().serverVersion ? `v${h().serverVersion}` : undefined)}
                  </Txt>
                </View>
                <ConnectionStatus status={h().status} />
              </View>

              <If when={Boolean(h().error)}>
                <View style={{ padding: 10, borderRadius: 12, backgroundColor: p().dangerSoft }}>
                  <Txt kind="meta" color={p().danger}>
                    {h().error}
                  </Txt>
                </View>
              </If>

              <View style={{ gap: 8, paddingTop: 8, borderTopWidth: 1, borderColor: p().border }}>
                <View class="flex-row justify-between">
                  <Txt kind="meta">{kit.t('连接方式', 'Route')}</Txt>
                  <Txt kind="meta" color={p().text} weight="500">
                    {h().kind === 'link' ? 'Kivio Link' : kit.t('HTTPS 直连', 'Direct HTTPS')}
                  </Txt>
                </View>
                <If when={Boolean(h().lastSync)}>
                  <View class="flex-row justify-between">
                    <Txt kind="meta">{kit.t('上次同步', 'Last sync')}</Txt>
                    <Txt kind="meta" color={p().text}>
                      {formatRelativeTime(h().lastSync, kit.locale() === 'zh')}
                    </Txt>
                  </View>
                </If>
                <If when={Boolean(h().hostKeyId)}>
                  <View style={{ gap: 2 }}>
                    <Txt kind="meta">{kit.t('主机公钥指纹', 'Pinned Host Key')}</Txt>
                    <Txt kind="mono" color={p().secondary} selectable numberOfLines={1}>
                      {h().hostKeyId}
                    </Txt>
                  </View>
                </If>
                <If when={Boolean(verificationCode())}>
                  <View
                    class="flex-row items-center justify-between"
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      backgroundColor: p().surface,
                      marginTop: 4,
                    }}
                  >
                    <View style={{ gap: 2 }}>
                      <Txt kind="meta">{kit.t('本机验证码', 'Device verification code')}</Txt>
                      <Txt kind="mono" weight="700" color={p().text} selectable>
                        {verificationCode()}
                      </Txt>
                    </View>
                    <IconButton
                      icon="copy"
                      label={kit.t('复制验证码', 'Copy verification code')}
                      compact
                      onPress={() => {
                        const code = verificationCode()
                        if (!code) return
                        void Clipboard.writeText(code)
                          .then(() => {
                            kit.feedback('confirm')
                            kit.notice(kit.t('已复制验证码', 'Verification code copied'), 'success')
                          })
                          .catch(() => {})
                      }}
                    />
                  </View>
                </If>
              </View>
            </SurfaceCard>

            {/* Route Switcher when multiple routes exist for same computer */}
            <If when={peerRoutes().length > 1}>
              <SurfaceCard style={{ paddingBottom: 4 }}>
                <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 }}>
                  <Txt kind="title">{kit.t('连接线路切换', 'Connection Routes')}</Txt>
                  <Txt kind="meta" color={p().muted}>
                    {kit.t('同一台电脑有多个可用线路，点击切换优先线路', 'Switch the active route for this computer')}
                  </Txt>
                </View>
                <Each of={peerRoutes()} key={(r) => r.key}>
                  {(route, idx) => {
                    const isActive = () => hosts().some((active) => active.key === route().key)
                    return (
                      <Row
                        inset={false}
                        hideBorder={idx() === peerRoutes().length - 1}
                        icon={route().kind === 'link' ? 'link' : 'wifi'}
                        iconColor={isActive() ? p().accent : p().muted}
                        selected={isActive()}
                        title={
                          route().kind === 'link'
                            ? kit.t('Kivio Link 中继', 'Kivio Link Relay')
                            : kit.t('HTTPS 直连', 'Direct HTTPS')
                        }
                        subtitle={route().base}
                        right={
                          <View class="flex-row items-center gap-2">
                            <ConnectionStatus status={route().status} compact />
                            <If when={isActive()}>
                              <Badge label={kit.t('当前', 'Active')} tone="accent" />
                            </If>
                          </View>
                        }
                        onPress={() => {
                          if (isActive()) return
                          try {
                            mobile.selectRoute(route().key)
                            kit.feedback('confirm')
                            kit.notice(kit.t('已切换连接线路', 'Switched route'), 'success')
                          } catch (err) {
                            kit.notice(formatHostError(err, kit.t), 'warning')
                          }
                        }}
                      />
                    )
                  }}
                </Each>
              </SurfaceCard>
            </If>

            {/* Actions */}
            <SurfaceCard padded style={{ gap: 10 }}>
              <KivioButton
                testID="device-retry-btn"
                label={kit.t('重新连接 / 刷新同步', 'Retry / Refresh')}
                icon="refresh"
                variant="secondary"
                busy={busyAction() === 'retry'}
                fullWidth
                onPress={() => void handleRetry()}
              />
              <KivioButton
                testID="device-remove-btn"
                label={kit.t('仅从此手机移除', 'Remove from this device')}
                variant="secondary"
                busy={busyAction() === 'remove'}
                fullWidth
                onPress={() => void handleRemove(false)}
              />
              <KivioButton
                testID="device-revoke-btn"
                label={kit.t('撤销授权并移除', 'Revoke Authorization')}
                icon="trash"
                variant="danger"
                busy={busyAction() === 'revoke'}
                fullWidth
                onPress={() => void handleRemove(true)}
              />
            </SurfaceCard>
          </Scroll>
        )}
      </If>
    </View>
  )
}

// ─── ProxyScreen ──────────────────────────────────────────────────────────────

const PROXY_MODES: readonly NetworkProxyMode[] = ['system', 'none', 'custom']

export function ProxyScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const mode = signal<NetworkProxyMode>('system')
  const url = signal('')
  const bypass = signal('')
  const saving = signal(false)
  const testing = signal(false)
  const testResult = signal<string | null>(null)
  const errorText = signal<string | null>(null)

  effect(() => {
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      void getNetworkProxy()
        .then((cfg) => {
          if (cancelled) return
          mode.set(cfg.mode)
          url.set(cfg.url)
          bypass.set(cfg.bypass)
        })
        .catch(() => {})
    })
  })

  const currentConfig = (): NetworkProxyConfig => ({
    mode: mode(),
    url: url().trim(),
    bypass: bypass().trim(),
  })

  const validate = (): boolean => {
    if (mode() === 'custom' && !isProxyAddressValid(url().trim())) {
      errorText.set(
        kit.t(
          '代理地址格式无效，支持 http://、https://、socks5://、socks5h://',
          'Invalid proxy URL. Supports http://, https://, socks5://, socks5h://',
        ),
      )
      return false
    }
    errorText.set(null)
    return true
  }

  const handleSave = async () => {
    if (!validate()) return
    saving.set(true)
    try {
      await setNetworkProxy(currentConfig())
      kit.feedback('confirm')
      kit.notice(kit.t('代理设置已保存', 'Proxy settings saved'), 'success')
      nav.back()
    } catch (err) {
      errorText.set(formatHostError(err, kit.t))
      kit.feedback('error')
    } finally {
      saving.set(false)
    }
  }

  const handleTest = async () => {
    if (!validate()) return
    testing.set(true)
    testResult.set(null)
    try {
      const res = await testNetworkProxy(currentConfig(), defaultLink, 'link')
      testResult.set(kit.t(`连接成功 · 延迟 ${res.latencyMs} ms`, `Connected · ${res.latencyMs} ms`))
      kit.feedback('confirm')
    } catch (err) {
      errorText.set(formatHostError(err, kit.t))
      kit.feedback('error')
    } finally {
      testing.set(false)
    }
  }

  return (
    <View testID="proxy-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('网络代理', 'Network Proxy')} onBack={() => nav.back()} />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 12,
          paddingBottom: 36,
          gap: 16,
        }}
      >
        <SurfaceCard padded style={{ gap: 14 }}>
          <Segments
            testID="proxy-mode-segments"
            noMargin
            items={[
              kit.t('系统代理', 'System'),
              kit.t('不使用', 'None'),
              kit.t('自定义', 'Custom'),
            ]}
            index={Math.max(0, PROXY_MODES.indexOf(mode()))}
            onChange={(i) => {
              const next = PROXY_MODES[i]
              if (next) mode.set(next)
              errorText.set(null)
              testResult.set(null)
            }}
          />

          <If when={mode() === 'custom'}>
            <Field
              testID="proxy-url-input"
              label={kit.t('代理服务器地址', 'Proxy URL')}
              value={url()}
              onChange={(v) => url.set(v)}
              placeholder="http://127.0.0.1:7890"
              helper={kit.t('支持 http / https / socks5 / socks5h，可带认证信息', 'Supports http, https, socks5, socks5h with optional auth')}
            />
            <Field
              testID="proxy-bypass-input"
              label={kit.t('绕过规则（可选）', 'Bypass rules (optional)')}
              value={bypass()}
              onChange={(v) => bypass.set(v)}
              placeholder="*.local, 10.0.0.0/8, 192.168.0.0/16"
              multiline
              helper={kit.t('逗号或空格分隔，回环地址始终自动绕过', 'Comma or space separated. Loopback addresses always bypass.')}
            />
          </If>

          <If when={Boolean(errorText())}>
            <Txt kind="meta" color={p().danger}>
              {errorText()}
            </Txt>
          </If>

          <If when={Boolean(testResult())}>
            <Badge label={testResult()!} tone="success" dot />
          </If>

          <View class="flex-row gap-2">
            <View style={{ flex: 1 }}>
              <KivioButton
                testID="proxy-test-btn"
                label={kit.t('测试延迟', 'Test Latency')}
                variant="secondary"
                busy={testing()}
                fullWidth
                onPress={() => void handleTest()}
              />
            </View>
            <View style={{ flex: 1 }}>
              <KivioButton
                testID="proxy-save-btn"
                label={kit.t('保存', 'Save')}
                variant="primary"
                busy={saving()}
                fullWidth
                onPress={() => void handleSave()}
              />
            </View>
          </View>
        </SurfaceCard>
      </Scroll>
    </View>
  )
}

// ─── UsageScreen ──────────────────────────────────────────────────────────────

const USAGE_RANGES = ['today', '7d', '30d'] as const

function HostUsageCard(props: { host: Host; range: (typeof USAGE_RANGES)[number]; allIds: readonly string[] }) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'

  const loading = signal(false)
  const data = signal<Usage | null>(null)
  const errText = signal<string | null>(null)

  const available = () => props.host.status === 'online' && props.host.full

  const load = async () => {
    if (!available()) return
    loading.set(true)
    errText.set(null)
    try {
      const u = await mobile.usage(props.host.key, props.range)
      data.set(u)
    } catch (err) {
      errText.set(formatHostError(err, kit.t))
    } finally {
      loading.set(false)
    }
  }

  effect(() => {
    void props.host.key
    void props.range
    void props.host.status
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (!cancelled) void load()
    })
  })

  const fmt = (n: number) => n.toLocaleString(zh() ? 'zh-CN' : 'en-US')

  return (
    <SurfaceCard style={{ marginTop: 12 }}>
      <Row
        inset={false}
        leading={<DeviceEmblem environmentId={props.host.environmentId} allIds={props.allIds} online={props.host.status === 'online'} size={26} />}
        leadingWidth={26}
        title={props.host.label}
        subtitle={
          data()
            ? kit.t(`采样于 ${formatTimestamp(data()!.sampledAt, zh())}`, `Sampled ${formatTimestamp(data()!.sampledAt, zh())}`)
            : undefined
        }
        right={
          <IconButton
            icon="refresh"
            label={kit.t('刷新用量', 'Refresh usage')}
            compact
            busy={loading()}
            onPress={() => void load()}
          />
        }
        onPress={() => nav.open({ name: 'device', hostId: props.host.key })}
      />
      <If
        when={available()}
        else={
          <View style={{ padding: 16 }}>
            <Txt kind="meta" color={p().muted}>
              {props.host.status === 'online'
                ? kit.t('当前授权未开启用量统计权限。', 'Usage stats unavailable for this authorization.')
                : kit.t('电脑离线，连接后可查看用量统计。', 'Computer is offline.')}
            </Txt>
          </View>
        }
      >
        <If when={Boolean(errText())}>
          <View style={{ padding: 16 }}>
            <Txt kind="meta" color={p().danger}>
              {errText()}
            </Txt>
          </View>
        </If>
        <If when={loading() && !data()}>
          <LoadingView label={kit.t('正在统计用量…', 'Loading usage…')} />
        </If>
        <If when={data()}>
          {(u) => {
            const totalIO = () => Math.max(1, u().inputTokens + u().outputTokens)
            const inPct = () => Math.round((u().inputTokens / totalIO()) * 100)
            return (
              <View style={{ padding: 16, gap: 14 }}>
                <View style={{ gap: 2 }}>
                  <Txt kind="meta">{kit.t('Token 总量', 'Total tokens')}</Txt>
                  <Txt kind="headline" selectable style={{ fontSize: 26, lineHeight: 32 }}>
                    {fmt(u().totalTokens)}
                  </Txt>
                </View>

                <If when={u().inputTokens + u().outputTokens > 0}>
                  <View style={{ gap: 6 }}>
                    <View
                      style={{
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: p().surface,
                        flexDirection: 'row',
                        overflow: 'hidden',
                      }}
                    >
                      <View style={{ flex: Math.max(2, inPct()), backgroundColor: p().sky }} />
                      <View style={{ flex: Math.max(2, 100 - inPct()), backgroundColor: p().indigo }} />
                    </View>
                    <View class="flex-row justify-between">
                      <Txt kind="meta" color={p().sky}>
                        {kit.t(`输入 ${inPct()}% (${formatTokenCount(u().inputTokens)})`, `Input ${inPct()}% (${formatTokenCount(u().inputTokens)})`)}
                      </Txt>
                      <Txt kind="meta" color={p().indigo}>
                        {kit.t(`输出 ${100 - inPct()}% (${formatTokenCount(u().outputTokens)})`, `Output ${100 - inPct()}% (${formatTokenCount(u().outputTokens)})`)}
                      </Txt>
                    </View>
                  </View>
                </If>

                <View
                  class="flex-row"
                  style={{
                    flexWrap: 'wrap',
                    rowGap: 12,
                    columnGap: 16,
                    paddingTop: 12,
                    borderTopWidth: 1,
                    borderColor: p().border,
                  }}
                >
                  <View style={{ minWidth: 110, flex: 1 }}>
                    <Txt kind="meta">{kit.t('输入 Token', 'Input tokens')}</Txt>
                    <Txt kind="label" weight="600">{fmt(u().inputTokens)}</Txt>
                  </View>
                  <View style={{ minWidth: 110, flex: 1 }}>
                    <Txt kind="meta">{kit.t('输出 Token', 'Output tokens')}</Txt>
                    <Txt kind="label" weight="600">{fmt(u().outputTokens)}</Txt>
                  </View>
                  <View style={{ minWidth: 110, flex: 1 }}>
                    <Txt kind="meta">{kit.t('请求次数', 'Requests')}</Txt>
                    <Txt kind="label" weight="600">{fmt(u().totalRequests)}</Txt>
                  </View>
                  <View style={{ minWidth: 110, flex: 1 }}>
                    <Txt kind="meta">{kit.t('失败次数', 'Failed')}</Txt>
                    <Txt kind="label" weight="600" color={u().failedRequests > 0 ? p().danger : p().text}>
                      {fmt(u().failedRequests)}
                    </Txt>
                  </View>
                </View>
              </View>
            )
          }}
        </If>
      </If>
    </SurfaceCard>
  )
}

export function UsageScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()
  const rangeIdx = signal(0)
  const envIds = computed(() => allHostEnvIds(hosts()))

  return (
    <View testID="usage-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('模型用量', 'Token Usage')} onBack={() => nav.back()} />
      <View style={{ paddingHorizontal: extraPad(), paddingTop: 4 }}>
        <Segments
          testID="usage-range-segments"
          items={[kit.t('今天', 'Today'), kit.t('近 7 天', '7 days'), kit.t('近 30 天', '30 days')]}
          index={rangeIdx()}
          onChange={(i) => rangeIdx.set(i)}
        />
      </View>
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingBottom: 36,
        }}
      >
        <If
          when={hosts().length > 0}
          else={
            <EmptyState
              icon="sliders"
              title={kit.t('连接电脑后查看用量', 'Connect a computer to view usage')}
            />
          }
        >
          <Txt kind="meta" style={{ paddingTop: 10 }}>
            {kit.t('各台电脑按当地时间汇总展示 Token 消耗。', 'Each computer reports aggregated token usage in its local time zone.')}
          </Txt>
          <Each of={hosts()} key={(h) => h.key}>
            {(h) => <HostUsageCard host={h()} range={USAGE_RANGES[rangeIdx()] ?? 'today'} allIds={envIds()} />}
          </Each>
        </If>
      </Scroll>
    </View>
  )
}

// ─── ReceiptsScreen (Outbox Delivery Recovery) ────────────────────────────────

export function ReceiptsScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()
  const zh = () => kit.locale() === 'zh'
  const envIds = computed(() => allHostEnvIds(hosts()))
  const busyId = signal<string | null>(null)

  const allDeliveries = computed(() =>
    hosts()
      .flatMap((host) =>
        host.deliveries.map((delivery) => ({
          key: `${host.key}::${delivery.id}`,
          host,
          delivery,
        })),
      )
      .sort((a, b) => b.delivery.createdAt - a.delivery.createdAt),
  )

  const stateBadge = (state: Delivery['state']): { label: string; tone: 'warning' | 'danger' | 'sky' | 'success' | 'neutral' } => {
    switch (state) {
      case 'queued':
        return { label: kit.t('排队中', 'Queued'), tone: 'neutral' }
      case 'sending':
        return { label: kit.t('发送中', 'Sending'), tone: 'sky' }
      case 'paused':
        return { label: kit.t('已暂停', 'Paused'), tone: 'warning' }
      case 'unknown':
        return { label: kit.t('待核对', 'Unknown'), tone: 'warning' }
      case 'rejected':
        return { label: kit.t('已拒绝', 'Rejected'), tone: 'danger' }
      case 'accepted':
        return { label: kit.t('已送达', 'Delivered'), tone: 'success' }
    }
  }

  return (
    <View testID="receipts-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('发送回执与队列', 'Delivery Receipts')} onBack={() => nav.back()} />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 12,
          paddingBottom: 36,
          gap: 12,
        }}
      >
        <If
          when={allDeliveries().length > 0}
          else={
            <EmptyState
              icon="checkCircle"
              title={kit.t('没有待处理的发送回执', 'No pending delivery receipts')}
              body={kit.t('所有指令均已确认送达。', 'All outgoing commands have been confirmed.')}
            />
          }
        >
          <Each of={allDeliveries()} key={(entry) => entry.key}>
            {(entry) => {
              const d = () => entry().delivery
              const h = () => entry().host
              const badge = () => stateBadge(d().state)
              return (
                <SurfaceCard padded style={{ gap: 10 }}>
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-2 flex-1">
                      <DeviceEmblem environmentId={h().environmentId} allIds={envIds()} size={22} />
                      <Txt kind="label" weight="600" numberOfLines={1} style={{ flex: 1 }}>
                        {d().command}
                      </Txt>
                    </View>
                    <Badge label={badge().label} tone={badge().tone} dot={d().state === 'unknown' || d().state === 'sending'} />
                  </View>
                  <If when={Boolean(d().text)}>
                    <Txt kind="body" color={p().secondary} numberOfLines={3}>
                      {d().text}
                    </Txt>
                  </If>
                  <If when={Boolean(d().error)}>
                    <Txt kind="meta" color={p().danger}>
                      {d().error}
                    </Txt>
                  </If>
                  <Txt kind="meta" color={p().muted}>
                    {joinMeta(h().label, formatTimestamp(d().createdAt, zh()))}
                  </Txt>
                  <View class="flex-row items-center gap-2" style={{ flexWrap: 'wrap' }}>
                    <If when={d().state === 'unknown' || d().state === 'paused'}>
                      <KivioButton
                        label={kit.t('核对状态', 'Reconcile')}
                        variant="primary"
                        size="sm"
                        busy={busyId() === entry().key}
                        onPress={async () => {
                          busyId.set(entry().key)
                          try {
                            await mobile.reconcile(h().key, d().id)
                            kit.notice(kit.t('已向电脑核对执行状态', 'Reconciled with computer'), 'success')
                          } catch (err) {
                            kit.notice(formatHostError(err, kit.t), 'danger')
                          } finally {
                            busyId.set(null)
                          }
                        }}
                      />
                    </If>
                    <If when={Boolean(d().text) && d().state !== 'accepted'}>
                      <KivioButton
                        label={kit.t('退回草稿', 'Restore to draft')}
                        variant="secondary"
                        size="sm"
                        onPress={async () => {
                          try {
                            await mobile.cancel(h().key, d().id, true)
                            kit.notice(kit.t('已退回输入框草稿', 'Restored to draft'), 'info')
                          } catch (err) {
                            kit.notice(formatHostError(err, kit.t), 'danger')
                          }
                        }}
                      />
                    </If>
                    <If when={d().state !== 'accepted'}>
                      <KivioButton
                        label={kit.t('取消', 'Cancel')}
                        variant="danger"
                        size="sm"
                        onPress={async () => {
                          try {
                            await mobile.cancel(h().key, d().id, false)
                            kit.notice(kit.t('已取消该发送记录', 'Delivery cancelled'), 'info')
                          } catch (err) {
                            kit.notice(formatHostError(err, kit.t), 'danger')
                          }
                        }}
                      />
                    </If>
                    <If when={Boolean(d().conversationId && !d().conversationId.startsWith('new:'))}>
                      <KivioButton
                        label={kit.t('打开对话', 'Open chat')}
                        variant="plain"
                        size="sm"
                        onPress={() => nav.openChat(h().key, d().conversationId)}
                      />
                    </If>
                  </View>
                </SurfaceCard>
              )
            }}
          </Each>
        </If>
      </Scroll>
    </View>
  )
}

// ─── NotificationsScreen ──────────────────────────────────────────────────────

export function NotificationsScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()
  const perm = signal<string>('unknown')
  const envIds = computed(() => allHostEnvIds(hosts()))

  const checkPerm = async () => {
    try {
      const status = await Notifications.permission()
      perm.set(String(status))
    } catch {
      perm.set('unavailable')
    }
  }

  effect(() => {
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (!cancelled) void checkPerm()
    })
  })

  return (
    <View testID="notifications-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('通知设置', 'Notifications')} onBack={() => nav.back()} />
      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 12,
          paddingBottom: 36,
          gap: 16,
        }}
      >
        <SurfaceCard padded style={{ gap: 12 }}>
          <View class="flex-row items-center justify-between">
            <Txt kind="title">{kit.t('本机通知权限', 'Device Notifications')}</Txt>
            <Badge
              label={
                perm() === 'granted'
                  ? kit.t('已开启', 'Granted')
                  : perm() === 'denied'
                    ? kit.t('已拒绝', 'Denied')
                    : kit.t('未开启', 'Not set')
              }
              tone={perm() === 'granted' ? 'success' : 'warning'}
            />
          </View>
          <Txt kind="meta" color={p().secondary}>
            {kit.t(
              '开启通知后，当 Agent 需要你的审批或长时间任务完成时可及时收到提醒。',
              'Enable notifications to be alerted when an agent needs your approval or finishes a long run.',
            )}
          </Txt>
          <View class="flex-row gap-2">
            <KivioButton
              label={kit.t('请求权限', 'Request permission')}
              variant="primary"
              size="sm"
              onPress={async () => {
                try {
                  const res = await Notifications.requestPermission()
                  perm.set(String(res))
                  kit.notice(kit.t('已更新通知权限状态', 'Notification permission updated'), 'info')
                } catch {
                  kit.notice(kit.t('当前平台不支持系统通知权限请求', 'Notifications unavailable on this platform'), 'warning')
                }
              }}
            />
            <KivioButton
              label={kit.t('系统设置', 'System settings')}
              variant="secondary"
              size="sm"
              onPress={async () => {
                try {
                  if (await AppSettings.available()) {
                    await AppSettings.open()
                  } else {
                    kit.notice(kit.t('请在系统设置中管理通知', 'Manage notifications in system settings'), 'info')
                  }
                } catch {
                  kit.notice(kit.t('无法打开系统设置', 'Could not open settings'), 'warning')
                }
              }}
            />
          </View>
        </SurfaceCard>

        <If when={hosts().length > 0}>
          <SurfaceCard>
            <Each of={hosts()} key={(h) => h.key}>
              {(h, idx) => (
                <Row
                  inset={false}
                  hideBorder={idx() === hosts().length - 1}
                  leading={<DeviceEmblem environmentId={h().environmentId} allIds={envIds()} online={h().status === 'online'} size={26} />}
                  leadingWidth={26}
                  title={h().label}
                  subtitle={
                    h().notificationsEnabled
                      ? kit.t('电脑端已启用提醒', 'Alerts enabled on computer')
                      : kit.t('电脑端未开启推送提醒', 'Alerts off on computer')
                  }
                  right={
                    <Badge
                      label={h().notificationsEnabled ? kit.t('已开启', 'On') : kit.t('关闭', 'Off')}
                      tone={h().notificationsEnabled ? 'success' : 'neutral'}
                    />
                  }
                  onPress={() => nav.open({ name: 'device', hostId: h().key })}
                />
              )}
            </Each>
          </SurfaceCard>
        </If>
      </Scroll>
    </View>
  )
}
