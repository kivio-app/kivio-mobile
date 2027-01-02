import { corners } from './corners'
import { transport } from '../../modules/kivio-transport'
import { useEffect, useRef, useState } from 'react'
import { Animated, Platform, StyleSheet, View, useWindowDimensions } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { Check, Copy, QrCode, RefreshCw, ScanText, ShieldCheck } from 'lucide-react-native'
import { mobile } from '../core'
import { Demo } from './demo'
import { phone } from '../../modules/kivio-agent'
import { PhoneAgentButton } from './phoneAgent'
import { DevicesArt } from './devicesArt'
import { useConnectionRefresh, useDiscovering } from './firstConnection'
import { linkNotice, linkSetup } from './linkStatus'
import { ShimmerLabel, ThinkingOrb, useMotionActive } from './chatLoading'
import { ConnectionStatus, machine, stamp, useAction, useDirectory, useFlow } from './flow'
import { Button, EASE_OUT, Row, Sheet, SurfaceCard, Txt, styles, useKit } from './kit'

export function CopyCodeButton({ code }: { code: string }) {
  const { t, notice, feedback, reduceMotion } = useKit()
  const [copied, setCopied] = useState(false)
  const pop = useRef(new Animated.Value(1)).current
  useEffect(() => {
    setCopied(false)
  }, [code])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Animated.View style={{ transform: [{ scale: pop }] }}>
      <Button
        variant="secondary"
        selected={copied ? true : undefined}
        icon={copied ? Check : Copy}
        label={copied ? t('已复制验证码', 'Code copied') : t('复制验证码', 'Copy code')}
        onPress={() =>
          Clipboard.setStringAsync(code)
            .then(() => {
              feedback('confirm')
              setCopied(true)
              if (!reduceMotion) {
                pop.setValue(0.96)
                Animated.timing(pop, {
                  toValue: 1,
                  duration: 150,
                  easing: EASE_OUT,
                  useNativeDriver: true,
                  isInteraction: false,
                }).start()
              }
              notice(t('已复制验证码', 'Code copied'))
            })
            .catch(() => notice(t('复制失败', 'Could not copy')))
        }
      />
    </Animated.View>
  )
}

function ComputerGuide({
  close,
  next,
  signedIn,
}: {
  close: () => void
  next: () => void
  signedIn: boolean
}) {
  const { c, t } = useKit()
  const restore = useRef(true)
  const steps = [
    [
      t('开启电脑端访问', 'Enable remote access'),
      t(
        '打开电脑端「设置 → 远程访问 → Kivio Link」，先登录账号，再开启「允许远程访问本机」。',
        'On the computer, open Settings → Remote Access → Kivio Link. Sign in first, then turn on “Allow remote access to this device”. ',
      ) + linkSetup(t),
    ],
    [
      t('在手机上找到电脑', 'Find your computer'),
      signedIn
        ? t(
            '确认两边登录的是同一账号，然后在手机上刷新设备。',
            'Check that both devices use the same account, then refresh the list on your phone.',
          )
        : t(
            '在手机上登录同一账号，已开启访问的电脑会自动出现。',
            'Sign in with the same account on your phone. Your computers will appear automatically.',
          ),
    ],
    [
      t('核对并批准', 'Verify the phone'),
      t(
        '如果手机显示验证码，请在电脑上核对。两边一致时，再点「批准设备」。',
        'If your phone shows a code, check it on your computer. Choose Approve only if both codes match.',
      ),
    ],
  ]
  return (
    <Sheet title={t('设置远程访问', 'Set up remote access')} close={close} restoreFocus={restore}>
      <View style={{ padding: 20, gap: 18 }}>
        {steps.map(([title, detail], i) => (
          <View key={i} accessible style={[styles.row, { alignItems: 'flex-start', gap: 12 }]}>
            <View
              style={[
                styles.centered,
                {
                  width: 26,
                  height: 26,
                  borderRadius: corners.pill,
                  backgroundColor: c.surface,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.border,
                },
              ]}
            >
              <Txt kind="meta" style={{ color: c.text, fontWeight: '600' }}>
                {i + 1}
              </Txt>
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Txt kind="title">{title}</Txt>
              <Txt style={{ color: c.secondary }}>{detail}</Txt>
            </View>
          </View>
        ))}
        <Txt kind="meta" style={{ color: c.muted }}>
          {t(
            '出门前完成首次授权。远程使用时，电脑要保持唤醒、联网，应用也要保持运行。',
            'Approve your phone before leaving. Keep the computer awake and online with the app running.',
          )}
        </Txt>
        <Button
          label={signedIn ? t('刷新设备', 'Refresh devices') : t('登录并连接', 'Sign in to connect')}
          onPress={() => {
            restore.current = false
            next()
          }}
        />
      </View>
    </Sheet>
  )
}

export function ApprovalSteps({ route }: { route: string }) {
  const [value, set] = useState<{ route: string; code: string }>()
  const code = value?.route === route ? value.code : undefined
  useEffect(() => {
    let active = true
    void transport
      .verificationCode?.(route)
      .then((nextCode) => {
        if (active) set({ route, code: nextCode })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [route])
  const { c, t, notice } = useKit()
  const { fontScale, width } = useWindowDimensions()
  return (
    <View style={{ gap: 12 }}>
      {!!code && (
        <SurfaceCard style={{ padding: 16, alignItems: 'center', gap: 10 }}>
          <Txt
            kind="mono"
            selectable
            style={{
              color: c.text,
              textAlign: 'center',
              fontWeight: '600',
              fontVariant: ['tabular-nums'],
              letterSpacing: 3,
              writingDirection: 'ltr',
              lineHeight: 36,
              fontSize: Math.min(28, (width - 96) / (7 * fontScale)),
            }}
          >
            {code}
          </Txt>
          <CopyCodeButton code={code} />
        </SurfaceCard>
      )}
      <Txt style={{ color: c.secondary }}>
        {code
          ? t(
              '在电脑上打开「设置 → 远程访问 → Kivio Link」。核对两边的验证码，一致时点击「批准设备」。',
              'On your computer, open Settings → Remote Access → Kivio Link. Choose Approve only if the codes match.',
            )
          : t(
              '在电脑上打开「设置 → 远程访问 → Kivio Link」，核对这部手机的连接请求。',
              'Check the request for this phone in Settings → Remote Access → Kivio Link on your computer.',
            )}
      </Txt>
      <Txt kind="meta">
        {t('批准后手机会自动连接。', 'Your phone will connect automatically after approval.')}
      </Txt>
    </View>
  )
}

function AwaitingAccess() {
  const { hosts } = useDirectory()
  const { t, c } = useKit()
  const { open } = useFlow()
  const { run, busy } = useAction()
  const single = hosts.length === 1 ? hosts[0] : undefined
  const activeMotion = useMotionActive(Boolean(single?.status === 'approval'))
  const shieldRing = useRef(new Animated.Value(0)).current

  useEffect(() => {
    if (!activeMotion) {
      shieldRing.setValue(0)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shieldRing, {
          toValue: 1,
          duration: 1650,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(shieldRing, {
          toValue: 0,
          duration: 0,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.delay(250),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [activeMotion, shieldRing])

  if (single?.status === 'approval')
    return (
      <View style={{ gap: 16 }}>
        <View style={[styles.centered, { width: 72, height: 72, alignSelf: 'center' }]}>
          {activeMotion && (
            <Animated.View
              pointerEvents="none"
              style={{
                position: 'absolute',
                width: 58,
                height: 58,
                borderRadius: corners.card,
                borderCurve: 'continuous',
                borderWidth: 1.5,
                borderColor: c.sky,
                opacity: shieldRing.interpolate({
                  inputRange: [0, 0.25, 1],
                  outputRange: [0.15, 0.55, 0],
                }),
                transform: [
                  {
                    scale: shieldRing.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.96, 1.32],
                    }),
                  },
                ],
              }}
            />
          )}
          <View
            style={[
              styles.centered,
              {
                width: 56,
                height: 56,
                borderRadius: corners.card,
                borderCurve: 'continuous',
                backgroundColor: c.skySoft,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: c.softLine,
              },
            ]}
          >
            <ShieldCheck size={26} strokeWidth={1.75} color={c.sky} />
          </View>
        </View>
        <Txt accessibilityRole="header" kind="headline" style={{ textAlign: 'center' }}>
          {t('在电脑上批准连接', 'Approve on your computer')}
        </Txt>
        <View style={[styles.centered, { gap: 8 }]}>
          <Txt kind="title" style={{ textAlign: 'center', color: c.secondary }}>
            {single.label}
          </Txt>
          <ConnectionStatus host={single} variant="pill" />
        </View>
        <ApprovalSteps route={single.key} />
        <Button
          label={t('检查连接', 'Check connection')}
          icon={RefreshCw}
          variant="secondary"
          busy={busy}
          onPress={() => run(() => mobile.retry(single.key))}
        />
        <Button
          label={t('电脑详情', 'Computer details')}
          variant="plain"
          onPress={() => open({ name: 'device', hostId: single.key })}
        />
      </View>
    )

  const anyConnecting = hosts.some((h) => h.status === 'connecting')
  const anyOffline = hosts.some((h) => h.status === 'offline')
  return (
    <View style={{ gap: 14 }}>
      <View style={[styles.row, { gap: 9 }]}>
        {anyConnecting && <ThinkingOrb size={20} color={c.sky} />}
        <Txt accessibilityRole="header" kind="headline" style={{ flex: 1 }}>
          {hosts.some((h) => h.status === 'approval')
            ? t('选择电脑核对验证码', 'Choose a computer to verify')
            : anyConnecting ? t('正在连接电脑', 'Connecting to your computer') : t('检查电脑连接', 'Check your connection')}
        </Txt>
      </View>
      <SurfaceCard>
        {hosts.map((host, index) => (
          <Row
            key={host.key}
            inset={false}
            hideBorder={index === hosts.length - 1}
            icon={machine(host)}
            title={host.label}
            subtitle={
              host.status === 'offline' && host.lastSync
                ? t(stamp(host.lastSync) + ' 更新', 'Updated ' + stamp(host.lastSync))
                : host.lanAddress ?? host.base.replace(/^https:\/\//i, '')
            }
            right={<ConnectionStatus host={host} variant="pill" />}
            onPress={() => open({ name: 'device', hostId: host.key })}
            full
          />
        ))}
      </SurfaceCard>
      {anyOffline && (
        <Button
          variant="secondary"
          icon={RefreshCw}
          busy={busy}
          label={t('重新尝试连接', 'Retry connection')}
          onPress={() => run(() => mobile.refresh())}
        />
      )}
    </View>
  )
}

export function Welcome({ computerOnly = false }: { computerOnly?: boolean }) {
  const { c, t, reduceMotion } = useKit()
  const { open } = useFlow()
  const directory = useDirectory()
  const { hosts, account, error, linkDirectory, ignoredCount } = directory
  const { height, fontScale } = useWindowDimensions()
  const compact = height < 720 || fontScale > 1.15
  const [sheet, show] = useState<'guide' | 'demo'>()
  const { busy, run } = useAction()
  const refresh = useConnectionRefresh()
  const searching = useDiscovering()
  const close = () => show(undefined)
  const expired = error === 'LOGIN' || error === 'REVOKED'
  const signedIn = !!account && !expired

  // Choreographed first-run wave (Emil Kowalski choreography rules):
  // Lead (DevicesArt: 0ms, 12px) -> Support 1 (Narrative Copy: 55ms, 8px) -> Support 2 (Actions: 95ms, 5px).
  // Non-uniform shrinking delays (55ms -> 40ms) and diminishing travel read as one organic wave under ~315ms.
  const copyEnter = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current
  const actionsEnter = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current
  const heroVisible = !hosts.length && !(searching && !busy)
  useEffect(() => {
    if (!heroVisible) return
    if (reduceMotion) {
      copyEnter.setValue(1)
      actionsEnter.setValue(1)
      return
    }
    copyEnter.setValue(0)
    actionsEnter.setValue(0)
    const sequence = Animated.parallel([
      Animated.timing(copyEnter, {
        toValue: 1,
        duration: 240,
        delay: 55,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }),
      Animated.timing(actionsEnter, {
        toValue: 1,
        duration: 220,
        delay: 95,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }),
    ])
    sequence.start()
    return () => {
      sequence.stop()
    }
  }, [heroVisible, reduceMotion, copyEnter, actionsEnter])
  const connect = () => {
    close()
    if (signedIn) void run(() => refresh(undefined, (ignoredCount ?? 0) > 0))
    else open({ name: 'link' })
  }
  const help = signedIn
    ? t('检查电脑端设置', 'Check computer settings')
    : compact
      ? t('电脑端设置', 'Setup guide')
      : t('电脑端怎么开启？', 'Computer setup guide')
  return (
    <View
      style={{
        flexGrow: 1,
        justifyContent: 'center',
        width: '100%',
        maxWidth: 434,
        alignSelf: 'center',
        paddingHorizontal: compact ? 20 : 28,
        paddingTop: compact ? 8 : 18,
        paddingBottom: compact ? 6 : 36,
      }}
    >
      {(!!hosts.length || (searching && !busy)) && <PhoneAgentButton />}
      {hosts.length ? (
        <AwaitingAccess />
      ) : searching && !busy ? (
        <SurfaceCard style={{ padding: 28, alignItems: 'center', gap: 14 }}>
          <ThinkingOrb size={32} color={c.accent} />
          <View style={[styles.centered, { gap: 4 }]}>
            <ShimmerLabel
              text={t('正在查找电脑…', 'Finding computers…')}
              fontSize={15}
              lineHeight={21}
              color={c.secondary}
              highlightColor={c.text}
              weight="600"
            />
            <Txt kind="meta" style={{ textAlign: 'center' }} accessibilityLiveRegion="polite">
              {t('正在同步账号下的在线设备与授权信息', 'Checking online computers and access grants')}
            </Txt>
          </View>
        </SurfaceCard>
      ) : (
        <>
          {height >= 510 && fontScale < 1.6 && <DevicesArt compact={compact} />}
          <Animated.View
            style={{
              opacity: copyEnter,
              transform: [
                {
                  translateY: copyEnter.interpolate({
                    inputRange: [0, 1],
                    outputRange: [8, 0],
                  }),
                },
              ],
            }}
          >
            <Txt
              kind="headline"
              accessibilityRole="header"
              style={[
                { textAlign: 'center', marginTop: compact ? 8 : 22 },
                fontScale > 1.5 && { fontSize: 22, lineHeight: 29 },
              ]}
            >
              {expired
                ? t('重新登录', 'Sign in again')
                : signedIn
                  ? error || linkDirectory === 'offline'
                    ? t('未能刷新电脑列表', 'Couldn’t refresh computers')
                    : linkDirectory === 'ready'
                      ? t('关联电脑', 'Link your computer')
                      : t('查找电脑', 'Find your computer')
                  : phone
                    ? t('从这台手机开始', 'Start on this phone')
                    : t('连接你的电脑', 'Connect your computer')}
            </Txt>
            <Txt
              style={{ color: c.muted, textAlign: 'center', marginTop: 10, marginBottom: 4 }}
              textBreakStrategy="balanced"
            >
              {expired
                ? t(
                    '登录已过期，请重新登录电脑上使用的账号。',
                    'Your session expired. Sign in with the account you use on your computer.',
                  )
                : signedIn
                  ? linkNotice(directory, t) || t(
                      '在电脑上登录同一账号，开启远程访问后刷新。',
                      'Sign in with the same account on the computer. Enable remote access, then refresh.',
                    )
                  : error
                    ? t(
                        '读取设备失败，请检查网络后下拉刷新。',
                        'Couldn’t load devices. Check your network and pull to refresh.',
                      )
                    : phone
                      ? t(
                          '直接在手机上运行 Agent，或连接电脑继续工作。',
                          'Run an agent here or connect to your computer.',
                        )
                      : t(
                          '用手机继续对话，处理审批与查看任务进度。',
                          'Continue chats, handle approvals, and monitor tasks.',
                        )}
            </Txt>
            {signedIn && !!account.email && (
              <Txt kind="label" selectable style={{ textAlign: 'center', color: c.secondary }}>
                {account.email}
              </Txt>
            )}
            <View style={{ alignSelf: 'center', maxWidth: '100%' }}>
              <Button label={help} variant="plain" onPress={() => show('guide')} />
            </View>
          </Animated.View>
          <Animated.View
            style={{
              marginTop: compact ? 16 : 32,
              gap: compact ? 8 : 10,
              opacity: actionsEnter,
              transform: [
                {
                  translateY: actionsEnter.interpolate({
                    inputRange: [0, 1],
                    outputRange: [5, 0],
                  }),
                },
              ],
            }}
          >
            <PhoneAgentButton />
            {!computerOnly && Platform.OS === 'ios' && (
              <Button
                label={t('使用手机助手', 'Use phone assistant')}
                icon={ScanText}
                onPress={() => open({ name: 'appleTools' })}
              />
            )}
            <Button
              variant={phone || Platform.OS === 'ios' ? 'secondary' : 'primary'}
              label={signedIn ? t('刷新设备', 'Refresh devices') : t('登录并连接', 'Sign in to connect')}
              icon={signedIn ? RefreshCw : undefined}
              busy={busy}
              onPress={connect}
            />
            <Button
              label={t('扫码配对', 'Pair with QR code')}
              icon={QrCode}
              variant="secondary"
              onPress={() => open({ name: 'pair' })}
            />
            <Button label={t('先体验一下', 'Try a demo')} variant="plain" onPress={() => show('demo')} />
          </Animated.View>
        </>
      )}
      {sheet === 'guide' && <ComputerGuide signedIn={signedIn} close={close} next={connect} />}
      {sheet === 'demo' && <Demo onClose={close} onConnect={connect} />}
    </View>
  )
}
