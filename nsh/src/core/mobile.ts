import { batch, computed, signal, type Accessor, type Signal } from 'nsh'
import { devices, routeFor, routesOf, sameDevice } from './devices'
import type { Catalog, Transport, TransportHost as Registration } from './transport'
import { check, errorCode, id, integer, object, record, rows, str, time, unique } from './decode'
import type { Chat, Host, Mobile, State, Task, Upload } from './types'
import { pendingRows, sameRequest } from './chat'
import { isPlain } from './journal'
import { Session } from './session'
import * as work from './work'
import * as team from './collaboration'
import { createDemoEngine, type DemoEngine, type DemoOptions } from './demo'
import { getTransport } from './transportBridge'

const readDevelopment = new Set([
  'dock_capabilities',
  'dock_resolve_cwd',
  'dock_project_repositories',
  'dock_project_icon',
  'dock_fs_list',
  'dock_fs_search',
  'dock_fs_read',
  'dock_fs_page',
  'dock_git_status',
  'dock_git_snapshot',
  'dock_git_diff',
  'dock_git_log',
  'dock_git_commit_diff',
  'dock_git_branches',
  'dock_git_diff_stat',
  'dock_project_preview',
  'chat_get_turn_diff',
  'dock_terminal_read',
])
const transient = new Set(['dock_terminal_write', 'dock_terminal_resize'])
const terminal = new Set(['dock_terminal_create', 'dock_terminal_close'])
const ignored = () => {}

export function defaultUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1)
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${((8 + Math.floor(Math.random() * 4)) & 0xf).toString(16)}${hex().slice(1)}-${hex()}${hex()}${hex()}`
}

function validCatalog(catalog: Catalog) {
  unique(catalog.hosts)
  for (const h of catalog.hosts) {
    id(h.id)
    id(h.environmentId)
    id(h.label)
    check(h.kind === 'link' || h.kind === 'direct')
    check(h.kind === 'direct' || catalog.account)
  }
  return catalog
}

const SUPPORTED_PASTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
])

export function isSupportedPastedImageMime(mimeType: string): boolean {
  return SUPPORTED_PASTED_IMAGE_MIMES.has(mimeType.trim().toLowerCase())
}

export function createMobile(
  native: Transport,
  uuid: () => string = defaultUuid,
  stage = 3,
): Mobile {
  const stateSig = signal<State>({ ready: false, hosts: [], account: null })
  let sequence = 0
  let foreground = true
  let connected = true
  let network: string | undefined
  let detach: (() => void) | undefined
  const hostsMap = new Map<string, Session>()
  const closing = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()

  function update(patch: Partial<State> = {}) {
    const prev = stateSig()
    const routes = Array.from(hostsMap.values(), (s) => s.view())
    const next: State = { ...prev, ...patch, routes, hosts: devices(routes, prev.hosts) }
    stateSig.set(next)
    for (const listener of listeners) listener()
  }

  function session(key: string) {
    const current = hostsMap.get(key)
    check(current, 'REVOKED')
    return current
  }

  function task(key: string, t: Task) {
    const s = session(key)
    check(!t.ownerKey || t.ownerKey === key, 'STALE')
    check(
      s.state.tasks.some((r) => r.id === t.id && r.kind === t.kind),
      'STALE',
    )
    return s
  }

  function retire(s: Session, clear: boolean) {
    const barrier = s.close(clear, closing.get(s.key))
    closing.set(s.key, barrier)
    const release = () => {
      if (closing.get(s.key) === barrier) closing.delete(s.key)
    }
    void barrier.then(release, release)
    return barrier
  }

  async function drop(key: string) {
    const s = hostsMap.get(key)
    if (!s) return
    hostsMap.delete(key)
    update()
    await retire(s, true)
  }

  function attach(r: Registration) {
    const s: Session = new Session(
      r,
      native,
      uuid,
      update,
      () => {
        if (hostsMap.get(r.id) !== s) return
        void drop(r.id).catch(() => update({ error: '无法清除旧数据' }))
      },
      (pin) =>
        ![...hostsMap.values()].some(
          (peer) =>
            peer !== s &&
            peer.state.environmentId === r.environmentId &&
            !!peer.state.hostKeyId &&
            peer.state.hostKeyId !== pin &&
            peer.state.status !== 'mismatch',
        ),
      (job) =>
        [...hostsMap.values()].some((peer) => peer !== s && sameDevice(s.state, peer.state) && peer.blocks(job)),
    )
    hostsMap.set(r.id, s)
    if (!foreground || !connected) s.setActive(foreground, connected)
    const previous = closing.get(r.id)
    void (previous ? previous.then(() => s.start()) : s.start()).catch(() =>
      update({ error: '旧授权分区仍在清理，请重新连接' }),
    )
  }

  async function apply(c: Catalog, refreshNow: boolean) {
    const cur = stateSig()
    const accountChanged =
      cur.account?.relay !== c.account?.relay || cur.account?.email !== c.account?.email
    const stale = [...hostsMap.values()].filter(
      (s) =>
        (s.state.kind === 'link' && accountChanged) ||
        !c.hosts.some(
          (h) =>
            h.id === s.key &&
            h.environmentId === s.state.environmentId &&
            h.kind === s.state.kind &&
            h.subjectId === s.subjectId,
        ),
    )
    const cleared = stale.map((s) => drop(s.key))
    for (const r of c.hosts) {
      const s = hostsMap.get(r.id)
      if (!s) attach(r)
      else if (refreshNow) {
        if (s.state.status === 'online') {
          void s.resync()
          void s.tasks().catch(ignored)
          void s.inbox().catch(ignored)
        } else if (s.state.status !== 'connecting') void s.connect()
      }
    }
    update({ account: c.account, ready: true, error: undefined })
    await Promise.all(cleared)
  }

  async function refresh(refreshSessions = true) {
    const n = ++sequence
    try {
      const local = validCatalog(await native.catalog())
      if (n !== sequence) return
      await apply(local, refreshSessions)
      if (!local.account || n !== sequence || !foreground || !connected) return
      const cloud = validCatalog(await native.refreshLink())
      if (n === sequence) await apply(cloud, false)
    } catch (error) {
      if (n !== sequence) return
      if (errorCode(error) === 'LOGIN') for (const s of hostsMap.values()) if (s.state.kind === 'link') s.lock()
      update({ ready: true, error: errorCode(error) ?? 'NETWORK' })
      throw error
    }
  }

  return {
    state: stateSig,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => stateSig(),
    async start() {
      if (detach) return
      detach = native.onEvent((e) => hostsMap.get(e.id)?.event(e))
      await refresh().catch(ignored)
    },
    stop() {
      ++sequence
      detach?.()
      detach = undefined
      for (const s of hostsMap.values()) void retire(s, false)
      hostsMap.clear()
      update({ ready: false, account: null })
    },
    setActive(active, reachable = true, networkType) {
      const route =
        reachable && networkType && networkType !== 'unknown' && networkType !== 'none'
          ? networkType
          : undefined
      const changed = route && network && route !== network
      if (route || !reachable) network = route
      if (foreground === active && connected === reachable) {
        if (active && reachable && changed) hostsMap.forEach((s) => s.checkRoute())
        return
      }
      foreground = active
      connected = reachable
      hostsMap.forEach((s) => s.setActive(active, reachable))
      if (active && reachable && detach) void refresh(false).catch(ignored)
    },
    prepareBackground() {
      hostsMap.forEach((s) => s.flushPendingCache())
    },
    probe() {
      if (!foreground || !connected) return
      hostsMap.forEach((s) => s.checkRoute())
    },
    refresh: () => refresh(),
    loadAll: (key) => session(key).resync(true),
    selectRoute(key) {
      const next = session(key).view()
      check(next.hostKeyId && next.status === 'online' && next.directoryReady, 'OFFLINE')
      const cur = stateSig()
      stateSig.set({ ...cur, hosts: cur.hosts.map((h) => (sameDevice(h, next) ? next : h)) })
      update()
    },
    retry: (key) => session(key).connect(),
    async logout() {
      ++sequence
      const clear = [...hostsMap.values()].filter((s) => s.state.kind === 'link').map((s) => drop(s.key))
      update({ account: null })
      await Promise.all([native.logout(), ...clear])
    },
    async remove(key, revoke) {
      ++sequence
      session(key)
      const clear = drop(key)
      const [confirmed] = await Promise.all([native.remove(key, revoke), clear])
      return confirmed
    },
    prefetch(key, cid) {
      hostsMap.get(key)?.prefetch(cid)
    },
    async open(key, cid, anchor) {
      await session(key).open(id(cid), anchor)
    },
    async older(key, cid) {
      await session(key).older(id(cid))
    },
    async draft(key, cid, text) {
      await session(key).journal.draft(cid, text)
    },
    async draftUploads(key, cid, uploads, expected) {
      await session(key).journal.draftUploads(cid, uploads, expected)
    },
    async cancel(key, deliveryId, restore) {
      await session(key).journal.cancel(deliveryId, restore)
    },
    async reconcile(key, commandId) {
      await session(key).reconcile(commandId)
    },
    async send(key, cid, text, uploads = [], skillId, onUploaded, clientMessageId) {
      const s = session(key)
      check(text.trim() || uploads.length, 'INVALID')
      id(cid)
      const validClientMsgId =
        clientMessageId &&
        /^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id(clientMessageId))
          ? id(clientMessageId)
          : undefined
      const userMessageId = validClientMsgId ?? 'msg_' + uuid()
      const host = s.state
      if (host.status !== 'online') {
        check(
          stage >= 2 &&
            (host.status === 'offline' || host.status === 'connecting') &&
            !uploads.length &&
            !skillId &&
            isPlain(text),
          'OFFLINE',
        )
        return s.exclusive('send:' + cid, () => s.queue(cid, text, userMessageId))
      }
      return s.exclusive('send:' + cid, async () => {
        check(host.writable, 'DENIED')
        const context = s.ensureSendable(cid)
        const rpc = s.request(true)
        const draftVersion = s.journal.draftVersion(cid)
        const uploadVersion = s.journal.uploadVersion(cid, uploads)
        const attachments: string[] = []
        for (const file of uploads) {
          check(
            stage >= 2 &&
              host.capabilities.attachmentUploads === true &&
              file.base64.length > 0 &&
              file.base64.length + file.name.length * 4 + 4096 <= 16 * 1024 * 1024,
            'INVALID',
          )
          const args = { name: file.name, dataBase64: file.base64 }
          const uploaded = object(
            isSupportedPastedImageMime(file.mimeType)
              ? await rpc('chat_save_pasted_image', { ...args, mimeType: file.mimeType }, uuid())
              : await rpc('chat_save_pasted_attachment', args, uuid()),
          )
          check(uploaded.success === true, 'REJECTED')
          attachments.push(id(uploaded.path))
          onUploaded?.(attachments.length)
        }
        if (uploads.length) check(s.ensureSendable(cid) === context, 'STALE')
        const args = {
          conversationId: cid,
          content: text,
          attachments,
          userMessageId,
          activeSkillId: skillId,
        }
        try {
          if (isPlain(text)) {
            await s.write({
              command: 'chat_send_message',
              args,
              conversationId: cid,
              text,
              draftVersion,
              uploadVersion,
            })
          } else {
            const value = object(await rpc('chat_send_message', args, uuid()))
            check(value.success === true && object(value.conversation).id === cid, 'UNKNOWN')
            if (s.state.drafts[cid] === text && draftVersion === s.journal.draftVersion(cid))
              await s.journal.draft(cid, '')
            if (uploadVersion) await s.journal.draftUploads(cid, [], uploadVersion)
          }
        } finally {
          void s.open(cid, undefined, true, false).catch(ignored)
          void s.inbox().catch(ignored)
        }
      })
    },
    async agents(key, projectId) {
      return session(key).agents(projectId)
    },
    async create(key, input) {
      const s = session(key)
      const { projectId, setId, agentId, model, providerId } = input
      check(
        !!projectId !== !!setId &&
          (projectId ? s.state.projects : s.state.sets).some((x) => x.id === (projectId ?? setId)),
        'STALE',
      )
      const target = 'new:' + JSON.stringify([projectId, setId])
      return s.exclusive(target, async () => {
        const remote = agentId !== 'builtin' && agentId !== 'chat'
        const args = { projectId, setId, ...(!remote ? { model, providerId } : {}) }
        const result = await s.write({ command: 'chat_create_conversation', args, conversationId: target })
        const cid = result.target
        const c = object(object(result.value).conversation)
        check(projectId ? c.project_id === projectId : c.set_id === setId, 'STALE')
        const current = record(c.agent_runtime) ? c.agent_runtime : {}
        const kind = remote ? 'external' : agentId
        if (remote || current.kind !== kind) {
          const agentRuntime = remote
            ? { kind, externalAgentId: id(agentId), externalModel: model }
            : { kind }
          const set = await s.write({
            command: 'chat_set_agent_runtime',
            args: { conversationId: cid, agentRuntime },
            conversationId: cid,
          })
          const runtime = object(object(object(set.value).conversation).agent_runtime)
          check(
            runtime.kind === kind &&
              (!remote ||
                (runtime.externalAgentId === agentId &&
                  (!model || model === 'default' || runtime.externalModel === model))),
            'STALE',
          )
        }
        void s.resync()
        return cid
      })
    },
    async botChat(key, botId, title) {
      const s = session(key)
      const bot = s.state.bots.find((b) => b.id === botId)
      check(bot, 'STALE')
      if (title === undefined && bot.homeConversationId) return bot.homeConversationId
      return s.exclusive('bot:' + botId, async () => {
        const op = title === undefined ? 'bots_open_home_chat' : 'bots_create_topic_chat'
        const out = await s.write({ command: op, conversationId: botId, args: { botId, title } })
        const c = object(object(out.value).conversation)
        check((c.bot_id ?? c.botId) === botId, 'STALE')
        void s.resync()
        return out.target
      })
    },
    async answer(key, p, answers) {
      check(!p.ownerKey || p.ownerKey === key, 'STALE')
      const s = session(key)
      const job =
        p.kind === 'consent'
          ? 'consent:' + JSON.stringify([p.conversationId, p.runId])
          : 'request:' + p.interactionId
      await s.exclusive(job, async () => {
        const rpc = s.request(true)
        try {
          const current = pendingRows(
            await rpc('device_pending_interactions'),
            s.state.pending,
            Date.now(),
            s.state.environmentId,
          )
          check(
            current.some((q) => sameRequest(q, p)),
            'STALE',
          )
          if (p.kind === 'approval' && typeof answers === 'boolean') {
            await s.verifyApproval(p)
            await s.write({
              command: 'chat_confirm_tool_call',
              args: { interactionId: p.interactionId, approved: answers, always: false },
              conversationId: p.conversationId,
            })
          } else if (p.kind === 'input' && typeof answers === 'object') {
            const command = 'chat_submit_user_choice'
            const args = { interactionId: p.interactionId, answers, skipped: false }
            const choices =
              p.questions?.length &&
              !p.sensitivity &&
              !p.questions.some((q) => q.isSecret) &&
              Object.entries(answers).every(([qKey, ans]) => {
                const question = p.questions?.find((q) => q.id === qKey)
                return (
                  question &&
                  ans.customText == null &&
                  ans.selectedOptionIds?.every((option) => question.options.some((o) => o.id === option))
                )
              })
            if (choices && isPlain(JSON.stringify(args)))
              await s.write({ command, args, conversationId: p.conversationId })
            else await rpc(command, args, uuid())
          } else if (
            p.kind === 'consent' &&
            typeof answers === 'boolean' &&
            s.state.full &&
            s.state.capabilities.conditionalChatConsent === true
          )
            await s.write({
              command: 'chat_consent_run',
              args: { conversationId: p.conversationId, expectedRunId: p.runId, granted: answers },
              conversationId: p.conversationId,
            })
          else throw new Error('DENIED')
        } finally {
          if (p.kind === 'consent') void s.open(p.conversationId, undefined, true, false).catch(ignored)
          await s.inbox().catch(ignored)
        }
      })
    },
    async stopRun(key, cid, runId) {
      const s = session(key)
      check(s.state.canStop && s.state.chats[cid]?.runId === runId, 'STALE')
      return s.exclusive('stop:' + JSON.stringify([cid, runId]), async () => {
        try {
          const { value } = await s.write({
            command: 'chat_stop_run',
            args: { conversationId: cid, expectedRunId: runId },
            conversationId: cid,
          })
          return !!str(object(value).warning)
        } finally {
          void s.open(cid, undefined, true, false).catch(ignored)
        }
      })
    },
    async cancelDelegation(key, cid, taskId) {
      const s = session(key)
      check(stage >= 2 && s.state.writable, 'DENIED')
      await s.exclusive('delegation:' + taskId, async () => {
        const latest = await s.delegations(cid)
        check(
          latest.some((a) => a.currentTaskId === taskId && a.cancellable),
          'STALE',
        )
        try {
          await s.write({
            command: 'chat_cancel_delegated_task',
            conversationId: cid,
            args: { conversationId: cid, taskId },
          })
        } finally {
          await s.delegations(cid).catch(ignored)
        }
      })
    },
    async refreshInbox(key) {
      await session(key).verifyInbox()
    },
    async markRead(key, noticeId) {
      await session(key).markRead(noticeId)
    },
    async runs(key, t) {
      return work.runs(task(key, t).request(), t)
    },
    async runDetail(key, t, runId) {
      return work.runDetail(task(key, t).request(), t, runId)
    },
    async control(key, t, action) {
      check(stage >= 2, 'DENIED')
      const s = task(key, t)
      await s.exclusive(t.kind + ':' + t.id, async () => {
        const schedule = t.kind === 'schedule'
        try {
          if (typeof action === 'object') return await work.editDaily(s.request(true), t, action, uuid())
          const args: Record<string, unknown> = { id: t.id }
          let command: string
          if (action === 'cancel') {
            check(
              t.runId && s.state.tasks.some((x) => x.kind === t.kind && x.id === t.id && x.runId === t.runId),
              'STALE',
            )
            if (schedule) {
              command = 'scheduled_task_cancel_run'
              delete args.id
              args.taskId = t.id
              args.runId = t.runId
            } else {
              check(s.state.full && s.state.capabilities.conditionalAutomationCancel === true, 'DENIED')
              command = 'automation_cancel_run'
              args.expectedRunId = t.runId
            }
          } else if (action === 'run') command = schedule ? 'scheduled_task_run_now' : 'automation_run'
          else {
            command = schedule ? 'scheduled_task_set_enabled' : 'automation_set_enabled'
            args.enabled = action === 'enable'
          }
          await s.write({ command, args, conversationId: t.id })
        } finally {
          await s.tasks().catch(ignored)
        }
      })
    },
    async items(key, botId) {
      return work
        .items(await session(key).request()('bots_list_items', { botId, includeClosed: true }), botId)
        .map((item) => ({ ...item, ownerKey: key }))
    },
    async comment(key, botId, number, text) {
      const requestId = uuid()
      await session(key).request(true)(
        'bots_comment_item',
        { botId, number, body: text, wakeBot: true, requestId },
        requestId,
      )
    },
    async decide(key, item, answers, note) {
      check(!item.ownerKey || item.ownerKey === key, 'STALE')
      const requestId = uuid()
      await session(key).request(true)(
        'bots_answer_needs_you',
        {
          botId: item.ownerBotId,
          number: item.number,
          expectedVersion: item.version,
          answers,
          note,
          requestId,
        },
        requestId,
      )
    },
    async memory(key, botId) {
      const result = object(
        await session(key).request()('bots_read_home_doc', { botId, fileName: 'MEMORY.md' }),
      )
      check(typeof result.content === 'string' && typeof result.signature === 'string')
      return { content: result.content, signature: result.signature }
    },
    async saveMemory(key, botId, { content, signature }) {
      await session(key).request(true)(
        'bots_write_home_doc',
        { botId, fileName: 'MEMORY.md', content, expectedSignature: signature },
        uuid(),
      )
    },
    async connectors(key, botId) {
      return work.connectors(await session(key).request()('im_snapshot'), botId)
    },
    async reconnect(key, channelId, botId) {
      const s = session(key)
      check(stage >= 3 && s.state.full, 'DENIED')
      const rpc = s.request(true)
      if (botId)
        check(
          work.connectors(await rpc('im_snapshot'), botId).some((c) => c.id === channelId && c.enabled),
          'STALE',
        )
      await rpc('im_reconnect_channel', { id: channelId }, uuid())
    },
    async channelEnabled(key, botId, channelId, enabled) {
      const s = session(key)
      check(stage >= 3 && s.state.full, 'DENIED')
      await s.exclusive('channel:' + channelId, async () => {
        const rpc = s.request(true)
        const channel = work.connectors(await rpc('im_snapshot'), botId).find((c) => c.id === channelId)
        check(channel && channel.platform !== 'imessage', 'STALE')
        if (channel.enabled === enabled) return
        const changed = object(await rpc('im_update_channel', { id: channelId, patch: { enabled } }, uuid()))
        check(changed.id === channelId && changed.botId === botId && changed.enabled === enabled, 'UNKNOWN')
      })
    },
    async usage(key, range) {
      const s = session(key)
      check(s.state.full, 'DENIED')
      const result = object(await s.request()('usage_get_stats', { query: { range, limit: 0 } }))
      const summary = object(result.summary)
      return {
        sampledAt: time(result.sampledAt),
        totalRequests: integer(summary.totalRequests),
        failedRequests: integer(summary.failedRequests),
        totalTokens: integer(summary.totalTokens),
        inputTokens: integer(summary.inputTokens),
        outputTokens: integer(summary.outputTokens),
      }
    },
    async collaborations(key, botId) {
      const s = session(key),
        rpc = s.request()
      const [local, remote] = await Promise.all([
        work.collaborations(rpc, botId),
        s.state.full ? team.history(rpc, botId) : [],
      ])
      return [...local, ...remote].sort((a, b) => b.createdAt - a.createdAt)
    },
    async groups(key, botId) {
      check(stage >= 3, 'DENIED')
      return team.groups(session(key), botId)
    },
    async postGroup(key, botId, input) {
      check(stage >= 3, 'DENIED')
      await team.postGroup(session(key), botId, input)
    },
    async transferable(key, botId, targetKey, toBotId) {
      return stage >= 2 && team.transferable(session(key), botId, session(targetKey), toBotId)
    },
    async transfer(key, botId, targetKey, toBotId, body, purpose) {
      check(stage >= 2, 'DENIED')
      await team.transfer(session(key), botId, session(targetKey), toBotId, body, purpose)
    },
    async skills(key, projectCwd) {
      const body = object(
        await session(key).request()('chat_skills_list', projectCwd ? { projectCwd } : undefined),
      )
      return rows(body.skills)
        .filter((s) => s.enabled !== false)
        .map((r) => ({
          id: id(r.id),
          name: str(r.name) ?? id(r.id),
          description: str(r.description),
          argumentHint: str(r.argumentHint),
        }))
    },
    async slashCommands(key, agentId, conversationId, projectId) {
      try {
        const body = object(
          await session(key).request()('chat_list_external_cli_slash_commands', {
            agentId,
            conversationId: conversationId ?? null,
            projectId: projectId ?? null,
          }),
        )
        return rows(body.commands).flatMap((r) => {
          const name = str(r.name)?.trim()
          const slash = str(r.slash)?.trim()
          if (!name || !slash) return []
          return [
            {
              name,
              slash,
              description: str(r.description),
              argumentHint: str(r.argumentHint),
              isSkill: r.isSkill === true,
            },
          ]
        })
      } catch {
        return []
      }
    },
    async composerPlugins(key, agentId, conversationId, projectId) {
      try {
        const raw = await session(key).request()('chat_list_composer_plugins', {
          agentId: agentId ?? null,
          conversationId: conversationId ?? null,
          projectId: projectId ?? null,
        })
        return rows(raw).flatMap((r) => {
          const itemId = str(r.id)?.trim()
          const name = str(r.name)?.trim()
          if (!itemId || !name) return []
          return [
            {
              id: itemId,
              name,
              slug: str(r.slug),
              kind: r.kind === 'mcp' ? ('mcp' as const) : ('plugin' as const),
              status:
                r.status === 'needs_auth'
                  ? ('needs_auth' as const)
                  : r.status === 'disabled'
                    ? ('disabled' as const)
                    : ('connected' as const),
              description: str(r.description),
            },
          ]
        })
      } catch {
        return []
      }
    },
    watchFiles(key, location, show) {
      const s = hostsMap.get(key)
      if (stage < 2 || !s || s.state.status !== 'online') {
        show({ error: new Error(stage < 2 ? 'DENIED' : 'OFFLINE') })
        return ignored
      }
      return s.watchFiles(location, show)
    },
    async development(key, cmd, args) {
      const s = session(key)
      check(stage >= 2, 'DENIED')
      check(readDevelopment.has(cmd) || terminal.has(cmd) || transient.has(cmd), 'DENIED')
      if (cmd.startsWith('dock_terminal_') || cmd === 'dock_project_preview') check(stage >= 3, 'DENIED')
      return s.development(cmd, args, terminal.has(cmd), transient.has(cmd))
    },
    async readAttachment(key, args) {
      const body = object(
        await session(key).request()('chat_read_attachment', {
          conversationId: args.conversationId ?? null,
          path: args.path,
          ...(args.thumbnail ? { thumbnail: true } : {}),
          ...(args.workspaceRelative ? { workspaceRelative: true } : {}),
        }),
      )
      check(body.success === true && typeof body.data === 'string')
      return { data: body.data, ...(str(body.path) ? { path: str(body.path) } : {}) }
    },
    async botPages(key, botId) {
      const raw = await session(key).request()('bots_list_pages', { botId })
      return rows(raw).flatMap((r) => {
        const pageId = str(r.id)
        const slug = str(r.slug)
        if (!pageId || !slug) return []
        return [
          {
            id: pageId,
            botId: str(r.botId ?? r.bot_id) ?? botId,
            slug,
            title: str(r.title)?.trim() || slug,
            height:
              typeof r.height === 'number' && Number.isFinite(r.height)
                ? Math.min(2000, Math.max(120, Math.round(r.height)))
                : 420,
            revision: typeof r.revision === 'number' ? Math.round(r.revision) : 1,
            sourceConversationId: str(r.sourceConversationId ?? r.source_conversation_id),
            updatedAt:
              typeof (r.updatedAt ?? r.updated_at) === 'number' ? time(r.updatedAt ?? r.updated_at) : 0,
          },
        ]
      })
    },
    async readBotPageHtml(key, botId, pageId) {
      const s = session(key)
      id(botId)
      id(pageId)
      const rpc = s.request()
      const preview = object(await rpc('bots_open_page_preview', { botId, pageId }))
      const previewId = str(preview.id)
      check(previewId && previewId.length > 0)
      try {
        const signed = object(
          await rpc('remote_sign_asset_url', { path: `preview:${previewId}`, download: false }),
        )
        const rel = str(signed.relativeUrl ?? signed.relative_url)
        check(rel && rel.startsWith('/api/v1/preview/signed/'))
        if (native.fetchPreview) {
          return await native.fetchPreview(s.state.base, rel)
        }
        const target = s.state.base.replace(/\/+$/, '') + rel
        const resp = await fetch(target)
        check(resp.ok, 'NETWORK')
        return await resp.text()
      } finally {
        void rpc('release_html_preview', { id: previewId }).catch(ignored)
      }
    },
    async setRuntime(key, cid, input) {
      const s = session(key)
      id(cid)
      return s.exclusive('runtime:' + cid, async () => {
        const remote = input.agentId !== 'builtin' && input.agentId !== 'chat'
        const kind = remote ? 'external' : input.agentId
        const agentRuntime = remote
          ? {
              kind,
              externalAgentId: id(input.agentId),
              ...(input.model ? { externalModel: input.model } : {}),
              ...(input.reasoning ? { externalReasoning: input.reasoning } : {}),
            }
          : { kind }
        await s.write({
          command: 'chat_set_agent_runtime',
          args: { conversationId: cid, agentRuntime },
          conversationId: cid,
        })
        if (!remote && (input.model || input.providerId || input.reasoning !== undefined)) {
          await s.request(true)(
            'chat_update_conversation',
            {
              conversationId: cid,
              ...(input.model ? { model: input.model } : {}),
              ...(input.providerId ? { providerId: input.providerId } : {}),
              ...(input.reasoning !== undefined ? { thinkingLevel: input.reasoning } : {}),
            },
            s.uuid(),
          )
        }
        await s.open(cid)
        void s.resync()
      })
    },
    async updateConversation(key, cid, patch) {
      const s = session(key)
      id(cid)
      const args: Record<string, unknown> = { conversationId: cid }
      if (patch.title !== undefined) {
        const clean = patch.title.trim()
        check(clean.length > 0 && clean.length <= 200, 'INVALID')
        args.title = clean
      }
      if (patch.pinned !== undefined) args.pinned = patch.pinned
      if (patch.archived !== undefined) args.archived = patch.archived
      return s.exclusive('conv-update:' + cid, async () => {
        await s.request(true)('chat_update_conversation', args, s.uuid())
        if (patch.archived === true) {
          s.removeConversationLocal(cid)
        } else if (s.state.chats[cid]) {
          await s.open(cid, undefined, true, false).catch(ignored)
        }
        void s.resync()
      })
    },
    async deleteConversation(key, cid) {
      const s = session(key)
      id(cid)
      return s.exclusive('conv-delete:' + cid, async () => {
        await s.request(true)('chat_delete_conversation', { conversationId: cid }, s.uuid())
        s.removeConversationLocal(cid)
        void s.resync()
      })
    },
    async forkConversation(key, cid, messageId, options) {
      const s = session(key)
      id(cid)
      id(messageId)
      return s.exclusive('conv-fork:' + cid, async () => {
        const raw = object(
          await s.request(true)(
            'chat_fork_conversation',
            {
              conversationId: cid,
              messageId,
              excludeAnchor: options?.excludeAnchor ?? null,
              createWorktree: options?.createWorktree ?? false,
              worktreeRepository: options?.worktreeRepository ?? null,
            },
            s.uuid(),
          ),
        )
        const conv = record(raw.conversation) ? raw.conversation : raw
        const nextId = str(conv.id)
        if (raw.success === false || !nextId) {
          throw Object.assign(new Error(str(raw.error) || 'FORK_FAILED'), { code: 'INVALID' })
        }
        void s.resync()
        return { id: nextId, ...(str(raw.warning) ? { warning: str(raw.warning) } : {}) }
      })
    },
    async compressContext(key, cid) {
      const s = session(key)
      id(cid)
      return s.exclusive('conv-compact:' + cid, async () => {
        await s.request(true)('chat_compress_context', { conversationId: cid }, s.uuid())
        await s.open(cid, undefined, true, false).catch(ignored)
      })
    },
    async clearContext(key, cid) {
      const s = session(key)
      id(cid)
      return s.exclusive('conv-clear:' + cid, async () => {
        await s.request(true)('chat_clear_context', { conversationId: cid }, s.uuid())
        await s.open(cid, undefined, true, false).catch(ignored)
      })
    },
  }
}

export interface OptimisticMessage {
  id: string
  hostKey: string
  conversationId: string
  text: string
  createdAt: number
  status: 'sending' | 'queued' | 'rejected'
  error?: string
  uploads?: Upload[]
}

export interface FollowUpItem {
  id: string
  hostKey: string
  conversationId: string
  text: string
  createdAt: number
  skillId?: string
  uploads?: Upload[]
}

export interface OutboxState {
  optimistic: Record<string, OptimisticMessage[]>
  followUps: Record<string, FollowUpItem[]>
}

const outboxKey = (hostKey: string, cid: string) => `${hostKey}::${cid}`

export interface MobileStore extends Mobile {
  state: Accessor<State>
  stateSignal: Signal<State>
  hosts: Accessor<Host[]>
  routes: Accessor<Host[]>
  account: Accessor<Catalog['account']>
  ready: Accessor<boolean>
  error: Accessor<string | undefined>
  totalPendingCount: Accessor<number>
  totalUnreadCount: Accessor<number>
  hostByKey(key: string): Accessor<Host | undefined>
  chatById(key: string, cid: string): Accessor<Chat | undefined>
  outboxSignal: Signal<OutboxState>
  optimisticMessagesFor(hostKey: string, cid: string): Accessor<OptimisticMessage[]>
  followUpsFor(hostKey: string, cid: string): Accessor<FollowUpItem[]>
  pushOptimisticMessage(msg: Omit<OptimisticMessage, 'createdAt'> & { createdAt?: number }): void
  clearOptimisticMessage(hostKey: string, cid: string, id: string): void
  enqueueFollowUp(
    hostKey: string,
    cid: string,
    text: string,
    opts?: { skillId?: string; uploads?: Upload[] },
  ): FollowUpItem
  removeFollowUp(hostKey: string, cid: string, id: string): void
  reorderFollowUp(hostKey: string, cid: string, id: string, direction: 'up' | 'down'): void
  shiftFollowUp(hostKey: string, cid: string): FollowUpItem | undefined
  demoMode: Signal<boolean>
  setDemoMode(enabled: boolean): void
  enterDemoMode(): void
  exitDemoMode(): void
  resetDemo(): void
}

export interface MobileStoreOptions {
  transport?: Transport
  uuid?: () => string
  stage?: number
  demoOptions?: DemoOptions
}

export function createMobileStore(options: MobileStoreOptions = {}): MobileStore {
  const uuid = options.uuid ?? defaultUuid
  const live = createMobile(options.transport ?? getTransport(), uuid, options.stage ?? 3)
  const demoMode = signal<boolean>(false)
  const stateSignal = signal<State>(live.snapshot())
  const outboxSignal = signal<OutboxState>({ optimistic: {}, followUps: {} })
  const listeners = new Set<() => void>()

  let demoEngine: DemoEngine | undefined

  function notify() {
    for (const fn of listeners) fn()
  }

  function ensureDemo(): DemoEngine {
    if (!demoEngine) {
      demoEngine = createDemoEngine((nextState) => {
        if (demoMode()) {
          stateSignal.set(nextState)
          notify()
        }
      }, options.demoOptions)
    }
    return demoEngine
  }

  live.subscribe(() => {
    if (!demoMode()) {
      stateSignal.set(live.snapshot())
      notify()
    }
  })

  const active = (): Mobile => (demoMode() ? ensureDemo() : live)

  function setDemoMode(enabled: boolean) {
    if (demoMode() === enabled) return
    batch(() => {
      demoMode.set(enabled)
      if (enabled) {
        const engine = ensureDemo()
        stateSignal.set(engine.getState())
      } else {
        demoEngine?.dispose()
        stateSignal.set(live.snapshot())
      }
    })
    notify()
  }

  const hosts = computed(() => stateSignal().hosts)
  const routes = computed(() => routesOf(stateSignal()))
  const account = computed(() => stateSignal().account)
  const ready = computed(() => stateSignal().ready)
  const error = computed(() => stateSignal().error)
  const totalPendingCount = computed(() =>
    hosts().reduce((sum, h) => sum + h.pending.length, 0),
  )
  const totalUnreadCount = computed(() =>
    hosts().reduce((sum, h) => sum + h.unread, 0),
  )

  const store: MobileStore = {
    state: stateSignal,
    stateSignal,
    hosts,
    routes,
    account,
    ready,
    error,
    totalPendingCount,
    totalUnreadCount,
    hostByKey: (key: string) => computed(() => routeFor(stateSignal(), key)),
    chatById: (key: string, cid: string) => computed(() => routeFor(stateSignal(), key)?.chats[cid]),
    outboxSignal,
    optimisticMessagesFor: (hostKey: string, cid: string) =>
      computed(() => outboxSignal().optimistic[outboxKey(hostKey, cid)] ?? []),
    followUpsFor: (hostKey: string, cid: string) =>
      computed(() => outboxSignal().followUps[outboxKey(hostKey, cid)] ?? []),
    pushOptimisticMessage(msg) {
      const k = outboxKey(msg.hostKey, msg.conversationId)
      const entry: OptimisticMessage = { ...msg, createdAt: msg.createdAt ?? Date.now() }
      outboxSignal.update((prev) => {
        const list = prev.optimistic[k] ?? []
        const filtered = list.filter((m) => m.id !== entry.id)
        return { ...prev, optimistic: { ...prev.optimistic, [k]: [...filtered, entry] } }
      })
    },
    clearOptimisticMessage(hostKey, cid, msgId) {
      const k = outboxKey(hostKey, cid)
      outboxSignal.update((prev) => {
        const list = prev.optimistic[k]
        if (!list) return prev
        const nextList = list.filter((m) => m.id !== msgId)
        const nextOpt = { ...prev.optimistic }
        if (nextList.length) nextOpt[k] = nextList
        else delete nextOpt[k]
        return { ...prev, optimistic: nextOpt }
      })
    },
    enqueueFollowUp(hostKey, cid, text, opts) {
      const k = outboxKey(hostKey, cid)
      const item: FollowUpItem = {
        id: 'fq_' + uuid(),
        hostKey,
        conversationId: cid,
        text,
        createdAt: Date.now(),
        ...(opts?.skillId ? { skillId: opts.skillId } : {}),
        ...(opts?.uploads?.length ? { uploads: opts.uploads } : {}),
      }
      outboxSignal.update((prev) => ({
        ...prev,
        followUps: { ...prev.followUps, [k]: [...(prev.followUps[k] ?? []), item] },
      }))
      return item
    },
    removeFollowUp(hostKey, cid, itemId) {
      const k = outboxKey(hostKey, cid)
      outboxSignal.update((prev) => {
        const list = prev.followUps[k]
        if (!list) return prev
        const nextList = list.filter((item) => item.id !== itemId)
        const nextMap = { ...prev.followUps }
        if (nextList.length) nextMap[k] = nextList
        else delete nextMap[k]
        return { ...prev, followUps: nextMap }
      })
    },
    reorderFollowUp(hostKey, cid, itemId, direction) {
      const k = outboxKey(hostKey, cid)
      outboxSignal.update((prev) => {
        const list = prev.followUps[k]
        if (!list || list.length < 2) return prev
        const idx = list.findIndex((item) => item.id === itemId)
        if (idx < 0) return prev
        const target = direction === 'up' ? idx - 1 : idx + 1
        if (target < 0 || target >= list.length) return prev
        const nextList = list.slice()
        const [moved] = nextList.splice(idx, 1)
        nextList.splice(target, 0, moved)
        return { ...prev, followUps: { ...prev.followUps, [k]: nextList } }
      })
    },
    shiftFollowUp(hostKey, cid) {
      const k = outboxKey(hostKey, cid)
      let first: FollowUpItem | undefined
      outboxSignal.update((prev) => {
        const list = prev.followUps[k]
        if (!list?.length) return prev
        first = list[0]
        const rest = list.slice(1)
        const nextMap = { ...prev.followUps }
        if (rest.length) nextMap[k] = rest
        else delete nextMap[k]
        return { ...prev, followUps: nextMap }
      })
      return first
    },
    demoMode,
    setDemoMode,
    enterDemoMode: () => setDemoMode(true),
    exitDemoMode: () => setDemoMode(false),
    resetDemo: () => {
      if (demoEngine) demoEngine.reset()
      else if (demoMode()) {
        const engine = ensureDemo()
        stateSignal.set(engine.getState())
        notify()
      }
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => stateSignal(),
    start: () => active().start(),
    stop: () => {
      demoEngine?.dispose()
      live.stop()
    },
    setActive: (fg, conn, netType) => active().setActive(fg, conn, netType),
    prepareBackground: () => active().prepareBackground?.(),
    probe: () => active().probe?.(),
    refresh: () => active().refresh(),
    loadAll: (key) => active().loadAll(key),
    selectRoute: (key) => active().selectRoute(key),
    retry: (key) => active().retry(key),
    logout: () => active().logout(),
    remove: (key, revoke) => active().remove(key, revoke),
    prefetch: (key, cid) => active().prefetch(key, cid),
    open: (key, cid, anchor) => active().open(key, cid, anchor),
    older: (key, cid) => active().older(key, cid),
    draft: (key, cid, text) => active().draft(key, cid, text),
    draftUploads: (key, cid, uploads, expected) => active().draftUploads(key, cid, uploads, expected),
    send: (key, cid, text, uploads, skillId, onUploaded, clientMessageId) =>
      active().send(key, cid, text, uploads, skillId, onUploaded, clientMessageId),
    agents: (key, projectId) => active().agents(key, projectId),
    create: (key, input) => active().create(key, input),
    botChat: (key, botId, title) => active().botChat(key, botId, title),
    answer: (key, req, answers) => active().answer(key, req, answers),
    stopRun: (key, cid, runId) => active().stopRun(key, cid, runId),
    cancelDelegation: (key, cid, taskId) => active().cancelDelegation(key, cid, taskId),
    refreshInbox: (key) => active().refreshInbox(key),
    markRead: (key, noticeId) => active().markRead(key, noticeId),
    cancel: (key, deliveryId, restore) => active().cancel(key, deliveryId, restore),
    reconcile: (key, commandId) => active().reconcile(key, commandId),
    runs: (key, task) => active().runs(key, task),
    runDetail: (key, task, runId) => active().runDetail(key, task, runId),
    control: (key, task, action) => active().control(key, task, action),
    items: (key, botId) => active().items(key, botId),
    comment: (key, botId, num, text) => active().comment(key, botId, num, text),
    decide: (key, item, answers, note) => active().decide(key, item, answers, note),
    memory: (key, botId) => active().memory(key, botId),
    saveMemory: (key, botId, mem) => active().saveMemory(key, botId, mem),
    connectors: (key, botId) => active().connectors(key, botId),
    reconnect: (key, channelId, botId) => active().reconnect(key, channelId, botId),
    channelEnabled: (key, botId, channelId, enabled) => active().channelEnabled(key, botId, channelId, enabled),
    usage: (key, range) => active().usage(key, range),
    collaborations: (key, botId) => active().collaborations(key, botId),
    groups: (key, botId) => active().groups(key, botId),
    postGroup: (key, botId, input) => active().postGroup(key, botId, input),
    transferable: (key, botId, targetKey, targetBotId) => active().transferable(key, botId, targetKey, targetBotId),
    transfer: (key, botId, targetKey, targetBotId, body, purpose) =>
      active().transfer(key, botId, targetKey, targetBotId, body, purpose),
    skills: (key, projectCwd) => active().skills(key, projectCwd),
    slashCommands: (key, agentId, cid, projectId) =>
      active().slashCommands?.(key, agentId, cid, projectId) ?? Promise.resolve([]),
    composerPlugins: (key, agentId, cid, projectId) =>
      active().composerPlugins?.(key, agentId, cid, projectId) ?? Promise.resolve([]),
    watchFiles: (key, location, show) => active().watchFiles(key, location, show),
    development: (key, cmd, args) => active().development(key, cmd, args),
    readAttachment: (key, args) =>
      active().readAttachment
        ? active().readAttachment!(key, args)
        : Promise.reject(new Error('UNSUPPORTED')),
    botPages: (key, botId) => active().botPages?.(key, botId) ?? Promise.resolve([]),
    readBotPageHtml: (key, botId, pageId) =>
      active().readBotPageHtml
        ? active().readBotPageHtml!(key, botId, pageId)
        : Promise.reject(new Error('UNSUPPORTED')),
    setRuntime: (key, cid, input) => active().setRuntime?.(key, cid, input) ?? Promise.resolve(),
    updateConversation: (key, cid, patch) => active().updateConversation?.(key, cid, patch) ?? Promise.resolve(),
    deleteConversation: (key, cid) => active().deleteConversation?.(key, cid) ?? Promise.resolve(),
    forkConversation: (key, cid, messageId, opts) =>
      active().forkConversation
        ? active().forkConversation!(key, cid, messageId, opts)
        : Promise.reject(new Error('UNSUPPORTED')),
    compressContext: (key, cid) => active().compressContext?.(key, cid) ?? Promise.resolve(),
    clearContext: (key, cid) => active().clearContext?.(key, cid) ?? Promise.resolve(),
  }

  return store
}

/** Singleton reactive Kivio Mobile store bound to NSH native transport (or offline fallback) + Demo Mode. */
export const mobile: MobileStore = createMobileStore()

export const stateSignal = mobile.stateSignal
export const hosts = mobile.hosts
export const routes = mobile.routes
export const account = mobile.account
export const ready = mobile.ready
export const totalPendingCount = mobile.totalPendingCount
export const totalUnreadCount = mobile.totalUnreadCount
export const hostByKey = mobile.hostByKey
export const chatById = mobile.chatById
export const outboxSignal = mobile.outboxSignal
export const optimisticMessagesFor = mobile.optimisticMessagesFor
export const followUpsFor = mobile.followUpsFor
export const demoMode = mobile.demoMode
export const setDemoMode = mobile.setDemoMode
export const enterDemoMode = mobile.enterDemoMode
export const exitDemoMode = mobile.exitDemoMode
export const resetDemo = mobile.resetDemo
