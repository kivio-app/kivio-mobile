import { corners } from './corners'
import { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Animated, Image, Keyboard, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { useFocusEffect, useIsFocused } from '@react-navigation/native'
import * as Clipboard from 'expo-clipboard'
import {
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  FileText,
  Folder,
  FolderPlus,
  Images,
  Layers,
  MessagesSquare,
  Mic,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react-native'
import { matchesDeviceFilter, routesOf } from '../core/devices'
import { errorCode, formatAgentName } from '../core/decode'
import { mobile, type Agent, type Group, type Host, type Thread, type Upload } from '../core'
import { stage } from '../stage'
import { cancelDictation, dictation, observeImagePaste, observeShortcut, type ImagePasteEvent } from '../system'
import {
  ATTACHMENT_ENCODED_CAP,
  createDismissWaiter,
  encodedUploadsBytes,
  formatAttachmentError,
  type AttachmentSource,
  type DismissWaiter,
} from './attachmentFlow'
import { encodeLocalPickedAssets, pickAttachmentFiles } from './composer'
import { TopSyncBar } from './chatLoading'
import { RuntimePickerSheet } from './conversationWorkState'
import { ComputerChatHeader, ComputerEditorRow, useComputerDock, useComputerRuntime } from './computerChat'
import { ComposerHint } from './composerHint'
import { DesktopStart } from './desktopStartView'
import { NewWorkspaceSheet, type NewWorkspace } from './newWorkspace'
import { place, writableDirectory } from './phonePlaces'
import { starterTarget } from './desktopStart'
import { chatFrame, editorHeight } from './chatLayout'
import { ActionMenu } from './phoneMotion'
import { FocusablePressable as Pressable } from './gestures'
import {
  Avatar,
  Button,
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
  useWindowMetrics,
} from './kit'
import {
  HostAction,
  Loading,
  RunStatus,
  freshness,
  join,
  problem,
  source,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useLoad,
} from './flow'
import { composerScopeKey, replaceLiveDraft, useDraft } from './draft'
import { PersistentHint, persistentAction, persistentHelp, usePersistentDraft } from './persistent'
import { linkEffort, linkMessage } from './persistentMode'
import { shortcutScope, intentDrafts, appendShortcutText, draftLifetime, draftAfterFailure, draftReviewSlot, type DraftReview } from './intentDrafts'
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
  canComposeIn,
  composeScopeKey,
  currentComposeHost,
  conversationModel,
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
import { ConversationLifecycleRows, ConversationRenameSheet } from './conversationWorkState'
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
  hideOwner = false,
}: {
  host: Host
  thread: Thread
  multi: boolean
  indent?: boolean
  duplicate?: boolean
  query?: string
  staleText?: string
  reveal?: boolean
  hideOwner?: boolean
}) {
  const { open, selection } = useFlow()
  const { t, c, feedback, reduceMotion } = useKit()
  const [manageOpen, setManageOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const title = x.title || t('新对话', 'New conversation')
  const pending = pendingByConversation(h.pending).get(x.id)
  const preview = threadPreview(x, pending, query)
  const owner = !hideOwner && (!indent || !!query) && source(h, x)
  const showDevice = (duplicate || multi) && h.label
  const resolvedStale = staleText !== undefined ? staleText : freshness(h, t)
  const agentLabel = formatAgentName(x.agent)
  const label = join(
    x.pinned && t('已置顶', 'Pinned'),
    owner && owner !== title && owner,
    !duplicate && (!owner || agentLabel !== 'Kivio Agent') && agentLabel !== owner && agentLabel,
    showDevice,
    resolvedStale,
  )
  const working = x.status === 'running' && !pending
  const isApproval = pending && (pending.kind === 'approval' || pending.kind === 'consent')
  const attention = pending && (pending.kind === 'input' ? t('需要你', 'Needs you') : t('待批准', 'Approve'))
  const last = Boolean(resolvedStale) && h.status !== 'online' && (attention || working) && t('上次', 'Last')
  const status = attention || (working && t('工作中', 'Working'))
  const bot = x.botId ? resolveEntryBot(h, { thread: x }) : undefined
  const handleIntent = useCallback(() => mobile.prefetch(h.key, x.id), [h.key, x.id])
  const handlePress = useCallback(
    () => open({ name: 'chat', hostId: h.key, conversationId: x.id }),
    [open, h.key, x.id],
  )
  const canManage = h.status === 'online' && h.writable
  const handleLongPress = useCallback(() => {
    if (!canManage) return
    feedback('confirm')
    setManageOpen(true)
  }, [canManage, feedback])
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
        titleLines={1}
        preview={preview}
        previewLines={query ? 2 : 1}
        leadingWidth={24}
        leading={
          !indent ? (
            bot ? (
              <BotFace bot={bot} size={24} />
            ) : x.botId ? (
              <Avatar id={x.botId} size={24} />
            ) : (
              <View style={[styles.centered, { width: 24, height: 24 }]}>
                <ProjectBadge name={owner || title} size={22} />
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
            <RunStatus value="Working" since={x.updatedAt} showLabel />
          ) : attention ? (
            <Txt
              kind="meta"
              style={{ color: c.warning, fontWeight: '500' }}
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
        onLongPress={canManage ? handleLongPress : undefined}
      />
      {manageOpen && (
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
      {renameOpen && (
        <ConversationRenameSheet
          hostKey={h.key}
          conversationId={x.id}
          initialTitle={title}
          close={() => setRenameOpen(false)}
        />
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
          borderRadius: corners.field,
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
              borderRadius: corners.field,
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

// Resolve the new ID against the live directory. A refreshed list may reorder
// computers or replace a route while the name form is open.
function CreateProject({ target, close, created }: {
  target: NewWorkspace
  close: () => void
  created: (host: Host, project: Group) => void
}) {
  const { hosts } = useDirectory()
  const { notice, t } = useKit()
  return (
    <NewWorkspaceSheet
      target={target}
      host={hosts.find((h) => h.key === target.at.host)}
      close={close}
      created={(at) => {
        close()
        const host = mobile.snapshot().hosts.find((h) => writableDirectory(h, target.at))
        const project = host?.projects.find((g) => g.id === at.id)
        if (host && project) created(host, project)
        else notice(t('项目已创建，请刷新原电脑的目录。', 'Project created. Refresh the original computer.'))
      }}
    />
  )
}

export function Workspace({ choose = false, filter, draftTicket }: { choose?: boolean; filter?: WorkspaceFilter; draftTicket?:number }) {
  const { hosts: rawHosts } = useDirectory()
  const hosts = useOptimisticHosts(rawHosts)
  const conn = useStabilizedConnections(hosts)
  const { t, feedback, notice } = useKit()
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
  const [creation, create] = useState<NewWorkspace>()
  const [search, setSearch] = useState<string | null>(filter?.query || null)
  const [fromLink, linked] = useState(!!filter)
  const searching = search !== null
  const deferred = useDeferredValue(search?.trim())
  const query = (searching && (fromLink ? search.trim() : deferred)) || ''
  const filtered = !!query || status !== 'all'
  const active = !!hostId || status !== 'all'
  const scoped = useMemo(
    () => (hostId ? hosts.filter((h) => matchesDeviceFilter(h, hostId) && !needsAuth(h)) : hosts),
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
  const available = scoped.filter((host) => canComposeIn(host))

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
      const page = {
        name: 'new' as const,
        hostId: hostKey,
        ...(isSet ? { setId: groupId } : { projectId: groupId }),
      }
      if (choose && draftTicket !== undefined) {
        const host = mobile.snapshot().hosts.find((h) => h.key === hostKey)
        if (!intentDrafts.pending(draftTicket))
          return notice(
            t(
              '内容已过期，请返回本机工具再试。',
              'This draft expired. Go back to on-device tools to try again.',
            ),
          )
        if (
          !host ||
          host.directoryReady === false ||
          !(isSet ? host.sets : host.projects).some((g) => g.id === groupId) ||
          !intentDrafts.bind(draftTicket, host, page)
        )
          return notice(t('请选择在线且可写的项目。', 'Choose an online, writable project.'))
        replace({ ...page, draftTicket })
      } else if (choose) replace(page)
      else open(page)
    },
    [choose, draftTicket, replace, open, notice, t],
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
                : !available.length
                  ? t('请连接可写的电脑并等待同步。', 'Connect a writable computer and wait for sync.')
                  : draftTicket !== undefined
                    ? t('新建或选择项目后可查看草稿。', 'Create or select a project to review the draft.')
                    : index === 2
                      ? t('可以先直接对话，或切到项目页。', 'Start a chat or switch to Projects.')
                      : t('可以直接对话，也可以新建项目。', 'Chat directly or create a project.')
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
        ) : null}
      </Empty>
    ),
    [active, query, index, unavailable, hosts.length, noHosts, available.length, draftTicket, t, changeSearch, apply, tab],
  )

  return (
    <>
      <Header
        title={choose ? t('新建对话', 'New chat') : t('项目', 'Projects')}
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
        items={[...(!choose ? [t('最近', 'Recent')] : []), t('集', 'Sets'), t('项目', 'Projects')]}
        index={(index === 0 ? 0 : 3 - index) - Number(choose)}
        onChange={(i) => {
          // Keep the original workspace link indices (1 = project, 2 = set).
          const position = i + Number(choose)
          if (position === 0 || position === 1 || position === 2)
            select(position === 0 ? 0 : position === 1 ? 2 : 1)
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
        ListHeaderComponent={!filtered && !!available.length ? (
          <View style={{ gap: 10, paddingHorizontal: 16, paddingVertical: 8 }}>
            {available.map((host) => (
              <View key={host.key} style={{ gap: 4 }}>
                {multi && <Txt kind="meta" numberOfLines={1}>{host.label || host.machine}</Txt>}
                <View style={[styles.wrap, { gap: 8 }]}>
                  {draftTicket === undefined && (
                    <Button
                      variant="secondary"
                      icon={MessagesSquare}
                      label={t('直接对话', 'Chat without a project')}
                      onPress={() => {
                        const next = { name: 'new' as const, hostId: host.key }
                        if (choose) replace(next)
                        else open(next)
                      }}
                    />
                  )}
                  {writableDirectory(host, place(host)) && (
                    <Button
                      variant="plain"
                      icon={FolderPlus}
                      label={t('新建项目', 'New project')}
                      onPress={() => create({ at: place(host), kind: 'project' })}
                    />
                  )}
                </View>
              </View>
            ))}
          </View>
        ) : undefined}
        ListFooterComponent={listFooter}
        ListEmptyComponent={listEmpty}
      />
      {creation && (
        <CreateProject
          target={creation}
          close={() => create(undefined)}
          created={(host, project) => handleAddGroup(host.key, project.id, false)}
        />
      )}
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
  inputRef,
  text,
  busy,
  recording,
  viewport,
  header,
  onChangeText,
  onFocusChange,
  onProject,
  onAttach,
  onVoice,
  canSend,
  onSubmit,
}: {
  inputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>
  text: string
  busy: boolean
  recording: boolean
  viewport: number
  header?: ReactNode
  onChangeText: (v: string) => void
  onFocusChange: (focused: boolean) => void
  onProject: () => void
  onAttach?: () => void
  onVoice: () => void
  canSend: boolean
  onSubmit: () => void
}) {
  const { c, dark, t } = useKit()
  const [focused, setFocused] = useState(false)
  const voice = stage >= 2 && ((!text.trim() && !header) || recording) && !busy
  const hint = t('说说要做的事', 'Ask Kivio')
  return (
    <View
      style={{
        ...chatFrame.composer,
        flexDirection: 'row',
        alignItems: 'flex-end',
        borderColor: focused ? c.accent : c.border,
        borderCurve: 'continuous',
        backgroundColor: c.card,
        boxShadow: dark ? undefined : '0 2px 6px rgba(10,20,40,0.05)',
      }}
    >
      <ActionMenu
        icon={Plus}
        label={t('添加', 'Add')}
        size={40}
        glyphSize={21}
        nearKeyboard
        actions={[
          onAttach && { icon: ClipboardPaste, label: t('添加附件', 'Attach'), run: onAttach, disabled: busy || recording },
          {
            icon: Folder,
            label: t('切换项目或集', 'Switch project or set'),
            run: onProject,
            disabled: busy || recording,
          },
          stage >= 2 && {
            icon: recording ? Square : Mic,
            label: recording ? t('取消听写', 'Cancel dictation') : t('本机听写', 'On-device dictation'),
            run: onVoice,
            disabled: busy,
          },
        ]}
      />
      <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
        {header}
        <TextInput
          ref={inputRef}
          disableFullscreenUI
          autoComplete="off"
          importantForAutofill="no"
          multiline
          submitBehavior="newline"
          textBreakStrategy="simple"
          textAlignVertical="center"
          accessibilityLabel={t('第一条消息', 'First message')}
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
          style={{ ...chatFrame.field, maxHeight: editorHeight(text, viewport), color: c.text }}
        />
        {!text.length && !header && <ComposerHint label={hint} color={c.muted} />}
      </View>
      {voice ? (
        <IconButton
          key="voice"
          label={recording ? t('取消听写', 'Cancel dictation') : t('本机听写', 'On-device dictation')}
          icon={recording ? Square : Mic}
          size={19}
          compact
          color={recording ? c.danger : c.text}
          onPress={onVoice}
        />
      ) : (
        <IconButton
          key="send"
          icon={ArrowUp}
          size={19}
          compact
          label={t('创建并发送', 'Create and send')}
          fill={canSend ? c.prominent : c.hover}
          color={canSend ? c.onProminent : c.muted}
          disabled={!canSend}
          busy={busy}
          onPress={onSubmit}
        />
      )}
    </View>
  )
}

export function NewConversation({
  host: h,
  projectId,
  setId,
  draftTicket,
}: {
  draftTicket?: number
  host: Host
  projectId?: string
  setId?: string
}) {
  const flow = useFlow()
  const { t, c, feedback, notice } = useKit()
  const { height } = useWindowMetrics()
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const extraPad = useReadingExtraPad()
  const [viewport, setViewport] = useState(height)
  const focusedRef = useRef(false)
  const [recording, setRecording] = useState(false)
  const listening = useRef(false)
  const dictationSeq = useRef(0)
  const unbound = projectId === undefined && setId === undefined
  const group = projectId && !setId ? h.projects.find((g) => g.id === projectId)
    : setId && !projectId ? h.sets.find((g) => g.id === setId) : undefined
  const available = canComposeIn(h, projectId, setId)
  const [creation, create] = useState<NewWorkspace>()
  const id = 'new:' + JSON.stringify([projectId, setId])
  const [userAgent, select] = useState<string>()
  const [choice, choose] = useState<Agent['models'][number]>()
  const [picker, show] = useState<'project' | 'add'>()
  const {
    target: runtimeTarget,
    agentTarget,
    agents: openAgents,
    visible: runtime,
    open: openRuntime,
    close: closeRuntime,
  } = useComputerRuntime()
  const [pickedEffort, setEffort] = useState('')
  const dock = useComputerDock(recording || !!picker || !!creation, extraPad)
  const [pickerDismissing, setPickerDismissing] = useState(false)
  const [uploads, setUploads] = useState<Upload[]>([])
  const [attaching, setAttaching] = useState(false)
  const [hasClipboardImage, setHasClipboardImage] = useState(false)
  const attachSeqRef = useRef(0)
  const newProjectSeqRef = useRef(0)
  const pickingRef = useRef(false)
  const mountedRef = useRef(true)
  const uploadsRef = useRef(uploads)
  uploadsRef.current = uploads
  const dismissWaiterRef = useRef<DismissWaiter | null>(null)
  if (!dismissWaiterRef.current) dismissWaiterRef.current = createDismissWaiter()
  const active = useIsFocused()
  const { run, busy } = useAction()
  const [error, fail] = useState('')
  const list = useAgentCatalog(h, projectId)
  const canUpload = stage >= 2 && h.writable && h.capabilities.attachmentUploads !== false

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      ++attachSeqRef.current
      ++newProjectSeqRef.current
      pickingRef.current = false
      dismissWaiterRef.current?.cancel()
    }
  }, [])

  // Remember an explicit ungrouped selection as well as a project or set.
  useEffect(() => {
    if (!active || !available) return
    saveComposeTarget({ hostId: h.key, environmentId: h.environmentId, hostKeyId: h.hostKeyId, projectId, setId })
  }, [active, available, h.key, h.environmentId, h.hostKeyId, projectId, setId])

  // Reset per-screen explicit overrides when switching host/project/set so saved defaults apply cleanly.
  useEffect(() => {
    select(undefined)
    choose(undefined)
    setEffort('')
    closeRuntime()
    setUploads([])
    ++attachSeqRef.current
    ++newProjectSeqRef.current
    pickingRef.current = false
    setAttaching(false)
    fail('')
  }, [h.key, h.environmentId, h.hostKeyId, projectId, setId, closeRuntime])

  useEffect(() => {
    if (picker !== 'add' || !canUpload) {
      setHasClipboardImage(false)
      return
    }
    let cancelled = false
    void Clipboard.hasImageAsync()
      .then((has) => {
        if (!cancelled) setHasClipboardImage(has)
      })
      .catch(() => {
        if (!cancelled) setHasClipboardImage(false)
      })
    return () => {
      cancelled = true
    }
  }, [picker, canUpload])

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
  const effort = userAgent ? pickedEffort : resolvedDefault.effort || ''
  const staleModel = (!!choice && !model) || (!userAgent && !!resolvedDefault.needsProvider)
  const { text, edit, flush, canFill } = useDraft(h, id)
  const mode = usePersistentDraft(
    composerScopeKey(h.key, h.environmentId, id), { agentId: agent?.id }, available, text, edit,
  )

  const effortState = linkEffort(effort, mode.picker)
  const latest = h.deliveries
    .slice()
    .reverse()
    .find((d) => d.command === 'chat_create_conversation' && d.originId === id)
  const needsLookup = latest?.state === 'unknown' || latest?.state === 'sending'
  const [dismissed, dismiss] = useState('')
  const hasUnsentConversation =
    latest?.state === 'accepted' &&
    latest.id !== dismissed &&
    !h.deliveries.some((d) => d.command === 'chat_send_message' && d.conversationId === latest.conversationId)
  const recovered = hasUnsentConversation && !busy && !!text.trim() ? latest : undefined
  const shortcutScopeId = shortcutScope(h, { projectId, setId })
  const [shortcut, setShortcut] = useState<{ scope: string; text: string; ticket: number; review?: DraftReview }>()
  const [reviews] = useState(draftReviewSlot)
  useEffect(() => () => reviews.discard(), [reviews])
  useEffect(() => {
    reviews.reconcile(draftTicket, shortcutScopeId, !!group && h.writable && h.status === 'online')
    if (draftTicket === undefined || !group || busy || recording || needsLookup) return
    let review: DraftReview | undefined
    const incoming = intentDrafts.take(draftTicket, h, { projectId, setId }, tracked => {
      review = tracked
    })
    if (!incoming) return
    reviews.offer(review)
    if (!text.trim() && !hasUnsentConversation) {
      setShortcut(undefined)
      void edit(incoming, true)
      reviews.load(review, incoming)
    } else {
      setShortcut({ scope: shortcutScopeId, text: incoming, ticket: draftTicket, review })
    }
  }, [
    draftTicket,
    h,
    group,
    busy,
    recording,
    needsLookup,
    hasUnsentConversation,
    text,
    projectId,
    setId,
    shortcutScopeId,
    edit,
    reviews,
  ])
  useEffect(() => {
    if (!shortcut) return
    if (shortcut.ticket !== draftTicket || shortcut.scope !== shortcutScopeId || !h.writable || h.status !== 'online') {
      setShortcut(active => active === shortcut ? undefined : active)
      return
    }
    const expire = setTimeout(() => {
      shortcut.review?.discard('expired')
      setShortcut(active => active === shortcut ? undefined : active)
    }, draftLifetime)
    return () => clearTimeout(expire)
  }, [shortcut, draftTicket, shortcutScopeId, h.writable, h.status])

  const review = () =>
    run(async () => {
      if (!recovered) return
      const conversationId = recovered.conversationId
      const currentText = await flush()
      if (!(await moveFirstMessage(mobile, h, id, conversationId, currentText)))
        notice(t('草稿有变化，请核对原对话。', 'Drafts changed. Review the original conversation.'))
      flow.replace({ name: 'chat', hostId: h.key, conversationId })
    })

  const ready =
    available && !list.busy && !list.failure && !staleModel && (!!text.trim() || uploads.length > 0)
  const canSend = ready && !busy && !picker && !creation && !!agent && !agent.unavailable && !needsLookup && !recovered && !recording && !attaching

  const attachNew = useCallback(
    async (source: AttachmentSource) => {
      if (pickingRef.current || !canUpload || busy || attaching) return
      const op = ++attachSeqRef.current
      pickingRef.current = true
      fail('')
      try {
        if (picker === 'add') {
          await dismissWaiterRef.current!.wait({
            isOpen: true,
            platform: Platform.OS,
            beginHide: () => setPickerDismissing(true),
            onSettled: () => {
              if (!mountedRef.current) return
              setPickerDismissing(false)
              show(undefined)
            },
          })
          if (!mountedRef.current || attachSeqRef.current !== op) return
        }
        setAttaching(true)
        const base = uploadsRef.current
        const added = await pickAttachmentFiles(source, encodedUploadsBytes(base))
        if (!mountedRef.current || attachSeqRef.current !== op || !added.length) return
        const next = [...uploadsRef.current, ...added]
        if (encodedUploadsBytes(next) > ATTACHMENT_ENCODED_CAP) throw new Error('SIZE')
        setUploads(next)
        if (source === 'clipboard') feedback('confirm')
      } catch (e) {
        if (!mountedRef.current || attachSeqRef.current !== op) return
        fail(formatAttachmentError(e, source, t, problem))
      } finally {
        if (attachSeqRef.current === op) {
          pickingRef.current = false
          if (mountedRef.current) setAttaching(false)
        }
      }
    },
    [attaching, busy, canUpload, feedback, picker, t],
  )

  const handleNativeImagePaste = useCallback(
    async (event: ImagePasteEvent) => {
      if (pickingRef.current || busy || attaching) return
      if (!canUpload) {
        fail(t('当前电脑不支持附件，请更新电脑端。', 'Update the computer to send attachments.'))
        return
      }
      const op = ++attachSeqRef.current
      pickingRef.current = true
      fail('')
      setAttaching(true)
      try {
        if (event.error) throw new Error(event.error)
        const incoming = event.files ?? []
        if (!incoming.length) return
        const added = await encodeLocalPickedAssets(incoming, encodedUploadsBytes(uploadsRef.current))
        if (!mountedRef.current || attachSeqRef.current !== op || !added.length) return
        const next = [...uploadsRef.current, ...added]
        if (encodedUploadsBytes(next) > ATTACHMENT_ENCODED_CAP) throw new Error('SIZE')
        setUploads(next)
        feedback('confirm')
      } catch (e) {
        if (!mountedRef.current || attachSeqRef.current !== op) return
        fail(formatAttachmentError(e, 'clipboard', t, problem))
      } finally {
        if (attachSeqRef.current === op) {
          pickingRef.current = false
          if (mountedRef.current) setAttaching(false)
        }
      }
    },
    [attaching, busy, canUpload, feedback, t],
  )
  const handleNativeImagePasteRef = useRef(handleNativeImagePaste)
  handleNativeImagePasteRef.current = handleNativeImagePaste

  useEffect(() => {
    if (!active) return
    return observeImagePaste((event) => {
      void handleNativeImagePasteRef.current(event)
    })
  }, [active])

  const switchProject = () => {
    if (busy || recording) return
    Keyboard.dismiss()
    show('project')
  }

  async function newProject(host: Host) {
    if (busy || recording || attaching || creation || pickerDismissing) return
    const seq = ++newProjectSeqRef.current
    Keyboard.dismiss()
    const target = place(host)
    if (picker === 'project') {
      await dismissWaiterRef.current!.wait({
        isOpen: true,
        platform: Platform.OS,
        beginHide: () => setPickerDismissing(true),
        onSettled: () => {
          if (!mountedRef.current) return
          setPickerDismissing(false)
          show(undefined)
        },
      })
    }
    if (newProjectSeqRef.current !== seq) return
    if (mountedRef.current && flow.isVisible()) create({ at: target, kind: 'project' })
  }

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
      const current = currentComposeHost(mobile, h, projectId, setId)
      await mobile.draft(h.key, id, [current.drafts[id], speech].filter(Boolean).join(' '))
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
      const review = reviews.current()
      fail('')
      saveComposeRun(h.environmentId, projectId, setId, {
        agentId: agent.id,
        modelId: model?.id,
        providerId: model?.providerId,
        reasoning: effort || undefined,
      })
      const check = () => currentComposeHost(mobile, h, projectId, setId)
      check()
      const currentText = await flush()
      check()
      const { content, issue } = linkMessage({ agentId: agent.id }, currentText, mode.selected)
      if (issue) {
        if (issue === 'alias') mode.expandAlias()
        else fail(persistentHelp(issue, t))
        return
      }
      const sentUploads = uploadsRef.current.slice()
      const conversationId = await mobile.create(h.key, {
        projectId,
        setId,
        agentId: agent.id,
        model: model?.id,
        providerId: model?.providerId,
        reasoning: effort || undefined,
      }, check)
      check()
      if (currentText) {
        const moved = await moveFirstMessage(mobile, h, id, conversationId, currentText)
        if (!moved) {
          if (sentUploads.length) {
            void mobile.draftUploads(h.key, conversationId, sentUploads, null).catch(() => {})
          }
          if (flow.isVisible()) flow.replace({ name: 'chat', hostId: h.key, conversationId })
          notice(
            t(
              '对话已创建。草稿有变化，请核对后手动发送。',
              'Conversation created. Drafts changed. Review before sending.',
            ),
          )
          return
        }
      }
      check()
      mode.onSent()
      setUploads([])
      const msgId = createClientMessageId()
      const outboxKey = localOutboxScope(h.key, h.environmentId, conversationId)
      beginLocalSend(outboxKey, {
        messageId: msgId,
        text: content,
        uploads: sentUploads,
        createdAt: Date.now(),
      })
      void mobile.draft(h.key, conversationId, '').catch(() => {})
      const target = {
        hostId: h.key, projectId, setId, scope: shortcutScopeId, conversationId, messageId: msgId,
      }
      const settleReview = reviews.dispatch(review, currentText, target)
      if (flow.isVisible()) flow.replace({ name: 'chat', hostId: h.key, conversationId })
      let failure: ReturnType<typeof draftAfterFailure> | undefined
      void mobile
        .send(h.key, conversationId, content, sentUploads, undefined, undefined, msgId)
        .catch((err) => {
          const code = errorCode(err) || (err instanceof Error ? err.message : '')
          if (code === 'UNKNOWN') return
          const snap = routesOf(mobile.snapshot()).find((x) => x.key === h.key)
          failure = snap ? draftAfterFailure(snap, target) : 'changed'
          if (failure === 'restore' && snap) {
            if (content && !snap.drafts[conversationId]) replaceLiveDraft(snap, conversationId, content, false)
            if (sentUploads.length) {
              void mobile.draftUploads(h.key, conversationId, sentUploads, null).catch(() => {})
            }
            notice(problem(err, t))
          } else if (failure === 'changed') {
            notice(t('电脑连接已变化，请在原电脑核对消息。', 'Connection changed. Check the original computer for the message.'))
          }
        })
        .finally(() => {
          if (failure === 'restore' || failure === 'changed') endLocalSend(outboxKey, msgId)
          else settleLocalSend(outboxKey, msgId)
          settleReview?.(failure === 'restore' ? 'unrecorded' : 'observe')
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
  const handleFocusChange = useCallback(
    (next: boolean) => {
      focusedRef.current = next
      dock.focus(next)
    },
    [dock.focus],
  )
  const handleTextChange = useCallback(
    (v: string) => {
      edit(v)
      fail((prev) => (prev ? '' : prev))
    },
    [edit],
  )

  function chooseProject(targetHost: Host, targetGroup?: Group, isSet = false) {
    ++newProjectSeqRef.current
    show(undefined)
    const destination: { projectId?: string; setId?: string } = !targetGroup
      ? {} : isSet ? { setId: targetGroup.id } : { projectId: targetGroup.id }
    const sameHost = h.key === targetHost.key && h.environmentId === targetHost.environmentId &&
      h.hostKeyId === targetHost.hostKeyId
    if (sameHost && projectId === destination.projectId && setId === destination.setId) return
    if (attaching || uploadsRef.current.length) {
      notice(t('请先移除附件再切换工作区。', 'Remove attachments before changing workspaces.'))
      return
    }
    run(async () => {
      const check = () => currentComposeHost(mobile, targetHost, destination.projectId, destination.setId)
      check()
      // Move only unassigned text to its first project on this computer.
      // A pending creation still owns its draft until the receipt is reviewed.
      const localChoice = unbound && sameHost && !needsLookup && !recovered
      let keepChoice = localChoice
      if (localChoice && text.trim()) {
        const draft = await flush()
        check()
        const target = 'new:' + JSON.stringify([destination.projectId, destination.setId])
        if (!(await moveFirstMessage(mobile, h, id, target, draft))) {
          keepChoice = false
          notice(t('没有替换项目草稿，原草稿留在「全部对话」。',
            'Project draft unchanged. Find the original in All chats.'))
        }
      }
      if (!flow.isVisible()) return
      check()
      if (keepChoice && userAgent && choice) {
        saveComposeRun(h.environmentId, destination.projectId, destination.setId, {
          agentId: userAgent,
          modelId: choice.id,
          providerId: choice.providerId,
          reasoning: pickedEffort || undefined,
        })
      }
      flow.replace({ name: 'new', hostId: targetHost.key, ...destination })
    }, fail)
  }
  const starter = active && !busy && !recording && !attaching && !picker && !runtime && !shortcut && !needsLookup
    ? starterTarget(h, id, agent?.id) : ''
  const liveStarter = useRef(starter)
  liveStarter.current = starter
  function insertStarter(value: string) {
    if (!starter || liveStarter.current !== starter || !mountedRef.current || uploadsRef.current.length || !canFill()) return
    const next = appendShortcutText(text, value)
    if (next === undefined)
      return notice(t('合并后过长，请先精简草稿。', 'Shorten your draft before appending.'))
    void edit(next, true)
    inputRef.current?.focus()
  }

  const loadingAgents = list.busy && !list.data
  const hasRunIssue = !loadingAgents && (staleModel || !agent || !!agent.unavailable)
  const modelPillLabel = loadingAgents
    ? t('读取代理…', 'Loading…')
    : staleModel
      ? t('重选模型', 'Choose model')
      : !agent
        ? t('选择代理', 'Choose agent')
        : model?.id === 'default'
          ? t('默认模型', 'Default model')
          : model?.name || agent.name

  const shortViewport = viewport > 0 && viewport < 360
  const tight = viewport < 4 * touch

  return (
    <>
      <ComputerChatHeader
        title={t('新建对话', 'New thread')}
        status={freshness(h, t) || undefined}
        onBack={flow.back}
        onTitle={switchProject}
        model={modelPillLabel}
        effort={effortState.display}
        alert={hasRunIssue}
        target={runtimeTarget}
        pick={busy || recording ? undefined : openRuntime}
        quick={h.status !== 'online' ? <HostAction host={h} compact /> : undefined}
        more={[
          available && !busy && !recording && persistentAction(mode.picker, t),
          {
            icon: Folder,
            label: t('切换项目或集', 'Switch project or set'),
            run: switchProject,
            disabled: busy || recording,
          },
          {
            icon: SlidersHorizontal,
            label: t('电脑设置', 'Computer settings'),
            run: () => flow.open({ name: 'device', hostId: h.key }),
          },
        ]}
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
          onTouchStart={dock.leaveEditor}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustKeyboardInsets={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: chatFrame.gutter + extraPad,
            paddingVertical: shortViewport ? 8 : chatFrame.start,
            gap: 12,
          }}
        >
          <DesktopStart
            host={h}
            group={group}
            set={!!setId}
            agent={agent}
            target={agentTarget}
            onAgent={openAgents}
            onProject={switchProject}
            select={chooseProject}
            unbound={unbound}
            onCreate={writableDirectory(h, place(h)) && !attaching && !uploads.length ? () => void newProject(h) : undefined}
            choosing={!!runtime || !!picker || !!creation}
            open={(conversationId,request) => flow.open({ name:'chat',hostId:h.key, conversationId,...(request?{interactionId:request.interactionId,runId:request.runId}:{}) })}
            prompt={insertStarter}
            busy={busy || recording}
            blocked={needsLookup || !!recovered || !!shortcut}
            hasText={!!text || !!uploads.length || attaching}
            compact={shortViewport}
            editing={!!dock.leaveEditor}
          />
          {!unbound && !group && h.directoryReady && (
            <Button variant="secondary" label={t('原工作区已不可用，请重新选择', 'Workspace unavailable. Choose another.')} onPress={switchProject} />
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

        {shortcut && shortcut.ticket === draftTicket && shortcut.scope === shortcutScopeId && h.writable && h.status === 'online' && (
          <SurfaceCard style={{ padding: 12, gap: 8 }}>
            <Txt kind="body" numberOfLines={2}>
              {shortcut.text}
            </Txt>
            <View style={[styles.wrap, { gap: 8 }]}>
              <Button
                label={t('追加到草稿', 'Append to draft')}
                disabled={busy || recording || needsLookup || !!recovered}
                onPress={() => {
                  const next = appendShortcutText(text, shortcut.text)
                  if (next === undefined)
                    return notice(t('合并后过长，请先精简草稿。', 'Shorten your draft before appending.'))
                  if (hasUnsentConversation && latest) dismiss(latest.id)
                  void edit(next, true)
                  reviews.load(shortcut.review, next)
                  setShortcut(undefined)
                }}
              />
              <Button label={t('保留原稿', 'Keep original')} onPress={() => {
                shortcut.review?.discard()
                setShortcut(undefined)
              }} />
            </View>
          </SurfaceCard>
        )}
        {/* Bottom Composer Surface — same tactile capsule language as active Conversation */}
        <View
          style={{
            paddingHorizontal: chatFrame.composerMargin + extraPad,
            paddingTop: 8,
            paddingBottom: tight ? 4 : chatFrame.composerBottom,
            gap: 6,
            backgroundImage: easedBackdropGradient(c.bg, 62),
          }}
        >
          {!!error && (
            <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" accessibilityRole="alert" style={{ color: c.danger, paddingHorizontal: 6 }}>
              {error}
            </Txt>
          )}
          {!h.writable && (
            <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 6 }}>
              {t('只读模式 · 仅可保留草稿', 'Read-only · draft only')}
            </Txt>
          )}
          {recording && (
            <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 6, color: c.danger }}>
              {t('听写中 · 点停止取消', 'Dictating · tap stop')}
            </Txt>
          )}
          {attaching && (
            <Txt kind="meta" numberOfLines={1} ellipsizeMode="tail" style={{ paddingHorizontal: 6 }}>
              {t('正在准备附件…', 'Preparing attachments…')}
            </Txt>
          )}
          <PersistentHint picker={mode.picker} disabled={busy || recording} />
          <ComputerEditorRow reserve={dock.reserve}>
            <NewConversationInputCapsule
            header={
              uploads.length > 0 ? (
                <ScrollView
                  horizontal
                  directionalLockEnabled
                  keyboardShouldPersistTaps="handled"
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 2 }}
                >
                  {uploads.map((f, i) => (
                    <View
                      key={`${f.name}-${i}`}
                      style={[
                        styles.row,
                        {
                          backgroundColor: c.surface,
                          borderRadius: corners.inset,
                          borderCurve: 'continuous',
                          borderWidth: StyleSheet.hairlineWidth,
                          borderColor: c.border,
                          paddingLeft: 8,
                          paddingRight: 2,
                          gap: 6,
                          maxWidth: 192,
                        },
                      ]}
                    >
                      {f.mimeType.startsWith('image/') ? (
                        <Image
                          source={{ uri: 'data:' + f.mimeType + ';base64,' + f.base64 }}
                          style={{ width: 28, height: 28, borderRadius: corners.icon, flexShrink: 0 }}
                        />
                      ) : (
                        <FileText size={15} strokeWidth={1.75} color={c.muted} style={{ flexShrink: 0 }} />
                      )}
                      <Txt numberOfLines={1} kind="meta" style={{ flexShrink: 1, fontSize: 12.5 }}>
                        {f.name}
                      </Txt>
                      <IconButton
                        icon={X}
                        size={14}
                        label={t('移除', 'Remove') + ' ' + f.name}
                        disabled={busy || attaching}
                        onPress={() => setUploads((prev) => prev.filter((_, idx) => idx !== i))}
                      />
                    </View>
                  ))}
                </ScrollView>
              ) : undefined
            }
              inputRef={inputRef}
              onAttach={canUpload ? () => { Keyboard.dismiss(); show('add') } : undefined}
              text={text}
              busy={busy}
              viewport={viewport}
              recording={recording}
              onChangeText={handleTextChange}
              onFocusChange={handleFocusChange}
              canSend={canSend}
              onSubmit={submit}
              onProject={switchProject}
              onVoice={speak}
            />
          </ComputerEditorRow>
        </View>
        {dock.overlay}
      </View>
      {!!runtime && (
        <RuntimePickerSheet
          host={h}
          effort={effortState}
          conversationId={id}
          projectId={projectId}
          currentAgentId={agent?.id}
          currentAgentName={agent?.name}
          currentModel={model?.id}
          currentProviderId={model?.providerId}
          {...runtime}
          close={closeRuntime}
          onDraft={(next, picked, level) => {
            select(next.id)
            choose(picked)
            setEffort(level)
            saveComposeRun(h.environmentId, projectId, setId, {
              agentId: next.id,
              modelId: picked?.id,
              providerId: picked?.providerId,
              reasoning: level || undefined,
            })
          }}
        />
      )}

      {picker === 'add' && (
        <Sheet
          visible={!pickerDismissing}
          onDismiss={() => dismissWaiterRef.current?.notifyDismissed()}
          title={t('添加到消息', 'Add to message')}
          close={() => {
            setPickerDismissing(false)
            show(undefined)
          }}
        >
          <Row title={t('相册', 'Photos')} icon={Images} onPress={() => void attachNew('photos')} />
          <Row title={t('拍照', 'Take photo')} icon={Camera} onPress={() => void attachNew('camera')} />
          <Row title={t('选取文件', 'Choose file')} icon={FileText} onPress={() => void attachNew('files')} />
          <Row
            title={t('粘贴剪贴板图片', 'Paste clipboard image')}
            subtitle={hasClipboardImage ? t('剪贴板中有图片', 'Image ready in clipboard') : undefined}
            icon={ClipboardPaste}
            onPress={() => void attachNew('clipboard')}
          />
        </Sheet>
      )}

      {creation && (
        <CreateProject
          target={creation}
          close={() => create(undefined)}
          created={(host, project) => chooseProject(host, project)}
        />
      )}
      {picker === 'project' && (
        <ProjectSwitcherSheet
          visible={!pickerDismissing}
          onDismiss={() => dismissWaiterRef.current?.notifyDismissed()}
          onCreate={attaching || uploads.length ? undefined : newProject}
          currentHostKey={h.key}
          currentProjectId={projectId}
          currentSetId={setId}
          close={() => show(undefined)}
          onSelect={chooseProject}
        />
      )}
    </>
  )
}

function ProjectSwitcherSheet({
  visible,
  onDismiss,
  onCreate,
  currentHostKey,
  currentProjectId,
  currentSetId,
  close,
  onSelect,
}: {
  visible: boolean
  onDismiss: () => void
  onCreate?: (host: Host) => void
  currentHostKey: string
  currentProjectId?: string
  currentSetId?: string
  close: () => void
  onSelect: (host: Host, group?: Group, isSet?: boolean) => void
}) {
  const { hosts } = useDirectory()
  const { c, t, feedback } = useKit()
  const [search, setSearch] = useState('')
  const query = useDeferredValue(search)
  const usable = useMemo(() => hosts.filter((item) => canComposeIn(item)), [hosts])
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

  const computers = usable.filter((item) => !terms.length ||
    matchesTerms(terms, item.label, item.machine, t('不使用项目', 'No project'), t('新建项目', 'New project')))
  const total = projectItems.length + setItems.length + computers.length

  return (
    <Sheet title={t('切换工作区', 'Switch workspace')} close={close} visible={visible} onDismiss={onDismiss}>
      {(total > 5 || !!search) && (
        <View style={{ paddingTop: 12 }}>
          <SearchBar
            placeholder={t('搜索项目、集或电脑', 'Find a project, set or computer')}
            value={search}
            onChange={setSearch}
          />
        </View>
      )}
      {computers.map((item) => {
        const selected = item.key === currentHostKey && currentProjectId === undefined && currentSetId === undefined
        return (
          <View key={item.key}>
            <Section title={item.label || item.machine} />
            <Row
              icon={MessagesSquare}
              title={t('不使用项目', 'No project')}
              selected={selected}
              right={selected && <Check color={c.accent} size={20} />}
              chevron={false}
              onPress={() => { feedback('select'); onSelect(item) }}
            />
            {onCreate && writableDirectory(item, place(item)) && (
              <Row
                icon={FolderPlus}
                title={t('新建项目', 'New project')}
                onPress={() => onCreate(item)}
              />
            )}
          </View>
        )
      })}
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
          title={query ? t('没有匹配结果', 'No matches') : t('暂无在线且可写的电脑', 'No writable computer online')}
        >
          {!!query && <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => setSearch('')} />}
        </Empty>
      )}
    </Sheet>
  )
}
