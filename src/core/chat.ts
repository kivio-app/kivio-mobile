import type {
  ChatPendingInteractionSnapshot,
  ChatProtocolEvent,
  ChatRunEventEnvelope,
  ChatRunSnapshot,
  ChatSubagentSnapshot,
  ChatSyncResult,
} from '../generated/chatProtocol'
import { validateEvent, validateSync } from '../generated/validators'
import type {
  AgentHandoff,
  AgentIdentity,
  Artifact,
  BotDirectMessageRef,
  Chat,
  CompactionMarker,
  ContextUsage,
  ConversationLinkOrigin,
  ConversationMovedTo,
  DegradedAnswer,
  DelegationParent,
  ForkOrigin,
  GoalState,
  HtmlRenderRef,
  Message,
  ReplyUsage,
  MessageSegment,
  Notice,
  Pending,
  PlanState,
  ScheduledRunRef,
  Subagent,
  TodoItem,
  TurnModelSelection,
  TurnModelTransition,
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
function parseArtifact(raw: unknown): Artifact | undefined {
  if (!record(raw)) return undefined
  const name = str(raw.name)
  const mimeType = str(raw.mimeType ?? raw.mime_type) ?? 'application/octet-stream'
  if (!name) return undefined
  const dataUrlRaw = str(raw.dataUrl ?? raw.data_url)
  const dataUrl = dataUrlRaw && dataUrlRaw.startsWith('data:') && dataUrlRaw.length <= 2 * 1024 * 1024 ? dataUrlRaw : undefined
  const sizeBytes = typeof raw.sizeBytes === 'number' ? raw.sizeBytes : typeof raw.size_bytes === 'number' ? raw.size_bytes : undefined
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
  if (!record(raw)) return undefined
  const target =
    raw.type === 'html_render'
      ? raw
      : record(raw.htmlRender)
        ? raw.htmlRender
        : record(raw.kivioMcpResult) && raw.kivioMcpResult.type === 'html_render'
          ? raw.kivioMcpResult
          : undefined
  if (!target) return undefined
  const attachmentId = str(target.attachmentId ?? target.attachment_id)
  if (!attachmentId || !/^htmlrender-[0-9a-fA-F-]{8,64}$/.test(attachmentId)) return undefined
  const title = str(target.title)?.trim() || 'HTML'
  const height = typeof target.height === 'number' && Number.isFinite(target.height) ? Math.min(2000, Math.max(80, Math.round(target.height))) : 360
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
      st === 'in_progress' || st === 'completed' || st === 'cancelled' || st === 'pending'
        ? st
        : 'pending'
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
    title: doc ? str(doc.title) : undefined,
    path: doc ? str(doc.path) : undefined,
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
  const windowTokens = typeof rawWindow === 'number' && Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : undefined
  const rawCache = raw.cacheReadTokens ?? raw.cache_read_tokens
  const cacheRead = typeof rawCache === 'number' && Number.isFinite(rawCache) && rawCache > 0 ? rawCache : undefined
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

const RECEIPT_TOOL_NAME_RE =
  /(?:^|__|[_./:])(?:bot_send|schedule(?:_\w+)?|kivio_schedule_webhook|kivio_thread_launch|create_threads|kivio_thread_transfer|send_to_user|tool_call|use_tool|execute|write|user_steer|user_follow_up)(?: \(MCP\))?$/i

function isKivioServerName(value?: string): boolean {
  return Boolean(value && /^(?:kivio[-_]server|kivio)$/i.test(value.trim()))
}

function hasKivioEnvelopeServer(raw: Record<string, unknown>): boolean {
  for (const candidate of [raw.rawInput, raw.args]) {
    if (!record(candidate) || typeof candidate.CommandLine === 'string') continue
    if (isKivioServerName(str(candidate.ServerName))) return true
  }
  return false
}

function sanitizeStructuredValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return value.length > 8192 ? value.slice(0, 8192) : value
  if (depth >= 7) return undefined
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (let i = 0; i < Math.min(value.length, 32); i++) {
      const item = sanitizeStructuredValue(value[i], depth + 1)
      if (item !== undefined) out.push(item)
    }
    return out
  }
  if (record(value)) {
    const out: Record<string, unknown> = {}
    let count = 0
    for (const [k, v] of Object.entries(value)) {
      if (k === 'dataUrl' || k === 'data_url' || k === 'base64') continue
      if (count >= 40) break
      const cleaned = sanitizeStructuredValue(v, depth + 1)
      if (cleaned !== undefined) {
        out[k] = cleaned
        count++
      }
    }
    return out
  }
  return undefined
}

function parseReceiptStructured(
  raw: unknown,
  toolName: string,
  source?: string,
  serverId?: string,
  serverName?: string,
): Record<string, unknown> | undefined {
  if (!record(raw)) return undefined
  if (source === 'native' && raw.type === 'image_read') return { type: raw.type }
  // Presentation IDs are part of the desktop timeline. Keep only the
  // display fields of the native envelope (never arbitrary tool payloads).
  if (source === 'native' && toolName === 'present_artifacts' && raw.type === 'artifact_presentation') {
    const ids = raw.artifactIds ?? raw.artifact_ids
    if (!Array.isArray(ids)) return undefined
    return {
      type: raw.type,
      artifactIds: [...new Set(ids.flatMap(id => typeof id === 'string' && id.trim() ? [id.trim()] : []))],
      ...(raw.mode === 'prepare' || raw.mode === 'preview' ? { mode: raw.mode } : {}),
      ...(typeof raw.caption === 'string' && raw.caption.trim() ? { caption: raw.caption.trim() } : {}),
    }
  }
  const hasExplicitReceipt =
    'botDirectMessage' in raw ||
    'kivioMcpResult' in raw ||
    'kivioMcpText' in raw ||
    'kivioMessage' in raw ||
    raw.type === 'user_steer' ||
    raw.type === 'user_follow_up'
  const isCallMcpWrapper =
    str(raw.name) === 'call_mcp_tool' ||
    str(raw.toolName) === 'call_mcp_tool' ||
    toolName === 'call_mcp_tool' ||
    /^MCP Tool\s+/i.test(toolName)
  const isKivioOrReceiptTool =
    hasExplicitReceipt ||
    isKivioServerName(serverId) ||
    isKivioServerName(serverName) ||
    (isCallMcpWrapper && hasKivioEnvelopeServer(raw)) ||
    RECEIPT_TOOL_NAME_RE.test(toolName) ||
    ((raw.sessionUpdate === 'tool_call' || raw.sessionUpdate === 'tool_call_update') &&
      !isCallMcpWrapper &&
      /kivio|bot_send|schedule|tool_call|use_tool|execute/i.test(
        `${toolName} ${str(raw.name) ?? ''} ${str(raw.toolName) ?? ''} ${str(raw.title) ?? ''} ${str(raw.toolCallId) ?? ''}`,
      ))
  if (!isKivioOrReceiptTool && source !== 'native') return undefined
  if (!isKivioOrReceiptTool) return undefined
  const sanitized = sanitizeStructuredValue(raw, 0)
  return record(sanitized) && Object.keys(sanitized).length > 0 ? sanitized : undefined
}

function tool(raw: unknown): Tool {
  const t = object(raw)
  const status = id(t.status)
  const name = id(t.name)
  const source = str(t.source)
  const serverId = str(t.server_id ?? t.serverId)
  const serverName = str(t.server_name ?? t.serverName)
  const sensitive = !!t.sensitive || /ask_user|credential|login|password/i.test(String(t.name))
  const rawStructured = t.structured_content ?? t.structuredContent
  const artifacts = !sensitive ? parseArtifacts(t.artifacts) : undefined
  const htmlRender = !sensitive ? parseHtmlRender(rawStructured, status) : undefined
  const structured = !sensitive ? parseReceiptStructured(rawStructured, name, source, serverId, serverName) : undefined
  const argCap = structured || isKivioServerName(serverId) || RECEIPT_TOOL_NAME_RE.test(name) ? 4096 : 1024
  return {
    id: id(t.id),
    name,
    status,
    ...(source ? { source } : {}),
    ...(serverId ? { serverId } : {}),
    ...(serverName ? { serverName } : {}),
    ...(!sensitive
      ? {
          output: str(t.result_preview ?? t.resultPreview)?.slice(0, 16384),
          error: str(t.error)?.slice(0, 1024),
          arguments: str(t.argumentsPreview ?? t.arguments)?.slice(0, argCap),
          ...(artifacts ? { artifacts } : {}),
          ...(htmlRender ? { htmlRender } : {}),
          ...(structured ? { structured } : {}),
        }
      : {}),
  }
}

function isCompactingPhase(phase?: string | null): boolean {
  return Boolean(phase && !/^(completed|done|failed|idle|cancelled)$/i.test(phase.trim()))
}

// Kivio stores provider counts for a whole reply in usage. anchor_usage
// only describes the last model call, and context_state covers the thread.
function readReplyUsage(message: Row): ReplyUsage | undefined {
  const count = (n: unknown, limit = 999_999_999) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= limit ? n : undefined
  if (message.role !== 'assistant') return
  const usage = record(message.usage) ? message.usage : {}
  const durationMs = count(message.run_duration_ms ?? message.runDurationMs, 604_800_000)
  const inputTokens = count(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens)
  const outputTokens = count(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens)
  const total = count(usage.total_tokens ?? usage.totalTokens)
  const totalTokens = total && total >= (inputTokens ?? 0) + (outputTokens ?? 0) ? total : undefined
  if (!durationMs && !inputTokens && !outputTokens && !totalTokens) return
  return { ...(durationMs ? {durationMs} : {}), ...(inputTokens ? {inputTokens} : {}),
    ...(outputTokens ? {outputTokens} : {}), ...(totalTokens ? {totalTokens} : {}) }
}

function parseTurnModelSelection(raw: unknown): TurnModelSelection | undefined {
  if (!record(raw)) return undefined
  const provider = str(raw.provider)?.trim()
  const providerName = str(raw.provider_name ?? raw.providerName)?.trim()
  const model = str(raw.model)?.trim()
  const modelName = str(raw.model_name ?? raw.modelName)?.trim()
  const effort = str(raw.effort)?.trim()
  if (!provider && !providerName && !model && !modelName && !effort) return undefined
  return {
    ...(provider ? { provider } : {}),
    ...(providerName ? { providerName } : {}),
    ...(model ? { model } : {}),
    ...(modelName ? { modelName } : {}),
    ...(effort ? { effort } : {}),
  }
}

function formatTurnModelSelectionLabel(sel: TurnModelSelection): string | undefined {
  const name = sel.modelName || sel.model || sel.providerName
  if (!name) return undefined
  return sel.effort ? `${name} · ${sel.effort}` : name
}

function parseTurnModel(raw: unknown): { label?: string; transition?: TurnModelTransition } {
  if (typeof raw === 'string') {
    const label = raw.trim() || undefined
    return { label }
  }
  if (!record(raw)) return {}
  const current = parseTurnModelSelection(record(raw.current) ? raw.current : raw)
  if (!current) return {}
  const previous = parseTurnModelSelection(raw.previous)
  const label = formatTurnModelSelectionLabel(current)
  return {
    ...(label ? { label } : {}),
    ...(previous ? { transition: { current, previous } } : {}),
  }
}

function parseBotDirectMessageRef(raw: unknown): BotDirectMessageRef | undefined {
  if (!record(raw)) return undefined
  const messageId = str(raw.messageId ?? raw.message_id)?.trim()
  const threadId = str(raw.threadId ?? raw.thread_id)?.trim()
  const senderBotId = str(raw.senderBotId ?? raw.sender_bot_id)?.trim()
  const recipientBotId = str(raw.recipientBotId ?? raw.recipient_bot_id)?.trim()
  if (!messageId || !threadId || !senderBotId || !recipientBotId) return undefined
  return { messageId, threadId, senderBotId, recipientBotId }
}

function parseScheduledRun(raw: unknown): ScheduledRunRef | undefined {
  if (!record(raw)) return undefined
  const taskId = str(raw.taskId ?? raw.task_id)?.trim()
  const taskName = str(raw.taskName ?? raw.task_name ?? raw.name)?.trim()
  const runId = str(raw.runId ?? raw.run_id)?.trim()
  const trigger = str(raw.trigger)?.trim()
  if (!taskId && !taskName && !runId && !trigger) return undefined
  return {
    ...(taskId ? { taskId } : {}),
    ...(taskName ? { taskName } : {}),
    ...(runId ? { runId } : {}),
    ...(trigger ? { trigger } : {}),
  }
}

function parseDegradedAnswer(raw: unknown): DegradedAnswer | undefined {
  if (!record(raw)) return undefined
  const kind = str(raw.kind)?.trim()
  const reason = str(raw.reason)?.trim()
  const detail = str(raw.detail)?.trim()
  const text = str(raw.text)?.trim()
  if (!reason && !text && !detail) return undefined
  return {
    kind: kind || 'unknown',
    reason: reason || text || 'Reply degraded',
    ...(detail ? { detail: detail.slice(0, 1024) } : {}),
    ...(text ? { text: text.slice(0, 1024) } : {}),
  }
}

function parseAgentIdentity(raw: unknown): AgentIdentity | undefined {
  if (!record(raw)) return undefined
  const rawKind = str(raw.kind)?.trim()
  const kind: AgentIdentity['kind'] =
    rawKind === 'external' ? 'external' : rawKind === 'chat' ? 'chat' : 'builtin'
  const identityId =
    kind === 'external'
      ? str(raw.agent_id ?? raw.agentId ?? raw.id)?.trim()
      : str(raw.provider_id ?? raw.providerId ?? raw.id)?.trim()
  const name = str(raw.name)?.trim()
  const model = str(raw.model)?.trim()
  if (!identityId && !name && !model) return undefined
  return {
    kind,
    ...(identityId ? { id: identityId } : {}),
    ...(name ? { name } : {}),
    ...(model ? { model } : {}),
  }
}

function parseAgentHandoffs(raw: unknown): AgentHandoff[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const list: AgentHandoff[] = []
  for (const item of raw) {
    if (!record(item)) continue
    const afterMessageId = str(item.after_message_id ?? item.afterMessageId)?.trim()
    const from = parseAgentIdentity(item.from)
    const to = parseAgentIdentity(item.to)
    if (!afterMessageId || !from || !to) continue
    list.push({ afterMessageId, from, to })
  }
  return list.length ? list : undefined
}

function parseForkOrigin(raw: unknown): ForkOrigin | undefined {
  if (!record(raw)) return undefined
  const conversationId = str(raw.conversation_id ?? raw.conversationId)?.trim()
  if (!conversationId) return undefined
  const messageId = str(raw.message_id ?? raw.messageId)?.trim()
  const title = str(raw.title ?? raw.conversation_title ?? raw.conversationTitle)?.trim()
  return {
    conversationId,
    ...(messageId ? { messageId } : {}),
    ...(title ? { title } : {}),
  }
}

function parseMovedTo(raw: unknown): ConversationMovedTo | undefined {
  if (!record(raw)) return undefined
  const handoffId = str(raw.handoffId ?? raw.handoff_id)?.trim()
  const movedToEnvironmentId = str(raw.movedToEnvironmentId ?? raw.moved_to_environment_id)?.trim()
  const movedToLabel = str(raw.movedToLabel ?? raw.moved_to_label)?.trim()
  const movedToThreadId = str(raw.movedToThreadId ?? raw.moved_to_thread_id)?.trim()
  if (!handoffId && !movedToEnvironmentId && !movedToLabel && !movedToThreadId) return undefined
  return {
    ...(handoffId ? { handoffId } : {}),
    ...(movedToEnvironmentId ? { movedToEnvironmentId } : {}),
    ...(movedToLabel ? { movedToLabel } : {}),
    ...(movedToThreadId ? { movedToThreadId } : {}),
  }
}

function parseLinkOrigin(raw: unknown): ConversationLinkOrigin | undefined {
  if (!record(raw)) return undefined
  const linkId = str(raw.linkId ?? raw.link_id)?.trim()
  const environmentId = str(raw.environmentId ?? raw.environment_id)?.trim()
  const label = str(raw.label)?.trim()
  const access = str(raw.access)?.trim()
  const fenced = raw.fenced === true
  if (!linkId && !environmentId && !label && !access && !fenced) return undefined
  return {
    ...(linkId ? { linkId } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(label ? { label } : {}),
    ...(access ? { access } : {}),
    ...(fenced ? { fenced: true } : {}),
  }
}

export function isRetiredBotRelay(content: string | undefined | null, inBotConversation = true): boolean {
  const text = content?.trimStart() ?? ''
  if (!text) return false
  if (text.startsWith('[跨数字员工请求 · ') && text.includes('<peer_bot_message')) return true
  if (inBotConversation && text.startsWith('[跨数字员工问题回执 · ') && text.includes('<peer_bot_reply')) return true
  return false
}

function deduplicateBotDirectMessages(list: Message[]): Message[] {
  let seenDmIds: Set<string> | undefined
  let changed = false
  const out: Message[] = []
  for (const m of list) {
    const dmId = m.botDirectMessage?.messageId
    if (dmId) {
      seenDmIds ??= new Set()
      if (seenDmIds.has(dmId)) {
        changed = true
        continue
      }
      seenDmIds.add(dmId)
    }
    out.push(m)
  }
  return changed ? out : list
}

function mergeArtifacts(a?: Artifact[], b?: Artifact[]): Artifact[] | undefined {
  if (!a?.length) return b?.length ? b : undefined
  if (!b?.length) return a
  const seen = new Set<string>()
  const merged: Artifact[] = []
  for (const item of [...a, ...b]) {
    const key = item.id || item.path || item.name
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  return merged.length ? merged : undefined
}

function parseSegment(raw: unknown): MessageSegment | undefined {
  if (!record(raw)) return undefined
  const segId = safeTokenId(raw.id)
  if (!segId) return undefined
  const phase = str(raw.phase) ?? 'plain'
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0
  const rawStep = raw.stepNumber ?? raw.step_number
  const stepNumber = typeof rawStep === 'number' && Number.isFinite(rawStep) ? rawStep : undefined
  const round = typeof raw.round === 'number' && Number.isFinite(raw.round) ? raw.round : undefined
  const kind = raw.kind
  if (record(kind) && record(kind.subagent)) {
    const sub = kind.subagent
    const agentId = str(sub.agentId ?? sub.agent_id)?.trim()
    const name = str(sub.name)?.trim() || agentId
    const status = str(sub.status)?.trim() || 'completed'
    const parentToolCallId = str(sub.parentToolCallId ?? sub.parent_tool_call_id)?.trim()
    if (!agentId || !name) return undefined
    return {
      id: segId,
      kind: 'subagent',
      phase,
      order,
      ...(stepNumber !== undefined ? { stepNumber } : {}),
      ...(round !== undefined ? { round } : {}),
      subagent: {
        agentId,
        name,
        status,
        ...(parentToolCallId ? { parentToolCallId } : {}),
      },
    }
  }
  if (kind !== 'text' && kind !== 'reasoning' && kind !== 'tool') return undefined
  const text = typeof raw.text === 'string' ? raw.text : undefined
  const toolCallId = str(raw.toolCallId ?? raw.tool_call_id)
  return {
    id: segId,
    kind,
    phase,
    order,
    ...(stepNumber !== undefined ? { stepNumber } : {}),
    ...(round !== undefined ? { round } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(toolCallId ? { toolCallId } : {}),
  }
}

function parseSegments(raw: unknown): MessageSegment[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const list = raw.map(parseSegment).filter((item): item is MessageSegment => !!item)
  if (!list.length) return undefined
  return list.sort((a, b) => a.order - b.order)
}

function nextSegmentOrder(segments: MessageSegment[] | undefined): number {
  if (!segments?.length) return 1
  return segments.reduce((max, seg) => Math.max(max, seg.order), 0) + 1
}

function upsertSegment(
  segments: MessageSegment[] | undefined,
  incoming: MessageSegment,
  delta = '',
): MessageSegment[] {
  const list = segments ? segments.slice() : []
  let idx = -1
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const s = list[i]!
    if (
      s.id === incoming.id ||
      (incoming.kind === 'tool' && s.kind === 'tool' && !!incoming.toolCallId && s.toolCallId === incoming.toolCallId)
    ) {
      idx = i
      break
    }
  }
  const existing = idx >= 0 ? list[idx] : undefined
  const nextText =
    incoming.kind === 'tool'
      ? incoming.text ?? existing?.text
      : (() => {
          if (existing) {
            if (!delta && incoming.text !== undefined && incoming.text.length >= (existing.text?.length ?? 0)) {
              return incoming.text
            }
            return `${existing.text ?? incoming.text ?? ''}${delta}`
          }
          const base = incoming.text ?? ''
          const append = base && delta && base.endsWith(delta) ? '' : delta
          return `${base}${append}`
        })()
  const merged: MessageSegment = {
    ...existing,
    ...incoming,
    ...(nextText !== undefined ? { text: nextText } : {}),
  }
  if (idx >= 0) {
    list[idx] = merged
  } else {
    list.push(merged)
  }
  return list.sort((a, b) => a.order - b.order)
}

function upsertToolSegment(segments: MessageSegment[] | undefined, toolId: string, round?: number): MessageSegment[] {
  if (segments?.some((s) => s.kind === 'tool' && s.toolCallId === toolId)) return segments
  return upsertSegment(segments, {
    id: `seg_tool_${toolId}`,
    kind: 'tool',
    phase: 'tool_loop',
    order: nextSegmentOrder(segments),
    ...(round !== undefined ? { round } : {}),
    toolCallId: toolId,
  })
}

function messages(raw: unknown, inBotConversation = false): { list: Message[]; wireCount: number } {
  const rawRows = rows(raw)
  const decoded = unique(
    rawRows.map((m): Message => {
      check(typeof m.content === 'string')
      const reasoning = str(m.reasoning ?? m.thinking)
      const parsedModel = parseTurnModel(m.turn_model ?? m.turnModel)
      const segments = parseSegments(m.segments)
      const artifacts = parseArtifacts(m.artifacts)
      const delegationTaskId = str(m.delegation_task_id ?? m.delegationTaskId)
      const botDirectMessage = parseBotDirectMessageRef(m.bot_direct_message ?? m.botDirectMessage)
      const botDirectReplyTo = str(m.bot_direct_reply_to ?? m.botDirectReplyTo)?.trim()
      const scheduledRun = parseScheduledRun(m.scheduled_run ?? m.scheduledRun)
      const streamOutcome = str(m.stream_outcome ?? m.streamOutcome)?.trim()
      const degraded = parseDegradedAnswer(m.degraded)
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
      const replyUsage = readReplyUsage(m)
      return {
        ...(replyUsage ? { replyUsage } : {}),
        id: id(m.id),
        role: m.role === 'assistant' || m.role === 'user' ? m.role : 'system',
        content: m.content,
        ...(reasoning ? { reasoning } : {}),
        ...(parsedModel.label ? { turnModel: parsedModel.label } : {}),
        ...(parsedModel.transition ? { turnModelTransition: parsedModel.transition } : {}),
        ...(segments ? { segments } : {}),
        createdAt: time(m.timestamp),
        tools: rows(m.tool_calls ?? m.toolCalls ?? []).map(tool),
        attachments: rows(m.attachments ?? []).map((a) => ({
          name: str(a.name ?? a.filename) ?? 'File',
          ...(str(a.path) ? { path: str(a.path) } : {}),
          ...(str(a.mimeType ?? a.mime_type ?? a.type) ? { mimeType: str(a.mimeType ?? a.mime_type ?? a.type) } : {}),
          ...(typeof a.content === 'string' && a.content.length > 0 ? { content: a.content.slice(0, 65536) } : {}),
        })),
        ...(artifacts ? { artifacts } : {}),
        diffId: record(m.turn_diff) ? str(m.turn_diff.diffId) : undefined,
        error: streamOutcome === 'error' ? (str(m.error) ?? 'Failed') : undefined,
        ...(streamOutcome ? { streamOutcome } : {}),
        ...(degraded ? { degraded } : {}),
        ...(botDirectMessage ? { botDirectMessage } : {}),
        ...(botDirectReplyTo ? { botDirectReplyTo } : {}),
        ...(scheduledRun ? { scheduledRun } : {}),
        ...(delegationTaskId ? { delegationTaskId } : {}),
        ...(ircMessage ? { ircMessage } : {}),
      }
    }),
  )
  const filtered = deduplicateBotDirectMessages(
    decoded.filter((m) => !(m.role === 'user' && isRetiredBotRelay(m.content, inBotConversation))),
  )
  return { list: filtered, wireCount: decoded.length }
}

export function readWindow(raw: unknown, conversationId: string): Window {
  const result = object(raw)
  const c = object(result.conversation)
  check(result.success === true && c.id === conversationId)
  const rawRuntime = c.agent_runtime ?? c.agentRuntime
  const runtime = record(rawRuntime) ? rawRuntime : {}
  const replyModels = c.reply_models ?? c.replyModels
  const revision = integer(c.revision)
  const start = integer(result.history_start)
  const gap = record(result.history_gap)
    ? { start: integer(result.history_gap.start), end: integer(result.history_gap.end) }
    : undefined
  const botId = str(c.bot_id ?? c.botId)
  const { list, wireCount } = messages(c.messages, Boolean(botId))
  check(!gap || (start <= gap.start && gap.start < gap.end && gap.start - start <= wireCount))
  check(start + wireCount + (gap ? gap.end - gap.start : 0) === integer(result.history_total))
  const ctxState = record(c.context_state ?? c.contextState) ? (c.context_state ?? c.contextState) as Row : undefined
  const compactions = parseTimelineBoundaries(ctxState)
  const todos = parseTodos(c.agent_todo_state ?? c.todo_state ?? c.todoState)
  const plan = parsePlan(c.agent_plan_state ?? c.plan_state ?? c.planState)
  const goal = parseGoal(c.goal_state ?? c.goalState)
  const contextUsage = parseContextUsage(ctxState)
  const historyArtifacts = parseArtifacts(
    result.history_artifacts ?? result.historyArtifacts ?? c.history_artifacts ?? c.historyArtifacts,
  )
  const agentHandoffs = parseAgentHandoffs(c.agent_handoffs ?? c.agentHandoffs)
  const forkedFrom = parseForkOrigin(c.forked_from ?? c.forkedFrom)
  const movedTo = parseMovedTo(c.moved_to ?? c.movedTo)
  const linkOrigin = parseLinkOrigin(c.link_origin ?? c.linkOrigin)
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
      ...(Array.isArray(replyModels) ? { replyModelCount: replyModels.length } : {}),
      model: str(runtime.externalModel ?? runtime.external_model ?? c.model),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(runtimeLocked ? { runtimeLocked: true } : {}),
      botId,
      projectId: str(c.project_id),
      setId: str(c.set_id),
      providerId: str(c.provider_id ?? c.providerId),
      archived: c.archived === true,
      cwd: str(c.external_cwd ?? (record(c.worktree) ? c.worktree.path : undefined)),
      warning: str(result.warning),
      hasMore: start > 0 || !!gap,
      subagents: [],
      updatedAt: time(c.updated_at),
      ...(todos?.length ? { todos } : {}),
      ...(plan ? { plan } : {}),
      ...(goal ? { goal } : {}),
      ...(contextUsage ? { contextUsage } : {}),
      ...(compactions?.length ? { compactions } : {}),
      ...(historyArtifacts?.length ? { historyArtifacts } : {}),
      ...(agentHandoffs?.length ? { agentHandoffs } : {}),
      ...(forkedFrom ? { forkedFrom } : {}),
      ...(movedTo ? { movedTo } : {}),
      ...(linkOrigin ? { linkOrigin } : {}),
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
  const { list: page, wireCount } = messages(r.messages, Boolean(window.chat.botId))
  const before = window.gap?.end ?? window.start
  check(start < before && r.end === before && wireCount === before - start)
  const insert = Math.min(window.chat.messages.length, Math.max(0, window.gap ? window.gap.start - window.start : 0))
  const all = window.chat.messages.slice()
  const missing = window.gap?.start ?? 0
  all.splice(insert, 0, ...page.slice(Math.max(0, missing - start)))
  const gap = window.gap && start > missing ? { ...window.gap, end: start } : undefined
  const nextStart = window.gap ? window.start : start
  const pageHistoryArtifacts = parseArtifacts(r.history_artifacts ?? r.historyArtifacts)
  const historyArtifacts = mergeArtifacts(window.chat.historyArtifacts, pageHistoryArtifacts)
  return {
    ...window,
    start: nextStart,
    gap,
    chat: {
      ...window.chat,
      messages: deduplicateBotDirectMessages(unique(all)),
      hasMore: nextStart > 0 || !!gap,
      ...(historyArtifacts ? { historyArtifacts } : {}),
    },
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
    const request = {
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
      JSON.stringify([request.conversationId, request.runId, request.interactionId]),
      old ?? { ...request, kind, createdAt: now },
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
const ACTIVE_TOOL_RE = /^(?:running|pending|queued|in_progress|calling|executing|started|working)$/i
const ACTIVE_SUBAGENT_STATUSES = new Set(['queued', 'running', 'steering', 'waiting_for_children'])

function settleMessageTools(
  tools: Message['tools'],
  terminalType: 'run_completed' | 'run_cancelled' | 'run_failed',
): Message['tools'] {
  if (!tools?.length) return tools
  const fallbackStatus =
    terminalType === 'run_cancelled' ? 'cancelled' : terminalType === 'run_failed' ? 'error' : 'completed'
  let changed = false
  const next = tools.map((t) => {
    if (!ACTIVE_TOOL_RE.test(t.status.trim())) return t
    changed = true
    return { ...t, status: fallbackStatus }
  })
  return changed ? next : tools
}

function settleInTurnSubagents(
  subagents: Subagent[],
  messageId: string,
  terminalType: 'run_completed' | 'run_cancelled' | 'run_failed',
): Subagent[] {
  if (!subagents.length) return subagents
  const fallbackStatus =
    terminalType === 'run_cancelled' ? 'cancelled' : terminalType === 'run_failed' ? 'failed' : 'completed'
  let changed = false
  const next = subagents.map((a) => {
    if (a.currentTaskId) return a
    if (a.parentMessageId && a.parentMessageId !== messageId) return a
    if (!ACTIVE_SUBAGENT_STATUSES.has(a.status)) {
      if (a.parentMessageId === messageId) return a
      changed = true
      return { ...a, parentMessageId: messageId }
    }
    changed = true
    return { ...a, parentMessageId: messageId, status: fallbackStatus, cancellable: false }
  })
  return changed ? next : subagents
}

function truncateStreamTail(text: string, chars: number): string {
  if (!text || chars <= 0) return text
  const cps = Array.from(text)
  if (chars >= cps.length) return ''
  return cps.slice(0, cps.length - chars).join('')
}

function subagent(event: ChatSubagentSnapshot, parentMessageId?: string): Subagent {
  return {
    id: event.taskId,
    name: event.name,
    status: event.status,
    ...(parentMessageId ? { parentMessageId } : {}),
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
function restore(window: Window, s: ChatRunSnapshot) {
  const old = window.runs.get(s.runId)
  if (old && old.seq >= s.lastSeq) return
  const terminal = s.status !== 'running'
  window.runs.set(s.runId, { messageId: s.messageId, seq: s.lastSeq, terminal })
  const chat = window.chat
  if (terminal && !chat.messages.some((m) => m.id === s.messageId && m.streaming)) return
  const existing = chat.messages.find((m) => m.id === s.messageId)
  const reasoning = s.reasoning || existing?.reasoning
  const segments = parseSegments(s.segments) ?? existing?.segments
  const lastWarning = s.warnings.at(-1)
  const hookWarning = lastWarning ? `${lastWarning.hookName}: ${lastWarning.message}` : chat.hookWarning
  const terminalFull = s.terminal && s.terminal.full.length > 0 ? s.terminal.full : undefined
  const resolvedContent =
    s.terminal?.type === 'run_completed' && s.terminal.withdrawn
      ? ''
      : (terminalFull ?? (s.content.length > 0 ? s.content : (existing?.content ?? '')))
  const rawTools = s.tools.length ? s.tools.map(tool) : (existing?.tools ?? [])
  const message: Message = {
    id: s.messageId,
    role: 'assistant',
    streaming: !terminal,
    createdAt: existing?.createdAt ?? chat.updatedAt,
    content: resolvedContent,
    ...(reasoning ? { reasoning } : {}),
    ...(existing?.turnModel ? { turnModel: existing.turnModel } : {}),
    ...(existing?.turnModelTransition ? { turnModelTransition: existing.turnModelTransition } : {}),
    ...(segments ? { segments } : {}),
    ...(existing?.attachments ? { attachments: existing.attachments } : {}),
    ...(existing?.artifacts ? { artifacts: existing.artifacts } : {}),
    ...(existing?.degraded ? { degraded: existing.degraded } : {}),
    ...(s.terminal
      ? {
          streamOutcome:
            s.terminal.type === 'run_cancelled'
              ? 'cancelled'
              : s.terminal.type === 'run_failed'
                ? 'error'
                : 'completed',
        }
      : existing?.streamOutcome
        ? { streamOutcome: existing.streamOutcome }
        : {}),
    error: s.terminal?.type === 'run_failed' ? s.terminal.error : undefined,
    tools: terminal && s.terminal ? settleMessageTools(rawTools, s.terminal.type) : rawTools,
  }
  const messages =
    s.terminal?.type === 'run_completed' && s.terminal.withdrawn
      ? chat.messages.filter((m) => m.id !== message.id)
      : update(chat.messages, message)
  const runId = terminal ? Array.from(window.runs).find(([, run]) => !run.terminal)?.[0] : s.runId
  const todos = parseTodos(s.todoState) ?? chat.todos
  const plan = parsePlan(s.planState) ?? chat.plan
  const contextUsage = parseContextUsage(s.contextUsage) ?? chat.contextUsage
  const compactionMarker = parseCompactionMarker(s.compaction?.boundary)
  const compactions = compactionMarker ? update(chat.compactions ?? [], compactionMarker) : chat.compactions
  const snapshotSubagents = s.subagents.map((item) => subagent(item, s.messageId))
  const mergedSubagents = chat.subagents.filter(
    (a) => Boolean(a.currentTaskId) && !snapshotSubagents.some((sn) => sn.id === a.id),
  )
  const allSubagents = [...mergedSubagents, ...snapshotSubagents]
  const nextRevision = s.terminal ? Math.max(chat.revision, s.terminal.conversationRevision) : chat.revision
  window.chat = {
    ...chat,
    revision: nextRevision,
    messages,
    runId,
    subagents:
      terminal && s.terminal ? settleInTurnSubagents(allSubagents, s.messageId, s.terminal.type) : allSubagents,
    statusNote: !terminal ? (s.statusNote ?? undefined) : runId ? chat.statusNote : undefined,
    retryStatus: !terminal ? s.retryStatus : runId ? chat.retryStatus : undefined,
    compacting: !terminal ? isCompactingPhase(s.compaction?.phase) : runId ? chat.compacting : false,
    cliConnectingAgent: !terminal
      ? (s.cliConnectingAgent ?? undefined)
      : runId
        ? chat.cliConnectingAgent
        : undefined,
    ...(hookWarning ? { hookWarning } : {}),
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
    if (event.type === 'conversation_updated') {
      if (event.revision === chat.revision && Boolean(chat.archived) === event.archived) return 'ignored'
      w.chat = { ...chat, archived: event.archived }
      return 'gap'
    }
    if (event.revision > chat.revision + 1) return 'gap'
    let nextChat: Chat = { ...chat, revision: event.revision }
    if (event.type === 'title_updated') nextChat = { ...nextChat, title: event.title }
    else if (event.type === 'turn_model_updated') {
      const parsed = parseTurnModel(event.turnModel)
      if ((parsed.label || parsed.transition) && nextChat.messages.some((m) => m.id === event.messageId)) {
        nextChat = {
          ...nextChat,
          messages: nextChat.messages.map((m) =>
            m.id === event.messageId
              ? {
                  ...m,
                  ...(parsed.label ? { turnModel: parsed.label } : {}),
                  ...(parsed.transition ? { turnModelTransition: parsed.transition } : {}),
                }
              : m,
          ),
        }
      }
    } else if (event.type === 'todo_updated') nextChat = { ...nextChat, todos: parseTodos(event.todoState) }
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
    cliConnectingAgent = chat.cliConnectingAgent,
    hookWarning = chat.hookWarning,
    restoredQueuedTexts = chat.restoredQueuedTexts,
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
      cliConnectingAgent = undefined
      hookWarning = undefined
      break
    case 'text_delta': {
      const seg = parseSegment(event.segment)
      let nextSegments = message.segments
      if (seg) {
        nextSegments = upsertSegment(nextSegments, seg, event.delta)
      } else if (event.delta) {
        const tail = nextSegments?.at(-1)
        if (tail?.kind === 'text') {
          nextSegments = upsertSegment(nextSegments, { ...tail, text: tail.text ?? '' }, event.delta)
        } else {
          const order = nextSegmentOrder(nextSegments)
          nextSegments = upsertSegment(
            nextSegments,
            { id: `seg_text_${order}`, kind: 'text', phase: 'answer', order, text: '' },
            event.delta,
          )
        }
      }
      next = {
        ...message,
        content: message.content + event.delta,
        ...(nextSegments ? { segments: nextSegments } : {}),
      }
      if (event.delta) {
        statusNote = undefined
        retryStatus = undefined
      }
      cliConnectingAgent = undefined
      break
    }
    case 'text_segment_replaced': {
      const nextSegments = message.segments?.some((s) => s.id === event.segmentId)
        ? message.segments.map((s) => (s.id === event.segmentId ? { ...s, text: event.text } : s))
        : message.segments
      next = {
        ...message,
        content: event.content,
        ...(nextSegments ? { segments: nextSegments } : {}),
      }
      break
    }
    case 'reasoning_delta': {
      const seg = parseSegment(event.segment)
      let nextSegments = message.segments
      if (seg) {
        nextSegments = upsertSegment(nextSegments, seg, event.delta)
      } else if (event.delta) {
        const tail = nextSegments?.at(-1)
        if (tail?.kind === 'reasoning') {
          nextSegments = upsertSegment(nextSegments, { ...tail, text: tail.text ?? '' }, event.delta)
        } else {
          const order = nextSegmentOrder(nextSegments)
          nextSegments = upsertSegment(
            nextSegments,
            { id: `seg_reasoning_${order}`, kind: 'reasoning', phase: 'tool_loop', order, text: '' },
            event.delta,
          )
        }
      }
      next = {
        ...message,
        reasoning: (message.reasoning ?? '') + event.delta,
        ...(nextSegments ? { segments: nextSegments } : {}),
      }
      if (event.delta) {
        statusNote = undefined
        retryStatus = undefined
      }
      cliConnectingAgent = undefined
      break
    }
    case 'tool_updated': {
      const parsedTool = tool(event.tool)
      let seededSegments = message.segments
      if (!seededSegments?.length) {
        const seeded: MessageSegment[] = []
        if (message.reasoning) {
          seeded.push({
            id: 'seg_reasoning_1',
            kind: 'reasoning',
            phase: 'tool_loop',
            order: 1,
            text: message.reasoning,
          })
        }
        if (message.content) {
          seeded.push({
            id: `seg_text_${seeded.length + 1}`,
            kind: 'text',
            phase: 'tool_loop',
            order: seeded.length + 1,
            text: message.content,
          })
        }
        if (seeded.length) seededSegments = seeded
      }
      const nextSegments = upsertToolSegment(seededSegments, parsedTool.id, event.tool.round)
      next = { ...message, tools: update(message.tools ?? [], parsedTool), segments: nextSegments }
      cliConnectingAgent = undefined
      break
    }
    case 'stream_attempt_discarded': {
      const segmentIds = new Set(event.segmentIds)
      const toolIds = new Set(event.toolIds)
      const nextContent = truncateStreamTail(message.content, event.textChars)
      const nextReasoning = message.reasoning
        ? truncateStreamTail(message.reasoning, event.reasoningChars) || undefined
        : undefined
      const nextSegments = message.segments?.filter(
        (s) => !segmentIds.has(s.id) && !(s.kind === 'tool' && s.toolCallId && toolIds.has(s.toolCallId)),
      )
      const nextTools = message.tools?.filter((t) => !toolIds.has(t.id))
      next = {
        ...message,
        content: nextContent,
        reasoning: nextReasoning,
        segments: nextSegments?.length ? nextSegments : undefined,
        tools: nextTools,
      }
      break
    }
    case 'subagent_updated':
      subagents = update(subagents, subagent(event, event.messageId))
      break
    case 'status_note_updated':
      statusNote = event.note ?? undefined
      retryStatus = event.retry
      break
    case 'compaction_updated': {
      compacting = isCompactingPhase(event.phase)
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
    case 'hook_failed':
      hookWarning = `${event.hookName}: ${event.message}`
      break
    case 'queued_texts_restored': {
      const clean = event.texts.filter((s) => typeof s === 'string' && s.trim().length > 0)
      if (clean.length) {
        restoredQueuedTexts = [...(restoredQueuedTexts ?? []), ...clean]
      }
      break
    }
    case 'run_completed':
    case 'run_cancelled':
    case 'run_failed': {
      terminal = true
      const withdrawnTurn = event.type === 'run_completed' && event.withdrawn
      // Desktop's `terminal_content` sends `full: ""` whenever the answer exceeds 512 bytes
      // because the persisted message owns long answers. Preserve streamed content until `readWindow` lands.
      const resolvedFull = withdrawnTurn ? '' : event.full.length > 0 ? event.full : message.content
      next = {
        ...message,
        content: resolvedFull,
        streaming: false,
        streamOutcome:
          event.type === 'run_cancelled' ? 'cancelled' : event.type === 'run_failed' ? 'error' : 'completed',
        tools: settleMessageTools(message.tools, event.type),
        error: event.type === 'run_failed' ? event.error : undefined,
      }
      subagents = settleInTurnSubagents(subagents, event.messageId, event.type)
      revision = Math.max(revision, event.conversationRevision)
      break
    }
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
    chat.cliConnectingAgent === cliConnectingAgent &&
    chat.hookWarning === hookWarning &&
    chat.restoredQueuedTexts === restoredQueuedTexts &&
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
    cliConnectingAgent,
    ...(hookWarning ? { hookWarning } : { hookWarning: undefined }),
    ...(restoredQueuedTexts?.length ? { restoredQueuedTexts } : {}),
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
  // Recovery can discover a gap in its final event. Commit the revision,
  // messages and run cursors together only after validating the whole batch.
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
        if (e.type === 'conversation_updated') return false
        if (e.type === 'title_updated') nextChat = { ...nextChat, title: e.title }
        else if (e.type === 'turn_model_updated') {
          const parsed = parseTurnModel(e.turnModel)
          if ((parsed.label || parsed.transition) && nextChat.messages.some((m) => m.id === e.messageId)) {
            nextChat = {
              ...nextChat,
              messages: nextChat.messages.map((m) =>
                m.id === e.messageId
                  ? {
                      ...m,
                      ...(parsed.label ? { turnModel: parsed.label } : {}),
                      ...(parsed.transition ? { turnModelTransition: parsed.transition } : {}),
                    }
                  : m,
              ),
            }
          }
        } else if (e.type === 'todo_updated') nextChat = { ...nextChat, todos: parseTodos(e.todoState) }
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

export function delegationProjection(
  value: unknown,
  conversationId: string,
): { children: Subagent[]; parent?: DelegationParent } {
  const root = object(value)
  const children = unique(
    rows(root.children).map((r) => {
      const threadId = id(r.threadId)
      check(threadId !== conversationId)
      const status = id(r.status)
      const parentMessageId = str(r.parentMessageId)
      const rawCreatedAt = optionalEpochMs(r.createdAt)
      const startedAt = optionalEpochMs(r.startedAt)
      const finishedAt = optionalEpochMs(r.finishedAt)
      const result = str(r.result)?.slice(0, 8192)
      const error = str(r.error)?.slice(0, 2048)
      const runtime = str(r.runtime)
      const model = str(r.model)
      const activity = str(r.activity ?? r.error ?? r.result)?.slice(0, 2048)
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
        ...(runtime ? { runtime } : {}),
        ...(model ? { model } : {}),
        status,
        waitingForInput: r.waitingForInput === true,
        ...(activity ? { activity } : {}),
        cancellable: ['queued', 'running', 'steering', 'waiting_for_children'].includes(status),
      }
    }),
  )
  let parent: DelegationParent | undefined
  if (record(root.parent)) {
    const p = root.parent
    const parentCid = str(p.threadId ?? p.thread_id ?? p.conversationId ?? p.conversation_id)
    if (parentCid && parentCid !== conversationId) {
      const title = str(p.title)?.trim() || parentCid
      const agentId = str(p.agentId ?? p.agent_id)
      const agentName = str(p.agentName ?? p.agent_name)
      parent = {
        conversationId: parentCid,
        title,
        ...(agentId ? { agentId } : {}),
        ...(agentName ? { agentName } : {}),
      }
    }
  }
  return { children, ...(parent ? { parent } : {}) }
}

export function delegationRows(value: unknown, parent: string): Subagent[] {
  return delegationProjection(value, parent).children
}
