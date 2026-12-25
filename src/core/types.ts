import type { ChatAskUserQuestionPayload } from '../generated/chatProtocol'
import type { Catalog, Host as Registration } from '../../modules/kivio-transport'
export interface State {
  ready: boolean
  hosts: Host[]
  /** All authorized paths, including those hidden by the device projection. */
  routes?: Host[]
  account: Catalog['account']
  /** Only a successful account lookup can establish an empty Link directory. */
  linkDirectory?: 'checking' | 'ready' | 'offline' | 'failed'
  /** Number of Link environments explicitly hidden by the user on this device. */
  ignoredCount?: number
  error?: string
}
export interface Host extends Pick<Registration, 'relayStatus' | 'offlineReason' | 'endpointFailure'> {
  key: string
  environmentId: string
  label: string
  machine: string
  os: string
  kind: 'direct' | 'link'
  learned?: boolean
  tlsFingerprint?: string
  presence?: 'online' | 'offline'
  base: string
  lanAddress?: string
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
  connectionError?: string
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
  collaborationSeq?: number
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
  runningCount?: number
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
  userMessageId?: string
  assistantMessageId?: string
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
export interface DelegationParent {
  conversationId: string
  title: string
  agentId?: string
  agentName?: string
}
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
export interface BotDirectMessageRef {
  messageId: string
  threadId: string
  senderBotId: string
  recipientBotId: string
}
export interface TurnModelSelection {
  provider?: string
  providerName?: string
  model?: string
  modelName?: string
  effort?: string
}
export interface TurnModelTransition {
  current: TurnModelSelection
  previous?: TurnModelSelection
}
export interface AgentIdentity {
  kind: 'builtin' | 'chat' | 'external'
  id?: string
  name?: string
  model?: string
}
export interface AgentHandoff {
  afterMessageId: string
  from: AgentIdentity
  to: AgentIdentity
}
export interface ForkOrigin {
  conversationId: string
  messageId?: string
  title?: string
}
export interface ConversationMovedTo {
  handoffId?: string
  movedToEnvironmentId?: string
  movedToLabel?: string
  movedToThreadId?: string
}
export interface ConversationLinkOrigin {
  linkId?: string
  environmentId?: string
  label?: string
  access?: string
  fenced?: boolean
}
export interface ScheduledRunRef {
  taskId?: string
  taskName?: string
  runId?: string
  trigger?: string
}
export interface DegradedAnswer {
  kind: string
  reason: string
  detail?: string
  text?: string
}
export interface SubagentSegmentInfo {
  agentId: string
  name: string
  status: string
  parentToolCallId?: string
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
  delegationParent?: DelegationParent
  revision: number
  updatedAt: number
  archived?: boolean
  statusNote?: string
  retryStatus?: RetryStatus
  compacting?: boolean
  cliConnectingAgent?: string
  hookWarning?: string
  restoredQueuedTexts?: string[]
  todos?: TodoItem[]
  plan?: PlanState
  goal?: GoalState
  contextUsage?: ContextUsage
  compactions?: CompactionMarker[]
  historyArtifacts?: Artifact[]
  agentHandoffs?: AgentHandoff[]
  forkedFrom?: ForkOrigin
  movedTo?: ConversationMovedTo
  linkOrigin?: ConversationLinkOrigin
}
export interface MessageSegment {
  id: string
  kind: 'text' | 'reasoning' | 'tool' | 'subagent'
  phase: string
  order: number
  stepNumber?: number
  round?: number
  text?: string
  toolCallId?: string
  subagent?: SubagentSegmentInfo
}
/** Values reported by the host for this reply, independent of the context gauge. */
export interface ReplyUsage {
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}
export interface Message {
  replyUsage?: ReplyUsage
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  reasoning?: string
  turnModel?: string
  turnModelTransition?: TurnModelTransition
  segments?: MessageSegment[]
  createdAt: number
  tools?: {
    id: string
    name: string
    status: string
    source?: string
    serverId?: string
    serverName?: string
    output?: string
    error?: string
    arguments?: string
    artifacts?: Artifact[]
    htmlRender?: HtmlRenderRef
    structured?: Record<string, unknown>
  }[]
  attachments?: { name: string; path?: string; mimeType?: string; content?: string }[]
  artifacts?: Artifact[]
  diffId?: string
  streaming?: boolean
  error?: string
  streamOutcome?: string
  degraded?: DegradedAnswer
  botDirectMessage?: BotDirectMessageRef
  botDirectReplyTo?: string
  scheduledRun?: ScheduledRunRef
  delegationTaskId?: string
  ircMessage?: { fromAgent: string; toAgent: string; content: string; progress?: boolean }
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
  models: { id: string; name: string; providerId?: string; providerName?: string; effortLevels?: string[] }[]
  unavailable?: string
}
export interface Create {
  projectId?: string
  setId?: string
  agentId: string
  model?: string
  providerId?: string
  reasoning?: string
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
  purpose?: string
  sender: string
  recipient: string
  senderName?: string
  recipientName?: string
  targetEnvironmentId?: string
  targetConversationId?: string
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

/** All timestamps are epoch milliseconds. Keys are authorization-scoped, never route or device labels. */
export interface Mobile {
  library(key: string): import('./libraryRemote').LibrarySession
  copyNote(key:string,title:string,content:string):Promise<string>
  subscribe(listener: () => void): () => void
  snapshot(): State
  start(): Promise<void>
  stop(): void
  setActive(foreground: boolean, connected?: boolean, networkType?: string): void
  prepareBackground?(): void
  probe?(): void
  refresh(options?: 'local' | 'discovery' | { resetIgnored?: boolean }): Promise<void>
  refreshDirectory?(options?: { force?: boolean; resetIgnored?: boolean }): Promise<void>
  loadAll(key: string): Promise<void>
  selectRoute(key: string): void
  retry(key: string): Promise<void>
  logout(): Promise<void>
  remove(key: string, revoke: boolean): Promise<boolean>
  prefetch(key: string, id: string): void
  setViewing?(key: string, conversationId: string | null): void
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
    /** Online only. Check the originating turn before dispatch, then report a matched user-message receipt. */
    handoff?: { beforeWrite(): void; received(success: boolean): void },
  ): Promise<void>
  builtinAgents?(key: string): Agent[]
  agents(key: string, projectId?: string): Promise<Agent[]>
  createWorkspace(key: string, kind: 'project' | 'set', name: string): Promise<{ id: string }>
  create(key: string, input: Create, beforeWrite?: () => void): Promise<string>
  botChat(key: string, botId: string, newTopicTitle?: string, beforeWrite?: () => void): Promise<string>
  answer(key: string, request: Pending, answers: Answers | boolean): Promise<void>
  stopRun(key: string, id: string, runId: string): Promise<boolean>
  cancelDelegation(key: string, conversationId: string, currentTaskId: string): Promise<void>
  refreshInbox(key: string): Promise<void>
  markRead(key: string, noticeId: string): Promise<void>
  cancel(key: string, deliveryId: string, restore?: boolean): Promise<void>
  reconcile(key: string, commandId?: string): Promise<void>
  canReleaseFollowUp(key: string, environmentId: string, cid: string): boolean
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
  directMessages?(
    key: string,
    input: { botId: string; peerBotId: string; messageId?: string; limit?: number },
  ): Promise<Collaboration[]>
  retryDirectMessage?(key: string, botId: string, messageId: string): Promise<void>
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
  modelEffort?(key: string, model: string, providerId?: string): Promise<string[]>
  setRuntime?(
    key: string,
    conversationId: string,
    input: { agentId: string; model?: string; providerId?: string; reasoning?: string },
  ): Promise<void>
  steer?(
    key: string,
    conversationId: string,
    text: string,
    uploads?: Upload[],
    steerId?: string,
  ): Promise<boolean>
  followUp?(
    key: string,
    conversationId: string,
    text: string,
    uploads?: Upload[],
    followUpId?: string,
  ): Promise<boolean>
  drainRestoredQueuedTexts?(key: string, conversationId: string): string[]
  renameConversation?(key: string, conversationId: string, title: string): Promise<void>
  archiveConversation?(key: string, conversationId: string, archived: boolean): Promise<void>
  pinConversation?(key: string, conversationId: string, pinned: boolean): Promise<void>
  deleteConversation?(key: string, conversationId: string): Promise<void>
  setPlanMode?(key: string, conversationId: string, mode: 'act' | 'plan'): Promise<void>
  executePlan?(key: string, conversationId: string, messageId?: string): Promise<void>
  goalControl?(
    key: string,
    conversationId: string,
    action: { kind: 'start' | 'edit'; objective: string } | { kind: 'pause' | 'resume' | 'cancel' },
  ): Promise<void>
  subagentRoster?(
    key: string,
    conversationId: string,
  ): Promise<{
    agents: {
      id: string
      displayName: string
      status: string
      generation: number
      activity?: string
      model?: string
      revivable?: boolean
    }[]
  }>
  subagentTranscript?(
    key: string,
    conversationId: string,
    agentId: string,
    expectedGeneration: number,
  ): Promise<{
    entries: {
      id: string
      kind: string
      role: string
      content: string
      timestamp?: number
    }[]
    hasMore: boolean
  }>
  sendSubagent?(key: string, conversationId: string, agentId: string, content: string): Promise<void>
  killSubagent?(
    key: string,
    conversationId: string,
    agentId: string,
    expectedGeneration?: number,
  ): Promise<void>
}
