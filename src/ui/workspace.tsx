import { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Animated, Keyboard, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { useFocusEffect } from '@react-navigation/native'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Layers,
  MessagesSquare,
  Mic,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
} from 'lucide-react-native'
import { routesOf } from '../core/devices'
import { errorCode } from '../core/decode'
import { mobile, type Agent, type Group, type Host, type Thread } from '../core'
import { stage } from '../stage'
import { cancelDictation, dictation, observeShortcut } from '../system'
import { TopSyncBar } from './chatLoading'
import { AgentBrandIcon, ModelBrandIcon } from './brandIcons'
import { AgentSelectorRow, ModelGroupList } from './agentModelPicker'
import { FocusablePressable as Pressable } from './gestures'
import {
  Avatar,
  Button,
  DelayedSpinner,
  Empty,
  FilterPill,
  Header,
  IconButton,
  ListPaneWidth,
  ProjectBadge,
  RevealMotion,
  Row,
  SearchBar,
  SearchToggle,
  Section,
  Segments,
  Sheet,
  SurfaceCard,
  Txt,
  easedBackdropGradient,
  styles,
  touch,
  useKit,
  usePress,
  useReadingExtraPad,
  useRotation,
  useScalePress,
  useWindowMetrics,
} from './kit'
import {
  HostAction,
  Loading,
  RunStatus,
  freshness,
  join,
  machine,
  problem,
  source,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useHasMultipleHosts,
  useLoad,
} from './flow'
import { replaceLiveDraft, useDraft } from './draft'
import { shouldUpdateViewportState } from './keyboardMath'
import {
  beginLocalSend,
  createClientMessageId,
  endLocalSend,
  localOutboxScope,
  settleLocalSend,
} from './optimisticTimeline'
import { getComposeMemory, saveComposeRun, saveComposeTarget, subscribeComposeMemory } from './composeMemory'
import {
  composeScopeKey,
  conversationModel,
  formatComposerModelLabel,
  moveFirstMessage,
  resolveDefaultRun,
} from './newConversation'
import { showingChat } from './routes'
import { pendingByConversation, rows, threadPreview, type WorkRow } from './catalog'
import { DirectoryList } from './directoryList'
import { needsAuth } from './feed'
import { matchesTerms, searchTerms, type WorkspaceFilter } from './filters'
import { statusNames, WorkspaceFilters, type Facets } from './workspaceFilter'
import { BotFace, resolveEntryBot, useRefresh } from './home'
import { ThreadQuickActionsSheet } from './conversationSheets'
import { useAgentCatalog, useOptimisticHosts, useStabilizedConnections } from './useLocalStability'

export const ThreadRow = memo(function ThreadRow({
  host: h,
  thread: x,
  multi,
  indent = false,
  duplicate = false,
  query = '',
  staleText,
  reveal = false,
}: {
  host: Host
  thread: Thread
  multi: boolean
  indent?: boolean
  duplicate?: boolean
  query?: string
  staleText?: string
  reveal?: boolean
}) {
  const { open, selection } = useFlow()
  const { t, c, reduceMotion, feedback } = useKit()
  const [actionsOpen, setActionsOpen] = useState(false)
  const title = x.title || t('新对话', 'New conversation')
  const pending = pendingByConversation(h.pending).get(x.id)
  const preview = threadPreview(x, pending, query)
  const owner = (!indent || !!query) && source(h, x)
  const showDevice = (duplicate || multi) && h.label
  const resolvedStale = staleText !== undefined ? staleText : freshness(h, t)
  const label = join(
    x.pinned && t('已置顶', 'Pinned'),
    owner && owner !== title && owner,
    !duplicate && (!owner || x.agent !== 'Kivio Agent') && x.agent !== owner && x.agent,
    showDevice,
    resolvedStale,
  )
  const working = x.status === 'running' && !pending
  const isApproval = pending && (pending.kind === 'approval' || pending.kind === 'consent')
  const attention = pending && (pending.kind === 'input' ? t('需要你', 'Needs you') : t('待批准', 'Approve'))
  const last = Boolean(resolvedStale) && h.status !== 'online' && (attention || working) && t('上次', 'Last')
  const status = attention || (working && t('工作中', 'Working'))
  const bot = x.botId ? resolveEntryBot(h, { thread: x }) : undefined
  const fadedLead = !working && !attention && !x.unread
  const handleIntent = useCallback(() => mobile.prefetch(h.key, x.id), [h.key, x.id])
  const handlePress = useCallback(
    () => open({ name: 'chat', hostId: h.key, conversationId: x.id }),
    [open, h.key, x.id],
  )
  const handleLongPress = useCallback(() => {
    if (h.status !== 'online' || !h.writable) return
    feedback('select')
    setActionsOpen(true)
  }, [h.status, h.writable, feedback])
  const rowContent = (
    <View style={{ paddingStart: indent ? 34 : 0 }}>
      {indent && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            start: 31.5,
            top: 0,
            bottom: 0,
            width: 1.5,
            backgroundColor: c.border,
            opacity: 0.72,
          }}
        />
      )}
      <Row
        title={title}
        directory={status ? 'attention' : 'recent'}
        titleLines={2}
        preview={preview}
        previewLines={pending || query ? 2 : 1}
        leadingWidth={24}
        leading={
          !indent ? (
            bot ? (
              <View style={{ opacity: fadedLead ? 0.52 : 1 }}>
                <BotFace bot={bot} size={24} />
              </View>
            ) : x.botId ? (
              <View style={{ opacity: fadedLead ? 0.52 : 1 }}>
                <Avatar id={x.botId} size={24} />
              </View>
            ) : (
              <View style={[styles.centered, { width: 24, height: 24 }]}>
                <ProjectBadge name={owner || title} size={22} faded={fadedLead} />
              </View>
            )
          ) : undefined
        }
        selected={showingChat(selection, h.key, x.id) || undefined}
        subtitle={label}
        unread={x.unread}
        accessibilityLabel={join(
          last,
          status,
          title,
          !showDevice && h.label,
          label,
          preview,
          stamp(x.updatedAt, true),
          x.unread && t('未读', 'Unread'),
        )}
        right={
          last ? (
            <Txt kind="meta">{join(last, status)}</Txt>
          ) : working ? (
            <RunStatus value="Working" since={x.updatedAt} />
          ) : attention ? (
            <Txt
              kind="meta"
              style={{ color: isApproval ? c.warning : c.indigo, fontWeight: '500' }}
            >
              {attention}
            </Txt>
          ) : (
            <Txt kind="meta" style={{ fontVariant: ['tabular-nums'] }}>
              {stamp(x.updatedAt)}
            </Txt>
          )
        }
        onIntent={handleIntent}
        onPress={handlePress}
        onLongPress={h.status === 'online' && h.writable ? handleLongPress : undefined}
      />
      {actionsOpen && (
        <ThreadQuickActionsSheet host={h} thread={x} onClose={() => setActionsOpen(false)} />
      )}
    </View>
  )
  return reveal ? (
    <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
      {rowContent}
    </RevealMotion>
  ) : (
    rowContent
  )
})

const ProjectGroupRow = memo(function ProjectGroupRow({
  itemKey,
  host: h,
  group: g,
  set,
  choose,
  isOpen,
  subtitle,
  onToggleGroup,
  onAddGroup,
}: {
  itemKey: string
  host: Host
  group: Group
  set: boolean
  choose: boolean
  isOpen: boolean
  subtitle: string
  onToggleGroup: (itemKey: string, hostKey: string, groupId: string, isSet: boolean, isOpen: boolean) => void
  onAddGroup: (hostKey: string, groupId: string, isSet: boolean) => void
}) {
  const { c, t, reduceMotion } = useKit()
  const handleToggle = useCallback(
    () => onToggleGroup(itemKey, h.key, g.id, set, isOpen),
    [onToggleGroup, itemKey, h.key, g.id, set, isOpen],
  )
  const handleAdd = useCallback(
    () => onAddGroup(h.key, g.id, set),
    [onAddGroup, h.key, g.id, set],
  )
  const press = usePress(choose ? handleAdd : handleToggle)
  const chevronStyle = useRotation(isOpen, reduceMotion, '0deg', '90deg')
  return (
    <View style={{ position: 'relative' }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          marginHorizontal: 8,
          marginVertical: 1,
          paddingEnd: choose ? 0 : 4,
          borderRadius: 14,
          borderCurve: 'continuous',
          overflow: 'hidden',
        }}
      >
        <Pressable
          accessible
          accessibilityRole="button"
          accessibilityState={choose ? undefined : { expanded: isOpen }}
          accessibilityLabel={join(
            g.name,
            h.label,
            subtitle,
            !choose && (isOpen ? t('收起', 'Collapse') : t('展开', 'Expand')),
          )}
          {...press}
          style={({ pressed }) => [
            styles.row,
            {
              flex: 1,
              gap: 10,
              minHeight: subtitle ? 56 : 50,
              paddingStart: 12,
              paddingEnd: choose ? 12 : 6,
              paddingVertical: 10,
              alignItems: 'center',
              borderRadius: 14,
              borderCurve: 'continuous',
              backgroundColor: pressed && Platform.OS !== 'android' ? c.hover : undefined,
            },
          ]}
        >
          <ProjectBadge name={g.name} size={24} round={set} icon={set ? Layers : undefined} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt
              numberOfLines={2}
              style={{
                fontSize: 15,
                lineHeight: 21,
                fontWeight: '500',
                color: c.text,
              }}
            >
              {g.name}
            </Txt>
            {!!subtitle && (
              <Txt kind="meta" numberOfLines={1} ellipsizeMode="middle" style={{ color: c.muted }}>
                {subtitle}
              </Txt>
            )}
          </View>
          {choose ? (
            <ChevronRight size={15} strokeWidth={1.75} color={c.muted} style={{ opacity: 0.48 }} />
          ) : (
            <Animated.View style={[styles.centered, { width: 22, height: 22 }, chevronStyle]}>
              <ChevronRight color={c.muted} strokeWidth={1.85} size={15.5} />
            </Animated.View>
          )}
        </Pressable>
        {!choose && (
          <IconButton
            compact
            label={t('新建对话', 'New conversation') + ' · ' + g.name}
            icon={Plus}
            size={17}
            color={c.secondary}
            onPress={handleAdd}
          />
        )}
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          height: StyleSheet.hairlineWidth,
          backgroundColor: c.border,
          start: 54,
          end: 20,
          bottom: 0,
        }}
      />
    </View>
  )
})

export function Workspace({ choose = false, filter }: { choose?: boolean; filter?: WorkspaceFilter }) {
  const { hosts: rawHosts } = useDirectory()
  const hosts = useOptimisticHosts(rawHosts)
  const conn = useStabilizedConnections(hosts)
  const { t, feedback } = useKit()
  const { back, open, replace, tab } = useFlow()
  const refresh = useRefresh()
  const multi = hosts.length > 1
  const { width, fontScale } = useWindowMetrics()
  const pane = useContext(ListPaneWidth) ?? width
  const compact = pane / fontScale < 310
  const [index, select] = useState<WorkspaceFilter['index']>(choose ? 1 : (filter?.index ?? 1))
  const { run, busy } = useAction()
  const [facets, setFacets] = useState<Facets>({ status: filter?.status ?? 'all' })
  const { hostId, status } = facets
  const [picking, pick] = useState(false)
  const [search, setSearch] = useState<string | null>(filter?.query || null)
  const [fromLink, linked] = useState(!!filter)
  const searching = search !== null
  const deferred = useDeferredValue(search?.trim())
  const query = (searching && (fromLink ? search.trim() : deferred)) || ''
  const filtered = !!query || status !== 'all'
  const active = !!hostId || status !== 'all'
  const scoped = useMemo(
    () => (hostId ? hosts.filter((h) => h.key === hostId && !needsAuth(h)) : hosts),
    [hosts, hostId],
  )
  const earlier = scoped.filter((h) => h.hasOlder && h.status === 'online')
  const unavailable = !!hostId && !scoped.length
  const summary = join(
    status !== 'all' && statusNames(t)[status],
    hostId && (scoped[0]?.label || t('电脑已不可用', 'Computer unavailable')),
  )
  const [expanded, expand] = useState(new Set<string>())
  const [collapsed, collapse] = useState(new Set<string>())
  const justExpandedRef = useRef<{ groupKey: string; at: number } | null>(null)
  useEffect(() => {
    if (!filter) return
    pick(false)
    select(filter.index)
    linked(true)
    setSearch(filter.query || null)
    setFacets({ status: filter.status })
    collapse(new Set())
  }, [filter])
  const all = useMemo(
    () => rows(scoped, index, query, expanded, choose, status),
    [scoped, index, query, expanded, choose, status],
  )
  const data = useMemo(() => {
    if (!filtered || !index || !collapsed.size) return all
    let hideThreads = false
    return all.filter((item) => {
      if (item.group) hideThreads = collapsed.has(item.key)
      return item.group || !hideThreads
    })
  }, [all, index, collapsed, filtered])
  const changeSearch = useCallback((value: string | null) => {
    linked(false)
    setSearch(value)
    collapse((old) => (old.size ? new Set() : old))
  }, [])
  const apply = useCallback((next: Facets) => {
    setFacets(next)
    collapse(new Set())
    pick(false)
  }, [])
  const noHosts = !hosts.length

  const handleToggleGroup = useCallback(
    (itemKey: string, hostKey: string, groupId: string, isSet: boolean, isOpen: boolean) => {
      feedback('select')
      if (!isOpen) {
        justExpandedRef.current = { groupKey: `${hostKey}:${isSet ? 'set' : 'project'}:${groupId}`, at: Date.now() }
      } else {
        justExpandedRef.current = null
      }
      const change = filtered ? collapse : expand
      change((old) => {
        const next = new Set(old)
        if (next.has(itemKey)) next.delete(itemKey)
        else next.add(itemKey)
        return next
      })
    },
    [feedback, filtered],
  )
  const handleAddGroup = useCallback(
    (hostKey: string, groupId: string, isSet: boolean) => {
      ;(choose ? replace : open)({
        name: 'new',
        hostId: hostKey,
        ...(isSet ? { setId: groupId } : { projectId: groupId }),
      })
    },
    [choose, replace, open],
  )

  const render = useCallback(
    ({ item }: { item: WorkRow }) => {
      const { h, group: g, set, thread, key } = item
      if (thread) {
        const parentGroupKey = set
          ? thread.setId
            ? `${h.key}:set:${thread.setId}`
            : undefined
          : thread.projectId
            ? `${h.key}:project:${thread.projectId}`
            : undefined
        const reveal =
          !!index &&
          !!justExpandedRef.current &&
          justExpandedRef.current.groupKey === parentGroupKey &&
          Date.now() - justExpandedRef.current.at < 350
        return choose ? null : (
          <ThreadRow
            host={h}
            thread={thread}
            multi={multi}
            indent={!!index}
            duplicate={item.duplicate}
            query={query}
            staleText={conn.quietFreshness(h, t)}
            reveal={reveal}
          />
        )
      }
      if (!g) return null
      const isOpen = !choose && (filtered ? !collapsed.has(key) : expanded.has(key))
      return (
        <ProjectGroupRow
          itemKey={key}
          host={h}
          group={g}
          set={!!set}
          choose={choose}
          isOpen={isOpen}
          subtitle={join((item.duplicate || multi) && h.label, conn.quietFreshness(h, t))}
          onToggleGroup={handleToggleGroup}
          onAddGroup={handleAddGroup}
        />
      )
    },
    [
      index,
      choose,
      multi,
      query,
      conn,
      t,
      filtered,
      collapsed,
      expanded,
      handleToggleGroup,
      handleAddGroup,
    ],
  )
  const keyExtractor = useCallback((e: WorkRow) => e.key, [])
  const listFooter = useMemo(
    () =>
      !choose && earlier.length ? (
        <View style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
          <Button
            label={t('加载更早对话', 'Load older conversations')}
            variant="plain"
            busy={busy}
            onPress={() => run(() => Promise.all(earlier.map((h) => mobile.loadAll(h.key))))}
          />
        </View>
      ) : undefined,
    [choose, earlier, t, busy, run],
  )
  const listEmpty = useMemo(
    () => (
      <Empty
        icon={active || query ? Search : index === 1 ? Folder : index === 2 ? Layers : MessagesSquare}
        title={
          unavailable
            ? t('原电脑已不可用', 'Computer unavailable')
            : active || query
              ? t('没有匹配结果', 'No matches')
              : !hosts.length
                ? t('尚未连接电脑', 'No computers yet')
                : !index
                  ? t('暂无最近对话', 'No recent conversations')
                  : index === 1
                    ? t('暂无项目', 'No projects yet')
                    : t('暂无集', 'No sets yet')
        }
        body={
          unavailable
            ? t('重置筛选或在设置中重新连接。', 'Reset filters or reconnect in Settings.')
            : active || query
              ? t('试试更短的关键词，或换个分类。', 'Try fewer words or a different view.')
              : noHosts
                ? undefined
                : !index
                  ? t('选择项目或集，开始第一段对话。', 'Start a conversation in a project or set.')
                  : index === 1
                    ? t(
                        '在电脑上添加项目，然后下拉刷新。',
                        'Add a project on your computer, then pull to refresh.',
                      )
                    : t(
                        '在电脑上创建集，然后下拉刷新。',
                        'Create a set on your computer, then pull to refresh.',
                      )
        }
      >
        {!!query || active ? (
          <>
            {!!query && (
              <Button
                variant="plain"
                label={t('清空搜索', 'Clear search')}
                onPress={() => changeSearch('')}
              />
            )}
            {active && (
              <Button
                variant="secondary"
                label={t('重置筛选', 'Reset filters')}
                onPress={() => apply({ status: 'all' })}
              />
            )}
          </>
        ) : noHosts ? (
          <Button label={t('到首页连接', 'Connect from Home')} onPress={() => tab('Home')} />
        ) : !index ? (
          <Button icon={Folder} label={t('打开项目', 'Open projects')} onPress={() => select(1)} />
        ) : null}
      </Empty>
    ),
    [active, query, index, unavailable, hosts.length, noHosts, t, changeSearch, apply, tab],
  )

  return (
    <>
      <Header
        title={choose ? t('选择项目或集', 'Choose project or set') : t('项目', 'Projects')}
        subtitle={choose ? undefined : summary || undefined}
        onBack={choose ? back : undefined}
        search={{
          value: search,
          onChange: changeSearch,
          autoFocus: !fromLink,
          placeholder: !index
            ? t('搜索对话或消息', 'Find a chat or message')
            : index === 1
              ? choose
                ? t('搜索项目', 'Find a project')
                : t('搜索项目或对话', 'Find a project or chat')
              : choose
                ? t('搜索集', 'Find a set')
                : t('搜索集或对话', 'Find a set or chat'),
        }}
        right={
          <View style={[styles.row, { gap: 6 }]}>
            {!choose && !compact && (
              <FilterPill
                icon={MessagesSquare}
                chevron={false}
                label={t('对话', 'Chats')}
                onPress={() => tab('Home')}
              />
            )}
            {!choose && (!!hosts.length || active) && (
              <FilterPill
                icon={SlidersHorizontal}
                label={summary || t('筛选', 'Filter')}
                active={active}
                onPress={() => {
                  Keyboard.dismiss()
                  pick(true)
                }}
              />
            )}
            <SearchToggle value={search} change={changeSearch} />
          </View>
        }
      />
      <TopSyncBar inline visible={conn.anySyncBar} />
      <Segments
        items={[...(!choose ? [t('最近', 'Recent')] : []), t('项目', 'Projects'), t('集', 'Sets')]}
        index={index - Number(choose)}
        onChange={(i) => {
          const next = i + Number(choose)
          if (next === 0 || next === 1 || next === 2) select(next)
        }}
      />
      <DirectoryList
        reselectTab={choose ? undefined : 'Workspace'}
        section={index}
        filter={active || query ? JSON.stringify([hostId, status, query]) : ''}
        refreshControl={refresh}
        data={data}
        renderItem={render}
        keyExtractor={keyExtractor}
        ListFooterComponent={listFooter}
        ListEmptyComponent={listEmpty}
      />
      {picking && (
        <WorkspaceFilters
          filter={{ index, query: search?.trim() || '', ...facets }}
          hosts={hosts}
          apply={apply}
          close={() => pick(false)}
        />
      )}
    </>
  )
}

function shortWorkspacePath(path?: string) {
  if (!path) return undefined
  return path.length > 42 ? '…/' + path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : path
}

function NewConversationInputCapsule({
  text,
  busy,
  compact,
  viewport,
  onChangeText,
  onFocusChange,
  children,
}: {
  text: string
  busy: boolean
  compact: boolean
  viewport: number
  onChangeText: (v: string) => void
  onFocusChange: (focused: boolean) => void
  children: ReactNode
}) {
  const { c, dark, t } = useKit()
  const [focused, setFocused] = useState(false)
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: focused ? c.accent : c.border,
        borderRadius: 24,
        borderCurve: 'continuous',
        backgroundColor: c.card,
        boxShadow: focused
          ? `0 0 0 3px ${c.soft}`
          : `0 6px 18px -10px ${c.shadowStrong}`,
        paddingHorizontal: 6,
        paddingTop: 6,
        paddingBottom: 4,
      }}
    >
      <TextInput
        autoComplete="off"
        importantForAutofill="no"
        multiline
        submitBehavior="newline"
        textBreakStrategy="simple"
        textAlignVertical="top"
        accessibilityLabel={t('第一条消息', 'First message')}
        placeholder={
          compact
            ? t('描述要完成的工作…', 'What to build…')
            : t('描述要完成的工作…', 'Describe what you want to work on…')
        }
        placeholderTextColor={c.muted}
        cursorColor={c.accent}
        selectionColor={c.accent}
        keyboardAppearance={dark ? 'dark' : 'light'}
        value={text}
        editable={!busy}
        onFocus={() => {
          setFocused(true)
          onFocusChange(true)
        }}
        onBlur={() => {
          setFocused(false)
          onFocusChange(false)
        }}
        onChangeText={onChangeText}
        style={[
          styles.body,
          {
            minHeight: 44,
            maxHeight: Math.max(88, Math.min(180, viewport * 0.36)),
            paddingHorizontal: 12,
            paddingTop: 8,
            paddingBottom: 6,
            color: c.text,
          },
        ]}
      />
      {children}
    </View>
  )
}

export function NewConversation({
  host: h,
  projectId,
  setId,
}: {
  host: Host
  projectId?: string
  setId?: string
}) {
  const flow = useFlow()
  const multiHosts = useHasMultipleHosts()
  const { t, c, feedback, reduceMotion, notice } = useKit()
  const { height, width, fontScale } = useWindowMetrics()
  const extraPad = useReadingExtraPad()
  const [viewport, setViewport] = useState(height)
  const focusedRef = useRef(false)
  const [recording, setRecording] = useState(false)
  const listening = useRef(false)
  const dictationSeq = useRef(0)
  const group = projectId ? h.projects.find((g) => g.id === projectId) : h.sets.find((g) => g.id === setId)
  const [pathOpen, showPath] = useState(false)
  const path = group?.workspaceRoot
  const shortPath = shortWorkspacePath(path)
  const id = 'new:' + JSON.stringify([projectId, setId])
  const [userAgent, select] = useState<string>()
  const [choice, choose] = useState<Agent['models'][number]>()
  const [picker, show] = useState<'run' | 'project'>()
  const { run, busy } = useAction()
  const [error, fail] = useState('')
  const list = useAgentCatalog(h, projectId)

  // Remember the active project/set so tapping the Compose FAB returns here in one tap.
  useEffect(() => {
    if (!group) return
    saveComposeTarget({
      hostId: h.key,
      environmentId: h.environmentId,
      ...(projectId ? { projectId } : setId ? { setId } : {}),
    })
  }, [h.key, h.environmentId, projectId, setId, group])

  // Reset per-screen explicit overrides when switching host/project/set so saved defaults apply cleanly.
  useEffect(() => {
    select(undefined)
    choose(undefined)
    showPath(false)
    fail('')
  }, [h.key, projectId, setId])

  useFocusEffect(
    useCallback(() => {
      return () => {
        if (!listening.current) return
        ++dictationSeq.current
        listening.current = false
        setRecording(false)
        void cancelDictation().catch(() => {})
      }
    }, []),
  )

  const composeMemory = useSyncExternalStore(subscribeComposeMemory, getComposeMemory)
  const savedRun = useMemo(() => {
    const scope = composeScopeKey(h.environmentId, projectId, setId)
    return composeMemory.byScope?.[scope] || composeMemory.lastRun
  }, [composeMemory, h.environmentId, projectId, setId])
  const resolvedDefault = useMemo(() => resolveDefaultRun(list.data, savedRun), [list.data, savedRun])
  const agent = userAgent ? list.data?.find((a) => a.id === userAgent) : resolvedDefault.agent
  const model = userAgent || choice ? conversationModel(agent, choice) : resolvedDefault.model
  const staleModel = !!choice && !model
  const { text, edit, flush } = useDraft(h, id)

  const latest = h.deliveries
    .slice()
    .reverse()
    .find((d) => d.command === 'chat_create_conversation' && d.originId === id)
  const needsLookup = latest?.state === 'unknown' || latest?.state === 'sending'
  const [dismissed, dismiss] = useState('')
  const recovered =
    latest?.state === 'accepted' &&
    latest.id !== dismissed &&
    !busy &&
    !!text.trim() &&
    !h.deliveries.some((d) => d.command === 'chat_send_message' && d.conversationId === latest.conversationId)
      ? latest
      : undefined
  const review = () =>
    run(async () => {
      if (!recovered) return
      const conversationId = recovered.conversationId
      const currentText = await flush()
      if (!(await moveFirstMessage(mobile, h, id, conversationId, currentText)))
        notice(t('草稿有变化，请核对原对话。', 'Drafts changed. Review the original conversation.'))
      flow.replace({ name: 'chat', hostId: h.key, conversationId })
    })

  const ready = h.writable && !!group && !list.busy && !list.failure && !staleModel && !!text.trim()
  const canSend = ready && !!agent && !agent.unavailable && !needsLookup && !recovered && !recording

  const projectSpring = useScalePress(reduceMotion, 0.97)
  const modelSpring = useScalePress(reduceMotion, 0.97)

  async function speak() {
    const turn = ++dictationSeq.current
    if (listening.current) {
      listening.current = false
      setRecording(false)
      await cancelDictation().catch(() => {})
      return
    }
    listening.current = true
    setRecording(true)
    fail('')
    try {
      const speech = await dictation()
      if (dictationSeq.current !== turn || !speech.trim()) return
      const current = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
      if (current) await mobile.draft(h.key, id, [current.drafts[id], speech].filter(Boolean).join(' '))
    } catch {
      if (dictationSeq.current === turn)
        fail(
          t(
            '无法使用本地语音识别，请检查权限和离线语音包，或继续打字。',
            'On-device dictation unavailable. Check permissions and offline language support, or type.',
          ),
        )
    } finally {
      if (dictationSeq.current === turn) {
        listening.current = false
        setRecording(false)
      }
    }
  }

  function submit() {
    if (!canSend || !agent) return
    feedback('confirm')
    run(async () => {
      fail('')
      saveComposeRun(h.environmentId, projectId, setId, {
        agentId: agent.id,
        modelId: model?.id,
        providerId: model?.providerId,
      })
      const currentText = await flush()
      const conversationId = await mobile.create(h.key, {
        projectId,
        setId,
        agentId: agent.id,
        model: model?.id,
        providerId: model?.providerId,
      })
      const moved = await moveFirstMessage(mobile, h, id, conversationId, currentText)
      if (!moved) {
        if (flow.isVisible()) flow.replace({ name: 'chat', hostId: h.key, conversationId })
        notice(
          t(
            '对话已创建。草稿有变化，请核对后手动发送。',
            'Conversation created. Drafts changed. Review before sending.',
          ),
        )
        return
      }
      const msgId = createClientMessageId()
      const outboxKey = localOutboxScope(h.key, h.environmentId, conversationId)
      beginLocalSend(outboxKey, {
        messageId: msgId,
        text: currentText,
        uploads: [],
        createdAt: Date.now(),
      })
      void mobile.draft(h.key, conversationId, '').catch(() => {})
      if (flow.isVisible()) flow.replace({ name: 'chat', hostId: h.key, conversationId })
      let discardImmediate = false
      void mobile
        .send(h.key, conversationId, currentText, [], undefined, undefined, msgId)
        .catch((err) => {
          const code = errorCode(err) || (err instanceof Error ? err.message : '')
          if (code === 'UNKNOWN') return
          const snap = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
          const recorded =
            snap?.deliveries.some((d) => d.messageId === msgId) ||
            snap?.chats[conversationId]?.messages.some((m) => m.id === msgId)
          if (!recorded) {
            discardImmediate = true
            replaceLiveDraft(snap ?? h, conversationId, currentText, false)
            notice(problem(err, t))
          }
        })
        .finally(() => {
          if (discardImmediate) endLocalSend(outboxKey, msgId)
          else settleLocalSend(outboxKey, msgId)
        })
    }, fail)
  }

  const submitRef = useRef(submit)
  submitRef.current = submit
  useEffect(() => {
    return observeShortcut('submit', () => {
      if (focusedRef.current) submitRef.current()
    })
  }, [])
  const handleFocusChange = useCallback((next: boolean) => {
    focusedRef.current = next
  }, [])
  const handleTextChange = useCallback(
    (v: string) => {
      edit(v)
      fail((prev) => (prev ? '' : prev))
    },
    [edit],
  )

  const loadingAgents = list.busy && !list.data
  const hasRunIssue = !loadingAgents && (staleModel || !agent || !!agent.unavailable)
  const modelPillLabel = loadingAgents
    ? t('读取代理…', 'Loading…')
    : staleModel
      ? t('重选模型', 'Choose model')
      : !agent
        ? t('选择代理', 'Choose agent')
        : formatComposerModelLabel(agent.name, model?.name) || agent.name

  const shortViewport = viewport > 0 && viewport < 360
  const tight = viewport < 4 * touch
  const compact = width < 360 || fontScale > 1.2
  const MachineIcon = machine(h)
  const statusDotColor =
    h.status === 'online' ? c.success : h.status === 'connecting' ? c.warning : c.danger

  return (
    <>
      <Header
        title={t('新建对话', 'New thread')}
        subtitle={freshness(h, t) || undefined}
        onBack={flow.back}
        right={<HostAction host={h} />}
      />
      <View
        style={{ flex: 1 }}
        onLayout={(e) => {
          const next = shouldUpdateViewportState(viewport, e.nativeEvent.layout.height, false)
          if (next !== null) setViewport(next)
        }}
      >
        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustKeyboardInsets={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: shortViewport ? 'flex-end' : 'center',
            paddingHorizontal: 24 + extraPad,
            paddingVertical: shortViewport ? 8 : 20,
            gap: 12,
          }}
        >
          {!shortViewport && (
            <View style={{ alignItems: 'center', width: '100%' }}>
              <View style={{ marginBottom: 14 }}>
                <ProjectBadge
                  name={group?.name || 'K'}
                  size={42}
                  round={!!setId}
                  icon={setId ? Layers : undefined}
                />
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                  alignItems: 'center',
                  rowGap: 6,
                  columnGap: 6,
                  maxWidth: 340,
                }}
              >
                <Txt
                  kind="headline"
                  style={{ fontSize: 22, lineHeight: 30, textAlign: 'center', letterSpacing: -0.4 }}
                >
                  {t('要在', setId ? 'Work on' : 'What should we build in')}
                </Txt>
                <Animated.View style={{ transform: [{ scale: projectSpring.scale }] }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      t('切换项目或集', 'Switch project or set') + (group ? ' · ' + group.name : '')
                    }
                    onPressIn={projectSpring.onPressIn}
                    onPressOut={projectSpring.onPressOut}
                    onPress={() => {
                      feedback('select')
                      Keyboard.dismiss()
                      show('project')
                    }}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 3,
                      borderRadius: 11,
                      borderCurve: 'continuous',
                      backgroundColor: pressed ? c.hover : c.surface,
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: group ? c.border : c.danger,
                      maxWidth: Math.min(260, width - 84),
                    })}
                  >
                    <Txt
                      kind="headline"
                      numberOfLines={1}
                      style={{
                        fontSize: 20,
                        lineHeight: 27,
                        color: group ? c.text : c.danger,
                        flexShrink: 1,
                      }}
                    >
                      {group?.name || t('选择项目', 'Choose project')}
                    </Txt>
                    <ChevronDown size={15} strokeWidth={2} color={c.muted} />
                  </Pressable>
                </Animated.View>
                <Txt
                  kind="headline"
                  style={{ fontSize: 22, lineHeight: 30, textAlign: 'center', letterSpacing: -0.4 }}
                >
                  {t(setId ? '集中做什么？' : '里做什么？', '?')}
                </Txt>
              </View>
              <Pressable
                accessibilityRole="button"
                hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
                accessibilityLabel={join(h.label, freshness(h, t) || t('已连接', 'Connected'))}
                onPress={() => {
                  feedback('select')
                  Keyboard.dismiss()
                  if (multiHosts) show('project')
                  else flow.open({ name: 'device', hostId: h.key })
                }}
                style={({ pressed }) => [
                  styles.row,
                  {
                    marginTop: 14,
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 999,
                    borderCurve: 'continuous',
                    backgroundColor: pressed ? c.hover : c.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                    maxWidth: '88%',
                    transform: pressed ? [{ scale: 0.97 }] : undefined,
                  },
                ]}
              >
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 3.5,
                    backgroundColor: statusDotColor,
                  }}
                />
                <MachineIcon size={13} strokeWidth={1.85} color={c.secondary} />
                <Txt
                  kind="meta"
                  numberOfLines={1}
                  style={{ color: c.secondary, fontWeight: '500', flexShrink: 1 }}
                >
                  {h.label}
                </Txt>
                {multiHosts && <ChevronDown size={13} strokeWidth={1.85} color={c.muted} />}
              </Pressable>
              {!!shortPath && (
                <Pressable
                  accessibilityRole={shortPath === path ? undefined : 'button'}
                  disabled={shortPath === path}
                  onPress={() => {
                    feedback('select')
                    showPath((v) => !v)
                  }}
                  style={({ pressed }) => ({
                    marginTop: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 2,
                    opacity: pressed ? 0.65 : 1,
                    maxWidth: '92%',
                  })}
                >
                  <Txt
                    kind="meta"
                    numberOfLines={pathOpen ? 3 : 1}
                    ellipsizeMode="middle"
                    style={{ textAlign: 'center', fontSize: 11.5, color: c.muted }}
                  >
                    {pathOpen ? path : shortPath}
                  </Txt>
                </Pressable>
              )}
            </View>
          )}
          {!!list.failure && <Loading state={list} />}
          {needsLookup && (
            <SurfaceCard style={{ padding: 14, gap: 10 }}>
              <Txt kind="label">
                {t('上次创建结果待确认，请先核对回执。', 'Previous creation is pending confirmation.')}
              </Txt>
              <Button
                variant="secondary"
                label={t('核对原回执', 'Check creation receipt')}
                disabled={!h.writable}
                busy={busy}
                onPress={() => run(() => mobile.reconcile(h.key))}
              />
            </SurfaceCard>
          )}
          {!needsLookup && recovered && (
            <SurfaceCard style={{ padding: 14, gap: 10 }}>
              <Txt kind="body" style={{ fontSize: 14, lineHeight: 20 }}>
                {t(
                  '已找到创建记录。先查看代理、模型和对话，草稿不会自动发送。',
                  'Creation receipt found. Review the agent, model and conversation before sending.',
                )}
              </Txt>
              <View style={[styles.wrap, { gap: 8 }]}>
                <Button label={t('核对原对话', 'Review conversation')} onPress={review} />
                <Button
                  variant="plain"
                  label={t('另建对话', 'Start separate')}
                  onPress={() => dismiss(recovered.id)}
                />
              </View>
            </SurfaceCard>
          )}
        </ScrollView>

        {/* Adaptive draft context chips right above composer when keyboard hides the Hero */}
        {shortViewport && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              paddingHorizontal: 16 + extraPad,
              paddingBottom: 6,
              gap: 8,
              alignItems: 'center',
            }}
          >
            <Pressable
              accessibilityRole="button"
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              accessibilityLabel={t('切换项目或集', 'Switch project or set')}
              onPress={() => {
                feedback('select')
                Keyboard.dismiss()
                show('project')
              }}
              style={({ pressed }) => [
                styles.row,
                {
                  gap: 6,
                  minHeight: 32,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderCurve: 'continuous',
                  backgroundColor: pressed ? c.hover : c.surface,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: group ? c.border : c.danger,
                  maxWidth: 220,
                  transform: pressed ? [{ scale: 0.97 }] : undefined,
                },
              ]}
            >
              <ProjectBadge
                name={group?.name || 'K'}
                size={16}
                round={!!setId}
                icon={setId ? Layers : undefined}
              />
              <Txt
                kind="meta"
                numberOfLines={1}
                style={{ color: group ? c.text : c.danger, fontWeight: '500', flexShrink: 1 }}
              >
                {group?.name || t('选择项目', 'Choose project')}
              </Txt>
              <ChevronDown size={12} strokeWidth={2} color={c.muted} />
            </Pressable>
            {(multiHosts || h.status !== 'online') && (
              <Pressable
                accessibilityRole="button"
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityLabel={h.label}
                onPress={() => {
                  feedback('select')
                  Keyboard.dismiss()
                  if (multiHosts) show('project')
                  else flow.open({ name: 'device', hostId: h.key })
                }}
                style={({ pressed }) => [
                  styles.row,
                  {
                    gap: 5,
                    minHeight: 32,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderCurve: 'continuous',
                    backgroundColor: pressed ? c.hover : c.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                    transform: pressed ? [{ scale: 0.97 }] : undefined,
                  },
                ]}
              >
                <View
                  style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusDotColor }}
                />
                <MachineIcon size={12} strokeWidth={1.85} color={c.secondary} />
                <Txt kind="meta" numberOfLines={1} style={{ color: c.secondary, fontWeight: '500' }}>
                  {h.label}
                </Txt>
              </Pressable>
            )}
          </ScrollView>
        )}

        {/* Bottom Composer Surface — same tactile capsule language as active Conversation */}
        <View
          style={{
            paddingHorizontal: 16 + extraPad,
            paddingTop: 8,
            paddingBottom: tight ? 4 : 10,
            gap: 6,
            backgroundImage: easedBackdropGradient(c.bg, 62),
          }}
        >
          {!!error && (
            <Txt kind="meta" accessibilityRole="alert" style={{ color: c.danger, paddingHorizontal: 6 }}>
              {error}
            </Txt>
          )}
          {!h.writable && (
            <Txt kind="meta" style={{ paddingHorizontal: 6 }}>
              {t(
                '当前只能保留草稿，连接并取得写入权限后再发送。',
                'Draft only. Reconnect with write access to send.',
              )}
            </Txt>
          )}
          {recording && (
            <Txt kind="meta" style={{ paddingHorizontal: 6, color: c.danger }}>
              {t('本机听写中，点方块取消', 'Dictating on device. Tap stop to cancel.')}
            </Txt>
          )}
          <NewConversationInputCapsule
            text={text}
            busy={busy}
            compact={compact}
            viewport={viewport}
            onChangeText={handleTextChange}
            onFocusChange={handleFocusChange}
          >
            <View
              style={[
                styles.row,
                {
                  justifyContent: 'space-between',
                  paddingStart: 4,
                  paddingEnd: 0,
                  gap: 6,
                },
              ]}
            >
              <Animated.View style={{ flexShrink: 1, transform: [{ scale: modelSpring.scale }] }}>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={{ top: 5, bottom: 5, left: 3, right: 3 }}
                  accessibilityLabel={
                    t('代理与模型', 'Agent and model') + ' · ' + modelPillLabel
                  }
                  disabled={busy || loadingAgents || !list.data}
                  onPressIn={modelSpring.onPressIn}
                  onPressOut={modelSpring.onPressOut}
                  onPress={() => {
                    feedback('select')
                    Keyboard.dismiss()
                    show('run')
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      minHeight: 36,
                      paddingHorizontal: 11,
                      paddingVertical: 6,
                      gap: 6,
                      borderRadius: 999,
                      borderCurve: 'continuous',
                      backgroundColor: hasRunIssue
                        ? c.dangerSoft
                        : pressed
                          ? c.hover
                          : c.surface,
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: hasRunIssue ? c.danger : c.border,
                      opacity: busy ? 0.6 : 1,
                    },
                  ]}
                >
                  {loadingAgents ? (
                    <DelayedSpinner size="small" color={c.accent} />
                  ) : model ? (
                    <ModelBrandIcon model={model.id} name={model.name} size={15} />
                  ) : (
                    <AgentBrandIcon id={agent?.id} name={agent?.name} size={15} />
                  )}
                  <Txt
                    kind="meta"
                    numberOfLines={1}
                    style={{
                      fontSize: 13,
                      lineHeight: 17,
                      fontWeight: '500',
                      color: hasRunIssue ? c.danger : c.text,
                      flexShrink: 1,
                    }}
                  >
                    {modelPillLabel}
                  </Txt>
                  {!loadingAgents && (
                    <ChevronDown
                      size={13}
                      strokeWidth={1.85}
                      color={hasRunIssue ? c.danger : c.muted}
                    />
                  )}
                </Pressable>
              </Animated.View>

              <View style={[styles.row, { gap: 0 }]}>
                {stage >= 2 && (
                  <IconButton
                    label={
                      recording ? t('取消听写', 'Cancel dictation') : t('本机听写', 'On-device dictation')
                    }
                    icon={recording ? Square : Mic}
                    size={19}
                    color={recording ? c.danger : c.secondary}
                    disabled={busy}
                    onPress={speak}
                  />
                )}
                <IconButton
                  icon={ArrowUp}
                  size={18}
                  label={t('创建并发送', 'Create and send')}
                  fill={canSend ? c.prominent : c.hover}
                  color={canSend ? c.onProminent : c.muted}
                  disabled={!canSend}
                  busy={busy}
                  onPress={submit}
                />
              </View>
            </View>
          </NewConversationInputCapsule>
        </View>
      </View>

      {picker === 'run' && (
        <Sheet title={t('代理与模型', 'Agent & model')} close={() => show(undefined)} tall>
          {!!list.data?.length && (
            <AgentSelectorRow
              agents={list.data}
              selectedId={agent?.id}
              onSelect={(a) => {
                select(a.id)
                choose(undefined)
                saveComposeRun(h.environmentId, projectId, setId, {
                  agentId: a.id,
                  modelId: a.models[0]?.id,
                  providerId: a.models[0]?.providerId,
                })
              }}
            />
          )}
          {!!agent?.unavailable && (
            <Txt kind="meta" style={{ color: c.danger, paddingHorizontal: 20, paddingTop: 6 }}>
              {agent.unavailable}
            </Txt>
          )}
          {h.full &&
            h.capabilities.mobileCatalog !== true &&
            (agent?.id === 'builtin' || agent?.id === 'chat') && (
              <Txt kind="meta" style={{ paddingHorizontal: 20, paddingTop: 8 }}>
                {t(
                  '沿用电脑配置，更新电脑端后可选模型。',
                  'Using Host settings. Update the Host to choose a model.',
                )}
              </Txt>
            )}
          {staleModel && !agent?.models.length && (
            <View style={{ paddingTop: 10 }}>
              <Row
                title={t('沿用代理配置', 'Use agent configuration')}
                onPress={() => {
                  choose(undefined)
                  show(undefined)
                }}
              />
            </View>
          )}
          {agent && agent.models.length > 0 ? (
            <ModelGroupList
              models={agent.models}
              selected={model}
              agentName={agent.name}
              onSelect={(m) => {
                select(agent.id)
                choose(m)
                saveComposeRun(h.environmentId, projectId, setId, {
                  agentId: agent.id,
                  modelId: m.id,
                  providerId: m.providerId,
                })
                show(undefined)
              }}
            />
          ) : (
            <View style={{ paddingTop: 10 }}>
              <Section title={t('模型', 'Model')} />
              <Row
                title={t('沿用代理默认模型', 'Use agent default model')}
                chevron={false}
                selected
                right={<Check color={c.accent} size={20} />}
                onPress={() => show(undefined)}
              />
            </View>
          )}
        </Sheet>
      )}

      {picker === 'project' && (
        <ProjectSwitcherSheet
          currentHostKey={h.key}
          currentProjectId={projectId}
          currentSetId={setId}
          close={() => show(undefined)}
          onSelect={(targetHost, targetGroup, isSet) => {
            show(undefined)
            saveComposeTarget({
              hostId: targetHost.key,
              environmentId: targetHost.environmentId,
              ...(isSet ? { setId: targetGroup.id } : { projectId: targetGroup.id }),
            })
            flow.replace({
              name: 'new',
              hostId: targetHost.key,
              ...(isSet ? { setId: targetGroup.id } : { projectId: targetGroup.id }),
            })
          }}
        />
      )}
    </>
  )
}

function ProjectSwitcherSheet({
  currentHostKey,
  currentProjectId,
  currentSetId,
  close,
  onSelect,
}: {
  currentHostKey: string
  currentProjectId?: string
  currentSetId?: string
  close: () => void
  onSelect: (host: Host, group: Group, isSet: boolean) => void
}) {
  const { hosts } = useDirectory()
  const { c, t, feedback } = useKit()
  const [search, setSearch] = useState('')
  const query = useDeferredValue(search)
  const usable = useMemo(() => hosts.filter((item) => !needsAuth(item) && item.status !== 'upgrade'), [hosts])
  const conn = useStabilizedConnections(usable)
  const multi = usable.length > 1
  const terms = useMemo(() => searchTerms(query), [query])

  const projectItems = useMemo(() => {
    const out: { host: Host; group: Group }[] = []
    for (const item of usable) {
      for (const g of item.projects) {
        if (!terms.length || matchesTerms(terms, g.name, g.workspaceRoot, item.label)) {
          out.push({ host: item, group: g })
        }
      }
    }
    return out
  }, [usable, terms])

  const setItems = useMemo(() => {
    const out: { host: Host; group: Group }[] = []
    for (const item of usable) {
      for (const g of item.sets) {
        if (!terms.length || matchesTerms(terms, g.name, item.label)) {
          out.push({ host: item, group: g })
        }
      }
    }
    return out
  }, [usable, terms])

  const total = projectItems.length + setItems.length

  return (
    <Sheet title={t('切换项目或集', 'Switch project or set')} close={close}>
      {(total > 5 || !!search) && (
        <View style={{ paddingTop: 12 }}>
          <SearchBar
            placeholder={t('搜索项目、集或电脑', 'Find a project, set or computer')}
            value={search}
            onChange={setSearch}
          />
        </View>
      )}
      {!!projectItems.length && (
        <>
          <Section title={t('项目', 'Projects')} />
          {projectItems.map(({ host: item, group: g }) => {
            const active = item.key === currentHostKey && g.id === currentProjectId && !currentSetId
            return (
              <Row
                key={`p:${item.key}:${g.id}`}
                title={g.name}
                titleLines={2}
                leading={<ProjectBadge name={g.name} size={24} />}
                subtitle={join(multi && item.label, shortWorkspacePath(g.workspaceRoot), conn.quietFreshness(item, t))}
                chevron={false}
                selected={active}
                right={active && <Check color={c.accent} size={20} />}
                onPress={() => {
                  feedback('select')
                  onSelect(item, g, false)
                }}
              />
            )
          })}
        </>
      )}
      {!!setItems.length && (
        <>
          <Section title={t('集', 'Sets')} />
          {setItems.map(({ host: item, group: g }) => {
            const active = item.key === currentHostKey && g.id === currentSetId && !currentProjectId
            return (
              <Row
                key={`s:${item.key}:${g.id}`}
                title={g.name}
                titleLines={2}
                leading={<ProjectBadge name={g.name} size={24} round icon={Layers} />}
                subtitle={join(multi && item.label, conn.quietFreshness(item, t))}
                chevron={false}
                selected={active}
                right={active && <Check color={c.accent} size={20} />}
                onPress={() => {
                  feedback('select')
                  onSelect(item, g, true)
                }}
              />
            )
          })}
        </>
      )}
      {!total && (
        <Empty
          icon={query ? Search : Folder}
          title={query ? t('没有匹配结果', 'No matches') : t('暂无可用项目或集', 'No projects or sets yet')}
        >
          {!!query && <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => setSearch('')} />}
        </Empty>
      )}
    </Sheet>
  )
}
