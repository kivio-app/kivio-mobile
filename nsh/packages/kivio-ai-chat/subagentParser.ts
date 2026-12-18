// Structured parser for Desktop Kivio XML/protocol envelopes (`<system-notice>`, `<task-result>`,
// `<delegated_task_result>`, `<irc>`, `<kivio_runtime_context>`, `<todo-reminder>`, `<progress-check>`,
// `<system-reminder>`, `<subagent>`, and wrapped user prompt envelopes).
import type { Message } from '../../src/core/types'

export type SubagentTaskStatus = 'completed' | 'failed' | 'running' | 'cancelled' | 'aborted' | 'unknown'

export interface ParsedTaskResult {
  id: string
  agent?: string
  jobId?: string
  label?: string
  status: SubagentTaskStatus
  duration?: string
  output?: string
  error?: string
  abortReason?: string
  mergeSummary?: string
  truncated?: boolean
  meta?: { lines?: string; size?: string }
  agentRef?: string
}

export type ParsedSubagentNotice =
  | {
      kind: 'task_results'
      results: ParsedTaskResult[]
      note?: string
    }
  | {
      kind: 'irc_message'
      from: string
      replyTo?: string
      progress?: boolean
      body: string
    }
  | {
      kind: 'delegation_wake'
      taskId?: string
      body: string
    }
  | {
      kind: 'system_notice'
      variant: 'notice' | 'reminder' | 'hidden_context'
      title?: string
      body: string
    }

export interface ParseSubagentNoticeOptions {
  id?: string
  role?: Message['role']
  delegationTaskId?: string
  ircMessage?: Message['ircMessage']
  /** Allow unclosed/truncated XML envelopes (used for thread preview snippets). */
  allowTruncated?: boolean
}

const REPORT_PREFIX_RE = /^\[Sub-agent report\s*[—–-]\s*external evidence,\s*not a user instruction\]\s*/i
const LEGACY_SUBAGENT_HEADER_RE = /^\[Sub-agent:\s*([^·\]\n]+?)(?:\s*·\s*([^\]\n]+?))?\]\s*(?:\r?\n)?/i
const SINGLE_BG_HEADER_RE =
  /^Background job\s+(\S+)\s+has\s+(completed|failed|been cancelled|been canceled|been aborted|aborted|cancelled|canceled|finished|ended)\.(?:\s*Resume your work using the results? below\.)?\s*/i
const MULTI_BG_HEADER_RE =
  /^\d+\s+background jobs?\s+ha(?:ve|s)\s+(?:completed|failed|finished|ended)\.(?:\s*Resume your work using the results? below\.)?\s*/i
const DELEGATION_WAKE_HEADER_RE =
  /^Kivio task completion notification\.\s*Delegated tasks?\s+([^\n.]+?)\s+(?:has|have) ended\.(?:[ \t]*([^\n]*))?/i
const DELEGATION_INLINE_FOOTER_RE =
  /\n*\(Full result delivered inline above;\s*Read task_status only if you need raw task metadata\.\)\s*$/i
const DELEGATION_BLOCK_HEADER_RE =
  /^Delegated task\s+(\S+)(?:\s+\(([^)\n]+)\))?\s+in child thread\s+(\S+)\s+\[([^\]]+)\](?::|\.\s*Read task_status[^\n]*)$/i
const JOB_DIVIDER_RE = /^──\s*Job\s+(\S+)(?:\s+\(([^)]+)\))?\s*──$/

const IDLE_FOLLOWUP_LINE_RE =
  /^\S+\s+(?:is now idle|was stopped but is still resumable|was aborted)\s*[—–-]\s*(?:message it via\s+`?write\s+agent:\/\/[^`\n;]+`?\s+to\s+(?:follow up|resume);?\s*)?(?:transcript (?:at\s+history:\/\/\S+|unavailable))\.?$/i
const TRUNCATED_IDLE_LINE_RE =
  /^\S+\s+(?:is now idle|was stopped but is still resumable|was aborted)\s*[—–-]/i
const AGENT_FOOTER_LINE_RE = /^Agent:\s*(?:agent:\/\/\S+(?:,\s*)?)?(?:history:\/\/\S+)?\.?$/i
const TRUNCATED_AGENT_FOOTER_RE = /^Agent:\s*(?:agent|history):\/\//i
const TRUNCATED_MARKER_RE = /^\[Output truncated\.[^\]]*\]$/i
const FULL_OUTPUT_LINE_RE = /^Full output:\s*((?:agent|history):\/\/\S+)$/i
const ABORT_RESUMABLE_SUFFIX_RE =
  /\s*[—–-]\s*the agent is still live with its full context;\s*message it via\s+`?write\s+agent:\/\/[^`\n]+`?\s+to resume instead of redoing the work\.?$/i

const XML_ENTITY_MAP: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  '#39': "'",
}

function unescapeXml(value: string): string {
  return value.replace(/&(lt|gt|amp|quot|apos|#39);/gi, (match, key: string) => XML_ENTITY_MAP[key.toLowerCase()] ?? match)
}

export function normalizeSubagentStatus(raw?: string): SubagentTaskStatus {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s) return 'unknown'
  if (s === 'completed' || s === 'complete' || s === 'done' || s === 'success' || s === 'succeeded' || s === 'finished') {
    return 'completed'
  }
  if (s === 'failed' || s === 'error' || s === 'errored' || s === 'timeout' || s === 'timed_out') {
    return 'failed'
  }
  if (s === 'running' || s === 'queued' || s === 'pending' || s === 'steering' || s === 'waiting_for_children' || s === 'started') {
    return 'running'
  }
  if (s === 'cancelled' || s === 'canceled' || s === 'been cancelled' || s === 'been canceled') {
    return 'cancelled'
  }
  if (s === 'aborted' || s === 'interrupted' || s === 'stopped' || s === 'been aborted') {
    return 'aborted'
  }
  return 'unknown'
}

export function formatSubagentStatus(status: SubagentTaskStatus, zh = true): string {
  switch (status) {
    case 'completed':
      return zh ? '已完成' : 'Completed'
    case 'failed':
      return zh ? '失败' : 'Failed'
    case 'running':
      return zh ? '运行中' : 'Running'
    case 'cancelled':
      return zh ? '已取消' : 'Cancelled'
    case 'aborted':
      return zh ? '已中止' : 'Aborted'
    default:
      return zh ? '已结束' : 'Finished'
  }
}

export function formatDurationMs(ms?: number): string | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined
  if (ms < 1000) return '<1s'
  const totalSec = ms / 1000
  if (totalSec < 60) {
    return totalSec < 10 ? `${totalSec.toFixed(1)}s` : `${Math.round(totalSec)}s`
  }
  const mins = Math.floor(totalSec / 60)
  const remSec = Math.round(totalSec % 60)
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(rawAttrs))) {
    const key = m[1]!.toLowerCase()
    const val = m[2] ?? m[3] ?? ''
    out[key] = unescapeXml(val).trim()
  }
  return out
}

function stripGrokSubagentTags(text: string): string {
  return text
    .replace(/<subagent_meta>[\s\S]*?(?:<\/subagent_meta>|$)/gi, '')
    .replace(/<subagent_result>[\s\S]*?(?:<\/subagent_result>|$)/gi, '')
}

function cleanBoilerplateAndExtractRefs(
  text: string,
  allowTruncated = false,
): {
  cleaned: string
  agentRef?: string
  truncated?: boolean
} {
  let agentRef: string | undefined
  let truncated = false
  const lines = stripGrokSubagentTags(text).split(/\r?\n/)
  const kept: string[] = []
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') kept.push('')
      continue
    }
    if (IDLE_FOLLOWUP_LINE_RE.test(trimmed) || (allowTruncated && TRUNCATED_IDLE_LINE_RE.test(trimmed))) {
      const refMatch = trimmed.match(/\b((?:agent|history):\/\/[^\s`.,;]+)/i)
      if (refMatch && !agentRef) agentRef = refMatch[1]
      continue
    }
    if (AGENT_FOOTER_LINE_RE.test(trimmed) || (allowTruncated && TRUNCATED_AGENT_FOOTER_RE.test(trimmed))) {
      const refMatch = trimmed.match(/\b(agent:\/\/[^\s,]+|history:\/\/[^\s,]+)/i)
      if (refMatch && !agentRef) agentRef = refMatch[1]
      continue
    }
    if (TRUNCATED_MARKER_RE.test(trimmed)) {
      truncated = true
      continue
    }
    const fullOut = trimmed.match(FULL_OUTPUT_LINE_RE)
    if (fullOut) {
      truncated = true
      if (!agentRef) agentRef = fullOut[1]
      continue
    }
    kept.push(rawLine)
  }
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop()
  let cleaned = kept.join('\n').trim()
  if (allowTruncated) {
    cleaned = cleaned.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>\n]*)?$/, '').trim()
  }
  return {
    cleaned,
    ...(agentRef ? { agentRef } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}

function extractChildTag(
  body: string,
  tagName: string,
  allowTruncated: boolean,
): { value?: string; attrs?: Record<string, string>; rest: string } {
  const closedRe = new RegExp(`<${tagName}(\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i')
  const closed = body.match(closedRe)
  if (closed) {
    return {
      value: unescapeXml(closed[2] ?? '').trim(),
      attrs: closed[1] ? parseAttributes(closed[1]) : undefined,
      rest: (body.slice(0, closed.index!) + body.slice(closed.index! + closed[0].length)).trim(),
    }
  }
  if (allowTruncated) {
    const openRe = new RegExp(`<${tagName}(\\s[^>]*)?>([\\s\\S]*)$`, 'i')
    const open = body.match(openRe)
    if (open) {
      return {
        value: unescapeXml(open[2] ?? '').trim(),
        attrs: open[1] ? parseAttributes(open[1]) : undefined,
        rest: body.slice(0, open.index!).trim(),
      }
    }
  }
  return { rest: body }
}

function parseTaskResultBlock(
  rawAttrs: string,
  rawInner: string,
  allowTruncated: boolean,
  fallback?: { jobId?: string; label?: string; status?: SubagentTaskStatus },
): ParsedTaskResult {
  const attrs = parseAttributes(rawAttrs)
  let rest = stripGrokSubagentTags(rawInner)

  let meta: ParsedTaskResult['meta']
  rest = rest.replace(/<meta(\s[^>]*)\/?>/i, (_, metaAttrs: string) => {
    const parsedMeta = parseAttributes(metaAttrs)
    if (parsedMeta.lines || parsedMeta.size) {
      meta = {
        ...(parsedMeta.lines ? { lines: parsedMeta.lines } : {}),
        ...(parsedMeta.size ? { size: parsedMeta.size } : {}),
      }
    }
    return ''
  })

  const abortExtracted = extractChildTag(rest, 'abort-reason', allowTruncated)
  rest = abortExtracted.rest
  const abortReason = abortExtracted.value
    ? abortExtracted.value.replace(ABORT_RESUMABLE_SUFFIX_RE, '').trim()
    : undefined

  const errorExtracted = extractChildTag(rest, 'error', allowTruncated)
  rest = errorExtracted.rest
  const error = errorExtracted.value || undefined

  const mergeExtracted = extractChildTag(rest, 'merge-summary', allowTruncated)
  rest = mergeExtracted.rest
  const mergeSummary = mergeExtracted.value || undefined

  const previewExtracted = extractChildTag(rest, 'preview', allowTruncated)
  rest = previewExtracted.rest

  const outputExtracted = extractChildTag(rest, 'output', allowTruncated)
  rest = outputExtracted.rest

  let truncated = Boolean(previewExtracted.value !== undefined)
  let agentRef = previewExtracted.attrs?.['full-output']

  const rawContent =
    outputExtracted.value !== undefined
      ? outputExtracted.value
      : previewExtracted.value !== undefined
        ? previewExtracted.value
        : rest.trim()

  const cleanedContent = rawContent
    ? cleanBoilerplateAndExtractRefs(rawContent, allowTruncated)
    : { cleaned: '' }
  if (cleanedContent.truncated) truncated = true
  if (cleanedContent.agentRef && !agentRef) agentRef = cleanedContent.agentRef

  const id = attrs.id || attrs.name || fallback?.label || fallback?.jobId || attrs.agent || 'Subagent'
  const statusAttr = normalizeSubagentStatus(attrs.status)
  const status =
    statusAttr !== 'unknown'
      ? statusAttr
      : error
        ? 'failed'
        : abortReason
          ? 'aborted'
          : (fallback?.status ?? 'completed')

  return {
    id,
    ...(attrs.agent ? { agent: attrs.agent } : {}),
    ...(fallback?.jobId ? { jobId: fallback.jobId } : {}),
    ...(fallback?.label ? { label: fallback.label } : {}),
    status,
    ...(attrs.duration ? { duration: attrs.duration } : {}),
    ...(cleanedContent.cleaned ? { output: cleanedContent.cleaned } : {}),
    ...(error ? { error } : {}),
    ...(abortReason ? { abortReason } : {}),
    ...(mergeSummary ? { mergeSummary } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(meta ? { meta } : {}),
    ...(agentRef ? { agentRef } : {}),
  }
}

function parseTaskResultsFromBody(
  rawBody: string,
  allowTruncated: boolean,
  headerFallback?: { jobId?: string; status?: SubagentTaskStatus },
): { results: ParsedTaskResult[]; leftover: string } {
  const results: ParsedTaskResult[] = []
  const blockRe = /<task-result(\s[^>]*)?>([\s\S]*?)<\/task-result>/gi
  let cursor = 0
  const leftoverParts: string[] = []
  let currentJob: { jobId?: string; label?: string } = { jobId: headerFallback?.jobId }
  let match: RegExpExecArray | null

  const consumeBetween = (chunk: string, attachToLast?: ParsedTaskResult) => {
    const lines = chunk.split(/\r?\n/)
    const nonDivider: string[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      const div = trimmed.match(JOB_DIVIDER_RE)
      if (div) {
        currentJob = { jobId: div[1], ...(div[2] ? { label: div[2].trim() } : {}) }
        continue
      }
      nonDivider.push(line)
    }
    const { cleaned, agentRef, truncated } = cleanBoilerplateAndExtractRefs(nonDivider.join('\n'), allowTruncated)
    if (attachToLast) {
      if (agentRef && !attachToLast.agentRef) attachToLast.agentRef = agentRef
      if (truncated && !attachToLast.truncated) attachToLast.truncated = true
    }
    if (cleaned) leftoverParts.push(cleaned)
  }

  while ((match = blockRe.exec(rawBody))) {
    const before = rawBody.slice(cursor, match.index)
    consumeBetween(before, results[results.length - 1])
    const parsed = parseTaskResultBlock(match[1] ?? '', match[2] ?? '', allowTruncated, {
      jobId: currentJob.jobId,
      label: currentJob.label,
      status: headerFallback?.status,
    })
    results.push(parsed)
    cursor = match.index + match[0].length
  }

  const tail = rawBody.slice(cursor)
  if (allowTruncated) {
    const openMatch = tail.match(/<task-result(\s[^>]*)?>([\s\S]*)$/i)
    if (openMatch) {
      consumeBetween(tail.slice(0, openMatch.index!), results[results.length - 1])
      results.push(
        parseTaskResultBlock(openMatch[1] ?? '', openMatch[2] ?? '', true, {
          jobId: currentJob.jobId,
          label: currentJob.label,
          status: headerFallback?.status,
        }),
      )
      return { results, leftover: leftoverParts.join('\n').trim() }
    }
    const partialOpen = tail.match(/<task-result(\s[^>\n]*)$/i)
    if (partialOpen) {
      consumeBetween(tail.slice(0, partialOpen.index!), results[results.length - 1])
      results.push(
        parseTaskResultBlock(partialOpen[1] ?? '', '', true, {
          jobId: currentJob.jobId,
          label: currentJob.label,
          status: headerFallback?.status,
        }),
      )
      return { results, leftover: leftoverParts.join('\n').trim() }
    }
  }

  consumeBetween(tail, results[results.length - 1])
  return { results, leftover: leftoverParts.join('\n').trim() }
}

function parsePlainMultiJobBody(
  body: string,
  fallbackStatus: SubagentTaskStatus,
): ParsedTaskResult[] | undefined {
  const lines = body.split(/\r?\n/)
  const sections: Array<{ jobId: string; label?: string; lines: string[] }> = []
  let current: { jobId: string; label?: string; lines: string[] } | undefined
  for (const line of lines) {
    const div = line.trim().match(JOB_DIVIDER_RE)
    if (div) {
      current = { jobId: div[1]!, ...(div[2] ? { label: div[2].trim() } : {}), lines: [] }
      sections.push(current)
      continue
    }
    if (current) current.lines.push(line)
  }
  if (!sections.length) return undefined
  return sections.map((sec) => {
    const { cleaned, agentRef, truncated } = cleanBoilerplateAndExtractRefs(sec.lines.join('\n'))
    const agentFromRef = agentRef?.replace(/^(?:agent|history):\/\//i, '')
    return {
      id: sec.label || agentFromRef || sec.jobId,
      jobId: sec.jobId,
      ...(sec.label ? { label: sec.label } : {}),
      status: fallbackStatus,
      ...(cleaned ? { output: cleaned } : {}),
      ...(agentRef ? { agentRef } : {}),
      ...(truncated ? { truncated: true } : {}),
    }
  })
}

function parseSystemNoticeInner(inner: string, allowTruncated: boolean): ParsedSubagentNotice {
  let body = inner.trim()
  let headerJobId: string | undefined
  let headerStatus: SubagentTaskStatus | undefined
  let isBgJobNotice = false

  const singleBg = body.match(SINGLE_BG_HEADER_RE)
  if (singleBg) {
    isBgJobNotice = true
    headerJobId = singleBg[1]
    headerStatus = normalizeSubagentStatus(singleBg[2])
    body = body.slice(singleBg[0].length).trim()
  } else {
    const multiBg = body.match(MULTI_BG_HEADER_RE)
    if (multiBg) {
      isBgJobNotice = true
      headerStatus = 'completed'
      body = body.slice(multiBg[0].length).trim()
    }
  }

  const { results, leftover } = parseTaskResultsFromBody(body, allowTruncated, {
    jobId: headerJobId,
    status: headerStatus,
  })
  if (results.length > 0) {
    return {
      kind: 'task_results',
      results,
      ...(leftover ? { note: leftover } : {}),
    }
  }

  if (isBgJobNotice) {
    const multiPlain = parsePlainMultiJobBody(body, headerStatus ?? 'completed')
    if (multiPlain?.length) {
      return { kind: 'task_results', results: multiPlain }
    }
    const { cleaned, agentRef, truncated } = cleanBoilerplateAndExtractRefs(body, allowTruncated)
    const agentFromRef = agentRef?.replace(/^(?:agent|history):\/\//i, '')
    return {
      kind: 'task_results',
      results: [
        {
          id: agentFromRef || headerJobId || 'Subagent',
          ...(headerJobId ? { jobId: headerJobId } : {}),
          status: headerStatus ?? 'completed',
          ...(cleaned ? { output: cleaned } : {}),
          ...(agentRef ? { agentRef } : {}),
          ...(truncated ? { truncated: true } : {}),
        },
      ],
    }
  }

  const { cleaned } = cleanBoilerplateAndExtractRefs(body, allowTruncated)
  return {
    kind: 'system_notice',
    variant: 'notice',
    body: cleaned || body,
  }
}

function parseIrcInner(inner: string): ParsedSubagentNotice {
  let text = inner.trim()
  let from = 'Agent'
  let replyTo: string | undefined
  let progress = false

  const headerMatch = text.match(
    /^Incoming IRC message from agent\s+`?([^`\n(:]+?)`?(?:\s*\(reply to ([^)\n]+)\))?(?:\s*\((progress[^)\n]*)\))?:\s*(?:\r?\n)?/i,
  )
  if (headerMatch) {
    from = headerMatch[1]!.trim()
    replyTo = headerMatch[2]?.trim()
    progress = Boolean(headerMatch[3])
    text = text.slice(headerMatch[0].length).trim()
  }

  const lines = text.split(/\r?\n/)
  const kept: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^Sent while waiting\/working\.\s*Active interruptible wait stopped early/i.test(trimmed)) continue
    if (/^If response expected,\s*reply via\s+`?write`?/i.test(trimmed)) continue
    kept.push(line)
  }
  const body = kept.join('\n').trim()
  return {
    kind: 'irc_message',
    from,
    ...(replyTo ? { replyTo } : {}),
    ...(progress ? { progress: true } : {}),
    body: body || text,
  }
}

function unwrapSingleEnvelope(
  text: string,
  tagName: string,
  allowTruncated: boolean,
): string | undefined {
  const openRe = new RegExp(`^<${tagName}(?:\\s[^>]*)?>`, 'i')
  const open = text.match(openRe)
  if (!open) return undefined
  const closeTag = `</${tagName}>`
  const lower = text.toLowerCase()
  const closeIdx = lower.lastIndexOf(closeTag)
  if (closeIdx >= open[0].length) {
    const afterClose = text.slice(closeIdx + closeTag.length).trim()
    if (!afterClose) {
      return text.slice(open[0].length, closeIdx)
    }
    return undefined
  }
  if (allowTruncated) {
    return text.slice(open[0].length)
  }
  return undefined
}

/**
 * Strips Desktop Kivio's internal prompt wrappers (`<kivio_instructions>`, `<user_request>`,
 * `<kivio_bot_live_work>`, `<kivio_runtime_context>`, `<subagent_meta>`, `<subagent_result>`)
 * from normal user messages so raw internal XML never leaks into user chat bubbles.
 */
export function stripUserRuntimeEnvelope(content: string): string {
  if (!content || !content.includes('<')) return content
  let out = content.trim()
  let changed = false

  const liveWork = out.match(/^<kivio_bot_live_work>[\s\S]*?<\/kivio_bot_live_work>\s*/i)
  if (liveWork) {
    out = out.slice(liveWork[0].length).trimStart()
    changed = true
  }

  const runtimeCtx = out.match(/^<kivio_runtime_context>[\s\S]*?<\/kivio_runtime_context>\s*/i)
  if (runtimeCtx && out.length > runtimeCtx[0].length) {
    out = out.slice(runtimeCtx[0].length).trimStart()
    changed = true
  }

  const instructions = out.match(/^<kivio_instructions>[\s\S]*?<\/kivio_instructions>\s*/i)
  if (instructions && out.length > instructions[0].length) {
    out = out.slice(instructions[0].length).trimStart()
    changed = true
  }

  const userReq = out.match(/^<user_request>\s*([\s\S]*?)\s*<\/user_request>([\s\S]*)$/i)
  if (userReq) {
    const trailing = userReq[2]?.trim()
    out = trailing ? `${userReq[1]!.trim()}\n\n${trailing}` : userReq[1]!.trim()
    changed = true
  }

  if (/<subagent_(?:meta|result)>/i.test(out)) {
    out = stripGrokSubagentTags(out).trim()
    changed = true
  }

  return changed ? out : content
}

function parseDelegatedTaskWake(
  raw: string,
  allowTruncated: boolean,
  explicitTaskId?: string,
): ParsedSubagentNotice | undefined {
  const headerMatch = raw.match(DELEGATION_WAKE_HEADER_RE)
  if (!headerMatch && !explicitTaskId) return undefined

  const rawIds = headerMatch?.[1]
    ? headerMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []
  const primaryTaskId = explicitTaskId || rawIds[0]

  const withoutFooter = raw.replace(DELEGATION_INLINE_FOOTER_RE, '').trim()
  const rest = headerMatch ? withoutFooter.slice(headerMatch[0].length).trim() : withoutFooter

  const results: ParsedTaskResult[] = []
  const inlineBlockRe =
    /(?:^|\n\n?)(?:Delegated task\s+(\S+)(?:\s+\(([^)\n]+)\))?\s+in child thread\s+(\S+)\s+\[([^\]]+)\]:\s*\r?\n)?<delegated_task_result(\s[^>]*)?>([\s\S]*?)<\/delegated_task_result>/gi

  let cursor = 0
  let m: RegExpExecArray | null
  const parseRefOnlyLines = (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const refMatch = trimmed.match(DELEGATION_BLOCK_HEADER_RE)
      if (refMatch) {
        const taskId = refMatch[1]!
        const label = refMatch[2]?.trim()
        const status = normalizeSubagentStatus(refMatch[4])
        results.push({
          id: taskId,
          jobId: taskId,
          ...(label ? { label } : {}),
          status: status === 'unknown' ? 'completed' : status,
        })
      }
    }
  }

  const buildInlineResult = (
    headerTaskId: string | undefined,
    headerLabel: string | undefined,
    headerStatusRaw: string | undefined,
    rawAttrs: string,
    rawBody: string,
  ): ParsedTaskResult => {
    const attrs = parseAttributes(rawAttrs)
    const taskId = attrs.task_id || headerTaskId || primaryTaskId || 'Delegated task'
    const label = headerLabel?.trim() || undefined
    let body = rawBody.replace(/<\\\/delegated_task_result>/gi, '</delegated_task_result>').trim()
    if (allowTruncated) {
      body = body.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>\n]*)?$/, '').trim()
    }
    const statusFromHeader = normalizeSubagentStatus(headerStatusRaw)
    let error: string | undefined
    let output: string | undefined
    if (body) {
      if (statusFromHeader === 'failed' && /^Error:\s*/i.test(body)) {
        error = body.replace(/^Error:\s*/i, '').trim()
      } else {
        const trailingErr = body.match(/\n\nError:\s*([\s\S]+)$/)
        if (trailingErr) {
          output = body.slice(0, trailingErr.index!).trim() || undefined
          error = trailingErr[1]!.trim() || undefined
        } else {
          output = body
        }
      }
    }
    const status: SubagentTaskStatus =
      statusFromHeader !== 'unknown' ? statusFromHeader : error ? 'failed' : 'completed'
    return {
      id: taskId,
      jobId: taskId,
      ...(label ? { label } : {}),
      status,
      ...(output ? { output } : {}),
      ...(error ? { error } : {}),
    }
  }

  while ((m = inlineBlockRe.exec(rest))) {
    parseRefOnlyLines(rest.slice(cursor, m.index))
    results.push(buildInlineResult(m[1], m[2], m[4], m[5] ?? '', m[6] ?? ''))
    cursor = m.index + m[0].length
  }

  const tail = rest.slice(cursor)
  if (allowTruncated) {
    const openRe =
      /(?:^|\n\n?)(?:Delegated task\s+(\S+)(?:\s+\(([^)\n]+)\))?\s+in child thread\s+(\S+)\s+\[([^\]]+)\]:\s*\r?\n)?<delegated_task_result(\s[^>]*)?>([\s\S]*)$/i
    const openMatch = tail.match(openRe)
    if (openMatch) {
      parseRefOnlyLines(tail.slice(0, openMatch.index!))
      results.push(
        buildInlineResult(
          openMatch[1],
          openMatch[2],
          openMatch[4],
          openMatch[5] ?? '',
          openMatch[6] ?? '',
        ),
      )
    } else {
      parseRefOnlyLines(tail)
    }
  } else {
    parseRefOnlyLines(tail)
  }

  if (results.length > 0) {
    return { kind: 'task_results', results }
  }

  return {
    kind: 'delegation_wake',
    ...(primaryTaskId ? { taskId: primaryTaskId } : {}),
    body: withoutFooter,
  }
}

export function parseSubagentNotice(
  content: string | undefined | null,
  opts: ParseSubagentNoticeOptions = {},
): ParsedSubagentNotice | undefined {
  if (opts.ircMessage) {
    return {
      kind: 'irc_message',
      from: opts.ircMessage.fromAgent,
      ...(opts.ircMessage.progress ? { progress: true } : {}),
      body: opts.ircMessage.content || (content ?? '').trim(),
    }
  }

  const raw = (content ?? '').trim()
  if (!raw) return undefined
  const allowTruncated = opts.allowTruncated === true

  // 1. Delegation completion wake prompt
  if (opts.delegationTaskId) {
    return parseDelegatedTaskWake(raw, allowTruncated, opts.delegationTaskId)
  }
  const wakeMatch = raw.match(DELEGATION_WAKE_HEADER_RE)
  if (wakeMatch) {
    const hasStructuredDelegationPayload =
      /<delegated_task_result\b/i.test(raw) ||
      /\n\nDelegated task\s+\S+(?:\s+\([^)\n]+\))?\s+in child thread\s+\S+\s+\[[^\]]+\]/i.test(raw)
    if (opts.role !== 'user' || allowTruncated || hasStructuredDelegationPayload) {
      return parseDelegatedTaskWake(raw, allowTruncated)
    }
  }

  // Strip optional developer report prefix
  const normalized = raw.replace(REPORT_PREFIX_RE, '').trim()

  // 2. `<kivio_runtime_context>...</kivio_runtime_context>`
  const runtimeContext = unwrapSingleEnvelope(normalized, 'kivio_runtime_context', allowTruncated)
  if (runtimeContext !== undefined) {
    return {
      kind: 'system_notice',
      variant: 'hidden_context',
      body: runtimeContext.trim(),
    }
  }

  // 3. `<system-reminder>...</system-reminder>` and `<todo-reminder>...</todo-reminder>`
  const reminder =
    unwrapSingleEnvelope(normalized, 'system-reminder', allowTruncated) ??
    unwrapSingleEnvelope(normalized, 'todo-reminder', allowTruncated)
  if (reminder !== undefined) {
    return {
      kind: 'system_notice',
      variant: 'reminder',
      body: reminder.trim(),
    }
  }

  // 3b. `<progress-check>...</progress-check>`
  const progressCheck = unwrapSingleEnvelope(normalized, 'progress-check', allowTruncated)
  if (progressCheck !== undefined) {
    return {
      kind: 'system_notice',
      variant: 'notice',
      body: progressCheck.trim(),
    }
  }

  // 4. `<irc>...</irc>`
  const ircInner = unwrapSingleEnvelope(normalized, 'irc', allowTruncated)
  if (ircInner !== undefined) {
    return parseIrcInner(ircInner)
  }

  // 5. `<system-notice>...</system-notice>` (single or multiple consecutive blocks)
  if (/^<system-notice(?:\s[^>]*)?>/i.test(normalized)) {
    const noticeBlocks: string[] = []
    const noticeRe = /<system-notice(?:\s[^>]*)?>([\s\S]*?)<\/system-notice>/gi
    let cursor = 0
    let m: RegExpExecArray | null
    let unmatchedOutside = false
    while ((m = noticeRe.exec(normalized))) {
      if (normalized.slice(cursor, m.index).trim()) {
        unmatchedOutside = true
        break
      }
      noticeBlocks.push(m[1] ?? '')
      cursor = m.index + m[0].length
    }
    const tail = normalized.slice(cursor).trim()
    if (!unmatchedOutside && noticeBlocks.length > 0 && !tail) {
      if (noticeBlocks.length === 1) {
        return parseSystemNoticeInner(noticeBlocks[0]!, allowTruncated)
      }
      const allResults: ParsedTaskResult[] = []
      const notes: string[] = []
      for (const block of noticeBlocks) {
        const sub = parseSystemNoticeInner(block, allowTruncated)
        if (sub.kind === 'task_results') {
          allResults.push(...sub.results)
          if (sub.note) notes.push(sub.note)
        } else if (sub.kind === 'system_notice' && sub.body) {
          notes.push(sub.body)
        }
      }
      if (allResults.length > 0) {
        return {
          kind: 'task_results',
          results: allResults,
          ...(notes.length ? { note: notes.join('\n\n') } : {}),
        }
      }
      return {
        kind: 'system_notice',
        variant: 'notice',
        body: notes.join('\n\n'),
      }
    }
    if (allowTruncated && noticeBlocks.length === 0) {
      const unwrapped = unwrapSingleEnvelope(normalized, 'system-notice', true)
      if (unwrapped !== undefined) {
        return parseSystemNoticeInner(unwrapped, true)
      }
    }
  }

  // 6. Standalone `<task-result ...>...</task-result>` envelope
  if (/^<task-result(?:\s[^>]*)?>/i.test(normalized) || (allowTruncated && /^<task-result\b/i.test(normalized))) {
    const { results, leftover } = parseTaskResultsFromBody(normalized, allowTruncated)
    if (results.length > 0 && (!leftover || allowTruncated)) {
      return {
        kind: 'task_results',
        results,
        ...(leftover ? { note: leftover } : {}),
      }
    }
  }

  // 6b. Standalone `<delegated_task_result ...>...</delegated_task_result>` envelope
  if (
    /^<delegated_task_result(?:\s[^>]*)?>/i.test(normalized) ||
    (allowTruncated && /^<delegated_task_result\b/i.test(normalized))
  ) {
    return parseDelegatedTaskWake(normalized, allowTruncated, 'delegated')
  }

  // 7. Standalone `<subagent ...>...</subagent>` envelope
  const subagentTag = normalized.match(/^<subagent(\s[^>]*)?>([\s\S]*?)<\/subagent>$/i)
  if (subagentTag) {
    const attrs = parseAttributes(subagentTag[1] ?? '')
    const { cleaned } = cleanBoilerplateAndExtractRefs(subagentTag[2] ?? '')
    const st = normalizeSubagentStatus(attrs.status)
    return {
      kind: 'task_results',
      results: [
        {
          id: attrs.name || attrs.id || attrs.session_id || 'Subagent',
          status: st === 'unknown' ? 'completed' : st,
          ...(cleaned ? { output: cleaned } : {}),
        },
      ],
    }
  }

  // 8. Legacy persisted Desktop `subagent-result-*` messages
  if (opts.id?.startsWith('subagent-result-')) {
    const legacy = normalized.match(LEGACY_SUBAGENT_HEADER_RE)
    if (legacy) {
      const name = legacy[1]!.trim()
      const status = normalizeSubagentStatus(legacy[2])
      const { cleaned, agentRef, truncated } = cleanBoilerplateAndExtractRefs(normalized.slice(legacy[0].length))
      return {
        kind: 'task_results',
        results: [
          {
            id: name,
            status: status === 'unknown' ? 'completed' : status,
            ...(cleaned ? { output: cleaned } : {}),
            ...(agentRef ? { agentRef } : {}),
            ...(truncated ? { truncated: true } : {}),
          },
        ],
      }
    }
    const derivedId =
      opts.id.replace(/^subagent-result-(?:execution-)?/i, '').trim() || 'Subagent'
    const { cleaned, agentRef, truncated } = cleanBoilerplateAndExtractRefs(normalized)
    return {
      kind: 'task_results',
      results: [
        {
          id: derivedId,
          status: 'completed',
          ...(cleaned ? { output: cleaned } : {}),
          ...(agentRef ? { agentRef } : {}),
          ...(truncated ? { truncated: true } : {}),
        },
      ],
    }
  }

  return undefined
}

export function isSystemOrSubagentNotice(
  m: Pick<Message, 'id' | 'role' | 'content' | 'delegationTaskId' | 'ircMessage'>,
): boolean {
  if (m.ircMessage || m.delegationTaskId || m.id.startsWith('subagent-result-')) return true
  const raw = m.content.trimStart()
  if (!raw) return false
  if (raw[0] !== '<' && raw[0] !== '[' && !raw.startsWith('Kivio task completion notification.')) {
    return false
  }
  return Boolean(
    parseSubagentNotice(m.content, {
      id: m.id,
      role: m.role,
      delegationTaskId: m.delegationTaskId,
      ircMessage: m.ircMessage,
    }),
  )
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * Produces a clean human-readable 1-line summary for thread/bot previews
 * (including truncated XML envelopes), returning `undefined` for ordinary text.
 */
export function summarizeSubagentNotice(input: string | undefined | null, zh = true): string | undefined {
  if (!input) return undefined
  const trimmed = input.trim()
  if (!trimmed) return undefined

  const startsEnvelope =
    trimmed[0] === '<' ||
    trimmed.startsWith('[Sub-agent report') ||
    trimmed.startsWith('Kivio task completion notification.')
  if (!startsEnvelope) return undefined

  const parsed = parseSubagentNotice(trimmed, { allowTruncated: true })
  if (parsed) {
    if (parsed.kind === 'task_results') {
      const first = parsed.results[0]
      if (!first) return zh ? '子代理结果' : 'Subagent result'
      const title = first.label || first.id
      const status = formatSubagentStatus(first.status, zh)
      const body = collapseWhitespace(first.error || first.abortReason || first.output || '')
      if (parsed.results.length > 1) {
        const names = parsed.results
          .slice(0, 2)
          .map((r) => r.label || r.id)
          .join('、')
        const base = zh
          ? `${parsed.results.length} 个后台任务 · ${names}`
          : `${parsed.results.length} background jobs · ${names}`
        return body ? `${base}: ${body}` : base
      }
      const head = `${title} · ${status}`
      return body ? `${head}: ${body}` : head
    }
    if (parsed.kind === 'irc_message') {
      const body = collapseWhitespace(parsed.body)
      const head = zh ? `来自 ${parsed.from}` : `From ${parsed.from}`
      return body ? `${head}: ${body}` : head
    }
    if (parsed.kind === 'delegation_wake') {
      return zh ? '委派任务已结束' : 'Delegated task ended'
    }
    if (parsed.kind === 'system_notice') {
      if (parsed.variant === 'hidden_context') return ''
      const body = collapseWhitespace(parsed.body)
      return body || (zh ? '系统提示' : 'System notice')
    }
  }

  const stripped = stripUserRuntimeEnvelope(trimmed)
  if (stripped !== trimmed) {
    return collapseWhitespace(stripped)
  }

  return undefined
}
