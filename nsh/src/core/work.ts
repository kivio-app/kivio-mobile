import { exchange } from './collaboration'
import { check, id, integer, object, record, rows, str, time, unique, type Row } from './decode'
import type { RPC } from './journal'
import type { Agent, BotItem, Collaboration, Connector, Task, TaskRun } from './types'

const names: Record<string, string> = {
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  yearly: '每年',
  fileWatch: '文件变更',
  webhook: 'Webhook',
  interval: '间隔',
  once: '一次',
  cron: 'Cron',
}

function trigger(schedule: Row) {
  const kind = id(schedule.kind)
  const hm =
    typeof schedule.hour === 'number' && typeof schedule.minute === 'number'
      ? [schedule.hour, schedule.minute].map((n) => String(n).padStart(2, '0')).join(':')
      : ''
  if (kind === 'interval') return '每 ' + integer(schedule.minutes) + ' 分钟'
  if (kind === 'cron') return id(schedule.expr)
  if (kind === 'once') return new Date(time(schedule.at)).toLocaleString()
  const list = schedule.weekdays ?? schedule.days
  const days = Array.isArray(list) ? list.map(integer).join(', ') : ''
  return [names[kind] ?? kind, days, hm].filter(Boolean).join(' ')
}

export function schedules(value: unknown, timeZone?: string): Task[] {
  const result = object(value)
  const live = new Map<string, Row>()
  for (const r of rows(result.liveRuns)) {
    const key = id(r.taskId)
    if (!live.has(key) || r.status === 'running') live.set(key, r)
  }
  return unique(
    rows(result.tasks).map((r): Task => {
      const s = object(r.schedule)
      const running = live.get(id(r.id))
      return {
        id: id(r.id),
        name: id(r.name),
        enabled: r.enabled === true,
        kind: 'schedule',
        trigger: trigger(s),
        conversationId: id(r.conversationId),
        nextRunAt: time(r.nextRunAt) || undefined,
        lastRunAt: time(r.lastRunAt) || undefined,
        lastRunStatus: str(r.lastRunStatus),
        error: str(r.lastError),
        runId: str(running?.id),
        status: str(running?.status),
        timeZone,
        daily: s.kind === 'daily' ? { hour: integer(s.hour), minute: integer(s.minute) } : undefined,
      }
    }),
  )
}

export function automations(value: unknown, timeZone?: string): Task[] {
  return unique(
    rows(value).map(
      (r): Task => ({
        id: id(r.id),
        name: id(r.name),
        kind: 'automation',
        trigger: str(r.triggerDetail) ?? str(r.triggerType) ?? '',
        enabled: r.enabled === true,
        lastRunAt: time(r.lastRunAt) || undefined,
        lastRunStatus: str(r.lastRunStatus),
        status: r.lastRunStatus === 'running' ? 'running' : undefined,
        botIds: Array.isArray(r.botIds) ? r.botIds.map(id) : [],
        timeZone,
      }),
    ),
  )
}

function run(value: unknown, task: Task): TaskRun {
  const r = object(value)
  if (task.kind === 'schedule') check(r.taskId === task.id)
  if (r.automationId != null) check(r.automationId === task.id)
  const steps = rows(r.nodes ?? []).map((n) => {
    const handoff = record(n.handoff) && record(n.handoff.status) ? str(n.handoff.status.phase) : undefined
    return {
      name: [str(n.nodeType), id(n.nodeId)].filter(Boolean).join(' · '),
      status: id(n.status),
      output: str(n.output),
      error: str(n.error),
      handoff,
    }
  })
  if (record(r.precheckResult)) {
    const pc = r.precheckResult
    steps.unshift({
      name: 'Precheck',
      status: pc.exitCode === 0 ? 'success' : 'error',
      output: str(pc.stdout),
      error: str(pc.error ?? pc.stderr),
      handoff: undefined,
    })
  }
  return {
    id: id(r.id),
    status: id(r.status),
    trigger: str(r.trigger ?? r.origin) ?? '',
    startedAt: time(r.startedAt ?? r.createdAt) || undefined,
    finishedAt: time(r.finishedAt) || undefined,
    output: str(r.outputSnapshot),
    error: str(r.error ?? r.skipKind),
    conversationId: str(r.conversationId),
    messageId: str(r.assistantMessageId ?? r.userMessageId),
    steps,
  }
}

export async function runs(rpc: RPC, task: Task) {
  const response = await rpc(task.kind === 'schedule' ? 'scheduled_task_runs' : 'automation_runs_list', {
    id: task.id,
  })
  return unique(rows(response).map((r) => run(r, task)))
}

export async function runDetail(rpc: RPC, task: Task, runId: string) {
  if (task.kind === 'automation') {
    const result = run(await rpc('automation_run_get', { id: task.id, runId }), task)
    check(result.id === runId)
    return result
  }
  const result = (await runs(rpc, task)).find((r) => r.id === runId)
  check(result)
  return result
}

export async function editDaily(rpc: RPC, task: Task, daily: { hour: number; minute: number }, uuid: string) {
  check(task.kind === 'schedule' && task.daily && integer(daily.hour) < 24 && integer(daily.minute) < 60)
  const r = rows(object(await rpc('scheduled_tasks_snapshot')).tasks).find((x) => x.id === task.id)
  check(r && r.conversationId === task.conversationId && r.enabled === task.enabled, 'STALE')
  const schedule = object(r.schedule)
  check(
    schedule.kind === 'daily' && schedule.hour === task.daily.hour && schedule.minute === task.daily.minute,
    'STALE',
  )
  const input: Row = {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    target: { kind: 'conversation', conversationId: r.conversationId },
    schedule: { kind: 'daily', hour: daily.hour, minute: daily.minute },
    enabled: r.enabled,
  }
  for (const field of [
    'missedRunGraceMinutes',
    'precheck',
    'providerIdOverride',
    'modelOverride',
    'thinkingLevelOverride',
    'silentOnNoChange',
  ]) {
    if (field in r) input[field] = r[field]
  }
  const result = object(await rpc('scheduled_task_save', { task: input }, uuid))
  check(
    result.id === task.id &&
      record(result.schedule) &&
      result.schedule.hour === daily.hour &&
      result.schedule.minute === daily.minute,
    'UNKNOWN',
  )
}

export function items(raw: unknown, botId: string): BotItem[] {
  return rows(raw).map((r) => {
    check(
      r.ownerBotId === botId &&
        typeof r.status === 'string' &&
        ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'].includes(r.status),
    )
    return {
      uid: id(r.uid),
      number: integer(r.number),
      ownerBotId: botId,
      conversationId: id(r.conversationId),
      title: id(r.title),
      description: str(r.description) ?? '',
      doneMeans: str(r.doneMeans) ?? '',
      status: r.status as BotItem['status'],
      version: integer(r.version),
      lastEventId: integer(r.lastEventId),
      lastActivityAt: time(r.lastActivityAt),
      updatedAt: time(r.updatedAt),
      createdAt: time(r.createdAt),
      closeNote: str(r.closeNote),
      waitSummary: str(r.waitSummary),
      closedAt: time(r.closedAt) || undefined,
      links: rows(r.links ?? []).map((l) => ({
        kind: id(l.kind) as BotItem['links'][number]['kind'],
        ref: id(l.ref),
        targetConversationId: str(l.targetConversationId),
        label: str(l.label),
        addedEventId: integer(l.addedEventId),
      })),
      question: record(r.question)
        ? {
            comment: str(r.question.comment),
            asks: rows(r.question.asks).map((q) => ({
              id: id(q.id),
              question: id(q.question),
              multi: q.multi === true,
              recommended: str(q.recommended),
              options: Array.isArray(q.options) ? q.options.map(id) : [],
            })),
          }
        : undefined,
    }
  })
}

export function connectors(raw: unknown, botId: string): Connector[] {
  return rows(object(raw).channels)
    .filter((r) => r.botId === botId)
    .map((r) => ({
      id: id(r.id),
      name: str(r.displayName) ?? id(r.platform),
      enabled: r.enabled === true,
      status: id(object(r.health).status),
      platform: id(r.platform),
    }))
}

export async function collaborations(rpc: RPC, botId: string): Promise<Collaboration[]> {
  const contacts = rows(await rpc('bot_dm_contacts', { botId }))
  const pages = await Promise.all(
    contacts.map(async (peer) => {
      const peerBotId = id(peer.botId)
      const page = object(await rpc('bot_dm_page', { botId, peerBotId, limit: 50 }))
      return rows(page.messages).map((r): Collaboration => {
        check(
          (r.senderBotId === botId && r.recipientBotId === peerBotId) ||
            (r.senderBotId === peerBotId && r.recipientBotId === botId),
        )
        return exchange(r)
      })
    }),
  )
  return pages.flat().sort((a, b) => b.createdAt - a.createdAt)
}

function models(value: unknown) {
  return rows(value ?? []).map((m) => ({
    id: id(m.id),
    name: str(m.name ?? m.label) ?? id(m.id),
    providerId: str(m.providerId ?? m.provider_id),
    ...(str(m.providerName ?? m.provider_name) ? { providerName: str(m.providerName ?? m.provider_name) } : {}),
  }))
}

export function catalog(value: unknown) {
  const body = object(value)
  return { timeZone: str(body.timeZone), models: models(body.models) }
}

export async function agents(rpc: RPC, localModels: Agent['models'], projectId?: string): Promise<Agent[]> {
  const local = [
    { id: 'builtin', name: 'Kivio Agent', models: localModels },
    { id: 'chat', name: 'Kivio Chat', models: localModels },
  ]
  const raw = await rpc('chat_detect_external_agents').catch(() => null)
  if (!raw) return local
  const cli = await Promise.all(
    rows(object(raw).agents).map(async (r): Promise<Agent> => {
      const agentId = id(r.id)
      const agentItem: Agent = { id: agentId, name: id(r.name), models: models(r.models) }
      if (r.disabled || !r.available) {
        agentItem.unavailable = r.disabled ? '已停用' : '电脑未找到此 CLI'
        return agentItem
      }
      const response = await rpc('chat_detect_external_agent_models', {
        agentId,
        projectId,
        snapshotOnly: true,
      }).catch(() => null)
      if (record(response) && Array.isArray(response.models) && response.models.length)
        agentItem.models = models(response.models)
      return agentItem
    }),
  )
  return unique([...local, ...cli])
}

export async function activeAutomationRuns(rpc: RPC, list: Task[]) {
  return Promise.all(
    list.map(async (task) => {
      if (task.status !== 'running') return task
      try {
        const active = object(await rpc('automation_active_run', { id: task.id }))
        check(active.automationId === task.id && active.status === 'running')
        return { ...task, runId: id(active.id) }
      } catch {
        return task
      }
    }),
  )
}
