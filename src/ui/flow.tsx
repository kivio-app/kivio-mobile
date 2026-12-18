import { routeFor } from '../core/devices'
import { retryAfterSeconds } from '../core/decode'
import React, {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import { CircleAlert, Laptop, Monitor, MonitorSmartphone, RefreshCw, Server, Smartphone } from 'lucide-react-native'
import { mobile, type Host, type Task } from '../core'
import { machineClass, makeNamedSnapshot } from './catalog'
export { source } from './catalog'
import { formatRunStatus, makeDirectorySnapshot, makeTimelineSnapshot, runTone } from './feed'
import { Button, EASE_OUT, IconButton, SurfaceCard, Txt, styles, useKit, type Translate } from './kit'
import { ShimmerLabel, SectionSkeleton, useMotionActive, type LoadingVariant } from './chatLoading'
import { DeviceEmblem } from './deviceEmblem'
import { FocusablePressable as Pressable } from './gestures'
import { formatElapsed, useAppActive, useElapsed, useScreenFocused } from './motionClock'
export { formatElapsed, useElapsed }

export type TabName = 'Home' | 'Bots' | 'Workspace' | 'Tasks' | 'Settings'
export type Target = {
  hostId: string
  conversationId?: string
  interactionId?: string
  notificationId?: string
  messageId?: string
  taskId?: string
  automation?: boolean
  runId?: string
}
type Entity = { hostId: string }
export type Page =
  | { name: 'settings' | 'link' | 'pair' | 'notifications' | 'proxy' | 'choose' | 'runs' | 'receipts' | 'usage' }
  | { name: 'feed'; section: 'inbox' | 'pending' | 'running' | 'results' }
  | ({ name: 'device' } & Entity)
  | ({ name: 'reminder'; notificationId: string } & Entity)
  | ({ name: 'bot'; id: string } & Entity)
  | ({ name: 'item'; botId: string; id: string } & Entity)
  | ({ name: 'team'; botId: string; mode: 'groups' | 'room' | 'new' | 'transfer'; id?: string } & Entity)
  | ({ name: 'new'; projectId?: string; setId?: string } & Entity)
  | ({ name: 'chat'; conversationId: string; fromEvent?: boolean } & Target)
  | ({
      name: 'tools'
      id: string
      initial?: 'files' | 'diff' | 'terminal' | 'preview' | 'output'
      diffId?: string
      initialPath?: string
      initialFolder?: string
    } & Entity)
  | ({ name: 'task'; id: string; kind: Task['kind']; runId?: string } & Entity)
type Flow = {
  selection?: Page
  open: (page: Page) => void
  replace: (page: Page) => void
  back: () => void
  root: () => void
  tab: (name: TabName) => void
  isVisible: () => boolean
}
export const FlowContext = createContext<Flow | null>(null)
export function useFlow() {
  return useContext(FlowContext)!
}
const named = makeNamedSnapshot()
const snapshot = () => named(mobile.snapshot())
const directory = makeDirectorySnapshot()
export const currentDirectory = () => directory(snapshot())
const noopSubscribe = () => () => {}
const alwaysUndefined = () => undefined
const hasMultipleHostsSnapshot = () => currentDirectory().hosts.length > 1
export const useStateView = () => useSyncExternalStore(mobile.subscribe, snapshot)
export const useDirectory = () => useSyncExternalStore(mobile.subscribe, currentDirectory)
export const useHasMultipleHosts = () => useSyncExternalStore(mobile.subscribe, hasMultipleHostsSnapshot)
export function useHost(key?: string, timeline = false) {
  const [project] = useState(makeTimelineSnapshot)
  const getSnapshot = useCallback(() => {
    const host = key ? routeFor(snapshot(), key) : undefined
    return timeline ? project(host) : host
  }, [key, timeline, project])
  return useSyncExternalStore(
    key ? mobile.subscribe : noopSubscribe,
    key ? getSnapshot : alwaysUndefined,
  )
}

export function problem(e: unknown, t: Translate) {
  const code = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
  switch (code) {
    case 'MISMATCH':
      return t('电脑身份不一致，请核对设备后重新授权。', 'Computer identity changed. Verify the device before reconnecting.')
    case 'HTTPS':
      return t(
        'HTTP 地址供浏览器使用。请改用 Kivio Link 或输入可信 HTTPS 地址。',
        'HTTP addresses are for browsers. Use Kivio Link or enter a trusted HTTPS address.',
      )
    case 'EXPIRED':
      return t('验证码已过期，请重新获取。', 'This code has expired. Request a new code.')
    case 'DENIED':
    case 'REJECTED':
      return t('电脑拒绝了请求，请检查权限或刷新。', 'Access denied. Check permissions or refresh.')
    case 'LOGIN':
    case 'REVOKED':
      return t('授权已失效，请重新连接。', 'Authorization expired. Reconnect this device.')
    case 'PAIRING':
      return t(
        '配对码无效或已过期，请在电脑上重新生成。',
        'Invalid or expired pairing code. Generate a fresh code on your computer.',
      )
    case 'UPGRADE':
      return t('版本不兼容，请更新应用和电脑端。', 'Incompatible version. Update the app and computer.')
    case 'STALE':
      return t('内容已经改变，请刷新后核对。', 'The content changed. Refresh before continuing.')
    case 'STALE_RUN':
      return t(
        '该任务已结束或不再有效，请刷新查看最新状态。',
        'This run is no longer active. Refresh for the latest status.',
      )
    case 'CONFLICT':
      return t('状态冲突，请刷新后重试。', 'Conflict detected. Refresh and try again.')
    case 'REQUEST_REJECTED':
      return t(
        '该操作先前已被拒绝，请确认后重新发起。',
        'This request was previously rejected. Review and retry.',
      )
    case 'TOO_LARGE':
      return t(
        '请求或返回内容过大，请缩小范围后重试。',
        'Request or response is too large. Try a smaller item.',
      )
    case 'CLOCK':
      return t(
        '设备时间与服务器偏差较大，请开启系统自动校时后重试。',
        'Device clock is out of sync. Enable automatic time and try again.',
      )
    case 'RATE_LIMITED': {
      const secs = retryAfterSeconds(e)
      return secs
        ? t(`请求过于频繁，请 ${secs} 秒后再试。`, `Too many requests. Try again in ${secs}s.`)
        : t('请求过于频繁，请稍后再试。', 'Too many requests. Please try again shortly.')
    }
    case 'PROXY_AUTH':
      return t(
        '代理认证失败，请检查代理账号和密码。',
        'Proxy authentication failed. Check the username and password.',
      )
    case 'NETWORK':
    case 'OFFLINE':
      return t(
        '连接失败，请检查网络、地址和证书后重试。',
        'Connection failed. Check the network, address and certificate.',
      )
    case 'INVALID':
      return t('无法识别此地址或服务端响应。', 'Invalid address or server response.')
    case '正在核对是否送达，请勿重复提交':
    case 'UNKNOWN':
      return t('正在核对是否送达，请勿重复提交。', 'Checking delivery. Avoid submitting again.')
    default:
      return t(
        '操作未完成，请检查电脑状态并刷新。',
        'Could not complete the action. Check the computer and refresh.',
      )
  }
}

export function useAction() {
  const { t, notice } = useKit()
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const run = useCallback(
    async (action: () => Promise<unknown>, onError?: (s: string) => void) => {
      if (inFlight.current || !mounted.current) return
      inFlight.current = true
      setBusy(true)
      try {
        await action()
      } catch (e) {
        if (mounted.current) (onError || notice)(problem(e, t))
      } finally {
        inFlight.current = false
        if (mounted.current) setBusy(false)
      }
    },
    [t, notice],
  )
  return { busy, run }
}

export function useLoad<T>(load: () => Promise<T>, deps: React.DependencyList, enabled = true) {
  const { t } = useKit()
  // Identity changes must synchronously hide the old result, even on the render
  // before effects run. This matters for service discovery and peer approval.
  const identity = React.useMemo(() => Symbol(), deps)
  const [result, set] = useState<{ identity: symbol; data?: T; busy: boolean; failure: string }>()
  const [seq, reload] = React.useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!enabled) return
    let active = true
    set((last) => ({
      identity,
      data: last?.identity === identity ? last.data : undefined,
      busy: true,
      failure: '',
    }))
    load()
      .then((data) => {
        if (active) set({ identity, data, busy: false, failure: '' })
      })
      .catch((e) => {
        if (active)
          set((last) => ({
            identity,
            data: last?.identity === identity ? last.data : undefined,
            busy: false,
            failure: problem(e, t),
          }))
      })
    return () => {
      active = false
    }
  }, [identity, seq, enabled])
  const current = result?.identity === identity ? result : undefined
  return {
    data: current?.data,
    busy: enabled && (current?.busy ?? true),
    failure: enabled ? current?.failure || '' : '',
    reload,
  }
}
export function Loading({
  state,
  variant = 'rows',
  label,
  inset = true,
}: {
  state: { data?: unknown; busy: boolean; failure: string; reload: () => void }
  variant?: LoadingVariant
  label?: string
  inset?: boolean
}) {
  const { t, c } = useKit()
  if (state.busy && state.data !== undefined) return null
  if (state.busy) return <SectionSkeleton variant={variant} label={label} inset={inset} />
  if (!state.failure) return null
  return (
    <View style={{ paddingHorizontal: inset ? 20 : 0, paddingVertical: 12 }}>
      <SurfaceCard
        style={{
          padding: 14,
          borderRadius: 16,
          gap: 12,
          borderColor: c.dangerSoft,
        }}
      >
        <View style={[styles.row, { alignItems: 'flex-start', gap: 10 }]}>
          <View
            style={[
              styles.centered,
              {
                width: 28,
                height: 28,
                borderRadius: 9,
                borderCurve: 'continuous',
                backgroundColor: c.dangerSoft,
                flexShrink: 0,
              },
            ]}
          >
            <CircleAlert size={15} strokeWidth={1.85} color={c.danger} />
          </View>
          <Txt
            kind="meta"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={{ color: c.danger, flex: 1, fontSize: 13.5, lineHeight: 19.5, paddingTop: 3 }}
          >
            {state.failure}
          </Txt>
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            variant="secondary"
            icon={RefreshCw}
            label={t('重新加载', 'Reload')}
            onPress={state.reload}
          />
        </View>
      </SurfaceCard>
    </View>
  )
}
export function stamp(at?: number, full = false) {
  if (!at || at <= 0) return ''
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return ''
  const hhmm = [date.getHours(), date.getMinutes()].map((v) => String(v).padStart(2, '0')).join(':')
  if (!full && date.toDateString() === new Date().toDateString()) return hhmm
  return (
    [
      date.getFullYear() !== new Date().getFullYear() ? date.getFullYear() : null,
      date.getMonth() + 1,
      date.getDate(),
    ]
      .filter(Boolean)
      .join('/') + (full ? ' ' + hhmm : '')
  )
}
export function deviceStatus(h: Host, t: Translate) {
  switch (h.status) {
    case 'mismatch':
      return t('需重新核验身份', 'Verify identity')
    case 'connecting':
      return t('正在连接', 'Connecting')
    case 'online':
      return h.writable ? t('已连接', 'Connected') : t('只读', 'Read only')
    case 'offline':
      return t('离线', 'Offline')
    case 'upgrade':
      return t('版本不兼容', 'Update required')
    case 'approval':
      return t('等待电脑确认', 'Awaiting verification')
    case 'login':
    case 'revoked':
      return t('请重新授权', 'Reconnect required')
  }
}
export function freshness(h: Host, t: Translate) {
  return h.status === 'online'
    ? ''
    : [deviceStatus(h, t), h.lastSync && t(stamp(h.lastSync) + ' 更新', 'Updated ' + stamp(h.lastSync))]
        .filter(Boolean)
        .join(' · ')
}
export const join = (...s: (string | undefined | false | null | 0)[]) => s.filter(Boolean).join(' · ')
const deviceIcons = {
  laptop: Laptop,
  desktop: Monitor,
  server: Server,
  mobile: Smartphone,
  unknown: MonitorSmartphone,
}
export function machine(host: Host) {
  return deviceIcons[machineClass(host.machine)]
}
export const HostAction = memo(function HostAction({ host, compact }: { host: Host; compact?: boolean }) {
  const multi = useHasMultipleHosts()
  return multi ? <Device host={host} compact={compact} /> : null
})
export function Device({ host, compact }: { host: Host; compact?: boolean }) {
  const { open } = useFlow(),
    { c, t, feedback } = useKit()
  const directory = useDirectory()
  const allIds = directory.hosts.map((h) => h.environmentId)
  const online = host.status === 'online'
  const label = join(host.label, deviceStatus(host, t), t('查看电脑', 'Computer details'))
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={() => {
        feedback('select')
        open({ name: 'device', hostId: host.key })
      }}
      style={({ pressed }) => [
        styles.centered,
        {
          width: compact ? 32 : 36,
          height: compact ? 32 : 36,
          borderRadius: 10,
          borderCurve: 'continuous',
          backgroundColor: pressed ? c.hover : 'transparent',
        },
      ]}
    >
      <DeviceEmblem
        environmentId={host.environmentId}
        allIds={allIds}
        online={online}
        size={compact ? 22 : 24}
      />
    </Pressable>
  )
}

function PulsingHalo({ color }: { color: string }) {
  const [halo] = useState(() => new Animated.Value(0))
  useEffect(() => {
    halo.setValue(0)
    const loop = Animated.loop(
      Animated.timing(halo, {
        toValue: 1,
        duration: 1450,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [halo])
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute',
        width: 6,
        height: 6,
        borderRadius: 3,
        backgroundColor: color,
        opacity: halo.interpolate({
          inputRange: [0, 1],
          outputRange: [0.58, 0],
        }),
        transform: [
          {
            scale: halo.interpolate({
              inputRange: [0, 1],
              outputRange: [1, 2.45],
            }),
          },
        ],
      }}
    />
  )
}

/**
 * Shared connection status indicator with breathing live halo during handshake,
 * subtle shimmer text while connecting, spring pop when transitioning online,
 * and automatic battery-saving pause when off-screen or backgrounded.
 */
export function ConnectionStatus({
  host,
  variant = 'inline',
}: {
  host: Host
  variant?: 'inline' | 'pill'
}) {
  const { c, t, reduceMotion } = useKit()
  const activePulse = host.status === 'connecting' || host.status === 'approval'
  const animatePulse = useMotionActive(activePulse)
  const [dotPop] = useState(() => new Animated.Value(1))
  const prevStatus = useRef(host.status)

  useEffect(() => {
    if (prevStatus.current !== host.status) {
      const becameOnline = host.status === 'online'
      prevStatus.current = host.status
      if (becameOnline && !reduceMotion) {
        dotPop.setValue(0.9)
        Animated.timing(dotPop, {
          toValue: 1,
          duration: 180,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }).start()
      }
    }
  }, [host.status, reduceMotion, dotPop])

  const color =
    host.status === 'online'
      ? c.success
      : activePulse
        ? c.sky
        : host.status === 'offline'
          ? c.muted
          : c.danger
  const tintBg =
    host.status === 'online'
      ? c.successSoft
      : activePulse
        ? c.skySoft
        : host.status === 'offline'
          ? c.surface
          : c.dangerSoft
  const label = deviceStatus(host, t)

  const inner = (
    <>
      <View style={[styles.centered, { width: 12, height: 12 }]}>
        {animatePulse && <PulsingHalo color={color} />}
        <Animated.View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: color,
            transform: [{ scale: dotPop }],
          }}
        />
      </View>
      {host.status === 'connecting' ? (
        <ShimmerLabel
          text={label}
          fontSize={12.5}
          lineHeight={17}
          color={color}
          highlightColor={c.text}
          weight="500"
        />
      ) : (
        <Txt kind="meta" style={{ color, fontWeight: '500', flexShrink: 1 }}>
          {label}
        </Txt>
      )}
    </>
  )

  if (variant === 'pill') {
    return (
      <View
        style={[
          styles.row,
          {
            gap: 5,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: 999,
            borderCurve: 'continuous',
            backgroundColor: tintBg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: host.status === 'offline' ? c.border : 'transparent',
          },
        ]}
      >
        {inner}
      </View>
    )
  }

  return <View style={[styles.row, { gap: 6 }]}>{inner}</View>
}

export const RunStatus = memo(function RunStatus({
  value,
  since,
  showLabel = false,
}: {
  value: string
  since?: number
  showLabel?: boolean
}) {
  const { c, zh } = useKit()
  const label = formatRunStatus(value, zh)
  const tone = runTone(value)
  const live = tone === 'accent'
  const color = live ? c.sky : c[tone]
  const elapsed = useElapsed(since, live)
  const text = live && elapsed ? (showLabel ? `${label} · ${elapsed}` : elapsed) : label
  return (
    <View style={[styles.row, { gap: 5, flexShrink: 1 }]}>
      <StatusDot color={color} live={live} />
      <Txt
        kind="meta"
        style={{ fontWeight: '500', color, flexShrink: 1, fontVariant: ['tabular-nums'] }}
      >
        {text}
      </Txt>
    </View>
  )
})

function StatusPulseHalo({ color }: { color: string }) {
  const [pulse] = useState(() => new Animated.Value(0))
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1600,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [pulse])
  return (
    <Animated.View
      style={{
        position: 'absolute',
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: color,
        opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
        transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
      }}
    />
  )
}

// Active runs breathe with a soft halo so they read as live at a glance,
// and pause cleanly when off-screen or backgrounded to save battery.
const StatusDot = memo(function StatusDot({ color, live }: { color: string; live: boolean }) {
  const { reduceMotion } = useKit()
  const wantsMotion = live && !reduceMotion
  const focused = useScreenFocused(wantsMotion)
  const appActive = useAppActive(wantsMotion)
  const animate = wantsMotion && focused && appActive
  return (
    <View style={[styles.centered, { width: 8, height: 8 }]}>
      {animate && <StatusPulseHalo color={color} />}
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color }} />
    </View>
  )
})
