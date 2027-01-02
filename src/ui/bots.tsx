import { corners } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { usePrompt } from './prompts'
import { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type ElementRef } from 'react'
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  Keyboard,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Circle } from 'react-native-svg'
import {
  ArrowLeftRight,
  BookOpen,
  CalendarClock,
  Check,
  ChevronRight,
  CloudOff,
  Laptop,
  LayoutTemplate,
  ListChecks,
  MessageCircle,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Send,
  Users,
  Workflow,
  X,
} from 'lucide-react-native'
import { cleanPreviewText, needsDeviceName } from './catalog'
import { MemoryEditor } from './memoryEditor'
import { keepMemoryOpen } from './memoryDraft'
import { botTurn } from './botTurn'
import { mobile, type Bot, type BotItem, type BotPage, type Host } from '../core'
import { MediaFrame } from './mediaFrame'
import { deviceIdentityKey, matchesDeviceFilter } from '../core/devices'
import { formatAgentName } from '../core/decode'
import { observeEscape } from '../system'
import { HtmlCardWebView } from './richMedia'
import { useOptimisticHosts, useStabilizedConnections } from './useLocalStability'
import { BottomSyncPill } from './chatLoading'
import { useKeyboardOpen } from './keyboardView'
import { useScreenFocused } from './motionClock'
import { AnchorPopup } from './phoneMotion'
import { SlideMenu, useMenuTrigger } from './slideMenu'
import type { AnchorRect } from './popupPlacement'
import { BotGlyph } from './glyphs'
import { pluralEn } from './motion'
import { stage } from '../stage'
import { FocusablePressable as Pressable } from './gestures'
import {
  Button,
  Empty,
  Field,
  FilterPill,
  Header,
  IconButton,
  RevealMotion,
  Row,
  SearchToggle,
  Section,
  Sheet,
  SurfaceCard,
  Txt,
  botTint,
  styles,
  touch,
  useKit,
  usePress,
  useReadingExtraPad,
  useRotation,
  useScalePress,
  useTabReselect,
  useWindowMetrics,
  type Translate,
} from './kit'
import {
  ConnectionStatus,
  deviceStatus,
  HostAction,
  Loading,
  RunStatus,
  join,
  machine,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useLoad,
} from './flow'
import { BotFace, resolveBotColor, useOpenBot, useRefresh, useResolvedBotColor } from './home'
import { useMotionActive } from './chatLoading'
import { directoryFeed, isBotWorking } from './feed'
import { DirectoryList } from './directoryList'
import { matchesTerms, searchTerms } from './filters'
import { Exchange } from './collaboration'
import { useIsFocused } from '@react-navigation/native'
import { itemAnswers, showingChat, type Choices } from './routes'
import { ThreadRow } from './workspace'
import { trigger } from './tasks'

function formatLinkKind(kind: string, t: Translate) {
  const key = kind.trim().toLowerCase()
  const labels: Record<string, [string, string]> = {
    delegation: ['跨设备委派', 'Delegation'],
    schedule: ['定时任务', 'Schedule'],
    automation: ['自动化流程', 'Automation'],
    task: ['关联任务', 'Task'],
    conversation: ['关联对话', 'Conversation'],
    topic: ['关联话题', 'Topic'],
    file: ['文件交付物', 'File'],
    url: ['外部链接', 'Link'],
  }
  return Object.hasOwn(labels, key) ? t(labels[key]![0], labels[key]![1]) : kind
}

function findBotWork(host: Host, bot: Bot) {
  const threads = host.threads.filter((x) => x.botId === bot.id || x.id === bot.homeConversationId)
  const runningThread = threads.find((x) => x.status === 'running')
  const working = isBotWorking(bot, runningThread)
  const threadIds = new Set(threads.map((x) => x.id))
  if (bot.homeConversationId) threadIds.add(bot.homeConversationId)
  const pending = host.pending.find((p) => threadIds.has(p.conversationId))
  return { runningThread, working, pending }
}

function WorkingArc({ color, reduceMotion, size = 48 }: { color: string; reduceMotion: boolean; size?: number }) {
  const active = useMotionActive(!reduceMotion)
  const [spin] = useState(() => new Animated.Value(0))
  const half = size / 2
  const radius = half - 1.4
  const circumference = 2 * Math.PI * radius
  const arc = circumference * 0.34
  const gap = circumference - arc

  useEffect(() => {
    if (!active) {
      spin.setValue(0)
      return
    }
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 1800,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [active, spin])

  if (!active) {
    return (
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: half,
          borderWidth: 1.85,
          borderColor: color,
        }}
      />
    )
  }

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute',
        width: size,
        height: size,
        transform: [
          {
            rotate: spin.interpolate({
              inputRange: [0, 1],
              outputRange: ['0deg', '360deg'],
            }),
          },
        ],
      }}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle cx={half} cy={half} r={radius} stroke={color} strokeWidth={1.7} opacity={0.24} fill="none" />
        <Circle
          cx={half}
          cy={half}
          r={radius}
          stroke={color}
          strokeWidth={2.1}
          strokeDasharray={`${arc.toFixed(1)} ${gap.toFixed(1)}`}
          strokeLinecap="round"
          fill="none"
        />
      </Svg>
    </Animated.View>
  )
}

const BotRosterChip = memo(function BotRosterChip({
  host: h,
  bot: b,
  halo,
  working,
  needsYou,
  unread,
  disabled,
  onOpenBot,
  onOpenProfile,
}: {
  host: Host
  bot: Bot
  halo: string
  working: boolean
  needsYou: boolean
  unread: boolean
  disabled: boolean
  onOpenBot: (h: Host, b: Bot) => void
  onOpenProfile: (hostKey: string, botId: string) => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const springPress = useScalePress(reduceMotion, 0.95, disabled)
  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={join(
          b.name,
          working ? t('工作中', 'Working') : undefined,
          needsYou ? t('需要你', 'Needs you') : undefined,
        )}
        disabled={disabled}
        onPressIn={springPress.onPressIn}
        onPressOut={springPress.onPressOut}
        onPress={() => {
          feedback('select')
          onOpenBot(h, b)
        }}
        onLongPress={() => {
          feedback('confirm')
          onOpenProfile(h.key, b.id)
        }}
        style={({ pressed }) => [
          styles.centered,
          {
            width: 60,
            gap: 6,
            opacity: pressed ? 0.78 : b.paused ? 0.52 : 1,
          },
        ]}
      >
        <View
          style={[
            styles.centered,
            {
              width: 46,
              height: 46,
              borderRadius: corners.pill,
              backgroundColor: halo,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: working ? 'transparent' : c.border,
            },
          ]}
        >
          {working && <WorkingArc size={48} color={c.sky} reduceMotion={reduceMotion} />}
          <BotFace bot={b} size={31} />
          {(needsYou || working) && (
            <View
              style={{
                position: 'absolute',
                right: -1,
                bottom: -1,
                width: 12,
                height: 12,
                borderRadius: corners.pill,
                backgroundColor: working ? c.sky : c.warning,
                borderWidth: 2,
                borderColor: c.bg,
              }}
            />
          )}
        </View>
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{
            fontSize: 11.5,
            lineHeight: 15,
            fontWeight: needsYou || unread ? '600' : '500',
            color: needsYou ? c.text : c.secondary,
            textAlign: 'center',
          }}
        >
          {b.name}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

function BotComputerFilter({ hosts, selected, online, select }: {
  hosts: readonly Host[]
  selected?: Host
  online: number
  select: (filter: string | null) => void
}) {
  const { t, feedback } = useKit()
  const trigger = useRef<ElementRef<typeof View>>(null)
  const [opened, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<AnchorRect>()
  const { width, height, fontScale, divider } = useWindowMetrics()
  const keyboard = useKeyboardOpen(opened)
  const focused = useScreenFocused()
  // Measure the actual pill in both the embedded and standalone headers.
  // Wait for the keyboard to leave, then remeasure on rotation or fold changes.
  useEffect(() => {
    if (!focused) setOpen(false)
    if (!opened || !focused || keyboard) {
      setAnchor(undefined)
      return
    }
    let live = true
    const node = trigger.current
    node?.measureInWindow((x, y, w, h) => {
      if (!live || node !== trigger.current) return
      if (w > 0 && h > 0) setAnchor({ x, y, width: w, height: h })
      else setOpen(false)
    })
    return () => { live = false }
  }, [opened, focused, keyboard, width, height, fontScale, divider])

  const label = selected?.label || (hosts.length > 1
    ? t(`${online} 台在线`, `${online} online`)
    : hosts[0]?.label || t('电脑', 'Computer'))
  const title = t('筛选电脑', 'Filter by computer')
  const slide = useMenuTrigger(() => {
    feedback('select')
    Keyboard.dismiss()
    setOpen(true)
  })
  return (
    <>
      <FilterPill
        anchorRef={trigger}
        slide={slide.handlers}
        icon={selected ? machine(selected) : Laptop}
        label={label}
        accessibilityLabel={title}
        expanded={opened}
        active={!!selected}
        onPress={() => {
          Keyboard.dismiss()
          setOpen(!opened)
        }}
      />
      {opened && anchor && (
        <AnchorPopup
          anchor={anchor}
          intent="details"
          cardWidth={Math.min(400, 302 * Math.max(1, fontScale))}
          estimatedHeight={(hosts.length + 1) * 62 * Math.max(1, fontScale) + 6}
          onClose={() => setOpen(false)}
        >
          {(close, maxHeight) => (
            <SlideMenu trigger={slide} maxHeight={maxHeight} label={title} close={close} items={[
              {
                key: 'all',
                icon: Laptop,
                title: t('全部电脑', 'All computers'),
                subtitle: t(`${online} / ${hosts.length} 台在线`, `${online} of ${hosts.length} online`),
                selected: !selected,
                run: () => select(null),
              },
              ...hosts.map(host => {
                const count = t(`${host.bots.length} 个 Bot`, pluralEn(host.bots.length, 'Bot'))
                return {
                  key: 'device:' + host.key,
                  icon: machine(host),
                  title: host.label,
                  subtitle: count,
                  accessibilityLabel: join(host.label, count, deviceStatus(host, t)),
                  selected: selected?.key === host.key,
                  right: <ConnectionStatus host={host} />,
                  run: () => select(deviceIdentityKey(host)),
                }
              }),
            ]} />
          )}
        </AnchorPopup>
      )}
    </>
  )
}

export function Bots({
  embedded = false,
  onConnect,
}: {
  embedded?: boolean
  onConnect?: () => void
} = {}) {
  const { hosts: rawHosts, ready } = useDirectory()
  const reserveSwipe = useContext(ReservePaneSwipe)
  const hosts = useOptimisticHosts(rawHosts)
  const conn = useStabilizedConnections(hosts)
  const { c, dark, t } = useKit()
  const { busy, show } = useOpenBot()
  const { open, selection, tab } = useFlow()
  const [value, set] = useState<string | null>(null)
  useTabReselect('Bots', () => {
    if (value === '') {
      set(null)
    }
  })
  const [hostFilter, setHostFilter] = useState<string | null>(null)
  const refresh = useRefresh()
  const deferred = useDeferredValue(value?.trim())
  const query = value === null ? '' : deferred || ''

  const selectedHost = useMemo(
    () => (hostFilter ? hosts.find((h) => matchesDeviceFilter(h, hostFilter)) : undefined),
    [hosts, hostFilter],
  )
  useEffect(() => {
    if (ready && hostFilter && !selectedHost) setHostFilter(null)
  }, [ready, hostFilter, selectedHost])
  const scopedHosts = useMemo(() => (selectedHost ? [selectedHost] : hosts), [hosts, selectedHost])
  const onlineCount = useMemo(
    () => hosts.filter((h) => conn.displayFor(h).effectiveStatus === 'online').length,
    [hosts, conn],
  )

  const directory = useMemo(() => {
    return directoryFeed(scopedHosts)
      .bots.slice()
      .sort((a, b) => Number(!!b.items) - Number(!!a.items) || b.time - a.time)
      .map((e) => {
        const raw = e.bot!.preview
        const turn = raw && botTurn(raw, t)
        const { runningThread, working, pending } = findBotWork(e.host, e.bot!)
        const previewText = turn ? turn.body || turn.title : raw
        return {
          ...e,
          runningThread,
          working,
          pending,
          preview: previewText ? cleanPreviewText(previewText) : undefined,
          body: turn ? turn.body : undefined,
        }
      })
  }, [scopedHosts, t])

  const entries = useMemo(() => {
    const terms = searchTerms(query)
    return terms.length
      ? directory.filter((e) =>
          matchesTerms(
            terms,
            e.bot!.name,
            e.preview,
            e.body,
            e.bot!.agent,
            e.host.label,
            e.items ? '待处理 Needs you' : undefined,
            e.working ? '工作中 Working' : undefined,
            e.bot!.paused ? '已暂停 Paused' : undefined,
          ),
        )
      : directory
  }, [directory, query])

  const multi = hosts.length > 1
  const urgentBot = useMemo(() => (!query ? entries.find((e) => !!e.items || !!e.pending) : undefined), [entries, query])
  const urgentNeedsItemLoad = Boolean(
    urgentBot && !urgentBot.pending && urgentBot.items && urgentBot.host.status === 'online' && urgentBot.bot?.id,
  )
  const urgentItems = useLoad(
    () => mobile.items(urgentBot!.host.key, urgentBot!.bot!.id),
    [urgentBot?.host.key, urgentBot?.bot?.id, urgentBot?.items],
    urgentNeedsItemLoad,
  )
  const urgentNeedsYouItem = useMemo(
    () => urgentItems.data?.find((item) => item.status === 'needs_you'),
    [urgentItems.data],
  )

  const handleOpenBot = useCallback(
    (h: Host, b: Bot) => {
      void show(h, b)
    },
    [show],
  )
  const handleOpenProfile = useCallback(
    (hostKey: string, botId: string) => {
      open({ name: 'bot', hostId: hostKey, id: botId })
    },
    [open],
  )
  const handleOpenUrgent = useCallback(() => {
    if (!urgentBot) return
    const h = urgentBot.host
    const b = urgentBot.bot!
    const p = urgentBot.pending
    if (p) {
      open({
        name: 'chat',
        hostId: h.key,
        conversationId: p.conversationId,
        interactionId: p.interactionId,
        fromEvent: true,
        runId: p.runId,
      })
    } else if (b.needsYouCount) {
      open({ name: 'bot', hostId: h.key, id: b.id })
    } else {
      void show(h, b)
    }
  }, [urgentBot, open, show])
  const keyExtractor = useCallback((e: (typeof entries)[number]) => e.key, [])
  const listHeader = useMemo(
    () =>
      !query && entries.length > 0 ? (
        <View>
          {/* Uniform 46pt circular colleague bar with 11% self-tint halo & single-color sky working ring */}
          <ScrollView
            horizontal
            onTouchStart={reserveSwipe}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: 20,
              paddingTop: 4,
              paddingBottom: 12,
              gap: 16,
            }}
            style={{
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderColor: c.border,
            }}
          >
            {entries.slice(0, 12).map((e) => {
              const b = e.bot!
              const h = e.host
              const tint = botTint(resolveBotColor(b, hosts), b.avatar || b.id, dark)
              const working = e.working
              const needsYou = !!e.items
              return (
                <BotRosterChip
                  key={e.key}
                  host={h}
                  bot={b}
                  halo={tint.halo}
                  working={working}
                  needsYou={needsYou}
                  unread={!!e.unread}
                  disabled={busy}
                  onOpenBot={handleOpenBot}
                  onOpenProfile={handleOpenProfile}
                />
              )
            })}
          </ScrollView>

          {/* Clean white bordered Quick-Decision card when a Bot colleague needs an answer */}
          {urgentBot && (
            <BotQuickDecisionCard
              entry={urgentBot}
              needsYouItem={urgentNeedsYouItem}
              busy={busy}
              onOpen={handleOpenUrgent}
            />
          )}
        </View>
      ) : undefined,
    [query, entries, c.border, hosts, dark, busy, handleOpenBot, handleOpenProfile, urgentBot, urgentNeedsYouItem, handleOpenUrgent, reserveSwipe],
  )
  const listEmpty = useMemo(
    () => (
      <Empty
        icon={query ? Search : BotGlyph}
        title={
          query
            ? t('没有匹配结果', 'No matches')
            : hosts.length
              ? t('暂无 Bot', 'No Bots yet')
              : t('尚未连接电脑', 'No computers yet')
        }
        body={
          query
            ? t('试试电脑名、代理名或“待处理”。', 'Try a computer, agent or “Needs you”.')
            : hosts.length
              ? t(
                  '在电脑上创建长期协作的 Bot 同事，然后下拉刷新。',
                  'Create a Bot colleague on your computer, then pull to refresh.',
                )
              : undefined
        }
      >
        {query ? (
          <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => set('')} />
        ) : !hosts.length ? (
          <Button
            label={t('前往连接电脑', 'Connect a computer')}
            onPress={() => (onConnect ? onConnect() : tab('Home'))}
          />
        ) : null}
      </Empty>
    ),
    [query, hosts.length, t, tab, onConnect],
  )
  const renderBotItem = useCallback(
    ({ item: e }: { item: (typeof entries)[number] }) => {
      const h = e.host
      const b = e.bot!
      const duplicate = needsDeviceName(h, hosts, (other) => other.bots.some((bot) => bot.name === b.name))
      const showHost = (duplicate || multi) && h.label
      const stale = conn.quietFreshness(h, t)
      const working = e.working
      const message = query && e.body ? join(e.preview, e.body) : e.preview || formatAgentName(b.agent) || t('点击开始对话', 'Tap to chat')
      const selected =
        showingChat(selection, h.key, b.homeConversationId) ||
        (selection?.name === 'bot' && selection.hostId === h.key && selection.id === b.id)

      return (
        <BotMessageRow
          host={h}
          bot={b}
          hostLabel={showHost || undefined}
          stale={stale || undefined}
          message={message}
          query={!!query}
          items={e.items || 0}
          unread={!!e.unread}
          working={working}
          workingSince={e.runningThread?.updatedAt}
          selected={selected}
          disabled={busy}
          onOpenBot={handleOpenBot}
          onOpenProfile={handleOpenProfile}
        />
      )
    },
    [hosts, multi, conn, t, query, selection, busy, handleOpenBot, handleOpenProfile],
  )

  return (
    <>
      <Header
        title="Bots"
        borderless={embedded}
        noTopInset={embedded}
        search={{
          value,
          onChange: set,
          placeholder: t('搜索 Bot、回复或电脑', 'Find a Bot, reply or computer'),
        }}
        right={
          <View style={[styles.row, { gap: 6 }]}>
            {!!hosts.length && (
              <BotComputerFilter
                hosts={hosts}
                selected={selectedHost}
                online={onlineCount}
                select={setHostFilter}
              />
            )}
            <SearchToggle value={value} change={set} />
          </View>
        }
      />
      <DirectoryList
        reselectTab="Bots"
        filter={JSON.stringify([hostFilter, query])}
        data={entries}
        keyExtractor={keyExtractor}
        refreshControl={refresh}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        renderItem={renderBotItem}
      />
      <BottomSyncPill
        visible={scopedHosts.some((h) => conn.displayFor(h).showSyncBar)}
        aboveDock
      />
    </>
  )
}

const BotQuickDecisionCard = memo(function BotQuickDecisionCard({
  entry,
  needsYouItem,
  busy,
  onOpen,
}: {
  entry: {
    host: Host
    bot?: Bot
    items?: number
    pending?: Host['pending'][number]
    preview?: string
  }
  needsYouItem?: BotItem
  busy: boolean
  onOpen: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const press = usePress(() => {
    feedback('select')
    onOpen()
  })
  const springPress = useScalePress(reduceMotion, 0.982, busy)
  const b = entry.bot!
  const p = entry.pending
  const question = p?.questions?.[0]
  const itemCount = entry.items || 1
  const itemPrompt =
    needsYouItem?.question?.asks?.[0]?.question?.trim() ||
    needsYouItem?.title?.trim() ||
    undefined
  const prompt = p
    ? question?.prompt?.trim() ||
      p.title?.trim() ||
      t('有新的提问等待你的回复', 'New question waiting for your reply')
    : itemPrompt ||
      t(`${itemCount} 个工作事项待你确认`, `${pluralEn(itemCount, 'item needs', 'items need')} your review`)
  const options = p ? question?.options?.slice(0, 2) || [] : []
  const kindLabel =
    p?.kind === 'approval' || p?.kind === 'consent'
      ? t('待你批准', 'Approval needed')
      : p
        ? t('需要你回答', 'Needs your answer')
        : t('待你确认', 'Needs your review')

  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <SurfaceCard
        style={{
          marginHorizontal: 20,
          marginTop: 12,
          marginBottom: 4,
          borderRadius: corners.card,
        }}
      >
        <Pressable
          {...press}
          onPressIn={() => {
            press.onPressIn?.()
            springPress.onPressIn()
          }}
          onPressOut={springPress.onPressOut}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={join(b.name, kindLabel, prompt)}
          style={({ pressed }) => ({
            padding: 14,
            gap: 8,
            backgroundColor: pressed ? c.surface : undefined,
          })}
        >
        <View style={[styles.row, { gap: 6 }]}>
          <View style={{ width: 6, height: 6, borderRadius: corners.pill, backgroundColor: c.warning, flexShrink: 0 }} />
          <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1, minWidth: 0, color: c.warning, fontWeight: '600' }}>
            {join(b.name, kindLabel)}
          </Txt>
          <ChevronRight size={15} strokeWidth={1.75} color={c.muted} />
        </View>
        <Txt numberOfLines={2} style={{ fontSize: 15, lineHeight: 21, fontWeight: '500', color: c.text }}>
          {prompt}
        </Txt>
        {options.length > 0 && (
          <View style={[styles.wrap, { gap: 6, paddingTop: 2 }]}>
            {options.map((opt) => (
              <View
                key={opt.label}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: corners.pill,
                  backgroundColor: c.surface,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.border,
                }}
              >
                <Txt kind="meta" numberOfLines={1} style={{ color: c.text, fontWeight: '500', maxWidth: 160 }}>
                  {opt.label}
                </Txt>
              </View>
            ))}
          </View>
        )}
        </Pressable>
      </SurfaceCard>
    </Animated.View>
  )
})

const BotMessageRow = memo(function BotMessageRow({
  host: h,
  bot: b,
  hostLabel,
  stale,
  message,
  query,
  items,
  unread,
  working,
  workingSince,
  selected,
  disabled,
  onOpenBot,
  onOpenProfile,
}: {
  host: Host
  bot: Bot
  hostLabel?: string
  stale?: string
  message: string
  query: boolean
  items: number
  unread: boolean
  working: boolean
  workingSince?: number
  selected: boolean
  disabled: boolean
  onOpenBot: (h: Host, b: Bot) => void
  onOpenProfile: (hostKey: string, botId: string) => void
}) {
  const { c, t, reduceMotion } = useKit()
  const handleOpen = useCallback(() => onOpenBot(h, b), [onOpenBot, h, b])
  const handleProfile = useCallback(() => onOpenProfile(h.key, b.id), [onOpenProfile, h.key, b.id])
  const intent = b.homeConversationId ? () => mobile.prefetch(h.key, b.homeConversationId!) : undefined
  const press = usePress(handleOpen, intent)
  const suffix = join(hostLabel, b.paused && t('已暂停', 'Paused'), stale)
  const subtitleLine = join(suffix, message)

  return (
    <View style={{ position: 'relative' }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          marginHorizontal: 8,
          marginVertical: 1,
          borderRadius: corners.field,
          borderCurve: 'continuous',
          backgroundColor: selected ? c.soft : undefined,
          borderWidth: selected ? StyleSheet.hairlineWidth : 0,
          borderColor: selected ? c.softLine : 'transparent',
          overflow: 'hidden',
        }}
      >
        <Pressable
          {...press}
          disabled={disabled}
          onLongPress={handleProfile}
          accessibilityRole="button"
          accessibilityState={{ selected, disabled }}
          accessibilityLabel={join(
            items ? t(`待处理 ${items}`, `${items} need you`) : undefined,
            b.name,
            suffix,
            working && t('工作中', 'Working'),
            message,
            b.updatedAt ? stamp(b.updatedAt, true) : undefined,
            unread && t('未读', 'Unread'),
          )}
          style={({ pressed }) => [
            styles.row,
            {
              flex: 1,
              gap: 12,
              paddingStart: 12,
              paddingEnd: 12,
              paddingVertical: 11,
              minHeight: 62,
              alignItems: 'center',
              borderRadius: corners.field,
              borderCurve: 'continuous',
              backgroundColor:
                pressed && Platform.OS !== 'android' ? (selected ? c.softDeep : c.hover) : undefined,
            },
          ]}
        >
        <View style={[styles.centered, { width: 40, height: 40, opacity: b.paused ? 0.48 : 1 }]}>
          {working && <WorkingArc size={44} color={c.sky} reduceMotion={reduceMotion} />}
          <BotFace bot={b} size={38} />
          {(items > 0 || working) && (
            <View
              style={{
                position: 'absolute',
                right: -1,
                bottom: -1,
                width: 11,
                height: 11,
                borderRadius: corners.pill,
                backgroundColor: working ? c.sky : c.warning,
                borderWidth: 2,
                borderColor: c.bg,
              }}
            />
          )}
        </View>

        <View style={{ flex: 1, gap: 3 }}>
          <View style={[styles.row, { gap: 8 }]}>
            <Txt
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: 15,
                lineHeight: 21,
                fontWeight: unread || items > 0 ? '600' : '500',
                color: c.text,
              }}
            >
              {b.name}
            </Txt>
            {working ? (
              <View style={{ flexShrink: 0 }}>
                <RunStatus value="Working" since={workingSince} showLabel />
              </View>
            ) : b.updatedAt ? (
              <Txt kind="meta">{stamp(b.updatedAt)}</Txt>
            ) : null}
          </View>

          <View style={[styles.row, { gap: 8 }]}>
            <Txt
              numberOfLines={query ? 2 : 1}
              ellipsizeMode="tail"
              style={{
                flex: 1,
                fontSize: 13,
                lineHeight: 18,
                color: unread || items > 0 ? c.secondary : c.muted,
              }}
            >
              {subtitleLine}
            </Txt>
            {items > 0 ? (
              <View
                style={{
                  minWidth: 19,
                  height: 19,
                  paddingHorizontal: 6,
                  borderRadius: corners.pill,
                  justifyContent: 'center',
                  alignItems: 'center',
                  backgroundColor: c.warningSoft,
                }}
              >
                <Txt kind="meta" style={{ fontSize: 11.5, lineHeight: 15, color: c.warning, fontWeight: '600' }}>
                  {items > 99 ? '99+' : items}
                </Txt>
              </View>
            ) : unread ? (
              <View
                style={[
                  styles.centered,
                  {
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 5,
                    borderRadius: corners.pill,
                    backgroundColor: c.prominent,
                  },
                ]}
              >
                <Txt style={{ fontSize: 11, lineHeight: 14, fontWeight: '600', color: c.onProminent }}>
                  1
                </Txt>
              </View>
            ) : null}
          </View>
        </View>
        </Pressable>
      </View>
      {!selected && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            height: StyleSheet.hairlineWidth,
            backgroundColor: c.border,
            start: 72,
            end: 20,
            bottom: 0,
          }}
        />
      )}
    </View>
  )
})

export function BotDetails({ host: h, id }: { host: Host; id: string }) {
  const flow = useFlow()
  const { t, c, dark, zh, feedback, reduceMotion } = useKit()
  const hostList = useMemo(() => [h], [h])
  const conn = useStabilizedConnections(hostList)
  const { run, busy } = useAction()
  const { show, busy: opening } = useOpenBot()
  const bot = h.bots.find((b) => b.id === id)
  const resolvedBotColor = useResolvedBotColor(bot)
  const [title, enter] = useState('')
  const [newTopic, create] = useState(false)
  const [itemLimit, more] = useState(5)
  const online = h.status === 'online'
  const focused = useIsFocused()
  const items = useLoad(
    () => mobile.items(h.key, id),
    [h.key, id, bot?.needsYouCount],
    !!bot && online && focused && stage >= 2,
  )
  const pages = useLoad(
    () => (mobile.botPages ? mobile.botPages(h.key, id).catch(() => []) : Promise.resolve([])),
    [h.key, id],
    !!bot && online && focused && stage >= 2,
  )
  const [activePage, setActivePage] = useState<BotPage | null>(null)
  const [showPeers, peers] = useState(false)
  const peersChevron = useRotation(showPeers, reduceMotion, '0deg', '90deg')
  const [manage, setManage] = useState<'memory' | 'connectors'>()
  const allowed = !!bot && keepMemoryOpen(h)
  useEffect(() => {
    if (!allowed) setManage(undefined)
  }, [allowed])
  const jobs = useLoad(
    () => mobile.collaborations(h.key, id),
    [h.key, id, h.collaborationSeq ?? 0],
    showPeers && online && focused,
  )
  if (!bot)
    return (
      <>
        <Header onBack={flow.back} title="Bot" />
        <Empty title={t('未找到 Bot', 'Bot unavailable')} />
      </>
    )
  const tint = botTint(resolvedBotColor, bot.avatar || bot.id, dark)
  const { runningThread, working: botWorking } = findBotWork(h, bot)
  const attention = items.data?.filter((x) => x.status === 'needs_you') || []
  const others = items.data?.filter((x) => x.status !== 'needs_you') || []
  const threads = h.threads
    .filter((x) => x.botId === bot.id && x.id !== bot.homeConversationId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const plans = h.tasks.filter(
    (x) =>
      x.botIds?.includes(id) ||
      (x.conversationId &&
        (x.conversationId === bot.homeConversationId || threads.some((y) => y.id === x.conversationId))),
  )
  const extraPad = useReadingExtraPad()
  const insets = useSafeAreaInsets()
  const stale = conn.quietFreshness(h, t)
  return (
    <>
      <Header
        title={t('Bot 资料', 'Bot profile')}
        subtitle={join(h.label, stale)}
        onBack={flow.back}
        right={<HostAction host={h} />}
      />
      <BottomSyncPill visible={conn.anySyncBar} />
      <FlatList
        data={threads}
        contentContainerStyle={{ paddingBottom: 28 + insets.bottom, paddingHorizontal: extraPad }}
        keyExtractor={(x) => x.id}
        renderItem={({ item }) => <ThreadRow host={h} thread={item} multi={false} staleText={stale} hideOwner />}
        refreshControl={
          <RefreshControl
            colors={[c.accent]}
            tintColor={c.accent}
            refreshing={busy}
            onRefresh={() =>
              run(async () => {
                await mobile.refresh()
                items.reload()
                pages.reload()
                jobs.reload()
              })
            }
          />
        }
        ListFooterComponent={
          h.hasOlder && online ? (
            <View style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
              <Button
                variant="plain"
                label={t('加载较早话题', 'Load older topics')}
                onPress={() => run(() => mobile.loadAll(h.key))}
                busy={busy}
              />
            </View>
          ) : undefined
        }
        ListHeaderComponent={
          <>
            <View
              style={{
                paddingHorizontal: 20,
                paddingTop: 18,
                paddingBottom: 16,
                gap: 14,
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderColor: c.border,
              }}
            >
              <View style={[styles.row, { gap: 14 }]}>
                <View
                  style={[
                    styles.centered,
                    {
                      width: 60,
                      height: 60,
                      borderRadius: corners.pill,
                      backgroundColor: tint.halo,
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: botWorking ? 'transparent' : c.border,
                    },
                  ]}
                >
                  {botWorking && <WorkingArc size={62} color={c.sky} reduceMotion={reduceMotion} />}
                  <BotFace bot={bot} size={42} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View style={[styles.row, { gap: 8 }]}>
                    <Txt kind="headline" numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1, fontSize: 20, lineHeight: 26 }}>
                      {bot.name}
                    </Txt>
                    {botWorking && (
                      <View style={{ flexShrink: 0 }}>
                        <RunStatus value="Working" since={runningThread?.updatedAt} showLabel />
                      </View>
                    )}
                  </View>
                  <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail">
                    {join(formatAgentName(bot.agent) || 'Kivio Bot', h.label, bot.paused && t('已暂停', 'Paused'))}
                  </Txt>
                </View>
              </View>
              <View style={[styles.wrap, { gap: 10 }]}>
                {(bot.homeConversationId || h.writable) && (
                  <View style={{ flexGrow: 1, flexBasis: 132 }}>
                    <Button
                      busy={opening}
                      icon={MessageCircle}
                      label={t('主对话', 'Main chat')}
                      onPress={() => show(h, bot)}
                    />
                  </View>
                )}
                {h.writable && (
                  <View style={{ flexGrow: 1, flexBasis: 132 }}>
                    <Button
                      variant="secondary"
                      icon={Plus}
                      label={t('新话题', 'New topic')}
                      onPress={() => create(true)}
                    />
                  </View>
                )}
              </View>
            </View>
            {stage >= 2 && (
              <>
                <Section
                  title={t('工作事项', 'Items')}
                  count={items.data?.length || undefined}
                  highlight={attention.length > 0}
                  action={
                    online
                      ? { label: t('刷新', 'Refresh'), onPress: items.reload, disabled: items.busy }
                      : undefined
                  }
                />
                <Loading state={items} />
                {[...attention, ...others.slice(0, itemLimit)].map((item) => (
                  <Row
                    key={item.uid}
                    title={item.title}
                    titleLines={2}
                    unread={item.status === 'needs_you'}
                    subtitle={join('#' + item.number, item.waitSummary || item.closeNote || item.description)}
                    right={<RunStatus value={item.status} />}
                    onPress={() => flow.open({ name: 'item', hostId: h.key, botId: id, id: item.uid })}
                  />
                ))}
                {others.length > itemLimit && (
                  <View style={{ paddingHorizontal: 20, paddingVertical: 4 }}>
                    <Button
                      variant="plain"
                      label={t('查看更多事项', 'More items')}
                      onPress={() => more(itemLimit + 20)}
                    />
                  </View>
                )}
                {!items.data?.length && !items.busy && !items.failure && (
                  <Txt kind="meta" style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
                    {online ? t('暂无事项', 'No items') : t('请连接电脑查看', 'Reconnect to view items')}
                  </Txt>
                )}
                {!!pages.data?.length && (
                  <>
                    <Section title={t('交互页面', 'Pages')} count={pages.data.length} />
                    {pages.data.map((p) => (
                      <Row
                        key={p.id}
                        icon={LayoutTemplate}
                        title={p.title}
                        subtitle={join(
                          `/${p.slug}`,
                          p.revision > 1 && `v${p.revision}`,
                          p.updatedAt ? stamp(p.updatedAt) : undefined,
                        )}
                        onPress={() => {
                          feedback('select')
                          setActivePage(p)
                        }}
                      />
                    ))}
                  </>
                )}
                <Section title={t('协作', 'Collaboration')} />
                {h.full && stage >= 3 && h.capabilities.botGroups !== true && (
                  <Txt kind="meta" style={{ paddingHorizontal: 20, paddingBottom: 4 }}>
                    {t(
                      '更新电脑端后可使用同机 Bot 群组。',
                      'Update the Host to use Bot groups on this computer.',
                    )}
                  </Txt>
                )}
                {h.full && stage >= 3 && h.capabilities.botGroups === true && (
                  <Row
                    icon={Users}
                    title={t('群组', 'Groups')}
                    onPress={() => flow.open({ name: 'team', mode: 'groups', hostId: h.key, botId: id })}
                  />
                )}
                {h.full && h.writable && bot.homeConversationId && (
                  <Row
                    icon={Send}
                    title={t('跨设备委派', 'Cross-device delegation')}
                    onPress={() => flow.open({ name: 'team', mode: 'transfer', hostId: h.key, botId: id })}
                  />
                )}
                <Row
                  icon={ArrowLeftRight}
                  title={t('协作与回传', 'Collaboration and replies')}
                  right={
                    <Animated.View style={peersChevron}>
                      <ChevronRight size={17} strokeWidth={1.75} color={c.muted} />
                    </Animated.View>
                  }
                  onPress={() => {
                    feedback('select')
                    peers(!showPeers)
                  }}
                />
                {showPeers && (
                  <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
                    <Loading state={jobs} />
                    {!jobs.busy && !jobs.failure && !jobs.data?.length && (
                      <Txt kind="meta" style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
                        {online
                          ? t('暂无协作记录', 'No collaboration history')
                          : t('请连接电脑查看', 'Reconnect to view collaborations')}
                      </Txt>
                    )}
                    {jobs.data?.map((job) => (
                      <Exchange key={job.id} host={h} job={job} botId={id} onRetried={jobs.reload} />
                    ))}
                  </RevealMotion>
                )}
              </>
            )}
            {!!plans.length && <Section title={t('关联任务', 'Linked tasks')} />}
            {plans.map((x) => (
              <Row
                key={x.kind + x.id}
                title={x.name}
                titleLines={2}
                icon={x.kind === 'schedule' ? CalendarClock : Workflow}
                subtitle={trigger(x, zh)}
                onPress={() => flow.open({ name: 'task', hostId: h.key, id: x.id, kind: x.kind })}
              />
            ))}
            {h.full && stage >= 3 && online && (
              <>
                <Section title={t('管理', 'Manage')} />
                <Row icon={BookOpen} title={t('记忆', 'Memory')} onPress={() => setManage('memory')} />
                <Row
                  icon={Plug}
                  title={t('消息渠道', 'Connectors')}
                  onPress={() => setManage('connectors')}
                />
              </>
            )}
            {(!!threads.length || (h.hasOlder && online)) && (
              <Section title={t('历史话题', 'Topics')} count={threads.length || undefined} />
            )}
          </>
        }
      />
      {newTopic && (
        <Sheet title={t('新话题', 'New topic')} close={() => create(false)}>
          <View style={styles.pad}>
            <Field label={t('话题名称', 'Topic title')} value={title} onChangeText={enter} />
            <Button
              busy={busy}
              disabled={!title.trim() || !h.writable}
              label={t('创建', 'Create')}
              onPress={() =>
                run(async () => {
                  const conversationId = await mobile.botChat(h.key, id, title.trim())
                  create(false)
                  enter('')
                  if (flow.isVisible()) flow.open({ name: 'chat', hostId: h.key, conversationId })
                })
              }
            />
          </View>
        </Sheet>
      )}
      {manage === 'memory' && allowed && (
        <MemoryEditor
          key={JSON.stringify([h.key, h.environmentId, bot.id])}
          host={h}
          bot={bot}
          close={() => setManage(undefined)}
        />
      )}
      {manage === 'connectors' && h.full && online && (
        <Channels host={h} bot={bot} close={() => setManage(undefined)} />
      )}
      {activePage && (
        <BotPageViewerModal
          host={h}
          bot={bot}
          page={activePage}
          onClose={() => setActivePage(null)}
        />
      )}
    </>
  )
}

function BotPageViewerModal({
  host: h,
  bot,
  page,
  onClose,
}: {
  host: Host
  bot: Bot
  page: BotPage
  onClose: () => void
}) {
  const { c, t, feedback, notice } = useKit()
  const flow = useFlow()
  const [attempt, setAttempt] = useState(0)
  const [html, setHtml] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)


  useEffect(() => {
    if (!mobile.readBotPageHtml || h.status !== 'online') {
      setLoading(false)
      setFailed(true)
      return
    }
    let active = true
    setLoading(true)
    setFailed(false)
    mobile
      .readBotPageHtml(h.key, bot.id, page.id)
      .then((content) => {
        if (active) setHtml(content)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [h.key, h.status, bot.id, page.id, attempt])

  const handleSendPrompt = (prompt: string) => {
    const clean = prompt.trim()
    if (!clean) return
    const targetCid = page.sourceConversationId || bot.homeConversationId
    if (!targetCid) {
      notice(t('请先打开 Bot 主对话再发送', 'Open the Bot chat first'))
      return
    }
    if (h.status === 'online' && h.writable) {
      feedback('confirm')
      flow.open({ name: 'chat', hostId: h.key, conversationId: targetCid })
      void mobile.send(h.key, targetCid, clean).catch(() => {
        void mobile.draft(h.key, targetCid, clean).catch(() => {})
      })
      return
    }
    feedback('select')
    void mobile.draft(h.key, targetCid, clean).catch(() => {})
    flow.open({ name: 'chat', hostId: h.key, conversationId: targetCid })
    notice(t('已填入输入框', 'Added to input'))
  }

  return (
    <MediaFrame title={page.title} subtitle={join(bot.name,`/${page.slug}`,page.revision>1&&`v${page.revision}`)}
      onClose={onClose} actions={<IconButton icon={RefreshCw} size={17} color={c.muted}
        label={t('重新加载','Reload')} onPress={()=>setAttempt(n=>n+1)}/>}>
      {dismiss=>html ? (
          <HtmlCardWebView
            html={html}
            title={page.title}
            initialHeight={page.height}
            inline={false}
            onSendPrompt={prompt=>dismiss(()=>handleSendPrompt(prompt))}
          />
        ) : loading ? (
          <View style={[styles.centered, { flex: 1, gap: 10 }]}>
            <ActivityIndicator size="small" color={c.accent} />
            <Txt kind="meta">{t('正在加载 Bot 页面…', 'Loading Bot page…')}</Txt>
          </View>
        ) : (
          <View style={[styles.centered, { flex: 1, padding: 24, gap: 12 }]}>
            <Txt kind="meta" style={{ textAlign: 'center', color: c.muted }}>
              {failed
                ? t('暂未能读取此页面，请确认电脑在线并已更新。', 'Could not load this page. Make sure your computer is online and up to date.')
                : t('页面暂无内容', 'Empty page')}
            </Txt>
            <Button
              variant="secondary"
              icon={RefreshCw}
              label={t('重试', 'Retry')}
              onPress={() => setAttempt((n) => n + 1)}
            />
          </View>
        )}
    </MediaFrame>
  )
}

function Channels({ host: h, bot, close }: { host: Host; bot: Bot; close: () => void }) {
  const { t, c } = useKit()
  const ask = usePrompt()
  const { run, busy } = useAction()
  const channels = useLoad(() => mobile.connectors(h.key, bot.id), [h.key, bot.id])
  const [error, fail] = useState('')
  return (
    <Sheet title={t('消息渠道', 'Connectors')} close={close}>
      <View style={styles.pad}>
        <Loading state={channels} />
        {!!error && <Txt style={{ color: c.danger }}>{error}</Txt>}
        {channels.data?.map((x) => (
          <SurfaceCard key={x.id}>
            <Row
              inset={false}
              hideBorder={!h.writable}
              title={x.name}
              subtitle={join(x.platform, x.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled'))}
              right={<RunStatus value={x.status} />}
            />
            {h.writable && (
              <View style={[styles.wrap, { padding: 12 }]}>
                {x.enabled && (
                  <Button
                    variant="secondary"
                    icon={RefreshCw}
                    label={t('重连', 'Reconnect')}
                    disabled={busy}
                    onPress={() =>
                      run(async () => {
                        fail('')
                        await mobile.reconnect(h.key, x.id, bot.id)
                        channels.reload()
                      }, fail)
                    }
                  />
                )}
                {x.platform.toLowerCase() !== 'imessage' && (
                  <Button
                    variant={x.enabled ? 'danger' : 'primary'}
                    disabled={busy || channels.busy}
                    label={x.enabled ? t('停用渠道', 'Disable connector') : t('启用渠道', 'Enable connector')}
                    onPress={() => {
                      const action = x.enabled
                        ? t('停用渠道', 'Disable connector')
                        : t('启用渠道', 'Enable connector')
                      ask(action, join(h.label, bot.name, x.name), [
                        { text: t('取消', 'Cancel'), style: 'cancel' },
                        {
                          text: action,
                          style: x.enabled ? 'destructive' : 'default',
                          onPress: () =>
                            run(async () => {
                              fail('')
                              await mobile.channelEnabled(h.key, bot.id, x.id, !x.enabled)
                              channels.reload()
                            }, fail),
                        },
                      ])
                    }}
                  />
                )}
              </View>
            )}
          </SurfaceCard>
        ))}
        {channels.data?.length === 0 && (
          <Txt kind="meta" style={{ textAlign: 'center', paddingVertical: 16 }}>
            {t('暂无已配置的消息渠道', 'No connectors configured')}
          </Txt>
        )}
      </View>
    </Sheet>
  )
}

export function BotItemView({ host: h, botId, id }: { host: Host; botId: string; id: string }) {
  const { back, open } = useFlow()
  const { t, c } = useKit()
  const hostList = useMemo(() => [h], [h])
  const conn = useStabilizedConnections(hostList)
  const details = useLoad(() => mobile.items(h.key, botId), [h.key, botId], h.status === 'online')
  const item = details.data?.find((x) => x.uid === id)
  const name = h.bots.find((bot) => bot.id === botId)?.name
  const [comment, set] = useState('')
  const { run, busy } = useAction()
  const extraPad = useReadingExtraPad()
  const insets = useSafeAreaInsets()
  return (
    <>
      <Header
        onBack={back}
        title={join(t('工作事项', 'Item'), item && '#' + item.number)}
        subtitle={join(h.label, name, conn.quietFreshness(h, t))}
        right={<HostAction host={h} />}
      />
      <BottomSyncPill visible={conn.anySyncBar} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.pad,
          { paddingHorizontal: 20 + extraPad, paddingBottom: 28 + insets.bottom },
        ]}
        refreshControl={
          <RefreshControl
            colors={[c.accent]}
            tintColor={c.accent}
            refreshing={details.busy}
            onRefresh={details.reload}
          />
        }
      >
        <Loading state={details} />
        {item && (
          <>
            <View style={{ gap: 6 }}>
              <Txt kind="headline" style={{ fontSize: 19, lineHeight: 26 }} selectable>
                {item.title}
              </Txt>
              <View style={[styles.row, { gap: 6, minWidth: 0 }]}>
                <RunStatus value={item.status} />
                <Txt kind="meta" style={{ color: c.muted }}>
                  ·
                </Txt>
                <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ flexShrink: 1, minWidth: 0 }}>
                  {stamp(item.updatedAt, true)}
                </Txt>
              </View>
            </View>
            {!!item.description && <Txt selectable>{item.description}</Txt>}
            {!!item.doneMeans && (
              <SurfaceCard style={{ padding: 14, gap: 6 }}>
                <View style={styles.row}>
                  <ListChecks color={c.secondary} strokeWidth={1.75} size={17} />
                  <Txt kind="label" style={{ flex: 1 }}>
                    {t('完成标准', 'Completion criteria')}
                  </Txt>
                </View>
                <Txt style={{ color: c.secondary }} selectable>
                  {item.doneMeans}
                </Txt>
              </SurfaceCard>
            )}
            {!!item.waitSummary && <Txt style={{ color: c.secondary }}>{item.waitSummary}</Txt>}
            {!!item.closeNote && <Txt style={{ color: c.secondary }}>{item.closeNote}</Txt>}
            {item.status === 'needs_you' && item.question && (
              <Decision key={item.version} host={h} item={item} reload={details.reload} />
            )}
            <Button
              variant="secondary"
              icon={MessageCircle}
              label={t('打开原话题', 'Open topic')}
              onPress={() => open({ name: 'chat', hostId: h.key, conversationId: item.conversationId })}
            />
            {item.links.length > 0 && (
              <SurfaceCard>
                {item.links.map((link, i) => {
                  const task = h.tasks.find((x) => x.kind === link.kind && x.id === link.ref)
                  const cid = link.targetConversationId
                  return (
                    <Row
                      key={i}
                      inset={false}
                      hideBorder={i === item.links.length - 1}
                      title={link.label || link.ref}
                      subtitle={formatLinkKind(link.kind, t)}
                      onPress={
                        task
                          ? () => open({ name: 'task', hostId: h.key, id: task.id, kind: task.kind })
                          : cid && h.threads.some((x) => x.id === cid)
                            ? () => open({ name: 'chat', hostId: h.key, conversationId: cid })
                            : undefined
                      }
                    />
                  )
                })}
              </SurfaceCard>
            )}
            {h.writable && (
              <>
                <Field
                  label={t('补充说明', 'Add a comment')}
                  editable={!busy}
                  multiline
                  value={comment}
                  onChangeText={set}
                />
                <Button
                  disabled={!comment.trim()}
                  icon={Send}
                  busy={busy}
                  label={t('发送说明', 'Send comment')}
                  onPress={() =>
                    run(async () => {
                      await mobile.comment(h.key, botId, item.number, comment)
                      set('')
                      details.reload()
                    })
                  }
                />
              </>
            )}
          </>
        )}
        {!item && !details.busy && !details.failure && (
          <Empty
            icon={ListChecks}
            title={
              h.status === 'online'
                ? t('暂无可查看的事项', 'Item unavailable')
                : t('连接电脑后查看事项', 'Reconnect to view this item')
            }
          />
        )}
      </ScrollView>
    </>
  )
}

function Decision({ host, item, reload }: { host: Host; item: BotItem; reload: () => void }) {
  const { t, c } = useKit()
  const [answers, answer] = useState<Choices>({})
  const [note, setNote] = useState('')
  const [locked, lock] = useState(false)
  const [error, fail] = useState('')
  const { busy, run } = useAction()
  const asks = item.question!.asks
  const values = itemAnswers(asks, answers)
  const disabled = !host.writable || busy || locked
  function submit() {
    if (disabled) return
    run(
      async () => {
        fail('')
        await mobile.decide(host.key, item, values, note.trim() || undefined)
        lock(true)
        reload()
      },
      (message) => {
        fail(message)
        reload()
      },
    )
  }
  return (
    <SurfaceCard style={{ padding: 16, gap: 14 }}>
      {item.question!.comment && <Txt style={{ color: c.secondary }}>{item.question!.comment}</Txt>}
      {asks.map((q) => {
        const current = answers[q.id] || {}
        const chosen = current.options || []
        return (
          <View key={q.id} style={{ gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Txt kind="title">{q.question}</Txt>
              {!!q.options.length && q.multi && <Txt kind="meta">{t('可多选', 'Select multiple')}</Txt>}
            </View>
            {q.options.length > 0 && (
              <View
                style={{
                  borderRadius: corners.field,
                  borderCurve: 'continuous',
                  backgroundColor: c.surface,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.border,
                  padding: 4,
                  gap: 2,
                }}
              >
                {q.options.map((option) => {
                  const checked = chosen.includes(option)
                  const recommended = q.recommended === option
                  return (
                    <Pressable
                      key={option}
                      disabled={disabled}
                      accessibilityRole="button"
                      accessibilityState={{ selected: checked, disabled }}
                      onPress={() => {
                        const options = checked
                          ? chosen.filter((v) => v !== option)
                          : q.multi
                            ? [...chosen, option]
                            : [option]
                        answer({ ...answers, [q.id]: { options, other: q.multi ? current.other : undefined } })
                      }}
                      style={({ pressed }) => [
                        styles.row,
                        {
                          minHeight: touch - 2,
                          paddingHorizontal: 10,
                          paddingVertical: 9,
                          gap: 10,
                          borderRadius: corners.inset,
                          borderCurve: 'continuous',
                          borderWidth: StyleSheet.hairlineWidth,
                          borderColor: checked ? c.softLine : 'transparent',
                          backgroundColor: checked ? (pressed ? c.softDeep : c.soft) : pressed ? c.hover : 'transparent',
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.centered,
                          {
                            width: 18,
                            height: 18,
                            borderRadius: q.multi ? 5 : 9,
                            borderWidth: 1.5,
                            borderColor: checked ? c.prominent : c.strong,
                            backgroundColor: checked ? c.prominent : 'transparent',
                          },
                        ]}
                      >
                        {checked && <Check size={12} strokeWidth={2.5} color={c.onProminent} />}
                      </View>
                      <Txt
                        style={{
                          flex: 1,
                          fontSize: 14.5,
                          lineHeight: 20,
                          fontWeight: checked ? '600' : '500',
                          color: c.text,
                        }}
                      >
                        {option}
                      </Txt>
                      {recommended && (
                        <Txt kind="meta" style={{ color: c.accent, fontWeight: '500' }}>
                          {t('推荐', 'Recommended')}
                        </Txt>
                      )}
                    </Pressable>
                  )
                })}
              </View>
            )}
            <Field
              label={q.options.length ? t('其他回答', 'Other answer') : t('回答', 'Answer')}
              value={current.other || ''}
              editable={!disabled}
              onChangeText={(other) =>
                answer({ ...answers, [q.id]: { other, options: q.multi ? chosen : [] } })
              }
            />
          </View>
        )
      })}
      <Field
        label={t('附加说明', 'Note')}
        editable={!disabled}
        multiline
        value={note}
        onChangeText={setNote}
      />
      {!!error && <Txt style={{ color: c.danger }}>{error}</Txt>}
      <Button
        disabled={disabled || (!note.trim() && !Object.keys(values).length)}
        busy={busy}
        label={locked ? t('已提交回答', 'Submitted') : t('提交回答', 'Submit answers')}
        onPress={submit}
      />
    </SurfaceCard>
  )
}
