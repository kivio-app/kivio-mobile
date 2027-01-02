import { corners } from './corners'
import React, { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Animated, FlatList, Image, Keyboard, Platform, RefreshControl, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Check,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CloudOff,
  Folder,
  Inbox,
  Laptop,
  MessageCircleQuestion,
  AudioLines,
  MessagesSquare,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react-native'
import { currentInboxEntry } from './inbox'
import { cleanPreviewText, needsDeviceName } from './catalog'
import { DirectoryList } from './directoryList'
import { matchesTerms, searchTerms } from './filters'
import { FocusablePressable as Pressable } from './gestures'
import { mobile, type Bot, type Host } from '../core'
import { deviceIdentityKey, matchesDeviceFilter } from '../core/devices'
import { BottomSyncPill } from './chatLoading'
import { pluralEn } from './motion'
import {
  Avatar,
  Button,
  Empty,
  FilterPill,
  Header,
  IconButton,
  ListPaneWidth,
  Logo,
  ProjectBadge,
  Row,
  SearchToggle,
  Section,
  Sheet,
  SurfaceCard,
  Txt,
  styles,
  useKit,
  useLayoutMetrics,
  usePresence,
  usePress,
  useReadingExtraPad,
  useScalePress,
  useTabReselect,
  useWindowMetrics,
  type Translate,
} from './kit'
import {
  ConnectionStatus,
  RunStatus,
  currentDirectory,
  deviceStatus,
  freshness,
  join,
  machine,
  source,
  stamp,
  useAction,
  useDirectory,
  useFlow,
} from './flow'
import {
  arrangeHomeChats,
  decisionSource,
  directoryFeed,
  directoryHomeChats,
  homeChatOrder,
  resultHeading,
  type Entry,
  type HomeChatItem,
  type HomeChatOrder,
  type SectionName,
} from './feed'
import { ConversationLifecycleRows, ConversationRenameSheet } from './conversationWorkState'
import { Outstanding } from './recovery'
import { Welcome } from './welcome'
import { AppleTools } from './appleTools'
import { PhoneAgentButton } from './phoneAgent'
import { setupOnly } from './connectionState'
import { isTransientSyncError } from './localStability'
import { useOptimisticHosts, useStabilizedConnections } from './useLocalStability'

export function useRefresh() {
  const { busy, run } = useAction()
  const { c } = useKit()
  return (
    <RefreshControl
      colors={[c.accent]}
      tintColor={c.accent}
      refreshing={busy}
      onRefresh={() => run(() => mobile.refresh())}
    />
  )
}

export function resolveBotColor(bot: Bot, hosts: Host[]) {
  let color = bot.color
  if (
    (!bot.avatar || bot.avatar === 'seahorse') &&
    (!color || color.toLowerCase() === '#1d6bf0') &&
    hosts.length > 1
  ) {
    const i = hosts.findIndex((host) => host.bots.includes(bot))
    if (
      i > 0 &&
      hosts
        .slice(0, i)
        .some((h) =>
          h.bots.some(
            (b) =>
              (!b.avatar || b.avatar === 'seahorse') && (!b.color || b.color.toLowerCase() === '#1d6bf0'),
          ),
        )
    ) {
      color = ['#1d6bf0', '#0b947d', '#8056cf', '#c34170'][i % 4]
    }
  }
  return color
}

const noopSubscribe = () => () => {}

export function useResolvedBotColor(bot?: Bot): string | undefined {
  const needsDisambiguation = Boolean(
    bot &&
      (!bot.avatar || bot.avatar === 'seahorse') &&
      (!bot.color || bot.color.toLowerCase() === '#1d6bf0'),
  )
  const getSnapshot = useCallback(
    () => (bot && needsDisambiguation ? resolveBotColor(bot, currentDirectory().hosts) : bot?.color),
    [bot, needsDisambiguation],
  )
  return useSyncExternalStore(needsDisambiguation ? mobile.subscribe : noopSubscribe, getSnapshot)
}

export const BotFace = memo(function BotFace({ bot, size = 40 }: { bot: Bot; size?: number }) {
  const color = useResolvedBotColor(bot)
  if (bot.avatar?.startsWith('data:image/'))
    return (
      <Image
        source={{ uri: bot.avatar }}
        style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0 }}
      />
    )
  if (bot.avatar && /[^\x00-\x7F]/.test(bot.avatar) && bot.avatar.length <= 8)
    return (
      <View style={[styles.centered, { width: size, height: size, flexShrink: 0 }]}>
        <Txt style={{ fontSize: Math.round(size * 0.72), lineHeight: size, textAlign: 'center' }}>
          {bot.avatar}
        </Txt>
      </View>
    )
  return <Avatar id={bot.avatar || bot.id} color={color} size={size} />
})

export function resolveEntryBot(
  h: Host,
  { bot, thread, cid }: { bot?: Bot; thread?: { id?: string; botId?: string }; cid?: string },
): Bot | undefined {
  if (bot) return bot
  const targetCid = cid || thread?.id
  const botId = thread?.botId || (targetCid ? h.chats[targetCid]?.botId : undefined)
  if (botId) {
    const matched = h.bots.find((item) => item.id === botId)
    if (matched) return matched
  }
  if (targetCid) {
    return h.bots.find((item) => item.homeConversationId === targetCid)
  }
  return undefined
}

export function useOpenBot() {
  const flow = useFlow()
  const { run, busy } = useAction()
  const show = useCallback(
    (h: Host, b: Bot) => {
      if (b.homeConversationId) {
        if (flow.isVisible()) flow.open({ name: 'chat', hostId: h.key, conversationId: b.homeConversationId })
        return Promise.resolve()
      }
      if (!h.writable) {
        flow.open({ name: 'bot', id: b.id, hostId: h.key })
        return Promise.resolve()
      }
      return run(async () => {
        const id = await mobile.botChat(h.key, b.id)
        if (flow.isVisible()) flow.open({ name: 'chat', hostId: h.key, conversationId: id })
      })
    },
    [flow, run],
  )
  return useMemo(() => ({ busy, show }), [busy, show])
}

const homeStyles = StyleSheet.create({
  rowOuter: { position: 'relative' },
  rowFrame: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 8,
    marginVertical: 1,
    borderRadius: corners.field,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  rowFrameSelected: { borderWidth: StyleSheet.hairlineWidth },
  rowPress: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    minHeight: 62,
    justifyContent: 'center',
    gap: 3,
    borderRadius: corners.field,
    borderCurve: 'continuous',
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowTitle: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
  },
  rowSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  rowTrailing: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  gutterDot: {
    position: 'absolute',
    start: 1.5,
    top: 18.5,
    width: 6,
    height: 6,
    borderRadius: corners.pill,
  },
  rowDivider: {
    position: 'absolute',
    height: StyleSheet.hairlineWidth,
    start: 20,
    end: 20,
    bottom: 0,
  },
})

const ChatRow = memo(function ChatRow({
  item,
  showHost,
  staleText,
}: {
  item: HomeChatItem
  showHost: boolean
  staleText?: string
}) {
  const { c, t, feedback } = useKit()
  const { open, selection, isVisible } = useFlow()
  const { run } = useAction()
  const [manageOpen, setManageOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)

  const { host: h, thread: x, request: p, latestNotice: n, conversationId: cid } = item
  const owner = x ? source(h, x) : undefined
  const title =
    x?.title?.trim() ||
    p?.title?.trim() ||
    n?.title?.trim() ||
    owner ||
    t('新对话', 'New conversation')
  const hostTag = showHost && h.label !== title ? h.label : undefined
  const promptText = p?.questions?.[0]?.prompt?.trim() || p?.title?.trim()
  const previewText = x?.preview ? cleanPreviewText(x.preview) : undefined

  const isNeedsReply = Boolean(p)
  const isApproval = p?.kind === 'approval' || p?.kind === 'consent'
  const subtitle = isNeedsReply
    ? join(
        promptText && promptText !== title ? promptText : undefined,
        owner && owner !== title && owner !== promptText ? owner : undefined,
        hostTag,
        staleText,
      ) || t('等待你回复', 'Waiting for reply')
    : join(
        owner && owner !== title ? owner : undefined,
        hostTag,
        previewText && previewText !== title ? previewText : undefined,
        staleText,
      ) ||
      x?.agent ||
      h.label

  const selected =
    selection?.name === 'chat' &&
    selection.hostId === h.key &&
    selection.conversationId === cid

  const visit = useCallback(() => {
    if (!p || h.status !== 'online') {
      open({
        name: 'chat',
        hostId: h.key,
        conversationId: cid,
        ...(h.status === 'online' && n && !n.read
          ? {
              notificationId: n.id,
              messageId: n.messageId,
              runId: n.runId,
            }
          : {}),
      })
      return
    }
    void run(async () => {
      await mobile.refreshInbox(h.key)
      if (!isVisible()) return
      const current = mobile.snapshot().hosts.find((hostItem) => hostItem.key === h.key)
      if (!currentInboxEntry(current, h, n, p)) {
        open({ name: 'chat', hostId: h.key, conversationId: cid })
        return
      }
      open({
        name: 'chat',
        hostId: h.key,
        conversationId: cid,
        interactionId: p.interactionId,
        notificationId: n?.id,
        messageId: n?.messageId,
        fromEvent: true,
        runId: p.runId,
      })
    })
  }, [p, h, open, cid, n, run, isVisible])

  const intent = useMemo(
    () => (h.status === 'online' ? () => mobile.prefetch(h.key, cid) : undefined),
    [h.status, h.key, cid],
  )
  const tap = usePress(visit, intent)
  const canManage = h.status === 'online' && h.writable && Boolean(x)
  const handleLongPress = useCallback(() => {
    if (!canManage) return
    feedback('confirm')
    setManageOpen(true)
  }, [canManage, feedback])

  const gutterColor = isNeedsReply
    ? c.warning
    : !item.running && !item.failed && item.unread
      ? c.accent
      : undefined

  const trailingNode = isApproval ? (
    <Txt kind="meta" numberOfLines={1} style={{ color: c.warning, fontWeight: '600' }}>
      {t('待批准', 'Approve')}
    </Txt>
  ) : isNeedsReply ? (
    <Txt kind="meta" numberOfLines={1} style={{ color: c.warning, fontWeight: '500' }}>
      {stamp(item.time)}
    </Txt>
  ) : item.running ? (
    <RunStatus value="Running" since={x?.updatedAt} showLabel />
  ) : item.failed ? (
    <View style={homeStyles.rowTrailing}>
      <View style={{ width: 6, height: 6, borderRadius: corners.pill, backgroundColor: c.danger }} />
      <Txt kind="meta" numberOfLines={1} style={{ color: c.danger, fontWeight: '500' }}>
        {t('失败', 'Failed')}
      </Txt>
    </View>
  ) : (
    <Txt
      kind="meta"
      numberOfLines={1}
      style={{
        color: item.unread ? c.text : c.muted,
        fontWeight: item.unread ? '600' : '400',
      }}
    >
      {stamp(item.time)}
    </Txt>
  )

  return (
    <View style={homeStyles.rowOuter}>
      <View
        style={[
          homeStyles.rowFrame,
          selected ? [homeStyles.rowFrameSelected, { backgroundColor: c.soft, borderColor: c.softLine }] : undefined,
        ]}
      >
        <Pressable
          {...tap}
          delayLongPress={360}
          onLongPress={canManage ? handleLongPress : undefined}
          android_ripple={Platform.OS === 'android' ? { color: c.hover } : undefined}
          accessibilityRole="button"
          accessibilityState={{ selected }}
          accessibilityLabel={join(
            title,
            subtitle,
            isApproval
              ? t('待批准', 'Approve')
              : isNeedsReply
                ? t('待回复', 'Needs reply')
                : item.running
                  ? t('工作中', 'Working')
                  : item.failed
                    ? t('失败', 'Failed')
                    : stamp(item.time, true),
            item.unread && t('未读', 'Unread'),
          )}
          style={({ pressed }) => [
            homeStyles.rowPress,
            pressed && Platform.OS !== 'android'
              ? { backgroundColor: selected ? c.softDeep : c.hover }
              : undefined,
          ]}
        >
          {gutterColor && (
            <View pointerEvents="none" style={[homeStyles.gutterDot, { backgroundColor: gutterColor }]} />
          )}
          <View style={homeStyles.rowTop}>
            <Txt
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[
                homeStyles.rowTitle,
                {
                  color: c.text,
                  fontWeight: item.unread || isNeedsReply || selected ? '600' : '500',
                },
              ]}
            >
              {title}
            </Txt>
            <View style={homeStyles.rowTrailing}>{trailingNode}</View>
          </View>
          {!!subtitle && (
            <Txt
              kind="meta"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[homeStyles.rowSubtitle, { color: c.muted }]}
            >
              {subtitle}
            </Txt>
          )}
        </Pressable>
      </View>
      {!selected && (
        <View
          pointerEvents="none"
          style={[homeStyles.rowDivider, { backgroundColor: c.border }]}
        />
      )}
      {manageOpen && x && (
        <Sheet title={title} close={() => setManageOpen(false)}>
          <ConversationLifecycleRows
            host={h}
            conversationId={x.id}
            title={title}
            pinned={Boolean(x.pinned)}
            archived={Boolean(x.archived)}
            canPin={Boolean(x.projectId || x.setId)}
            onRequestRename={() => setRenameOpen(true)}
            onDone={() => setManageOpen(false)}
          />
        </Sheet>
      )}
      {renameOpen && x && (
        <ConversationRenameSheet
          hostKey={h.key}
          conversationId={x.id}
          initialTitle={title}
          close={() => setRenameOpen(false)}
        />
      )}
    </View>
  )
})

const FeedRow = memo(function FeedRow({
  entry,
  multi,
  compact = false,
  fullTime = false,
  staleText,
  allHosts,
}: {
  entry: Entry
  multi: boolean
  compact?: boolean
  fullTime?: boolean
  staleText?: string
  allHosts?: Entry['host'][]
}) {
  const { c, t } = useKit()
  const { open, selection, isVisible } = useFlow()
  const { run } = useAction()
  const { host: h, thread: x, bot: b, request: p, notice: n, items } = entry
  const owner = x && source(h, x)
  const result = n && n.kind !== 'question' && n.kind !== 'approval' && resultHeading(n, x?.title)
  const title = (result && result.title) || b?.name || x?.title || owner || n?.title || h.label
  const event =
    n &&
    {
      failed: t('失败', 'Failed'),
      interrupted: t('执行中断', 'Interrupted'),
      question: t('收到提问', 'Question'),
      approval: t('待批准', 'Approval requested'),
      completed: result && result.hasStatus ? '' : t('已完成', 'Completed'),
    }[n.kind]
  const prompt = p?.questions?.[0]?.prompt?.trim() || p?.title?.trim()
  const action = p
    ? prompt ||
      (p.kind === 'input'
        ? t('等待你答复', 'Waiting for your answer')
        : t('等待你确认', 'Waiting for your decision'))
    : b
      ? t(items + ' 个事项等待答复', items === 1 ? '1 item needs an answer' : items + ' items need an answer')
      : n
        ? join(event, !result && n.title !== title && n.title)
        : entry.device
          ? h.status === 'approval'
            ? t('查看验证码，在电脑上批准', 'View code and approve on computer')
            : deviceStatus(h, t)
          : x?.agent
  const isQuestion = !!p || n?.kind === 'question' || n?.kind === 'approval'
  const icon = isQuestion
    ? MessageCircleQuestion
    : entry.device
      ? CloudOff
      : n?.kind === 'completed'
        ? CircleCheck
        : n?.kind === 'failed'
          ? CircleAlert
          : n?.kind === 'interrupted'
            ? CirclePause
            : undefined
  const color =
    n?.kind === 'completed'
      ? c.success
      : n?.kind === 'failed' || entry.device
        ? c.danger
        : n?.kind === 'interrupted'
          ? c.muted
          : c.warning
  const duplicate =
    multi &&
    !!allHosts &&
    needsDeviceName(h, allHosts, (other) =>
      b
        ? other.bots.some((bot) => bot.name === title)
        : other.threads.some((thread) => thread.title.trim() === title.trim()),
    )
  const deviceName = (duplicate || multi) && h.label !== title && h.label
  const summary = join(!p && !b && owner !== title && owner, !p && deviceName, action)
  const stale = entry.device ? '' : staleText !== undefined ? staleText : freshness(h, t)
  const unread = !!n && !n.read
  const selected =
    selection?.name === 'chat' &&
    selection.hostId === h.key &&
    (n
      ? selection.notificationId === n.id
      : p
        ? selection.interactionId === p.interactionId
        : !selection.notificationId && !selection.interactionId && selection.conversationId === x?.id)
  const cid = p?.conversationId || n?.conversationId || x?.id
  const resolvedBot = resolveEntryBot(h, { bot: b, thread: x, cid })
  const fallbackBotId = x?.botId || (cid ? h.chats[cid]?.botId : undefined)
  function visit() {
    if (entry.device) return open({ name: 'device', hostId: h.key })
    if (b) return open({ name: 'bot', hostId: h.key, id: b.id })
    if (!cid) return
    if (!isQuestion || h.status !== 'online') {
      return open({
        name: 'chat',
        hostId: h.key,
        conversationId: cid,
        ...(h.status === 'online' && n && !isQuestion
          ? {
              notificationId: n.id,
              messageId: n.messageId,
              runId: n.runId,
            }
          : {}),
      })
    }
    void run(async () => {
      await mobile.refreshInbox(h.key)
      if (!isVisible()) return
      const current = mobile.snapshot().hosts.find((item) => item.key === h.key)
      if (!currentInboxEntry(current, h, n, p)) {
        open({ name: 'chat', hostId: h.key, conversationId: cid })
        return
      }
      open({
        name: 'chat',
        hostId: h.key,
        conversationId: cid,
        interactionId: p?.interactionId || n?.interactionId,
        notificationId: n?.id,
        messageId: n?.messageId,
        fromEvent: true,
        runId: p?.runId || n?.runId,
      })
    })
  }
  const intent = cid && h.status === 'online' ? () => mobile.prefetch(h.key, cid) : undefined
  return (
    <Row
      title={p ? action || title : title}
      selected={selected || undefined}
      titleLines={2}
      subtitle={
        p
          ? join(decisionSource(action || title, title, owner, deviceName || undefined, compact), stale)
          : join(summary, stale)
      }
      unread={unread}
      accessibilityLabel={join(
        title,
        (p || !deviceName) && h.label !== title && h.label,
        summary,
        !!n && stamp(entry.time, true),
        unread && t('未读', 'Unread'),
        stale,
      )}
      leadingWidth={resolvedBot || fallbackBotId ? 36 : 24}
      leading={
        resolvedBot ? (
          <BotFace bot={resolvedBot} size={36} />
        ) : fallbackBotId ? (
          <Avatar id={fallbackBotId} size={36} />
        ) : !icon ? (
          <View style={[styles.centered, { width: 24, height: 24 }]}>
            <ProjectBadge name={owner || title} size={22} />
          </View>
        ) : undefined
      }
      icon={resolvedBot || fallbackBotId ? undefined : icon}
      iconColor={color}
      right={
        n ? (
          <Txt kind="meta" style={n.kind === 'failed' ? { color: c.danger, fontWeight: '500' } : undefined}>
            {stamp(entry.time, fullTime)}
          </Txt>
        ) : x && !p ? (
          <RunStatus value="Working" since={x.updatedAt} />
        ) : undefined
      }
      onIntent={intent}
      onPress={visit}
    />
  )
})

const headings = (t: Translate) => ({
  pending: t('待回复', 'Needs reply'),
  running: t('工作中', 'Working'),
  results: t('运行结果', 'Results'),
  inbox: t('收件箱', 'Inbox'),
})

export function FeedList({ section }: { section: SectionName }) {
  const { hosts: rawHosts } = useDirectory()
  const hosts = useOptimisticHosts(rawHosts)
  const conn = useStabilizedConnections(hosts)
  const { t } = useKit()
  const { back } = useFlow()
  const [search, set] = useState<string | null>(null)
  const { width, fontScale } = useWindowMetrics()
  const compact = (useContext(ListPaneWidth) ?? width) / fontScale < 310
  const extraPad = useReadingExtraPad()
  const deferred = useDeferredValue(search?.trim())
  const query = search === null ? '' : deferred || ''
  const all = directoryFeed(hosts)[section]
  const data = useMemo(() => {
    const terms = searchTerms(query)
    if (!terms.length) return all
    return all.filter(({ host, thread, request, notice, bot }) =>
      matchesTerms(
        terms,
        host.label,
        thread?.title,
        thread && source(host, thread),
        request?.title,
        request?.questions?.[0]?.prompt,
        notice?.title,
        bot?.name,
      ),
    )
  }, [query, all])
  const refresh = useRefresh()
  const multi = hosts.length > 1
  const multiHosts = multi ? hosts : undefined
  const keyExtractor = useCallback((e: Entry) => e.key, [])
  const renderItem = useCallback(
    ({ item }: { item: Entry }) => (
      <FeedRow
        entry={item}
        multi={multi}
        allHosts={multiHosts}
        compact={compact}
        fullTime={section === 'results'}
        staleText={item.device ? '' : conn.quietFreshness(item.host, t)}
      />
    ),
    [multi, multiHosts, compact, section, conn, t],
  )
  const contentStyle = useMemo(() => ({ paddingHorizontal: extraPad, paddingBottom: 28 }), [extraPad])
  const emptyNode = useMemo(
    () =>
      query ? (
        <Empty icon={Search} title={t('没有匹配结果', 'No matches')}>
          <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => set('')} />
        </Empty>
      ) : (
        <Empty icon={Inbox} title={t('暂无记录', 'No entries yet')} />
      ),
    [query, t],
  )
  return (
    <>
      <Header
        title={headings(t)[section]}
        onBack={back}
        right={<SearchToggle value={search} change={set} />}
        search={{
          value: search,
          onChange: set,
          placeholder: t('搜索标题、提问或电脑', 'Search titles, questions or computers'),
        }}
      />
      <DirectoryList
        filter={query}
        refreshControl={refresh}
        contentContainerStyle={contentStyle}
        data={data}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        ListEmptyComponent={emptyNode}
      />
    </>
  )
}

const ChangedActivityPill = memo(function ChangedActivityPill({
  visible,
  onPress,
}: {
  visible: boolean
  onPress: () => void
}) {
  const { t, c, feedback, reduceMotion } = useKit()
  const changedPill = usePresence(visible, reduceMotion)
  const changedSpring = useScalePress(reduceMotion, 0.97)
  if (!changedPill.mounted) return null
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={{
        position: 'absolute',
        top: 8,
        left: 0,
        right: 0,
        zIndex: 15,
        alignItems: 'center',
        opacity: changedPill.progress,
        transform: [
          {
            translateY: changedPill.progress.interpolate({
              inputRange: [0, 1],
              outputRange: [-8, 0],
            }),
          },
          {
            scale: Animated.multiply(
              changedPill.progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.96, 1],
              }),
              changedSpring.scale,
            ),
          },
        ],
      }}
    >
      <Pressable
        accessibilityRole="button"
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        accessibilityLabel={t('有新动态，点击刷新排序', 'New activity · Tap to sort')}
        onPressIn={changedSpring.onPressIn}
        onPressOut={changedSpring.onPressOut}
        onPress={() => {
          feedback('select')
          onPress()
        }}
        style={({ pressed }) => [
          styles.row,
          {
            height: 34,
            paddingHorizontal: 14,
            gap: 6,
            borderRadius: corners.pill,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.elevated,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            boxShadow: `0 6px 16px -6px ${c.shadowStrong}`,
          },
        ]}
      >
        <RefreshCw size={12.5} strokeWidth={2} color={c.accent} />
        <Txt kind="meta" style={{ fontSize: 12.5, fontWeight: '600', color: c.accent }}>
          {t('有新动态，点击刷新排序', 'New activity · Tap to sort')}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

type HomeListRow =
  | { kind: 'section'; key: string; title: string; count?: number; highlight?: boolean }
  | { kind: 'chat'; key: string; item: HomeChatItem }

export function Home() {
  const state = useDirectory()
  const { t, c, feedback, reduceMotion } = useKit()
  const insets = useSafeAreaInsets()
  const flow = useFlow()
  const refresh = useRefresh()
  const { run, busy } = useAction()
  const { fontScale, width } = useWindowMetrics()
  const { rail } = useLayoutMetrics()
  const pane = useContext(ListPaneWidth) ?? width
  const setup = setupOnly(state.hosts)
  const showProjectsPill = !rail && pane / fontScale >= 350
  const list = useRef<FlatList<HomeListRow>>(null)

  const [hostFilter, setHostFilter] = useState<string | null>(null)
  const [hostSheet, setHostSheet] = useState(false)
  const [search, setSearch] = useState<string | null>(null)
  useTabReselect('Home', () => {
    scrolledOrderRef.current = undefined
    hold((prev) => (prev ? undefined : prev))
    if (search !== null) {
      Keyboard.dismiss()
      setSearch(null)
    }
    list.current?.scrollToOffset({ offset: 0, animated: !reduceMotion })
  })
  const deferredSearch = useDeferredValue(search?.trim())
  const query = search === null ? '' : deferredSearch || ''

  const optimisticHosts = useOptimisticHosts(state.hosts)
  const conn = useStabilizedConnections(optimisticHosts)

  const selectedHost = useMemo(
    () => (hostFilter ? optimisticHosts.find((h) => matchesDeviceFilter(h, hostFilter)) : undefined),
    [optimisticHosts, hostFilter],
  )
  useEffect(() => {
    if (state.ready && hostFilter && !selectedHost) setHostFilter(null)
  }, [state.ready, hostFilter, selectedHost])
  const scopedHosts = useMemo(
    () => (selectedHost ? [selectedHost] : optimisticHosts),
    [optimisticHosts, selectedHost],
  )

  const live = useMemo(() => directoryHomeChats(scopedHosts), [scopedHosts])
  const liveRef = useRef(live)
  liveRef.current = live
  const scrolledOrderRef = useRef<HomeChatOrder | undefined>(undefined)
  const [held, hold] = useState<HomeChatOrder>()
  useEffect(() => {
    if (held || !scrolledOrderRef.current) return
    if (arrangeHomeChats(live, scrolledOrderRef.current).changed) {
      hold(scrolledOrderRef.current)
    }
  }, [live, held])
  const { data, changed } = useMemo(() => arrangeHomeChats(live, held), [live, held])
  const multi = state.hosts.length > 1
  const showHostInRow = multi && !selectedHost
  const hasBots = useMemo(() => state.hosts.some((h) => h.bots.length > 0), [state.hosts])

  const terms = useMemo(() => searchTerms(query), [query])
  const matchChat = useCallback(
    (item: HomeChatItem) =>
      !terms.length ||
      matchesTerms(
        terms,
        item.host.label,
        item.thread?.title,
        item.thread?.preview,
        item.thread?.agent,
        item.thread && source(item.host, item.thread),
        item.request?.title,
        item.request?.questions?.[0]?.prompt,
        item.latestNotice?.title,
      ),
    [terms],
  )

  const listRows = useMemo<HomeListRow[]>(() => {
    const needsReply = terms.length ? data.needsReply.filter(matchChat) : data.needsReply
    const pinned = terms.length ? data.pinned.filter(matchChat) : data.pinned
    const recent = terms.length ? data.recent.filter(matchChat) : data.recent
    const rows: HomeListRow[] = []

    if (needsReply.length > 0) {
      rows.push({
        kind: 'section',
        key: 'sec:needsReply',
        title: t('待回复', 'Needs reply'),
        count: needsReply.length,
        highlight: true,
      })
      for (const item of needsReply) rows.push({ kind: 'chat', key: item.key, item })
    }

    if (pinned.length > 0) {
      rows.push({
        kind: 'section',
        key: 'sec:pinned',
        title: t('置顶', 'Pinned'),
      })
      for (const item of pinned) rows.push({ kind: 'chat', key: item.key, item })
    }

    if (recent.length > 0) {
      if (needsReply.length > 0 || pinned.length > 0 || !!query) {
        rows.push({
          kind: 'section',
          key: 'sec:recent',
          title: query ? t('匹配对话', 'Matching chats') : t('最近', 'Recent'),
        })
      }
      for (const item of recent) rows.push({ kind: 'chat', key: item.key, item })
    }

    return rows
  }, [data.needsReply, data.pinned, data.recent, terms.length, matchChat, t, query])

  const unreadInbox = state.hosts.reduce((n, h) => n + h.unread, 0)
  const bannerHosts = useMemo(
    () => scopedHosts.filter((h) => conn.displayFor(h).showOfflineBanner),
    [scopedHosts, conn],
  )
  const earlierHosts = useMemo(
    () => scopedHosts.filter((h) => h.hasOlder && h.status === 'online'),
    [scopedHosts],
  )
  const showDirectoryError =
    Boolean(state.error) && (!isTransientSyncError(state.error) || bannerHosts.length > 0)
  const changedVisible = !setup && !query && changed

  const handleJumpTop = useCallback(() => {
    scrolledOrderRef.current = undefined
    hold(undefined)
    list.current?.scrollToOffset({ offset: 0, animated: !reduceMotion })
  }, [reduceMotion])
  const handleHomeScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y
    if (!scrolledOrderRef.current && y > 64) {
      scrolledOrderRef.current = homeChatOrder(liveRef.current)
    } else if (scrolledOrderRef.current && y < 16) {
      scrolledOrderRef.current = undefined
      hold((prev) => (prev ? undefined : prev))
    }
  }, [])

  // An unpaired iPhone is already a functional assistant. Pairing, sign-in,
  // help and the computer demo remain reachable through the monitor button.
  if (Platform.OS === 'ios' && !state.hosts.length && !state.account)
    return <AppleTools standalone />

  const hostLabel = selectedHost
    ? selectedHost.label
    : multi
      ? t('全部电脑', 'All computers')
      : state.hosts[0]?.label || t('电脑', 'Computer')

  const keyExtractor = useCallback((row: HomeListRow) => row.key, [])
  const renderRow = useCallback(
    ({ item }: { item: HomeListRow }) => {
      if (item.kind === 'section') {
        return <Section title={item.title} count={item.count} highlight={item.highlight} />
      }
      return (
        <ChatRow
          item={item.item}
          showHost={showHostInRow}
          staleText={conn.quietFreshness(item.item.host, t)}
        />
      )
    },
    [showHostInRow, conn, t],
  )

  const listHeader = useMemo(() => {
    if (query) return undefined
    const hasAlerts =
      showDirectoryError || data.deviceAlerts.length > 0 || bannerHosts.length > 0
    return (
      <View style={{ paddingTop: hasAlerts ? 4 : 2 }}>
        <PhoneAgentButton connected />
        {showDirectoryError && (
          <SurfaceCard style={{ marginHorizontal: 20, marginTop: 4, marginBottom: 6 }}>
            <Row
              inset={false}
              hideBorder
              icon={CloudOff}
              iconColor={c.warning}
              title={t('同步未完成', 'Sync incomplete')}
              subtitle={t('下拉刷新，或检查设备授权。', 'Pull to refresh or check access.')}
              onPress={() => flow.tab('Settings')}
            />
          </SurfaceCard>
        )}
        {data.deviceAlerts.length > 0 && (
          <SurfaceCard style={{ marginHorizontal: 20, marginTop: 4, marginBottom: 6 }}>
            {data.deviceAlerts.map((h, i) => (
              <Row
                key={h.key}
                inset={false}
                hideBorder={i === data.deviceAlerts.length - 1}
                icon={CloudOff}
                iconColor={c.danger}
                title={h.label}
                subtitle={
                  h.status === 'approval'
                    ? t('查看验证码并在电脑上批准', 'View code and approve on computer')
                    : deviceStatus(h, t)
                }
                right={
                  <Txt kind="meta" numberOfLines={1} style={{ color: c.danger, fontWeight: '500' }}>
                    {t('需处理', 'Check')}
                  </Txt>
                }
                onPress={() => flow.open({ name: 'device', hostId: h.key })}
              />
            ))}
          </SurfaceCard>
        )}
        {bannerHosts.length > 0 && (
          <SurfaceCard style={{ marginHorizontal: 20, marginTop: 4, marginBottom: 6 }}>
            {bannerHosts.map((h, i) => {
              const upgrade = h.status === 'upgrade'
              return (
                <Row
                  key={h.key}
                  inset={false}
                  hideBorder={i === bannerHosts.length - 1}
                  icon={upgrade ? CircleAlert : CloudOff}
                  iconColor={upgrade ? c.warning : c.muted}
                  title={h.label}
                  subtitle={freshness(h, t) || deviceStatus(h, t)}
                  chevron={h.status !== 'offline'}
                  right={
                    h.status === 'offline' ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={join(t('重连', 'Reconnect'), h.label)}
                        hitSlop={10}
                        onPress={() => void mobile.retry(h.key).catch(() => {})}
                        style={({ pressed }) => [
                          styles.row,
                          {
                            gap: 4,
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: corners.pill,
                            borderCurve: 'continuous',
                            backgroundColor: pressed ? c.hover : c.surface,
                            borderWidth: StyleSheet.hairlineWidth,
                            borderColor: c.border,
                            transform: pressed ? [{ scale: 0.96 }] : undefined,
                          },
                        ]}
                      >
                        <RefreshCw size={12} strokeWidth={1.85} color={c.accent} />
                        <Txt kind="meta" style={{ color: c.accent, fontWeight: '600', fontSize: 12 }}>
                          {t('重连', 'Retry')}
                        </Txt>
                      </Pressable>
                    ) : undefined
                  }
                  onPress={() => flow.open({ name: 'device', hostId: h.key })}
                />
              )
            })}
          </SurfaceCard>
        )}
        <Outstanding />
      </View>
    )
  }, [query, showDirectoryError, data.deviceAlerts, bannerHosts, c, t, flow])

  const listFooter = useMemo(
    () =>
      !query && earlierHosts.length > 0 && listRows.length > 0 ? (
        <View style={{ paddingHorizontal: 20, paddingVertical: 10 }}>
          <Button
            label={t('加载更早对话', 'Load older conversations')}
            variant="plain"
            busy={busy}
            onPress={() => run(() => Promise.all(earlierHosts.map((h) => mobile.loadAll(h.key))))}
          />
        </View>
      ) : undefined,
    [query, earlierHosts, listRows.length, t, busy, run],
  )

  const listEmpty = useMemo(() => {
    if (query) {
      return (
        <Empty icon={Search} title={t('没有匹配的对话', 'No matching chats')}>
          <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => setSearch('')} />
        </Empty>
      )
    }
    if (state.hosts.some((h) => h.status === 'online')) {
      return (
        <Empty
          icon={MessagesSquare}
          title={t('暂无对话', 'No chats yet')}
          body={t(
            '点击右下角新建对话，或按项目浏览历史工作。',
            'Start a new chat below or browse by project.',
          )}
        >
          <Button
            icon={Folder}
            label={t('按项目浏览', 'Browse projects')}
            onPress={() => flow.tab('Workspace')}
          />
          {hasBots && (
            <Button
              label={t('查看 Bots', 'Open Bots')}
              variant="plain"
              onPress={() => flow.tab('Bots')}
            />
          )}
        </Empty>
      )
    }
    return undefined
  }, [query, state.hosts, t, flow, hasBots])

  return (
    <>
      <Header
        title={setup ? 'Kivio' : t('对话', 'Chats')}
        left={
          setup ? (
            <View style={{ marginEnd: 8 }}>
              <Logo size={28} />
            </View>
          ) : undefined
        }
        search={
          setup
            ? undefined
            : {
                value: search,
                onChange: setSearch,
                placeholder: t('搜索对话、项目或消息', 'Search chats, projects or messages'),
              }
        }
        right={
          setup ? (
            <IconButton
              icon={Settings}
              label={t('设置', 'Settings')}
              onPress={() => flow.tab('Settings')}
            />
          ) : (
            <View style={[styles.row, { gap: 6, flexShrink: 1 }]}>
              {!!state.hosts.length && (
                <FilterPill
                  icon={selectedHost ? machine(selectedHost) : Laptop}
                  label={hostLabel}
                  active={!!selectedHost}
                  onPress={() => setHostSheet(true)}
                />
              )}
              {showProjectsPill && !!state.hosts.length && (
                <FilterPill
                  icon={Folder}
                  chevron={false}
                  label={t('项目', 'Projects')}
                  onPress={() => flow.tab('Workspace')}
                />
              )}
              {Platform.OS === 'ios' && search == null && (
                <IconButton icon={AudioLines} label={t('手机助手', 'Phone assistant')} onPress={() => flow.open({ name: 'appleTools' })} />
              )}
              <SearchToggle value={search} change={setSearch} />
            </View>
          )
        }
      />
      <View style={{ flex: 1 }}>
        <ChangedActivityPill visible={changedVisible} onPress={handleJumpTop} />
        {setup ? (
          <ScrollView
            contentContainerStyle={{ paddingBottom: (rail ? 28 : 112) + insets.bottom, flexGrow: 1 }}
            refreshControl={refresh}
            directionalLockEnabled
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            <Welcome />
          </ScrollView>
        ) : (
          <FlatList<HomeListRow>
            ref={list}
            data={listRows}
            keyExtractor={keyExtractor}
            renderItem={renderRow}
            ListHeaderComponent={listHeader}
            ListFooterComponent={listFooter}
            ListEmptyComponent={listEmpty}
            refreshControl={refresh}
            contentContainerStyle={{ paddingBottom: (rail ? 28 : 112) + insets.bottom, flexGrow: 1 }}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={9}
            directionalLockEnabled
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            scrollEventThrottle={120}
            onScroll={handleHomeScroll}
          />
        )}
      </View>
      <BottomSyncPill visible={!setup && conn.anySyncBar} aboveDock />

      {hostSheet && (
        <Sheet title={t('电脑与视图', 'Computers & views')} close={() => setHostSheet(false)}>
          <Row
            icon={Laptop}
            title={t('全部电脑', 'All computers')}
            subtitle={t(`${state.hosts.length} 台设备`, pluralEn(state.hosts.length, 'computer'))}
            selected={!selectedHost}
            chevron={false}
            right={!selectedHost && <Check size={18} strokeWidth={1.85} color={c.accent} />}
            onPress={() => {
              if (selectedHost) feedback('select')
              setHostFilter(null)
              setHostSheet(false)
            }}
          />
          {state.hosts.map((h) => (
            <Row
              key={h.key}
              icon={machine(h)}
              iconColor={
                h.status === 'online'
                  ? c.success
                  : h.status === 'connecting' || h.status === 'approval'
                    ? c.sky
                    : c.muted
              }
              title={h.label}
              subtitle={
                h.status !== 'online' && h.lastSync
                  ? t(stamp(h.lastSync) + ' 更新', 'Updated ' + stamp(h.lastSync))
                  : undefined
              }
              selected={selectedHost?.key === h.key}
              chevron={false}
              right={
                <View style={[styles.row, { gap: 8 }]}>
                  <ConnectionStatus host={h} />
                  {selectedHost?.key === h.key && <Check size={18} strokeWidth={1.85} color={c.accent} />}
                </View>
              }
              onPress={() => {
                if (selectedHost?.key !== h.key) feedback('select')
                setHostFilter(deviceIdentityKey(h))
                setHostSheet(false)
              }}
            />
          ))}
          {state.account && (state.ignoredCount ?? 0) > 0 && (
            <Row
              icon={RefreshCw}
              iconColor={c.accent}
              title={t('恢复已隐藏的电脑', 'Restore hidden computers')}
              subtitle={t(
                `已隐藏 ${state.ignoredCount} 台，点击恢复显示`,
                `${state.ignoredCount} hidden — tap to restore`,
              )}
              chevron={false}
              onPress={() => {
                feedback('select')
                setHostSheet(false)
                void mobile.refresh({ resetIgnored: true }).catch(() => {})
              }}
            />
          )}
          <Section title={t('更多视图', 'More views')} />
          <Row
            icon={Folder}
            title={t('按项目与集浏览', 'Browse by project & set')}
            subtitle={t('查看完整目录树与历史对话', 'Full project tree and conversation history')}
            onPress={() => {
              setHostSheet(false)
              flow.tab('Workspace')
            }}
          />
          <Row
            icon={Inbox}
            title={t('通知收件箱', 'Notification inbox')}
            subtitle={
              unreadInbox
                ? t(`${unreadInbox} 条未读通知`, pluralEn(unreadInbox, 'unread notification'))
                : t('查看所有历史运行通知', 'All past run notifications')
            }
            unread={!!unreadInbox}
            onPress={() => {
              setHostSheet(false)
              flow.open({ name: 'feed', section: 'inbox' })
            }}
          />
        </Sheet>
      )}
    </>
  )
}
