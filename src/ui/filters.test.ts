import test from 'node:test'
import assert from 'node:assert/strict'
import type { Host } from '../core/types'
import { deviceIdentityKey, matchesDeviceFilter } from '../core/devices'
import { rows, threadPreview } from './catalog'
import { directoryFeed } from './feed'
import {
  composeScopeKey,
  conversationModel,
  formatComposerModelLabel,
  moveFirstMessage,
  readComposeMemory,
  rememberComposeRun,
  rememberComposeTarget,
  resolveComposePage,
  scopedPhoneCompose,
  resolveDefaultRun,
} from './newConversation'
import { dailyTime, matchesTerms, parseWorkspaceUrl, searchTerms, statuses, workspaceUrl } from './filters'

function computer(key: string): Host {
  return {
    key,
    environmentId: 'private-' + key,
    machine: 'laptop',
    os: 'macOS',
    label: 'Studio ' + key,
    kind: 'direct',
    base: 'https://localhost',
    status: 'online',
    full: true,
    canStop: true,
    writable: true,
    capabilities: {},
    unread: 1,
    notificationsEnabled: false,
    chats: {},
    drafts: {},
    deliveries: [],
    uploads: {},
    notices: [],
    tasks: [],
    sets: [{ id: 's', name: 'Mobile' }],
    projects: [
      { id: 'p', name: 'Kivio' },
      { id: 'other', name: 'Other' },
    ],
    pending: [
      {
        kind: 'input',
        interactionId: 'q',
        conversationId: 'a',
        runId: 'r',
        createdAt: 5,
        title: '继续验证？',
      },
    ],
    bots: [{ id: 'bot', name: 'Tester', updatedAt: 3 }],
    threads: [
      {
        id: 'a',
        title: '首页',
        preview: 'Accessibility',
        agent: 'Codex',
        projectId: 'p',
        status: 'running',
        unread: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'b',
        title: '构建',
        projectId: 'p',
        setId: 's',
        pinned: true,
        status: 'running',
        createdAt: 2,
        updatedAt: 2,
      },
      { id: 'c', title: '结果', botId: 'bot', unread: true, createdAt: 3, updatedAt: 3 },
    ],
  }
}

test('workspace links transfer only an explicit directory view, status and search text', () => {
  for (const index of [0, 1, 2] as const)
    for (const status of statuses) {
      const filter = { index, status, query: '发布 🏁 + % # ? & = /' }
      const local = { ...filter, hostId: 'secret-key' }
      const url = workspaceUrl(local)
      assert.ok(!url.includes(local.hostId))
      assert.deepEqual(parseWorkspaceUrl(url), filter)
    }
  assert.deepEqual(parseWorkspaceUrl('kiviomobile://workspace?view=sets&q=Build+ABC'), {
    index: 2,
    status: 'all',
    query: 'Build ABC',
  })
  const query = '字'.repeat(128)
  assert.equal(parseWorkspaceUrl(workspaceUrl({ index: 0, status: 'all', query }))?.query, query)
  assert.throws(() => workspaceUrl({ index: 0, status: 'all', query: query + 'a' }))
})

test('an explicit model choice stays bound to the original provider across catalog refreshes', () => {
  const original = { id: 'same', providerId: 'a', name: 'Old name' }
  const other = { ...original, providerId: 'b' }
  const next = { ...original, name: 'New name' }
  const agent = { id: 'agent', name: 'Kivio', models: [other, next] }
  assert.equal(conversationModel(agent), other)
  assert.equal(conversationModel(agent, original), next)
  assert.equal(conversationModel({ ...agent, models: [other] }, original), undefined)
})

test('phone compose reuses a chosen project on this machine and protects an unassigned draft', () => {
  const h = computer('A')
  h.projects = [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
  ]
  h.sets = []
  const page = { name: 'new' as const, hostId: h.key }
  const memory = rememberComposeTarget({}, { hostId: h.key, environmentId: h.environmentId, projectId: 'b' })
  assert.deepEqual(scopedPhoneCompose(h, memory, page), { ...page, projectId: 'b' })
  assert.equal(scopedPhoneCompose({ ...h, environmentId: 'other' }, memory, page), page)
  assert.equal(scopedPhoneCompose({ ...h, drafts: { 'new:[null,null]': 'writing' } }, memory, page), page)
  assert.equal(scopedPhoneCompose(h, {}, page), page)
  assert.deepEqual(scopedPhoneCompose({ ...h, projects: h.projects.slice(0, 1) }, {}, page), {
    ...page,
    projectId: 'a',
  })
})

test('a saved id alone cannot select the wrong supplier after catalog changes', () => {
  const models = ['a', 'b'].map((providerId) => ({ providerId, id: 'm', name: 'Model' }))
  const agents = [{ id: 'builtin', name: 'Kivio Agent', models }]
  const saved = { agentId: 'builtin', modelId: 'm' }
  assert.equal(resolveDefaultRun(agents, saved).needsProvider, true)
  assert.equal(resolveDefaultRun(agents, { ...saved, providerId: 'missing' }).model, undefined)
  assert.equal(resolveDefaultRun(agents, { ...saved, providerId: 'b' }).model, models[1])
})

test('compose target resolution remembers the last valid project, falls back to recent thread, and ignores revoked hosts', () => {
  const a = computer('A')
  a.projects = [
    { id: 'p1', name: 'Alpha' },
    { id: 'p2', name: 'Beta' },
  ]
  a.threads = [{ id: 't1', title: 'Work', projectId: 'p2', createdAt: 1, updatedAt: 50 }]
  const b = computer('B')
  b.projects = [{ id: 'p3', name: 'Gamma' }]
  b.threads = []

  // Without memory, prefers most recent thread's project on an online host.
  assert.deepEqual(resolveComposePage([a, b]), { name: 'new', hostId: 'A', projectId: 'p2' })

  // With valid remembered target, jumps directly to it in one tap.
  let memory = rememberComposeTarget({}, { hostId: 'B', environmentId: b.environmentId, projectId: 'p3' })
  const roundtrip = readComposeMemory(JSON.stringify(memory))
  assert.deepEqual(resolveComposePage([a, b], roundtrip), { name: 'new', hostId: 'B', projectId: 'p3' })

  // If remembered host loses auth or environment changes, falls back safely.
  assert.deepEqual(resolveComposePage([a, { ...b, status: 'revoked' }], roundtrip), {
    name: 'new',
    hostId: 'A',
    projectId: 'p2',
  })
  assert.deepEqual(resolveComposePage([a, { ...b, environmentId: 'changed' }], roundtrip), {
    name: 'new',
    hostId: 'A',
    projectId: 'p2',
  })

  // Without any projects or sets, falls back to the chooser screen.
  const empty = { ...computer('C'), projects: [], sets: [], threads: [] }
  assert.deepEqual(resolveComposePage([empty]), { name: 'choose' })

  // Remembered run defaults restore agent + model per scope and survive malformed storage.
  const scope = composeScopeKey(a.environmentId, 'p1')
  memory = rememberComposeRun(memory, scope, { agentId: 'claude', modelId: 'sonnet', providerId: 'anthropic' })
  const restored = readComposeMemory(JSON.stringify(memory))
  const agents = [
    { id: 'codex', name: 'Codex', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
    {
      id: 'claude',
      name: 'Claude Code',
      models: [
        { id: 'opus', name: 'Claude Opus 4.6', providerId: 'anthropic' },
        { id: 'sonnet', name: 'Claude Sonnet 4.6', providerId: 'anthropic' },
      ],
    },
  ]
  const resolved = resolveDefaultRun(agents, restored.byScope?.[scope])
  assert.equal(resolved.agent?.id, 'claude')
  assert.equal(resolved.model?.id, 'sonnet')
  assert.deepEqual(readComposeMemory('invalid-json'), {})

  // Concise bottom-toolbar pill formatting deduplicates repeated brand prefix.
  assert.equal(formatComposerModelLabel('Claude Code', 'Claude Opus 4.6'), 'Claude Code · Opus 4.6')
  assert.equal(formatComposerModelLabel('Codex', 'GPT-5.3 Codex'), 'Codex · GPT-5.3 Codex')
  assert.equal(formatComposerModelLabel('Kivio Agent', 'Claude Opus 4.6'), 'Claude Opus 4.6')
  assert.equal(formatComposerModelLabel('Claude Code', undefined), 'Claude Code')
})

test('a desktop draft remembers effort only for the exact workspace, model and provider', () => {
  const scope = composeScopeKey('pc-1', 'project-a')
  const alt = { agentId: 'builtin', modelId: 'shared', providerId: 'second', reasoning: 'xhigh' }
  const agents = [
    {
      id: 'builtin',
      name: 'Kivio',
      models: ['first', 'second'].map((providerId) => ({ id: 'shared', name: 'Same', providerId })),
    },
  ]
  const memory = readComposeMemory(JSON.stringify(rememberComposeRun({}, scope, alt)))
  const pick = memory.byScope?.[scope]
  assert.equal(resolveDefaultRun(agents, pick).effort, 'xhigh')
  assert.equal(resolveDefaultRun(agents, memory.lastRun).effort, undefined)
  assert.equal(resolveDefaultRun(agents, { ...alt, providerId: 'absent' }).effort, undefined)
  const changed = [{ ...agents[0]!, models: [{ id: 'other', name: 'Other' }] }]
  assert.equal(resolveDefaultRun(changed, pick).effort, undefined)
  const reset = rememberComposeRun(memory, scope, { ...alt, reasoning: '' })
  assert.equal(resolveDefaultRun(agents, reset.byScope?.[scope]).effort, undefined)
  const cli = [{ ...agents[0]!, id: 'cli' }]
  assert.equal(resolveDefaultRun(cli, { ...alt, agentId: 'cli' }).effort, undefined)
})

test('a newly created conversation never overwrites concurrent editing or accepts changed attachments', async () => {
  const host = computer('A')
  const texts = host.drafts
  let race: (() => void) | undefined
  const move = () =>
    moveFirstMessage(
      {
        snapshot: () => ({ hosts: [host], account: null, ready: true }),
        draft: async (_, id, text) => {
          texts[id] = text
          race?.()
        },
      },
      { key: host.key, environmentId: host.environmentId },
      'origin',
      'target',
      'first',
    )
  texts.origin = 'first'
  texts.target = 'other'
  assert.equal(await move(), false)
  assert.equal(texts.target, 'other')
  delete texts.target
  race = () => {
    texts.origin = 'newer'
  }
  assert.equal(await move(), false)
  assert.equal(texts.origin, 'newer')
  texts.origin = 'first'
  race = () => {
    texts.target = 'newer'
  }
  assert.equal(await move(), false)
  assert.equal(texts.origin, 'first')
  assert.equal(texts.target, 'newer')
  delete texts.target
  race = () => {
    host.uploads.target = [{ name: 'new', mimeType: 'text/plain', base64: 'YQ==' }]
  }
  assert.equal(await move(), false)
  assert.equal(texts.origin, 'first')
  delete host.uploads.target
  race = undefined
  assert.equal(await move(), true)
  assert.equal(texts.target, 'first')
  assert.equal(texts.origin, '')
  host.status = 'revoked'
  await assert.rejects(move, /REVOKED/)
})

test('invalid workspace links cannot select a device or pass through actions, duplicates or controls', () => {
  const base = 'kiviomobile://workspace?view=recent'
  for (const url of [
    'https://workspace?view=recent',
    'kiviomobile://workspace/?view=recent',
    'kiviomobile://workspace?view=all',
    'kiviomobile://workspace?status=pending',
    base + '#token',
    base + '&status=all&status=running',
    base + '&status=offline',
    base + '&q=a&q=b',
    base + '&q=%ef%aa',
    base + '&q=%0d',
    base + '&q=%00',
    base + '&hostId=private',
    base + '&name=chat',
    base + '&q=' + 'a'.repeat(129),
    base + '&q=' + 'a'.repeat(2000),
  ])
    assert.equal(parseWorkspaceUrl(url), undefined, url)
})

test('workspace search matches all words across fields on the same authorized conversation', () => {
  const a = computer('A'),
    b = computer('B')
  b.status = 'revoked'
  const all = rows([a, b], 0, ' kＩＶＩＯ  首页 \t CodeX 验证 ACCESS ', new Set())
  assert.deepEqual(
    all.map((item) => [item.h.key, item.thread?.id]),
    [['A', 'a']],
  )
  assert.equal(rows([a], 0, '首页 构建', new Set()).length, 0)
  assert.equal(rows([a], 1, '首页', new Set(), true).length, 0)
  assert.equal(rows([a], 1, 'Kivio Studio', new Set(), true).length, 1)
  assert.equal(threadPreview(a.threads[0], a.pending[0], 'kivio access'), 'Accessibility')
  const words = searchTerms('  ＢＵＩＬＤ\nBuild　Mac ')
  assert.deepEqual(words, ['build', 'mac'])
  assert.ok(matchesTerms(words, 'Macbook', undefined, 'Build Agent'))
  assert.equal(matchesTerms(words, 'Windows', 'Build'), false)
})

test('facets respect pending versus working, project membership, bot inclusion and local host boundaries', () => {
  const a = computer('A'),
    b = computer('B')
  b.pending = []
  const list = (index: number, status: (typeof statuses)[number]) =>
    rows([a, b], index, '', new Set(), false, status).map((r) => [r.h.key, r.group?.id || r.thread?.id])
  assert.deepEqual(list(0, 'running'), [
    ['A', 'b'],
    ['B', 'b'],
    ['B', 'a'],
  ])
  assert.deepEqual(list(1, 'pending'), [
    ['A', 'p'],
    ['A', 'a'],
  ])
  assert.deepEqual(list(2, 'pinned'), [
    ['A', 's'],
    ['A', 'b'],
    ['B', 's'],
    ['B', 'b'],
  ])
  assert.deepEqual(list(0, 'unread'), [
    ['A', 'c'],
    ['B', 'c'],
    ['A', 'a'],
    ['B', 'a'],
  ])
  assert.equal(
    list(0, 'all').some(([, id]) => id === 'c'),
    false,
  )
  assert.equal(
    list(1, 'all').some(([, id]) => id === 'other'),
    true,
  )
})

test('the shared directory projection follows snapshot identity and drops revoked bot counts', () => {
  const a = computer('A')
  const hosts = [a]
  const first = directoryFeed(hosts)
  assert.equal(first, directoryFeed(hosts))
  assert.equal(first.bots[0].unread, true)
  const revoked = directoryFeed([{ ...a, status: 'revoked' }])
  assert.equal(revoked.bots.length, 0)
  assert.equal(revoked.pending[0].device, true)
})

test('a Bots computer selection survives a route change without mixing identically named computers', () => {
  const first = { ...computer('A'), hostKeyId: 'first' }
  const second = { ...computer('B'), label: first.label, hostKeyId: 'second' }
  const selected = deviceIdentityKey(first)
  const renewed = { ...first, key: 'new-route' }
  const hosts = [second, renewed]
  const matching = hosts.filter(host => matchesDeviceFilter(host, selected))
  assert.deepEqual(matching, [renewed])
  assert.deepEqual(directoryFeed(matching).bots.map(row => row.host.key), ['new-route'])
  assert.equal(directoryFeed(hosts).bots.length, 2)
  assert.equal(matchesDeviceFilter({ ...renewed, status: 'mismatch' }, selected), false)
})

test('daily time accepts full width and numeric keypad input without rounding invalid values', () => {
  for (const input of ['8:30', '08:30', '０８：３０', ' 8 : 30 ', '830', '0830', '08 30'])
    assert.deepEqual(dailyTime(input), { hour: 8, minute: 30 })
  assert.deepEqual(dailyTime('000'), { hour: 0, minute: 0 })
  assert.deepEqual(dailyTime('2359'), { hour: 23, minute: 59 })
  for (const value of ['24:00', '23:60', '8:3', '9', '', '-030', '8pm', '0899', '00:3:00', '12345'])
    assert.equal(dailyTime(value), undefined)
})
