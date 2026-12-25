import { requireOptionalNativeModule } from 'expo-modules-core'
import { Platform } from 'react-native'

export type WindowFold = { axis: 'none' } | { axis: 'x' | 'y'; start: number; end: number; extent: number }
export type Document = { name: string; text: string }
export type PhoneSkill = {
  id: string
  name: string
  brief: string
  instructions: string
  starter: string
  from?: string
  also?: string[]
}
export type SkillBook = {
  scope:string
  revision:number
  remember:boolean
  auto:boolean
  custom:PhoneSkill[]
  disabled:string[]
  patterns:{ key:string; name:string; count:number; made?:boolean; review?:boolean }[]
}
export type ToolEvent = {
  id?:string
  reason?:string
  attempt?:number
  kind:string
  state: 'done' | 'sent' | 'failed' | 'empty' | 'ready' | 'running' | 'partial'
  target?:string
  count?:number
  ms?:number
  queries?:string[]
  engines?: { name:string; issue?:string }[]
  issue?:string
  answerSupported?:boolean
  role?:string
  fallback?:string
  links?:{label:string;url:string}[]
}
export type Progress = { record?: string; text: string; calls: string[]; stage?: string; activity?:ToolEvent[] }
export type PhoneObjective = { app:string; goal:string; state:'pending'|'active'|'done' }
export type PhoneStage = {
  activity?:ToolEvent[]
  key:string
  revision:number
  display?: 'creating' | 'planning' | 'opening' | 'live' | 'done'
  ready:boolean
  protectedPage?:boolean
  handoff?:boolean
  choosingContact?:boolean
  messaging?:boolean
  app:string
  detail:string
  goals:PhoneObjective[]
  steps?:PhoneObjective[]
  step:number
  reads:number
  images:number
}
export type ReplyPerformance = {
  outputTokens:number
  inputTokens?:number
  modelMs:number
  firstMs?:number
  decodeMs?:number
  decodeTokens?:number
  source?:'plan'|'actions'
}
export type ArtImage = { id: string; uri: string; width: number; height: number; parent?: string }
export type PhoneArt = {
  status: 'review' | 'running' | 'done' | 'partial' | 'failed' | 'cancelled'
  profile: string
  ticket?: string
  model: string
  provider: string
  prompt: string
  secondPrompt?: string
  size: string
  count: number
  reference?: ArtImage
  images?: ArtImage[]
  usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number }
}
export type Turn = Partial<Progress> & {
  art?: PhoneArt
  citations?: { url: string; title: string; kind: 'body' | 'snippet' | 'title' | 'unknown' }[]
  performance?: ReplyPerformance
  privateResult?:boolean
  receipt?:boolean
  prompt: string
  originalPrompt?: string
  guidance?: string[]
  task?: string
  webResult?: string
  checklist?: PhoneObjective[]
  messageOutcome?: 'unverified' | 'failed'
  retryTask?:boolean
  completed?: boolean
  procedure?: string[]
  recordId?: string
  marked?: number[]
  metrics?: Record<string, [number, number]>
  servings?: number
  chartIndex?: number
  chartBase?: number
  chartTable?: boolean
  toolsExpanded?:boolean
  toolDetails?:number[]
  skill?: Pick<PhoneSkill,"id"|"name">
  reported?: boolean
  file?: string
  error?: string
  draft?: Document
  action?: { label: string; kind: string; value: string; sent?: boolean }
  duration?: number
  device?: boolean
}
export type Profile = { name?: string; service?: string; id: string; model: string; endpoint: string; chatgptAccount?: string }
export type ChatGPTAccount = { id: string; label: string; connected: boolean }
export type ChatGPTOperation = 'login' | 'models' | 'select' | 'logout' | 'usage'
export type BotOrigin = {
  device:string
  bot:string
  version:string
  follow:boolean
}
export type PhoneBot = {
  mascot?: string
  portrait?: string
  origin?:BotOrigin
  id: string
  name: string
  role: string
  memory: string
  items: string
  paused: boolean
}
export type PhoneGroup = { id:string; name:string; kind:'project'|'set'; pinned:boolean; collapsed:boolean; instructions:string }
export type PhoneView = {
  chatgpt?: { accounts: ChatGPTAccount[]; active?: string; limited?: boolean }
  artModels?: {id:string; name:string; model:string}[]
  webServices?: {profile:string;engine:string}[]
  regionalSearch?: boolean
  decisionOnly?: Profile[]
  recall?: {
    scope: string; generation: number; enabled: boolean; friends: number; project: string
    items: {key:string; value:string; explicit:boolean; at?:number}[]
    notes: {id:string; title:string; body:string; at:number; topic?:string}[]
    unavailable?:boolean
  }
  skills?: SkillBook
  draftGroup:string
  groups:PhoneGroup[]
  bots: Record<string, PhoneBot>
  bot: string
  title?: string
  profile: string
  decisionProfile: string
  desktopPending?: boolean
  researching?: boolean
  revising?:boolean
  foregroundTurn?: string
  reasoning: { values: string[]; default?: string; selected: string }
  profiles: Profile[]
  services?: { id: string; name: string; endpoint: string; models: string[] }[]
  presets: { id: string; name: string; url: string }[]
  queue?: {id:string; text:string; priority?:boolean}[]
  queueScope?:string
  queueAnchor?:string
  guiding?:string
  prefs: Record<string, string>
  assistant: boolean
  buildLabel?: string
  modelInstalled: boolean
  linuxInstalled: boolean
  device: {
    notification: boolean
    backgroundAllowed: boolean
    camera: boolean
    voiceReady: boolean
    voiceWindow?: 'preparing' | 'undelivered' | 'showing' | 'visible' | 'missing' | 'recovered' | 'rejected' | ''
    voiceActive: boolean
    rootChecked: number
    microphone: boolean
    accessibility: boolean
    controlsLive: boolean
    root: 'available' | 'configured' | 'absent'
    lsposed: boolean
    systemScope?: boolean
    systemDisplay?: boolean
    displayBackend?: string
    moduleManager: boolean
    modelAccess: boolean
    modelImages: boolean
    visibleAccess: boolean
    visibleImages: boolean
    shizuku: 'ready' | 'authorized' | 'stopped' | 'absent' | 'unavailable'
    speech: boolean
    systemSpeech: boolean
    cloudSpeech: string
    cloudRead: string
    promoted: boolean
    promotionSettings: boolean
    background?: string
    taskResult?: string
    taskKey?: string
    taskStage?:PhoneStage
    taskPhase?: 'paused' | 'running' | 'finished' | 'permission'
  }
  id?: string
  endpoint?: string
  model?: string
  readonly: boolean
  active: boolean
  turns: Turn[]
  sources?: Record<string, string>
  history: { profile?: string; starterEligible?: boolean; starterQuestion?: string; folder:string; archived:boolean; bot: string; id: string; title: string; model: string; updated: number; pinned: boolean }[]
  files: string[]
  problem?: string
}

type Bridge = {
  available(): boolean
  updateLauncherActions(linked: boolean, stage: number, chinese: boolean): Promise<void>
  style(colors: string): Promise<void>
  view(): Promise<string>
  progress(): Promise<string>
  start(request: string): Promise<void>
  followup(op:string, request:string):Promise<string>
  stop(): Promise<void>
  stopCurrent(record:string):Promise<void>
  select(id: string): Promise<void>
  chatExcerpt?(id: string, updated: number): Promise<string>
  library(op:string,body:string):Promise<string>
  deleteChat(id: string): Promise<void>
  settings(mode: string): Promise<boolean>
  schedule(op: string, body: string): Promise<string>
  taskHistory(): Promise<string>
  bot(operation: string, data: string): Promise<string>
  effort(id: string, value: string): Promise<void>
  choose(id: string): Promise<void>
  reviewMemory(payload:string):Promise<string>
  reviewSkill(payload:string):Promise<string>
  briefProfile():Promise<string>
  projectBrief(scope:string, input:string):Promise<string>
  phoneProjectBrief?(scope:string, input:string, manual:boolean):Promise<string | null>
  starterPrompts?(scope:string, input:string):Promise<string | null>
  pref(name: string, value: string): Promise<void>
  rename(id: string, title: string): Promise<void>
  console(mode: string, command: string): Promise<string>
  menuScope(): Promise<string>
  requestMenuScope(expected: string[]): Promise<'review' | 'failed' | 'stale' | 'pending' | 'timeout' | 'disconnected'>
  requestRoot(): Promise<'verified' | 'unverified' | 'missing' | 'timeout'>
  launchTurn(token: string): Promise<boolean>
  perform(kind: string, value: string): Promise<void>
  speechSettings(out: boolean): Promise<void>
  streamDictation(): Promise<string>
  endDictation(cancel: boolean): Promise<void>
  addListener(name: 'onTranscript', fn: (e: { text: string }) => void): { remove(): void }
  addListener(name: 'onSpeechEnd', fn: (e: { ok: boolean }) => void): { remove(): void }
  speak(text: string): Promise<void>
  applications(): Promise<string>
  takeComputer(): Promise<string | null>
  computerReceipt(key: string, outcome: string): Promise<boolean>
  forgetScreen(token: string): Promise<void>
  incoming(): Promise<string | null>
  powerDiagnostics(): Promise<string>
  windowFold(): WindowFold
  addListener(name: 'onWindowImeHidden', fn: () => void): { remove(): void }
  addListener(name: 'onWindowFold', fn: (e: WindowFold) => void): { remove(): void }
  addListener(name: 'onIncoming', fn: () => void): { remove(): void }
  save(name: string, text: string): Promise<string>
  open(name: string): Promise<string>
  provision(): Promise<void>
  taskStatus(): Promise<string>
  resourceProgress(): Promise<string>
  phoneUpdate?(operation: 'check' | 'pick' | 'download' | 'install' | 'settings', ticket: string): Promise<string>
  art?(op: string, raw: string): Promise<string>
  chatgpt?(op: ChatGPTOperation, raw: string): Promise<string>
  cancelChatgpt?(): Promise<void>
  document(name: string): Promise<string | null>
  checkRuntime(): Promise<string>
}
export type WindowObserver = {
  windowFold(): WindowFold
  updateLauncherActions(linked: boolean, stage: number, chinese: boolean): Promise<void>
  addListener(name: 'onWindowImeHidden', fn: () => void): { remove(): void }
  addListener(name: 'onWindowFold', fn: (e: WindowFold) => void): { remove(): void }
}
const native = Platform.OS === 'android' ? requireOptionalNativeModule<Bridge>('KivioAgent') : null
export const windowObserver: WindowObserver | null = native
export const phone = native?.available() ? native : null
