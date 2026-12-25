import { ModelIssue } from './modelIssue'

/** A mobile follow-up contains only the user's text. A photo, key or previous
 * tool action must never become part of an automatically sent follow-up. */
export type AppleLine = {
  id: string
  text: string
  route: string
  priority?: boolean
  held?: boolean
  cycle?: number
}

export function followUpRoute(thread: string, scope: string, approval: string, lightPlanner = '') {
  return JSON.stringify([thread, scope, approval, lightPlanner])
}

// One per unsaved request. The native actor has a single active operation.
// Wait for its cancellation acknowledgement before issuing a replacement,
// without waiting for an obsolete provider to finish generating a response.
export class AppleSteering {
  private receive?: () => boolean
  constructor(private readonly cancel: () => Promise<unknown>) {}

  guide() {
    return this.receive?.() ?? false
  }

  async wait<T>(request: () => Promise<T>, integrate: () => boolean) {
    let wake!: () => void
    const edited = new Promise<undefined>((resolve) => { wake = () => resolve(undefined) })
    let closing: Promise<unknown> | undefined
    const receive = () => {
      if (!integrate()) return false
      if (!closing) {
        // Several edits can arrive during the same native cancellation.
        // Incorporate each one but send only one stop for this operation.
        closing = this.cancel().catch(() => undefined)
        wake()
      }
      return true
    }
    this.receive = receive
    try {
      // Observe late rejections too. A superseded request cannot offer a
      // card, report a failure, or switch to a fallback model.
      const reply = request().then((value) => ({ value }), (error: unknown) => ({ error }))
      const settled = await Promise.race([reply, edited])
      if (closing) {
        await closing
        return
      }
      if (settled && 'error' in settled) throw settled.error
      return settled
    } finally {
      if (this.receive === receive) this.receive = undefined
    }
  }
}

// Only cross a model boundary with the current request. A correction can
// arrive while the selector is failing, or while a second model is answering.
// Neither case should dispatch the obsolete request or show its action cards.
export async function appleModelStep<T>(
  invoke: () => Promise<T>,
  current: () => boolean,
  integrate: () => boolean,
  fallback?: () => Promise<T>,
  steering?: AppleSteering,
): Promise<{ again: true } | { again: false; value: T; usedFallback: boolean } | undefined> {
  for (const usedFallback of [false, true]) {
    const request = usedFallback ? fallback : invoke
    if (!current() || !request) return
    let value: T
    try {
      if (steering) {
        const response = await steering.wait(request, () => current() && integrate())
        if (!current()) return
        if (!response) return { again: true }
        value = response.value
      } else value = await request()
    } catch (error) {
      if (!current()) return
      if (error instanceof ModelIssue && error.code === 'cancelled') throw error
      if (integrate()) return { again: true }
      if (!fallback || usedFallback) throw error
      continue
    }
    if (!current()) return
    if (integrate()) return { again: true }
    return { again: false, value, usedFallback }
  }
}

/** In-memory by design. The pending list does not replay after a cold launch. */
export class AppleFollowUps {
  private serial = 0
  private cycle = 0

  /** A separately submitted turn cannot release text left over from a stopped turn. */
  begin(automatic: boolean) {
    this.armed = undefined
    if (!automatic) {
      this.cycle++
      if (this.rows.some((row) => row.priority))
        this.rows = this.rows.map((row) => ({ ...row, priority: false }))
    }
  }
  private rows: AppleLine[] = []
  private armed?: string

  get lines() {
    return this.rows
  }

  offer(route: string, body: string, priority = false) {
    const text = body.trim()
    if (
      !text ||
      text.length > 12000 ||
      this.rows.length >= 12 ||
      this.rows.reduce((total, line) => total + line.text.length, text.length) > 48000
    )
      return false
    const line = { id: String(++this.serial), route, text, priority, cycle: this.cycle }
    this.rows = priority ? this.afterGuidance(line) : [...this.rows, line]
    return true
  }

  private afterGuidance(line: AppleLine) {
    // Guidance must remain a contiguous prefix for integrate(). A held draft
    // blocks automatic delivery of queued questions, never an in-flight edit.
    return [...this.rows.filter((v) => v.priority), line, ...this.rows.filter((v) => !v.priority)]
  }

  promote(id: string, route: string) {
    const item = this.rows.find((v) => v.id === id)
    if (!item || item.route !== route || item.held || item.priority) return false
    this.rows = this.rows.filter((v) => v !== item)
    this.rows = this.afterGuidance({ ...item, priority: true, cycle: this.cycle })
    return true
  }

  remove(id: string) {
    const row = this.rows.find((v) => v.id === id)
    if (row) this.rows = this.rows.filter((v) => v !== row)
    return row
  }

  retainDraft(route: string, text: string) {
    if (!text.trim()) return
    // Never discard a freshly typed draft after a failure, even if the queue was full.
    this.rows = this.afterGuidance({ id: String(++this.serial), route, text, held: true })
  }

  // Siri and Shortcuts can deliver text while the editor belongs to another
  // operation. Never replace a draft, attach to a file or auto-submit it.
  receiveDraft(route: string, text: string, occupied: boolean) {
    if (!occupied && !this.rows.length) return text
    this.retainDraft(route, text)
    this.pause()
    return undefined
  }

  clear() {
    this.rows = []
    this.pause()
  }

  pause() {
    this.armed = undefined
  }

  /** A single successful, action-free turn gives one permission to advance. */
  finish(route: string, canContinue: boolean) {
    this.armed = canContinue && this.rows.length ? route : undefined
  }

  next(route: string, available: boolean) {
    const first = this.rows[0]
    const ready =
      available && this.armed === route && first?.route === route && first.cycle === this.cycle && !first.held
    this.pause()
    return ready ? first : undefined
  }

  /** Fold guidance into the unsaved request only before any action is applied.
   * If it doesn't fit, leave it intact as the next, separate message. */
  integrate(route: string, original: string) {
    return this.integrateChange(route, original)?.draft
  }

  // Preserve actual submission boundaries. A single message may itself
  // contain several paragraphs, quotes or text copied from a draft.
  integrateChange(route: string, original: string) {
    const parts = [original.trim()]
    let count = 0
    let length = parts[0].length
    for (const item of this.rows) {
      if (
        !item.priority ||
        item.held ||
        item.cycle !== this.cycle ||
        item.route !== route ||
        length + 2 + item.text.length > 12000
      )
        break
      parts.push(item.text)
      length += 2 + item.text.length
      count++
    }
    if (!count) return
    this.rows = this.rows.slice(count)
    return { draft: parts.join('\n\n'), previous: parts.slice(0, -1).join('\n\n'), request: parts[parts.length - 1] }
  }
}
