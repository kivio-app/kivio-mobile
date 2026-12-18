import { Scroll, View, cleanup, computed, effect, signal } from 'nsh'
import { Button } from 'nsh/base'
import {
  Badge,
  BotFace,
  DeviceEmblem,
  EmptyState,
  Field,
  FilterPill,
  Glyph,
  Header,
  HeaderActionPill,
  IconButton,
  KivioButton,
  KivioSheet,
  LoadingView,
  ProjectBadge,
  Row,
  RunStatusBadge,
  Segments,
  SurfaceCard,
  TopSyncBar,
  Txt,
  confirmDestructive,
  promptInput,
  useKivioKit,
  useReadingExtraPad,
} from '../../packages/kivio-ui'
import { orderThreads } from '../core/directory'
import { hosts, mobile } from '../core/mobile'
import { partitionPinnedFirst } from '../core/shared/conversationPins'
import type { Agent, Group, Host, Thread } from '../core/types'
import {
  allHostEnvIds,
  cleanPreviewText,
  formatHostError,
  formatRelativeTime,
  joinMeta,
  ownerNameForThread,
  useAppNav,
} from './navContext'

type StatusFilter = 'all' | 'running' | 'pending' | 'unread' | 'pinned'

interface ThreadEntry {
  key: string
  host: Host
  thread: Thread
  ownerName?: string
  hasPending: boolean
}

// ─── ThreadRow ────────────────────────────────────────────────────────────────

export interface ThreadRowProps {
  host: Host
  thread: Thread
  allEnvIds: readonly string[]
  multiHost: boolean
  hasPending: boolean
  ownerName?: string
  hideBorder?: boolean
  inset?: boolean
  onOpen: () => void
  onMore: () => void
}

export function ThreadRow(props: ThreadRowProps) {
  const kit = useKivioKit()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const bot = () =>
    props.thread.botId ? props.host.bots.find((b) => b.id === props.thread.botId) : undefined

  return (
    <Row
      testID={`thread-row-${props.thread.id}`}
      inset={props.inset ?? false}
      hideBorder={props.hideBorder}
      unread={props.thread.unread}
      leading={
        bot() ? (
          <BotFace
            id={bot()!.id}
            name={bot()!.name}
            avatar={bot()!.avatar}
            color={bot()!.color}
            size={30}
          />
        ) : props.multiHost ? (
          <DeviceEmblem
            environmentId={props.host.environmentId}
            allIds={props.allEnvIds}
            online={props.host.status === 'online'}
            size={26}
          />
        ) : props.ownerName ? (
          <ProjectBadge name={props.ownerName} size={26} />
        ) : undefined
      }
      leadingWidth={30}
      title={props.thread.title || kit.t('未命名对话', 'Untitled')}
      preview={cleanPreviewText(props.thread.preview) || undefined}
      subtitle={joinMeta(
        props.ownerName,
        props.thread.agent,
        props.multiHost ? props.host.label : undefined,
      )}
      right={
        <View class="flex-row items-center gap-1.5">
          <If when={Boolean(props.thread.pinned)}>
            <Glyph name="pin" size={12} color={p().accent} strokeWidth={2} />
          </If>
          <If
            when={props.hasPending}
            else={
              <If
                when={props.thread.status === 'running'}
                else={
                  <Txt kind="meta" color={p().muted}>
                    {formatRelativeTime(props.thread.updatedAt, zh())}
                  </Txt>
                }
              >
                <RunStatusBadge status="running" />
              </If>
            }
          >
            <Badge label={kit.t('待处理', 'Needs you')} tone="warning" dot />
          </If>
        </View>
      }
      secondary={
        <IconButton
          testID={`thread-more-${props.thread.id}`}
          icon="more"
          label={kit.t('对话操作', 'Thread actions')}
          compact
          color={p().muted}
          onPress={props.onMore}
        />
      }
      onPress={props.onOpen}
      onLongPress={props.onMore}
    />
  )
}

// ─── WorkspaceScreen ──────────────────────────────────────────────────────────

export function WorkspaceScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const tabIndex = signal(0) // 0: Recent, 1: Projects, 2: Sets
  const searchQuery = signal<string | null>(null)
  const statusFilter = signal<StatusFilter>('all')
  const hostFilter = signal<string | null>(null)
  const filterOpen = signal(false)
  const collapsedGroups = signal<Record<string, boolean>>({})
  const actionTarget = signal<ThreadEntry | null>(null)
  const actionBusy = signal(false)
  const refreshing = signal(false)
  const loadingOlderHost = signal<string | null>(null)

  const allHosts = computed(() => hosts())
  const multiHost = computed(() => allHosts().length > 1)
  const envIds = computed(() => allHostEnvIds(allHosts()))

  const activeFilterCount = computed(
    () => (statusFilter() !== 'all' ? 1 : 0) + (hostFilter() !== null ? 1 : 0),
  )

  const filteredHosts = computed(() =>
    hostFilter() ? allHosts().filter((h) => h.key === hostFilter()) : allHosts(),
  )

  const matchesThread = (host: Host, thread: Thread): boolean => {
    if (thread.archived) return false
    const st = statusFilter()
    const hasPending = host.pending.some((item) => item.conversationId === thread.id)
    if (st === 'running' && thread.status !== 'running') return false
    if (st === 'pending' && !hasPending) return false
    if (st === 'unread' && !thread.unread) return false
    if (st === 'pinned' && !thread.pinned) return false
    const q = (searchQuery() ?? '').trim().toLowerCase()
    if (!q) return true
    const owner = ownerNameForThread(host, thread) ?? ''
    const hay = `${thread.title} ${thread.preview ?? ''} ${owner} ${thread.agent ?? ''} ${host.label}`.toLowerCase()
    return hay.includes(q)
  }

  const recentEntries = computed<ThreadEntry[]>(() => {
    const list: ThreadEntry[] = []
    for (const host of filteredHosts()) {
      for (const thread of host.threads) {
        if (!matchesThread(host, thread)) continue
        list.push({
          key: `${host.key}:${thread.id}`,
          host,
          thread,
          ownerName: ownerNameForThread(host, thread),
          hasPending: host.pending.some((item) => item.conversationId === thread.id),
        })
      }
    }
    return partitionPinnedFirst(
      list.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt).map((item) => ({
        ...item,
        pinned: item.thread.pinned,
      })),
    )
  })

  interface GroupedSection {
    key: string
    host: Host
    group: Group
    kind: 'project' | 'set'
    entries: ThreadEntry[]
  }

  const projectSections = computed<GroupedSection[]>(() => {
    const out: GroupedSection[] = []
    for (const host of filteredHosts()) {
      const ordered = orderThreads(
        host.threads.filter((t) => Boolean(t.projectId) && matchesThread(host, t)),
        {},
      )
      for (const project of host.projects) {
        const groupThreads = partitionPinnedFirst(
          ordered.filter((t) => t.projectId === project.id),
        )
        const q = (searchQuery() ?? '').trim().toLowerCase()
        if (q && groupThreads.length === 0 && !project.name.toLowerCase().includes(q)) continue
        if (statusFilter() !== 'all' && groupThreads.length === 0) continue
        out.push({
          key: `proj:${host.key}:${project.id}`,
          host,
          group: project,
          kind: 'project',
          entries: groupThreads.map((thread) => ({
            key: `${host.key}:${thread.id}`,
            host,
            thread,
            ownerName: project.name,
            hasPending: host.pending.some((item) => item.conversationId === thread.id),
          })),
        })
      }
    }
    return out
  })

  const setSections = computed<GroupedSection[]>(() => {
    const out: GroupedSection[] = []
    for (const host of filteredHosts()) {
      const ordered = orderThreads(
        host.threads.filter((t) => Boolean(t.setId) && matchesThread(host, t)),
        {},
      )
      for (const setItem of host.sets) {
        const groupThreads = partitionPinnedFirst(
          ordered.filter((t) => t.setId === setItem.id),
        )
        const q = (searchQuery() ?? '').trim().toLowerCase()
        if (q && groupThreads.length === 0 && !setItem.name.toLowerCase().includes(q)) continue
        if (statusFilter() !== 'all' && groupThreads.length === 0) continue
        out.push({
          key: `set:${host.key}:${setItem.id}`,
          host,
          group: setItem,
          kind: 'set',
          entries: groupThreads.map((thread) => ({
            key: `${host.key}:${thread.id}`,
            host,
            thread,
            ownerName: setItem.name,
            hasPending: host.pending.some((item) => item.conversationId === thread.id),
          })),
        })
      }
    }
    return out
  })

  const hostsWithOlder = computed(() =>
    filteredHosts().filter((h) => h.hasOlder && h.status === 'online'),
  )

  const toggleGroup = (key: string) => {
    kit.feedback('select')
    collapsedGroups.update((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleRename = async (entry: ThreadEntry) => {
    actionTarget.set(null)
    const nextTitle = await promptInput({
      title: kit.t('重命名对话', 'Rename Conversation'),
      defaultValue: entry.thread.title,
      placeholder: kit.t('输入新标题', 'Enter a new title'),
      confirmLabel: kit.t('保存', 'Save'),
      cancelLabel: kit.t('取消', 'Cancel'),
    })
    if (!nextTitle || !nextTitle.trim() || nextTitle.trim() === entry.thread.title) return
    actionBusy.set(true)
    try {
      await mobile.updateConversation?.(entry.host.key, entry.thread.id, { title: nextTitle.trim() })
      kit.feedback('confirm')
      kit.notice(kit.t('已重命名对话', 'Conversation renamed'), 'success')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleTogglePin = async (entry: ThreadEntry) => {
    actionTarget.set(null)
    const nextPinned = !entry.thread.pinned
    actionBusy.set(true)
    try {
      await mobile.updateConversation?.(entry.host.key, entry.thread.id, { pinned: nextPinned })
      kit.feedback('confirm')
      kit.notice(
        nextPinned ? kit.t('已置顶对话', 'Conversation pinned') : kit.t('已取消置顶', 'Unpinned'),
        'success',
      )
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleArchive = async (entry: ThreadEntry) => {
    actionTarget.set(null)
    actionBusy.set(true)
    try {
      await mobile.updateConversation?.(entry.host.key, entry.thread.id, { archived: true })
      kit.feedback('confirm')
      kit.notice(kit.t('已归档对话', 'Conversation archived'), 'info')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const handleDelete = async (entry: ThreadEntry) => {
    actionTarget.set(null)
    const ok = await confirmDestructive({
      title: kit.t('删除该对话？', 'Delete this conversation?'),
      description: kit.t(
        `「${entry.thread.title || '未命名对话'}」将被永久删除且无法恢复。`,
        `"${entry.thread.title || 'Untitled'}" will be permanently deleted.`,
      ),
      confirmLabel: kit.t('删除', 'Delete'),
      cancelLabel: kit.t('取消', 'Cancel'),
      destructive: true,
    })
    if (!ok) return
    actionBusy.set(true)
    try {
      await mobile.deleteConversation?.(entry.host.key, entry.thread.id)
      kit.feedback('confirm')
      kit.notice(kit.t('已删除对话', 'Conversation deleted'), 'info')
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      actionBusy.set(false)
    }
  }

  const renderGroupList = (sections: readonly GroupedSection[]) => (
    <If
      when={sections.length > 0}
      else={
        <EmptyState
          icon="folder"
          title={kit.t('没有匹配的分组', 'No matching groups')}
          primaryLabel={kit.t('新建对话', 'New Chat')}
          onPrimary={() => nav.open({ name: 'newChat' })}
        />
      }
    >
      <View style={{ gap: 12, paddingTop: 6 }}>
        <Each of={sections} key={(sec) => sec.key}>
          {(sec) => {
            const isCollapsed = () => Boolean(collapsedGroups()[sec().key])
            return (
              <SurfaceCard>
                <View
                  class="flex-row items-center justify-between"
                  style={{
                    paddingLeft: 14,
                    paddingRight: 8,
                    paddingVertical: 10,
                    borderBottomWidth: !isCollapsed() && sec().entries.length > 0 ? 1 : 0,
                    borderColor: p().border,
                  }}
                >
                  <Button
                    accessibilityLabel={sec().group.name}
                    expanded={!isCollapsed()}
                    onPress={() => toggleGroup(sec().key)}
                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}
                    activeStyle={{ opacity: 0.7 }}
                  >
                    <ProjectBadge name={sec().group.name} size={28} />
                    <View style={{ flex: 1, gap: 1 }}>
                      <View class="flex-row items-center gap-1.5">
                        <Txt kind="label" weight="600" numberOfLines={1} style={{ flexShrink: 1 }}>
                          {sec().group.name}
                        </Txt>
                        <Txt kind="meta" color={p().muted}>
                          {String(sec().entries.length)}
                        </Txt>
                      </View>
                      <If when={multiHost()}>
                        <Txt kind="meta" color={p().muted} numberOfLines={1}>
                          {sec().host.label}
                        </Txt>
                      </If>
                    </View>
                    <Glyph
                      name={isCollapsed() ? 'chevronRight' : 'chevronDown'}
                      size={15}
                      color={p().muted}
                    />
                  </Button>
                  <IconButton
                    testID={`group-new-chat-${sec().group.id}`}
                    icon="plus"
                    label={kit.t(`在 ${sec().group.name} 新建对话`, `New chat in ${sec().group.name}`)}
                    compact
                    color={p().accent}
                    onPress={() =>
                      nav.open({
                        name: 'newChat',
                        hostId: sec().host.key,
                        ...(sec().kind === 'project'
                          ? { projectId: sec().group.id }
                          : { setId: sec().group.id }),
                      })
                    }
                  />
                </View>

                <If when={!isCollapsed()}>
                  <If
                    when={sec().entries.length > 0}
                    else={
                      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                        <Txt kind="meta" color={p().muted}>
                          {kit.t('暂无对话，点右上角 + 发起新对话', 'No conversations yet. Tap + to start one.')}
                        </Txt>
                      </View>
                    }
                  >
                    <Each of={sec().entries} key={(entry) => entry.key}>
                      {(entry, idx) => (
                        <ThreadRow
                          host={entry().host}
                          thread={entry().thread}
                          allEnvIds={envIds()}
                          multiHost={false}
                          hasPending={entry().hasPending}
                          hideBorder={idx() === sec().entries.length - 1}
                          onOpen={() => nav.openChat(entry().host.key, entry().thread.id)}
                          onMore={() => actionTarget.set(entry())}
                        />
                      )}
                    </Each>
                  </If>
                </If>
              </SurfaceCard>
            )
          }}
        </Each>
      </View>
    </If>
  )

  return (
    <View testID="workspace-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={kit.t('工作区', 'Workspace')}
        search={{
          value: searchQuery(),
          onChange: (v) => searchQuery.set(v),
          placeholder: kit.t('搜索对话、项目或 Agent…', 'Search threads, projects, or agents…'),
        }}
        right={
          <View class="flex-row items-center gap-1.5">
            <HeaderActionPill>
              <IconButton
                testID="workspace-search-btn"
                icon="search"
                label={kit.t('搜索', 'Search')}
                compact
                onPress={() => searchQuery.set('')}
              />
              <IconButton
                testID="workspace-filter-btn"
                icon="filter"
                label={kit.t('筛选', 'Filter')}
                compact
                color={activeFilterCount() > 0 ? p().accent : p().text}
                onPress={() => filterOpen.set(true)}
              />
            </HeaderActionPill>
            <KivioButton
              testID="workspace-new-chat-btn"
              label={kit.t('新建', 'New')}
              icon="plus"
              variant="primary"
              size="sm"
              onPress={() => nav.open({ name: 'newChat', hostId: hostFilter() ?? undefined })}
            />
          </View>
        }
      />

      <TopSyncBar active={refreshing() || actionBusy() || allHosts().some((h) => h.status === 'connecting')} />

      <View style={{ paddingHorizontal: extraPad(), paddingTop: 4 }}>
        <Segments
          testID="workspace-segments"
          items={[
            { label: kit.t('最近', 'Recent'), count: recentEntries().length },
            { label: kit.t('项目', 'Projects'), count: projectSections().length },
            { label: kit.t('集', 'Sets'), count: setSections().length },
          ]}
          index={tabIndex()}
          onChange={(i) => tabIndex.set(i)}
        />
      </View>

      {/* Active Filter Summary Strip */}
      <If when={activeFilterCount() > 0}>
        <View
          class="flex-row items-center gap-2"
          style={{ paddingHorizontal: 20 + extraPad(), paddingTop: 6 }}
        >
          <If when={statusFilter() !== 'all'}>
            <FilterPill
              label={statusFilter()}
              active
              onPress={() => statusFilter.set('all')}
            />
          </If>
          <If when={hostFilter() !== null}>
            <FilterPill
              label={allHosts().find((h) => h.key === hostFilter())?.label ?? hostFilter()!}
              active
              onPress={() => hostFilter.set(null)}
            />
          </If>
          <KivioButton
            label={kit.t('清除筛选', 'Reset')}
            variant="plain"
            size="sm"
            onPress={() => {
              statusFilter.set('all')
              hostFilter.set(null)
            }}
          />
        </View>
      </If>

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
          paddingHorizontal: 20 + extraPad(),
          paddingTop: 8,
          paddingBottom: kit.compactMode() ? 92 : 44,
          gap: 12,
        }}
      >
        {/* Tab 0: Recent */}
        <If when={tabIndex() === 0}>
          <If
            when={recentEntries().length > 0}
            else={
              <EmptyState
                icon="workspace"
                title={
                  searchQuery() || activeFilterCount() > 0
                    ? kit.t('没有符合条件的对话', 'No matching conversations')
                    : kit.t('还没有对话', 'No conversations yet')
                }
                primaryLabel={kit.t('新建对话', 'New Conversation')}
                onPrimary={() => nav.open({ name: 'newChat' })}
              />
            }
          >
            <SurfaceCard>
              <Each of={recentEntries()} key={(entry) => entry.key}>
                {(entry, idx) => (
                  <ThreadRow
                    host={entry().host}
                    thread={entry().thread}
                    allEnvIds={envIds()}
                    multiHost={multiHost()}
                    hasPending={entry().hasPending}
                    ownerName={entry().ownerName}
                    hideBorder={idx() === recentEntries().length - 1}
                    onOpen={() => nav.openChat(entry().host.key, entry().thread.id)}
                    onMore={() => actionTarget.set(entry())}
                  />
                )}
              </Each>
            </SurfaceCard>
          </If>
        </If>

        {/* Tab 1: Projects */}
        <If when={tabIndex() === 1}>{renderGroupList(projectSections())}</If>

        {/* Tab 2: Sets */}
        <If when={tabIndex() === 2}>{renderGroupList(setSections())}</If>

        {/* Load Older Settled Threads */}
        <If when={hostsWithOlder().length > 0}>
          <View style={{ gap: 8, paddingTop: 4 }}>
            <Each of={hostsWithOlder()} key={(h) => h.key}>
              {(h) => (
                <KivioButton
                  label={
                    multiHost()
                      ? kit.t(`加载「${h().label}」更早对话`, `Load older from ${h().label}`)
                      : kit.t('加载更早对话', 'Load older conversations')
                  }
                  variant="secondary"
                  size="sm"
                  busy={loadingOlderHost() === h().key}
                  fullWidth
                  onPress={async () => {
                    loadingOlderHost.set(h().key)
                    try {
                      await mobile.loadAll(h().key)
                    } catch (err) {
                      kit.notice(formatHostError(err, kit.t), 'warning')
                    } finally {
                      loadingOlderHost.set(null)
                    }
                  }}
                />
              )}
            </Each>
          </View>
        </If>
      </Scroll>

      {/* Filter Facets Sheet */}
      <KivioSheet
        testID="workspace-filter-sheet"
        open={filterOpen()}
        onClose={() => filterOpen.set(false)}
        title={kit.t('筛选工作区', 'Filter Workspace')}
      >
        <View style={{ gap: 14 }}>
          <View style={{ gap: 8 }}>
            <Txt kind="label" weight="600">
              {kit.t('状态', 'Status')}
            </Txt>
            <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
              {(
                [
                  ['all', kit.t('全部', 'All')],
                  ['running', kit.t('运行中', 'Running')],
                  ['pending', kit.t('待处理', 'Pending')],
                  ['unread', kit.t('未读', 'Unread')],
                  ['pinned', kit.t('已置顶', 'Pinned')],
                ] as const
              ).map(([value, label]) => (
                <FilterPill
                  label={label}
                  active={statusFilter() === value}
                  onPress={() => statusFilter.set(value)}
                />
              ))}
            </View>
          </View>

          <If when={multiHost()}>
            <View style={{ gap: 8 }}>
              <Txt kind="label" weight="600">
                {kit.t('电脑', 'Computer')}
              </Txt>
              <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                <FilterPill
                  label={kit.t('全部电脑', 'All computers')}
                  active={hostFilter() === null}
                  onPress={() => hostFilter.set(null)}
                />
                <Each of={allHosts()} key={(h) => h.key}>
                  {(h) => (
                    <FilterPill
                      label={h().label}
                      active={hostFilter() === h().key}
                      onPress={() => hostFilter.set(h().key)}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>

          <View class="flex-row gap-2">
            <View style={{ flex: 1 }}>
              <KivioButton
                label={kit.t('重置', 'Reset')}
                variant="secondary"
                fullWidth
                onPress={() => {
                  statusFilter.set('all')
                  hostFilter.set(null)
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <KivioButton
                label={kit.t('应用', 'Apply')}
                variant="primary"
                fullWidth
                onPress={() => filterOpen.set(false)}
              />
            </View>
          </View>
        </View>
      </KivioSheet>

      {/* ThreadQuickActionsSheet */}
      <KivioSheet
        testID="thread-quick-actions-sheet"
        open={actionTarget() !== null}
        onClose={() => actionTarget.set(null)}
        title={actionTarget()?.thread.title || kit.t('对话操作', 'Conversation Actions')}
        subtitle={actionTarget() ? joinMeta(actionTarget()!.ownerName, actionTarget()!.host.label) : undefined}
      >
        <If when={actionTarget()}>
          {(entry) => (
            <SurfaceCard>
              <Row
                testID="thread-action-rename"
                inset={false}
                icon="edit"
                title={kit.t('重命名', 'Rename')}
                onPress={() => void handleRename(entry())}
              />
              <Row
                testID="thread-action-pin"
                inset={false}
                icon="pin"
                iconColor={entry().thread.pinned ? p().accent : p().muted}
                title={entry().thread.pinned ? kit.t('取消置顶', 'Unpin') : kit.t('置顶对话', 'Pin to top')}
                onPress={() => void handleTogglePin(entry())}
              />
              <Row
                testID="thread-action-archive"
                inset={false}
                icon="archive"
                title={kit.t('归档对话', 'Archive')}
                onPress={() => void handleArchive(entry())}
              />
              <Row
                testID="thread-action-delete"
                inset={false}
                hideBorder
                icon="trash"
                iconColor={p().danger}
                title={kit.t('删除对话', 'Delete')}
                onPress={() => void handleDelete(entry())}
              />
            </SurfaceCard>
          )}
        </If>
      </KivioSheet>
    </View>
  )
}

export const Workspace = WorkspaceScreen

// ─── NewConversationScreen ────────────────────────────────────────────────────

export interface NewConversationScreenProps {
  hostId?: string
  projectId?: string
  setId?: string
}

const REASONING_LEVELS: readonly { id: string; zh: string; en: string }[] = [
  { id: '', zh: '默认', en: 'Default' },
  { id: 'low', zh: '低', en: 'Low' },
  { id: 'medium', zh: '中', en: 'Medium' },
  { id: 'high', zh: '高', en: 'High' },
  { id: 'xhigh', zh: '极高', en: 'XHigh' },
]

export function NewConversationScreen(props: NewConversationScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const extraPad = () => useReadingExtraPad()

  const allHosts = computed(() => hosts())
  const envIds = computed(() => allHostEnvIds(allHosts()))

  const selectedHostKey = signal<string>(
    props.hostId ?? allHosts().find((h) => h.status === 'online')?.key ?? allHosts()[0]?.key ?? '',
  )
  const targetKind = signal<'project' | 'set'>(props.setId && !props.projectId ? 'set' : 'project')
  const selectedProjectId = signal<string | undefined>(props.projectId)
  const selectedSetId = signal<string | undefined>(props.setId)

  const agentsLoading = signal(false)
  const agentsList = signal<Agent[]>([])
  const selectedAgentId = signal<string>('builtin')
  const selectedModelId = signal<string | undefined>(undefined)
  const selectedProviderId = signal<string | undefined>(undefined)
  const reasoningEffort = signal<string>('')
  const initialMessage = signal('')
  const creating = signal(false)

  const currentHost = computed(() =>
    allHosts().find((h) => h.key === selectedHostKey()) ?? allHosts()[0],
  )

  // Keep valid default project/set when host changes
  effect(() => {
    const h = currentHost()
    if (!h) return
    const kind = targetKind()
    const curHostKey = selectedHostKey()
    const curProj = selectedProjectId()
    const curSet = selectedSetId()
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      if (curHostKey !== h.key) selectedHostKey.set(h.key)
      if (kind === 'project') {
        if (!curProj || !h.projects.some((pr) => pr.id === curProj)) {
          selectedProjectId.set(h.projects[0]?.id)
        }
      } else {
        if (!curSet || !h.sets.some((st) => st.id === curSet)) {
          selectedSetId.set(h.sets[0]?.id)
        }
      }
    })
  })

  // Load agents whenever host or project changes
  effect(() => {
    const h = currentHost()
    const projId = targetKind() === 'project' ? selectedProjectId() : undefined
    if (!h) return
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      agentsLoading.set(true)
      void mobile
        .agents(h.key, projId)
        .then((list) => {
          if (cancelled) return
          agentsList.set(list)
          if (!list.some((a) => a.id === selectedAgentId())) {
            const firstAvail = list.find((a) => !a.unavailable) ?? list[0]
            if (firstAvail) selectedAgentId.set(firstAvail.id)
          }
          const curAgent = list.find((a) => a.id === selectedAgentId())
          if (curAgent && curAgent.models.length > 0) {
            if (!curAgent.models.some((m) => m.id === selectedModelId())) {
              selectedModelId.set(curAgent.models[0]!.id)
              selectedProviderId.set(curAgent.models[0]!.providerId)
            }
          } else {
            selectedModelId.set(undefined)
            selectedProviderId.set(undefined)
          }
        })
        .catch(() => {
          if (!cancelled) agentsList.set([])
        })
        .finally(() => {
          if (!cancelled) agentsLoading.set(false)
        })
    })
  })

  const currentAgent = computed(() => agentsList().find((a) => a.id === selectedAgentId()))

  const canCreate = computed(() => {
    const h = currentHost()
    if (!h) return false
    const hasTarget = targetKind() === 'project' ? Boolean(selectedProjectId()) : Boolean(selectedSetId())
    return hasTarget && Boolean(selectedAgentId())
  })

  const handleCreate = async () => {
    const h = currentHost()
    if (!h || !canCreate()) return
    creating.set(true)
    try {
      const cid = await mobile.create(h.key, {
        ...(targetKind() === 'project' ? { projectId: selectedProjectId() } : { setId: selectedSetId() }),
        agentId: selectedAgentId(),
        model: selectedModelId(),
        providerId: selectedProviderId(),
      })
      if (reasoningEffort() && mobile.setRuntime) {
        await mobile
          .setRuntime(h.key, cid, {
            agentId: selectedAgentId(),
            model: selectedModelId(),
            providerId: selectedProviderId(),
            reasoning: reasoningEffort(),
          })
          .catch(() => {})
      }
      const prompt = initialMessage().trim()
      if (prompt) {
        await mobile.send(h.key, cid, prompt).catch(() => {})
      }
      kit.feedback('confirm')
      nav.replace({ name: 'chat', hostId: h.key, conversationId: cid })
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      creating.set(false)
    }
  }

  return (
    <View testID="new-chat-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header title={kit.t('新建对话', 'New Conversation')} onBack={() => nav.back()} />

      <If
        when={currentHost()}
        else={
          <EmptyState
            icon="laptop"
            title={kit.t('请先连接一台电脑', 'Connect a computer first')}
            primaryLabel={kit.t('前往设置', 'Go to Settings')}
            onPrimary={() => nav.selectTab('Settings')}
          />
        }
      >
        {(host) => (
          <Scroll
            style={{ flex: 1 }}
            contentStyle={{
              paddingHorizontal: 20 + extraPad(),
              paddingTop: 12,
              paddingBottom: 40,
              gap: 16,
            }}
          >
            {/* Host Selector when multi-host */}
            <If when={allHosts().length > 1}>
              <SurfaceCard padded style={{ gap: 10 }}>
                <Txt kind="label" weight="600">
                  {kit.t('选择电脑', 'Computer')}
                </Txt>
                <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                  <Each of={allHosts()} key={(h) => h.key}>
                    {(h) => (
                      <FilterPill
                        label={h().label}
                        active={host().key === h().key}
                        onPress={() => selectedHostKey.set(h().key)}
                      />
                    )}
                  </Each>
                </View>
              </SurfaceCard>
            </If>

            {/* Project or Set Target */}
            <SurfaceCard padded style={{ gap: 12 }}>
              <Segments
                testID="new-chat-target-kind"
                noMargin
                items={[
                  { label: kit.t('项目', 'Project'), count: host().projects.length },
                  { label: kit.t('集', 'Set'), count: host().sets.length },
                ]}
                index={targetKind() === 'project' ? 0 : 1}
                onChange={(i) => targetKind.set(i === 0 ? 'project' : 'set')}
              />

              <If
                when={targetKind() === 'project'}
                else={
                  <If
                    when={host().sets.length > 0}
                    else={
                      <Txt kind="meta" color={p().muted}>
                        {kit.t('该电脑暂无集。', 'No sets available on this computer.')}
                      </Txt>
                    }
                  >
                    <View style={{ gap: 2 }}>
                      <Each of={host().sets} key={(s) => s.id}>
                        {(s, idx) => (
                          <Row
                            inset={false}
                            hideBorder={idx() === host().sets.length - 1}
                            selected={selectedSetId() === s().id}
                            leading={<ProjectBadge name={s().name} size={26} />}
                            leadingWidth={26}
                            title={s().name}
                            chevron={false}
                            right={
                              selectedSetId() === s().id ? (
                                <Glyph name="check" size={16} color={p().accent} />
                              ) : undefined
                            }
                            onPress={() => selectedSetId.set(s().id)}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                }
              >
                <If
                  when={host().projects.length > 0}
                  else={
                    <Txt kind="meta" color={p().muted}>
                      {kit.t('该电脑暂无项目。', 'No projects available on this computer.')}
                    </Txt>
                  }
                >
                  <View style={{ gap: 2 }}>
                    <Each of={host().projects} key={(pr) => pr.id}>
                      {(pr, idx) => (
                        <Row
                          inset={false}
                          hideBorder={idx() === host().projects.length - 1}
                          selected={selectedProjectId() === pr().id}
                          leading={<ProjectBadge name={pr().name} size={26} />}
                          leadingWidth={26}
                          title={pr().name}
                          subtitle={pr().workspaceRoot}
                          chevron={false}
                          right={
                            selectedProjectId() === pr().id ? (
                              <Glyph name="check" size={16} color={p().accent} />
                            ) : undefined
                          }
                          onPress={() => selectedProjectId.set(pr().id)}
                        />
                      )}
                    </Each>
                  </View>
                </If>
              </If>
            </SurfaceCard>

            {/* Agent, Model & Reasoning Effort */}
            <SurfaceCard padded style={{ gap: 14 }}>
              <View class="flex-row items-center justify-between">
                <Txt kind="label" weight="600">
                  {kit.t('Agent 与模型', 'Agent & Model')}
                </Txt>
                <If when={allHosts().length > 1}>
                  <DeviceEmblem environmentId={host().environmentId} allIds={envIds()} size={20} />
                </If>
              </View>

              <If when={agentsLoading() && agentsList().length === 0}>
                <LoadingView label={kit.t('正在读取可用 Agent…', 'Loading agents…')} />
              </If>

              <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                <Each of={agentsList()} key={(a) => a.id}>
                  {(agent) => (
                    <FilterPill
                      label={agent().unavailable ? `${agent().name} (${agent().unavailable})` : agent().name}
                      active={selectedAgentId() === agent().id}
                      onPress={() => {
                        if (agent().unavailable) return
                        selectedAgentId.set(agent().id)
                        const firstModel = agent().models[0]
                        selectedModelId.set(firstModel?.id)
                        selectedProviderId.set(firstModel?.providerId)
                      }}
                    />
                  )}
                </Each>
              </View>

              <If when={(currentAgent()?.models.length ?? 0) > 0}>
                <View style={{ gap: 8 }}>
                  <Txt kind="meta" color={p().muted}>
                    {kit.t('模型', 'Model')}
                  </Txt>
                  <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                    <Each of={currentAgent()?.models ?? []} key={(m) => `${m.providerId ?? ''}:${m.id}`}>
                      {(model) => (
                        <FilterPill
                          label={model().name}
                          active={selectedModelId() === model().id}
                          onPress={() => {
                            selectedModelId.set(model().id)
                            selectedProviderId.set(model().providerId)
                          }}
                        />
                      )}
                    </Each>
                  </View>
                </View>
              </If>

              <View style={{ gap: 8 }}>
                <Txt kind="meta" color={p().muted}>
                  {kit.t('推理强度', 'Reasoning Effort')}
                </Txt>
                <View class="flex-row gap-2" style={{ flexWrap: 'wrap' }}>
                  <Each of={REASONING_LEVELS} key={(lvl) => lvl.id || 'default'}>
                    {(lvl) => (
                      <FilterPill
                        label={kit.t(lvl().zh, lvl().en)}
                        active={reasoningEffort() === lvl().id}
                        onPress={() => reasoningEffort.set(lvl().id)}
                      />
                    )}
                  </Each>
                </View>
              </View>
            </SurfaceCard>

            {/* Optional Initial Message */}
            <SurfaceCard padded style={{ gap: 12 }}>
              <Field
                testID="new-chat-initial-message"
                label={kit.t('首条消息（可选）', 'Initial message (optional)')}
                value={initialMessage()}
                onChange={(v) => initialMessage.set(v)}
                placeholder={kit.t('直接输入想让 Agent 开始执行的任务…', 'Optional prompt to send right after creating…')}
                multiline
              />
              <KivioButton
                testID="new-chat-submit-btn"
                label={
                  initialMessage().trim()
                    ? kit.t('创建并发送', 'Create & Send')
                    : kit.t('创建对话', 'Create Conversation')
                }
                icon="send"
                variant="primary"
                disabled={!canCreate()}
                busy={creating()}
                fullWidth
                onPress={() => void handleCreate()}
              />
            </SurfaceCard>
          </Scroll>
        )}
      </If>
    </View>
  )
}

export const NewChatScreen = NewConversationScreen
