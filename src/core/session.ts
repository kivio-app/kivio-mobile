import type { Host as Registration, Transport, TransportEvent } from '../../modules/kivio-transport'
import type { ChatProtocolEvent } from '../generated/chatProtocol'
import { observeFiles } from './files'
import type { Agent, Chat, FileLocation, FileResult, Host, Pending } from './types'
import { check, errorCode, object, reason, retryAfterSeconds, str, record, id, type Row } from './decode'
import { applyDirectory, orderThreads, pins, type Pins, type Shell } from './directory'
import {
  delegationRows,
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
  submit,
  type Entry,
  type RPC,
  type Write,
} from './journal'
import * as work from './work'
import { readCache, readChatCache } from './cache'
import { recordDiagnostic } from './diagnostics'

type Timer = ReturnType<typeof setTimeout>
const drop = () => {}
const failure = (code: string) => Object.assign(new Error(code), { code })
const snapshotKey = (key: string) => 'mobile.1.' + key + '.cache'
const chatSnapshotKey = (key: string, cid: string) => 'mobile.1.' + key + '.chat.' + cid
const previewLifetime = 3000
function blank(r: Registration): Host {
  return {
    key: r.id,
    environmentId: r.environmentId,
    label: r.label,
    base: r.base,
    kind: r.kind,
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
  private connecting?: Promise<void>
  private full = false
  private priorWrite = false
  private restricted?: 'login' | 'approval' | 'mismatch'
  private access?: string
  private timers = new Map<string, Timer>()
  private windows = new Map<string, Window>()
  private projections = new WeakMap<Window, symbol>()
  private opening = new Map<string, { buffer: ChatProtocolEvent[]; busy: Promise<void>; retry: boolean }>()
  private paging = new Map<string, Promise<void>>()
  private preview?: {
    cid: string
    started: number
    pending: boolean
    stale: boolean
    result: Promise<Window | undefined>
  }
  private focus?: string
  private storage = Promise.resolve()
  private jobs = new Set<string>()
  private lookups = new Map<string, Promise<void>>()
  private pendingReads = new Map<string, Promise<void>>()
  private inboxSeq = 0
  private taskSeq = 0
  private restoring = true
  private recovering = false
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
  private cachedShellJson = ''
  private cachedChatIds = new Set<string>()
  private cachedChatRefs = new Map<string, Chat>()
  constructor(
    r: Registration,
    private native: Transport,
    readonly uuid: () => string,
    private changed: () => void,
    private revoked: () => void,
    private consistent: (pin: string) => boolean = () => true,
    private otherRouteBusy: (job: string) => boolean = () => false,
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
    this.lost(failure('LOGIN'))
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
  private compactChatForCache(c: Chat) {
    const {
      statusNote: _statusNote,
      retryStatus: _retryStatus,
      compacting: _compacting,
      compactionError: _compactionError,
      cliConnectingAgent: _cliConnectingAgent,
      todos,
      plan,
      goal,
      contextUsage,
      compactions,
      ...persisted
    } = c
    return {
      ...persisted,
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
      messages: c.messages.slice(-48).map(({ artifacts: _artifacts, ...m }) => ({
        ...m,
        ...(m.reasoning ? { reasoning: m.reasoning.slice(0, 8192) } : {}),
        tools: m.tools?.map(({ name, id, status }) => ({ name, id, status })),
        attachments: m.attachments?.map(({ name, mimeType }) =>
          mimeType ? { name, mimeType } : { name },
        ),
      })),
      hasMore: c.hasMore || c.messages.length > 48,
    }
  }
  private flushCache() {
    const { threads, sets, bots, projects, lastSync, tasks, notices, unread, pending, chats } = this.state
    if (!this.directory || !lastSync) return
    const recent = Object.values(chats)
      .sort((a, b) => Number(b.id === this.focus) - Number(a.id === this.focus) || b.updatedAt - a.updatedAt)
      .slice(0, 16)
    const nextChatIds = recent.map((c) => c.id)
    const nextChatIdSet = new Set(nextChatIds)

    // Host content can contain short-lived URLs. Never persist signed URLs or credentials.
    const sanitize = (_key: string, value: unknown) =>
      typeof value === 'string' && !isPlain(value) ? '…' : value

    const dirtyWrites: { key: string; payload: string }[] = []
    for (const c of recent) {
      if (this.cachedChatRefs.get(c.id) !== c) {
        const payload = JSON.stringify(
          {
            schema: 2,
            key: this.key,
            environmentId: this.state.environmentId,
            chat: this.compactChatForCache(c),
          },
          sanitize,
        )
        dirtyWrites.push({ key: chatSnapshotKey(this.key, c.id), payload })
        this.cachedChatRefs.set(c.id, c)
      }
    }

    const evicted: string[] = []
    for (const oldId of this.cachedChatIds) {
      if (!nextChatIdSet.has(oldId)) {
        evicted.push(oldId)
        this.cachedChatRefs.delete(oldId)
      }
    }
    this.cachedChatIds = nextChatIdSet

    const shellEnvelope = {
      schema: 2,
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
      chatIds: nextChatIds,
    }
    const shellSnapshot = JSON.stringify(shellEnvelope, sanitize)
    const shellChanged = shellSnapshot !== this.cachedShellJson
    if (shellChanged) this.cachedShellJson = shellSnapshot

    if (!shellChanged && !dirtyWrites.length && !evicted.length) return

    this.storage = this.storage
      .then(async () => {
        for (const item of dirtyWrites) {
          await this.native.write(item.key, item.payload)
        }
        if (shellChanged) {
          await this.native.write(snapshotKey(this.key), shellSnapshot)
        }
        for (const oldId of evicted) {
          await this.native.removeFile(chatSnapshotKey(this.key, oldId)).catch(drop)
        }
      })
      .catch(() => this.patch({ error: '无法保存离线缓存' }))
  }
  private async clearPartitionedChatFiles() {
    const ids = Array.from(this.cachedChatIds)
    this.cachedChatIds.clear()
    this.cachedChatRefs.clear()
    this.cachedShellJson = ''
    await Promise.all(ids.map((cid) => this.native.removeFile(chatSnapshotKey(this.key, cid)).catch(drop)))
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
        this.restricted = cached.restricted
        this.patch({ status: cached.restricted })
        return
      }
      check(!cached.subjectId || cached.subjectId === this.subjectId)
      check(!cached.hostKeyId || cached.hostKeyId === this.state.hostKeyId)
      const { shell, tasks, notices, unread, pending, chats: inlineChats, chatIds, lastSync } = readCache(
        cached,
        this.key,
        this.state.environmentId,
      )
      let chats: Record<string, Chat> = inlineChats
      if (chatIds) {
        const loaded = await Promise.all(
          chatIds.map(async (cid) => {
            const rawChat = await this.native.read(chatSnapshotKey(this.key, cid))
            if (!rawChat) throw failure('INVALID')
            return [cid, readChatCache(JSON.parse(rawChat), this.key, this.state.environmentId, cid)] as const
          }),
        )
        chats = Object.fromEntries(loaded)
        this.cachedChatIds = new Set(chatIds)
        this.cachedChatRefs = new Map(loaded)
        this.cachedShellJson = text
      }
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
        chats,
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
    this.directorySequence = -1
    this.opening.clear()
    this.paging.clear()
    this.lookups.clear()
    this.pendingReads.clear()
    this.preview = undefined
    this.fetchingModels = undefined
    this.agentReads.clear()
    this.fileView?.stop()
    this.fileView = undefined
    this.watchWrites = Promise.resolve()
    this.dockFlags.clear()
    this.shellBatch = []
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.recovering = false
    this.refreshJob = undefined
    ++this.inboxSeq
    ++this.taskSeq
    if (prev) void this.native.disconnect(this.key, prev).catch(drop)
  }
  setActive(active: boolean, connected: boolean) {
    if (this.retired || (active === this.foreground && connected === this.connected)) return
    this.foreground = active
    this.connected = connected
    if (active && connected) {
      if (!this.needsIntervention) void this.connect()
    } else {
      this.suspend()
      if (!this.needsIntervention)
        this.patch({ status: 'offline', full: false, writable: false, canStop: false, inboxReady: false })
      if (active) void this.expire()
    }
  }
  flushPendingCache() {
    if (!this.retired && this.timers.has('cache')) this.flushCache()
  }
  checkRoute() {
    if (this.retired || !this.foreground || !this.connected || this.connecting) return
    if (this.state.status === 'offline' && !this.restricted) {
      void this.connect()
    } else if (this.state.status === 'online') {
      // A Wi-Fi/cellular handoff can leave isConnected true. Probe the existing
      // socket; do not interrupt its pending writes or create a second retry loop.
      const g = this.generation
      void this.native.checkConnection?.(this.key, g).catch((err) => {
        if (this.live(g)) this.lost(err)
      })
    }
  }
  async close(clear: boolean, previous?: Promise<void>) {
    this.retired = true
    this.suspend(!clear)
    if (previous) await previous.catch(drop)
    await Promise.all([this.storage, this.journal.detach()])
    if (clear) {
      await Promise.all([
        this.native.removeFile(snapshotKey(this.key)),
        this.clearPartitionedChatFiles(),
        this.journal.clear(),
      ])
    }
  }
  private lost(error: unknown) {
    const code = errorCode(error)
    recordDiagnostic({
      category: 'session',
      event: code === 'REVOKED' ? 'revoked' : 'lost',
      hostKind: this.state.kind,
      code: code ?? 'NETWORK',
    })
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
      this.restricted = status
      this.windows.clear()
      this.directory = undefined
      this.priorWrite = false
      this.models = []
      this.positions = {}
      this.timeZone = undefined
      this.storage = this.storage
        .then(async () => {
          await this.clearPartitionedChatFiles()
          await this.native.write(snapshotKey(this.key), JSON.stringify({ restricted: status }))
        })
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
    this.patch({
      status,
      full: false,
      writable: false,
      canStop: false,
      inboxReady: false,
      error: reason(error),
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
  private async openConnection(g: string) {
    this.patch({
      status: this.restricted ?? 'connecting',
      taskListChecked: false,
      directoryReady: false,
      full: false,
      writable: false,
      canStop: false,
      inboxReady: false,
    })
    try {
      const d = await this.native.connect(this.key, g)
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
        this.storage = this.storage
          .then(async () => {
            await this.clearPartitionedChatFiles()
            await this.native.removeFile(snapshotKey(this.key))
          })
          .catch(drop)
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
      this.patch({
        status: 'online',
        full: this.full,
        writable,
        canStop: writable && capabilities.conditionalChatStop === true,
        hostKeyId: d.hostKeyId,
        label: d.label,
        machine: d.platform.machine ?? 'unknown',
        os: d.platform.os,
        serverVersion: d.serverVersion,
        capabilities,
        error: this.journal.ready ? undefined : '本地记录不可用，已暂停发送',
      })
      recordDiagnostic({
        category: 'session',
        event: 'connected',
        hostKind: this.state.kind,
        detail: d.serverVersion,
      })
      const cursor = Date.now() - this.cachedAt < 86400000 ? this.directory?.sequence : undefined
      this.timer('watch', 4500, () => void this.resync())
      await this.native.subscribe(this.key, g, cursor)
      if (!this.live(g)) return
      this.lookupAttempt = 0
      const resume = this.focus ? this.open(this.focus).catch(drop) : undefined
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
      if (this.live(g)) this.lost(error)
    }
  }
  private periodic = () => {
    void this.inbox().catch(drop)
    this.backgroundData(false)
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
    const g = this.generation
    const rpc = this.request()
    if (!initial || !this.models.length) void this.updateModels().catch(drop)
    void this.tasks().catch(drop)
    void rpc('chat_get_conversation_pins')
      .then((raw) => {
        if (!this.live(g)) return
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
        if (
          this.live(g) &&
          ['REVOKED', 'LOGIN', 'APPROVAL', 'UPGRADE', 'MISMATCH'].includes(errorCode(error) ?? '')
        )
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
    // Directory recovery may be our only signal when the run event was missed.
    for (const entry of this.journal.entries) {
      if (entry.state !== 'unknown' || entry.command !== 'chat_send_message') continue
      const cid = entry.conversationId
      if (
        this.directory?.threads.some((t) => t.id === cid && t.status === 'running') &&
        shell.threads.some((t) => t.id === cid && t.status === 'idle')
      )
        this.lookupAfterRun(entry.id)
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
    try {
      const value = await this.native.shell(this.key, g, undefined, includeAll)
      if (!this.live(g)) return
      const next = applyDirectory(this.directory, value)
      this.setDirectory(next)
      if (!this.live(g)) return
      // A transport can synchronously deliver frames while subscribing.
      this.recovering = false
      await this.native.subscribe(this.key, g, this.directorySequence, includeAll)
    } catch (error) {
      if (this.live(g)) this.lost(error)
    } finally {
      if (this.live(g)) this.recovering = false
    }
  }
  private flushDirectory(g: string, frame?: Row) {
    if (!this.live(g) || this.recovering) return
    const events = this.shellBatch
    this.shellBatch = []
    if (!events.length && !frame) return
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
      if (this.recovering) return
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
      if (frame.event === 'bots-changed') this.timer('bots', 300, () => void this.resync())
      if (['scheduled-tasks-changed', 'automation-run', 'automation-changed'].includes(String(frame.event)))
        this.timer('tasks', 200, () => void this.tasks().catch(drop))
    }
  }
  async markRead(noticeId: string) {
    const existing = this.pendingReads.get(noticeId)
    if (existing) return existing
    const notice = this.state.notices.find((n) => n.id === noticeId)
    check(notice, 'STALE')
    if (notice.read) return
    check(this.state.writable, 'DENIED')
    const g = this.generation
    const marking = this.request(true)('device_notifications_read', { ids: [noticeId] }, this.uuid())
      .then(() => {
        if (!this.live(g)) return
        if (this.state.notices.some((n) => n.id === noticeId && !n.read)) {
          this.patch({
            notices: this.state.notices.map((n) => (n.id === noticeId ? { ...n, read: true } : n)),
            unread: Math.max(0, this.state.unread - 1),
          })
          this.persist()
        }
        void this.inbox().catch(drop)
      })
      .finally(() => {
        if (this.pendingReads.get(noticeId) !== marking) return
        this.pendingReads.delete(noticeId)
        this.changed()
      })
    this.pendingReads.set(noticeId, marking)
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
            if (seq === this.inboxSeq)
              this.patch({
                ...noticeRows(raw, this.state.environmentId),
                inboxReady: true,
                lastInboxSync: Date.now(),
              })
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
    this.persist()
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
    const chats = { ...this.state.chats, [cid]: w.chat }
    for (const key of Object.keys(chats))
      if (Object.keys(chats).length > 12 && !this.windows.has(key)) delete chats[key]
    this.patch({ chats })
    this.persist()
  }
  private reload(cid: string, force = true) {
    this.timer('load:' + cid, 120, () => void this.open(cid, undefined, force, false).catch(drop))
  }
  private receive(event: ChatProtocolEvent) {
    const cid = event.conversationId
    if (this.preview?.cid === cid) this.preview.stale = true
    if (event.scope === 'run' && ['run_completed', 'run_failed', 'run_cancelled'].includes(event.type)) {
      for (const entry of this.journal.entries)
        if (
          entry.state === 'unknown' &&
          entry.command === 'chat_send_message' &&
          entry.conversationId === cid
        )
          this.lookupAfterRun(entry.id)
    }
    if (
      event.scope === 'run' &&
      [
        'user_prompt_requested',
        'user_prompt_resolved',
        'session_consent_requested',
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
    if (!w) return
    const state = applyEvent(w, event)
    if (state === 'gap') this.reload(cid, event.type === 'stream_attempt_discarded')
    if (state === 'settled') {
      this.publishChat(w)
      this.reload(cid)
    }
    if (state === 'changed')
      this.timer('batch:' + cid, 40, () => {
        const current = this.windows.get(cid)
        if (current) this.publishChat(current)
      })
  }
  private async readWindow(rpc: RPC, cid: string, anchor?: string) {
    const raw = await rpc('chat_get_conversation_window', {
      conversationId: cid,
      anchorMessageId: anchor,
      deferToolResults: true,
      markViewed: false,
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
  removeConversationLocal(cid: string) {
    this.windows.delete(cid)
    if (this.focus === cid) this.focus = undefined
    const nextChats = { ...this.state.chats }
    delete nextChats[cid]
    const nextThreads = this.state.threads.filter((t) => t.id !== cid)
    if (this.directory) {
      this.directory = { ...this.directory, threads: nextThreads }
    }
    this.patch({ chats: nextChats, threads: nextThreads })
    this.persist()
  }
  async open(cid: string, anchor?: string, force = false, focus = true): Promise<void> {
    if (focus) this.focus = cid
    if (this.state.status !== 'online' && this.state.chats[cid]) return
    const g = this.generation
    const current = this.opening.get(cid)
    if (current) {
      if (anchor || force) {
        await current.busy.catch(drop)
        check(this.live(g), 'STALE')
        return this.open(cid, anchor, true, false)
      }
      return current.busy
    }
    const rpc = this.request()
    const load = { buffer: [] as ChatProtocolEvent[], retry: false, busy: Promise.resolve() }
    this.opening.set(cid, load)
    load.busy = (async () => {
      let w: Window | undefined
      const preview = this.preview?.cid === cid ? this.preview : undefined
      if (preview) this.preview = undefined
      let old = this.windows.get(cid)
      if (
        !old &&
        !anchor &&
        !force &&
        preview &&
        !preview.stale &&
        Date.now() - preview.started < previewLifetime
      )
        old = await preview.result
      if (old && !anchor && !force) {
        const result = syncValue(await rpc('chat_sync_state', syncRequest(cid, old)), cid)
        // Paging may have committed a prefix during this sync. Only this
        // open can replace the source, and incoming events are buffered.
        const latest = this.windows.get(cid) ?? old
        const copy = { ...latest }
        if (recover(copy, result)) w = copy
        if (w && this.live(g)) this.enrich(requests(result))
      }
      // A concurrent write may invalidate a window before sync. Retry the
      // read once, never show a partially applied recovery or loop forever.
      for (let attempt = 0; !w && attempt < 2; attempt++) {
        const candidate = await this.readWindow(rpc, cid, anchor)
        const result = syncValue(await rpc('chat_sync_state', syncRequest(cid, candidate)), cid)
        if (recover(candidate, result)) {
          w = candidate
          if (this.live(g)) this.enrich(requests(result))
        }
      }
      check(w && this.live(g), 'STALE')
      this.windows.delete(cid)
      this.windows.set(cid, w)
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
    })
    return load.busy
  }
  async delegations(cid: string) {
    const w = this.windows.get(cid)
    check(w, 'STALE')
    const request = Symbol()
    this.projections.set(w, request)
    const rpc = this.request()
    const children = delegationRows(await rpc('chat_get_delegation_projection', { conversationId: cid }), cid)
    check(this.windows.get(cid) === w && this.projections.get(w) === request, 'STALE')
    if (children.length || w.chat.subagents.some((a) => a.currentTaskId)) {
      const ids = new Set(children.flatMap((a) => [a.id, a.currentTaskId]))
      const remaining = w.chat.subagents.filter((a) => !a.currentTaskId && !ids.has(a.id))
      w.chat = { ...w.chat, subagents: [...remaining, ...children] }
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
    }
  }
  async write(request: Write, ephemeral?: Row) {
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
      if (message) check(this.ensureSendable(entry.conversationId, false, entry) === context, 'STALE')
    } catch (error) {
      await this.journal.transition(entry, 'paused').catch(() => this.journal.uncertain(entry))
      throw error
    }
    return this.dispatch(entry, rpc, ephemeral)
  }
  private async dispatch(entry: Entry, rpc: RPC, ephemeral?: Row) {
    try {
      return await submit(this.journal, entry, rpc, false, ephemeral)
    } finally {
      this.lookupAttempt = 0
      this.scheduleLookup()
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
  // A long wait for user input can outlast all scheduled lookups. Completion
  // can precede the receipt commit, so coalesce signals and allow it to land.
  // Only the original command receipt can confirm this particular message.
  private lookupAfterRun(commandId: string) {
    if (!this.state.writable) return
    this.timer('settled:' + commandId, 1000, () => {
      if (this.lookups.has(commandId)) this.lookupAfterRun(commandId)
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
      const checkStatus = submit(this.journal, e, rpc, true)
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
      if (this.lookups.get(e.id) === checkStatus) this.lookups.delete(e.id)
    }
    if (this.live(g)) this.scheduleLookup()
  }
  ensureSendable(cid: string, offline = false, own?: Entry) {
    // The visible snapshot can trail run_started by one render batch.
    const chat = this.windows.get(cid)?.chat ?? this.state.chats[cid]
    check(
      !chat?.runId && !chat?.archived && !this.state.pending.some((p) => p.conversationId === cid),
      'STALE',
    )
    check(!this.journal.entries.some((e) => e !== own && blocksSend(e, cid, offline)), 'UNKNOWN')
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
    if (this.jobs.has('drain') || !this.state.writable) return
    const g = this.generation
    await this.exclusive('drain', async () => {
      const rpc = this.request(true)
      const safe = new Map<string, { previous: string; next: string }>()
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
    })
  }
}
