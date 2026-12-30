/** Test-only bridge for the same TypeScript state owner as the app. No system account or external model. */
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { makeDirectorySnapshot, feed } from '../src/ui/feed'
import { rows } from '../src/ui/catalog'
import { createMobile } from '../src/core/mobile'
import type { Transport, TransportEvent, Catalog } from '../modules/kivio-transport'
import type { Host } from '../src/core/types'

async function main() {
  process.env.KIVIO_CORE_LAB = '1'
  process.env.KIVIO_LAB_TOOLS = '1'
  const { setup, client } = await import('./hosts.mjs')
  const fixtures = await Promise.all([setup('A', 0), setup('B', 0)])
  const pin = async (lab: (typeof fixtures)[number]) => {
    const { publicKey } = await lab.rpc('device_push_key')
    return 'p256:' + createHash('sha256').update(publicKey).digest('base64url')
  }
  const pins = await Promise.all(fixtures.map(pin))
  const catalog: Catalog = {
    account: null,
    hosts: fixtures.map((h, i) => ({
      id: h.label,
      environmentId: h.environmentId,
      hostKeyId: pins[i],
      subjectId: h.subjectId,
      kind: 'direct',
      label: h.label,
      verificationCode: '',
      base: h.origin,
    })),
  }
  const files = new Map<string, string>()
  const sockets = new Map<string, WebSocket>()
  let suppressA = false
  let missedFrames = 0
  const workspaceEvents: string[] = []
  let broadcast: (event: TransportEvent) => void = () => {}
  let loseCreate = false,
    createCount = 0
  let dropped = false,
    loseGroup = false,
    loseTransfer = false
  let lostLookup: Record<string, unknown> | undefined
  const server = (key: string) => fixtures.find((h) => h.label === key)!
  const adapter: Partial<Transport> = {
    catalog: async () => catalog,
    refreshLink: async () => catalog,
    read: async (k) => files.get(k) ?? null,
    write: async (k, v) => {
      files.set(k, v)
    },
    removeFile: async (k) => {
      files.delete(k)
    },
    onEvent: (fn) => {
      broadcast = fn
      return () => {
        broadcast = () => {}
      }
    },
    async connect(id, generation) {
      const lab = server(id)
      const d = await lab.descriptor()
      let workspaceWatch = false
      const socket = (await lab.socket()) as WebSocket
      sockets.set(id, socket)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Connection timeout')), 6000)
        socket.onmessage = (e) => {
          const frame = JSON.parse(e.data)
          if (frame.type === 'hello') {
            clearTimeout(timer)
            assert.equal(frame.environmentId, d.environmentId)
            assert.equal(frame.protocolVersion, 1)
            workspaceWatch = frame.workspaceWatch === true
            for (const event of [
              'device-notifications-changed',
              'bots-changed',
              'scheduled-tasks-changed',
              'automation-run',
              'automation-changed',
              'bot-peer-changed',
              'bot-direct-message-changed',
              'chat-protocol-channel-reset',
            ])
              socket.send(JSON.stringify({ type: 'listen', event }))
            resolve()
          } else {
            if (id === 'A' && suppressA) {
              missedFrames++
              return
            }
            if (id === 'A' && frame.type === 'workspace_activity') workspaceEvents.push(frame.state)
            broadcast({ id, generation, frame })
          }
        }
        socket.onerror = () => reject(new Error('Socket failed'))
        socket.onclose = () => broadcast({ id, generation, frame: { type: 'disconnected' } })
      })
      return { ...d, workspaceWatch, scopes: lab.scopes, subjectId: lab.subjectId, hostKeyId: await pin(lab) }
    },
    async disconnect(id) {
      sockets.get(id)?.close()
    },
    async checkConnection(id) {
      const socket = sockets.get(id)
      assert.equal(socket?.readyState, WebSocket.OPEN)
      const descriptor = await server(id).descriptor()
      assert.equal(descriptor.environmentId, server(id).environmentId)
      assert.equal(socket, sockets.get(id))
    },
    async shell(id) {
      return server(id).call('/api/v1/shell')
    },
    async subscribe(id, g, resumeFrom) {
      sockets.get(id)?.send(JSON.stringify({ type: 'subscribe_shell', ackWindow: 16, resumeFrom }))
    },
    async workspaceWatch(id, g, watchId, workdir, paths) {
      const frame = watchId
        ? { type: 'workspace_watch', id: watchId, workdir, paths }
        : { type: 'workspace_unwatch' }
      sockets.get(id)!.send(JSON.stringify(frame))
    },
    async ack(id, g, sequence) {
      sockets.get(id)?.send(JSON.stringify({ type: 'shell_ack', sequence }))
    },
    async rpc(id, g, cmd, args, commandId) {
      const result = await server(id).rpc(cmd, args, commandId)
      if (cmd === 'chat_create_conversation') {
        createCount++
        if (loseCreate) {
          lostLookup = { cmd, args, commandId }
          loseCreate = false
          throw new Error('Lost creation receipt')
        }
      }
      if (cmd === 'bot_group_post' && loseGroup) {
        loseGroup = false
        throw new Error('Lost group receipt')
      }
      if (
        cmd === 'bots_transfer_host' &&
        loseTransfer &&
        (args.input as { action: string }).action === 'send'
      ) {
        loseTransfer = false
        throw new Error('Lost transfer receipt')
      }
      if (cmd === 'chat_send_message' && dropped) {
        dropped = false
        throw new Error('Lost response')
      }
      return result
    },
  }
  const mobile = createMobile(adapter as Transport, randomUUID, 3)
  async function wait(label: string, fn: () => unknown, deadline = 12000) {
    const until = Date.now() + deadline
    while (!fn()) {
      if (Date.now() > until) throw new Error('Timed out: ' + label)
      await sleep(35)
    }
  }
  const host = (key: string): Host => mobile.snapshot().hosts.find((h) => h.key === key)!
  await mobile.start()
  await wait('both project catalogs', () =>
    ['A', 'B'].every((k) => host(k)?.projects.length && host(k)?.tasks.length),
  )
  for (const key of ['A', 'B']) {
    const h = host(key)
    assert.equal(h.projects[0].id, 'proj_shared')
    assert.equal(h.bots.length, 1)
    assert.ok(h.writable)
    assert.equal(await mobile.botChat(key, h.bots[0].id), server(key).bot)
    assert.ok((await mobile.agents(key, 'proj_shared')).some((a) => a.id === 'builtin'))
    assert.ok(Array.isArray(await mobile.skills(key)))
    assert.ok((await mobile.usage(key, '7d')).sampledAt > 0)
    assert.deepEqual(await mobile.runs(key, h.tasks[0]), [])
  }
  console.log('PASS authenticated WS, projects, Bot, Agent catalog, scheduled task history')
  // Native Link is covered separately. Here a second independent DPoP key
  // exercises the shared app projection against exactly the same live Host.
  const a = fixtures[0]
  const alternate = { ...a, ...(await client(a.origin, a.pairCode())), label: 'A-link' }
  assert.notEqual(alternate.subjectId, a.subjectId)
  assert.equal(await pin(alternate), pins[0])
  assert.notEqual(pins[0], pins[1])
  fixtures.push(alternate)
  catalog.account = { email: 'lab@example.invalid', relay: 'https://example.invalid' }
  catalog.hosts.push({
    ...catalog.hosts[0],
    id: alternate.label,
    kind: 'link',
    subjectId: alternate.subjectId,
  })
  await mobile.refresh()
  const routes = () => mobile.snapshot().routes ?? mobile.snapshot().hosts
  await wait(
    'all three DPoP routes',
    () =>
      routes().length === 3 &&
      routes().every(
        (h) => h.projects.length && h.tasks.length && h.threads.length && h.bots.length && h.inboxReady,
      ),
  )
  const view = makeDirectorySnapshot()(mobile.snapshot())
  assert.equal(view.hosts.length, 2)
  assert.equal(rows(view.hosts, 0, '', new Set()).length, 2)
  assert.equal(rows(view.hosts, 1, '', new Set()).length, 2)
  assert.equal(feed(view.hosts).bots.length, 2)
  assert.equal(view.hosts.flatMap((h) => h.tasks).length, 2)
  assert.equal(new Set(view.hosts.map((h) => h.projects[0].id)).size, 1)
  const shared = view.hosts.find((h) => h.environmentId === a.environmentId)!
  assert.equal(shared.threads.filter((t) => t.id === a.conversationId).length, 1)
  await Promise.all([mobile.open(a.label, a.conversationId), mobile.open(alternate.label, a.conversationId)])
  const prompt = a.send('LAB_ASK')
  await wait(
    'matching requests on both routes',
    () =>
      routes().filter(
        (h) =>
          h.environmentId === a.environmentId &&
          h.pending.length &&
          h.notices.some((n) => n.conversationId === a.conversationId && n.kind === 'question'),
      ).length === 2,
  )
  const sameHost = mobile.snapshot().hosts.filter((h) => h.environmentId === a.environmentId)
  assert.equal(feed(sameHost).pending.length, 1)
  const inbox = feed(sameHost).inbox.filter((r) => r.notice?.conversationId === a.conversationId)
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].notice?.interactionId, sameHost[0].pending[0].interactionId)
  assert.equal(inbox[0].notice?.runId, sameHost[0].pending[0].runId)
  assert.equal(
    sameHost.reduce((n, h) => n + h.unread, 0),
    (await a.rpc('device_notifications')).unread,
  )
  await mobile.answer(sameHost[0].key, sameHost[0].pending[0], { scope: { selectedOptionIds: ['wifi'] } })
  await prompt
  await wait('both routes resolved', () => routes().every((h) => h.pending.length === 0))
  catalog.hosts.pop()
  catalog.account = null
  await mobile.refresh()
  assert.equal(routes().length, 2)
  assert.ok(host('A')?.writable)
  console.log(
    'PASS two DPoP paths on A, equal project IDs on B, unique devices, tasks, rows, Bots, questions, notices and unread count',
  )
  const create = { agentId: 'builtin', model: 'lab-model', providerId: 'lab', projectId: 'proj_shared' }
  const origin = 'new:' + JSON.stringify([create.projectId, null])
  await mobile.draft('A', origin, 'first draft')
  loseCreate = true
  await assert.rejects(mobile.create('A', create))
  await assert.rejects(mobile.create('A', create))
  const lost = host('A').deliveries.at(-1)!
  assert.equal(lost.state, 'unknown')
  assert.ok(lostLookup)
  await assert.rejects(alternate.rpc('kivio_command_status', lostLookup), /HTTP 409/)
  console.log('PASS second proof key on same environment cannot confirm first key’s command')
  mobile.stop()
  await mobile.start()
  await wait('created conversation after restart', () =>
    host('A')?.deliveries.some((e) => e.id === lost.id && e.state === 'accepted'),
  )
  const restoredTopic = host('A').deliveries.find((e) => e.id === lost.id)!
  assert.equal(restoredTopic.originId, origin)
  assert.equal(host('A').drafts[origin], 'first draft')
  assert.equal(host('B').drafts[origin], undefined)
  await mobile.open('A', restoredTopic.conversationId)
  assert.equal(host('A').chats[restoredTopic.conversationId].projectId, create.projectId)
  assert.equal(createCount, 1)
  await wait('both devices reconnected', () => host('B').status === 'online' && host('A').threads.length)
  console.log('PASS lost creation receipt, restart, original project and draft, only one Host creation')
  const c = await mobile.create('A', {
    agentId: 'builtin',
    model: 'lab-model',
    providerId: 'lab',
    projectId: 'proj_shared',
  })
  // A first message otherwise starts a second model stream for automatic
  // titling, which is independent of the Agent execution being counted.
  await server('A').rpc(
    'chat_update_conversation',
    { conversationId: c, title: 'Streaming test' },
    randomUUID(),
  )
  await mobile.open('A', c)
  const b = server('B').conversationId
  await mobile.open('B', b)
  await mobile.draft('A', c, 'LAB_SEND_FIRST')
  let stream = false
  const unwatch = mobile.subscribe(() => {
    const chat = host('A')?.chats[c]
    if (chat?.runId && chat.messages.some((m) => m.streaming && m.content)) stream = true
  })
  await mobile.send('A', c, 'LAB_SEND_FIRST')
  await wait('assistant response', () =>
    host('A').chats[c].messages.some((m) => m.role === 'assistant' && !m.streaming),
  )
  unwatch()
  assert.ok(stream, 'Must receive streamed text from the Host')
  assert.equal(host('A').drafts[c], undefined)
  assert.equal(server('A').calls(), 1)
  assert.equal(server('B').calls(), 0)
  console.log('PASS create, submit, real streamed reply, target isolation')
  const queued = await mobile.create('A', {
    agentId: 'builtin',
    model: 'lab-model',
    providerId: 'lab',
    projectId: 'proj_shared',
  })
  await server('A').rpc('chat_update_conversation', { conversationId: queued, title: 'Queue' }, randomUUID())
  await mobile.loadAll('A')
  await mobile.open('A', queued)
  await server('A').stop()
  await wait('A disconnected', () => host('A').status !== 'online')
  await mobile.draft('A', c, 'preserved')
  mobile.stop()
  await mobile.start()
  await wait(
    'cold start with A offline',
    () => host('A')?.status === 'offline' && host('B')?.status === 'online' && host('B').projects.length,
  )
  await mobile.open('B', b)
  assert.equal(host('A').drafts[c], 'preserved')
  dropped = true
  await assert.rejects(mobile.send('B', b, 'LAB_SEND_SECOND'))
  assert.equal(host('B').deliveries.at(-1)?.state, 'unknown')
  await mobile.reconcile('B')
  assert.equal(host('B').deliveries.at(-1)?.state, 'accepted')
  assert.equal(server('B').calls(), 1)
  await server('A').start()
  await mobile.retry('A')
  await wait('A resumed', () => host('A').status === 'online')
  assert.equal(host('A').drafts[c], 'preserved')
  assert.equal(server('A').calls(), 1)
  console.log('PASS cold start with A offline, B receipt loss and reconciliation, A reconnect, scoped drafts')
  await mobile.loadAll('A')
  await mobile.open('A', queued)
  await server('A').stop()
  await wait('second A outage', () => host('A').status === 'offline')
  await mobile.send('A', queued, 'one')
  await mobile.send('A', queued, 'two')
  const order = host('A')
    .deliveries.filter((d) => d.state === 'queued')
    .map((d) => d.messageId)
  assert.equal(order.length, 2)
  await server('A').start()
  await mobile.retry('A')
  await wait(
    'two ordered sends',
    () =>
      host('A').deliveries.filter(
        (d) => d.state === 'accepted' && d.command === 'chat_send_message' && d.conversationId === queued,
      ).length === 2,
    20000,
  )
  await mobile.open('A', queued)
  assert.deepEqual(
    host('A')
      .chats[queued].messages.filter((m) => m.role === 'user')
      .map((m) => m.id),
    order,
  )
  const filesToSend = [
    { name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('short file').toString('base64') },
  ]
  await mobile.draftUploads('A', queued, filesToSend)
  const progress: number[] = []
  await mobile.send('A', queued, 'See attached', filesToSend, undefined, (n) => progress.push(n))
  assert.deepEqual(progress, [1])
  await wait('uploaded file', () => host('A').chats[queued].messages.some((m) => m.attachments?.length))
  assert.ok(!host('A').uploads[queued])
  console.log('PASS short outage FIFO, original message IDs, attachment upload and draft cleanup')
  await wait('no active attachment run', () => !host('A').chats[queued].runId)
  await mobile.draftUploads('A', queued, filesToSend)
  dropped = true
  await assert.rejects(mobile.send('A', queued, 'Receipt loss', filesToSend))
  assert.equal(host('A').deliveries.at(-1)?.state, 'unknown')
  assert.equal(host('A').uploads[queued].length, 1)
  await mobile.reconcile('A')
  assert.equal(host('A').deliveries.at(-1)?.state, 'accepted')
  assert.ok(!host('A').uploads[queued])
  assert.ok(![...files.values()].some((v) => v.includes(filesToSend[0].base64)))
  console.log('PASS attachment receipt reconciliation removes only the accepted local upload')
  await mobile.open('A', queued)
  await wait('settled before disconnect', () => !host('A').chats[queued].runId)
  mobile.setActive(true, false)
  assert.equal(host('B').status, 'offline')
  assert.ok(host('A').canQueue)
  await mobile.send('A', queued, 'offline in foreground')
  const local = host('A').deliveries.at(-1)!
  assert.equal(local.state, 'queued')
  mobile.setActive(false, false)
  assert.equal(host('A').canQueue, false)
  mobile.setActive(true, false)
  assert.equal(host('A').deliveries.at(-1)!.state, 'queued')
  mobile.setActive(true, true)
  await wait(
    'both devices restored after full outage',
    () =>
      host('B').status === 'online' &&
      host('A').deliveries.some((e) => e.id === local.id && e.state === 'accepted'),
    20000,
  )
  await mobile.open('A', queued)
  assert.equal(host('A').chats[queued].messages.filter((m) => m.id === local.messageId).length, 1)
  assert.ok(!host('B').deliveries.some((d) => d.id === local.id))
  console.log(
    'PASS foreground total network loss, suspend, return offline, resume once on the original device',
  )
  const question = server('A').conversationId
  await mobile.open('A', question)
  // Simulate notifications lost in transit without closing the socket. A
  // desktop-originated message must arrive once via the focused cursor.
  mobile.setActive(true, true, 'wifi')
  const beforeHandoff = sockets.get('A')
  const marker = 'LAB_HANDOFF_' + randomUUID()
  const occurrences = () => host('A').chats[question].messages.filter(m => m.content === marker).length
  suppressA = true
  try {
    await server('A').send(marker)
    await wait('frame intercepted on the old route', () => missedFrames > 0)
    assert.equal(occurrences(), 0)
  } finally {
    suppressA = false
  }
  mobile.setActive(true, true, 'cellular')
  await wait('cursor repaired after handoff', () => occurrences() > 0, 5000)
  assert.equal(occurrences(), 1)
  assert.equal(sockets.get('A'), beforeHandoff)
  assert.equal(host('B').chats[b]?.messages.some(m => m.content === marker) ?? false, false)
  console.log('PASS live route handoff, missed desktop message recovered once on the same socket and correct host')
  const answering = server('A').send('LAB_ASK')
  await wait('pending question', () => host('A').pending.find((r) => r.questions?.length), 20000)
  const pending = host('A').pending.find((p) => p.questions?.length)!
  await mobile.answer('A', pending, { scope: { selectedOptionIds: ['wifi'] } })
  await answering
  await wait('resolved', () => !host('A').pending.length)
  await assert.rejects(mobile.answer('A', pending, { scope: { selectedOptionIds: ['both'] } }))
  console.log('PASS Host ask_user, answer by original ID, duplicate answer blocked')
  const desktop = server('A').send('LAB_ASK')
  await wait(
    'next pending question',
    () => host('A').pending.find((p) => p.conversationId === question && p.questions?.length),
    20000,
  )
  const fresh = host('A').pending.find((p) => p.conversationId === question)!
  await assert.rejects(mobile.answer('A', pending, { scope: { selectedOptionIds: ['both'] } }))
  assert.notEqual(fresh.interactionId, pending.interactionId)
  assert.equal(fresh.conversationId, pending.conversationId)
  assert.equal(host('A').pending[0].interactionId, fresh.interactionId)
  await assert.rejects(
    server('A').rpc(
      'chat_submit_user_choice',
      {
        interactionId: pending.interactionId,
        answers: { scope: { selectedOptionIds: ['both'] } },
        skipped: false,
      },
      randomUUID(),
    ),
  )
  const currentRequests = await server('A').rpc('device_pending_interactions')
  assert.ok(currentRequests.some((r: { interactionId: string }) => r.interactionId === fresh.interactionId))
  await server('A').rpc(
    'chat_submit_user_choice',
    {
      interactionId: fresh.interactionId,
      answers: { scope: { selectedOptionIds: ['wifi'] } },
      skipped: false,
    },
    randomUUID(),
  )
  await assert.rejects(mobile.answer('A', fresh, { scope: { selectedOptionIds: ['both'] } }))
  await desktop
  await wait('desktop choice resolved', () => !host('A').pending.length)
  console.log(
    'PASS old choice rejected for same-topic next request and mobile cannot replace another client’s answer',
  )
  const dock = (cmd: `dock_${string}`, args: Record<string, unknown>) => mobile.development('A', cmd, args)
  const workdir = await dock('dock_resolve_cwd', { conversationId: c })
  assert.equal(workdir, host('A').projects[0].workspaceRoot)
  const caps = (await dock('dock_capabilities', { workdir })) as {
    terminal: boolean
    filePages: boolean
    projectPreview: boolean
  }
  const list = (await dock('dock_fs_list', { workdir, path: 'src' })) as { entries: { path: string }[] }
  assert.ok(list.entries.some((x) => x.path === 'src/delivery.ts'))
  const file = (await dock('dock_fs_read', { workdir, path: 'src/delivery.ts' })) as { content: string }
  assert.ok(file.content.includes('reconcile('))
  if (caps.filePages) {
    const page = (path: string, offset: number) =>
      dock('dock_fs_page', { workdir, path, offset }) as Promise<{
        binary: boolean
        content: string
        next: number
        size: number
      }>
    const first = await page('long.txt', 0),
      last = await page('long.txt', first.next)
    assert.equal(first.next, 65535)
    assert.equal(last.content, '界' + '尾'.repeat(5000))
    assert.equal(last.next, first.size)
    assert.equal((await page('binary.bin', 0)).binary, true)
    await assert.rejects(page('../outside.txt', 0))
    console.log('PASS segmented UTF-8, binary fallback, path boundary')
  }
  const diff = (await dock('dock_git_diff', { workdir, mode: 'working_tree' })) as { patch: string }
  assert.ok(diff.patch.includes('+  return reconcile('))
  await assert.rejects(mobile.development('B', 'dock_fs_list', { workdir }))
  console.log('PASS Host-authorized directory, file, Git Diff and cross-device directory boundary')
  if (process.env.KIVIO_LAB_WATCH === '1') {
    assert.equal(host('A').capabilities.workspaceWatch, true)
    assert.equal(typeof workdir, 'string')
    const location = { workdir: String(workdir), conversationId: c, path: 'src', search: '' }
    let files: string[] = []
    const stop = mobile.watchFiles('A', location, ({ data }) => {
      files = data?.entries.map((item) => item.path) ?? []
    })
    try {
      await wait('file watch ready', () => workspaceEvents.includes('ready') && files.includes('src/delivery.ts'))
      // A separate authorized caller changes only this temporary fixture. Require
      // a real change frame as well as the refreshed list, before any fallback poll.
      const path = 'src/watch.txt'
      await server('A').rpc('dock_fs_create', { workdir, path, kind: 'file' }, randomUUID())
      await wait('file added', () => workspaceEvents.includes('changed') && files.includes(path))
      const toPath = 'src/renamed.txt'
      await server('A').rpc('dock_fs_rename', { workdir, fromPath: path, toPath }, randomUUID())
      await wait('file renamed', () => !files.includes(path) && files.includes(toPath))
      assert.ok(!workspaceEvents.includes('unavailable'))
    } finally {
      stop()
    }
    console.log('PASS authenticated mobile workspace watch, real Host creation and rename')
  }
  if (process.env.KIVIO_LAB_PREVIEW === '1') {
    assert.equal(caps.projectPreview, true)
    const testPage = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        '<html><title>Demo</title><body><button id="lab"></button><script>document.querySelector("#lab").textContent="Check "+location.pathname.substring(1)</script></body></html>',
      )
    })
    try {
      testPage.listen(0, '127.0.0.1')
      await once(testPage, 'listening')
      const address = testPage.address()
      assert.ok(address && typeof address === 'object')
      const view = (url: string) =>
        dock('dock_project_preview', { workdir, conversationId: c, action: { url } }) as Promise<{
          imagePngBase64: string
          elements: Array<{ name: string; role: string }>
        }>
      for (const bad of ['file:///tmp/test', 'https://example.invalid', 'http://user:password@localhost/'])
        await assert.rejects(view(bad))
      for (const hostName of ['127.0.0.1', 'localhost']) {
        const page = await view('http://' + hostName + ':' + address.port + '/' + hostName)
        assert.equal(
          Buffer.from(page.imagePngBase64, 'base64').subarray(0, 8).toString('hex'),
          '89504e470d0a1a0a',
        )
        assert.ok(page.elements.some((e) => e.role === 'button' && e.name === 'Check ' + hostName))
      }
      console.log('PASS live Chromium loopback preview (IP, localhost), JS controls, PNG, disallowed origins')
    } finally {
      testPage.close()
    }
  }
  assert.ok(caps.terminal, 'Host must expose authorized terminal')
  const { sessionId } = (await dock('dock_terminal_create', {
    workdir,
    conversationId: c,
    cols: 80,
    rows: 25,
  })) as { sessionId: string }
  const terminal = { sessionId, workdir }
  await dock('dock_terminal_resize', { ...terminal, cols: 88, rows: 30 })
  // Match the host shell. The command echo alone must not contain the expected result.
  const command = process.platform === 'win32' ? '"MOBILE-" + "OK"\r' : 'printf "MOBILE-%s\\n" OK\r'
  await dock('dock_terminal_write', { ...terminal, data: command })
  let output = '',
    cursor = 0
  for (let i = 0; i < 80 && !output.includes('MOBILE-OK'); i++) {
    const page = (await dock('dock_terminal_read', { ...terminal, cursor })) as {
      data: string
      cursor: number
    }
    output += Buffer.from(page.data, 'base64').toString()
    cursor = page.cursor
    await sleep(60)
  }
  assert.ok(output.includes('MOBILE-OK'))
  await mobile.retry('A')
  const restored = (await dock('dock_terminal_read', { ...terminal, cursor: 0 })) as { data: string }
  assert.ok(Buffer.from(restored.data, 'base64').toString().includes('MOBILE-OK'))
  await dock('dock_terminal_close', terminal)
  assert.ok(![...files.values()].some((v) => v.includes('printf')))
  console.log('PASS PTY open, resize, one-shot input, resume output after reconnect, close')
  const botId = host('A').bots[0].id
  const topic = await mobile.botChat('A', botId, 'Lab topic')
  await mobile.open('A', topic)
  const memory = await mobile.memory('A', botId)
  await mobile.saveMemory('A', botId, { ...memory, content: memory.content + '\nLab note\n' })
  assert.ok((await mobile.memory('A', botId)).content.includes('Lab note'))
  assert.ok(Array.isArray(await mobile.items('A', botId)))
  assert.ok(Array.isArray(await mobile.collaborations('A', botId)))
  assert.ok(Array.isArray(await mobile.connectors('A', botId)))
  console.log('PASS Bot topic, guarded memory update, items, collaboration and connector catalog')
  if (host('A').capabilities.botGroups) {
    const recipients = await Promise.all(
      ['Reviewer', 'Editor'].map(async (name) => {
        const result = await server('A').rpc(
          'bots_create',
          { input: { name, runtime: { providerId: 'lab', model: 'lab-model' }, includeSchedules: false } },
          randomUUID(),
        )
        return { botId: result.homeConversation.bot_id, conversationId: result.homeConversation.id }
      }),
    )
    await mobile.loadAll('A')
    await wait('group targets', () => recipients.every((r) => host('A').bots.some((b) => b.id === r.botId)))
    const spec = {
      title: 'Peer review',
      conversationId: topic,
      members: recipients,
      body: 'LAB_GROUP',
      purpose: 'question' as const,
    }
    await assert.rejects(mobile.postGroup('A', botId, { ...spec, members: [recipients[0], recipients[0]] }))
    const attempt = {
      ...spec,
      botId,
      postId: randomUUID(),
      members: [recipients[0], { ...recipients[1], conversationId: b }],
    }
    await assert.rejects(server('A').rpc('bot_group_post', { input: attempt }, randomUUID()))
    assert.deepEqual(await mobile.groups('A', botId), [])
    loseGroup = true
    await assert.rejects(mobile.postGroup('A', botId, spec))
    await assert.rejects(mobile.postGroup('A', botId, spec), /UNKNOWN/)
    assert.equal(host('A').deliveries.at(-1)?.state, 'unknown')
    await mobile.reconcile('A')
    assert.equal(host('A').deliveries.at(-1)?.state, 'accepted')
    const first = (await mobile.groups('A', botId))[0]
    assert.equal(first.conversationId, topic)
    assert.equal(first.posts.length, 1)
    assert.equal(first.posts[0].deliveries.filter((d) => d.sender === botId).length, 2)
    const replay = { input: { ...spec, botId, postId: first.posts[0].id } }
    await server('A').rpc('bot_group_post', replay, randomUUID())
    await assert.rejects(
      server('A').rpc('bot_group_post', { input: { ...replay.input, body: 'changed' } }, randomUUID()),
    )
    let done = false
    for (let i = 0; i < 50; i++) {
      const [group] = await mobile.groups('A', botId)
      assert.equal(group.posts[0].deliveries.filter((d) => d.sender === botId).length, 2)
      if (group.posts[0].deliveries.filter((d) => d.body === 'GROUP_REPLY').length === 2) {
        done = true
        break
      }
      await sleep(300)
    }
    assert.ok(done, 'Expected replies from both Bot mailboxes')
    await mobile.postGroup('A', botId, { ...spec, id: first.id, body: 'Follow up' })
    assert.equal((await mobile.groups('A', botId))[0].posts.length, 2)
    console.log(
      'PASS group target constraints, atomic Host outboxes, deduplication, two independent replies, follow-up',
    )
  }
  const toBotId = host('B').bots[0].id
  assert.ok(await mobile.transferable('A', botId, 'B', toBotId), 'Single-task Host route should be available')
  loseTransfer = true
  await assert.rejects(mobile.transfer('A', botId, 'B', toBotId, 'LAB_WORKBENCH', 'question'))
  assert.equal(host('A').deliveries.at(-1)?.state, 'unknown')
  mobile.stop()
  let returned = false
  for (let i = 0; i < 50; i++) {
    const list = await server('A').rpc('bots_transfer_host', { input: { action: 'list' } })
    assert.equal(list.items.length, 1)
    if (list.items[0].status === 'delivered') {
      returned = true
      break
    }
    await sleep(500)
  }
  assert.ok(returned, 'Host must deliver after client exit')
  await mobile.start()
  await wait('restored', () => host('A')?.status === 'online' && host('A')?.tasks.length)
  await wait('reconcile after client restart', () =>
    host('A').deliveries.some((d) => d.command === 'bots_transfer_host' && d.state === 'accepted'),
  )
  const crossDevice = (await mobile.collaborations('A', botId)).filter((job) => job.targetEnvironmentId)
  assert.equal(crossDevice.length, 1)
  const reply = crossDevice[0]
  assert.equal(reply.targetEnvironmentId, host('B').environmentId)
  assert.equal(reply.recipient, toBotId)
  assert.equal(reply.conversationId, server('A').bot)
  await mobile.open('A', reply.conversationId!, reply.replyMessageId)
  assert.equal(
    host('A').chats[reply.conversationId!].messages.filter((m) => m.id === reply.replyMessageId).length,
    1,
  )
  assert.ok(![...files.values()].some((v) => v.includes('targetKey') || v.includes('sourceKey')))
  console.log('PASS one-task transfer, controller exit, Host-only reply to original Bot, correlated history')
  await mobile.open('A', question)
  const task = host('A').tasks.find((x) => x.kind === 'schedule')!
  await mobile.control('A', task, 'enable')
  await wait('scheduled task enabled', () => host('A').tasks.some((x) => x.id === task.id && x.enabled))
  await mobile.control('A', task, 'run')
  await mobile.control('A', task, 'disable')
  assert.ok((await mobile.runs('A', task)).length)
  console.log('PASS schedule enable, run once, pause, history')
  const automation = await server('A').rpc(
    'automation_save',
    {
      automation: {
        name: 'Dry workflow',
        enabled: false,
        nodes: [
          { id: 't', type: 'trigger.manual', data: {} },
          { id: 'a', type: 'action.set', data: { set: { fields: [{ key: 'done', value: 'ok' }] } } },
        ],
        edges: [{ id: 'e', source: 't', target: 'a' }],
      },
    },
    randomUUID(),
  )
  await mobile.refresh()
  await wait('automation in catalog', () => host('A').tasks.some((x) => x.id === automation.id))
  const graph = host('A').tasks.find((x) => x.id === automation.id)!
  assert.equal(graph.kind, 'automation')
  await mobile.control('A', graph, 'enable')
  await mobile.control('A', graph, 'run')
  let execution
  for (let i = 0; i < 30; i++) {
    const [result] = await mobile.runs('A', graph)
    if (result?.finishedAt) {
      execution = await mobile.runDetail('A', graph, result.id)
      break
    }
    await sleep(100)
  }
  assert.ok(execution?.steps?.some((step) => step.name.includes('action.set')))
  await mobile.control('A', graph, 'disable')
  console.log('PASS automation enable, manual run, per-step result and pause')
  if (host('A').capabilities.conditionalAutomationCancel) {
    const delayed = await server('A').rpc(
      'automation_save',
      {
        automation: {
          name: 'Slow workflow',
          enabled: true,
          nodes: [
            { id: 't', type: 'trigger.manual', data: {} },
            { id: 'd', type: 'logic.delay', data: { delay: { seconds: 6 } } },
          ],
          edges: [{ id: 'e', source: 't', target: 'd' }],
        },
      },
      randomUUID(),
    )
    await mobile.refresh()
    const current = () => host('A').tasks.find((x) => x.id === delayed.id)
    await wait('delay registered', current)
    const activeRun = () => server('A').rpc('automation_active_run', { id: delayed.id })
    async function startDelay(previousId?: string) {
      await mobile.control('A', current()!, 'run')
      const run = await activeRun()
      assert.equal(run?.status, 'running')
      assert.equal(run.automationId, delayed.id)
      assert.notEqual(run.id, previousId)
      const history = await mobile.runs('A', current()!)
      const catalog = await server('A').rpc('automation_list', {})
      const summary = catalog.find((t: { id: string }) => t.id === delayed.id)
      if (previousId) {
        const previous = history.find((r) => r.id === previousId)
        const latest = history.find((r) => r.id === run.id)
        assert.equal(previous?.status, 'cancelled')
        assert.equal(latest?.status, 'running')
        assert.ok(previous?.startedAt && latest?.startedAt)
        console.log(
          'CHECK rapid restart',
          'gap_ms=' + (latest.startedAt - previous.startedAt),
          'active=' + run.status,
          'history_head=' + history[0].status,
          'catalog=' + summary?.lastRunStatus,
        )
      }
      assert.equal(history[0].id, run.id, 'active run must be first in history')
      assert.equal(summary?.lastRunStatus, 'running', 'catalog must show the active run')
      await wait('mobile shows the exact active run', () => current()?.runId === run.id)
      return current()!
    }
    // Restart immediately. Delaying until the next second masks a legacy Host sorting defect.
    const first = await startDelay()
    await mobile.control('A', first, 'cancel')
    for (let i = 0; i < 90 && (await activeRun()); i++) await sleep(100)
    assert.ok(!(await activeRun()))
    const active = await startDelay(first.runId)
    await assert.rejects(
      server('A').rpc('automation_cancel_run', { id: delayed.id, expectedRunId: first.runId }, randomUUID()),
    )
    await assert.rejects(mobile.control('A', first, 'cancel'), /STALE/)
    assert.equal((await activeRun()).id, active.runId)
    await mobile.control('A', active, 'cancel')
    for (let i = 0; i < 90 && (await activeRun()); i++) await sleep(100)
    assert.ok(!(await activeRun()))
    const history = await mobile.runs('A', active)
    assert.equal(history.length, 2)
    assert.ok(history.every((run) => run.status === 'cancelled'))
    console.log('PASS conditional automation cancellation, stale run refused by Host')
  }
  if (host('A').canStop) {
    const slow = server('A').send('LAB_SLOW')
    await wait('active run', () => host('A').chats[question]?.runId)
    const stale = host('A').chats[question].runId!
    await mobile.stopRun('A', question, stale)
    await slow
    await wait('stopped', () => !host('A').chats[question]?.runId)
    const again = server('A').send('LAB_SLOW')
    await wait('new run', () => host('A').chats[question]?.runId)
    const active = host('A').chats[question].runId!
    assert.notEqual(stale, active)
    await assert.rejects(
      server('A').rpc('chat_stop_run', { conversationId: question, expectedRunId: stale }, randomUUID()),
    )
    assert.equal(host('A').chats[question].runId, active)
    await mobile.stopRun('A', question, active)
    await again
    console.log('PASS conditional stop and stale stop rejected while a new run continued')
  }
  await mobile.draft('B', b, 'survives other device revocation')
  await mobile.draft('A', c, 'temporary')
  await mobile.draftUploads('A', c, filesToSend)
  await server('A').call('/api/v1/auth/logout', {})
  await wait(
    'scoped purge after Host revocation',
    () => !host('A') && ![...files.keys()].some((k) => k.includes('.A.')),
  )
  assert.equal(host('B').drafts[b], 'survives other device revocation')
  assert.equal(host('B').status, 'online')
  console.log('PASS server revocation via WS clears A drafts, files, caches and intents, preserves online B')
  mobile.stop()
  for (const socket of sockets.values()) socket.close()
  process.exit(0)
}
main().catch((error) => {
  // No HTTP request objects, auth metadata, user data or assertion payloads.
  console.error(
    'FAIL',
    error.name,
    String(error.message).split('\n')[0].slice(0, 100),
    error.stack
      ?.split('\n')
      .filter((line: string) => line.includes('src/core/') || line.includes('core-lab.ts'))
      .join('\n'),
  )
  process.exit(1)
})
