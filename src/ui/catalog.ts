import { resourceKey } from '../core/devices'
import type { Host, Group, Pending, Thread } from '../core/types'
import { needsAuth } from './feed'
import { folded, matchesTerms, searchTerms, type WorkspaceFilter } from './filters'
import { prettifyConversationMentions } from './composerTokens'
import { summarizeSubagentNotice } from './subagentNotice'

const byArray = new WeakMap<{ id: string; name: string }[], Map<string, string>>()
function nameFor(items: { id: string; name: string }[], id?: string) {
  if (!id) return
  let index = byArray.get(items)
  if (!index) {
    index = new Map(items.map((item) => [item.id, item.name]))
    byArray.set(items, index)
  }
  return index.get(id)
}
export const source = (host: Host, thread: Thread) =>
  nameFor(host.projects, thread.projectId) ||
  nameFor(host.sets, thread.setId) ||
  nameFor(host.bots, thread.botId)

export function machineClass(name: string) {
  const lower = name.trim().toLowerCase()
  if (!lower) return 'unknown'
  if (
    lower === 'laptop' ||
    lower === 'notebook' ||
    lower.includes('macbook') ||
    lower.includes('laptop') ||
    lower.includes('notebook') ||
    lower.includes('thinkpad') ||
    lower.includes('surface book') ||
    lower.includes('xps ')
  ) {
    return 'laptop'
  }
  if (
    lower === 'desktop' ||
    lower === 'workstation' ||
    lower === 'mac-mini' ||
    lower === 'mac-studio' ||
    lower.includes('mac mini') ||
    lower.includes('mac studio') ||
    lower.includes('mac pro') ||
    lower.includes('imac') ||
    lower.includes('desktop') ||
    lower.includes('workstation')
  ) {
    return 'desktop'
  }
  if (
    lower === 'server' ||
    lower.includes('server') ||
    lower.includes('vps') ||
    lower.includes('ubuntu') ||
    lower.includes('debian') ||
    lower.includes('centos') ||
    lower.includes('cloud')
  ) {
    return 'server'
  }
  if (
    lower === 'mobile' ||
    lower.includes('iphone') ||
    lower.includes('ipad') ||
    lower.includes('android') ||
    lower.includes('mobile') ||
    lower.includes('phone')
  ) {
    return 'mobile'
  }
  return 'unknown'
}
export function needsDeviceName(host: Host, hosts: Host[], sameName?: (other: Host) => boolean) {
  const icon = machineClass(host.machine)
  return hosts.some(
    (h) => h.key !== host.key && machineClass(h.machine) === icon && (!sameName || sameName(h)),
  )
}
export function platform(os: string) {
  const names: Record<string, string> = {
    darwin: 'macOS',
    macos: 'macOS',
    win32: 'Windows',
    windows: 'Windows',
    linux: 'Linux',
    ios: 'iOS',
    android: 'Android',
  }
  return names[os.toLowerCase()] || os
}

export type WorkRow = {
  key: string
  h: Host
  group?: Group
  set?: boolean
  thread?: Thread
  duplicate?: boolean
}

function prompt(p?: Pending) {
  return p?.questions?.[0]?.prompt?.trim() || p?.title?.trim()
}

const pendingIndex = new WeakMap<Pending[], Map<string, Pending>>()
export function pendingByConversation(pending: Pending[]) {
  let index = pendingIndex.get(pending)
  if (!index) {
    index = new Map()
    for (const p of pending) if (!index.has(p.conversationId)) index.set(p.conversationId, p)
    pendingIndex.set(pending, index)
  }
  return index
}

export function stripPreviewMarkdown(input: string) {
  return prettifyConversationMentions(input)
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|file:\/\/|sandbox:|\/|[A-Za-z]:[\\/])[^)\n]*\)?/gi, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function cleanPreviewText(input: string) {
  const notice = summarizeSubagentNotice(input)
  if (notice !== undefined) {
    return stripPreviewMarkdown(notice)
  }
  const external = input.match(/<(?:external_message|peer_bot_message|peer_bot_reply)(?:\s[^>]*)?>([\s\S]*?)(?:<\/(?:external_message|peer_bot_message|peer_bot_reply)>|$)/i)
  if (external) {
    return stripPreviewMarkdown(external[1] ?? '')
  }
  return stripPreviewMarkdown(input)
}

export function threadPreview(thread: Thread, pending?: Pending, query = '') {
  const excerpt = thread.preview ? cleanPreviewText(thread.preview) : undefined
  const question = prompt(pending)
  const terms = query ? searchTerms(query) : []
  const hit = (s?: string) => {
    if (!s || !terms.length) return -1
    const text = folded(s)
    let first = -1
    for (const term of terms) {
      const at = text.indexOf(term)
      if (at >= 0 && (first < 0 || at < first)) first = at
    }
    return first
  }
  const questionHit = hit(question)
  const excerptHit = hit(excerpt)
  const text = excerptHit >= 0 && questionHit < 0 ? excerpt : question || excerpt
  if (!text || text === thread.title.trim()) return
  // Keep a match near the beginning even when it occurs deep in a long message.
  const match = questionHit >= 0 ? questionHit : excerptHit
  const visible = match > 14 ? '…' + text.slice(match - 8).replace(/^[\uDC00-\uDFFF]/, '') : text
  return visible.replace(/\s+/g, ' ')
}

export function rows(
  hosts: Host[],
  index: number,
  query: string,
  expanded: Set<string>,
  choose = false,
  status: WorkspaceFilter['status'] = 'all',
) {
  const results: WorkRow[] = []
  const terms = searchTerms(query)
  const filtering = !!terms.length || status !== 'all'
  for (const h of hosts) {
    if (needsAuth(h)) continue
    const questions = pendingByConversation(h.pending)
    const include = (x: Thread) => {
      switch (status) {
        case 'all':
          return true
        case 'pending':
          return questions.has(x.id)
        case 'running':
          return x.status === 'running' && !questions.has(x.id)
        case 'unread':
          return !!x.unread
        case 'pinned':
          return !!x.pinned
      }
    }
    const matchThread = (x: Thread, group?: string) =>
      matchesTerms(
        terms,
        x.title,
        x.preview,
        prompt(questions.get(x.id)),
        x.agent,
        group || source(h, x),
        h.label,
      )
    if (index === 0) {
      for (const thread of h.threads) {
        if ((!filtering && thread.botId) || !include(thread) || (terms.length && !matchThread(thread)))
          continue
        results.push({ key: resourceKey(h, 'thread', thread.id), h, thread })
      }
      continue
    }
    const set = index === 2
    const groups = set ? h.sets : h.projects
    const grouped = new Map<string, Thread[]>()
    for (const thread of choose ? [] : h.threads) {
      const id = set ? thread.setId : thread.projectId
      if (!id || !include(thread)) continue
      const bucket = grouped.get(id) || []
      bucket.push(thread)
      grouped.set(id, bucket)
    }
    for (const group of groups) {
      const key = resourceKey(h, set ? 'set' : 'project', group.id)
      const children = grouped.get(group.id) || []
      const matching = matchesTerms(terms, group.name, h.label)
      const filtered = matching ? children : children.filter((thread) => matchThread(thread, group.name))
      if ((!matching || status !== 'all') && !filtered.length) continue
      results.push({ key, h, group, set })
      if (filtering || expanded.has(key))
        for (const thread of filtered) results.push({ key: resourceKey(h, 'thread', thread.id), h, thread })
    }
  }
  if (index === 0) results.sort((a, b) => b.thread!.updatedAt - a.thread!.updatedAt)
  if (hosts.length > 1) {
    // Same-device repeats and differently shaped device icons need no extra label.
    // Keep peers only until another host shares their title. A null bucket
    // means all further matches also need the device name.
    const peers = new Map<string, WorkRow[] | null>()
    for (const item of results) {
      const title = (item.group?.name ?? item.thread?.title ?? '').trim().toLocaleLowerCase()
      const key = machineClass(item.h.machine) + (item.group ? ':group:' : ':thread:') + title
      const bucket = peers.get(key)
      item.duplicate = false
      if (bucket === undefined) peers.set(key, [item])
      else if (bucket === null) item.duplicate = true
      else if (bucket[0].h.key === item.h.key) bucket.push(item)
      else {
        for (const peer of bucket) peer.duplicate = true
        item.duplicate = true
        peers.set(key, null)
      }
    }
  }
  return results
}

// A display-only projection. Never expose an authorization key, use a name for
// routing, or mutate the host record from the session.
export function makeNamedSnapshot() {
  let previous: import('../core/types').State | undefined
  let shown: import('../core/types').State
  const cache = new WeakMap<Host, Host>()
  return (state: import('../core/types').State) => {
    if (state === previous) return shown
    previous = state
    if (state.hosts.length < 2) return (shown = state)
    const names = state.hosts.map((h) => h.label.trim().toLocaleLowerCase())
    if (new Set(names).size === names.length) return (shown = state)
    const hosts = state.hosts.map((host, i) => {
      const others = state.hosts.filter((_, j) => j !== i && names[j] === names[i])
      if (!others.length) return host
      const env = host.environmentId
      let size = 4
      while (
        size < env.length &&
        others.some((h) => h.environmentId !== env && h.environmentId.endsWith(env.slice(-size)))
      )
        size += 2
      const sameDevice = others.some((h) => h.environmentId === env)
      const suffix =
        env.slice(-size) + (sameDevice ? ' / ' + (host.kind === 'link' ? 'Link' : 'HTTPS') : '')
      const label = host.label + ' · ' + suffix
      const last = cache.get(host)
      if (last?.label === label) return last
      const named = { ...host, label }
      cache.set(host, named)
      return named
    })
    return (shown = { ...state, hosts })
  }
}
