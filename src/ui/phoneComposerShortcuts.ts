import type { PhoneSkill, SkillBook } from '../../modules/kivio-agent'
import type { Collection, Snapshot } from '../core/librarySync'
import type { Selection } from './foldInput'
import { findActiveComposerToken, scoreQueryMatch } from './composerTokens'
import { phoneSuggestions, type PhoneCommand } from './phoneShortcuts'
import { enabledSkills } from './phoneSkills'
import { pastedChat, type ChatChoice, type ChatSource } from './chatReference'

export type ReferenceKind = 'document' | 'image' | 'library' | 'project'
export type ShortcutScope = {
  owner: string
  zh: boolean
  apple?: boolean
  book?: SkillBook
  allowImageSkill?: boolean
  commands?: boolean
  references: boolean
  chats?: (query: string) => ChatChoice[]
  linked?: (id: string) => ChatSource | undefined
}
export type ComposerShortcuts = ShortcutScope & {
  current: () => boolean
  choose: (skill: PhoneSkill) => boolean
  open: (command: PhoneCommand) => void
  attach: (kind: ReferenceKind) => void
  review: (device: string, key: string) => void
  reviewChat?: (chat: ChatSource, draft: string) => void
}
type Shelf = Pick<Collection, 'device' | 'label'> & {
  records: readonly {
    archived?: boolean
    pending?: unknown
    current: Pick<Snapshot, 'key' | 'name' | 'kind' | 'blob' | 'botId'>
  }[]
}
export type ComposerToken = { trigger: '/' | '@'; start: number; end: number; query: string }
export type Shortcut = { title: string; detail: string } & (
  | { kind: 'skill'; skill: PhoneSkill }
  | { kind: 'command'; command: PhoneCommand }
  | { kind: 'reference'; source: ReferenceKind }
  | { kind: 'copy'; device: string; key: string; blob: string }
  | { kind: 'chat-list' }
  | ({ kind: 'chat' } & ChatSource)
)

// Native selection offsets are UTF-16 offsets. Replace the complete token
// even when the caret is in its middle, without reformatting any surrounding text.
export function composerToken(text: string, selection?: Selection): ComposerToken | undefined {
  const cursor = selection?.end ?? text.length
  if ((selection && selection.start !== cursor) || cursor < 1 || cursor > text.length) return
  if (!text.includes('/') && !text.includes('@')) return
  const token = findActiveComposerToken(text, cursor)
  if (!token || token.trigger === '$') return
  // Unlike a connected workspace, the phone never resolves typed paths.
  const prefix = text.slice(0, token.start)
  const line = prefix.slice(prefix.lastIndexOf('\n') + 1)
  if (/(?:https?:\/\/|www\.|[\\/])\S*$|[a-z]:$/i.test(line) ||
      !/^[\p{L}\p{M}\p{N}_-]*$/u.test(text.slice(token.start + 1, token.end)) ||
      (prefix.match(/^ {0,3}~{3,}/gm)?.length ?? 0) % 2) return
  return { ...token, trigger: token.trigger }
}

export function offeredToken(scope: ShortcutScope, text: string, selection?: Selection): ComposerToken | undefined {
  const link = scope.linked && pastedChat(text)
  if (link && !link.multiple) return { trigger: '@', query: 'kivio://chat/' + link.id, start: link.start, end: link.end }
  return composerToken(text, selection)
}

const sources: [ReferenceKind, string, string, string][] = [
  ['document', '选择文件', 'Choose file', '文档 文稿 file document text txt markdown'],
  ['image', '图片文字', 'Image text', '照片 截图 图片 识字 image photo ocr screenshot'],
  ['library', '本机资料', 'Library', '资料库 笔记 知识库 library note knowledge'],
  ['project', '项目文件', 'Project files', '项目文件 已同步副本 project files workspace synced'],
]

// Only inspect titles already synced to this phone. Selection opens a preview.
function localCopies(shelves: readonly Shelf[], query: string, zh: boolean): Shortcut[] {
  if (!query) return []
  const found: { score: number; item: Shortcut }[] = []
  for (const { device, label, records } of shelves) {
    for (const { current, archived, pending } of records) {
      const { key, kind, blob, name, botId } = current
      if (archived || pending || botId || !key || !blob || (kind !== 'file' && kind !== 'note')) continue
      const score = scoreQueryMatch(name, query)
      if (score === null) continue
      const type = kind === 'file' ? (zh ? '项目文件' : 'Project file') : (zh ? '笔记' : 'Note')
      found.push({ score, item: { kind: 'copy', device, key, blob, title: name, detail: label + ' · ' + type } })
    }
  }
  return found.sort((a, b) => a.score - b.score).slice(0, 8).map(row => row.item)
}

// iOS can apply text instructions to supplied material. Android-only tools
// and device controls must not appear as callable skills on iOS.
const appleBuiltins = new Set(['compare', 'numbers', 'document', 'agenda', 'debug', 'checklist'])
export function shortcutChoices(scope: ShortcutScope, text: string, token: ComposerToken,
  shelves: readonly Shelf[] = []): Shortcut[] {
  const { zh, book } = scope
  const query = token.query.toLowerCase()
  const matches = (...keys: string[]) => keys.some(key => scoreQueryMatch(key, query) !== null)
  if (token.trigger === '@') {
    if (!scope.references) return []
    if (token.query.startsWith('kivio://chat/')) {
      const source = scope.linked?.(token.query.slice('kivio://chat/'.length))
      return source ? [{ id: source.id, updated: source.updated, folder: source.folder, kind: 'chat',
        title: zh ? '预览引用的对话' : 'Preview linked chat',
        detail: zh ? '核对后加入本次提问' : 'Review before attaching' }] : []
    }
    const pickers = sources.filter(([id, cn, en, aliases]) => matches(id, cn, en, aliases))
      .map<Shortcut>(([source, cn, en]) => ({
        kind: 'reference', source, title: zh ? cn : en,
        detail: source === 'project' ? (zh ? '已同步的副本' : 'Synced copies') : '@' + source,
      }))
    const chats = (scope.chats?.(query) ?? []).map<Shortcut>(row => ({ ...row, kind: 'chat' }))
    if (!query && scope.chats) pickers.unshift({ kind: 'chat-list', title: zh ? '对话' : 'Chats',
      detail: zh ? '最近对话，或输入标题' : 'Recent or search by title' })
    return [...chats, ...localCopies(shelves, query, zh), ...pickers]
  }
  const rows: Shortcut[] = []
  if (book) {
    for (const skill of enabledSkills(book, zh)) {
      if (scope.apple && !book.custom.includes(skill) && !appleBuiltins.has(skill.id)) continue
      if (skill.id === 'image-studio' && !scope.allowImageSkill) continue
      if (!matches(skill.name, skill.id, skill.brief)) continue
      rows.push({ kind: 'skill', skill, title: skill.name, detail: skill.brief || '/' + skill.id })
    }
  }
  // Navigation commands can clear the composer. Never offer them mid-sentence.
  if (scope.commands && !withoutToken(text, token).trim()) {
    const commands = phoneSuggestions('/', !zh)
      .filter(({ key, title }) => (!scope.apple || key === 'skills') && matches(key, title))
    for (const { key, title } of commands) {
      const command: Shortcut = { kind: 'command', command: key, title, detail: '/' + key }
      if (key === 'skills' || query === key) rows.unshift(command)
      else rows.push(command)
    }
  }
  return rows
}

export function withoutToken(text: string, token: ComposerToken) {
  return text.slice(0, token.start) + text.slice(token.end)
}

export function shortcutKey(item: Shortcut) {
  if (item.kind === 'chat-list') return 'chat-list'
  if (item.kind === 'chat') return 'chat:' + JSON.stringify([item.id, item.updated, item.folder])
  if (item.kind === 'skill') return 'skill:' + item.skill.id
  if (item.kind === 'command') return 'command:' + item.command
  if (item.kind === 'copy') return 'copy:' + JSON.stringify([item.device, item.key, item.blob])
  return 'reference:' + item.source
}

export function resolveShortcut(scope: ShortcutScope, text: string, selection: Selection | undefined,
  offer: { owner: string; text: string; token: ComposerToken; key: string }, shelves: readonly Shelf[] = []) {
  if (scope.owner !== offer.owner || text !== offer.text) return
  const token = offeredToken(scope, text, selection)
  if (!token || token.start !== offer.token.start || token.end !== offer.token.end ||
      token.query !== offer.token.query || token.trigger !== offer.token.trigger) return
  const item = shortcutChoices(scope, text, token, shelves).find(row => shortcutKey(row) === offer.key)
  if (!item) return
  return { item, draft: withoutToken(text, token), caret: token.start }
}
