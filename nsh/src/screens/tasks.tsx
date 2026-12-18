import { Clipboard, Scroll, View, cleanup, computed, effect, signal } from 'nsh'
import {
  Badge,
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
  SurfaceCard,
  Toggle,
  ToggleRow,
  TopSyncBar,
  Txt,
  useKivioKit,
  useReadingExtraPad,
} from '../../packages/kivio-ui'
import { hosts, mobile } from '../core/mobile'
import type { Host, Task, TaskRun } from '../core/types'
import {
  allHostEnvIds,
  formatHostError,
  formatTimestamp,
  formatTriggerLabel,
  joinMeta,
  useAppNav,
} from './navContext'

type TaskKindFilter = 'all' | 'schedule' | 'automation'

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function formatZoneTime(
  ts: number | undefined,
  timeZone: string | undefined,
  zh: boolean,
): string {
  if (!ts || !Number.isFinite(ts)) return ''
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(ts)
      const pick = (type: string) => parts.find((part) => part.type === type)?.value || ''
      const year = Number(pick('year'))
      const month = Number(pick('month'))
      const day = Number(pick('day'))
      const hhmm = `${pick('hour')}:${pick('minute')}`
      const sameYear = year === new Date().getFullYear()
      const dateStr = zh
        ? sameYear
          ? `${month}/${day} ${hhmm}`
          : `${year}/${month}/${day} ${hhmm}`
        : sameYear
          ? `${EN_MONTHS[month - 1] ?? month} ${day}, ${hhmm}`
          : `${EN_MONTHS[month - 1] ?? month} ${day}, ${year} ${hhmm}`
      const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const hostLine = joinMeta(dateStr, timeZone)
      if (localZone && localZone !== timeZone) {
        return `${hostLine}\n${joinMeta(formatTimestamp(ts, zh), localZone)}`
      }
      return hostLine
    } catch {
      // fallback below
    }
  }
  return formatTimestamp(ts, zh)
}

function formatRunDuration(run: TaskRun): string | undefined {
  if (!run.startedAt || !run.finishedAt || run.finishedAt < run.startedAt) return undefined
  const sec = Math.max(0, Math.round((run.finishedAt - run.startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  return `${min}m ${sec % 60}s`
}

function parseDailyInput(raw: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/.exec(raw.trim())
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return { hour, minute }
}

function formatDailyTime(daily?: { hour: number; minute: number }): string {
  if (!daily) return '09:00'
  return `${String(daily.hour).padStart(2, '0')}:${String(daily.minute).padStart(2, '0')}`
}

// ─── TasksScreen ──────────────────────────────────────────────────────────────

interface TaskEntry {
  key: string
  host: Host
  task: Task
}

export function TasksScreen() {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const searchQuery = signal<string | null>(null)
  const kindFilter = signal<TaskKindFilter>('all')
  const hostFilter = signal<string | null>(null)
  const refreshing = signal(false)
  const togglingKey = signal<string | null>(null)

  const allHosts = computed(() => hosts())
  const multiHost = computed(() => allHosts().length > 1)
  const envIds = computed(() => allHostEnvIds(allHosts()))

  const filteredHosts = computed(() =>
    hostFilter() ? allHosts().filter((h) => h.key === hostFilter()) : allHosts(),
  )

  const allEntries = computed<TaskEntry[]>(() => {
    const out: TaskEntry[] = []
    for (const host of filteredHosts()) {
      for (const task of host.tasks) {
        out.push({ key: `${host.key}:${task.kind}:${task.id}`, host, task })
      }
    }
    return out.sort((a, b) => {
      const aRunning = Boolean(a.task.runId || a.task.status === 'running')
      const bRunning = Boolean(b.task.runId || b.task.status === 'running')
      if (aRunning !== bRunning) return aRunning ? -1 : 1
      if (a.task.enabled !== b.task.enabled) return a.task.enabled ? -1 : 1
      return (a.task.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.task.nextRunAt ?? Number.MAX_SAFE_INTEGER)
    })
  })

  const visibleEntries = computed(() => {
    const kind = kindFilter()
    const q = (searchQuery() ?? '').trim().toLowerCase()
    return allEntries().filter(({ host, task }) => {
      if (kind !== 'all' && task.kind !== kind) return false
      if (!q) return true
      const hay = `${task.name} ${task.trigger} ${task.lastRunStatus ?? ''} ${host.label}`.toLowerCase()
      return hay.includes(q)
    })
  })

  const scheduleCount = computed(() => allEntries().filter((e) => e.task.kind === 'schedule').length)
  const automationCount = computed(() => allEntries().filter((e) => e.task.kind === 'automation').length)

  const handleToggle = async (entry: TaskEntry, enabled: boolean) => {
    togglingKey.set(entry.key)
    try {
      await mobile.control(entry.host.key, entry.task, enabled ? 'enable' : 'disable')
      kit.feedback('confirm')
      kit.notice(
        enabled ? kit.t('已启用任务', 'Task enabled') : kit.t('已暂停任务', 'Task paused'),
        'success',
      )
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      if (togglingKey() === entry.key) togglingKey.set(null)
    }
  }

  return (
    <View testID="tasks-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={kit.t('任务', 'Tasks')}
        subtitle={
          allEntries().length > 0
            ? kit.t(`${allEntries().length} 个定时与自动化`, `${allEntries().length} schedules & automations`)
            : undefined
        }
        search={{
          value: searchQuery(),
          onChange: (v) => searchQuery.set(v),
          placeholder: kit.t('搜索任务名称或触发条件…', 'Search schedules or automations…'),
        }}
        right={
          <HeaderActionPill>
            <IconButton
              testID="tasks-search-btn"
              icon="search"
              label={kit.t('搜索任务', 'Search tasks')}
              compact
              onPress={() => searchQuery.set('')}
            />
            <IconButton
              testID="tasks-refresh-btn"
              icon="refresh"
              label={kit.t('刷新任务', 'Refresh tasks')}
              compact
              busy={refreshing()}
              onPress={async () => {
                refreshing.set(true)
                try {
                  await mobile.refresh()
                } catch (err) {
                  kit.notice(formatHostError(err, kit.t), 'warning')
                } finally {
                  refreshing.set(false)
                }
              }}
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
        {/* Filter Pills */}
        <Scroll
          horizontal
          contentStyle={{
            paddingHorizontal: 20,
            paddingTop: 8,
            paddingBottom: 6,
            gap: 8,
            flexDirection: 'row',
          }}
        >
          <FilterPill
            testID="tasks-filter-all"
            label={kit.t('全部', 'All')}
            count={allEntries().length}
            active={kindFilter() === 'all'}
            onPress={() => kindFilter.set('all')}
          />
          <FilterPill
            testID="tasks-filter-schedule"
            icon="calendar"
            label={kit.t('定时任务', 'Schedules')}
            count={scheduleCount()}
            active={kindFilter() === 'schedule'}
            onPress={() => kindFilter.set('schedule')}
          />
          <FilterPill
            testID="tasks-filter-automation"
            icon="spark"
            label={kit.t('自动化', 'Automations')}
            count={automationCount()}
            active={kindFilter() === 'automation'}
            onPress={() => kindFilter.set('automation')}
          />
          <If when={multiHost()}>
            <Each of={allHosts()} key={(h) => h.key}>
              {(h) => (
                <FilterPill
                  label={h().label}
                  active={hostFilter() === h().key}
                  onPress={() => hostFilter.set(hostFilter() === h().key ? null : h().key)}
                />
              )}
            </Each>
          </If>
        </Scroll>

        <If
          when={visibleEntries().length > 0}
          else={
            <EmptyState
              icon="tasks"
              title={
                searchQuery()
                  ? kit.t('没有找到匹配的任务', 'No matching tasks')
                  : kit.t('暂无定时任务或自动化', 'No tasks yet')
              }
              body={kit.t(
                '在电脑端 Kivio 创建定时任务或自动化流程后，可在这里随时启停、手动运行并查看执行历史。',
                'Schedules and automations created on Desktop Kivio appear here for monitoring and control.',
              )}
            />
          }
        >
          <View style={{ paddingHorizontal: 20, paddingTop: 6 }}>
            <SurfaceCard>
              <Each of={visibleEntries()} key={(entry) => entry.key}>
                {(entry, idx) => {
                  const task = () => entry().task
                  const host = () => entry().host
                  const activeStatus = () => task().status || task().lastRunStatus
                  return (
                    <Row
                      testID={`task-row-${task().id}`}
                      inset={false}
                      hideBorder={idx() === visibleEntries().length - 1}
                      leading={
                        multiHost() ? (
                          <DeviceEmblem
                            environmentId={host().environmentId}
                            allIds={envIds()}
                            online={host().status === 'online'}
                            size={28}
                          />
                        ) : undefined
                      }
                      leadingWidth={28}
                      icon={multiHost() ? undefined : task().kind === 'schedule' ? 'calendar' : 'spark'}
                      iconColor={task().enabled ? p().accent : p().muted}
                      title={task().name}
                      subtitle={joinMeta(
                        formatTriggerLabel(task().trigger, zh()),
                        task().nextRunAt
                          ? kit.t(
                              `下次 ${formatTimestamp(task().nextRunAt, zh())}`,
                              `Next ${formatTimestamp(task().nextRunAt, zh())}`,
                            )
                          : undefined,
                        multiHost() ? host().label : undefined,
                      )}
                      right={
                        <View class="flex-row items-center gap-2">
                          <If when={Boolean(activeStatus())}>
                            <RunStatusBadge status={activeStatus()!} />
                          </If>
                          <Toggle
                            testID={`task-toggle-${task().id}`}
                            checked={task().enabled}
                            disabled={togglingKey() === entry().key || !host().writable}
                            accessibilityLabel={task().name}
                            onChange={(checked) => void handleToggle(entry(), checked)}
                          />
                        </View>
                      }
                      onPress={() =>
                        nav.open({
                          name: 'task',
                          hostId: host().key,
                          taskId: task().id,
                          kind: task().kind,
                        })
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

export const Tasks = TasksScreen

// ─── TaskDetailScreen ─────────────────────────────────────────────────────────

export interface TaskDetailScreenProps {
  hostId: string
  taskId: string
  kind: Task['kind']
  runId?: string
}

export function TaskDetailScreen(props: TaskDetailScreenProps) {
  const kit = useKivioKit()
  const nav = useAppNav()
  const p = () => kit.palette()
  const zh = () => kit.locale() === 'zh'
  const extraPad = () => useReadingExtraPad()

  const host = computed(() => hosts().find((h) => h.key === props.hostId))
  const task = computed(() =>
    host()?.tasks.find((t) => t.id === props.taskId && t.kind === props.kind),
  )
  const envIds = computed(() => allHostEnvIds(hosts()))

  const runsLoading = signal(false)
  const runsList = signal<TaskRun[]>([])
  const busyControl = signal<'toggle' | 'run' | 'cancel' | 'daily' | null>(null)
  const dailyDraft = signal('09:00')
  const dailyError = signal<string | null>(null)

  const inspectedRun = signal<TaskRun | null>(null)
  const runDetailLoading = signal(false)

  const loadRuns = async () => {
    const t = task()
    if (!t) return
    runsLoading.set(true)
    try {
      const list = await mobile.runs(props.hostId, t)
      runsList.set(list)
    } catch {
      runsList.set([])
    } finally {
      runsLoading.set(false)
    }
  }

  const openRunDetail = async (run: TaskRun) => {
    const t = task()
    inspectedRun.set(run)
    if (!t) return
    runDetailLoading.set(true)
    try {
      const full = await mobile.runDetail(props.hostId, t, run.id)
      inspectedRun.set(full)
    } catch {
      // keep summary run
    } finally {
      runDetailLoading.set(false)
    }
  }

  effect(() => {
    const t = task()
    const targetRunId = props.runId
    if (!t) return
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    queueMicrotask(() => {
      if (cancelled) return
      if (t.daily) {
        dailyDraft.set(formatDailyTime(t.daily))
      }
      void loadRuns().then(() => {
        if (cancelled) return
        if (targetRunId) {
          const match = runsList().find((r) => r.id === targetRunId)
          if (match) void openRunDetail(match)
        }
      })
    })
  })

  const runAction = async (
    kind: 'toggle' | 'run' | 'cancel' | 'daily',
    action: 'enable' | 'disable' | 'run' | 'cancel' | { hour: number; minute: number },
    okMessage: string,
  ) => {
    const t = task()
    if (!t) return
    busyControl.set(kind)
    try {
      await mobile.control(props.hostId, t, action)
      kit.feedback('confirm')
      kit.notice(okMessage, 'success')
      void loadRuns()
    } catch (err) {
      kit.notice(formatHostError(err, kit.t), 'danger')
    } finally {
      busyControl.set(null)
    }
  }

  const handleSaveDaily = async () => {
    const parsed = parseDailyInput(dailyDraft())
    if (!parsed) {
      dailyError.set(kit.t('请输入有效时间，例如 09:30', 'Enter a valid 24h time like 09:30'))
      return
    }
    dailyError.set(null)
    await runAction('daily', parsed, kit.t('已更新每日执行时间', 'Daily schedule updated'))
  }

  return (
    <View testID="task-detail-screen" style={{ flex: 1, backgroundColor: p().bg }}>
      <Header
        title={task()?.name ?? kit.t('任务详情', 'Task Details')}
        subtitle={host()?.label}
        onBack={() => nav.back()}
        right={
          <IconButton
            icon="refresh"
            label={kit.t('刷新历史', 'Refresh runs')}
            compact
            busy={runsLoading()}
            onPress={() => void loadRuns()}
          />
        }
      />

      <If
        when={task()}
        else={
          <EmptyState
            icon="tasks"
            title={kit.t('未找到该任务', 'Task not found')}
            primaryLabel={kit.t('返回', 'Go back')}
            onPrimary={() => nav.back()}
          />
        }
      >
        {(t) => (
          <Scroll
            style={{ flex: 1 }}
            contentStyle={{
              paddingHorizontal: 20 + extraPad(),
              paddingTop: 12,
              paddingBottom: 40,
              gap: 16,
            }}
          >
            {/* Config & Status Card */}
            <SurfaceCard padded style={{ gap: 12 }}>
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2">
                  <Badge
                    label={t().kind === 'schedule' ? kit.t('定时任务', 'Schedule') : kit.t('自动化', 'Automation')}
                    tone="accent"
                    icon={t().kind === 'schedule' ? 'calendar' : 'spark'}
                  />
                  <If when={Boolean(t().status || t().lastRunStatus)}>
                    <RunStatusBadge status={(t().status || t().lastRunStatus)!} />
                  </If>
                </View>
                <If when={Boolean(host())}>
                  <DeviceEmblem environmentId={host()!.environmentId} allIds={envIds()} size={22} />
                </If>
              </View>

              <Txt kind="title">{t().name}</Txt>

              <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderColor: p().border }}>
                <View class="flex-row justify-between gap-4">
                  <Txt kind="meta">{kit.t('触发方式', 'Trigger')}</Txt>
                  <Txt kind="meta" color={p().text} weight="500" align="right" style={{ flexShrink: 1 }}>
                    {formatTriggerLabel(t().trigger, zh())}
                  </Txt>
                </View>
                <If when={Boolean(t().nextRunAt)}>
                  <View class="flex-row justify-between gap-4">
                    <Txt kind="meta">{kit.t('下次运行', 'Next run')}</Txt>
                    <Txt kind="meta" color={p().text} align="right" style={{ flexShrink: 1 }}>
                      {formatZoneTime(t().nextRunAt, t().timeZone, zh())}
                    </Txt>
                  </View>
                </If>
                <If when={Boolean(t().lastRunAt)}>
                  <View class="flex-row justify-between gap-4">
                    <Txt kind="meta">{kit.t('上次运行', 'Last run')}</Txt>
                    <Txt kind="meta" color={p().text} align="right" style={{ flexShrink: 1 }}>
                      {formatZoneTime(t().lastRunAt, t().timeZone, zh())}
                    </Txt>
                  </View>
                </If>
              </View>

              <If when={Boolean(t().error)}>
                <View style={{ padding: 10, borderRadius: 12, backgroundColor: p().dangerSoft }}>
                  <Txt kind="meta" color={p().danger}>
                    {t().error}
                  </Txt>
                </View>
              </If>

              <If when={Boolean(t().conversationId)}>
                <KivioButton
                  label={kit.t('打开关联对话', 'Open Bound Conversation')}
                  icon="home"
                  variant="secondary"
                  size="sm"
                  fullWidth
                  onPress={() => nav.openChat(props.hostId, t().conversationId!)}
                />
              </If>
            </SurfaceCard>

            {/* Controls Card */}
            <SurfaceCard style={{ paddingBottom: 14 }}>
              <ToggleRow
                testID="task-detail-enable-toggle"
                inset={false}
                icon="clock"
                title={t().enabled ? kit.t('任务已启用', 'Enabled') : kit.t('任务已暂停', 'Paused')}
                subtitle={kit.t('关闭后不会按计划自动触发', 'Paused tasks will not run automatically')}
                checked={t().enabled}
                disabled={busyControl() === 'toggle' || !host()?.writable}
                onChange={(next) =>
                  void runAction(
                    'toggle',
                    next ? 'enable' : 'disable',
                    next ? kit.t('已启用任务', 'Task enabled') : kit.t('已暂停任务', 'Task paused'),
                  )
                }
              />
              <View class="flex-row gap-2" style={{ paddingHorizontal: 16, paddingTop: 12 }}>
                <View style={{ flex: 1 }}>
                  <KivioButton
                    testID="task-run-now-btn"
                    label={kit.t('立即运行', 'Run Now')}
                    icon="play"
                    variant="primary"
                    busy={busyControl() === 'run'}
                    disabled={!host()?.writable}
                    fullWidth
                    onPress={() =>
                      void runAction('run', 'run', kit.t('已触发立即运行', 'Run started'))
                    }
                  />
                </View>
                <If when={Boolean(t().runId)}>
                  <View style={{ flex: 1 }}>
                    <KivioButton
                      testID="task-cancel-run-btn"
                      label={kit.t('取消运行', 'Cancel Run')}
                      icon="stop"
                      variant="danger"
                      busy={busyControl() === 'cancel'}
                      fullWidth
                      onPress={() =>
                        void runAction('cancel', 'cancel', kit.t('已请求取消当前运行', 'Cancellation requested'))
                      }
                    />
                  </View>
                </If>
              </View>
            </SurfaceCard>

            {/* Daily Schedule Time Editor */}
            <If when={t().kind === 'schedule' && Boolean(t().daily)}>
              <SurfaceCard padded style={{ gap: 10 }}>
                <Txt kind="label" weight="600">
                  {kit.t('每日触发时间', 'Daily Schedule Time')}
                </Txt>
                <View class="flex-row items-end gap-2">
                  <View style={{ flex: 1 }}>
                    <Field
                      testID="task-daily-time-input"
                      value={dailyDraft()}
                      onChange={(v) => dailyDraft.set(v)}
                      placeholder="09:00"
                      error={dailyError() ?? undefined}
                      helper={
                        t().timeZone
                          ? kit.t(`按电脑时区 ${t().timeZone}`, `Computer timezone: ${t().timeZone}`)
                          : kit.t('24 小时制 HH:MM', '24-hour format HH:MM')
                      }
                    />
                  </View>
                  <KivioButton
                    testID="task-daily-save-btn"
                    label={kit.t('保存时间', 'Save')}
                    variant="secondary"
                    busy={busyControl() === 'daily'}
                    onPress={() => void handleSaveDaily()}
                  />
                </View>
              </SurfaceCard>
            </If>

            {/* Run History */}
            <View style={{ marginHorizontal: -20 }}>
              <Section
                title={kit.t('运行历史', 'Run History')}
                count={runsList().length}
              />
            </View>
            <If when={runsLoading() && runsList().length === 0}>
              <LoadingView label={kit.t('正在加载运行历史…', 'Loading run history…')} />
            </If>
            <If
              when={runsList().length > 0}
              else={
                <If when={!runsLoading()}>
                  <EmptyState
                    icon="clock"
                    title={kit.t('暂无运行记录', 'No run history yet')}
                  />
                </If>
              }
            >
              <SurfaceCard>
                <Each of={runsList()} key={(r) => r.id}>
                  {(run, idx) => (
                    <Row
                      testID={`task-run-row-${run().id}`}
                      inset={false}
                      hideBorder={idx() === runsList().length - 1}
                      title={formatTimestamp(run().startedAt, zh()) || run().id}
                      preview={(run().error || run().output)?.trim().replace(/\s+/g, ' ') || undefined}
                      subtitle={joinMeta(
                        formatTriggerLabel(run().trigger, zh()),
                        formatRunDuration(run()),
                      )}
                      right={<RunStatusBadge status={run().status} />}
                      onPress={() => void openRunDetail(run())}
                    />
                  )}
                </Each>
              </SurfaceCard>
            </If>
          </Scroll>
        )}
      </If>

      {/* Run Detail Sheet */}
      <KivioSheet
        testID="task-run-detail-sheet"
        open={inspectedRun() !== null}
        onClose={() => inspectedRun.set(null)}
        title={kit.t('运行详情', 'Run Details')}
        subtitle={
          inspectedRun()?.startedAt
            ? formatTimestamp(inspectedRun()!.startedAt, zh())
            : undefined
        }
      >
        <If when={inspectedRun()}>
          {(run) => (
            <View style={{ gap: 14 }}>
              <View class="flex-row items-center justify-between gap-2">
                <RunStatusBadge status={run().status} />
                <Txt kind="meta" color={p().muted}>
                  {joinMeta(formatTriggerLabel(run().trigger, zh()), formatRunDuration(run()))}
                </Txt>
              </View>

              <If when={runDetailLoading()}>
                <LoadingView label={kit.t('正在获取完整日志…', 'Loading details…')} />
              </If>

              <If when={Boolean(run().error)}>
                <View style={{ padding: 12, borderRadius: 12, backgroundColor: p().dangerSoft, gap: 4 }}>
                  <Txt kind="meta" color={p().danger} weight="600">
                    {kit.t('错误信息', 'Error')}
                  </Txt>
                  <Txt kind="mono" color={p().danger} selectable>
                    {run().error}
                  </Txt>
                </View>
              </If>

              <If when={Boolean(run().output)}>
                <SurfaceCard padded style={{ gap: 8 }}>
                  <View class="flex-row items-center justify-between">
                    <Txt kind="label" weight="600">
                      {kit.t('输出结果', 'Output')}
                    </Txt>
                    <IconButton
                      icon="copy"
                      label={kit.t('复制输出', 'Copy output')}
                      compact
                      onPress={() => {
                        void Clipboard.writeText(run().output ?? '')
                          .then(() => {
                            kit.feedback('confirm')
                            kit.notice(kit.t('已复制输出', 'Output copied'), 'success')
                          })
                          .catch(() => {})
                      }}
                    />
                  </View>
                  <Txt kind="mono" selectable style={{ fontSize: 12, lineHeight: 18 }}>
                    {run().output}
                  </Txt>
                </SurfaceCard>
              </If>

              <If when={(run().steps?.length ?? 0) > 0}>
                <View style={{ gap: 8 }}>
                  <Txt kind="label" weight="600">
                    {kit.t('执行步骤', 'Steps')}
                  </Txt>
                  <Each of={run().steps ?? []} key={(s, i) => `${s.name}-${i}`}>
                    {(step) => (
                      <SurfaceCard padded style={{ gap: 6 }}>
                        <View class="flex-row items-center justify-between gap-2">
                          <Txt kind="label" weight="600" style={{ flex: 1 }}>
                            {step().name}
                          </Txt>
                          <RunStatusBadge status={step().status} />
                        </View>
                        <If when={Boolean(step().handoff)}>
                          <Txt kind="meta" color={p().accent}>
                            {step().handoff}
                          </Txt>
                        </If>
                        <If when={Boolean(step().output)}>
                          <Txt kind="mono" color={p().secondary} selectable>
                            {step().output}
                          </Txt>
                        </If>
                        <If when={Boolean(step().error)}>
                          <Txt kind="mono" color={p().danger} selectable>
                            {step().error}
                          </Txt>
                        </If>
                      </SurfaceCard>
                    )}
                  </Each>
                </View>
              </If>

              <If when={Boolean(run().conversationId)}>
                <KivioButton
                  label={kit.t('打开关联对话', 'Open Related Conversation')}
                  icon="home"
                  variant="primary"
                  fullWidth
                  onPress={() => {
                    const cid = run().conversationId!
                    const mid = run().messageId
                    inspectedRun.set(null)
                    nav.openChat(props.hostId, cid, mid ? { messageId: mid } : undefined)
                  }}
                />
              </If>
            </View>
          )}
        </If>
      </KivioSheet>
    </View>
  )
}

export const TaskDetails = TaskDetailScreen
