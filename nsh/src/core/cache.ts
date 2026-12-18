import { check, id, integer, object, record, rows, type Row } from './decode'
import type { Shell } from './directory'
import type { Chat, Host } from './types'

export type Cache = Pick<Host, 'tasks' | 'notices' | 'pending' | 'chats' | 'unread'> & {
  shell: Shell
  lastSync: number
  chatIds?: string[]
}

function shape(row: Row, text: string, numbers = '', flags = '') {
  for (const key of text.split(' ')) if (key && key in row) check(typeof row[key] === 'string')
  for (const key of numbers.split(' ')) if (key && key in row) check(Number.isFinite(row[key]))
  for (const key of flags.split(' ')) if (key && key in row) check(typeof row[key] === 'boolean')
}

function items(value: unknown) {
  const list = rows(value)
  check(new Set(list.map((r) => id(r.id))).size === list.length)
  return list
}

function validateChatEntry(cid: string, r: unknown): asserts r is Chat {
  check(
    record(r) &&
      r.id === id(cid) &&
      typeof r.title === 'string' &&
      typeof r.hasMore === 'boolean' &&
      Number.isFinite(r.updatedAt),
  )
  integer(r.revision)
  shape(
    r,
    'agent agentId model reasoningEffort runId cwd warning botId projectId setId providerId',
    '',
    'archived runtimeLocked',
  )
  if (r.todos !== undefined) {
    for (const td of rows(r.todos)) {
      id(td.id)
      check(typeof td.content === 'string')
      check(['pending', 'in_progress', 'completed', 'cancelled'].includes(id(td.status)))
      shape(td, 'description')
    }
  }
  if (r.plan !== undefined) {
    const pl = object(r.plan)
    check(['act', 'plan'].includes(id(pl.mode)))
    check(['empty', 'draft', 'approved'].includes(id(pl.status)))
    check(Number.isFinite(pl.updatedAt))
    shape(pl, 'plan title path')
  }
  if (r.goal !== undefined) {
    const gl = object(r.goal)
    id(gl.id)
    check(typeof gl.objective === 'string' && typeof gl.status === 'string' && Number.isFinite(gl.updatedAt))
    shape(gl, 'progressSummary statusReason')
    for (const cr of rows(gl.criteria)) {
      id(cr.id)
      check(typeof cr.text === 'string' && typeof cr.verified === 'boolean')
      shape(cr, 'evidence')
    }
  }
  if (r.contextUsage !== undefined) {
    const cu = object(r.contextUsage)
    check(Number.isFinite(cu.usedTokens))
    shape(cu, '', 'contextWindowTokens cacheReadTokens')
  }
  if (r.compactions !== undefined) {
    for (const cm of rows(r.compactions)) {
      id(cm.id)
      check(
        Number.isFinite(cm.beforeTokens) &&
          Number.isFinite(cm.afterTokens) &&
          Number.isFinite(cm.createdAt),
      )
      if (cm.kind !== undefined) check(cm.kind === 'compaction' || cm.kind === 'clear')
      shape(cm, 'afterMessageId summary')
    }
  }
  for (const a of rows(r.subagents)) {
    id(a.id)
    id(a.name)
    id(a.status)
    shape(a, 'activity threadId currentTaskId parentMessageId runtime model', 'createdAt', 'waitingForInput cancellable')
  }
  for (const m of items(r.messages)) {
    check(typeof m.content === 'string' && Number.isFinite(m.createdAt))
    check(['user', 'assistant', 'system'].includes(id(m.role)))
    shape(m, 'diffId error reasoning', '', 'streaming')
    for (const tool of rows(m.tools ?? [])) {
      id(tool.id)
      id(tool.name)
      id(tool.status)
    }
    for (const f of rows(m.attachments ?? [])) {
      id(f.name)
      shape(f, 'mimeType')
    }
  }
}

// A damaged snapshot must never supply a resume cursor. The delivery journal
// is validated and loaded independently, so a full refresh retains intents.
function validate(value: unknown, key: string, environmentId: string): asserts value is Cache {
  const cache = object(value)
  check((cache.schema === 1 || cache.schema === 2) && cache.key === key && cache.environmentId === environmentId)
  const shell = object(cache.shell)
  integer(shell.sequence)
  check(shell.hasOlder === undefined || typeof shell.hasOlder === 'boolean')
  integer(cache.lastSync)
  integer(cache.unread)
  for (const r of [...items(shell.projects), ...items(shell.sets), ...items(shell.bots)]) {
    id(r.name)
    shape(
      r,
      'workspaceRoot homeConversationId avatar color agent preview',
      'updatedAt needsYouCount',
      'paused',
    )
  }
  for (const r of items(shell.threads)) {
    check(typeof r.title === 'string' && Number.isFinite(r.updatedAt) && Number.isFinite(r.createdAt))
    shape(r, 'preview projectId setId botId agent status', '', 'pinned unread archived')
  }
  const taskIds = new Set<string>()
  for (const r of rows(cache.tasks)) {
    id(r.name)
    check(typeof r.trigger === 'string' && typeof r.enabled === 'boolean')
    check(!r.ownerKey || r.ownerKey === key)
    check(r.kind === 'schedule' || r.kind === 'automation')
    const stamp = r.kind + '/' + id(r.id)
    check(!taskIds.has(stamp))
    taskIds.add(stamp)
    shape(r, 'conversationId timeZone lastRunStatus error runId status', 'nextRunAt lastRunAt')
    if (r.daily !== undefined) {
      const d = object(r.daily)
      check(integer(d.hour) < 24 && integer(d.minute) < 60)
    }
    if (r.botIds !== undefined) {
      check(Array.isArray(r.botIds))
      r.botIds.forEach(id)
    }
  }
  for (const r of items(cache.notices)) {
    check(typeof r.read === 'boolean' && Number.isFinite(r.createdAt))
    check(['completed', 'failed', 'interrupted', 'approval', 'question'].includes(id(r.kind)))
    id(r.conversationId)
    shape(r, 'title interactionId messageId runId')
  }
  for (const r of rows(cache.pending)) {
    id(r.conversationId)
    id(r.runId)
    id(r.interactionId)
    check(['input', 'approval', 'consent'].includes(id(r.kind)) && Number.isFinite(r.createdAt))
    check(
      !r.title &&
        !r.questions &&
        !r.details &&
        !r.target &&
        !r.toolCallId &&
        !r.source &&
        !r.serverId &&
        !r.sensitivity,
    )
  }
  if (cache.schema === 2) {
    check(Array.isArray(cache.chatIds))
    const seen = new Set<string>()
    for (const cid of cache.chatIds) {
      const clean = id(cid)
      check(!seen.has(clean))
      seen.add(clean)
    }
    cache.chats = {}
  } else {
    for (const [cid, r] of Object.entries(object(cache.chats))) {
      validateChatEntry(cid, r)
    }
  }
}

export function readChatCache(value: unknown, key: string, environmentId: string, cid: string): Chat {
  const entry = object(value)
  check(entry.schema === 2 && entry.key === key && entry.environmentId === environmentId)
  validateChatEntry(cid, entry.chat)
  return entry.chat
}

export function readCache(value: unknown, key: string, environmentId: string): Cache {
  validate(value, key, environmentId)
  return value
}
