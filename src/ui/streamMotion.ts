import type { Message, Pending, RetryStatus } from '../core/types'
import { graphemeBoundaries } from './textBoundaries'

export type Translate = (zh: string, en: string) => string
export type MessageTool = NonNullable<Message['tools']>[number]

/**
 * Keep the prefix on a grapheme boundary. Avoid segmenting the settled
 * document on every frame, especially for long code blocks and tables.
 */
export function safeTextPrefix(text: string, count: number): string {
  if (count <= 0 || !text) return ''
  if (count >= text.length) return text
  let end = Math.floor(count)
  if (end <= 0) return ''
  const prev = text.charCodeAt(end - 1)
  if (prev >= 0xd800 && prev <= 0xdbff) {
    end -= 1
  }
  if (!end) return ''
  const next = text.charCodeAt(end)
  if (text.charCodeAt(end - 1) !== 0x200d &&
      (next >= 32 && next < 0x300 || next >= 0x4e00 && next <= 0x9fff)) {
    return text.slice(0, end)
  }
  // Regional indicators pair from the start of the run, which may be
  // outside the local window. A new window can't reset their parity.
  const flag = (at: number) => {
    const code = text.codePointAt(at)
    return code != null && code >= 0x1f1e6 && code <= 0x1f1ff
  }
  if (flag(end)) {
    let start = end
    while (start >= 2 && flag(start - 2)) start -= 2
    if (start !== end) return text.slice(0, end - (end - start) % 4)
  }
  // A long combining sequence can straddle both edges. Grow the window
  // only when the selected cluster touches its artificial left boundary.
  for (let width = 40; ; width *= 2) {
    let start = Math.max(0, end - width)
    if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--
    const local = graphemeBoundaries(text.slice(start, end + 8))
    let i = local.length - 1
    while (i > 0 && start + local[i] > end) i--
    if (!start || i > 1) return text.slice(0, start + local[i])
  }
}

/** Show the start of a new answer without waiting for a timer. When the
 * host replaces a provisional answer, never show its stale prefix. */
export function streamFrame(shown: string, target: string) {
  if (!target.startsWith(shown)) return target
  return shown.length < 6 ? safeTextPrefix(target, 6) : shown
}

export interface StreamPacerOptions {
  /** Maximum visual lag behind the latest arrived buffer (seconds). */
  maxLagSeconds?: number
  /** Minimum reveal cadence so short bursts feel alive (chars/sec). */
  minCharsPerSecond?: number
  /** Time constant for exponential arrival-rate smoothing (seconds). */
  rateTauSeconds?: number
}

/**
 * Smooths jerky token/chunk bursts into an even, human-readable typing stream.
 * Inspired by dsh-Go's StreamPacer: adapts reveal speed to smoothed arrival rate
 * while guaranteeing visual lag never exceeds maxLagSeconds.
 */
export class StreamPacer {
  private readonly maxLagSeconds: number
  private readonly minCharsPerSecond: number
  private readonly rateTauSeconds: number
  private displayed: number
  private lastTargetLen: number
  private arrivalRate = 0
  private drainRate = 0

  constructor(initialLength = 0, options: StreamPacerOptions = {}) {
    this.maxLagSeconds = options.maxLagSeconds ?? 0.35
    this.minCharsPerSecond = options.minCharsPerSecond ?? 40
    this.rateTauSeconds = options.rateTauSeconds ?? 0.8
    const init = Math.max(0, Math.floor(initialLength))
    this.displayed = init
    this.lastTargetLen = init
  }

  advance(target: string, dtSeconds: number): string {
    const len = target.length
    if (!len || len < this.displayed) return this.flush(target)

    const dt = Math.max(0.001, Math.min(dtSeconds, 0.25))
    const arrived = Math.max(0, len - this.lastTargetLen)
    this.lastTargetLen = len

    const alpha = 1 - Math.exp(-dt / this.rateTauSeconds)
    const instantRate = arrived / dt
    this.arrivalRate = this.arrivalRate + (instantRate - this.arrivalRate) * alpha

    const backlog = len - this.displayed
    if (backlog <= 0) return target

    // A shrinking backlog must not keep moving its own deadline forward.
    // Retain the fastest required drain rate until the burst is consumed.
    this.drainRate = Math.max(this.drainRate, backlog / this.maxLagSeconds)
    const rate = Math.max(this.minCharsPerSecond, this.arrivalRate, this.drainRate)
    this.displayed = Math.min(len, this.displayed + rate * dt)
    if (len - this.displayed < 1) {
      this.displayed = len
      this.drainRate = 0
    }
    return safeTextPrefix(target, Math.floor(this.displayed))
  }

  flush(target: string): string {
    this.reset(target.length)
    return target
  }

  caughtUp(target: string): boolean {
    return this.displayed >= target.length
  }

  reset(initialLength = 0): void {
    const init = Math.max(0, Math.floor(initialLength))
    this.displayed = init
    this.lastTargetLen = init
    this.arrivalRate = 0
    this.drainRate = 0
  }
}

// T3 Code Mobile discrete shimmer cadence: 12 steps across 1350ms sweep + 1450ms pause.
export const SHIMMER_SWEEP_MS = 1350
export const SHIMMER_PAUSE_MS = 1450
export const SHIMMER_STEPS = 12
export const SHIMMER_CYCLE_MS = SHIMMER_SWEEP_MS + SHIMMER_PAUSE_MS

/**
 * Returns a discrete progress value in [0, 1] during the shimmer sweep,
 * or -1 during the rest pause.
 */
export function shimmerProgressAt(elapsedMs: number): number {
  const mod = ((elapsedMs % SHIMMER_CYCLE_MS) + SHIMMER_CYCLE_MS) % SHIMMER_CYCLE_MS
  if (mod >= SHIMMER_SWEEP_MS) return -1
  const step = Math.floor((mod / SHIMMER_SWEEP_MS) * SHIMMER_STEPS)
  return Math.min(1, step / Math.max(1, SHIMMER_STEPS - 1))
}

const ACTIVE_TOOL_STATUS = /^(running|pending|queued|in_progress|calling|executing|started|working)$/i

export function isToolActive(tool: MessageTool): boolean {
  if (tool.error) return false
  return ACTIVE_TOOL_STATUS.test(tool.status.trim())
}

function cleanRawToolName(rawName: string): string {
  const trimmed = rawName.trim()
  if (!trimmed) return 'tool'
  // If rawName is a shell command line or filesystem path (e.g. `/mnt/c/.../powershell.exe -Command ...`),
  // extract only the executable basename instead of leaking truncated path prefixes like `mnt/c/...`.
  const firstToken = trimmed.split(/\s+/)[0] || trimmed
  const pathLeaf = firstToken.includes('/') || firstToken.includes('\\')
    ? firstToken.split(/[\\/]/).filter(Boolean).pop() || firstToken
    : trimmed
  const stripped = pathLeaf
    .replace(/^mcp\s+tool\s+/i, '')
    .replace(/^mcp__(?:[^_]|_(?!_))+__/i, '')
    .replace(/^(?:mcp_)?kivio[-_]server(?:__|[./_])/i, '')
    .replace(/^[a-z0-9_.-]+:/i, '')
    .replace(/\.(?:exe|cmd|bat|ps1|sh)$/i, '')
  const normalized = (stripped || pathLeaf).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(normalized)
  return chars.length > 22 ? chars.slice(0, 21).join('') + '…' : chars.join('')
}

/**
 * Maps raw agent/MCP/CLI tool names (including paths and natural-language titles) to concise bilingual labels.
 */
export function friendlyToolLabel(
  rawName: string,
  t: Translate,
): { zhVerb: string; enVerb: string; noun: string; known: boolean } {
  const trimmed = rawName.trim()
  const lower = trimmed.toLowerCase()
  const leaf = lower
    .replace(/^mcp\s+tool\s+/, '')
    .replace(/^mcp__(?:[^_]|_(?!_))+__/, '')
    .replace(/^(?:mcp_)?kivio[-_]server(?:__|[./_])/, '')
    .replace(/^[a-z0-9_.-]+:/, '')
    .trim()

  if (
    /^(read_file|read_many_files|view_file|read|cat|open_file|get_file|view_file_outline|view_code_item|read_attachment|view_image)$/.test(
      leaf,
    ) ||
    /^read\s+file\b/.test(leaf)
  ) {
    return { zhVerb: '正在读取文件', enVerb: 'Reading file', noun: t('读取文件', 'Read file'), known: true }
  }
  if (
    /^(edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content|multi_edit|str_replace_editor|patch_file|apply_patch|edit|write|create_file|str_replace)$/.test(
      leaf,
    ) ||
    /^(?:edit|write|patch|update)\s+file\b/.test(leaf)
  ) {
    return { zhVerb: '正在编辑文件', enVerb: 'Editing file', noun: t('编辑文件', 'Edit file'), known: true }
  }
  // Recognize shell commands, executable paths (`/mnt/c/...`, `/bin/zsh`, `powershell`), and CLI exec verbs
  if (
    /^(run_command|run_terminal_cmd|bash|zsh|sh|shell|shell_command|exec|exec_command|execute|execute_command|terminal|run_shell|write_stdin|command_status|powershell|pwsh|cmd)$/.test(
      leaf,
    ) ||
    /^(?:execute|run)\s+(?:command|shell|script|bash)\b/.test(leaf) ||
    /^(?:\/|[a-z]:\\|mnt\/|usr\/|bin\/)/i.test(trimmed) ||
    /\b(?:powershell|pwsh|cmd\.exe|bash|zsh)\b/i.test(leaf)
  ) {
    return { zhVerb: '正在执行命令', enVerb: 'Running command', noun: t('执行命令', 'Run command'), known: true }
  }
  if (leaf === 'tool_search') {
    return { zhVerb: '正在搜索工具', enVerb: 'Searching tools', noun: t('搜索工具', 'Search tools'), known: true }
  }
  if (leaf === 'html_render') {
    return { zhVerb: '正在渲染页面', enVerb: 'Rendering HTML', noun: t('渲染页面', 'Render HTML'), known: true }
  }
  if (leaf === 'html_preview') {
    return { zhVerb: '正在预览页面', enVerb: 'Previewing HTML', noun: t('预览页面', 'Preview HTML'), known: true }
  }
  if (
    /^(grep_search|grep|grep_files|rg|ripgrep|find_by_name|find_files|file_search|glob|search_files|search_code|code_search)$/.test(
      leaf,
    ) ||
    /^search\s+(?:files|code)\b/.test(leaf)
  ) {
    return { zhVerb: '正在搜索代码', enVerb: 'Searching code', noun: t('搜索代码', 'Search code'), known: true }
  }
  if (/^(list_dir|list_directory|list_files|ls|tree|dir)$/.test(leaf)) {
    return { zhVerb: '正在查看目录', enVerb: 'Listing files', noun: t('查看目录', 'List files'), known: true }
  }
  if (
    /^(search_web|web_search|read_url_content|web_fetch|fetch_url|tavily_search|tavily_extract|kivio_web_search|kivio_web_fetch)$/.test(
      leaf,
    )
  ) {
    return { zhVerb: '正在检索网页', enVerb: 'Searching web', noun: t('检索网页', 'Web search'), known: true }
  }
  if (/^(ask_user|ask_question|request_user_input)$/.test(leaf)) {
    return { zhVerb: '正在等待回答', enVerb: 'Waiting for answer', noun: t('询问用户', 'Ask user'), known: true }
  }
  if (/^(invoke_subagent|subagent|delegate|task|spawn_agent)$/.test(leaf)) {
    return { zhVerb: '正在委派子任务', enVerb: 'Delegating task', noun: t('委派任务', 'Delegate'), known: true }
  }
  if (/screencapture|screenshot|computer|desktop|cua[_-]?driver/.test(leaf)) {
    return { zhVerb: '正在操作桌面', enVerb: 'Using desktop', noun: t('桌面操作', 'Desktop'), known: true }
  }
  if (/browser|navigate|click|playwright/.test(leaf)) {
    return { zhVerb: '正在操作浏览器', enVerb: 'Using browser', noun: t('操作浏览器', 'Browser'), known: true }
  }
  if (/^mcp[\s_-]*tool$/i.test(leaf)) {
    return { zhVerb: '正在调用 MCP 工具', enVerb: 'Calling MCP tool', noun: t('MCP 工具', 'MCP tool'), known: false }
  }

  const clean = cleanRawToolName(rawName)
  return {
    zhVerb: `正在调用 ${clean}`,
    enVerb: `Calling ${clean}`,
    noun: clean,
    known: false,
  }
}

const SUMMARY_ARG_KEYS = [
  'command',
  'cmd',
  'CommandLine',
  'script',
  'path',
  'file_path',
  'filePath',
  'TargetFile',
  'target_file',
  'query',
  'pattern',
  'url',
  'uri',
  'toolSummary',
  'description',
  'title',
  'action',
] as const

const ENVELOPE_WRAPPER_KEYS = ['input', 'arguments', 'Arguments', 'args', 'params', 'parameters'] as const
const META_NOISE_KEYS = new Set(['_meta', 'meta', 'metadata', 'protocolVersion', 'requestId', 'callId'])

function isRecordObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function parseJsonRecord(v: unknown): Record<string, unknown> | undefined {
  if (isRecordObj(v)) return v
  if (typeof v !== 'string') return undefined
  const trimmed = v.trim()
  if (!trimmed.startsWith('{') || trimmed.length > 16_384) return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return isRecordObj(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isKivioServerString(v: unknown): boolean {
  return typeof v === 'string' && /^(?:kivio[-_]server|kivio)$/i.test(v.trim())
}

export interface ResolvedToolDisplay {
  effectiveName: string
  innerArgs?: Record<string, unknown>
  serverName?: string
  isKivioMcp: boolean
}

/**
 * Unwraps Antigravity CLI `call_mcp_tool` envelopes and Kivio `tool_call` dispatchers
 * so work-log rows and live activity indicators display the actual inner tool name, icon,
 * and concise target detail consistently across native, classic MCP, and external CLI turns.
 */
export function resolveToolDisplay(tool: MessageTool): ResolvedToolDisplay {
  const rawName = (tool.name || '').trim()
  const structured = isRecordObj(tool.structured) ? tool.structured : undefined
  const parsedArgs = parseJsonRecord(tool.arguments)

  const serverHint = tool.serverName ?? tool.serverId
  const baseIsKivio = Boolean(
    tool.htmlRender ||
      isKivioServerString(tool.serverId) ||
      isKivioServerString(tool.serverName) ||
      /^(?:Run |Running |Calling )?(?:mcp__|mcp_)?kivio(?:[-_]server)?(?:__|[./])/i.test(rawName),
  )

  const isCallMcpWrapper =
    structured?.name === 'call_mcp_tool' ||
    structured?.toolName === 'call_mcp_tool' ||
    rawName === 'call_mcp_tool' ||
    /^MCP Tool\s+/i.test(rawName)

  if (isCallMcpWrapper) {
    const rawInput =
      isRecordObj(structured?.rawInput) && Object.keys(structured.rawInput).length > 0
        ? structured.rawInput
        : undefined
    const argsObj =
      isRecordObj(structured?.args) && Object.keys(structured.args).length > 0
        ? structured.args
        : undefined
    const envelope = rawInput ?? argsObj ?? parsedArgs
    if (envelope && typeof envelope.CommandLine !== 'string') {
      const envServer = typeof envelope.ServerName === 'string' && envelope.ServerName.trim() ? envelope.ServerName.trim() : undefined
      const envTool = typeof envelope.ToolName === 'string' && envelope.ToolName.trim() ? envelope.ToolName.trim() : undefined
      if (envTool) {
        let effectiveName = envTool
        let innerArgs = parseJsonRecord(envelope.Arguments)
        const isKivioMcp = Boolean(tool.htmlRender || isKivioServerString(envServer))
        if (effectiveName.toLowerCase() === 'tool_call') {
          const dispatchedName =
            innerArgs && typeof innerArgs.name === 'string' && innerArgs.name.trim() ? innerArgs.name.trim() : undefined
          if (dispatchedName) {
            effectiveName = dispatchedName
            innerArgs = parseJsonRecord(innerArgs?.arguments) ?? innerArgs
          } else if (tool.htmlRender) {
            effectiveName = 'html_render'
          }
        }
        return {
          effectiveName,
          ...(innerArgs ? { innerArgs } : {}),
          ...(envServer ? { serverName: envServer } : {}),
          isKivioMcp,
        }
      }
    }
    if (tool.htmlRender) {
      return { effectiveName: 'html_render', isKivioMcp: true, ...(serverHint ? { serverName: serverHint } : {}) }
    }
    const stripped = rawName.replace(/^MCP Tool\s+/i, '').trim()
    if (stripped) {
      if (stripped.toLowerCase() === 'tool_call') {
        const dispatched =
          parsedArgs && typeof parsedArgs.name === 'string' && parsedArgs.name.trim()
            ? parsedArgs.name.trim()
            : undefined
        if (dispatched) {
          return {
            effectiveName: dispatched,
            innerArgs: parseJsonRecord(parsedArgs?.arguments) ?? parsedArgs,
            ...(serverHint ? { serverName: serverHint } : {}),
            isKivioMcp: baseIsKivio,
          }
        }
      }
      return {
        effectiveName: stripped,
        ...(parsedArgs ? { innerArgs: parsedArgs } : {}),
        ...(serverHint ? { serverName: serverHint } : {}),
        isKivioMcp: baseIsKivio,
      }
    }
  }

  if (tool.htmlRender) {
    return {
      effectiveName: 'html_render',
      ...(parsedArgs ? { innerArgs: parsedArgs } : {}),
      ...(serverHint ? { serverName: serverHint } : {}),
      isKivioMcp: true,
    }
  }

  const leaf = rawName
    .replace(/^(?:Run |Running |Calling )/i, '')
    .replace(/^mcp__(?:[^_]|_(?!_))+__/i, '')
    .replace(/^(?:mcp_)?kivio[-_]server(?:__|[./_])/i, '')
    .replace(/^[a-z0-9_.-]+:/i, '')
    .trim()

  if (leaf.toLowerCase() === 'tool_call') {
    const candidate =
      (isRecordObj(structured?.rawInput) ? structured.rawInput : undefined) ??
      (isRecordObj(structured?.args) ? structured.args : undefined) ??
      parsedArgs
    if (candidate && typeof candidate.name === 'string' && candidate.name.trim()) {
      return {
        effectiveName: candidate.name.trim(),
        innerArgs: parseJsonRecord(candidate.arguments) ?? candidate,
        ...(serverHint ? { serverName: serverHint } : {}),
        isKivioMcp: baseIsKivio,
      }
    }
  }

  return {
    effectiveName: rawName,
    ...(serverHint ? { serverName: serverHint } : {}),
    isKivioMcp: baseIsKivio,
  }
}

export function extractConciseToolDetailForTool(
  tool: MessageTool,
  resolved?: ResolvedToolDisplay,
): string | undefined {
  if (tool.htmlRender?.title) {
    return cleanConciseDetail(tool.htmlRender.title)
  }
  const info = resolved ?? resolveToolDisplay(tool)
  if (info.innerArgs) {
    const fromInner = cleanConciseDetail(findSummaryField(info.innerArgs))
    if (fromInner) return fromInner
  }
  return extractConciseToolDetail(tool.arguments, info.effectiveName)
}

function findSummaryField(obj: Record<string, unknown>, depth = 0): string | undefined {
  if (depth > 4) return undefined
  for (const key of SUMMARY_ARG_KEYS) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/\s+/g, ' ').slice(0, 96)
    }
  }
  for (const wrapper of ENVELOPE_WRAPPER_KEYS) {
    const inner = obj[wrapper]
    if (isRecordObj(inner)) {
      const hit = findSummaryField(inner, depth + 1)
      if (hit) return hit
    }
  }
  // Providers like xAI Grok wrap actual tool input inside `_meta["x.ai/tool"].input`.
  const meta = obj._meta
  if (isRecordObj(meta)) {
    for (const v of Object.values(meta)) {
      if (isRecordObj(v)) {
        const hit = findSummaryField(v, depth + 1)
        if (hit) return hit
      }
    }
  }
  return undefined
}

function stripMetaNoise(value: unknown, depth = 0): unknown {
  if (depth > 6 || !isRecordObj(value)) return value
  const cleaned: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (META_NOISE_KEYS.has(k)) continue
    cleaned[k] = stripMetaNoise(v, depth + 1)
  }
  // If the object ONLY had `_meta` (e.g. `{"_meta":{"x.ai/tool":{"input":{...}}}}`),
  // lift the inner `input` payload so expanded details show real arguments instead of `_meta`.
  if (Object.keys(cleaned).length === 0 && isRecordObj(value._meta)) {
    for (const v of Object.values(value._meta)) {
      if (isRecordObj(v) && isRecordObj(v.input)) {
        return stripMetaNoise(v.input, depth + 1)
      }
    }
  }
  return cleaned
}

const PARTIAL_SUMMARY_FIELD_RE =
  /"(?:command|cmd|CommandLine|script|path|file_path|filePath|TargetFile|target_file|query|pattern|url|uri|toolSummary|description|action)"\s*:\s*"((?:\\.|[^"\\])*)/

function extractPartialTargetField(prefix: string): string | undefined {
  const partialMatch = PARTIAL_SUMMARY_FIELD_RE.exec(prefix)
  if (!partialMatch?.[1]) return undefined
  const unescaped = partialMatch[1]
    .replace(/\\n/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim()
  return unescaped ? unescaped.replace(/\s+/g, ' ').slice(0, 96) : undefined
}

const BOILERPLATE_TOOL_DETAIL_RE = /^tool[\s_-]*call$/i

function cleanConciseDetail(candidate: string | undefined): string | undefined {
  if (!candidate) return undefined
  const trimmed = candidate.trim()
  if (!trimmed || BOILERPLATE_TOOL_DETAIL_RE.test(trimmed)) return undefined
  return trimmed
}

/**
 * Extracts a clean 1-line target summary (command, file path, search query, URL) for collapsed
 * work-log rows. Never leaks raw `{...}` JSON syntax or `_meta` envelopes (even on partial streams),
 * and avoids full-payload `JSON.parse` on huge (>16KB) file-write arguments during 30fps streaming.
 */
export function extractConciseToolDetail(rawArgs?: string, toolName?: string): string | undefined {
  const raw = rawArgs?.trim()
  if (!raw) {
    // If toolName itself is a full shell command line, surface the tail arguments cleanly.
    const nameTrimmed = toolName?.trim() || ''
    if (/^(?:\/|[a-z]:\\|mnt\/)/i.test(nameTrimmed) && /\s/.test(nameTrimmed)) {
      return cleanConciseDetail(nameTrimmed.replace(/\s+/g, ' ').slice(0, 96))
    }
    return undefined
  }
  if (raw.startsWith('{') || raw.startsWith('[')) {
    if (raw.startsWith('{')) {
      if (raw.length > 16_384) {
        return cleanConciseDetail(extractPartialTargetField(raw.slice(0, 2048)))
      }
      try {
        const parsed = JSON.parse(raw) as unknown
        if (isRecordObj(parsed)) {
          return cleanConciseDetail(findSummaryField(parsed))
        }
      } catch {
        // Partial streaming JSON: scan only the leading 2KB prefix and NEVER fall back to raw `{"_meta":...`.
        return cleanConciseDetail(extractPartialTargetField(raw.slice(0, 2048)))
      }
    }
    return undefined
  }
  return cleanConciseDetail(raw.replace(/\s+/g, ' ').slice(0, 96))
}

/**
 * Formats tool arguments for expanded inspection, stripping provider `_meta` envelopes.
 */
export function cleanToolArgumentsForDisplay(rawArgs?: string): string | undefined {
  const raw = rawArgs?.trim()
  if (!raw) return undefined
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (isRecordObj(parsed)) {
        const stripped = stripMetaNoise(parsed)
        if (isRecordObj(stripped)) {
          const entries = Object.entries(stripped)
          if (entries.length === 0) return undefined
          if (entries.length === 1 && typeof entries[0]![1] === 'string') {
            return entries[0]![1]
          }
          return JSON.stringify(stripped, null, 2)
        }
      }
    } catch {
      if (raw.startsWith('{"_meta"')) {
        return extractConciseToolDetail(raw)
      }
    }
  }
  return raw
}

export type TurnPhase =
  | 'idle'
  | 'stopping'
  | 'approval'
  | 'question'
  | 'retry'
  | 'compacting'
  | 'connecting'
  | 'tool'
  | 'writing'
  | 'thinking'

export interface TurnActivity {
  phase: TurnPhase
  label: string
  detail?: string
  retryAtMs?: number
  activeTool?: MessageTool
  activeToolCount: number
  totalToolCount: number
  hasStreamingMessage: boolean
  hasReasoning: boolean
  /** True when the inverted list header should show an in-stream indicator (before a streaming row exists). */
  needsHeaderIndicator: boolean
}

/**
 * Flattens status/notice copy to a crisp single line and removes parenthetical wrappers
 * (`(...)` / `（...）`), replacing inline parens with clean `·` separators.
 */
export function sanitizeStatusText(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.replace(/\s+/g, ' ').trim()
  if (!s) return undefined
  // Unwrap parenthesized segments: `Foo (bar)` -> `Foo · bar`, `(bar)` -> `bar`
  s = s.replace(/\s*[(（]\s*([^()（）]+?)\s*[)）]/g, (_m, inner: string, offset: number) => {
    const cleanInner = inner.trim()
    if (!cleanInner) return ''
    return offset === 0 ? cleanInner : ` · ${cleanInner}`
  })
  // Strip any stray unbalanced parentheses
  s = s.replace(/[()（）]/g, '')
  // Collapse redundant dot separators and whitespace
  s = s
    .replace(/\s*·\s*(?:·\s*)+/g, ' · ')
    .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return s || undefined
}

const EMBEDDED_RETRY_RE =
  /(?:·\s*)?(?:\bretry(?:ing)?\b|\battempt\b|重试中?|第\s*\d+\s*次重试)\s*[(（]?\s*\d+\s*\/\s*\d+\s*[)）]?/gi
const STANDALONE_RATIO_PAREN_RE = /[(（]\s*\d+\s*\/\s*\d+\s*[)）]/g

/**
 * Formats a retry phase into a concise, single-line, parenthesis-free label with zero
 * counter repetition — stripping host-appended `· retry X/Y` suffixes and collapsing
 * generic transport/connection interruptions to `Retrying X/Y`.
 */
export function formatRetryStatusLabel(
  retryStatus: RetryStatus,
  statusNote: string | undefined,
  t: Translate,
): string {
  const hasCount = retryStatus.maxRetries > 0
  const baseRetry = hasCount
    ? t(`重试 ${retryStatus.attempt}/${retryStatus.maxRetries}`, `Retrying ${retryStatus.attempt}/${retryStatus.maxRetries}`)
    : t('重试中…', 'Retrying…')

  const rawReason = retryStatus.reason?.trim() || statusNote?.trim() || ''
  if (!rawReason) return baseRetry

  const stripped = rawReason
    .replace(EMBEDDED_RETRY_RE, '')
    .replace(STANDALONE_RATIO_PAREN_RE, '')
  const cleaned = sanitizeStatusText(stripped)
  if (!cleaned) return baseRetry

  let shortTag: string | undefined
  if (/429|rate[\s_-]*limit|too many requests|quota|限流|速率限制|请求过于频繁/i.test(cleaned)) {
    shortTag = t('限流', 'Rate limited')
  } else if (/503|529|overload|capacity|temporarily unavailable|server busy|繁忙|过载|暂不可用/i.test(cleaned)) {
    shortTag = t('服务繁忙', 'Overloaded')
  } else if (/timeout|timed[\s_-]*out|deadline|超时/i.test(cleaned)) {
    shortTag = t('超时', 'Timeout')
  } else if (
    /\b(?:connection|network|stream|socket|eof|reset|broken pipe|interrupted|disconnected|transport)\b|连接|中断|断开|网络/i.test(
      cleaned,
    )
  ) {
    // Generic connection interruption is already conveyed cleanly by `Retrying 3/10 · 4s`.
    return baseRetry
  } else if (!/^(?:retry|retrying|重试|重试中)[.…]*$/i.test(cleaned) && Array.from(cleaned).length <= 24) {
    shortTag = cleaned
  }

  if (!shortTag) return baseRetry
  return hasCount
    ? t(`${shortTag} · 重试 ${retryStatus.attempt}/${retryStatus.maxRetries}`, `${shortTag} · retry ${retryStatus.attempt}/${retryStatus.maxRetries}`)
    : t(`${shortTag} · 重试中…`, `${shortTag} · retrying…`)
}

export function deriveTurnActivity({
  runId,
  messages,
  pending,
  stopping,
  statusNote,
  retryStatus,
  compacting,
  cliConnectingAgent,
  t,
}: {
  runId?: string
  messages: Message[]
  pending: Pending[]
  stopping?: boolean
  statusNote?: string
  retryStatus?: RetryStatus
  compacting?: boolean
  cliConnectingAgent?: string
  t: Translate
}): TurnActivity {
  const streamingMsg = messages.find((m) => m.streaming)
  const tools = streamingMsg?.tools ?? []
  const activeTools = tools.filter(isToolActive)
  const hasStreamingMessage = Boolean(streamingMsg)
  const hasReasoning = Boolean(streamingMsg?.reasoning?.trim())

  if (!runId && !streamingMsg) {
    return {
      phase: 'idle',
      label: '',
      activeToolCount: 0,
      totalToolCount: 0,
      hasStreamingMessage: false,
      hasReasoning: false,
      needsHeaderIndicator: false,
    }
  }

  if (stopping) {
    return {
      phase: 'stopping',
      label: t('正在停止…', 'Stopping…'),
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: !hasStreamingMessage,
    }
  }

  if (pending.some((p) => p.kind === 'approval' || p.kind === 'consent')) {
    return {
      phase: 'approval',
      label: t('等待确认', 'Needs approval'),
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: false,
    }
  }

  if (pending.some((p) => p.kind === 'input')) {
    return {
      phase: 'question',
      label: t('等待回答', 'Needs answer'),
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: false,
    }
  }

  if (retryStatus) {
    return {
      phase: 'retry',
      label: formatRetryStatusLabel(retryStatus, statusNote, t),
      retryAtMs: retryStatus.retryAtMs,
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: !hasStreamingMessage,
    }
  }

  if (compacting) {
    const label = t('正在压缩上下文', 'Compacting context')
    const cleanedNote = sanitizeStatusText(statusNote)
    return {
      phase: 'compacting',
      label,
      detail:
        cleanedNote && cleanedNote.toLowerCase() !== label.toLowerCase() && Array.from(cleanedNote).length <= 28
          ? cleanedNote
          : undefined,
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: !hasStreamingMessage,
    }
  }

  if (cliConnectingAgent?.trim()) {
    const name = sanitizeStatusText(cliConnectingAgent) || cliConnectingAgent.trim()
    return {
      phase: 'connecting',
      label: t(`正在连接 ${name}`, `Starting ${name}`),
      activeTool: activeTools.at(-1),
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: !hasStreamingMessage,
    }
  }

  if (activeTools.length > 0) {
    const activeTool = activeTools[activeTools.length - 1]!
    const info = friendlyToolLabel(resolveToolDisplay(activeTool).effectiveName, t)
    const label =
      activeTools.length > 1
        ? t(`${info.zhVerb} · +${activeTools.length - 1}`, `${info.enVerb} · +${activeTools.length - 1}`)
        : t(info.zhVerb, info.enVerb)
    return {
      phase: 'tool',
      label,
      activeTool,
      activeToolCount: activeTools.length,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: false,
    }
  }

  if (streamingMsg && streamingMsg.content.trim().length > 0) {
    return {
      phase: 'writing',
      label: t('正在回复', 'Writing'),
      detail: sanitizeStatusText(statusNote),
      activeToolCount: 0,
      totalToolCount: tools.length,
      hasStreamingMessage,
      hasReasoning,
      needsHeaderIndicator: false,
    }
  }

  const cleanedNote = sanitizeStatusText(statusNote)
  const label = cleanedNote
    ? cleanedNote
    : hasReasoning
      ? t('正在思考', 'Thinking')
      : streamingMsg && tools.length > 0
        ? t('正在整理回复', 'Composing reply')
        : t('正在思考', 'Thinking')

  return {
    phase: 'thinking',
    label,
    activeToolCount: 0,
    totalToolCount: tools.length,
    hasStreamingMessage,
    hasReasoning,
    needsHeaderIndicator: !hasStreamingMessage,
  }
}

/**
 * Extracts the freshest trailing lines of a live reasoning stream so a
 * fixed-height 3-line ThinkingPill always tracks the model's latest thought.
 */
export function reasoningTail(text: string, maxLines = 3): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (!lines.length) return ''
  return lines.slice(-Math.max(1, maxLines)).join('\n')
}

/**
 * Extracts a concise single-line summary for a folded Thought Process pill.
 */
export function reasoningSummary(text: string, t: Translate): string {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*\-•\d.]+/, '').trim())
    .find(Boolean)
  if (!first) return t('思考过程', 'Thought process')
  const chars = Array.from(first)
  return chars.length > 36 ? chars.slice(0, 35).join('') + '…' : chars.join('')
}

/**
 * Prevents raw unfinished inline Markdown delimiters (`**`, `` ` ``, `[text](https://...`)
 * from flashing on the trailing line while tokens are still streaming.
 */
export function sanitizeStreamingInlineMarkdown(text: string): string {
  if (!text) return text
  const nl = text.lastIndexOf('\n')
  const head = nl >= 0 ? text.slice(0, nl + 1) : ''
  let tail = nl >= 0 ? text.slice(nl + 1) : text

  // 0. Unfinished bare heading hash prefix on tail line (`#`..`######` before space arrives)
  if (/^[ \t]{0,3}#{1,6}$/.test(tail)) {
    return head.endsWith('\n') ? head.slice(0, -1) : head
  }

  // 1. Unfinished markdown image at tail: `![alt](https://...` -> hide incomplete image markdown cleanly
  tail = tail.replace(
    /!\[([^\]\n]{0,240})\]\(<?(?:https?:\/\/|file:\/\/|sandbox:|artifact:|data:|\/|[A-Za-z]:[\\/])[^\s()]*$/i,
    '',
  )
  tail = tail.replace(/!\[([^\]\n]{0,240})\]\($/i, '')

  // 1b. Unfinished markdown link at tail: `[label](https://...`, `[label](file:///...`, `[label](artifact:...` -> `label`
  tail = tail.replace(
    /\[([^\]\n]{1,240})\]\(<?(?:https?:\/\/|file:\/\/|sandbox:|artifact:|\/|[A-Za-z]:[\\/])[^\s()]*$/i,
    '$1',
  )
  // Strip bare trailing `[label](` before URL starts
  tail = tail.replace(/\[([^\]\n]{1,240})\]\($/i, '$1')

  // 2. Unclosed inline code backtick on tail line
  const backticks = (tail.match(/`/g) ?? []).length
  if (backticks % 2 === 1) {
    if (tail.endsWith('`')) tail = tail.slice(0, -1)
    else tail = tail + '`'
  }

  // 2b. Unclosed strikethrough `~~` on tail line
  const tildes = (tail.match(/~~/g) ?? []).length
  if (tildes % 2 === 1) {
    if (tail.endsWith('~~')) tail = tail.slice(0, -2)
    else tail = tail + '~~'
  }

  // 2c. Unclosed `__` bold on tail line
  const underBold = (tail.match(/__/g) ?? []).length
  if (underBold % 2 === 1) {
    if (tail.endsWith('__')) tail = tail.slice(0, -2)
    else if (tail.endsWith('_')) tail = tail.slice(0, -1) + '__'
    else tail = tail + '__'
  }

  // 3. Unclosed bold `**` on tail line
  const boldMarkers = (tail.match(/\*\*/g) ?? []).length
  if (boldMarkers % 2 === 1) {
    if (tail.endsWith('**')) tail = tail.slice(0, -2)
    else if (tail.endsWith('*')) tail = tail.slice(0, -1) + '**'
    else tail = tail + '**'
  } else if (tail.endsWith('*') && !tail.endsWith('**')) {
    // Trailing single `*` right before second `*` arrives for `**`
    const before = tail.slice(0, -1)
    if (!before.trim() || /\s$/.test(before)) {
      tail = before
    }
  } else {
    // Unclosed single `*italic` preceded by start-of-line or whitespace (not a bare bullet `* `)
    const unclosedItalic = tail.match(/(?:^|[\s(（【「“])\*([^\s*][^*\n]*)$/)
    if (unclosedItalic && !tail.includes('**')) {
      tail = tail + '*'
    }
  }

  // 4. Unclosed inline LaTeX `\(...` at tail -> close temporarily so raw `\(` never flashes
  const lastOpenParenMath = tail.lastIndexOf('\\(')
  if (lastOpenParenMath >= 0 && tail.indexOf('\\)', lastOpenParenMath + 2) < 0) {
    const inner = tail.slice(lastOpenParenMath + 2)
    if (inner.trim().length > 0) tail = tail + '\\)'
    else tail = tail.slice(0, lastOpenParenMath)
  }

  return head + tail
}

/**
 * Strips a trailing partial closing fence line (`\n\`` or `\n\`\``) inside an active
 * unclosed code block so the code card never bounces +1/-1 line right before closing.
 */
export function trimStreamingCodeBody(body: string): string {
  if (!body) return body
  return body.replace(/\r?\n[ \t]{0,3}(?:\x60{1,2}|~{1,2})[ \t]*$/, '')
}

export { buildInterleavedTurnBlocks, type InterleavedTurnBlock } from './turnLayout'

export interface AutoHistoryParams {
  offset: number
  contentHeight: number
  viewportHeight: number
  hasMore: boolean
  loading: boolean
  online: boolean
  threshold?: number
}

/**
 * Happy Coder near-edge geometry check for an inverted FlatList.
 * Triggers automatic older-history loading once the user scrolls within
 * `threshold` px of the older (top visual / high-offset) edge.
 */
export function shouldLoadOlderHistory({
  offset,
  contentHeight,
  viewportHeight,
  hasMore,
  loading,
  online,
  threshold = 600,
}: AutoHistoryParams): boolean {
  if (!hasMore || loading || !online) return false
  if (viewportHeight <= 0 || contentHeight <= viewportHeight) return false
  if (offset <= 32) return false
  const distanceToOlderEdge = contentHeight - (offset + viewportHeight)
  return distanceToOlderEdge <= threshold
}
