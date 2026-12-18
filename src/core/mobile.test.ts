import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { Transport, TransportEvent, Catalog, Descriptor } from '../../modules/kivio-transport'
import { TransportError } from '../../modules/kivio-transport/error'
import { createMobile } from './mobile'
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
  verificationCode: '',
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
          conversation: { id: 'created', project_id: args.projectId, agent_runtime: { kind: 'builtin' } },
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
    conversationId: 'first',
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
  const chatKey = 'mobile.1.A.chat.conv'
  const chatEntry = JSON.parse(store.saved.get(chatKey)!)
  chatEntry.chat.messages[0].content = { bad: true }
  store.saved.set(chatKey, JSON.stringify(chatEntry))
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

test('partitioned offline cache writes shell and individual chat files incrementally and supports conversation mutations', async (t) => {
  const { mobile, native, start, host, store } = environment()
  t.after(() => mobile.stop())
  const writes: string[] = []
  const origWrite = native.write!
  native.write = async (k, v) => {
    writes.push(k)
    return origWrite(k, v)
  }
  const calls: { cmd: string; args: Record<string, unknown> }[] = []
  const origRpc = native.rpc!
  native.rpc = async (...p) => {
    const [, , cmd, args] = p
    if (
      cmd === 'chat_update_conversation' ||
      cmd === 'chat_delete_conversation' ||
      cmd === 'chat_fork_conversation' ||
      cmd === 'chat_compress_context' ||
      cmd === 'chat_clear_context'
    ) {
      calls.push({ cmd, args: args ?? {} })
      if (cmd === 'chat_fork_conversation') {
        return { success: true, conversation: { id: 'conv-forked' }, warning: 'Worktree created' }
      }
      return { success: true }
    }
    return origRpc(...p)
  }

  await start()
  await mobile.open('A', 'conv')
  mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(store.saved.has('mobile.1.A.cache'))
  assert.ok(store.saved.has('mobile.1.A.chat.conv'))
  const shellJson = JSON.parse(store.saved.get('mobile.1.A.cache')!)
  assert.equal(shellJson.schema, 2)
  assert.deepEqual(shellJson.chatIds, ['conv'])
  assert.equal(shellJson.chats, undefined)

  // Calling flush again without changes performs zero redundant disk writes
  writes.length = 0
  mobile.prepareBackground?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(writes.length, 0)

  await mobile.updateConversation?.('A', 'conv', { title: 'Renamed', pinned: true })
  const forked = await mobile.forkConversation?.('A', 'conv', 'm1', { createWorktree: true })
  assert.deepEqual(forked, { id: 'conv-forked', warning: 'Worktree created' })
  await mobile.compressContext?.('A', 'conv')
  await mobile.clearContext?.('A', 'conv')
  await mobile.deleteConversation?.('A', 'conv')
  assert.equal(host('A').chats.conv, undefined)
  assert.deepEqual(
    calls.map((c) => c.cmd),
    [
      'chat_update_conversation',
      'chat_fork_conversation',
      'chat_compress_context',
      'chat_clear_context',
      'chat_delete_conversation',
    ],
  )
})
