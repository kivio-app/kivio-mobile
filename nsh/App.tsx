import {
  ErrorBoundary,
  UrlScheme,
  View,
  cleanup,
  computed,
  effect,
  keymap,
  lifecycle,
  mount,
  network,
  signal,
  wakeCount,
  type JSX,
} from 'nsh'
import { Window } from 'nsh/desktop'
import { BackHandler, isAvailable as mobileAvailable } from 'nsh/mobile'
import {
  AdaptiveShell,
  BotFace,
  KivioButton,
  KivioProvider,
  Logo,
  QuickSwitcherDialog,
  Txt,
  useKivioKit,
  type QuickSwitcherItem,
} from './packages/kivio-ui'
import {
  demoMode,
  hosts,
  mobile,
  parsePairingUrl,
  totalPendingCount,
  totalUnreadCount,
} from './src/core'
import {
  BotDetailScreen,
  BotItemScreen,
  BotsScreen,
  ConversationScreen,
  DevelopmentScreen,
  DeviceDetailsScreen,
  DirectPairScreen,
  FeedListScreen,
  HomeScreen,
  LinkLoginScreen,
  NavProvider,
  NewConversationScreen,
  NotificationsScreen,
  ProxyScreen,
  ReceiptsScreen,
  SettingsScreen,
  TaskDetailScreen,
  TasksScreen,
  UsageScreen,
  WorkspaceScreen,
  appTabToTabName,
  cleanPreviewText,
  createAppNavController,
  overallConnectionStatus,
  quoteIntoConversation,
  routeRootTab,
  tabNameToAppTab,
  useAppNav,
  type AppRoute,
  type TabName,
  type ToolsInitialTab,
} from './src/screens'

const BACKGROUND_GRACE_MS = 25_000

type DevScreenTab = 'files' | 'diff' | 'terminal' | 'output' | 'preview'

function mapToolsInitialTab(tab: ToolsInitialTab): DevScreenTab {
  if (tab === 'commits' || tab === 'branches') return 'diff'
  if (tab === 'tools') return 'output'
  return tab
}

function DetailEmptyPane(props: { onQuickSwitcher: () => void }) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()

  const latestThread = computed(() => {
    let best: { hostKey: string; threadId: string; title: string; updatedAt: number } | null = null
    for (const host of hosts()) {
      for (const thread of host.threads) {
        if (thread.archived) continue
        if (!best || thread.updatedAt > best.updatedAt) {
          best = {
            hostKey: host.key,
            threadId: thread.id,
            title: thread.title,
            updatedAt: thread.updatedAt,
          }
        }
      }
    }
    return best
  })

  return (
    <View
      testID="kivio-detail-empty"
      style={{
        flex: 1,
        backgroundColor: p().bg,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 32,
        gap: 16,
      }}
    >
      <Logo size={42} />
      <View style={{ alignItems: 'center', gap: 6, maxWidth: 360 }}>
        <Txt kind="title" style={{ textAlign: 'center' }}>
          {kit.t('随时继续你的工作', 'Pick up right where you left off')}
        </Txt>
        <Txt kind="meta" color={p().muted} style={{ textAlign: 'center' }}>
          {kit.t(
            '从左侧选择对话、Bot 或任务，或按 ⌘K 快速跳转。',
            'Select a conversation, bot, or task on the left, or press ⌘K to jump anywhere.',
          )}
        </Txt>
      </View>
      <View class="flex-row items-center gap-2" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
        <If when={latestThread()}>
          {(entry) => (
            <KivioButton
              testID="detail-empty-resume-btn"
              variant="primary"
              label={kit.t(`继续：${entry().title}`, `Resume: ${entry().title}`)}
              onPress={() => nav.openChat(entry().hostKey, entry().threadId)}
            />
          )}
        </If>
        <KivioButton
          testID="detail-empty-new-btn"
          variant="secondary"
          label={kit.t('新建对话', 'New chat')}
          onPress={() => nav.open({ name: 'newChat' })}
        />
        <KivioButton
          testID="detail-empty-quick-btn"
          variant="plain"
          label={kit.t('⌘K 快速跳转', '⌘K Quick jump')}
          onPress={props.onQuickSwitcher}
        />
      </View>
    </View>
  )
}

function handleIncomingUrl(rawUrl: string, openRoute: (r: AppRoute) => void, openChat: (h: string, c: string) => void): void {
  const url = rawUrl.trim()
  if (!url) return
  if (parsePairingUrl(url)) {
    openRoute({ name: 'pair' })
    return
  }
  const chatMatch = /^kivio(?:mobile)?:\/\/chat\/([^/?#]+)\/([^/?#]+)/i.exec(url)
  if (chatMatch) {
    openChat(decodeURIComponent(chatMatch[1]!), decodeURIComponent(chatMatch[2]!))
    return
  }
  const botMatch = /^kivio(?:mobile)?:\/\/bot\/([^/?#]+)\/([^/?#]+)/i.exec(url)
  if (botMatch) {
    openRoute({
      name: 'bot',
      hostId: decodeURIComponent(botMatch[1]!),
      botId: decodeURIComponent(botMatch[2]!),
    })
    return
  }
  if (/^kivio(?:mobile)?:\/\/notice\//i.test(url)) {
    openRoute({ name: 'feed', section: 'inbox' })
  }
}

function KivioAppShell() {
  const kit = useKivioKit()
  const quickOpen = signal(false)

  const nav = createAppNavController({
    initialTab: 'Home',
    onQuickSwitcher: () => quickOpen.set(true),
  })

  // Start the mobile engine once mounted (deferred out of component body to avoid sync signal write warning).
  let mounted = true
  queueMicrotask(() => {
    if (mounted) void mobile.start().catch(() => {})
  })
  let bgTimer: number | undefined
  let prevLifecycle: 'active' | 'inactive' | 'background' = lifecycle()
  let prevWake = wakeCount()

  cleanup(() => {
    mounted = false
    if (bgTimer !== undefined) clearTimeout(bgTimer)
    mobile.stop()
  })

  // Sync NSH native lifecycle, sleep wake, and network reachability into `mobile`.
  effect(() => {
    const phase = lifecycle()
    const net = network()
    const wakes = wakeCount()
    const wasBackground = prevLifecycle === 'background'
    const woke = wakes > prevWake

    prevLifecycle = phase
    prevWake = wakes

    if (phase === 'background') {
      if (!wasBackground) {
        queueMicrotask(() => {
          if (mounted) mobile.prepareBackground?.()
        })
        if (bgTimer !== undefined) clearTimeout(bgTimer)
        bgTimer = setTimeout(() => {
          bgTimer = undefined
          if (mounted && lifecycle() === 'background') {
            const currentNet = network()
            mobile.setActive(false, currentNet.online, currentNet.kind)
          }
        }, BACKGROUND_GRACE_MS)
      }
    } else {
      if (bgTimer !== undefined) {
        clearTimeout(bgTimer)
        bgTimer = undefined
      }
      queueMicrotask(() => {
        if (!mounted) return
        mobile.setActive(true, net.online, net.kind)
        if (wasBackground || woke) {
          mobile.probe?.()
        }
      })
    }
  })

  // Deep-link URL handling (`kiviomobile://...` / `kivio://...`).
  const initialUrl = UrlScheme.url()
  if (initialUrl) {
    queueMicrotask(() => {
      if (mounted) handleIncomingUrl(initialUrl, nav.open, nav.openChat)
    })
  }
  const stopUrlListener = UrlScheme.on('open', ({ url }) => {
    handleIncomingUrl(url, nav.open, nav.openChat)
  })
  cleanup(() => stopUrlListener())

  // Android / mobile hardware back button.
  if (mobileAvailable) {
    const stopBack = BackHandler.on('press', () => {
      if (quickOpen()) {
        quickOpen.set(false)
        return true
      }
      if (nav.canGoBack()) {
        nav.back()
        return true
      }
      return false
    })
    cleanup(() => stopBack())
  }

  // Global keyboard shortcuts (desktop / web / hardware keyboard).
  const unbinds: (() => void)[] = []
  const safeBind = (stroke: string, handler: () => void, when?: 'always' | 'notEditing') => {
    try {
      unbinds.push(keymap.bind(stroke, handler, when ? { when } : undefined))
    } catch {
      // Ignore unsupported keystrokes on platforms that reserve them.
    }
  }
  safeBind('mod+k', () => quickOpen.update((v) => !v), 'always')
  safeBind('mod+n', () => nav.open({ name: 'newChat' }))
  safeBind('mod+1', () => nav.selectTab('Home'))
  safeBind('mod+2', () => nav.selectTab('Bots'))
  safeBind('mod+3', () => nav.selectTab('Workspace'))
  safeBind('mod+4', () => nav.selectTab('Tasks'))
  safeBind('mod+5', () => nav.selectTab('Settings'))
  cleanup(() => {
    for (const unbind of unbinds) unbind()
  })

  const isOnboarding = computed(() => !demoMode() && hosts().length === 0)
  const isRootRoute = computed(() => routeRootTab(nav.currentRoute()) !== null)
  const badgeCount = computed(() => totalPendingCount() + totalUnreadCount())
  const connStatus = computed(() => overallConnectionStatus(hosts()))

  // Quick Switcher (⌘K) catalog built reactively from all connected hosts.
  const switcherActions = new Map<string, () => void>()
  const quickItems = computed<QuickSwitcherItem[]>(() => {
    switcherActions.clear()
    const items: QuickSwitcherItem[] = []
    const allHosts = hosts()

    // Core commands
    const newId = 'cmd:new-chat'
    switcherActions.set(newId, () => nav.open({ name: 'newChat' }))
    items.push({
      id: newId,
      title: kit.t('新建对话', 'New conversation'),
      subtitle: kit.t('在任意电脑或项目中开始新会话', 'Start a new conversation on any computer'),
      group: kit.t('快捷操作', 'Actions'),
      icon: 'compose',
      keywords: 'new chat create conversation 新建 对话',
    })

    const pairId = 'cmd:pair'
    switcherActions.set(pairId, () => nav.open({ name: 'pair' }))
    items.push({
      id: pairId,
      title: kit.t('连接新电脑（直连 / 局域网）', 'Connect computer (Direct / LAN)'),
      subtitle: kit.t('扫描局域网或输入配对码', 'Discover LAN hosts or enter pairing code'),
      group: kit.t('快捷操作', 'Actions'),
      icon: 'link',
      keywords: 'pair lan connect host 配对 局域网 连接',
    })

    const settingsId = 'cmd:settings'
    switcherActions.set(settingsId, () => nav.selectTab('Settings'))
    items.push({
      id: settingsId,
      title: kit.t('设置与诊断', 'Settings & Diagnostics'),
      subtitle: kit.t('外观、语言、代理与脱敏报告', 'Appearance, language, proxy & diagnostics'),
      group: kit.t('快捷操作', 'Actions'),
      icon: 'settings',
      keywords: 'settings theme dark language proxy diagnostics 设置 主题 语言',
    })

    // Bots
    for (const host of allHosts) {
      for (const bot of host.bots) {
        const id = `bot:${host.key}:${bot.id}`
        switcherActions.set(id, () => nav.open({ name: 'bot', hostId: host.key, botId: bot.id }))
        items.push({
          id,
          title: bot.name,
          subtitle: cleanPreviewText(bot.preview) || host.label,
          group: 'Bots',
          leading: <BotFace id={bot.id} name={bot.name} avatar={bot.avatar} color={bot.color} size={30} />,
          keywords: `bot ${bot.name} ${bot.agent ?? ''} ${host.label}`,
        })
      }
    }

    // Recent Threads
    const sortedThreads: { hostKey: string; hostLabel: string; id: string; title: string; preview?: string; updatedAt: number }[] = []
    for (const host of allHosts) {
      for (const thread of host.threads) {
        if (thread.archived) continue
        sortedThreads.push({
          hostKey: host.key,
          hostLabel: host.label,
          id: thread.id,
          title: thread.title,
          preview: thread.preview,
          updatedAt: thread.updatedAt,
        })
      }
    }
    sortedThreads.sort((a, b) => b.updatedAt - a.updatedAt)
    for (const t of sortedThreads.slice(0, 30)) {
      const id = `thread:${t.hostKey}:${t.id}`
      switcherActions.set(id, () => nav.openChat(t.hostKey, t.id))
      items.push({
        id,
        title: t.title,
        subtitle: cleanPreviewText(t.preview) || t.hostLabel,
        group: kit.t('对话', 'Threads'),
        icon: 'workspace',
        keywords: `thread chat ${t.title} ${t.hostLabel}`,
      })
    }

    // Tasks
    for (const host of allHosts) {
      for (const task of host.tasks) {
        const id = `task:${host.key}:${task.kind}:${task.id}`
        switcherActions.set(id, () =>
          nav.open({ name: 'task', hostId: host.key, taskId: task.id, kind: task.kind }),
        )
        items.push({
          id,
          title: task.name,
          subtitle: `${host.label} · ${task.trigger}`,
          group: kit.t('任务与自动化', 'Tasks'),
          icon: 'tasks',
          keywords: `task schedule automation ${task.name} ${host.label}`,
        })
      }
    }

    return items
  })

  const renderMaster = (tab: TabName): JSX.Element => {
    switch (tab) {
      case 'Home':
        return <HomeScreen />
      case 'Bots':
        return <BotsScreen />
      case 'Workspace':
        return <WorkspaceScreen />
      case 'Tasks':
        return <TasksScreen />
      case 'Settings':
        return <SettingsScreen />
    }
  }

  const renderDetail = (route: AppRoute): JSX.Element => {
    switch (route.name) {
      case 'feed':
        return <FeedListScreen section={route.section} />
      case 'bot':
        return <BotDetailScreen hostId={route.hostId} botId={route.botId} />
      case 'botItem':
        return <BotItemScreen hostId={route.hostId} botId={route.botId} itemId={route.itemId} />
      case 'newChat':
        return (
          <NewConversationScreen
            hostId={route.hostId}
            projectId={route.projectId}
            setId={route.setId}
          />
        )
      case 'task':
        return (
          <TaskDetailScreen
            hostId={route.hostId}
            taskId={route.taskId}
            kind={route.kind}
            runId={route.runId}
          />
        )
      case 'chat':
        return (
          <ConversationScreen
            hostId={route.hostId}
            conversationId={route.conversationId}
            anchorMessageId={route.messageId}
            interactionId={route.interactionId}
            onBack={() => nav.back()}
            onOpenChat={(h, cid, opts) => nav.openChat(h, cid, opts)}
            onOpenTools={(h, cid, initial, opts) => nav.openTools(h, cid, initial, opts)}
            onOpenBot={(h, botId) => nav.open({ name: 'bot', hostId: h, botId })}
            onOpenDevice={(h) => nav.open({ name: 'device', hostId: h })}
            onOpenUsage={() => nav.open({ name: 'usage' })}
            onNewChat={(h, projectId) => nav.open({ name: 'newChat', hostId: h, projectId })}
          />
        )
      case 'tools':
        return (
          <DevelopmentScreen
            hostId={route.hostId}
            conversationId={route.conversationId}
            initial={mapToolsInitialTab(route.initial)}
            diffId={route.diffId}
            initialPath={route.initialPath}
            initialFolder={route.initialFolder}
            onBack={() => nav.back()}
            onQuote={(text) => {
              quoteIntoConversation(route.hostId, route.conversationId, text)
              nav.back()
            }}
          />
        )
      case 'link':
        return <LinkLoginScreen />
      case 'pair':
        return <DirectPairScreen />
      case 'device':
        return <DeviceDetailsScreen hostId={route.hostId} />
      case 'proxy':
        return <ProxyScreen />
      case 'usage':
        return <UsageScreen />
      case 'receipts':
        return <ReceiptsScreen />
      case 'notifications':
        return <NotificationsScreen />
      case 'home':
      case 'bots':
      case 'workspace':
      case 'tasks':
      case 'settings':
        return <DetailEmptyPane onQuickSwitcher={() => quickOpen.set(true)} />
    }
  }

  return (
    <NavProvider controller={nav}>
      <If
        when={isOnboarding() && nav.currentRoute().name === 'home'}
        else={
          <AdaptiveShell
            activeTab={tabNameToAppTab(nav.activeTab())}
            onSelectTab={(appTab) => nav.selectTab(appTabToTabName(appTab))}
            pendingCount={badgeCount()}
            connectionStatus={connStatus()}
            onCompose={isOnboarding() ? undefined : () => nav.open({ name: 'newChat' })}
            onQuickSwitcher={isOnboarding() ? undefined : () => quickOpen.set(true)}
            hideNav={isOnboarding()}
            showDetail={!isRootRoute()}
            master={<View style={{ flex: 1 }}>{() => renderMaster(nav.activeTab())}</View>}
            detail={<View style={{ flex: 1 }}>{() => renderDetail(nav.currentRoute())}</View>}
          />
        }
      >
        <AdaptiveShell
          activeTab="home"
          onSelectTab={(appTab) => nav.selectTab(appTabToTabName(appTab))}
          hideNav
        >
          <HomeScreen />
        </AdaptiveShell>
      </If>

      <QuickSwitcherDialog
        open={quickOpen()}
        onClose={() => quickOpen.set(false)}
        items={quickItems()}
        onSelect={(item) => {
          const action = switcherActions.get(item.id)
          action?.()
        }}
      />
    </NavProvider>
  )
}

function ErrorFallback(error: unknown, reset: () => void) {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  return (
    <View
      testID="kivio-error-boundary"
      style={{
        flex: 1,
        padding: 28,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
      }}
    >
      <Txt kind="title">Something went wrong</Txt>
      <Txt kind="meta">{message}</Txt>
      <KivioButton variant="primary" label="Reload Kivio" onPress={reset} />
    </View>
  )
}

function App() {
  return (
    <KivioProvider showToasts>
      <ErrorBoundary fallback={(err, reset) => ErrorFallback(err, reset)}>
        <KivioAppShell />
      </ErrorBoundary>
    </KivioProvider>
  )
}

mount(() => (
  <Window id="main" title="Kivio" defaultSize={{ width: 1180, height: 780 }}>
    {App}
  </Window>
))
