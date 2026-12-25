import type { Document, PhoneView, Turn } from '../../modules/kivio-agent'
import { sameComposer } from './phoneDrafts'
import type { ArtReference } from './phoneArtState'

type Scope = Pick<PhoneView, 'id' | 'bot' | 'profile' | 'draftGroup'>
type View = Scope & { turns: readonly (Turn & { chatOnly?: boolean })[] }

// Like the composer drafts, the choice survives a React root replacement but
// is never a global device preference. A history marker cannot opt a user in.
export function createPhoneChatMode() {
  // Even two visits to Auto are distinct. A delayed confirmation from the
  // first visit must not authorize a request after switching away and back.
  let mode: { selected?: Scope } = {}
  let first: { scope: Scope } | undefined
  const listeners = new Set<() => void>()
  const choose = (scope?: Scope) => {
    first = undefined
    mode = { selected: scope && { id: scope.id, bot: scope.bot, profile: scope.profile, draftGroup: scope.draftGroup } }
    listeners.forEach((listener) => listener())
  }
  return {
    snapshot: () => mode,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    choose,
    // A blank composer has no ID until native start() allocates the first turn.
    // Bind only that transition, never an arbitrary existing history selection.
    starting(scope: Scope) {
      const { selected } = mode
      if (selected && !scope.id && sameComposer(selected, scope)) first = { scope: selected }
      const attempt = first
      return () => { if (first === attempt) first = undefined }
    },
    refresh(next: View) {
      const { selected } = mode
      if (!selected || sameComposer(selected, next)) return
      const bind = first?.scope === selected && !selected.id && !!next.id &&
        selected.profile === next.profile && selected.bot === next.bot &&
        next.turns.length === 1 && next.turns[0].chatOnly === true
      choose(bind ? next : undefined)
    },
  }
}

export const phoneChatMode = createPhoneChatMode()

/** Keep past answers readable without showing action buttons in chat-only mode. */
export function chatDisplayTurn(turn: Turn, chatOnly: boolean): Turn {
  if (!chatOnly || (!turn.action && !turn.retryTask)) return turn
  return { ...turn, action: undefined, retryTask: undefined }
}

type Activity = Pick<PhoneView, 'active' | 'researching' | 'revising' | 'queue' | 'guiding' | 'desktopPending'> & {
  device: Pick<PhoneView['device'], 'background'>
}

export function canSwitchChatMode(state: Activity) {
  return !(state.active || state.researching || state.revising || state.device.background ||
    state.queue?.length || state.guiding || state.desktopPending)
}

export function phoneStartRequest(chatOnly: boolean, message: string, endpoint: string | undefined,
  doc: Document | undefined, options: {
    deviceOnly: boolean
    clientTurn?: string
    voiceFrom?: number
    skill?: string
    ticket?: string
    artReference?: ArtReference
  }) {
  const text = { prompt: message.trim(), endpoint, document: doc?.text, file: doc?.name }
  if (options.artReference) {
    if (!text.prompt || chatOnly || options.deviceOnly || endpoint === 'device' || doc || options.ticket ||
        (options.skill && options.skill !== 'image-studio')) throw new Error('IMAGE_REFERENCE_CONFLICT')
    const { chat, id, staged, profile } = options.artReference
    return { ...text, ...options, artReference: { chat, id, staged, profile } }
  }
  if (chatOnly) {
    // A local diagnostics request must never become a message to an online model.
    if (options.deviceOnly) throw new Error('DEVICE_ONLY')
    return { ...text, chatOnly: true }
  }
  return { ...text, ...options }
}
