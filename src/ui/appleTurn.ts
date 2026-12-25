import type { AppleAction, AppleAnswer, AppleMode } from './appleTask'
import type { PhoneSkill, ToolEvent, ReplyPerformance } from '../../modules/kivio-agent'
import type { AppleProfile } from '../system'
import { bytes, memoryExcerpt, relatedExchange } from './appleContext'

export type AppleSource = { label: string; body: string; image: boolean }
export type AppleDictation = { route: string; kind: 'voice' | 'mixed' }

// The marker lives only with the current editor. It cannot cross an account,
// a shortcut draft, a model change, or a correction that arrived afterwards.
export function appleSpeechOrigin(
  mark: AppleDictation | undefined, route: string, editor: string, question: string,
) {
  return mark?.route === route && editor === question && question.trim() ? mark.kind : undefined
}
export type AppleTurn = {
  project?: import('./appleProjectReceipt').ProjectReceipt
  localRuns?: Record<string,{id:string; state:'running'|'unknown'}>
  shortcut?: import('./appleShortcut').ShortcutReceipt
  id: number
  question: string
  /** Last structured edit of an interrupted request. The full draft stays visible. */
  currentRequest?: string
  imported?:boolean
  attachment?: string
  privateResult?: boolean
  reply: AppleAnswer
  scope: string
  applied: AppleAction[]
  activity?:ToolEvent[]
  duration?:number
  performance?:ReplyPerformance
  skill?:Pick<PhoneSkill, "id"|"name">
  marked?:number[]
  metrics?:Record<string,[number,number]>
  servings?:number
  chartIndex?:number
  chartTable?:boolean
  chartBase?:number
  toolsExpanded?:boolean
  toolDetails?:number[]
  procedure?:string[]
  /** Keep manual skill creation available after the user clears or disables habits. */
  habitExcluded?: true
}

export function appleRequest(turn: AppleTurn) {
  const edit = turn.currentRequest
  return typeof edit === 'string' && edit.trim() && turn.question.endsWith('\n\n' + edit) ? edit : turn.question
}

// A short preview can quote the original phone number, message or shortcut
// input even after the structured action has been removed. Treat the entire
// pair as local in future turns, including passive copies in a branch.
export function privateAppleTurn(turn: AppleTurn) {
  const privateAction = (v: AppleAction) =>
    !v || !['event', 'reminder', 'map', 'project'].includes(v.kind)
  return !!turn.privateResult || turn.attachment != null || !!turn.shortcut || !!turn.project || !!Object.keys(turn.localRuns ?? {}).length ||
    !Array.isArray(turn.reply?.actions) || !Array.isArray(turn.applied) ||
    turn.reply.actions.some(privateAction) || turn.applied.some(privateAction)
}

// A contiguous run from this exact thread only. A result, import or model
// change ends retrieval, even if an older exchange matches the new question.
function earlierContext(history: readonly AppleTurn[], last: AppleTurn, request: string) {
  const ordinary = (row: AppleTurn) => row.scope === last.scope && !row.imported && !privateAppleTurn(row) &&
    !row.reply.actions.length && !row.applied.length && !row.activity?.length && !row.procedure?.length &&
    typeof row.question === 'string' && typeof row.reply.text === 'string'
  if (history[history.length - 1] !== last || !ordinary(last)) return
  const recent: AppleTurn[] = []
  for (let i = history.length - 2; i >= 0 && recent.length < 12; i--) {
    const row = history[i]
    if (!ordinary(row)) break
    recent.unshift(row)
  }
  if (!recent.length) return
  const descriptions = recent.map((row) => appleRequest(row) + '\n' + row.reply.text)
  const match = relatedExchange(request, descriptions)
  // Include the response immediately after a match, which may update it
  // without repeating the name. For a pronoun, retain one adjacent pair.
  // If a correction repeats the topic it can be the strongest (and last)
  // match itself. Keep its matching predecessor in the spare second slot.
  const previousMatch = match > 0 && match === recent.length - 1 &&
    relatedExchange(request, [descriptions[match - 1]]) === 0
  const start = previousMatch ? match - 1 : match
  const chosen = match < 0 ? recent.slice(-1) : recent.slice(start, start + 2)
  const rows = chosen.map((row) => {
    const question = memoryExcerpt(appleRequest(row), 240, request)
    const answer = memoryExcerpt(row.reply.text, 360, request)
    return { request: question, answer, ...(question !== appleRequest(row) || answer !== row.reply.text ? { excerpt: true } : {}) }
  })
  return { rows, matched: match >= 0 }
}

export function modelScope(profile: AppleProfile) {
  if (profile.enabled !== 'yes') return 'device'
  const keys = [profile.base, profile.model, profile.decision]
  // Upgraded single-profile histories keep their previous scope.
  if (
    profile.chatId &&
    (!profile.chatId.startsWith('legacy-') || (profile.decisionId && !profile.decisionId.startsWith('legacy-')))
  ) {
    keys.push(profile.chatId, profile.decisionId)
  }
  return JSON.stringify(keys)
}

// Never silently resend a document. The previous preview is only used for
// conversational corrections on the same model. Each operation still needs a tap.
export function prepareAppleTurn(
  raw: string,
  source: AppleSource | undefined,
  scope: string,
  last?: AppleTurn,
  history: readonly AppleTurn[] = [],
): { input: string; mode: AppleMode; excerpt?: boolean } | undefined {
  const request = raw.trim()
  if (!request && !source) return
  if (source && !request) {
    const input = source.body.trim()
    return input && input.length <= 12000 ? { input, mode: 'summary' } : undefined
  }
  if (request.length > 12000) return
  const input = source ? JSON.stringify({ request, document: source.body }) : request
  if (input.length > 12000) return
  if (!source && last && last.scope === scope && !privateAppleTurn(last) &&
      typeof last.question === 'string' && typeof last.reply.text === 'string') {
    const previous = {
      request: appleRequest(last),
      answer: last.reply.text,
      proposed: last.reply.actions,
      saved: last.applied,
    }
    const limit = Math.min(12000, request.length + 4200)
    const selected = earlierContext(history, last, request)
    const earlier = selected?.rows ?? []
    const context = JSON.stringify({ previous, request })
    if (earlier.length) {
      const extended = JSON.stringify({ earlier, previous, request })
      if (extended.length <= limit)
        return { input: extended, mode: 'plan', ...(earlier.some(pair => pair.excerpt) ? { excerpt: true } : {}) }
    }
    // Keep the matched exchange and its adjacent correction together. An
    // unrelated fallback pair must never displace an intact previous turn.
    const intact = context.length <= limit
    if (intact && !selected?.matched) return { input: context, mode: 'plan' }
    // Never clip an action or its receipt.
    const envelope = JSON.stringify({ previous: { ...previous, request: '', answer: '', excerpt: true }, request })
    const recent = earlier.length && JSON.stringify({ earlier }).length < (limit - envelope.length) / 2
      ? { earlier } : {}
    if (intact && !('earlier' in recent)) return { input: context, mode: 'plan' }
    const encode = (prior: string, answer: string) =>
      JSON.stringify({ ...recent, previous: { ...previous, request: prior, answer, excerpt: true }, request })
    const questionSize = bytes(previous.request), answerSize = bytes(previous.answer)
    // JSON escaping can expand control characters. Recheck the serialized
    // envelope, keeping the entire current request even on the last attempt.
    for (let room = limit - encode('', '').length; room >= 192; room = Math.floor(room / 2)) {
      const forQuestion = Math.min(questionSize, Math.max(Math.floor(room / 3), room - answerSize))
      const forAnswer = room - forQuestion
      const excerpt = encode(
        questionSize <= forQuestion ? previous.request : memoryExcerpt(previous.request, forQuestion, request),
        answerSize <= forAnswer ? previous.answer : memoryExcerpt(previous.answer, forAnswer, request),
      )
      if (excerpt.length <= limit) return { input: excerpt, mode: 'plan', excerpt: true }
    }
    if (intact) return { input: context, mode: 'plan' }
  }
  return { input, mode: 'plan' }
}

// The cancelled proposal is never a tool result, a new command or a source
// of permission. Keep unchanged detail for edits such as "move it to 4".
export function prepareAppleChange(
  change: { previous: string; request: string },
  scope: string,
  last?: AppleTurn,
  history: readonly AppleTurn[] = [],
) {
  const request = change.request.trim()
  const base = prepareAppleTurn(request, undefined, scope, last, history)
  if (!base) return
  // Only parse JSON assembled by prepareAppleTurn. A user's literal JSON
  // is still one ordinary request, even if it looks like an envelope.
  const context = base.input === request ? {} : JSON.parse(base.input)
  const limit = Math.min(12000, request.length + 4200)
  for (const prior of [context, {}]) {
    for (let budget = 4000; budget >= 125; budget = Math.floor(budget / 2)) {
      const interrupted = bytes(change.previous) <= budget ? change.previous
        : memoryExcerpt(change.previous, budget, request)
      const excerpt = !!base.excerpt || interrupted !== change.previous || (prior !== context && base.input !== request)
      const input = JSON.stringify({ ...prior, interrupted, ...(excerpt ? { excerpt: true } : {}), request })
      if (input.length <= limit) return { input, mode: 'plan' as const, excerpt }
    }
  }
  return { input: request, mode: 'plan' as const, excerpt: true }
}

// Called only with the output of prepareAppleChange, never with a saved
// transcript. Keep the latest instruction intact, even if it is itself JSON.
export function localChangeInput(input: string, request: string) {
  if (input === request) return request
  try {
    const { request: latest, interrupted, ...earlier } = JSON.parse(input)
    if (latest !== request || typeof interrupted !== 'string') return request
    const reference = Object.keys(earlier).length ? { ...earlier, interrupted } : interrupted
    const value = 'Earlier, cancelled: ' + JSON.stringify(reference) + '\nCurrent request:\n' + request
    return value.length <= 12000 ? value : input
  } catch {
    return request
  }
}

export function canSpeakToModel(
  active: boolean,
  known: boolean,
  text: string,
  source: AppleSource | undefined,
) {
  // A voice command may be sent directly only if nothing was already in the
  // composer. Picked files and incoming drafts always require explicit send.
  return active && known && !source && !text.trim()
}
