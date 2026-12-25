// A native, text-only subset. No network loads, HTML evaluation or commands.
// Offsets are UTF-16 string offsets, so an in-progress grapheme can be reparsed.
export type Block = {
  start: number
  kind: 'code' | 'text' | 'heading' | 'quote' | 'table' | 'hr' | 'math'
  body: string
  language?: string
  level?: number
}

const MAX_TABLE_ROWS = 120
const FENCE_OPEN_RE = /^[ \t]{0,3}(\x60{3,}|~{3,})[ \t]*([\w+#.\-]{0,32})/
const FENCE_CLOSE_RE = /^(?:\x60+|~+)$/
const HR_RE = /^[ \t]{0,3}(?:---+|\*\*\*+|___+)[ \t]*$/
const HEADING_LINE_RE = /^[ \t]{0,3}#{1,6}[ \t]+/
const HEADING_FLUSH_RE = /^\s{0,3}(#{1,6})\s+/
const TABLE_SEP_RE = /^[^\n]*\n\s*\|?[ \t]*:?-{2,}:?[ \t]*\|[ \t]*:?-{2,}/
const STREAMING_TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{1,}:?(?:[ \t]*\|[ \t]*(?::?-{1,}:?|:)?)*[ \t]*$/

const COLD_PARSE_CACHE_LIMIT = 128
const MAX_CACHED_SOURCE_LEN = 32000
const coldParseCache = new Map<string, Block[]>()

function readColdCached(source: string): Block[] {
  if (!source) return []
  if (source.length > MAX_CACHED_SOURCE_LEN) return read(source)
  const hit = coldParseCache.get(source)
  if (hit) {
    coldParseCache.delete(source)
    coldParseCache.set(source, hit)
    return hit
  }
  const parsed = read(source)
  if (coldParseCache.size >= COLD_PARSE_CACHE_LIMIT) {
    const oldest = coldParseCache.keys().next().value
    if (oldest !== undefined) coldParseCache.delete(oldest)
  }
  coldParseCache.set(source, parsed)
  return parsed
}

function firstNonSpaceIndex(line: string): number {
  let i = 0
  const len = line.length
  while (i < len) {
    const ch = line.charCodeAt(i)
    if (ch !== 32 && ch !== 9 && ch !== 13) return i
    i++
  }
  return len
}

// While a new table row is still arriving it can temporarily turn the entire
// paragraph back into text. Reparse that paragraph without disturbing sealed ones.
const tableStart = new WeakMap<Block, number>()

// Apply the same rules as ReplyBlocks on the cold-start voice surface. The
// provider need not add an empty line around an otherwise well-formed table.
function paragraph(body: string, start: number, blocks: Block[], streaming = false) {
  if (!body.includes('|') || (!body.includes('--') && !(streaming && body.includes('-')))) {
    blocks.push({ start, kind: 'text', body })
    return
  }
  const first = blocks.length
  const lines = body.split('\n'),
    offsets: number[] = []
  for (let n = 0, i = 0; i < lines.length; i++) {
    offsets.push(n)
    n += lines[i].length + 1
  }
  let from = 0
  const text = (end: number) => {
    if (from < end)
      blocks.push({
        start: start + offsets[from],
        kind: 'text',
        body: lines.slice(from, end).join('\n').trimEnd(),
      })
  }
  for (let i = 0; i + 1 < lines.length; i++) {
    const headerLine = lines[i]!
    const sepLine = lines[i + 1]!
    if (!headerLine.includes('|')) continue
    const pair = headerLine + '\n' + sepLine
    const strictSep = sepLine.includes('--') && TABLE_SEP_RE.test(pair)
    const streamingTailSep =
      streaming &&
      !strictSep &&
      i + 2 === lines.length &&
      sepLine.includes('-') &&
      STREAMING_TABLE_SEP_RE.test(sepLine.trim())
    if (!strictSep && !streamingTailSep) continue
    let end = i + 2
    while (end < lines.length && end - i <= MAX_TABLE_ROWS) {
      const rowLine = lines[end]!
      const isActiveLast = streaming && end === lines.length - 1
      if (rowLine.includes('|') || (isActiveLast && rowLine.trim().length > 0)) {
        end++
      } else {
        break
      }
    }
    if (end - i > MAX_TABLE_ROWS) continue
    const candidate = lines.slice(i, end).join('\n')
    const isTail = streaming && end === lines.length
    const valid = isTail ? Boolean(streamingTableRows(candidate) ?? tableRows(candidate)) : Boolean(tableRows(candidate))
    if (!valid) continue
    text(i)
    blocks.push({ start: start + offsets[i], kind: 'table', body: candidate })
    i = end - 1
    from = end
  }
  text(lines.length)
  for (let n = first; n < blocks.length; n++) tableStart.set(blocks[n], start)
}

function read(source: string, offset = 0, streaming = false) {
  const blocks: Block[] = []
  let start = -1,
    inQuote = false,
    at = offset
  let fence: { marker: string; start: number; body: number; language: string } | undefined
  let mathFence: { close: '$$' | '\\]'; start: number; body: number } | undefined
  function flush(end: number, isFinal = false) {
    if (start < 0) return
    const body = source.slice(start, end).trimEnd()
    inQuote = false
    if (!body) {
      start = -1
      return
    }
    const lead = firstNonSpaceIndex(body)
    const leadChar = lead < body.length ? body.charCodeAt(lead) : 0
    const header = lead <= 3 && leadChar === 35 ? body.match(HEADING_FLUSH_RE) : null
    if (header) {
      blocks.push({
        start,
        kind: 'heading',
        level: header[1]!.length,
        body: body.slice(header[0].length),
      })
    } else if (body.startsWith('> ') || body === '>' || /^>[ \t]?/m.test(body.slice(lead))) {
      blocks.push({ start, kind: 'quote', body: body.replace(/^[ \t]{0,3}> ?/gm, '') })
    } else {
      paragraph(body, start, blocks, streaming && isFinal)
    }
    start = -1
  }
  function code(end: number) {
    if (!fence) return
    blocks.push({
      start: fence.start,
      kind: 'code',
      language: fence.language,
      body: source.slice(fence.body, end).replace(/\r?\n$/, ''),
    })
    fence = undefined
  }
  function flushMath(end: number) {
    if (!mathFence) return
    const body = source.slice(mathFence.body, end).trim()
    blocks.push({
      start: mathFence.start,
      kind: 'math',
      body,
    })
    mathFence = undefined
  }
  while (at < source.length) {
    const nl = source.indexOf('\n', at)
    const end = nl === -1 ? source.length : nl
    const line = source.slice(at, end)
    if (fence) {
      const lead = firstNonSpaceIndex(line)
      if (lead < line.length) {
        const c0 = line.charCodeAt(lead)
        if (c0 === 96 || c0 === 126) {
          const closing = line.trim()
          if (closing.startsWith(fence.marker) && FENCE_CLOSE_RE.test(closing)) code(at)
        }
      }
    } else if (mathFence) {
      const trimmed = line.trim()
      if (trimmed === mathFence.close) {
        flushMath(at)
      } else if (trimmed.endsWith(mathFence.close) && trimmed.length > mathFence.close.length) {
        const closePos = line.lastIndexOf(mathFence.close)
        flushMath(at + closePos)
      }
    } else {
      const lead = firstNonSpaceIndex(line)
      if (lead === line.length) {
        flush(at)
      } else {
        const c0 = line.charCodeAt(lead)
        const trimmed = line.trim()
        if (lead <= 3 && (c0 === 96 || c0 === 126)) {
          const open = line.match(FENCE_OPEN_RE)
          if (open) {
            flush(at)
            fence = { marker: open[1]!, start: at, body: end + 1, language: open[2]! }
          } else if (start < 0) {
            start = at
          }
        } else if (lead <= 3 && c0 === 36 && trimmed.startsWith('$$')) {
          if (trimmed.length > 4 && trimmed.endsWith('$$')) {
            flush(at)
            blocks.push({ start: at, kind: 'math', body: trimmed.slice(2, -2).trim() })
          } else if (trimmed === '$$') {
            flush(at)
            mathFence = { close: '$$', start: at, body: end + 1 }
          } else if (start < 0) {
            start = at
          }
        } else if (lead <= 3 && c0 === 92 && trimmed.startsWith('\\[')) {
          if (trimmed.length > 4 && trimmed.endsWith('\\]')) {
            flush(at)
            blocks.push({ start: at, kind: 'math', body: trimmed.slice(2, -2).trim() })
          } else if (trimmed === '\\[') {
            flush(at)
            mathFence = { close: '\\]', start: at, body: end + 1 }
          } else if (start < 0) {
            start = at
          }
        } else if (lead <= 3 && (c0 === 45 || c0 === 42 || c0 === 95) && HR_RE.test(line)) {
          // Without outer pipes, the first cell of a table separator looks
          // like a rule until its first pipe arrives. Keep the header in scope.
          const pending = c0 === 45 && nl === -1 && start >= 0 &&
            source.slice(source.lastIndexOf('\n', at - 2) + 1, at).includes('|') ? start : -1
          if (!streaming || pending < 0) {
            flush(at)
            const rule: Block = { start: at, kind: 'hr', body: '' }
            if (pending >= 0) tableStart.set(rule, pending)
            blocks.push(rule)
          }
        } else if (lead <= 3 && c0 === 35 && HEADING_LINE_RE.test(line)) {
          flush(at)
          start = at
          flush(end)
        } else if (lead <= 3 && c0 === 62 && (lead + 1 === line.length || line.charCodeAt(lead + 1) === 32 || line.charCodeAt(lead + 1) === 9 || line.charCodeAt(lead + 1) === 13 || line.charCodeAt(lead + 1) === 62)) {
          if (start >= 0 && !inQuote) flush(at)
          if (start < 0) {
            start = at
            inQuote = true
          }
        } else {
          if (start >= 0 && inQuote) flush(at)
          if (start < 0) start = at
        }
      }
    }
    at = end + 1
  }
  if (fence) code(source.length)
  else if (mathFence) flushMath(source.length)
  else flush(source.length, true)
  return blocks
}

// Reparse just the unsealed tail while streaming. Any replacement or
// out-of-order update reverts to a clean parse from the canonical host text.
export function createReader() {
  let previous = ''
  let previousStreaming = false
  let blocks: Block[] = []
  return (source: string, streaming = false) => {
    if (source === previous && streaming === previousStreaming) return blocks
    const last = blocks.at(-1)
    if (last && source.startsWith(previous)) {
      const from = tableStart.get(last) ?? last.start
      let i = blocks.length - 1
      while (i > 0 && blocks[i].start > from) i--
      blocks = blocks.slice(0, i).concat(read(source, from, streaming))
    } else blocks = streaming ? read(source, 0, true) : readColdCached(source)
    previous = source
    previousStreaming = streaming
    return blocks
  }
}

export type TableAlignment = 'left' | 'center' | 'right'

/**
 * Split a Markdown table line into trimmed cells while preserving escaped pipes (`\|` -> `|`)
 * and pipes inside inline backtick spans (`` `a | b` ``).
 */
function parseTableCells(line: string): string[] {
  const trimmed = line.trim()
  if (!trimmed) return ['']
  const start = trimmed.startsWith('|') ? 1 : 0
  let end = trimmed.length
  if (end > start && trimmed[end - 1] === '|') {
    let slashes = 0
    for (let k = end - 2; k >= start && trimmed[k] === '\\'; k--) slashes++
    if (slashes % 2 === 0) end--
  }
  const cells: string[] = []
  let cur = ''
  let inCode = false
  for (let i = start; i < end; i++) {
    const ch = trimmed[i]!
    if (ch === '\\' && i + 1 < end && trimmed[i + 1] === '|' && !inCode) {
      cur += '|'
      i++
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      cur += ch
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

export function tableAlignments(body: string): TableAlignment[] | undefined {
  if (!body) return undefined
  const rawLines = body.split(/\r?\n/)
  if (rawLines.length < 2) return undefined
  const header = parseTableCells(rawLines[0]!)
  const sep = parseTableCells(rawLines[1]!)
  if (header.length < 2 || sep.length === 0) return undefined
  return header.map((_, idx) => {
    const token = (sep[idx] ?? '').trim()
    if (/^:-+:$/.test(token)) return 'center'
    if (/^-+:$/.test(token)) return 'right'
    return 'left'
  })
}

export function tableRows(body: string) {
  const rows = body.split(/\r?\n/).map(parseTableCells)
  if (
    rows[0].length < 2 ||
    rows[0].length > 12 ||
    rows.length > MAX_TABLE_ROWS ||
    !rows.every((row) => row.length === rows[0].length)
  )
    return
  if (!rows[1]?.every((v) => /^:?-{2,}:?$/.test(v))) return
  rows.splice(1, 1)
  return rows
}

/**
 * Tolerant table row parser used ONLY while the active tail block is still streaming,
 * padding incomplete trailing row cells so streaming tables never thrash between
 * `<Table>` and raw pipe text on every newly started row.
 */
export function streamingTableRows(body: string): string[][] | undefined {
  if (!body) return undefined
  const rawLines = body.split(/\r?\n/)
  if (rawLines.length < 2 || rawLines.length > MAX_TABLE_ROWS) return undefined
  const header = parseTableCells(rawLines[0]!)
  const colCount = header.length
  if (colCount < 2 || colCount > 12) return undefined
  const sep = parseTableCells(rawLines[1]!)
  if (
    sep.length > colCount ||
    !sep.some((v) => /^:?-{2,}:?$/.test(v)) ||
    !sep.every((v) => v === '' || v === ':' || /^:?-+:?$/.test(v))
  ) {
    return undefined
  }
  const out: string[][] = [header]
  for (let i = 2; i < rawLines.length; i++) {
    const trimmed = rawLines[i]!.trim()
    if (i === rawLines.length - 1 && (trimmed === '' || trimmed === '|')) {
      continue
    }
    const cells = parseTableCells(rawLines[i]!)
    if (cells.length > colCount) return undefined
    if (cells.length < colCount) {
      const padded = cells.slice()
      while (padded.length < colCount) padded.push('')
      out.push(padded)
    } else {
      out.push(cells)
    }
  }
  return out
}

export type QuoteAlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export function parseQuoteAlert(body: string): { kind: QuoteAlertKind; body: string } | undefined {
  const m = body.match(/^[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n([\s\S]*)|$)/i)
  if (!m) return undefined
  return {
    kind: m[1]!.toLowerCase() as QuoteAlertKind,
    body: (m[2] ?? '').trim(),
  }
}

export function unescapeMarkdownText(text: string): string {
  if (!text.includes('\\')) return text
  return text.replace(/\\([\\`*_{}[\]()#+\-.!~$|])/g, '$1')
}

export type ArtifactLink = {
  label: string
  artifactId: string
  rawTarget: string
}

export function artifactLink(span: string): ArtifactLink | undefined {
  const match = span.match(/^\[([^\]\n]{1,240})\]\(<?artifact:(?:\/\/)?([a-z0-9_./:-]{1,200})>?\)$/i)
  if (!match) return undefined
  const rawLabel = match[1]!.trim()
  const artifactId = match[2]!.trim()
  if (!rawLabel || !artifactId) return undefined
  const cleanLabel = rawLabel.replace(/^\*\*|\*\*$/g, '').replace(/^`|`$/g, '').trim() || rawLabel
  return {
    label: cleanLabel,
    artifactId,
    rawTarget: `artifact:${artifactId}`,
  }
}

export function webLink(span: string) {
  const match = span.match(/^\[([^\]\n]+)\]\(<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]{1,120}\)){1,2048})>?\)$/i)
  if (!match) return
  try {
    const url = new URL(match[2]!)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname || url.username || url.password) return
    return { label: match[1]!, url: url.href }
  } catch {
    return
  }
}

/**
 * Extract a bare HTTPS URL (stripping trailing prose punctuation while preserving balanced parentheses).
 */
export function bareWebUrl(span: string): { url: string; trailing: string } | undefined {
  if (!/^https:\/\//i.test(span)) return undefined
  let candidate = span
  let trailing = ''
  while (candidate.length > 8) {
    const last = candidate[candidate.length - 1]!
    if (/[.,;:!?'"，。、！？；：）】」”’]/.test(last)) {
      trailing = last + trailing
      candidate = candidate.slice(0, -1)
      continue
    }
    if (last === ')') {
      const opens = (candidate.match(/\(/g) ?? []).length
      const closes = (candidate.match(/\)/g) ?? []).length
      if (closes > opens) {
        trailing = ')' + trailing
        candidate = candidate.slice(0, -1)
        continue
      }
    }
    break
  }
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return undefined
    return { url: url.href, trailing }
  } catch {
    return undefined
  }
}

export type FileLink = {
  label: string
  path: string
  displayName: string
  isDir: boolean
  line?: number
  endLine?: number
  rawTarget: string
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * Parse Markdown local/host file links such as:
 * - [INDEX.md](file:///Users/me/vault/INDEX.md)
 * - [kit.tsx](file:///path/to/kit.tsx#L10-L25)
 * - [app.ts](/Users/me/proj/app.ts:42:5)
 * - [guide.md](sandbox:/path/to/guide.md)
 * - [win.ts](file:///C:/Work/win.ts)
 */
export function fileLink(span: string): FileLink | undefined {
  const match = span.match(/^\[([^\]\n]{1,240})\]\(((?:[^()\n]|\([^()\n]{1,80}\)){1,2048})\)$/)
  if (!match) return
  const rawLabel = match[1]!.trim()
  let rawTarget = match[2]!.trim()
  if (rawTarget.startsWith('<') && rawTarget.endsWith('>') && rawTarget.length > 2) {
    rawTarget = rawTarget.slice(1, -1).trim()
  }
  if (!rawLabel || !rawTarget) return
  if (/^(?:https?|mailto|tel|javascript|data):/i.test(rawTarget)) return

  let target = rawTarget
  let line: number | undefined
  let endLine: number | undefined

  const hashMatch = target.match(/#L(\d+)(?:-L?(\d+))?$/i)
  if (hashMatch) {
    line = Number(hashMatch[1])
    if (hashMatch[2]) endLine = Number(hashMatch[2])
    target = target.slice(0, hashMatch.index)
  } else {
    const colonMatch = target.match(/:(\d+)(?::\d+)?$/)
    if (colonMatch && !/^[A-Za-z]:\d+$/.test(target)) {
      line = Number(colonMatch[1])
      target = target.slice(0, colonMatch.index)
    }
  }

  let normalized: string | undefined
  if (/^file:\/\//i.test(target)) {
    const rest = target.replace(/^file:\/\/(?:localhost)?/i, '')
    normalized = safeDecode(rest)
    // Windows file:///C:/... -> C:/...
    if (/^\/[A-Za-z]:[\\/]/.test(normalized)) normalized = normalized.slice(1)
  } else if (/^sandbox:/i.test(target)) {
    normalized = safeDecode(target.replace(/^sandbox:\/{0,2}/i, '/'))
  } else if (/^\/[^\s/]/.test(target) || /^~[\\/]/.test(target) || /^[A-Za-z]:[\\/]/.test(target)) {
    normalized = safeDecode(target)
  }

  if (!normalized) return
  const isDir = /[\\/]$/.test(normalized)
  const cleanLabel =
    rawLabel
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^`|`$/g, '')
      .trim() || rawLabel
  const segments = normalized
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
  const baseName = segments.at(-1) || normalized
  const displayName = cleanLabel || baseName

  return {
    label: cleanLabel,
    path: normalized,
    displayName,
    isDir,
    line: Number.isFinite(line) && (line ?? 0) > 0 ? line : undefined,
    endLine: Number.isFinite(endLine) && (endLine ?? 0) > 0 ? endLine : undefined,
    rawTarget,
  }
}

export type ImageLink = {
  alt: string
  src: string
  kind: 'web' | 'data' | 'host' | 'artifact'
  path?: string
  artifactId?: string
}

export function imageLink(span: string): ImageLink | undefined {
  const match = span.match(/^!\[([^\]\n]{0,240})\]\(((?:[^()\n]|\([^()\n]{1,80}\)){1,4096})\)$/)
  if (!match) return
  const alt = match[1]!.trim()
  let rawSrc = match[2]!.trim()
  if (rawSrc.startsWith('<') && rawSrc.endsWith('>') && rawSrc.length > 2) {
    rawSrc = rawSrc.slice(1, -1).trim()
  }
  if (!rawSrc) return
  const artMatch = rawSrc.match(/^artifact:(?:\/\/)?(art_[a-z0-9_-]+)$/i)
  if (artMatch) {
    return { alt, src: rawSrc, kind: 'artifact', artifactId: artMatch[1]! }
  }
  if (/^https:\/\//i.test(rawSrc)) {
    try {
      const url = new URL(rawSrc)
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return
      return { alt, src: url.href, kind: 'web' }
    } catch {
      return
    }
  }
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(rawSrc)) {
    return { alt, src: rawSrc, kind: 'data' }
  }
  const asFile = fileLink(`[${alt || 'image'}](${rawSrc})`)
  if (asFile && !asFile.isDir) {
    return { alt: alt || asFile.displayName, src: rawSrc, kind: 'host', path: asFile.path }
  }
  if (/^(?:\.\/)?[^\n:]+?\.(?:png|jpe?g|webp|gif)$/i.test(rawSrc) && !rawSrc.includes('..')) {
    return {
      alt: alt || rawSrc.split(/[\\/]/).pop() || 'image',
      src: rawSrc,
      kind: 'host',
      path: safeDecode(rawSrc.replace(/^\.\//, '')),
    }
  }
  return undefined
}

export type BoldInlinePart = {
  kind: 'text' | 'code'
  value: string
}

/** Splits the inner text of a `**...**` bold span so nested inline code chips render without leaking backticks. */
export function parseBoldInlineSegments(inner: string): BoldInlinePart[] {
  if (!inner.includes('\x60')) return [{ kind: 'text', value: inner }]
  const parts = inner.split(/(\x60[^\x60\n]+\x60)/g)
  const out: BoldInlinePart[] = []
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!
    if (!seg) continue
    if (i % 2 === 1 && seg.length > 2) {
      out.push({ kind: 'code', value: seg.slice(1, -1) })
    } else {
      out.push({ kind: 'text', value: seg })
    }
  }
  return out.length ? out : [{ kind: 'text', value: inner }]
}

export function isErrorDetailsFence(language?: string): boolean {
  return (language ?? '').trim().toLowerCase() === 'kivio-error-details'
}

/** Resolve an absolute host file path relative to a workspace workdir, or undefined if outside. */
export function relativePathInRoot(filePath: string, workdir: string): string | undefined {
  const norm = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '')
  const root = norm(workdir)
  const target = norm(filePath)
  if (!root || !target) return undefined

  const isWin = /^[A-Za-z]:\//.test(root)
  const cmpRoot = isWin ? root.toLowerCase() : root
  const cmpTarget = isWin ? target.toLowerCase() : target

  if (cmpTarget === cmpRoot) return ''
  if (!cmpTarget.startsWith(cmpRoot + '/')) return undefined

  const rel = target.slice(root.length + 1)
  if (!rel || rel.split('/').some((seg) => seg === '..' || seg === '.')) return undefined
  return rel
}
