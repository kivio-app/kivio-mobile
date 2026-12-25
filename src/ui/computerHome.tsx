import { corners } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { MotionPress as Pressable, usePopupTransition } from './phoneMotion'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  Pressable as NativePressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  CircleAlert,
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  Layers,
  MessageSquare,
  Monitor,
  Pin,
  Search,
  Settings2,
  SquarePen,
  X,
} from 'lucide-react-native'
import { deviceStatus, stamp, useAction, useDirectory } from './flow'
import { threadPreview } from './catalog'
import { linkDiagnostic } from './linkStatus'
import { mobile } from '../core'
import { DirectoryTabs, type DirectoryTab } from './directoryTabs'
import { NewWorkspaceSheet, type NewWorkspace } from './newWorkspace'
import { ComputerSessionMore, useComputerSessionMenu } from './computerSessionMenu'
import { useKit, Button, useWindowMetrics } from './kit'
import { useTypingViewport } from './keyboardView'
import { isShortLandscape } from './adaptive'
import { Icon, row, useColors } from './phoneKit'
import { SlideButton } from './phoneMenus'
import { slideIndex } from './phoneSelection'
import { ConnectStart, useComputerRefresh, type ComputerLink } from './phoneComputers'
import {
  agentSessions,
  computerRows,
  folderToggles,
  writableDirectory,
  sessionPreview,
  newDesktopChat,
  place,
  samePlace,
  savedWorkspaceSections,
  deviceChoices,
  switchedDevice,
  workspacePhase,
  workspaces,
  type ComputerRow,
  type Place,
} from './phonePlaces'
import { ProjectSummary } from './projectSuggestions'
import { desktopSeed } from './projectBrief'
import { workspaceTarget } from './phoneRemote'
import { ComputerDrafts, useSavedWork } from './computerDrafts'
import { useWorkspaceReveal, WorkspaceRecovery } from './workspaceRecovery'
import { formatRunStatus, runTone } from './feed'

type Actions = { compose: () => void; back: () => boolean }
export type ComputerActions = React.RefObject<Actions | null>
type Props = {
  go: (target: ComputerLink) => void
  manage: () => void
  actions: ComputerActions
  indexed?: boolean
  panel?: { back: () => void; host?: string; selected?: string }
}

function DevicePicker({
  panel,
  indexed,
  compact,
  choices,
  at,
  select,
  close,
  opened,
  setOpen,
  title,
  detail,
  status,
  room,
  search,
  manage,
}: {
  indexed?: boolean
  compact:boolean
  panel?: Props['panel']
  choices: ReturnType<typeof deviceChoices>
  at: Place
  select: (v: Place) => void
  close: () => void
  opened: boolean
  setOpen: () => void
  title: string
  detail: string
  status: string
  room: number
  search?: () => void
  manage: () => void
}) {
  const c = useColors(),
    { t, reduceMotion, feedback } = useKit()
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { fontScale } = useWindowDimensions()
  const [over, hover] = useState(-1)
  const [width, measure] = useState(320)
  const top = compact ? 56 : panel ? 62 : 68
  const step = Math.max(56, Math.round(46 * Math.min(fontScale, 1.65)))
  const menuWidth = Math.max(1, Math.min(width - 24, 394))
  const viewport = Math.min(choices.length * step, Math.max(52, Math.min(8 * step, room - 95)))
  const gap = 6
  const { progress, shown: retained } = usePopupTransition(opened ? true : null, reduceMotion)
  const offset = useRef(0)
  // Freeze hit targets during a gesture. A host refresh must not retarget a drag.
  const [visible, freeze] = useState<typeof choices>([])
  const shown = retained && visible.length ? visible : choices
  useLayoutEffect(() => {
    if (!retained) {
      offset.current = 0
      freeze((prev) => (prev.length ? [] : prev))
      hover(-1)
    }
  }, [retained])
  function pick(i: number) {
    const entry = shown[i]
    if (!entry) return close()
    select(entry.at)
  }
  return (
    <>
      <View
        onLayout={(e) => measure(e.nativeEvent.layout.width)}
        style={[row, { height: top, paddingHorizontal: 12, zIndex: 4 }]}
      >
        <SlideButton
          label={t('切换设备', 'Switch device') + ' · ' + title + ' · ' + detail}
          expanded={opened}
          style={{ flex: 1, justifyContent: 'center', height: 56, paddingHorizontal: 6 }}
          reveal={() => {
            Keyboard.dismiss()
            freeze(choices)
            setOpen()
          }}
          dismiss={close}
          hover={hover}
          choose={pick}
          index={(x, y) =>
            x < 0 || x > menuWidth
              ? -1
              : slideIndex('down', y, step, shown.length, gap + (top - 56) / 2, viewport, offset.current)
          }
        >
          <View style={{ flexShrink: 1, gap: 4 }}>
            <View style={[row, { gap: 6 }]}>
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                ellipsizeMode="middle"
                style={{ fontSize: panel || compact ? 17 : 21, color: c.text, fontWeight: '600', flexShrink: 1 }}
              >
                {title}
              </Text>
              <Animated.View
                style={{
                  transform: [
                    { rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) },
                  ],
                }}
              >
                <ChevronDown size={17} color={c.sub} strokeWidth={2.2} />
              </Animated.View>
            </View>
            <View style={[row, { gap: 6 }]}>
              <View style={{ backgroundColor: status, width: 7, height: 7, borderRadius: corners.pill }} />
              <Text numberOfLines={1} style={{ fontSize: 12.5, color: c.sub, flexShrink: 1 }}>
                {detail}
              </Text>
            </View>
          </View>
        </SlideButton>
        <Icon
          icon={Search}
          disabled={!search}
          width={44}
          label={t('搜索对话', 'Search chats')}
          onPress={() => {
            close()
            search?.()
          }}
        />
        {!indexed && <Icon
          icon={panel ? SquarePen : Settings2}
          width={44}
          label={panel ? t('新建电脑对话', 'New desktop chat') : t('管理连接', 'Manage connections')}
          onPress={() => {
            close()
            manage()
          }}
        />}
      </View>
      {retained && (
        <>
          <NativePressable
            pointerEvents={opened ? 'auto' : 'none'}
            onTouchStart={opened ? reserveSwipe : undefined}
            accessibilityLabel={t('收起设备列表', 'Close device list')}
            accessibilityRole="button"
            onPress={close}
            style={[StyleSheet.absoluteFill, { top, zIndex: 2 }]}
          />
          <Animated.View
            onTouchStart={reserveSwipe}
            accessibilityViewIsModal={opened}
            pointerEvents={opened ? 'auto' : 'none'}
            importantForAccessibility={opened ? 'auto' : 'no-hide-descendants'}
            style={{
              opacity: progress,
              position: 'absolute',
              top,
              left: 12,
              width: menuWidth,
              zIndex: 5,
              backgroundColor: c.paper,
              borderRadius: corners.card,
              padding: gap,
              borderColor: c.line,
              borderWidth: StyleSheet.hairlineWidth,
              elevation: 10,
              shadowColor: '#000',
              shadowOpacity: c.dark ? 0.3 : 0.12,
              shadowRadius: 18,
              shadowOffset: { width: 0, height: 6 },
              transformOrigin: [42, 0, 0],
              transform: [
                { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-7, 0] }) },
                { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.925, 1] }) },
              ],
            }}
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              bounces={false}
              style={{ maxHeight: viewport }}
              onScroll={(e) => (offset.current = e.nativeEvent.contentOffset.y)}
              scrollEventThrottle={16}
            >
              {shown.map(({ at: next, name, detail: subtitle }, i) => {
                const active = samePlace({ ...at, kind: 'all', id: '' }, next)
                return (
                  <Pressable
                    key={JSON.stringify(next)}
                    accessibilityRole="menuitem"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      feedback('select')
                      pick(i)
                    }}
                    style={({ pressed }) => [
                      row,
                      {
                        height: step,
                        paddingHorizontal: 13,
                        borderRadius: corners.field,
                        gap: 12,
                        backgroundColor: pressed || i === over ? c.pill : active ? c.tint : 'transparent',
                      },
                    ]}
                  >
                    <Monitor size={18} color={active ? c.blue : c.sub} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        style={{ fontSize: 15, color: active ? c.blue : c.text, fontWeight: '500' }}
                      >
                        {name}
                      </Text>
                      <Text numberOfLines={1} style={{ fontSize: 12, color: c.sub }}>{subtitle}</Text>
                    </View>
                    {active && <Check size={17} color={c.blue} />}
                  </Pressable>
                )
              })}
            </ScrollView>
          </Animated.View>
        </>
      )}
    </>
  )
}
export function ComputerHome({ go, manage, actions, panel, indexed }: Props) {
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { hosts, ready } = useDirectory()
  const { settings, change, preferencesReady, t, zh, notice, feedback } = useKit()
  const c = useColors()
  const { refresh, refreshing } = useComputerRefresh()
  const { show: showMenu, menu: sessionMenu } = useComputerSessionMenu()
  const { busy: loadingOlder, run: loadOlder } = useAction()
  const saved = settings.workspace
  const workspace = useMemo(() => workspaces(hosts, saved), [hosts, saved])
  const savedWork = useSavedWork(workspace?.host)
  const choices = useMemo(() => deviceChoices(hosts, h => deviceStatus(h, t)), [hosts, t])
  const { width, height } = useWindowMetrics()
  const compact = !panel && isShortLandscape(width,height)
  const {usable} = useTypingViewport()
  const [room, measure] = useState(530)
  const [picker, toggle] = useState(false)
  const [searching, find] = useState(false)
  const [filter, query] = useState('')
  const [creating, newGroup] = useState<NewWorkspace>()
  const tab = settings.computerDirectory ?? 'recent'
  const [toggled, fold] = useState(new Set<string>())
  const toggleRow = (key: string) => {
    feedback('select')
    fold((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  const closeSearch = () => {
    find(false)
    query('')
    Keyboard.dismiss()
  }
  const remember = (next: Place) => {
    if (samePlace(next, saved)) return
    change({ workspace: next, ...(next.kind !== 'all' && { computerDirectory: next.kind }) })
  }
  function select(next: Place) {
    toggle(false)
    closeSearch()
    if (host && next.host === host.key && workspaces([host], next)?.ready) remember(next)
    else notice(t('工作区有更新，请重新选择', 'Workspace list changed. Choose again.'))
  }
  const host = workspace?.host,
    at = workspace?.at
  const term = filter.trim()
  const selectedId = panel && panel.host === host?.key ? panel.selected : undefined
  const localPriority = panel ? undefined : savedWork
  const sessions = useMemo(
    () => workspace?.ready && host ? agentSessions(host, workspace.chats, localPriority) : [],
    [workspace, host, localPriority],
  )
  const data = useMemo(
    () => workspace?.ready && host && at ? computerRows(host, at, sessions, term, toggled, selectedId, tab) : [],
    [workspace?.ready, host, at, sessions, term, toggled, selectedId, tab],
  )
  const folders = useMemo(() => folderToggles(data), [data])
  function chooseTab(next: DirectoryTab) {
    feedback('select')
    toggle(false)
    change({ computerDirectory: next })
  }
  function backToDirectory() {
    closeSearch()
    if (host && at && at.kind !== 'all') change({ workspace: place(host), computerDirectory: at.kind })
  }
  const reveal = useWorkspaceReveal(at, !!workspace?.ready)
  useEffect(() => {
    if (!preferencesReady || !ready || !host || !at || !workspace?.ready) return
    // Save a resolved initial selection or verified route change, never a
    // different computer picked because the previous one is still connecting.
    remember(place(host, at.kind, at.id))
  }, [preferencesReady, ready, workspace?.ready, host, at, saved])
  function switchDevice(next: Place) {
    toggle(false)
    const target = at && switchedDevice(hosts, at, next)
    if (!target) return notice(t('设备列表已更新，请重新选择', 'The device list changed. Choose again.'))
    if (samePlace(target, at)) return
    closeSearch()
    change({ workspace: target, computerDirectory: 'recent' })
  }
  function compose() {
    toggle(false)
    closeSearch()
    if (!host || !at) return manage()
    const target = newDesktopChat(host, at)
    if (target) return go(target)
    notice(workspace?.missing ? t('请切换工作区', 'Choose another workspace') : deviceStatus(host, t))
  }
  useLayoutEffect(() => {
    const current = {
      compose,
      back: () => {
        if (picker) {
          toggle(false)
          return true
        }
        if (searching) {
          closeSearch()
          return true
        }
        if (at?.kind !== 'all' && host) {
          backToDirectory()
          return true
        }
        return false
      },
    }
    actions.current = current
    return () => {
      if (actions.current === current) actions.current = null
    }
  })
  if (!ready)
    return (
      <View style={styles.center}>
        <ActivityIndicator color={c.blue} />
      </View>
    )
  if (!hosts.length || !at || !workspace) return <ConnectStart go={go} />
  const machine = host?.label || host?.machine
  const title = machine || t('切换设备', 'Switch device')
  const available = workspace.ready && host
  const detail = host ? deviceStatus(host, t) : t('电脑不可用', 'Unavailable')
  const GroupIcon = at.kind === 'set' ? Layers : Folder
  const summary=available&&!searching&&settings.briefGrants?.length?desktopSeed(available,workspace.group,at.kind==='set',zh):undefined
  const preserved = searching ? [] : savedWorkspaceSections(workspace, savedWork)
  const showSavedRoot = !searching && at.kind !== 'all' && savedWork.size > 0 &&
    (host?.status === 'offline' || host?.status === 'connecting')
  const focusSearch = searching && usable != null && usable < 300
  const phase = workspacePhase(host, workspace.missing, refreshing)
  const waiting = phase === 'connecting' || phase === 'syncing'
  const retry = phase === 'offline'
  const last = (waiting || retry) && host?.lastSync ? stamp(host.lastSync) : ''
  const label = phase === 'removed'
    ? t('这台电脑已移除', 'Computer unavailable')
    : phase === 'missing'
      ? t('原工作区已不可用', 'Workspace unavailable')
      : phase === 'syncing'
        ? t('正在更新工作区', 'Updating workspace')
        : phase === 'connecting'
          ? last ? t('正在重新连接', 'Reconnecting') : t('正在连接电脑', 'Connecting')
          : retry && host?.kind === 'direct' && host.connectionError !== 'OFFLINE'
            ? t('电脑已离线', 'Computer offline')
            : host ? deviceStatus(host, t) : ''
  const btn = phase === 'removed' ? t('切换设备', 'Switch device')
    : phase === 'missing' ? t('返回全部对话', 'Back to all chats')
    : retry ? t('重新连接', 'Reconnect') : t('管理连接', 'Manage connections')
  return (
    <View style={{ flex: 1, zIndex: picker ? 26 : 0 }} onLayout={(e) => measure(e.nativeEvent.layout.height)}>
      {!focusSearch && <DevicePicker
        compact={compact}
        panel={panel}
        indexed={indexed}
        choices={choices}
        at={host ? place(host) : at}
        title={title}
        detail={detail}
        status={available ? c.success : waiting ? c.warning : c.sub}
        select={switchDevice}
        manage={panel ? compose : manage}
        room={room}
        opened={picker}
        close={() => toggle(false)}
        setOpen={() => toggle(true)}
        search={available || searching ? () => (searching ? closeSearch() : find(true)) : undefined}
      />}
      {available && at.kind === 'all' && !focusSearch && (
        <DirectoryTabs value={tab} onChange={chooseTab} compact={!!panel || compact || width < 365}>
          {tab !== 'recent' && !term && folders.available && (
            <Icon
              icon={folders.collapse ? ChevronsDownUp : ChevronsUpDown}
              width={42}
              color={c.secondary}
              label={folders.collapse ? t('收起全部', 'Collapse all') : t('展开全部', 'Expand all')}
              onPress={() => { feedback('select'); fold(folders.apply) }}
            />
          )}
          {tab !== 'recent' && writableDirectory(available, at) && (
            <Icon
              icon={tab === 'project' ? FolderPlus : Plus}
              width={42}
              size={20}
              color={c.secondary}
              label={tab === 'project' ? t('新建项目', 'New project') : t('新建集', 'New set')}
              onPress={() => {
                Keyboard.dismiss()
                newGroup({ at: place(available), kind: tab })
              }}
            />
          )}
        </DirectoryTabs>
      )}
      {available && workspace.group && !focusSearch && (
        <View style={[row, { marginHorizontal: panel ? 10 : 17, minHeight: 44, gap: 7,
          borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line }]}>
          <Icon icon={ArrowLeft} width={44}
            label={at.kind === 'project' ? t('返回项目列表', 'Back to projects') : t('返回集列表', 'Back to sets')}
            onPress={backToDirectory} />
          <GroupIcon size={17} color={c.secondary} />
          <Text accessibilityRole="header" ellipsizeMode="middle" numberOfLines={1}
            style={{ color: c.text, fontSize: 15.5, fontWeight: '600', flex: 1 }}>
            {workspace.group.name}
          </Text>
          <Text numberOfLines={1} style={{ color: c.sub, fontSize: 13, marginRight: 8 }}>{data.length}</Text>
        </View>
      )}
      {searching && (
        <View
          style={[
            row,
            {
              marginHorizontal: 17,
              marginVertical: 6,
              paddingLeft: 13,
              backgroundColor: c.surface,
              borderRadius: corners.field,
              gap: 9,
            },
          ]}
        >
          <Search size={16} color={c.sub} />
          <TextInput
            onTouchStart={reserveSwipe}
            disableFullscreenUI
            accessibilityLabel={t('搜索对话', 'Search chats')}
            placeholder={at.kind !== 'all' ? t('搜索对话', 'Search chats')
              : tab === 'project' ? t('搜索项目或对话', 'Search projects or chats')
              : tab === 'set' ? t('搜索集或对话', 'Search sets or chats')
              : t('搜索全部对话', 'Search all chats')}
            placeholderTextColor={c.sub}
            autoFocus
            value={filter}
            onChangeText={query}
            style={{ flex: 1, minHeight: 44, color: c.text, fontSize: 16 }}
          />
          <Icon icon={X} label={t('关闭', 'Close')} onPress={closeSearch} />
        </View>
      )}
      {showSavedRoot && (
        <Pressable
          accessibilityRole="button"
          onPress={backToDirectory}
          style={({ pressed }) => [row, { minHeight: 44, gap: 8, paddingHorizontal: 18, opacity: pressed ? 0.6 : 1 }]}
        >
          <ArrowLeft size={17} color={c.blue} />
          <Text style={{ color: c.blue, fontSize: 14, flex: 1 }}>{t('查看这台电脑的全部暂存', 'All saved work for this computer')}</Text>
        </Pressable>
      )}
      {host && preserved.length ? (
        <ComputerDrafts
          host={host}
          sections={preserved}
          work={savedWork}
          retry={() => void refresh()}
          waiting={waiting || refreshing}
          go={go}
        />
      ) : !available ? (
        <WorkspaceRecovery
          compact={!!panel || compact}
          label={label}
          detail={[
            retry && host && linkDiagnostic(host, t),
            last && t('上次同步 ', 'Last synced ') + last,
          ].filter(Boolean).join('\n')}
          waiting={waiting}
          retry={retry}
          button={btn}
          action={phase === 'removed' ? () => toggle(true)
            : phase === 'missing' && host ? () => remember(place(host))
            : retry ? () => void refresh() : manage}
        />
      ) : (
        <Animated.FlatList<ComputerRow>
          style={[{ flex: 1 }, reveal]}
          key={JSON.stringify([at, tab])}
          data={data}
          ListHeaderComponent={summary?<ProjectSummary seed={summary}/>:undefined}
          keyExtractor={(item) => item.key}
          ListFooterComponent={available.hasOlder ? (
            <Button
              variant="plain"
              label={t('加载更早对话', 'Load older conversations')}
              busy={loadingOlder}
              onPress={() => loadOlder(() => mobile.loadAll(available.key))}
            />
          ) : undefined}
          accessibilityElementsHidden={picker}
          importantForAccessibility={picker ? 'no-hide-descendants' : 'auto'}
          refreshing={refreshing}
          onRefresh={refresh}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: panel ? 10 : 17,
            paddingTop: panel || compact || focusSearch ? 2 : 4,
            paddingBottom: panel || focusSearch ? 12 : 104,
          }}
          ListEmptyComponent={
            <View style={styles.center}>
              <MessageSquare size={30} color={c.sub} strokeWidth={1.65} />
              <Text style={{ fontSize: 16, color: c.sub }}>
                {term ? t('没有匹配结果', 'No matches')
                  : at.kind === 'project' ? t('这个项目还没有对话', 'No chats in this project yet')
                  : at.kind === 'set' ? t('这个集还没有对话', 'No chats in this set yet')
                  : tab === 'project' ? t('还没有项目', 'No projects yet')
                  : tab === 'set' ? t('还没有集', 'No sets yet')
                  : t('还没有对话', 'No conversations yet')}
              </Text>
              {available.writable && !term && (at.kind !== 'all' || tab === 'recent') && (
                <Button label={t('新建电脑对话', 'New desktop chat')} icon={SquarePen} onPress={compose} />
              )}
            </View>
          }
          renderItem={({ item }) => {
            if (item.type === 'folder') {
              const Glyph = item.at.kind === 'set' ? Layers : item.expanded ? FolderOpen : Folder
              const open = () => select(item.at)
              const unfold = item.expandable && !term
              const kind = item.at.kind === 'set' ? t('集', 'Set') : t('项目', 'Project')
              const toggleLabel = item.expanded ? t('收起', 'Collapse') : t('展开', 'Expand')
              const title = kind + ' · ' + item.group.name + ' · ' + item.count
              return (
                <View style={[row, { marginTop: 2 }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={unfold ? { expanded: item.expanded } : undefined}
                    accessibilityLabel={unfold ? toggleLabel + ' · ' + item.group.name : title}
                    onPress={unfold ? () => toggleRow(item.key) : open}
                    onLongPress={unfold ? open : undefined}
                    style={({ pressed }) => [row, {
                      flex: 1, gap: 9, minHeight: 46, paddingVertical: 6,
                      paddingLeft: 2, opacity: pressed ? 0.55 : 1,
                    }]}
                  >
                    <Glyph size={18} color={c.secondary} strokeWidth={1.8} />
                    <Text numberOfLines={1} ellipsizeMode="middle" style={{
                      flexShrink: 1, color: c.text, fontSize: panel ? 15 : 16, fontWeight: '600',
                    }}>
                      {item.group.name}
                    </Text>
                    {!item.expanded && <Text style={{ color: c.sub, fontSize: 13 }}>{item.count}</Text>}
                    {!unfold && <ChevronRight size={16} color={c.sub} />}
                  </Pressable>
                  {unfold && (
                    <Icon icon={ChevronRight} width={44} size={17} color={c.sub} label={title} onPress={open} />
                  )}
                </View>
              )
            }
            if (item.type === 'more') {
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: item.expanded }}
                  onPress={() => toggleRow(item.key)}
                  style={({ pressed }) => [row, { paddingLeft: 25, minHeight: 42, opacity: pressed ? 0.55 : 1 }]}
                >
                  <Text style={{ color: c.blue, fontSize: 13.5 }}>
                    {item.expanded ? t('收起更多对话', 'Show fewer chats') : t('显示其余 ' + item.count + ' 条对话', 'Show ' + item.count + ' more')}
                  </Text>
                </Pressable>
              )
            }
            const { thread, request } = item
            const selected = selectedId === thread.id
            const local = savedWork.get(thread.id)
            const tone = thread.status ? runTone(thread.status) : 'muted'
            const hint = request
              ? request.kind === 'input'
                ? t('等你回答', 'Reply needed')
                : t('待确认', 'Review')
              : local === 'review'
                ? t('待确认', 'Review')
                : thread.status && ['danger', 'accent'].includes(tone)
                  ? formatRunStatus(thread.status, zh)
                  : local === 'draft'
                    ? t('草稿', 'Draft')
                    : local === 'queued'
                      ? t('待发送', 'Queued')
                      : ''
            const color = request || local === 'review' ? c.warning : tone === 'danger' ? c.danger : c.blue
            const name = thread.title || t('新对话', 'New chat')
            const preview = sessionPreview(name, threadPreview(thread, request, term))
            // Keep folders dense like the desktop sidebar. Surface a second
            // line only for context in Recent, pending input or a search hit.
            const text = request || term ? preview || item.context : item.context
            const open = () => {
              feedback('select')
              go({
                hostId: available.key,
                conversationId: thread.id,
                phoneEnvironment: available.environmentId,
                phonePeer: available.hostKeyId,
                ...(request ? { interactionId: request.interactionId, runId: request.runId } : {}),
              })
            }
            const more = () => showMenu(available, thread, open, (id) => go(workspaceTarget(available, thread.id, id)))
            return (
              <View
                style={[
                  row,
                  {
                    paddingLeft: item.nested ? 0 : 4,
                    borderRadius: corners.inset,
                    backgroundColor: selected ? c.paper : 'transparent',
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={open}
                  onLongPress={more}
                  delayLongPress={380}
                  style={({ pressed }) => ({
                    opacity: pressed ? 0.6 : 1,
                    flex: 1,
                    minWidth: 0,
                    minHeight: item.nested ? 44 : 48,
                    justifyContent: 'center',
                    paddingVertical: compact || panel ? 6 : 8,
                    gap: 4,
                  })}
                >
                  <View style={[row, { gap: 6 }]}>
                    {(item.nested || request || local === 'review' || thread.pinned || thread.unread) && (
                      <View style={{ width: item.nested ? 21 : 16, alignItems: 'center' }}>
                        {request || local === 'review'
                          ? <CircleAlert size={15} color={color} />
                          : thread.pinned
                            ? <Pin size={14} color={thread.unread ? c.blue : c.sub} accessibilityLabel={t('已置顶', 'Pinned')} />
                            : <Circle size={thread.unread ? 7 : 6} fill={thread.unread ? c.blue : c.sub}
                                color={thread.unread ? c.blue : c.sub} opacity={thread.unread ? 1 : 0.44} />}
                      </View>
                    )}
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        fontSize: panel ? 14.5 : 15.5,
                        fontWeight: selected || thread.unread ? '600' : item.nested ? '400' : '500',
                        color: selected ? c.blue : c.text,
                      }}
                    >
                      {name}
                    </Text>
                    {(!!hint || !item.nested) && (
                      <Text numberOfLines={1} style={{ color: hint ? color : c.sub, fontSize: 12, maxWidth: '40%' }}>
                        {hint || stamp(thread.updatedAt)}
                      </Text>
                    )}
                  </View>
                  {!!text && (
                    <Text numberOfLines={1} style={{ fontSize: panel ? 12.5 : 13.5, lineHeight: panel ? 17 : 19, color: c.sub }}>
                      {text}
                    </Text>
                  )}
                </Pressable>
                <ComputerSessionMore title={name} onPress={more} />
              </View>
            )
          }}
        />
      )}
      {sessionMenu}
      {creating && (
        <NewWorkspaceSheet target={creating}
          host={samePlace(at, creating.at) ? host : undefined}
          close={() => newGroup(undefined)}
          created={(next) => {
            newGroup(undefined)
            closeSearch()
            remember(next)
          }}
        />
      )}
      {panel && !focusSearch && (
        <Pressable
          accessibilityRole="button"
          onPress={panel.back}
          style={({ pressed }) => [
            row,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderColor: c.line,
              marginHorizontal: 18,
              minHeight: 48,
              gap: 8,
              opacity: pressed ? 0.55 : 1,
            },
          ]}
        >
          <ArrowLeft size={17} color={c.secondary} />
          <Text style={{ fontSize: 14, color: c.secondary }}>{t('返回工作区', 'Back to workspace')}</Text>
        </Pressable>
      )}
    </View>
  )
}
const styles = StyleSheet.create({
  center: {
    flex: 1,
    paddingHorizontal: 22,
    paddingBottom: 90,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
})
