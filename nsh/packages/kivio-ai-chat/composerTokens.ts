// Composer token scanning, autocomplete suggestions, Desktop wire mentions (`@[Title](chat:<id>)`),
// user-message token segmentation, quotable passage extraction, and follow-up queue helpers.
import type { Bot, Group, Thread, Upload } from '../../src/core/types'

export type ComposerTrigger = '/' | '$' | '@'

export interface ComposerToken {
  trigger: ComposerTrigger
  start: number
  end: number
  query: string
}

export type SlashItemKind = 'action' | 'skill' | 'cli'
export type ActionCommandId = 'model' | 'usage' | 'clear' | 'files' | 'diff' | 'terminal' | 'attach' | 'new'

export interface SlashSuggestion {
  id: string
  slash: `/${string}` | `$${string}`
  label: string
  title: string
  description: string
  category: string
  kind: SlashItemKind
  /** True when surfaced inside `/` menu as `skill:<name>`. */
  isSlashSkill?: boolean
  actionId?: ActionCommandId
  skillId?: string
  skillName?: string
  argumentHint?: string
  keywords: string[]
}

export interface ComposerPluginEntry {
  id: string
  name: string
  slug?: string
  kind: 'plugin' | 'mcp'
  status: 'connected' | 'needs_auth' | 'disabled'
  description?: string
}

export type MentionSuggestion =
  | {
      id: string
      kind: 'bot'
      label: string
      subtitle: string
      insert: string
      bot: Bot
    }
  | {
      id: string
      kind: 'plugin'
      label: string
      subtitle: string
      insert: string
      plugin: ComposerPluginEntry
    }
  | {
      id: string
      kind: 'thread'
      label: string
      subtitle: string
      insert: string
      threadId: string
    }
  | {
      id: string
      kind: 'project'
      label: string
      subtitle: string
      insert: string
      projectId: string
    }
  | {
      id: string
      kind: 'file'
      label: string
      subtitle: string
      insert: string
      path: string
      dir: boolean
    }

const BOUNDARY_RE =
  /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：（）【】,.!?;:()[\]]/u

export function isComposerBoundary(value: string, start: number): boolean {
  return start === 0 || BOUNDARY_RE.test(value[start - 1] ?? '')
}

export function isTokenAtMessageStart(value: string, token: Pick<ComposerToken, 'start'>): boolean {
  return value.slice(0, token.start).trim().length === 0
}

/** Boundary-aware query scoring (lower score = stronger match; null = no match). */
export function scoreQueryMatch(value: string, query: string): number | null {
  const v = value.trim().toLowerCase()
  const q = query.trim().toLowerCase()
  if (!q) return 0
  if (!v) return null
  if (v === q) return 0
  if (v.startsWith(q)) return 2
  const parts = v.split(/[-_/:.\s]+/)
  if (parts.some((p) => p === q)) return 3
  if (parts.some((p) => p.startsWith(q))) return 4
  const idx = v.indexOf(q)
  if (idx >= 0) return 6 + Math.min(idx, 12) * 0.1
  return null
}

export function formatComposerFileMention(path: string): string {
  const clean = path.trim()
  const needsQuotes =
    /[\s`]/u.test(clean) ||
    Array.from(clean.matchAll(/\//g)).some(
      (m) => m.index !== undefined && m.index > 0 && isComposerBoundary(clean, m.index),
    )
  if (!needsQuotes) return `@${clean}`
  const longestRun = (clean.match(/`+/g) ?? []).reduce((len, run) => Math.max(len, run.length), 0)
  const fence = '`'.repeat(longestRun + 1)
  const pad = /^[`\s]|[`\s]$/u.test(clean) ? ' ' : ''
  return `@${fence}${pad}${clean}${pad}${fence}`
}

export function formatComposerPluginMention(name: string): string {
  const trimmed = name.trim()
  if (!/[\s`/]/u.test(trimmed)) return `@${trimmed}`
  const longestRun = (trimmed.match(/`+/g) ?? []).reduce((len, run) => Math.max(len, run.length), 0)
  const fence = '`'.repeat(longestRun + 1)
  return `@${fence}${trimmed}${fence}`
}

const VALID_CONVERSATION_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/

export function isValidConversationMentionId(id: string): boolean {
  const clean = id.trim()
  return Boolean(clean && !clean.includes('..') && VALID_CONVERSATION_ID_RE.test(clean))
}

/**
 * Formats a historical conversation reference using Desktop Kivio's wire syntax
 * `@[Title](chat:<conversationId>)` so the host injects `<kivio_referenced_conversations>`.
 */
export function formatComposerConversationMention(title: string, conversationId: string): string {
  const id = conversationId.trim()
  const safeTitle = title.replace(/[\r\n]+/g, ' ').replace(/\]/g, ')').trim() || id
  if (!isValidConversationMentionId(id)) return formatComposerPluginMention(safeTitle)
  return `@[${safeTitle}](chat:${id})`
}

function matchConversationMentionAt(
  value: string,
  index: number,
): { end: number; title: string; conversationId: string } | null {
  if (value[index] !== '@' || value[index + 1] !== '[') return null
  const sepIdx = value.indexOf('](chat:', index + 2)
  if (sepIdx < 0) return null
  const title = value.slice(index + 2, sepIdx)
  if (!title.trim() || title.includes('\n') || title.includes('\r') || title.includes(']')) return null
  const idStart = sepIdx + '](chat:'.length
  const closeIdx = value.indexOf(')', idStart)
  if (closeIdx < 0) return null
  const conversationId = value.slice(idStart, closeIdx).trim()
  if (!isValidConversationMentionId(conversationId)) return null
  return { end: closeIdx + 1, title: title.trim(), conversationId }
}

/** Replaces `@[Title](chat:conv_id)` with `@Title` outside code fences for compact previews. */
export function prettifyConversationMentions(value: string): string {
  if (!value.includes('@[')) return value
  let out = ''
  let cursor = 0
  let codeFence = ''
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      let end = i + 1
      while (value[end] === '`') end++
      const fence = value.slice(i, end)
      if (!codeFence) codeFence = fence
      else if (fence === codeFence) codeFence = ''
      i = end - 1
      continue
    }
    if (codeFence) continue
    if (value[i] === '@' && value[i + 1] === '[' && isComposerBoundary(value, i)) {
      const m = matchConversationMentionAt(value, i)
      if (m) {
        out += value.slice(cursor, i) + `@${m.title}`
        cursor = m.end
        i = m.end - 1
      }
    }
  }
  return cursor === 0 ? value : out + value.slice(cursor)
}

export function skillSlashSlug(skill: { id: string; name: string }): string {
  const slug = skill.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug) return slug
  const idSlug = skill.id
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return idSlug || 'skill'
}

export function scanComposerTokens(value: string): ComposerToken[] {
  const tokens: ComposerToken[] = []
  let codeFence = ''
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      let end = i + 1
      while (value[end] === '`') end++
      const fence = value.slice(i, end)
      if (!codeFence) codeFence = fence
      else if (fence === codeFence) codeFence = ''
      i = end - 1
      continue
    }
    const ch = value[i]
    if (codeFence || (ch !== '/' && ch !== '$' && ch !== '@') || !isComposerBoundary(value, i)) continue
    const lineStart = value.lastIndexOf('\n', i - 1) + 1
    if (value.slice(lineStart, i).trimStart().startsWith('>')) continue
    if (ch === '$' && /[0-9]/.test(value[i + 1] ?? '')) continue
    if (ch === '@' && value[i + 1] === '`') continue
    if (ch === '@' && value[i + 1] === '[') {
      const m = matchConversationMentionAt(value, i)
      if (m) {
        i = m.end - 1
        continue
      }
    }

    let end = i + 1
    if (ch === '@') {
      while (end < value.length && /[^\s`，。！？；：（）【】]/u.test(value[end] ?? '')) end++
    } else {
      while (end < value.length && /[a-zA-Z0-9_:\u4e00-\u9fff-]/.test(value[end] ?? '')) end++
      if (value[end] === '/' || value[end] === '.' || value[end] === '\\') continue
    }
    tokens.push({
      trigger: ch,
      start: i,
      end,
      query: value.slice(i + 1, end),
    })
    i = end - 1
  }
  return tokens
}

export function findActiveComposerToken(value: string, cursor?: number): ComposerToken | null {
  const pos = cursor === undefined || cursor < 0 ? value.length : cursor
  if (pos < 0 || pos > value.length) return null
  const hit = scanComposerTokens(value).find((tok) => tok.start < pos && pos <= tok.end)
  return hit ? { ...hit, query: value.slice(hit.start + 1, pos) } : null
}

export function applyComposerToken(
  value: string,
  token: ComposerToken,
  insert: string,
): { text: string; cursor: number } {
  const before = value.slice(0, token.start)
  const after = value.slice(token.end)
  if (!insert) {
    const trimmedAfter = before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after
    const next = (before + trimmedAfter).replace(/^ +/, '')
    return { text: next, cursor: Math.min(before.length, next.length) }
  }
  const needsTrailingSpace = !after.startsWith(' ') && !after.startsWith('\n')
  const mid = needsTrailingSpace ? `${insert} ` : insert
  const text = before + mid + after
  const cursor = before.length + (needsTrailingSpace ? mid.length : insert.length + 1)
  return { text, cursor: Math.min(cursor, text.length) }
}

export function insertTriggerAtCursor(
  value: string,
  trigger: '/' | '@' | '$',
  cursor?: number,
): { text: string; cursor: number } {
  const pos = cursor === undefined || cursor < 0 || cursor > value.length ? value.length : cursor
  const before = value.slice(0, pos)
  const after = value.slice(pos)
  const needsLeadSpace = before.length > 0 && !isComposerBoundary(before + trigger, before.length)
  const chunk = (needsLeadSpace ? ' ' : '') + trigger
  const text = before + chunk + after
  return { text, cursor: before.length + chunk.length }
}

export function inferExternalAgentId(agent?: string, model?: string): string | undefined {
  const raw = `${agent ?? ''} ${model ?? ''}`.toLowerCase()
  if (!raw.trim()) return undefined
  if (raw.includes('claude')) return 'claude'
  if (raw.includes('codex') || raw.includes('gpt-') || raw.includes('o3') || raw.includes('o4')) return 'codex'
  if (raw.includes('gemini')) return 'gemini'
  if (raw.includes('kimi')) return 'kimi'
  if (raw.includes('opencode')) return 'opencode'
  if (raw.includes('antigravity')) return 'antigravity'
  if (raw.includes('hermes')) return 'hermes'
  if (raw.includes('grok')) return 'grok'
  if (raw.includes('deepseek') || /\bdsh\b/.test(raw)) return 'dsh'
  if (/\bpi\b/.test(raw)) return 'pi'
  return undefined
}

export function popoverGroupLabel(
  trigger: ComposerTrigger,
  mentionItems: readonly MentionSuggestion[],
  zh: boolean,
): string {
  if (trigger === '$') return zh ? '技能' : 'SKILLS'
  if (trigger === '/') return zh ? '命令' : 'COMMANDS'
  const onlyFiles = mentionItems.length > 0 && mentionItems.every((m) => m.kind === 'file')
  return onlyFiles ? (zh ? '文件' : 'FILES') : zh ? '引用' : 'MENTIONS'
}

export function buildSlashSuggestions(opts: {
  trigger: '/' | '$'
  query: string
  atMessageStart?: boolean
  zh: boolean
  canDock: boolean
  canTerminal: boolean
  canUpload: boolean
  canUsage?: boolean
  hasMessages?: boolean
  skills: readonly { id: string; name: string; description?: string; argumentHint?: string }[]
  externalCommands: readonly {
    name: string
    slash: string
    description?: string
    argumentHint?: string
    isSkill?: boolean
  }[]
}): SlashSuggestion[] {
  const {
    trigger,
    query,
    atMessageStart = true,
    zh,
    canDock,
    canTerminal,
    canUpload,
    canUsage = true,
    hasMessages = true,
    skills,
    externalCommands,
  } = opts
  const q = query.trim().toLowerCase()
  const t = (a: string, b: string) => (zh ? a : b)

  const actions: SlashSuggestion[] = [
    {
      id: 'action:model',
      slash: '/model',
      label: 'model',
      title: '/model',
      description: t('查看当前模型与会话信息', 'Inspect current model & session'),
      category: 'Local',
      kind: 'action',
      actionId: 'model',
      keywords: ['model', 'agent', 'info', '模型', '会话'],
    },
  ]
  if (atMessageStart) {
    actions.push({
      id: 'action:clear',
      slash: '/clear',
      label: 'clear',
      title: '/clear',
      description: t('开启一个全新会话', 'Start a fresh session'),
      category: 'Local',
      kind: 'action',
      actionId: 'clear',
      keywords: ['clear', 'new', 'fresh', 'reset', '新会话', '新建', '清空'],
    })
  }
  if (canDock) {
    actions.push(
      {
        id: 'action:files',
        slash: '/files',
        label: 'files',
        title: '/files',
        description: t('浏览工作区项目文件', 'Browse workspace files'),
        category: 'Workspace',
        kind: 'action',
        actionId: 'files',
        keywords: ['files', 'project', 'tree', '文件', '目录'],
      },
      {
        id: 'action:diff',
        slash: '/diff',
        label: 'diff',
        title: '/diff',
        description: t('查看当前 Git 改动', 'Inspect current Git diff'),
        category: 'Workspace',
        kind: 'action',
        actionId: 'diff',
        keywords: ['diff', 'git', 'changes', '改动', '变更'],
      },
    )
  }
  if (canTerminal) {
    actions.push({
      id: 'action:terminal',
      slash: '/terminal',
      label: 'terminal',
      title: '/terminal',
      description: t('打开电脑端交互终端', 'Open host terminal'),
      category: 'Workspace',
      kind: 'action',
      actionId: 'terminal',
      keywords: ['terminal', 'shell', '终端', '命令行'],
    })
  }
  if (canUsage && atMessageStart) {
    actions.push({
      id: 'action:usage',
      slash: '/usage',
      label: 'usage',
      title: '/usage',
      description: t('查看电脑端请求与 Token 用量', 'View host token & request usage'),
      category: 'Local',
      kind: 'action',
      actionId: 'usage',
      keywords: ['usage', 'limits', 'tokens', 'quota', '用量', '额度'],
    })
  }
  if (canUpload) {
    actions.push({
      id: 'action:attach',
      slash: '/attach',
      label: 'attach',
      title: '/attach',
      description: t('添加图片或文件附件', 'Attach photos or files'),
      category: 'Local',
      kind: 'action',
      actionId: 'attach',
      keywords: ['attach', 'upload', 'file', 'photo', '附件', '图片'],
    })
  }

  const defaultCli: SlashSuggestion[] = [
    {
      id: 'cli:plan',
      slash: '/plan',
      label: 'plan',
      title: '/plan',
      description: t('先调研并制定方案再执行', 'Investigate and plan before executing'),
      category: 'Agent',
      kind: 'cli',
      keywords: ['plan', '计划', '方案', '规划'],
    },
    {
      id: 'cli:review',
      slash: '/review',
      label: 'review',
      title: '/review',
      description: t('审查当前代码改动与潜在问题', 'Review code changes and issues'),
      category: 'Agent',
      kind: 'cli',
      keywords: ['review', 'audit', 'pr', '审查', '代码评审'],
    },
    ...(hasMessages
      ? [
          {
            id: 'cli:compact',
            slash: '/compact' as const,
            label: 'compact',
            title: '/compact',
            description: t('压缩当前对话上下文', 'Compact conversation context'),
            category: 'Agent',
            kind: 'cli' as const,
            keywords: ['compact', 'compress', 'context', '压缩', '上下文'],
          },
        ]
      : []),
    {
      id: 'cli:goal',
      slash: '/goal',
      label: 'goal',
      title: '/goal',
      description: t('持续推进直至验收目标达成', 'Run persistently until goal passes'),
      category: 'Agent',
      kind: 'cli',
      keywords: ['goal', 'objective', '目标', '持续执行'],
    },
  ]

  const seenSlash = new Set<string>()
  const merged: SlashSuggestion[] = []
  const pushUnique = (item: SlashSuggestion) => {
    const key = item.slash.toLowerCase()
    if (seenSlash.has(key)) return
    seenSlash.add(key)
    merged.push(item)
  }

  for (const ext of externalCommands) {
    const token = ext.slash.trim()
    const isDollar = token.startsWith('$') || token.startsWith('/$')
    const cleanName = token.replace(/^\/?\$?/, '') || ext.name
    const isSkill = isDollar || !!ext.isSkill || ext.name.startsWith('skill:')
    if (trigger === '$' && !isSkill) continue
    if (!isSkill && !atMessageStart) continue
    if (!isSkill && cleanName === 'clear') continue
    if (!isSkill && cleanName === 'compact' && !hasMessages) continue
    const prefix: '/' | '$' = trigger === '$' ? '$' : isDollar ? '$' : '/'
    if (trigger === '/' && prefix === '$') continue
    const slash = `${prefix}${cleanName}` as `/${string}` | `$${string}`
    pushUnique({
      id: `ext:${slash}`,
      slash,
      label: cleanName,
      title: slash,
      description: ext.description?.trim() || '',
      category: isSkill ? 'Skills' : 'CLI',
      kind: isSkill ? 'skill' : 'cli',
      isSlashSkill: trigger === '/' && isSkill,
      argumentHint: ext.argumentHint?.trim() || undefined,
      keywords: [ext.name.toLowerCase(), cleanName.toLowerCase()],
    })
  }

  if (trigger === '/' && atMessageStart) {
    for (const d of defaultCli) pushUnique(d)
  }

  if (trigger === '/') {
    for (const a of actions) pushUnique(a)
  }

  for (const sk of skills) {
    const slug = skillSlashSlug(sk)
    const prefix: '/' | '$' = trigger === '$' ? '$' : '/'
    const slash = `${prefix}${slug}` as `/${string}` | `$${string}`
    pushUnique({
      id: `skill:${sk.id}`,
      slash,
      label: slug,
      title: trigger === '$' ? slug : slash,
      description: sk.description?.trim() || sk.name,
      category: 'Skills',
      kind: 'skill',
      isSlashSkill: trigger === '/',
      skillId: sk.id,
      skillName: sk.name,
      argumentHint: sk.argumentHint?.trim() || undefined,
      keywords: [sk.id.toLowerCase(), sk.name.toLowerCase(), slug],
    })
  }

  if (!q) return merged.slice(0, 24)

  const scored: { item: SlashSuggestion; score: number }[] = []
  for (const item of merged) {
    const candidates = [
      scoreQueryMatch(item.label, q),
      ...item.keywords.map((k) => {
        const s = scoreQueryMatch(k, q)
        return s === null ? null : s + 1
      }),
      (() => {
        const s = scoreQueryMatch(item.description, q)
        return s === null ? null : s + 20
      })(),
    ].filter((s): s is number => s !== null)
    if (candidates.length > 0) {
      scored.push({ item, score: Math.min(...candidates) })
    }
  }

  return scored
    .sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label))
    .slice(0, 24)
    .map((x) => x.item)
}

export function buildMentionSuggestions(opts: {
  query: string
  zh: boolean
  bots: readonly Bot[]
  currentBotId?: string
  threads?: readonly Thread[]
  currentThreadId?: string
  projects?: readonly Group[]
  plugins: readonly ComposerPluginEntry[]
  files: readonly { path: string; dir: boolean }[]
}): MentionSuggestion[] {
  const {
    query,
    zh,
    bots,
    currentBotId,
    threads = [],
    currentThreadId,
    projects = [],
    plugins,
    files,
  } = opts
  const q = query.trim().toLowerCase()
  const t = (a: string, b: string) => (zh ? a : b)

  const fileItems: MentionSuggestion[] = files
    .filter((f) => !q || scoreQueryMatch(f.path, q) !== null)
    .slice(0, 20)
    .map((f) => {
      const clean = f.path.replace(/\/+$/, '')
      const idx = clean.lastIndexOf('/')
      const base = idx >= 0 ? clean.slice(idx + 1) : clean
      const folderPath = idx >= 0 ? clean.slice(0, idx) : ''
      const wirePath = f.dir && !f.path.endsWith('/') ? `${f.path}/` : f.path
      return {
        id: `file:${wirePath}`,
        kind: 'file',
        label: f.dir ? `${base}/` : base,
        subtitle: folderPath,
        insert: formatComposerFileMention(wirePath),
        path: wirePath,
        dir: f.dir,
      }
    })

  const botItems = bots
    .filter((b) => b.id !== currentBotId)
    .flatMap((b) => {
      const s = scoreQueryMatch(b.name, q) ?? scoreQueryMatch(b.id, q)
      if (s === null) return []
      return [
        {
          score: s,
          item: {
            id: `bot:${b.id}`,
            kind: 'bot' as const,
            label: b.name,
            subtitle: b.agent || 'Bot',
            insert: formatComposerPluginMention(b.name),
            bot: b,
          },
        },
      ]
    })

  const pluginItems = plugins
    .filter((p) => p.status === 'connected')
    .flatMap((p) => {
      const s = scoreQueryMatch(p.name, q) ?? (p.slug ? scoreQueryMatch(p.slug, q) : null)
      if (s === null) return []
      return [
        {
          score: s,
          item: {
            id: `plugin:${p.id}`,
            kind: 'plugin' as const,
            label: p.name,
            subtitle: p.description?.trim() || (p.kind === 'mcp' ? 'MCP' : t('插件', 'Plugin')),
            insert: formatComposerPluginMention(p.name),
            plugin: p,
          },
        },
      ]
    })

  const projectItems = projects.flatMap((proj) => {
    const s = scoreQueryMatch(proj.name, q)
    if (s === null) return []
    return [
      {
        score: s + 0.5,
        item: {
          id: `project:${proj.id}`,
          kind: 'project' as const,
          label: proj.name,
          subtitle: proj.workspaceRoot || t('项目', 'Project'),
          insert: formatComposerPluginMention(proj.name),
          projectId: proj.id,
        },
      },
    ]
  })

  const threadItems = [...threads]
    .filter((th) => th.id !== currentThreadId && !th.archived && !th.botId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((th) => {
      const s = scoreQueryMatch(th.title, q)
      if (s === null) return []
      return [
        {
          score: s + 1,
          item: {
            id: `thread:${th.id}`,
            kind: 'thread' as const,
            label: th.title,
            subtitle: th.agent || t('对话', 'Chat'),
            insert: formatComposerConversationMention(th.title, th.id),
            threadId: th.id,
          },
        },
      ]
    })
    .slice(0, q ? 5 : 2)

  if (!q) {
    return [
      ...fileItems.slice(0, 6),
      ...botItems.slice(0, 4).map((x) => x.item),
      ...pluginItems.slice(0, 4).map((x) => x.item),
      ...threadItems.map((x) => x.item),
      ...fileItems.slice(6),
    ]
  }

  const rankedEntities = [...botItems, ...pluginItems, ...projectItems, ...threadItems]
    .sort((a, b) => a.score - b.score)
    .map((x) => x.item)

  return [...rankedEntities, ...fileItems].slice(0, 24)
}

export type InlineMessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'command'; text: string }
  | { kind: 'skill'; text: string }
  | { kind: 'mention'; text: string; display: string; filePath?: string; conversationId?: string }

const LIKELY_PATH_RE = /(?:\/|\.[a-z0-9]{1,8}$)/i

/** Segments a sent user message into plain text + highlighted `/cmd`, `$skill`, and `@mention` chips. */
export function segmentUserMessageTokens(value: string): InlineMessageSegment[] {
  if (!value.includes('/') && !value.includes('$') && !value.includes('@')) {
    return [{ kind: 'text', text: value }]
  }
  const out: InlineMessageSegment[] = []
  let cursor = 0
  let codeFence = ''

  const pushText = (end: number) => {
    if (end > cursor) out.push({ kind: 'text', text: value.slice(cursor, end) })
  }

  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      let end = i + 1
      while (value[end] === '`') end++
      const fence = value.slice(i, end)
      if (!codeFence) codeFence = fence
      else if (fence === codeFence) codeFence = ''
      i = end - 1
      continue
    }
    if (codeFence) continue
    const ch = value[i]
    if ((ch !== '/' && ch !== '$' && ch !== '@') || !isComposerBoundary(value, i)) continue

    if (ch === '@' && value[i + 1] === '[') {
      const m = matchConversationMentionAt(value, i)
      if (m) {
        pushText(i)
        out.push({
          kind: 'mention',
          text: value.slice(i, m.end),
          display: `@${m.title}`,
          conversationId: m.conversationId,
        })
        cursor = m.end
        i = m.end - 1
        continue
      }
    }

    if (ch === '@' && value[i + 1] === '`') {
      let fEnd = i + 2
      while (value[fEnd] === '`') fEnd++
      const fence = value.slice(i + 1, fEnd)
      const closeIdx = value.indexOf(fence, fEnd)
      if (closeIdx > fEnd) {
        const end = closeIdx + fence.length
        const inner = value.slice(fEnd, closeIdx).trim()
        if (inner && !inner.includes('\n')) {
          pushText(i)
          const clean = inner.replace(/\/+$/, '')
          const base = clean.slice(clean.lastIndexOf('/') + 1) || inner
          out.push({
            kind: 'mention',
            text: value.slice(i, end),
            display: `@${base}`,
            filePath: LIKELY_PATH_RE.test(inner) ? inner : undefined,
          })
          cursor = end
          i = end - 1
          continue
        }
      }
    }

    if (ch === '@') {
      let end = i + 1
      while (end < value.length && /[^\s`，。！？；：（）【】]/u.test(value[end] ?? '')) end++
      const raw = value.slice(i + 1, end)
      if (raw.length > 0 && !raw.startsWith('@')) {
        pushText(i)
        const clean = raw.replace(/\/+$/, '')
        const isFile = LIKELY_PATH_RE.test(raw)
        const base = isFile ? clean.slice(clean.lastIndexOf('/') + 1) || raw : raw
        out.push({
          kind: 'mention',
          text: value.slice(i, end),
          display: `@${base}`,
          filePath: isFile ? raw : undefined,
        })
        cursor = end
        i = end - 1
        continue
      }
    }

    if (ch === '/' || ch === '$') {
      if (ch === '$' && /[0-9]/.test(value[i + 1] ?? '')) continue
      let end = i + 1
      while (end < value.length && /[a-zA-Z0-9_:-]/.test(value[end] ?? '')) end++
      if (end > i + 1 && value[end] !== '/' && value[end] !== '.' && value[end] !== '\\') {
        const body = value.slice(i + 1, end)
        if (ch === '$' && /^[A-Z][A-Z0-9_]*$/.test(body)) continue
        pushText(i)
        out.push({
          kind: ch === '$' ? 'skill' : 'command',
          text: value.slice(i, end),
        })
        cursor = end
        i = end - 1
      }
    }
  }

  pushText(value.length)
  return out.length ? out : [{ kind: 'text', text: value }]
}

export interface QuotablePassage {
  id: string
  kind: 'paragraph' | 'code'
  label?: string
  text: string
}

/**
 * Extracts clean paragraphs and fenced code blocks so users can 1-tap quote or copy
 * specific sections of a long assistant reply.
 */
export function extractQuotablePassages(markdown: string): QuotablePassage[] {
  const normalized = markdown.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []
  const result: QuotablePassage[] = []
  const fenceRegex = /^```([\w.+-]*)\n([\s\S]*?)^```/gm
  let cursor = 0
  let match: RegExpExecArray | null

  const pushTextPassages = (chunk: string) => {
    const blocks = chunk
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean)
    for (const block of blocks) {
      const cleaned = block.replace(/^#{1,6}\s+/, '').trim()
      if (!cleaned) continue
      result.push({
        id: `p_${result.length}`,
        kind: 'paragraph',
        text: cleaned,
      })
    }
  }

  while ((match = fenceRegex.exec(normalized)) !== null) {
    if (match.index > cursor) {
      pushTextPassages(normalized.slice(cursor, match.index))
    }
    const lang = match[1]?.trim()
    const body = match[2]?.replace(/\n$/, '') ?? ''
    if (body.trim()) {
      result.push({
        id: `c_${result.length}`,
        kind: 'code',
        ...(lang ? { label: lang } : {}),
        text: lang ? `\`\`\`${lang}\n${body}\n\`\`\`` : `\`\`\`\n${body}\n\`\`\``,
      })
    }
    cursor = match.index + match[0].length
  }
  if (cursor < normalized.length) {
    pushTextPassages(normalized.slice(cursor))
  }
  return result.slice(0, 24)
}

export function formatQuotedMarkdown(passage: string): string {
  const trimmed = passage.trim()
  if (!trimmed) return ''
  return trimmed
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
}

export interface QueuedFollowUp {
  id: string
  text: string
  uploads: Upload[]
  skillId?: string
  skillName?: string
  createdAt: number
}

export type ActiveTurnSendMode = 'queue' | 'interrupt'

export interface SendButtonPresentation {
  role: 'stop' | 'send' | 'queue'
  enabled: boolean
  canInterruptAndSend: boolean
}

export function resolveSendPresentation(input: {
  running: boolean
  canStop: boolean
  canQueueWhileRunning: boolean
  hasContent: boolean
  eligibleWhenIdle: boolean
  busy: boolean
  editingFiles?: boolean
}): SendButtonPresentation {
  if (input.running && !input.hasContent && !input.busy) {
    return {
      role: 'stop',
      enabled: input.canStop,
      canInterruptAndSend: false,
    }
  }
  if (input.running && input.hasContent) {
    const actionable = input.canQueueWhileRunning && !input.busy && !input.editingFiles
    return {
      role: 'queue',
      enabled: actionable,
      canInterruptAndSend: actionable && input.canStop,
    }
  }
  return {
    role: 'send',
    enabled: input.eligibleWhenIdle && input.hasContent && !input.busy && !input.editingFiles,
    canInterruptAndSend: false,
  }
}
