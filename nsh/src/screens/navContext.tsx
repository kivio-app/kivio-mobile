import { batch, computed, context, signal, type Accessor, type JSX } from 'nsh'
import { prettifyConversationMentions, stripUserRuntimeEnvelope } from '../../packages/kivio-ai-chat'
import { errorCode } from '../core/decode'
import type { AppTab, Host, Task, Thread } from '../core/types'

export type TabName = 'Home' | 'Bots' | 'Workspace' | 'Tasks' | 'Settings'
export type FeedSection = 'pending' | 'running' | 'results' | 'inbox'
export type ToolsInitialTab = 'files' | 'diff' | 'commits' | 'branches' | 'output' | 'tools' | 'terminal' | 'preview'

export type AppRoute =
  | { name: 'home' }
  | { name: 'feed'; section: FeedSection }
  | { name: 'bots' }
  | { name: 'bot'; hostId: string; botId: string }
  | { name: 'botItem'; hostId: string; botId: string; itemId: string }
  | { name: 'workspace' }
  | { name: 'newChat'; hostId?: string; projectId?: string; setId?: string }
  | { name: 'tasks' }
  | { name: 'task'; hostId: string; taskId: string; kind: Task['kind']; runId?: string }
  | { name: 'chat'; hostId: string; conversationId: string; messageId?: string; interactionId?: string }
  | {
      name: 'tools'
      hostId: string
      conversationId: string
      initial: ToolsInitialTab
      diffId?: string
      initialPath?: string
      initialFolder?: string
    }
  | { name: 'settings' }
  | { name: 'link' }
  | { name: 'pair' }
  | { name: 'device'; hostId: string }
  | { name: 'proxy' }
  | { name: 'usage' }
  | { name: 'receipts' }
  | { name: 'notifications' }

export interface OpenChatOptions {
  messageId?: string
  interactionId?: string
}

export interface OpenToolsOptions {
  diffId?: string
  initialPath?: string
  initialFolder?: string
}

export interface AppNavValue {
  activeTab: Accessor<TabName>
  selectTab: (tab: TabName) => void
  currentRoute: Accessor<AppRoute>
  stack: Accessor<readonly AppRoute[]>
  canGoBack: Accessor<boolean>
  open: (route: AppRoute) => void
  replace: (route: AppRoute) => void
  back: () => void
  goRoot: () => void
  openChat: (hostId: string, cid: string, opts?: OpenChatOptions) => void
  openTools: (hostId: string, cid: string, initial: ToolsInitialTab, opts?: OpenToolsOptions) => void
  openQuickSwitcher?: () => void
}

export function tabRootRoute(tab: TabName): AppRoute {
  switch (tab) {
    case 'Home':
      return { name: 'home' }
    case 'Bots':
      return { name: 'bots' }
    case 'Workspace':
      return { name: 'workspace' }
    case 'Tasks':
      return { name: 'tasks' }
    case 'Settings':
      return { name: 'settings' }
  }
}

export function routeRootTab(route: AppRoute): TabName | null {
  switch (route.name) {
    case 'home':
      return 'Home'
    case 'bots':
      return 'Bots'
    case 'workspace':
      return 'Workspace'
    case 'tasks':
      return 'Tasks'
    case 'settings':
      return 'Settings'
    default:
      return null
  }
}

export function tabNameToAppTab(tab: TabName): AppTab {
  return tab.toLowerCase() as AppTab
}

export function appTabToTabName(tab: AppTab): TabName {
  switch (tab) {
    case 'home':
      return 'Home'
    case 'bots':
      return 'Bots'
    case 'workspace':
      return 'Workspace'
    case 'tasks':
      return 'Tasks'
    case 'settings':
      return 'Settings'
  }
}

export interface CreateAppNavOptions {
  initialTab?: TabName
  initialRoute?: AppRoute
  onQuickSwitcher?: () => void
}

export function createAppNavController(options: CreateAppNavOptions = {}): AppNavValue {
  const defaultTab: TabName = options.initialTab ?? 'Home'
  const initRoute = options.initialRoute
  const initRoot = initRoute ? routeRootTab(initRoute) : null
  const initialTab: TabName = initRoot ?? defaultTab
  const initialStacks: Record<TabName, AppRoute[]> = {
    Home: [{ name: 'home' }],
    Bots: [{ name: 'bots' }],
    Workspace: [{ name: 'workspace' }],
    Tasks: [{ name: 'tasks' }],
    Settings: [{ name: 'settings' }],
  }
  if (initRoute && !initRoot) {
    initialStacks[initialTab] = [...initialStacks[initialTab], initRoute]
  }
  const activeTabSig = signal<TabName>(initialTab)
  const stacksSig = signal<Record<TabName, AppRoute[]>>(initialStacks)

  const stack = computed<readonly AppRoute[]>(() => stacksSig()[activeTabSig()])
  const currentRoute = computed<AppRoute>(() => {
    const s = stack()
    return s[s.length - 1] ?? tabRootRoute(activeTabSig())
  })
  const canGoBack = computed(() => stack().length > 1)

  const selectTab = (tab: TabName) => {
    batch(() => {
      if (activeTabSig() === tab) {
        // Re-tapping active tab pops back to its root screen.
        stacksSig.update((prev) => ({
          ...prev,
          [tab]: [tabRootRoute(tab)],
        }))
      } else {
        activeTabSig.set(tab)
      }
    })
  }

  const open = (route: AppRoute) => {
    const root = routeRootTab(route)
    if (root) {
      batch(() => {
        activeTabSig.set(root)
        stacksSig.update((prev) => ({
          ...prev,
          [root]: [tabRootRoute(root)],
        }))
      })
      return
    }
    const tab = activeTabSig()
    stacksSig.update((prev) => ({
      ...prev,
      [tab]: [...prev[tab], route],
    }))
  }

  const replace = (route: AppRoute) => {
    const root = routeRootTab(route)
    if (root) {
      batch(() => {
        activeTabSig.set(root)
        stacksSig.update((prev) => ({
          ...prev,
          [root]: [tabRootRoute(root)],
        }))
      })
      return
    }
    const tab = activeTabSig()
    stacksSig.update((prev) => {
      const cur = prev[tab]
      if (cur.length <= 1) return { ...prev, [tab]: [tabRootRoute(tab), route] }
      return { ...prev, [tab]: [...cur.slice(0, -1), route] }
    })
  }

  const back = () => {
    const tab = activeTabSig()
    stacksSig.update((prev) => {
      const cur = prev[tab]
      if (cur.length <= 1) return prev
      return { ...prev, [tab]: cur.slice(0, -1) }
    })
  }

  const goRoot = () => {
    const tab = activeTabSig()
    stacksSig.update((prev) => ({
      ...prev,
      [tab]: [tabRootRoute(tab)],
    }))
  }

  const openChat = (hostId: string, cid: string, opts?: OpenChatOptions) => {
    open({
      name: 'chat',
      hostId,
      conversationId: cid,
      ...(opts?.messageId ? { messageId: opts.messageId } : {}),
      ...(opts?.interactionId ? { interactionId: opts.interactionId } : {}),
    })
  }

  const openTools = (hostId: string, cid: string, initial: ToolsInitialTab, opts?: OpenToolsOptions) => {
    open({
      name: 'tools',
      hostId,
      conversationId: cid,
      initial,
      ...(opts?.diffId ? { diffId: opts.diffId } : {}),
      ...(opts?.initialPath ? { initialPath: opts.initialPath } : {}),
      ...(opts?.initialFolder ? { initialFolder: opts.initialFolder } : {}),
    })
  }

  return {
    activeTab: activeTabSig,
    selectTab,
    currentRoute,
    stack,
    canGoBack,
    open,
    replace,
    back,
    goRoot,
    openChat,
    openTools,
    openQuickSwitcher: options.onQuickSwitcher,
  }
}

const fallbackNav = createAppNavController()

export const NavContext = context<AppNavValue>(fallbackNav)

export function useAppNav(): AppNavValue {
  return NavContext()
}

export interface NavProviderProps {
  controller?: AppNavValue
  initialTab?: TabName
  initialRoute?: AppRoute
  onQuickSwitcher?: () => void
  children?: JSX.Element
}

export function NavProvider(props: NavProviderProps) {
  const nav =
    props.controller ??
    createAppNavController({
      initialTab: props.initialTab,
      initialRoute: props.initialRoute,
      onQuickSwitcher: props.onQuickSwitcher,
    })
  return <NavContext.Provider value={nav}>{props.children}</NavContext.Provider>
}

// ─── Shared Screen Formatting & Domain Helpers ────────────────────────────────

export function joinMeta(...parts: (string | false | null | undefined)[]): string {
  return parts
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join(' · ')
}

export function allHostEnvIds(hosts: readonly Host[]): string[] {
  return hosts.map((h) => h.environmentId)
}

export function cleanPreviewText(raw?: string): string {
  if (!raw) return ''
  const stripped = stripUserRuntimeEnvelope(raw)
  const pretty = prettifyConversationMentions(stripped)
  return pretty.replace(/\s+/g, ' ').trim()
}

export function ownerNameForThread(host: Host, thread: Thread): string | undefined {
  if (thread.botId) return host.bots.find((b) => b.id === thread.botId)?.name
  if (thread.projectId) return host.projects.find((p) => p.id === thread.projectId)?.name
  if (thread.setId) return host.sets.find((s) => s.id === thread.setId)?.name
  return undefined
}

export function formatRelativeTime(ts: number | undefined, zh: boolean, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return ''
  const diffSec = Math.round((now - ts) / 1000)
  if (diffSec < 45) return zh ? '刚刚' : 'Just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return zh ? `${diffMin} 分钟前` : `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return zh ? `${diffHr} 小时前` : `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 7) return zh ? `${diffDay} 天前` : `${diffDay}d ago`
  return formatTimestamp(ts, zh, false)
}

export function formatTimestamp(ts: number | undefined, zh: boolean, withTime = true): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  const month = d.getMonth() + 1
  const day = d.getDate()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const datePart = sameYear
    ? zh
      ? `${month}/${day}`
      : `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]} ${day}`
    : `${d.getFullYear()}/${month}/${day}`
  return withTime ? `${datePart} ${hh}:${mm}` : datePart
}

export function formatElapsed(startedAt: number | undefined, now = Date.now()): string {
  if (!startedAt || !Number.isFinite(startedAt)) return '0s'
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const remSec = sec % 60
  if (min < 60) return `${min}m ${remSec}s`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return `${hr}h ${remMin}m`
}

const TRIGGERS: Record<string, [string, string]> = {
  manual: ['手动触发', 'Manual'],
  scheduled: ['定时触发', 'Scheduled'],
  schedule: ['定时触发', 'Scheduled'],
  timer: ['定时触发', 'Timer'],
  interval: ['按间隔', 'Interval'],
  once: ['单次', 'Once'],
  daily: ['每天', 'Daily'],
  weekly: ['每周', 'Weekly'],
  monthly: ['每月', 'Monthly'],
  yearly: ['每年', 'Yearly'],
  filewatch: ['文件变更', 'File changes'],
  file_watch: ['文件变更', 'File changes'],
  webhook: ['Webhook', 'Webhook'],
  cron: ['Cron', 'Cron'],
  retry: ['重试', 'Retry'],
}

export function formatTriggerLabel(value: string, zh: boolean): string {
  const key = value.trim().toLowerCase().replace(/^trigger\./, '')
  if (Object.hasOwn(TRIGGERS, key)) return TRIGGERS[key]![zh ? 0 : 1]
  if (zh) return value
  const interval = /^每 (\d+) 分钟$/.exec(value)
  if (interval) return `Every ${interval[1]} min`
  for (const [zhName, enName] of Object.values(TRIGGERS)) {
    if (value === zhName || (value.startsWith(zhName + ' ') && /^[\d,: ]+$/.test(value.slice(zhName.length)))) {
      return enName + value.slice(zhName.length)
    }
  }
  return value
}

export function formatHostError(error: unknown, t: (zh: string, en: string) => string): string {
  const code = errorCode(error)
  switch (code) {
    case 'HTTPS':
      return t('仅支持安全的 HTTPS 地址', 'Only secure HTTPS addresses are supported')
    case 'NETWORK':
      return t('无法连接服务器，请检查网络或代理设置', 'Could not reach server. Check network or proxy settings.')
    case 'OFFLINE':
      return t('电脑当前离线，请稍后重试', 'This computer is currently offline')
    case 'PAIRING':
      return t('配对码无效或已被使用', 'Pairing code is invalid or already used')
    case 'EXPIRED':
      return t('验证码或配对码已过期，请重新生成', 'Code expired. Please request a new one.')
    case 'DENIED':
      return t('当前授权不允许此操作', 'This action is not permitted by the current authorization')
    case 'REVOKED':
      return t('设备授权已撤销，请重新配对', 'Device authorization was revoked. Please pair again.')
    case 'LOGIN':
    case 'SESSION':
      return t('登录状态已失效，请重新登录', 'Session expired. Please sign in again.')
    case 'MISMATCH':
      return t('电脑公钥指纹不匹配，已拦截连接', 'Computer key fingerprint mismatch. Connection blocked.')
    case 'UPGRADE':
      return t('电脑端 Kivio 版本不兼容，请更新后重试', 'Desktop Kivio version is incompatible. Please update.')
    case 'APPROVAL':
      return t('请在电脑端批准此手机访问', 'Approve this phone on your computer')
    case 'CONFLICT':
      return t('内容已被其他端更新，请刷新后重试', 'Content changed elsewhere. Refresh and try again.')
    case 'STALE':
    case 'STALE_RUN':
      return t('状态已更新，请刷新后重试', 'State has changed. Refresh and try again.')
    case 'RATE_LIMITED':
      return t('请求过于频繁，请稍后再试', 'Too many requests. Please wait a moment.')
    case 'PROXY_AUTH':
      return t('代理服务器需要认证', 'Proxy server requires authentication')
    case 'CLOCK':
      return t('本机系统时间偏差过大，请校准时间', 'Device clock skew detected. Please sync system time.')
    case 'INVALID':
      return t('输入内容格式不正确', 'Invalid input format')
    default: {
      if (error instanceof Error && error.message && error.message.length < 120) {
        return error.message
      }
      return t('操作未完成，请稍后重试', 'Action could not be completed. Please try again.')
    }
  }
}

export function overallConnectionStatus(hosts: readonly Host[]): Host['status'] {
  if (!hosts.length) return 'offline'
  if (hosts.some((h) => h.status === 'online')) return 'online'
  if (hosts.some((h) => h.status === 'connecting')) return 'connecting'
  if (hosts.some((h) => h.status === 'approval')) return 'approval'
  if (hosts.some((h) => h.status === 'login')) return 'login'
  if (hosts.some((h) => h.status === 'mismatch')) return 'mismatch'
  if (hosts.some((h) => h.status === 'revoked')) return 'revoked'
  if (hosts.some((h) => h.status === 'upgrade')) return 'upgrade'
  return 'offline'
}
