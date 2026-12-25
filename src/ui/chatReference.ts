import type { PhoneView } from '../../modules/kivio-agent'
import { scoreQueryMatch } from './composerTokens'

type Scope = Pick<PhoneView, 'history' | 'groups' | 'id' | 'profile'>
export type ChatSource = { id: string; updated: number; folder: string }
export type ChatChoice = ChatSource & { title: string; detail: string }
const valid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const prefix = 'kivio://chat/'
export function chatLink(id: string) {
  if (!valid.test(id)) throw new Error('INVALID_LOCAL_CHAT')
  return prefix + id
}

// Only interpret a standalone link pasted into the composer. Code blocks,
// forwarded quotes, URL parameters and account names stay plain text.
export function pastedChat(text: string) {
  if (!text.includes(prefix)) return
  const pattern = /(?:^|[\s（(，。！？：、])kivio:\/\/chat\/([a-f0-9-]+)(?=$|[\s，。！？、）),!])/gi
  const matches = []
  let fence = ''
  let offset = 0
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark) {
      if (!fence) fence = mark
      else if (mark.startsWith(fence)) fence = ''
    } else if (!fence && !/^\s*>|^ {4}|^\t/.test(line)) {
      for (const result of line.matchAll(pattern)) {
        if (!valid.test(result[1])) continue
        const end = result.index! + result[0].length
        const start = end - prefix.length - result[1].length
        if ((line.slice(0, start).match(/`+/g)?.length ?? 0) % 2) continue
        matches.push({ id: result[1], start: start + offset, end: end + offset })
      }
    }
    offset += line.length + 1
  }
  return matches.length ? { ...matches[0], multiple: matches.length > 1 } : undefined
}

export function matchingChat(scope: Scope, id: string, updated?: number, folder?: string) {
  if (!scope.profile || id === scope.id || !valid.test(id)) return
  return scope.history.find(row => row.id === id && !row.archived && !row.bot && row.profile === scope.profile &&
    (folder === undefined || row.folder === folder) && (!row.folder || scope.groups.some(g => g.id === row.folder)) &&
    Number.isSafeInteger(row.updated) && (updated === undefined || row.updated === updated))
}

// Search existing metadata only. Do not fetch a message while typing.
export function chatChoices(scope: Scope, query: string, zh: boolean): ChatChoice[] {
  if (!query || !scope.profile) return []
  const all = query === '对话' || query === 'chat'
  const folders = new Map(scope.groups.map(group => [group.id, group.name]))
  const result: (ChatChoice & { score: number })[] = []
  for (const row of scope.history) {
    if (row.id === scope.id || !valid.test(row.id) || row.archived || row.bot || row.profile !== scope.profile ||
        !Number.isSafeInteger(row.updated) || !row.title.trim() || (row.folder && !folders.has(row.folder))) continue
    const folder = folders.get(row.folder)
    const score = all ? 0 : scoreQueryMatch(row.title, query) ?? (folder ? scoreQueryMatch(folder, query) : null)
    if (score == null) continue
    const detail = (folder || (zh ? '本机对话' : 'Local chat')) + ' · ' + new Date(row.updated).toLocaleDateString()
    result.push({ id: row.id, updated: row.updated, folder: row.folder, title: row.title, detail, score })
  }
  return result.sort((a, b) => a.score - b.score || b.updated - a.updated).slice(0, 8)
}
