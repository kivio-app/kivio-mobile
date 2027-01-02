import { corners } from './corners'
import { usePrompt } from './prompts'
import { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  FlatList,
  Keyboard,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  CalendarClock,
  ChevronDown,
  Clock,
  History,
  MessageCircle,
  Pause,
  Play,
  Search,
  Square,
  Workflow,
} from 'lucide-react-native'
import { mobile, type Host, type Task } from '../core'
import { stage } from '../stage'
import { BottomSyncPill } from './chatLoading'
import { FocusablePressable as Pressable } from './gestures'
import { ReservePaneSwipe } from './paneGesture'
import {
  Button,
  Empty,
  Field,
  FilterPill,
  Header,
  ListPaneWidth,
  RevealMotion,
  Row,
  SearchToggle,
  Section,
  Segments,
  SurfaceCard,
  Txt,
  styles,
  touch,
  useKit,
  useReadingExtraPad,
  useRotation,
  useTabReselect,
  useWindowMetrics,
  type Translate,
} from './kit'
import {
  HostAction,
  Loading,
  RunStatus,
  join,
  stamp,
  useAction,
  useDirectory,
  useFlow,
  useLoad,
} from './flow'
import { BotFace, useRefresh } from './home'
import { Reply } from './reply'
import { useIsFocused } from '@react-navigation/native'
import { formatRunStatus, formatTrigger, needsAuth, runExcerpt, runOutcome, runTone } from './feed'
import { needsDeviceName } from './catalog'
import { dailyTime, matchesTerms, searchTerms } from './filters'
import { DirectoryList } from './directoryList'
import { useStabilizedConnections } from './useLocalStability'

export const trigger = (task: Task, zh: boolean) => formatTrigger(task.trigger, zh)

const TIMELESS_TRIGGER_RE = /^(?:trigger\.)?(?:manual|filewatch|file_watch|webhook|手动触发|文件变更)$/i

function displayTaskTimeZone(task: Pick<Task, 'trigger' | 'timeZone'>): string | undefined {
  const zone = task.timeZone?.trim()
  if (!zone) return undefined
  const rawTrigger = task.trigger.trim()
  if (TIMELESS_TRIGGER_RE.test(rawTrigger)) return undefined
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (local && zone === local) return undefined
  } catch {
    // Ignore environments without Intl timezone support
  }
  return zone
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function when(at: number, zone: string | undefined, t: Translate) {
  if (zone)
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(at)
      const pick = (type: string) => parts.find((p) => p.type === type)?.value || ''
      const year = Number(pick('year'))
      const month = Number(pick('month'))
      const day = Number(pick('day'))
      const hhmm = `${pick('hour')}:${pick('minute')}`
      const sameYear = year === new Date().getFullYear()
      const zhDate = sameYear ? `${month}/${day} ${hhmm}` : `${year}/${month}/${day} ${hhmm}`
      const enDate = sameYear
        ? `${EN_MONTHS[month - 1] || month} ${day}, ${hhmm}`
        : `${EN_MONTHS[month - 1] || month} ${day}, ${year} · ${hhmm}`
      const local = Intl.DateTimeFormat().resolvedOptions().timeZone
      const computer = join(t(zhDate, enDate), zone)
      return zone !== local ? [computer, join(stamp(at, true), local)].join('\n') : computer
    } catch {}
  return join(stamp(at, true), t('手机时间', 'Phone time'))
}

function ScheduleState({ enabled }: { enabled: boolean }) {
  const { c, t } = useKit()
  return (
    <View style={[styles.row, { gap: 5 }]}>
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: corners.pill,
          backgroundColor: enabled ? c.success : c.muted,
        }}
      />
      <Txt kind="meta" numberOfLines={1} style={{ fontWeight: '500', color: enabled ? c.success : c.muted }}>
        {enabled ? t('已启用', 'Enabled') : t('已暂停', 'Paused')}
      </Txt>
    </View>
  )
}

const TaskRow = memo(function TaskRow({
  host: h,
  task: x,
  history,
  compact,
  hostLabel,
  stale,
  selected,
  onOpenTask,
}: {
  host: Host
  task: Task
  history: boolean
  compact: boolean
  hostLabel?: string
  stale?: string
  selected?: boolean
  onOpenTask: (hostKey: string, id: string, kind: Task['kind']) => void
}) {
  const { c, t, zh } = useKit()
  const status = x.status || x.lastRunStatus
  const last = x.lastRunAt ? stamp(x.lastRunAt, true) : undefined
  const visibleZone = displayTaskTimeZone(x)
  const schedule = join(trigger(x, zh), visibleZone)
  const details = history
    ? join(last, hostLabel)
    : join(compact ? trigger(x, zh) : schedule, hostLabel)

  // Single priority status badge so right column never stacks two clashing colored labels.
  const isLive = !!x.status && (runTone(x.status) === 'accent' || x.status === 'running')
  const failed = !!status && runTone(status) === 'danger'
  const statusBadge = history ? (
    status ? (
      <RunStatus value={status} />
    ) : undefined
  ) : isLive ? (
    <RunStatus value={x.status!} />
  ) : !x.enabled ? (
    <ScheduleState enabled={false} />
  ) : failed ? (
    <RunStatus value={status!} />
  ) : status && runTone(status) === 'success' ? (
    <RunStatus value={status} />
  ) : (
    <ScheduleState enabled={x.enabled} />
  )
  const handlePress = useCallback(
    () => onOpenTask(h.key, x.id, x.kind),
    [onOpenTask, h.key, x.id, x.kind],
  )

  return (
    <Row
      title={x.name}
      titleLines={2}
      context={stale}
      selected={selected}
      icon={x.kind === 'schedule' ? CalendarClock : Workflow}
      iconColor={x.enabled ? c.secondary : c.muted}
      subtitle={details}
      preview={!history && last ? t('上次运行 ', 'Last run ') + last : undefined}
      previewLines={1}
      accessibilityLabel={join(
        x.name,
        h.label,
        schedule,
        last,
        x.enabled ? t('已启用', 'Enabled') : t('已暂停', 'Paused'),
        status && formatRunStatus(status, zh),
        stale,
      )}
      right={statusBadge}
      onPress={handlePress}
    />
  )
})

export function Tasks({ history = false, fromPhone = false }: { history?: boolean; fromPhone?:boolean }) {
  const { hosts } = useDirectory()
  const conn = useStabilizedConnections(hosts)
  const { t, settings, change } = useKit()
  const { open, back, selection, tab } = useFlow()
  const refresh = useRefresh()
  const { fontScale, width } = useWindowMetrics()
  const compact = (useContext(ListPaneWidth) ?? width) / fontScale < 350
  const [q, set] = useState<string | null>(null)
  useTabReselect(history ? '' : 'Tasks', () => {
    if (!history && q !== null) {
      Keyboard.dismiss()
      set(null)
    }
  })
  const deferred = useDeferredValue(q?.trim())
  const query = q === null ? '' : deferred || ''
  const scheduled = settings.taskTab === 0
  const multi = hosts.length > 1
  const { rows, alternatives } = useMemo(() => {
    const terms = searchTerms(query)
    let alternatives = 0
    const items = hosts
      .filter((h) => !needsAuth(h))
      .flatMap((h) =>
        h.tasks
          .filter((task) => {
            if (history && !task.lastRunAt && !task.status && !task.lastRunStatus) return false
            const visible = history || task.kind === (scheduled ? 'schedule' : 'automation')
            if (!terms.length) return visible
            if (
              !matchesTerms(
                terms,
                task.name,
                task.trigger,
                trigger(task, false),
                trigger(task, true),
                task.timeZone,
                h.label,
                task.status,
                task.lastRunStatus,
                formatRunStatus(task.status || '', true),
                formatRunStatus(task.lastRunStatus || '', true),
                task.enabled ? '已启用 enabled' : '已暂停 paused',
              )
            )
              return false
            if (!visible) alternatives++
            return visible
          })
          .map((task) => ({ h, task })),
      )
    if (history) items.sort((a, b) => (b.task.lastRunAt || 0) - (a.task.lastRunAt || 0))
    return { rows: items, alternatives }
  }, [hosts, history, query, scheduled])

  const handleOpenTask = useCallback(
    (hostKey: string, id: string, kind: Task['kind']) => {
      open({ name: 'task', hostId: hostKey, id, kind })
    },
    [open],
  )
  const keyExtractor = useCallback(
    ({ h, task }: { h: Host; task: Task }) => JSON.stringify([h.environmentId, task.kind, task.id]),
    [],
  )
  const listEmpty = useMemo(
    () => (
      <Empty
        icon={query ? Search : history ? History : scheduled ? CalendarClock : Workflow}
        title={
          query
            ? t('没有匹配结果', 'No matches')
            : !hosts.length
              ? t('尚未连接电脑', 'No computers yet')
              : history
                ? t('暂无运行记录', 'No runs yet')
                : scheduled
                  ? t('暂无定时任务', 'No schedules yet')
                  : t('暂无自动化', 'No automations yet')
        }
        body={
          query && !alternatives
            ? t('试试电脑名、触发时间或任务状态。', 'Try a computer, trigger time or task status.')
            : query || !hosts.length || history
              ? undefined
              : scheduled
                ? t(
                    '在电脑上添加定时任务，然后下拉刷新。',
                    'Add a schedule on your computer, then pull to refresh.',
                  )
                : t(
                    '在电脑上创建自动化，然后下拉刷新。',
                    'Create an automation on your computer, then pull to refresh.',
                  )
        }
      >
        {!!alternatives && (
          <Button
            variant="secondary"
            label={
              scheduled
                ? t(
                    '查看自动化 · ' + alternatives + ' 条',
                    'Show automations · ' + alternatives,
                  )
                : t(
                    '查看定时任务 · ' + alternatives + ' 条',
                    'Show schedules · ' + alternatives,
                  )
            }
            onPress={() => change({ taskTab: scheduled ? 1 : 0 })}
          />
        )}
        {query ? (
          <Button variant="plain" label={t('清空搜索', 'Clear search')} onPress={() => set('')} />
        ) : !hosts.length ? (
          <Button label={t('到首页连接', 'Connect from Home')} onPress={() => tab('Home')} />
        ) : null}
      </Empty>
    ),
    [query, history, scheduled, hosts.length, alternatives, t, change, tab],
  )
  const renderTaskItem = useCallback(
    ({ item: { h, task: x } }: { item: { h: Host; task: Task } }) => {
      const duplicate = needsDeviceName(h, hosts, (other) =>
        other.tasks.some((task) => task.kind === x.kind && task.name === x.name),
      )
      const hostLabel = (duplicate || multi) ? h.label : undefined
      const selected =
        (selection?.name === 'task' &&
          selection.hostId === h.key &&
          selection.kind === x.kind &&
          selection.id === x.id) ||
        undefined
      return (
        <TaskRow
          host={h}
          task={x}
          history={history}
          compact={compact}
          hostLabel={hostLabel}
          stale={conn.quietFreshness(h, t) || undefined}
          selected={selected}
          onOpenTask={handleOpenTask}
        />
      )
    },
    [hosts, multi, selection, history, compact, conn, t, handleOpenTask],
  )

  return (
    <>
      <Header
        title={history ? t('最近运行', 'Recent runs') : fromPhone?t('电脑任务','Desktop tasks'):t('任务', 'Tasks')}
        onBack={history || fromPhone ? back : undefined}
        search={{
          value: q,
          onChange: set,
          placeholder: t('搜索任务、电脑或时间', 'Find a task, computer or time'),
        }}
        right={
          <View style={[styles.row, { gap: 6 }]}>
            {!history && (
              <FilterPill
                icon={History}
                chevron={false}
                label={t('运行记录', 'History')}
                onPress={() => open({ name: 'runs' })}
              />
            )}
            <SearchToggle value={q} change={set} />
          </View>
        }
      />
      {!history && (
        <Segments
          items={[t('定时任务', 'Schedules'), t('自动化', 'Automations')]}
          index={settings.taskTab}
          onChange={(i) => change({ taskTab: i === 0 ? 0 : 1 })}
        />
      )}
      <DirectoryList
        reselectTab={history ? undefined : 'Tasks'}
        section={history ? 2 : settings.taskTab}
        filter={query}
        data={rows}
        refreshControl={refresh}
        keyExtractor={keyExtractor}
        ListEmptyComponent={listEmpty}
        renderItem={renderTaskItem}
      />
      <BottomSyncPill visible={conn.anySyncBar} aboveDock={!history} />
    </>
  )
}

export function TaskDetails({
  host,
  id,
  kind,
  runId,
}: {
  host: Host
  id: string
  kind: Task['kind']
  runId?: string
}) {
  const { back } = useFlow()
  const { t } = useKit()
  const task = host.tasks.find((x) => x.id === id && x.kind === kind)
  if (!task)
    return (
      <>
        <Header title={t('任务', 'Task')} onBack={back} />
        <Empty title={t('未找到原任务', 'Original task unavailable')} />
      </>
    )
  const key = JSON.stringify([host.key, kind, id, runId])
  return runId ? (
    <Run key={key} host={host} task={task} runId={runId} />
  ) : (
    <Plan key={key} host={host} task={task} />
  )
}

const clockText = ({ hour, minute }: NonNullable<Task['daily']>) =>
  [hour, minute].map((n) => String(n).padStart(2, '0')).join(':')

function MinuteStops({
  time,
  setTime,
  disabled,
}: {
  time: NonNullable<Task['daily']>
  setTime: (v: string) => void
  disabled: boolean
}) {
  const { c, feedback, reduceMotion } = useKit()
  const { fontScale } = useWindowMetrics()
  const step = Math.ceil(64 * fontScale)
  const reserveSwipe = useContext(ReservePaneSwipe)
  const row = useRef<React.ElementRef<typeof ScrollView>>(null)
  const offset = Math.max(0, Math.floor(time.minute / 5) - 1) * step
  useEffect(() => {
    row.current?.scrollTo({ x: offset, animated: !reduceMotion })
  }, [offset, reduceMotion])
  return (
    <ScrollView
      horizontal
      onTouchStart={reserveSwipe}
      showsHorizontalScrollIndicator={false}
      directionalLockEnabled
      keyboardShouldPersistTaps="handled"
      snapToInterval={step}
      decelerationRate="fast"
      ref={row}
      contentContainerStyle={{ gap: 6 }}
    >
      {Array.from({ length: 12 }, (_, i) => {
        const minute = i * 5
        const value = clockText({ ...time, minute })
        const selected = minute === time.minute
        return (
          <Pressable
            key={minute}
            accessibilityRole="button"
            accessibilityLabel={value}
            accessibilityState={{ selected, disabled }}
            hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
            disabled={disabled}
            onPress={() => {
              if (!selected) feedback('select')
              setTime(value)
            }}
            style={({ pressed }) => [
              styles.centered,
              {
                minHeight: touch - 8,
                paddingHorizontal: 14,
                borderRadius: corners.pill,
                borderCurve: 'continuous',
                backgroundColor: selected ? c.prominent : c.surface,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: selected ? c.prominent : c.border,
                opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
                transform: pressed && !disabled ? [{ scale: 0.96 }] : undefined,
              },
            ]}
          >
            <Txt
              kind="mono"
              style={{
                fontSize: 13,
                fontWeight: selected ? '600' : '500',
                color: selected ? c.onProminent : c.text,
                fontVariant: ['tabular-nums'],
              }}
            >
              {value}
            </Txt>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

function Plan({ host: h, task: x }: { host: Host; task: Task }) {
  const { back, open, isVisible } = useFlow()
  const { t, c, zh, notice, feedback, reduceMotion } = useKit()
  const ask = usePrompt()
  const hostList = useMemo(() => [h], [h])
  const conn = useStabilizedConnections(hostList)
  const focused = useIsFocused()
  const { fontScale } = useWindowMetrics()
  const extraPad = useReadingExtraPad()
  const actionSlot = {
    flexGrow: 1,
    flexBasis: Math.ceil(60 + (zh ? 90 : 106) * fontScale),
    maxWidth: '100%' as const,
  }
  const list = useLoad(
    () => mobile.runs(h.key, x),
    [h.key, x.kind, x.id, x.lastRunAt, x.status, x.lastRunStatus],
    focused && h.status === 'online',
  )
  const { run, busy } = useAction()
  const [editing, edit] = useState<Task['daily']>()
  const [time, setTime] = useState('')
  const [blurred, blur] = useState(false)
  const nextTime = dailyTime(time)
  useEffect(() => {
    if (!x.daily) edit(undefined)
  }, [x.daily])
  const changed = editing && (editing.hour !== x.daily?.hour || editing.minute !== x.daily?.minute)
  const unchanged = nextTime && nextTime.hour === editing?.hour && nextTime.minute === editing.minute
  const canCancel =
    !!x.runId && (x.kind === 'schedule' || h.capabilities.conditionalAutomationCancel === true)
  const conversation = h.threads.find((thread) => thread.id === x.conversationId)
  const unresolved = h.deliveries.some(
    (d) =>
      d.conversationId === x.id &&
      d.command.startsWith(x.kind === 'schedule' ? 'scheduled_task_' : 'automation_') &&
      ['unknown', 'sending'].includes(d.state),
  )
  const action = (op: Parameters<typeof mobile.control>[2]) =>
    run(async () => {
      await mobile.control(h.key, x, op)
      if (typeof op === 'object') edit(undefined)
      if (isVisible()) {
        feedback('confirm')
        if (op === 'run')
          notice(t('已提交运行请求，可在运行记录中查看。', 'Run requested. Check run history for progress.'))
        if (op === 'cancel') notice(t('已提交停止请求。', 'Stop requested.'))
        if (typeof op === 'object') notice(t('执行时间已保存。', 'Run time saved.'))
      }
      list.reload()
    })

  const hasMetaCard =
    (x.enabled && !!x.nextRunAt) || !!x.lastRunAt || !!x.status || !!x.error
  const insets = useSafeAreaInsets()

  return (
    <>
      <Header
        title={x.name}
        subtitle={join(h.label, conn.quietFreshness(h, t))}
        onBack={back}
        right={<HostAction host={h} />}
      />
      <BottomSyncPill visible={conn.anySyncBar} />
      <FlatList
        data={list.data || []}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 28 + insets.bottom, paddingHorizontal: extraPad }}
        keyExtractor={(it) => it.id}
        refreshControl={
          <RefreshControl
            colors={[c.accent]}
            tintColor={c.accent}
            refreshing={list.busy}
            onRefresh={list.reload}
          />
        }
        ListHeaderComponent={
          <>
            <Row
              icon={x.kind === 'schedule' ? CalendarClock : Workflow}
              iconColor={x.enabled ? c.secondary : c.muted}
              title={trigger(x, zh) || t('自动化', 'Automation')}
              subtitle={displayTaskTimeZone(x)}
              right={<ScheduleState enabled={x.enabled} />}
            />
            <View style={styles.pad}>
              {hasMetaCard && (
                <SurfaceCard style={{ padding: 14, gap: 12 }}>
                  {x.enabled && !!x.nextRunAt && (
                    <View style={{ gap: 3 }}>
                      <Txt kind="meta">{t('下次执行', 'Next run')}</Txt>
                      <Txt style={{ fontWeight: '500' }}>{when(x.nextRunAt, x.timeZone, t)}</Txt>
                    </View>
                  )}
                  {!!x.lastRunAt && (
                    <View style={{ gap: 3 }}>
                      <View style={[styles.row, { justifyContent: 'space-between' }]}>
                        <Txt kind="meta">{t('上次执行', 'Last run')}</Txt>
                        {!!x.lastRunStatus && x.lastRunStatus !== x.status && (
                          <RunStatus value={x.lastRunStatus} />
                        )}
                      </View>
                      <Txt>{when(x.lastRunAt, x.timeZone, t)}</Txt>
                    </View>
                  )}
                  {!!x.status && (
                    <View style={[styles.row, { justifyContent: 'space-between' }]}>
                      <Txt kind="meta">
                        {h.status === 'online' ? t('当前执行', 'Current run') : t('上次同步', 'Last synced')}
                      </Txt>
                      <RunStatus value={x.status} />
                    </View>
                  )}
                  {!!x.error && (
                    <Txt selectable style={{ color: c.danger }}>
                      {x.error}
                    </Txt>
                  )}
                </SurfaceCard>
              )}

              {stage >= 2 && h.writable && (
                <>
                  <View style={styles.wrap}>
                    <View style={actionSlot}>
                      <Button
                        variant="secondary"
                        icon={x.enabled ? Pause : Play}
                        disabled={busy || unresolved || !!editing}
                        label={x.enabled ? t('暂停计划', 'Pause') : t('恢复计划', 'Enable')}
                        onPress={() => action(x.enabled ? 'disable' : 'enable')}
                      />
                    </View>
                    <View style={actionSlot}>
                      <Button
                        icon={Play}
                        variant={editing ? 'secondary' : 'primary'}
                        disabled={busy || unresolved || !!editing}
                        label={t('运行一次', 'Run once')}
                        onPress={() => action('run')}
                      />
                    </View>
                  </View>
                  {x.status === 'running' &&
                    x.kind === 'automation' &&
                    h.full &&
                    h.capabilities.conditionalAutomationCancel !== true && (
                      <Txt kind="meta">
                        {t(
                          '按轮次停止自动化需要更新电脑端。',
                          'Update the Host to stop a specific automation run.',
                        )}
                      </Txt>
                    )}
                  {(canCancel || x.daily) && (
                    <View style={styles.wrap}>
                      {canCancel && (
                        <View style={actionSlot}>
                          <Button
                            variant="danger"
                            icon={Square}
                            disabled={busy || unresolved}
                            label={t('停止本次运行', 'Stop this run')}
                            onPress={() =>
                              ask(
                                t('停止本次运行？', 'Stop this run?'),
                                join(
                                  h.label,
                                  x.name,
                                  t('已经完成的操作不会撤回。', 'Completed actions will remain in effect.'),
                                ),
                                [
                                  { text: t('继续运行', 'Keep running'), style: 'cancel' },
                                  {
                                    text: t('停止', 'Stop'),
                                    style: 'destructive',
                                    onPress: () => {
                                      if (isVisible()) action('cancel')
                                    },
                                  },
                                ],
                              )
                            }
                          />
                        </View>
                      )}
                      {x.daily && (
                        <View style={actionSlot}>
                          <Button
                            variant="plain"
                            icon={Clock}
                            disabled={busy}
                            label={editing ? t('取消修改', 'Cancel edit') : t('修改时间', 'Edit time')}
                            onPress={() => {
                              feedback('select')
                              setTime(clockText(x.daily!))
                              blur(false)
                              edit(editing ? undefined : x.daily)
                            }}
                          />
                        </View>
                      )}
                    </View>
                  )}
                  {unresolved && (
                    <Button
                      label={t('核对执行状态', 'Check command status')}
                      variant="secondary"
                      onPress={() => run(() => mobile.reconcile(h.key))}
                    />
                  )}
                  {editing && x.daily && (
                    <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
                      <SurfaceCard style={{ padding: 14, gap: 12 }}>
                      <Field
                        label={t('电脑时间 · 24 小时制', 'Computer time · 24h')}
                        value={time}
                        editable={!busy}
                        onChangeText={setTime}
                        onBlur={() => blur(true)}
                        keyboardType="numbers-and-punctuation"
                        autoCorrect={false}
                        returnKeyType="done"
                        placeholder="08:30"
                      />
                      {changed ? (
                        <Txt kind="meta" style={{ color: c.danger }}>
                          {t(
                            '电脑上的时间已经变更，请取消后重新编辑。',
                            'Time changed on the computer. Cancel and edit again.',
                          )}
                        </Txt>
                      ) : nextTime ? (
                        <Txt kind="meta" style={{ color: c.success }}>
                          {join(t('每天', 'Daily'), clockText(nextTime), x.timeZone)}
                        </Txt>
                      ) : blurred ? (
                        <Txt kind="meta" style={{ color: c.danger }}>
                          {t(
                            '请按 08:30 或 830 这样的格式输入时间。',
                            'Enter a 24-hour time such as 08:30 or 830.',
                          )}
                        </Txt>
                      ) : null}
                      {!changed && nextTime && (
                        <MinuteStops time={nextTime} setTime={setTime} disabled={busy} />
                      )}
                      <Button
                        label={t('保存时间', 'Save time')}
                        busy={busy}
                        disabled={unresolved || changed || unchanged || !nextTime}
                        onPress={() => {
                          if (nextTime && !changed && !unchanged) action(nextTime)
                        }}
                      />
                      </SurfaceCard>
                    </RevealMotion>
                  )}
                </>
              )}
            </View>
            {x.conversationId && (() => {
              const linkedBot = h.bots.find(
                (b) => b.homeConversationId === x.conversationId || (conversation?.botId && b.id === conversation.botId),
              )
              return (
                <Row
                  icon={linkedBot ? undefined : MessageCircle}
                  leading={linkedBot ? <BotFace bot={linkedBot} size={20} /> : undefined}
                  leadingWidth={linkedBot ? 24 : undefined}
                  title={t('绑定对话', 'Linked conversation')}
                  subtitle={conversation?.title || linkedBot?.name}
                  onIntent={() => mobile.prefetch(h.key, x.conversationId!)}
                  onPress={() => open({ name: 'chat', hostId: h.key, conversationId: x.conversationId! })}
                />
              )
            })()}
            <Section title={t('运行记录', 'Run history')} />
            <Loading state={list} />
          </>
        }
        ListEmptyComponent={
          !list.busy && !list.failure ? (
            <Empty
              icon={History}
              title={
                h.status === 'online'
                  ? t('暂无运行', 'No runs yet')
                  : t('连接电脑后查看运行记录', 'Reconnect to view runs')
              }
            />
          ) : undefined
        }
        renderItem={({ item: r }) => {
          const excerpt = runExcerpt(r, fontScale > 1.25)
          const source = formatTrigger(r.trigger, zh)
          return (
            <Row
              icon={Clock}
              title={stamp(r.startedAt, true) || source || t('运行记录', 'Run')}
              subtitle={excerpt || (r.startedAt ? source : undefined)}
              right={<RunStatus value={r.status} />}
              onPress={() => open({ name: 'task', hostId: h.key, id: x.id, kind: x.kind, runId: r.id })}
            />
          )
        }}
      />
    </>
  )
}

function Run({ host: h, task: x, runId }: { host: Host; task: Task; runId: string }) {
  const { back, open } = useFlow()
  const { t, c, zh, feedback, reduceMotion } = useKit()
  const hostList = useMemo(() => [h], [h])
  const conn = useStabilizedConnections(hostList)
  const focused = useIsFocused()
  const [expanded, expand] = useState(false)
  const detailsChevron = useRotation(expanded, reduceMotion, '0deg', '180deg')
  const state = useLoad(
    () => mobile.runDetail(h.key, x, runId),
    [h.key, x.kind, x.id, runId, x.status, x.lastRunAt, x.lastRunStatus],
    focused && h.status === 'online',
  )
  const r = state.data
  const outcome = r && runOutcome(r)
  const cid = r?.conversationId || x.conversationId
  const steps = r?.steps || []
  const triggerLabel = r && formatTrigger(r.trigger, zh)
  const extraPad = useReadingExtraPad()
  return (
    <>
      <Header
        title={x.name}
        subtitle={join(h.label, conn.quietFreshness(h, t))}
        onBack={back}
        right={<HostAction host={h} />}
      />
      <BottomSyncPill visible={conn.anySyncBar} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20 + extraPad, paddingVertical: 16, gap: 16 }}
        refreshControl={
          <RefreshControl
            colors={[c.accent]}
            tintColor={c.accent}
            refreshing={state.busy}
            onRefresh={state.reload}
          />
        }
      >
        <Loading state={state} />
        {r && outcome ? (
          <>
            <SurfaceCard style={{ padding: 16, gap: 10 }}>
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                <Txt kind="title" accessibilityRole="header">
                  {t('运行结果', 'Result')}
                </Txt>
                <RunStatus value={r.status} />
              </View>
              {!!outcome.error && (
                <View
                  style={{
                    backgroundColor: c.dangerSoft,
                    borderRadius: corners.inset,
                    padding: 10,
                  }}
                >
                  <Txt
                    selectable
                    kind="mono"
                    style={{
                      color: runTone(r.status) === 'danger' || outcome.failures ? c.danger : c.secondary,
                    }}
                  >
                    {outcome.error}
                  </Txt>
                </View>
              )}
              {!!outcome.output && outcome.output !== outcome.error && (
                <View
                  style={{
                    backgroundColor: c.surface,
                    borderRadius: corners.inset,
                    borderCurve: 'continuous',
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                    padding: 12,
                  }}
                >
                  <Reply body={outcome.output} streaming={false} />
                </View>
              )}
              {outcome.failures > 0 && (
                <Txt kind="meta" style={{ color: c.danger }}>
                  {t(
                    outcome.failures + ' 个步骤失败',
                    outcome.failures === 1 ? '1 step failed' : outcome.failures + ' steps failed',
                  )}
                </Txt>
              )}
            </SurfaceCard>

            {!!cid && (
              <Button
                icon={MessageCircle}
                label={t('查看原对话', 'Open original conversation')}
                onPress={() =>
                  open({ name: 'chat', hostId: h.key, conversationId: cid, messageId: r.messageId })
                }
              />
            )}

            <SurfaceCard style={{ padding: 14, gap: 12 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => {
                  feedback('select')
                  expand(!expanded)
                }}
                style={({ pressed }) => [
                  styles.row,
                  styles.centered,
                  {
                    minHeight: touch,
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    gap: 8,
                    borderRadius: corners.field,
                    borderCurve: 'continuous',
                    backgroundColor: pressed ? c.hover : c.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                    transform: pressed && !reduceMotion ? [{ scale: 0.97 }] : undefined,
                  },
                ]}
              >
                <Animated.View style={detailsChevron}>
                  <ChevronDown size={16} strokeWidth={1.85} color={c.text} />
                </Animated.View>
                <Txt kind="label" numberOfLines={1} ellipsizeMode="tail" style={{ color: c.text, fontWeight: '500', flexShrink: 1, minWidth: 0 }}>
                  {join(
                    t('执行详情', 'Run details'),
                    steps.length &&
                      t(steps.length + ' 步', steps.length === 1 ? '1 step' : steps.length + ' steps'),
                  )}
                </Txt>
              </Pressable>
              {expanded && (
                <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
                  <View style={{ gap: 12 }}>
                  {!!triggerLabel && (
                    <View style={{ gap: 2 }}>
                      <Txt kind="meta">{t('触发方式', 'Trigger')}</Txt>
                      <Txt selectable>{triggerLabel}</Txt>
                    </View>
                  )}
                  {!!r.startedAt && (
                    <View style={{ gap: 2 }}>
                      <Txt kind="meta">{t('开始时间', 'Started')}</Txt>
                      <Txt>{when(r.startedAt, x.timeZone, t)}</Txt>
                    </View>
                  )}
                  {!!r.finishedAt && (
                    <View style={{ gap: 2 }}>
                      <Txt kind="meta">{t('结束时间', 'Finished')}</Txt>
                      <Txt>{when(r.finishedAt, x.timeZone, t)}</Txt>
                    </View>
                  )}
                  {steps.map((step, i) => (
                    <View
                      key={i}
                      style={{
                        borderStartWidth: 2,
                        borderColor: runTone(step.status) === 'danger' ? c.danger : c.border,
                        paddingStart: 12,
                        gap: 6,
                      }}
                    >
                      <View style={[styles.row, { justifyContent: 'space-between' }]}>
                        <Txt kind="label" selectable style={{ flex: 1 }}>
                          {step.name === 'Precheck' ? t('预检', 'Precheck') : step.name}
                        </Txt>
                        <RunStatus value={step.status} />
                      </View>
                      {!!step.error && (
                        <Txt
                          selectable
                          kind="mono"
                          style={{ color: runTone(step.status) === 'danger' ? c.danger : c.secondary }}
                        >
                          {step.error}
                        </Txt>
                      )}
                      {!!step.output && (
                        <View
                          style={{
                            backgroundColor: c.surface,
                            borderRadius: corners.inset,
                            borderCurve: 'continuous',
                            borderWidth: StyleSheet.hairlineWidth,
                            borderColor: c.border,
                            padding: 10,
                          }}
                        >
                          <Reply body={step.output} streaming={false} />
                        </View>
                      )}
                      {!!step.handoff && (
                        <Txt kind="meta">
                          {join(t('移交', 'Handoff'), formatRunStatus(step.handoff, zh))}
                        </Txt>
                      )}
                    </View>
                  ))}
                  </View>
                </RevealMotion>
              )}
            </SurfaceCard>
          </>
        ) : h.status !== 'online' ? (
          <Empty title={t('连接电脑后查看详情', 'Reconnect to view the run')} />
        ) : null}
      </ScrollView>
    </>
  )
}
