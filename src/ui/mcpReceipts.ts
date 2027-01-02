import type { BotDirectMessageRef, Message } from '../core/types'
import { parseBotWorkRequestId } from './botTurn'

export type MessageTool = NonNullable<Message['tools']>[number]

export type ScheduleTimelineAction =
  | 'create'
  | 'pause'
  | 'resume'
  | 'update'
  | 'delete'
  | 'run_now'
  | 'webhook_enable'
  | 'webhook_disable'
  | 'manage'

export type ScheduleReceiptPhase = 'running' | 'confirmed' | 'unconfirmed' | 'failed' | 'cancelled'

export type ScheduleReceiptData = {
  resource: 'schedule'
  action: ScheduleTimelineAction
  phase: ScheduleReceiptPhase
  taskId?: string
  runId?: string
  runStatus?: string
  title?: string
  fallbackTarget?: string
  nextRunAt?: string
  error?: string
}

export type BotCallReceiptData = {
  resource: 'bot-call'
  phase: 'running' | 'failed'
  action: 'send' | 'reply' | 'create'
  peerRef?: string
  peerName?: string
  replyTo?: string
  requestId?: string
  targetConversationId?: string
  targetConversationTitle?: string
  targetEnvironmentId?: string
  subject?: string
  error?: string
  silent?: boolean
}

export type BotWorkReplyReceiptData = {
  resource: 'bot-work-reply'
  requestId: string
  messageId?: string
  replyKind?: 'completed' | 'needs_input' | 'failed'
  targetConversationId?: string
  targetConversationTitle?: string
  targetEnvironmentId?: string
  targetBotId?: string
  targetBotName?: string
  subject?: string
  body?: string
}

export type ConversationReceiptRow = {
  index: number
  title: string
} & (
  | { kind: 'created'; conversationId: string; taskId?: string; warning?: string }
  | { kind: 'forked'; conversationId: string; warning?: string }
  | { kind: 'failed'; error: string }
)

export type McpActionReceiptData =
  | { resource: 'conversation'; rows: ConversationReceiptRow[] }
  | ScheduleReceiptData
  | {
      resource: 'bot-direct-message'
      reference: BotDirectMessageRef
      action?: 'send' | 'reply'
      peerName?: string
      subject?: string
      body?: string
      targetEnvironmentId?: string
      targetConversationId?: string
      silent?: boolean
    }
  | {
      resource: 'bot-send'
      toBotId?: string
      toBotName: string
      peerBotId?: string
      purpose: 'handoff' | 'question' | 'status'
      delivery?: 'queued' | 'deduplicated' | 'recorded_quietly' | 'created' | 'created_and_dispatched'
      requestId?: string
      subject?: string
      body?: string
      targetEnvironmentId?: string
      targetEnvironmentLabel?: string
      targetConversationId?: string
    }
  | BotWorkReplyReceiptData
  | BotCallReceiptData

export type UserSteerPayload = {
  kind: 'steer' | 'follow_up'
  text: string
}

const KIVIO_PREFIX_RE =
  /^(?:Run |Running |Calling )?(?:(?:mcp__|mcp_)?kivio[-_]server(?:__|[./_])|(?:mcp__|mcp_)?kivio(?:__|[./]))([a-z0-9_]+)(?: \(MCP\))?$/i

const GEMINI_DISPATCHER_RE = /^mcp_Kivio-server_tool_call__mcp_Kivio-server_tool_call_\d+_\d+$/

const NATIVE_ORCHESTRATION_TOOLS = new Set([
  'create_threads',
  'kivio_thread_transfer',
  'kivio_thread_launch',
  'tool_call',
  'bot_send',
  'schedule',
  'kivio_schedule_webhook',
  'send_to_user',
])

const PURE_SCHEDULE_QUERY_ACTIONS = new Set(['list', 'get', 'runs', 'preview', 'view', 'status'])
const SUPPORTED_SCHEDULE_ACTIONS = new Set([
  'create',
  'update',
  'delete',
  'run_now',
  'pause',
  'disable',
  'resume',
  'enable',
  'set_enabled',
  'manage',
])

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function asRecord(v: unknown): Record<string, unknown> {
  return isObj(v) ? v : {}
}

function parsedRecord(v: unknown): Record<string, unknown> {
  if (isObj(v)) return v
  if (typeof v !== 'string') return {}
  const trimmed = v.trim()
  if (!trimmed.startsWith('{')) return {}
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isObj(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function nonempty(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function localConversationId(v: unknown): string | undefined {
  const s = nonempty(v)
  return s && !s.startsWith('peer:') ? s : undefined
}

function isKivioServer(v: unknown): boolean {
  return typeof v === 'string' && /^(?:kivio[-_]server|kivio)$/i.test(v.trim())
}

function normalizeStatus(raw?: string): 'pending' | 'running' | 'completed' | 'error' | 'cancelled' | 'skipped' {
  const s = (raw ?? '').trim().toLowerCase()
  if (s === 'running' || s === 'in_progress' || s === 'calling' || s === 'executing' || s === 'started' || s === 'working') {
    return 'running'
  }
  if (s === 'pending' || s === 'queued') return 'pending'
  if (s === 'error' || s === 'failed' || s === 'rejected' || s === 'denied') return 'error'
  if (s === 'cancelled' || s === 'canceled') return 'cancelled'
  if (s === 'skipped') return 'skipped'
  return 'completed'
}

type Invocation = {
  name: string
  args: Record<string, unknown>
  nestedStatus?: 'running' | 'completed' | 'error'
}

function makeInvocation(name: string, args: Record<string, unknown>): Invocation | null {
  if (name.toLowerCase() === 'tool_call') {
    return typeof args.name === 'string' ? { name: args.name.toLowerCase(), args: parsedRecord(args.arguments) } : null
  }
  return { name: name.toLowerCase(), args }
}

function codeModeSchedule(structured: Record<string, unknown>): Invocation | null {
  const calls = asRecord(asRecord(structured.rawOutput).metadata).toolCalls
  if (!Array.isArray(calls)) return null
  let found: Invocation | null = null
  for (const entry of calls) {
    const rec = asRecord(entry)
    const toolName = typeof rec.tool === 'string' ? KIVIO_PREFIX_RE.exec(rec.tool)?.[1] : undefined
    if (toolName === 'tool_search') continue
    const st = rec.status
    if (!toolName || found || (st !== 'running' && st !== 'completed' && st !== 'error')) return null
    const call = makeInvocation(toolName, asRecord(rec.input))
    if (call?.name !== 'schedule' && call?.name !== 'kivio_schedule_webhook') return null
    found = { ...call, nestedStatus: st }
  }
  return found
}

function kivioMcpInvocation(tool: MessageTool): Invocation | null {
  const rawName = tool.name || ''
  const structured = asRecord(tool.structured)
  const bareNative = tool.source === 'native' ? rawName.replace(/^native__/, '').toLowerCase() : ''
  const hasKivioServer = tool.source !== 'native' && (isKivioServer(tool.serverId) || isKivioServer(tool.serverName))
  const acp = structured.sessionUpdate === 'tool_call' || structured.sessionUpdate === 'tool_call_update'

  let resolvedInput: Record<string, unknown> | undefined
  let resolvedArgs: Record<string, unknown> | undefined
  const getInput = () => (resolvedInput ??= parsedRecord(tool.arguments))
  const getArgs = () => {
    if (resolvedArgs) return resolvedArgs
    const input = getInput()
    resolvedArgs = asRecord(
      structured.rawInput ??
        input.rawInput ??
        (Object.keys(input).length || 'kivioMcpResult' in structured ? input : structured),
    )
    return resolvedArgs
  }

  if (bareNative && NATIVE_ORCHESTRATION_TOOLS.has(bareNative)) {
    return makeInvocation(bareNative, getArgs())
  }
  if (bareNative === 'write' && (!tool.arguments || tool.arguments.includes('tool:'))) {
    const input = getInput()
    if (typeof input.path === 'string' && input.path.trim().startsWith('tool://')) {
      const onDemandName = input.path.trim().slice('tool://'.length).trim().toLowerCase()
      if (NATIVE_ORCHESTRATION_TOOLS.has(onDemandName)) {
        return makeInvocation(onDemandName, parsedRecord(input.content))
      }
    }
  }
  if (acp && tool.source === 'external_cli') {
    const metadata = asRecord(asRecord(structured._meta)['x.ai/tool'])
    if (metadata.name === 'use_tool' && metadata.namespace === 'grok_build') {
      const args = getArgs()
      const inner = typeof args.tool_name === 'string' ? /^Kivio-server__([a-z0-9_]+)$/i.exec(args.tool_name)?.[1] : undefined
      return inner ? makeInvocation(inner, asRecord(args.tool_input)) : null
    }
    if (typeof structured.toolCallId === 'string' && GEMINI_DISPATCHER_RE.test(structured.toolCallId)) {
      const input = getInput()
      if (structured.rawInput || input.rawInput) return makeInvocation('tool_call', getArgs())
      if (typeof structured.title === 'string') {
        const titleMatch = /^tool_call\(name:\s*([a-z0-9_]+)(?:,|\))/i.exec(structured.title)
        const dispatched = titleMatch?.[1]?.toLowerCase()
        if (dispatched && NATIVE_ORCHESTRATION_TOOLS.has(dispatched)) {
          const fallbackArgs =
            typeof input.name === 'string' && input.arguments !== undefined
              ? parsedRecord(input.arguments)
              : input
          return { name: dispatched, args: fallbackArgs }
        }
      }
      return null
    }
    if (
      structured.name === 'call_mcp_tool' ||
      structured.toolName === 'call_mcp_tool' ||
      /^MCP Tool\s+/i.test(rawName)
    ) {
      const rawInput =
        isObj(structured.rawInput) && Object.keys(structured.rawInput).length > 0 ? structured.rawInput : undefined
      const argsObj =
        isObj(structured.args) && Object.keys(structured.args).length > 0 ? structured.args : undefined
      const envelope = asRecord(rawInput ?? argsObj ?? getArgs())
      if (typeof envelope.CommandLine !== 'string') {
        if (isKivioServer(envelope.ServerName)) {
          if (typeof envelope.ToolName === 'string' && envelope.ToolName.trim()) {
            return makeInvocation(envelope.ToolName.trim(), parsedRecord(envelope.Arguments))
          }
          return null
        }
        if (typeof envelope.ServerName === 'string' && envelope.ServerName.trim()) {
          return null
        }
      }
    }
  }
  const candidates = acp ? [rawName, structured.name, structured.toolName] : [rawName]
  const matchedName =
    candidates
      .map((c) => (typeof c === 'string' ? KIVIO_PREFIX_RE.exec(c)?.[1] : undefined))
      .find(Boolean) ??
    (hasKivioServer ? rawName : '')
  if (!matchedName) {
    if (acp && tool.source === 'external_cli' && (rawName === 'execute' || structured.name === 'execute')) {
      return codeModeSchedule(structured)
    }
    // Also recognize bare canonical names if no serverId was sent on legacy snapshots
    const bare = rawName.toLowerCase()
    if (NATIVE_ORCHESTRATION_TOOLS.has(bare)) {
      return makeInvocation(bare, getArgs())
    }
    return null
  }
  const input = getInput()
  if (acp && matchedName === 'tool_call' && !structured.rawInput && !input.rawInput && structured.status === 'pending') {
    const blocks = structured.content
    if (Array.isArray(blocks) && blocks.length === 1) {
      const content = asRecord(asRecord(blocks[0]).content)
      if (content.type === 'text') return makeInvocation(matchedName, parsedRecord(content.text))
    }
  }
  return makeInvocation(matchedName, getArgs())
}

function readWireResult(raw: unknown) {
  let payload = raw
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw)
    } catch {
      return { text: raw, data: undefined as Record<string, unknown> | undefined }
    }
  }
  const envelope = asRecord(payload)
  const blocks = Array.isArray(payload) ? payload : envelope.content
  if (Array.isArray(blocks)) {
    const content = blocks
      .map(asRecord)
      .filter((b) => b.type === 'text')
      .map((b) => (typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n')
    const data = isObj(envelope.structuredContent) ? envelope.structuredContent : parsedRecord(content)
    return { text: content, data }
  }
  const data = isObj(envelope.structuredContent) ? envelope.structuredContent : envelope
  return { text: typeof raw === 'string' ? raw : undefined, data }
}

function kivioMcpResultText(tool: MessageTool): string | undefined {
  const structured = asRecord(tool.structured)
  return typeof structured.kivioMcpText === 'string' ? structured.kivioMcpText : readWireResult(tool.output).text
}

function kivioMcpResult(tool: MessageTool): Record<string, unknown> | undefined {
  const structured = asRecord(tool.structured)
  const result = asRecord(structured.kivioMcpResult ?? readWireResult(tool.output).data)
  return Object.keys(result).length ? result : undefined
}

function kivioMcpResultFailed(tool: MessageTool): boolean {
  return parsedRecord(tool.output).isError === true
}

function parseBotDirectRef(value: unknown): BotDirectMessageRef | undefined {
  const v = asRecord(value)
  const messageId = nonempty(v.messageId ?? v.message_id)
  const threadId = nonempty(v.threadId ?? v.thread_id)
  const senderBotId = nonempty(v.senderBotId ?? v.sender_bot_id)
  const recipientBotId = nonempty(v.recipientBotId ?? v.recipient_bot_id)
  if (!messageId || !threadId || !senderBotId || !recipientBotId) return undefined
  return { messageId, threadId, senderBotId, recipientBotId }
}

function extractToolErrorText(tool: MessageTool, result?: Record<string, unknown>): string | undefined {
  const fromResult = nonempty(result?.error)
  if (fromResult) return fromResult
  const fromTool = nonempty(tool.error)
  if (fromTool) return fromTool
  const wireText = nonempty(kivioMcpResultText(tool))
  if (wireText) {
    const parsed = parsedRecord(wireText)
    const nested = nonempty(parsed.error) ?? nonempty(parsed.message)
    if (nested) return nested
    if (!wireText.startsWith('{')) return wireText
  }
  return undefined
}

function isSilentBotReplyArgs(args: Record<string, unknown>): boolean {
  const kind = nonempty(args.kind) ?? nonempty(args.reply_kind)
  return kind === 'progress' || kind === 'acknowledged' || kind === 'accepted'
}

function directMessageReceipt(
  tool: MessageTool,
  call?: Invocation | null,
): Extract<McpActionReceiptData, { resource: 'bot-direct-message' }> | null {
  const structured = asRecord(tool.structured)
  const hostResult = asRecord(structured.kivioMcpResult)
  if (!structured.botDirectMessage && !hostResult.botDirectMessage) {
    if (!call && !/bot_send|tool_call|call_mcp_tool|use_tool|write/i.test(tool.name || '')) return null
    call ??= kivioMcpInvocation(tool)
    if (call?.name !== 'bot_send') return null
  }
  const result = kivioMcpResult(tool) ?? hostResult
  const reference = parseBotDirectRef(structured.botDirectMessage ?? result.botDirectMessage)
  if (!reference || kivioMcpResultFailed(tool)) return null
  const rawAction = nonempty(call?.args.action)
  const isReply =
    rawAction === 'reply' ||
    Boolean(nonempty(call?.args.reply_to) ?? nonempty(result.replyTo ?? structured.replyTo))
  const targetConversationId = localConversationId(result.targetConversationId ?? structured.targetConversationId)
  const targetEnvironmentId = nonempty(
    result.targetEnvironmentId ?? result.environmentId ?? structured.targetEnvironmentId ?? call?.args.environment_id,
  )
  const peerName = nonempty(result.toBotName) ?? nonempty(structured.toBotName) ?? nonempty(call?.args.to)
  const subject = nonempty(result.subject) ?? nonempty(structured.subject) ?? nonempty(call?.args.subject)
  const body =
    nonempty(call?.args.body) ??
    nonempty(call?.args.message) ??
    nonempty(call?.args.content) ??
    nonempty(result.body) ??
    nonempty(structured.body)
  return {
    resource: 'bot-direct-message',
    reference,
    ...(isReply ? { action: 'reply' as const } : {}),
    ...(peerName ? { peerName } : {}),
    ...(subject ? { subject } : {}),
    ...(body ? { body } : {}),
    ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
    ...(targetConversationId ? { targetConversationId } : {}),
    silent:
      (result.deliveryState ?? structured.deliveryState) === 'silent' ||
      Boolean(call && isSilentBotReplyArgs(call.args)),
  }
}

function hasNonEnableSchedulePatch(args: Record<string, unknown>): boolean {
  return Boolean(
    nonempty(args.name) ||
      nonempty(args.prompt) ||
      args.schedule != null ||
      args.delay_minutes != null ||
      args.missed_run_grace_minutes != null ||
      args.missedRunGraceMinutes != null ||
      args.precheck != null,
  )
}

function classifyScheduleIntent(rawAction: string, args: Record<string, unknown>): ScheduleTimelineAction {
  if (rawAction === 'pause' || rawAction === 'disable') return 'pause'
  if (rawAction === 'resume' || rawAction === 'enable') return 'resume'
  if (rawAction === 'set_enabled') {
    if (args.enabled === false) return 'pause'
    if (args.enabled === true) return 'resume'
    return 'update'
  }
  if (rawAction === 'update') {
    if (args.enabled === false) return 'pause'
    if (args.enabled === true && !hasNonEnableSchedulePatch(args)) return 'resume'
    return 'update'
  }
  if (rawAction === 'create' || rawAction === 'delete' || rawAction === 'run_now') return rawAction
  return 'manage'
}

function resolveWebhookScheduleReceipt(tool: MessageTool, call: Invocation): ScheduleReceiptData | null {
  const args = call.args
  const rawAction = nonempty(args.action)
  if (!rawAction || rawAction === 'status') return null
  if (rawAction !== 'create' && rawAction !== 'issue' && rawAction !== 'revoke') return null
  const action: ScheduleTimelineAction = rawAction === 'revoke' ? 'webhook_disable' : 'webhook_enable'
  const rawStatus = normalizeStatus(tool.status)
  const effectiveStatus = rawStatus === 'running' || rawStatus === 'completed' ? call.nestedStatus ?? rawStatus : rawStatus
  const taskId = nonempty(args.id) ?? nonempty(args.task_id)
  const argTitle = nonempty(args.name) ?? nonempty(args.task)
  const fallbackTarget = !argTitle ? taskId : undefined

  if (effectiveStatus === 'running' || effectiveStatus === 'pending') {
    return { resource: 'schedule', action, phase: 'running', taskId, title: argTitle, fallbackTarget }
  }
  if (effectiveStatus === 'cancelled' || effectiveStatus === 'skipped') {
    return { resource: 'schedule', action, phase: 'cancelled', taskId, title: argTitle, fallbackTarget }
  }
  if (call.nestedStatus) {
    return {
      resource: 'schedule',
      action,
      phase: effectiveStatus === 'error' ? 'failed' : 'unconfirmed',
      taskId,
      title: argTitle,
      fallbackTarget,
    }
  }
  const result = kivioMcpResult(tool) ?? asRecord(tool.structured)
  if (effectiveStatus === 'error' || Boolean(nonempty(result.error)) || kivioMcpResultFailed(tool)) {
    return {
      resource: 'schedule',
      action,
      phase: 'failed',
      taskId,
      title: argTitle,
      fallbackTarget,
      error: extractToolErrorText(tool, result),
    }
  }
  const title = nonempty(result.taskName) ?? argTitle
  const confirmed =
    action === 'webhook_enable'
      ? Boolean(nonempty(result.webhook_url) || nonempty(result.url) || result.active === true)
      : 'revoked' in result || result.active === false
  return {
    resource: 'schedule',
    action,
    phase: confirmed ? 'confirmed' : 'unconfirmed',
    taskId,
    title,
    fallbackTarget: !title ? taskId : undefined,
  }
}

function resolveScheduleReceipt(
  tool: MessageTool,
  call: Invocation | null,
  nativeSchedule: RegExpExecArray | null,
): ScheduleReceiptData | null {
  const args = call?.args ?? parsedRecord(tool.arguments)
  const rawAction =
    nativeSchedule?.[1] ??
    (typeof args.action === 'string' ? args.action.trim() : call?.name === 'schedule' ? 'manage' : undefined)
  if (!rawAction || PURE_SCHEDULE_QUERY_ACTIONS.has(rawAction)) return null
  if (!SUPPORTED_SCHEDULE_ACTIONS.has(rawAction)) return null

  const intentAction = classifyScheduleIntent(rawAction, args)
  const rawStatus = normalizeStatus(tool.status)
  const effectiveStatus = rawStatus === 'running' || rawStatus === 'completed' ? call?.nestedStatus ?? rawStatus : rawStatus
  const argTaskId = nonempty(args.id) ?? nonempty(args.task_id)
  const argTitle = nonempty(args.name)
  const fallbackTarget = !argTitle ? argTaskId : undefined

  if (effectiveStatus === 'running' || effectiveStatus === 'pending') {
    return { resource: 'schedule', action: intentAction, phase: 'running', taskId: argTaskId, title: argTitle, fallbackTarget }
  }
  if (effectiveStatus === 'cancelled' || effectiveStatus === 'skipped') {
    return { resource: 'schedule', action: intentAction, phase: 'cancelled', taskId: argTaskId, title: argTitle, fallbackTarget }
  }
  if (call?.nestedStatus) {
    return {
      resource: 'schedule',
      action: intentAction,
      phase: effectiveStatus === 'error' ? 'failed' : 'unconfirmed',
      taskId: argTaskId,
      title: argTitle,
      fallbackTarget,
    }
  }

  const result = kivioMcpResult(tool) ?? asRecord(tool.structured)
  if (intentAction === 'manage' && Array.isArray(result.tasks) && !result.created && !result.updated && !result.deleted && !result.run) {
    return null
  }
  if (effectiveStatus === 'error' || Boolean(nonempty(result.error)) || kivioMcpResultFailed(tool)) {
    return {
      resource: 'schedule',
      action: intentAction,
      phase: 'failed',
      taskId: argTaskId,
      title: argTitle,
      fallbackTarget,
      error: extractToolErrorText(tool, result),
    }
  }

  if (intentAction === 'create' || intentAction === 'manage') {
    const created = asRecord(result.created)
    const createdId = nonempty(created.id)
    if (createdId) {
      return {
        resource: 'schedule',
        action: 'create',
        phase: 'confirmed',
        taskId: createdId,
        title: nonempty(created.name) ?? argTitle,
        nextRunAt: nonempty(created.nextRunAt),
      }
    }
  }

  if (intentAction === 'update' || intentAction === 'pause' || intentAction === 'resume' || intentAction === 'manage') {
    const updated = asRecord(result.updated)
    const updatedId = nonempty(updated.id)
    if (updatedId) {
      let confirmedAction: 'pause' | 'resume' | 'update' = 'update'
      if (updated.enabled === false && (result.previousEnabled === true || args.enabled === false || intentAction === 'pause')) {
        confirmedAction = 'pause'
      } else if (
        updated.enabled === true &&
        (result.previousEnabled === false || (result.previousEnabled === undefined && intentAction === 'resume'))
      ) {
        confirmedAction = 'resume'
      }
      return {
        resource: 'schedule',
        action: confirmedAction,
        phase: 'confirmed',
        taskId: updatedId,
        title: nonempty(updated.name) ?? argTitle,
        nextRunAt: confirmedAction === 'pause' ? undefined : nonempty(updated.nextRunAt),
      }
    }
  }

  if (intentAction === 'delete' || intentAction === 'manage') {
    const deletedObj = asRecord(result.deleted)
    const deletedId = nonempty(result.deleted) ?? nonempty(deletedObj.id)
    if (deletedId || result.deleted === true) {
      const taskId = deletedId ?? argTaskId
      const title = nonempty(result.taskName) ?? nonempty(deletedObj.name) ?? argTitle
      return {
        resource: 'schedule',
        action: 'delete',
        phase: 'confirmed',
        taskId,
        title,
        fallbackTarget: !title ? taskId : undefined,
      }
    }
  }

  if (intentAction === 'run_now' || intentAction === 'manage') {
    const runObj = asRecord(result.run)
    const runTaskId = nonempty(runObj.taskId) ?? nonempty(runObj.task_id)
    if (runTaskId) {
      const runStatus = nonempty(runObj.status)
      const runError = nonempty(runObj.error)
      const title = nonempty(result.taskName) ?? nonempty(runObj.taskName) ?? argTitle
      const fallback = !title ? runTaskId : undefined
      if (runStatus === 'failed') {
        return {
          resource: 'schedule',
          action: 'run_now',
          phase: 'failed',
          taskId: runTaskId,
          runId: nonempty(runObj.id),
          runStatus,
          title,
          fallbackTarget: fallback,
          error: runError,
        }
      }
      if (runStatus === 'cancelled' || runStatus === 'skipped' || runStatus === 'interrupted') {
        return {
          resource: 'schedule',
          action: 'run_now',
          phase: 'cancelled',
          taskId: runTaskId,
          runId: nonempty(runObj.id),
          runStatus,
          title,
          fallbackTarget: fallback,
          error: runError,
        }
      }
      return {
        resource: 'schedule',
        action: 'run_now',
        phase: 'confirmed',
        taskId: runTaskId,
        runId: nonempty(runObj.id),
        runStatus,
        title,
        fallbackTarget: fallback,
      }
    }
  }

  return {
    resource: 'schedule',
    action: intentAction,
    phase: 'unconfirmed',
    taskId: argTaskId,
    title: argTitle,
    fallbackTarget,
  }
}

export function extractToolReceipt(tool: MessageTool): McpActionReceiptData | null {
  const name = tool.name || ''
  const call = kivioMcpInvocation(tool)
  const nativeSchedule =
    tool.source === 'native' || /^(?:native__|kivio_)?schedule_/i.test(name)
      ? /^(?:native__|kivio_)?schedule(?:_(\w+))?$/i.exec(name)
      : null

  const direct = directMessageReceipt(tool, call)
  if (direct) return direct

  if (call?.name === 'kivio_schedule_webhook') {
    return resolveWebhookScheduleReceipt(tool, call)
  }
  if (call?.name === 'schedule' || nativeSchedule) {
    return resolveScheduleReceipt(tool, call, nativeSchedule)
  }

  if (call?.name === 'bot_send') {
    const botAction = nonempty(call.args.action)
    if (!botAction || botAction === 'list' || botAction === 'templates' || botAction === 'items' || botAction === 'chats') {
      return null
    }
    if (botAction !== 'send' && botAction !== 'reply' && botAction !== 'create') return null

    const status = normalizeStatus(tool.status)
    const silent = isSilentBotReplyArgs(call.args)
    const structured = asRecord(tool.structured)
    const result = kivioMcpResult(tool) ?? structured
    const createdBotObj = asRecord(result.bot)
    const deliveryObj = asRecord(result.delivery)
    const replyTo = nonempty(call.args.reply_to)
    const workRequestId = nonempty(call.args.request_id) ?? nonempty(result.requestId)
    const createName = nonempty(createdBotObj.name) ?? nonempty(call.args.name)

    const callTargetConversationId = localConversationId(result.targetConversationId)
    const callTargetConversationTitle = nonempty(result.targetConversationTitle)
    const callTargetEnvironmentId = nonempty(
      result.targetEnvironmentId ?? result.environmentId ?? call.args.environment_id,
    )

    if (status === 'running' || status === 'pending') {
      return {
        resource: 'bot-call',
        phase: 'running',
        action: botAction,
        peerRef: botAction === 'create' ? createName : nonempty(call.args.to),
        ...(botAction === 'create' && createName ? { peerName: createName } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(workRequestId ? { requestId: workRequestId } : {}),
        ...(callTargetConversationId ? { targetConversationId: callTargetConversationId } : {}),
        ...(callTargetConversationTitle ? { targetConversationTitle: callTargetConversationTitle } : {}),
        ...(callTargetEnvironmentId ? { targetEnvironmentId: callTargetEnvironmentId } : {}),
        subject: nonempty(call.args.subject),
        ...(silent ? { silent: true } : {}),
      }
    }

    if (status === 'error' || Boolean(nonempty(result.error)) || kivioMcpResultFailed(tool)) {
      return {
        resource: 'bot-call',
        phase: 'failed',
        action: botAction,
        peerRef:
          botAction === 'create'
            ? nonempty(createdBotObj.id) ?? createName
            : nonempty(result.toBotId) ?? nonempty(call.args.to),
        peerName: botAction === 'create' ? createName : nonempty(result.toBotName),
        ...(replyTo ? { replyTo } : {}),
        ...(workRequestId ? { requestId: workRequestId } : {}),
        ...(callTargetConversationId ? { targetConversationId: callTargetConversationId } : {}),
        ...(callTargetConversationTitle ? { targetConversationTitle: callTargetConversationTitle } : {}),
        ...(callTargetEnvironmentId ? { targetEnvironmentId: callTargetEnvironmentId } : {}),
        subject: nonempty(call.args.subject),
        error: extractToolErrorText(tool, result),
        ...(silent ? { silent: true } : {}),
      }
    }

    if (status !== 'completed') return null

    if (botAction === 'create') {
      if (result.receiptKind !== 'bot_created' || !createName) return null
      const toBotId = nonempty(createdBotObj.id)
      const dispatched = result.status === 'created_and_dispatched'
      const rawPurpose = nonempty(deliveryObj.purpose) ?? nonempty(call.args.purpose) ?? 'handoff'
      const purpose: 'handoff' | 'question' | 'status' =
        rawPurpose === 'question' || rawPurpose === 'status' ? rawPurpose : 'handoff'
      const requestId = nonempty(deliveryObj.messageId) ?? nonempty(result.messageId)
      const subject = nonempty(call.args.subject)
      const body =
        nonempty(call.args.body) ??
        nonempty(call.args.message) ??
        nonempty(call.args.content) ??
        nonempty(deliveryObj.body)
      const targetEnvironmentId = nonempty(
        deliveryObj.targetEnvironmentId ?? result.targetEnvironmentId ?? call.args.environment_id,
      )
      const targetConversationId =
        localConversationId(deliveryObj.targetConversationId) ??
        localConversationId(deliveryObj.thread_id) ??
        localConversationId(createdBotObj.homeConversationId)
      return {
        resource: 'bot-send',
        delivery: dispatched ? 'created_and_dispatched' : 'created',
        ...(requestId ? { requestId } : {}),
        ...(toBotId ? { toBotId } : {}),
        toBotName: createName,
        purpose,
        ...(subject ? { subject } : {}),
        ...(body ? { body } : {}),
        ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
        ...(targetConversationId ? { targetConversationId } : {}),
      }
    }

    if (botAction === 'reply') {
      if (silent || result.replyKind === 'accepted' || result.replyKind === 'progress') return null
      if (!workRequestId || (result.receiptKind !== 'work_reply' && result.status !== 'saved')) return null
      const rawReplyKind = nonempty(result.replyKind) ?? nonempty(call.args.reply_kind)
      const replyKind: BotWorkReplyReceiptData['replyKind'] =
        rawReplyKind === 'completed' || rawReplyKind === 'needs_input' || rawReplyKind === 'failed'
          ? rawReplyKind
          : undefined
      const messageId = nonempty(result.messageId)
      const targetConversationId = localConversationId(result.targetConversationId)
      const targetConversationTitle = nonempty(result.targetConversationTitle)
      const targetEnvironmentId = nonempty(
        result.targetEnvironmentId ?? result.environmentId ?? call.args.environment_id,
      )
      const targetBotId = nonempty(result.targetBotId ?? result.toBotId)
      const targetBotName = nonempty(result.targetBotName ?? result.toBotName)
      const subject = nonempty(call.args.subject) ?? nonempty(result.subject)
      const body =
        nonempty(call.args.body) ??
        nonempty(call.args.message) ??
        nonempty(call.args.content) ??
        nonempty(result.body)
      return {
        resource: 'bot-work-reply',
        requestId: workRequestId,
        ...(messageId ? { messageId } : {}),
        ...(replyKind ? { replyKind } : {}),
        ...(targetConversationId ? { targetConversationId } : {}),
        ...(targetConversationTitle ? { targetConversationTitle } : {}),
        ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
        ...(targetBotId ? { targetBotId } : {}),
        ...(targetBotName ? { targetBotName } : {}),
        ...(subject ? { subject } : {}),
        ...(body ? { body } : {}),
      }
    }

    const remoteEnvironmentId = nonempty(
      result.environmentId ?? result.environment_id ?? result.targetEnvironmentId ?? call.args.environment_id,
    )
    const isRemoteBotSend =
      result.receiptKind === 'remote_bot_send' ||
      (result.receiptKind === undefined && Boolean(nonempty(result.operation)) && Boolean(remoteEnvironmentId))
    if (isRemoteBotSend) {
      const remoteStatus = nonempty(result.status)?.toLowerCase()
      const remoteToBotId = nonempty(result.toBotId) ?? nonempty(result.peerBotId)
      const remoteToBotName =
        nonempty(result.toBotName) ??
        nonempty(call.args.to) ??
        nonempty(result.environmentLabel)
      const remoteSubject = nonempty(result.subject) ?? nonempty(call.args.subject)
      if (remoteStatus === 'failed' || remoteStatus === 'revoked' || remoteStatus === 'detached') {
        return {
          resource: 'bot-call',
          phase: 'failed',
          action: 'send',
          peerRef: remoteToBotId ?? nonempty(call.args.to),
          ...(remoteToBotName ? { peerName: remoteToBotName } : {}),
          ...(remoteEnvironmentId ? { targetEnvironmentId: remoteEnvironmentId } : {}),
          ...(remoteSubject ? { subject: remoteSubject } : {}),
          error: nonempty(result.note) ?? extractToolErrorText(tool, result),
        }
      }
      if (!remoteToBotName) return null
      const rawPurpose = nonempty(result.purpose) ?? nonempty(call.args.purpose) ?? 'handoff'
      const purpose: 'handoff' | 'question' | 'status' =
        rawPurpose === 'question' || rawPurpose === 'status' ? rawPurpose : 'handoff'
      const peerBotId = nonempty(result.peerBotId)
      const targetEnvironmentLabel = nonempty(result.environmentLabel)
      const requestId = nonempty(result.messageId) ?? nonempty(result.operation)
      const body =
        nonempty(call.args.body) ??
        nonempty(call.args.message) ??
        nonempty(call.args.content) ??
        nonempty(result.body)
      return {
        resource: 'bot-send',
        ...(remoteStatus === 'queued' || remoteStatus === 'deduplicated' || remoteStatus === 'recorded_quietly'
          ? { delivery: remoteStatus }
          : {}),
        ...(requestId ? { requestId } : {}),
        ...(remoteToBotId ? { toBotId: remoteToBotId } : {}),
        ...(peerBotId ? { peerBotId } : {}),
        toBotName: remoteToBotName,
        purpose,
        ...(remoteSubject ? { subject: remoteSubject } : {}),
        ...(body ? { body } : {}),
        ...(remoteEnvironmentId ? { targetEnvironmentId: remoteEnvironmentId } : {}),
        ...(targetEnvironmentLabel ? { targetEnvironmentLabel } : {}),
      }
    }

    const legacyWorkReceipt =
      result.receiptKind === undefined &&
      (result.status === 'queued' || result.status === 'deduplicated' || result.status === 'recorded_quietly') &&
      Boolean(nonempty(result.toBotId))
    if (result.receiptKind !== 'work_request' && result.receiptKind !== 'item_note' && !legacyWorkReceipt) return null

    const toBotName = nonempty(result.toBotName) ?? nonempty(call.args.to)
    if (!toBotName) return null
    const rawPurpose = nonempty(result.purpose) ?? nonempty(call.args.purpose) ?? 'handoff'
    const purpose: 'handoff' | 'question' | 'status' =
      rawPurpose === 'question' || rawPurpose === 'status' ? rawPurpose : 'handoff'
    const toBotId = nonempty(result.toBotId)
    const delivery = result.status
    const requestId = nonempty(result.messageId)
    const subject = nonempty(call.args.subject)
    const body =
      nonempty(call.args.body) ??
      nonempty(call.args.message) ??
      nonempty(call.args.content) ??
      nonempty(result.body)
    const targetEnvironmentId = nonempty(
      result.targetEnvironmentId ?? result.environmentId ?? call.args.environment_id,
    )
    const targetConversationId = localConversationId(result.targetConversationId)
    return {
      resource: 'bot-send',
      ...(delivery === 'queued' || delivery === 'deduplicated' || delivery === 'recorded_quietly' ? { delivery } : {}),
      ...(requestId ? { requestId } : {}),
      ...(toBotId ? { toBotId } : {}),
      toBotName,
      purpose,
      ...(subject ? { subject } : {}),
      ...(body ? { body } : {}),
      ...(targetEnvironmentId ? { targetEnvironmentId } : {}),
      ...(targetConversationId ? { targetConversationId } : {}),
    }
  }

  if (!call || normalizeStatus(tool.status) !== 'completed') return null
  const fork = call.name === 'kivio_thread_transfer' && call.args.action === 'fork'
  if (!fork && call.name !== 'kivio_thread_launch' && call.name !== 'create_threads') return null
  const result = kivioMcpResult(tool)
  if (!result) return null
  if (call.name === 'create_threads') {
    if (!Array.isArray(result.threads)) return null
    const requested: unknown[] = Array.isArray(call.args.threads) ? call.args.threads : []
    const rows: ConversationReceiptRow[] = []
    for (const [position, item] of result.threads.entries()) {
      const rec = asRecord(item)
      const index =
        typeof rec.index === 'number' && Number.isInteger(rec.index) && rec.index >= 0 ? rec.index : position
      const title = nonempty(asRecord(requested[index]).title) ?? ''
      const conversationId = localConversationId(rec.thread_id)
      const error = nonempty(rec.error)
      if (conversationId) {
        rows.push({ kind: 'created', index, title, conversationId, taskId: nonempty(rec.id), warning: error })
      } else if (error) {
        rows.push({ kind: 'failed', index, title, error })
      }
    }
    return rows.length ? { resource: 'conversation', rows } : null
  }
  const conversationId = localConversationId(result.thread_id)
  if (!conversationId) return null
  return {
    resource: 'conversation',
    rows: [
      {
        kind: fork ? 'forked' : 'created',
        index: 0,
        title: nonempty(call.args.title) ?? '',
        conversationId,
        warning: nonempty(result.warning),
      },
    ],
  }
}

function botSendRetryKey(call: Invocation): string | null {
  if (call.name !== 'bot_send') return null
  const action = nonempty(call.args.action)
  if (action !== 'send' && action !== 'reply' && action !== 'create') return null
  const opKey = nonempty(call.args.operation_key)
  if (opKey) return `op:${opKey}`
  const target =
    action === 'send'
      ? nonempty(call.args.to)?.replace(/^@+/, '').toLowerCase()
      : action === 'create'
        ? nonempty(call.args.name)?.toLowerCase()
        : nonempty(call.args.reply_to) ?? nonempty(call.args.request_id)
  return target ? `${action}:${target}` : null
}

export function supersededBotCallErrors(tools: readonly MessageTool[]): Set<string> {
  const succeededKeys = new Set<string>()
  const supersededIds = new Set<string>()
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    const tool = tools[i]!
    const call = kivioMcpInvocation(tool)
    const key = call ? botSendRetryKey(call) : null
    if (!key) continue
    const receipt = extractToolReceipt(tool)
    if (receipt?.resource === 'bot-call' && receipt.phase === 'failed') {
      if (succeededKeys.has(key)) supersededIds.add(tool.id)
    } else if (
      receipt?.resource === 'bot-send' ||
      receipt?.resource === 'bot-direct-message' ||
      receipt?.resource === 'bot-work-reply' ||
      (call?.args.action === 'reply' && normalizeStatus(tool.status) === 'completed' && !kivioMcpResultFailed(tool))
    ) {
      succeededKeys.add(key)
    }
  }
  return supersededIds
}

export function extractSendToUserText(tool: MessageTool): string | undefined {
  const structured = asRecord(tool.structured)
  if (typeof structured.kivioMessage === 'string' && structured.kivioMessage.trim()) {
    if (!tool.serverId || isKivioServer(tool.serverId) || isKivioServer(tool.serverName)) {
      return structured.kivioMessage
    }
  }
  return undefined
}

export function extractUserSteerTool(tool: MessageTool): UserSteerPayload | null {
  if (tool.source !== 'native') return null
  const structured = asRecord(tool.structured)
  if (tool.name === 'user_steer' && structured.type === 'user_steer') {
    const text = typeof structured.text === 'string' ? structured.text.trim() : ''
    return text ? { kind: 'steer', text } : null
  }
  if (tool.name === 'user_follow_up' && structured.type === 'user_follow_up') {
    const text = typeof structured.text === 'string' ? structured.text.trim() : ''
    return text ? { kind: 'follow_up', text } : null
  }
  return null
}

export type PartitionedTurnTools = {
  workTools: MessageTool[]
  receipts: { toolId: string; receipt: McpActionReceiptData }[]
  sendToUserTexts: { toolId: string; text: string }[]
  userSteers: { toolId: string; payload: UserSteerPayload }[]
  hasExplicitWorkReply: boolean
}

export function partitionTurnTools(tools?: readonly MessageTool[]): PartitionedTurnTools {
  if (!tools?.length) {
    return { workTools: [], receipts: [], sendToUserTexts: [], userSteers: [], hasExplicitWorkReply: false }
  }
  const superseded = supersededBotCallErrors(tools)
  const workTools: MessageTool[] = []
  const receipts: { toolId: string; receipt: McpActionReceiptData }[] = []
  const sendToUserTexts: { toolId: string; text: string }[] = []
  const userSteers: { toolId: string; payload: UserSteerPayload }[] = []
  let hasExplicitWorkReply = false

  for (const tool of tools) {
    const steer = extractUserSteerTool(tool)
    if (steer) {
      userSteers.push({ toolId: tool.id, payload: steer })
      continue
    }
    const msgText = extractSendToUserText(tool)
    if (msgText) {
      sendToUserTexts.push({ toolId: tool.id, text: msgText })
      continue
    }
    if (superseded.has(tool.id)) {
      workTools.push(tool)
      continue
    }
    const receipt = extractToolReceipt(tool)
    if (receipt) {
      if (receipt.resource === 'bot-work-reply') hasExplicitWorkReply = true
      if (
        (receipt.resource === 'bot-direct-message' && receipt.silent) ||
        (receipt.resource === 'bot-call' && receipt.silent)
      ) {
        continue
      }
      receipts.push({ toolId: tool.id, receipt })
      continue
    }
    workTools.push(tool)
  }

  return { workTools, receipts, sendToUserTexts, userSteers, hasExplicitWorkReply }
}

export function extractWorkRequestTarget(
  prevUserMessage: Message | undefined,
): { requestId?: string; conversationId?: string; title?: string; subject?: string } | undefined {
  if (!prevUserMessage || prevUserMessage.role !== 'user') return undefined
  const raw = prevUserMessage.content.trimStart()
  if (!raw.startsWith('[工作会话协同请求 · ')) return undefined
  const nl = raw.indexOf('\n')
  const head = nl >= 0 ? raw.slice(0, nl) : raw
  const title = head.match(/来自对话「([^」]+)」/)?.[1]?.trim()
  const conversationId = head.match(/\(conv:\s*`([^`]+)`\)/)?.[1]?.trim()
  const subject = head.match(/主题：([^\]]+)/)?.[1]?.trim() || undefined
  const requestId = parseBotWorkRequestId(raw) ?? prevUserMessage.id
  return { requestId, conversationId, title, subject }
}

/**
 * Auto-synthesizes a `bot-work-reply` receipt when an assistant directly answers a
 * `[工作会话协同请求 · ...]` (`purpose === 'question'`) turn without calling `bot_send(reply)`.
 */
export function synthesizeAutoWorkReply(
  prevUserMessage: Message | undefined,
  assistantMessage: Message,
  hasExplicitWorkReply: boolean,
): BotWorkReplyReceiptData | undefined {
  if (hasExplicitWorkReply || assistantMessage.role !== 'assistant' || assistantMessage.streaming) return undefined
  const body = assistantMessage.content.trim()
  if (!body) return undefined
  if (!prevUserMessage || prevUserMessage.role !== 'user') return undefined
  const raw = prevUserMessage.content.trimStart()
  if (!raw.startsWith('[工作会话协同请求 · ')) return undefined
  const nl = raw.indexOf('\n')
  const head = nl >= 0 ? raw.slice(0, nl) : raw
  const purpose = head.match(/类型：([a-z_]+)/i)?.[1]?.trim().toLowerCase() || 'question'
  if (purpose !== 'question') return undefined
  const target = extractWorkRequestTarget(prevUserMessage)
  if (!target?.requestId) return undefined
  return {
    resource: 'bot-work-reply',
    requestId: target.requestId,
    messageId: assistantMessage.id,
    replyKind: assistantMessage.error ? 'failed' : 'completed',
    ...(target.conversationId ? { targetConversationId: target.conversationId } : {}),
    ...(target.title ? { targetConversationTitle: target.title } : {}),
    ...(target.subject ? { subject: target.subject } : {}),
    body,
  }
}

/**
 * Extracts `art_...` artifact IDs referenced via Markdown `[label](artifact:art_...)` or
 * `![alt](artifact://art_...)` while ignoring fenced code blocks and inline code spans.
 */
export function extractInlineArtifactIds(markdown: string, imagesOnly = false): Set<string> {
  const ids = new Set<string>()
  if (!markdown || !markdown.includes('artifact:')) return ids
  // Strip fenced code blocks and inline code spans before scanning links
  const withoutCode = markdown
    .replace(/^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]{0,3}\1[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, '')
  const re = /!?\[[^\]\n]{0,240}\]\(<?artifact:(?:\/\/)?(art_[a-z0-9_-]+)>?\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(withoutCode))) {
    if (m[1] && (!imagesOnly || m[0].startsWith('!'))) ids.add(m[1])
  }
  return ids
}

export function generatedImageIds(tool: MessageTool): string[] | undefined {
  if (kivioMcpInvocation(tool)?.name !== 'kivio_generate_image') return
  const images = kivioMcpResult(tool)?.images
  const ids = Array.isArray(images)
    ? images.flatMap(image => {
        const id = asRecord(image).id
        return typeof id === 'string' && /^art_[a-z0-9_-]+$/i.test(id) ? [id] : []
      })
    : [...extractInlineArtifactIds(kivioMcpResultText(tool) ?? '')]
  return ids.length ? ids : undefined
}
