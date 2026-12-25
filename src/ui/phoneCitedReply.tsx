import type { Turn } from '../../modules/kivio-agent'
import { phoneCitations, type PhoneCitation } from './phoneCitations'
import { createReader } from './markdown'

export type ReplyReferences = {
  marker: string
  byId: ReadonlyMap<number, PhoneCitation>
  original?: { a: string; b?: string }
}

// The native stream may already contain a complete URL. Don't split it again
// into a sequence of bare prefixes during the typing animation.
export function pacedReplyText(paced: string, target: string) {
  if (!paced || paced.length >= target.length) return paced
  const from = Math.max(0, paced.length - 404)
  const around = target.slice(from, paced.length + 8)
  const cursor = paced.length - from
  let start = -1
  for (const match of around.matchAll(/https:\/\//gi)) {
    if (match.index < cursor) start = match.index
  }
  if (start < 0 || !target.startsWith(paced)) return paced
  if (/[\s<>)"\x60|，。、！？；：（）【】「」“”‘’]/.test(around.slice(start, cursor))) return paced
  if (/[\s<"\x60|，。、！？；：（）【】「」“”‘’]/.test(around[cursor])) return paced
  return paced.slice(0, from + start)
}

// Markdown splits paragraphs, list items and emphasis into independent strings.
// Carry only positions approved by the citation parser through that split.
// This representation is for rendering only. Copy and speech use the original.
export function citedReply(body: string, suffix: string | undefined, turn: Turn) {
  if (!turn.citations?.length && !turn.activity?.length) return
  // A bibliography at the very end may absorb adjacent blank lines.
  // Keep the boundary itself independent of whitespace and footnote markers.
  const divider = '\u2064\u2063\u2064'
  const raw = suffix ? body + '\n' + divider + '\n' + suffix : body
  const parsed = phoneCitations(raw, turn)
  if (!parsed.sources.length) return
  const byId = new Map(parsed.sources.map(source => [source.id, source] as const))
  // Always use one absent character. Growing a repeated separator can both
  // overlap an adjacent copy in the text and multiply the cost of every link.
  const marker = ['\u2063', '\u2062', '\u2061', '\u2060', '\u200b'].find(ch => !raw.includes(ch))
  if (!marker || (suffix && (body.includes(divider) || suffix.includes(divider)))) {
    return { body, suffix, references: undefined, sources: parsed.sources }
  }
  let result = ''
  let cursor = 0
  for (const { start, end, id } of parsed.positions) {
    if (start < cursor || !byId.has(id) || parsed.body.slice(start, end) !== `[${id}]`) continue
    result += parsed.body.slice(cursor, start) + marker + `[${id}]` + marker
    cursor = end
  }
  result += parsed.body.slice(cursor)
  const parts = suffix ? result.split(divider) : [result]
  if (suffix && parts.length !== 2) return
  return {
    body: suffix ? parts[0].replace(/\n$/, '') : parts[0],
    suffix: parts[1]?.replace(/^\n/, ''),
    references: { marker, byId, original: { a: body, b: suffix } },
    sources: parsed.sources,
  }
}

export function referenceText<T>(
  text: string,
  references: ReplyReferences | undefined,
  render: (source: PhoneCitation, index: number) => T,
) {
  if (!references || !text.includes(references.marker)) return text
  return text.split(references.marker).map((part, index) => {
    if (!(index % 2)) return part
    const source = references.byId.get(Number(part.slice(1, -1)))
    return source && part === `[${source.id}]` ? render(source, index) : part
  })
}

// Use superscript glyphs instead of an inline View. Native text keeps its
// baseline, selection, wrapping and font scaling, including in table cells.
export function citationDigits(id: number) {
  return String(id).replace(/[0-9]/g, digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(digit)])
}

// Measurement and chart data must never contain our private rendering marker.
// A space in the data prevents two numbers separated by a citation becoming one.
export function citationCell(text: string, refs: ReplyReferences | undefined, view: 'measure' | 'data') {
  const parts = referenceText(text, refs, source => view === 'measure' ? citationDigits(source.id) : ' ')
  return typeof parts === 'string' ? parts : parts.join('').trim()
}

// Reparse the unmodified section only on Copy. This retains the precise
// Markdown labels/URLs even when several cells reuse the same number.
export function copyCitedTable(text: string, refs?: ReplyReferences, tableId?: string) {
  if (!refs || !text.includes(refs.marker)) return text
  const original = tableId?.startsWith('b') ? refs.original?.b : refs.original?.a
  if (original && tableId && /^[ab]\d+$/.test(tableId)) {
    const table = createReader()(original).filter(block => block.kind === 'table')[Number(tableId.slice(1))]
    if (table) return table.body
  }
  const parts = referenceText(text, refs, source => '[' + source.id + '](' + source.url + ')')
  return typeof parts === 'string' ? parts : parts.join('')
}
