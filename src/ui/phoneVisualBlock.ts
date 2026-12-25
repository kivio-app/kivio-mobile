import { createReader, tableRows } from './markdown'

// Kivio's single declarative block is embedded in ordinary Markdown. Only
// project its display here. Never edit the transcript or parse arbitrary JSON.
const markerLine = /^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)\r?$/gm
export const cardLimit = 6100

// Copy keeps the full response. Manual read-aloud skips failed data blocks
// and reads table cells in row order without Markdown delimiters.
export function spokenReply(text: string) {
  if (!/kivio|\|/i.test(text)) return text
  return createReader()(text).map(block => {
    if (block.kind === 'table') return tableRows(block.body)?.map(row => row.join('，')).join('\n') ?? block.body
    if (block.kind === 'code' && block.language?.toLowerCase() === 'kivio') return ''
    return block.body
  }).filter(Boolean).join('\n\n')
}

function opening(raw: string) {
  if (!/kivio/i.test(raw)) return
  let outer = ''
  for (const line of raw.matchAll(markerLine)) {
    const marker = line[1], info = line[2].trim()
    if (outer) {
      if (!info && marker.startsWith(outer)) outer = ''
    } else if (info.toLowerCase() === 'kivio') {
      return { marker, before: raw.slice(0, line.index).trimEnd(), first: Math.min(raw.length, line.index + line[0].length + 1) }
    } else outer = marker
  }
}

// Scan once, respecting escape pairs. A valid end must be followed by a
// newline, a closing marker or EOF, never half of a second JSON expression.
function objectEnd(text: string) {
  const first = text.search(/\S/)
  if (first < 0 || text[first] !== '{') return
  let depth = 0, quoted = false
  for (let i = first; i < text.length; i++) {
    const ch = text[i]
    if (quoted && ch === '\\') i++
    else if (ch === '"') quoted = !quoted
    else if (!quoted) {
      if (ch === '{' || ch === '[') {
        if (++depth > 16) return
      } else if ((ch === '}' || ch === ']') && --depth === 0) return ch === '}' ? i + 1 : undefined
    } else if (ch === '\n' || ch === '\r') return
  }
}

// A later lone closing marker may wrap paragraphs by accident. A language
// tag or a different marker begins genuine code and owns its own closing line.
function afterObject(tail: string, marker: string, streaming: boolean) {
  const inline = /^[ \t]*(\x60{3,}|~{3,})[ \t]*(?:\r?\n|$)/.exec(tail)
  if (inline?.[1].startsWith(marker)) return tail.slice(inline[0].length).trim()
  if (streaming && marker.startsWith(tail.trim())) return ''
  if (tail.trim() && !/^[ \t]*\r?\n/.test(tail)) return
  let count = 0, first: RegExpExecArray | undefined
  for (const line of tail.matchAll(markerLine)) {
    if (!line[1].startsWith(marker) || line[2].trim()) break
    first ??= line
    count++
  }
  // An even number of bare markers belongs to subsequent code examples.
  if (first && count % 2) {
    return (tail.slice(0, first.index) + tail.slice(first.index + first[0].length)).trim()
  }
  return tail.trim()
}

export function visualBlock(raw: string, streaming: boolean) {
  const open = opening(raw)
  if (!open) return
  const { first, before, marker } = open
  const rest = raw.slice(first)
  const end = objectEnd(rest)
  let after = end === undefined ? undefined : afterObject(rest.slice(end), marker, streaming)
  let payload = end === undefined ? '' : rest.slice(0, end)
  if (after === undefined) {
    // An incomplete object can be followed by several ordinary paragraphs.
    // Do not expose its contents as rich text or swallow the rest of the reply.
    const split = /\r?\n(?:[ \t]*\r?\n[ \t]*(?=[^\s",{}\[\]]|[{\[][^"\s])|(?= {0,3}(?:#{1,6}\s|\*\*|[-+*>]\s|\[[^\]\r\n]+\]\(|(?!true\b|false\b|null\b|[\p{L}\w.-]+[ \t]*:)\p{L})))/u.exec(rest)
    const close = rest.matchAll(markerLine).next().value
    if (!split || (close && close.index <= split.index)) {
      if (!close && streaming && rest.length <= cardLimit) return { before, loading: true } as const
      return
    }
    payload = rest.slice(0, split.index)
    after = afterObject(rest.slice(split.index), marker, streaming) ?? ''
  }
  if (opening(after)) return
  // Preserve unsupported data verbatim inside a bounded, inert code block.
  const isolated = after ? [before, raw.slice(before.length, first).trimStart() + payload + '\n' + marker, after]
    .filter(Boolean).join('\n\n') : raw
  return { before, payload, after, isolated } as const
}
