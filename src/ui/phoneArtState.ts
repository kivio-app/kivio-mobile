import type { ArtImage, PhoneArt, PhoneView } from '../../modules/kivio-agent'

const artSizes = ['1024x1024', '1024x1536', '1536x1024'] as const
const artPromptLimit = 4000
export type ArtOperation = 'pick' | 'discard' | 'save' | 'share' | 'confirm' | 'decline' | 'read'
export type ArtResponse = { status: 'ok' | 'cancelled' | 'failed' | 'stale' | 'busy' | 'unavailable'; image?: ArtImage }
type ArtState = Pick<PhoneView, 'id' | 'artModels' | 'prefs' | 'readonly' | 'active' | 'skills'>

// Keep a missing legacy method and synchronous bridge errors inside the
// same async boundary as a native rejection, including best-effort cleanup.
export async function callArt(bridge: { art?(op: string, raw: string): Promise<string> } | null,
  op: ArtOperation, args: object) {
  if (typeof bridge?.art !== 'function') return '{"status":"unavailable"}'
  return bridge.art(op, JSON.stringify(args))
}

export function artTokens(usage: PhoneArt['usage']) {
  return usage?.total_tokens ??
    (usage?.input_tokens ?? usage?.prompt_tokens ?? 0) + (usage?.output_tokens ?? usage?.completion_tokens ?? 0)
}

// Never make the image view load a remote URL from a model response.
export function localImage(image?: ArtImage): image is ArtImage {
  return !!image && typeof image.id === 'string' && !!image.id.trim() &&
    typeof image.uri === 'string' && /^(file:\/\/\/|content:\/\/)\S/.test(image.uri) &&
    Number.isSafeInteger(image.width) && image.width > 0 &&
    Number.isSafeInteger(image.height) && image.height > 0
}

export function readArtResponse(raw: string): ArtResponse {
  try {
    const { status, image } = JSON.parse(raw)
    if (!['ok', 'cancelled', 'failed', 'stale', 'busy', 'unavailable'].includes(status)) return { status: 'failed' }
    if (status === 'ok' && localImage(image)) return { status, image }
    return { status }
  } catch {
    return { status: 'failed' }
  }
}

export function imageProfile(state: ArtState) {
  const id = state.prefs.imageProfile
  return id ? state.artModels?.find(item => item.id === id) : undefined
}

// These primitives are the complete set of chat-wide inputs to an image
// card. Neither the conversation nor unrelated settings invalidate it.
export function artCardState(state: ArtState & Partial<Pick<PhoneView, 'turns'>>) {
  const selected = imageProfile(state)
  return {
    id: state.id, active: state.active, readonly: state.readonly,
    profileId: selected?.id, model: selected?.model, provider: selected?.name,
    disabled: !!state.skills?.disabled.includes('image-studio'),
    latestReviewing: state.turns?.at(-1)?.art?.status === 'review',
  }
}
export type ArtCardState = ReturnType<typeof artCardState>

// OCR stays inert until the user reviews and attaches it.
export function artTextPreview(raw: string, name: string) {
  try {
    const reply = JSON.parse(raw)
    if (reply.status === 'ok' && typeof reply.text === 'string' && reply.text.trim() &&
        reply.text.length <= 8000 && !reply.text.includes('\0'))
      return { name, text: reply.text }
  } catch {}
}

function validPrompt(value: unknown): value is string {
  // Match ArtPlan.description, including prompts made of pictographs.
  return typeof value === 'string' && value.length <= artPromptLimit && !value.includes('\0') &&
    /[\p{L}\p{Nd}\p{So}]/u.test(value)
}

// Two variations use one provider request. Only explicitly distinct prompts
// may authorize two requests under a single review ticket.
export function artPlanKind({ prompt, secondPrompt, count }: Pick<PhoneArt, 'prompt' | 'secondPrompt' | 'count'>) {
  if (!validPrompt(prompt) || (count !== 1 && count !== 2)) return
  if (secondPrompt === undefined) return count === 1 ? 'single' : 'variants'
  if (count === 2 && validPrompt(secondPrompt) && secondPrompt.trim() !== prompt.trim()) return 'separate'
}

export function artResultImage(art: PhoneArt | undefined, id: string) {
  if (!art || (art.status !== 'done' && art.status !== 'partial')) return
  const image = art.status === 'partial' ? art.images?.[0] : art.images?.find(item => item.id === id)
  return localImage(image) && image.id === id ? image : undefined
}

export function artReview(view: ArtState | ArtCardState, art: PhoneArt, latest: boolean) {
  const state = 'prefs' in view ? artCardState(view) : view
  if (!state.id || state.readonly || !latest || art.status !== 'review' || !art.ticket?.trim()) return undefined
  const valid = !!state.profileId && state.profileId === art.profile && state.model === art.model && state.provider === art.provider && !!art.model && !!art.provider &&
    !!artPlanKind(art) && art.images === undefined && artSizes.some(size => size === art.size) &&
    (!art.reference || localImage(art.reference))
  return { request: { chat: state.id, ticket: art.ticket },
    canConfirm: valid && !state.active && !state.disabled }
}

/** A single rendered ticket cannot be pressed twice, including during a failed refresh. */
export function artDecisionGate() {
  let held = false
  return {
    claim() {
      if (held) return false
      held = true
      return true
    },
    settle(status: ArtResponse['status']) {
      held = status !== 'busy' && status !== 'unavailable'
      return held
    },
  }
}

type Composer = ArtState & Pick<PhoneView, 'turns' | 'endpoint' | 'profile' | 'bot' | 'draftGroup' | 'queueAnchor'>
export type ArtSelection = { image: ArtImage; staged: boolean; scope: string }
export type ArtReference = { chat: string; id: string; staged: boolean; profile: string }

export function artScope(view: Composer) {
  const model = imageProfile(view)
  return JSON.stringify([view.id, view.bot, view.draftGroup, view.profile, view.endpoint, view.skills?.scope,
    view.queueAnchor, model?.id, model?.name, model?.model])
}

export function referenceIssue(view: Composer) {
  if (!imageProfile(view)) return 'model'
  if (!view.skills || view.skills.disabled.includes('image-studio')) return 'skill'
  if (view.endpoint === 'device') return 'offline'
  if (view.turns.at(-1)?.art?.status === 'review') return 'review'
  if (view.readonly || view.active) return 'busy'
}

// A staged file belongs to the picker. A previous result must still be in
// this exact conversation. Neither path is ever included in a start request.
export function artReference(view: Composer, selection: ArtSelection): ArtReference | undefined {
  const { image, staged, scope } = selection
  if (scope !== artScope(view) || referenceIssue(view) || !localImage(image)) return
  if (!staged && (!view.id || !view.turns.some(turn => artResultImage(turn.art, image.id)?.uri === image.uri))) return
  return { chat: view.id || '', id: image.id, staged, profile: view.prefs.imageProfile }
}

// Only the visible composer can pass ownership of a staged image to start().
// Replacement, unmount and a late rejection must not delete an accepted file.
export function createArtSelection(discard: (id: string) => void) {
  let selected: ArtSelection | undefined
  let transferring: ArtSelection | undefined
  const listeners = new Set<() => void>()
  function replace(next?: ArtSelection) {
    const old = selected
    if (old === next) return
    selected = next
    if (old?.staged && old !== transferring && old.image.id !== next?.image.id) discard(old.image.id)
    listeners.forEach(fn => fn())
  }
  return {
    snapshot: () => selected,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    replace,
    remove(expected: ArtSelection) {
      if (selected === expected) replace()
    },
    begin(expected: ArtSelection) {
      if (transferring || selected !== expected) return
      transferring = expected
      let settled = false
      return (accepted: boolean) => {
        if (settled || transferring !== expected) return
        settled = true
        if (selected === expected) {
          if (accepted) replace()
        } else if (!accepted && expected.staged) discard(expected.image.id)
        transferring = undefined
      }
    },
  }
}
