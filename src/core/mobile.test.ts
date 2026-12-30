import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { Transport, TransportEvent, Catalog, Descriptor } from '../../modules/kivio-transport'
import { TransportError } from '../../modules/kivio-transport/error'
import { createMobile } from './mobile'
import { activeRouteFor, deviceIdentityKey, devices, matchesDeviceFilter, sameDevice } from './devices'
import { reason, retryAfterSeconds } from './decode'
import { Journal, baseline, canResume, submit, isPlain } from './journal'
import { applyDirectory, orderThreads } from './directory'
import { applyEvent, appendHistory, eventValue, pendingRows, readWindow, recover, syncValue } from './chat'
import { automations, schedules } from './work'

const rawChat = (cid = 'conv', revision = 2) => ({
  success: true,
  history_source: 'abcdef',
  history_total: 1,
  history_start: 0,
  conversation: {
    id: cid,
    revision,
    title: 'shared',
    agent_runtime: { kind: 'builtin' },
    messages: [{ id: 'before', content: 'First', role: 'user', timestamp: 1 }],
  },
})
const blankChat = (projectId: string | null = null) => {
  const view = rawChat('created')
  return {
    ...view, history_total: 0,
    conversation: {
      ...view.conversation, messages: [], folder: projectId ? '项目' : null,
      project_id: projectId, set_id: null, assistant_id: null, archived: false,
    },
  }
}
const initial = {
  type: 'shell_snapshot',
  snapshot: {
    snapshotSequence: 10,
    sets: [],
    projects: [{ id: 'same', name: '项目', root_path: '/repo' }],
    bots: [],
    threads: [{ id: 'conv', title: '共享', projectId: 'same', createdAt: 1, updatedAt: 1, isRunning: false }],
  },
}
function files() {
  const saved = new Map<string, string>()
  return {
    saved,
    async read(k: string) {
      return saved.get(k) ?? null
    },
    async write(k: string, v: string) {
      saved.set(k, v)
    },
    async removeFile(k: string) {
      saved.delete(k)
    },
  }
}
const registration = (key: string, kind: 'link' | 'direct' = 'direct') => ({
  id: key,
  environmentId: key,
  label: key,
  kind,
  base: 'https://' + key,
})
function environment(stage = 3) {
  const store = files()
  let catalog: Catalog = {
    hosts: [registration('A', 'link'), registration('B')],
    account: { email: 'lab@example.invalid', relay: 'https://example.invalid' },
  }
  const descriptors = new Map<string, Descriptor>(
    catalog.hosts.map((h) => [
      h.id,
      {
        environmentId: h.id,
        label: h.id,
        serverVersion: '4.0',
        protocolVersion: 1,
        platform: { os: 'darwin', arch: 'arm64' },
        scopes: ['environment:full'],
        capabilities: { commandReceipts: true, commandStatusLookup: true, conditionalChatStop: true },
      },
    ]),
  )
  const generations = new Map<string, string>()
  const calls: { key: string; cmd: string; args: Record<string, unknown>; commandId?: string }[] = []
  const failures = new Set<string>()
  const acks: number[] = []
  let dropped = false
  let onFrame: (e: TransportEvent) => void = () => {}
  const frame = (key: string, frame: Record<string, unknown>, g?: string) =>
    onFrame({ id: key, generation: g ?? generations.get(key)!, frame })
  const text = new Map<string, string[]>()
  const accepted = new Map<string, unknown>()
  const pending: Record<string, unknown>[] = []
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async () => catalog,
    logout: async () => {
      catalog = { account: null, hosts: catalog.hosts.filter((h) => h.kind === 'direct') }
    },
    onEvent(fn) {
      onFrame = fn
      return () => {
        onFrame = () => {}
      }
    },
    async remove(id) {
      catalog.hosts = catalog.hosts.filter((h) => h.id !== id)
      return true
    },
    async connect(key, generation) {
      if (failures.has(key)) throw Object.assign(new Error(), { code: 'NETWORK' })
      generations.set(key, generation)
      return descriptors.get(key)!
    },
    async disconnect() {},
    async ack(key, g, seq) {
      if (key === 'A') acks.push(seq)
    },
    async subscribe(k, g) {
      frame(k, initial, g)
    },
    async shell() {
      return initial
    },
    async rpc(key, g, cmd, args, commandId) {
      calls.push({ key, cmd, args, commandId })
      const messages = text.get(key) ?? []
      const window = rawChat('conv', 2 + messages.length)
      for (const mid of messages)
        window.conversation.messages.push({ id: mid, content: 'Saved', role: 'user', timestamp: 2 })
      window.history_total += messages.length
      if (cmd === 'chat_get_conversation_window') return window
      if (cmd === 'chat_sync_state')
        return {
          protocolVersion: 1,
          runs: [],
          conversationRevision: window.conversation.revision,
          missingRunIds: [],
        }
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return pending
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      if (cmd === 'chat_create_conversation') {
        const body = {
          success: true,
          conversation: {
            id: 'created', project_id: args.projectId ?? null, set_id: args.setId ?? null,
            folder: args.projectId ? '项目' : null, assistant_id: null, archived: false,
            messages: [], agent_runtime: { kind: 'builtin' },
          },
        }
        accepted.set(commandId!, body)
        if (dropped) throw new Error('drop')
        return body
      }
      if (cmd === 'chat_send_message') {
        assert.ok(commandId)
        assert.match(String(args.userMessageId), /^msg_[0-9a-f-]{36}$/)
        messages.push(String(args.userMessageId))
        text.set(key, messages)
        const response = {
          success: true,
          conversation: {
            id: args.conversationId,
            revision: 2 + messages.length,
            messages: [{ id: args.userMessageId, role: 'user' }],
          },
        }
        accepted.set(commandId, response)
        if (dropped) throw new Error('drop')
        return response
      }
      if (cmd === 'kivio_command_status') return accepted.get(String(args.commandId))
      throw new Error('Unhandled ' + cmd)
    },
  }
  const mobile = createMobile(native as Transport, randomUUID, stage)
  const host = (key: string) => mobile.snapshot().hosts.find((h) => h.key === key)!
  const start = async () => {
    await mobile.start()
    await wait(15)
  }
  return {
    mobile,
    host,
    start,
    frame,
    generations,
    store,
    calls,
    descriptors,
    failures,
    text,
    pending,
    native,
    acks,
    drop: () => {
      dropped = true
    },
  }
}

test('switching effort on a bound desktop conversation respects the provider and explicitly resets to default', async (t) => {
  const { mobile, native, start, host } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  const updates: Record<string, unknown>[] = []
  let level = 'low'
  let changes = 0
  native.rpc = async (...args) => {
    if (args[2] === 'chat_thinking_capabilities_for_model') {
      assert.deepEqual(args[3], { model: 'm', providerId: 'alt' })
      return { levels: ['low', 'high', 'max'], offMode: 'unsupported' }
    }
    if (args[2] === 'chat_set_agent_runtime') changes++
    if (args[2] === 'chat_update_conversation') {
      updates.push(args[3])
      level = String(args[3].thinkingLevel)
      return { success: true }
    }
    if (args[2] === 'chat_get_conversation_window') {
      const view = rawChat()
      return {
        ...view,
        conversation: {
          ...view.conversation,
          model: 'm',
          provider_id: 'alt',
          thinking_level: level || null,
          runtime_locked: true,
        },
      }
    }
    return rpc(...args)
  }
  await start()
  await mobile.open('A', 'conv')
  assert.deepEqual(await mobile.modelEffort!('A', 'm', 'alt'), ['low', 'high', 'max'])
  for (const reasoning of ['max', '']) {
    await mobile.setRuntime!('A', 'conv', { agentId: 'builtin', providerId: 'alt', model: 'm', reasoning })
    assert.equal(host('A').chats.conv.reasoningEffort, reasoning || undefined)
    assert.equal(host('A').chats.conv.providerId, 'alt')
    assert.deepEqual(updates.at(-1), {
      conversationId: 'conv',
      providerId: 'alt',
      model: 'm',
      thinkingLevel: reasoning,
    })
  }
  assert.equal(changes, 0)
})

test('the first remote turn uses the selected provider and waits for the desktop effort', async (t) => {
  const { mobile, native, start, host } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  const order: string[] = []
  let createArgs: Record<string, unknown> = {}
  native.rpc = async (...args) => {
    if (args[2] === 'chat_create_conversation') {
      createArgs = args[3]
      order.push('create')
    }
    if (args[2] === 'chat_update_conversation') {
      assert.deepEqual(args[3], { conversationId: 'created', thinkingLevel: 'xhigh' })
      order.push('effort')
      return { success: true }
    }
    if (args[2] === 'chat_get_conversation_window' && args[3].conversationId === 'created') {
      order.push('confirm')
      const view = blankChat('same')
      return {
        ...view,
        conversation: { ...view.conversation, model: 'm', provider_id: 'alt', thinking_level: 'xhigh' },
      }
    }
    return rpc(...args)
  }
  await start()
  assert.equal(
    await mobile.create('A', {
      projectId: 'same',
      agentId: 'builtin',
      model: 'm',
      providerId: 'alt',
      reasoning: 'xhigh',
    }),
    'created',
  )
  assert.deepEqual(order, ['create', 'effort', 'confirm'])
  assert.deepEqual(createArgs, { projectId: 'same', model: 'm', providerId: 'alt' })
  assert.equal(host('A').chats.created.reasoningEffort, 'xhigh')
})

test('a host substituting the wrong provider at default effort cannot receive the first draft', async (t) => {
  const { mobile, native, host, start, calls } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  native.rpc = async (...args) => {
    if (args[2] === 'chat_get_conversation_window' && args[3].conversationId === 'created') {
      const view = blankChat('same')
      return { ...view, conversation: { ...view.conversation, model: 'shared', provider_id: 'other' } }
    }
    return rpc(...args)
  }
  await start()
  const id = 'new:' + JSON.stringify(['same', undefined])
  await mobile.draft('A', id, 'retain provider choice')
  await assert.rejects(
    mobile.create('A', { projectId: 'same', agentId: 'builtin', model: 'shared', providerId: 'chosen' }),
  )
  assert.equal(host('A').drafts[id], 'retain provider choice')
  assert.equal(
    calls.some((x) => x.cmd === 'chat_send_message' || x.cmd === 'chat_update_conversation'),
    false,
  )
})

test('an older host ignoring an explicit first-turn effort preserves the unsent draft', async (t) => {
  const { mobile, native, host, start, calls } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  native.rpc = async (...args) => {
    if (args[2] === 'chat_update_conversation') return { success: true }
    if (args[2] === 'chat_get_conversation_window' && args[3].conversationId === 'created')
      return blankChat('same')
    return rpc(...args)
  }
  await start()
  const id = 'new:' + JSON.stringify(['same', undefined])
  await mobile.draft('A', id, 'keep this')
  await assert.rejects(mobile.create('A', { projectId: 'same', agentId: 'builtin', reasoning: 'high' }))
  assert.equal(host('A').drafts[id], 'keep this')
  assert.equal(calls.filter((x) => x.cmd === 'chat_send_message').length, 0)
})

test('A1 / A5 same IDs, disconnect, old generation callbacks, logout and scoped purge', async (t) => {
  const env = environment()
  const { mobile, host, start, frame, calls, store, generations } = env
  t.after(() => mobile.stop())
  await start()
  assert.equal(host('A').threads[0].id, host('B').threads[0].id)
  await mobile.draft('A', 'conv', 'A only')
  await mobile.draft('B', 'conv', 'B only')
  await mobile.draftUploads('A', 'conv', [{ name: 'a.txt', mimeType: 'text/plain', base64: 'YQ==' }])
  const old = generations.get('A')
  await mobile.retry('A')
  frame('A', { type: 'session_revoked' }, old)
  assert.ok(host('A'))
  await mobile.send('A', 'conv', 'A only')
  assert.equal(calls.filter((c) => c.key === 'B' && c.cmd === 'chat_send_message').length, 0)
  frame('A', { type: 'disconnected' })
  assert.equal(host('A').status, 'offline')
  assert.equal(host('B').status, 'online')
  await mobile.logout()
  assert.equal(host('A'), undefined)
  assert.equal(host('B').drafts.conv, 'B only')
  assert.ok([...store.saved.keys()].every((k) => !k.includes('.A.')))
  frame('B', { type: 'session_revoked' })
  await wait(5)
  assert.equal(host('B'), undefined)
  assert.equal(store.saved.size, 0)
})

test('only a sustained, synchronized connection resets retry delays and short flaps stay bounded', async (t) => {
  const { mobile, host, frame, native } = environment()
  t.after(() => mobile.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(Math, 'random', () => 1)
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  await mobile.start()
  await tick(0)
  const flap = async (delay: number) => {
    frame('A', { type: 'disconnected' })
    await tick(delay - 1)
    assert.equal(host('A').status, 'offline')
    assert.equal(host('B').status, 'online')
    await tick(1)
    assert.equal(host('A').status, 'online')
  }
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) await flap(delay)
  await tick(25000)
  await flap(1000)
  t.mock.method(Math, 'random', () => 0)
  await flap(1000)
  // A successful socket alone cannot prove a working directory stream.
  native.subscribe = async () => {}
  const waiting = gate()
  t.after(() => waiting.open())
  native.shell = async () => { await waiting.wait; return initial }
  await flap(2000)
  await tick(26000)
  assert.equal(host('A').directoryReady, false)
  await flap(4000)
})

test('a verified DHCP move wakes one native retry and does not touch the other route', async (t) => {
  const { native, mobile, start, host, failures, generations, calls } = environment()
  t.after(() => mobile.stop())
  const route = (await native.catalog!()).hosts.find((h) => h.id === 'B')!
  route.lanAddress = '192.168.10.2:4946'
  const initial = native.connect!
  let moves = 0, dials = 0
  native.connect = async (...args) => {
    if (args[0] === 'B') dials++
    return initial(...args)
  }
  native.relocateLan = async () => {
    moves++
    route.lanAddress = '192.168.10.4:4946'
    failures.delete('B')
  }
  await start()
  const other = generations.get('A')
  failures.add('B')
  await mobile.retry('B')
  await wait(18)
  assert.equal(moves, 1)
  assert.equal(dials, 3)
  assert.equal(other, generations.get('A'))
  assert.equal(host('B').status, 'online')
  assert.equal(host('B').lanAddress, route.lanAddress)
  assert.equal(calls.some((c) => c.cmd === 'chat_send_message'), false)
})

test('LAN repair ignores Link, ordinary HTTPS, auth errors, stale responses and repeated failures', async (t) => {
  const { native, mobile, start, host, failures } = environment()
  t.after(() => mobile.stop())
  const route = (await native.catalog!()).hosts.find((h) => h.id === 'B')!
  let count = 0
  native.relocateLan = async () => { count++ }
  await start()
  failures.add('A')
  failures.add('B')
  await mobile.retry('A')
  await mobile.retry('B')
  assert.equal(count, 0)
  mobile.stop()
  route.lanAddress = '192.168.2.4:4946'
  const connect = native.connect!
  native.connect = async () => { throw new TransportError('HTTPS') }
  await start()
  assert.equal(count, 0)
  native.connect = connect
  const gate1 = gate()
  native.relocateLan = async () => {
    count++
    await gate1.wait
    route.lanAddress = '192.168.2.7:4946'
  }
  await mobile.retry('B')
  await mobile.retry('B')
  assert.equal(count, 1)
  mobile.setActive(false)
  gate1.open()
  await wait(10)
  assert.equal(host('B').status, 'offline')
  assert.equal(host('B').lanAddress, '192.168.2.4:4946')
})

test('nearby discovery cannot replace a pairing identity or bypass the backoff', async (t) => {
  const { native, mobile, start, host, failures } = environment()
  t.after(() => mobile.stop())
  const route = (await native.catalog!()).hosts.find((h) => h.id === 'B')!
  route.lanAddress = '10.0.0.8:4946'
  let count = 0
  native.relocateLan = async () => {
    count++
    route.lanAddress = '10.0.0.9:4946'
    route.subjectId = 'unrelated'
  }
  await start()
  failures.add('B')
  await mobile.retry('B')
  await wait(5)
  await mobile.retry('B')
  assert.equal(count, 1)
  assert.equal(host('B').status, 'offline')
  assert.equal(host('B').lanAddress, '10.0.0.8:4946')
})

test('a Wi-Fi/cellular handoff checks live sockets, wakes one retry and preserves a pending write', async (t) => {
  const { mobile, start, frame, native, host, generations, calls, drop } = environment()
  t.after(() => mobile.stop())
  await start()
  mobile.setActive(true, true, 'wifi')
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'lost result'))
  frame('A', { type: 'disconnected' })
  const oldB = generations.get('B')
  const probes: string[] = []
  native.checkConnection = async (key, generation) => {
    assert.equal(generation, oldB)
    probes.push(key)
  }
  const connect = native.connect!
  const keys: string[] = []
  const pending = gate()
  native.connect = async (...p) => {
    keys.push(p[0])
    await pending.wait
    return connect(...p)
  }
  mobile.setActive(true, true, 'unknown')
  mobile.setActive(true, true, 'cellular')
  mobile.setActive(true, true, 'cellular')
  const joined = mobile.retry('A')
  assert.deepEqual(probes, ['B'])
  assert.deepEqual(keys, ['A'])
  pending.open()
  await joined
  await wait(10)
  assert.equal(generations.get('B'), oldB)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(calls.filter((c) => c.cmd === 'chat_send_message').length, 1)
  mobile.setActive(false)
  mobile.setActive(false, true, 'wifi')
  assert.deepEqual(probes, ['B'])
  assert.deepEqual(keys, ['A'])
})

test('rapid network handoffs join probes and catch up only the focused chat on the last route', async (t) => {
  const { mobile, native, start, generations, host, calls } = environment()
  const first = gate()
  t.after(() => { first.open(); mobile.stop() })
  await start()
  await mobile.open('A', 'conv')
  const generation = generations.get('A')
  const before = calls.length
  let probes = 0
  native.checkConnection = async key => {
    if (key === 'A' && ++probes === 1) {
      await first.wait
      throw Object.assign(new Error(), { code: 'NETWORK' })
    }
  }
  for (const network of ['wifi', 'cellular', 'wifi', 'cellular']) mobile.setActive(true, true, network)
  mobile.probe?.()
  assert.equal(probes, 1)
  first.open()
  await new Promise<void>(r => setImmediate(r))
  assert.equal(probes, 2)
  assert.equal(host('A').status, 'online')
  assert.equal(generations.get('A'), generation)
  const reads = calls.slice(before).filter(c => c.cmd === 'chat_sync_state')
  assert.deepEqual(reads.map(c => c.key), ['A'])
  assert.equal(calls.slice(before).some(c => c.commandId), false)
})

for (const signal of ['handoff', 'reset', 'directory', 'blur', 'delete'] as const) {
  test(`Link catch-up during a pending sync handles ${signal} without replay or cross-device reads`, async (t) => {
    const { mobile, host, native, frame, calls } = environment()
    const held = gate()
    t.after(() => { held.open(); mobile.stop() })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const advance = async (ms = 0) => {
      t.mock.timers.tick(ms)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    mobile.setActive(true, true, 'wifi')
    await mobile.start()
    await advance()
    mobile.setViewing!('A', 'conv')
    await mobile.open('A', 'conv')
    const before = calls.length
    native.checkConnection = async () => {}
    const rpc = native.rpc!
    let syncs = 0
    native.rpc = async (...p) => {
      const value = await rpc(...p)
      if (p[0] !== 'A' || p[2] !== 'chat_sync_state') return value
      if (++syncs === 1) {
        // The host captured the old state before the route or stream changed.
        await held.wait
        return value
      }
      const event = {
        protocolVersion: 1, scope: 'run', conversationId: 'conv', messageId: 'reply',
        runId: 'job', baseRevision: 2, type: 'run_started', seq: 1, recovery: null,
      }
      return { protocolVersion: 1, conversationRevision: 2, missingRunIds: [],
        runs: [{ kind: 'events', runId: 'job', fromSeq: 1, throughSeq: 1, events: [event] }] }
    }
    const reading = mobile.open('A', 'conv')
    await advance()
    assert.equal(syncs, 1)
    if (signal === 'directory') {
      frame('A', { ...initial, snapshot: { ...initial.snapshot, snapshotSequence: 11,
        threads: [{ ...initial.snapshot.threads[0], isRunning: true }] } })
    } else if (signal === 'reset') {
      frame('A', { type: 'tauri_event', event: 'chat-protocol-channel-reset', payload: null })
    } else {
      for (const route of ['cellular', 'wifi', 'cellular']) {
        mobile.setActive(true, true, route)
        await advance()
      }
      if (signal === 'blur') mobile.setViewing!('A', null)
      if (signal === 'delete') frame('A', { type: 'shell_event', event: {
        sequence: 11, aggregateKind: 'conversation', aggregateId: 'conv',
        eventType: 'conversation.deleted', payload: null,
      } })
    }
    await advance(250)
    await advance(120)
    assert.equal(syncs, 1)
    held.open()
    if (signal === 'delete') await assert.rejects(reading, /STALE/)
    else await reading
    await advance(250)
    await advance(120)
    const visible = signal !== 'blur' && signal !== 'delete'
    assert.equal(syncs, visible ? 2 : 1)
    if (visible) assert.equal(host('A').chats.conv.runId, 'job')
    if (signal === 'delete') assert.equal(host('A').chats.conv, undefined)
    const trace = calls.slice(before)
    assert.equal(trace.some(c => c.commandId || c.cmd === 'chat_get_conversation_window'), false)
    assert.equal(trace.some(c => c.key === 'B' && c.cmd === 'chat_sync_state'), false)
  })
}

test('Link catch-up refreshes active scheduled work after missed progress, leaving idle hosts alone', async (t) => {
  const { mobile, native, host, calls } = environment()
  t.after(() => mobile.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rpc = native.rpc!
  let running = true
  native.checkConnection = async () => {}
  native.rpc = async (...p) => {
    const value = await rpc(...p)
    if (p[0] !== 'A' || p[2] !== 'scheduled_tasks_snapshot') return value
    return {
      tasks: [{ id: 'task', name: 'Check', schedule: { kind: 'interval', minutes: 5 },
        conversationId: 'conv', lastRunStatus: running ? 'running' : 'completed' }],
      liveRuns: running ? [{ id: 'run', taskId: 'task', status: 'running' }] : [],
    }
  }
  mobile.setActive(true, true, 'wifi')
  await mobile.start()
  const flush = () => new Promise<void>(resolve => setImmediate(resolve))
  await flush()
  assert.equal(host('A').tasks[0].runId, 'run')
  running = false
  const before = calls.length
  for (const route of ['cellular', 'wifi']) {
    mobile.setActive(true, true, route)
    await flush()
  }
  t.mock.timers.tick(500)
  await flush()
  assert.equal(host('A').tasks[0].lastRunStatus, 'completed')
  assert.equal(host('A').tasks[0].runId, undefined)
  assert.deepEqual(calls.slice(before).filter(c => c.cmd === 'scheduled_tasks_snapshot').map(c => c.key), ['A'])
  assert.equal(calls.slice(before).some(c => c.commandId), false)
})

test('Link catch-up after a stale final receipt checks the original command once on the new network', async (t) => {
  const { mobile, native, host, calls, drop } = environment()
  const held = gate()
  t.after(() => { held.open(); mobile.stop() })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  mobile.setActive(true, true, 'wifi')
  await mobile.start()
  await advance(0)
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'one task'))
  const original = calls.find(c => c.cmd === 'chat_send_message')!
  const rpc = native.rpc!
  const checks: unknown[] = []
  native.checkConnection = async () => {}
  native.rpc = async (...p) => {
    if (p[2] === 'kivio_command_status') {
      checks.push([p[0], p[3].commandId])
      if (checks.length === 4) await held.wait
      if (checks.length <= 4) throw Object.assign(new Error(), { code: 'NETWORK' })
    }
    return rpc(...p)
  }
  for (const ms of [1600, 4000, 12000, 30000]) await advance(ms)
  assert.equal(checks.length, 4)
  for (const route of ['cellular', 'wifi']) {
    mobile.setActive(true, true, route)
    await advance(0)
  }
  assert.equal(checks.length, 4)
  held.open()
  await advance(0)
  await advance(1500)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.deepEqual(checks, Array(5).fill(['A', original.commandId]))
  assert.equal(calls.filter(c => c.cmd === 'chat_send_message').length, 1)
})

function advanceConnection(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return async (ms = 0) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
}

test('Link recovers a send and conditional stop before their old HTTP replies arrive', async (t) => {
  const { mobile, native, host, frame, calls } = environment()
  const held = gate(), sent = gate(), stopped = gate()
  t.after(() => { held.open(); mobile.stop() })
  const advance = advanceConnection(t)
  await mobile.start()
  await advance()
  await mobile.open('A', 'conv')
  const rpc = native.rpc!
  const ready = () => mobile.canReleaseFollowUp('A', 'A', 'conv')
  native.rpc = async (...p) => {
    if (p[2] === 'chat_stop_run') {
      calls.push({ key: p[0], cmd: p[2], args: p[3], commandId: p[4] })
      stopped.open()
      await held.wait
      throw Object.assign(Error(), { code: 'STALE_RUN' })
    }
    const value = await rpc(...p)
    if (p[2] === 'chat_send_message' && p[3].content === 'first') {
      sent.open()
      await held.wait
    }
    if (p[2] === 'kivio_command_status' && p[3].cmd === 'chat_stop_run') return { success: true }
    return value
  }
  const send = assert.rejects(mobile.send('A', 'conv', 'first'), /UNKNOWN/)
  await sent.wait
  const base = { protocolVersion: 1, scope: 'run', conversationId: 'conv', runId: 'first',
    messageId: 'reply', baseRevision: 2 }
  const signal = (event: Record<string, unknown>) =>
    frame('A', { type: 'chat_protocol', event: { ...base, ...event } })
  signal({ type: 'run_started', seq: 1, recovery: null })
  signal({ type: 'text_delta', seq: 2, delta: 'in progress', segment: null })
  await advance(40)
  assert.equal(host('A').chats.conv.messages.at(-1)?.content, 'in progress')
  const stop = mobile.stopRun('A', 'conv', 'first').catch((error: Error) => error.message)
  await stopped.wait
  await assert.rejects(mobile.stopRun('A', 'conv', 'first'), /STALE/)
  signal({ type: 'run_cancelled', seq: 3, full: '', conversationRevision: 3 })
  frame('A', { type: 'disconnected' })
  await advance()
  await advance(1000)
  assert.equal(host('A').status, 'online')
  assert.deepEqual(host('A').deliveries.map(d => d.state), ['accepted', 'accepted'])
  assert.equal(ready(), false)
  await advance(120)
  assert.equal(ready(), true)
  await send
  assert.equal(await stop, 'UNKNOWN')
  const writes = calls.filter(c => c.commandId)
  assert.deepEqual(writes.map(c => c.cmd), ['chat_send_message', 'chat_stop_run'])
  assert.deepEqual(writes[1].args, { conversationId: 'conv', expectedRunId: 'first' })
  assert.deepEqual(calls.filter(c => c.cmd === 'kivio_command_status').map(c => [c.key, c.args]),
    writes.map(({ key, cmd, args, commandId }) => [key, { cmd, args, commandId }]))
  await mobile.send('A', 'conv', 'continue from last step')
  await advance()
  await mobile.draft('A', 'conv', 'newer draft')
  held.open()
  await advance(3000)
  assert.equal(host('A').drafts.conv, 'newer draft')
  assert.deepEqual(host('A').deliveries.map(d => d.state), ['accepted', 'accepted', 'accepted'])
  assert.deepEqual(calls.filter(c => c.commandId).map(c => c.cmd),
    ['chat_send_message', 'chat_stop_run', 'chat_send_message'])
  assert.equal(calls.filter(c => c.cmd === 'kivio_command_status').length, 2)
})

test('Link only releases the follow-up after the original receipt and its window have settled', async (t) => {
  const { mobile, native, host, calls, drop } = environment()
  t.after(() => mobile.stop())
  const advance = advanceConnection(t)
  await mobile.start()
  await advance()
  for (const key of ['A', 'B']) await mobile.open(key, 'conv')
  const ready = () => mobile.canReleaseFollowUp('A', 'A', 'conv')
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'inspect'), /UNKNOWN/)
  await advance()
  assert.equal(host('A').chats.conv.runId, undefined)
  assert.equal(ready(), false)
  assert.equal(mobile.canReleaseFollowUp('B', 'B', 'conv'), true)
  const release: boolean[] = []
  const off = mobile.subscribe(() => release.push(ready()))
  const id = host('A').deliveries[0].id
  const rpc = native.rpc!
  native.rpc = async (...p) => p[2] === 'kivio_command_status'
    ? { success: true, conversation: { id: 'conv', messages: [{ id: 'another', role: 'user' }] } }
    : rpc(...p)
  await mobile.reconcile('A', id)
  assert.equal(host('A').deliveries[0].state, 'unknown')
  assert.equal(ready(), false)
  native.rpc = rpc
  await mobile.reconcile('A', id)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(release.includes(true), false)
  assert.equal(ready(), false)
  await advance(120)
  assert.equal(ready(), true)
  off()
  assert.equal(calls.filter(c => c.cmd === 'chat_send_message').length, 1)
})

test('Link checks a disconnected write even if the journal flush outlasts reconnection', async (t) => {
  const { mobile, native, host, frame, calls } = environment()
  const sent = gate(), held = gate(), saved = gate()
  let writing = false
  t.after(() => { saved.open(); held.open(); mobile.stop() })
  const advance = advanceConnection(t)
  await mobile.start()
  await advance()
  const rpc = native.rpc!, write = native.write!
  native.rpc = async (...p) => {
    const result = await rpc(...p)
    if (p[2] === 'chat_send_message') {
      sent.open()
      await held.wait
    }
    return result
  }
  native.write = async (key, value) => {
    if (key === 'mobile.1.A.intent' && value.includes('"unknown"')) {
      writing = true
      await saved.wait
    }
    await write(key, value)
  }
  const send = assert.rejects(mobile.send('A', 'conv', 'check the report'), /UNKNOWN/)
  await sent.wait
  frame('A', { type: 'disconnected' })
  await advance()
  assert.equal(writing, true)
  await advance(1000)
  assert.equal(host('A').status, 'online')
  assert.equal(calls.some(c => c.cmd === 'kivio_command_status'), false)
  saved.open()
  await send
  await advance()
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(calls.filter(c => c.cmd === 'kivio_command_status').length, 1)
  assert.equal(calls.filter(c => c.cmd === 'chat_send_message').length, 1)
})

test('Link ignores a delayed rejection from the previous receipt lookup generation', async (t) => {
  const { mobile, native, host, calls, drop, start } = environment()
  const old = gate(), current = gate()
  t.after(() => { old.open(); current.open(); mobile.stop() })
  await start()
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'read the results'), /UNKNOWN/)
  const id = host('A').deliveries[0].id
  const rpc = native.rpc!
  let checks = 0
  native.rpc = async (...p) => {
    if (p[2] === 'kivio_command_status') {
      assert.equal(p[3].commandId, id)
      if (++checks === 1) {
        await old.wait
        throw Object.assign(Error(), { code: 'REQUEST_REJECTED' })
      }
      await current.wait
    }
    return rpc(...p)
  }
  const late = mobile.reconcile('A', id)
  mobile.setActive(true, false)
  mobile.setActive(true, true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(checks, 2)
  old.open()
  await late
  assert.equal(host('A').deliveries[0].state, 'unknown')
  current.open()
  await mobile.reconcile('A', id)
  assert.equal(checks, 2)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(calls.filter(c => c.cmd === 'chat_send_message').length, 1)
})

test('Link checks a stop receipt on matching cancellation after timed checks run out', async (t) => {
  const { mobile, native, host, frame } = environment()
  t.after(() => mobile.stop())
  const advance = advanceConnection(t)
  await mobile.start()
  await advance()
  await mobile.open('A', 'conv')
  const event = { protocolVersion: 1, scope: 'run', conversationId: 'conv',
    runId: 'current', messageId: 'reply', baseRevision: 2 }
  frame('A', { type: 'chat_protocol', event: { ...event, type: 'run_started', seq: 1, recovery: null } })
  await advance(40)
  const rpc = native.rpc!
  const writes: string[] = [], checks: unknown[] = []
  native.rpc = async (...p) => {
    if (p[2] === 'chat_stop_run') {
      writes.push(p[4]!)
      throw Error('connection lost')
    }
    if (p[2] === 'kivio_command_status') {
      checks.push(p[3].commandId)
      if (checks.length <= 4) throw Error('in progress')
      return { success: true }
    }
    return rpc(...p)
  }
  await assert.rejects(mobile.stopRun('A', 'conv', 'current'), /UNKNOWN/)
  for (const ms of [1600, 4000, 12000, 30000]) await advance(ms)
  const cancelled = (runId: string) => frame('A', { type: 'chat_protocol',
    event: { ...event, runId, type: 'run_cancelled', seq: 2, full: '', conversationRevision: 3 } })
  cancelled('previous')
  await advance(2000)
  assert.equal(checks.length, 4)
  assert.equal(host('A').deliveries[0].state, 'unknown')
  cancelled('current')
  cancelled('current')
  await advance(2000)
  assert.equal(writes.length, 1)
  assert.deepEqual(checks, Array(5).fill(writes[0]))
  assert.equal(host('A').deliveries[0].state, 'accepted')
})

for (const lag of ['subscription', 'pending', 'retry'] as const) {
  test(`Link waits for current window and interactions after foreground resume with delayed ${lag}`, async (t) => {
    const { mobile, native, host, calls } = environment()
    const held = gate()
    t.after(() => { held.open(); mobile.stop() })
    const advance = advanceConnection(t)
    await mobile.start()
    await advance()
    for (const key of ['A', 'B']) await mobile.open(key, 'conv')
    const ready = (key: string) => mobile.canReleaseFollowUp(key, key, 'conv')
    assert.equal(ready('A'), true)
    mobile.setActive(false, true)
    const subscribe = native.subscribe!, rpc = native.rpc!
    let synced = false
    native.subscribe = async (...p) => {
      if (p[0] === 'A' && lag === 'subscription') await held.wait
      return subscribe(...p)
    }
    native.rpc = async (...p) => {
      if (p[0] === 'A' && p[2] === 'device_pending_interactions' && lag === 'pending') {
        await held.wait
        return [{ kind: 'approval', conversationId: 'conv', runId: 'next', interactionId: 'request' }]
      }
      if (p[0] === 'A' && p[2] === 'chat_sync_state' && lag === 'retry' && !synced) {
        synced = true
        throw Object.assign(Error(), { code: 'NETWORK' })
      }
      return rpc(...p)
    }
    const before = calls.length
    mobile.setActive(true, true)
    await advance()
    assert.equal(host('A').status, 'online')
    assert.equal(ready('B'), true)
    if (lag === 'pending') assert.equal(host('A').inboxReady, true)
    assert.equal(ready('A'), false)
    held.open()
    await advance(600)
    assert.equal(ready('A'), lag !== 'pending')
    if (lag === 'pending') assert.equal(host('A').pending[0].interactionId, 'request')
    assert.equal(calls.slice(before).some(c => c.commandId), false)
  })
}

test('Link retries a transient resume read with the server delay, never an original send', async (t) => {
  const { mobile, native, start, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const flush = () => new Promise<void>(r => setImmediate(r))
  const rpc = native.rpc!
  let reads = 0
  native.rpc = async (...p) => {
    if (p[0] === 'A' && p[2] === 'chat_sync_state' && ++reads === 1)
      throw Object.assign(new Error(), { code: 'RATE_LIMITED', retryAfter: 2 })
    return rpc(...p)
  }
  await mobile.retry('A')
  await flush()
  t.mock.timers.tick(1999)
  await flush()
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(reads, 2)
  t.mock.timers.tick(4000)
  await flush()
  assert.equal(reads, 2)
  assert.equal(calls.some(c => c.cmd === 'chat_send_message'), false)
})

test('a successful manual refresh and a suspended connection supersede scheduled Link recovery', async (t) => {
  const { mobile, native, start } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const flush = () => new Promise<void>(r => setImmediate(r))
  const rpc = native.rpc!
  let reads = 0
  native.rpc = async (...p) => {
    if (p[0] === 'A' && p[2] === 'chat_sync_state' && ++reads !== 2)
      throw Object.assign(new Error(), { code: 'NETWORK' })
    return rpc(...p)
  }
  await mobile.retry('A')
  await flush()
  await mobile.open('A', 'conv')
  t.mock.timers.tick(700)
  await flush()
  assert.equal(reads, 2)
  await mobile.retry('A')
  await flush()
  mobile.setActive(false)
  t.mock.timers.tick(3000)
  await flush()
  assert.equal(reads, 3)
})

test('background launch stays idle and an old handoff error cannot disconnect the next session', async (t) => {
  const { mobile, native, generations, host } = environment()
  const waiting = gate()
  t.after(() => { waiting.open(); mobile.stop() })
  mobile.setActive(false, true, 'wifi')
  await mobile.start()
  const flush = () => new Promise<void>(resolve => setImmediate(resolve))
  await flush()
  assert.equal(generations.size, 0)
  mobile.setActive(true)
  await flush()
  const first = generations.get('A')
  assert.ok(first)
  let pending = 0
  native.checkConnection = async (key) => {
    if (key !== 'A') return
    pending++
    await waiting.wait
    throw Object.assign(new Error(), { code: 'NETWORK' })
  }
  mobile.setActive(true, true, 'cellular')
  assert.equal(pending, 1)
  mobile.setActive(false)
  mobile.setActive(true)
  await flush()
  assert.notEqual(generations.get('A'), first)
  waiting.open()
  await flush()
  assert.equal(host('A').status, 'online')
  assert.ok(host('A').directoryReady)
})

test('prepareBackground flushes cache without disconnecting and probe checks live sockets without redialing', async (t) => {
  const { mobile, start, native, host, generations, store } = environment()
  t.after(() => mobile.stop())
  await start()
  const genA = generations.get('A')
  assert.ok(genA)
  assert.equal(host('A').status, 'online')
  const probed: string[] = []
  native.checkConnection = async (key, generation) => {
    probed.push(`${key}:${generation}`)
  }
  await mobile.open('A', 'conv')
  mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(host('A').status, 'online')
  assert.equal(generations.get('A'), genA)
  assert.ok(store.saved.has('mobile.1.A.cache'))
  mobile.probe?.()
  assert.equal(host('A').status, 'online')
  assert.equal(generations.get('A'), genA)
  assert.ok(probed.includes(`A:${genA}`))
})

test('resume does not redial an identity failure or race its own catalog refresh', async (t) => {
  const { mobile, start, native, host, descriptors } = environment()
  t.after(() => mobile.stop())
  await start()
  descriptors.get('A')!.environmentId = 'wrong'
  await mobile.retry('A')
  assert.equal(host('A').status, 'mismatch')
  const attempts: string[] = []
  native.connect = async key => {
    attempts.push(key)
    throw Object.assign(new Error(), { code: 'NETWORK' })
  }
  mobile.setActive(false)
  mobile.setActive(true)
  await wait(10)
  assert.deepEqual(attempts, ['B'])
  assert.equal(host('A').status, 'mismatch')
  assert.equal(host('B').status, 'offline')
  mobile.stop()
  await start()
  assert.deepEqual(attempts, ['B', 'B'])
  assert.equal(host('A').status, 'mismatch')
})

test('M0-01 old / read-only / incompatible Host isolation', async (t) => {
  const { mobile, host, start, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities = {}
  descriptors.get('B')!.scopes = ['access:read']
  await start()
  assert.equal(host('A').writable, false)
  assert.equal(host('B').writable, false)
  await assert.rejects(mobile.send('B', 'conv', 'x'))
  descriptors.get('A')!.protocolVersion = 9
  await mobile.retry('A')
  assert.equal(host('A').status, 'upgrade')
  assert.equal(host('B').status, 'online')
})

test('workspace creation sends only a trimmed name, verifies the host directory and coalesces competing taps', async (t) => {
  const { mobile, start, native, frame, host, store, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.hostKeyId = 'peer-A'
  descriptors.get('A')!.scopes = ['access:write']
  const name = '研发' + '📱'.repeat(78)
  const project = { id: 'new-project', name }
  const set = { id: 'new-set', name }
  const snapshot = (showSet: boolean) => ({
    ...initial,
    snapshot: {
      ...initial.snapshot, snapshotSequence: showSet ? 12 : 11,
      projects: [...initial.snapshot.projects, project], sets: showSet ? [set] : [],
    },
  })
  const rpc = native.rpc!
  const writes: unknown[] = []
  let reads = 0
  native.shell = async () => {
    reads++
    return snapshot(true)
  }
  native.rpc = async (...p) => {
    const [key, g, cmd, args, commandId] = p
    if (cmd !== 'chat_create_project' && cmd !== 'chat_create_set') return rpc(...p)
    writes.push([key, cmd, args, !!commandId])
    if (cmd === 'chat_create_project') {
      frame(key, snapshot(false), g)
      return { success: true, project }
    }
    return { success: true, set }
  }
  await start()
  await assert.rejects(mobile.createWorkspace('A', 'project', ' 项目 '), /CONFLICT/)
  for (const bad of ['', ' \t', 'a\nb', 'a\u0000b', '\ud800', '__proto__', 'password:dummy', name + '1'])
    await assert.rejects(mobile.createWorkspace('A', 'set', bad), /INVALID/)
  assert.equal(host('A').deliveries.length, 0)
  const first = mobile.createWorkspace('A', 'project', '  ' + name + ' ')
  await assert.rejects(mobile.createWorkspace('A', 'project', name), /STALE/)
  assert.deepEqual(await first, { id: project.id })
  assert.equal(reads, 0)
  assert.deepEqual(await mobile.createWorkspace('A', 'set', name), { id: set.id })
  assert.equal(reads, 1)
  await assert.rejects(mobile.createWorkspace('A', 'set', name), /CONFLICT/)
  assert.deepEqual(writes, [
    ['A', 'chat_create_project', { name }, true],
    ['A', 'chat_create_set', { name }, true],
  ])
  assert.deepEqual(host('A').deliveries.map((d) => [d.conversationId, d.state]), [
    [project.id, 'accepted'], [set.id, 'accepted'],
  ])
  assert.equal(store.saved.get('mobile.1.A.intent')!.includes(name), false)
  assert.equal(host('B').projects.length, 1)
  assert.equal(host('B').sets.length, 0)
})

test('workspace creation needs an authenticated online writable route with a current directory', async (t) => {
  const { mobile, start, native, calls, descriptors, host, frame } = environment()
  t.after(() => mobile.stop())
  descriptors.get('B')!.hostKeyId = 'peer-B'
  descriptors.get('B')!.scopes = ['access:read']
  const subscribe = native.subscribe!
  native.subscribe = async (...p) => {
    if (p[0] === 'B') await subscribe(...p)
  }
  await start()
  await assert.rejects(mobile.createWorkspace('removed', 'set', 'new'), /REVOKED/)
  await assert.rejects(mobile.createWorkspace('B', 'set', 'new'), /DENIED/)
  await assert.rejects(mobile.createWorkspace('A', 'project', 'new'), /STALE/)
  frame('A', initial)
  await assert.rejects(mobile.createWorkspace('A', 'project', 'new'), /STALE/)
  frame('B', { type: 'disconnected' })
  await assert.rejects(mobile.createWorkspace('B', 'set', 'new'), /OFFLINE/)
  assert.equal(host('B').deliveries.length, 0)
  assert.equal(host('A').deliveries.length, 0)
  assert.equal(calls.filter((c) => c.cmd.startsWith('chat_create_')).length, 0)
})

test('workspace creation checks the selected route again after writing the intent and never moves a lost write', async (t) => {
  const { mobile, start, native, descriptors, calls, frame } = environment()
  t.after(() => mobile.stop())
  for (const h of (await native.catalog!()).hosts) {
    const identity = { environmentId: 'shared', hostKeyId: 'pin', subjectId: 'subject-' + h.id }
    Object.assign(h, identity)
    Object.assign(descriptors.get(h.id)!, identity)
  }
  await start()
  const write = native.write!, saving = gate(), release = gate()
  native.write = async (key, value) => {
    if (key === 'mobile.1.A.intent' && value.includes('chat_create_project')) {
      saving.open()
      await release.wait
    }
    await write(key, value)
  }
  const stale = mobile.createWorkspace('A', 'project', 'no longer selected')
  await saving.wait
  mobile.selectRoute('B')
  release.open()
  await assert.rejects(stale, /STALE/)
  await assert.rejects(mobile.createWorkspace('A', 'project', 'still not selected'), /STALE/)
  assert.equal(calls.filter((c) => c.cmd === 'chat_create_project').length, 0)
  await assert.rejects(mobile.createWorkspace('B', 'set', 'unknown'), /UNKNOWN/)
  frame('B', { type: 'disconnected' })
  await assert.rejects(mobile.createWorkspace('A', 'set', 'unknown'), /UNKNOWN/)
  await mobile.reconcile('A')
  assert.deepEqual(calls.filter((c) => c.cmd === 'chat_create_set').map((c) => c.key), ['B'])
  assert.equal(calls.filter((c) => c.cmd === 'kivio_command_status').length, 0)
})

test('workspace creation keeps a lost response unknown across restarts despite a same-name directory row', async (t) => {
  const { mobile, start, native, descriptors, host, calls } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.hostKeyId = 'peer-A'
  const set = { id: 's', name: 'missing reply' }
  const rpc = native.rpc!
  let confirmed = false
  native.shell = async () => ({ ...initial, snapshot: { ...initial.snapshot, snapshotSequence: 11, sets: [set] } })
  native.rpc = async (...p) => {
    if (p[2] === 'chat_create_set') {
      calls.push({ key: p[0], cmd: p[2], args: p[3], commandId: p[4] })
      throw Object.assign(new Error('Lost reply'), { code: 'NETWORK' })
    }
    if (p[2] === 'kivio_command_status' && confirmed) return { success: true, set }
    return rpc(...p)
  }
  await start()
  await assert.rejects(mobile.createWorkspace('A', 'set', set.name), /UNKNOWN/)
  assert.equal(host('A').sets[0].id, set.id)
  const original = calls.find((c) => c.cmd === 'chat_create_set')!
  mobile.stop()
  descriptors.get('A')!.hostKeyId = 'replacement'
  await start()
  assert.equal(host('A').hostKeyId, 'replacement')
  await mobile.reconcile('A', original.commandId)
  assert.equal(calls.filter((c) => c.cmd === 'kivio_command_status').length, 0)
  mobile.stop()
  descriptors.get('A')!.hostKeyId = 'peer-A'
  await start()
  assert.equal(host('A').deliveries[0].state, 'unknown')
  await assert.rejects(mobile.createWorkspace('A', 'set', set.name), /UNKNOWN/)
  assert.deepEqual(calls.find((c) => c.cmd === 'kivio_command_status')!.args,
    { cmd: original.cmd, args: original.args, commandId: original.commandId })
  confirmed = true
  await mobile.reconcile('A', original.commandId)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(host('A').deliveries[0].conversationId, set.id)
  assert.equal(calls.filter((c) => c.cmd === original.cmd).length, 1)
})

test('workspace creation gets a fresh directory when an older refresh was already in flight', async (t) => {
  const { mobile, start, native, host, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.hostKeyId = 'peer-A'
  const set = { name: 'fresh', id: 'new-set' }
  const rpc = native.rpc!
  const started = gate(), submitted = gate(), release = gate()
  let reads = 0
  native.shell = async () => {
    if (++reads === 1) {
      started.open()
      await release.wait
      return initial
    }
    return { ...initial, snapshot: { ...initial.snapshot, snapshotSequence: 11, sets: [set] } }
  }
  native.rpc = async (...p) => {
    if (p[2] !== 'chat_create_set') return rpc(...p)
    submitted.open()
    return { success: true, set }
  }
  await start()
  const old = mobile.loadAll('A')
  await started.wait
  const creation = mobile.createWorkspace('A', 'set', set.name)
  await submitted.wait
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(host('A').deliveries[0].state, 'sending')
  release.open()
  await old
  assert.deepEqual(await creation, { id: set.id })
  assert.equal(host('A').sets[0].id, set.id)
  assert.equal(reads, 2)
})

test('workspace creation requires valid receipt type, name, id and no local root; directory id must match', async (t) => {
  const { mobile, start, native, descriptors, host } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.hostKeyId = 'peer-A'
  const rpc = native.rpc!
  const project = { name: 'late', id: 'p' }
  let visible = false, lookups = 0
  native.shell = async () => ({
    ...initial, snapshot: {
      ...initial.snapshot, snapshotSequence: visible ? 12 : 11,
      projects: [visible ? project : { ...project, id: 'wrong-id' }],
    },
  })
  native.rpc = async (...p) => {
    if (p[2] === 'kivio_command_status') lookups++
    if (p[2] !== 'chat_create_project') return rpc(...p)
    const name = p[3].name
    if (name === 'set') return { success: true, set: { name, id: 's' } }
    if (name === 'id') return { success: true, project: { name, id: '' } }
    if (name === 'root') return { success: true, project: { name, id: 'p', root_path: '/folder' } }
    if (name === 'negative') return { success: false, project: { name, id: 'p' } }
    return { success: true, project }
  }
  await start()
  await assert.rejects(mobile.createWorkspace('A', 'project', project.name), /UNKNOWN/)
  const delayed = host('A').deliveries[0]
  assert.equal(delayed.state, 'unknown')
  visible = true
  await mobile.reconcile('A', delayed.id)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(lookups, 0)
  for (const invalid of ['set', 'id', 'root', 'negative', 'wrong-name'])
    await assert.rejects(mobile.createWorkspace('A', 'project', invalid), /UNKNOWN/)
  assert.ok(host('A').deliveries.slice(1).every((d) => d.state === 'unknown'))
})

test('A2 lost response, process restart, status lookup by exact ID + payload only', async (t) => {
  const { mobile, start, host, drop, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'hello'))
  const original = calls.find((c) => c.cmd === 'chat_send_message')!
  assert.equal(host('A').deliveries[0].state, 'unknown')
  mobile.stop()
  await start()
  const lookup = calls.find((c) => c.cmd === 'kivio_command_status')!
  assert.deepEqual(lookup.args, { cmd: original.cmd, args: original.args, commandId: original.commandId })
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(calls.filter((c) => c.cmd === 'chat_send_message').length, 1)
})

test('A2 a long run outlives all four lookups, completion only rechecks its original receipt', async (t) => {
  const { mobile, start, host, drop, calls, native, frame } = environment()
  t.after(() => mobile.stop())
  await start()
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'long task'))
  await assert.rejects(mobile.send('A', 'other', 'different task'))
  const original = calls.find((c) => c.cmd === 'chat_send_message')!
  mobile.stop()
  let waiting = true
  const rpc = native.rpc!
  const checks: unknown[] = []
  native.rpc = async (...parts) => {
    if (parts[2] === 'kivio_command_status') {
      checks.push(parts[3])
      if (waiting) throw Object.assign(new Error('In progress'), { status: 409 })
    }
    return rpc(...parts)
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((done) => setImmediate(done))
  }
  await mobile.start()
  await advance(0)
  for (const ms of [1600, 4000, 12000, 30000, 30000]) await advance(ms)
  assert.equal(checks.length, 10) // initial check and four retries per message
  checks.length = 0
  const finish = (key: string, conversationId: string) =>
    frame(key, {
      type: 'chat_protocol',
      event: {
        protocolVersion: 1,
        scope: 'run',
        conversationId,
        messageId: 'out',
        runId: 'r',
        seq: 3,
        baseRevision: 2,
        type: 'run_completed',
        full: 'done',
        conversationRevision: 3,
      },
    })
  finish('B', 'conv')
  finish('A', 'unrelated')
  await advance(2000)
  assert.equal(checks.length, 0)
  finish('A', 'conv')
  finish('A', 'conv')
  await advance(2000)
  const lookup = {
    cmd: original.cmd,
    args: JSON.parse(JSON.stringify(original.args)),
    commandId: original.commandId,
  }
  assert.deepEqual(checks, [lookup])
  assert.ok(host('A').deliveries.every((e) => e.state === 'unknown'))
  waiting = false
  // Directory recovery also catches a run ending when its protocol frame was lost.
  for (const isRunning of [true, false])
    frame('A', {
      ...initial,
      snapshot: {
        ...initial.snapshot,
        snapshotSequence: isRunning ? 11 : 12,
        threads: [{ ...initial.snapshot.threads[0], isRunning }],
      },
    })
  await advance(2000)
  assert.deepEqual(checks, [lookup, lookup])
  assert.equal(host('A').deliveries.find((e) => e.conversationId === 'conv')?.state, 'accepted')
  assert.equal(host('A').deliveries.find((e) => e.conversationId === 'other')?.state, 'unknown')
  assert.equal(calls.filter((c) => c.cmd === 'chat_send_message').length, 2)
})

test('A2 disk failure before dispatch and loss after reservation cannot replay', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  const entry = {
    command: 'chat_send_message',
    args: { conversationId: 'conv', userMessageId: 'msg_' + randomUUID(), content: 'sample' },
    conversationId: 'conv',
  }
  const write = fs.write
  fs.write = async () => {
    throw new Error('Disk full')
  }
  await assert.rejects(j.begin(entry))
  assert.equal(j.entries.length, 0)
  fs.write = write
  const pending = await j.begin(entry)
  const restarted = new Journal('A', fs, () => {}, randomUUID)
  await restarted.load()
  assert.equal(restarted.entries[0].state, 'unknown')
  assert.equal(pending.id, restarted.entries[0].id)
  await assert.rejects(
    submit(
      restarted,
      restarted.entries[0],
      async (cmd, args) => {
        assert.equal(cmd, 'kivio_command_status')
        assert.equal(args?.commandId, pending.id)
        return { success: true, conversation: { id: 'another', messages: [] } }
      },
      true,
    ),
  )
  assert.equal(restarted.entries[0].state, 'unknown')
})

test('A3 stale question cannot become approval and stale stop cannot touch next run', async (t) => {
  const { mobile, start, calls, pending } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  pending.push({ kind: 'approval', conversationId: 'conv', runId: 'next', interactionId: 'next' })
  await assert.rejects(
    mobile.answer(
      'A',
      { kind: 'approval', conversationId: 'conv', runId: 'old', interactionId: 'old', createdAt: 0 },
      true,
    ),
  )
  await assert.rejects(mobile.stopRun('A', 'conv', 'old'))
  assert.ok(!calls.some((c) => c.cmd === 'chat_stop_run' || c.cmd === 'chat_confirm_tool_call'))
  assert.equal(pendingRows([...pending, ...pending], [], 1).length, 1)
})

test('A4 shell sequence gaps, partial snapshots, patch and manual pins', () => {
  const before = applyDirectory(undefined, initial)
  const partial = applyDirectory(before, {
    ...initial,
    snapshot: { ...initial.snapshot, threads: [], olderSettled: { counts: [{ count: 3 }] } },
  })
  assert.equal(partial.threads.length, 1)
  assert.throws(() =>
    applyDirectory(before, {
      type: 'shell_event',
      event: { sequence: 12, aggregateKind: 'conversation', aggregateId: 'conv', payload: { title: 'bad' } },
    }),
  )
  const after = applyDirectory(before, {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'patched',
      payload: { title: 'good' },
    },
  })
  assert.equal(after.threads[0].title, 'good')
  assert.equal(before.threads[0].title, '共享')
  const pinned = orderThreads([...before.threads, { ...before.threads[0], id: 'other', updatedAt: 5 }], {
    same: [{ id: 'conv', row: 0 }],
  })
  assert.equal(pinned[0].id, 'conv')
})
test('A4 event validation, run-local dedupe and sequence recovery', () => {
  const w = readWindow(rawChat(), 'conv')
  const base = {
    scope: 'run',
    protocolVersion: 1,
    conversationId: 'conv',
    messageId: 'out',
    runId: 'run',
    baseRevision: 2,
  }
  const first = eventValue({ ...base, type: 'run_started', seq: 1, recovery: null })
  const second = eventValue({ ...base, type: 'text_delta', delta: '你好', seq: 2, segment: null })
  const third = eventValue({ ...base, type: 'text_delta', delta: '！', seq: 3, segment: null })
  assert.equal(applyEvent(w, first), 'changed')
  assert.equal(applyEvent(w, third), 'gap')
  assert.equal(applyEvent(w, second), 'changed')
  assert.equal(applyEvent(w, second), 'ignored')
  const sync = syncValue(
    {
      protocolVersion: 1,
      conversationRevision: 2,
      missingRunIds: [],
      runs: [{ kind: 'events', runId: 'run', fromSeq: 3, throughSeq: 3, events: [third] }],
    },
    'conv',
  )
  assert.equal(recover(w, sync), true)
  assert.equal(w.chat.messages.at(-1)?.content, '你好！')
  assert.throws(() => eventValue({ ...first, protocolVersion: 2 }))
  assert.throws(() => eventValue({ ...second, delta: 24 }))
  assert.throws(() => syncValue({ ...sync, protocolVersion: 2 }, 'conv'))
  assert.equal(recover(w, { ...sync, missingRunIds: ['run'] }), false)
})
test('A4 history replay keeps second and millisecond timestamps aligned with the initial window', () => {
  for (const updatedAt of [1797192000, 1797192000000]) {
    const w = readWindow(rawChat(), 'conv')
    const replay = {
      after: { revision: 2, source: 'abcdef' },
      through: { revision: 3, source: 'ghijkl' },
      patches: [{ revision: 3, events: [], updatedAt }],
    }
    assert.equal(
      recover(w, {
        protocolVersion: 1,
        conversationRevision: 3,
        historyReplay: replay,
        missingRunIds: [],
        runs: [],
      }),
      true,
    )
    assert.equal(w.chat.updatedAt, 1797192000000)
  }
})
test('A4 history paging validates source and revision before merging', () => {
  const w = readWindow({ ...rawChat(), history_start: 1, history_total: 2 }, 'conv')
  const page = {
    success: true,
    revision: 2,
    history_source: 'abcdef',
    start: 0,
    end: 1,
    messages: [{ role: 'user', id: 'old', content: 'old' }],
  }
  assert.throws(() => appendHistory(w, { ...page, revision: 3 }))
  assert.throws(() => appendHistory(w, { ...page, history_source: 'different' }))
  assert.deepEqual(
    appendHistory(w, page).chat.messages.map((m) => m.id),
    ['old', 'before'],
  )
})

test('M1 does not autoqueue while M2 queues only text and preserves order across a short outage', async (t) => {
  for (const stage of [1, 2]) {
    const { mobile, start, frame, calls, host } = environment(stage)
    t.after(() => mobile.stop())
    await start()
    await mobile.open('A', 'conv')
    frame('A', { type: 'disconnected' })
    await mobile.draft('A', 'conv', 'first')
    await assert.rejects(
      mobile.send('A', 'conv', 'file', [{ name: 'file', base64: 'YQ==', mimeType: 'text/plain' }]),
    )
    if (stage === 1) {
      await assert.rejects(mobile.send('A', 'conv', 'first'))
      assert.equal(host('A').drafts.conv, 'first')
    } else {
      await mobile.send('A', 'conv', 'first')
      await mobile.send('A', 'conv', 'second')
      assert.equal(host('A').deliveries[0].state, 'queued')
    }
    await mobile.retry('A')
    await wait(30)
    assert.deepEqual(
      calls.filter((c) => c.cmd === 'chat_send_message').map((c) => c.args.content),
      stage === 1 ? [] : ['first', 'second'],
    )
  }
})

test('Link resumes an intent committed during the previous replay without another directory event', { timeout: 5000 }, async (t) => {
  const { mobile, start, frame, native, calls, host } = environment(2)
  const saving = gate(), commit = gate(), opened = gate(), resume = gate(), sent = gate()
  t.after(() => { commit.open(); resume.open(); mobile.stop() })
  await start()
  await mobile.open('A', 'conv')
  frame('A', { type: 'disconnected' })
  await mobile.send('A', 'conv', 'first')
  const write = native.write!, rpc = native.rpc!
  native.write = async (key, value) => {
    if (key === 'mobile.1.A.intent' && value.includes('second')) {
      saving.open()
      await commit.wait
    }
    await write(key, value)
  }
  native.rpc = async (...args) => {
    if (args[0] === 'A' && args[2] === 'chat_get_conversation_window') {
      opened.open()
      await resume.wait
    }
    const result = await rpc(...args)
    if (args[2] === 'chat_send_message' && args[3]?.content === 'second') sent.open()
    return result
  }
  const second = mobile.send('A', 'conv', 'second')
  await saving.wait
  const reconnect = mobile.retry('A')
  await opened.wait
  commit.open()
  await second
  resume.open()
  await reconnect
  await sent.wait
  await new Promise<void>((done) => setImmediate(done))
  assert.deepEqual(calls.filter(c => c.cmd === 'chat_send_message').map(c => c.args.content), ['first', 'second'])
  assert.ok(host('A').deliveries.every(d => d.state === 'accepted'))
})

test('M2 restart pauses a queued intent; credentials and signed URLs stay off disk', async (t) => {
  const { mobile, start, frame, calls, host, store } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('B', 'conv')
  frame('B', { type: 'disconnected' })
  await mobile.send('B', 'conv', 'pending')
  await mobile.draft('B', 'conv', 'https://example.invalid/download?sig=private')
  assert.ok([...store.saved.values()].every((raw) => !raw.includes('sig=private')))
  mobile.stop()
  await start()
  assert.equal(host('B').deliveries[0].state, 'paused')
  assert.ok(!calls.some((c) => c.cmd === 'chat_send_message'))
})
test('M2 expiry, archived, new interaction and baseline changes block continuation', () => {
  const chat = readWindow(rawChat(), 'conv').chat
  const queued = {
    command: 'chat_send_message',
    id: '1',
    conversationId: chat.id,
    state: 'queued' as const,
    text: 'short',
    createdAt: 0,
    baseline: baseline(chat),
  }
  assert.ok(canResume(queued, chat, false, 100))
  assert.ok(!canResume(queued, chat, false, 60001))
  assert.ok(!canResume(queued, { ...chat, archived: true }, false, 500))
  assert.ok(!canResume(queued, { ...chat, revision: 98 }, false, 500))
  assert.ok(!canResume(queued, chat, true, 500))
})

test('Task decoder keeps trigger, run and delivery evidence separate', () => {
  const r = schedules(
    {
      tasks: [
        {
          id: 's',
          name: '日报',
          conversationId: 'c',
          enabled: true,
          schedule: { kind: 'daily', hour: 8, minute: 30 },
        },
      ],
      liveRuns: [{ id: 'r', status: 'queued', taskId: 's' }],
    },
    'Asia/Shanghai',
  )[0]
  assert.equal(r.trigger, '每天 08:30')
  assert.equal(r.status, 'queued')
  assert.equal(r.lastRunStatus, undefined)
  assert.equal(
    automations([{ id: 'flow', name: 'Flow', enabled: true, triggerType: 'manual' }])[0].kind,
    'automation',
  )
})

test('A4 acknowledges only complete batches and ignores a suspended generation', async (t) => {
  const { mobile, start, frame, acks, host } = environment()
  t.after(() => mobile.stop())
  await start()
  const burst = (sequence: number) =>
    frame('A', {
      type: 'shell_event',
      event: {
        sequence,
        aggregateKind: 'conversation',
        aggregateId: 'conv',
        eventType: 'patched',
        payload: { title: 'v' + sequence },
      },
    })
  for (let seq = 11; seq <= 26; seq++) burst(seq)
  assert.deepEqual(acks, [10, 26])
  assert.equal(host('A').threads[0].title, 'v26')
  burst(27)
  await wait(30)
  assert.deepEqual(acks, [10, 26, 27])
  burst(28)
  mobile.setActive(false)
  await wait(25)
  assert.equal(host('A').threads[0].title, 'v27')
  assert.ok(!acks.includes(28))
})

test('Link reports change independently of the socket and survive local catalog refreshes', async (t) => {
  const { mobile, native, host, start, generations } = environment()
  t.after(() => mobile.stop())
  const catalog = await native.catalog!()
  const failed = { relayStatus: 'offline', offlineReason: 'health_timeout', endpointFailure: 'timeout' } as const
  native.refreshLink = async () => ({ ...catalog, hosts: catalog.hosts.map((h) => ({ ...h, ...failed })) })
  await start()
  assert.equal(mobile.snapshot().linkDirectory, 'ready')
  assert.equal(host('A').relayStatus, 'offline')
  assert.equal(host('A').offlineReason, 'health_timeout')
  assert.equal(host('A').status, 'online')
  assert.equal(host('B').relayStatus, undefined)
  const generation = generations.get('A')
  await mobile.refresh('local')
  assert.equal(host('A').endpointFailure, 'timeout')
  native.refreshLink = async () => ({
    ...catalog,
    hosts: catalog.hosts.map((h) => ({ ...h, ...failed, relayStatus: 'online' })),
  })
  await mobile.refresh('discovery')
  assert.equal(host('A').relayStatus, 'online')
  assert.equal(host('A').offlineReason, undefined)
  assert.equal(host('A').endpointFailure, undefined)
  assert.equal(generations.get('A'), generation)
  native.refreshLink = async () => catalog
  await mobile.refresh('discovery')
  assert.equal(host('A').relayStatus, undefined)
  assert.equal(host('A').status, 'online')
})

test('Link reports never block a direct retry or claim an unverified connection', async (t) => {
  const { mobile, native, host, start, failures } = environment()
  t.after(() => mobile.stop())
  failures.add('A')
  const catalog = await native.catalog!()
  const route = catalog.hosts[0]
  const report = (relayStatus: 'online' | 'offline') => async () => ({
    ...catalog, hosts: [{ ...route, relayStatus }, catalog.hosts[1]],
  })
  native.refreshLink = report('online')
  await start()
  assert.equal(host('A').status, 'offline')
  assert.equal(host('A').connectionError, 'NETWORK')
  assert.equal(host('A').relayStatus, 'online')
  native.refreshLink = report('offline')
  await mobile.refresh('discovery')
  failures.delete('A')
  await mobile.retry('A')
  assert.equal(host('A').relayStatus, 'offline')
  assert.equal(host('A').status, 'online')
  assert.equal(host('A').connectionError, undefined)
})

test('Link ignores old local catalog successes and errors after a newer account has loaded', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const old = await e.native.catalog!()
  const fresh = { ...old, hosts: [], account: { ...old.account!, email: 'fresh@example.invalid' } }
  const slow = gate()
  let calls = 0
  e.native.catalog = async () => {
    const n = ++calls
    if (n > 2) return fresh
    await slow.wait
    if (n === 2) throw new TransportError('REVOKED')
    return old
  }
  e.native.refreshLink = async () => fresh
  const first = e.mobile.start()
  const second = e.mobile.refresh('local')
  await e.mobile.refresh()
  slow.open()
  await Promise.all([first, second])
  assert.equal(e.mobile.snapshot().account?.email, fresh.account.email)
  assert.equal(e.mobile.snapshot().error, undefined)
  assert.equal(e.mobile.snapshot().hosts.length, 0)
  assert.equal(e.mobile.snapshot().linkDirectory, 'ready')
})

test('Link reconnect rejects late revocation from a lost network and skips offline manual refresh', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  await e.start()
  const ready = await e.native.catalog!()
  const old = gate()
  let calls = 0
  e.native.refreshLink = async () => {
    if (++calls === 1) {
      await old.wait
      throw new TransportError('REVOKED')
    }
    return ready
  }
  const first = e.mobile.refreshDirectory!({ force: true })
  e.mobile.setActive(true, false)
  await e.mobile.refresh()
  assert.equal(calls, 1)
  assert.equal(e.mobile.snapshot().linkDirectory, 'offline')
  e.mobile.setActive(true, true)
  await e.mobile.refresh('discovery')
  old.open()
  await first
  assert.equal(calls, 2)
  assert.equal(e.mobile.snapshot().linkDirectory, 'ready')
  assert.equal(e.mobile.snapshot().error, undefined)
  assert.notEqual(e.host('A').status, 'login')
})

test('Link expired credentials suspend events and automatic retries but keep independent computers', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const toggles: boolean[] = []
  e.native.setLinkEventsActive = async (active) => { toggles.push(active) }
  await e.start()
  const ready = await e.native.catalog!()
  let calls = 0
  e.native.refreshLink = async () => {
    if (++calls === 1) throw new TransportError('REVOKED')
    return ready
  }
  await assert.rejects(e.mobile.refresh())
  assert.equal(e.host('A').status, 'login')
  assert.equal(e.host('B').status, 'online')
  await e.mobile.refresh('local')
  e.mobile.setActive(false, true)
  e.mobile.setActive(true, true)
  await e.mobile.refresh('discovery')
  await e.mobile.refreshDirectory!()
  assert.equal(calls, 1)
  assert.equal(e.mobile.snapshot().error, 'REVOKED')
  assert.deepEqual(toggles, [true, false])
  await e.mobile.refresh()
  assert.equal(calls, 2)
  assert.equal(e.mobile.snapshot().linkDirectory, 'ready')
  assert.deepEqual(toggles, [true, false, true])
})

test('SSE reconnect and reasonless change events coalesce missed updates before the next poll', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const e = environment()
  t.after(() => e.mobile.stop())
  const ready = await e.native.catalog!()
  let emit!: Parameters<NonNullable<Transport['onLinkDirectoryChanged']>>[0]
  let calls = 0
  e.native.refreshLink = async () => { calls++; return ready }
  e.native.onLinkDirectoryChanged = (handler) => { emit = handler; return () => {} }
  await e.mobile.start()
  const tick = async () => {
    t.mock.timers.tick(205)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  emit({ type: 'connected' })
  await tick()
  assert.equal(calls, 1)
  emit({ type: 'disconnected' })
  emit({ type: 'connected' })
  emit({ type: 'connected' })
  await tick()
  assert.equal(calls, 2)
  emit({ type: 'directory_changed' })
  emit({ type: 'directory_changed' })
  await tick()
  assert.equal(calls, 3)
  e.mobile.setActive(false, true)
  emit({ type: 'directory_changed' })
  await tick()
  assert.equal(calls, 3)
})

test('a directory lookup covers preceding changes but cannot acknowledge a later stream gap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const e = environment()
  t.after(() => e.mobile.stop())
  const catalog = await e.native.catalog!()
  let emit!: Parameters<NonNullable<Transport['onLinkDirectoryChanged']>>[0]
  let calls = 0
  let release!: () => void
  e.native.onLinkDirectoryChanged = (handler) => { emit = handler; return () => {} }
  e.native.refreshLink = async () => {
    if (++calls === 3) await new Promise<void>((resolve) => { release = resolve })
    return catalog
  }
  const tick = async () => {
    t.mock.timers.tick(210)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  await e.mobile.start()
  emit({ type: 'connected' })
  emit({ type: 'directory_changed' })
  await e.mobile.refreshDirectory!({ force: true })
  await tick()
  assert.equal(calls, 2)
  const flight = e.mobile.refreshDirectory!({ force: true })
  emit({ type: 'disconnected' })
  release()
  await flight
  emit({ type: 'connected' })
  emit({ type: 'connected' })
  await tick()
  assert.equal(calls, 4)
  emit({ type: 'disconnected' })
  await e.mobile.refreshDirectory!({ force: true })
  emit({ type: 'connected' })
  await tick()
  assert.equal(calls, 5)
})

test('Link subagent transcripts and commands stay bound to a selected child generation', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  await e.start()
  const rpc = e.native.rpc!
  const child = 'conv_sub_one'
  const writes: unknown[] = []
  let snapshots = 0
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    if (cmd === 'chat_subagent_snapshot') { snapshots++; return { agents: [] } }
    if (cmd === 'chat_subagent_transcript') return { id: child, generation: 3, entries: [] }
    if (cmd === 'chat_subagent_send' || cmd === 'chat_subagent_kill') {
      writes.push(args.expectedGeneration)
      return {}
    }
    return rpc(key, g, cmd, args, commandId)
  }
  await assert.rejects(e.mobile.subagentTranscript!('A', 'conv', child, 2), /STALE/)
  await assert.rejects(e.mobile.sendSubagent!('A', 'conv', child, 'continue'), /STALE/)
  await assert.rejects(e.mobile.killSubagent!('A', 'conv', child), /STALE/)
  await assert.rejects(e.mobile.killSubagent!('A', 'conv', child, 0), /STALE/)
  assert.deepEqual(writes, [])
  await e.mobile.sendSubagent!('A', 'conv', child, 'continue', 4)
  await e.mobile.killSubagent!('A', 'conv', child, 4)
  assert.deepEqual(writes, [4, 4])
  assert.equal(snapshots, 2)
})

test('Link pin patch ignores a slow reply from the same transport generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const e = environment()
  t.after(() => e.mobile.stop())
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  await e.mobile.start()
  await tick(0)
  const gate1 = gate()
  const rpc = e.native.rpc!
  let reads = 0
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    if (key === 'A' && cmd === 'chat_get_conversation_pins') {
      const order = ++reads === 1 ? ['conv', 'conv2'] : ['conv2', 'conv']
      if (reads === 1) await gate1.wait
      return { pins: { same: order.map((id, row) => ({ id, row })) } }
    }
    return rpc(key, g, cmd, args, commandId)
  }
  e.frame('A', { type: 'shell_event', event: {
    sequence: 11, aggregateKind: 'conversation', aggregateId: 'conv2', eventType: 'conversation.updated',
    payload: { id: 'conv2', title: 'other', projectId: 'same', createdAt: 2, updatedAt: 5, isPinned: true, isRunning: false },
  } })
  for (const sequence of [12, 13]) {
    e.frame('A', { type: 'shell_event', event: {
      sequence, aggregateKind: 'conversation', aggregateId: 'conv', eventType: 'patched', payload: { isPinned: true },
    } })
    await tick(12)
    await tick(150)
  }
  assert.equal(reads, 2)
  gate1.open()
  await tick(1)
  assert.deepEqual(e.host('A').threads.map((th) => th.id), ['conv2', 'conv'])
})

test('Link directory distinguishes no network, failed lookup, successful zero devices and sign-out', async (t) => {
  const { mobile, native } = environment()
  t.after(() => mobile.stop())
  const catalog = await native.catalog!()
  catalog.hosts = []
  let lookups = 0
  native.refreshLink = async () => {
    lookups++
    throw new TransportError('NETWORK')
  }
  mobile.setActive(true, false)
  await mobile.start()
  assert.equal(mobile.snapshot().linkDirectory, 'offline')
  assert.equal(lookups, 0)
  mobile.setActive(true, true)
  await assert.rejects(mobile.refresh('discovery'))
  assert.equal(lookups, 1)
  assert.equal(mobile.snapshot().linkDirectory, 'failed')
  await mobile.refresh('local')
  assert.equal(mobile.snapshot().linkDirectory, 'failed')
  assert.equal(mobile.snapshot().error, 'NETWORK')
  native.refreshLink = async () => {
    assert.equal(mobile.snapshot().linkDirectory, 'checking')
    return catalog
  }
  await mobile.refresh()
  assert.equal(mobile.snapshot().linkDirectory, 'ready')
  assert.equal(mobile.snapshot().error, undefined)
  assert.equal(mobile.snapshot().hosts.length, 0)
  await mobile.logout()
  assert.equal(mobile.snapshot().linkDirectory, undefined)
})

test('the Computer tab joins startup Link discovery and never reuses a previous account result', async (t) => {
  const { mobile, native } = environment()
  t.after(() => mobile.stop())
  let calls = 0
  let release!: () => void
  const ready = new Promise<void>((done) => { release = done })
  const catalog = await native.catalog!()
  native.refreshLink = async () => {
    calls++
    await ready
    return catalog
  }
  const startup = mobile.start()
  const first = mobile.refresh('discovery')
  const next = mobile.refresh('discovery')
  assert.equal(first, next)
  release()
  await Promise.all([first, next, startup])
  assert.equal(calls, 1)
  await mobile.refresh('discovery')
  assert.equal(calls, 2)
  await mobile.refresh('local')
  assert.equal(calls, 2)
})

test('a pending Link lookup cannot replace the new account or reuse its ignored count', async (t) => {
  const { mobile, native } = environment()
  t.after(() => mobile.stop())
  const account = { email: 'same@example.invalid', relay: 'https://link.example' }
  const old: Catalog = { hosts: [], account: { ...account, userId: 'old' }, ignoredCount: 3 }
  const next: Catalog = { hosts: [], account: { ...account, userId: 'new' } }
  native.catalog = native.refreshLink = async () => old
  await mobile.start()
  const pending = gate()
  native.refreshLink = async () => {
    await pending.wait
    return old
  }
  const stale = mobile.refreshDirectory!({ force: true })
  let lookups = 0
  native.catalog = async () => next
  native.refreshLink = async () => {
    lookups++
    return next
  }
  const fresh = mobile.refresh()
  await new Promise<void>((done) => setImmediate(done))
  pending.open()
  await Promise.all([fresh, stale])
  assert.equal(lookups, 1)
  assert.equal(mobile.snapshot().account?.userId, 'new')
  assert.equal(mobile.snapshot().ignoredCount, 0)
  assert.equal(mobile.snapshot().linkDirectory, 'ready')
})

test('A5 losing Link authentication hides sensitive state across failed retries and restarts', async (t) => {
  const { mobile, start, host, failures, native } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.draft('A', 'conv', 'private text')
  await mobile.open('A', 'conv')
  native.refreshLink = async () => {
    throw Object.assign(new Error(), { code: 'LOGIN' })
  }
  await assert.rejects(mobile.refresh())
  const restricted = () =>
    !Object.keys(host('A').drafts).length && !host('A').threads.length && !host('A').writable
  assert.ok(restricted())
  failures.add('A')
  await mobile.retry('A')
  assert.equal(host('A').status, 'login')
  assert.ok(restricted())
  assert.equal(host('B').status, 'online')
  mobile.stop()
  const observed: boolean[] = []
  t.after(
    mobile.subscribe(() => {
      if (host('A')) observed.push(restricted())
    }),
  )
  await start()
  assert.ok(observed.length && observed.every(Boolean))
})

test('desktop chat needs no project, even when an old project and other drafts exist', async (t) => {
  const { mobile, start, calls, native, host } = environment()
  t.after(() => mobile.stop())
  const ungrouped = 'new:[null,null]'
  const grouped = 'new:["same",null]'
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    if (p[2] === 'chat_get_conversation_window' && p[3].conversationId === 'created') {
      const view = blankChat()
      return { ...view, conversation: { ...view.conversation, provider_id: 'chosen', model: 'm' } }
    }
    return rpc(...p)
  }
  await start()
  await mobile.draft('A', grouped, 'project draft')
  await mobile.draft('A', ungrouped, 'new chat')
  await mobile.draft('B', ungrouped, 'different computer')
  assert.equal(await mobile.create('A', {
    projectId: undefined, setId: undefined, agentId: 'builtin', providerId: 'chosen', model: 'm',
  }), 'created')
  const writes = calls.filter((c) => c.commandId)
  assert.deepEqual(writes.map((c) => [c.key, c.cmd, c.args]),
    [['A', 'chat_create_conversation', { providerId: 'chosen', model: 'm' }]])
  assert.equal(host('A').deliveries[0].originId, ungrouped)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.deepEqual(host('A').drafts, { [grouped]: 'project draft', [ungrouped]: 'new chat' })
  assert.equal(host('B').drafts[ungrouped], 'different computer')

  await mobile.send('A', 'created', 'new chat')
  const messages = calls.filter((c) => c.cmd === 'chat_send_message')
  assert.deepEqual(messages.map(({ key, args }) => [key, args.conversationId, args.content]),
    [['A', 'created', 'new chat']])
  const delivery = host('A').deliveries.find((d) => d.command === 'chat_send_message')
  assert.equal(delivery?.state, 'accepted')
  assert.equal(delivery?.messageId, messages[0]!.args.userMessageId)
  assert.equal(host('A').drafts[grouped], 'project draft')
  assert.equal(host('B').drafts[ungrouped], 'different computer')
})

test('a writable empty desktop supports direct chat and a name-only project followed by a scoped chat', async (t) => {
  const { mobile, native, descriptors, start, calls, frame, host } = environment()
  t.after(() => mobile.stop())
  Object.assign(descriptors.get('A')!, { hostKeyId: 'peer-A', scopes: ['access:write'] })
  const empty = { ...initial.snapshot, projects: [], sets: [], threads: [] }
  const project = { id: 'proj_1', name: 'Mobile', rootPath: null }
  const include = { ...empty, snapshotSequence: 11, projects: [project] }
  let created = false
  native.subscribe = async (key, g) => frame(key, { type: 'shell_snapshot', snapshot: empty }, g)
  native.shell = async () => ({ type: 'shell_snapshot', snapshot: created ? include : empty })
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    if (p[2] === 'chat_create_project') {
      assert.deepEqual(p[3], { name: project.name })
      assert.ok(p[4])
      created = true
      frame(p[0], { type: 'shell_snapshot', snapshot: include }, p[1])
      return { success: true, project }
    }
    return rpc(...p)
  }
  await start()
  assert.deepEqual(host('A').projects, [])
  await mobile.create('A', { agentId: 'builtin' })
  const { id } = await mobile.createWorkspace('A', 'project', ' Mobile ')
  assert.equal(id, project.id)
  await mobile.create('A', { projectId: id, agentId: 'builtin' })
  assert.deepEqual(calls.filter((c) => c.cmd === 'chat_create_conversation').map((c) => c.args),
    [{}, { projectId: project.id }])
  assert.deepEqual(host('A').deliveries.map((d) => d.originId),
    ['new:[null,null]', 'chat_create_project', 'new:["proj_1",null]'])
})

test('desktop chat rejects two groups and malformed or stale IDs before creating an intent', async (t) => {
  const { mobile, start, calls, frame, host } = environment()
  t.after(() => mobile.stop())
  await start()
  frame('A', { ...initial, snapshot: { ...initial.snapshot, snapshotSequence: 11, sets: [{ id: 's', name: 'set' }] } })
  for (const scope of [
    { projectId: 'same', setId: 's' }, { projectId: 'same', setId: '' }, { projectId: 'other' },
    { setId: 'other' }, { projectId: '' }, { projectId: '  ' }, { setId: '' }, { setId: 'same' },
    { projectId: null as unknown as string }, { setId: 0 as unknown as string },
  ]) await assert.rejects(mobile.create('A', { ...scope, agentId: 'builtin' }), /STALE/)
  assert.equal(host('A').deliveries.length, 0)
  assert.equal(calls.some((c) => c.cmd === 'chat_create_conversation'), false)
  await mobile.create('A', { setId: 's', agentId: 'builtin' })
  assert.equal(host('A').deliveries[0].originId, 'new:[null,"s"]')
})

test('unscoped creation receipts cannot bind a project, set, bot, folder or draft during submit or recovery', async () => {
  const fs = files()
  const journal = new Journal('A', fs, () => {}, randomUUID)
  await journal.load()
  const entry = await journal.begin({
    command: 'chat_create_conversation', conversationId: 'new:[null,null]', args: {},
  })
  const invalid = [
    { project_id: 'p' }, { set_id: 's' }, { projectId: 'p' }, { setId: 's' }, { folder: 'name' },
    { bot_id: 'bot' }, { botId: 'bot' }, { archived: true }, { project_id: '' }, { set_id: false },
    { messages: [{ role: 'user', id: 'old' }] }, { assistant_id: 'old' },
    { id: 'new:[null,null]' },
  ]
  for (const [index, fields] of invalid.entries()) {
    const stale = async () => ({ success: true, conversation: { id: 'created', ...fields } })
    await assert.rejects(submit(journal, journal.entries[0], stale, index > 0), /UNKNOWN/)
    assert.equal(journal.entries[0].state, 'unknown')
  }
  await assert.rejects(submit(journal, journal.entries[0], async () => ({ id: 'created' }), true), /UNKNOWN/)
  await submit(journal, journal.entries[0], async (cmd, args) => {
    assert.equal(cmd, 'kivio_command_status')
    assert.deepEqual(args, { cmd: entry.command, args: {}, commandId: entry.id })
    return { success: true, reconciled: true, conversation: { id: 'created' } }
  }, true)
  assert.equal(journal.entries[0].state, 'accepted')
  assert.equal(journal.entries[0].conversationId, 'created')
})

test('unscoped create recovery stays on the original computer, uses status only and preserves both drafts', async (t) => {
  const { mobile, start, calls, descriptors, host, drop } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.hostKeyId = 'original'
  await start()
  await mobile.draft('A', 'new:[null,null]', 'first')
  await mobile.draft('A', 'new:["same",null]', 'second')
  drop()
  await assert.rejects(mobile.create('A', { agentId: 'builtin' }), /UNKNOWN/)
  await assert.rejects(mobile.create('A', { agentId: 'builtin' }), /UNKNOWN/)
  const initialWrite = calls.find((c) => c.cmd === 'chat_create_conversation')!
  mobile.stop()
  descriptors.get('A')!.hostKeyId = 'replacement'
  await start()
  await mobile.reconcile('A', initialWrite.commandId)
  assert.equal(calls.some((c) => c.cmd === 'kivio_command_status'), false)
  mobile.stop()
  descriptors.get('A')!.hostKeyId = 'original'
  await start()
  await mobile.reconcile('A', initialWrite.commandId)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(host('A').deliveries[0].originId, 'new:[null,null]')
  assert.deepEqual(host('A').drafts, { 'new:[null,null]': 'first', 'new:["same",null]': 'second' })
  assert.deepEqual(calls.filter((c) => c.cmd === 'kivio_command_status').map((c) => [c.key, c.args]),
    [['A', { cmd: initialWrite.cmd, args: {}, commandId: initialWrite.commandId }]])
  assert.equal(calls.filter((c) => c.cmd === 'chat_create_conversation').length, 1)
  assert.equal(calls.some((c) => c.cmd === 'chat_send_message'), false)
})

test('an empty desktop chat can be reused without taking the draft attached to its id', async (t) => {
  const { mobile, start, calls, host } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.draft('A', 'created', 'draft on previous blank')
  await mobile.draft('A', 'new:[null,null]', 'separate draft')
  await assert.rejects(mobile.create('A', { agentId: 'chat' }), /STALE/)
  assert.deepEqual(calls.filter((c) => c.commandId).map((c) => c.cmd), ['chat_create_conversation'])
  assert.deepEqual(host('A').drafts, { created: 'draft on previous blank', 'new:[null,null]': 'separate draft' })
  assert.equal(host('A').deliveries[0].conversationId, 'created')
  assert.equal(host('A').deliveries[0].state, 'accepted')
})

test('a direct conversation cannot be confirmed from a conflicting directory or first model read', async (t) => {
  const { mobile, native, start, calls, host } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    if (p[0] === 'A' && p[2] === 'chat_create_conversation')
      return { success: true, conversation: { id: 'conv', project_id: null, set_id: null, folder: null } }
    if (p[2] === 'chat_get_conversation_window' && p[3].conversationId === 'created') {
      const view = blankChat('same')
      return { ...view, conversation: { ...view.conversation, model: 'm', provider_id: 'p' } }
    }
    return rpc(...p)
  }
  await start()
  await mobile.draft('A', 'new:[null,null]', 'retain A')
  await mobile.draft('B', 'new:[null,null]', 'retain B')
  await assert.rejects(mobile.create('A', { agentId: 'builtin' }), /UNKNOWN/)
  await assert.rejects(mobile.create('B', { agentId: 'builtin', model: 'm', providerId: 'p' }), /STALE/)
  assert.equal(host('A').drafts['new:[null,null]'], 'retain A')
  assert.equal(host('B').drafts['new:[null,null]'], 'retain B')
  assert.equal(calls.some((c) => c.cmd === 'chat_send_message'), false)
})

test('direct chat rechecks the selected route after flushing its intent', async (t) => {
  const { mobile, native, start, descriptors, calls } = environment()
  t.after(() => mobile.stop())
  for (const route of (await native.catalog!()).hosts) {
    const shared = { environmentId: 'same', hostKeyId: 'peer', subjectId: 'account-' + route.id }
    Object.assign(route, shared)
    Object.assign(descriptors.get(route.id)!, shared)
  }
  await start()
  const write = native.write!, saving = gate(), release = gate()
  native.write = async (key, value) => {
    if (key === 'mobile.1.A.intent' && value.includes('chat_create_conversation')) {
      saving.open()
      await release.wait
    }
    await write(key, value)
  }
  const pending = mobile.create('A', { agentId: 'builtin' })
  await saving.wait
  mobile.selectRoute('B')
  release.open()
  await assert.rejects(pending, /STALE/)
  assert.equal(calls.some((c) => c.cmd === 'chat_create_conversation'), false)
})

test('a restored empty scope cannot absorb another draft or add alternate grouping fields', async () => {
  const journal = new Journal('A', files(), () => {}, randomUUID)
  await journal.load()
  let calls = 0
  for (const args of [{}, { projectId: 'first', setId: 'second' }, { project_id: 'first' }, { folder: 'legacy' }]) {
    const draft = Object.keys(args).length ? 'new:[null,null]' : 'new:["first",null]'
    const entry = await journal.begin({ command: 'chat_create_conversation', conversationId: draft, args })
    const pending = await journal.transition(entry, 'unknown')
    await assert.rejects(submit(journal, pending, async () => { calls++ }, true), /UNKNOWN/)
  }
  assert.equal(calls, 0)
})

test('A2 unknown creates stay tied to the original draft, lookup never creates a second topic', async (t) => {
  const { mobile, start, drop, host, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  drop()
  const input = { projectId: 'same', agentId: 'builtin' }
  await assert.rejects(mobile.create('A', input))
  await assert.rejects(mobile.create('A', input))
  await mobile.reconcile('A')
  const [first] = host('A').deliveries
  assert.equal(first.originId, 'new:' + JSON.stringify(['same', undefined]))
  assert.equal(first.conversationId, 'created')
  assert.equal(first.state, 'accepted')
  assert.equal(calls.filter((c) => c.cmd === 'chat_create_conversation').length, 1)
})

test('A2 disk failure after dispatch retains a recoverable ID even when status RPC is rejected', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  const entry = await j.begin({
    command: 'chat_send_message',
    conversationId: 'conv',
    args: { conversationId: 'conv', userMessageId: 'msg_' + randomUUID() },
  })
  const body = {
    success: true,
    conversation: { id: 'conv', messages: [{ id: entry.messageId, role: 'user' }] },
  }
  const write = fs.write
  fs.write = async () => {
    throw new Error('disk full')
  }
  await assert.rejects(submit(j, entry, async () => body))
  fs.write = write
  assert.equal(j.entries[0].state, 'unknown')
  await assert.rejects(
    submit(
      j,
      j.entries[0],
      async () => {
        throw Object.assign(new Error(), { code: 'REJECTED' })
      },
      true,
    ),
  )
  assert.equal(j.entries[0].state, 'unknown')
  await submit(
    j,
    j.entries[0],
    async (cmd, args) => {
      assert.equal(cmd, 'kivio_command_status')
      assert.equal(args?.commandId, entry.id)
      return body
    },
    true,
  )
  assert.equal(j.entries[0].state, 'accepted')
})

test('M2 cancelling a queued intent and appending to a newer draft commits atomically', async (t) => {
  const { mobile, start, frame, host } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  frame('A', { type: 'disconnected' })
  await mobile.send('A', 'conv', 'first')
  const [entry] = host('A').deliveries
  assert.ok(entry.messageId?.startsWith('msg_'))
  await mobile.draft('A', 'conv', 'second')
  await mobile.cancel('A', entry.id, true)
  mobile.stop()
  await start()
  assert.equal(host('A').drafts.conv, 'second\nfirst')
  assert.equal(host('A').deliveries.length, 0)
})

test('M3 a lost single-task transfer uses Host status only and never stores a task proof', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  const input = {
    action: 'status',
    requestId: randomUUID(),
    botId: 'B1',
    toBotId: 'B2',
    homeConversationId: 'C1',
    toHomeConversationId: 'C2',
    environmentId: 'remote',
    purpose: 'question',
  }
  const entry = await j.begin({ command: 'bots_transfer_host', conversationId: 'C1', args: { input } })
  const ephemeral = { input: { ...input, action: 'send', body: 'private', paired: { proof: 'task-only' } } }
  await assert.rejects(
    submit(
      j,
      entry,
      async (cmd, args) => {
        assert.deepEqual(args, ephemeral)
        throw new Error('network')
      },
      false,
      ephemeral,
    ),
  )
  assert.ok([...fs.saved.values()].every((raw) => !raw.includes('task-only') && !raw.includes('private')))
  const restarted = new Journal('A', fs, () => {}, randomUUID)
  await restarted.load()
  await submit(
    restarted,
    restarted.entries[0],
    async (cmd, args, request) => {
      assert.equal(cmd, 'bots_transfer_host')
      assert.deepEqual(args, { input })
      assert.equal(request, undefined)
      return { ...input, status: 'pending' }
    },
    true,
  )
  assert.equal(restarted.entries[0].state, 'accepted')
})

test('follow-up waits for the previous receipt and its window refresh, scoped to one PC and chat', async (t) => {
  const { mobile, start, native, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  await mobile.open('B', 'conv')
  const ready = () => mobile.canReleaseFollowUp('A', 'A', 'conv')
  assert.equal(ready(), true)
  assert.equal(mobile.canReleaseFollowUp('A', 'B', 'conv'), false)
  const gate = () => {
    let release = () => {}
    const pending = new Promise<void>((resolve) => { release = resolve })
    return { pending, release }
  }
  const sent = gate(), receipt = gate(), reading = gate(), reviewed = gate()
  const rpc = native.rpc!
  native.rpc = async (...args) => {
    const value = await rpc(...args)
    if (args[0] === 'A' && args[2] === 'chat_send_message') {
      sent.release()
      await receipt.pending
    }
    if (args[0] === 'A' && args[2] === 'chat_get_conversation_window') {
      reading.release()
      await reviewed.pending
    }
    return value
  }
  const submit = mobile.send('A', 'conv', 'Message')
  await sent.pending
  assert.equal(ready(), false)
  assert.equal(mobile.canReleaseFollowUp('B','B','conv'), true)
  receipt.release()
  await submit
  await reading.pending
  assert.equal(ready(), false)
  let observed = false
  const unsubscribe = mobile.subscribe(() => { if (ready()) observed = true })
  reviewed.release()
  await wait(10)
  unsubscribe()
  assert.equal(observed, true)
  assert.equal(ready(), true)
  assert.equal(calls.filter((r) => r.cmd === 'chat_send_message').length, 1)
})

test('A2 a stale HTTP completion cannot overwrite drafts saved after an immediate restart', async (t) => {
  const { mobile, host, start, native } = environment()
  t.after(() => mobile.stop())
  let answered: () => void = () => {}
  const barrier = new Promise<void>((resolve) => {
    answered = resolve
  })
  let allow: () => void = () => {}
  const withheld = new Promise<void>((resolve) => {
    allow = resolve
  })
  const rpc = native.rpc!
  native.rpc = async (...args) => {
    const value = await rpc(...args)
    if (args[2] === 'chat_send_message') {
      answered()
      await withheld
    }
    return value
  }
  await start()
  const late = mobile.send('A', 'conv', 'Message')
  await barrier
  mobile.stop()
  await start()
  assert.equal(host('A').deliveries[0].state, 'accepted')
  await mobile.draft('A', 'conv', 'Do not drop')
  allow()
  await assert.rejects(late)
  mobile.stop()
  await start()
  assert.equal(host('A').drafts.conv, 'Do not drop')
  assert.equal(host('A').deliveries[0].state, 'accepted')
})

test('M2 delegation cancellation binds the current child task, owner and Host', async (t) => {
  const { mobile, start, native, host } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let taskId = 'child-1'
  let count = 0
  native.rpc = async (...parts) => {
    const [key, , cmd, args, commandId] = parts
    if (cmd === 'chat_get_delegation_projection')
      return {
        children: [
          { taskId: 'root', threadId: 'child', currentTaskId: taskId, status: 'running', title: 'Review' },
        ],
      }
    if (cmd === 'chat_cancel_delegated_task') {
      assert.equal(key, 'A')
      assert.equal(args.taskId, taskId)
      assert.equal(args.conversationId, 'conv')
      assert.ok(commandId)
      count++
      return null
    }
    return rpc(...parts)
  }
  await start()
  await mobile.open('A', 'conv')
  await wait(10)
  assert.ok(host('A').chats.conv.subagents.some((x) => x.cancellable && x.currentTaskId === 'child-1'))
  taskId = 'child-2'
  await assert.rejects(mobile.cancelDelegation('A', 'conv', 'child-1'))
  await mobile.cancelDelegation('A', 'conv', 'child-2')
  assert.equal(count, 1)
})

test('M3 automation cancellation requires a capability and sends an immutable run ID', async (t) => {
  const { mobile, start, native, host, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.conditionalAutomationCancel = true
  const rpc = native.rpc!
  let count = 0
  native.rpc = async (...parts) => {
    const [key, , cmd, args, commandId] = parts
    if (cmd === 'automation_list')
      return [{ id: 'same', name: 'Report', lastRunStatus: 'running', enabled: true }]
    if (cmd === 'automation_active_run') return { id: 'run-A', status: 'running', automationId: 'same' }
    if (cmd === 'automation_cancel_run') {
      assert.equal(key, 'A')
      assert.deepEqual(args, { id: 'same', expectedRunId: 'run-A' })
      assert.ok(commandId)
      count++
      return null
    }
    return rpc(...parts)
  }
  await start()
  const current = host('A').tasks[0]
  assert.equal(current.runId, 'run-A')
  await assert.rejects(mobile.control('B', current, 'cancel'))
  await mobile.control('A', current, 'cancel')
  assert.equal(count, 1)
})

test('M3 connector mutations check Bot ownership and usage has no request log data', async (t) => {
  const { mobile, start, native, store } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let edits = 0
  const current = {
    botId: 'owner',
    id: 'channel',
    enabled: true,
    platform: 'telegram',
    health: { status: 'offline' },
  }
  native.rpc = async (...parts) => {
    const [, , cmd, args] = parts
    if (cmd === 'im_snapshot') return { channels: [current] }
    if (cmd === 'im_update_channel') {
      assert.deepEqual(args, { id: 'channel', patch: { enabled: false } })
      edits++
      return { ...current, enabled: false }
    }
    if (cmd === 'im_reconnect_channel') {
      assert.deepEqual(args, { id: 'channel' })
      edits++
      return {}
    }
    if (cmd === 'usage_get_stats') {
      assert.deepEqual(args, { query: { range: '7d', limit: 0 } })
      return {
        sampledAt: 1700000000,
        summary: { totalRequests: 9, failedRequests: 2, totalTokens: 44, inputTokens: 30, outputTokens: 14 },
        logs: [{ id: 'private-record' }],
      }
    }
    return rpc(...parts)
  }
  await start()
  await assert.rejects(mobile.channelEnabled('A', 'other', 'channel', false))
  await assert.rejects(mobile.reconnect('A', 'channel', 'other'))
  await mobile.channelEnabled('A', 'owner', 'channel', false)
  await mobile.reconnect('A', 'channel', 'owner')
  assert.equal(edits, 2)
  const usage = await mobile.usage('A', '7d')
  assert.equal(usage.totalTokens, 44)
  assert.ok(!JSON.stringify(usage).includes('private-record'))
  assert.ok([...store.saved.values()].every((raw) => !raw.includes('private-record')))
})

test('A1 equal task and interaction IDs cannot be submitted under another host', async (t) => {
  const { mobile, start, host, native, pending, calls } = environment()
  t.after(() => mobile.stop())
  const original = native.rpc!
  pending.push({ kind: 'consent', runId: 'run', interactionId: 'run', conversationId: 'conv' })
  native.rpc = async (...parts) => {
    if (parts[2] === 'automation_list') return [{ id: 'same', name: 'same', enabled: true }]
    return original(...parts)
  }
  await start()
  assert.equal(host('A').tasks[0].id, host('B').tasks[0].id)
  assert.equal(host('A').pending[0].runId, host('B').pending[0].runId)
  await assert.rejects(mobile.control('B', host('A').tasks[0], 'run'), /STALE/)
  await assert.rejects(mobile.answer('B', host('A').pending[0], true), /STALE/)
  assert.ok(calls.every((c) => !c.commandId))
})

test('A1 Link account replacement purges the prior partition even with a recycled registration ID', async (t) => {
  const { mobile, start, host, native, store } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.draft('A', 'conv', 'old account')
  await mobile.draft('B', 'conv', 'untouched')
  const previous = await native.catalog!()
  const replacement = { ...previous, account: { ...previous.account!, email: 'new@example.invalid' } }
  native.catalog = async () => replacement
  native.refreshLink = async () => replacement
  await mobile.refresh()
  await wait(20)
  assert.equal(host('A').drafts.conv, undefined)
  assert.ok([...store.saved.values()].every((value) => !value.includes('old account')))
  assert.equal(host('B').drafts.conv, 'untouched')
})

test('A2 wrong Host project in a creation receipt stays unconfirmed', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  const item = await j.begin({
    command: 'chat_create_conversation',
    conversationId: 'new:["first",null]',
    args: { projectId: 'first' },
  })
  await assert.rejects(
    submit(j, item, async () => ({ success: true, conversation: { id: 'other', project_id: 'other' } })),
  )
  assert.equal(j.entries[0].state, 'unknown')
  await submit(
    j,
    j.entries[0],
    async () => ({ success: true, conversation: { id: 'right', project_id: 'first' } }),
    true,
  )
  assert.equal(j.entries[0].state, 'accepted')
  assert.equal(j.entries[0].conversationId, 'right')
})

test('A2 secrets stay out of drafts and nested durable arguments, swapped partitions are not restored', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  for (const token of [
    '"password":"value"',
    'https://local.invalid/x?X-Amz-Signature=private',
    'Authorization: Basic ZGVtbzpkZW1v',
    'access_token=example',
    'Bearer private',
    '-----BEGIN RSA PRIVATE KEY-----',
  ]) {
    assert.equal(isPlain(token), false)
    await j.draft('conv', token)
    await assert.rejects(
      j.begin({
        command: 'bots_create_topic_chat',
        args: { botId: 'bot', title: token },
        conversationId: 'bot',
      }),
    )
    assert.ok(
      [...fs.saved.values()].every(
        (text) => !text.includes('private') && !text.includes('example') && !text.includes('password'),
      ),
    )
  }
  assert.ok(isPlain('Review the basic flow'))
  await j.draft('conv', 'ordinary')
  fs.saved.set('mobile.1.B.intent', fs.saved.get('mobile.1.A.intent')!)
  const other = new Journal('B', fs, () => {}, randomUUID)
  await assert.rejects(other.load())
  assert.equal(other.ready, false)
})

test('A4 malformed caches cannot advance shell resume cursor, independent journal survives', async (t) => {
  const { start, mobile, host, native, store } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.draft('A', 'conv', 'preserved')
  await mobile.open('A', 'conv')
  await mobile.open('B', 'conv')
  await wait(525)
  mobile.stop()
  const key = 'mobile.1.A.cache'
  const cache = JSON.parse(store.saved.get(key)!)
  cache.chats.conv.messages[0].content = { bad: true }
  store.saved.set(key, JSON.stringify(cache))
  const cursors = new Map<string, number | undefined>()
  const subscribe = native.subscribe!
  native.subscribe = async (...args) => {
    cursors.set(args[0], args[2])
    await subscribe(...args)
  }
  await start()
  assert.equal(cursors.get('A'), undefined)
  assert.equal(cursors.get('B'), 10)
  assert.equal(host('A').drafts.conv, 'preserved')
  assert.equal(host('A').chats.conv, undefined)
  assert.equal(host('B').chats.conv.messages[0].content, 'First')
})

test('A4 unsupported protocol on an event or sync response isolates only its owner', async (t) => {
  const { start, mobile, host, frame, native } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.draft('A', 'conv', 'restore')
  frame('A', { type: 'chat_protocol', event: { protocolVersion: 2, scope: 'run' } })
  assert.equal(host('A').status, 'upgrade')
  assert.equal(host('A').drafts.conv, 'restore')
  assert.equal(host('B').status, 'online')
  await mobile.retry('A')
  const rpc = native.rpc!
  native.rpc = async (...p) => (p[2] === 'chat_sync_state' ? { protocolVersion: 6 } : rpc(...p))
  await assert.rejects(mobile.open('A', 'conv'))
  assert.equal(host('A').status, 'upgrade')
  assert.equal(host('A').writable, false)
  assert.equal(host('B').status, 'online')
})

test('A4 noninitial run_started sequence forces recovery before rendering', () => {
  const w = readWindow(rawChat(), 'conv')
  const event = eventValue({
    protocolVersion: 1,
    scope: 'run',
    conversationId: 'conv',
    messageId: 'm',
    runId: 'r',
    baseRevision: 2,
    type: 'run_started',
    seq: 5,
    recovery: null,
  })
  assert.equal(applyEvent(w, event), 'gap')
  assert.equal(w.runs.size, 0)
})

test('M2 a new pending question pauses the queued message before dispatch', async (t) => {
  const { start, mobile, host, pending, frame, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  frame('A', { type: 'disconnected' })
  await mobile.send('A', 'conv', 'do not dispatch')
  pending.push({ conversationId: 'conv', runId: 'new', interactionId: 'x', kind: 'approval' })
  await mobile.retry('A')
  await wait(30)
  assert.equal(host('A').deliveries[0].state, 'paused')
  assert.ok(!calls.some((x) => x.cmd === 'chat_send_message'))
})

async function fileBrowser(t: import('node:test').TestContext, watch = true) {
  const { mobile, frame, generations, native, descriptors } = environment()
  t.after(() => mobile.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tick = async (ms = 0) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const sent: Parameters<NonNullable<Transport['workspaceWatch']>>[] = []
  native.workspaceWatch = async (...args) => {
    sent.push(args)
  }
  const descriptor = descriptors.get('A')!
  if (watch) descriptor.workspaceWatch = true
  const rpc = native.rpc!
  const reads: string[] = []
  const responses: (Promise<unknown> | Error)[] = []
  native.rpc = async (...args) => {
    const [, , cmd, params] = args
    if (cmd === 'dock_capabilities') return { filePages: true }
    if (cmd === 'dock_fs_list' || cmd === 'dock_fs_search') {
      reads.push(String(params.path ?? params.query))
      const response = responses.shift()
      if (response instanceof Error) throw response
      return response ?? { entries: [{ kind: 'file', path: 'read-' + reads.length }] }
    }
    return rpc(...args)
  }
  await mobile.start()
  await tick()
  const location = { workdir: 'C:\\repo', conversationId: 'conv', path: '', search: '' }
  const grant = () => mobile.development('A', 'dock_capabilities', location)
  await grant()
  const shown: string[] = []
  const open = (path = '', search = '') =>
    mobile.watchFiles('A', { ...location, path, search }, (result) => {
      shown.push(result.data?.entries[0]?.path ?? 'error')
    })
  const signal = (id: number, state: string, generation?: string, key = 'A') =>
    frame(key, { type: 'workspace_activity', id, state }, generation)
  return { tick, mobile, native, sent, reads, shown, responses, descriptor, location, open, signal, generations, grant }
}

test('file browser listens only on its own socket, covers startup and folds bursts during slow reads', async (t) => {
  const { open, tick, sent, generations, location, reads, shown, responses, signal } = await fileBrowser(t)
  const stop = open()
  await tick()
  const g = generations.get('A')!
  assert.deepEqual(sent, [['A', g, 1, location.workdir, []]])
  assert.deepEqual(shown, ['read-1'])
  signal(1, 'ready')
  await tick(1000)
  assert.equal(reads.length, 2) // close the gap between initial fetch and confirmed coverage
  signal(2, 'changed')
  signal(1, 'changed', undefined, 'B')
  signal(1, 'changed', 'stale')
  await tick(60000)
  assert.equal(reads.length, 2)
  let finish!: (value: unknown) => void
  responses.push(new Promise((resolve) => (finish = resolve)))
  for (let i = 0; i < 30; i++) signal(1, 'changed')
  await tick(1000)
  for (let i = 0; i < 30; i++) {
    signal(1, 'changed')
    await tick(300)
  }
  assert.equal(reads.length, 3)
  finish({ entries: [{ kind: 'file', path: 'intermediate' }] })
  await tick()
  await tick(1000)
  assert.equal(reads.length, 4)
  assert.equal(shown.at(-1), 'read-4')
  stop()
  signal(1, 'changed')
  await tick(60000)
  assert.equal(reads.length, 4)
  assert.deepEqual(sent.map((args) => args[2]), [1, 0])
})

test('file browser switches folders and connections without leaking late reads or removing the new watch', async (t) => {
  const { open, tick, sent, reads, shown, responses, mobile, signal, generations, grant } = await fileBrowser(t)
  const generation = generations.get('A')!
  let finish!: (value: unknown) => void
  responses.push(new Promise((resolve) => (finish = resolve)))
  const release = open('src/old')
  await tick()
  open('src/new')
  await tick()
  release()
  finish({ entries: [{ kind: 'file', path: 'secret' }] })
  signal(1, 'ready')
  signal(2, 'ready')
  await tick(1000)
  assert.deepEqual(sent.at(-1)?.[4], ['src/new'])
  assert.deepEqual(reads, ['src/old', 'src/new', 'src/new'])
  assert.deepEqual(shown, ['read-2', 'read-3'])
  signal(2, 'changed')
  mobile.setActive(false)
  await tick(60000)
  assert.equal(reads.length, 3)
  mobile.setActive(true)
  await tick()
  await grant()
  open('src/new')
  await tick()
  const renewed = sent.at(-1)!
  assert.notEqual(renewed[1], generation)
  signal(renewed[2], 'ready')
  await tick(1000)
  signal(renewed[2], 'changed', generation)
  await tick(60000)
  assert.equal(reads.length, 5)
})

test('file browser uses bounded fallback for old hosts, timeouts and lost watches, halts on denial', async (t) => {
  const { open, tick, sent, reads, shown, responses, mobile, descriptor, grant, signal } = await fileBrowser(t, false)
  const stop = open()
  await tick()
  await tick(30000)
  assert.deepEqual(reads, ['', ''])
  assert.equal(sent.length, 0)
  stop()
  descriptor.workspaceWatch = true
  await mobile.retry('A')
  await grant()
  open('timeout')
  await tick()
  await tick(10000)
  assert.equal(sent.at(-1)![2], 0)
  await tick(30000)
  assert.equal(reads.at(-1), 'timeout')
  open('lost')
  await tick()
  const id = sent.at(-1)![2]
  signal(id, 'ready')
  await tick(1000)
  responses.push(Object.assign(new Error('DENIED'), { status: 403 }))
  signal(id, 'unavailable')
  await tick(1000)
  assert.equal(shown.at(-1), 'error')
  const count = reads.length
  await tick(60000)
  assert.equal(reads.length, count)
  const controls = sent.length
  open('', 'filter')
  await tick()
  await tick(60000)
  assert.equal(sent.length, controls)
  assert.equal(reads.length, count + 1)
  descriptor.scopes = ['access:read']
  await mobile.retry('A')
  await grant()
  open()
  await tick()
  await tick(60000)
  assert.equal(sent.length, controls)
  assert.equal(reads.length, count + 2)
})

test('file browser retries a temporary read once and skips unchanged listings', async (t) => {
  const { open, tick, shown, responses, signal, reads } = await fileBrowser(t)
  const error = Object.assign(new Error('NETWORK'), { code: 'NETWORK' })
  const same = Promise.resolve({ entries: [{ path: 'src', kind: 'dir' }] })
  responses.push(error, same, same, error, error)
  open()
  await tick()
  assert.deepEqual(shown, [])
  signal(1, 'ready')
  await tick(2000)
  assert.deepEqual(shown, ['src'])
  signal(1, 'changed')
  await tick(1000)
  assert.deepEqual(shown, ['src'])
  signal(1, 'changed')
  await tick(1000)
  await tick(2000)
  await tick(60000)
  assert.deepEqual(shown, ['src', 'error'])
  assert.equal(reads.length, 5)
})

test('file browser serializes native replacement and ignores late failures from the previous watch', async (t) => {
  const { open, tick, native, sent, signal, reads } = await fileBrowser(t)
  let reject!: (reason: Error) => void
  native.workspaceWatch = async (...args) => {
    sent.push(args)
    if (args[2] === 1) await new Promise<void>((_, fail) => (reject = fail))
  }
  open('first')
  await tick()
  open('next')
  await tick()
  assert.equal(sent.length, 1)
  reject(new Error('NETWORK'))
  await tick()
  assert.deepEqual(sent.map((a) => a[2]), [1, 0, 2])
  signal(2, 'ready')
  await tick(1000)
  await tick(60000)
  assert.deepEqual(reads, ['first', 'next', 'next'])
})

test('M3 terminal and authenticated preview capabilities are per workspace and connection', async (t) => {
  const { mobile, start, native } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let granted = true
  const queries: string[] = []
  let controls = 0
  native.rpc = async (...parts) => {
    const [, , cmd, args, commandId] = parts
    if (cmd === 'dock_capabilities') {
      queries.push(String(args.workdir))
      return { terminal: granted && args.workdir === '/one', fileWrite: true }
    }
    if (cmd === 'dock_terminal_write') {
      assert.equal(commandId, undefined)
      controls++
      return null
    }
    return rpc(...parts)
  }
  await start()
  const write = (workdir: string) =>
    mobile.development('A', 'dock_terminal_write', { workdir, sessionId: 'tmp', data: 'X' })
  await write('/one')
  await write('/one')
  await assert.rejects(write('/two'), /DENIED/)
  await assert.rejects(
    mobile.development('A', 'dock_project_preview', { workdir: '/one', conversationId: 'conv' }),
    /DENIED/,
  )
  granted = false
  await mobile.retry('A')
  await assert.rejects(write('/one'), /DENIED/)
  assert.equal(controls, 2)
  assert.deepEqual(queries, ['/one', '/two', '/one'])
})

test('M2 foreground loss during durable queue transition cannot submit', async (t) => {
  const { mobile, start, native, frame, calls, host } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  frame('A', { type: 'disconnected' })
  await mobile.send('A', 'conv', 'draft')
  const write = native.write!
  let backgrounded = false
  native.write = async (key, value) => {
    await write(key, value)
    if (key === 'mobile.1.A.intent' && value.includes('"sending"')) {
      backgrounded = true
      mobile.setActive(false)
    }
  }
  await mobile.retry('A')
  await wait(35)
  assert.ok(backgrounded)
  assert.equal(host('A').deliveries[0].state, 'paused')
  assert.ok(!calls.some((c) => c.cmd === 'chat_send_message'))
  mobile.setActive(true)
  await wait(35)
  assert.equal(host('A').deliveries[0].state, 'paused')
  assert.ok(!calls.some((c) => c.cmd === 'chat_send_message'))
})

test('import can only page listed conversations without viewing them or publishing a live chat',async t=>{
  const {mobile,start,calls,host}=environment()
  t.after(()=>mobile.stop())
  await start()
  const {read}=mobile.library('A')
  const n=calls.length
  assert.throws(()=>read('chat_get_conversation_window',{conversationId:'not-in-directory'}))
  assert.equal(calls.length,n)
  await read('chat_get_conversation_window',{
    conversationId:'conv', markViewed:true,deferToolResults:false,other:'unused',
  })
  const latest=calls.at(-1)!
  assert.equal(latest.cmd,'chat_get_conversation_window')
  assert.deepEqual(latest.args,{conversationId:'conv',markViewed:false,deferToolResults:true})
  assert.equal(latest.commandId,undefined)
  assert.equal(host('A').chats.conv,undefined)
})

test('A4 load-all requested during recovery waits for a complete directory', async (t) => {
  const { mobile, start, native, frame, host } = environment()
  t.after(() => mobile.stop())
  await start()
  const expanded = {
    ...initial,
    snapshot: {
      ...initial.snapshot,
      threads: [...initial.snapshot.threads, { ...initial.snapshot.threads[0], id: 'older' }],
    },
  }
  const reads: boolean[] = []
  native.shell = async (_, __, ___, all) => {
    reads.push(Boolean(all))
    await wait(12)
    return all ? expanded : initial
  }
  native.subscribe = async () => {}
  frame('A', { type: 'shell_events', throughSequence: 11, events: [] })
  await mobile.loadAll('A')
  assert.deepEqual(reads, [false, true])
  assert.equal(host('A').threads.length, 2)
})

test('a reconnect prioritizes the focused chat and approvals over background discovery', async (t) => {
  const { mobile, start, calls, native } = environment()
  const stalled = gate()
  t.after(() => { stalled.open(); mobile.stop() })
  await start()
  await mobile.open('A', 'conv')
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    const result = await rpc(...p)
    if (p[0] === 'A' && p[2] === 'chat_sync_state') await stalled.wait
    return result
  }
  const before = calls.length
  const requests = () => calls.slice(before).filter(c => c.key === 'A').map(c => c.cmd)
  await mobile.retry('A')
  assert.ok(requests().includes('chat_sync_state'))
  assert.ok(requests().includes('device_pending_interactions'))
  assert.ok(!requests().includes('scheduled_tasks_snapshot'))
  assert.ok(!requests().includes('chat_get_conversation_pins'))
  stalled.open()
  await wait(10)
  assert.equal(requests().filter(c => c === 'scheduled_tasks_snapshot').length, 1)
  assert.equal(requests().filter(c => c === 'chat_get_conversation_pins').length, 1)
})

test('a slow resume releases background reads once and a suspended session releases none', async (t) => {
  const { mobile, calls, native } = environment()
  const stalled = gate()
  t.after(() => { stalled.open(); mobile.stop() })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await mobile.start()
  await new Promise<void>(resolve => setImmediate(resolve))
  await mobile.open('A', 'conv')
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    const result = await rpc(...p)
    if (p[0] === 'A' && p[2] === 'chat_sync_state') await stalled.wait
    return result
  }
  const before = calls.length
  const background = () => calls.slice(before).filter(c => c.key === 'A' && c.cmd === 'scheduled_tasks_snapshot')
  await mobile.retry('A')
  t.mock.timers.tick(1500)
  assert.equal(background().length, 1)
  await mobile.retry('A')
  mobile.setActive(false, false)
  stalled.open()
  await new Promise<void>(resolve => setImmediate(resolve))
  t.mock.timers.tick(5000)
  assert.equal(background().length, 1)
})

test('M1 pending model discovery is shared with an early agent picker', async (t) => {
  const { mobile, start, native, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.mobileCatalog = true
  let queries = 0
  let scans = 0
  const rpc = native.rpc!
  native.rpc = async (...parts) => {
    if (parts[2] === 'chat_detect_external_agents') scans++
    if (parts[2] === 'mobile_catalog') {
      queries++
      await wait(35)
      return { models: [{ id: 'model', name: 'Safe model', providerId: 'lab' }], timeZone: 'UTC' }
    }
    return rpc(...parts)
  }
  await start()
  const [first, other] = await Promise.all([mobile.agents('A', 'same'), mobile.agents('A', 'same')])
  assert.equal(first[0].models[0].id, 'model')
  assert.equal(other[0].models[0].id, 'model')
  assert.equal(queries, 1)
  assert.equal(scans, 1)
  await Promise.all([mobile.agents('A', 'same'), mobile.agents('A', 'other')])
  assert.equal(scans, 3)
})

test('builtin agents are ready while CLI discovery is stalled, scoped to a live host and grant', async (t) => {
  const { mobile, start, native, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.mobileCatalog = true
  const started = gate(), slow = gate()
  const rpc = native.rpc!
  let scans = 0
  native.rpc = async (...args) => {
    if (args[2] === 'mobile_catalog') return { models: [{ id: 'model', name: 'Model', providerId: 'lab' }] }
    if (args[2] === 'chat_detect_external_agents') {
      scans++
      started.open()
      await slow.wait
    }
    return rpc(...args)
  }
  await start()
  const eventual = mobile.agents('A')
  await started.wait
  const local = mobile.builtinAgents!('A')
  assert.deepEqual(local.map(a => a.id), ['builtin', 'chat'])
  assert.equal(local[1].models[0].id, 'model')
  local[0].models.length = 0
  assert.equal(mobile.builtinAgents!('A')[0].models.length, 1)
  assert.deepEqual(mobile.builtinAgents!('B'), [])
  assert.equal(scans, 1)
  slow.open()
  await eventual
  mobile.setActive(false, true)
  assert.deepEqual(mobile.builtinAgents!('A'), [])
})

test('M2 foreground flight mode accepts text locally without network or background requests', async (t) => {
  const { start, mobile, host, calls, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('B')!.scopes = ['access:read']
  await start()
  await mobile.open('A', 'conv')
  await mobile.open('B', 'conv')
  const before = calls.length
  mobile.setActive(true, false)
  assert.equal(host('A').status, 'offline')
  assert.equal(host('A').canQueue, true)
  assert.equal(host('B').canQueue, false)
  await mobile.send('A', 'conv', 'offline text')
  await assert.rejects(mobile.send('B', 'conv', 'read only'))
  await mobile.retry('A')
  assert.equal(host('A').deliveries[0].state, 'queued')
  mobile.setActive(false, false)
  assert.equal(host('A').canQueue, false)
  await assert.rejects(mobile.send('A', 'conv', 'background'))
  mobile.setActive(true, false)
  assert.equal(host('A').canQueue, true)
  await wait(25)
  assert.equal(calls.length, before)
  mobile.setActive(true, true)
  await wait(50)
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.deepEqual(
    calls.filter((c) => c.cmd === 'chat_send_message').map((c) => c.key),
    ['A'],
  )
})

test('M2 accepted upload cleanup recovers a lost response without dropping a newer identical draft', async (t) => {
  for (const replace of [false, true]) {
    const { start, mobile, host, native, descriptors, drop, store } = environment()
    t.after(() => mobile.stop())
    descriptors.get('A')!.capabilities.attachmentUploads = true
    const rpc = native.rpc!
    native.rpc = async (...p) =>
      p[2] === 'chat_save_pasted_attachment' ? { success: true, path: '/private/f' } : rpc(...p)
    await start()
    const payload = [{ name: 'doc.txt', mimeType: 'text/plain', base64: 'cHJpdmF0ZQ==' }]
    await mobile.draftUploads('A', 'conv', payload)
    drop()
    await assert.rejects(mobile.send('A', 'conv', 'outgoing', payload))
    assert.equal(host('A').deliveries[0].state, 'unknown')
    assert.ok(!store.saved.get('mobile.1.A.intent')!.includes(payload[0].base64))
    if (replace) await mobile.draftUploads('A', 'conv', payload)
    mobile.stop()
    await start()
    assert.equal(host('A').deliveries[0].state, 'accepted')
    assert.deepEqual(host('A').uploads.conv, replace ? payload : undefined)
    assert.equal(store.saved.get('mobile.1.A.uploads')!.includes(payload[0].base64), replace)
  }
})

test('M2 accepted receipt survives interrupted file cleanup and repairs attached drafts on boot', async () => {
  const store = files(),
    key = 'mobile.1.A.uploads'
  const data = [{ name: 'notes.txt', mimeType: 'text/plain', base64: 'ZmlsZQ==' }]
  const j = new Journal('A', store, () => {}, randomUUID)
  await j.load()
  await j.draftUploads('conv', data)
  const item = await j.begin({
    command: 'chat_send_message',
    conversationId: 'conv',
    uploadVersion: j.uploadVersion('conv', data),
    args: { conversationId: 'conv', userMessageId: 'msg_' + randomUUID(), attachments: ['/private/f'] },
  })
  const write = store.write
  store.write = async (k, v) => {
    if (k === key) throw new Error('interrupted')
    await write(k, v)
  }
  await submit(j, item, async () => ({
    success: true,
    conversation: { id: 'conv', messages: [{ id: item.messageId, role: 'user' }] },
  }))
  assert.equal(j.entries[0].state, 'accepted')
  assert.ok(store.saved.get(key)!.includes(data[0].base64))
  store.write = write
  const after = new Journal('A', store, () => {}, randomUUID)
  await after.load()
  assert.equal(after.entries[0].state, 'accepted')
  assert.equal(after.uploadVersion('conv', data), undefined)
  assert.ok(!store.saved.get(key)!.includes(data[0].base64))
})

function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => (open = resolve))
  return { wait, open }
}

test('intent reads share a single unobserved window with open, without marking anything viewed', async (t) => {
  const { start, mobile, host, calls, native } = environment()
  t.after(() => mobile.stop())
  await start()
  const stalled = gate()
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    const value = await rpc(...p)
    if (p[2] === 'chat_get_conversation_window') await stalled.wait
    return value
  }
  const before = calls.length
  mobile.prefetch('removed', 'conv')
  mobile.prefetch('A', 'not-in-this-directory')
  mobile.prefetch('A', 'conv')
  mobile.prefetch('A', 'conv')
  assert.equal(calls.length, before + 1)
  const request = calls.at(-1)!
  assert.equal(request.cmd, 'chat_get_conversation_window')
  assert.equal(request.key, 'A')
  assert.equal(request.args.markViewed, false)
  assert.equal(request.commandId, undefined)
  assert.equal(host('A').chats.conv, undefined)
  const first = mobile.open('A', 'conv')
  const second = mobile.open('A', 'conv')
  stalled.open()
  await Promise.all([first, second])
  assert.equal(host('A').chats.conv.messages[0].content, 'First')
  assert.equal(host('B').chats.conv, undefined)
  assert.equal(calls.filter((r) => r.cmd === 'chat_get_conversation_window').length, 1)
  assert.equal(calls.filter((r) => r.cmd === 'chat_sync_state').length, 1)
  mobile.setActive(true, false)
  mobile.prefetch('B', 'conv')
  assert.equal(calls.filter((r) => r.cmd === 'chat_get_conversation_window').length, 1)
})

test('prefetch is discarded on authorization generation change, intervening event or explicit anchor', async (t) => {
  const { start, mobile, host, calls, frame } = environment()
  t.after(() => mobile.stop())
  await start()
  const windows = () => calls.filter((r) => r.cmd === 'chat_get_conversation_window')
  mobile.prefetch('A', 'conv')
  await mobile.retry('A')
  assert.equal(windows().length, 1)
  assert.equal(host('A').chats.conv, undefined)
  mobile.prefetch('A', 'conv')
  frame('A', {
    type: 'chat_protocol',
    event: {
      type: 'title_updated',
      protocolVersion: 1,
      scope: 'conversation',
      revision: 2,
      conversationId: 'conv',
      title: 'New',
    },
  })
  await mobile.open('A', 'conv')
  assert.equal(windows().length, 3)
  mobile.prefetch('B', 'conv')
  await mobile.open('B', 'conv', 'before')
  assert.equal(windows().length, 5)
  assert.equal(windows().at(-1)?.args.anchorMessageId, 'before')
})

test('an immediate background and offline restart retain the last opened chat without waiting for debounce', async (t) => {
  const { start, mobile, host } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  mobile.setActive(false, false)
  mobile.stop()
  mobile.setActive(true, false)
  await start()
  assert.equal(host('A').status, 'offline')
  assert.equal(host('A').chats.conv.messages[0].content, 'First')
  assert.equal(host('A').canQueue, false)
  await mobile.draft('A', 'conv', 'offline edit')
  mobile.stop()
  await start()
  assert.equal(host('A').drafts.conv, 'offline edit')
})

test('shared history paging retains its prefix when revalidation resolves in either order', async (t) => {
  for (const pageFirst of [true, false]) {
    const { start, mobile, host, native } = environment()
    t.after(() => mobile.stop())
    await start()
    const page = gate(),
      refresh = gate()
    let pages = 0,
      revalidating = false
    const rpc = native.rpc!
    native.rpc = async (...p) => {
      if (p[2] === 'chat_get_conversation_window') return { ...rawChat(), history_start: 1, history_total: 2 }
      if (p[2] === 'chat_get_conversation_page') {
        pages++
        await page.wait
        return {
          success: true,
          revision: 2,
          history_source: 'abcdef',
          start: 0,
          end: 1,
          messages: [{ role: 'user', id: 'old', content: 'old' }],
        }
      }
      if (p[2] === 'chat_sync_state' && revalidating) await refresh.wait
      return rpc(...p)
    }
    await mobile.open('A', 'conv')
    revalidating = true
    const older = Promise.all([mobile.older('A', 'conv'), mobile.older('A', 'conv')])
    const sync = mobile.open('A', 'conv')
    if (pageFirst) {
      page.open()
      await older
      refresh.open()
    } else {
      refresh.open()
      await sync
      page.open()
    }
    await Promise.all([older, sync])
    assert.equal(pages, 1)
    assert.deepEqual(
      host('A').chats.conv.messages.map((m) => m.id),
      ['old', 'before'],
    )
    assert.equal(host('A').chats.conv.hasMore, false)
  }
})

test('a rejected sync leaves the last good revision and cursors intact and retries the first load only once', async (t) => {
  const window = readWindow(rawChat(), 'conv')
  const original = window.chat
  const replay = {
    after: { revision: 2, source: 'abcdef' },
    through: { revision: 4, source: 'next' },
    patches: [{ revision: 3, updatedAt: 2, events: [{ type: 'title_updated' as const, title: 'partial' }] }],
  }
  assert.equal(
    recover(window, {
      protocolVersion: 1,
      conversationRevision: 4,
      historyReplay: replay,
      missingRunIds: [],
      runs: [],
    }),
    false,
  )
  assert.equal(window.chat, original)
  assert.equal(window.source, 'abcdef')
  const { start, mobile, host, native, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  const rpc = native.rpc!
  native.rpc = async (...p) =>
    p[2] === 'chat_sync_state'
      ? { protocolVersion: 1, conversationRevision: 5, missingRunIds: [], runs: [] }
      : rpc(...p)
  await assert.rejects(mobile.open('A', 'conv'), /STALE/)
  assert.equal(host('A').chats.conv, undefined)
  assert.equal(calls.filter((r) => r.cmd === 'chat_get_conversation_window').length, 2)
})

test('draft bursts coalesce before disk, keep immediate text, and never cross a send barrier', async () => {
  const store = files()
  const write = store.write
  const writes: string[] = []
  store.write = async (key, value) => {
    writes.push(value)
    await write(key, value)
  }
  let current: string | undefined
  const journal = new Journal(
    'A',
    store,
    (patch) => {
      if (patch.drafts) current = patch.drafts.conv
    },
    randomUUID,
  )
  await journal.load()
  const burst = Array.from({ length: 100 }, (_, i) => journal.draft('conv', 'input ' + i))
  assert.equal(current, 'input 99')
  const send = journal.begin({
    command: 'chat_send_message',
    conversationId: 'conv',
    text: 'input 99',
    args: { userMessageId: 'msg_' + randomUUID(), content: 'input 99' },
  })
  const later = journal.draft('conv', 'new')
  assert.equal(current, 'new')
  await Promise.all([...burst, send, later])
  assert.equal(writes.length, 3)
  assert.deepEqual(
    writes.map((raw) => JSON.parse(raw).drafts.conv),
    ['input 99', undefined, 'new'],
  )
  assert.equal(current, 'new')
  assert.equal(journal.entries.length, 1)
})

test('attachment undo and delayed send cannot replace newer drafts even with identical content', async (t) => {
  const { start, mobile, host, native, descriptors } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.attachmentUploads = true
  await start()
  const file = { name: 'f', base64: 'YQ==', mimeType: 'text/plain' }
  const one = [file],
    two = [file, file]
  await mobile.draftUploads('A', 'conv', one, null)
  const next = mobile.draftUploads('A', 'conv', two, one)
  await assert.rejects(mobile.draftUploads('A', 'conv', [], one), /STALE/)
  await next
  assert.equal(host('A').uploads.conv, two)
  await mobile.draft('A', 'conv', 'same')
  const stalled = gate(),
    started = gate()
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    if (p[2] === 'chat_save_pasted_attachment') {
      started.open()
      await stalled.wait
      return { success: true, path: '/attachments/f' }
    }
    return rpc(...p)
  }
  const result = mobile.send('A', 'conv', 'same', two)
  await started.wait
  await mobile.draft('A', 'conv', 'changed')
  await mobile.draft('A', 'conv', 'same')
  stalled.open()
  await result
  assert.equal(host('A').drafts.conv, 'same')
  assert.equal(host('A').uploads.conv, undefined)
  mobile.stop()
  await start()
  assert.equal(host('A').drafts.conv, 'same')
})

test('optimistic read coalesces double taps and rolls back on failure without changing a sibling host', async (t) => {
  const { start, mobile, host, native } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let count = 0,
    read = false
  const stalled = gate()
  native.rpc = async (...p) => {
    if (p[2] === 'device_notifications')
      return {
        unread: read ? 0 : 1,
        items: [{ id: 'n', conversationId: 'conv', read, createdAt: 1, kind: 'completed' }],
      }
    if (p[2] === 'device_notifications_read') {
      count++
      await stalled.wait
      if (count === 1) throw new Error('offline')
      read = true
      return null
    }
    return rpc(...p)
  }
  await start()
  const both = Promise.allSettled([mobile.markRead('A', 'n'), mobile.markRead('A', 'n')])
  assert.equal(host('A').unread, 0)
  assert.equal(host('A').notices[0].read, true)
  assert.equal(host('B').unread, 1)
  stalled.open()
  assert.ok((await both).every((r) => r.status === 'rejected'))
  assert.equal(count, 1)
  assert.equal(host('A').unread, 1)
  assert.equal(host('A').notices[0].read, false)
  await mobile.markRead('A', 'n')
  await mobile.markRead('A', 'n')
  assert.equal(count, 2)
  assert.equal(host('A').unread, 0)
})

test('receipt lookup coalesces by exact ID and does not touch unrelated unknown deliveries', async (t) => {
  const { start, mobile, host, calls, drop } = environment()
  t.after(() => mobile.stop())
  await start()
  drop()
  await assert.rejects(mobile.send('A', 'conv', 'first'))
  await assert.rejects(mobile.send('A', 'other', 'second'))
  const id = host('A').deliveries[0].id
  await Promise.all([mobile.reconcile('A', id), mobile.reconcile('A', id)])
  assert.deepEqual(
    calls.filter((r) => r.cmd === 'kivio_command_status').map((r) => r.args.commandId),
    [id],
  )
  assert.deepEqual(
    host('A').deliveries.map((d) => d.state),
    ['accepted', 'unknown'],
  )
})

test('an unrendered run start blocks a send and double tapping offline queues only once', async (t) => {
  const { start, mobile, host, frame, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  await mobile.open('B', 'conv')
  frame('A', {
    type: 'chat_protocol',
    event: {
      type: 'run_started',
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'r',
      messageId: 'out',
      seq: 1,
      baseRevision: 2,
      recovery: null,
    },
  })
  await assert.rejects(mobile.send('A', 'conv', 'do not dispatch'), /STALE/)
  mobile.setActive(true, false)
  const result = await Promise.allSettled([mobile.send('B', 'conv', 'one'), mobile.send('B', 'conv', 'one')])
  assert.deepEqual(
    result.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.equal(host('B').deliveries.length, 1)
  assert.equal(host('B').deliveries[0].state, 'queued')
  assert.equal(calls.filter((r) => r.cmd === 'chat_send_message').length, 0)
})

test('a context change during the intent flush pauses the exact unsent message and allows draft recovery', async (t) => {
  const { start, mobile, host, native, frame, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  await mobile.draft('A', 'conv', 'keep me')
  const write = native.write!
  native.write = async (key, value) => {
    await write(key, value)
    if (key === 'mobile.1.A.intent' && value.includes('"sending"')) {
      frame('A', {
        type: 'chat_protocol',
        event: {
          type: 'run_started',
          protocolVersion: 1,
          scope: 'run',
          conversationId: 'conv',
          runId: 'r',
          messageId: 'out',
          seq: 1,
          baseRevision: 2,
          recovery: null,
        },
      })
    }
  }
  await assert.rejects(mobile.send('A', 'conv', 'keep me'), /STALE/)
  const [paused] = host('A').deliveries
  assert.equal(paused.state, 'paused')
  assert.equal(
    calls.some((r) => r.cmd === 'chat_send_message'),
    false,
  )
  await mobile.cancel('A', paused.id, true)
  assert.equal(host('A').drafts.conv, 'keep me')
})

test('late directory snapshots cannot roll back buffered events or the acknowledgement cursor', async (t) => {
  const { start, mobile, host, frame, acks } = environment()
  t.after(() => mobile.stop())
  await start()
  frame('A', {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'patched',
      payload: { title: 'recent' },
    },
  })
  frame('A', initial)
  frame('A', initial)
  assert.equal(host('A').threads[0].title, 'recent')
  assert.equal(acks.at(-1), 11)
  assert.equal(host('B').threads[0].title, '共享')
  await mobile.retry('A')
  assert.equal(host('A').threads[0].title, '共享')
})

test('a delayed child projection cannot resurrect a stale task after a newer cancellation preflight', async (t) => {
  const { start, mobile, host, native } = environment()
  t.after(() => mobile.stop())
  await start()
  const stalled = gate(),
    first = gate()
  const rpc = native.rpc!
  let requests = 0
  native.rpc = async (...parts) => {
    if (parts[2] !== 'chat_get_delegation_projection') return rpc(...parts)
    const old = ++requests === 1
    if (old) {
      first.open()
      await stalled.wait
    }
    return {
      children: [
        {
          taskId: 'root',
          currentTaskId: old ? 'old' : 'new',
          threadId: 'child',
          title: 'Review',
          status: 'running',
        },
      ],
    }
  }
  await mobile.open('A', 'conv')
  await first.wait
  await assert.rejects(mobile.cancelDelegation('A', 'conv', 'old'), /STALE/)
  stalled.open()
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(host('A').chats.conv.subagents[0].currentTaskId, 'new')
})

test('metadata updates preserve the original history cursor until host replay permits paging', async (t) => {
  const { start, mobile, host, native, frame } = environment()
  t.after(() => mobile.stop())
  await start()
  let changed = false
  const rpc = native.rpc!
  const after = { revision: 2, source: 'abcdef' }
  native.rpc = async (...p) => {
    if (p[2] === 'chat_get_conversation_window') return { ...rawChat(), history_start: 1, history_total: 2 }
    if (p[2] === 'chat_sync_state' && changed) {
      assert.deepEqual((p[3].request as { after: unknown }).after, after)
      return {
        protocolVersion: 1,
        conversationRevision: 3,
        missingRunIds: [],
        runs: [],
        historyReplay: {
          after,
          through: { revision: 3, source: 'next' },
          patches: [{ revision: 3, updatedAt: 2, events: [{ type: 'title_updated', title: 'recent' }] }],
        },
      }
    }
    if (p[2] === 'chat_get_conversation_page')
      return {
        success: true,
        revision: 3,
        history_source: 'next',
        start: 0,
        end: 1,
        messages: [{ role: 'user', id: 'old', content: 'old' }],
      }
    return rpc(...p)
  }
  await mobile.open('A', 'conv')
  changed = true
  frame('A', {
    type: 'chat_protocol',
    event: {
      type: 'title_updated',
      protocolVersion: 1,
      scope: 'conversation',
      revision: 3,
      conversationId: 'conv',
      title: 'recent',
    },
  })
  await mobile.older('A', 'conv')
  assert.equal(host('A').chats.conv.title, 'recent')
  assert.deepEqual(
    host('A').chats.conv.messages.map((m) => m.id),
    ['old', 'before'],
  )
})

test('an uncertain or accepted delivery cannot transition back to sending', async () => {
  const journal = new Journal('A', files(), () => {}, randomUUID)
  await journal.load()
  const item = await journal.begin({
    command: 'chat_send_message',
    conversationId: 'conv',
    text: 'text',
    args: { userMessageId: 'msg_' + randomUUID(), content: 'text' },
  })
  const unknown = await journal.transition(item, 'unknown')
  await assert.rejects(journal.transition(unknown, 'sending'), /STALE/)
  await assert.rejects(journal.transition(unknown, 'queued'), /STALE/)
  const accepted = await journal.transition(unknown, 'accepted')
  await assert.rejects(journal.transition(accepted, 'sending'), /STALE/)
  assert.equal(journal.entries[0].state, 'accepted')
})

test('one-time approvals revalidate changed tool provenance and keep details out of the offline cache', async (t) => {
  const { start, mobile, host, pending, native, store } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let serverId = 'original-server',
    confirmed = 0
  pending.push({ kind: 'approval', runId: 'run', interactionId: 'interaction', conversationId: 'conv' })
  native.rpc = async (...p) => {
    if (p[2] === 'chat_sync_state')
      return {
        protocolVersion: 1,
        conversationRevision: 2,
        missingRunIds: [],
        runs: [
          {
            kind: 'snapshot',
            snapshot: {
              protocolVersion: 1,
              runId: 'run',
              conversationId: 'conv',
              messageId: 'message',
              lastSeq: 1,
              baseRevision: 2,
              recovery: null,
              status: 'running',
              content: '',
              reasoning: '',
              segments: [],
              tools: [],
              contextUsage: null,
              subagents: [],
              compaction: null,
              todoState: null,
              planState: null,
              warnings: [],
              statusNote: null,
              terminal: null,
              pendingInteractions: [
                {
                  type: 'tool_approval_requested',
                  interactionId: 'interaction',
                  toolCallId: 'tool-id',
                  name: 'Test',
                  source: 'mcp',
                  serverId,
                  target: 'destination',
                  argumentsPreview: 'preview-only',
                  sensitivity: 'sensitive',
                },
              ],
            },
          },
        ],
      }
    if (p[2] === 'chat_confirm_tool_call') {
      confirmed++
      assert.equal(p[0], 'A')
      assert.deepEqual(p[3], { interactionId: 'interaction', approved: true, always: false })
      pending.length = 0
      return null
    }
    return rpc(...p)
  }
  await start()
  const original = host('A').pending[0]
  assert.equal(original.serverId, 'original-server')
  assert.equal(original.sensitivity, 'sensitive')
  serverId = 'replacement-server'
  await assert.rejects(mobile.answer('A', original, true), /STALE/)
  assert.equal(confirmed, 0)
  const replacement = host('A').pending[0]
  assert.equal(replacement.serverId, 'replacement-server')
  mobile.setActive(false)
  await new Promise<void>((done) => setImmediate(done))
  const cached = store.saved.get('mobile.1.A.cache')!
  assert.ok(cached.includes('interaction'))
  assert.doesNotMatch(cached, /replacement-server|sensitive|preview-only|tool-id|destination/)
  mobile.setActive(true)
  await wait(15)
  await mobile.answer('A', replacement, true)
  assert.equal(confirmed, 1)
})

test('conditional consent persists the exact run and decision and never repeats a lost write', async (t) => {
  const { mobile, start, pending, host, descriptors, native } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.conditionalChatConsent = true
  descriptors.get('B')!.capabilities.conditionalChatConsent = true
  descriptors.get('B')!.scopes = ['access:write']
  pending.push({ conversationId: 'conv', interactionId: 'request', runId: 'turn', kind: 'consent' })
  const rpc = native.rpc!
  const seen: string[] = []
  const lookups: unknown[] = []
  native.rpc = async (...args) => {
    if (args[2] === 'chat_consent_run') {
      assert.equal(args[0], 'A')
      assert.deepEqual(args[3], { conversationId: 'conv', expectedRunId: 'turn', granted: false })
      seen.push(args[4]!)
      throw Error('lost')
    }
    if (args[2] === 'kivio_command_status') {
      assert.equal(args[0], 'A')
      lookups.push(args[3])
      return { success: true }
    }
    return rpc(...args)
  }
  await start()
  await assert.rejects(mobile.answer('B', host('B').pending[0], true), /DENIED/)
  const original = host('A').pending[0]
  await assert.rejects(mobile.answer('A', original, false), /UNKNOWN/)
  await assert.rejects(mobile.answer('A', original, true), /UNKNOWN/)
  const ticket = host('A').deliveries[0]
  assert.equal(ticket.state, 'unknown')
  assert.deepEqual(seen, [ticket.id])
  await mobile.reconcile('A')
  assert.deepEqual(lookups, [
    {
      cmd: 'chat_consent_run',
      commandId: ticket.id,
      args: { conversationId: 'conv', expectedRunId: 'turn', granted: false },
    },
  ])
  assert.equal(host('A').deliveries[0].state, 'accepted')
})

test('stale conditional conflicts are final and stop warnings do not store private diagnostics', async () => {
  const fs = files()
  const j = new Journal('A', fs, () => {}, randomUUID)
  await j.load()
  const write = {
    command: 'chat_stop_run',
    conversationId: 'conv',
    args: { conversationId: 'conv', expectedRunId: 'run' },
  }
  const first = await j.begin(write)
  await assert.rejects(
    submit(j, first, async () => {
      throw Object.assign(Error(), { code: 'STALE_RUN' })
    }),
    /STALE/,
  )
  assert.equal(j.entries[0].state, 'rejected')
  const next = await j.begin(write)
  await submit(j, next, async () => ({ success: true, warning: 'Generation stopped. secret=private' }))
  assert.equal(j.entries[1].state, 'accepted')
  assert.ok(j.entries[1].error)
  assert.ok(![...fs.saved.values()].some((v) => v.includes('private')))
})

test('a lost group post needs the exact four identifiers from the original command lookup', async () => {
  const j = new Journal('A', files(), () => {}, randomUUID)
  await j.load()
  const input = {
    id: 'group',
    postId: 'post',
    botId: 'bot',
    conversationId: 'conv',
    title: 'title',
    body: 'text',
    purpose: 'question',
    members: [],
  }
  const entry = await j.begin({ command: 'bot_group_post', conversationId: 'conv', args: { input } })
  await assert.rejects(
    submit(j, entry, async () => {
      throw Error('lost')
    }),
  )
  const calls: string[] = []
  await assert.rejects(
    submit(
      j,
      j.entries[0],
      async (cmd) => {
        calls.push(cmd)
        if (cmd === 'kivio_command_status') throw Error('not found')
        return { items: [input] }
      },
      true,
    ),
  )
  assert.deepEqual(calls, ['kivio_command_status'])
  const receipt = { id: 'group', postId: 'post', botId: 'bot', conversationId: 'conv' }
  for (const field of Object.keys(receipt)) {
    await assert.rejects(submit(j, j.entries[0], async () => ({ ...receipt, [field]: 'other' }), true))
    assert.equal(j.entries[0].state, 'unknown')
  }
  await submit(j, j.entries[0], async () => receipt, true)
  assert.equal(j.entries[0].state, 'accepted')
})

test('an upgraded journal binds old drafts and receipts to one environment and DPoP subject', async () => {
  const fs = files()
  const original = new Journal('A', fs, () => {}, randomUUID)
  await original.load()
  await original.draft('conv', 'original draft')
  await original.draftUploads('conv', [{ name: 'a.txt', mimeType: 'text/plain', base64: 'YQ==' }])
  await original.begin({
    command: 'chat_stop_run',
    conversationId: 'conv',
    args: { conversationId: 'conv', expectedRunId: 'run' },
  })
  await original.detach()
  const load = (environmentId: string, subjectId: string) => {
    const journal = new Journal('A', fs, () => {}, randomUUID, { environmentId, subjectId })
    return journal.load().then(() => journal)
  }
  assert.equal((await load('e', 'key')).entries[0].state, 'unknown')
  await assert.rejects(load('e', 'other'))
  await assert.rejects(load('other', 'key'))
  assert.equal((await load('e', 'key')).entries[0].state, 'unknown')
})

test('inbox validation rejects stale routing, conflicting environments and unavailable reads', async (t) => {
  const { mobile, native, start, host } = environment()
  t.after(() => mobile.stop())
  const rpc = native.rpc!
  let mode = 'ok'
  native.rpc = async (...args) => {
    if (args[2] !== 'device_notifications') return rpc(...args)
    if (mode === 'offline') throw Error('offline')
    return {
      items: [
        {
          id: 'same',
          conversationId: 'conv',
          runId: 'run',
          kind: 'completed',
          environmentId: mode === 'wrong' ? 'other' : args[0],
          messageId: 'anchor',
        },
      ],
      unread: 1,
      notificationsEnabled: true,
    }
  }
  await start()
  await mobile.refreshInbox('A')
  assert.equal(host('A').notices[0].messageId, 'anchor')
  mode = 'wrong'
  await assert.rejects(mobile.refreshInbox('A'))
  mode = 'offline'
  await assert.rejects(mobile.refreshInbox('A'))
})

test('verified Link and direct routes publish one device, retain their own drafts and never transfer a lost write', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const catalog = await e.native.catalog!()
  for (const h of catalog.hosts) {
    Object.assign(h, { environmentId: 'same-env', hostKeyId: 'same-pin' })
    Object.assign(e.descriptors.get(h.id)!, { environmentId: 'same-env', hostKeyId: 'same-pin' })
  }
  await e.start()
  const view = e.mobile.snapshot
  assert.equal(view().hosts.length, 1)
  assert.equal(view().hosts[0].key, 'A')
  assert.equal(view().routes?.length, 2)
  await e.mobile.draft('A', 'conv', 'link only')
  await e.mobile.draft('B', 'conv', 'direct only')
  e.mobile.selectRoute('B')
  assert.equal(view().hosts[0].drafts.conv, 'direct only')
  e.mobile.selectRoute('A')
  assert.equal(view().hosts[0].drafts.conv, 'link only')
  e.drop()
  await assert.rejects(e.mobile.send('A', 'conv', 'link only'))
  const old = e.generations.get('A')
  e.frame('A', { type: 'disconnected' })
  assert.equal(view().hosts[0].key, 'B')
  assert.equal(view().hosts[0].drafts.conv, 'direct only')
  assert.equal(view().hosts[0].deliveries.length, 0)
  e.frame('A', { ...initial, snapshot: { ...initial.snapshot, projects: [] } }, old)
  assert.equal(view().hosts[0].projects.length, 1)
  await e.mobile.retry('A')
  await wait(25)
  assert.equal(view().routes?.find((h) => h.key === 'A')?.deliveries[0].state, 'accepted')
  assert.equal(e.calls.filter((c) => c.cmd === 'chat_send_message').length, 1)
  assert.ok(e.calls.every((c) => c.cmd !== 'kivio_command_status' || c.key === 'A'))
  e.mobile.stop()
  e.mobile.setActive(true, false)
  await e.start()
  assert.equal(view().hosts.length, 1)
  assert.equal(view().hosts[0].projects.length, 1)
  await e.mobile.logout()
  assert.equal(view().hosts[0].drafts.conv, 'direct only')
  assert.equal(view().routes?.length, 1)
})

test('different host key after reconnect hides the old directory, never writes or resumes a cursor', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  Object.assign(e.descriptors.get('A')!, { hostKeyId: 'original' })
  await e.start()
  await e.mobile.draft('A', 'conv', 'private')
  Object.assign(e.descriptors.get('A')!, { hostKeyId: 'replacement' })
  await e.mobile.retry('A')
  assert.equal(e.host('A').status, 'mismatch')
  assert.equal(e.host('A').projects.length, 0)
  assert.deepEqual(e.host('A').drafts, {})
  await assert.rejects(e.mobile.send('A', 'conv', 'private'))
  assert.equal(e.text.size, 0)
})

test('a second route cannot create a replacement write before the first subject has reconciled', async (t) => {
  const env = environment()
  const { native, descriptors, mobile, calls, start, drop, frame } = env
  t.after(() => mobile.stop())
  const catalog = await native.catalog!()
  for (const h of catalog.hosts) {
    const identity = { environmentId: 'shared', hostKeyId: 'pin', subjectId: 'proof-' + h.id }
    Object.assign(h, identity)
    Object.assign(descriptors.get(h.id)!, identity)
  }
  await start()
  drop()
  const first = mobile.send('A', 'conv', 'original')
  await assert.rejects(mobile.send('B', 'conv', 'original'), /UNKNOWN/)
  await assert.rejects(first, /UNKNOWN/)
  frame('A', { type: 'disconnected' })
  assert.equal(mobile.snapshot().hosts[0].key, 'B')
  await assert.rejects(mobile.send('B', 'conv', 'original'), /UNKNOWN/)
  await mobile.reconcile('B')
  assert.equal(calls.filter((c) => c.cmd === 'kivio_command_status').length, 0)
  assert.deepEqual(
    calls.filter((c) => c.cmd === 'chat_send_message').map((c) => c.key),
    ['A'],
  )
  await mobile.retry('A')
  await wait(20)
  assert.equal(mobile.snapshot().routes?.find((h) => h.key === 'A')?.deliveries[0].state, 'accepted')
  assert.deepEqual(
    calls.filter((c) => c.cmd === 'kivio_command_status').map((c) => c.key),
    ['A'],
  )
})

test('a scope change pauses unsent text even when the new grant is writable', async (t) => {
  const { mobile, host, frame, descriptors, start, calls } = environment()
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')
  frame('A', { type: 'disconnected' })
  await mobile.send('A', 'conv', 'must not cross the grant change')
  descriptors.get('A')!.scopes = ['access:read', 'access:write']
  await mobile.retry('A')
  await wait(35)
  assert.equal(host('A').writable, true)
  assert.equal(host('A').deliveries[0].state, 'paused')
  descriptors.get('A')!.scopes = ['environment:full']
  await mobile.retry('A')
  await wait(20)
  assert.equal(host('A').deliveries[0].state, 'paused')
  assert.equal(
    calls.some((c) => c.cmd === 'chat_send_message'),
    false,
  )
})

test('only a Host-confirmed rejection can resolve an unknown write as rejected', async () => {
  const j = new Journal('A', files(), () => {}, randomUUID)
  await j.load()
  const entry = await j.begin({
    command: 'chat_consent_run',
    conversationId: 'conv',
    args: { conversationId: 'conv', expectedRunId: 'run', granted: false },
  })
  await assert.rejects(
    submit(j, entry, async () => {
      throw Error('lost')
    }),
  )
  await assert.rejects(
    submit(
      j,
      j.entries[0],
      async () => {
        throw Object.assign(Error(), { code: 'REQUEST_REJECTED' })
      },
      true,
    ),
  )
  assert.equal(j.entries[0].state, 'rejected')
})

test('ordinary option receipts survive a lost response while secret or free-text answers never enter the journal', async (t) => {
  const { mobile, native, pending, start, host, store } = environment()
  t.after(() => mobile.stop())
  pending.push({ conversationId: 'conv', interactionId: 'first', runId: 'run', kind: 'input' })
  const rpc = native.rpc!
  let submitted = 0
  native.rpc = async (...p) => {
    if (p[2] === 'chat_submit_user_choice') {
      submitted++
      if (submitted === 1) throw Error('lost')
      return null
    }
    if (p[2] === 'kivio_command_status') return null
    return rpc(...p)
  }
  await start()
  const question = {
    id: 'q',
    prompt: 'pick',
    options: [{ id: 'yes', label: 'Yes', description: null }],
    allowMultiple: false,
    allowCustom: true,
  }
  const shown = { ...host('A').pending[0], questions: [question] }
  const answer = { q: { selectedOptionIds: ['yes'] } }
  await assert.rejects(mobile.answer('A', shown, answer), /UNKNOWN/)
  await assert.rejects(mobile.answer('A', shown, answer), /UNKNOWN/)
  await mobile.reconcile('A')
  assert.equal(host('A').deliveries[0].state, 'accepted')
  assert.equal(submitted, 1)
  await mobile.answer(
    'A',
    { ...shown, questions: [{ ...question, isSecret: true }] },
    { q: { customText: 'sensitive-input' } },
  )
  await mobile.answer('A', shown, { q: { customText: 'custom-answer' } })
  assert.equal(host('A').deliveries.length, 1)
  assert.equal(submitted, 3)
  assert.ok([...store.saved.values()].every((v) => !/sensitive-input|custom-answer/.test(v)))
})

test('session reconnect honors server Retry-After hints and decode maps all transport error codes', async (t) => {
  assert.equal(retryAfterSeconds(new TransportError('RATE_LIMITED', 429, 12)), 12)
  assert.equal(retryAfterSeconds(new TransportError('RATE_LIMITED', 429, 999)), 300)
  assert.equal(retryAfterSeconds(new TransportError('NETWORK', 503)), undefined)
  assert.match(reason(new TransportError('RATE_LIMITED', 429, 15)), /15/)
  assert.match(reason(new TransportError('PROXY_AUTH', 407)), /代理认证/)
  assert.match(reason(new TransportError('CLOCK', 401)), /时间/)
  assert.match(reason(new TransportError('TOO_LARGE', 413)), /过大/)
  assert.match(reason(new TransportError('CONFLICT', 409)), /冲突/)
  assert.match(reason(new TransportError('STALE_RUN', 409)), /结束|有效/)
  assert.match(reason(new TransportError('REQUEST_REJECTED', 400)), /拒绝/)

  const { mobile, native, host } = environment()
  t.after(() => mobile.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const originalConnect = native.connect!
  let attempts = 0
  native.connect = async (id, gen) => {
    if (id === 'A' && ++attempts === 1) {
      throw new TransportError('RATE_LIMITED', 429, 12)
    }
    return originalConnect(id, gen)
  }
  await mobile.start()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.equal(host('A').status, 'offline')
  assert.equal(attempts, 1)
  // Standard first backoff would have been <= 1s, but Retry-After: 12 must hold off until 12s.
  t.mock.timers.tick(11_000)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.equal(attempts, 1)
  t.mock.timers.tick(1_500)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.equal(attempts, 2)
})

test('attachment uploads route supported pasted image MIME types to chat_save_pasted_image and SVG/AVIF/files to chat_save_pasted_attachment', async (t) => {
  const { mobile, native, descriptors, start } = environment()
  t.after(() => mobile.stop())
  descriptors.get('A')!.capabilities.attachmentUploads = true
  const routed: { cmd: string; name: string; mimeType?: string }[] = []
  const rpc = native.rpc!
  native.rpc = async (...p) => {
    const [, , cmd, args] = p
    if (cmd === 'chat_save_pasted_image' || cmd === 'chat_save_pasted_attachment') {
      routed.push({
        cmd,
        name: String(args?.name),
        mimeType: typeof args?.mimeType === 'string' ? args.mimeType : undefined,
      })
      return { success: true, path: '/attachments/' + String(args?.name) }
    }
    return rpc(...p)
  }
  await start()
  await mobile.open('A', 'conv')
  await mobile.send('A', 'conv', 'mixed attachments', [
    { name: 'photo.jpg', mimeType: 'image/jpeg', base64: 'YQ==' },
    { name: 'iphone.heic', mimeType: 'image/heic', base64: 'Yg==' },
    { name: 'vector.svg', mimeType: 'image/svg+xml', base64: 'Yw==' },
    { name: 'modern.avif', mimeType: 'image/avif', base64: 'ZA==' },
    { name: 'notes.pdf', mimeType: 'application/pdf', base64: 'ZQ==' },
  ])
  assert.deepEqual(routed, [
    { cmd: 'chat_save_pasted_image', name: 'photo.jpg', mimeType: 'image/jpeg' },
    { cmd: 'chat_save_pasted_image', name: 'iphone.heic', mimeType: 'image/heic' },
    { cmd: 'chat_save_pasted_attachment', name: 'vector.svg', mimeType: undefined },
    { cmd: 'chat_save_pasted_attachment', name: 'modern.avif', mimeType: undefined },
    { cmd: 'chat_save_pasted_attachment', name: 'notes.pdf', mimeType: undefined },
  ])
})

test('the phone sends a named desktop conversation request through its authenticated session only', async () => {
  const { decideComputer, dispatchComputer } = await import('../ui/phoneRemote')
  const { mobile, start, calls } = environment(4)
  try {
    await start()
    const hosts = mobile.snapshot().hosts
    const decision = { tool:'computer', entity:'thread', target:'共享', objective:'运行测试', delivery:'inspect' } as const
    const ambiguous = decideComputer(hosts, { ...decision, prompt:'让电脑上的共享会话，运行测试' })
    assert.equal(ambiguous?.direct, false)
    assert.equal(ambiguous?.matches.length, 2)
    const prompt = '让电脑 B 上的共享会话，运行测试'
    const request = decideComputer(hosts, { ...decision, machine:'B', prompt })!
    assert.equal(request.direct, true)
    await dispatchComputer(mobile, request.matches[0], request.text)
    const writes = calls.filter((c) => c.cmd === 'chat_send_message')
    assert.deepEqual(writes.map((c) => [c.key, c.args.conversationId, c.args.content]), [['B', 'conv', prompt]])
  } finally {
    mobile.stop()
  }
})

test('a phone handoff never enters the ordinary offline composer queue', async (t) => {
  const { decideComputer, dispatchComputer, dispatchOutcome } = await import('../ui/phoneRemote')
  const { mobile, start, host, calls } = environment(4)
  t.after(() => mobile.stop())
  await start()
  const request = decideComputer([host('A')], { tool: 'computer', entity: 'thread', target: '共享', prompt: '共享' })!
  const api = {
    ...mobile,
    send(...args: Parameters<typeof mobile.send>) {
      mobile.setActive(true, false)
      assert.equal(host('A').canQueue, true)
      return mobile.send(...args)
    },
  }
  await assert.rejects(dispatchComputer(api, request.matches[0], 'test'), e => dispatchOutcome(e) === 'changed')
  assert.deepEqual(host('A').deliveries, [])
  assert.equal(calls.filter(c => c.cmd === 'chat_send_message').length, 0)
  await mobile.send('A', 'conv', 'manual')
  assert.equal(host('A').deliveries[0].state, 'queued')
})

test('a phone handoff rechecks the source after intent persistence and before any desktop write', async () => {
  const { decideComputer, dispatchComputer } = await import('../ui/phoneRemote')
  for (const entity of ['thread', 'project'] as const) {
    const { mobile, start, host, native, calls } = environment(4)
    let current = true
    const write = native.write!
    native.write = async (key, value) => {
      await write(key, value)
      if (key === 'mobile.1.A.intent' && value.includes('"sending"')) current = false
    }
    try {
      await start()
      const target = entity === 'thread' ? '共享' : '项目'
      const request = decideComputer([host('A')], { tool: 'computer', entity, target, prompt: target })!
      const api = { ...mobile, agents: async () => [{ id: 'builtin', name: 'Kivio', models: [] }] }
      await assert.rejects(dispatchComputer(api, request.matches[0], 'test', () => current), /SOURCE_CHANGED/)
      assert.equal(host('A').deliveries[0].state, 'paused')
      assert.equal(calls.some(c => ['chat_send_message', 'chat_create_conversation'].includes(c.cmd)), false)
    } finally {
      mobile.stop()
    }
  }
})

test('phone handoffs require the matching user message and distinguish execution failure from rejection', async () => {
  const { decideComputer, dispatchComputer, dispatchOutcome } = await import('../ui/phoneRemote')
  for (const sensitive of [false, true]) {
    for (const result of ['ok', 'wrong-id', 'wrong-chat', 'assistant', 'missing', 'failed', 'rejected', 'lost', 'STALE_RUN', 'STALE']) {
      const { mobile, start, host, native, store } = environment(4)
      const rpc = native.rpc!
      let writes = 0
      native.rpc = async (...args) => {
        if (args[2] !== 'chat_send_message') return rpc(...args)
        writes++
        if (result === 'lost') throw Error('network')
        if (result === 'STALE_RUN' || result === 'STALE') throw Object.assign(Error(), { code: result })
        if (result === 'rejected') return { success: false }
        const message = {
          id: result === 'wrong-id' ? 'earlier' : args[3].userMessageId,
          role: result === 'assistant' ? 'assistant' : 'user',
        }
        return {
          success: result !== 'failed',
          conversation: {
            id: result === 'wrong-chat' ? 'other' : args[3].conversationId,
            messages: result === 'missing' ? [] : [message],
          },
        }
      }
      try {
        await start()
        const request = decideComputer([host('A')], { tool: 'computer', entity: 'thread', target: '共享', prompt: '共享' })!
        const text = sensitive ? 'https://example.invalid/?private=ephemeral' : 'test'
        const dispatch = dispatchComputer(mobile, request.matches[0], text)
        if (result === 'ok') assert.equal((await dispatch).conversationId, 'conv')
        else {
          const expected = result === 'failed' ? 'failed' :
            result === 'rejected' || result === 'STALE_RUN' ? 'changed' : 'unknown'
          await assert.rejects(dispatch, error => dispatchOutcome(error) === expected, result)
          if (!sensitive && result === 'STALE_RUN') assert.equal(host('A').deliveries[0].state, 'rejected')
        }
        assert.equal(writes, 1)
        if (sensitive) {
          assert.deepEqual(host('A').deliveries, [])
          assert.ok(![...store.saved.values()].some(value => value.includes('ephemeral')))
        } else if (result === 'failed') {
          assert.equal(host('A').deliveries[0].state, 'accepted')
          assert.match(host('A').deliveries[0].error!, /执行失败/)
        }
      } finally {
        mobile.stop()
      }
    }
  }
})

test('applyDirectory reconciles waiting statuses, demotes omitted olderSettled running threads, and handles subagent/archived patches', () => {
  const snap1 = applyDirectory(undefined, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 20,
      sets: [],
      projects: [
        { id: 'same', name: '主项目', root_path: '/repo' },
        { id: 'gone', name: '旧项目', root_path: '/old' },
      ],
      bots: [],
      threads: [
        { id: 'wait_old', title: '审批中', projectId: 'same', createdAt: 1, updatedAt: 5, status: 'waiting_for_approval' },
        { id: 'snake_run', title: '运行中', projectId: 'same', createdAt: 1, updatedAt: 4, is_running: true },
        { id: 'zombie_old', title: '已结束老会话', projectId: 'same', createdAt: 1, updatedAt: 3, isRunning: true },
        { id: 'to_archive', title: '待归档会话', projectId: 'same', createdAt: 1, updatedAt: 2, isRunning: true },
        { id: 'orphan_proj', title: '已删项目会话', projectId: 'gone', createdAt: 1, updatedAt: 1, isRunning: false },
        { id: 'sub_child', title: '子代理', projectId: 'same', parentConversationId: 'wait_old', createdAt: 1, updatedAt: 6, isRunning: true },
      ],
      archivedThreads: [
        { id: 'arch_1', title: '历史归档', projectId: 'same', createdAt: 1, updatedAt: 1, archived: true },
      ],
    },
  })

  assert.equal(snap1.threads.find((t) => t.id === 'wait_old')?.status, 'running')
  assert.equal(snap1.threads.find((t) => t.id === 'snake_run')?.status, 'running')
  assert.equal(snap1.threads.find((t) => t.id === 'sub_child'), undefined)

  // Subagent and archived patches advance sequence without throwing missingPatchTarget
  const patchedSub = applyDirectory(snap1, {
    type: 'shell_event',
    event: {
      sequence: 21,
      aggregateKind: 'conversation',
      aggregateId: 'sub_child',
      eventType: 'patched',
      payload: { title: '子代理进度更新', is_running: false },
    },
  })
  assert.equal(patchedSub.sequence, 21)
  assert.equal(patchedSub.threads.find((t) => t.id === 'sub_child'), undefined)

  const patchedArch = applyDirectory(patchedSub, {
    type: 'shell_event',
    event: {
      sequence: 22,
      aggregateKind: 'conversation',
      aggregateId: 'arch_1',
      eventType: 'patched',
      payload: { title: '归档改名' },
    },
  })
  assert.equal(patchedArch.sequence, 22)
  assert.equal(patchedArch.threads.find((t) => t.id === 'arch_1'), undefined)

  // Trimmed snapshot omitting olderSettled threads must demote zombie_old to idle and drop archived / deleted-project rows
  const trimmed = applyDirectory(patchedArch, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 30,
      sets: [],
      projects: [{ id: 'same', name: '主项目', root_path: '/repo' }],
      bots: [],
      threads: [
        { id: 'snake_run', title: '运行中', projectId: 'same', createdAt: 1, updatedAt: 10, status: 'running', waitKind: 'consent' },
      ],
      archivedThreads: [
        { id: 'arch_1', title: '归档改名', projectId: 'same', createdAt: 1, updatedAt: 1, archived: true },
        { id: 'to_archive', title: '待归档会话', projectId: 'same', createdAt: 1, updatedAt: 9, archived: true },
      ],
      olderSettled: { counts: [{ count: 2 }] },
    },
  })

  assert.equal(trimmed.threads.find((t) => t.id === 'snake_run')?.status, 'running')
  assert.equal(trimmed.threads.find((t) => t.id === 'zombie_old')?.status, 'idle')
  assert.equal(trimmed.threads.find((t) => t.id === 'wait_old')?.status, 'idle')
  assert.equal(trimmed.threads.find((t) => t.id === 'to_archive'), undefined)
  assert.equal(trimmed.threads.find((t) => t.id === 'orphan_proj'), undefined)
})

test('cold cache restore and flushCache strip transient runId and streaming flags so offline chats never freeze', async (t) => {
  const env = environment(2)
  const { mobile, start, host, frame, store, failures } = env
  t.after(() => mobile.stop())
  await start()
  await mobile.open('A', 'conv')

  frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_live',
      messageId: 'm_stream',
      seq: 1,
      baseRevision: 2,
      type: 'run_started',
      recovery: null,
    },
  })
  frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_live',
      messageId: 'm_stream',
      seq: 2,
      baseRevision: 2,
      type: 'text_delta',
      delta: 'Streaming partial...',
      segment: null,
    },
  })
  await wait(60)
  assert.equal(host('A').chats.conv.runId, 'run_live')
  assert.equal(host('A').chats.conv.messages.at(-1)?.streaming, true)

  mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const savedAfterFlush = JSON.parse(store.saved.get('mobile.1.A.cache')!)
  assert.equal(savedAfterFlush.chats.conv.runId, undefined)
  assert.equal(savedAfterFlush.chats.conv.messages.at(-1)?.streaming, undefined)

  // Simulate upgrading from a pre-existing 1.0.11 cache that had persisted runId + streaming: true on disk
  savedAfterFlush.chats.conv.runId = 'legacy_frozen_run'
  savedAfterFlush.chats.conv.messages.at(-1).streaming = true
  store.saved.set('mobile.1.A.cache', JSON.stringify(savedAfterFlush))

  mobile.stop()
  failures.add('A')
  await start()
  assert.equal(host('A').status, 'offline')
  assert.equal(host('A').chats.conv.runId, undefined)
  assert.equal(host('A').chats.conv.messages.every((m) => !m.streaming), true)

  // Reconnect once to establish priorWrite, drop connection while background chat was cached, and queue offline
  failures.delete('A')
  await mobile.retry('A')
  assert.equal(host('A').status, 'online')
  frame('A', { type: 'disconnected' })
  assert.equal(host('A').status, 'offline')
  await mobile.send('A', 'conv', 'offline queued message')
  assert.equal(host('A').deliveries.at(-1)?.state, 'queued')
})

test('session_consent_resolved, chat-protocol-channel-reset, resync shell buffering, and directory-chat run reconciliation', async (t) => {
  const { mobile, host, frame, native, pending } = environment()
  t.after(() => mobile.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  pending.push({ conversationId: 'conv', interactionId: 'consent_1', runId: 'run_c', kind: 'consent' })

  const makeSnapshot = (
    runId: string,
    messageId: string,
    lastSeq: number,
    content: string,
    pendingInteractions: Record<string, unknown>[] = [],
  ) => ({
    protocolVersion: 1,
    conversationId: 'conv',
    runId,
    messageId,
    lastSeq,
    baseRevision: 2,
    recovery: null,
    status: 'running',
    content,
    reasoning: '',
    segments: [],
    tools: [],
    contextUsage: null,
    subagents: [],
    compaction: null,
    todoState: null,
    planState: null,
    pendingInteractions,
    warnings: [],
    statusNote: null,
    terminal: null,
  })

  let activeRunSnapshot: Record<string, unknown> | null = makeSnapshot(
    'run_c',
    'm_c',
    1,
    'Waiting consent',
    [{ type: 'session_consent_requested' }],
  )
  const baseRpc = native.rpc!
  native.rpc = async (...p) => {
    if (p[0] === 'A' && p[2] === 'chat_sync_state') {
      return {
        protocolVersion: 1,
        runs: activeRunSnapshot ? [{ kind: 'snapshot', snapshot: activeRunSnapshot }] : [],
        conversationRevision: 2,
        missingRunIds: [],
      }
    }
    return baseRpc(...p)
  }

  await mobile.start()
  await advance(0)
  await mobile.open('A', 'conv')
  assert.equal(host('A').chats.conv.runId, 'run_c')
  assert.equal(host('A').pending.length, 1)

  // 1. session_consent_resolved validates against compiled AJV schema, advances seq, and refreshes inbox
  pending.length = 0
  frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_c',
      messageId: 'm_c',
      seq: 2,
      baseRevision: 2,
      type: 'session_consent_resolved',
    },
  })
  await advance(80)
  assert.equal(host('A').pending.length, 0)

  // 2. Missed WS run_completed is healed when shell directory transitions conv to idle
  activeRunSnapshot = null
  frame('A', {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'patched',
      payload: { status: 'idle', is_running: false },
    },
  })
  // Each callback schedules the next timer relative to when it runs.
  await advance(12) // directory batch
  await advance(250) // reconcile the active run
  await advance(120) // forced reload
  assert.equal(host('A').chats.conv.runId, undefined)

  // 3. chat-protocol-channel-reset reloads focused chat and catches up active run
  activeRunSnapshot = makeSnapshot('run_after_lag', 'm_lag', 3, 'Recovered after WS lag')
  frame('A', { type: 'tauri_event', event: 'chat-protocol-channel-reset', payload: null })
  await advance(120)
  assert.equal(host('A').chats.conv.runId, 'run_after_lag')

  // 4. resync() buffers live shell_event arriving while HTTP shell snapshot is in flight
  const shellHold = gate()
  const subscribeResumes: (number | undefined)[] = []
  native.shell = async (k) => {
    if (k === 'A') await shellHold.wait
    return {
      type: 'shell_snapshot',
      snapshot: {
        ...initial.snapshot,
        snapshotSequence: 40,
        threads: [{ ...initial.snapshot.threads[0], isRunning: false }],
      },
    }
  }
  native.subscribe = async (k, _g, resumeFrom) => {
    if (k === 'A') subscribeResumes.push(resumeFrom)
  }

  const refreshing = mobile.loadAll('A')
  await advance(0)
  frame('A', {
    type: 'shell_event',
    event: {
      sequence: 41,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'patched',
      payload: { status: 'running', is_running: true },
    },
  })
  shellHold.open()
  await refreshing
  assert.equal(host('A').threads[0]?.status, 'running')
  assert.equal(subscribeResumes.at(-1), 41)
})

test('logical device route failover, activeRouteFor handoff, and 60s flap cooldown prevent oscillation', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const catalog = await e.native.catalog!()
  for (const h of catalog.hosts) {
    Object.assign(h, { environmentId: 'same-env', hostKeyId: 'same-pin' })
    Object.assign(e.descriptors.get(h.id)!, { environmentId: 'same-env', hostKeyId: 'same-pin' })
  }
  await e.start()
  const snap1 = e.mobile.snapshot()
  assert.equal(snap1.hosts[0]?.key, 'A')
  assert.equal(activeRouteFor(snap1, 'A')?.key, 'A')
  assert.equal(activeRouteFor(snap1, 'B')?.key, 'B')

  // User prefers B explicitly
  e.mobile.selectRoute('B')
  assert.equal(e.mobile.snapshot().hosts[0]?.key, 'B')

  // B drops while A is online -> fails over to A immediately, activeRouteFor('B') hands off to A,
  // while exactOnly keeps 'B' for route-specific inspection.
  e.frame('B', { type: 'disconnected' })
  const snapAfterDrop = e.mobile.snapshot()
  assert.equal(snapAfterDrop.hosts[0]?.key, 'A')
  assert.equal(activeRouteFor(snapAfterDrop, 'B')?.key, 'A')
  assert.equal(activeRouteFor(snapAfterDrop, 'B', true)?.key, 'B')

  // B reconnects within the 60s flap cooldown -> must NOT preempt stable route A
  await e.mobile.retry('B')
  await wait(20)
  const snapAfterFlapReconnect = e.mobile.snapshot()
  assert.equal(snapAfterFlapReconnect.routes?.find((r) => r.key === 'B')?.status, 'online')
  assert.equal(snapAfterFlapReconnect.hosts[0]?.key, 'A')

  // After 60s cooldown expires, preferred route B wins tie cleanly in devices()
  const routesNow = snapAfterFlapReconnect.routes!
  const devId = deviceIdentityKey(routesNow[0]!)
  const cooled = devices(routesNow, snapAfterFlapReconnect.hosts, {
    preferredByDevice: new Map([[devId, 'B']]),
    flapCooldownUntilByRoute: new Map([['B', Date.now() - 1]]),
    now: Date.now(),
  })
  assert.equal(cooled[0]?.key, 'B')
})

test('unnegotiated view reports cannot close legacy Link or direct sockets on focus, blur or resume', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const reports: string[] = []
  for (const d of e.descriptors.values()) {
    d.serverVersion = '4.0.9'
    d.workspaceWatch = true
    Object.assign(d.capabilities, { nativePushRelay: 1, mobilePushLeaseSeconds: 3600, connectionProbe: true })
  }
  // This build already accepts other optional frames but closes on report_view.
  e.native.reportView = async (key, generation) => {
    reports.push(key)
    e.frame(key, { type: 'disconnected' }, generation)
  }
  await e.start()
  for (const key of ['A', 'B']) {
    const g = e.generations.get(key)
    e.mobile.setViewing?.(key, 'conv')
    assert.equal(e.host(key).status, 'online')
    await e.mobile.open(key, 'conv')
    assert.equal(e.host(key).chats.conv.messages[0]?.content, 'First')
    assert.equal(e.calls.find(c => c.key === key && c.cmd === 'chat_get_conversation_window')?.args.markViewed, true)
    e.mobile.setViewing?.(key, null)
    e.mobile.setViewing?.(key, 'conv')
    assert.equal(e.generations.get(key), g)
  }
  e.mobile.setActive(false, true)
  e.mobile.setActive(true, true)
  await wait(30)
  for (const key of ['A', 'B']) {
    assert.equal(e.host(key).status, 'online')
    await e.mobile.open(key, 'conv')
    assert.equal(e.host(key).chats.conv.messages.length, 1)
  }
  assert.deepEqual(reports, [])
})

test('legacy windows acknowledge only terminal notices on that computer and roll back failed receipts', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const rpc = e.native.rpc!
  const ack: string[][] = []
  const items = ['completed', 'failed', 'interrupted', 'approval', 'question', 'completed'].map((kind, i) =>
    ({ id: 'n' + i, createdAt: 10 + i, kind, conversationId: i === 5 ? 'other' : 'conv', read: false }))
  const remote = new Set<string>()
  const first = gate()
  e.native.rpc = async (...p) => {
    const [key, , cmd, args, commandId] = p
    if (cmd === 'device_notifications') {
      const feed = items.map(n => ({ ...n, read: key === 'A' && remote.has(n.id) }))
      return { unread: feed.filter(n => !n.read).length, items: feed }
    }
    if (cmd === 'device_notifications_read') {
      assert.ok(commandId)
      assert.equal(key, 'A')
      const ids = args.ids as string[]
      ack.push(ids)
      if (ack.length === 1) {
        await first.wait
        throw new Error('offline')
      }
      ids.forEach(id => remote.add(id))
      return null
    }
    return rpc(...p)
  }
  await e.start()
  e.mobile.prefetch('A', 'conv')
  await wait(10)
  assert.equal(ack.length, 0)
  e.mobile.setViewing?.('A', 'conv')
  await e.mobile.open('A', 'conv')
  assert.deepEqual(ack, [['n0', 'n1', 'n2']])
  assert.equal(e.host('A').unread, 3)
  assert.equal(e.host('B').unread, 6)
  first.open()
  await wait(10)
  assert.equal(e.host('A').unread, 6)
  await e.mobile.open('A', 'conv')
  await wait(10)
  await e.mobile.refreshInbox('A')
  assert.deepEqual([...remote], ['n0', 'n1', 'n2'])
  assert.deepEqual(e.host('A').notices.filter(n => !n.read).map(n => n.id), ['n3', 'n4', 'n5'])
  assert.equal(e.host('B').unread, 6)
  assert.ok(!e.calls.some(c => c.cmd === 'chat_mark_conversation_viewed'))
  assert.equal(e.calls.filter(c => c.cmd === 'chat_get_conversation_window').length, 1)
})

test('legacy windows reconcile a late inbox once per visible window, including stale responses', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const rpc = e.native.rpc!
  const ack: string[][] = []
  let pending = ''
  e.native.rpc = async (...p) => {
    const [key, , cmd, args] = p
    if (key === 'A' && cmd === 'device_notifications') {
      // A stale replica keeps returning the very same unread id after ack.
      const item = { id: pending, createdAt: 12, kind: 'completed', conversationId: 'conv', read: false }
      return pending ? { items: [item, { ...item, id: 'interactive', interactionId: 'request' }], unread: 2 }
        : { items: [], unread: 0 }
    }
    if (cmd === 'device_notifications_read') {
      assert.equal(key, 'A')
      ack.push(args.ids as string[])
      return null
    }
    return rpc(...p)
  }
  await e.start()
  e.mobile.setViewing?.('A', 'conv')
  pending = 'focus-only'
  await e.mobile.refreshInbox('A')
  assert.deepEqual(ack, [])
  pending = ''
  await e.mobile.refreshInbox('A')
  await e.mobile.open('A', 'conv')
  pending = 'late'
  await e.mobile.refreshInbox('A')
  await wait(10)
  await e.mobile.refreshInbox('A')
  assert.deepEqual(ack, [['late']])
  e.mobile.setViewing?.('A', null)
  pending = 'blurred'
  await e.mobile.refreshInbox('A')
  e.mobile.setViewing?.('A', 'conv')
  await e.mobile.refreshInbox('A')
  assert.deepEqual(ack, [['late']])
})

test('legacy windows opened during a background reload require a successful focused open', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const started = gate(), released = gate()
  const rpc = e.native.rpc!
  let count = 0, late = false
  e.native.rpc = async (...args) => {
    if (args[0] === 'A') {
      switch (args[2]) {
        case 'chat_steer_message': return true
        case 'chat_get_conversation_window':
          started.open()
          await released.wait
          break
        case 'device_notifications':
          return late && !count ? { items: [
            { id: 'notice', conversationId: 'conv', kind: 'completed', read: false, createdAt: 101 },
          ], unread: 1 } : { items: [], unread: 0 }
        case 'device_notifications_read':
          count++
          return null
      }
    }
    return rpc(...args)
  }
  await e.start()
  await e.mobile.steer!('A', 'conv', 'test')
  await started.wait
  e.mobile.setViewing?.('A', 'conv')
  const focused = e.mobile.open('A', 'conv')
  released.open()
  await focused
  late = true
  await e.mobile.refreshInbox('A')
  await wait(15)
  assert.equal(count, 1)
  assert.equal(e.calls.filter(c => c.cmd === 'chat_get_conversation_window').length, 1)
})

test('viewing lease support is scoped to the current connection', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const reports: (string | null)[] = []
  e.native.reportView = async (_key, _g, cid) => { reports.push(cid) }
  const d = e.descriptors.get('A')!
  d.capabilities.reportView = true
  await e.start()
  e.mobile.setViewing?.('A', 'conv')
  e.mobile.setActive(false, true)
  assert.deepEqual(reports, ['conv', null])
  d.capabilities.reportView = 'true'
  e.mobile.setActive(true, true)
  await wait(30)
  e.mobile.setViewing?.('A', null)
  assert.deepEqual(reports, ['conv', null])
})

test('viewing leases, markViewed read convergence, and native push notice reconciliation stay aligned', async (t) => {
  const e = environment()
  e.descriptors.get('A')!.capabilities.reportView = true
  t.after(() => e.mobile.stop())
  const viewReports: { id: string; cid: string | null }[] = []
  const syncedPushes: { id: string; unread: string[] }[] = []
  e.native.reportView = async (id, _g, cid) => {
    viewReports.push({ id, cid })
  }
  e.native.syncPushNotices = async (id, unread) => {
    syncedPushes.push({ id, unread })
  }
  let markedViewedRpc = 0
  const baseRpc = e.native.rpc!
  let notifications = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      environmentId: 'A',
      conversationId: 'conv',
      kind: 'completed',
      read: false,
      createdAt: 100,
      title: 'Done',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      environmentId: 'A',
      conversationId: 'conv',
      kind: 'approval',
      interactionId: 'int-1',
      runId: 'run-1',
      read: false,
      createdAt: 101,
      title: 'Approve tool',
    },
  ]
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    if (cmd === 'device_notifications' && key === 'A') {
      const unread = notifications.filter((n) => !n.read).length
      return { items: notifications, unread, notificationsEnabled: true }
    }
    if (cmd === 'chat_mark_conversation_viewed') {
      markedViewedRpc += 1
      notifications = notifications.map((n) => (n.kind === 'completed' || n.kind === 'failed' ? { ...n, read: true } : n))
      return null
    }
    if (cmd === 'chat_get_conversation_window' && args.markViewed === true) {
      notifications = notifications.map((n) => (n.kind === 'completed' || n.kind === 'failed' ? { ...n, read: true } : n))
    }
    return baseRpc!(key, g, cmd, args, commandId)
  }

  await e.start()
  await wait(30)
  // Both notifications initially unread -> syncPushNotices keeps both
  assert.deepEqual(syncedPushes.filter((s) => s.id === 'A').at(-1)?.unread.sort(), [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  ])

  // Focusing conversation reports active viewing lease and passes markViewed: true on initial window open
  e.mobile.setViewing?.('A', 'conv')
  assert.deepEqual(viewReports.at(-1), { id: 'A', cid: 'conv' })
  await e.mobile.open('A', 'conv')
  const winCall = e.calls.filter((c) => c.key === 'A' && c.cmd === 'chat_get_conversation_window').at(-1)
  assert.equal(winCall?.args.markViewed, true)

  // Terminal completed notice marked read optimistically while interactive approval notice remains unread!
  const noticesAfterOpen = e.host('A').notices
  assert.equal(noticesAfterOpen.find((n) => n.id === '11111111-1111-4111-8111-111111111111')?.read, true)
  assert.equal(noticesAfterOpen.find((n) => n.id === '22222222-2222-4222-8222-222222222222')?.read, false)
  assert.deepEqual(syncedPushes.filter((s) => s.id === 'A').at(-1)?.unread, ['22222222-2222-4222-8222-222222222222'])

  // Re-opening an already-cached window when a new terminal notice arrives calls chat_mark_conversation_viewed
  notifications.push({
    id: '33333333-3333-4333-8333-333333333333',
    environmentId: 'A',
    conversationId: 'conv',
    kind: 'failed',
    read: false,
    createdAt: 105,
    title: 'Failed',
  })
  await e.mobile.refreshInbox('A')
  assert.equal(e.host('A').notices.find((n) => n.id === '33333333-3333-4333-8333-333333333333')?.read, false)
  await e.mobile.open('A', 'conv')
  await wait(20)
  assert.equal(markedViewedRpc, 1)
  assert.equal(e.host('A').notices.find((n) => n.id === '33333333-3333-4333-8333-333333333333')?.read, true)

  // Backgrounding app releases viewing lease immediately before socket teardown
  e.mobile.setActive(false, true)
  assert.deepEqual(viewReports.at(-1), { id: 'A', cid: null })
})

test('applyDirectory prevents archived or deleted resurrection across scoped olderSettled groups and 25-row cutoffs', () => {
  const mkSettled = (idx: number, projectId: string, updatedAt: number) => ({
    id: `${projectId}_t_${idx}`,
    title: `Thread ${idx}`,
    projectId,
    createdAt: 1,
    updatedAt,
    isRunning: false,
  })
  const baseThreads = [
    ...Array.from({ length: 26 }, (_, i) => mkSettled(i + 1, 'p_trimmed', 100 + i)), // updatedAt 100..125
    mkSettled(99, 'p_trimmed', 200), // Newer thread archived/deleted offline
    mkSettled(1, 'p_untrimmed', 50), // Thread in an untrimmed project archived/deleted offline
  ]
  const base = applyDirectory(undefined, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 10,
      sets: [],
      projects: [
        { id: 'p_trimmed', name: 'Trimmed', root_path: '/a' },
        { id: 'p_untrimmed', name: 'Untrimmed', root_path: '/b' },
      ],
      bots: [],
      threads: baseThreads,
    },
  })
  assert.equal(base.threads.length, 28)

  // Reconnect trimmed snapshot: p_trimmed keeps 25 rows (101..125), omits 1 older row (100),
  // and p_trimmed_t_99 (updatedAt 200) + p_untrimmed_t_1 were archived/deleted offline.
  const next = applyDirectory(base, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 30,
      sets: [],
      projects: [
        { id: 'p_trimmed', name: 'Trimmed', root_path: '/a' },
        { id: 'p_untrimmed', name: 'Untrimmed', root_path: '/b' },
      ],
      bots: [],
      threads: Array.from({ length: 25 }, (_, i) => mkSettled(i + 2, 'p_trimmed', 101 + i)),
      archivedThreads: [],
      olderSettled: {
        before: 101,
        counts: [{ groupKey: 'project:p_trimmed', projectId: 'p_trimmed', count: 1 }],
      },
    },
  })
  const ids = new Set(next.threads.map((t) => t.id))
  assert.equal(ids.has('p_trimmed_t_1'), true, 'genuinely older settled row below cutoff is retained')
  assert.equal(ids.has('p_trimmed_t_99'), false, 'newer missing row above 25-row cutoff must not resurrect')
  assert.equal(ids.has('p_untrimmed_t_1'), false, 'missing row in untrimmed project must not resurrect')
})

test('idle conversation_updated reloads window, conversation.deleted evicts chat, pin patch refreshes order, and bot peer events bump collaborationSeq', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  let pinOrder: { id: string; row: number }[] = [
    { id: 'conv', row: 0 },
    { id: 'conv2', row: 1 },
  ]
  let bodyContent = 'First'
  let bodyRevision = 2
  const baseRpc = e.native.rpc!
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    if (cmd === 'chat_get_conversation_pins') {
      return { pins: { same: pinOrder } }
    }
    if (cmd === 'chat_get_conversation_window' && args.conversationId === 'conv') {
      return {
        success: true,
        history_source: 'abcdef',
        history_total: 1,
        history_start: 0,
        conversation: {
          id: 'conv',
          revision: bodyRevision,
          title: 'shared',
          agent_runtime: { kind: 'builtin' },
          messages: [{ id: 'before', content: bodyContent, role: 'user', timestamp: 1 }],
        },
      }
    }
    if (cmd === 'chat_sync_state' && (args.request as { conversationId?: string })?.conversationId === 'conv') {
      return {
        protocolVersion: 1,
        runs: [],
        conversationRevision: bodyRevision,
        missingRunIds: [],
      }
    }
    return baseRpc!(key, g, cmd, args, commandId)
  }

  // Directory batching schedules a second timer for pin refresh. Advance
  // each phase separately so a busy runner cannot skip the refresh.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const flushPins = async () => {
    await advance(12)
    await advance(150)
  }
  await e.mobile.start()
  await advance(0)
  // Add second pinned conversation
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'conversation',
      aggregateId: 'conv2',
      eventType: 'conversation.updated',
      payload: {
        id: 'conv2',
        title: '第二会话',
        projectId: 'same',
        createdAt: 2,
        updatedAt: 5,
        isPinned: true,
        isRunning: false,
      },
    },
  })
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 12,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'patched',
      payload: { isPinned: true },
    },
  })
  await flushPins()
  assert.deepEqual(
    e.host('A').threads.map((th) => th.id),
    ['conv', 'conv2'],
  )

  // Reorder pins on Desktop -> shell_event triggers reactive chat_get_conversation_pins fetch
  pinOrder = [
    { id: 'conv2', row: 0 },
    { id: 'conv', row: 1 },
  ]
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 13,
      aggregateKind: 'conversation',
      aggregateId: 'conv2',
      eventType: 'patched',
      payload: { isPinned: true, updatedAt: 6 },
    },
  })
  await flushPins()
  assert.deepEqual(
    e.host('A').threads.map((th) => th.id),
    ['conv2', 'conv'],
  )

  // Open conv, then mutate body externally while idle -> conversation_updated triggers window reload
  await e.mobile.open('A', 'conv')
  assert.equal(e.host('A').chats.conv?.messages[0]?.content, 'First')
  bodyContent = 'Edited externally while idle'
  bodyRevision = 4
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      conversationId: 'conv',
      scope: 'conversation',
      type: 'conversation_updated',
      revision: 4,
      archived: false,
    },
  })
  await advance(220)
  assert.equal(e.host('A').chats.conv?.messages[0]?.content, 'Edited externally while idle')
  assert.equal(e.host('A').chats.conv?.revision, 4)

  // Bot peer / DM events bump collaborationSeq
  const beforeCollab = e.host('A').collaborationSeq ?? 0
  e.frame('A', { type: 'tauri_event', event: 'bot-peer-changed', payload: null })
  e.frame('A', { type: 'tauri_event', event: 'bot-direct-message-changed', payload: null })
  assert.equal(e.host('A').collaborationSeq, beforeCollab + 2)

  // Permanent deletion evicts cached chat and removes thread from directory
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 14,
      aggregateKind: 'conversation',
      aggregateId: 'conv',
      eventType: 'conversation.deleted',
      payload: null,
    },
  })
  await advance(40)
  assert.equal(e.host('A').chats.conv, undefined)
  assert.equal(e.host('A').threads.find((th) => th.id === 'conv'), undefined)
})

for (const [mode, change] of [
  ['steer', 'completed'],
  ['followUp', 'unrendered replacement'],
  ['steer', 'approval'],
  ['steer', 'streaming'],
  ['followUp', 'streaming'],
] as const) {
  test(`${mode} rechecks the live turn after delayed uploads (${change})`, async (t) => {
    const { mobile, host, native, descriptors, frame, pending } = environment()
    t.after(() => mobile.stop())
    t.mock.timers.enable({ apis: ['setTimeout'] })
    descriptors.get('A')!.capabilities.attachmentUploads = true
    const started = gate(), resume = gate()
    const rpc = native.rpc!
    const injected: { command: string; args: Record<string, unknown> }[] = []
    let uploads = 0
    native.rpc = async (...args) => {
      const command = args[2]
      if (command === 'chat_get_conversation_window') {
        const view = rawChat()
        const agent_runtime = { kind: 'external', externalAgentId: 'codex' }
        return { ...view, conversation: { ...view.conversation, agent_runtime } }
      }
      if (command === 'chat_save_pasted_image') {
        uploads++
        started.open()
        await resume.wait
        return { success: true, path: '/attachments/screen.png' }
      }
      if (command === 'chat_steer_message' || command === 'chat_follow_up_message') {
        injected.push({ command, args: args[3] })
        return true
      }
      return rpc(...args)
    }
    await mobile.start()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await mobile.open('A', 'conv')
    const begin = (runId: string) => frame('A', {
      type: 'chat_protocol',
      event: { type: 'run_started', protocolVersion: 1, scope: 'run', conversationId: 'conv',
        runId, messageId: 'out_' + runId, seq: 1, baseRevision: 2, recovery: null },
    })
    begin('original')
    t.mock.timers.tick(40)
    assert.equal(host('A').chats.conv.runId, 'original')
    const file = { name: 'screen.png', mimeType: 'image/png', base64: 'YQ==' }
    const sending = mobile[mode]!('A', 'conv', 'For the original turn', [file, file], 'item')
    await started.wait
    if (change === 'streaming') {
      frame('A', {
        type: 'chat_protocol',
        event: { type: 'text_delta', protocolVersion: 1, scope: 'run', conversationId: 'conv',
          runId: 'original', messageId: 'out_original', seq: 2, baseRevision: 2, delta: 'working', segment: null },
      })
      resume.open()
      assert.equal(await sending, true)
      assert.equal(uploads, 2)
      assert.deepEqual(injected, [{
        command: mode === 'steer' ? 'chat_steer_message' : 'chat_follow_up_message',
        args: {
          conversationId: 'conv',
          [mode === 'steer' ? 'steerId' : 'followUpId']: 'item',
          content: 'For the original turn',
          attachments: ['/attachments/screen.png', '/attachments/screen.png'],
        },
      }])
      return
    }
    if (change === 'completed') {
      frame('A', {
        type: 'chat_protocol',
        event: { type: 'run_completed', protocolVersion: 1, scope: 'run', conversationId: 'conv',
          runId: 'original', messageId: 'out_original', seq: 2, baseRevision: 2, full: 'Done', conversationRevision: 3 },
      })
      begin('replacement')
    } else if (change === 'approval') {
      pending.push({ conversationId: 'conv', interactionId: 'request', runId: 'original', kind: 'approval' })
      await mobile.refreshInbox('A')
      assert.equal(host('A').pending.length, 1)
    } else {
      begin('replacement')
      // The published view still shows the original run for one batch.
      assert.equal(host('A').chats.conv.runId, 'original')
    }
    resume.open()
    await assert.rejects(sending, /FOLLOW_UP_TURN_CHANGED/)
    assert.equal(uploads, 1)
    assert.deepEqual(injected, [])
  })
}

test('mobile steer, followUp, protocol segments, lifecycle actions, and Plan/Goal/Subagent controls', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = []
  let planMode: 'act' | 'plan' = 'act'
  let goalObj = ''
  let goalStatus = 'active'
  let convTitle = 'Initial'
  let convArchived = false
  let convPinned = false

  const baseRpc = e.native.rpc!
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    calls.push({ cmd, args })
    if (cmd === 'chat_get_conversation_window' && args.conversationId === 'conv') {
      return {
        success: true,
        history_total: 1,
        history_start: 0,
        history_source: 'sqlite:conv',
        conversation: {
          id: 'conv',
          title: convTitle,
          project_id: 'same',
          archived: convArchived,
          revision: 1,
          updated_at: 2,
          agent_runtime: { kind: 'builtin' },
          agent_plan_state: {
            mode: planMode,
            status: planMode === 'plan' ? 'draft' : 'empty',
            plan: planMode === 'plan' ? '# Test Plan' : null,
            updated_at: 2,
          },
          ...(goalObj
            ? {
                goal_state: {
                  id: 'g1',
                  objective: goalObj,
                  status: goalStatus,
                  criteria: [{ id: 'c1', text: 'Pass checks', verified: false }],
                  updated_at: 2,
                },
              }
            : {}),
          messages: [{ id: 'm1', role: 'user', content: 'Hello', timestamp: 2 }],
        },
      }
    }
    if (cmd === 'chat_sync_state' && (args.request as { conversationId?: string })?.conversationId === 'conv') {
      return { protocolVersion: 1, runs: [], conversationRevision: 1, missingRunIds: [] }
    }
    if (cmd === 'chat_steer_message') return true
    if (cmd === 'chat_follow_up_message') return true
    if (cmd === 'chat_update_conversation') {
      if (typeof args.title === 'string') convTitle = args.title
      if (typeof args.archived === 'boolean') convArchived = args.archived
      if (typeof args.pinned === 'boolean') convPinned = args.pinned
      return { success: true }
    }
    if (cmd === 'chat_delete_conversation') return { success: true }
    if (cmd === 'chat_set_agent_plan_mode') {
      planMode = args.mode === 'plan' ? 'plan' : 'act'
      return { success: true }
    }
    if (cmd === 'chat_execute_agent_plan') return { success: true }
    if (cmd === 'chat_start_goal' || cmd === 'chat_edit_goal') {
      goalObj = String(args.objective ?? '')
      goalStatus = 'active'
      return { id: 'conv' }
    }
    if (cmd === 'chat_pause_goal') {
      goalStatus = 'paused'
      return { id: 'conv' }
    }
    if (cmd === 'chat_resume_goal') {
      goalStatus = 'active'
      return { id: 'conv' }
    }
    if (cmd === 'chat_cancel_goal') {
      goalStatus = 'cancelled'
      return { id: 'conv' }
    }
    if (cmd === 'chat_subagent_snapshot') {
      return {
        agents: [
          {
            id: 'worker_1',
            parentId: 'main',
            generation: 3,
            displayName: 'Research Worker',
            agentType: 'research',
            status: 'running',
            depth: 1,
            lastActivity: 2,
            activity: 'Inspecting files',
            model: 'claude-sonnet-4-5',
            progress: null,
            revivable: true,
            reviveError: null,
          },
        ],
        runningCount: 1,
      }
    }
    if (cmd === 'chat_subagent_send') return { id: 'rcpt_1', recipient: 'worker_1', status: 'accepted' }
    if (cmd === 'chat_subagent_kill') return { id: 'worker_1', status: 'aborted' }
    return baseRpc!(key, g, cmd, args, commandId)
  }

  await e.start()
  await e.mobile.open('A', 'conv')

  // Stream interleaved text -> tool -> text, hook_failed, queued_texts_restored, and turn_model_updated
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 1,
      baseRevision: 1,
      type: 'run_started',
      recovery: null,
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 2,
      baseRevision: 1,
      type: 'text_delta',
      delta: 'Checking files first.',
      segment: {
        id: 'seg_1',
        kind: 'text',
        phase: 'tool_loop',
        order: 1,
        stepNumber: 1,
        round: 1,
        text: 'Checking files first.',
        toolCallId: null,
      },
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 3,
      baseRevision: 1,
      type: 'tool_updated',
      tool: {
        id: 'tool_1',
        name: 'read_file',
        source: 'native',
        serverId: null,
        status: 'completed',
        argumentsPreview: '{"path":"a.ts"}',
        resultPreview: 'ok',
        error: null,
        startedAt: 1,
        completedAt: 2,
        durationMs: 10,
        round: 1,
        sensitive: false,
        artifacts: [],
        traceId: null,
        spanId: null,
        structuredContent: null,
      },
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 4,
      baseRevision: 1,
      type: 'text_delta',
      delta: ' All done!',
      segment: {
        id: 'seg_2',
        kind: 'text',
        phase: 'answer',
        order: 3,
        stepNumber: 2,
        round: 2,
        text: ' All done!',
        toolCallId: null,
      },
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 5,
      baseRevision: 1,
      type: 'hook_failed',
      hookName: 'post-edit',
      event: 'turn_end',
      message: 'lint warning',
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 6,
      baseRevision: 1,
      type: 'queued_texts_restored',
      texts: ['restored follow-up 1'],
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'conversation',
      conversationId: 'conv',
      revision: 2,
      type: 'turn_model_updated',
      messageId: 'msg_seg',
      turnModel: {
        current: {
          provider: 'anthropic',
          provider_name: 'Anthropic',
          model_name: 'Claude Sonnet 4.5',
          model: 'claude-sonnet-4-5',
          effort: 'high',
        },
      },
    },
  })
  e.frame('A', {
    type: 'chat_protocol',
    event: {
      protocolVersion: 1,
      scope: 'run',
      conversationId: 'conv',
      runId: 'run_seg',
      messageId: 'msg_seg',
      seq: 7,
      baseRevision: 1,
      type: 'run_completed',
      full: 'Checking files first. All done!',
      conversationRevision: 2,
    },
  })

  const streamedMsg = e.host('A').chats.conv?.messages.find((m) => m.id === 'msg_seg')
  assert.equal(streamedMsg?.turnModel, 'Claude Sonnet 4.5 · high')
  assert.deepEqual(
    streamedMsg?.segments?.map((s) => s.kind),
    ['text', 'tool', 'text'],
  )
  assert.equal(e.host('A').chats.conv?.hookWarning, 'post-edit: lint warning')
  assert.deepEqual(e.mobile.drainRestoredQueuedTexts?.('A', 'conv'), ['restored follow-up 1'])
  assert.deepEqual(e.mobile.drainRestoredQueuedTexts?.('A', 'conv'), [])

  // Steer and followUp
  assert.equal(await e.mobile.steer?.('A', 'conv', 'Focus on security'), true)
  assert.equal(await e.mobile.followUp?.('A', 'conv', 'Then add tests'), true)
  assert(calls.some((c) => c.cmd === 'chat_steer_message' && c.args.content === 'Focus on security'))
  assert(calls.some((c) => c.cmd === 'chat_follow_up_message' && c.args.content === 'Then add tests'))

  // Plan & Goal & Subagent controls
  await e.mobile.setPlanMode?.('A', 'conv', 'plan')
  assert.equal(e.host('A').chats.conv?.plan?.mode, 'plan')
  await e.mobile.executePlan?.('A', 'conv')
  assert(calls.some((c) => c.cmd === 'chat_execute_agent_plan'))

  await e.mobile.goalControl?.('A', 'conv', { kind: 'start', objective: 'Ship unified parity' })
  assert.equal(e.host('A').chats.conv?.goal?.objective, 'Ship unified parity')
  await e.mobile.goalControl?.('A', 'conv', { kind: 'pause' })
  assert.equal(e.host('A').chats.conv?.goal?.status, 'paused')
  await e.mobile.goalControl?.('A', 'conv', { kind: 'resume' })
  assert.equal(e.host('A').chats.conv?.goal?.status, 'active')
  await e.mobile.goalControl?.('A', 'conv', { kind: 'cancel' })
  assert.equal(e.host('A').chats.conv?.goal?.status, 'cancelled')

  const roster = await e.mobile.subagentRoster?.('A', 'conv')
  assert.equal(roster?.agents[0]?.displayName, 'Research Worker')
  await e.mobile.sendSubagent?.('A', 'conv', 'worker_1', 'Check edge cases')
  assert(
    calls.some(
      (c) =>
        c.cmd === 'chat_subagent_send' &&
        c.args.agentId === 'worker_1' &&
        c.args.expectedGeneration === 3 &&
        c.args.content === 'Check edge cases',
    ),
  )
  await e.mobile.killSubagent?.('A', 'conv', 'worker_1', 3)
  assert(calls.some((c) => c.cmd === 'chat_subagent_kill' && c.args.expectedGeneration === 3))

  // Lifecycle actions: rename, pin, archive, delete (plus Bot Home protection)
  await e.mobile.renameConversation?.('A', 'conv', 'Unified Thread')
  assert.equal(e.host('A').chats.conv?.title, 'Unified Thread')
  await e.mobile.pinConversation?.('A', 'conv', true)
  assert.equal(convPinned, true)
  await e.mobile.archiveConversation?.('A', 'conv', true)
  assert.equal(e.host('A').chats.conv?.archived, true)

  // Bot home conversation cannot be archived or deleted
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'bot',
      aggregateId: 'bot_1',
      eventType: 'bot.updated',
      payload: { id: 'bot_1', name: 'Guard Bot', homeConversationId: 'bot_home', updatedAt: 5 },
    },
  })
  await wait(30)
  await assert.rejects(() => e.mobile.archiveConversation!('A', 'bot_home', true))
  await assert.rejects(() => e.mobile.deleteConversation!('A', 'bot_home'))

  await e.mobile.deleteConversation?.('A', 'conv')
  assert.equal(e.host('A').chats.conv, undefined)
})

test('delegationParent survives cache round-trip, offline delegations settle cleanly, and subagentTranscript + retryDirectMessage RPCs work', async (t) => {
  const calls: { cmd: string; args: Record<string, unknown> }[] = []
  const e = environment(2)
  const baseRpc = e.native.rpc
  e.native.rpc = async (key, g, cmd, args, commandId) => {
    calls.push({ cmd, args: args ?? {} })
    if (cmd === 'chat_get_delegation_projection') {
      return {
        parent: {
          threadId: 'conv_root',
          title: 'Root Plan Thread',
          agentId: 'codex',
          agentName: 'Codex',
        },
        children: [
          {
            taskId: 'task_live_1',
            currentTaskId: 'task_live_1',
            threadId: 'conv_leaf_1',
            title: 'Run benchmarks',
            status: 'running',
            waitingForInput: true,
            createdAt: 1700000000,
          },
        ],
      }
    }
    if (cmd === 'chat_subagent_transcript') {
      return {
        id: 'worker_1',
        generation: 2,
        cursor: { fileId: 'f1', offset: 120 },
        reset: false,
        hasMore: false,
        entries: [
          { id: 'tr_1', kind: 'message', role: 'assistant', content: 'Finished audit.', timestamp: 1700000100 },
        ],
      }
    }
    if (cmd === 'bot_dm_retry') {
      return { ok: true }
    }
    return baseRpc!(key, g, cmd, args, commandId)
  }
  t.after(() => e.mobile.stop())
  await e.start()
  await e.mobile.open('A', 'conv')
  await wait(40)

  // Live online projection preserves parent AND live child delegation
  assert.deepEqual(e.host('A').chats.conv?.delegationParent, {
    conversationId: 'conv_root',
    title: 'Root Plan Thread',
    agentId: 'codex',
    agentName: 'Codex',
  })
  assert.equal(e.host('A').chats.conv?.subagents[0]?.status, 'running')
  assert.equal(e.host('A').chats.conv?.subagents[0]?.cancellable, true)
  assert.equal(e.host('A').chats.conv?.subagents[0]?.waitingForInput, true)

  // subagentTranscript + retryDirectMessage RPCs
  const transcript = await e.mobile.subagentTranscript?.('A', 'conv', 'worker_1', 2)
  assert.equal(transcript?.entries.length, 1)
  assert.equal(transcript?.entries[0]?.content, 'Finished audit.')
  assert(
    calls.some(
      (c) =>
        c.cmd === 'chat_subagent_transcript' &&
        c.args.agentId === 'worker_1' &&
        c.args.expectedGeneration === 2,
    ),
  )

  await e.mobile.retryDirectMessage?.('A', 'bot_1', 'msg_dm_failed_1')
  assert(
    calls.some(
      (c) => c.cmd === 'bot_dm_retry' && c.args.botId === 'bot_1' && c.args.messageId === 'msg_dm_failed_1',
    ),
  )

  // Flush to cache, go offline, restart -> delegationParent survives while in-flight child settles cleanly!
  e.mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  e.mobile.stop()
  e.failures.add('A')
  await e.start()
  assert.equal(e.host('A').status, 'offline')
  assert.equal(e.host('A').chats.conv?.delegationParent?.conversationId, 'conv_root')
  assert.equal(e.host('A').chats.conv?.delegationParent?.title, 'Root Plan Thread')
  assert.equal(e.host('A').chats.conv?.subagents[0]?.status, 'unknown')
  assert.equal(e.host('A').chats.conv?.subagents[0]?.cancellable, false)
  assert.equal(e.host('A').chats.conv?.subagents[0]?.waitingForInput, false)
})

test('live conversation.run_started / thread.patched / bot.updated deltas toggle running state and persist runningCount in cache', async (t) => {
  const base = applyDirectory(undefined, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 20,
      projects: [{ id: 'p1', name: 'Proj', workspaceRoot: '/repo' }],
      sets: [],
      bots: [
        {
          id: 'bot_radar',
          name: '产品增长与竞品雷达',
          homeConversationId: 'conv_bot_home',
          needsYouCount: 1,
          runningCount: 0,
          updatedAt: 100,
        },
      ],
      threads: [
        {
          id: 'conv_bot_home',
          title: '产品增长与竞品雷达',
          botId: 'bot_radar',
          status: 'idle',
          isRunning: false,
          createdAt: 50,
          updatedAt: 100,
        },
      ],
    },
  })
  assert.equal(base.bots[0]?.runningCount, 0)
  assert.equal(base.bots[0]?.needsYouCount, 1)
  assert.equal(base.threads[0]?.status, 'idle')

  // 1. Live `conversation.run_started` + `bot.updated (runningCount: 1)` transitions both thread & bot to running
  const started = applyDirectory(base, {
    type: 'shell_events',
    events: [
      {
        sequence: 21,
        aggregateKind: 'conversation',
        aggregateId: 'conv_bot_home',
        eventType: 'conversation.run_started',
        payload: { id: 'conv_bot_home', isRunning: true, updatedAt: 110 },
      },
      {
        sequence: 22,
        aggregateKind: 'bot',
        aggregateId: 'bot_radar',
        eventType: 'bot.updated',
        payload: {
          id: 'bot_radar',
          name: '产品增长与竞品雷达',
          homeConversationId: 'conv_bot_home',
          needsYouCount: 1,
          runningCount: 1,
          updatedAt: 110,
        },
      },
    ],
  })
  assert.equal(started.threads[0]?.status, 'running')
  assert.equal(started.bots[0]?.runningCount, 1)
  assert.equal(started.bots[0]?.needsYouCount, 1)

  // 2. Direct `thread.patched` with `{ isRunning: false }` overrides existing `status: 'running'` cleanly
  const patchedIdle = applyDirectory(started, {
    type: 'shell_event',
    event: {
      kind: 'thread.patched',
      sequence: 23,
      location: 'active',
      threadId: 'conv_bot_home',
      patch: { isRunning: false } as unknown as Record<string, unknown>,
    },
  })
  assert.equal(patchedIdle.threads[0]?.status, 'idle')

  // 3. Direct `thread.patched` with `{ isRunning: true }` overrides existing `status: 'idle'` cleanly
  const patchedRunning = applyDirectory(patchedIdle, {
    type: 'shell_event',
    event: {
      kind: 'thread.patched',
      sequence: 24,
      location: 'active',
      threadId: 'conv_bot_home',
      patch: { isRunning: true } as unknown as Record<string, unknown>,
    },
  })
  assert.equal(patchedRunning.threads[0]?.status, 'running')

  // 4. `conversation.run_completed` + `bot.updated (runningCount: 0)` transitions both back to idle
  const finished = applyDirectory(patchedRunning, {
    type: 'shell_events',
    events: [
      {
        sequence: 25,
        aggregateKind: 'conversation',
        aggregateId: 'conv_bot_home',
        eventType: 'conversation.run_completed',
        payload: { id: 'conv_bot_home', isRunning: false, status: 'idle', updatedAt: 120 },
      },
      {
        sequence: 26,
        aggregateKind: 'bot',
        aggregateId: 'bot_radar',
        eventType: 'bot.updated',
        payload: {
          id: 'bot_radar',
          name: '产品增长与竞品雷达',
          homeConversationId: 'conv_bot_home',
          needsYouCount: 1,
          runningCount: 0,
          updatedAt: 120,
        },
      },
    ],
  })
  assert.equal(finished.threads[0]?.status, 'idle')
  assert.equal(finished.bots[0]?.runningCount, 0)

  // 5. `runningCount` survives cache persistence & restore through Session
  const e = environment(2)
  t.after(() => e.mobile.stop())
  await e.start()
  e.frame('A', {
    type: 'shell_event',
    event: {
      sequence: 11,
      aggregateKind: 'bot',
      aggregateId: 'bot_radar',
      eventType: 'bot.updated',
      payload: {
        id: 'bot_radar',
        name: '产品增长与竞品雷达',
        homeConversationId: 'bot_home',
        needsYouCount: 1,
        runningCount: 2,
        updatedAt: 500,
      },
    },
  })
  await wait(30)
  assert.equal(e.host('A').bots.find((b) => b.id === 'bot_radar')?.runningCount, 2)
  e.mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  e.mobile.stop()
  e.failures.add('A')
  await e.start()
  assert.equal(e.host('A').bots.find((b) => b.id === 'bot_radar')?.runningCount, 2)
})

test('cloud-learned direct routes group with Link before pin, reject mismatch, and purge cleanly on logout/LOGIN/remove', async (t) => {
  const store = files()
  const linkRoute = {
    id: 'link-1',
    environmentId: 'env-1',
    label: 'MacBook Pro',
    kind: 'link' as const,
    base: 'https://link.example/t/env-1',
    subjectId: 'shared-dpop-jkt',
  }
  const learnedRoute = {
    id: 'learned-1',
    environmentId: 'env-1',
    label: 'MacBook Pro',
    kind: 'direct' as const,
    learned: true,
    base: 'https://mac.tail.ts.net',
    subjectId: 'shared-dpop-jkt',
  }
  const manualRoute = {
    id: 'manual-1',
    environmentId: 'env-2',
    label: 'Home Server',
    kind: 'direct' as const,
    base: 'https://home.example',
    subjectId: 'manual-dpop-jkt',
  }
  let catalog: Catalog = {
    hosts: [linkRoute, learnedRoute, manualRoute],
    account: { email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  const descriptors = new Map<string, Descriptor>([
    [
      'link-1',
      {
        environmentId: 'env-1',
        hostKeyId: 'pin-env-1',
        subjectId: 'shared-dpop-jkt',
        label: 'MacBook Pro',
        serverVersion: '4.0',
        protocolVersion: 1,
        platform: { os: 'darwin', arch: 'arm64' },
        scopes: ['environment:full'],
        capabilities: { commandReceipts: true, commandStatusLookup: true },
      },
    ],
    [
      'manual-1',
      {
        environmentId: 'env-2',
        hostKeyId: 'pin-env-2',
        subjectId: 'manual-dpop-jkt',
        label: 'Home Server',
        serverVersion: '4.0',
        protocolVersion: 1,
        platform: { os: 'linux', arch: 'x64' },
        scopes: ['environment:full'],
        capabilities: { commandReceipts: true, commandStatusLookup: true },
      },
    ],
  ])
  const resetIgnoredCalls: boolean[] = []
  let onFrame: (e: TransportEvent) => void = () => {}
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async (resetIgnored = false) => {
      resetIgnoredCalls.push(resetIgnored)
      return catalog
    },
    logout: async () => {
      catalog = {
        account: null,
        hosts: catalog.hosts.filter((h) => h.kind === 'direct' && !h.learned),
        ignoredCount: 0,
      }
    },
    remove: async (key) => {
      const target = catalog.hosts.find((h) => h.id === key)
      if (target && (target.kind === 'link' || target.learned)) {
        catalog = {
          ...catalog,
          hosts: catalog.hosts.filter(
            (h) => !((h.kind === 'link' || h.learned) && h.environmentId === target.environmentId),
          ),
          ignoredCount: (catalog.ignoredCount ?? 0) + 1,
        }
      } else {
        catalog = { ...catalog, hosts: catalog.hosts.filter((h) => h.id !== key) }
      }
      return true
    },
    onEvent(fn) {
      onFrame = fn
      return () => {
        onFrame = () => {}
      }
    },
    async connect(key, g) {
      if (key === 'learned-1') throw Object.assign(new Error(), { code: 'NETWORK' })
      return descriptors.get(key)!
    },
    async disconnect() {},
    async subscribe(k, g) {
      onFrame({ id: k, generation: g, frame: initial })
    },
    async shell() {
      return initial
    },
    async rpc(_k, _g, cmd) {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => m.stop())
  await m.start()
  await wait(25)

  // learned-1 is offline without hostKeyId while link-1 is online with pin-env-1 ->
  // MUST group into ONE computer row for env-1 (total 2 hosts: env-1 and manual env-2)
  const snap = m.snapshot()
  assert.equal(snap.routes?.length, 3)
  assert.equal(snap.hosts.length, 2)
  assert.equal(snap.hosts.filter((h) => h.environmentId === 'env-1').length, 1)
  assert.equal(snap.hosts.find((h) => h.environmentId === 'env-1')?.key, 'link-1')

  // Direct deviceIdentityKey / sameDevice checks: unverified learned groups with Link,
  // mismatched pin never merges, unverified manual direct never merges with Link
  const rLink = snap.routes!.find((r) => r.key === 'link-1')!
  const rLearned = snap.routes!.find((r) => r.key === 'learned-1')!
  assert.equal(sameDevice(rLink, rLearned), true)
  assert.equal(
    deviceIdentityKey({ ...rLink, hostKeyId: undefined }),
    deviceIdentityKey({ ...rLearned, hostKeyId: undefined }),
  )
  assert.equal(sameDevice(rLink, { ...rLearned, hostKeyId: 'pin-EVIL' }), false)
  assert.equal(
    devices([rLink, { ...rLearned, hostKeyId: 'pin-EVIL' }]).length,
    2,
  )
  assert.equal(
    sameDevice(rLink, { ...rLearned, learned: undefined, key: 'unverified-manual', hostKeyId: undefined }),
    false,
  )

  // LOGIN error locks BOTH link-1 AND learned-1 (not manual-1), then logout clears BOTH & error
  const origRefresh = native.refreshLink!
  native.refreshLink = async () => {
    throw Object.assign(new Error(), { code: 'LOGIN' })
  }
  await assert.rejects(m.refresh())
  assert.equal(m.snapshot().error, 'LOGIN')
  assert.equal(m.snapshot().routes?.find((r) => r.key === 'link-1')?.status, 'login')
  assert.equal(m.snapshot().routes?.find((r) => r.key === 'learned-1')?.status, 'login')
  assert.equal(m.snapshot().routes?.find((r) => r.key === 'manual-1')?.status, 'online')

  await m.logout()
  assert.equal(m.snapshot().account, null)
  assert.equal(m.snapshot().error, undefined)
  assert.equal(m.snapshot().routes?.length, 1)
  assert.equal(m.snapshot().hosts.length, 1)
  assert.equal(m.snapshot().hosts[0]?.key, 'manual-1')

  // Re-login & test sibling removal + resetIgnored propagation
  catalog = {
    hosts: [linkRoute, learnedRoute, manualRoute],
    account: { email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  native.refreshLink = origRefresh
  await m.refresh()
  await wait(20)
  assert.equal(m.snapshot().routes?.length, 3)

  // Removing link-1 drops BOTH link-1 and learned-1 cleanly with zero zombie routes
  await m.remove('link-1', false)
  assert.equal(m.snapshot().routes?.length, 1)
  assert.equal(m.snapshot().routes?.[0]?.key, 'manual-1')
  assert.equal(m.snapshot().ignoredCount, 1)

  // Refresh with resetIgnored forwards resetIgnored=true to native
  await m.refresh({ resetIgnored: true })
  assert.equal(resetIgnoredCalls.at(-1), true)
})

test('persisted restricted:login recovers automatically on refreshLink success and syncs renamed labels', async (t) => {
  const { mobile, start, host, native, store, descriptors } = environment()
  t.after(() => mobile.stop())
  await start()
  assert.equal(host('A').status, 'online')

  // Simulate persisted {"restricted":"login"} on disk and locked session
  const baseRefresh = native.refreshLink!
  native.refreshLink = async () => {
    throw Object.assign(new Error(), { code: 'LOGIN' })
  }
  await assert.rejects(mobile.refresh())
  assert.equal(host('A').status, 'login')
  assert.ok(store.saved.get('mobile.1.A.cache')?.includes('"restricted":"login"'))

  // Now simulate token recovery + renamed computer label in cloud catalog
  const baseCatalog = await native.catalog!()
  const renamed: Catalog = {
    ...baseCatalog,
    hosts: baseCatalog.hosts.map((h) => (h.id === 'A' ? { ...h, label: 'Mac Studio Renamed' } : h)),
  }
  descriptors.get('A')!.label = 'Mac Studio Renamed'
  native.catalog = async () => renamed
  native.refreshLink = async () => renamed

  await mobile.refresh()
  await wait(25)
  assert.equal(host('A').status, 'online')
  assert.equal(host('A').label, 'Mac Studio Renamed')

  // Label rename on an already-online session syncs immediately from refreshDirectory without reconnect
  const renamedAgain: Catalog = {
    ...renamed,
    hosts: renamed.hosts.map((h) => (h.id === 'A' ? { ...h, label: 'Mac Studio v2' } : h)),
  }
  native.refreshLink = async () => renamedAgain
  await mobile.refreshDirectory?.({ force: true })
  assert.equal(host('A').label, 'Mac Studio v2')

  // Cold restart with persisted {"restricted":"login"} also recovers when refreshLink succeeds
  mobile.stop()
  await store.write('mobile.1.A.cache', JSON.stringify({ restricted: 'login' }))
  await start()
  await wait(25)
  assert.equal(host('A').status, 'online')
  native.refreshLink = baseRefresh
})

test('single-flight refreshLink coalescing, debounced foreground refreshDirectory, and 10s/30s periodic discovery', async (t) => {
  const store = files()
  let catalog: Catalog = {
    hosts: [],
    account: { email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  let refreshCalls = 0
  const gateRefresh = gate()
  let useGate = false
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async () => {
      refreshCalls++
      if (useGate) await gateRefresh.wait
      return catalog
    },
    onEvent: () => () => {},
    connect: async () => ({
      environmentId: 'env-1',
      label: 'New Mac',
      serverVersion: '4.0',
      protocolVersion: 1,
      platform: { os: 'darwin', arch: 'arm64' },
      scopes: ['environment:full'],
      capabilities: { commandReceipts: true, commandStatusLookup: true },
    }),
    disconnect: async () => {},
    subscribe: async () => {},
    shell: async () => initial,
    rpc: async (_k, _g, cmd) => {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => {
    gateRefresh.open()
    m.stop()
  })

  await m.start()
  assert.equal(refreshCalls, 1)

  // Immediate refreshDirectory within 5s debounce window is skipped
  t.mock.timers.tick(2_000)
  await m.refreshDirectory?.()
  assert.equal(refreshCalls, 1)

  // After >= 5s, refreshDirectory runs once
  t.mock.timers.tick(3_500)
  await m.refreshDirectory?.()
  assert.equal(refreshCalls, 2)

  // Concurrent refresh() + refreshDirectory() coalesce into ONE refreshLink call
  useGate = true
  t.mock.timers.tick(6_000)
  const p1 = m.refresh()
  const p2 = m.refreshDirectory?.({ force: true })
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 3)
  gateRefresh.open()
  await Promise.all([p1, p2])
  useGate = false

  // Explicit mobile.refresh() STILL runs refreshLink even if foreground hasn't flipped yet (post-OAuth return)
  m.setActive(false, true)
  await m.refresh()
  assert.equal(refreshCalls, 4)

  // Periodic foreground discovery: 10s when hosts is empty
  m.setActive(true, true)
  await new Promise<void>((r) => setImmediate(r))
  const beforeEmptyPoll = refreshCalls
  // Simulate a new computer appearing on the Link account
  catalog = {
    ...catalog,
    hosts: [registration('env-1', 'link')],
  }
  t.mock.timers.tick(10_000)
  await new Promise<void>((r) => setImmediate(r))
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, beforeEmptyPoll + 1)
  assert.equal(m.snapshot().hosts.length, 1)

  // Now hosts is non-empty -> polling interval widens to 30s (no poll at 10s, polls at 30s)
  const afterFound = refreshCalls
  t.mock.timers.tick(10_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, afterFound)
  t.mock.timers.tick(20_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, afterFound + 1)
})

test('presence offline -> online wakes backed-off sessions, preserves authoritative Link label, keeps userId identity and deviceIdentityKey filter', async (t) => {
  const store = files()
  let hostOnline = false
  let connectAttempts = 0
  const resetIgnoredCalls: boolean[] = []
  let catalog: Catalog = {
    hosts: [
      {
        id: 'link-b',
        environmentId: 'env-b',
        label: 'Link Studio',
        kind: 'link',
        presence: 'offline',
        base: 'https://link.example/t/env-b',
        subjectId: 'jkt-b',
      },
    ],
    account: { userId: 'usr-1', email: 'old@example.test', relay: 'https://link.example' },
    ignoredCount: 1,
  }
  let onFrame: (e: TransportEvent) => void = () => {}
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async (resetIgnored = false) => {
      resetIgnoredCalls.push(resetIgnored)
      return catalog
    },
    onEvent(fn) {
      onFrame = fn
      return () => {
        onFrame = () => {}
      }
    },
    async connect(key, g) {
      connectAttempts++
      if (!hostOnline) throw Object.assign(new Error(), { code: 'NETWORK' })
      return {
        environmentId: 'env-b',
        hostKeyId: 'pin-b',
        subjectId: 'jkt-b',
        label: 'Stale Host Descriptor Label',
        serverVersion: '4.0',
        protocolVersion: 1,
        platform: { os: 'darwin', arch: 'arm64' },
        scopes: ['environment:full'],
        capabilities: { commandReceipts: true, commandStatusLookup: true },
      }
    },
    async disconnect() {},
    async subscribe(k, g) {
      onFrame({ id: k, generation: g, frame: initial })
    },
    async shell() {
      return initial
    },
    async rpc(_k, _g, cmd) {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => m.stop())

  await m.start()
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(m.snapshot().hosts[0]?.status, 'offline')
  assert.equal(m.snapshot().hosts[0]?.presence, 'offline')
  const attemptsBeforeWake = connectAttempts

  // Routine refresh() defaults resetIgnored to false; explicit { resetIgnored: true } forwards true
  await m.refresh()
  assert.equal(resetIgnoredCalls.at(-1), false)
  await m.refresh({ resetIgnored: true })
  assert.equal(resetIgnoredCalls.at(-1), true)

  // Now Host B comes online in Kivio Link directory -> presence offline -> online immediately wakes Session
  // without waiting for the exponential backoff timer, and keeps authoritative Link label (not stale descriptor label).
  hostOnline = true
  catalog = {
    ...catalog,
    hosts: [{ ...catalog.hosts[0]!, presence: 'online', label: 'Authoritative Link Label' }],
    // Same userId with updated email must NOT wipe sessions
    account: { userId: 'usr-1', email: 'new@example.test', relay: 'https://link.example' },
  }
  await m.refreshDirectory?.({ force: true })
  await new Promise<void>((r) => setImmediate(r))
  await new Promise<void>((r) => setImmediate(r))
  assert.ok(connectAttempts > attemptsBeforeWake)
  assert.equal(m.snapshot().hosts[0]?.status, 'online')
  assert.equal(m.snapshot().hosts[0]?.presence, 'online')
  assert.equal(m.snapshot().hosts[0]?.label, 'Authoritative Link Label')

  // deviceIdentityKey filter stability across link <-> learned route switch and unpinned -> pinned transition
  const linkView = m.snapshot().hosts[0]!
  const learnedView = { ...linkView, key: 'learned-b', kind: 'direct' as const, learned: true }
  const unpinnedFilter = deviceIdentityKey({ ...linkView, hostKeyId: undefined })
  assert.equal(matchesDeviceFilter(linkView, unpinnedFilter), true)
  assert.equal(matchesDeviceFilter(learnedView, unpinnedFilter), true)
  const pinnedFilter = deviceIdentityKey(linkView)
  assert.equal(matchesDeviceFilter(learnedView, pinnedFilter), true)

  // Changing userId on the same relay & email DOES treat account as changed and drops old sessions
  catalog = {
    ...catalog,
    hosts: [],
    account: { userId: 'usr-2', email: 'new@example.test', relay: 'https://link.example' },
  }
  await m.refreshDirectory?.({ force: true })
  assert.equal(m.snapshot().hosts.length, 0)
})

test('devices() ranks approval above unreachable offline/connecting sibling routes and matchesDeviceFilter is symmetric', () => {
  const baseHost = {
    environmentId: 'env-1',
    label: 'MacBook',
    machine: 'arm64',
    os: 'darwin',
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
  const linkApproval = {
    ...baseHost,
    key: 'link-1',
    base: 'https://link.example/t/env-1',
    kind: 'link' as const,
    status: 'approval' as const,
  }
  const learnedOfflineWithSync = {
    ...baseHost,
    key: 'learned-1',
    base: 'https://mac.tail.ts.net',
    kind: 'direct' as const,
    learned: true,
    status: 'offline' as const,
    lastSync: 1_700_000_000_000,
    hostKeyId: 'pin-1',
  }
  const learnedConnecting = {
    ...baseHost,
    key: 'learned-2',
    base: 'https://mac2.tail.ts.net',
    kind: 'direct' as const,
    learned: true,
    status: 'connecting' as const,
  }
  const learnedOnline = {
    ...baseHost,
    key: 'learned-3',
    base: 'https://mac3.tail.ts.net',
    kind: 'direct' as const,
    learned: true,
    status: 'online' as const,
    directoryReady: true,
    hostKeyId: 'pin-1',
  }

  // Approval link route must beat offline (even with lastSync) and connecting sibling routes
  assert.equal(devices([learnedOfflineWithSync, linkApproval])[0]?.key, 'link-1')
  assert.equal(devices([linkApproval, learnedOfflineWithSync])[0]?.key, 'link-1')
  assert.equal(devices([learnedConnecting, linkApproval])[0]?.key, 'link-1')
  // Online sibling route still beats approval
  assert.equal(devices([linkApproval, learnedOnline])[0]?.key, 'learned-3')

  // Symmetric matchesDeviceFilter: pinned [env, hostKeyId] matches unpinned cloud sibling
  const pinnedFilter = deviceIdentityKey(learnedOfflineWithSync)
  assert.equal(matchesDeviceFilter(linkApproval, pinnedFilter), true)
  assert.equal(matchesDeviceFilter({ ...linkApproval, status: 'mismatch' }, pinnedFilter), false)
  // Must NOT match a single-element [key] filter even if key == environmentId
  assert.equal(matchesDeviceFilter(linkApproval, JSON.stringify(['env-1'])), false)
})

test('failed refreshDirectory does not consume debounce window and unknown remove does not abort in-flight sync', async (t) => {
  const store = files()
  let failRefresh = true
  let refreshCalls = 0
  const gateRefresh = gate()
  let useGate = false
  const catalog: Catalog = {
    hosts: [registration('A', 'link')],
    account: { userId: 'u1', email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async () => {
      refreshCalls++
      if (useGate) await gateRefresh.wait
      if (failRefresh) throw Object.assign(new Error('network'), { code: 'NETWORK' })
      return catalog
    },
    onEvent: () => () => {},
    connect: async () => ({
      environmentId: 'A',
      label: 'A',
      serverVersion: '4.0',
      protocolVersion: 1,
      platform: { os: 'darwin', arch: 'arm64' },
      scopes: ['environment:full'],
      capabilities: { commandReceipts: true, commandStatusLookup: true },
    }),
    disconnect: async () => {},
    subscribe: async () => {},
    shell: async () => initial,
    rpc: async (_k, _g, cmd) => {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => {
    gateRefresh.open()
    m.stop()
  })

  await m.start()
  assert.equal(refreshCalls, 1)

  // First refresh failed -> immediate retry within <5s MUST NOT be debounced away
  failRefresh = false
  t.mock.timers.tick(500)
  await m.refreshDirectory?.()
  assert.equal(refreshCalls, 2)

  // Calling remove() on a nonexistent key must fail BEFORE mutating epoch / aborting in-flight sync
  useGate = true
  t.mock.timers.tick(6_000)
  const inflight = m.refreshDirectory?.({ force: true })
  await new Promise<void>((r) => setImmediate(r))
  await assert.rejects(m.remove('nonexistent-key', false))
  gateRefresh.open()
  await inflight
  assert.equal(refreshCalls, 3)
  assert.equal(m.snapshot().hosts.length, 1)
})

test('SSE directory watcher coalesces 200ms bursts, runs mid-flight follow-up, relaxes poll to 120s, and tears down on background/logout', async (t) => {
  const store = files()
  const fp = 'sha256:' + 'ab'.repeat(32)
  let catalog: Catalog = {
    hosts: [
      { ...registration('link-a', 'link'), environmentId: 'env-a', presence: 'online' },
      {
        ...registration('lan-a', 'direct'),
        environmentId: 'env-a',
        base: 'https://192.168.1.50:3774',
        learned: true,
        tlsFingerprint: fp,
        presence: 'online',
      },
    ],
    account: { userId: 'u1', email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  const sseToggles: boolean[] = []
  let onLinkDir: ((ev: { connected?: boolean; reason?: string; unsupported?: boolean }) => void) | undefined
  let refreshCalls = 0
  let refreshGate: ReturnType<typeof gate> | undefined
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async () => {
      refreshCalls++
      if (refreshGate) await refreshGate.wait
      return catalog
    },
    logout: async () => {
      catalog = { hosts: [], account: null, ignoredCount: 0 }
    },
    setLinkEventsActive: async (active) => {
      sseToggles.push(active)
    },
    onLinkDirectoryChanged: (handler) => {
      onLinkDir = handler
      return () => {
        onLinkDir = undefined
      }
    },
    onEvent: () => () => {},
    connect: async (id) => ({
      environmentId: 'env-a',
      label: id,
      serverVersion: '4.0',
      protocolVersion: 1,
      platform: { os: 'darwin', arch: 'arm64' },
      scopes: ['environment:full'],
      capabilities: { commandReceipts: true, commandStatusLookup: true },
    }),
    disconnect: async () => {},
    subscribe: async () => {},
    shell: async () => initial,
    rpc: async (_k, _g, cmd) => {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => {
    refreshGate?.open()
    m.stop()
  })

  await m.start()
  await new Promise<void>((r) => setImmediate(r))
  // Learned LAN HTTPS host retains its tlsFingerprint in state routes
  const lanRoute = m.snapshot().routes?.find((h) => h.key === 'lan-a')
  assert.equal(lanRoute?.tlsFingerprint, fp)
  assert.equal(lanRoute?.learned, true)
  // Foreground + connected + logged-in activates native SSE watcher
  assert.deepEqual(sseToggles, [true])
  assert.equal(refreshCalls, 1)

  // SSE connected event relaxes periodic polling from 30s to 120s without triggering extra refresh
  onLinkDir?.({ connected: true, reason: 'connected' })
  t.mock.timers.tick(60_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 1)

  // Burst of multiple directory_changed events within 200ms coalesces into a single refresh
  onLinkDir?.({ connected: true, reason: 'tunnel_online' })
  t.mock.timers.tick(50)
  onLinkDir?.({ connected: true, reason: 'descriptor_updated' })
  t.mock.timers.tick(50)
  onLinkDir?.({ connected: true, reason: 'preferences_updated' })
  assert.equal(refreshCalls, 1)
  t.mock.timers.tick(100)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 2)

  // Mid-flight event during an in-flight syncCloudDirectory triggers exactly one follow-up sync
  refreshGate = gate()
  onLinkDir?.({ connected: true, reason: 'tunnel_offline' })
  t.mock.timers.tick(200)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 3)
  // Fire another event while refresh #3 is still blocked in flight
  onLinkDir?.({ connected: true, reason: 'tunnel_online' })
  t.mock.timers.tick(200)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 3)
  // Release refresh #3 -> finally immediately triggers follow-up refresh #4
  const activeGate = refreshGate
  refreshGate = undefined
  activeGate.open()
  await new Promise<void>((r) => setImmediate(r))
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 4)

  // Reaching 120s while SSE is connected triggers one fallback poll
  t.mock.timers.tick(120_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 5)

  // Legacy relay unsupported SSE falls back cleanly to 30s polling
  onLinkDir?.({ connected: false, unsupported: true })
  t.mock.timers.tick(30_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 6)

  // Backgrounding immediately disables SSE watcher; returning to foreground re-enables it
  m.setActive(false, true)
  assert.deepEqual(sseToggles, [true, false])
  m.setActive(true, true)
  assert.deepEqual(sseToggles, [true, false, true])

  // Logout immediately disables SSE watcher
  await m.logout()
  assert.deepEqual(sseToggles, [true, false, true, false])
})

test('SSE disconnected event restores 30s fallback polling and short-background refreshDirectory re-arms SSE', async (t) => {
  const store = files()
  const catalog: Catalog = {
    hosts: [{ ...registration('link-a', 'link'), environmentId: 'env-a', presence: 'online' }],
    account: { userId: 'u1', email: 'alice@example.test', relay: 'https://link.example' },
    ignoredCount: 0,
  }
  const sseToggles: boolean[] = []
  let onLinkDir:
    | ((ev: { type?: 'connected' | 'directory_changed' | 'disconnected'; connected?: boolean; reason?: string; unsupported?: boolean }) => void)
    | undefined
  let refreshCalls = 0
  const native: Partial<Transport> = {
    ...store,
    catalog: async () => catalog,
    refreshLink: async () => {
      refreshCalls++
      return catalog
    },
    setLinkEventsActive: async (active) => {
      sseToggles.push(active)
    },
    onLinkDirectoryChanged: (handler) => {
      onLinkDir = handler
      return () => {
        onLinkDir = undefined
      }
    },
    onEvent: () => () => {},
    connect: async (id) => ({
      environmentId: 'env-a',
      label: id,
      serverVersion: '4.0',
      protocolVersion: 1,
      platform: { os: 'darwin', arch: 'arm64' },
      scopes: ['environment:full'],
      capabilities: { commandReceipts: true, commandStatusLookup: true },
    }),
    disconnect: async () => {},
    subscribe: async () => {},
    shell: async () => initial,
    rpc: async (_k, _g, cmd) => {
      if (cmd === 'device_notifications') return { items: [], unread: 0, notificationsEnabled: false }
      if (cmd === 'device_pending_interactions') return []
      if (cmd === 'scheduled_tasks_snapshot') return { tasks: [], liveRuns: [] }
      if (cmd === 'automation_list') return []
      if (cmd === 'chat_get_conversation_pins') return { pins: {} }
      return {}
    },
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const m = createMobile(native as Transport, randomUUID, 3)
  t.after(() => m.stop())

  await m.start()
  await new Promise<void>((r) => setImmediate(r))
  assert.deepEqual(sseToggles, [true])
  assert.equal(refreshCalls, 1)

  // SSE connects -> polling relaxes to 120s
  onLinkDir?.({ type: 'connected', connected: true, reason: 'connected' })
  t.mock.timers.tick(60_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 1)

  // Native pauses SSE on short background (< BACKGROUND_GRACE_MS) and emits { type: 'disconnected' }
  // while JS never called setActive(false). Polling must immediately revert from 120s to 30s.
  onLinkDir?.({ type: 'disconnected' })
  t.mock.timers.tick(30_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 2)

  // Returning to foreground within BACKGROUND_GRACE_MS calls refreshDirectory() without setActive(false).
  // Even within the 5s directory debounce window, refreshDirectory() MUST unconditionally re-arm native SSE!
  t.mock.timers.tick(1_000)
  await m.refreshDirectory?.()
  assert.deepEqual(sseToggles, [true, true])

  // Once native reconnects SSE and emits { type: 'connected' }, polling relaxes back to 120s
  onLinkDir?.({ type: 'connected' })
  t.mock.timers.tick(60_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 2)
  t.mock.timers.tick(60_000)
  await new Promise<void>((r) => setImmediate(r))
  assert.equal(refreshCalls, 3)
})

test('cloud-managed learned LAN pinned-TLS routes follow Link logout/login lifecycle and filter conv_bgs_* seats', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const fp1 = 'sha256:' + 'ab'.repeat(32)
  const fp2 = 'sha256:' + 'cd'.repeat(32)
  const previewFps: (string | undefined)[] = []

  const catalog = await e.native.catalog!()
  catalog.hosts = [
    {
      ...registration('A', 'link'),
      environmentId: 'env-1',
      hostKeyId: 'pin-1',
      subjectId: 'sub-link',
    },
    {
      ...registration('A_LAN', 'direct'),
      environmentId: 'env-1',
      base: 'https://192.168.1.50:3774',
      learned: true,
      tlsFingerprint: fp1,
      hostKeyId: 'pin-1',
      subjectId: 'sub-lan',
    },
    {
      ...registration('MANUAL_B', 'direct'),
      environmentId: 'env-2',
      base: 'https://manual.example',
      hostKeyId: 'pin-2',
      subjectId: 'sub-manual',
    },
  ]
  for (const h of catalog.hosts) {
    e.descriptors.set(h.id, {
      environmentId: h.environmentId,
      hostKeyId: h.hostKeyId,
      subjectId: h.subjectId,
      label: h.label,
      serverVersion: '4.1.0',
      protocolVersion: 1,
      platform: { os: 'darwin', arch: 'arm64' },
      scopes: ['environment:full'],
      capabilities: { commandReceipts: true, commandStatusLookup: true, botGroups: true },
    })
  }
  e.native.fetchPreview = async (_base, _path, fp) => {
    previewFps.push(fp)
    return '<html>pinned</html>'
  }
  const origRpc = e.native.rpc!
  e.native.rpc = async (k, g, cmd, args, cid) => {
    if (cmd === 'bots_open_page_preview') return { id: 'page_1' }
    if (cmd === 'remote_sign_asset_url') return { relativeUrl: '/api/v1/preview/signed/tok' }
    if (cmd === 'release_html_preview') return { ok: true }
    return origRpc(k, g, cmd, args, cid)
  }

  await e.start()
  const routes1 = e.mobile.snapshot().routes ?? []
  const lanRoute = routes1.find((r) => r.key === 'A_LAN')
  assert.equal(lanRoute?.learned, true)
  assert.equal(lanRoute?.tlsFingerprint, fp1)

  // fetchPreview forwards the route's pinned TLS fingerprint
  const html = await e.mobile.readBotPageHtml!('A_LAN', 'bot_1', 'p1')
  assert.equal(html, '<html>pinned</html>')
  assert.deepEqual(previewFps, [fp1])

  // Hidden Bot Group seat conversations (`conv_bgs_*`) are excluded from snapshot, changes, and events
  // while advancing the directory sequence cursor gap-free.
  const dirSnap = applyDirectory(undefined, {
    type: 'shell_snapshot',
    snapshot: {
      snapshotSequence: 20,
      sets: [],
      projects: [],
      bots: [{ id: 'bot_1', name: 'Architect', homeConversationId: 'conv_home' }],
      threads: [
        { id: 'conv_real', title: 'Real Topic', botId: 'bot_1', createdAt: 1, updatedAt: 2 },
        { id: 'conv_bgs_seat_a', title: 'Internal Seat', botId: 'bot_1', createdAt: 1, updatedAt: 5, isRunning: true },
        { id: 'conv_sub_one', title: 'Internal child', createdAt: 1, updatedAt: 5, isRunning: true },
      ],
    },
  })
  assert.deepEqual(dirSnap.threads.map((th) => th.id), ['conv_real'])
  const afterSeatEvent = applyDirectory(dirSnap, {
    type: 'shell_event',
    event: {
      sequence: 21,
      aggregateKind: 'conversation',
      aggregateId: 'conv_bgs_seat_a',
      eventType: 'conversation.updated',
      payload: { id: 'conv_bgs_seat_a', title: 'Internal Seat', botId: 'bot_1', createdAt: 1, updatedAt: 9 },
    },
  })
  assert.equal(afterSeatEvent.sequence, 21)
  assert.deepEqual(afterSeatEvent.threads.map((th) => th.id), ['conv_real'])
  const afterChild = applyDirectory(afterSeatEvent, {
    type: 'shell_event',
    event: {
      sequence: 22, aggregateKind: 'conversation', aggregateId: 'conv_sub_one', eventType: 'conversation.updated',
      payload: { id: 'conv_sub_one', title: 'child result', createdAt: 1, updatedAt: 9 },
    },
  })
  assert.equal(afterChild.sequence, 22)
  assert.deepEqual(afterChild.threads.map((th) => th.id), ['conv_real'])

  // Fingerprint rotation on cloud refresh updates the learned route's pin
  catalog.hosts[1] = { ...catalog.hosts[1]!, tlsFingerprint: fp2 }
  await e.mobile.refresh()
  await wait(20)
  assert.equal(
    e.mobile.snapshot().routes?.find((r) => r.key === 'A_LAN')?.tlsFingerprint,
    fp2,
  )

  // Link logout purges BOTH Link and cloud-managed learned routes, while preserving manual direct routes
  e.native.logout = async () => {
    catalog.account = null
    catalog.hosts = catalog.hosts.filter((h) => h.kind !== 'link' && !h.learned)
  }
  await e.mobile.logout()
  const remaining = e.mobile.snapshot().routes ?? e.mobile.snapshot().hosts
  assert.deepEqual(remaining.map((h) => h.key), ['MANUAL_B'])
})

test('expired Link session restores linkDirectory from offline to failed when reconnecting', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const acct = { email: 'user@example.com', relay: 'https://link.kivio.app' }
  e.native.catalog = async () => ({ hosts: [], account: acct })
  e.native.refreshLink = async () => {
    throw Object.assign(new Error('LOGIN'), { code: 'LOGIN' })
  }
  await e.mobile.start()
  assert.equal(e.mobile.snapshot().error, 'LOGIN')
  assert.equal(e.mobile.snapshot().linkDirectory, 'failed')
  e.mobile.setActive(true, false)
  assert.equal(e.mobile.snapshot().linkDirectory, 'offline')
  e.mobile.setActive(true, true)
  assert.equal(e.mobile.snapshot().error, 'LOGIN')
  assert.equal(e.mobile.snapshot().linkDirectory, 'failed')
})

test('a slow local catalog refresh cannot overwrite a newer same-epoch cloud directory sync', async (t) => {
  const e = environment()
  t.after(() => e.mobile.stop())
  const acct = { email: 'user@example.com', relay: 'https://link.kivio.app' }
  const hostA = {
    key: 'A',
    id: 'A',
    label: 'Work Mac',
    base: 'https://link.kivio.app',
    environmentId: 'env_a',
    hostKeyId: 'hk_a',
    kind: 'link' as const,
  }
  const hostB = {
    key: 'B',
    id: 'B',
    label: 'Home PC',
    base: 'https://link.kivio.app',
    environmentId: 'env_b',
    hostKeyId: 'hk_b',
    kind: 'link' as const,
  }
  let releaseSlowLocal!: () => void
  let slowMode = false
  e.native.catalog = async () => {
    if (slowMode) await new Promise<void>((r) => { releaseSlowLocal = r })
    return { hosts: [hostA], account: acct }
  }
  e.native.refreshLink = async () => ({ hosts: [hostA, hostB], account: acct })
  await e.mobile.start()
  assert.deepEqual(e.mobile.snapshot().hosts.map((h) => h.key), ['A', 'B'])

  slowMode = true
  const localRefresh = e.mobile.refresh('local')
  await wait(5)
  await e.mobile.refreshDirectory!({ force: true })
  assert.deepEqual(e.mobile.snapshot().hosts.map((h) => h.key), ['A', 'B'])
  releaseSlowLocal()
  await localRefresh
  assert.deepEqual(e.mobile.snapshot().hosts.map((h) => h.key), ['A', 'B'])
})
