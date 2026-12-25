import { requireNativeModule } from 'expo-modules-core'
import { AppState, DeviceEventEmitter, PermissionsAndroid, Platform } from 'react-native'
import { digestStringAsync, CryptoDigestAlgorithm } from 'expo-crypto'
import { getLocales } from 'expo-localization'
import { transport, resolvePush } from '../../modules/kivio-transport'
import type { State } from '../core/types'
import type { Target } from '../ui/flow'
import { stage } from '../stage'
import { buildActivitySnapshot, runningChatPhaseSignature, shortcutSyncTime } from './activityModel'

export type ShortcutAction =
  | 'commandPalette'
  | 'newConversation'
  | 'toggleSidebar'
  | 'submit'
  | 'escape'
  | 'tab:Home'
  | 'tab:Workspace'
  | 'tab:Bots'
  | 'tab:Tasks'
  | 'tab:Settings'

export type PastedImageAsset = {
  uri: string
  name: string
  mimeType: string
  size?: number
}

export type ImagePasteEvent = {
  files?: PastedImageAsset[]
  error?: 'SIZE' | 'UNREADABLE'
}

type Status = 'available' | 'denied' | 'granted' | 'unsupported'
const native = requireNativeModule<{
  returnScheme?: string
  schedule?(op: string, payload: string): Promise<string>
  takeAppIntent?(): Promise<{ action?: string; draft?: string; id?: string }>
  deviceDocument?(uri: string): Promise<string>
  phoneModelInfo?(): Promise<AppleProfile>
  phoneModelList?(info: AppleList): Promise<string>
  phoneModelSave?(info: AppleConfig): Promise<AppleProfile>
  phoneModelUse?(online: boolean): Promise<AppleProfile>
  phoneModelRemove?(): Promise<void>
  projectBrief?(text:string,expected:AppleProfile):Promise<string>
  starterPrompts?(text: string, expected: AppleProfile): Promise<string>
  reviewSkill?(text: string, expected: AppleProfile): Promise<string>
  phoneModelRun?(text: string, system: string, decision: boolean, expected: AppleRun): Promise<string>
  devicePlan?(text: string, system: string): Promise<string>
  deviceMaterialPlan?(text: string, system: string): Promise<string>
  cancelPhoneModel?(): Promise<void>
  localActionAvailability?(): Promise<{reminders:boolean;messages:boolean}>
  addDeviceReminder?(title:string,due:number):Promise<string>
  reviewMessageDraft?(phone:string,text:string):Promise<string>
  reviewCalendarEvent?(title: string, location: string, start: number, end: number): Promise<boolean>
  deviceModel?(): Promise<string>
  deviceOCR?(uri: string): Promise<string>
  deviceText?(text: string, mode: string): Promise<string>
  haptic?(confirm: boolean): Promise<void>
  addListener?(
    name: 'commandPalette' | 'shortcut' | 'imagePaste' | 'intentReady',
    listener: (payload?: Record<string, unknown>) => void,
  ): { remove(): void }
  setImagePasteEnabled?(enabled: boolean): Promise<void>
  navigationAppearance(dark: boolean, followSystem?: boolean): Promise<void>
  dictation(): Promise<string>
  cancelDictation(): Promise<void>
  enable(on: boolean): Promise<void>
  notificationState(): Promise<Status>
  publish(label: string, time: string, route: string, active: boolean, payloadJson?: string): Promise<void>
}>('KivioSystem')
export type AppleProfile = {
  support: 'rust' | 'unavailable'
  planningMode?: 'v2'
  catalog?: string
  revision?: string
  edited?: string
  chatId?: string
  decisionId?: string
  lightId?: string
  lightBase?: string
  enabled?: 'yes' | 'no'
  base?: string
  model?: string
  decision?: string
  levels?: string
  light?: string
  lightLevels?: string
  lightOff?: 'yes' | 'no'
  effort?: string
  nested?: 'yes' | 'no'
}
type AppleRun = AppleProfile & { operation: 'text' | 'choice' }
export type AppleConfig = { revision: string } & (
  | { action: 'chat' | 'decision' | 'light'; id: string }
  | { action: 'group'; group: string; base: string; key: string; name: string; entries: string }
  | { action: 'remove'; group: string }
)

type AppleList = { revision: string; base: string; key: string; group: string }

// Do not echo unrelated provider URLs and model catalogs across the native
// bridge on every token-generating request.
function appleExpected<T extends AppleProfile>({ catalog, edited, ...expected }: T) {
  return expected
}

export const appleDevice = {
  returnScheme: native.returnScheme === 'kiviolocal' ? 'kiviolocal' : 'kiviomobile',
  schedule: async (op: string, body: string) => {
    if (!native.schedule) throw new Error('Schedules unavailable')
    return native.schedule(op, body)
  },
  profile: async (): Promise<AppleProfile> => (await native.phoneModelInfo?.()) ?? { support: 'unavailable' },
  list: async (info: AppleList) => native.phoneModelList?.(info),
  save: async (info: AppleConfig) => native.phoneModelSave?.(info),
  use: async (online: boolean) => native.phoneModelUse?.(online),
  remove: async () => native.phoneModelRemove?.(),
  projectBrief: async (text:string,expected:AppleProfile) => native.projectBrief?.(text,appleExpected(expected)),
  starterPrompts: async (text: string, expected: AppleProfile) => native.starterPrompts?.(text, appleExpected(expected)),
  reviewSkill: async (text: string, expected: AppleProfile) => native.reviewSkill?.(text, appleExpected(expected)),
  online: async (text: string, system: string, decision: boolean, expected: AppleRun) =>
    native.phoneModelRun?.(text, system, decision, appleExpected(expected)),
  plan: async (text: string, system: string, material = false) => material && native.deviceMaterialPlan
    ? native.deviceMaterialPlan(text, system)
    : native.devicePlan?.(text, system),
  cancel: async () => native.cancelPhoneModel?.(),
  document: async (uri: string) => native.deviceDocument?.(uri),
  localActions: async () => (await native.localActionAvailability?.()) ?? {messages:false,reminders:false},
  addReminder: async (title:string,due:number) => (await native.addDeviceReminder?.(title,due)) ?? 'unavailable',
  composeMessage: async (phone:string,text:string) => (await native.reviewMessageDraft?.(phone,text)) ?? 'unavailable',
  calendar: async (title: string, location: string, start: number, end: number) =>
    native.reviewCalendarEvent?.(title, location, start, end),
  state: async () => (await native.deviceModel?.()) || 'unsupported',
  recognize: async (uri: string) => native.deviceOCR?.(uri),
  process: async (text: string, mode: string) => native.deviceText?.(text, mode),
}

// App Intents may arrive before React mounts, while Siri is in front, or while
// the app is already active. Both paths drain the same single-use native item.
export function observeAppIntent(receive: (item: unknown) => void) {
  if (Platform.OS !== 'ios' || !native.takeAppIntent) return
  let live = true,
    reading = false,
    again = false
  const drain = async () => {
    if (!live || AppState.currentState !== 'active') return
    if (reading) {
      again = true
      return
    }
    reading = true
    try {
      do {
        again = false
        const input = await native.takeAppIntent?.().catch(() => undefined)
        if (live && input?.action) {
          receive(input)
          if (input.action === 'schedule') again = true
        }
      } while (live && again && AppState.currentState === 'active')
    } finally {
      reading = false
    }
  }
  const signal = native.addListener?.('intentReady', () => {
    void drain()
  })
  const foreground = AppState.addEventListener('change', (s) => {
    if (s === 'active') void drain()
  })
  void drain()
  return () => {
    live = false
    signal?.remove()
    foreground.remove()
  }
}

export function haptic(kind: 'select' | 'confirm') {
  if (AppState.currentState === 'active') void native.haptic?.(kind === 'confirm').catch(() => {})
}
const shortcutListeners = new Map<ShortcutAction, Set<() => void>>()
const escapeStack: Array<() => void> = []
let shortcutSub: { remove(): void } | undefined

function dispatchShortcut(action: string | undefined) {
  if (!action || AppState.currentState !== 'active') return
  if (action === 'escape') {
    escapeStack.at(-1)?.()
    return
  }
  const set = shortcutListeners.get(action as ShortcutAction)
  if (!set) return
  for (const listener of [...set]) listener()
}

function syncShortcutBridge() {
  const needed = escapeStack.length > 0 || shortcutListeners.size > 0
  if (needed && !shortcutSub) {
    shortcutSub =
      Platform.OS === 'ios'
        ? native.addListener?.('shortcut', (payload) =>
            dispatchShortcut(typeof payload?.action === 'string' ? payload.action : undefined),
          )
        : DeviceEventEmitter.addListener('KivioShortcut', (action: unknown) => {
            if (typeof action === 'string') dispatchShortcut(action)
          })
  } else if (!needed && shortcutSub) {
    shortcutSub.remove()
    shortcutSub = undefined
  }
}

export function observeShortcut(action: Exclude<ShortcutAction, 'escape'>, handler: () => void) {
  let set = shortcutListeners.get(action)
  if (!set) {
    set = new Set()
    shortcutListeners.set(action, set)
  }
  set.add(handler)
  syncShortcutBridge()
  return () => {
    set?.delete(handler)
    if (set?.size === 0) shortcutListeners.delete(action)
    syncShortcutBridge()
  }
}

/** LIFO Escape handler so pressing Esc on a hardware keyboard closes only the topmost overlay. */
export function observeEscape(handler: () => void) {
  escapeStack.push(handler)
  syncShortcutBridge()
  return () => {
    const idx = escapeStack.lastIndexOf(handler)
    if (idx >= 0) escapeStack.splice(idx, 1)
    syncShortcutBridge()
  }
}

export function observeCommands(show: () => void) {
  const legacy =
    Platform.OS === 'ios'
      ? native.addListener?.('commandPalette', show)
      : DeviceEventEmitter.addListener('KivioCommandPalette', show)
  const unified = observeShortcut('commandPalette', show)
  return () => {
    legacy?.remove()
    unified()
  }
}
export function observeCompletion(accept: () => void) {
  const sub = DeviceEventEmitter.addListener('KivioAcceptCompletion', accept)
  return () => sub.remove()
}

const imagePasteStack: Array<(event: ImagePasteEvent) => void> = []
let imagePasteSub: { remove(): void } | undefined

function parseImagePasteEvent(payload?: Record<string, unknown>): ImagePasteEvent | null {
  if (!payload) return null
  const rawFiles = Array.isArray(payload.files) ? payload.files : undefined
  if (rawFiles?.length) {
    const files: PastedImageAsset[] = []
    for (const item of rawFiles) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.uri !== 'string' || !row.uri) continue
      files.push({
        uri: row.uri,
        name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : 'pasted-image.png',
        mimeType:
          typeof row.mimeType === 'string' && row.mimeType.startsWith('image/')
            ? row.mimeType
            : 'image/png',
        size: typeof row.size === 'number' && Number.isFinite(row.size) ? row.size : undefined,
      })
    }
    if (files.length) return { files }
  }
  if (payload.error === 'SIZE' || payload.error === 'UNREADABLE') {
    return { error: payload.error }
  }
  return null
}

function syncImagePasteBridge() {
  if (Platform.OS !== 'android') return
  const active = imagePasteStack.length > 0
  if (active && !imagePasteSub) {
    imagePasteSub = native.addListener?.('imagePaste', (payload) => {
      if (AppState.currentState !== 'active') return
      const parsed = parseImagePasteEvent(payload)
      if (!parsed) return
      imagePasteStack.at(-1)?.(parsed)
    })
    void native.setImagePasteEnabled?.(true).catch(() => {})
  } else if (!active && imagePasteSub) {
    imagePasteSub.remove()
    imagePasteSub = undefined
    void native.setImagePasteEnabled?.(false).catch(() => {})
  } else if (active) {
    // Re-scan newly mounted EditText views when a new composer subscribes.
    void native.setImagePasteEnabled?.(true).catch(() => {})
  }
}

/** LIFO native rich-content image paste observer (Android EditText Paste / Ctrl+V / Gboard image chip). */
export function observeImagePaste(handler: (event: ImagePasteEvent) => void) {
  if (Platform.OS !== 'android') return () => {}
  imagePasteStack.push(handler)
  syncImagePasteBridge()
  return () => {
    const idx = imagePasteStack.lastIndexOf(handler)
    if (idx >= 0) imagePasteStack.splice(idx, 1)
    syncImagePasteBridge()
  }
}
export function setNavigationAppearance(dark: boolean, followSystem = false) {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    void native.navigationAppearance?.(dark, followSystem).catch(() => {})
  }
}
export async function dictation() {
  if (
    Platform.OS === 'android' &&
    (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)) !== 'granted'
  )
    throw Error('PERMISSION')
  if (AppState.currentState !== 'active') throw Error('INACTIVE')
  return native.dictation()
}
export const cancelDictation = () => native.cancelDictation()
export const notificationState = () =>
  stage >= 3 ? native.notificationState() : Promise.resolve<Status>('unsupported')
export async function requestNotifications() {
  if (stage < 3) return 'unsupported'
  if (Platform.OS === 'android' && Platform.Version >= 33)
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
  await native.enable(true)
  return notificationState()
}
export const disableNotifications = () => native.enable(false)

export const routeId = (target: Target) =>
  digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify(target))
const routeKey = 'system-route'
export async function resolveActivity(url: string) {
  if (url.startsWith('kiviomobile://notice/')) return (await resolvePush(url)) ?? undefined
  const hash = /^kivio(?:mobile|local):\/\/activity\/([a-f0-9]{64})$/.exec(url)?.[1]
  if (!hash) return
  const raw = await transport.read(routeKey)
  if (!raw) return
  try {
    const target = JSON.parse(raw) as Target
    if (!target || typeof target !== 'object') return
    if ((await routeId(target)) === hash) return target
  } catch {
    return
  }
}
let chinese: boolean | undefined
const languageListeners = new Set<() => void>()
export function setActivityLanguage(zh: boolean) {
  if (zh === chinese) return
  chinese = zh
  for (const listener of languageListeners) listener()
}
export function observeActivityLanguage(listener: () => void) {
  languageListeners.add(listener)
  return () => languageListeners.delete(listener)
}
export function activityPublisher() {
  let current = '',
    chain = Promise.resolve()
  let previous: State['hosts'] | undefined
  let previousPhaseSig = ''
  return (state: State, force = false) => {
    if (stage < 3 || !state.ready) return
    const phaseSig = state.hosts.map(runningChatPhaseSignature).join('|')
    if (
      !force &&
      phaseSig === previousPhaseSig &&
      previous?.length === state.hosts.length &&
      state.hosts.every((h, i) => {
        const last = previous?.[i]
        return (
          last?.key === h.key &&
          h.status === last.status &&
          h.pending === last.pending &&
          h.tasks === last.tasks &&
          h.threads === last.threads &&
          h.lastSync === last.lastSync &&
          h.inboxReady === last.inboxReady
        )
      })
    )
      return
    previous = state.hosts
    previousPhaseSig = phaseSig
    const zh = chinese ?? getLocales()[0]?.languageCode === 'zh'
    const background = AppState.currentState !== 'active'
    const snap = buildActivitySnapshot(state.hosts, zh, background)
    if (!snap) return
    const payloadJson = JSON.stringify(
      Platform.OS === 'ios' ? { ...snap.payload, sourceSyncMs: shortcutSyncTime(state.hosts) } : snap.payload,
    )
    const key = JSON.stringify([snap.target, snap.label, snap.stamp, payloadJson])
    if (key === current && !force) return
    current = key
    chain = chain
      .then(async () => {
        if (key !== current) return
        if (snap.target) await transport.write(routeKey, JSON.stringify(snap.target))
        else await transport.removeFile(routeKey)
        await native.publish(
          snap.label,
          snap.stamp,
          snap.target ? await routeId(snap.target) : '',
          snap.active,
          payloadJson,
        )
      })
      .catch(() => {
        current = ''
        previous = undefined
      })
  }
}
