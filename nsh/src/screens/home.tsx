import { Scroll, View, cleanup, computed, effect, signal } from 'nsh'
import { Button } from 'nsh/base'
import {
  Badge,
  BotFace,
  DeviceEmblem,
  EmptyState,
  FilterPill,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  ProjectBadge,
  Row,
  RunStatusBadge,
  Section,
  SurfaceCard,
  TopSyncBar,
  Txt,
  useKivioKit,
  useReadingExtraPad,
} from '../../packages/kivio-ui'
import { demoMode, hosts, mobile } from '../core/mobile'
import type { Bot, Host, Notice, Pending, Thread } from '../core/types'
import { WelcomeView } from './connect'
import {
  allHostEnvIds,
  cleanPreviewText,
  formatElapsed,
  formatHostError,
  formatRelativeTime,
  joinMeta,
  overallConnectionStatus,
  ownerNameForThread,
  useAppNav,
  type FeedSection,
} from './navContext'

// ─── Unified Home Feed Item Types ─────────────────────────────────────────────

interface PendingFeedEntry {
  key: string
  host: Host
  priority: number
  createdAt: number
  kind: 'approval' | 'consent' | 'input' | 'bot_item'
  title: string
  subtitle: string
  conversationId?: string
  interactionId?: string
  bot?: Bot
  pending?: Pending
}

interface RunningFeedEntry {
  key: string
  host: Host
  thread: Thread
  bot?: Bot
  ownerName?: string
}

interface ResultFeedEntry {
  key: string
  host: Host
  notice: Notice
  thread?: Thread
  title: string
  unread: boolean
}

function buildPendingEntries(hostList: readonly Host[], zh: boolean): PendingFeedEntry[] {
  const out: PendingFeedEntry[] = []
  for (const host of hostList) {
    for (const p of host.pending) {
      const thread = host.threads.find((t) => t.id === p.conversationId)
      const owner = thread ? ownerNameForThread(host, thread) : undefined
      const fallbackTitle =
        p.kind === 'approval'
          ? zh
            ? '需要审批工具调用'
            : 'Tool approval required'
          : p.kind === 'consent'
            ? zh
              ? '需要确认运行权限'
              : 'Run consent required'
            : zh
              ? '需要你回答问题'
              : 'Question awaiting answer'
      out.push({
        key: `pending:${host.key}:${p.interactionId}`,
        host,
        priority: p.kind === 'approval' || p.kind === 'consent' ? 0 : 1,
        createdAt: p.createdAt,
        kind: p.kind,
        title: p.title?.trim() || thread?.title?.trim() || fallbackTitle,
        subtitle: joinMeta(
          p.target || (thread?.title && p.title ? thread.title : undefined),
          owner,
          hostList.length > 1 ? host.label : undefined,
        ),
        conversationId: p.conversationId,
        interactionId: p.interactionId,
        pending: p,
      })
    }
    for (const bot of host.bots) {
      if ((bot.needsYouCount ?? 0) > 0) {
        out.push({
          key: `bot-needs:${host.key}:${bot.id}`,
          host,
          priority: 2,
          createdAt: bot.updatedAt,
          kind: 'bot_item',
          title: zh
            ? `${bot.name} 有 ${bot.needsYouCount} 项待你拍板`
            : `${bot.name} has ${bot.needsYouCount} item${bot.needsYouCount === 1 ? '' : 's'} needing you`,
          subtitle: joinMeta(
            cleanPreviewText(bot.preview) || (zh ? '点击查看 Bot 待处理事项' : 'Tap to review Bot items'),
            hostList.length > 1 ? host.label : undefined,
          ),
          bot,
        })
      }
    }
  }
  return out.sort((a, b) => a.priority - b.priority || b.createdAt - a.createdAt)
}

function buildRunningEntries(hostList: readonly Host[]): RunningFeedEntry[] {
  const out: RunningFeedEntry[] = []
  for (const host of hostList) {
    for (const thread of host.threads) {
      if (thread.archived || thread.status !== 'running') continue
      const bot = thread.botId ? host.bots.find((b) => b.id === thread.botId) : undefined
      out.push({
        key: `run:${host.key}:${thread.id}`,
        host,
        thread,
        bot,
        ownerName: ownerNameForThread(host, thread),
      })
    }
  }
  return out.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt)
}

function buildResultEntries(hostList: readonly Host[], zh: boolean): ResultFeedEntry[] {
  const out: ResultFeedEntry[] = []
  for (const host of hostList) {
    for (const notice of host.notices) {
      if (notice.kind === 'approval' || notice.kind === 'question') continue
      const thread = host.threads.find((t) => t.id === notice.conversationId)
      const subject = notice.title?.trim()
      const threadTitle = thread?.title?.trim()
      const title =
        (notice.kind === 'completed' && /^(已完成|completed)$/i.test(subject || '') && threadTitle) ||
        subject ||
        threadTitle ||
        (zh ? '未命名对话' : 'Untitled conversation')
      out.push({
        key: `res:${host.key}:${notice.id}`,
        host,
        notice,
        thread,
        title,
        unread: !notice.read,
      })
    }
  }
  return out.sort((a, b) => b.notice.createdAt - a.notice.createdAt)
}

// ─── HomeScreen ───────────────────────────────────────────────────────────────

export function HomeScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const searchQuery = signal<string | null>(null)
  const selectedHostKey = signal<string | null>(null)
  const refreshing = signal(false)
  const nowTick = signal(Date.now())
  const openingBotKey = signal<string | null>(null)

  const allHosts = computed(() => hosts())
  const multiHost = computed(() => allHosts().length > 1)
  const envIds = computed(() => allHostEnvIds(allHosts()))

  const filteredHosts = computed(() => {
    const key = selectedHostKey()
    if (!key) return allHosts()
    return allHosts().filter((h) => h.key === key)
  })

  const showOnboarding = computed(() => allHosts().length === 0 && !demoMode())
  const isSyncing = computed(
    () => refreshing() || allHosts().some((h) => h.status === 'connecting'),
  )

  const queryTerm = computed(() => (searchQuery() ?? '').trim().toLowerCase())

  const pendingItems = computed(() => {
    const items = buildPendingEntries(filteredHosts(), zh())
    const q = queryTerm()
    if (!q) return items
    return items.filter(
      (i) => i.title.toLowerCase().includes(q) || i.subtitle.toLowerCase().includes(q),
    )
  })

  const favoriteBots = computed(() => {
    const list: { key: string; host: Host; bot: Bot; running: boolean }[] = []
    for (const host of filteredHosts()) {
      for (const bot of host.bots) {
        const running = host.threads.some((t) => t.botId === bot.id && t.status === 'running')
        list.push({ key: `${host.key}:${bot.id}`, host, bot, running })
      }
    }
    const q = queryTerm()
    const filtered = q
      ? list.filter(
          (entry) =>
            entry.bot.name.toLowerCase().includes(q) ||
            (entry.bot.preview ?? '').toLowerCase().includes(q),
        )
      : list
    return filtered.sort(
      (a, b) =>
        (b.bot.needsYouCount ?? 0) - (a.bot.needsYouCount ?? 0) ||
        Number(b.running) - Number(a.running) ||
        b.bot.updatedAt - a.bot.updatedAt,
    )
  })

  const runningItems = computed(() => {
    const items = buildRunningEntries(filteredHosts())
    const q = queryTerm()
    if (!q) return items
    return items.filter(
      (i) =>
        i.thread.title.toLowerCase().includes(q) ||
        (i.thread.preview ?? '').toLowerCase().includes(q) ||
        (i.ownerName ?? '').toLowerCase().includes(q),
    )
  })

  const resultItems = computed(() => {
    const items = buildResultEntries(filteredHosts(), zh())
    const q = queryTerm()
    if (!q) return items
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.host.label.toLowerCase().includes(q),
    )
  })

  const outstandingDeliveries = computed(() =>
    filteredHosts().reduce(
      (sum, h) =>
        sum +
        h.deliveries.filter(
          (d) => d.state === 'unknown' || d.state === 'paused' || d.state === 'rejected',
        ).length,
      0,
    ),
  )

  // Live 1-second timer only while there are active running threads
  effect(() => {
    if (runningItems().length === 0) return
    const timer = setInterval(() => nowTick.set(Date.now()), 1000)
    cleanup(() => clearInterval(timer))
  })

  const handleRefresh = async () => {
    refreshing.set(true)
    try {
      await mobile.refresh()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'warning')
    } finally {
      refreshing.set(false)
    }
  }

  const handleOpenBotHome = async (host: Host, bot: Bot) => {
    const k = `${host.key}:${bot.id}`
    if (openingBotKey() === k) return
    openingBotKey.set(k)
    try {
      const cid = await mobile.botChat(host.key, bot.id)
      nav.openChat(host.key, cid)
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      if (openingBotKey() === k) openingBotKey.set(null)
    }
  }

  const handleOpenResult = (entry: ResultFeedEntry) => {
    if (entry.unread) {
      void mobile.markRead(entry.host.key, entry.notice.id).catch(() => {})
    }
    nav.openChat(entry.host.key, entry.notice.conversationId, {
      messageId: entry.notice.messageId,
    })
  }

  const pendingBadgeInfo = (kind: PendingFeedEntry['kind']) => {
    switch (kind) {
      case 'approval':
        return { label: kit.t('审批', 'Approve'), tone: 'warning' as const }
      case 'consent':
        return { label: kit.t('授权', 'Consent'), tone: 'warning' as const }
      case 'input':
        return { label: kit.t('问答', 'Question'), tone: 'indigo' as const }
      case 'bot_item':
        return { label: kit.t('事项', 'Item'), tone: 'warning' as const }
    }
  }

  const resultBadgeInfo = (kind: Notice['kind']) => {
    if (kind === 'failed') return { label: kit.t('失败', 'Failed'), tone: 'danger' as const }
    if (kind === 'interrupted') return { label: kit.t('已中断', 'Interrupted'), tone: 'neutral' as const }
    return { label: kit.t('已完成', 'Done'), tone: 'success' as const }
  }

  return (
    <View testID="home-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title="Kivio"
        subtitle={
          demoMode()
            ? kit.t('离线体验模式', 'Offline Demo')
            : allHosts().length > 0
              ? kit.t(`${allHosts().length} 台电脑`, `${allHosts().length} computer${allHosts().length === 1 ? '' : 's'}`)
              : undefined
        }
        subtitleDot={
          allHosts().length > 0
            ? overallConnectionStatus(allHosts()) === 'online'
              ? p().success
              : overallConnectionStatus(allHosts()) === 'connecting'
                ? p().sky
                : p().warning
            : undefined
        }
        search={
          !showOnboarding()
            ? {
                value: searchQuery(),
                onChange: (v) => searchQuery.set(v),
                placeholder: kit.t('搜索待办、Bot 或结果…', 'Search inbox, bots, or results…'),
              }
            : undefined
        }
        right={
          <If when={!showOnboarding() || kit.compactMode()}>
            <HeaderActionPill>
              <If when={!showOnboarding()}>
                <IconButton
                  testID="home-search-btn"
                  icon="search"
                  label={kit.t('搜索', 'Search')}
                  compact
                  onPress={() => searchQuery.set('')}
                />
              </If>
              <If when={Boolean(nav.openQuickSwitcher) && kit.compactMode()}>
                <IconButton
                  testID="home-quick-switcher-btn"
                  icon="command"
                  label={kit.t('快速跳转', 'Quick Switcher')}
                  compact
                  onPress={() => nav.openQuickSwitcher?.()}
                />
              </If>
              <If when={kit.compactMode()}>
                <IconButton
                  testID="home-settings-btn"
                  icon="settings"
                  label={kit.t('设置', 'Settings')}
                  compact
                  onPress={() => nav.selectTab('Settings')}
                />
              </If>
            </HeaderActionPill>
          </If>
        }
      />

      <TopSyncBar active={isSyncing()} />

      <If when={showOnboarding()} else={
        <Scroll
          testID="home-scroll"
          style={{ flex: 1 }}
          refreshing={refreshing()}
          onRefresh={() => void handleRefresh()}
          contentStyle={{
            paddingBottom: kit.compactMode() ? 92 : 40,
            paddingHorizontal: extraPad(),
          }}
        >
          {/* Multi-host filter bar */}
          <If when={multiHost()}>
            <Scroll
              horizontal
              contentStyle={{
                paddingHorizontal: 20,
                paddingTop: 8,
                paddingBottom: 4,
                gap: 8,
                flexDirection: 'row',
              }}
            >
              <FilterPill
                label={kit.t('全部电脑', 'All computers')}
                active={selectedHostKey() === null}
                onPress={() => selectedHostKey.set(null)}
              />
              <Each of={allHosts()} key={(h) => h.key}>
                {(h) => (
                  <FilterPill
                    label={h().label}
                    count={h().pending.length}
                    active={selectedHostKey() === h().key}
                    onPress={() =>
                      selectedHostKey.set(selectedHostKey() === h().key ? null : h().key)
                    }
                  />
                )}
              </Each>
            </Scroll>
          </If>

          {/* Outstanding Deliveries Banner */}
          <If when={outstandingDeliveries() > 0}>
            <View style={{ paddingHorizontal: 20, paddingTop: 10 }}>
              <SurfaceCard
                style={{
                  backgroundColor: p().warningSoft,
                  borderColor: p().warning,
                }}
              >
                <Row
                  testID="home-deliveries-banner"
                  inset={false}
                  hideBorder
                  icon="warning"
                  iconColor={p().warning}
                  title={kit.t(
                    `有 ${outstandingDeliveries()} 条发送指令待确认`,
                    `${outstandingDeliveries()} outgoing command${outstandingDeliveries() === 1 ? '' : 's'} need attention`,
                  )}
                  subtitle={kit.t('点击查看发送回执并核对或重试', 'Tap to inspect delivery receipts')}
                  onPress={() => nav.open({ name: 'receipts' })}
                />
              </SurfaceCard>
            </View>
          </If>

          {/* 1. Needs You */}
          <If when={pendingItems().length > 0}>
            <Section
              testID="home-section-pending"
              title={kit.t('需要你处理', 'Needs You')}
              count={pendingItems().length}
              highlight
              actionLabel={pendingItems().length > 4 ? kit.t('查看全部', 'See all') : undefined}
              onAction={
                pendingItems().length > 4 ? () => nav.open({ name: 'feed', section: 'pending' }) : undefined
              }
            />
            <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
              <SurfaceCard>
                <Each of={pendingItems().slice(0, 5)} key={(item) => item.key}>
                  {(item, idx) => {
                    const badge = () => pendingBadgeInfo(item().kind)
                    return (
                      <Row
                        testID={`home-pending-${idx()}`}
                        inset={false}
                        hideBorder={idx() === Math.min(pendingItems().length, 5) - 1}
                        leading={
                          item().bot ? (
                            <BotFace
                              id={item().bot!.id}
                              name={item().bot!.name}
                              avatar={item().bot!.avatar}
                              color={item().bot!.color}
                              size={30}
                            />
                          ) : multiHost() ? (
                            <DeviceEmblem
                              environmentId={item().host.environmentId}
                              allIds={envIds()}
                              online={item().host.status === 'online'}
                              size={28}
                            />
                          ) : undefined
                        }
                        leadingWidth={30}
                        icon={item().bot || multiHost() ? undefined : item().kind === 'input' ? 'spark' : 'shield'}
                        iconColor={item().kind === 'input' ? p().indigo : p().warning}
                        title={item().title}
                        subtitle={item().subtitle || formatRelativeTime(item().createdAt, zh())}
                        right={<Badge label={badge().label} tone={badge().tone} dot />}
                        onPress={() => {
                          const entry = item()
                          if (entry.bot) {
                            nav.open({ name: 'bot', hostId: entry.host.key, botId: entry.bot.id })
                          } else if (entry.conversationId) {
                            nav.openChat(entry.host.key, entry.conversationId, {
                              interactionId: entry.interactionId,
                            })
                          }
                        }}
                      />
                    )
                  }}
                </Each>
              </SurfaceCard>
            </View>
          </If>

          {/* 2. Favorite Bots */}
          <If when={favoriteBots().length > 0}>
            <Section
              testID="home-section-bots"
              title={kit.t('常用 Bot', 'Favorite Bots')}
              count={favoriteBots().length}
              actionLabel={kit.t('全部 Bot', 'All Bots')}
              onAction={() => nav.selectTab('Bots')}
            />
            <Scroll
              horizontal
              contentStyle={{
                paddingHorizontal: 20,
                paddingTop: 6,
                paddingBottom: 6,
                gap: 10,
                flexDirection: 'row',
              }}
            >
              <Each of={favoriteBots().slice(0, 12)} key={(entry) => entry.key}>
                {(entry) => {
                  const needsCount = () => entry().bot.needsYouCount ?? 0
                  return (
                    <Button
                      testID={`home-bot-chip-${entry().bot.id}`}
                      accessibilityLabel={entry().bot.name}
                      onPress={() => void handleOpenBotHome(entry().host, entry().bot)}
                      style={{
                        width: 96,
                        paddingVertical: 12,
                        paddingHorizontal: 8,
                        borderRadius: 18,
                        backgroundColor: p().card,
                        borderWidth: 1,
                        borderColor: needsCount() > 0 ? p().warning : p().border,
                        alignItems: 'center',
                        gap: 8,
                        boxShadow: kit.dark() ? undefined : `0 1px 4px ${p().shadow}`,
                      }}
                      activeStyle={{ backgroundColor: p().hover }}
                    >
                      <View
                        onLongPress={() =>
                          nav.open({
                            name: 'bot',
                            hostId: entry().host.key,
                            botId: entry().bot.id,
                          })
                        }
                        style={{ position: 'relative' }}
                      >
                        <BotFace
                          id={entry().bot.id}
                          name={entry().bot.name}
                          avatar={entry().bot.avatar}
                          color={entry().bot.color}
                          paused={entry().bot.paused}
                          size={44}
                        />
                        <If when={needsCount() > 0}>
                          <View
                            style={{
                              position: 'absolute',
                              top: -3,
                              right: -4,
                              minWidth: 18,
                              height: 18,
                              borderRadius: 9,
                              paddingHorizontal: 4,
                              backgroundColor: p().warning,
                              borderWidth: 1.5,
                              borderColor: p().card,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Txt kind="meta" color="#ffffff" weight="700" style={{ fontSize: 10, lineHeight: 12 }}>
                              {String(needsCount())}
                            </Txt>
                          </View>
                        </If>
                        <If when={needsCount() === 0 && entry().running}>
                          <View
                            style={{
                              position: 'absolute',
                              bottom: -1,
                              right: -1,
                              width: 11,
                              height: 11,
                              borderRadius: 5.5,
                              backgroundColor: p().sky,
                              borderWidth: 2,
                              borderColor: p().card,
                            }}
                          />
                        </If>
                      </View>
                      <Txt kind="meta" color={p().text} weight="600" numberOfLines={1} align="center">
                        {entry().bot.name}
                      </Txt>
                    </Button>
                  )
                }}
              </Each>
            </Scroll>
          </If>

          {/* 3. Working Now */}
          <If when={runningItems().length > 0}>
            <Section
              testID="home-section-running"
              title={kit.t('正在工作', 'Working')}
              count={runningItems().length}
              actionLabel={runningItems().length > 4 ? kit.t('查看全部', 'See all') : undefined}
              onAction={
                runningItems().length > 4 ? () => nav.open({ name: 'feed', section: 'running' }) : undefined
              }
            />
            <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
              <SurfaceCard>
                <Each of={runningItems().slice(0, 5)} key={(item) => item.key}>
                  {(item, idx) => (
                    <Row
                      testID={`home-running-${idx()}`}
                      inset={false}
                      hideBorder={idx() === Math.min(runningItems().length, 5) - 1}
                      leading={
                        item().bot ? (
                          <BotFace
                            id={item().bot!.id}
                            name={item().bot!.name}
                            avatar={item().bot!.avatar}
                            color={item().bot!.color}
                            size={30}
                          />
                        ) : multiHost() ? (
                          <DeviceEmblem
                            environmentId={item().host.environmentId}
                            allIds={envIds()}
                            online={item().host.status === 'online'}
                            size={28}
                          />
                        ) : (
                          <ProjectBadge name={item().ownerName || item().thread.title || 'K'} size={28} />
                        )
                      }
                      leadingWidth={30}
                      title={item().thread.title || kit.t('未命名对话', 'Untitled')}
                      preview={cleanPreviewText(item().thread.preview) || undefined}
                      subtitle={joinMeta(
                        item().ownerName,
                        item().thread.agent,
                        multiHost() ? item().host.label : undefined,
                      )}
                      right={
                        <RunStatusBadge
                          status="running"
                          elapsed={formatElapsed(item().thread.updatedAt, nowTick())}
                        />
                      }
                      onPress={() => nav.openChat(item().host.key, item().thread.id)}
                    />
                  )}
                </Each>
              </SurfaceCard>
            </View>
          </If>

          {/* 4. Recent Results */}
          <If when={resultItems().length > 0}>
            <Section
              testID="home-section-results"
              title={kit.t('最近结果', 'Recent Results')}
              count={resultItems().length}
              actionLabel={kit.t('查看全部', 'See all')}
              onAction={() => nav.open({ name: 'feed', section: 'results' })}
            />
            <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
              <SurfaceCard>
                <Each of={resultItems().slice(0, 6)} key={(item) => item.key}>
                  {(item, idx) => {
                    const badge = () => resultBadgeInfo(item().notice.kind)
                    return (
                      <Row
                        testID={`home-result-${idx()}`}
                        inset={false}
                        hideBorder={idx() === Math.min(resultItems().length, 6) - 1}
                        unread={item().unread}
                        leading={
                          multiHost() ? (
                            <DeviceEmblem
                              environmentId={item().host.environmentId}
                              allIds={envIds()}
                              online={item().host.status === 'online'}
                              size={26}
                            />
                          ) : undefined
                        }
                        leadingWidth={26}
                        icon={multiHost() ? undefined : item().notice.kind === 'failed' ? 'xCircle' : 'checkCircle'}
                        iconColor={
                          item().notice.kind === 'failed'
                            ? p().danger
                            : item().notice.kind === 'completed'
                              ? p().success
                              : p().muted
                        }
                        title={item().title}
                        subtitle={joinMeta(
                          multiHost() ? item().host.label : undefined,
                          formatRelativeTime(item().notice.createdAt, zh()),
                        )}
                        right={<Badge label={badge().label} tone={badge().tone} />}
                        onPress={() => handleOpenResult(item())}
                      />
                    )
                  }}
                </Each>
              </SurfaceCard>
            </View>
          </If>

          {/* Calm All-Caught-Up Empty State */}
          <If
            when={
              pendingItems().length === 0 &&
              runningItems().length === 0 &&
              resultItems().length === 0 &&
              favoriteBots().length === 0
            }
          >
            <EmptyState
              icon="checkCircle"
              title={
                queryTerm()
                  ? kit.t('没有找到匹配项', 'No matching items')
                  : kit.t('一切井然有序', 'All caught up')
              }
              body={
                queryTerm()
                  ? kit.t('尝试换一个关键词搜索。', 'Try another search term.')
                  : kit.t(
                      '暂无待审批或运行中的任务，去工作区发起一个新对话吧。',
                      'No pending approvals or active runs right now. Start a new chat in Workspace.',
                    )
              }
              primaryLabel={kit.t('前往工作区', 'Open Workspace')}
              onPrimary={() => nav.selectTab('Workspace')}
              secondaryLabel={kit.t('新建对话', 'New Chat')}
              onSecondary={() => nav.open({ name: 'newChat' })}
            />
          </If>
        </Scroll>
      }>
        <WelcomeView embedded />
      </If>
    </View>
  )
}

export const Home = HomeScreen

// ─── FeedListScreen (Expanded Pending / Running / Results / Inbox) ────────────

export interface FeedListScreenProps {
  section: FeedSection
}

export function FeedListScreen(props: FeedListScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const searchQuery = signal<string | null>(null)
  const selectedHostKey = signal<string | null>(null)
  const nowTick = signal(Date.now())

  const allHosts = computed(() => hosts())
  const multiHost = computed(() => allHosts().length > 1)
  const envIds = computed(() => allHostEnvIds(allHosts()))
  const filteredHosts = computed(() =>
    selectedHostKey() ? allHosts().filter((h) => h.key === selectedHostKey()) : allHosts(),
  )
  const q = computed(() => (searchQuery() ?? '').trim().toLowerCase())

  const pendingItems = computed(() => {
    const items = buildPendingEntries(filteredHosts(), zh())
    return q() ? items.filter((i) => `${i.title} ${i.subtitle}`.toLowerCase().includes(q())) : items
  })
  const runningItems = computed(() => {
    const items = buildRunningEntries(filteredHosts())
    return q()
      ? items.filter((i) => `${i.thread.title} ${i.thread.preview ?? ''} ${i.ownerName ?? ''}`.toLowerCase().includes(q()))
      : items
  })
  const resultItems = computed(() => {
    const items = buildResultEntries(filteredHosts(), zh())
    return q() ? items.filter((i) => `${i.title} ${i.host.label}`.toLowerCase().includes(q())) : items
  })

  effect(() => {
    if (props.section !== 'running' && props.section !== 'inbox') return
    if (runningItems().length === 0) return
    const timer = setInterval(() => nowTick.set(Date.now()), 1000)
    cleanup(() => clearInterval(timer))
  })

  const sectionTitle = () => {
    switch (props.section) {
      case 'pending':
        return kit.t('需要你处理', 'Needs You')
      case 'running':
        return kit.t('正在工作', 'Working')
      case 'results':
        return kit.t('最近结果', 'Recent Results')
      case 'inbox':
        return kit.t('全部动态', 'Inbox')
    }
  }

  const unreadResults = computed(() => resultItems().filter((r) => r.unread))

  const handleMarkAllRead = async () => {
    const unread = unreadResults()
    await Promise.all(
      unread.map((entry) => mobile.markRead(entry.host.key, entry.notice.id).catch(() => {})),
    )
    kit.feedback('confirm')
    kit.notice(kit.t('已全部标为已读', 'Marked all as read'), 'success')
  }

  const showPending = () => props.section === 'pending' || props.section === 'inbox'
  const showRunning = () => props.section === 'running' || props.section === 'inbox'
  const showResults = () => props.section === 'results' || props.section === 'inbox'

  const isEmpty = computed(
    () =>
      (!showPending() || pendingItems().length === 0) &&
      (!showRunning() || runningItems().length === 0) &&
      (!showResults() || resultItems().length === 0),
  )

  return (
    <View testID={`feed-screen-${props.section}`} style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={sectionTitle()}
        onBack={() => nav.back()}
        search={{
          value: searchQuery(),
          onChange: (v) => searchQuery.set(v),
          placeholder: kit.t('筛选列表…', 'Filter list…'),
        }}
        right={
          <View class="flex-row items-center gap-1.5">
            <If when={showResults() && unreadResults().length > 0}>
              <KivioButton
                label={kit.t('全部已读', 'Read all')}
                variant="plain"
                size="sm"
                onPress={() => void handleMarkAllRead()}
              />
            </If>
            <IconButton
              icon="search"
              label={kit.t('搜索', 'Search')}
              compact
              onPress={() => searchQuery.set('')}
            />
          </View>
        }
      />

      <If when={multiHost()}>
        <Scroll
          horizontal
          contentStyle={{
            paddingHorizontal: 20 + extraPad(),
            paddingVertical: 8,
            gap: 8,
            flexDirection: 'row',
          }}
        >
          <FilterPill
            label={kit.t('全部电脑', 'All computers')}
            active={selectedHostKey() === null}
            onPress={() => selectedHostKey.set(null)}
          />
          <Each of={allHosts()} key={(h) => h.key}>
            {(h) => (
              <FilterPill
                label={h().label}
                active={selectedHostKey() === h().key}
                onPress={() => selectedHostKey.set(selectedHostKey() === h().key ? null : h().key)}
              />
            )}
          </Each>
        </Scroll>
      </If>

      <Scroll
        style={{ flex: 1 }}
        contentStyle={{
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 8,
          paddingBottom: 40,
          gap: 14,
        }}
      >
        <If when={showPending() && pendingItems().length > 0}>
          <SurfaceCard>
            <Each of={pendingItems()} key={(item) => item.key}>
              {(item, idx) => (
                <Row
                  inset={false}
                  hideBorder={idx() === pendingItems().length - 1}
                  leading={
                    multiHost() ? (
                      <DeviceEmblem environmentId={item().host.environmentId} allIds={envIds()} size={26} />
                    ) : undefined
                  }
                  leadingWidth={26}
                  icon={multiHost() ? undefined : item().kind === 'input' ? 'spark' : 'shield'}
                  iconColor={item().kind === 'input' ? p().indigo : p().warning}
                  title={item().title}
                  subtitle={joinMeta(item().subtitle, formatRelativeTime(item().createdAt, zh()))}
                  right={
                    <Badge
                      label={
                        item().kind === 'input'
                          ? kit.t('问答', 'Question')
                          : item().kind === 'bot_item'
                            ? kit.t('事项', 'Item')
                            : kit.t('审批', 'Approve')
                      }
                      tone={item().kind === 'input' ? 'indigo' : 'warning'}
                      dot
                    />
                  }
                  onPress={() => {
                    const entry = item()
                    if (entry.bot) {
                      nav.open({ name: 'bot', hostId: entry.host.key, botId: entry.bot.id })
                    } else if (entry.conversationId) {
                      nav.openChat(entry.host.key, entry.conversationId, {
                        interactionId: entry.interactionId,
                      })
                    }
                  }}
                />
              )}
            </Each>
          </SurfaceCard>
        </If>

        <If when={showRunning() && runningItems().length > 0}>
          <SurfaceCard>
            <Each of={runningItems()} key={(item) => item.key}>
              {(item, idx) => (
                <Row
                  inset={false}
                  hideBorder={idx() === runningItems().length - 1}
                  leading={
                    multiHost() ? (
                      <DeviceEmblem environmentId={item().host.environmentId} allIds={envIds()} size={26} />
                    ) : undefined
                  }
                  leadingWidth={26}
                  title={item().thread.title || kit.t('未命名对话', 'Untitled')}
                  preview={cleanPreviewText(item().thread.preview) || undefined}
                  subtitle={joinMeta(item().ownerName, item().thread.agent)}
                  right={
                    <RunStatusBadge
                      status="running"
                      elapsed={formatElapsed(item().thread.updatedAt, nowTick())}
                    />
                  }
                  onPress={() => nav.openChat(item().host.key, item().thread.id)}
                />
              )}
            </Each>
          </SurfaceCard>
        </If>

        <If when={showResults() && resultItems().length > 0}>
          <SurfaceCard>
            <Each of={resultItems()} key={(item) => item.key}>
              {(item, idx) => (
                <Row
                  inset={false}
                  hideBorder={idx() === resultItems().length - 1}
                  unread={item().unread}
                  leading={
                    multiHost() ? (
                      <DeviceEmblem environmentId={item().host.environmentId} allIds={envIds()} size={26} />
                    ) : undefined
                  }
                  leadingWidth={26}
                  title={item().title}
                  subtitle={joinMeta(
                    multiHost() ? item().host.label : undefined,
                    formatRelativeTime(item().notice.createdAt, zh()),
                  )}
                  right={
                    <Badge
                      label={
                        item().notice.kind === 'failed'
                          ? kit.t('失败', 'Failed')
                          : item().notice.kind === 'interrupted'
                            ? kit.t('已中断', 'Interrupted')
                            : kit.t('已完成', 'Done')
                      }
                      tone={
                        item().notice.kind === 'failed'
                          ? 'danger'
                          : item().notice.kind === 'completed'
                            ? 'success'
                            : 'neutral'
                      }
                    />
                  }
                  onPress={() => {
                    if (item().unread) {
                      void mobile.markRead(item().host.key, item().notice.id).catch(() => {})
                    }
                    nav.openChat(item().host.key, item().notice.conversationId, {
                      messageId: item().notice.messageId,
                    })
                  }}
                />
              )}
            </Each>
          </SurfaceCard>
        </If>

        <If when={isEmpty()}>
          <EmptyState
            icon="checkCircle"
            title={kit.t('当前分类没有内容', 'Nothing here right now')}
          />
        </If>
      </Scroll>
    </View>
  )
}

export const FeedList = FeedListScreen
