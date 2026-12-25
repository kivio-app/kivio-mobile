import type { Host } from '../core/types'
import type { Page } from './flow'
import type { ComposeTarget } from './newConversation'
import { parseQuickUrl, type QuickAction } from './quickAccess'

type Project = Extract<Page, { name: 'new' }>
type Receiver = Pick<Host, 'key' | 'environmentId' | 'hostKeyId' | 'status' | 'writable'>
type Discard = 'cancelled' | 'changed' | 'expired'
export type DraftDispatch = Pick<Project, 'hostId' | 'projectId' | 'setId'> & {
  kind: 'sending'; scope: string; conversationId: string; messageId: string
}
export type DraftListener = (event: { kind: Discard | 'loaded' } | DraftDispatch) => void
type Delivery = { id: number; text: string; at: number; deviceOnly: boolean; scope?: string; report?: DraftListener }
export const draftLifetime = 5 * 60_000

export function reuseShortcutDraft(current: Page | undefined, next: Page) {
  return (
    next.name === 'new' &&
    next.draftTicket !== undefined &&
    current?.name === 'new' &&
    current.hostId === next.hostId &&
    current.projectId === next.projectId &&
    current.setId === next.setId
  )
}

export function shortcutScope(host: Receiver, page: Pick<Project, 'projectId' | 'setId'>) {
  return JSON.stringify([host.key, host.environmentId, host.hostKeyId, page.projectId, page.setId])
}

// A late failure must not copy draft text or uploads to a replacement host.
export function draftAfterFailure(host: Host, target: Omit<DraftDispatch, 'kind'>) {
  if (host.status === 'mismatch' || host.status === 'revoked' || host.key !== target.hostId ||
      shortcutScope(host, target) !== target.scope) return 'changed'
  const { conversationId, messageId } = target
  const recorded = host.deliveries.some(d => d.command === 'chat_send_message' &&
    d.conversationId === conversationId && d.messageId === messageId) ||
    host.chats[conversationId]?.messages.some(m => m.id === messageId && m.role === 'user')
  return recorded ? 'observe' : 'restore'
}

// The editor alone holds the exact text that was filled or explicitly merged.
// A different message (including an existing, unmerged draft) cannot earn a receipt.
function reviewDraft(value: Delivery, report: DraftListener, now: () => number) {
  let expected: string | undefined
  let done = false
  function discard(kind: Discard = 'cancelled') {
    if (done) return
    done = true
    expected = undefined
    report({ kind })
  }
  function live() {
    const elapsed = now() - value.at
    if (elapsed < 0 || elapsed >= draftLifetime) discard('expired')
    return !done
  }
  return {
    id: value.id,
    scope: value.scope!,
    discard,
    loaded(text: string) {
      if (!live() || expected !== undefined) return
      if (text !== value.text && !text.endsWith('\n\n' + value.text)) return discard('changed')
      expected = text
      report({ kind: 'loaded' })
    },
    sending(text: string, target: Omit<DraftDispatch, 'kind'>) {
      if (!live()) return
      if (expected === undefined) return discard()
      if (target.scope !== value.scope || text !== expected) return discard('changed')
      done = true
      expected = undefined
      report({ ...target, kind: 'sending' })
    },
  }
}
export type DraftReview = ReturnType<typeof reviewDraft>

// A conflict banner owns an offer, not the user's existing draft. Only
// filling the composer or explicitly appending can transfer that ownership.
export function draftReviewSlot() {
  let offered: DraftReview | undefined
  let loaded: DraftReview | undefined
  const discard = (reason: Discard = 'cancelled') => {
    offered?.discard(reason)
    loaded?.discard(reason)
    offered = loaded = undefined
  }
  return {
    discard,
    current: () => loaded,
    reconcile(ticket: number | undefined, scope: string, available: boolean) {
      const prior = offered ?? loaded
      if (prior && (prior.id !== ticket || prior.scope !== scope || !available)) discard('changed')
    },
    offer(review?: DraftReview) {
      discard('changed')
      offered = review
    },
    load(review: DraftReview | undefined, text: string) {
      if (!review || offered !== review) return
      offered = undefined
      loaded = review
      review.loaded(text)
    },
    // Detach before navigation unmounts this composer. A failed local
    // preflight leaves no journal entry for a receipt watcher to observe.
    dispatch(review: DraftReview | undefined, text: string, target: Omit<DraftDispatch, 'kind'>) {
      if (!review || loaded !== review) return
      loaded = undefined
      return (outcome: 'unrecorded' | 'observe') => {
        if (outcome === 'unrecorded') review.discard()
        else review.sending(text, target)
      }
    },
  }
}

// A public URL never enters this function. Native Shortcuts supply the text
// in-process, and navigation receives only an expiring, single-use number.
export function createIntentDrafts(now: () => number = Date.now) {
  let ticket = 0
  let pending: Delivery | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  function clear(reason: Discard | null = 'cancelled') {
    const report = pending?.report
    pending = undefined
    clearTimeout(expiry)
    expiry = undefined
    if (reason) report?.({ kind: reason })
  }
  function live(id: number) {
    if (!pending || pending.id !== id) return
    const age = now() - pending.at
    if (age < 0 || age >= draftLifetime) {
      clear('expired')
      return
    }
    return pending
  }
  return {
    clear,
    cancel(id: number) {
      if (live(id)?.report) clear()
    },
    open(raw: unknown, report?: DraftListener): { quick: QuickAction; draftTicket?: number } | undefined {
      if (!raw || typeof raw !== 'object') return
      const { action, draft } = raw as { action: unknown; draft?: unknown }
      if (typeof action !== 'string') return
      if (report && (action !== 'new' || draft === undefined)) return
      // The authenticated phone intent uses the existing draft route, but its
      // ticket cannot bind to a remembered computer, even if it is writable.
      const deviceOnly = action === 'device'
      if (deviceOnly && (draft === undefined || Object.keys(raw).length !== 2)) return
      const quick = deviceOnly ? 'new' : parseQuickUrl('kiviomobile://quick/' + action, false)
      if (!quick) return
      if (draft === undefined) {
        clear()
        return { quick }
      }
      if (
        quick !== 'new' ||
        typeof draft !== 'string' ||
        !draft.trim() ||
        draft.length > 12000 ||
        draft.includes('\0')
      )
        return
      clear()
      pending = { id: ++ticket, at: now(), text: draft.trim(), deviceOnly, report }
      expiry = setTimeout(() => clear('expired'), draftLifetime)
      return { quick, draftTicket: ticket }
    },
    pending(id: number) {
      const item = live(id)
      return !!item && !item.scope
    },
    takeForDevice(id: number) {
      const value = live(id)
      if (!value || value.scope || value.report) return
      clear()
      return value.text
    },
    bind(id: number, host: Receiver, page: Project) {
      const value = live(id)
      if (
        !value ||
        value.deviceOnly ||
        value.scope ||
        page.hostId !== host.key ||
        !host.writable ||
        host.status !== 'online' ||
        !!page.projectId === !!page.setId
      )
        return false
      value.scope = shortcutScope(host, page)
      return true
    },
    take(id: number, host: Receiver, page: Pick<Project, 'projectId' | 'setId'>, track?: (review: DraftReview) => void) {
      const value = live(id)
      if (!value || value.deviceOnly) return
      if (host.status !== 'online' || !host.writable || value.scope !== shortcutScope(host, page) ||
          (value.report && !track)) {
        clear('changed')
        return
      }
      clear(null)
      if (value.report) track?.(reviewDraft(value, value.report, now))
      return value.text
    },
  }
}

// A recent thread alone isn't permission to put dictated text on another
// machine. With no remembered destination, keep the text on this device.
export function shortcutReceiver<T extends Receiver & { directoryReady?: boolean }>(
  hosts: readonly T[],
  remembered: ComposeTarget | undefined,
  page?: Page,
) {
  if (
    !remembered ||
    page?.name !== 'new' ||
    page.hostId !== remembered.hostId ||
    page.projectId !== remembered.projectId ||
    page.setId !== remembered.setId ||
    !!page.projectId === !!page.setId
  )
    return
  return hosts.find(
    (h) =>
      h.key === page.hostId &&
      h.environmentId === remembered.environmentId &&
      h.status === 'online' &&
      h.directoryReady !== false &&
      h.writable,
  )
}

// Only an authenticated in-process App Intent can issue this one-use ticket.
// Do not add voice to the public URL destination table.
export function createVoiceLaunch(now = Date.now) {
  let serial = 0
  let foreground: ((ticket: number) => void) | undefined
  let live: { id: number; at: number } | undefined
  return {
    open(raw: unknown) {
      if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 1 ||
        !('action' in raw) || raw.action !== 'voice') return
      live = { id: ++serial, at: now() }
      return { voiceTicket: live.id }
    },
    subscribe(onLaunch: (ticket: number) => void) {
      foreground = onLaunch
      return () => { if (foreground === onLaunch) foreground = undefined }
    },
    deliver(id: number) {
      if (!foreground || id !== live?.id) return false
      foreground(id)
      return true
    },
    take(id: number) {
      if (!live || live.id !== id) return false
      const age = now() - live.at
      live = undefined
      return age >= 0 && age < 12000
    },
  }
}
export const voiceLaunch = createVoiceLaunch()
export const intentDrafts = createIntentDrafts()

export function appendShortcutText(current: string, incoming: string) {
  const next = current.trim() ? current + '\n\n' + incoming : incoming
  return next.length <= 12000 ? next : undefined
}
