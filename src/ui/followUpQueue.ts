import type { Message, Upload } from '../core/types'

export type QueuedFollowUp = {
  id: string
  text: string
  uploads: Upload[]
  skillId?: string
  skillName?: string
  persistent?: boolean
  createdAt: number
  host?: 'pending' | 'submitted' | 'uncertain' | 'restoring' | 'paused'
  offered?: { runId: string; mode: 'queue' | 'steer' }
}

export type ActiveTurnSendMode = 'queue' | 'steer' | 'interrupt'

// Desktop's inject_running_message handles disk attachments in external
// sessions only. Built-in and Chat require the ordinary send/upload path.
export function canInjectFollowUp(
  agentId: string | undefined,
  item: Pick<QueuedFollowUp, 'skillId' | 'uploads' | 'persistent'>,
) {
  // A Persistent task must start its own run via chat_send_message.
  return !item.persistent && !item.skillId && (!item.uploads.length || (agentId !== 'builtin' && agentId !== 'chat'))
}

export type SendButtonPresentation = {
  role: 'stop' | 'send' | 'queue'
  enabled: boolean
  canInterruptAndSend: boolean
}

// While a turn is active, typing a follow-up keeps the primary button actionable
// (queue for next turn by default, with long-press steer or interrupt-and-send)
// instead of stranding the user on a disabled send button.
export function resolveSendPresentation(input: {
  running: boolean
  canStop: boolean
  canQueueWhileRunning: boolean
  hasContent: boolean
  eligibleWhenIdle: boolean
  busy: boolean
  recording: boolean
  editingFiles: boolean
}): SendButtonPresentation {
  if (input.running && !input.hasContent && !input.recording && !input.busy) {
    return {
      role: 'stop',
      enabled: input.canStop,
      canInterruptAndSend: false,
    }
  }
  if (input.running && input.hasContent) {
    const actionable = input.canQueueWhileRunning && !input.busy && !input.recording && !input.editingFiles
    return {
      role: 'queue',
      enabled: actionable,
      canInterruptAndSend: actionable && input.canStop,
    }
  }
  return {
    role: 'send',
    enabled:
      input.eligibleWhenIdle &&
      input.hasContent &&
      !input.busy &&
      !input.recording &&
      !input.editingFiles,
    canInterruptAndSend: false,
  }
}

export function followUpScope(hostKey: string, environmentId: string, conversationId: string) {
  return JSON.stringify([hostKey, environmentId, conversationId])
}

export function deviceFollowUpHostKey(host: {
  key: string
  hostKeyId?: string
  status?: string
}): string {
  return host.hostKeyId && host.status !== 'mismatch' ? `device:${host.hostKeyId}` : host.key
}

export function deviceFollowUpScope(
  host: { key: string; environmentId: string; hostKeyId?: string; status?: string },
  conversationId: string,
) {
  return followUpScope(deviceFollowUpHostKey(host), host.environmentId, conversationId)
}

const MAX_SCOPES = 24
const MAX_ITEMS_PER_SCOPE = 12
const EMPTY_QUEUE: readonly QueuedFollowUp[] = Object.freeze([])

const queues = new Map<string, readonly QueuedFollowUp[]>()
const listeners = new Set<() => void>()
let seq = 0

function emit() {
  for (const fn of listeners) fn()
}

export function subscribeFollowUpQueue(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getQueuedFollowUps(scope: string): readonly QueuedFollowUp[] {
  return queues.get(scope) ?? EMPTY_QUEUE
}

function setQueue(scope: string, items: readonly QueuedFollowUp[]) {
  if (!items.length) {
    if (!queues.has(scope)) return
    queues.delete(scope)
    emit()
    return
  }
  // Apply limits on admission only. A failed send may have to restore a
  // reserved item after the user filled its slot or opened another thread.
  queues.set(scope, Object.freeze(items))
  emit()
}

export function canEnqueueFollowUp(scope: string) {
  const items = queues.get(scope)
  return items ? items.length < MAX_ITEMS_PER_SCOPE : queues.size < MAX_SCOPES
}

export function prioritizeFollowUp(scope: string, id: string): boolean {
  const prev = getQueuedFollowUps(scope)
  const item = prev.find((x) => x.id === id)
  if (!item || item.host) return false
  if (item !== prev[0]) setQueue(scope, [item, ...prev.filter((x) => x.id !== id)])
  return true
}

export function enqueueFollowUp(
  scope: string,
  input: {
    id?: string
    text: string
    uploads?: Upload[]
    skillId?: string
    skillName?: string
    persistent?: boolean
    createdAt?: number
  },
  mode: ActiveTurnSendMode = 'queue',
): QueuedFollowUp {
  if (!canEnqueueFollowUp(scope)) throw new Error('QUEUE_FULL')
  const item: QueuedFollowUp = {
    id: input.id ?? `q_${Date.now().toString(36)}_${(++seq).toString(36)}`,
    text: input.text,
    uploads: input.uploads ? input.uploads.slice() : [],
    ...(input.skillId ? { skillId: input.skillId } : {}),
    ...(input.skillName ? { skillName: input.skillName } : {}),
    ...(input.persistent ? { persistent: true } : {}),
    createdAt: input.createdAt ?? Date.now(),
  }
  const prev = getQueuedFollowUps(scope)
  setQueue(scope, mode === 'interrupt' ? [item, ...prev] : [...prev, item])
  return item
}

/**
 * Match Desktop's useMessageQueue. A true RPC only puts an item in the
 * running agent's mailbox. The history tool, carrying the same injection ID,
 * is the receipt for consumption. A stop can discard an unread mailbox.
 */
export async function offerFollowUp(
  scope: string,
  item: QueuedFollowUp,
  deliver: (id: string) => Promise<boolean>,
  offered: NonNullable<QueuedFollowUp['offered']>,
): Promise<'accepted' | 'queued' | 'uncertain' | 'paused' | 'stale'> {
  const items = getQueuedFollowUps(scope)
  if (item.host || !items.includes(item) || !offered.runId) return 'stale'
  const reserved: QueuedFollowUp = { ...item, host: 'pending', offered }
  setQueue(scope, items.map((entry) => entry === item ? reserved : entry))
  let result: boolean | 'paused' | undefined
  try {
    result = await deliver(item.id)
  } catch (error) {
    // Only the pre-injection guard proves that no RPC was dispatched.
    // Lost responses still need a receipt, even if the connection changed.
    if (error instanceof Error && error.message === 'FOLLOW_UP_TURN_CHANGED') result = 'paused'
  }
  const current = getQueuedFollowUps(scope)
  if (!current.includes(reserved)) return 'stale'
  if (result === 'paused') {
    const paused: QueuedFollowUp = { ...item, host: 'paused' }
    setQueue(scope, current.map((entry) => entry === reserved ? paused : entry))
    return 'paused'
  }
  const next: QueuedFollowUp = result === false
    ? item
    : { ...reserved, host: result === true ? 'submitted' : 'uncertain' }
  setQueue(scope, current.map((entry) => entry === reserved ? next : entry))
  return result === false ? 'queued' : result === true ? 'accepted' : 'uncertain'
}

export function reconcileFollowUps(
  scope: string,
  messages: readonly Pick<Message, 'tools'>[],
  activeRun: string | undefined,
  settled: boolean,
) {
  const items = getQueuedFollowUps(scope)
  const waiting = new Map<string, 'steer' | 'queue'>()
  for (const item of items) {
    if (item.offered) waiting.set(item.id, item.offered.mode)
  }
  if (!waiting.size) return
  for (let index = messages.length - 1; index >= 0 && waiting.size; index--) {
    const message = messages[index]!
    for (const tool of message.tools ?? []) {
      const info = tool.structured
      if (tool.source !== 'native' || !info || info.type !== tool.name) continue
      if (tool.name !== 'user_steer' && tool.name !== 'user_follow_up') continue
      const mode = tool.name === 'user_steer' ? 'steer' : 'queue'
      const id = mode === 'steer' ? info.steer_id ?? info.steerId : info.follow_up_id ?? info.followUpId
      if (typeof id === 'string' && waiting.get(id) === mode) waiting.delete(id)
    }
  }
  let changed = false
  const next: QueuedFollowUp[] = []
  for (const item of items) {
    if (item.offered && item.host !== 'restoring' && !waiting.has(item.id)) {
      changed = true
      continue
    }
    if (
      item.host === 'submitted' && item.offered &&
      (activeRun ? activeRun !== item.offered.runId : settled)
    ) {
      changed = true
      next.push({ ...item, host: 'uncertain' })
    } else next.push(item)
  }
  if (changed) setQueue(scope, next)
}

export function editableFollowUp(item: QueuedFollowUp) {
  return !item.host || item.host === 'uncertain' || item.host === 'paused'
}

/** Some external runtimes restore a list of plain texts without IDs. Account
 * for each returned text exactly once and keep file-bearing copies intact. */
export function acknowledgeRestoredFollowUps(scope: string, restored: readonly string[]) {
  const items = getQueuedFollowUps(scope)
  const remaining = items.slice()
  for (const text of restored) {
    const index = remaining.findIndex(
      (item) => item.offered && !item.uploads.length && item.host !== 'restoring' && item.text === text,
    )
    if (index >= 0) remaining.splice(index, 1)
  }
  if (remaining.length !== items.length) setQueue(scope, remaining)
}

/** Restore attachments before consuming the queue entry. A failed upload
 * draft write keeps the original text, attachments and review status together. */
export async function restoreFollowUp(
  scope: string,
  id: string,
  restore: (item: QueuedFollowUp) => Promise<void>,
) {
  const items = getQueuedFollowUps(scope)
  const item = items.find((entry) => entry.id === id)
  if (!item || !editableFollowUp(item)) return false
  const reserved: QueuedFollowUp = { ...item, host: 'restoring' }
  setQueue(scope, items.map((entry) => entry === item ? reserved : entry))
  let done = false
  try {
    await restore(item)
    done = true
    return true
  } finally {
    const current = getQueuedFollowUps(scope)
    if (current.includes(reserved)) {
      const retained: QueuedFollowUp = { ...item, host: item.host ?? 'paused' }
      setQueue(scope, done
        ? current.filter((entry) => entry !== reserved)
        : current.map((entry) => entry === reserved ? retained : entry))
    }
  }
}

export function readyFollowUp(items: readonly QueuedFollowUp[]) {
  return items[0]?.host ? undefined : items[0]
}

export function pauseFollowUp(scope: string, item: QueuedFollowUp) {
  const items = getQueuedFollowUps(scope)
  if (item.host || !items.includes(item)) return
  setQueue(scope, items.map((entry) => (entry === item ? { ...item, host: 'paused' } : entry)))
}

export function requeueFrontFollowUp(scope: string, item: QueuedFollowUp) {
  const prev = getQueuedFollowUps(scope)
  if (prev.some((x) => x.id === item.id)) return
  setQueue(scope, [item, ...prev])
}

export function removeQueuedFollowUp(scope: string, itemId: string): QueuedFollowUp | undefined {
  const prev = getQueuedFollowUps(scope)
  const found = prev.find((x) => x.id === itemId)
  if (!found || !editableFollowUp(found)) return undefined
  setQueue(
    scope,
    prev.filter((x) => x.id !== itemId),
  )
  return found
}

export function moveQueuedFollowUp(scope: string, itemId: string, direction: 'up' | 'down') {
  const prev = getQueuedFollowUps(scope)
  const index = prev.findIndex((x) => x.id === itemId)
  if (index < 0) return
  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= prev.length || prev[index]?.host || prev[target]?.host) return
  const next = prev.slice()
  const [picked] = next.splice(index, 1)
  next.splice(target, 0, picked!)
  setQueue(scope, next)
}

export function clearFollowUpScope(scope: string) {
  setQueue(scope, EMPTY_QUEUE)
}

export function pruneFollowUpScopes(validHostPairs: ReadonlySet<string>) {
  let changed = false
  for (const key of [...queues.keys()]) {
    try {
      const [hostKey, envId] = JSON.parse(key) as [string, string, string]
      if (!validHostPairs.has(`${hostKey}\u0000${envId}`)) {
        queues.delete(key)
        changed = true
      }
    } catch {
      queues.delete(key)
      changed = true
    }
  }
  if (changed) emit()
}

export type QuotablePassage = {
  id: string
  kind: 'paragraph' | 'code'
  label?: string
  text: string
}

// Extracts clean paragraphs and fenced code blocks so mobile users can 1-tap quote or copy
// specific sections of a long assistant reply (matching T3 Code's AssistantCitationSheet).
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
