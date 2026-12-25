import type { Turn } from '../../modules/kivio-agent'

type Citation = NonNullable<Turn['citations']>[number]
export type PhoneCitation = Citation & { id: number; host: string }
/** UTF-16 offsets in the returned body. Only these spans are footnotes. */
export type CitationPosition = { start: number; end: number; id: number }
type Formatted = { body: string; sources: PhoneCitation[]; positions: CitationPosition[] }

// Only the validated objects from a turn's native receipt get a one-tap
// destination. A URL copied from prose or legacy tool history never does.
const direct = new WeakSet<PhoneCitation>()
export function directCitation(source: PhoneCitation): boolean {
  return direct.has(source)
}

const kinds = ['unknown', 'title', 'snippet', 'body'] as const
const publicSearch = new Set([
  '网页', 'Web', 'X', 'X (Web)', 'GitHub', 'GitHub 仓库', 'GitHub Release', 'GitHub Releases',
  'Wikipedia', '维基百科', 'Hacker News',
])
const hidden = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/
const privatePath = /(?:^|\/)(?:login|log-in|logout|sign[-_]?in|sign[-_]?out|auth|oauth2?|session|profile|accounts?|admin|settings|callback|verify|reset|invites?|payment|checkout|subscribe|unsubscribe|redirect|token|password|secret|api[-_]?key|access[-_]?token|messages|inbox|private)(?:[/.;_-]|$)|(?:^|\/)[a-z0-9_]{40,}(?:\/|$)/i
const social = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/
const wiki = /^[a-z]{2,12}\.wikipedia\.org$/

function matchesProvider(target: string, host: string) {
  if (target === '网页' || target === 'Web') return true
  if (target === 'X' || target === 'X (Web)') return social.test(host)
  if (target === 'Wikipedia' || target === '维基百科') return wiki.test(host)
  if (target === 'Hacker News') return host === 'news.ycombinator.com'
  return target.startsWith('GitHub') && host === 'github.com'
}

// Match PublicDocument's public HTTPS paths, plus the fixed query formats
// of Wikipedia and Hacker News. Never turn a model-supplied URL into a source.
function publicUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 400 || !/^https:\/\/[a-z0-9.-]+(?:[/?#]|$)/i.test(value)) return
  try {
    const decoded = decodeURIComponent(value)
    if (hidden.test(decoded) || /[\s\\@<>"%]/.test(decoded) || /%(?:2f|23|3f|3d|26)/i.test(value) ||
        /(?:^|\/)\.{1,2}(?:[/?#]|$)/.test(decoded)) return
    // React Native's fallback URL retains the original host case in href.
    // Fold just the HTTPS origin so its deduplication matches Expo's URL.
    const uri = new URL(value.replace(/^https:\/\/[a-z0-9.-]+/i, prefix => prefix.toLowerCase()))
    const host = uri.hostname.toLowerCase()
    if (uri.protocol !== 'https:' || uri.username || uri.password || uri.port || host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /\.(?:local|localhost|localdomain|internal|home|lan|invalid|test|example|onion|arpa|intranet)$/.test(host)) return
    const path = decodeURIComponent(uri.pathname)
    if (path.includes('//') || /[;=]/.test(path) || privatePath.test(path) ||
        /\.(?:apk|zip|exe|dmg|deb|rpm|bin|iso|js|sh|bat|msi)\/?$/i.test(path)) return
    if (uri.hash && !/^#[a-z0-9._-]{1,80}$/i.test(uri.hash)) return
    if (uri.search && !/^\?page=\d{1,4}$/.test(uri.search) &&
        !(host === 'news.ycombinator.com' && path === '/item' && /^\?id=\d{1,18}$/.test(uri.search)) &&
        !(wiki.test(host) && path === '/' && /^\?curid=\d{1,18}$/.test(uri.search))) return
    if (social.test(host) && (!/^\/[a-z0-9_]{1,15}\/status\/[1-9]\d{0,19}\/?$/i.test(path) || uri.search || uri.hash)) return
    return { url: uri.href, host }
  } catch {
    return
  }
}

function publicTitle(value: unknown) {
  if (typeof value !== 'string' || value.length > 480 || hidden.test(value) ||
      /[<>@]|:\/\/|(?:password|secret|token|authorization|bearer|api.?key|signature|session|密码|验证码|密钥|私信|手机号|身份证)|(?:sk-|gh[pousr]_)[\w-]{12,}|\d{7,}/i.test(value)) return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, 240).replace(/[\ud800-\udbff]$/, '')
}

function collect(turn: Turn) {
  const links = new Map<string, PhoneCitation>()
  if (turn.privateResult || turn.error) return links
  // As in ETA's CitationFormatter, keep insertion order and fill missing
  // titles on duplicates. A trace never upgrades a title to a full read.
  function add(url: unknown, kind: Citation['kind'], title?: unknown, target?: string) {
    if (!kinds.includes(kind)) return
    const safe = publicUrl(url)
    if (!safe || (target && !matchesProvider(target, safe.host))) return
    const old = links.get(safe.url)
    if (old) {
      if (!old.title) old.title = publicTitle(title)
      if (kinds.indexOf(kind) > kinds.indexOf(old.kind)) old.kind = kind
    } else if (links.size < 64) {
      const source = { ...safe, kind, title: publicTitle(title), id: 0 }
      if (target === undefined) direct.add(source)
      links.set(safe.url, source)
    }
  }
  if ('citations' in turn) {
    // Even an empty native list is authoritative. Do not revive excluded rows.
    if (Array.isArray(turn.citations)) {
      for (const row of turn.citations.slice(0, 128)) if (row) add(row.url, row.kind, row.title)
    }
  } else if (Array.isArray(turn.activity)) {
    // Legacy RunTrace.page stored only labels and URLs. Labels can contain
    // diagnostic text. Use the validated host and no guessed evidence level.
    for (const event of turn.activity.slice(-128)) {
      if (event?.kind !== 'search' || (event.state !== 'done' && event.state !== 'failed') ||
          !publicSearch.has(event.target ?? '') || !Array.isArray(event.links)) continue
      for (const item of event.links.slice(0, 4)) add(item?.url, 'unknown', undefined, event.target)
    }
  }
  return links
}

type Piece = string | PhoneCitation
type Row = { parts: Piece[]; cr: string; plain: string; locked: boolean; bare?: PhoneCitation; reference: boolean }
const token = /\x60+|!?\[[^\]\r\n|]{0,320}\]\((?:[^()\r\n|]|\([^()\r\n|]*\)){0,520}\)|<https:\/\/[^\s<>|]+>|https:\/\/[^\s<>"\x60|，。、！？；：（）【】「」“”‘’\u2063]+/gi
const sourceHeading = /^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:sources?|references?|参考来源|参考资料|来源|资料来源|来源链接|引用来源|参考链接|出处)\s*[:：]?(?:\*\*)?\s*[:：]?\s*$/i
const sourcePrefix = /(?:([（(])[ \t]*)?(?:\*\*)?(?:\bsources?|\breferences?|参考来源|参考资料|资料来源|来源链接|引用来源|参考链接|来源|出处)\s*(?:\*\*)?[:：]\s*(?:\*\*\s*)?$/i
const listPrefix = /^\s*(?:(?:[*+-]|\d+[.)、]|\[\d{1,3}\])\s+)?$/

function lineParts(line: string, links: Map<string, PhoneCitation>): Piece[] {
  const result: Piece[] = []
  let cursor = 0
  token.lastIndex = 0
  for (let match; (match = token.exec(line)); ) {
    const original = match[0]
    const before = line.charAt(match.index - 1)
    if (original.startsWith('\x60')) {
      const close = line.indexOf(original, token.lastIndex)
      if (close < 0) break
      token.lastIndex = close + original.length
      continue
    }
    if (before === '\\' || original.startsWith('!')) continue
    let label = '', value = original
    if (original.startsWith('[')) {
      const split = original.indexOf('](')
      label = original.slice(1, split)
      value = original.slice(split + 2, -1)
      if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1)
      if (label === value || /^\^?\d{1,3}$/.test(label)) label = ''
      if (/[\[\\<>\x60]|:\/\//.test(label) || hidden.test(label)) continue
    } else if (original.startsWith('<')) {
      value = original.slice(1, -1)
    } else {
      if (/[a-z0-9_/@=\[#$]/i.test(before) || line.slice(Math.max(0, match.index - 2), match.index) === '](') continue
      value = value.replace(/[.,;!:'\]}]+$/, '')
      if (value.endsWith(')')) {
        const extra = value.split(')').length - value.split('(').length
        if (extra > 0) value = value.slice(0, -extra)
      }
    }
    const end = match.index + (original.startsWith('[') || original.startsWith('<') ? original.length : value.length)
    if (line.charAt(end) === '(') continue
    const safe = publicUrl(value)
    const source = safe && links.get(safe.url)
    if (!source) continue
    let prefix = line.slice(cursor, match.index)
    const intro = sourcePrefix.exec(prefix)
    cursor = end
    if (intro) {
      const close = intro[1] === '（' ? '）' : intro[1] === '(' ? ')' : ''
      if (!close || line.startsWith(close, end)) {
        prefix = prefix.slice(0, intro.index).trimEnd()
        cursor += close.length
        label = ''
      }
    }
    if (sourceHeading.test(label) || label === source.host || /^(?:原文|查看原文|原文链接|source link)$/i.test(label)) label = ''
    if (result[result.length - 1] === source && !prefix.trim() && !label) continue
    result.push(prefix + label, source)
  }
  result.push(line.slice(cursor))
  return result
}

function lines(body: string, links: Map<string, PhoneCitation>): Row[] {
  let fence = ''
  return body.split('\n').map((line): Row => {
    const cr = line.endsWith('\r') ? '\r' : ''
    const plain = cr ? line.slice(0, -1) : line
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(plain)?.[1]
    const locked = !!fence || !!marker || /^(?: {4}|\t| {0,3}\[[^\]]+\]:|\u2064\u2063+\u2064$)/.test(plain)
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length && plain.trim() === marker) fence = ''
    }
    const parts = locked ? [plain] : lineParts(plain, links)
    const bare = parts.length === 3 && typeof parts[1] !== 'string' &&
      listPrefix.test(String(parts[0])) && !String(parts[2]).trim() ? parts[1] : undefined
    // A titled link can be an item in a bibliography or ordinary prose.
    // Only remove titled items under an explicit terminal source heading.
    const reference = !!bare || (parts.length === 3 && !String(parts[2]).trim() &&
      /^\s*(?:(?:[*+-]|\d+[.)、]|\[\d{1,3}\])\s+)?\[[^\]\r\n|]+\]\((?:[^()\r\n|]|\([^()\r\n|]*\))+\)\s*$/.test(plain))
    return { parts, plain, cr, locked, bare, reference }
  })
}

// Some older replies put a list of sources between a table and a caveat.
// Keep that group's anchors together. Never guess which table row they
// support, and never drop a list item that includes actual prose.
function compactSections(rows: Row[]) {
  const result: Row[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.locked || !sourceHeading.test(row.plain)) {
      result.push(row)
      continue
    }
    let next = i + 1, end = i
    const links = new Set<PhoneCitation>()
    while (next < rows.length) {
      const item = rows[next]
      if (item.reference) {
        links.add(item.parts[1] as PhoneCitation)
        end = next
      } else if (item.plain.trim() || item.locked) break
      next++
    }
    const following = rows[next]
    const separate = next > end + 1 || /^(?:#{1,6}\s|\*\*.+\*\*\s*$)/.test(following?.plain.trim() ?? '')
    if (!links.size || !following || !separate || /^\s*(?:[-*+]|\d+[.)、])\s+/.test(following.plain)) {
      result.push(row)
      continue
    }
    while (result.length && !result[result.length - 1].plain.trim()) result.pop()
    const previous = result[result.length - 1]
    if (previous && !previous.locked && !previous.plain.includes('|')) {
      for (const link of links) if (!previous.parts.includes(link)) previous.parts.push(link)
    } else {
      // A line outside a table keeps its last cell and column count intact.
      result.push({ ...row, parts: Array.from(links) })
      // Bold labels are inline Markdown. Unlike an ATX heading they need
      // a paragraph boundary or they run into the row of citation numbers.
      if (next === end + 1 && following.plain.trim().startsWith('**'))
        result.push({ ...row, plain: '', parts: [''] })
    }
    i = end
  }
  return result
}

/** Keep a citation's position separate from its printed number. The
 * assistant's own "[1]" and ordinary ordered lists are never interactive. */
export function phoneCitations(body: string, turn: Turn): Formatted {
  const sources: PhoneCitation[] = [], positions: CitationPosition[] = []
  const links = collect(turn)
  if (!links.size || !body.trim()) return { body, sources, positions }
  function number(source: PhoneCitation) {
    if (!source.id) {
      source.id = sources.length + 1
      if (!source.title) source.title = source.host
      sources.push(source)
    }
  }
  const raw = lines(body, links)
  for (const row of raw) for (const part of row.parts) if (typeof part !== 'string') number(part)
  // A native citation without a corresponding inline URL belongs only to
  // the source list. Legacy activity may include unrelated search results.
  if ('citations' in turn) for (const source of links.values()) number(source)
  if (!raw.some(row => row.parts.length > 1)) return { body, sources, positions }
  const rows = compactSections(raw)

  // A separate bibliography applies to the answer, not its last sentence.
  // Remove only the terminal, entirely recognized list, never ordinary prose.
  let tail = rows.length, count = 0, titled = false
  while (tail && (rows[tail - 1].reference || !rows[tail - 1].plain.trim())) {
    const row = rows[--tail]
    if (row.reference) count++
    if (row.reference && !row.bare) titled = true
  }
  const heading = tail > 0 && !rows[tail - 1].locked && sourceHeading.test(rows[tail - 1].plain)
  if (count && tail && (heading || (!titled && (count > 1 || !rows[tail].plain.trim())))) {
    if (heading) tail--
    while (tail && !rows[tail - 1].plain.trim()) tail--
    if (tail) rows.length = tail
  }
  let output = ''
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    let previous = rows[i - 1]
    // Older answers put a labelled citation on a separate line between
    // two sections. Keep the number attached to its own section.
    if (row.bare && !row.parts[0] && previous && !previous.plain.trim() && !rows[i + 1]?.bare) {
      let prior = i - 1
      while (prior && !rows[prior].plain.trim()) prior--
      const before = rows[prior]
      if (before.plain.trim() && !before.locked && !before.bare && !before.plain.includes('|') && !sourceHeading.test(before.plain)) {
        output = output.trimEnd()
        previous = before
      }
    }
    // TaskSources.summary appends one URL on its own line after a paragraph.
    const attach = row.bare && previous && !previous.locked && !previous.plain.includes('|') && !previous.bare &&
      previous.plain.trim() && !row.parts[0] && !rows[i + 1]?.bare && !sourceHeading.test(previous.plain)
    if (i && !attach) output += previous.cr + '\n'
    for (const part of row.parts) {
      if (typeof part === 'string') output += part
      else {
        const last = positions[positions.length - 1]
        if (last && last.id === part.id && last.end === output.length) continue
        const start = output.length
        output += '[' + part.id + ']'
        positions.push({ start, end: output.length, id: part.id })
      }
    }
  }
  return { body: output + rows[rows.length - 1].cr, sources, positions }
}
