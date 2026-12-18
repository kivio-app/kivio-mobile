import type {
  ChatPendingInteractionSnapshot,
  ChatProtocolEvent,
  ChatRunSnapshot,
  ChatSubagentSnapshot,
  ChatSyncResult,
} from './chatProtocol'
import type {
  Artifact,
  Chat,
  CompactionMarker,
  ContextUsage,
  GoalState,
  HtmlRenderRef,
  Message,
  MessageAttachment,
  Notice,
  Pending,
  PlanState,
  Subagent,
  TodoItem,
} from './types'
import { agent, check, id, integer, object, record, rows, str, time, unique, type Row } from './decode'

type Tool = NonNullable<Message['tools']>[number]
type Run = { messageId: string; seq: number; terminal: boolean }

export interface Window {
  chat: Chat
  runs: Map<string, Run>
  source?: string
  // Displayed metadata can advance over WS before the Host provides the
  // matching history source. Keep that source bound to its original revision.
  historyRevision: number
  start: number
  gap?: { start: number; end: number }
}

const RUN_EVENT_TYPES = new Set([
  'run_started',
  'text_delta',
  'text_segment_replaced',
  'reasoning_delta',
  'stream_attempt_discarded',
  'tool_updated',
  'subagent_updated',
  'context_usage_updated',
  'compaction_updated',
  'todo_updated',
  'plan_updated',
  'session_consent_requested',
  'tool_approval_requested',
  'tool_approval_withdrawn',
  'user_prompt_resolved',
  'user_prompt_requested',
  'hook_failed',
  'status_note_updated',
  'cli_connection_updated',
  'queued_texts_restored',
  'run_completed',
  'run_failed',
  'run_cancelled',
])

const CONVERSATION_EVENT_TYPES = new Set([
  'turn_model_updated',
  'subagent_activity_added',
  'title_updated',
  'context_updated',
  'todo_updated',
  'plan_updated',
  'goal_updated',
])

function isSafeNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isValidRunEventBody(raw: Row): boolean {
  const type = raw.type
  if (typeof type !== 'string' || !RUN_EVENT_TYPES.has(type)) return false
  switch (type) {
    case 'text_delta':
    case 'reasoning_delta':
      return typeof raw.delta === 'string'
    case 'text_segment_replaced':
      return typeof raw.content === 'string'
    case 'tool_updated':
      return record(raw.tool) && isNonEmptyString(raw.tool.id) && isNonEmptyString(raw.tool.name) && isNonEmptyString(raw.tool.status)
    case 'subagent_updated':
      return isNonEmptyString(raw.taskId) && typeof raw.name === 'string' && isNonEmptyString(raw.status) && Array.isArray(raw.steps)
    case 'context_usage_updated':
      return record(raw.usage)
    case 'compaction_updated':
      return typeof raw.phase === 'string'
    case 'todo_updated':
      return record(raw.todoState)
    case 'plan_updated':
      return record(raw.planState)
    case 'tool_approval_requested':
      return isNonEmptyString(raw.interactionId) && isNonEmptyString(raw.toolCallId) && isNonEmptyString(raw.name)
    case 'tool_approval_withdrawn':
    case 'user_prompt_resolved':
      return isNonEmptyString(raw.interactionId)
    case 'user_prompt_requested':
      return isNonEmptyString(raw.interactionId) && record(raw.prompt) && Array.isArray(raw.prompt.questions)
    case 'queued_texts_restored':
      return Array.isArray(raw.texts)
    case 'run_completed':
    case 'run_cancelled':
      return typeof raw.full === 'string' && isSafeNonNegInt(raw.conversationRevision)
    case 'run_failed':
      return typeof raw.error === 'string' && typeof raw.full === 'string' && isSafeNonNegInt(raw.conversationRevision)
    default:
      return true
  }
}

function isValidConversationEventBody(raw: Row): boolean {
  const type = raw.type
  if (typeof type !== 'string' || !CONVERSATION_EVENT_TYPES.has(type)) return false
  switch (type) {
    case 'title_updated':
      return typeof raw.title === 'string'
    case 'todo_updated':
      return record(raw.todoState)
    case 'plan_updated':
      return record(raw.planState)
    case 'goal_updated':
      return raw.goalState === null || record(raw.goalState)
    case 'context_updated':
      return record(raw.contextState)
    default:
      return true
  }
}

export function validateEvent(raw: unknown): raw is ChatProtocolEvent {
  if (!record(raw)) return false
  if (raw.protocolVersion !== 1 || !isNonEmptyString(raw.conversationId)) return false
  if (raw.scope === 'conversation') {
    return isSafeNonNegInt(raw.revision) && isValidConversationEventBody(raw)
  }
  if (raw.scope === 'run') {
    return (
      isNonEmptyString(raw.runId) &&
      isNonEmptyString(raw.messageId) &&
      isSafeNonNegInt(raw.seq) &&
      raw.seq >= 1 &&
      isSafeNonNegInt(raw.baseRevision) &&
      isValidRunEventBody(raw)
    )
  }
  return false
}

export function validateSync(raw: unknown): raw is ChatSyncResult {
  if (!record(raw)) return false
  if (raw.protocolVersion !== 1) return false
  if (raw.conversationRevision !== null && !isSafeNonNegInt(raw.conversationRevision)) return false
  if (!Array.isArray(raw.missingRunIds) || !raw.missingRunIds.every((x) => typeof x === 'string')) return false
  if (!Array.isArray(raw.runs)) return false

  if (raw.historyReplay !== undefined) {
    if (!record(raw.historyReplay)) return false
    const hr = raw.historyReplay
    if (!record(hr.after) || !isSafeNonNegInt(hr.after.revision) || typeof hr.after.source !== 'string') return false
    if (!record(hr.through) || !isSafeNonNegInt(hr.through.revision) || typeof hr.through.source !== 'string')
      return false
    if (!Array.isArray(hr.patches)) return false
    for (const patch of hr.patches) {
      if (!record(patch) || !isSafeNonNegInt(patch.revision) || typeof patch.updatedAt !== 'number') return false
      if (!Array.isArray(patch.events) || !patch.events.every((e) => record(e) && isValidConversationEventBody(e)))
        return false
    }
  }

  for (const run of raw.runs) {
    if (!record(run)) return false
    if (run.kind === 'events') {
      if (
        !isNonEmptyString(run.runId) ||
        !isSafeNonNegInt(run.fromSeq) ||
        !isSafeNonNegInt(run.throughSeq) ||
        !Array.isArray(run.events)
      )
        return false
      for (const e of run.events) {
        if (!validateEvent(e) || e.scope !== 'run') return false
      }
    } else if (run.kind === 'snapshot') {
      if (!record(run.snapshot)) return false
      const s = run.snapshot
      if (
        s.protocolVersion !== 1 ||
        !isNonEmptyString(s.conversationId) ||
        !isNonEmptyString(s.runId) ||
        !isNonEmptyString(s.messageId) ||
        !isSafeNonNegInt(s.lastSeq) ||
        !isSafeNonNegInt(s.baseRevision) ||
        (s.status !== 'running' && s.status !== 'completed' && s.status !== 'failed' && s.status !== 'cancelled') ||
        typeof s.content !== 'string' ||
        typeof s.reasoning !== 'string' ||
        !Array.isArray(s.tools) ||
        !Array.isArray(s.subagents) ||
        !Array.isArray(s.pendingInteractions)
      )
        return false
    } else {
      return false
    }
  }
  return true
}

function parseArtifact(raw: unknown): Artifact | undefined {
  if (!record(raw)) return undefined
  const name = str(raw.name)
  const mimeType = str(raw.mimeType ?? raw.mime_type) ?? 'application/octet-stream'
  if (!name) return undefined
  const dataUrlRaw = str(raw.dataUrl ?? raw.data_url)
  const dataUrl =
    dataUrlRaw && dataUrlRaw.startsWith('data:') && dataUrlRaw.length <= 2 * 1024 * 1024 ? dataUrlRaw : undefined
  const sizeBytes =
    typeof raw.sizeBytes === 'number'
      ? raw.sizeBytes
      : typeof raw.size_bytes === 'number'
        ? raw.size_bytes
        : undefined
  const path = str(raw.path ?? raw.filePath ?? raw.localPath)
  return {
    id: str(raw.id),
    name,
    mimeType,
    ...(dataUrl ? { dataUrl } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(path ? { path } : {}),
  }
}

function parseArtifacts(raw: unknown): Artifact[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const list = raw.map(parseArtifact).filter((item): item is Artifact => !!item)
  return list.length ? list : undefined
}

function parseHtmlRender(raw: unknown, status: string): HtmlRenderRef | undefined {
  if (!/^(?:completed|done|success)$/i.test(status)) return undefined
  if (!record(raw) || raw.type !== 'html_render') return undefined
  const attachmentId = str(raw.attachmentId ?? raw.attachment_id)
  if (!attachmentId || !/^htmlrender-[0-9a-fA-F-]{8,64}$/.test(attachmentId)) return undefined
  const title = str(raw.title)?.trim() || 'HTML'
  const height =
    typeof raw.height === 'number' && Number.isFinite(raw.height)
      ? Math.min(2000, Math.max(80, Math.round(raw.height)))
      : 360
  return { attachmentId, title, height }
}

function safeTokenId(raw: unknown): string | undefined {
  const s = str(raw)?.trim()
  if (!s || Object.hasOwn(Object.prototype, s)) return undefined
  return s
}

function parseTodos(raw: unknown): TodoItem[] | undefined {
  if (!record(raw) || !Array.isArray(raw.items)) return undefined
  const list: TodoItem[] = []
  for (const item of raw.items) {
    if (!record(item)) continue
    const itemId = safeTokenId(item.id)
    const content = str(item.content)?.trim()
    const st = str(item.status)
    if (!itemId || !content) continue
    const status =
      st === 'in_progress' || st === 'completed' || st === 'cancelled' || st === 'pending' ? st : 'pending'
    list.push({ id: itemId, content, description: str(item.description), status })
  }
  return list
}

function parsePlan(raw: unknown): PlanState | undefined {
  if (!record(raw)) return undefined
  const mode = raw.mode === 'plan' ? 'plan' : 'act'
  const status = raw.status === 'draft' || raw.status === 'approved' ? raw.status : 'empty'
  const doc = record(raw.document) ? raw.document : undefined
  const plan = str(raw.plan)
  if (mode === 'act' && status === 'empty' && !plan) return undefined
  const rawUpdated = raw.updatedAt ?? raw.updated_at
  return {
    mode,
    status,
    plan,
    title: doc ? str(doc.title) : str(raw.title),
    path: doc ? str(doc.path) : str(raw.path),
    updatedAt: typeof rawUpdated === 'number' ? time(rawUpdated) : Date.now(),
  }
}

function parseGoal(raw: unknown): GoalState | undefined {
  if (!record(raw)) return undefined
  const goalId = safeTokenId(raw.id)
  const objective = str(raw.objective)?.trim()
  const status = str(raw.status)?.trim()
  if (!goalId || !objective || !status) return undefined
  const criteria = Array.isArray(raw.criteria)
    ? raw.criteria
        .filter((c): c is Row => record(c))
        .map((c, idx) => ({
          id: safeTokenId(c.id) ?? `criterion_${idx}`,
          text: str(c.text)?.trim() ?? '',
          verified: c.verified === true,
          evidence: str(c.evidence),
        }))
        .filter((c) => !!c.text)
    : []
  const rawUpdated = raw.updatedAt ?? raw.updated_at
  return {
    id: goalId,
    objective,
    status,
    criteria,
    progressSummary: str(raw.progressSummary ?? raw.progress_summary),
    statusReason: str(raw.statusReason ?? raw.status_reason),
    updatedAt: typeof rawUpdated === 'number' && Number.isFinite(rawUpdated) ? time(rawUpdated) : Date.now(),
  }
}

function parseContextUsage(raw: unknown): ContextUsage | undefined {
  if (!record(raw)) return undefined
  const rawUsed =
    raw.usedTokens ??
    raw.reportedContextTokens ??
    raw.reported_context_tokens ??
    raw.estimatedInputTokens ??
    raw.estimated_input_tokens
  const used = typeof rawUsed === 'number' ? rawUsed : undefined
  if (used === undefined || !Number.isFinite(used) || used < 0) return undefined
  const rawWindow = raw.contextWindowTokens ?? raw.context_window_tokens
  const windowTokens =
    typeof rawWindow === 'number' && Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : undefined
  const rawCache = raw.cacheReadTokens ?? raw.cache_read_tokens
  const cacheRead =
    typeof rawCache === 'number' && Number.isFinite(rawCache) && rawCache > 0 ? rawCache : undefined
  if (used === 0 && !windowTokens) return undefined
  return {
    usedTokens: Math.round(used),
    ...(windowTokens ? { contextWindowTokens: Math.round(windowTokens) } : {}),
    ...(cacheRead ? { cacheReadTokens: Math.round(cacheRead) } : {}),
  }
}

function parseCompactionMarker(raw: unknown): CompactionMarker | undefined {
  if (!record(raw)) return undefined
  const markerId = safeTokenId(raw.id)
  if (!markerId) return undefined
  const before = raw.tokenEstimateBefore ?? raw.token_estimate_before
  const after = raw.tokenEstimateAfter ?? raw.token_estimate_after
  const created = raw.createdAt ?? raw.created_at
  return {
    id: markerId,
    kind: 'compaction',
    afterMessageId: str(
      raw.displayAfterMessageId ??
        raw.display_after_message_id ??
        raw.sourceUntilMessageId ??
        raw.source_until_message_id,
    ),
    beforeTokens: typeof before === 'number' && Number.isFinite(before) ? Math.round(before) : 0,
    afterTokens: typeof after === 'number' && Number.isFinite(after) ? Math.round(after) : 0,
    summary: str(raw.summaryContent ?? raw.summary_content)?.slice(0, 600),
    createdAt: typeof created === 'number' && Number.isFinite(created) ? time(created) : Date.now(),
  }
}

function parseClearMarker(raw: unknown): CompactionMarker | undefined {
  if (!record(raw)) return undefined
  const markerId = safeTokenId(raw.id)
  if (!markerId) return undefined
  const created = raw.createdAt ?? raw.created_at
  return {
    id: markerId,
    kind: 'clear',
    afterMessageId: str(raw.sourceUntilMessageId ?? raw.source_until_message_id),
    beforeTokens: 0,
    afterTokens: 0,
    createdAt: typeof created === 'number' && Number.isFinite(created) ? time(created) : Date.now(),
  }
}

function parseTimelineBoundaries(ctxState: Row | undefined): CompactionMarker[] | undefined {
  if (!ctxState) return undefined
  const rawCompactions = ctxState.compactionBoundaries ?? ctxState.compaction_boundaries
  const rawClears = ctxState.clearBoundaries ?? ctxState.clear_boundaries
  const list: CompactionMarker[] = []
  if (Array.isArray(rawCompactions)) {
    for (const item of rawCompactions) {
      const m = parseCompactionMarker(item)
      if (m) list.push(m)
    }
  }
  if (Array.isArray(rawClears)) {
    for (const item of rawClears) {
      const m = parseClearMarker(item)
      if (m) list.push(m)
    }
  }
  return list.length ? list : undefined
}

function parseAttachment(a: Row): MessageAttachment {
  const path = str(a.path ?? a.uri ?? a.url)
  const rawMime = str(a.mimeType ?? a.mime_type)
  const rawType = str(a.type)
  const mimeType =
    rawMime ??
    (rawType === 'image'
      ? 'image'
      : rawType === 'folder' || a.isFolder === true || a.is_folder === true
        ? 'folder'
        : rawType)
  const fallbackName = path?.startsWith('memory://')
    ? path.slice('memory://'.length) || 'memory'
    : path
      ? path.slice(path.lastIndexOf('/') + 1) || 'File'
      : 'File'
  return {
    name: str(a.name ?? a.filename) ?? fallbackName,
    ...(path ? { path } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(typeof a.content === 'string' && a.content.length > 0 ? { content: a.content.slice(0, 65536) } : {}),
  }
}

function tool(raw: unknown): Tool {
  const t = object(raw)
  const status = id(t.status)
  const sensitive = !!t.sensitive || /ask_user|credential|login|password/i.test(String(t.name))
  const artifacts = !sensitive ? parseArtifacts(t.artifacts) : undefined
  const htmlRender = !sensitive ? parseHtmlRender(t.structured_content ?? t.structuredContent, status) : undefined
  return {
    id: id(t.id),
    name: id(t.name),
    status,
    ...(!sensitive
      ? {
          output: str(t.result_preview ?? t.resultPreview)?.slice(0, 16384),
          error: str(t.error)?.slice(0, 1024),
          arguments: str(t.argumentsPreview ?? t.arguments)?.slice(0, 1024),
          ...(artifacts ? { artifacts } : {}),
          ...(htmlRender ? { htmlRender } : {}),
        }
      : {}),
  }
}

function isCompactingPhase(phase?: string | null): boolean {
  return Boolean(phase && !/^(completed|done|failed|idle|cancelled)$/i.test(phase.trim()))
}

function messages(raw: unknown) {
  return unique(
    rows(raw).map((m): Message => {
      check(typeof m.content === 'string')
      const reasoning = str(m.reasoning ?? m.thinking)
      const artifacts = parseArtifacts(m.artifacts)
      const delegationTaskId = str(m.delegation_task_id ?? m.delegationTaskId)
      const rawIrc = m.irc_message ?? m.ircMessage
      const ircMessage =
        record(rawIrc) && str(rawIrc.fromAgent ?? rawIrc.from_agent)
          ? {
              fromAgent: str(rawIrc.fromAgent ?? rawIrc.from_agent)!,
              toAgent: str(rawIrc.toAgent ?? rawIrc.to_agent) ?? 'main',
              content: str(rawIrc.content) ?? '',
              ...(rawIrc.progress === true ? { progress: true } : {}),
            }
          : undefined
      return {
        id: id(m.id),
        role: m.role === 'assistant' || m.role === 'user' ? m.role : 'system',
        content: m.content,
        ...(reasoning ? { reasoning } : {}),
        createdAt: time(m.timestamp),
        tools: rows(m.tool_calls ?? []).map(tool),
        attachments: rows(m.attachments ?? []).map(parseAttachment),
        ...(artifacts ? { artifacts } : {}),
        diffId: record(m.turn_diff) ? str(m.turn_diff.diffId) : undefined,
        error: m.stream_outcome === 'error' ? (str(m.error) ?? 'Failed') : undefined,
        ...(delegationTaskId ? { delegationTaskId } : {}),
        ...(ircMessage ? { ircMessage } : {}),
      }
    }),
  )
}

export function readWindow(raw: unknown, conversationId: string): Window {
  const result = object(raw)
  const c = object(result.conversation)
  check(result.success === true && c.id === conversationId)
  const runtime = record(c.agent_runtime ?? c.agentRuntime) ? ((c.agent_runtime ?? c.agentRuntime) as Row) : {}
  const revision = integer(c.revision)
  const start = integer(result.history_start)
  const gap = record(result.history_gap)
    ? { start: integer(result.history_gap.start), end: integer(result.history_gap.end) }
    : undefined
  const list = messages(c.messages)
  check(!gap || (start <= gap.start && gap.start < gap.end && gap.start - start <= list.length))
  check(start + list.length + (gap ? gap.end - gap.start : 0) === integer(result.history_total))
  const ctxState = record(c.context_state ?? c.contextState)
    ? ((c.context_state ?? c.contextState) as Row)
    : undefined
  const compactions = parseTimelineBoundaries(ctxState)
  const todos = parseTodos(c.agent_todo_state ?? c.agentTodoState ?? c.todo_state ?? c.todoState)
  const plan = parsePlan(c.agent_plan_state ?? c.agentPlanState ?? c.plan_state ?? c.planState)
  const goal = parseGoal(c.goal_state ?? c.goalState)
  const contextUsage = parseContextUsage(ctxState)
  const runtimeAgentId =
    runtime.kind === 'external'
      ? str(runtime.externalAgentId ?? runtime.external_agent_id)
      : str(runtime.kind)
  const reasoningEffort =
    runtime.kind === 'external'
      ? str(runtime.externalReasoning ?? runtime.external_reasoning)
      : str(c.thinking_level ?? c.thinkingLevel)
  const runtimeLocked = c.runtime_locked === true || c.runtimeLocked === true
  return {
    runs: new Map(),
    source: str(result.history_source),
    historyRevision: revision,
    start,
    gap,
    chat: {
      id: conversationId,
      title: str(c.title) ?? '',
      revision,
      messages: list,
      agent: agent(runtime),
      ...(runtimeAgentId ? { agentId: runtimeAgentId } : {}),
      model: str(runtime.externalModel ?? runtime.external_model ?? c.model),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(runtimeLocked ? { runtimeLocked: true } : {}),
      botId: str(c.bot_id ?? c.botId),
      projectId: str(c.project_id ?? c.projectId),
      setId: str(c.set_id ?? c.setId),
      providerId: str(c.provider_id ?? c.providerId),
      archived: c.archived === true,
      cwd: str(c.external_cwd ?? c.externalCwd ?? (record(c.worktree) ? c.worktree.path : undefined)),
      warning: str(result.warning),
      hasMore: start > 0 || !!gap,
      subagents: [],
      updatedAt: time(c.updated_at ?? c.updatedAt),
      ...(todos?.length ? { todos } : {}),
      ...(plan ? { plan } : {}),
      ...(goal ? { goal } : {}),
      ...(contextUsage ? { contextUsage } : {}),
      ...(compactions?.length ? { compactions } : {}),
    },
  }
}

export function appendHistory(window: Window, raw: unknown): Window {
  const r = object(raw)
  check(
    r.success === true && r.revision === window.chat.revision && r.history_source === window.source,
    '对话已变化，请刷新后重新加载',
  )
  const start = integer(r.start)
  const page = messages(r.messages)
  const before = window.gap?.end ?? window.start
  check(start < before && r.end === before && page.length === before - start)
  const insert = window.gap ? window.gap.start - window.start : 0
  const all = window.chat.messages.slice()
  const missing = window.gap?.start ?? 0
  all.splice(insert, 0, ...page.slice(Math.max(0, missing - start)))
  const gap = window.gap && start > missing ? { ...window.gap, end: start } : undefined
  const nextStart = window.gap ? window.start : start
  return {
    ...window,
    start: nextStart,
    gap,
    chat: { ...window.chat, messages: unique(all), hasMore: nextStart > 0 || !!gap },
  }
}

export function sameRequest(a: Pending, b: Pending) {
  return (
    a.conversationId === b.conversationId &&
    a.runId === b.runId &&
    a.interactionId === b.interactionId &&
    a.kind === b.kind
  )
}

export function sameApproval(a: Pending, b: Pending) {
  return (
    a.kind !== 'input' &&
    sameRequest(a, b) &&
    a.toolCallId === b.toolCallId &&
    a.title === b.title &&
    a.source === b.source &&
    a.serverId === b.serverId &&
    a.sensitivity === b.sensitivity &&
    a.target === b.target &&
    a.details === b.details
  )
}

export function pendingRows(
  raw: unknown,
  previous: Pending[],
  now: number,
  environmentId?: string,
): Pending[] {
  const next = new Map<string, Pending>()
  for (const r of rows(raw)) {
    if (environmentId && r.environmentId != null) check(r.environmentId === environmentId, 'MISMATCH')
    const kind = r.kind
    check(kind === 'consent' || kind === 'approval' || kind === 'input')
    const req = {
      interactionId: id(r.interactionId),
      conversationId: id(r.conversationId),
      runId: id(r.runId),
      kind,
    }
    const old = previous.find(
      (p) =>
        p.interactionId === r.interactionId &&
        p.runId === r.runId &&
        p.conversationId === r.conversationId &&
        p.kind === kind,
    )
    next.set(
      JSON.stringify([req.conversationId, req.runId, req.interactionId]),
      old ?? { ...req, kind, createdAt: now },
    )
  }
  return [...next.values()].sort((a, b) => a.createdAt - b.createdAt)
}

export function noticeRows(raw: unknown, environmentId?: string) {
  const feed = object(raw)
  if (environmentId && feed.environmentId != null) check(feed.environmentId === environmentId, 'MISMATCH')
  const notices = unique(
    rows(feed.items).map((n): Notice => {
      if (environmentId && n.environmentId != null) check(n.environmentId === environmentId, 'MISMATCH')
      const kind = n.kind
      check(
        kind === 'completed' ||
          kind === 'failed' ||
          kind === 'interrupted' ||
          kind === 'approval' ||
          kind === 'question',
      )
      return {
        id: id(n.id),
        conversationId: id(n.conversationId),
        kind,
        read: n.read === true,
        title: str(n.title),
        createdAt: time(n.createdAt),
        messageId: str(n.messageId),
        interactionId: str(n.interactionId),
        runId: str(n.runId),
      }
    }),
  )
  return { notices, unread: integer(feed.unread), notificationsEnabled: feed.notificationsEnabled === true }
}

function request(conversationId: string, runId: string, item: ChatPendingInteractionSnapshot): Pending {
  const base = { conversationId, runId, createdAt: Date.now() }
  switch (item.type) {
    case 'session_consent_requested':
      return { ...base, kind: 'consent', interactionId: runId }
    case 'user_prompt_requested':
      return {
        ...base,
        kind: 'input',
        interactionId: item.interactionId,
        title: item.prompt.title ?? undefined,
        questions: item.prompt.questions.map((q) => (q.isSecret ? { ...q, defaultValue: undefined } : q)),
      }
    case 'tool_approval_requested':
      return {
        ...base,
        kind: 'approval',
        interactionId: item.interactionId,
        title: item.name,
        target: item.target ?? undefined,
        details: item.argumentsPreview,
        toolCallId: item.toolCallId,
        source: item.source,
        serverId: item.serverId ?? undefined,
        sensitivity: item.sensitivity,
      }
  }
}

export function eventValue(raw: unknown): ChatProtocolEvent {
  check(validateEvent(raw))
  return raw
}

export function syncValue(raw: unknown, cid: string): ChatSyncResult {
  check(validateSync(raw))
  for (const run of raw.runs) {
    if (run.kind === 'snapshot') {
      const s = run.snapshot
      check(s.conversationId === cid && s.protocolVersion === 1)
      check(s.status === 'running' ? !s.terminal : s.terminal?.type === 'run_' + s.status)
    } else {
      check(run.events.every((e) => e.runId === run.runId && e.conversationId === cid))
    }
  }
  return raw
}

export function requests(sync: ChatSyncResult) {
  return sync.runs.flatMap((r) =>
    r.kind === 'snapshot' && r.snapshot.status === 'running'
      ? r.snapshot.pendingInteractions.map((p) => request(r.snapshot.conversationId, r.snapshot.runId, p))
      : [],
  )
}

function subagent(event: ChatSubagentSnapshot): Subagent {
  return {
    id: event.taskId,
    name: event.name,
    status: event.status,
    ...(event.model ? { model: event.model } : {}),
    activity: event.preview ?? event.steps.at(-1),
  }
}

function update<T extends { id: string }>(items: T[], item: T) {
  const i = items.findIndex((t) => t.id === item.id)
  if (i < 0) return [...items, item]
  const next = items.slice()
  next[i] = item
  return next
}

export function restore(window: Window, s: ChatRunSnapshot) {
  const old = window.runs.get(s.runId)
  if (old && old.seq >= s.lastSeq) return
  const terminal = s.status !== 'running'
  window.runs.set(s.runId, { messageId: s.messageId, seq: s.lastSeq, terminal })
  const chat = window.chat
  if (terminal && !chat.messages.some((m) => m.id === s.messageId && m.streaming)) return
  const existing = chat.messages.find((m) => m.id === s.messageId)
  const reasoning = s.reasoning || existing?.reasoning
  const message: Message = {
    id: s.messageId,
    role: 'assistant',
    streaming: !terminal,
    createdAt: existing?.createdAt ?? chat.updatedAt,
    content: s.terminal?.full ?? s.content,
    ...(reasoning ? { reasoning } : {}),
    ...(existing?.attachments ? { attachments: existing.attachments } : {}),
    ...(existing?.artifacts ? { artifacts: existing.artifacts } : {}),
    error: s.terminal?.type === 'run_failed' ? s.terminal.error : undefined,
    tools: s.tools.map(tool),
  }
  const nextMessages =
    s.terminal?.type === 'run_completed' && s.terminal.withdrawn
      ? chat.messages.filter((m) => m.id !== message.id)
      : update(chat.messages, message)
  const runId = terminal ? Array.from(window.runs).find(([, run]) => !run.terminal)?.[0] : s.runId
  const todos = parseTodos(s.todoState) ?? chat.todos
  const plan = parsePlan(s.planState) ?? chat.plan
  const contextUsage = parseContextUsage(s.contextUsage) ?? chat.contextUsage
  const compactionMarker = parseCompactionMarker(s.compaction?.boundary)
  const compactions = compactionMarker ? update(chat.compactions ?? [], compactionMarker) : chat.compactions
  const compactionError = str(s.compaction?.error)
  window.chat = {
    ...chat,
    messages: nextMessages,
    runId,
    subagents: s.subagents.map(subagent),
    statusNote: !terminal ? (s.statusNote ?? undefined) : runId ? chat.statusNote : undefined,
    retryStatus: !terminal ? s.retryStatus : runId ? chat.retryStatus : undefined,
    compacting: !terminal ? isCompactingPhase(s.compaction?.phase) : runId ? chat.compacting : false,
    compactionError:
      compactionError ?? (s.compaction && !isCompactingPhase(s.compaction.phase) ? undefined : chat.compactionError),
    cliConnectingAgent: !terminal ? (s.cliConnectingAgent ?? undefined) : runId ? chat.cliConnectingAgent : undefined,
    ...(todos ? { todos } : {}),
    ...(plan ? { plan } : {}),
    ...(contextUsage ? { contextUsage } : {}),
    ...(compactions ? { compactions } : {}),
  }
}

export function syncRequest(cid: string, w?: Window) {
  return {
    request: {
      conversationId: cid,
      protocolVersion: 1,
      cursors: w ? Array.from(w.runs, ([runId, run]) => ({ runId, lastSeq: run.seq })) : [],
      ...(w?.source ? { after: { revision: w.historyRevision, source: w.source } } : {}),
    },
  }
}

/** A gap never advances state. The caller must catch up from the last committed sequence. */
export function applyEvent(w: Window, event: ChatProtocolEvent): 'gap' | 'changed' | 'settled' | 'ignored' {
  const chat = w.chat
  check(event.conversationId === chat.id && event.protocolVersion === 1)
  if (event.scope === 'conversation') {
    if (event.revision < chat.revision) return 'ignored'
    if (event.revision > chat.revision + 1) return 'gap'
    let nextChat: Chat = { ...chat, revision: event.revision }
    if (event.type === 'title_updated') nextChat = { ...nextChat, title: event.title }
    else if (event.type === 'todo_updated') nextChat = { ...nextChat, todos: parseTodos(event.todoState) }
    else if (event.type === 'plan_updated') nextChat = { ...nextChat, plan: parsePlan(event.planState) }
    else if (event.type === 'goal_updated') nextChat = { ...nextChat, goal: parseGoal(event.goalState) }
    else if (event.type === 'context_updated') {
      const ctxUsage = parseContextUsage(event.contextState) ?? nextChat.contextUsage
      const bounds =
        (record(event.contextState) ? parseTimelineBoundaries(event.contextState as Row) : undefined) ??
        nextChat.compactions
      nextChat = { ...nextChat, contextUsage: ctxUsage, compactions: bounds }
    }
    w.chat = nextChat
    return 'changed'
  }
  const run = w.runs.get(event.runId)
  if (run && (run.terminal || run.seq >= event.seq)) return 'ignored'
  if (
    (!run && (event.type !== 'run_started' || event.seq !== 1 || event.baseRevision > chat.revision)) ||
    (run && (run.seq + 1 !== event.seq || event.messageId !== run.messageId))
  )
    return 'gap'
  let message = chat.messages.find((m) => m.id === event.messageId)
  if (!message)
    message = { id: event.messageId, content: '', role: 'assistant', streaming: true, createdAt: Date.now() }
  let next: Message = message
  let terminal = false,
    subagents = chat.subagents,
    revision = chat.revision,
    statusNote = chat.statusNote,
    retryStatus = chat.retryStatus,
    compacting = chat.compacting,
    compactionError = chat.compactionError,
    cliConnectingAgent = chat.cliConnectingAgent,
    todos = chat.todos,
    plan = chat.plan,
    contextUsage = chat.contextUsage,
    compactions = chat.compactions
  switch (event.type) {
    case 'run_started':
      next = { ...message, streaming: true }
      statusNote = undefined
      retryStatus = undefined
      compacting = false
      compactionError = undefined
      cliConnectingAgent = undefined
      break
    case 'text_delta':
      next = { ...message, content: message.content + event.delta }
      cliConnectingAgent = undefined
      break
    case 'text_segment_replaced':
      next = { ...message, content: event.content }
      break
    case 'reasoning_delta':
      next = { ...message, reasoning: (message.reasoning ?? '') + event.delta }
      cliConnectingAgent = undefined
      break
    case 'tool_updated':
      next = { ...message, tools: update(message.tools ?? [], tool(event.tool)) }
      cliConnectingAgent = undefined
      break
    case 'stream_attempt_discarded':
      return 'gap'
    case 'subagent_updated':
      subagents = update(subagents, subagent(event))
      break
    case 'status_note_updated':
      statusNote = event.note ?? undefined
      retryStatus = event.retry
      break
    case 'compaction_updated': {
      compacting = isCompactingPhase(event.phase)
      const errText = str(event.error)
      if (errText) compactionError = errText
      else if (compacting || event.boundary || /^(completed|done|idle)$/i.test(event.phase)) {
        compactionError = undefined
      }
      const marker = parseCompactionMarker(event.boundary)
      if (marker) compactions = update(compactions ?? [], marker)
      break
    }
    case 'todo_updated':
      todos = parseTodos(event.todoState)
      break
    case 'plan_updated':
      plan = parsePlan(event.planState)
      break
    case 'context_usage_updated':
      contextUsage = parseContextUsage(event.usage) ?? contextUsage
      break
    case 'cli_connection_updated':
      cliConnectingAgent = event.agent ?? undefined
      break
    case 'run_completed':
    case 'run_cancelled':
    case 'run_failed':
      terminal = true
      next = {
        ...message,
        content: event.full,
        streaming: false,
        error: event.type === 'run_failed' ? event.error : undefined,
      }
      revision = Math.max(revision, event.conversationRevision)
      break
  }
  w.runs.set(event.runId, { messageId: event.messageId, seq: event.seq, terminal })
  const runId = terminal ? Array.from(w.runs).find(([, r]) => !r.terminal)?.[0] : event.runId
  if (!runId) {
    statusNote = undefined
    retryStatus = undefined
    compacting = false
    cliConnectingAgent = undefined
  }
  if (
    next === message &&
    chat.runId === runId &&
    chat.subagents === subagents &&
    chat.statusNote === statusNote &&
    chat.retryStatus === retryStatus &&
    chat.compacting === compacting &&
    chat.compactionError === compactionError &&
    chat.cliConnectingAgent === cliConnectingAgent &&
    chat.todos === todos &&
    chat.plan === plan &&
    chat.contextUsage === contextUsage &&
    chat.compactions === compactions
  )
    return 'ignored'
  const withdrawn = event.type === 'run_completed' && event.withdrawn
  w.chat = {
    ...chat,
    revision,
    subagents,
    runId,
    statusNote,
    retryStatus,
    compacting,
    compactionError,
    cliConnectingAgent,
    todos,
    plan,
    contextUsage,
    compactions,
    messages: withdrawn ? chat.messages.filter((m) => m.id !== message.id) : update(chat.messages, next),
  }
  return terminal ? 'settled' : 'changed'
}

export function recover(current: Window, result: ChatSyncResult) {
  if (result.missingRunIds.length || result.conversationRevision === null) return false
  const w = { ...current, runs: new Map(current.runs) }
  const history = result.historyReplay
  if (history) {
    if (history.after.revision !== w.historyRevision || history.after.source !== w.source) return false
    for (const patch of history.patches) {
      if (patch.revision !== w.historyRevision + 1) return false
      w.historyRevision = patch.revision
      if (patch.revision < w.chat.revision) continue
      let nextChat: Chat = { ...w.chat, revision: patch.revision, updatedAt: time(patch.updatedAt) }
      for (const e of patch.events) {
        if (e.type === 'title_updated') nextChat = { ...nextChat, title: e.title }
        else if (e.type === 'todo_updated') nextChat = { ...nextChat, todos: parseTodos(e.todoState) }
        else if (e.type === 'plan_updated') nextChat = { ...nextChat, plan: parsePlan(e.planState) }
        else if (e.type === 'goal_updated') nextChat = { ...nextChat, goal: parseGoal(e.goalState) }
        else if (e.type === 'context_updated') {
          const ctxUsage = parseContextUsage(e.contextState) ?? nextChat.contextUsage
          const bounds =
            (record(e.contextState) ? parseTimelineBoundaries(e.contextState as Row) : undefined) ??
            nextChat.compactions
          nextChat = { ...nextChat, contextUsage: ctxUsage, compactions: bounds }
        }
      }
      w.chat = nextChat
    }
    if (
      history.through.revision !== w.historyRevision ||
      history.through.revision !== result.conversationRevision
    )
      return false
    w.source = history.through.source
  }
  for (const r of result.runs) {
    if (r.kind === 'snapshot') restore(w, r.snapshot)
    else {
      for (const e of r.events) if (applyEvent(w, e) === 'gap') return false
      if ((w.runs.get(r.runId)?.seq ?? -1) < r.throughSeq) return false
    }
  }
  if (result.conversationRevision !== w.chat.revision || (w.source && w.historyRevision !== w.chat.revision))
    return false
  Object.assign(current, w)
  return true
}

function optionalEpochMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value < 1e12 ? value * 1000 : value
}

export function delegationRows(value: unknown, parent: string): Subagent[] {
  return unique(
    rows(object(value).children).map((r) => {
      const threadId = id(r.threadId)
      check(threadId !== parent)
      const status = id(r.status)
      const parentMessageId = str(r.parentMessageId)
      const rawCreatedAt = optionalEpochMs(r.createdAt)
      const startedAt = optionalEpochMs(r.startedAt)
      const finishedAt = optionalEpochMs(r.finishedAt)
      const result = str(r.result)?.slice(0, 8192)
      const error = str(r.error)?.slice(0, 2048)
      return {
        id: id(r.taskId),
        currentTaskId: id(r.currentTaskId),
        threadId,
        ...(parentMessageId ? { parentMessageId } : {}),
        ...(rawCreatedAt !== undefined ? { createdAt: rawCreatedAt } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(finishedAt !== undefined ? { finishedAt } : {}),
        ...(result ? { result } : {}),
        ...(error ? { error } : {}),
        name: str(r.title) ?? threadId,
        runtime: str(r.runtime),
        model: str(r.model),
        status,
        waitingForInput: r.waitingForInput === true,
        activity: str(r.activity ?? r.error ?? r.result)?.slice(0, 2048),
        cancellable: ['queued', 'running', 'steering', 'waiting_for_children'].includes(status),
      }
    }),
  )
}
