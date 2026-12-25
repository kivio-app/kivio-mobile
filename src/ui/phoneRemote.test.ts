import test from 'node:test'
import {
  openToolRow,
  parseQuickUrl,
  quickRoute,
  retryToolHost,
  toolAvailability,
  toolHosts,
  toolRows,
} from './quickAccess'
import assert from 'node:assert/strict'
import type { Host } from '../core/types'
import {
  awaitingDirectory,
  decideComputer,
  dispatchComputer,
  dispatchOutcome,
  mayHandoff,
  refreshDestinations,
  remoteBotTarget,
  visibleDestinations,
  resolveOpening,
  resolveWorkspace,
  type ComputerGoal,
} from './phoneRemote'
import { resolveTarget, returnToDraft } from './routes'

function workstation(key = 'win'): Host {
  return {
    key,
    label: key,
    machine: key,
    environmentId: 'environment-' + key,
    hostKeyId: 'peer-' + key,
    directoryReady: true,
    status: 'online',
    writable: true,
    full: true,
    canStop: true,
    os: 'Windows',
    kind: 'direct',
    base: 'https://example.invalid',
    capabilities: {},
    sets: [],
    tasks: [],
    notices: [],
    unread: 0,
    notificationsEnabled: false,
    pending: [],
    chats: {},
    drafts: {},
    uploads: {},
    deliveries: [],
    bots: [],
    threads: [
      { id: 'id', title: 'mobile', projectId: 'a', updatedAt: 1, createdAt: 1, status: 'idle' },
      {
        id: 'gone',
        title: 'unused',
        projectId: 'a',
        archived: true,
        status: 'idle',
        updatedAt: 0,
        createdAt: 0,
      },
    ],
    projects: [{ id: 'a', name: 'Kivio' }],
  }
}
test('a pending Bot decision stays on its original remote host and run', () => {
  const host = workstation()
  const request = {
    name: 'chat' as const, hostId: host.key, conversationId: 'id',
    messageId: 'message', interactionId: 'question', runId: 'active-run',
  }
  const target = remoteBotTarget(request)!
  assert.ok('hostId' in target)
  assert.deepEqual(resolveTarget(host, target), { ...request, fromEvent: true })
})

test('Bots routes use a paired directory entry or connection flow and never create a phone role', () => {
  const host = workstation()
  const target = remoteBotTarget({ name: 'bot', hostId: host.key, id: 'on-host' })!
  assert.ok('hostId' in target)
  assert.deepEqual(target, { hostId: host.key, phoneBotId: 'on-host' })
  assert.equal(resolveTarget(host, target), undefined)
  assert.deepEqual(remoteBotTarget({ name: 'link' }), { phonePair: 'link' })
  assert.deepEqual(remoteBotTarget({ name: 'pair', scanNow: true }), { phonePair: 'scan' })
})

const goal: ComputerGoal = {
  tool: 'computer',
  entity: 'project',
  target: 'Kivio',
  delivery: 'terminal',
  prompt: '刚才在做的 Kivio，在电脑那边给我开个终端，保持原目录。',
}

test('a phone handoff expires at every preparation boundary, including a stale picker selection', async () => {
  for (const boundary of ['picker', 'agents', 'create', 'open', 'write', 'receipt']) {
    const h = workstation()
    let current = boundary !== 'picker'
    const calls: string[] = []
    function step(name: string) {
      calls.push(name)
      if (name === boundary) current = false
    }
    const api: Parameters<typeof dispatchComputer>[0] = {
      snapshot: () => ({ ready: true, hosts: [h], account: null }),
      agents: async () => {
        step('agents')
        return [{ id: 'builtin', name: 'Kivio', models: [] }]
      },
      create: async () => {
        step('create')
        return 'new'
      },
      botChat: async () => assert.fail('unexpected route'),
      open: async (_, id) => {
        step('open')
        h.chats[id] = {
          id, title: 'chat', messages: [], hasMore: false, subagents: [], revision: 1, updatedAt: 1,
        }
      },
      send: async (...args) => {
        step('write')
        const handoff = args[7]!
        handoff.beforeWrite()
        step('receipt')
        handoff.received(true)
      },
    }
    const destination = decideComputer([h], { ...goal, delivery: 'request' })!.matches[0]
    const result = dispatchComputer(api, destination, 'test', () => current)
    const steps = ['picker', 'agents', 'create', 'open', 'write', 'receipt']
    if (boundary === 'receipt') assert.equal((await result).conversationId, 'new')
    else await assert.rejects(result, /SOURCE_CHANGED/)
    assert.deepEqual(calls, steps.slice(1, steps.indexOf(boundary) + 1))
  }
})

test('a resolved send without a matched receipt never confirms the phone handoff', async () => {
  const h = workstation()
  const destination = decideComputer([h], { ...goal, delivery: 'request' })!.matches[0]
  let calls = 0
  const api: Parameters<typeof dispatchComputer>[0] = {
    snapshot: () => ({ ready: true, hosts: [h], account: null }),
    agents: async () => [{ id: 'builtin', name: 'Kivio', models: [] }],
    create: async () => 'new',
    botChat: async () => assert.fail('unexpected route'),
    open: async (_, id) => {
      h.chats[id] = { id, title: 'chat', messages: [], hasMore: false, subagents: [], revision: 1, updatedAt: 1 }
    },
    send: async () => { calls++ },
  }
  await assert.rejects(dispatchComputer(api, destination, 'test'), /UNKNOWN/)
  assert.equal(calls, 1)
  await assert.rejects(dispatchComputer({ ...api, agents: async () => [] }, destination, 'test'), /NO_AGENT/)
  assert.equal(calls, 1)
  for (const failure of ['SOURCE_CHANGED', 'DESTINATION_CHANGED', 'NOT_READY', 'NO_AGENT', 'REJECTED']) {
    assert.equal(dispatchOutcome(Error(failure)), 'changed')
  }
  assert.equal(dispatchOutcome(Error('EXECUTION_FAILED')), 'failed')
  assert.equal(dispatchOutcome(Error('UNKNOWN')), 'unknown')
  assert.equal(dispatchOutcome(Error('timeout')), 'unknown')
})

test('direct PC tools use the same verified project conversation and no text or commands', () => {
  for (const delivery of ['terminal', 'files', 'diff'] as const) {
    const h = workstation()
    const result = decideComputer([h], { ...goal, delivery, objective: 'invented' })!
    assert.equal(result.text, '')
    assert.equal(result.matches.length, 1)
    assert.equal(result.direct, true)
    const point = resolveWorkspace([h], result.matches[0], delivery)!
    assert.deepEqual(resolveTarget(h, point), { name: 'tools', hostId: h.key, id: 'id', initial: delivery })
    assert.equal(resolveTarget({ ...h, hostKeyId: 'replacement' }, point), undefined)
    assert.equal(
      resolveWorkspace([{ ...h, environmentId: 'reinstalled' }], result.matches[0], delivery),
      undefined,
    )
    assert.equal(resolveWorkspace([{ ...h, threads: [] }], result.matches[0], delivery), undefined)
    assert.equal(resolveWorkspace([{ ...h, directoryReady: false }], result.matches[0], delivery), undefined)
    assert.equal(resolveWorkspace([{ ...h, status: 'offline' }], result.matches[0], delivery), undefined)
  }
})
test('generic computer tools prefer the verified Computer workspace with no silent dispatch on ambiguity', () => {
  const h = workstation()
  const other = workstation('Mac')
  const saved = {
    host: h.key,
    environment: h.environmentId,
    peer: h.hostKeyId,
    kind: 'project' as const,
    id: 'a',
  }
  const request: ComputerGoal = { tool: 'computer', delivery: 'files', prompt: '看看电脑的项目文件' }
  const single = decideComputer([h], request, [h], saved)!
  assert.equal(single.direct, true)
  assert.equal(single.matches[0].id, 'id')
  assert.equal(decideComputer([h], request, [h], { ...saved, peer: 'old identity' })?.direct, false)
  assert.equal(decideComputer([h], request, [h], { ...saved, id: 'removed' })?.direct, false)
  assert.equal(decideComputer([h], { ...request, delivery: 'request' }, [h], saved)?.direct, false)
  h.threads.push({ ...h.threads[0], id: 'new', title: 'Outside', projectId: undefined, updatedAt: 100 })
  const choice = decideComputer([other, h], request, [other, h], saved)!
  assert.equal(choice.direct, false)
  assert.equal(choice.text, '')
  assert.deepEqual(
    choice.matches.map((d) => [d.device, d.name, !!d.current]),
    [
      ['win', 'mobile', true],
      ['Mac', 'mobile', false],
      ['win', 'Outside', false],
    ],
  )
  assert.deepEqual(visibleDestinations(choice.matches, 'WIN  Kivio'), [choice.matches[0]])
  assert.deepEqual(visibleDestinations(choice.matches, 'mobile mac'), [choice.matches[1]])
  assert.equal(visibleDestinations(choice.matches, 'missing').length, 0)
  assert.equal(visibleDestinations(choice.matches, '  '), choice.matches)
  assert.equal(refreshDestinations([other], choice)[0].available, false)
  assert.equal(resolveWorkspace([other], choice.matches[0], 'files'), undefined)
})

test('the host grants terminal access, not the local assistant or a similarly named computer', () => {
  const h = workstation()
  const mac = workstation('mac')
  assert.equal(decideComputer([h, mac], goal)?.direct, false)
  assert.equal(decideComputer([h, mac], { ...goal, machine: 'mac' })?.matches.length, 0)
  for (const unsafe of [
    { full: false },
    { writable: false },
    { directoryReady: false },
    { status: 'login' as const },
  ]) {
    const other = { ...h, ...unsafe }
    assert.equal(decideComputer([other], goal)?.direct, false)
    const target = resolveWorkspace([h], decideComputer([h], goal)!.matches[0], 'terminal')!
    assert.equal(resolveTarget(other, target), undefined)
  }
  const multi = workstation()
  multi.threads.push({ ...multi.threads[0], id: 'second' })
  assert.equal(decideComputer([multi], goal)?.direct, false)
  assert.deepEqual(
    decideComputer([multi], goal)?.matches.map((m) => m.id),
    ['id', 'second'],
  )
})
test('open selects the existing desktop workspace even with a read-only grant', () => {
  const h = { ...workstation(), writable: false, full: false }
  const open = decideComputer([h], { ...goal, delivery: 'open' })!
  assert.equal(open.direct, true)
  assert.equal(open.text, '')
  const to = open.matches[0]
  assert.deepEqual(resolveOpening([h], to), {
    at: { host: h.key, environment: h.environmentId, peer: h.hostKeyId, kind: 'project', id: 'a' },
  })
  assert.equal(decideComputer([h], { ...goal, delivery: 'inspect', objective: '开个终端' })?.direct, false)
  assert.equal(decideComputer([h], goal)?.direct, false)
  for (const changed of [
    { status: 'offline' as const },
    { projects: [] },
    { directoryReady: false },
    { projects: [{ id: 'a', name: 'Moved' }] },
    { hostKeyId: 'different' },
    { environmentId: 'replacement' },
  ]) {
    assert.equal(resolveOpening([{ ...h, ...changed }], to), undefined)
  }
})
test('view-only chat routes recheck the original grant, project and live thread', () => {
  const h = { ...workstation(), writable: false }
  const d = decideComputer([h], {
    prompt: '打开电脑上的 mobile',
    target: 'mobile',
    entity: 'thread',
    delivery: 'open',
    tool: 'computer',
  })!
  const to = d.matches[0]
  const route = resolveOpening([h], to)!.route!
  assert.equal(route.conversationId, 'id')
  assert.equal(route.phonePeer, h.hostKeyId)
  assert.equal(route.phoneEnvironment, h.environmentId)
  assert.equal(resolveTarget({ ...h, hostKeyId: 'other' }, route), undefined)
  assert.equal(resolveOpening([{ ...h, threads: [{ ...h.threads[0], archived: true }] }], to), undefined)
  assert.equal(resolveOpening([{ ...h, threads: [{ ...h.threads[0], projectId: 'b' }] }], to), undefined)
})
test('generated text never becomes a command, unknown endpoints cannot silently match', () => {
  const h = workstation()
  const prompt = 'Kivio 的编译报告，帮我在电脑里查一下，不要改任何文件。'
  const request = { ...goal, prompt, delivery: 'inspect' as const, objective: '查一下' }
  assert.equal(decideComputer([h], request)?.text, prompt)
  assert.equal(decideComputer([h], { ...request, objective: 'execute' })?.direct, false)
  assert.equal(decideComputer([h], { ...request, target: 'invented' })?.matches.length, 0)
  assert.equal(decideComputer([h], { ...request, entity: '' })?.direct, false)
  assert.equal(decideComputer([h], { ...request, delivery: 'request' })?.direct, false)
  assert.equal(decideComputer([h], { ...request, delivery: 'exec' as never }), undefined)
  assert.equal(decideComputer([h], { ...request, tool: 'chat' }), undefined)
})

test('phone terminal quotes return to the originating host and conversation even without a chat parent', () => {
  const chat = { name: 'chat' as const, hostId: 'win', conversationId: 'id' }
  assert.deepEqual(returnToDraft(undefined, 'win', 'id'), chat)
  assert.deepEqual(returnToDraft({ ...chat, hostId: 'mac' }, 'win', 'id'), chat)
  assert.deepEqual(returnToDraft({ ...chat, conversationId: 'other' }, 'win', 'id'), chat)
  assert.equal(returnToDraft(chat, 'win', 'id'), undefined)
})

test('two same-named machines remain distinct in the project picker and an exact spoken device alias', () => {
  const hosts = ['one', 'two'].map((key) => ({ ...workstation(key), label: 'Studio', machine: 'laptop' }))
  const names = hosts.map((h) => ({ ...h, label: h.label + ' · ' + h.key }))
  const both = decideComputer(hosts, { ...goal, prompt: 'Studio 打开 Kivio', machine: 'Studio' }, names)!
  assert.equal(both.direct, false)
  assert.deepEqual(
    both.matches.map((m) => m.device),
    ['Studio · one', 'Studio · two'],
  )
  const chosen = decideComputer(
    hosts,
    { ...goal, prompt: 'Studio · two 打开 Kivio', machine: 'Studio · two' },
    names,
  )!
  assert.equal(chosen.direct, true)
  assert.equal(chosen.matches[0].peer, 'peer-two')
  assert.equal(resolveWorkspace([hosts[0]], chosen.matches[0], 'terminal'), undefined)
})

test('automatic PC handoff cannot come from an old, dismissed or different turn', () => {
  const request = { tool: 'computer', prompt: 'show project', clientTurn: 'first' }
  const origin = { key: 'first', started: 1000, level: 'sensitive' }
  const live = (now: number, visible = true) => mayHandoff(request, origin, 'sensitive', visible, now)
  assert.equal(live(1001), true)
  assert.equal(live(46000), false)
  assert.equal(live(500), false)
  assert.equal(live(1500, false), false)
  assert.equal(mayHandoff(request, null, 'sensitive', true, 1200), false)
  assert.equal(mayHandoff(request, { ...origin, key: 'second' }, 'sensitive', true, 1200), false)
  assert.equal(mayHandoff(request, origin, 'full', true, 1200), false)
  const wake = { ...request, wakeHandoff: true }
  assert.equal(mayHandoff(wake, null, 'sensitive', true, 1200), true)
  assert.equal(mayHandoff(wake, null, 'sensitive', false, 1200), false)
  assert.equal(mayHandoff(wake, null, 'always', true, 1200), false)
})

test('launcher and Shortcuts URLs can only open named screens in the correct app', () => {
  const base = 'kiviomobile://quick/'
  const local = 'kiviolocal://quick/'
  for (const action of [
    'tasks',
    'terminal',
    'projects',
    'new',
    'sets',
    'files',
    'diff',
    'bots',
    'pending',
    'computers',
  ]) {
    assert.equal(parseQuickUrl(base + action, false), action)
    assert.equal(parseQuickUrl(base + action, true), undefined)
    assert.equal(parseQuickUrl(local + action, true), action)
    assert.equal(parseQuickUrl(local + action, false), undefined)
  }
  for (const invalid of [
    'terminal?command=ls',
    'terminal#run',
    'terminal?',
    'terminal/',
    'new?host=win',
    'new?text=secret',
    'files/path',
    'pair',
    '../new',
    'tasks\n',
    '%6eew',
    'execute',
    '',
    'terminal\u0000',
    't'.repeat(2048),
  ]) {
    assert.equal(parseQuickUrl(base + invalid, false), undefined)
  }
})
test('launcher uses existing compose, directory and stage constraints without granting access', () => {
  const h = workstation()
  assert.deepEqual(quickRoute('terminal', [], {}, 4), { tab: 'Home' })
  assert.deepEqual(quickRoute('computers', [h], {}, 4), { tab: 'Settings' })
  assert.deepEqual(quickRoute('terminal', [h], {}, 2), { tab: 'Workspace' })
  assert.deepEqual(quickRoute('terminal', [h], {}, 4), { page: { name: 'quickTools', tool: 'terminal' } })
  assert.deepEqual(
    quickRoute('new', [h], { target: { hostId: h.key, environmentId: h.environmentId, projectId: 'a' } }, 4),
    { page: { name: 'new', hostId: h.key, projectId: 'a' } },
  )
  assert.deepEqual(quickRoute('pending', [h], {}, 4), { page: { name: 'feed', section: 'pending' } })
  assert.deepEqual(quickRoute('sets', [h], {}, 4), {
    tab: 'Workspace',
    filter: { index: 2, status: 'all', query: '' },
  })
  h.status = 'approval'
  assert.deepEqual(quickRoute('new', [h], {}, 4), { tab: 'Home' })
  assert.deepEqual(quickRoute('terminal', [h], {}, 4), { tab: 'Home' })
})

test('a cold assistant waits briefly for a live directory, never for login or approval', () => {
  const h = workstation()
  assert.equal(awaitingDirectory(false, []), true)
  assert.equal(awaitingDirectory(true, []), false)
  assert.equal(awaitingDirectory(true, [{ ...h, directoryReady: false }]), true)
  for (const status of ['connecting', 'offline'] as const)
    assert.equal(awaitingDirectory(true, [{ ...h, status }]), true)
  for (const status of ['login', 'approval', 'revoked', 'mismatch', 'upgrade', 'online'] as const)
    assert.equal(awaitingDirectory(true, [{ ...h, status }]), false)
  assert.equal(awaitingDirectory(true, [{ ...h, status: 'offline' }, workstation('mac')]), false)
})

test('a picker can resume on the same host but cannot redirect a stale or replaced row', () => {
  const h = workstation()
  const offline: Host = { ...h, status: 'offline' }
  const p = decideComputer([offline], goal)!
  assert.equal(p.direct, false)
  assert.equal(p.matches[0].available, false)
  const [t] = refreshDestinations([h], p)
  assert.equal(t.available, true)
  assert.equal(resolveWorkspace([h], t, 'terminal')?.conversationId, 'id')
  assert.equal(p.matches[0].available, false)
  for (const change of [
    { writable: false },
    { full: false },
    { directoryReady: false },
    { environmentId: 'other' },
    { hostKeyId: 'other' },
    { threads: [{ ...h.threads[0], title: 'new' }] },
    { threads: [{ ...h.threads[0], projectId: 'moved' }] },
  ]) {
    assert.equal(refreshDestinations([{ ...h, ...change }], p)[0].available, false)
  }
  const open = decideComputer([offline], { ...goal, delivery: 'open' })!
  assert.equal(refreshDestinations([{ ...h, writable: false }], open)[0].available, true)
  assert.equal(
    refreshDestinations([{ ...h, projects: [{ id: 'a', name: 'different' }] }], open)[0].available,
    false,
  )
  const write = decideComputer([offline], { ...goal, delivery: 'request' })!
  assert.equal(refreshDestinations([{ ...h, writable: false }], write)[0].available, false)
})

test('open my computer resumes a verified saved workspace without creating or sending anything', async () => {
  const h = workstation(),
    other = workstation('mac')
  const generic: ComputerGoal = { tool: 'computer', prompt: '回到我的电脑', delivery: 'open' }
  const saved = { host: h.key, peer: h.hostKeyId, environment: h.environmentId, kind: 'all' as const, id: '' }
  // Opening a computer without a bookmark starts at its directory, even when a project exists.
  assert.deepEqual(decideComputer([h], generic)?.matches[0].workspace, saved)
  const project = { ...saved, kind: 'project' as const, id: 'a' }
  assert.deepEqual(decideComputer([h], generic, [h], project)?.matches[0].workspace, project)
  assert.equal(decideComputer([other, h], generic)?.direct, false)
  const picked = decideComputer([other, h], generic, [other, h], saved)!
  assert.equal(picked.direct, true)
  assert.equal(picked.text, '')
  assert.equal(picked.matches[0].kind, 'workspace')
  assert.deepEqual(resolveOpening([h], picked.matches[0]), { at: saved })
  assert.equal(resolveOpening([{ ...h, hostKeyId: 'changed' }], picked.matches[0]), undefined)
  assert.equal(resolveOpening([{ ...h, status: 'offline' }], picked.matches[0]), undefined)
  assert.equal(decideComputer([other], generic, [other], saved)?.matches.length, 0)
  assert.equal(
    decideComputer([other], { ...generic, prompt: '打开 mac', machine: 'mac' }, [other], saved)?.direct,
    true,
  )
  assert.equal(decideComputer([h], { ...generic, objective: 'call' })?.direct, false)
  assert.equal(decideComputer([h], { ...generic, delivery: 'request' })?.direct, false)
  await assert.rejects(dispatchComputer({} as never, picked.matches[0], 'send'), /UNAVAILABLE/)
})

test('a cold shortcut waits for a paired host without showing cached actions', () => {
  const h = workstation()
  h.status = 'connecting'
  h.directoryReady = false
  for (const tool of ['terminal', 'diff', 'files'] as const) {
    assert.deepEqual(quickRoute(tool, [h], {}, 4), { page: { name: 'quickTools', tool } })
    assert.deepEqual(toolRows([h], tool, ''), [])
  }
})

test('a returning computer keeps its button even when the directory reorders the hosts', () => {
  const a = workstation('a')
  const b = workstation('b')
  const offline = { ...a, status: 'offline' as const }
  const ids = (hosts: Host[]) => toolHosts(hosts).map((h) => h.id)
  assert.deepEqual(ids([offline, b]), ids([b, a]))
  assert.notDeepEqual(ids([a, b]), ids([b, { ...a, hostKeyId: 'new' }]))
  assert.equal(retryToolHost([a, b], offline), undefined)
})
test('terminal list keeps identically named Windows/Mac chats separate and verifies each tap against current grants', () => {
  const win = workstation()
  const mac = workstation('mac')
  mac.threads[0].updatedAt = 5
  const list = toolRows([win, mac], 'terminal', 'Ｋｉｖｉｏ MOBI')
  assert.deepEqual(
    list.map((r) => r.hostId),
    ['mac', 'win'],
  )
  assert.notEqual(list[0].key, list[1].key)
  assert.equal(toolRows([win, mac], 'terminal', 'win Kivio').length, 1)
  assert.deepEqual(openToolRow([win, mac], list[0], 'terminal'), {
    name: 'tools',
    initial: 'terminal',
    id: 'id',
    hostId: 'mac',
  })
  assert.equal(openToolRow([win], list[0], 'terminal'), undefined)
  for (const blocked of [
    { status: 'login' as const },
    { status: 'revoked' as const },
    { status: 'offline' as const },
    { directoryReady: false },
    { full: false },
    { writable: false },
  ]) {
    const h = { ...mac, ...blocked }
    assert.equal(toolRows([h], 'terminal', '').length, 0)
    assert.equal(openToolRow([h], list[0], 'terminal'), undefined)
  }
  for (const changed of [
    { environmentId: 'next' },
    { hostKeyId: 're-paired' },
    ...[{ archived: true }, { title: 'renamed' }, { projectId: 'moved' }].map((change) => ({
      threads: [{ ...mac.threads[0], ...change }],
    })),
  ]) {
    assert.equal(openToolRow([{ ...mac, ...changed }], list[0], 'terminal'), undefined)
  }
  assert.equal(toolRows([{ ...mac, writable: false, full: false }], 'files', '').length, 1)
})

test('quick tools distinguish unsynced, read-only and offline hosts and never retry a replaced device', () => {
  const source = workstation()
  const lost = { ...source, status: 'offline' as const }
  assert.equal(toolAvailability({ ...source, directoryReady: false }, 'terminal'), 'connecting')
  assert.equal(toolAvailability({ ...source, writable: false }, 'terminal'), 'readOnly')
  assert.equal(toolAvailability({ ...source, writable: false }, 'files'), 'available')
  assert.equal(toolAvailability({ ...source, status: 'login' }, 'files'), 'authorization')
  assert.equal(toolAvailability(lost, 'terminal'), 'offline')
  assert.equal(retryToolHost([lost], lost), 'win')
  for (const change of [
    { key: 'B' },
    { environmentId: 'B' },
    { hostKeyId: 'B' },
    { status: 'online' as const },
    { status: 'revoked' as const },
  ]) {
    assert.equal(retryToolHost([{ ...lost, ...change }], lost), undefined)
  }
})
