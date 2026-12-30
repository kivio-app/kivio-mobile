import type { Host as Registration, Transport, TransportEvent } from '../../modules/kivio-transport'
import type { ChatProtocolEvent } from '../generated/chatProtocol'
import { observeFiles } from './files'
import type { Agent, Chat, FileLocation, FileResult, Host, Pending, Subagent } from './types'
import { check, errorCode, object, reason, retryAfterSeconds, str, record, id, type Row } from './decode'
import { applyDirectory, orderThreads, pins, type Pins, type Shell } from './directory'
import {
  delegationProjection,
  applyEvent,
  appendHistory,
  eventValue,
  noticeRows,
  pendingRows,
  readWindow,
  recover,
  requests,
  sameApproval,
  sameRequest,
  syncRequest,
  syncValue,
  type Window,
} from './chat'
import {
  Journal,
  baseline,
  blocksSend,
  canResume,
  isPlain,
  isWorkspaceCreation,
  submit,
  workspaceOperation,
  type Entry,
  type RPC,
  type Write,
} from './journal'
import * as work from './work'
import { readCache } from './cache'

type Timer = ReturnType<typeof setTimeout>
type WindowRead = {
  buffer: ChatProtocolEvent[]
  busy: Promise<void>
  viewing: boolean
  retry: boolean
  catchUp?: boolean
  deleted?: boolean
}
const drop = () => {}
const failure = (code: string) => Object.assign(new Error(code), { code })
const snapshotKey = (key: string) => 'mobile.1.' + key + '.cache'
const previewLifetime = 3000
const IN_FLIGHT_CACHED_SUBAGENT_STATUSES = new Set([
  'queued',
  'running',
  'steering',
  'waiting_for_children',
  'pending',
  'started',
])

export function settleCachedSubagent(a: Subagent): Subagent {
  const isInFlight = IN_FLIGHT_CACHED_SUBAGENT_STATUSES.has(a.status.trim().toLowerCase())
  if (!a.cancellable && !a.waitingForInput && !isInFlight) return a
  return {
    ...a,
    ...(isInFlight ? { status: 'unknown' } : {}),
    cancellable: false,
    waitingForInput: false,
  }
}

const KIVIO_CACHE_TOOL_RE =
  /(?:^|(?:__|[./_]))(?:bot_send|schedule|kivio_schedule_webhook|create_threads|kivio_thread_launch|kivio_thread_transfer|send_to_user|tool_call|user_steer|user_follow_up)$/i

const CACHED_STRUCTURED_KEYS = [
  'kivioMcpResult',
  'botDirectMessage',
  'kivioMessage',
  'type',
  'text',
  'sessionUpdate',
  'toolCallId',
  'title',
  'name',
  'toolName',
  'rawInput',
  'args',
  'status',
  'deliveryState',
  'toBotName',
  'subject',
  'body',
  'targetEnvironmentId',
  'targetConversationId',
  'replyTo',
] as const

function isKivioServerName(value: unknown): boolean {
  return typeof value === 'string' && /^(?:kivio[-_]server|kivio)$/i.test(value.trim())
}

function hasKivioEnvelopeServer(structured: Record<string, unknown>): boolean {
  for (const candidate of [structured.rawInput, structured.args]) {
    if (!record(candidate) || typeof candidate.CommandLine === 'string') continue
    if (isKivioServerName(candidate.ServerName)) return true
  }
  return false
}

export function compactToolForCache(
  tool: NonNullable<Chat['messages'][number]['tools']>[number],
  stripArtifact: (ar: NonNullable<Chat['historyArtifacts']>[number]) => Omit<NonNullable<Chat['historyArtifacts']>[number], 'dataUrl'>,
) {
  const { name, id, status, source, serverId, serverName, artifacts, htmlRender, arguments: rawArgs, structured } = tool
  const isCallMcpWrapper =
    name === 'call_mcp_tool' ||
    /^MCP Tool\s+/i.test(name) ||
    Boolean(structured && (structured.name === 'call_mcp_tool' || structured.toolName === 'call_mcp_tool'))
  const isKivioOrReceiptTool = Boolean(
    isKivioServerName(serverId) ||
      isKivioServerName(serverName) ||
      (structured && isCallMcpWrapper && hasKivioEnvelopeServer(structured)) ||
      KIVIO_CACHE_TOOL_RE.test(name) ||
      (structured &&
        ('kivioMcpResult' in structured ||
          'botDirectMessage' in structured ||
          'kivioMessage' in structured ||
          structured.type === 'user_steer' ||
          structured.type === 'user_follow_up')),
  )
  let boundedArgs: string | undefined
  if (isKivioOrReceiptTool && typeof rawArgs === 'string' && rawArgs.length > 0 && rawArgs.length <= 4096) {
    boundedArgs = rawArgs
  }
  let boundedStructured: Record<string, unknown> | undefined
  if (isKivioOrReceiptTool && structured) {
    const picked: Record<string, unknown> = {}
    for (const k of CACHED_STRUCTURED_KEYS) {
      if (k in structured && structured[k] !== undefined) picked[k] = structured[k]
    }
    if (Object.keys(picked).length > 0) {
      try {
        if (JSON.stringify(picked).length <= 4096) {
          boundedStructured = picked
        } else if ('rawInput' in picked && 'args' in picked) {
          const { args: _dupArgs, ...deduped } = picked
          if (JSON.stringify(deduped).length <= 4096) {
            boundedStructured = deduped
          } else {
            const { rawInput: _dropInput, ...core } = deduped
            if (Object.keys(core).length > 0 && JSON.stringify(core).length <= 4096) {
              boundedStructured = core
            }
          }
        } else if ('rawInput' in picked || 'args' in picked) {
          const { rawInput: _dropInput, args: _dropArgs, ...core } = picked
          if (Object.keys(core).length > 0 && JSON.stringify(core).length <= 4096) {
            boundedStructured = core
          }
        }
      } catch {
        // Ignore unserializable metadata
      }
    }
  }
  return {
    name,
    id,
    status,
    ...(source ? { source } : {}),
    ...(serverId ? { serverId } : {}),
    ...(serverName ? { serverName } : {}),
    ...(htmlRender ? { htmlRender } : {}),
    ...(boundedArgs ? { arguments: boundedArgs } : {}),
    ...(boundedStructured ? { structured: boundedStructured } : {}),
    ...(artifacts?.length ? { artifacts: artifacts.slice(0, 16).map(stripArtifact) } : {}),
  }
}

export function settleCachedChat(c: Chat): Chat {
  const hasStreaming = c.messages.some((m) => m.streaming)
  const hasInFlightSubagent = c.subagents.some(
    (a) =>
      a.cancellable ||
      a.waitingForInput ||
      IN_FLIGHT_CACHED_SUBAGENT_STATUSES.has(a.status.trim().toLowerCase()),
  )
  if (
    !c.runId &&
    !c.statusNote &&
    !c.retryStatus &&
    !c.compacting &&
    !c.cliConnectingAgent &&
    !hasStreaming &&
    !hasInFlightSubagent
  ) {
    return c
  }
  const {
    runId: _runId,
    statusNote: _statusNote,
    retryStatus: _retryStatus,
    compacting: _compacting,
    cliConnectingAgent: _cliConnectingAgent,
    ...rest
  } = c
  return {
    ...rest,
    subagents: hasInFlightSubagent ? c.subagents.map(settleCachedSubagent) : c.subagents,
    messages: hasStreaming
      ? c.messages.map(({ streaming: _streaming, ...m }) => m)
      : c.messages,
  }
}
function relayReport(r: Registration) {
  const relayStatus = r.kind === 'link' ? r.relayStatus : undefined
  return {
    relayStatus,
    offlineReason: relayStatus === 'offline' ? r.offlineReason : undefined,
    endpointFailure: relayStatus === 'offline' ? r.endpointFailure : undefined,
  }
}
function blank(r: Registration): Host {
  return {
    key: r.id,
    environmentId: r.environmentId,
    label: r.label,
    base: r.base,
    lanAddress: r.lanAddress,
    ...relayReport(r),
    kind: r.kind,
    ...(r.learned ? { learned: true } : {}),
    ...(r.tlsFingerprint ? { tlsFingerprint: r.tlsFingerprint } : {}),
    ...(r.presence ? { presence: r.presence } : {}),
    machine: r.platform?.machine ?? 'unknown',
    os: r.platform?.os ?? 'unknown',
    hostKeyId: r.hostKeyId,
    status: 'connecting',
    full: false,
    writable: false,
    canStop: false,
    capabilities: {},
    projects: [],
    sets: [],
    threads: [],
    bots: [],
    pending: [],
    notices: [],
    unread: 0,
    notificationsEnabled: false,
    tasks: [],
    chats: {},
    drafts: {},
    uploads: {},
    deliveries: [],
  }
}
/** One instance per authorization. Each reconnect invalidates all asynchronous callbacks from prior generations. */
export class Session {
  state: Host
  readonly journal: Journal
  readonly subjectId?: string
  private generation = ''
  private directory?: Shell
  private directorySequence = -1
  private positions: Pins = {}
  private foreground = true
  private connected = true
  private retired = false
  private attempt = 0
  private lastLanSearch = -Infinity
  private scanningLan = false
  private connecting?: Promise<void>
  private routeProbe?: { changedAgain: boolean }
  private full = false
  private priorWrite = false
  private restricted?: 'login' | 'approval' | 'mismatch'
  private loginCleared = false
  private access?: string
  private timers = new Map<string, Timer>()
  private reloadForce = new Set<string>()
  private windows = new Map<string, Window>()
  // Keep cached cursors across reconnects, but never release queued input
  // until this connection has verified both the window and pending requests.
  private syncedWindows = new WeakSet<Window>()
  private interactionsReady = false
  private projections = new WeakMap<Window, symbol>()
  private opening = new Map<string, WindowRead>()
  private paging = new Map<string, Promise<void>>()
  private preview?: {
    cid: string
    started: number
    pending: boolean
    stale: boolean
    result: Promise<Window | undefined>
  }
  private focus?: string
  private viewing: string | null = null
  // An inbox may arrive after the first window. Focus alone (including a
  // failed open or a preview) is not evidence that the window was shown.
  private visibleLegacyWindow?: { cid: string; attempted: Set<string> }
  private storage = Promise.resolve()
  private jobs = new Set<string>()
  private drainRequested = false
  private waitingFollowUps = new Set<string>()
  private awaitingReplies = new Set<(reason: Error) => void>()
  private lookups = new Map<string, Promise<void>>()
  private pendingReads = new Map<string, Promise<void>>()
  private inboxSeq = 0
  private taskSeq = 0
  private restoring = true
  private recovering = false
  private recoveringEvents: unknown[] = []
  private refreshJob?: { all: boolean; promise: Promise<void> }
  private shellBatch: unknown[] = []
  private lookupAttempt = 0
  private cachedAt = 0
  private timeZone?: string
  private models: Agent['models'] = []
  private fetchingModels?: Promise<void>
  private agentReads = new Map<string | undefined, Promise<Agent[]>>()
  private fileView?: ReturnType<typeof observeFiles>
  private watchId = 0
  private watchWrites = Promise.resolve()
  private dockFlags = new Map<string, Row>()
  constructor(
    r: Registration,
    private native: Transport,
    readonly uuid: () => string,
    private changed: () => void,
    private revoked: () => void,
    private consistent: (pin: string) => boolean = () => true,
    private otherRouteBusy: (job: string) => boolean = () => false,
    private isPrimaryRoute: () => boolean = () => true,
  ) {
    this.state = blank(r)
    this.subjectId = r.subjectId
    this.journal = new Journal(r.id, native, (values) => this.patch(values), uuid, {
      environmentId: r.environmentId,
      subjectId: r.subjectId,
    })
  }
  get key() {
    return this.state.key
  }
  view(): Host {
    if (!this.restricted && !this.restoring) {
      // Optimistic read flags belong to the visible projection only. A
      // suspended or failed write leaves the authoritative cache untouched.
      if (!this.pendingReads.size) return this.state
      let unread = this.state.unread
      const notices = this.state.notices.map((n) => {
        if (n.read || !this.pendingReads.has(n.id)) return n
        unread = Math.max(0, unread - 1)
        return { ...n, read: true }
      })
      return { ...this.state, notices, unread }
    }
    return {
      ...this.state,
      status: this.restricted ?? 'connecting',
      threads: [],
      projects: [],
      sets: [],
      bots: [],
      pending: [],
      notices: [],
      unread: 0,
      tasks: [],
      chats: {},
      deliveries: [],
      drafts: {},
      uploads: {},
      canQueue: false,
      full: false,
      writable: false,
      canStop: false,
      inboxReady: false,
    }
  }
  lock() {
    this.loginCleared = false
    this.lost(failure('LOGIN'))
  }
  updateAddress(address: string | undefined) {
    if (address && this.state.lanAddress && this.state.lanAddress !== address)
      this.patch({ lanAddress: address })
  }
  // Called only for a fresh Link response. The local catalog has no relay
  // diagnostics. The caller publishes all routes together after reconciliation.
  updateRelay(r: Registration) {
    if (this.retired || this.state.kind !== 'link') return
    const report = relayReport(r)
    if (
      this.state.relayStatus !== report.relayStatus ||
      this.state.offlineReason !== report.offlineReason ||
      this.state.endpointFailure !== report.endpointFailure
    ) this.state = { ...this.state, ...report }
  }
  updateLabel(label: string) {
    if (this.retired || !label || label === this.state.label) return
    this.patch({ label })
  }
  updatePresence(presence?: 'online' | 'offline') {
    if (this.retired || presence === this.state.presence) return
    this.patch({ presence })
  }
  updateTlsFingerprint(tlsFingerprint?: string) {
    if (this.retired || tlsFingerprint === this.state.tlsFingerprint) return
    this.patch({ tlsFingerprint })
  }
  wakeIfOffline() {
    if (this.retired || !this.foreground || !this.connected || this.restoring || this.connecting) return
    if (this.state.status === 'offline' && !this.needsIntervention) {
      this.attempt = 0
      void this.connect()
    }
  }
  clearLoginRestrictionAndConnect() {
    if (this.retired) return
    this.loginCleared = true
    if (this.restoring) {
      if (this.restricted === 'login') {
        this.restricted = undefined
        this.storage = this.storage.then(() => this.native.removeFile(snapshotKey(this.key))).catch(drop)
        this.patch({ status: this.foreground && this.connected ? 'connecting' : 'offline', error: undefined })
      }
      return
    }
    if (this.restricted !== 'login' && this.state.status !== 'login') return
    this.restricted = undefined
    this.attempt = 0
    this.storage = this.storage.then(() => this.native.removeFile(snapshotKey(this.key))).catch(drop)
    this.patch({ status: this.foreground && this.connected ? 'connecting' : 'offline', error: undefined })
    if (this.foreground && this.connected) void this.connect()
  }
  private patch(values: Partial<Host>) {
    if (this.retired) return
    const status = values.status ?? this.state.status
    const canQueue =
      this.foreground &&
      this.priorWrite &&
      !this.restricted &&
      (status === 'connecting' || status === 'offline')
    if (values.pending)
      values.pending = values.pending.map((p) => (p.ownerKey === this.key ? p : { ...p, ownerKey: this.key }))
    if (values.tasks)
      values.tasks = values.tasks.map((t) => (t.ownerKey === this.key ? t : { ...t, ownerKey: this.key }))
    this.state = { ...this.state, ...values, canQueue }
    this.changed()
  }
  private live(generation: string) {
    return !!generation && generation === this.generation && !this.retired && this.foreground
  }
  private timer(key: string, delay: number, job: () => void, replace = false) {
    if (this.retired || !this.foreground) return
    const prev = this.timers.get(key)
    if (prev && !replace) return
    clearTimeout(prev)
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        if (!this.retired && this.foreground) job()
      }, delay),
    )
  }
  private persist() {
    this.timer('cache', 450, () => this.flushCache())
  }
  private flushCache() {
    const { threads, sets, bots, projects, lastSync, tasks, notices, unread, pending, chats } = this.state
    if (!this.directory || !lastSync) return
    const recent = Object.values(chats)
      .sort((a, b) => Number(b.id === this.focus) - Number(a.id === this.focus) || b.updatedAt - a.updatedAt)
      .slice(0, 16)
    const compact = Object.fromEntries(
      recent.map((c) => {
        const {
          runId: _runId,
          statusNote: _statusNote,
          retryStatus: _retryStatus,
          compacting: _compacting,
          cliConnectingAgent: _cliConnectingAgent,
          hookWarning: _hookWarning,
          restoredQueuedTexts: _restoredQueuedTexts,
          subagents,
          delegationParent,
          todos,
          plan,
          goal,
          contextUsage,
          compactions,
          historyArtifacts,
          agentHandoffs,
          forkedFrom,
          movedTo,
          linkOrigin,
          ...persisted
        } = c
        const stripArtifact = (a: NonNullable<Chat['historyArtifacts']>[number]) => ({
          ...(a.id ? { id: a.id } : {}),
          name: a.name,
          mimeType: a.mimeType,
          ...(a.sizeBytes !== undefined ? { sizeBytes: a.sizeBytes } : {}),
          ...(a.path ? { path: a.path.slice(0, 1024) } : {}),
        })
        return [
          c.id,
          {
            ...persisted,
            subagents: subagents.map(settleCachedSubagent),
            ...(delegationParent ? { delegationParent } : {}),
            ...(todos?.length ? { todos: todos.slice(0, 40) } : {}),
            ...(plan
              ? {
                  plan: {
                    mode: plan.mode,
                    status: plan.status,
                    updatedAt: plan.updatedAt,
                    ...(plan.title ? { title: plan.title.slice(0, 240) } : {}),
                    ...(plan.path ? { path: plan.path.slice(0, 512) } : {}),
                    ...(plan.plan ? { plan: plan.plan.slice(0, 16384) } : {}),
                  },
                }
              : {}),
            ...(goal
              ? {
                  goal: {
                    id: goal.id,
                    objective: goal.objective.slice(0, 1024),
                    status: goal.status,
                    updatedAt: goal.updatedAt,
                    ...(goal.progressSummary ? { progressSummary: goal.progressSummary.slice(0, 512) } : {}),
                    ...(goal.statusReason ? { statusReason: goal.statusReason.slice(0, 512) } : {}),
                    criteria: goal.criteria.slice(0, 30).map((cr) => ({
                      id: cr.id,
                      text: cr.text.slice(0, 512),
                      verified: cr.verified,
                      ...(cr.evidence ? { evidence: cr.evidence.slice(0, 512) } : {}),
                    })),
                  },
                }
              : {}),
            ...(contextUsage ? { contextUsage } : {}),
            ...(compactions?.length
              ? {
                  compactions: compactions.slice(-24).map((cm) => ({
                    ...cm,
                    ...(cm.summary ? { summary: cm.summary.slice(0, 2048) } : {}),
                  })),
                }
              : {}),
            ...(historyArtifacts?.length
              ? { historyArtifacts: historyArtifacts.slice(0, 64).map(stripArtifact) }
              : {}),
            ...(agentHandoffs?.length ? { agentHandoffs: agentHandoffs.slice(-16) } : {}),
            ...(forkedFrom ? { forkedFrom } : {}),
            ...(movedTo ? { movedTo } : {}),
            ...(linkOrigin ? { linkOrigin } : {}),
            messages: c.messages.slice(-48).map(({ streaming: _streaming, segments: _segments, ...m }) => ({
              ...m,
              ...(m.reasoning ? { reasoning: m.reasoning.slice(0, 8192) } : {}),
              ...(m.artifacts?.length ? { artifacts: m.artifacts.slice(0, 24).map(stripArtifact) } : {}),
              tools: m.tools?.map((tool) => compactToolForCache(tool, stripArtifact)),
              attachments: m.attachments?.map(({ name, mimeType }) =>
                mimeType ? { name, mimeType } : { name },
              ),
            })),
            hasMore: c.hasMore || c.messages.length > 48,
          },
        ]
      }),
    )
    const cache = {
      schema: 1,
      hostKeyId: this.state.hostKeyId,
      subjectId: this.subjectId,
      access: this.access,
      key: this.key,
      environmentId: this.state.environmentId,
      lastSync,
      shell: {
        sequence: this.directory.sequence,
        hasOlder: this.directory.hasOlder,
        threads,
        sets,
        bots,
        projects,
      },
      tasks,
      notices,
      unread,
      pending: pending.map(({ conversationId, runId, interactionId, kind, createdAt }) => ({
        conversationId,
        runId,
        interactionId,
        kind,
        createdAt,
      })),
      chats: compact,
    }
    // Host content can contain short-lived URLs. Never persist signed URLs or credentials.
    const snapshot = JSON.stringify(cache, (_key, value) =>
      typeof value === 'string' && !isPlain(value) ? '…' : value,
    )
    this.storage = this.storage
      .then(() => this.native.write(snapshotKey(this.key), snapshot))
      .catch(() => this.patch({ error: '无法保存离线缓存' }))
  }
  private async restore() {
    try {
      const text = await this.native.read(snapshotKey(this.key))
      if (!text || this.retired || this.restricted) return
      const cached = JSON.parse(text)
      if (
        cached.restricted === 'login' ||
        cached.restricted === 'approval' ||
        cached.restricted === 'mismatch'
      ) {
        if (cached.restricted === 'login' && this.loginCleared) {
          this.storage = this.storage.then(() => this.native.removeFile(snapshotKey(this.key))).catch(drop)
          return
        }
        this.restricted = cached.restricted
        this.patch({ status: cached.restricted })
        return
      }
      check(!cached.subjectId || cached.subjectId === this.subjectId)
      check(!cached.hostKeyId || cached.hostKeyId === this.state.hostKeyId)
      const { shell, tasks, notices, unread, pending, chats, lastSync } = readCache(
        cached,
        this.key,
        this.state.environmentId,
      )
      const settledChats = Object.fromEntries(
        Object.entries(chats).map(([cid, chat]) => [cid, settleCachedChat(chat)]),
      )
      this.access = str(cached.access)
      this.directory = shell
      this.cachedAt = lastSync
      this.patch({
        threads: shell.threads,
        hasOlder: shell.hasOlder,
        sets: shell.sets,
        projects: shell.projects,
        bots: shell.bots,
        tasks,
        notices,
        unread,
        pending,
        chats: settledChats,
        lastSync,
      })
    } catch {
      this.patch({ error: '离线缓存不可用，正在重新加载' })
    }
  }
  private get needsIntervention() {
    return this.restricted === 'login' || this.restricted === 'mismatch' || this.state.status === 'upgrade'
  }
  async start() {
    if (this.retired) return
    await Promise.all([
      this.restore(),
      this.journal.load().catch(() => this.patch({ error: '本地记录不可用，已暂停发送' })),
    ])
    this.restoring = false
    if (this.foreground && this.connected && !this.retired && !this.generation && !this.needsIntervention)
      void this.connect()
    else this.patch({})
  }
  private suspend(saveCache = true) {
    if (saveCache && this.timers.has('cache')) this.flushCache()
    const prev = this.generation
    this.generation = ''
    this.connecting = undefined
    this.routeProbe = undefined
    this.directorySequence = -1
    this.opening.clear()
    this.syncedWindows = new WeakSet()
    this.interactionsReady = false
    this.waitingFollowUps.clear()
    this.paging.clear()
    // The Host may finish a command after this socket dies. Release only
    // the wait for its reply. The journal owns recovery by original ID.
    // Retired sessions detach their journal and recover it on next startup.
    if (!this.retired) for (const reject of this.awaitingReplies) reject(failure('STALE'))
    this.awaitingReplies.clear()
    this.lookups.clear()
    this.pendingReads.clear()
    this.visibleLegacyWindow = undefined
    this.preview = undefined
    this.fetchingModels = undefined
    this.agentReads.clear()
    this.fileView?.stop()
    this.fileView = undefined
    this.watchWrites = Promise.resolve()
    this.dockFlags.clear()
    this.shellBatch = []
    this.recoveringEvents = []
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.reloadForce.clear()
    this.recovering = false
    this.refreshJob = undefined
    ++this.inboxSeq
    ++this.taskSeq
    if (prev) void this.native.disconnect(this.key, prev).catch(drop)
  }
  setActive(active: boolean, connected: boolean) {
    if (this.retired || (active === this.foreground && connected === this.connected)) return
    if ((!active || !connected) && this.viewing && this.generation && this.state.status === 'online' &&
        this.state.capabilities.reportView === true) {
      void this.native.reportView?.(this.key, this.generation, null)?.catch(drop)
    }
    this.foreground = active
    this.connected = connected
    if (active && connected) {
      if (!this.needsIntervention) void this.connect()
    } else {
      this.suspend()
      if (!this.needsIntervention) {
        const settledChats = Object.fromEntries(
          Object.entries(this.state.chats).map(([cid, chat]) => [cid, settleCachedChat(chat)]),
        )
        this.patch({
          status: 'offline',
          connectionError: connected ? undefined : 'OFFLINE',
          full: false,
          writable: false,
          canStop: false,
          inboxReady: false,
          chats: settledChats,
        })
      }
      if (active) void this.expire()
    }
  }
  setViewing(cid: string | null) {
    const next = cid ? id(cid) : null
    if (this.viewing === next) return
    if (this.viewing) {
      const loading = this.opening.get(this.viewing)
      if (loading) loading.viewing = false
    }
    this.viewing = next
    this.visibleLegacyWindow = undefined
    if (next !== null) {
      this.focus = next
    } else {
      clearTimeout(this.timers.get('viewLease'))
      this.timers.delete('viewLease')
      if (this.focus) this.focus = undefined
    }
    this.sendViewingLease()
  }
  private sendViewingLease() {
    clearTimeout(this.timers.get('viewLease'))
    this.timers.delete('viewLease')
    const g = this.generation
    // Some 4.0.9 Hosts close the entire socket on unknown frames. The same
    // version, push support and workspaceWatch do not negotiate report_view.
    // Local focus and HTTP markViewed must continue working without a lease.
    if (!this.live(g) || this.state.status !== 'online' || this.state.capabilities.reportView !== true) return
    void this.native.reportView?.(this.key, g, this.viewing)?.catch(drop)
    if (this.viewing) {
      this.timer('viewLease', 45000, () => this.sendViewingLease(), true)
    }
  }
  onPromotedToPrimary() {
    if (this.retired || !this.foreground || this.state.status !== 'online') return
    if (this.viewing) this.sendViewingLease()
    if (Date.now() - (this.state.lastInboxSync ?? 0) > 15000) {
      void this.inbox().catch(drop)
      this.backgroundData(false)
    }
  }
  flushPendingCache() {
    if (!this.retired && this.timers.has('cache')) this.flushCache()
  }
  checkRoute(changed = false) {
    if (this.retired || !this.foreground || !this.connected || this.connecting) return
    if (this.state.status === 'offline' && !this.restricted) {
      void this.connect()
    } else if (this.state.status === 'online' && this.native.checkConnection) {
      // Wi-Fi / cellular changes can arrive in bursts without going offline.
      // Join ordinary probes and retain one trailing check for the latest route.
      if (this.routeProbe) {
        this.routeProbe.changedAgain ||= changed
        return
      }
      const g = this.generation
      const probe = this.routeProbe = { changedAgain: false }
      void this.native.checkConnection(this.key, g).then(() => {
        if (!this.live(g) || probe.changedAgain || !changed) return
        // A healthy socket need not have delivered the last chat event. Use
        // the window cursor, and query receipts rather than replaying writes.
        if (this.focus) void this.resumeFocused(g, this.focus)
        if (this.state.tasks.some(t => t.runId || t.status === 'running')) this.scheduleTasks()
        const unknown = this.journal.entries.filter(e => e.state === 'unknown')
        // A status lookup started before the handoff may itself be the last
        // timed attempt. Keep one check behind it, on this authorization.
        for (const e of unknown) if (this.lookups.has(e.id)) this.scheduleReceipt(e.id)
        if (unknown.length) void this.reconcile().catch(drop)
      }).catch((err) => {
        if (!this.live(g)) return
        if (probe.changedAgain && errorCode(err) === 'NETWORK') return
        this.lost(err)
      }).finally(() => {
        if (this.routeProbe !== probe) return
        this.routeProbe = undefined
        if (this.live(g) && probe.changedAgain) this.checkRoute(true)
      })
    }
  }
  async close(clear: boolean, previous?: Promise<void>) {
    this.retired = true
    this.suspend(!clear)
    if (previous) await previous.catch(drop)
    await Promise.all([this.storage, this.journal.detach()])
    if (clear) {
      await Promise.all([this.native.removeFile(snapshotKey(this.key)), this.journal.clear()])
    }
  }
  private lost(error: unknown) {
    const code = errorCode(error)
    if (code === 'REVOKED') {
      this.revoked()
      return
    }
    this.suspend(code !== 'LOGIN' && code !== 'APPROVAL' && code !== 'MISMATCH')
    if (code === 'UPGRADE' || code === 'INVALID') this.priorWrite = false
    const status =
      code === 'MISMATCH'
        ? 'mismatch'
        : code === 'APPROVAL'
          ? 'approval'
          : code === 'UPGRADE'
            ? 'upgrade'
            : code === 'LOGIN'
              ? 'login'
              : 'offline'
    if (status === 'login' || status === 'approval' || status === 'mismatch') {
      if (status === 'login') this.loginCleared = false
      this.restricted = status
      this.windows.clear()
      this.directory = undefined
      this.priorWrite = false
      this.models = []
      this.positions = {}
      this.timeZone = undefined
      this.storage = this.storage
        .then(() => this.native.write(snapshotKey(this.key), JSON.stringify({ restricted: status })))
        .catch(drop)
      this.patch({
        projects: [],
        sets: [],
        threads: [],
        bots: [],
        pending: [],
        notices: [],
        unread: 0,
        tasks: [],
        chats: {},
        lastSync: undefined,
        lastInboxSync: undefined,
      })
    }
    const settledChats =
      status === 'offline'
        ? Object.fromEntries(
            Object.entries(this.state.chats).map(([cid, chat]) => [cid, settleCachedChat(chat)]),
          )
        : undefined
    this.patch({
      status,
      full: false,
      writable: false,
      canStop: false,
      inboxReady: false,
      error: reason(error),
      connectionError: code,
      ...(settledChats ? { chats: settledChats } : {}),
    })
    void this.expire()
    if (status === 'approval') {
      this.timer('reconnect', 5000, () => void this.connect())
    } else if (status === 'offline' && !this.needsIntervention) {
      const limit = Math.min(30000, 1000 * 2 ** Math.min(this.attempt++, 5))
      const jittered = Math.round(limit * (0.5 + Math.random() / 2))
      const retryHintSec = retryAfterSeconds(error)
      const delay = retryHintSec
        ? Math.max(jittered, Math.min(60000, retryHintSec * 1000))
        : jittered
      this.timer('reconnect', delay, () => void this.connect())
    }
  }
  connect() {
    if (this.connecting) return this.connecting
    if (this.retired || !this.foreground || !this.connected || this.restoring) return Promise.resolve()
    this.suspend()
    void this.expire()
    const g = (this.generation = this.uuid())
    const job = this.openConnection(g).finally(() => {
      if (this.live(g)) this.connecting = undefined
    })
    if (this.live(g)) this.connecting = job
    return job
  }
  // A router can reassign a computer's address while this phone sleeps.
  // Leave normal reconnect/backoff active during discovery. The native
  // transport checks subnet, original TLS pin and environment before it
  // updates the private catalog. Never dial a DNS-SD result from JS.
  private async locatePairedComputer(error: unknown) {
    const { lanAddress, kind, environmentId, base } = this.state
    const now = Date.now()
    if (
      !lanAddress || kind !== 'direct' || !this.native.relocateLan ||
      this.restricted || this.retired || !this.foreground || !this.connected ||
      this.scanningLan || (now >= this.lastLanSearch && now - this.lastLanSearch < 60000) ||
      !['NETWORK', 'LAN_UNREACHABLE', 'LAN_SUBNET'].includes(errorCode(error) ?? '')
    ) return
    this.scanningLan = true
    this.lastLanSearch = now
    try {
      await this.native.relocateLan()
      if (this.retired || !this.foreground || !this.connected) return
      const records = await this.native.catalog()
      if (this.retired || this.restricted || !this.foreground || !this.connected ||
          this.state.lanAddress !== lanAddress) return
      const next = records.hosts.find((h) =>
        h.id === this.key && h.environmentId === environmentId && h.kind === kind &&
        h.base === base && h.subjectId === this.subjectId,
      )?.lanAddress
      if (!next || next === lanAddress) return
      this.updateAddress(next)
      if (this.state.status === 'offline') this.checkRoute()
    } finally {
      this.scanningLan = false
    }
  }
  private async openConnection(g: string) {
    this.patch({
      status: this.restricted ?? 'connecting',
      connectionError: undefined,
      taskListChecked: false,
      directoryReady: false,
      full: false,
      writable: false,
      canStop: false,
      inboxReady: false,
    })
    let dialing = true
    try {
      const d = await this.native.connect(this.key, g)
      dialing = false
      if (!this.live(g)) return
      if (
        d.environmentId !== this.state.environmentId ||
        d.subjectId !== this.subjectId ||
        (this.state.hostKeyId && this.state.hostKeyId !== d.hostKeyId) ||
        (d.hostKeyId && !this.consistent(d.hostKeyId))
      )
        throw failure('MISMATCH')
      if (d.protocolVersion !== 1) throw failure('UPGRADE')
      this.full = d.scopes?.includes('environment:full') === true
      const access = JSON.stringify([...new Set(d.scopes ?? [])].sort())
      // Older caches have no scope tag. Never resume them under a restricted grant.
      if ((this.access && this.access !== access) || (!this.access && this.directory && !this.full)) {
        this.windows.clear()
        this.directory = undefined
        this.positions = {}
        this.models = []
        this.focus = undefined
        this.timeZone = undefined
        this.storage = this.storage.then(() => this.native.removeFile(snapshotKey(this.key))).catch(drop)
        this.patch({
          projects: [],
          sets: [],
          bots: [],
          threads: [],
          tasks: [],
          chats: {},
          notices: [],
          pending: [],
          unread: 0,
          lastSync: undefined,
          lastInboxSync: undefined,
          notificationsEnabled: false,
        })
      }
      if (this.journal.ready && (this.restricted || (this.access && this.access !== access))) {
        this.priorWrite = false
        await this.journal.pauseQueued()
        if (!this.live(g)) return
      }
      this.access = access
      const capabilities: Host['capabilities'] = {
        ...d.capabilities,
        workspaceWatch: this.full && d.workspaceWatch === true,
      }
      // A new grant may expose a different catalog, even on the same host.
      this.models = []
      this.timeZone = undefined
      if (!this.full) {
        capabilities.conditionalChatConsent = false
        capabilities.conditionalChatStop = false
        capabilities.conditionalAutomationCancel = false
        capabilities.botGroups = false
        capabilities.mobileCatalog = false
        this.patch({ notices: [], unread: 0, notificationsEnabled: false })
      }
      const writable =
        (this.full || d.scopes?.includes('access:write') === true) &&
        this.journal.ready &&
        capabilities.commandReceipts === true &&
        capabilities.commandStatusLookup === true
      this.priorWrite = writable
      this.restricted = undefined
      this.loginCleared = false
      this.patch({
        status: 'online',
        full: this.full,
        writable,
        canStop: writable && capabilities.conditionalChatStop === true,
        hostKeyId: d.hostKeyId,
        label:
          (this.state.kind === 'link' || this.state.learned === true) && this.state.label
            ? this.state.label
            : d.label,
        machine: d.platform.machine ?? 'unknown',
        os: d.platform.os,
        serverVersion: d.serverVersion,
        capabilities,
        error: this.journal.ready ? undefined : '本地记录不可用，已暂停发送',
      })
      const cursor = Date.now() - this.cachedAt < 86400000 ? this.directory?.sequence : undefined
      this.timer('watch', 4500, () => void this.resync())
      await this.native.subscribe(this.key, g, cursor)
      if (!this.live(g)) return
      if (this.viewing) this.sendViewingLease()
      this.lookupAttempt = 0
      const resume = this.focus ? this.resumeFocused(g, this.focus) : undefined
      void this.inbox().catch(drop)
      void this.reconcile().catch(drop)
      void this.expire()
      if (resume) {
        // Let the visible chat use the first Link round trip. A stuck chat
        // must not prevent the rest of the device from becoming usable.
        this.timer('backgroundData', 1500, () => this.backgroundData(true))
        void resume.then(() => {
          if (!this.live(g) || !this.timers.has('backgroundData')) return
          clearTimeout(this.timers.get('backgroundData'))
          this.timers.delete('backgroundData')
          this.backgroundData(true)
        })
      } else this.backgroundData(true)
      this.timer('periodic', 45000, this.periodic)
    } catch (error) {
      if (!this.live(g)) return
      this.lost(error)
      if (dialing) void this.locatePairedComputer(error).catch(drop)
    }
  }
  // A failed foreground read used to leave cached messages on screen until
  // another event arrived. Retry just the read, within this connection and
  // focus. A manual refresh, suspension or a replacement window supersedes it.
  private async resumeFocused(g: string, cid: string, attempt = 0): Promise<void> {
    if (!this.live(g) || this.focus !== cid || this.state.status !== 'online') return
    const window = this.windows.get(cid)
    // Joining an older read handles its errors but cannot cover a gap that
    // opened after the server took its snapshot. Coalesce signals on the read.
    const pending = this.opening.get(cid)
    if (pending?.catchUp) return
    if (pending) pending.catchUp = true
    try {
      await this.open(cid)
    } catch (error) {
      const delay = [600, 2000][attempt]
      if (delay === undefined || !this.live(g) || this.focus !== cid ||
          !['NETWORK', 'TIMEOUT', 'RATE_LIMITED'].includes(errorCode(error) ?? '')) return
      this.timer('resumeFocus', Math.max(delay, (retryAfterSeconds(error) ?? 0) * 1000), () => {
        if (window === this.windows.get(cid) && !this.opening.has(cid)) void this.resumeFocused(g, cid, attempt + 1)
      }, true)
    }
  }
  private periodic = () => {
    const hasPendingJournal = this.journal.entries.some(
      (e) => e.state === 'unknown' || e.state === 'sending' || e.state === 'queued',
    )
    if (this.isPrimaryRoute() || hasPendingJournal) {
      void this.inbox().catch(drop)
      this.backgroundData(false)
    }
    this.timer('periodic', 45000, this.periodic)
  }
  private updateModels() {
    if (this.state.capabilities.mobileCatalog !== true) return Promise.resolve()
    if (this.fetchingModels) return this.fetchingModels
    const g = this.generation
    this.fetchingModels = this.request()('mobile_catalog')
      .then((raw) => {
        if (!this.live(g)) return
        const catalog = work.catalog(raw)
        this.models = catalog.models
        this.timeZone = catalog.timeZone
        this.patch({ tasks: this.state.tasks.map((t) => ({ ...t, timeZone: this.timeZone })) })
      })
      .finally(() => {
        if (this.live(g)) this.fetchingModels = undefined
      })
    return this.fetchingModels
  }
  builtinAgents(): Agent[] {
    if (this.retired || !this.live(this.generation) || this.state.status !== 'online' ||
        !this.full || this.state.capabilities.mobileCatalog !== true || !this.models.length) return []
    return work.builtinAgents(this.models.map(model => ({ ...model })))
  }
  agents(projectId?: string) {
    const current = this.agentReads.get(projectId)
    if (current) return current
    const request = this.readAgents(projectId).finally(() => {
      if (this.agentReads.get(projectId) === request) this.agentReads.delete(projectId)
    })
    this.agentReads.set(projectId, request)
    return request
  }
  private async readAgents(projectId?: string) {
    const g = this.generation
    const rpc = this.request()
    if (!this.models.length || this.fetchingModels) await this.updateModels().catch(drop)
    const result = await work.agents(rpc, this.models, projectId)
    check(this.live(g), 'STALE')
    return result
  }
  private backgroundData(initial: boolean) {
    if (!initial || !this.models.length) void this.updateModels().catch(drop)
    void this.tasks().catch(drop)
    this.refreshPins()
  }
  private pinRevision = 0
  private refreshPins() {
    if (this.state.status !== 'online') return
    const g = this.generation
    const revision = ++this.pinRevision
    void this.request()('chat_get_conversation_pins')
      .then((raw) => {
        if (!this.live(g) || revision !== this.pinRevision) return
        this.positions = pins(raw)
        this.patch({ threads: orderThreads(this.state.threads, this.positions) })
      })
      .catch(drop)
  }
  request(write = false): RPC {
    const g = this.generation
    return async (cmd, args = {}, commandId) => {
      if (!this.live(g) || this.state.status !== 'online') throw failure('OFFLINE')
      if ((write || commandId) && !this.state.writable) throw failure('DENIED')
      try {
        const result = await this.native.rpc(this.key, g, cmd, args, commandId)
        if (!this.live(g)) throw failure('STALE')
        if (
          cmd === 'chat_sync_state' &&
          record(result) &&
          typeof result.protocolVersion === 'number' &&
          result.protocolVersion !== 1
        )
          throw failure('UPGRADE')
        return result
      } catch (error) {
        if (!this.live(g)) throw failure('STALE')
        if (['REVOKED', 'LOGIN', 'APPROVAL', 'UPGRADE', 'MISMATCH'].includes(errorCode(error) ?? ''))
          this.lost(error)
        throw error
      }
    }
  }
  watchFiles(location: FileLocation, show: (result: FileResult) => void) {
    const g = this.generation
    this.fileView?.stop()
    const watchId = ++this.watchId
    const { workdir, path, search } = location
    const track = !search && this.state.full && this.dockFlags.has(workdir)
    const supported = track && this.state.capabilities.workspaceWatch === true && this.native.workspaceWatch
    // Native bridge requests may run concurrently. A late unwatch would cancel
    // the next directory because the Host has one subscription per socket.
    const control = (enabled: boolean) => {
      this.watchWrites = this.watchWrites
        .then(() => {
          if (!this.live(g) || (enabled && this.watchId !== watchId)) return
          return this.native.workspaceWatch!(this.key, g, enabled ? watchId : 0, workdir, path ? [path] : [])
        })
        .catch(() => {
          if (enabled && this.live(g)) this.fileView?.receive(watchId, 'unavailable')
        })
    }
    const view = observeFiles(this.request(), location, show, watchId, track, supported ? control : undefined)
    this.fileView = view
    return () => {
      view.stop()
      if (this.fileView === view) this.fileView = undefined
    }
  }
  // Host grants depend on the proof key and canonical workspace. Never
  // carry flags across a reconnect or reuse them for a different workdir.
  async development(cmd: string, args: Row, receipt: boolean, transient: boolean) {
    const g = this.generation
    const rpc = this.request(transient || receipt)
    const terminal = cmd.startsWith('dock_terminal_')
    const preview = cmd === 'dock_project_preview'
    if (terminal || preview) check(this.state.full && this.state.writable, 'DENIED')
    if (cmd === 'dock_capabilities' || terminal || preview || cmd === 'dock_fs_page') {
      const workdir = id(args.workdir)
      let flags = this.dockFlags.get(workdir)
      if (!flags || cmd === 'dock_capabilities') {
        flags = object(await rpc('dock_capabilities', { workdir, conversationId: args.conversationId }))
        check(this.live(g), 'STALE')
        this.dockFlags.set(workdir, { ...flags })
      }
      if (cmd === 'dock_capabilities') return flags
      check(flags[terminal ? 'terminal' : preview ? 'projectPreview' : 'filePages'] === true, 'DENIED')
    }
    if (receipt) {
      const conversationId = id(args.conversationId ?? args.sessionId)
      const job =
        cmd === 'dock_terminal_create' ? 'terminal:' + conversationId : 'close:' + id(args.sessionId)
      return this.exclusive(job, async () => (await this.write({ command: cmd, args, conversationId })).value)
    }
    return rpc(cmd, args)
  }
  private setDirectory(shell: Shell) {
    // A delayed snapshot from an earlier subscription must not undo a newer
    // event. A fresh connection may legitimately start at a lower cursor.
    if (shell.sequence < this.directorySequence) return false
    this.directorySequence = shell.sequence
    if (this.preview) {
      const cid = this.preview.cid
      if (this.directory?.threads.find((t) => t.id === cid) !== shell.threads.find((t) => t.id === cid))
        this.preview.stale = true
    }
    const prevThreads = new Map(this.directory?.threads.map((t) => [t.id, t]))
    const nextThreads = new Map(shell.threads.map((t) => [t.id, t]))
    // Directory recovery may be our only signal when the run event was missed.
    this.checkRunReceipts(cid =>
      prevThreads.get(cid)?.status === 'running' && nextThreads.get(cid)?.status === 'idle',
    )
    let nextChats: Record<string, Chat> | undefined
    for (const [cid, chat] of Object.entries(this.state.chats)) {
      const nextThread = nextThreads.get(cid)
      const prevThread = prevThreads.get(cid)
      const chatActive = Boolean(chat.runId) || chat.messages.some((m) => m.streaming)
      if (chatActive && nextThread?.status !== 'running') {
        if (!this.windows.has(cid) && !this.opening.has(cid) && this.focus !== cid) {
          const settled = settleCachedChat(chat)
          if (settled !== chat) {
            nextChats ??= { ...this.state.chats }
            nextChats[cid] = settled
          }
        } else {
          this.timer('reconcile-chat:' + cid, 250, () => {
            const curThread = this.directory?.threads.find((t) => t.id === cid)
            if (curThread?.status === 'running') return
            const curChat = this.state.chats[cid]
            const w = this.windows.get(cid)
            const stillActive =
              Boolean(w?.chat.runId || curChat?.runId) ||
              Boolean(w?.chat.messages.some((m) => m.streaming) || curChat?.messages.some((m) => m.streaming))
            if (!stillActive) return
            if (this.focus === cid && this.state.status === 'online') {
              this.reload(cid, true)
            } else {
              this.windows.delete(cid)
              if (curChat) {
                const settled = settleCachedChat(curChat)
                if (settled !== curChat) {
                  this.patch({ chats: { ...this.state.chats, [cid]: settled } })
                  this.persist()
                }
              }
            }
          })
        }
      } else if (
        this.focus === cid &&
        prevThread?.status !== 'running' &&
        nextThread?.status === 'running' &&
        !chat.runId
      ) {
        this.timer('reconcile-chat:' + cid, 250, () => {
          const curThread = this.directory?.threads.find((t) => t.id === cid)
          if (
            this.focus === cid &&
            this.state.status === 'online' &&
            curThread?.status === 'running' &&
            !this.windows.get(cid)?.chat.runId &&
            !this.state.chats[cid]?.runId
          ) {
            this.reload(cid, false)
          }
        })
      }
    }
    // Sending subscribe does not prove that the host can sustain a connection.
    // A disconnect cancels this timer together with all work of this generation.
    if (this.attempt && !this.state.directoryReady)
      this.timer('healthy', 25000, () => { this.attempt = 0 })
    this.directory = shell
    this.cachedAt = Date.now()
    this.patch({
      hasOlder: shell.hasOlder,
      projects: shell.projects,
      sets: shell.sets,
      bots: shell.bots,
      threads: orderThreads(shell.threads, this.positions),
      ...(nextChats ? { chats: nextChats } : {}),
      lastSync: this.cachedAt,
      directoryReady: true,
    })
    clearTimeout(this.timers.get('watch'))
    this.timers.delete('watch')
    this.persist()
    if (this.journal.entries.some((e) => e.state === 'queued')) void this.drain().catch(drop)
    return true
  }
  async resync(includeAll = false) {
    if (this.state.status !== 'online') return
    const g = this.generation
    const previous = this.refreshJob
    if (previous) {
      await previous.promise
      if (includeAll && !previous.all && this.live(g)) await this.resync(true)
      return
    }
    const job = { all: includeAll, promise: this.readDirectory(g, includeAll) }
    this.refreshJob = job
    try {
      await job.promise
    } finally {
      if (this.refreshJob === job) this.refreshJob = undefined
    }
  }
  private async readDirectory(g: string, includeAll: boolean) {
    this.recovering = true
    this.shellBatch = []
    this.recoveringEvents = []
    try {
      const value = await this.native.shell(this.key, g, undefined, includeAll)
      if (!this.live(g)) return
      let next = applyDirectory(this.directory, value)
      if (this.recoveringEvents.length) {
        const buffered = this.recoveringEvents
        this.recoveringEvents = []
        try {
          next = applyDirectory(next, { type: 'shell_events', events: buffered })
        } catch {
          // If buffered WS frames had a gap above the HTTP snapshot, subscribe below replays from next.sequence.
        }
      }
      this.setDirectory(next)
      if (!this.live(g)) return
      // A transport can synchronously deliver frames while subscribing.
      this.recovering = false
      await this.native.subscribe(this.key, g, this.directorySequence, includeAll)
    } catch (error) {
      if (this.live(g)) this.lost(error)
    } finally {
      if (this.live(g)) {
        this.recovering = false
        this.recoveringEvents = []
      }
    }
  }
  private inspectShellMutations(events: unknown[], frame?: Row) {
    const deletedIds: string[] = []
    let pinsTouched = false
    const scanEvent = (item: unknown) => {
      if (!record(item)) return
      const kind = str(item.aggregateKind) ?? ''
      if (kind !== 'conversation' && kind !== 'thread') return
      const cid = str(item.aggregateId)
      const eventType = (str(item.eventType) ?? '').toLowerCase()
      const payload = item.payload
      const payloadRec = record(payload) ? payload : undefined
      const rowRec = payloadRec && record(payloadRec.row) ? payloadRec.row : payloadRec
      if (
        cid &&
        (eventType.endsWith('deleted') ||
          eventType.endsWith('removed') ||
          eventType.includes('delete') ||
          eventType.includes('remove') ||
          payload === null ||
          payloadRec?.deleted === true)
      ) {
        deletedIds.push(cid)
        return
      }
      if (
        rowRec &&
        (rowRec.pinned !== undefined || rowRec.isPinned !== undefined || rowRec.is_pinned !== undefined)
      ) {
        pinsTouched = true
      }
    }
    for (const ev of events) scanEvent(ev)
    if (frame) {
      const fType = frame.type ?? 'shell_' + String(frame.mode)
      if (fType === 'shell_event') scanEvent(frame.event)
      else if (fType === 'shell_events') {
        const list = Array.isArray(frame.events) ? frame.events : Array.isArray(frame.items) ? frame.items : []
        for (const ev of list) scanEvent(ev)
      } else if (fType === 'shell_changes' && Array.isArray(frame.rows)) {
        for (const r of frame.rows) {
          if (!record(r)) continue
          const kind = str(r.aggregateKind ?? r.entity) ?? ''
          if (kind !== 'conversation' && kind !== 'thread') continue
          const cid = str(r.aggregateId ?? r.id)
          if (cid && (r.deleted === true || r.row === null)) {
            deletedIds.push(cid)
          } else if (record(r.row)) {
            if (r.row.pinned !== undefined || r.row.isPinned !== undefined || r.row.is_pinned !== undefined) {
              pinsTouched = true
            }
          }
        }
      }
    }
    return { deletedIds, pinsTouched }
  }
  private evictDeletedConversations(deletedIds: string[]) {
    if (!deletedIds.length) return
    let nextChats: Record<string, Chat> | undefined
    for (const cid of deletedIds) {
      this.windows.delete(cid)
      const load = this.opening.get(cid)
      if (load) load.deleted = true
      this.opening.delete(cid)
      if (this.viewing === cid) this.setViewing(null)
      if (this.focus === cid) this.focus = undefined
      this.reloadForce.delete(cid)
      for (const name of ['load:', 'reconcile-chat:', 'irc:', 'subagents:', 'batch:']) {
        clearTimeout(this.timers.get(name + cid))
        this.timers.delete(name + cid)
      }
      if (this.preview?.cid === cid) this.preview = undefined
      if (cid in this.state.chats) {
        nextChats ??= { ...this.state.chats }
        delete nextChats[cid]
      }
    }
    if (nextChats) {
      this.patch({ chats: nextChats })
      this.persist()
    }
  }
  drainRestoredQueuedTexts(cid: string): string[] {
    const chat = this.state.chats[cid]
    const texts = chat?.restoredQueuedTexts
    if (!texts?.length) return []
    const win = this.windows.get(cid)
    if (win?.chat.restoredQueuedTexts?.length) {
      win.chat = { ...win.chat, restoredQueuedTexts: undefined }
    }
    this.patch({
      chats: {
        ...this.state.chats,
        [cid]: { ...chat, restoredQueuedTexts: undefined },
      },
    })
    return texts.slice()
  }
  patchLocalConversation(cid: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) {
    const nextThreads = this.state.threads.some((t) => t.id === cid)
      ? this.state.threads.map((t) =>
          t.id === cid
            ? {
                ...t,
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
                ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
              }
            : t,
        )
      : this.state.threads
    const existingChat = this.state.chats[cid]
    const nextChats = existingChat
      ? {
          ...this.state.chats,
          [cid]: {
            ...existingChat,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
          },
        }
      : this.state.chats
    const win = this.windows.get(cid)
    if (win) {
      win.chat = {
        ...win.chat,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      }
    }
    this.patch({ threads: nextThreads, chats: nextChats })
    if (patch.pinned !== undefined) this.timer('pins', 80, () => this.refreshPins())
    this.persist()
  }
  removeLocalConversation(cid: string) {
    this.evictDeletedConversations([cid])
    if (this.state.threads.some((t) => t.id === cid)) {
      this.patch({ threads: this.state.threads.filter((t) => t.id !== cid) })
      this.persist()
    }
  }
  private flushDirectory(g: string, frame?: Row) {
    if (!this.live(g) || this.recovering) return
    const events = this.shellBatch
    this.shellBatch = []
    if (!events.length && !frame) return
    const { deletedIds, pinsTouched } = this.inspectShellMutations(events, frame)
    try {
      let result = this.directory
      if (events.length) result = applyDirectory(result, { type: 'shell_events', events })
      if (frame) {
        const next = applyDirectory(result, frame)
        // A snapshot can arrive in the same frame as a pending WS batch.
        if (!events.length || !result || next.sequence >= result.sequence) result = next
      }
      check(result)
      if (!this.setDirectory(result)) return
      if (deletedIds.length) this.evictDeletedConversations(deletedIds)
      if (pinsTouched) this.timer('pins', 150, () => this.refreshPins())
      if (result.sequence > 0 && (events.length || frame?.type !== 'shell_ancestor_backfill'))
        void this.native.ack(this.key, g, result.sequence).catch(() => {
          if (this.live(g)) this.lost(failure('NETWORK'))
        })
    } catch {
      void this.resync()
    }
  }
  event({ generation: g, frame }: TransportEvent) {
    if (!this.live(g)) return
    const type = str(frame.type)
    if (type === 'session_revoked' || type === 'disconnected') {
      this.lost(failure(type === 'session_revoked' ? 'REVOKED' : 'NETWORK'))
    } else if (type === 'workspace_activity') {
      this.fileView?.receive(frame.id, frame.state)
    } else if (type?.startsWith('shell_')) {
      if (this.recovering) {
        if (type === 'shell_event' && this.recoveringEvents.length < 64) {
          this.recoveringEvents.push(frame.event)
        }
        return
      }
      if (type === 'shell_event') {
        this.shellBatch.push(frame.event)
        // One reducer pass and high-water ACK per negotiated window, bounded by one frame.
        if (this.shellBatch.length >= 16) this.flushDirectory(g)
        else this.timer('directory', 12, () => this.flushDirectory(g))
      } else this.flushDirectory(g, frame)
    } else if (type === 'chat_protocol') {
      if (
        record(frame.event) &&
        typeof frame.event.protocolVersion === 'number' &&
        frame.event.protocolVersion !== 1
      ) {
        this.lost(failure('UPGRADE'))
        return
      }
      try {
        this.receive(eventValue(frame.event))
      } catch {
        if (this.focus) this.reload(this.focus)
      }
    } else if (type === 'tauri_event') {
      if (frame.event === 'device-notifications-changed')
        this.timer('inbox', 120, () => void this.inbox().catch(drop))
      if (frame.event === 'chat-protocol-channel-reset') {
        if (this.focus) this.reload(this.focus, false)
        this.timer('inbox', 120, () => void this.inbox().catch(drop))
      }
      if (
        frame.event === 'bots-changed' ||
        frame.event === 'bot-peer-changed' ||
        frame.event === 'bot-direct-message-changed'
      ) {
        if (frame.event !== 'bots-changed') {
          this.patch({ collaborationSeq: (this.state.collaborationSeq ?? 0) + 1 })
        }
        this.timer('bots', 300, () => void this.resync())
      }
      if (['scheduled-tasks-changed', 'automation-run', 'automation-changed'].includes(String(frame.event)))
        this.scheduleTasks()
      if (frame.event === 'subagent-irc') {
        const cid = record(frame.payload) ? str(frame.payload.conversationId ?? frame.payload.conversation_id) : undefined
        const target = cid && cid in this.state.chats ? cid : this.focus
        if (target) this.timer('irc:' + target, 180, () => this.reload(target, false))
      }
    }
  }
  async markRead(noticeId: string) {
    const existing = this.pendingReads.get(noticeId)
    if (existing) return existing
    const notice = this.state.notices.find((n) => n.id === noticeId)
    check(notice, 'STALE')
    if (notice.read) return
    check(this.state.writable, 'DENIED')
    return this.markNoticesRead([noticeId])
  }
  private markNoticesRead(ids: string[]) {
    const g = this.generation
    const selected = new Set(ids)
    const marking = this.request(true)('device_notifications_read', { ids }, this.uuid())
      .then(() => {
        if (!this.live(g)) return
        let count = 0
        const notices = this.state.notices.map(n => {
          if (n.read || !selected.has(n.id)) return n
          count++
          return { ...n, read: true }
        })
        if (count) {
          this.patch({ notices, unread: Math.max(0, this.state.unread - count) })
          this.syncDeliveredPushNotices()
          this.persist()
        }
        void this.inbox().catch(drop)
      })
      .finally(() => {
        if (!this.live(g)) return
        for (const id of ids) if (this.pendingReads.get(id) === marking) this.pendingReads.delete(id)
        this.changed()
      })
    for (const id of ids) this.pendingReads.set(id, marking)
    this.changed()
    return marking
  }
  async verifyInbox() {
    const generation = this.generation
    try {
      await this.inbox(true)
    } catch (error) {
      // A WS invalidation can supersede the tap's read during cold startup.
      // Never retry across a new grant or connection.
      if (errorCode(error) !== 'STALE' || !this.live(generation)) throw error
      await this.inbox(true)
    }
  }
  async inbox(strict = false) {
    const seq = ++this.inboxSeq
    const rpc = this.request()
    let feedFailed = false
    const feed = this.full
      ? rpc('device_notifications')
          .then((raw) => {
            if (seq === this.inboxSeq) {
              this.patch({
                ...noticeRows(raw, this.state.environmentId),
                inboxReady: true,
                lastInboxSync: Date.now(),
              })
              this.syncDeliveredPushNotices()
            }
          })
          .catch(() => {
            feedFailed = true
            if (seq === this.inboxSeq) this.patch({ inboxReady: false })
          })
      : Promise.resolve()
    const pending = pendingRows(
      await rpc('device_pending_interactions'),
      this.state.pending,
      Date.now(),
      this.state.environmentId,
    )
    if (strict) check(seq === this.inboxSeq, 'STALE')
    if (seq !== this.inboxSeq) return
    // Notification delivery can finish independently of this read.
    this.interactionsReady = true
    this.patch({ pending })
    const need = [
      ...new Set(
        pending.filter((p) => !p.title && !p.questions && p.kind !== 'consent').map((p) => p.conversationId),
      ),
    ]
    await Promise.all([
      feed,
      ...need.map(async (cid) => {
        const result = syncValue(await rpc('chat_sync_state', syncRequest(cid)), cid)
        if (seq === this.inboxSeq) this.enrich(requests(result))
      }),
    ])
    if (strict) {
      check(seq === this.inboxSeq, 'STALE')
      check(!feedFailed, 'NETWORK')
    }
    // Do not let the read receipt's reconciliation supersede the pending
    // interaction half of the very same strict inbox read.
    if (!feedFailed && seq === this.inboxSeq) this.acknowledgeVisibleNotices()
    this.persist()
  }
  private syncDeliveredPushNotices() {
    if (!this.native.syncPushNotices || !this.state.inboxReady) return
    const activeIds = new Set<string>()
    for (const n of this.state.notices) {
      if (!n.read && !this.pendingReads.has(n.id)) activeIds.add(n.id)
    }
    void this.native.syncPushNotices(this.key, [...activeIds]).catch(drop)
  }
  private acknowledgeVisibleNotices() {
    const window = this.visibleLegacyWindow
    if (!window || this.viewing !== window.cid || this.focus !== window.cid ||
        this.state.capabilities.reportView === true || !this.state.full ||
        !this.state.writable || !this.state.inboxReady || !this.live(this.generation)) return
    // Window markViewed updates the thread on older Hosts, but their
    // notification inbox needs an explicit acknowledgement by notification ID.
    // Remember attempts for this open only. A delayed feed or a lost reply
    // must not trigger an infinite sequence of writes and inbox refreshes.
    const ids = this.state.notices.filter(n => !n.read && n.conversationId === window.cid &&
      !n.interactionId && !this.pendingReads.has(n.id) && !window.attempted.has(n.id) &&
      (n.kind === 'completed' || n.kind === 'failed' || n.kind === 'interrupted')).map(n => n.id).slice(0, 200)
    if (!ids.length) return
    for (const id of ids) window.attempted.add(id)
    void this.markNoticesRead(ids).catch(drop)
  }
  private markConversationViewedOptimistic(cid: string) {
    const legacy = this.state.capabilities.reportView !== true
    this.visibleLegacyWindow = legacy ? { cid, attempted: new Set() } : undefined
    if (legacy) this.acknowledgeVisibleNotices()
    let unread = this.state.unread
    let noticesChanged = false
    const notices = this.state.notices.map((n) => {
      if (
        !legacy && !n.read && !n.interactionId &&
        n.conversationId === cid &&
        (n.kind === 'completed' || n.kind === 'failed' || n.kind === 'interrupted')
      ) {
        noticesChanged = true
        unread = Math.max(0, unread - 1)
        return { ...n, read: true }
      }
      return n
    })
    const threadUnread = this.state.threads.some((t) => t.id === cid && t.unread)
    const threads = threadUnread
      ? this.state.threads.map((t) => (t.id === cid && t.unread ? { ...t, unread: false } : t))
      : undefined
    if (noticesChanged || threads) {
      if (threads && this.directory) {
        this.directory = {
          ...this.directory,
          threads: this.directory.threads.map((t) => (t.id === cid && t.unread ? { ...t, unread: false } : t)),
        }
      }
      this.patch({
        ...(noticesChanged ? { notices, unread } : {}),
        ...(threads ? { threads } : {}),
      })
      if (noticesChanged) this.syncDeliveredPushNotices()
      this.persist()
    }
  }
  private enrich(details: Pending[]) {
    if (!details.length) return
    this.patch({
      pending: this.state.pending.map((p) => {
        const next = details.find((d) => sameRequest(d, p))
        return next ? { ...next, createdAt: p.createdAt } : p
      }),
    })
  }
  async verifyApproval(p: Pending) {
    // The inbox contains identifiers only. Recheck the actual tool and
    // displayed arguments before making a decision for this interaction.
    const g = this.generation
    const cid = p.conversationId
    const details = requests(syncValue(await this.request()('chat_sync_state', syncRequest(cid)), cid))
    check(this.live(g), 'STALE')
    this.enrich(details)
    check(
      details.some((d) => sameApproval(d, p)),
      'STALE',
    )
  }
  private scheduleTasks() {
    this.timer('tasks', 200, () => void this.tasks().catch(drop))
  }
  async tasks() {
    const seq = ++this.taskSeq
    const rpc = this.request()
    const [a, b] = await Promise.allSettled([
      rpc('scheduled_tasks_snapshot').then((raw) => work.schedules(raw, this.timeZone)),
      rpc('automation_list')
        .then((raw) => work.automations(raw, this.timeZone))
        .then((list) =>
          this.state.capabilities.conditionalAutomationCancel === true
            ? work.activeAutomationRuns(rpc, list)
            : list,
        ),
    ])
    if (seq !== this.taskSeq || this.state.status !== 'online') return
    const tasks = [
      ...(a.status === 'fulfilled' ? a.value : this.state.tasks.filter((t) => t.kind === 'schedule')),
      ...(b.status === 'fulfilled' ? b.value : this.state.tasks.filter((t) => t.kind === 'automation')),
    ].map((t) => (t.timeZone === this.timeZone ? t : { ...t, timeZone: this.timeZone }))
    this.patch({
      tasks,
      taskListChecked: true,
      ...(a.status === 'rejected' || b.status === 'rejected' ? { error: '部分任务未同步' } : {}),
    })
    this.persist()
  }

  private publishChat(w: Window) {
    const cid = w.chat.id
    if (this.windows.get(cid) !== w) return
    const batchKey = 'batch:' + cid
    if (this.timers.has(batchKey)) {
      clearTimeout(this.timers.get(batchKey))
      this.timers.delete(batchKey)
    }
    const chats = { ...this.state.chats, [cid]: w.chat }
    for (const key of Object.keys(chats))
      if (Object.keys(chats).length > 12 && !this.windows.has(key)) delete chats[key]
    this.patch({ chats })
    this.persist()
  }
  private reload(cid: string, force = true, delay = 120) {
    const replace = (force && !this.reloadForce.has(cid)) || delay < 120
    if (force) this.reloadForce.add(cid)
    this.timer(
      'load:' + cid,
      delay,
      () => {
        const useForce = force || this.reloadForce.has(cid)
        this.reloadForce.delete(cid)
        if (!useForce && this.focus === cid) void this.resumeFocused(this.generation, cid)
        else void this.open(cid, undefined, useForce, false).catch(drop)
      },
      replace,
    )
  }
  private receive(event: ChatProtocolEvent) {
    const cid = event.conversationId
    if (this.preview?.cid === cid) this.preview.stale = true
    if (event.scope === 'run' && ['run_completed', 'run_failed', 'run_cancelled'].includes(event.type)) {
      this.checkRunReceipts(id => id === cid, event.runId)
    }
    if (
      event.scope === 'run' &&
      [
        'user_prompt_requested',
        'user_prompt_resolved',
        'session_consent_requested',
        'session_consent_resolved',
        'tool_approval_requested',
        'tool_approval_withdrawn',
        'run_completed',
        'run_failed',
        'run_cancelled',
      ].includes(event.type)
    ) {
      this.timer('inbox', 80, () => void this.inbox().catch(drop))
    }
    if (event.type === 'subagent_activity_added' || event.type === 'subagent_updated')
      this.timer('subagents:' + cid, 250, () => void this.delegations(cid).catch(drop))
    const load = this.opening.get(cid)
    if (load) {
      if (load.buffer.length >= 500) load.retry = true
      else load.buffer.push(event)
      return
    }
    const w = this.windows.get(cid)
    if (!w) {
      if (event.scope === 'conversation' && event.type === 'conversation_updated') {
        const cached = this.state.chats[cid]
        if (cached && event.revision > cached.revision) {
          if (this.focus === cid) this.reload(cid, true)
          else if (Boolean(cached.archived) !== event.archived) {
            this.patch({ chats: { ...this.state.chats, [cid]: { ...cached, archived: event.archived } } })
          }
        }
      }
      return
    }
    const state = applyEvent(w, event)
    if (state === 'gap')
      this.reload(cid, event.type === 'stream_attempt_discarded' || event.type === 'conversation_updated')
    if (state === 'settled') {
      this.publishChat(w)
      this.reload(cid, true, 40)
    }
    if (state === 'changed')
      this.timer('batch:' + cid, 40, () => {
        const current = this.windows.get(cid)
        if (current) this.publishChat(current)
      })
  }
  private async readWindow(rpc: RPC, cid: string, anchor?: string, markViewed = false) {
    const raw = await rpc('chat_get_conversation_window', {
      conversationId: cid,
      anchorMessageId: anchor,
      deferToolResults: true,
      markViewed,
    })
    return readWindow(raw, cid)
  }
  // One speculative read per authorization. Keep it outside the observed
  // store, cache and focused window until a real open validates the cursor.
  prefetch(cid: string) {
    const old = this.preview
    const started = Date.now()
    if (
      this.state.status !== 'online' ||
      this.windows.has(cid) ||
      this.opening.has(cid) ||
      (old && (old.pending || started - old.started < 350 || (old.cid === cid && !old.stale))) ||
      (!this.state.threads.some((t) => t.id === cid) &&
        !this.state.bots.some((b) => b.homeConversationId === cid))
    )
      return
    const entry = {
      cid,
      started,
      pending: true,
      stale: false,
      result: this.readWindow(this.request(), cid).catch(() => undefined),
    }
    this.preview = entry
    void entry.result.then((value) => {
      if (this.preview !== entry) return
      entry.pending = false
      if (!value) entry.stale = true
      this.timer(
        'preview',
        Math.max(0, started + previewLifetime - Date.now()),
        () => {
          if (this.preview === entry) this.preview = undefined
        },
        true,
      )
    })
  }
  async open(cid: string, anchor?: string, force = false, focus = true): Promise<void> {
    if (focus) this.focus = cid
    if (this.state.status !== 'online' && this.state.chats[cid]) return
    const g = this.generation
    const current = this.opening.get(cid)
    const show = focus && this.viewing === cid
    if (current) {
      if (anchor || force) {
        await current.busy.catch(drop)
        check(this.live(g) && !current.deleted, 'STALE')
        return this.open(cid, anchor, true, show && this.viewing === cid && this.focus === cid)
      }
      // A foreground open can join a reload already started by a stream
      // update. Promote that read, but only publish the view after it succeeds.
      if (show) current.viewing = true
      return current.busy
    }
    const rpc = this.request()
    const load: WindowRead = { buffer: [], retry: false, busy: Promise.resolve(), viewing: show }
    let committed = false
    this.opening.set(cid, load)
    load.busy = (async () => {
      let w: Window | undefined
      const preview = this.preview?.cid === cid ? this.preview : undefined
      if (preview) this.preview = undefined
      let old = this.windows.get(cid)
      if (old) this.syncedWindows.delete(old)
      if (
        !old &&
        !anchor &&
        !force &&
        preview &&
        !preview.stale &&
        Date.now() - preview.started < previewLifetime
      )
        old = await preview.result
      const isVisible = () => load.viewing && this.viewing === cid && this.focus === cid
      const viewingNow = isVisible()
      const unreadThread = viewingNow && this.state.threads.some((t) => t.id === cid && t.unread)
      const hasUnread = viewingNow && (
        unreadThread ||
        this.state.notices.some(
          (n) => !n.read && n.conversationId === cid &&
            (n.kind === 'completed' || n.kind === 'failed' || n.kind === 'interrupted'),
        )
      )
      // Older hosts support markViewed on a window read but do not implement
      // the separate chat_mark_conversation_viewed RPC for cached windows.
      const refreshUnread = unreadThread && this.state.capabilities.reportView !== true
      const sync = async (source: Window) => {
        check(!load.deleted, 'STALE')
        // A sync issued after a gap already covers it, including the sync
        // following a fallback window read. Only later signals need a pass.
        load.catchUp = false
        const result = syncValue(await rpc('chat_sync_state', syncRequest(cid, source)), cid)
        check(!load.deleted && this.live(g), 'STALE')
        // Paging may have committed a prefix while syncing the old window.
        const candidate = source === old ? { ...(this.windows.get(cid) ?? source) } : source
        if (!recover(candidate, result)) return
        this.enrich(requests(result))
        return candidate
      }
      if (old && !anchor && !force && !refreshUnread) w = await sync(old)
      let markedOnServer = false
      // A concurrent write may invalidate a window before sync. Retry the
      // read once, never show a partially applied recovery or loop forever.
      for (let attempt = 0; !w && attempt < 2; attempt++) {
        check(!load.deleted, 'STALE')
        const mark = isVisible()
        const candidate = await this.readWindow(rpc, cid, anchor, mark)
        if (mark) markedOnServer = true
        w = await sync(candidate)
      }
      check(w && !load.deleted && this.live(g), 'STALE')
      const priorChat = old?.chat ?? this.state.chats[cid]
      const priorSubagents = priorChat?.subagents
      if (!w.chat.subagents.length && priorSubagents?.length) {
        const retained = priorSubagents.filter((a) => Boolean(a.currentTaskId || a.parentMessageId))
        if (retained.length) {
          w.chat = { ...w.chat, subagents: retained }
        }
      }
      if (!w.chat.delegationParent && priorChat?.delegationParent) {
        w.chat = { ...w.chat, delegationParent: priorChat.delegationParent }
      }
      if (isVisible()) {
        const supportsView = this.state.capabilities.reportView === true
        const unread = hasUnread || (!viewingNow && (
          this.state.threads.some(t => t.id === cid && t.unread) ||
          this.state.notices.some(n => n.conversationId === cid && !n.read && !n.interactionId &&
            (n.kind === 'completed' || n.kind === 'failed' || n.kind === 'interrupted'))
        ))
        if (!markedOnServer && unread && supportsView) {
          void rpc('chat_mark_conversation_viewed', { conversationId: cid }).catch(drop)
        }
        if (!markedOnServer && !supportsView && this.state.threads.some(t => t.id === cid && t.unread)) {
          // A reload already on the wire used markViewed=false. Only a
          // genuinely unread legacy thread also needs a server window mark.
          void this.readWindow(rpc, cid, undefined, true).catch(drop)
        }
        this.markConversationViewedOptimistic(cid)
        if (unread && supportsView) this.timer('inbox', 180, () => void this.inbox().catch(drop))
      }
      this.windows.delete(cid)
      this.windows.set(cid, w)
      this.syncedWindows.add(w)
      committed = true
      if (this.windows.size > 8) {
        const victim = [...this.windows.keys()].find((k) => k !== this.focus)
        if (victim) this.windows.delete(victim)
      }
      this.publishChat(w)
      void this.delegations(cid).catch(drop)
    })().finally(() => {
      if (this.opening.get(cid) !== load) return
      this.opening.delete(cid)
      if (!this.live(g)) return
      if (load.retry) this.reload(cid)
      else for (const e of load.buffer) this.receive(e)
      // A forced reload already covers the gap. Failed reads go through
      // resumeFocused's bounded retry instead of an immediate second try.
      if (committed && load.catchUp && this.focus === cid && !this.timers.has('load:' + cid))
        void this.resumeFocused(g, cid)
      this.notifyFollowUp(cid)
    })
    return load.busy
  }
  async delegations(cid: string) {
    const w = this.windows.get(cid)
    check(w, 'STALE')
    const request = Symbol()
    this.projections.set(w, request)
    const rpc = this.request()
    const { children, parent } = delegationProjection(
      await rpc('chat_get_delegation_projection', { conversationId: cid }),
      cid,
    )
    check(this.windows.get(cid) === w && this.projections.get(w) === request, 'STALE')
    const prevParent = w.chat.delegationParent
    const parentChanged =
      prevParent?.conversationId !== parent?.conversationId ||
      prevParent?.title !== parent?.title ||
      prevParent?.agentName !== parent?.agentName ||
      prevParent?.agentId !== parent?.agentId
    const childrenChanged = children.length > 0 || w.chat.subagents.some((a) => a.currentTaskId)
    if (childrenChanged || parentChanged) {
      const nextSubagents = childrenChanged
        ? (() => {
            const ids = new Set(children.flatMap((a) => [a.id, a.currentTaskId]))
            const remaining = w.chat.subagents.filter((a) => !a.currentTaskId && !ids.has(a.id))
            return [...remaining, ...children]
          })()
        : w.chat.subagents
      const { delegationParent: _prevParent, ...restChat } = w.chat
      w.chat = {
        ...restChat,
        subagents: nextSubagents,
        ...(parent ? { delegationParent: parent } : {}),
      }
      this.publishChat(w)
      if (this.focus === cid && children.some((a) => a.cancellable))
        this.timer('subagents:' + cid, 5000, () => {
          if (this.focus === cid) void this.delegations(cid).catch(drop)
        })
    }
    return children
  }
  async older(cid: string) {
    const active = this.paging.get(cid)
    if (active) return active
    const page = this.readPage(cid)
    this.paging.set(cid, page)
    try {
      await page
    } finally {
      if (this.paging.get(cid) === page) this.paging.delete(cid)
    }
  }
  private async readPage(cid: string) {
    const g = this.generation
    const load = this.opening.get(cid)
    if (load) await load.busy
    check(this.live(g), 'STALE')
    const cursor = this.windows.get(cid)
    if (cursor?.source && cursor.historyRevision !== cursor.chat.revision)
      await this.open(cid, undefined, false, false)
    check(this.live(g), 'STALE')
    const w = this.windows.get(cid)
    check(w && w.chat.hasMore, 'STALE')
    const raw = await this.request()('chat_get_conversation_page', {
      conversationId: cid,
      before: w.gap?.end ?? w.start,
      after: w.gap?.start,
      deferToolResults: true,
    })
    const latest = this.windows.get(cid)
    check(
      latest &&
        latest.start === w.start &&
        latest.gap?.start === w.gap?.start &&
        latest.gap?.end === w.gap?.end,
      'STALE',
    )
    Object.assign(latest, appendHistory(latest, raw))
    this.publishChat(latest)
  }

  // run_completed can precede both the receipt and the authoritative window.
  // A queued turn stays editable until *both* have settled, without a sleep
  // or speculative retry. Manual sends still use the normal revision checks.
  private settling(cid: string) {
    return this.jobs.has('send:' + cid) || this.opening.has(cid) || this.timers.has('load:' + cid) ||
      this.journal.entries.some(e => e.conversationId === cid && this.lookups.has(e.id) && e.command.startsWith('chat_'))
  }
  private followUpWindow(cid: string) {
    const window = this.windows.get(cid)
    return window && this.interactionsReady && this.syncedWindows.has(window) ? window.chat : undefined
  }
  canInjectFollowUp(cid: string, runId: string, agentId?: string) {
    // The public snapshot batches stream events. During a reload even the
    // live window may lag buffered events, so don't target it until settled.
    const chat = this.followUpWindow(cid)
    return this.live(this.generation) && this.state.status === 'online' && this.state.writable &&
      !this.opening.has(cid) && !this.timers.has('load:' + cid) &&
      chat?.runId === runId && chat.agentId === agentId && !chat.archived &&
      !this.state.pending.some((p) => p.conversationId === cid)
  }
  canReleaseFollowUp(cid: string) {
    if (!this.foreground || this.retired || !this.state.writable || this.state.status !== 'online') return false
    if (this.settling(cid)) {
      this.waitingFollowUps.add(cid)
      return false
    }
    return !!this.followUpWindow(cid) && !this.sendContext(cid).error && !this.otherRouteBusy('send:' + cid)
  }
  private notifyFollowUp(cid: string) {
    if (!this.settling(cid) && this.waitingFollowUps.delete(cid)) this.patch({})
  }
  blocks(job: string) {
    return this.restoring || this.jobs.has(job) || this.journal.pending(job, true)
  }
  async exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
    check(!this.jobs.has(key), 'STALE')
    if (key !== 'drain') check(!this.otherRouteBusy(key) && !this.journal.pending(key), 'UNKNOWN')
    this.jobs.add(key)
    try {
      return await run()
    } finally {
      this.jobs.delete(key)
      if (key.startsWith('send:')) this.notifyFollowUp(key.slice(5))
    }
  }
  // A draft stays on its chosen route through the intent flush, runtime
  // selection and model check. A removed group is not an ungrouped request.
  conversationGuard(projectId?: string, setId?: string) {
    const g = this.generation
    const peer = this.state.hostKeyId
    return () => {
      check(this.live(g) && this.state.status === 'online', 'OFFLINE')
      check(this.state.writable, 'DENIED')
      check(this.isPrimaryRoute() && this.state.hostKeyId === peer && this.state.directoryReady, 'STALE')
      if (projectId !== undefined) check(this.state.projects.some((p) => p.id === projectId), 'STALE')
      if (setId !== undefined) check(this.state.sets.some((s) => s.id === setId), 'STALE')
    }
  }
  async createWorkspace(kind: 'project' | 'set', name: string) {
    check((kind === 'project' || kind === 'set') && typeof name === 'string', 'INVALID')
    const clean = name.trim()
    check(
      clean &&
        [...clean].length <= 80 &&
        !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(clean) &&
        !Object.hasOwn(Object.prototype, clean) &&
        isPlain(clean),
      'INVALID',
    )
    const command = kind === 'project' ? 'chat_create_project' : 'chat_create_set'
    const key = workspaceOperation(command, clean)
    const g = this.generation
    return this.exclusive(key, async () => {
      this.checkWorkspaceCreation(command, clean)
      // A name-only project needs no authority to create or bind a desktop directory.
      const result = await this.write({
        command,
        args: { name: clean },
        conversationId: command,
        workspacePeer: this.state.hostKeyId,
      })
      check(this.live(g) && this.isPrimaryRoute(), 'STALE')
      return { id: result.target }
    })
  }
  private checkWorkspaceCreation(command: string, name: string) {
    check(this.live(this.generation) && this.state.status === 'online', 'OFFLINE')
    check(this.state.writable, 'DENIED')
    check(this.state.hostKeyId && this.isPrimaryRoute() && this.state.directoryReady, 'STALE')
    const groups = command === 'chat_create_project' ? this.state.projects : this.state.sets
    check(!groups.some((group) => group.name.trim() === name), 'CONFLICT')
  }
  private verifyWorkspace(entry: Entry) {
    if (entry.command === 'chat_create_conversation') {
      const { projectId, setId } = entry.args ?? {}
      return async (target: string) => {
        check(!this.state.bots.some((bot) => bot.homeConversationId === target), 'STALE')
        for (const row of [this.state.threads.find((thread) => thread.id === target), this.state.chats[target]])
          if (row) check(!row.archived && !row.botId && row.projectId === projectId && row.setId === setId, 'STALE')
      }
    }
    if (!isWorkspaceCreation(entry.command)) return
    const g = this.generation
    return async (target: string) => {
      const confirmed = () => {
        const groups = entry.command === 'chat_create_project' ? this.state.projects : this.state.sets
        return this.state.directoryReady && groups.some((group) => group.id === target && group.name === entry.args?.name)
      }
      // The WS event can beat the receipt. An older in-flight directory read
      // may predate creation, so wait for it before issuing a fresh read.
      if (!confirmed() && this.refreshJob) await this.refreshJob.promise
      if (!confirmed() && this.live(g)) await this.resync()
      check(this.live(g) && confirmed(), 'UNKNOWN')
    }
  }
  async write(request: Write, ephemeral?: Row, beforeWrite?: () => void) {
    check(this.state.writable && this.state.status === 'online', 'DENIED')
    const g = this.generation
    const message = request.command === 'chat_send_message'
    const context = message ? this.ensureSendable(request.conversationId) : undefined
    const rpc = this.request(true)
    const entry = await this.journal.begin(request)
    // Nothing has left this process yet. A remote turn or a disconnect
    // during the disk write must not dispatch into a changed conversation.
    try {
      check(this.live(g), 'STALE')
      if (isWorkspaceCreation(entry.command)) {
        check(entry.workspacePeer === this.state.hostKeyId, 'STALE')
        this.checkWorkspaceCreation(entry.command, id(entry.args?.name))
      }
      if (message) check(this.ensureSendable(entry.conversationId, false, entry) === context, 'STALE')
      // A handoff can lose its source while the intent is being flushed.
      // Keep this guard out of the persisted request and any status lookup.
      beforeWrite?.()
    } catch (error) {
      await this.journal.transition(entry, 'paused').catch(() => this.journal.uncertain(entry))
      throw error
    }
    return this.dispatch(entry, rpc, ephemeral)
  }
  private async dispatch(entry: Entry, rpc: RPC, ephemeral?: Row) {
    const g = this.generation
    // Only race the dispatched RPC. Interrupting an intent flush or a
    // validated receipt commit would lose the distinction between them.
    const send: RPC = async (...args) => {
      let interrupt!: (reason: Error) => void
      const interrupted = new Promise<never>((_, reject) => { interrupt = reject })
      this.awaitingReplies.add(interrupt)
      try {
        return await Promise.race([rpc(...args), interrupted])
      } finally {
        this.awaitingReplies.delete(interrupt)
      }
    }
    try {
      return await submit(this.journal, entry, send, false, ephemeral, this.verifyWorkspace(entry))
    } catch (error) {
      // A dropped 4.0.9 reply can leave only a directory row. Expose that row
      // for review without treating a same-name group as the original receipt.
      if (
        isWorkspaceCreation(entry.command) &&
        this.live(g) &&
        this.journal.entries.some((e) => e.id === entry.id && e.state === 'unknown' && e.conversationId === e.command)
      )
        await this.resync()
      throw error
    } finally {
      if (this.live(g)) {
        this.lookupAttempt = 0
        this.scheduleLookup()
      } else if (this.state.writable && this.live(this.generation)) {
        // Reconnection may have scanned the journal before the unknown
        // transition reached disk. Join an existing check if it did not.
        void this.reconcile(entry.id).catch(drop)
      }
    }
  }
  private scheduleLookup() {
    if (!this.journal.entries.some((e) => e.state === 'unknown')) return
    const delay = [1600, 4000, 12000, 30000][this.lookupAttempt]
    if (delay !== undefined)
      this.timer('lookup', delay, () => {
        this.lookupAttempt++
        void this.reconcile().catch(drop)
      })
  }
  // A long run can outlast all timed checks. A terminal event only prompts a
  // status read. It cannot prove that a particular send, consent or stop won.
  private checkRunReceipts(ended: (cid: string) => boolean, runId?: string) {
    for (const e of this.journal.entries) {
      if (e.state !== 'unknown' || !ended(e.conversationId)) continue
      const conditional = e.command === 'chat_stop_run' || e.command === 'chat_consent_run'
      if (e.command === 'chat_send_message' || (conditional && (!runId || e.args?.expectedRunId === runId)))
        this.scheduleReceipt(e.id)
    }
  }
  // Completion can precede the receipt commit. Coalesce signals and allow it to land.
  private scheduleReceipt(commandId: string) {
    if (!this.state.writable) return
    this.timer('settled:' + commandId, 1000, () => {
      if (this.lookups.has(commandId)) this.scheduleReceipt(commandId)
      else void this.reconcile(commandId).catch(drop)
    })
  }
  async reconcile(commandId?: string) {
    if (!this.state.writable) return
    const g = this.generation
    const rpc = this.request(true)
    for (const e of this.journal.entries) {
      if (!this.live(g)) return
      if (e.state !== 'unknown' || (commandId !== undefined && commandId !== e.id)) continue
      // A restarted app must not disclose a pending name to a replacement
      // computer, even if the environment and local registration survived.
      if (isWorkspaceCreation(e.command) && (!e.workspacePeer || e.workspacePeer !== this.state.hostKeyId))
        continue
      if (e.command === 'chat_create_conversation' && e.workspacePeer !== this.state.hostKeyId) continue
      if (
        !this.state.full &&
        [
          'chat_stop_run',
          'chat_consent_run',
          'bot_group_post',
          'automation_cancel_run',
          'bots_transfer_host',
          'dock_terminal_create',
          'dock_terminal_close',
        ].includes(e.command)
      )
        continue
      const active = this.lookups.get(e.id)
      if (active) {
        await active
        continue
      }
      if (!this.journal.entries.includes(e)) continue
      const checkStatus = submit(this.journal, e, rpc, true, undefined, this.verifyWorkspace(e))
        .then((out) => {
          if (!this.live(g)) return
          if (e.command === 'chat_send_message' || e.command === 'chat_create_conversation')
            this.reload(out.target)
          if (
            [
              'chat_stop_run',
              'chat_consent_run',
              'chat_confirm_tool_call',
              'chat_submit_user_choice',
            ].includes(e.command)
          ) {
            this.reload(out.target)
            void this.inbox().catch(drop)
          }
          if (e.command.startsWith('scheduled_') || e.command.startsWith('automation_'))
            void this.tasks().catch(drop)
        })
        .catch(drop) // Never replay an original command when a read fails.
      this.lookups.set(e.id, checkStatus)
      await checkStatus
      if (this.lookups.get(e.id) === checkStatus) {
        this.lookups.delete(e.id)
        // A failed check leaves the same unknown entry in place. Waking
        // the composer then would start another check outside the backoff.
        if (!this.journal.entries.includes(e)) this.notifyFollowUp(e.conversationId)
      }
    }
    if (this.live(g)) this.scheduleLookup()
  }
  private sendContext(cid: string, offline = false, own?: Entry) {
    // The visible snapshot can trail run_started by one render batch.
    const chat = this.windows.get(cid)?.chat ?? this.state.chats[cid]
    if (chat?.runId || chat?.archived || this.state.pending.some(p => p.conversationId === cid))
      return { error: 'STALE' }
    if (this.journal.entries.some(e => e !== own && blocksSend(e, cid, offline)))
      return { error: 'UNKNOWN' }
    return { chat }
  }
  ensureSendable(cid: string, offline = false, own?: Entry) {
    const { chat, error } = this.sendContext(cid, offline, own)
    if (error) throw new Error(error)
    return chat && baseline(chat)
  }
  async queue(cid: string, text: string, clientMessageId?: string) {
    const chat = this.state.chats[cid]
    this.ensureSendable(cid, true)
    check(chat, 'STALE')
    check(
      this.state.canQueue &&
        this.state.capabilities.commandReceipts === true &&
        this.state.capabilities.commandStatusLookup === true,
      'DENIED',
    )
    await this.journal.begin({
      command: 'chat_send_message',
      conversationId: cid,
      text,
      queued: true,
      baseline: baseline(chat),
      args: {
        conversationId: cid,
        userMessageId:
          clientMessageId && /^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id(clientMessageId))
            ? id(clientMessageId)
            : 'msg_' + this.uuid(),
        content: text,
        attachments: [],
      },
    })
    void this.expire()
    if (this.state.writable) void this.drain().catch(drop)
  }
  private async expire() {
    for (const e of this.journal.entries)
      if (e.state === 'queued' && Date.now() - e.createdAt > 60000)
        await this.journal.transition(e, 'paused').catch(drop)
    const next = this.journal.entries.find((e) => e.state === 'queued')
    if (next)
      this.timer('expire', Math.max(100, next.createdAt + 60001 - Date.now()), () => void this.expire())
  }
  private async drain() {
    if (!this.state.writable) return
    // Journal commits replace the entries array. A write that finishes
    // during replay wakes the current consumer, even across reconnection.
    this.drainRequested = true
    if (this.jobs.has('drain')) return
    let g = this.generation
    const safe = new Map<string, { previous: string; next: string }>()
    while (this.drainRequested && this.state.writable && !this.jobs.has('drain')) {
      this.drainRequested = false
      if (this.generation !== g) {
        safe.clear()
        g = this.generation
      }
      if (!this.live(g)) return
      await this.exclusive('drain', () => this.drainPass(g, safe))
    }
  }
  private async drainPass(g: string, safe: Map<string, { previous: string; next: string }>) {
    const rpc = this.request(true)
    for (const e of this.journal.entries) {
      if (e.state !== 'queued' || !this.live(g)) continue
      const cid = e.conversationId
      const earlier = this.journal.entries.slice(0, this.journal.entries.indexOf(e))
      if (
        this.otherRouteBusy('send:' + cid) ||
        earlier.some(
          (d) => d.command === 'chat_send_message' && d.conversationId === cid && d.state !== 'accepted',
        )
      ) {
        await this.journal.transition(e, 'paused')
        continue
      }
      try {
        const [, requests] = await Promise.all([
          this.open(cid, undefined, true, false),
          rpc('device_pending_interactions'),
        ])
        const hasQuestion = pendingRows(
          requests,
          this.state.pending,
          Date.now(),
          this.state.environmentId,
        ).some((p) => p.conversationId === cid)
        const chat = this.state.chats[cid]
        const previous = safe.get(cid)
        const eligible =
          previous?.previous === e.baseline && previous ? { ...e, baseline: previous.next } : e
        if (
          !chat ||
          !this.state.threads.some((t) => t.id === cid) ||
          !canResume(
            eligible,
            chat,
            hasQuestion || this.state.pending.some((p) => p.conversationId === cid),
            Date.now(),
          )
        ) {
          await this.journal.transition(e, 'paused')
          continue
        }
        check(this.live(g))
        const started = await this.journal.transition(e, 'sending')
        // A foreground transition, approval or remote write can race the durable intent flush.
        const latest = this.windows.get(cid)?.chat
        if (
          !this.live(g) ||
          !latest ||
          !canResume(
            eligible,
            latest,
            this.state.pending.some((p) => p.conversationId === cid),
            Date.now(),
          )
        ) {
          await this.journal.transition(started, 'paused')
          continue
        }
        const { value } = await this.dispatch(started, rpc)
        const result = object(object(value).conversation)
        await this.open(cid, undefined, true, false)
        const next = this.state.chats[cid]
        const users = next.messages.filter((m) => m.role === 'user')
        if (result.revision === next.revision && users.at(-1)?.id === e.messageId)
          safe.set(cid, { previous: e.baseline!, next: baseline(next) })
      } catch {
        if (this.journal.entries.includes(e)) await this.journal.transition(e, 'paused').catch(drop)
      }
    }
  }
}
