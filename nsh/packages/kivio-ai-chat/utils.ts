// Shared helpers for `kivio-ai-chat`: theme access, bilingual strings, haptics, diff parser,
// question validation (`canAnswer`), token formatting, goal statuses, tool metadata, and HTML sandbox builder.
import { colorScheme, locale } from 'nsh'
import { Haptics, isAvailable as isMobileAvailable } from 'nsh/mobile'
import { paletteFor, type Palette } from '../kivio-ui/tokens'
import type { Answers, MessageTool, Pending } from '../../src/core/types'

export const SYNTAX_COLORS = {
  light: {
    comment: '#787d8a',
    string: '#0b7a53',
    keyword: '#1d4ed8',
    literal: '#b45309',
    type: '#6d28d9',
    number: '#c2410c',
  },
  dark: {
    comment: '#8b91a1',
    string: '#6fdca3',
    keyword: '#7cb2ff',
    literal: '#f5b856',
    type: '#c69bff',
    number: '#ff9f6e',
  },
} as const

export function currentPalette(): Palette {
  return paletteFor(colorScheme())
}

export function isDarkScheme(): boolean {
  return colorScheme() === 'dark'
}

export function resolveZh(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit
  try {
    return locale().toLowerCase().startsWith('zh')
  } catch {
    return false
  }
}

export function tr(zh: boolean | undefined, zhText: string, enText: string): string {
  return resolveZh(zh) ? zhText : enText
}

export function safeHaptic(kind: 'selection' | 'light' | 'medium' | 'success' | 'warning' | 'error'): void {
  if (!isMobileAvailable) return
  try {
    if (kind === 'selection') Haptics.selection()
    else if (kind === 'light' || kind === 'medium') Haptics.impact(kind)
    else Haptics.notification(kind)
  } catch {
    // Headless / desktop runtimes silently ignore haptics.
  }
}

export function formatTokenCount(n?: number): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`
  return String(Math.round(n))
}

export type GoalTone = 'success' | 'danger' | 'warning' | 'accent' | 'muted'

/** Localized status metadata for all 7 Desktop Kivio `ChatGoalStatus` enums. */
export function goalStatusInfo(
  status: string,
  zh?: boolean,
): { label: string; tone: GoalTone } {
  const t = (a: string, b: string) => tr(zh, a, b)
  switch (status.trim().toLowerCase()) {
    case 'completed':
      return { label: t('已完成', 'Completed'), tone: 'success' }
    case 'verifying':
      return { label: t('验证中', 'Verifying'), tone: 'accent' }
    case 'active':
      return { label: t('进行中', 'Active'), tone: 'accent' }
    case 'waiting':
      return { label: t('等待输入', 'Waiting'), tone: 'warning' }
    case 'paused':
      return { label: t('已暂停', 'Paused'), tone: 'warning' }
    case 'blocked':
      return { label: t('已受阻', 'Blocked'), tone: 'danger' }
    case 'cancelled':
      return { label: t('已取消', 'Cancelled'), tone: 'muted' }
    default:
      return { label: status, tone: 'muted' }
  }
}

export function isImageName(name: string, mimeType?: string): boolean {
  const mime = mimeType?.trim().toLowerCase()
  return (
    mime === 'image' ||
    Boolean(mime && mime.startsWith('image/')) ||
    /\.(?:png|jpe?g|webp|gif|heic)$/i.test(name)
  )
}

export function isTextDataUrl(dataUrl: string, fileName?: string): boolean {
  const comma = dataUrl.indexOf(',')
  const header = (comma >= 0 ? dataUrl.slice(0, comma) : dataUrl).toLowerCase()
  if (
    header.startsWith('data:text/') ||
    header.startsWith('data:application/json') ||
    header.startsWith('data:application/xml') ||
    header.startsWith('data:application/javascript') ||
    header.startsWith('data:application/typescript') ||
    header.startsWith('data:application/yaml') ||
    header.startsWith('data:application/toml') ||
    header.startsWith('data:image/svg+xml')
  ) {
    return true
  }
  if (header.startsWith('data:application/octet-stream') && fileName) {
    return /\.(?:md|markdown|txt|json|jsonl|ya?ml|toml|csv|xml|html?|css|js|jsx|ts|tsx|py|rs|go|swift|sh|sql|log)$/i.test(
      fileName,
    )
  }
  return false
}

export function parseFileLinkTarget(
  url: string,
): { path: string; lineStart?: number; lineEnd?: number } | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  let candidate: string | null = null
  if (/^file:\/\//i.test(trimmed)) {
    candidate = trimmed.replace(/^file:\/\//i, '')
    try {
      candidate = decodeURIComponent(candidate)
    } catch {
      // keep raw path if percent-decoding fails
    }
  } else if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !trimmed.startsWith('#')) {
    if (/(?:\/|\.[a-z0-9]{1,8})(?:(?:#L|:)\d+(?:-L?\d+)?)?$/i.test(trimmed)) {
      candidate = trimmed
    }
  }
  if (!candidate) return null

  const hashMatch = candidate.match(/#L(\d+)(?:-L?(\d+))?$/i)
  if (hashMatch) {
    return {
      path: candidate.slice(0, hashMatch.index),
      lineStart: Number(hashMatch[1]),
      lineEnd: hashMatch[2] ? Number(hashMatch[2]) : undefined,
    }
  }
  const colonMatch = candidate.match(/:L?(\d+)(?:-L?(\d+))?$/i)
  if (colonMatch) {
    return {
      path: candidate.slice(0, colonMatch.index),
      lineStart: Number(colonMatch[1]),
      lineEnd: colonMatch[2] ? Number(colonMatch[2]) : undefined,
    }
  }
  return { path: candidate }
}

export interface FriendlyToolInfo {
  icon: string
  verb: string
  detail?: string
}

export function friendlyToolInfo(tool: MessageTool, zh?: boolean): FriendlyToolInfo {
  const rawName = (tool.name || 'tool').trim()
  const lower = rawName.toLowerCase()
  const t = (a: string, b: string) => tr(zh, a, b)

  let parsedArgs: Record<string, unknown> | null = null
  if (tool.arguments) {
    try {
      const v = JSON.parse(tool.arguments)
      if (v && typeof v === 'object' && !Array.isArray(v)) parsedArgs = v as Record<string, unknown>
    } catch {
      // non-JSON argument preview
    }
  }

  const pickStr = (...keys: string[]): string | undefined => {
    if (!parsedArgs) return undefined
    for (const k of keys) {
      const val = parsedArgs[k]
      if (typeof val === 'string' && val.trim()) return val.trim()
    }
    return undefined
  }

  const detail =
    pickStr('command', 'cmd', 'path', 'file_path', 'filePath', 'target_file', 'query', 'pattern', 'url', 'title') ||
    (tool.arguments ? tool.arguments.replace(/\s+/g, ' ').trim().slice(0, 72) : undefined)

  if (/(bash|shell|exec|terminal|command|run_command)/.test(lower)) {
    return { icon: '>_', verb: t('运行命令', 'Run command'), detail }
  }
  if (/(read|view_file|cat|open_file|get_file)/.test(lower)) {
    return { icon: '📄', verb: t('读取文件', 'Read file'), detail }
  }
  if (/(write|edit|patch|replace|create_file|apply_diff)/.test(lower)) {
    return { icon: '✎', verb: t('编辑文件', 'Edit file'), detail }
  }
  if (/(grep|search|glob|find|ripgrep|list_dir)/.test(lower)) {
    return { icon: '⌕', verb: t('搜索代码', 'Search'), detail }
  }
  if (/(web|fetch|http|browser|curl)/.test(lower)) {
    return { icon: '🌐', verb: t('访问网络', 'Web request'), detail }
  }
  if (/(delegate|subagent|spawn|task)/.test(lower)) {
    return { icon: '⚡', verb: t('委派子代理', 'Delegate task'), detail }
  }
  if (/(html_render|render_html|preview)/.test(lower)) {
    return { icon: '◫', verb: t('渲染视图', 'Render view'), detail: tool.htmlRender?.title || detail }
  }
  return { icon: '⚙', verb: rawName, detail }
}

/** Build theme CSS + Kivio sendPrompt / auto-height bridge injected into sandboxed HTML cards. */
export function buildThemedHtml(rawHtml: string, c: Palette, dark: boolean, inline: boolean): string {
  const charts = dark
    ? ['#2dd4bf', '#fbbf24', '#c084fc', '#fb7185', '#a3e635']
    : ['#0d9488', '#d97706', '#9333ea', '#e11d48', '#65a30d']
  const vars = [
    `--background:${c.card}`,
    `--foreground:${c.text}`,
    `--card:${c.surface}`,
    `--card-foreground:${c.text}`,
    `--muted:${c.surface}`,
    `--muted-foreground:${c.muted}`,
    `--border:${c.border}`,
    `--primary:${c.accent}`,
    `--accent:${c.accent}`,
    `--destructive:${c.danger}`,
    `--warning:${c.warning}`,
    `--success:${c.success}`,
    `--info:${c.sky}`,
    `--chart-1:${c.accent}`,
    `--chart-2:${charts[0]}`,
    `--chart-3:${charts[1]}`,
    `--chart-4:${charts[2]}`,
    `--chart-5:${charts[3]}`,
    `--chart-6:${charts[4]}`,
    `--font-sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif`,
    `--font-mono:ui-monospace,Menlo,Consolas,monospace`,
  ].join(';')
  const themeStyle = `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><style id="kivio-mobile-theme">:root{color-scheme:${dark ? 'dark' : 'light'};${vars}}*{box-sizing:border-box}html{margin:0;padding:${inline ? '10px' : '14px'};background:transparent}body{margin:0;background:transparent;color:var(--foreground);font:14px/1.6 var(--font-sans);overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}a{color:var(--accent)}</style>`
  const bridgeScript = `<script>(function(){function post(m){var s=JSON.stringify(m);try{if(window.nsh&&window.nsh.postMessage){window.nsh.postMessage(s);return;}if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage){window.ReactNativeWebView.postMessage(s);}}catch(e){}}function sendPrompt(text){if(typeof text==='string'&&text.trim())post({type:'kivio_send_prompt',text:text.trim().slice(0,4000)});}window.sendPrompt=sendPrompt;window.kivioSendPrompt=sendPrompt;window.kivio=Object.assign(window.kivio||{},{sendPrompt:sendPrompt});var last=-1;function measure(){if(!document.body)return;var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body.scrollHeight));if(h>20&&Math.abs(h-last)>2){last=h;post({type:'kivio_height',height:Math.min(h,640)});}}document.addEventListener('DOMContentLoaded',measure);window.addEventListener('load',function(){measure();setTimeout(measure,160);});document.addEventListener('click',function(ev){var a=ev.target&&ev.target.closest?ev.target.closest('a[href]'):null;if(a&&/^https?:\\/\\//i.test(a.getAttribute('href')||'')){ev.preventDefault();post({type:'kivio_open_url',url:a.href});}},true);setTimeout(measure,60);})();</script>`

  if (/<head(?:\s[^>]*)?>/i.test(rawHtml)) {
    return rawHtml.replace(/<head(\s[^>]*)?>/i, (_, attrs = '') => `<head${attrs}>${themeStyle}${bridgeScript}`)
  }
  if (/<html(?:\s[^>]*)?>/i.test(rawHtml)) {
    return rawHtml.replace(
      /<html(\s[^>]*)?>/i,
      (_, attrs = '') => `<html${attrs}><head>${themeStyle}${bridgeScript}</head>`,
    )
  }
  return `<!doctype html><html><head>${themeStyle}${bridgeScript}</head><body>${rawHtml}</body></html>`
}

// ---------------------------------------------------------------------------
// Question validation (exact parity with Desktop/RN `routes.ts` & `answerHints.ts`)
// ---------------------------------------------------------------------------

type AskQuestion = NonNullable<Pending['questions']>[number]

export function choiceBounds(q: AskQuestion): { min?: number; max?: number } {
  if (!q.allowMultiple || q.valueSchema?.type !== 'array') return {}
  const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined)
  return { min: count(q.valueSchema.minItems), max: count(q.valueSchema.maxItems) }
}

export function canAnswer(question: AskQuestion, answer?: Answers[string]): boolean {
  const schema = question.valueSchema
  const count = answer?.selectedOptionIds?.length || 0
  const custom = answer?.customText
  const text =
    custom !== undefined &&
    (question.isSecret
      ? custom.length > 0
      : schema?.type === 'string' || question.defaultValue !== undefined || !!custom.trim())
  if (!count && !text) return question.required === false || (schema?.type === 'array' && !schema.minItems)
  if (schema?.type !== 'array') return true
  return (
    !(typeof schema.minItems === 'number' && count < schema.minItems) &&
    !(typeof schema.maxItems === 'number' && count > schema.maxItems)
  )
}

// ---------------------------------------------------------------------------
// Unified diff parser & quote helpers (exact parity with `src/development/diff.ts`)
// ---------------------------------------------------------------------------

export interface ChangeLine {
  left?: number
  right?: number
  mark: '+' | '-' | ' ' | '@'
  text: string
}

export interface PatchFile {
  path: string
  adds: number
  deletes: number
  lines: ChangeLine[]
  binary: boolean
  /** Original raw unified diff chunk for this file (ready to pass to NSH `<DiffView patch={...} />`). */
  rawPatch: string
}

function decodeGitPath(input: string): string {
  const raw = input.split('\t')[0] ?? ''
  let value = raw
  if (raw.startsWith('"') && raw.endsWith('"')) {
    value = raw.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (escaped) => {
      if (/^\\[0-7]/.test(escaped)) {
        const bytes = escaped.replace(
          /\\([0-7]{3})/g,
          (_, octal: string) => '%' + parseInt(octal, 8).toString(16).padStart(2, '0'),
        )
        try {
          return decodeURIComponent(bytes)
        } catch {
          return escaped
        }
      }
      return (
        ({ '\\\\': '\\', '\\"': '"', '\\t': '\t', '\\n': '\n', '\\r': '\r' } as Record<string, string>)[
          escaped
        ] ?? escaped
      )
    })
  }
  return value.replace(/^[ab]\//, '')
}

export function parsePatch(patch: string): PatchFile[] {
  const files: PatchFile[] = []
  let file: (PatchFile & { rawLines: string[] }) | undefined
  let oldLine = 0
  let curLine = 0
  let inHunk = false

  const flushCurrent = () => {
    if (file) {
      file.rawPatch = file.rawLines.join('\n')
    }
  }

  for (const text of patch.split('\n')) {
    if (text.startsWith('diff --git ') || (!file && text.startsWith('--- '))) {
      flushCurrent()
      const target = text.startsWith('--- ') ? text.slice(4) : text.replace(/^diff --git .*? (?="?b\/)/, '')
      file = {
        path: decodeGitPath(target),
        adds: 0,
        deletes: 0,
        lines: [],
        binary: false,
        rawPatch: '',
        rawLines: [text],
      }
      files.push(file)
      inHunk = false
      continue
    }
    if (!file) continue
    file.rawLines.push(text)
    if (!inHunk && (text.startsWith('+++ ') || text.startsWith('--- ')) && text.slice(4) !== '/dev/null') {
      file.path = decodeGitPath(text.slice(4))
    }
    if (!inHunk && text.startsWith('rename to ')) file.path = text.slice(10)
    if (text.startsWith('Binary files ') || text === 'GIT binary patch') file.binary = true

    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (header) {
      oldLine = Number(header[1])
      curLine = Number(header[2])
      inHunk = true
      file.lines.push({ mark: '@', text })
    } else if (inHunk) {
      const mark = text[0]
      if (mark !== ' ' && mark !== '+' && mark !== '-') continue
      if (mark === '+') file.adds++
      if (mark === '-') file.deletes++
      file.lines.push({
        left: mark === '+' ? undefined : oldLine++,
        right: mark === '-' ? undefined : curLine++,
        mark,
        text: text.slice(1),
      })
    }
  }
  flushCurrent()
  return files
}

function makeCodeFence(text: string): string {
  return '`'.repeat(1 + (text.match(/`+/g) || []).reduce((longest, s) => Math.max(longest, s.length), 2))
}

export function formatCodeQuote(path: string, code: string, lineStart?: number, lang = ''): string {
  const fence = makeCodeFence(code)
  const loc = lineStart ? `${path}:${lineStart}` : path
  return `${loc}\n${fence}${lang}\n${code}\n${fence}`
}

export function reviewQuote(path: string, lines: ChangeLine[], chosen: ReadonlySet<number>): string {
  let selected = -1
  const patch: string[] = []
  for (const line of lines) {
    if (line.mark === '@') selected++
    if (chosen.has(selected)) patch.push(line.mark === '@' ? line.text : line.mark + line.text)
  }
  if (!patch.length || [...chosen].some((n) => !Number.isInteger(n) || n < 0 || n > selected)) {
    throw new Error('STALE')
  }
  const text = patch.join('\n')
  const fence = makeCodeFence(text)
  return `${path}\n${fence}diff\n${text}\n${fence}`
}
