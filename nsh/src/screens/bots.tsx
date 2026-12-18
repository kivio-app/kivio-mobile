import { Scroll, View, WebView, cleanup, computed, effect, openUrl, signal } from 'nsh'
import { Button } from 'nsh/base'
import {
  Badge,
  BotFace,
  DeviceEmblem,
  EmptyState,
  Field,
  FilterPill,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  KivioSheet,
  LoadingView,
  Row,
  RunStatusBadge,
  Section,
  Segments,
  SurfaceCard,
  Toggle,
  TopSyncBar,
  Txt,
  botTint,
  promptInput,
  useKivioKit,
  useReadingExtraPad,
} from '../../packages/kivio-ui'
import { buildThemedHtml } from '../../packages/kivio-ai-chat'
import { hosts, mobile } from '../core/mobile'
import type {
  Bot,
  BotGroup,
  BotItem,
  BotItemStatus,
  BotPage,
  Collaboration,
  Connector,
  Host,
  Memory,
  Purpose,
  Thread,
} from '../core/types'
import {
  allHostEnvIds,
  cleanPreviewText,
  formatHostError,
  formatRelativeTime,
  joinMeta,
  useAppNav,
} from './navContext'

// ─── BotsScreen ───────────────────────────────────────────────────────────────

interface BotEntry {
  key: string
  host: Host
  bot: Bot
  running: boolean
  topicCount: number
}

export function BotsScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const searchQuery = signal<string | null>(null)
  const selectedHostKey = signal<string | null>(null)
  const refreshing = signal(false)

  const allHosts = computed(() => hosts())
  const multiHost = computed(() => allHosts().length > 1)
  const envIds = computed(() => allHostEnvIds(allHosts()))

  const filteredHosts = computed(() =>
    selectedHostKey() ? allHosts().filter((h) => h.key === selectedHostKey()) : allHosts(),
  )

  const entries = computed<BotEntry[]>(() => {
    const q = (searchQuery() ?? '').trim().toLowerCase()
    const list: BotEntry[] = []
    for (const host of filteredHosts()) {
      for (const bot of host.bots) {
        const botThreads = host.threads.filter((t) => !t.archived && t.botId === bot.id)
        const running = botThreads.some((t) => t.status === 'running')
        if (q) {
          const hay = `${bot.name} ${bot.agent ?? ''} ${bot.preview ?? ''} ${host.label}`.toLowerCase()
          if (!hay.includes(q)) continue
        }
        list.push({
          key: `${host.key}:${bot.id}`,
          host,
          bot,
          running,
          topicCount: botThreads.length,
        })
      }
    }
    return list.sort(
      (a, b) =>
        (b.bot.needsYouCount ?? 0) - (a.bot.needsYouCount ?? 0) ||
        Number(b.running) - Number(a.running) ||
        b.bot.updatedAt - a.bot.updatedAt,
    )
  })

  const openBotHome = async (host: Host, bot: Bot) => {
    try {
      const cid = await mobile.botChat(host.key, bot.id)
      nav.openChat(host.key, cid)
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    }
  }

  return (
    <View testID="bots-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title="Bots"
        subtitle={
          entries().length > 0
            ? kit.t(`${entries().length} 个 Bot`, `${entries().length} bot${entries().length === 1 ? '' : 's'}`)
            : undefined
        }
        search={{
          value: searchQuery(),
          onChange: (v) => searchQuery.set(v),
          placeholder: kit.t('搜索 Bot 名称或最近消息…', 'Search bots or recent activity…'),
        }}
        right={
          <HeaderActionPill>
            <IconButton
              testID="bots-search-btn"
              icon="search"
              label={kit.t('搜索 Bot', 'Search bots')}
              compact
              onPress={() => searchQuery.set('')}
            />
          </HeaderActionPill>
        }
      />

      <TopSyncBar active={refreshing() || allHosts().some((h) => h.status === 'connecting')} />

      <Scroll
        style={{ flex: 1 }}
        refreshing={refreshing()}
        onRefresh={async () => {
          refreshing.set(true)
          try {
            await mobile.refresh()
          } catch (err) {
            kit.notice(formatHostError(err, kit.t), 'warning')
          } finally {
            refreshing.set(false)
          }
        }}
        contentStyle={{
          paddingBottom: kit.compactMode() ? 92 : 40,
          paddingHorizontal: extraPad(),
        }}
      >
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
                  count={h().bots.length}
                  active={selectedHostKey() === h().key}
                  onPress={() =>
                    selectedHostKey.set(selectedHostKey() === h().key ? null : h().key)
                  }
                />
              )}
            </Each>
          </Scroll>
        </If>

        <If
          when={entries().length > 0}
          else={
            <EmptyState
              icon="bots"
              title={
                searchQuery()
                  ? kit.t('没有找到匹配的 Bot', 'No matching bots')
                  : kit.t('还没有配置 Bot', 'No bots yet')
              }
              body={kit.t(
                '在电脑端 Kivio 中创建 Bot 后，这里会自动同步它的对话、事项、活看板与记忆。',
                'Bots created on Desktop Kivio appear here with their topics, items, live pages, and memory.',
              )}
            />
          }
        >
          {/* Quick Roster Chips */}
          <Scroll
            horizontal
            contentStyle={{
              paddingHorizontal: 20,
              paddingTop: 10,
              paddingBottom: 8,
              gap: 10,
              flexDirection: 'row',
            }}
          >
            <Each of={entries()} key={(e) => `chip-${e.key}`}>
              {(entry) => {
                const needs = () => entry().bot.needsYouCount ?? 0
                return (
                  <Button
                    testID={`bot-roster-chip-${entry().bot.id}`}
                    accessibilityLabel={entry().bot.name}
                    onPress={() => void openBotHome(entry().host, entry().bot)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 999,
                      backgroundColor: p().card,
                      borderWidth: 1,
                      borderColor: needs() > 0 ? p().warning : entry().running ? p().sky : p().border,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                    }}
                    activeStyle={{ backgroundColor: p().hover }}
                  >
                    <View
                      onLongPress={() =>
                        nav.open({ name: 'bot', hostId: entry().host.key, botId: entry().bot.id })
                      }
                      class="flex-row items-center gap-2"
                    >
                      <BotFace
                        id={entry().bot.id}
                        name={entry().bot.name}
                        avatar={entry().bot.avatar}
                        color={entry().bot.color}
                        paused={entry().bot.paused}
                        size={26}
                      />
                      <Txt kind="label" weight="600" numberOfLines={1}>
                        {entry().bot.name}
                      </Txt>
                      <If when={needs() > 0}>
                        <Badge label={String(needs())} tone="warning" />
                      </If>
                      <If when={needs() === 0 && entry().running}>
                        <View
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 3.5,
                            backgroundColor: p().sky,
                          }}
                        />
                      </If>
                    </View>
                  </Button>
                )
              }}
            </Each>
          </Scroll>

          {/* Directory List */}
          <Section title={kit.t('Bot 目录', 'Bot Directory')} count={entries().length} />
          <View style={{ paddingHorizontal: 20, marginTop: 4 }}>
            <SurfaceCard>
              <Each of={entries()} key={(e) => e.key}>
                {(entry, idx) => {
                  const needs = () => entry().bot.needsYouCount ?? 0
                  const isSelected = () => {
                    const r = nav.currentRoute()
                    return (
                      (r.name === 'bot' || r.name === 'botItem') &&
                      r.hostId === entry().host.key &&
                      r.botId === entry().bot.id
                    )
                  }
                  return (
                    <Row
                      testID={`bot-row-${entry().bot.id}`}
                      inset={false}
                      selected={isSelected()}
                      hideBorder={idx() === entries().length - 1}
                      leading={
                        <View style={{ position: 'relative' }}>
                          <BotFace
                            id={entry().bot.id}
                            name={entry().bot.name}
                            avatar={entry().bot.avatar}
                            color={entry().bot.color}
                            paused={entry().bot.paused}
                            size={38}
                          />
                          <If when={entry().running}>
                            <View
                              style={{
                                position: 'absolute',
                                right: -1,
                                bottom: -1,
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
                      }
                      leadingWidth={38}
                      title={entry().bot.name}
                      preview={cleanPreviewText(entry().bot.preview) || undefined}
                      subtitle={joinMeta(
                        entry().bot.agent,
                        entry().bot.paused ? kit.t('已暂停', 'Paused') : undefined,
                        multiHost() ? entry().host.label : undefined,
                        formatRelativeTime(entry().bot.updatedAt, zh()),
                      )}
                      chevron={false}
                      right={
                        <View class="flex-row items-center gap-1.5">
                          <If when={multiHost()}>
                            <DeviceEmblem
                              environmentId={entry().host.environmentId}
                              allIds={envIds()}
                              online={entry().host.status === 'online'}
                              size={18}
                            />
                          </If>
                          <If when={needs() > 0}>
                            <Badge
                              label={kit.t(`待处理 ${needs()}`, `Needs ${needs()}`)}
                              tone="warning"
                              dot
                            />
                          </If>
                          <If when={needs() === 0 && entry().running}>
                            <RunStatusBadge status="running" />
                          </If>
                          <IconButton
                            icon="home"
                            label={kit.t('打开主对话', 'Open home chat')}
                            compact
                            color={p().accent}
                            onPress={() => void openBotHome(entry().host, entry().bot)}
                          />
                        </View>
                      }
                      onPress={() =>
                        nav.open({ name: 'bot', hostId: entry().host.key, botId: entry().bot.id })
                      }
                    />
                  )
                }}
              </Each>
            </SurfaceCard>
          </View>
        </If>
      </Scroll>
    </View>
  )
}

export const Bots = BotsScreen

// ─── BotItemDetailBody (Used in BotItemSheet & BotItemScreen) ─────────────────

function BotItemDetailBody(props: {
  hostId: string
  botId: string
  item: BotItem
  onUpdated: () => void
  onOpenChat: (conversationId: string) => void
}) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'

  const answers = signal<Record<string, string | string[]>>({})
  const decisionNote = signal('')
  const deciding = signal(false)

  const commentText = signal('')
  const commenting = signal(false)

  // Pre-fill recommended answers when item changes
  effect(() => {
    const asks = props.item.question?.asks ?? []
    const init: Record<string, string | string[]> = {}
    for (const ask of asks) {
      if (ask.recommended) {
        init[ask.id] = ask.multi ? [ask.recommended] : ask.recommended
      }
    }
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      answers.set(init)
      decisionNote.set('')
    })
  })

  const toggleOption = (askId: string, option: string, multi?: boolean) => {
    kit.feedback('select')
    answers.update((prev) => {
      if (!multi) {
        return { ...prev, [askId]: option }
      }
      const cur = Array.isArray(prev[askId]) ? (prev[askId] as string[]) : []
      const exists = cur.includes(option)
      const next = exists ? cur.filter((x) => x !== option) : [...cur, option]
      return { ...prev, [askId]: next }
    })
  }

  const isSelected = (askId: string, option: string, multi?: boolean): boolean => {
    const val = answers()[askId]
    if (multi) return Array.isArray(val) && val.includes(option)
    return val === option
  }

  const canSubmitDecision = computed(() => {
    const asks = props.item.question?.asks ?? []
    if (asks.length === 0) return Boolean(decisionNote().trim())
    return asks.every((ask) => {
      const val = answers()[ask.id]
      if (ask.multi) return Array.isArray(val) && val.length > 0
      return typeof val === 'string' && val.length > 0
    })
  })

  const handleDecide = async () => {
    deciding.set(true)
    try {
      await mobile.decide(
        props.hostId,
        props.item,
        answers(),
        decisionNote().trim() || undefined,
      )
      kit.feedback('confirm')
      kit.notice(kit.t('已提交你的决策', 'Decision submitted'), 'success')
      props.onUpdated()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      deciding.set(false)
    }
  }

  const handleComment = async () => {
    const text = commentText().trim()
    if (!text) return
    commenting.set(true)
    try {
      await mobile.comment(props.hostId, props.botId, props.item.number, text)
      commentText.set('')
      kit.feedback('confirm')
      kit.notice(kit.t('评论已发送并唤醒 Bot', 'Comment posted'), 'success')
      props.onUpdated()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      commenting.set(false)
    }
  }

  return (
    <View style={{ gap: 14 }}>
      {/* Header Metadata */}
      <View style={{ gap: 8 }}>
        <View class="flex-row items-center justify-between gap-2">
          <Txt kind="meta" color={p().muted} weight="600">
            #{props.item.number}
          </Txt>
          <RunStatusBadge status={props.item.status} />
        </View>
        <Txt kind="title">{props.item.title}</Txt>
        <If when={Boolean(props.item.description)}>
          <Txt kind="body" color={p().secondary}>
            {props.item.description}
          </Txt>
        </If>
        <If when={Boolean(props.item.doneMeans)}>
          <View
            style={{
              padding: 10,
              borderRadius: 12,
              backgroundColor: p().surface,
              gap: 3,
            }}
          >
            <Txt kind="meta" color={p().muted} weight="600">
              {kit.t('完成标准', 'Definition of done')}
            </Txt>
            <Txt kind="meta" color={p().text}>
              {props.item.doneMeans}
            </Txt>
          </View>
        </If>
        <If when={Boolean(props.item.waitSummary)}>
          <Txt kind="meta" color={p().warning}>
            {props.item.waitSummary}
          </Txt>
        </If>
        <If when={Boolean(props.item.closeNote)}>
          <Txt kind="meta" color={p().success}>
            {props.item.closeNote}
          </Txt>
        </If>
        <Txt kind="meta" color={p().muted}>
          {kit.t(
            `更新于 ${formatRelativeTime(props.item.updatedAt, zh())}`,
            `Updated ${formatRelativeTime(props.item.updatedAt, zh())}`,
          )}
        </Txt>
      </View>

      {/* Needs You Decision Form */}
      <If when={props.item.status === 'needs_you' && Boolean(props.item.question)}>
        <SurfaceCard
          padded
          style={{
            backgroundColor: p().warningSoft,
            borderColor: p().warning,
            gap: 12,
          }}
        >
          <Txt kind="label" color={p().warning} weight="600">
            {kit.t('需要你拍板', 'Decision Required')}
          </Txt>
          <If when={Boolean(props.item.question?.comment)}>
            <Txt kind="body" color={p().text}>
              {props.item.question!.comment}
            </Txt>
          </If>

          <Each of={props.item.question?.asks ?? []} key={(ask) => ask.id}>
            {(ask) => (
              <View style={{ gap: 8 }}>
                <Txt kind="label" weight="600">
                  {ask().question}
                  {ask().multi ? kit.t('（可多选）', ' (multi-select)') : ''}
                </Txt>
                <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                  <Each of={ask().options} key={(opt) => opt}>
                    {(opt) => {
                      const active = () => isSelected(ask().id, opt(), ask().multi)
                      const isRec = () => ask().recommended === opt()
                      return (
                        <FilterPill
                          label={isRec() ? `${opt()} ★` : opt()}
                          active={active()}
                          onPress={() => toggleOption(ask().id, opt(), ask().multi)}
                        />
                      )
                    }}
                  </Each>
                </View>
              </View>
            )}
          </Each>

          <Field
            testID="bot-item-decision-note"
            label={kit.t('补充说明（可选）', 'Note (optional)')}
            value={decisionNote()}
            onChange={(v) => decisionNote.set(v)}
            placeholder={kit.t('写下你的额外指示…', 'Add any extra instructions…')}
          />

          <KivioButton
            testID="bot-item-decide-submit"
            label={kit.t('确认并提交决策', 'Submit Decision')}
            variant="primary"
            disabled={!canSubmitDecision()}
            busy={deciding()}
            fullWidth
            onPress={() => void handleDecide()}
          />
        </SurfaceCard>
      </If>

      {/* Add Comment */}
      <SurfaceCard padded style={{ gap: 10 }}>
        <Field
          testID="bot-item-comment-input"
          label={kit.t('添加评论', 'Add Comment')}
          value={commentText()}
          onChange={(v) => commentText.set(v)}
          placeholder={kit.t('补充上下文或指示，发送后将唤醒 Bot…', 'Add context or instructions to wake the Bot…')}
          multiline
        />
        <KivioButton
          testID="bot-item-comment-submit"
          label={kit.t('发送评论', 'Post Comment')}
          icon="send"
          variant="secondary"
          disabled={!commentText().trim()}
          busy={commenting()}
          fullWidth
          onPress={() => void handleComment()}
        />
      </SurfaceCard>

      {/* Open bound conversation */}
      <If when={Boolean(props.item.conversationId)}>
        <KivioButton
          label={kit.t('打开关联对话', 'Open Related Chat')}
          icon="home"
          variant="plain"
          fullWidth
          onPress={() => props.onOpenChat(props.item.conversationId)}
        />
      </If>
    </View>
  )
}

// ─── BotItemScreen (Standalone Route) ─────────────────────────────────────────

export interface BotItemScreenProps {
  hostId: string
  botId: string
  itemId: string
}

export function BotItemScreen(props: BotItemScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const loading = signal(true)
  const item = signal<BotItem | null>(null)

  const load = async () => {
    loading.set(true)
    try {
      const list = await mobile.items(props.hostId, props.botId)
      const found =
        list.find((i) => i.uid === props.itemId || String(i.number) === props.itemId) ?? null
      item.set(found)
    } catch {
      item.set(null)
    } finally {
      loading.set(false)
    }
  }

  effect(() => {
    void props.hostId
    void props.botId
    void props.itemId
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (!cancelled) void load()
    })
  })

  return (
    <View testID="bot-item-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={item() ? `#${item()!.number} ${item()!.title}` : kit.t('Bot 事项', 'Bot Item')}
        onBack={() => nav.back()}
      />
      <If when={loading()} else={
        <If
          when={item()}
          else={
            <EmptyState
              icon="info"
              title={kit.t('未找到该事项', 'Item not found')}
              primaryLabel={kit.t('返回', 'Go back')}
              onPrimary={() => nav.back()}
            />
          }
        >
          {(it) => (
            <Scroll
              style={{ flex: 1 }}
              contentStyle={{
                paddingHorizontal: 20 + extraPad(),
                paddingTop: 14,
                paddingBottom: 40,
              }}
            >
              <BotItemDetailBody
                hostId={props.hostId}
                botId={props.botId}
                item={it()}
                onUpdated={() => void load()}
                onOpenChat={(cid) => nav.openChat(props.hostId, cid)}
              />
            </Scroll>
          )}
        </If>
      }>
        <LoadingView label={kit.t('正在加载事项…', 'Loading item…')} />
      </If>
    </View>
  )
}

// ─── BotDetailScreen ──────────────────────────────────────────────────────────

export interface BotDetailScreenProps {
  hostId: string
  botId: string
}

const ITEM_FILTER_STATUSES: readonly ('all' | BotItemStatus)[] = [
  'all',
  'needs_you',
  'working',
  'waiting',
  'planned',
  'done',
]

export function BotDetailScreen(props: BotDetailScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const host = computed(() => hosts().find((h) => h.key === props.hostId))
  const bot = computed(() => host()?.bots.find((b) => b.id === props.botId))
  const envIds = computed(() => allHostEnvIds(hosts()))
  const multiHost = computed(() => hosts().length > 1)

  const tabIndex = signal(0)

  // Topics state
  const topics = computed<Thread[]>(() => {
    const h = host()
    if (!h) return []
    return h.threads
      .filter((t) => !t.archived && t.botId === props.botId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  })
  const openingHome = signal(false)
  const creatingTopic = signal(false)

  // Items state
  const itemsLoading = signal(false)
  const itemsList = signal<BotItem[]>([])
  const itemFilter = signal<'all' | BotItemStatus>('all')
  const activeItem = signal<BotItem | null>(null)

  const filteredItems = computed(() => {
    const f = itemFilter()
    if (f === 'all') return itemsList()
    return itemsList().filter((i) => i.status === f)
  })

  // Live Pages state
  const pagesLoading = signal(false)
  const pagesList = signal<BotPage[]>([])
  const selectedPageId = signal<string | null>(null)
  const pageHtmlLoading = signal(false)
  const pageHtml = signal<string | null>(null)
  const pageHeight = signal(420)

  // Memory & Channels & Collaboration state
  const memoryLoading = signal(false)
  const memoryData = signal<Memory | null>(null)
  const memoryDraft = signal('')
  const memorySaving = signal(false)

  const connectorsList = signal<Connector[]>([])
  const busyChannelId = signal<string | null>(null)

  const collabsList = signal<Collaboration[]>([])
  const groupsList = signal<BotGroup[]>([])
  const groupSheet = signal<BotGroup | null>(null)
  const groupPostBody = signal('')
  const groupPostPurpose = signal<Purpose>('question')
  const groupPosting = signal(false)

  const transferOpen = signal(false)
  const transferTarget = signal<{ hostKey: string; botId: string; label: string } | null>(null)
  const transferBody = signal('')
  const transferPurpose = signal<Purpose>('handoff')
  const transferring = signal(false)

  const otherBots = computed(() =>
    hosts().flatMap((h) =>
      h.bots
        .filter((b) => !(h.key === props.hostId && b.id === props.botId))
        .map((b) => ({
          key: `${h.key}:${b.id}`,
          hostKey: h.key,
          hostLabel: h.label,
          bot: b,
        })),
    ),
  )

  const loadItems = async () => {
    itemsLoading.set(true)
    try {
      const list = await mobile.items(props.hostId, props.botId)
      itemsList.set(list)
      const cur = activeItem()
      if (cur) {
        const refreshed = list.find((i) => i.uid === cur.uid) ?? null
        activeItem.set(refreshed)
      }
    } catch {
      itemsList.set([])
    } finally {
      itemsLoading.set(false)
    }
  }

  const loadPageHtml = async (page: BotPage) => {
    selectedPageId.set(page.id)
    pageHeight.set(page.height || 420)
    pageHtmlLoading.set(true)
    pageHtml.set(null)
    try {
      const raw = await mobile.readBotPageHtml?.(props.hostId, props.botId, page.id)
      pageHtml.set(raw ?? null)
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'warning')
      pageHtml.set(null)
    } finally {
      pageHtmlLoading.set(false)
    }
  }

  const loadPages = async () => {
    pagesLoading.set(true)
    try {
      const list = (await mobile.botPages?.(props.hostId, props.botId)) ?? []
      pagesList.set(list)
      if (list.length > 0) {
        const cur = list.find((pg) => pg.id === selectedPageId()) ?? list[0]!
        await loadPageHtml(cur)
      } else {
        selectedPageId.set(null)
        pageHtml.set(null)
      }
    } catch {
      pagesList.set([])
    } finally {
      pagesLoading.set(false)
    }
  }

  const loadMemoryAndChannels = async () => {
    memoryLoading.set(true)
    try {
      const [mem, conns, cols, grps] = await Promise.all([
        mobile.memory(props.hostId, props.botId).catch(() => null),
        mobile.connectors(props.hostId, props.botId).catch(() => []),
        mobile.collaborations(props.hostId, props.botId).catch(() => []),
        mobile.groups(props.hostId, props.botId).catch(() => []),
      ])
      if (mem) {
        memoryData.set(mem)
        memoryDraft.set(mem.content)
      }
      connectorsList.set(conns)
      collabsList.set(cols)
      groupsList.set(grps)
    } finally {
      memoryLoading.set(false)
    }
  }

  // Lazy-load tab data when tab switches or bot changes
  effect(() => {
    const t = tabIndex()
    void props.hostId
    void props.botId
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      if (t === 1) void loadItems()
      else if (t === 2) void loadPages()
      else if (t === 3) void loadMemoryAndChannels()
    })
  })

  const handleOpenHome = async () => {
    openingHome.set(true)
    try {
      const cid = await mobile.botChat(props.hostId, props.botId)
      nav.openChat(props.hostId, cid)
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      openingHome.set(false)
    }
  }

  const handleNewTopic = async () => {
    const title = await promptInput({
      title: kit.t('新建 Bot 话题', 'New Bot Topic'),
      description: kit.t('为这个话题起一个简短标题', 'Give this topic a short title'),
      placeholder: kit.t('例如：发布前检查清单', 'e.g. Pre-release checklist'),
      confirmLabel: kit.t('创建', 'Create'),
      cancelLabel: kit.t('取消', 'Cancel'),
    })
    if (!title || !title.trim()) return
    creatingTopic.set(true)
    try {
      const cid = await mobile.botChat(props.hostId, props.botId, title.trim())
      kit.feedback('confirm')
      nav.openChat(props.hostId, cid)
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      creatingTopic.set(false)
    }
  }

  const handleWebViewMessage = async (raw: string) => {
    try {
      const msg = JSON.parse(raw) as { type?: string; text?: string; height?: number; url?: string }
      if (msg.type === 'kivio_height' && typeof msg.height === 'number' && msg.height > 80) {
        pageHeight.set(Math.min(900, Math.max(240, Math.round(msg.height))))
      } else if (msg.type === 'kivio_open_url' && typeof msg.url === 'string' && /^https?:\/\//i.test(msg.url)) {
        void openUrl(msg.url).catch(() => {})
      } else if (msg.type === 'kivio_send_prompt' && typeof msg.text === 'string' && msg.text.trim()) {
        const currentPage = pagesList().find((pg) => pg.id === selectedPageId())
        const cid =
          currentPage?.sourceConversationId ||
          bot()?.homeConversationId ||
          (await mobile.botChat(props.hostId, props.botId))
        await mobile.send(props.hostId, cid, msg.text.trim())
        kit.feedback('confirm')
        kit.notice(kit.t('已向 Bot 发送指令', 'Prompt sent to Bot'), 'success')
        nav.openChat(props.hostId, cid)
      }
    } catch {
      // ignore non-JSON messages
    }
  }

  const handleSaveMemory = async () => {
    const cur = memoryData()
    if (!cur) return
    memorySaving.set(true)
    try {
      await mobile.saveMemory(props.hostId, props.botId, {
        content: memoryDraft(),
        signature: cur.signature,
      })
      const refreshed = await mobile.memory(props.hostId, props.botId)
      memoryData.set(refreshed)
      memoryDraft.set(refreshed.content)
      kit.feedback('confirm')
      kit.notice(kit.t('MEMORY.md 已保存', 'MEMORY.md saved'), 'success')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      memorySaving.set(false)
    }
  }

  const handlePostGroup = async () => {
    const grp = groupSheet()
    const body = groupPostBody().trim()
    if (!grp || !body) return
    groupPosting.set(true)
    try {
      await mobile.postGroup(props.hostId, props.botId, {
        id: grp.id,
        title: grp.title,
        conversationId: grp.conversationId,
        members: grp.members,
        body,
        purpose: groupPostPurpose(),
      })
      groupPostBody.set('')
      groupSheet.set(null)
      kit.feedback('confirm')
      kit.notice(kit.t('已发送到协作群组', 'Posted to group'), 'success')
      void loadMemoryAndChannels()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      groupPosting.set(false)
    }
  }

  const handleTransfer = async () => {
    const target = transferTarget()
    const body = transferBody().trim()
    if (!target || !body) return
    transferring.set(true)
    try {
      const ok = await mobile.transferable(props.hostId, props.botId, target.hostKey, target.botId)
      if (!ok) {
        kit.notice(kit.t('目标 Bot 当前不可接收跨机协作', 'Target Bot cannot accept transfer right now'), 'warning')
        return
      }
      await mobile.transfer(
        props.hostId,
        props.botId,
        target.hostKey,
        target.botId,
        body,
        transferPurpose(),
      )
      transferBody.set('')
      transferOpen.set(false)
      kit.feedback('confirm')
      kit.notice(kit.t('已发起 Bot 协作交接', 'Collaboration sent'), 'success')
      void loadMemoryAndChannels()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      transferring.set(false)
    }
  }

  const itemFilterLabel = (st: 'all' | BotItemStatus) => {
    switch (st) {
      case 'all':
        return kit.t('全部', 'All')
      case 'needs_you':
        return kit.t('待你拍板', 'Needs You')
      case 'working':
        return kit.t('进行中', 'Working')
      case 'waiting':
        return kit.t('等待中', 'Waiting')
      case 'planned':
        return kit.t('计划中', 'Planned')
      case 'done':
        return kit.t('已完成', 'Done')
      case 'canceled':
        return kit.t('已取消', 'Canceled')
    }
  }

  return (
    <View testID="bot-detail-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={bot()?.name ?? 'Bot'}
        subtitle={host()?.label}
        onBack={() => nav.back()}
      />

      <If
        when={bot()}
        else={
          <EmptyState
            icon="bots"
            title={kit.t('未找到该 Bot', 'Bot not found')}
            primaryLabel={kit.t('返回', 'Go back')}
            onPrimary={() => nav.back()}
          />
        }
      >
        {(b) => {
          const tint = () => botTint(b().color, b().id, kit.dark())
          const isRunning = () => topics().some((t) => t.status === 'running')
          return (
            <View style={{ flex: 1 }}>
              {/* Profile Hero + Tabs */}
              <View style={{ paddingHorizontal: 20 + extraPad(), paddingTop: 10, gap: 12 }}>
                <SurfaceCard
                  padded
                  style={{
                    backgroundColor: tint().wash,
                    borderColor: p().border,
                    gap: 12,
                  }}
                >
                  <View class="flex-row items-center gap-3">
                    <BotFace
                      id={b().id}
                      name={b().name}
                      avatar={b().avatar}
                      color={b().color}
                      paused={b().paused}
                      size={50}
                    />
                    <View style={{ flex: 1, gap: 3 }}>
                      <View class="flex-row items-center gap-2">
                        <Txt kind="title" numberOfLines={1} style={{ flexShrink: 1 }}>
                          {b().name}
                        </Txt>
                        <If when={isRunning()}>
                          <RunStatusBadge status="running" />
                        </If>
                        <If when={Boolean(b().paused)}>
                          <Badge label={kit.t('已暂停', 'Paused')} tone="neutral" />
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <If when={Boolean(host()) && multiHost()}>
                          <DeviceEmblem environmentId={host()!.environmentId} allIds={envIds()} size={16} />
                        </If>
                        <Txt kind="meta" color={p().secondary} numberOfLines={1}>
                          {joinMeta(b().agent, host()?.label)}
                        </Txt>
                      </View>
                    </View>
                  </View>

                  <View class="flex-row gap-2">
                    <View style={{ flex: 1 }}>
                      <KivioButton
                        testID="bot-open-home-btn"
                        label={kit.t('打开主对话', 'Open Home Chat')}
                        icon="home"
                        variant="primary"
                        size="sm"
                        busy={openingHome()}
                        fullWidth
                        onPress={() => void handleOpenHome()}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <KivioButton
                        testID="bot-new-topic-btn"
                        label={kit.t('新建话题', 'New Topic')}
                        icon="plus"
                        variant="secondary"
                        size="sm"
                        busy={creatingTopic()}
                        fullWidth
                        onPress={() => void handleNewTopic()}
                      />
                    </View>
                  </View>
                </SurfaceCard>
              </View>

              <View style={{ paddingHorizontal: extraPad(), paddingTop: 6 }}>
                <Segments
                  testID="bot-detail-tabs"
                  variant="tabs"
                  items={[
                    { label: kit.t('话题', 'Topics'), count: topics().length },
                    { label: kit.t('事项', 'Items'), count: b().needsYouCount || undefined },
                    { label: kit.t('活看板', 'Pages') },
                    { label: kit.t('记忆与连接', 'Memory') },
                  ]}
                  index={tabIndex()}
                  onChange={(i) => tabIndex.set(i)}
                />
              </View>

              {/* Tab 0: Topics */}
              <If when={tabIndex() === 0}>
                <Scroll
                  style={{ flex: 1 }}
                  contentStyle={{
                    paddingHorizontal: 20 + extraPad(),
                    paddingTop: 10,
                    paddingBottom: 40,
                    gap: 12,
                  }}
                >
                  <SurfaceCard>
                    <Row
                      inset={false}
                      hideBorder={topics().filter((t) => t.id !== b().homeConversationId).length === 0}
                      icon="home"
                      iconColor={p().accent}
                      title={kit.t('主对话', 'Home Chat')}
                      subtitle={
                        cleanPreviewText(b().preview) ||
                        kit.t('随时与 Bot 沟通的常驻对话', 'Always-on main thread with this Bot')
                      }
                      right={<Badge label={kit.t('常驻', 'Home')} tone="accent" />}
                      onPress={() => void handleOpenHome()}
                    />
                    <Each
                      of={topics().filter((t) => t.id !== b().homeConversationId)}
                      key={(t) => t.id}
                    >
                      {(thread, idx) => (
                        <Row
                          inset={false}
                          hideBorder={idx() === topics().filter((t) => t.id !== b().homeConversationId).length - 1}
                          unread={thread().unread}
                          title={thread().title || kit.t('未命名话题', 'Untitled topic')}
                          preview={cleanPreviewText(thread().preview) || undefined}
                          subtitle={formatRelativeTime(thread().updatedAt, zh())}
                          right={
                            thread().status === 'running' ? (
                              <RunStatusBadge status="running" />
                            ) : undefined
                          }
                          onPress={() => nav.openChat(props.hostId, thread().id)}
                        />
                      )}
                    </Each>
                  </SurfaceCard>
                </Scroll>
              </If>

              {/* Tab 1: Bot Items */}
              <If when={tabIndex() === 1}>
                <Scroll
                  style={{ flex: 1 }}
                  contentStyle={{
                    paddingHorizontal: 20 + extraPad(),
                    paddingTop: 10,
                    paddingBottom: 40,
                    gap: 12,
                  }}
                >
                  <Scroll horizontal contentStyle={{ gap: 8, flexDirection: 'row' }}>
                    <Each of={ITEM_FILTER_STATUSES} key={(st) => st}>
                      {(st) => (
                        <FilterPill
                          label={itemFilterLabel(st())}
                          count={
                            st() === 'all'
                              ? itemsList().length
                              : itemsList().filter((i) => i.status === st()).length
                          }
                          active={itemFilter() === st()}
                          onPress={() => itemFilter.set(st())}
                        />
                      )}
                    </Each>
                  </Scroll>

                  <If when={itemsLoading() && itemsList().length === 0}>
                    <LoadingView label={kit.t('正在加载 Bot 事项…', 'Loading Bot items…')} />
                  </If>

                  <If
                    when={filteredItems().length > 0}
                    else={
                      <If when={!itemsLoading()}>
                        <EmptyState
                          icon="tasks"
                          title={kit.t('当前分类下没有事项', 'No items in this view')}
                        />
                      </If>
                    }
                  >
                    <SurfaceCard>
                      <Each of={filteredItems()} key={(it) => it.uid}>
                        {(it, idx) => (
                          <Row
                            testID={`bot-item-row-${it().number}`}
                            inset={false}
                            hideBorder={idx() === filteredItems().length - 1}
                            title={`#${it().number} ${it().title}`}
                            preview={it().waitSummary || it().description || undefined}
                            subtitle={formatRelativeTime(it().updatedAt, zh())}
                            right={<RunStatusBadge status={it().status} />}
                            onPress={() => activeItem.set(it())}
                          />
                        )}
                      </Each>
                    </SurfaceCard>
                  </If>
                </Scroll>
              </If>

              {/* Tab 2: Live Bot Pages (WebView + sendPrompt bridge) */}
              <If when={tabIndex() === 2}>
                <Scroll
                  style={{ flex: 1 }}
                  contentStyle={{
                    paddingHorizontal: 20 + extraPad(),
                    paddingTop: 10,
                    paddingBottom: 40,
                    gap: 12,
                  }}
                >
                  <If when={pagesLoading() && pagesList().length === 0}>
                    <LoadingView label={kit.t('正在加载活看板…', 'Loading Live Pages…')} />
                  </If>

                  <If
                    when={pagesList().length > 0}
                    else={
                      <If when={!pagesLoading()}>
                        <EmptyState
                          icon="eye"
                          title={kit.t('暂无活看板页面', 'No Live Pages yet')}
                          body={kit.t(
                            '当 Bot 创建交互式看板或仪表盘页面后，会在这里直接渲染并支持一键回传指令。',
                            'Interactive dashboards published by this Bot appear here with native sendPrompt support.',
                          )}
                        />
                      </If>
                    }
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <Scroll horizontal style={{ flex: 1 }} contentStyle={{ gap: 8, flexDirection: 'row' }}>
                        <Each of={pagesList()} key={(pg) => pg.id}>
                          {(pg) => (
                            <FilterPill
                              label={pg().title}
                              active={selectedPageId() === pg().id}
                              onPress={() => void loadPageHtml(pg())}
                            />
                          )}
                        </Each>
                      </Scroll>
                      <IconButton
                        icon="refresh"
                        label={kit.t('刷新活看板', 'Refresh page')}
                        compact
                        busy={pageHtmlLoading()}
                        onPress={() => void loadPages()}
                      />
                    </View>

                    <SurfaceCard style={{ overflow: 'hidden', minHeight: 280 }}>
                      <If when={pageHtmlLoading()}>
                        <LoadingView label={kit.t('正在渲染活看板…', 'Rendering Live Page…')} />
                      </If>
                      <If when={!pageHtmlLoading() && Boolean(pageHtml())}>
                        <WebView
                          testID="bot-live-page-webview"
                          html={buildThemedHtml(pageHtml()!, p(), kit.dark(), false)}
                          javaScriptEnabled
                          scrollable
                          style={{ width: '100%', height: pageHeight() }}
                          onMessage={(e) => void handleWebViewMessage(e.data)}
                        />
                      </If>
                    </SurfaceCard>
                  </If>
                </Scroll>
              </If>

              {/* Tab 3: Memory, IM Connectors & Cross-Bot Collaborations */}
              <If when={tabIndex() === 3}>
                <Scroll
                  style={{ flex: 1 }}
                  contentStyle={{
                    paddingHorizontal: 20 + extraPad(),
                    paddingTop: 10,
                    paddingBottom: 40,
                    gap: 16,
                  }}
                >
                  <If when={memoryLoading() && !memoryData()}>
                    <LoadingView label={kit.t('正在加载记忆与连接…', 'Loading memory & channels…')} />
                  </If>

                  {/* Memory Editor */}
                  <SurfaceCard padded style={{ gap: 12 }}>
                    <View class="flex-row items-center justify-between">
                      <View style={{ gap: 2 }}>
                        <Txt kind="title">MEMORY.md</Txt>
                        <Txt kind="meta" color={p().muted}>
                          {kit.t('Bot 长期记忆文档（带版本签名冲突保护）', 'Persistent Bot memory with conflict protection')}
                        </Txt>
                      </View>
                      <If when={Boolean(memoryData() && memoryDraft() !== memoryData()!.content)}>
                        <Badge label={kit.t('未保存', 'Unsaved')} tone="warning" />
                      </If>
                    </View>
                    <Field
                      testID="bot-memory-editor"
                      value={memoryDraft()}
                      onChange={(v) => memoryDraft.set(v)}
                      placeholder={kit.t('记录偏好、约定与背景知识…', 'Record preferences, conventions, and context…')}
                      multiline
                      style={{ minHeight: 140 }}
                    />
                    <View class="flex-row gap-2">
                      <KivioButton
                        testID="bot-memory-save"
                        label={kit.t('保存记忆', 'Save Memory')}
                        icon="check"
                        variant="primary"
                        size="sm"
                        disabled={!memoryData() || memoryDraft() === memoryData()!.content}
                        busy={memorySaving()}
                        onPress={() => void handleSaveMemory()}
                      />
                      <KivioButton
                        label={kit.t('刷新', 'Reload')}
                        icon="refresh"
                        variant="secondary"
                        size="sm"
                        onPress={() => void loadMemoryAndChannels()}
                      />
                    </View>
                  </SurfaceCard>

                  {/* IM Connectors */}
                  <SurfaceCard style={{ paddingBottom: 4 }}>
                    <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 }}>
                      <Txt kind="title">{kit.t('IM 连接器', 'IM Connectors')}</Txt>
                    </View>
                    <If
                      when={connectorsList().length > 0}
                      else={
                        <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
                          <Txt kind="meta" color={p().muted}>
                            {kit.t('暂未绑定外部聊天频道。', 'No external IM connectors configured.')}
                          </Txt>
                        </View>
                      }
                    >
                      <Each of={connectorsList()} key={(c) => c.id}>
                        {(conn, idx) => (
                          <Row
                            inset={false}
                            hideBorder={idx() === connectorsList().length - 1}
                            title={conn().name}
                            subtitle={joinMeta(conn().platform, conn().status)}
                            right={
                              <View class="flex-row items-center gap-2">
                                <If when={conn().enabled}>
                                  <IconButton
                                    icon="refresh"
                                    label={kit.t('重连通道', 'Reconnect channel')}
                                    compact
                                    busy={busyChannelId() === conn().id}
                                    onPress={async () => {
                                      busyChannelId.set(conn().id)
                                      try {
                                        await mobile.reconnect(props.hostId, conn().id, props.botId)
                                        kit.notice(kit.t('已触发重新连接', 'Reconnect triggered'), 'success')
                                        void loadMemoryAndChannels()
                                      } catch (err) {
                                        kit.notice(formatHostError(err, kit.t), 'danger')
                                      } finally {
                                        busyChannelId.set(null)
                                      }
                                    }}
                                  />
                                </If>
                                <Toggle
                                  checked={conn().enabled}
                                  disabled={conn().platform === 'imessage' || busyChannelId() === conn().id}
                                  accessibilityLabel={conn().name}
                                  onChange={async (next) => {
                                    busyChannelId.set(conn().id)
                                    try {
                                      await mobile.channelEnabled(props.hostId, props.botId, conn().id, next)
                                      kit.notice(
                                        next ? kit.t('已启用频道', 'Channel enabled') : kit.t('已停用频道', 'Channel disabled'),
                                        'success',
                                      )
                                      void loadMemoryAndChannels()
                                    } catch (err) {
                                      kit.notice(formatHostError(err, kit.t), 'danger')
                                    } finally {
                                      busyChannelId.set(null)
                                    }
                                  }}
                                />
                              </View>
                            }
                          />
                        )}
                      </Each>
                    </If>
                  </SurfaceCard>

                  {/* Cross-Bot Collaborations & Groups */}
                  <SurfaceCard style={{ paddingBottom: 6 }}>
                    <View
                      class="flex-row items-center justify-between"
                      style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 }}
                    >
                      <Txt kind="title">{kit.t('跨 Bot 协作与群组', 'Collaborations & Groups')}</Txt>
                      <If when={otherBots().length > 0}>
                        <KivioButton
                          label={kit.t('交接给其他 Bot', 'Handoff')}
                          icon="send"
                          variant="secondary"
                          size="sm"
                          onPress={() => {
                            const first = otherBots()[0]
                            if (first) {
                              transferTarget.set({
                                hostKey: first.hostKey,
                                botId: first.bot.id,
                                label: joinMeta(first.bot.name, first.hostLabel),
                              })
                            }
                            transferOpen.set(true)
                          }}
                        />
                      </If>
                    </View>

                    <If when={groupsList().length > 0}>
                      <Each of={groupsList()} key={(g) => g.id}>
                        {(grp) => (
                          <Row
                            inset={false}
                            icon="bots"
                            iconColor={p().accent}
                            title={grp().title}
                            subtitle={kit.t(
                              `${grp().members.length} 个成员 · ${grp().posts.length} 条记录`,
                              `${grp().members.length} members · ${grp().posts.length} posts`,
                            )}
                            right={<Badge label={kit.t('发消息', 'Post')} tone="accent" />}
                            onPress={() => groupSheet.set(grp())}
                          />
                        )}
                      </Each>
                    </If>

                    <If
                      when={collabsList().length > 0}
                      else={
                        <If when={groupsList().length === 0}>
                          <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
                            <Txt kind="meta" color={p().muted}>
                              {kit.t('暂无跨 Bot 协作记录。', 'No cross-bot collaborations yet.')}
                            </Txt>
                          </View>
                        </If>
                      }
                    >
                      <Each of={collabsList().slice(0, 10)} key={(c) => c.id}>
                        {(col, idx) => (
                          <Row
                            inset={false}
                            hideBorder={idx() === Math.min(collabsList().length, 10) - 1}
                            title={col().subject || `${col().sender} → ${col().recipient}`}
                            preview={col().body}
                            subtitle={joinMeta(
                              `${col().sender} → ${col().recipient}`,
                              formatRelativeTime(col().createdAt, zh()),
                            )}
                            right={<RunStatusBadge status={col().status} />}
                            onPress={
                              col().sourceConversationId
                                ? () => nav.openChat(props.hostId, col().sourceConversationId!)
                                : undefined
                            }
                          />
                        )}
                      </Each>
                    </If>
                  </SurfaceCard>
                </Scroll>
              </If>

              {/* Bot Item Detail Sheet */}
              <KivioSheet
                testID="bot-item-sheet"
                open={activeItem() !== null}
                onClose={() => activeItem.set(null)}
                title={activeItem() ? `#${activeItem()!.number}` : kit.t('事项详情', 'Item Details')}
              >
                <If when={activeItem()}>
                  {(it) => (
                    <BotItemDetailBody
                      hostId={props.hostId}
                      botId={props.botId}
                      item={it()}
                      onUpdated={() => void loadItems()}
                      onOpenChat={(cid) => {
                        activeItem.set(null)
                        nav.openChat(props.hostId, cid)
                      }}
                    />
                  )}
                </If>
              </KivioSheet>

              {/* Group Post Sheet */}
              <KivioSheet
                open={groupSheet() !== null}
                onClose={() => groupSheet.set(null)}
                title={groupSheet()?.title ?? kit.t('协作群组', 'Bot Group')}
              >
                <View style={{ gap: 12 }}>
                  <Segments
                    noMargin
                    items={[kit.t('提问', 'Question'), kit.t('交接任务', 'Handoff')]}
                    index={groupPostPurpose() === 'question' ? 0 : 1}
                    onChange={(i) => groupPostPurpose.set(i === 0 ? 'question' : 'handoff')}
                  />
                  <Field
                    label={kit.t('发送内容', 'Message')}
                    value={groupPostBody()}
                    onChange={(v) => groupPostBody.set(v)}
                    placeholder={kit.t('向群组内所有 Bot 广播消息…', 'Broadcast to all bots in this group…')}
                    multiline
                  />
                  <KivioButton
                    label={kit.t('发送到群组', 'Post to Group')}
                    variant="primary"
                    disabled={!groupPostBody().trim()}
                    busy={groupPosting()}
                    fullWidth
                    onPress={() => void handlePostGroup()}
                  />
                </View>
              </KivioSheet>

              {/* Cross-Bot Handoff / Transfer Sheet */}
              <KivioSheet
                open={transferOpen()}
                onClose={() => transferOpen.set(false)}
                title={kit.t('发起跨 Bot 协作', 'Cross-Bot Handoff')}
              >
                <View style={{ gap: 12 }}>
                  <Txt kind="label">{kit.t('选择目标 Bot', 'Target Bot')}</Txt>
                  <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                    <Each of={otherBots()} key={(item) => item.key}>
                      {(item) => {
                        const sel = () =>
                          transferTarget()?.hostKey === item().hostKey &&
                          transferTarget()?.botId === item().bot.id
                        return (
                          <FilterPill
                            label={joinMeta(item().bot.name, multiHost() ? item().hostLabel : undefined)}
                            active={sel()}
                            onPress={() =>
                              transferTarget.set({
                                hostKey: item().hostKey,
                                botId: item().bot.id,
                                label: joinMeta(item().bot.name, item().hostLabel),
                              })
                            }
                          />
                        )
                      }}
                    </Each>
                  </View>
                  <Segments
                    noMargin
                    items={[kit.t('交接任务', 'Handoff'), kit.t('请教问题', 'Question')]}
                    index={transferPurpose() === 'handoff' ? 0 : 1}
                    onChange={(i) => transferPurpose.set(i === 0 ? 'handoff' : 'question')}
                  />
                  <Field
                    label={kit.t('协作说明', 'Message')}
                    value={transferBody()}
                    onChange={(v) => transferBody.set(v)}
                    placeholder={kit.t('说明希望对方协助处理的事项…', 'Describe what you want the target Bot to handle…')}
                    multiline
                  />
                  <KivioButton
                    label={kit.t('发送协作请求', 'Send Request')}
                    variant="primary"
                    disabled={!transferTarget() || !transferBody().trim()}
                    busy={transferring()}
                    fullWidth
                    onPress={() => void handleTransfer()}
                  />
                </View>
              </KivioSheet>
            </View>
          )
        }}
      </If>
    </View>
  )
}

export const BotDetails = BotDetailScreen
