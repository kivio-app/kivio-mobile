import type { Accessor } from 'nsh'
import type { ChatAskUserQuestionPayload } from './chatProtocol'
import type { Catalog } from './transport'

export interface State {
  ready: boolean
  hosts: Host[]
  /** All authorized paths, including those hidden by the device projection. */
  routes?: Host[]
  account: Catalog['account']
  error?: string
}

export interface Host {
  key: string
  environmentId: string
  label: string
  machine: string
  os: string
  kind: 'direct' | 'link'
  base: string
  hostKeyId?: string
  directoryReady?: boolean
  serverVersion?: string
  status: 'connecting' | 'online' | 'offline' | 'approval' | 'upgrade' | 'login' | 'revoked' | 'mismatch'
  full: boolean
  writable: boolean
  canQueue?: boolean
  canStop: boolean
  capabilities: Record<string, unknown>
  lastSync?: number
  error?: string
  projects: Group[]
  sets: Group[]
  bots: Bot[]
  threads: Thread[]
  tasks: Task[]
  notices: Notice[]
  unread: number
  notificationsEnabled: boolean
  inboxReady?: boolean
  taskListChecked?: boolean
  lastInboxSync?: number
  hasOlder?: boolean
  pending: Pending[]
  chats: Record<string, Chat>
  drafts: Record<string, string>
  uploads: Record<string, Upload[]>
  deliveries: Delivery[]
}

export interface Group {
  id: string
  name: string
  workspaceRoot?: string
}

export interface Bot {
  id: string
  name: string
  homeConversationId?: string
  paused?: boolean
  avatar?: string
  color?: string
  agent?: string
  preview?: string
  updatedAt: number
  needsYouCount?: number
}

export interface Thread {
  id: string
  title: string
  preview?: string
  projectId?: string
  setId?: string
  botId?: string
  agent?: string
  status?: string
  updatedAt: number
  createdAt: number
  pinned?: boolean
  unread?: boolean
  archived?: boolean
}

export interface Task {
  ownerKey?: string
  id: string
  name: string
  kind: 'schedule' | 'automation'
  enabled: boolean
  trigger: string
  conversationId?: string
  timeZone?: string
  nextRunAt?: number
  lastRunAt?: number
  lastRunStatus?: string
  error?: string
  botIds?: string[]
  runId?: string
  status?: string
  daily?: { hour: number; minute: number }
}

export interface TaskRun {
  id: string
  status: string
  trigger: string
  startedAt?: number
  finishedAt?: number
  output?: string
  error?: string
  conversationId?: string
  messageId?: string
  steps?: { name: string; status: string; output?: string; error?: string; handoff?: string }[]
}

export interface Notice {
  id: string
  conversationId: string
  read: boolean
  title?: string
  createdAt: number
  kind: 'completed' | 'failed' | 'interrupted' | 'approval' | 'question'
  interactionId?: string
  messageId?: string
  runId?: string
}

export interface Pending {
  ownerKey?: string
  conversationId: string
  interactionId: string
  runId: string
  kind: 'input' | 'approval' | 'consent'
  createdAt: number
  title?: string
  questions?: ChatAskUserQuestionPayload[]
  target?: string
  details?: string
  toolCallId?: string
  source?: string
  serverId?: string
  sensitivity?: string
}

export type Answers = Record<string, { selectedOptionIds?: string[]; customText?: string }>

export interface Subagent {
  id: string
  name: string
  status: string
  activity?: string
  result?: string
  error?: string
  threadId?: string
  currentTaskId?: string
  parentMessageId?: string
  createdAt?: number
  startedAt?: number
  finishedAt?: number
  runtime?: string
  model?: string
  waitingForInput?: boolean
  cancellable?: boolean
}

export interface RetryStatus {
  attempt: number
  maxRetries: number
  retryAtMs: number
  reason: string
}

export interface HtmlRenderRef {
  attachmentId: string
  title: string
  height: number
}

export interface Artifact {
  id?: string
  name: string
  mimeType: string
  dataUrl?: string
  sizeBytes?: number
  path?: string
}

export interface TodoItem {
  id: string
  content: string
  description?: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
}

export interface PlanState {
  mode: 'act' | 'plan'
  status: 'empty' | 'draft' | 'approved'
  plan?: string
  title?: string
  path?: string
  updatedAt: number
}

export interface GoalCriterion {
  id: string
  text: string
  verified: boolean
  evidence?: string
}

export interface GoalState {
  id: string
  objective: string
  status: string
  criteria: GoalCriterion[]
  progressSummary?: string
  statusReason?: string
  updatedAt: number
}

export interface ContextUsage {
  usedTokens: number
  contextWindowTokens?: number
  cacheReadTokens?: number
}

export interface CompactionMarker {
  id: string
  kind?: 'compaction' | 'clear'
  afterMessageId?: string
  beforeTokens: number
  afterTokens: number
  summary?: string
  createdAt: number
}

export interface BotPage {
  id: string
  botId: string
  slug: string
  title: string
  height: number
  revision: number
  sourceConversationId?: string
  updatedAt: number
}

export interface MessageTool {
  id: string
  name: string
  status: string
  output?: string
  error?: string
  arguments?: string
  artifacts?: Artifact[]
  htmlRender?: HtmlRenderRef
}

export interface MessageAttachment {
  name: string
  path?: string
  mimeType?: string
  content?: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  reasoning?: string
  createdAt: number
  tools?: MessageTool[]
  attachments?: MessageAttachment[]
  artifacts?: Artifact[]
  diffId?: string
  streaming?: boolean
  error?: string
  delegationTaskId?: string
  ircMessage?: { fromAgent: string; toAgent: string; content: string; progress?: boolean }
}

export interface Chat {
  id: string
  title: string
  messages: Message[]
  hasMore: boolean
  runId?: string
  agent?: string
  agentId?: string
  model?: string
  reasoningEffort?: string
  runtimeLocked?: boolean
  cwd?: string
  warning?: string
  botId?: string
  projectId?: string
  setId?: string
  providerId?: string
  subagents: Subagent[]
  revision: number
  updatedAt: number
  archived?: boolean
  statusNote?: string
  retryStatus?: RetryStatus
  compacting?: boolean
  compactionError?: string
  cliConnectingAgent?: string
  todos?: TodoItem[]
  plan?: PlanState
  goal?: GoalState
  contextUsage?: ContextUsage
  compactions?: CompactionMarker[]
}

export interface Delivery {
  id: string
  conversationId: string
  createdAt: number
  state: 'queued' | 'paused' | 'sending' | 'unknown' | 'accepted' | 'rejected'
  text?: string
  error?: string
  command: string
  originId?: string
  messageId?: string
}

export interface Agent {
  id: string
  name: string
  models: { id: string; name: string; providerId?: string; providerName?: string }[]
  unavailable?: string
}

export interface Create {
  projectId?: string
  setId?: string
  agentId: string
  model?: string
  providerId?: string
}

export interface Upload {
  name: string
  mimeType: string
  base64: string
}

export interface Usage {
  sampledAt: number
  totalRequests: number
  failedRequests: number
  totalTokens: number
  inputTokens: number
  outputTokens: number
}

export interface Connector {
  id: string
  name: string
  enabled: boolean
  status: string
  platform: string
}

export interface Memory {
  content: string
  signature: string
}

export interface Collaboration {
  id: string
  subject: string
  body: string
  status: string
  sender: string
  recipient: string
  targetEnvironmentId?: string
  sourceConversationId?: string
  replyMessageId?: string
  conversationId?: string
  replyTo?: string
  createdAt: number
  error?: string
}

export type Purpose = 'question' | 'handoff'
export type BotGroupMember = { botId: string; conversationId: string }
export type GroupPost = {
  id: string
  body: string
  purpose: Purpose
  createdAt: number
  deliveries: Collaboration[]
}
export type BotGroup = {
  id: string
  title: string
  conversationId: string
  members: BotGroupMember[]
  posts: GroupPost[]
}
export type GroupInput = Omit<BotGroup, 'posts' | 'id'> & { id?: string; body: string; purpose: Purpose }
export type BotItemStatus = 'planned' | 'working' | 'waiting' | 'needs_you' | 'done' | 'canceled'

export interface BotItemAsk {
  id: string
  question: string
  options: string[]
  multi?: boolean
  recommended?: string | null
}

export interface BotItemQuestion {
  comment?: string | null
  asks: BotItemAsk[]
}

export type BotItemLinkKind = 'delegation' | 'schedule' | 'automation' | 'url' | 'file'

export interface BotItemLink {
  kind: BotItemLinkKind
  ref: string
  targetConversationId?: string | null
  label?: string | null
  addedEventId: number
}

export interface BotItem {
  ownerKey?: string
  uid: string
  number: number
  ownerBotId: string
  conversationId: string
  title: string
  description: string
  doneMeans: string
  status: BotItemStatus
  question?: BotItemQuestion | null
  waitSummary?: string | null
  closeNote?: string | null
  snoozedUntil?: number | null
  version: number
  lastEventId: number
  lastActivityAt: number
  createdAt: number
  updatedAt: number
  closedAt?: number | null
  links: BotItemLink[]
}

export type FileLocation = { workdir: string; conversationId: string; path: string; search: string }
export type FileEntry = { path: string; title: string; dir: boolean }
export type FileResult =
  | { data: { entries: FileEntry[]; more: boolean }; error?: never }
  | { data?: never; error: unknown }

export type ThemePreference = 'system' | 'light' | 'dark'
export type LanguagePreference = 'system' | 'en' | 'zh'
export type AppTab = 'home' | 'bots' | 'workspace' | 'tasks' | 'settings'

/**
 * All timestamps are epoch milliseconds.
 * Keys are authorization-scoped, never route or device labels.
 */
export interface Mobile {
  /** Fine-grained NSH reactive signal accessor for the current State. */
  state?: Accessor<State>
  subscribe(listener: () => void): () => void
  snapshot(): State
  start(): Promise<void>
  stop(): void
  setActive(foreground: boolean, connected?: boolean, networkType?: string): void
  prepareBackground?(): void
  probe?(): void
  refresh(): Promise<void>
  loadAll(key: string): Promise<void>
  selectRoute(key: string): void
  retry(key: string): Promise<void>
  logout(): Promise<void>
  remove(key: string, revoke: boolean): Promise<boolean>
  prefetch(key: string, id: string): void
  open(key: string, id: string, anchorMessageId?: string): Promise<void>
  older(key: string, id: string): Promise<void>
  draft(key: string, id: string, text: string): Promise<void>
  draftUploads(key: string, id: string, uploads: Upload[], expected?: Upload[] | null): Promise<void>
  send(
    key: string,
    id: string,
    text: string,
    uploads?: Upload[],
    skillId?: string,
    onUploaded?: (count: number) => void,
    clientMessageId?: string,
  ): Promise<void>
  agents(key: string, projectId?: string): Promise<Agent[]>
  create(key: string, input: Create): Promise<string>
  botChat(key: string, botId: string, newTopicTitle?: string): Promise<string>
  answer(key: string, request: Pending, answers: Answers | boolean): Promise<void>
  stopRun(key: string, id: string, runId: string): Promise<boolean>
  cancelDelegation(key: string, conversationId: string, currentTaskId: string): Promise<void>
  refreshInbox(key: string): Promise<void>
  markRead(key: string, noticeId: string): Promise<void>
  cancel(key: string, deliveryId: string, restore?: boolean): Promise<void>
  reconcile(key: string, commandId?: string): Promise<void>
  runs(key: string, task: Task): Promise<TaskRun[]>
  runDetail(key: string, task: Task, runId: string): Promise<TaskRun>
  control(
    key: string,
    task: Task,
    action: 'enable' | 'disable' | 'run' | 'cancel' | { hour: number; minute: number },
  ): Promise<void>
  items(key: string, botId: string): Promise<BotItem[]>
  comment(key: string, botId: string, number: number, text: string): Promise<void>
  decide(key: string, item: BotItem, answers: Record<string, string | string[]>, note?: string): Promise<void>
  memory(key: string, botId: string): Promise<Memory>
  saveMemory(key: string, botId: string, memory: Memory): Promise<void>
  connectors(key: string, botId: string): Promise<Connector[]>
  reconnect(key: string, channelId: string, botId?: string): Promise<void>
  channelEnabled(key: string, botId: string, channelId: string, enabled: boolean): Promise<void>
  usage(key: string, range: 'today' | '7d' | '30d'): Promise<Usage>
  collaborations(key: string, botId: string): Promise<Collaboration[]>
  groups(key: string, botId: string): Promise<BotGroup[]>
  postGroup(key: string, botId: string, input: GroupInput): Promise<void>
  transferable(key: string, botId: string, targetKey: string, targetBotId: string): Promise<boolean>
  transfer(
    key: string,
    botId: string,
    targetKey: string,
    targetBotId: string,
    body: string,
    purpose: Purpose,
  ): Promise<void>
  skills(
    key: string,
    projectCwd?: string,
  ): Promise<{ id: string; name: string; description?: string; argumentHint?: string }[]>
  slashCommands?(
    key: string,
    agentId: string,
    conversationId?: string,
    projectId?: string,
  ): Promise<{ name: string; slash: string; description?: string; argumentHint?: string; isSkill?: boolean }[]>
  composerPlugins?(
    key: string,
    agentId?: string,
    conversationId?: string,
    projectId?: string,
  ): Promise<
    {
      id: string
      name: string
      slug?: string
      kind: 'plugin' | 'mcp'
      status: 'connected' | 'needs_auth' | 'disabled'
      description?: string
    }[]
  >
  watchFiles(key: string, location: FileLocation, show: (result: FileResult) => void): () => void
  development(
    key: string,
    cmd: `dock_${string}` | 'chat_get_turn_diff',
    args: Record<string, unknown>,
  ): Promise<unknown>
  readAttachment?(
    key: string,
    args: { conversationId?: string; path: string; thumbnail?: boolean; workspaceRelative?: boolean },
  ): Promise<{ data: string; path?: string }>
  botPages?(key: string, botId: string): Promise<BotPage[]>
  readBotPageHtml?(key: string, botId: string, pageId: string): Promise<string>
  setRuntime?(
    key: string,
    conversationId: string,
    input: { agentId: string; model?: string; providerId?: string; reasoning?: string },
  ): Promise<void>
  updateConversation?(
    key: string,
    conversationId: string,
    patch: { title?: string; pinned?: boolean; archived?: boolean },
  ): Promise<void>
  deleteConversation?(key: string, conversationId: string): Promise<void>
  forkConversation?(
    key: string,
    conversationId: string,
    messageId: string,
    options?: { excludeAnchor?: boolean; createWorktree?: boolean; worktreeRepository?: string },
  ): Promise<{ id: string; warning?: string }>
  compressContext?(key: string, conversationId: string): Promise<void>
  clearContext?(key: string, conversationId: string): Promise<void>
}
