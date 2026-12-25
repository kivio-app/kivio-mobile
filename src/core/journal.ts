import type { Transport } from '../../modules/kivio-transport'
import { check, id, integer, object, rows, str, errorCode, record, type Row } from './decode'
import type { Chat, Delivery, Host, Upload } from './types'

export type Entry = Delivery & {
  args?: Row
  baseline?: string
  messageId?: string
  uploadVersion?: string
  workspacePeer?: string
}
interface Data {
  schema: 1
  drafts: Record<string, string>
  entries: Entry[]
}
export type Write = {
  command: string
  args: Row
  conversationId: string
  text?: string
  queued?: boolean
  baseline?: string
  draftVersion?: number
  uploadVersion?: string
  workspacePeer?: string
}
type Edit = { text: string }
type Files = Pick<Transport, 'read' | 'write' | 'removeFile'>
const keep = new Set(['paused', 'queued', 'unknown', 'sending'])
// Paused or rejected commands may be removed or restored as drafts. Only
// commands proven to be queued can advance to an actual network submission.
const transitions: Record<Delivery['state'], readonly Delivery['state'][]> = {
  queued: ['sending', 'paused'],
  sending: ['paused', 'unknown', 'accepted', 'rejected'],
  unknown: ['accepted', 'rejected'],
  accepted: [],
  paused: [],
  rejected: [],
}
const commands = new Set([
  'chat_cancel_delegated_task',
  'bot_group_post',
  'bots_transfer_host',
  'chat_send_message',
  'chat_create_project',
  'chat_create_set',
  'chat_create_conversation',
  'chat_set_agent_runtime',
  'bots_create_topic_chat',
  'bots_open_home_chat',
  'scheduled_task_run_now',
  'scheduled_task_set_enabled',
  'scheduled_task_cancel_run',
  'automation_set_enabled',
  'automation_run',
  'automation_cancel_run',
  'chat_stop_run',
  'chat_consent_run',
  'chat_confirm_tool_call',
  'chat_submit_user_choice',
  'dock_terminal_create',
  'dock_terminal_close',
])
const fileKey = (key: string, name: string) => 'mobile.1.' + key + '.' + name
const sensitive = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/i,
  /\b(?:bearer|dpop)\s+[\w+/.=-]+|\bbasic\s+[a-z0-9+/]{12,}={0,2}/i,
  /(?:\b(?:[\w-]*token|password|passwd|secret|api[_-]?key|signature|credential|x-amz-[\w-]+|sig|authorization)|密码|密钥)["']?\s*[:=：]/i,
  /\b(?:sk-[a-zA-Z0-9_-]{20,}|gh[pousr]_[\w-]{24,}|github_pat_[\w-]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/,
  /https?:\/\/(?:[^\s/]+:[^\s/]+@|\S+\?\S+)/i,
]
export function isPlain(text: string) {
  return !sensitive.some((pattern) => pattern.test(text))
}
// Task and bot IDs can coincide with conversation IDs. Only unresolved chat
// commands affect the composer. Explicit offline messages are queued in order.
export function blocksSend(e: Delivery, cid: string, offline: boolean) {
  return (
    e.conversationId === cid &&
    e.command.startsWith('chat_') &&
    !isWorkspaceCreation(e.command) &&
    (e.state === 'unknown' ||
      e.state === 'sending' ||
      e.state === 'paused' ||
      (!offline && e.state === 'queued'))
  )
}
// Shared only as a yes/no exclusion check. The owning route retains the
// command ID, payload and authority to look up or submit the original write.
function operation(e: Entry) {
  const target = e.conversationId
  switch (e.command) {
    case 'chat_send_message':
      return 'send:' + target
    case 'chat_create_project':
    case 'chat_create_set':
      return workspaceOperation(e.command, e.args?.name)
    case 'chat_create_conversation':
      return target
    case 'chat_stop_run':
      return 'stop:' + JSON.stringify([target, e.args?.expectedRunId])
    case 'chat_consent_run':
      return 'consent:' + JSON.stringify([target, e.args?.expectedRunId])
    case 'chat_submit_user_choice':
    case 'chat_confirm_tool_call':
      return 'request:' + e.args?.interactionId
    case 'chat_cancel_delegated_task':
      return 'delegation:' + e.args?.taskId
    case 'bots_open_home_chat':
    case 'bots_create_topic_chat':
      return 'bot:' + target
    case 'bot_group_post':
      return 'group:' + target
    case 'bots_transfer_host':
      return 'transfer:' + target
    case 'dock_terminal_create':
      return 'terminal:' + target
  }
  if (e.command.startsWith('scheduled_task_')) return 'schedule:' + target
  if (e.command.startsWith('automation_')) return 'automation:' + target
}
function safeArguments(value: unknown): boolean {
  if (typeof value === 'string') return isPlain(value)
  if (Array.isArray(value)) return value.every(safeArguments)
  if (record(value)) return Object.values(value).every(safeArguments)
  return true
}
export function baseline(chat: Chat) {
  return JSON.stringify([
    chat.id,
    chat.revision,
    chat.messages.at(-1)?.id,
    chat.agent,
    chat.model,
    chat.cwd,
    chat.projectId,
    chat.setId,
    chat.providerId,
    chat.botId,
  ])
}
export function canResume(entry: Entry, chat: Chat, pending: boolean, now: number): boolean {
  return (
    entry.state === 'queued' &&
    entry.command === 'chat_send_message' &&
    !!entry.text &&
    isPlain(entry.text) &&
    !chat.archived &&
    !chat.runId &&
    !pending &&
    entry.conversationId === chat.id &&
    !!entry.baseline &&
    baseline(chat) === entry.baseline &&
    now >= entry.createdAt &&
    now - entry.createdAt <= 60000
  )
}
type Binding = { environmentId: string; subjectId?: string }
function checkBinding(source: Row, binding?: Binding) {
  if (source.environmentId !== undefined || source.subjectId !== undefined) {
    check(
      binding && binding.environmentId === source.environmentId && binding.subjectId === source.subjectId,
      'MISMATCH',
    )
  }
}
function parse(source: Row, key: string): Data {
  check(source.schema === 1 && (source.key === undefined || source.key === key))
  const drafts = Object.fromEntries(
    Object.entries(object(source.drafts)).map(([key, value]) => {
      check(typeof value === 'string')
      return [id(key), value]
    }),
  )
  const entries = rows(source.entries).map((r): Entry => {
    const state = r.state
    check(
      state === 'queued' ||
        state === 'sending' ||
        state === 'unknown' ||
        state === 'accepted' ||
        state === 'paused' ||
        state === 'rejected',
    )
    const command = id(r.command)
    check(commands.has(command))
    return {
      id: id(r.id),
      command,
      conversationId: id(r.conversationId),
      createdAt: integer(r.createdAt),
      state: state === 'queued' ? 'paused' : state === 'sending' ? 'unknown' : state,
      text: str(r.text),
      args: r.args ? object(r.args) : undefined,
      messageId: str(r.messageId),
      uploadVersion: str(r.uploadVersion),
      originId: str(r.originId),
      workspacePeer: str(r.workspacePeer),
      baseline: str(r.baseline),
      error: str(r.error),
    }
  })
  check(new Set(entries.map((e) => e.id)).size === entries.length)
  return { schema: 1, drafts, entries }
}
function toDelivery(e: Entry): Delivery {
  const { id, conversationId, command, state, createdAt, text, error, originId, messageId } = e
  return { id, conversationId, command, state, createdAt, text, error, originId, messageId }
}

/** Single writer per authorization. Persist the immutable command before transport can see it. */
export class Journal {
  private data: Data = { schema: 1, entries: [], drafts: {} }
  private tail = Promise.resolve()
  private valid = false
  private optimistic = new Map<string, Edit>()
  private revisions = new Map<string, number>()
  private draftBatch?: { edits: Map<string, Edit>; task: Promise<void> }
  private uploads: Record<string, Upload[]> = {}
  private versions: Record<string, string> = {}
  private cleanupPending = false
  constructor(
    readonly key: string,
    private files: Files,
    private publish: (partial: Partial<Host>) => void,
    private uuid: () => string,
    private binding?: Binding,
  ) {}
  private file(name = 'intent') {
    return fileKey(this.key, name)
  }
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    // Every operation seals previous input so edits cannot cross a send,
    // cancellation, receipt write or application shutdown.
    this.draftBatch = undefined
    const task = this.tail.then(op)
    this.tail = task.then(
      () => {},
      () => {},
    )
    return task
  }
  async load() {
    return this.enqueue(async () => {
      const raw = await this.files.read(this.file())
      const intent = raw ? object(JSON.parse(raw)) : undefined
      const images = await this.files.read(this.file('uploads'))
      const source = images ? object(JSON.parse(images)) : undefined
      // Validate both files before publishing or migrating either. A recycled
      // route ID must never authorize a lookup under another proof key.
      if (intent) checkBinding(intent, this.binding)
      if (source?.schema === 1) checkBinding(source, this.binding)
      if (intent) this.data = parse(intent, this.key)
      if (source) {
        const bytes = source.schema === 1 ? object(source.items) : source
        if (source.schema === 1) check(source.key === this.key)
        this.uploads = Object.fromEntries(
          Object.entries(bytes).map(([cid, items]) => [
            id(cid),
            rows(items).map((r) => ({ name: id(r.name), mimeType: id(r.mimeType), base64: id(r.base64) })),
          ]),
        )
        const versions = source.schema === 1 && record(source.versions) ? source.versions : {}
        // Pre-versioned drafts have one stable revision until the first edit.
        this.versions = Object.fromEntries(
          Object.keys(this.uploads).map((cid) => [cid, str(versions[cid]) ?? 'original']),
        )
        if (this.binding && source.environmentId === undefined)
          await this.persistUploads(this.uploads, this.versions)
        await this.releaseAccepted()
      }
      if (this.binding && intent && intent.environmentId === undefined)
        await this.files.write(this.file(), JSON.stringify({ ...this.data, key: this.key, ...this.binding }))
      this.publish({
        deliveries: this.data.entries.map(toDelivery),
        drafts: this.drafts(),
        uploads: this.uploads,
      })
      this.valid = true
    })
  }
  get entries() {
    return this.data.entries
  }
  pending(job: string, includeQueued = false) {
    return this.entries.some(
      (e) =>
        (e.state === 'unknown' || e.state === 'sending' || (includeQueued && e.state === 'queued')) &&
        operation(e) === job,
    )
  }
  pauseQueued() {
    // Serialize behind any in-flight queue write. The new grant cannot
    // subscribe and drain until this transition is durable.
    return this.save((data) => ({
      ...data,
      entries: data.entries.map((e) => (e.state === 'queued' ? { ...e, state: 'paused' } : e)),
    }))
  }
  get ready() {
    return this.valid
  }
  private drafts() {
    const drafts = { ...this.data.drafts }
    for (const [cid, { text }] of this.optimistic) {
      if (text) drafts[cid] = text
      else delete drafts[cid]
    }
    return drafts
  }
  private save(fn: (old: Data) => Data, edits?: Map<string, Edit>) {
    return this.enqueue(async () => {
      if (edits && this.draftBatch?.edits === edits) this.draftBatch = undefined
      check(this.valid, '待发记录不可用，未发送')
      const next = fn(this.data)
      const drafts = Object.fromEntries(Object.entries(next.drafts).filter(([, value]) => isPlain(value)))
      await this.files.write(this.file(), JSON.stringify({ ...next, key: this.key, ...this.binding, drafts }))
      if (!this.valid) throw new Error('授权已失效')
      this.data = next
      await this.releaseAccepted()
      if (edits) {
        for (const [cid, edit] of edits) if (this.optimistic.get(cid) === edit) this.optimistic.delete(cid)
      } else this.publish({ deliveries: this.data.entries.map(toDelivery), drafts: this.drafts() })
    })
  }
  draftVersion(cid: string) {
    return this.revisions.get(cid) ?? 0
  }
  draft(cid: string, text: string) {
    id(cid)
    const edit = { text }
    this.revisions.set(cid, this.draftVersion(cid) + 1)
    this.optimistic.set(cid, edit)
    // Coalesce only writes that have not started yet. The input is visible
    // immediately and every caller awaits the write containing its latest edit.
    if (!this.draftBatch) {
      const edits = new Map<string, Edit>()
      const task = this.save((data) => {
        const drafts = { ...data.drafts }
        for (const [key, { text }] of edits) {
          if (text) drafts[key] = text
          else delete drafts[key]
        }
        return { ...data, drafts }
      }, edits)
      this.draftBatch = { edits, task }
    }
    const { edits, task } = this.draftBatch
    edits.set(cid, edit)
    this.publish({ drafts: this.drafts() })
    return task
  }
  uploadVersion(cid: string, uploads: Upload[]) {
    const draft = this.uploads[cid]
    if (!uploads.length || draft?.length !== uploads.length) return
    if (
      !draft.every(
        (file, i) =>
          file.name === uploads[i].name &&
          file.mimeType === uploads[i].mimeType &&
          file.base64 === uploads[i].base64,
      )
    )
      return
    return this.versions[cid]
  }
  private persistUploads(items: Record<string, Upload[]>, versions: Record<string, string>) {
    return this.files.write(
      this.file('uploads'),
      JSON.stringify({ schema: 1, key: this.key, ...this.binding, items, versions }),
    )
  }
  // The intent file is the commit point. Repeat interrupted cleanup at boot,
  // without deleting a newer draft (even if it has identical bytes).
  private async releaseAccepted() {
    if (!this.cleanupPending && !Object.keys(this.versions).length) return
    const remove = this.data.entries.filter(
      (e) =>
        e.command === 'chat_send_message' &&
        e.state === 'accepted' &&
        e.uploadVersion &&
        e.uploadVersion === this.versions[e.conversationId],
    )
    if (!this.cleanupPending && !remove.length) return
    const items = { ...this.uploads },
      versions = { ...this.versions }
    for (const e of remove) {
      delete items[e.conversationId]
      delete versions[e.conversationId]
    }
    this.uploads = items
    this.versions = versions
    this.publish({ uploads: items })
    try {
      await this.persistUploads(items, versions)
      this.cleanupPending = false
    } catch {
      this.cleanupPending = true
      this.publish({ error: '附件已发送，清理将在下次写入或重启时重试' })
    }
  }
  draftUploads(cid: string, uploads: Upload[], expected?: string | Upload[] | null) {
    id(cid)
    return this.enqueue(async () => {
      check(this.valid)
      if (typeof expected === 'string') {
        if (this.versions[cid] !== expected) return
      } else if (expected !== undefined) check((this.uploads[cid] ?? null) === expected, 'STALE')
      const next = { ...this.uploads },
        versions = { ...this.versions }
      if (uploads.length) {
        next[cid] = uploads
        versions[cid] = this.uuid()
      } else {
        delete next[cid]
        delete versions[cid]
      }
      await this.persistUploads(next, versions)
      this.cleanupPending = false
      check(this.valid)
      this.uploads = next
      this.versions = versions
      this.publish({ uploads: next })
    })
  }
  async begin(write: Write): Promise<Entry> {
    const { command, conversationId, text, queued, baseline } = write
    check(commands.has(command))
    const args: Row = JSON.parse(JSON.stringify(write.args))
    check(safeArguments(args) && (!text || isPlain(text)) && (!baseline || isPlain(baseline)), 'INVALID')
    const entry: Entry = {
      id: this.uuid(),
      command,
      args,
      conversationId,
      originId: conversationId,
      text,
      state: queued ? 'queued' : 'sending',
      baseline,
      createdAt: Date.now(),
      messageId: str(args.userMessageId),
      uploadVersion: write.uploadVersion,
      workspacePeer: write.workspacePeer,
    }
    const unchanged =
      write.draftVersion === undefined || write.draftVersion === this.draftVersion(conversationId)
    await this.save((data) => {
      const drafts = { ...data.drafts }
      if (unchanged && command === 'chat_send_message' && text === drafts[conversationId])
        delete drafts[conversationId]
      return { ...data, drafts, entries: [...data.entries, entry] }
    })
    return entry
  }
  // A failed post-submit flush must still support read-only reconciliation in this process.
  // The previous on-disk state remains 'sending', which restores as 'unknown'.
  async uncertain(entry: Entry) {
    await this.enqueue(async () => {
      const index = this.data.entries.indexOf(entry)
      if (index < 0 || entry.state !== 'sending' || !this.valid) return
      const entries = this.data.entries.slice()
      entries[index] = { ...entry, state: 'unknown' }
      this.data = { ...this.data, entries }
      this.publish({ deliveries: entries.map(toDelivery), error: '回执未能写入本机，请核对原操作' })
    })
  }
  async transition(entry: Entry, state: Delivery['state'], target?: string, message?: string) {
    check(transitions[entry.state].includes(state), 'STALE')
    const next: Entry = { ...entry, conversationId: target ?? entry.conversationId, state, error: message }
    if (!keep.has(state)) {
      delete next.args
      delete next.baseline
      delete next.workspacePeer
      if (state === 'accepted') delete next.text
    }
    await this.save((data) => {
      const entries = data.entries.slice()
      const index = entries.indexOf(entry)
      check(index !== -1, '记录状态已变化，请重新核对')
      entries[index] = next
      return {
        ...data,
        entries: entries.filter(
          (e, i) =>
            e.state !== 'accepted' || i >= entries.length - 40 || (this.cleanupPending && e.uploadVersion),
        ),
      }
    })
    return next
  }
  cancel(deliveryId: string, restore = false) {
    return this.save((data) => {
      const e = data.entries.find((x) => x.id === deliveryId)
      check(
        e && (e.state === 'paused' || e.state === 'queued' || e.state === 'rejected'),
        '请求已经发出，请核对原命令',
      )
      const drafts = { ...data.drafts }
      const current = drafts[e.conversationId]
      if (restore && e.text && e.text !== current)
        drafts[e.conversationId] = [current, e.text].filter(Boolean).join('\n')
      return { ...data, drafts, entries: data.entries.filter((d) => d !== e) }
    })
  }
  async detach() {
    await this.enqueue(async () => {
      this.valid = false
    })
  }
  async clear() {
    this.valid = false
    await this.enqueue(async () => {
      this.valid = false
      this.data = { schema: 1, entries: [], drafts: {} }
      this.uploads = {}
      this.versions = {}
      this.optimistic.clear()
      this.revisions.clear()
      await Promise.all([this.files.removeFile(this.file()), this.files.removeFile(this.file('uploads'))])
    })
  }
}

export type RPC = (command: string, args?: Row, commandId?: string) => Promise<unknown>
export function isWorkspaceCreation(command: string) {
  return command === 'chat_create_project' || command === 'chat_create_set'
}

export function workspaceOperation(command: string, name: unknown) {
  return 'new-workspace:' + JSON.stringify([command, name])
}

/** Also used in memory for handoffs that must never be written to the journal. */
export function messageReceipt(conversationId: string, messageId: string | undefined, value: unknown) {
  const body = object(value)
  if (body.success === false && !record(body.conversation))
    throw Object.assign(new Error('电脑未接收此消息'), { code: 'REJECTED' })
  const c = object(body.conversation)
  check(
    messageId && c.id === conversationId &&
      rows(c.messages).some((m) => m.id === messageId && m.role === 'user'),
  )
  check(typeof body.success === 'boolean')
  return {
    target: conversationId,
    warning: body.success === false ? '电脑已保存消息，本轮执行失败' : undefined,
  }
}

export function receipt(entry: Entry, value: unknown): { target: string; warning?: string } {
  if (isWorkspaceCreation(entry.command)) {
    const body = object(value)
    const project = entry.command === 'chat_create_project'
    const group = object(project ? body.project : body.set)
    check(body.success === true && group.name === id(entry.args?.name))
    if (project) check(!group.rootPath && !group.root_path)
    return { target: id(group.id) }
  }
  if (entry.command === 'chat_send_message')
    return messageReceipt(entry.conversationId, entry.messageId, value)
  if (entry.command === 'bot_group_post' || entry.command === 'bots_transfer_host') {
    const body = object(value),
      input = object(entry.args?.input)
    check(body.botId === input.botId)
    if (entry.command === 'bot_group_post')
      check(
        body.id === (input.id ?? input.postId) &&
          body.postId === input.postId &&
          body.conversationId === input.conversationId,
      )
    else
      check(
        body.requestId === input.requestId &&
          body.homeConversationId === input.homeConversationId &&
          body.toBotId === input.toBotId &&
          body.toHomeConversationId === input.toHomeConversationId &&
          body.environmentId === input.environmentId &&
          body.purpose === input.purpose,
      )
    return { target: entry.conversationId }
  }
  if (
    entry.command === 'chat_create_conversation' ||
    entry.command.startsWith('bots_') ||
    entry.command === 'chat_set_agent_runtime'
  ) {
    const body = object(value)
    check(body.success !== false)
    const c = object(body.conversation ?? body)
    const target = id(c.id)
    if (entry.command === 'chat_create_conversation') {
      const { projectId, setId } = object(entry.args)
      check(projectId ? projectId === c.project_id : !!setId && setId === c.set_id)
    } else if (entry.command === 'chat_set_agent_runtime') {
      const runtime = object(c.agent_runtime)
      const expected = object(entry.args?.agentRuntime)
      check(target === entry.conversationId && runtime.kind === expected.kind)
      if (expected.kind === 'external') {
        check(runtime.externalAgentId === expected.externalAgentId)
        if (expected.externalModel && expected.externalModel !== 'default')
          check(runtime.externalModel === expected.externalModel)
      }
    } else check((c.bot_id ?? c.botId) === entry.args?.botId)
    return { target }
  }
  if (entry.command === 'scheduled_task_run_now') {
    check(object(value).taskId === entry.args?.id && str(object(value).id))
  } else if (entry.command === 'automation_run') check(str(object(value).runId))
  else if (entry.command.endsWith('_set_enabled'))
    check(object(value).id === entry.args?.id && object(value).enabled === entry.args?.enabled)
  else if (entry.command === 'scheduled_task_cancel_run' && value !== null)
    check(object(value).id === entry.args?.runId)
  else if (entry.command === 'chat_stop_run' || entry.command === 'chat_consent_run') {
    const body = object(value)
    check(body.success === true)
    // Diagnostics can contain paths or credentials. Retain a safe indication
    // that the stop succeeded but the Host could not publish its final state.
    if (entry.command === 'chat_stop_run' && str(body.warning))
      return { target: entry.conversationId, warning: '已停止，请在电脑上核对停止标记和目标状态' }
  } else if (
    entry.command === 'automation_cancel_run' ||
    entry.command === 'chat_confirm_tool_call' ||
    entry.command === 'chat_submit_user_choice'
  )
    check(value === null)
  else if (entry.command === 'chat_cancel_delegated_task')
    check(value === null || value === true || object(value).success === true)
  else if (entry.command === 'dock_terminal_create') id(object(value).sessionId)
  return { target: entry.conversationId }
}

export async function submit(
  journal: Journal,
  entry: Entry,
  rpc: RPC,
  lookup = false,
  ephemeral?: Row,
  verifyTarget?: (target: string) => Promise<void>,
) {
  check(entry.args && (lookup ? entry.state === 'unknown' : entry.state === 'sending'))
  const args = entry.args
  let value: unknown, outcome: ReturnType<typeof receipt>
  let workspaceId: string | undefined
  try {
    // A validated 4.0.9 creation receipt cannot be reconstructed by the host
    // after a restart. Keep its ID if only the directory was delayed.
    if (
      lookup && verifyTarget && isWorkspaceCreation(entry.command) &&
      entry.originId === entry.command && entry.conversationId !== entry.command
    ) {
      outcome = { target: entry.conversationId }
    } else {
      if (entry.command === 'bots_transfer_host') {
        check(object(args.input).action === 'status')
        value = lookup ? await rpc(entry.command, args) : await rpc(entry.command, object(ephemeral), entry.id)
      } else {
        check(!ephemeral)
        if (!lookup) value = await rpc(entry.command, args, entry.id)
        else value = await rpc('kivio_command_status', { cmd: entry.command, args, commandId: entry.id })
      }
      outcome = receipt(entry, value)
      if (isWorkspaceCreation(entry.command)) workspaceId = outcome.target
    }
    if (verifyTarget) await verifyTarget(outcome.target)
  } catch (error) {
    const code = errorCode(error)
    // A generic status-query failure can mean the current grant has less
    // access. Only an explicit negative receipt settles an unknown write.
    const stale = !lookup && code === 'STALE_RUN'
    if (stale || (lookup ? code === 'REQUEST_REJECTED' : code === 'REJECTED')) {
      await journal
        .transition(entry, 'rejected', undefined, '电脑拒绝了操作')
        .catch(() => journal.uncertain(entry))
      // A rejected message never reached the conversation. Keep the
      // conditional-run refresh signal for commands such as chat_stop_run.
      throw new Error(stale && entry.command !== 'chat_send_message' ? 'STALE' : 'REJECTED')
    }
    if (!lookup) await journal.transition(entry, 'unknown', workspaceId).catch(() => journal.uncertain(entry))
    throw new Error('UNKNOWN')
  }
  try {
    await journal.transition(entry, 'accepted', outcome.target, outcome.warning)
  } catch {
    await journal.uncertain(entry)
    throw new Error('UNKNOWN')
  }
  return { value, target: outcome.target }
}
