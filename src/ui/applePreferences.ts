import type { AppleProfile } from '../system'
import catalog from '../../modules/kivio-agent/android/src/main/resources/kivio-efforts.json'
import type { PhoneBot, SkillBook } from '../../modules/kivio-agent'
import type { AppleTurn } from './appleTurn'
import type { Copied, CopyRequest, LocalFolder } from '../core/desktopImport'

type EffortSpec = { values: string[]; default?: string; nested?: boolean }
function decode(value: unknown): EffortSpec | undefined {
  if (!value || typeof value !== 'object' || !('values' in value) || !Array.isArray(value.values)) return
  const names = [
    ...new Set(
      value.values.filter(
        (v): v is string =>
          typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(v) && !/^(persistent|default)$/i.test(v),
      ),
    ),
  ].slice(0, 24)
  const def =
    'default' in value && typeof value.default === 'string' && names.includes(value.default)
      ? value.default
      : undefined
  return { values: names, default: def, nested: 'nested' in value && value.nested === true }
}
export function extractEfforts(raw?: string) {
  const table = new Map<string, string>()
  try {
    const catalog = JSON.parse(raw || '')
    if (!Array.isArray(catalog.models)) return table
    for (const id of catalog.models.slice(0, 1000)) {
      if (
        typeof id !== 'string' ||
        !catalog.efforts ||
        !Object.prototype.hasOwnProperty.call(catalog.efforts, id)
      )
        continue
      const row = decode(catalog.efforts[id])
      if (row) table.set(id, JSON.stringify(row))
    }
  } catch {}
  return table
}
export function appleEfforts(profile: AppleProfile): EffortSpec {
  const empty = { values: [] }
  if (profile.enabled !== 'yes' || !profile.model) return empty
  const model = profile.model.toLowerCase(),
    base = model.replace(/-\d{4}-\d{2}-\d{2}$/, '')
  const host = profile.base?.split('/')[2]?.toLowerCase()
  if (profile.levels) {
    try {
      const spec = decode(JSON.parse(profile.levels))
      if (spec) return { ...spec, nested: spec.nested || host === 'openrouter.ai' }
    } catch {}
    return empty
  }
  if (host === 'api.openai.com' && ['gpt-5.2-pro', 'gpt-5.4-pro', 'gpt-5.5-pro'].includes(base))
    return { values: ['medium', 'high', 'xhigh'] }
  if (
    host === 'api.deepseek.com' &&
    ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4-pro'].includes(base)
  )
    return { values: ['none', 'low', 'high', 'max'] }
  const group =
    catalog.groups.find((g) => g.models.includes(model)) ?? catalog.groups.find((g) => g.models.includes(base))
  if (group) return { ...decode(group)!, nested: host === 'openrouter.ai' || decode(group)?.nested }
  if (['o1', 'o3', 'o3-mini', 'o4-mini'].includes(base)) return { values: ['low', 'medium', 'high'] }
  return empty
}

export type AppleThread = {
  id: string
  bot: string
  title: string
  turns: AppleTurn[]
  folder?: string
  copied?: { source: string; version: string }
}
// Historical role metadata remains in the vault for titles and search. A
// phone conversation always uses its original, role-free skill book.
export function appleChatAccess(model: string, thread?: AppleThread) {
  return { scope: JSON.stringify([model, '']), readonly: !!thread?.bot }
}
export type ApplePrefs = {
  /** Device-local, not copied into imported chats or shared with PC profiles. */
  shortcuts?: import('./appleShortcut').ShortcutBinding[]
  memory?: string
  threads: AppleThread[]
  folders?: LocalFolder[]
  bots: Record<string, PhoneBot>
  books: Record<string, SkillBook>
  levels: Record<string, string>
  approval: 'always' | 'sensitive' | 'full'
}
export function initialApplePrefs(): ApplePrefs {
  return { threads: [], bots: {}, books: {}, levels: {}, approval: 'sensitive' }
}
export function restoreApplePrefs(raw: string | null): ApplePrefs {
  if (!raw) return initialApplePrefs()
  const v = JSON.parse(raw)
  if (
    !v ||
    !Array.isArray(v.threads) ||
    !v.books ||
    !v.bots ||
    !v.levels ||
    !['always', 'sensitive', 'full'].includes(v.approval)
  )
    throw Error('invalid')
  for (const thread of v.threads)
    for (const turn of thread.turns) {
      const saved = new Set(turn.applied.map((x: unknown) => JSON.stringify(x)))
      turn.applied = turn.reply.actions.filter((a: unknown) => saved.has(JSON.stringify(a)))
      // A navigation ticket and its listener are process-local. Never resume
      // a pending send or infer delivery after relaunch.
      if (turn.project?.state === 'choosing') turn.project.state = 'cancelled'
      if (turn.project?.state === 'checking') turn.project.state = 'unknown'
    }
  return v
}

export function upsertThread(
  threads: AppleThread[],
  id: string,
  bot: string,
  turns: AppleTurn[],
): AppleThread[] {
  const existing = threads.find((t) => t.id === id)
  if (!turns.length || bot || existing?.bot) return threads
  const title = existing?.title || turns[0].question.slice(0, 38) || turns[0].attachment || 'Kivio'
  return [{ ...existing, id, bot: '', title, turns }, ...threads.filter((t) => t.id !== id)]
}

/** The phone owns its copy. Subsequent imports cannot move a thread or
 * replace a renamed local copy, even after continuing it on this device. */
export function copyIntoApple(
  prefs: ApplePrefs,
  request: CopyRequest,
  scope: string,
  id: string,
): { next: ApplePrefs; saved: Copied } {
  const { chat, folder, onChange } = request
  const existing = chat ? prefs.threads.filter((item) => item.copied?.source === chat.source) : []
  const match = chat ? existing.find((item) => item.copied?.version === chat.version) : undefined
  if (match || (existing.length && onChange === 'keep')) {
    return {
      next: prefs,
      saved: { id: (match ?? existing[0]).id, result: match ? 'existing' : 'kept', folderCreated: false },
    }
  }
  const folders = prefs.folders ?? []
  const created = !!folder && !folders.some((g) => g.source === folder.source)
  let next = folder && created ? { ...prefs, folders: [...folders, folder] } : prefs
  if (!chat)
    return { next, saved: { id: '', result: created ? 'created' : 'existing', folderCreated: created } }
  if (!chat.turns.length || !id || next.threads.some((th) => th.id === id)) throw Error('invalid copy')
  const turns = chat.turns.map(
    ({ prompt, text }, i): AppleTurn => ({
      id: i + 1,
      question: prompt,
      reply: { text, actions: [] },
      applied: [],
      scope,
      imported: true,
    }),
  )
  const thread: AppleThread = {
    id,
    bot: '',
    title: chat.title + (existing.length ? ' · PC' : ''),
    turns,
    folder: folder?.source,
    copied: { source: chat.source, version: chat.version },
  }
  next = { ...next, threads: [thread, ...next.threads] }
  return { next, saved: { id, result: 'created', folderCreated: created } }
}
