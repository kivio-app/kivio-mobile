import type { Mobile } from '../core/types'
import { routesOf } from '../core/devices'
import type { ApplePrefs } from './applePreferences'
import type { AppleAction } from './appleTask'
import type { AppleTurn } from './appleTurn'
import { draftLifetime, shortcutScope, type DraftDispatch } from './intentDrafts'

type Phase = 'choosing' | 'loaded' | 'checking' | 'submitted' | 'unknown' | 'cancelled' | 'changed' | 'expired'
export type ProjectReceipt = { id: string; at: number; state: Phase }
type Origin = { thread: string; scope: string; turn: number; token: string }

function update(state: ApplePrefs, origin: Origin, edit: (turn: AppleTurn, item: AppleAction) => AppleTurn) {
  const threads = state.threads.filter(t => t.id === origin.thread)
  if (!origin.token || threads.length !== 1) return state
  const thread = threads[0]
  const turns = thread.turns.filter(t => t.id === origin.turn && t.scope === origin.scope)
  if (turns.length !== 1) return state
  const turn = turns[0]
  const offers = turn.reply.actions.filter(a => a.kind === 'project')
  if (turn.imported || offers.length !== 1 || turn.applied.includes(offers[0])) return state
  const next = edit(turn, offers[0])
  if (next === turn) return state
  return { ...state, threads: state.threads.map(t => t !== thread ? t :
    { ...thread, turns: thread.turns.map(a => a === turn ? next : a) }) }
}

export function reserveProject(state: ApplePrefs, origin: Origin, offer: AppleAction, at: number) {
  return update(state, origin, (turn, item) => {
    const old = turn.project
    if (item !== offer || (old && (old.id === origin.token ||
        !['loaded', 'cancelled', 'changed', 'expired'].includes(old.state)))) return turn
    return { ...turn, project: { id: origin.token, at, state: 'choosing' } }
  })
}

// Persist only local status, never the computer, path, draft or message ID.
// A draft is a preview. Only a receipt for the explicit send applies the card.
export function settleProject(state: ApplePrefs, origin: Origin, next: Exclude<Phase, 'choosing'>, now: number) {
  return update(state, origin, (turn, item) => {
    const old = turn.project
    if (!old || old.id !== origin.token || next === old.state) return turn
    if (old.state === 'checking') {
      if (next !== 'submitted' && next !== 'unknown') return turn
    } else if (old.state === 'choosing' || old.state === 'loaded') {
      if (!['loaded', 'checking', 'changed', 'expired', 'cancelled'].includes(next) ||
          (next === 'checking' && old.state !== 'loaded')) return turn
    } else return turn
    const elapsed = now - old.at
    const phase = elapsed >= 0 && elapsed < draftLifetime ? next :
      old.state === 'checking' || next === 'checking' ? 'unknown' : 'expired'
    return { ...turn, project: { ...old, state: phase },
      applied: phase === 'submitted' ? [...turn.applied, item] : turn.applied }
  })
}

// A resolved send() can mean an offline queue entry. Observe the existing
// journal or server transcript for this one message, without any write API.
export function watchProjectSend(
  mobile: Pick<Mobile, 'snapshot' | 'subscribe'>, target: DraftDispatch, at: number,
  notify: (result: 'submitted' | 'unknown') => void, now: () => number = Date.now,
) {
  let closed = false
  let detach: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (result: 'submitted' | 'unknown') => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    detach?.()
    notify(result)
  }
  const check = () => {
    if (closed) return
    const elapsed = now() - at
    if (elapsed < 0 || elapsed >= draftLifetime) return finish('unknown')
    const host = routesOf(mobile.snapshot()).find(h => h.key === target.hostId)
    if (!host || host.status === 'mismatch' || host.status === 'revoked' ||
        shortcutScope(host, target) !== target.scope) return finish('unknown')
    const { conversationId, messageId } = target
    const entry = host.deliveries.find(d => d.command === 'chat_send_message' &&
      d.conversationId === conversationId && d.messageId === messageId)
    if (entry?.state === 'rejected') return finish('unknown')
    if (entry?.state === 'accepted' ||
        host.chats[conversationId]?.messages.some(m => m.id === messageId && m.role === 'user'))
      finish('submitted')
  }
  check()
  if (!closed) {
    timer = setTimeout(() => finish('unknown'), Math.max(0, at + draftLifetime - now()))
    detach = mobile.subscribe(check)
  }
}
