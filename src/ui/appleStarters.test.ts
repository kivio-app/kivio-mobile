import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AppleProfile } from '../system'
import { appleHabit, excludeAppleHabits, recordAppleHabit, removeAppleHabits } from './appleHabits'
import { initialApplePrefs, restoreApplePrefs, type AppleThread } from './applePreferences'
import { modelScope, type AppleTurn } from './appleTurn'
import { emptyBook, learned } from './phoneSkills'
import { appleStarters, matchesAppleStarter } from './starterPrompts'

const profile: AppleProfile = {
  support: 'rust', enabled: 'yes', revision: 'revision-1', chatId: 'chat-id', decisionId: '',
  model: 'chat', base: 'https://chat.invalid', lightId: 'light-id', lightOff: 'no',
  lightBase: 'https://light.invalid', light: 'small', lightLevels: '{"values":["high","low"],"nested":true}',
}
const scope = JSON.stringify([modelScope(profile), ''])
const blank = emptyBook(scope)
const method = ['document', ':translation']
const turn: AppleTurn = {
  id: 1, scope, procedure: method, question: 'PRIVATE QUESTION', attachment: 'PRIVATE FILE',
  reply: { text: 'PRIVATE ANSWER', actions: [] }, applied: [],
  activity: [{ kind: 'document', state: 'done', target: 'PRIVATE FILE' }],
}
const thread: AppleThread = { id: 'PRIVATE ID', title: 'PRIVATE TITLE', bot: '', turns: [turn] }
const state = initialApplePrefs()
const book = learned(blank, method)
const model = { profile, approval: 'sensitive' as const }
const run = (row = thread, saved = book, p = profile) =>
  appleStarters(scope, saved, [row], '', undefined, true, false, 10, { ...model, profile: p })

test('iOS learns on a fresh install and submits only the language and verified task categories', () => {
  const first = recordAppleHabit(state, blank, undefined, thread, method)
  assert.deepEqual(first, book)
  assert.equal(first?.revision, 1)
  assert.equal(first?.patterns[0].count, 1)
  assert.deepEqual(state.books, {})
  const result = run()
  assert.equal(new Set(result.local).size, 3)
  assert.match(result.local.join(' '), /译成/)
  assert.deepEqual(JSON.parse(result.request!.input), { lang: 'zh', topics: ['read', 'translate'] })
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  const en = appleStarters(scope, book, [thread], '', undefined, false, false, 10, model)
  assert.deepEqual(JSON.parse(en.request!.input), { lang: 'en', topics: ['read', 'translate'] })
  assert.notEqual(en.request?.key, result.request?.key)
  assert.equal(appleStarters(scope, book, [thread], '', undefined, false).request, undefined)
  assert.notEqual(run(thread, { ...book, revision: 2 }).request?.key, result.request?.key)
})

test('iOS honors the permission level, device mode, disabled light role and profile revision', () => {
  const { key, input } = run().request!
  assert.equal(matchesAppleStarter(profile, key, input), true)
  for (const patch of [
    { enabled: 'no' as const }, { support: 'unavailable' as const }, { lightOff: 'yes' as const },
    { revision: '' }, { chatId: '' }, { lightId: 'off' }, { light: '' }, { lightBase: '' },
    { light: 'gpt-6-luna' }, { model: 'other' },
  ]) {
    const p = { ...profile, ...patch }
    assert.equal(matchesAppleStarter(p, key, input), false)
    const local = run(thread, book, p)
    assert.equal(local.request, undefined)
    assert.equal(new Set(local.local).size, 3)
  }
  for (const patch of [{ revision: 'new' }, { lightId: 'other' }, { lightBase: 'https://other.invalid' }]) {
    const p = { ...profile, ...patch }
    assert.equal(matchesAppleStarter(p, key, input), false)
    assert.notEqual(run(thread, book, p).request?.key, key)
  }
  const auto = { ...profile, lightId: '', light: '', lightBase: '' }
  assert.ok(run(thread, book, auto).request)
  assert.equal(matchesAppleStarter(auto, key, input), false)
  assert.equal(matchesAppleStarter(profile, key, input + ' '), false)
  const ask = appleStarters(scope, book, [thread], '', undefined, true, false, 10, { profile, approval: 'always' })
  assert.equal(ask.request, undefined)
  assert.equal(new Set(ask.local).size, 3)
})

test('iOS v2 can use a fixed or automatic Luna text model for suggestions with only language and categories', () => {
  const base = { ...profile, planningMode: 'v2' as const }
  const fixed = { ...base, light: 'OpenAI/GPT-6-Luna:latest' }
  const auto = { ...base, model: 'gpt-6-luna', lightId: '', light: '', lightBase: '' }
  for (const p of [fixed, auto]) {
    const scope = JSON.stringify([modelScope(p), ''])
    const result = appleStarters(scope, { ...book, scope }, [{ ...thread, turns: [{ ...turn, scope }] }],
      '', undefined, true, false, 10, { ...model, profile: p })
    const { key, input } = result.request!
    assert.deepEqual(JSON.parse(input), { lang: 'zh', topics: ['read', 'translate'] })
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
    assert.equal(matchesAppleStarter(p, key, input), true)
    assert.equal(matchesAppleStarter(profile, key, input), false)
    for (const patch of [{ enabled: 'no' as const }, { lightOff: 'yes' as const }, { planningMode: undefined }])
      assert.equal(matchesAppleStarter({ ...p, ...patch }, key, input), false)
  }
})

test('neither a book alone nor history alone authorizes an iOS starter request', () => {
  for (const patch of [
    { scope: 'different' }, { remember: false }, { patterns: [] }, { revision: -1 },
    ...[{ review: true }, { count: 0 }, { count: NaN }, { made: true }, { key: 'photo|:translation' }]
      .map((edit) => ({ patterns: [{ ...book.patterns[0], ...edit }] })),
  ]) assert.equal(run(thread, { ...book, ...patch }).request, undefined)
  for (const row of [
    { ...thread, bot: 'other' }, { ...thread, folder: 'project' }, { ...thread, turns: [] },
    { ...thread, copied: { source: 'PRIVATE', version: '1' } },
  ]) assert.equal(run(row).request, undefined)
  const project = { ...thread, folder: 'project' }
  assert.equal(appleStarters(scope, book, [project], '', 'project', true, false, 10, model).request, undefined)
  const other = JSON.stringify([modelScope(profile), 'bot'])
  const botThread = { ...thread, bot: 'bot', turns: [{ ...turn, scope: other }] }
  const own = appleStarters(other, { ...book, scope: other }, [botThread], 'bot', undefined, true, false, 10, model)
  assert.notEqual(own.request?.key, run().request?.key)
  assert.ok(own.request)
  assert.equal(run(botThread).request, undefined)
})

test('only six distinct supported categories cross the bridge, without generic filler or habit counts', () => {
  let saved = blank
  const rows = ['translation', 'timeline', 'tasks', 'compare', 'trend', 'debug'].map((format, i) => {
    const procedure = ['document', ':' + format]
    saved = learned(saved, procedure)
    return { ...thread, id: 'PRIVATE-' + i, turns: [{ ...turn, id: i + 1, procedure }] }
  })
  const result = appleStarters(scope, saved, rows, '', undefined, false, true, 19, model)
  assert.deepEqual(JSON.parse(result.request!.input), {
    lang: 'en', topics: ['read', 'translate', 'plan', 'organize', 'compare', 'chart'],
  })
  assert.equal(appleStarters(scope, saved, [], '', undefined, false, true, 19, model).request, undefined)
})

test('private, disabled, unverified and malformed steps cannot seed or revive a habit', () => {
  const blocked: Partial<AppleTurn>[] = [
    { imported: true }, { scope: 'other' }, { privateResult: true }, { localRuns: {} }, { habitExcluded: true },
    { procedure: ['document|:translation'] }, { procedure: ['document', 'photo'] },
    { activity: [{ kind: 'document', state: 'failed' }] }, { activity: [{ kind: 'sms', state: 'done' }] },
    { reply: { text: 'private', actions: [{ kind: 'sms', phone: '123456', text: 'private' }] } },
    { applied: [{ kind: 'map', place: 'private' }] },
  ]
  for (const patch of blocked) {
    const row = { ...thread, turns: [{ ...turn, ...patch }] }
    assert.equal(recordAppleHabit(state, blank, undefined, row, method), undefined)
    assert.equal(run(row).request, undefined)
  }
  const twice = learned(book, method)
  assert.equal(run(thread, { ...twice, disabled: [twice.custom[0].id] }).request, undefined)
  const tagged = { ...thread, turns: [{ ...turn, skill: { id: 'disabled', name: 'PRIVATE SKILL' } }] }
  assert.equal(run(tagged, { ...book, disabled: ['disabled'] }).request, undefined)
  assert.equal(run(tagged).request, undefined)
  assert.equal(run(thread, { ...book, disabled: ['document'] }).request, undefined)
})

test('the changed card determines the habit, including after restoring the local vault', () => {
  const event = { kind: 'event' as const, title: 'PRIVATE', location: 'PRIVATE', start: 1, end: 2 }
  const pending: AppleTurn = { id: 2, scope, question: 'PRIVATE', reply: { text: 'PRIVATE', actions: [event] }, applied: [] }
  const old = { ...thread, turns: [pending, turn] }
  const done = { ...pending, applied: [event], procedure: ['reminders'] }
  const next = { ...thread, turns: [done, turn] }
  const restored = restoreApplePrefs(JSON.stringify({ ...state, threads: [next] })).threads[0]
  const updated = recordAppleHabit(state, blank, old, restored, ['reminders'])!
  assert.equal(updated.patterns[0].key, 'reminders')
  assert.equal(recordAppleHabit(state, blank, restored, restored, ['reminders']), undefined)
  assert.equal(run(old, updated).request, undefined)
  assert.deepEqual(JSON.parse(run(restored, updated).request!.input), { lang: 'zh', topics: ['organize', 'plan'] })
})

test('clear, disable, deletion and concurrent edits cannot restore removed or cross-scope evidence', () => {
  const saved = { ...state, books: { [scope]: book } }
  assert.equal(recordAppleHabit(saved, blank, undefined, thread, method), undefined)
  assert.equal(recordAppleHabit(state, { ...blank, remember: false }, undefined, thread, method), undefined)
  assert.equal(recordAppleHabit(state, blank, undefined, { ...thread, bot: 'other' }, method), undefined)
  assert.equal(recordAppleHabit(state, blank, undefined, { ...thread, copied: { source: 'PC', version: '1' } }, method), undefined)
  const cleared = excludeAppleHabits(thread, scope)
  assert.equal(cleared.turns[0].procedure, method)
  assert.equal(excludeAppleHabits(thread, 'different'), thread)
  assert.equal(run(cleared, learned(blank, method)).request, undefined)
  const late = { ...turn, id: 2, procedure: ['document', ':timeline'] }
  const updated = excludeAppleHabits({ ...thread, turns: [turn, late] }, scope, thread)
  assert.equal(updated.turns[0], turn)
  assert.equal(updated.turns[1].habitExcluded, true)
  const restored = restoreApplePrefs(JSON.stringify({ ...state, threads: [updated] }))
  assert.equal(restored.threads[0].turns[1].habitExcluded, true)
  assert.equal(removeAppleHabits(saved.books, cleared), saved.books)
  const other = emptyBook('other')
  const twice = learned(book, method)
  const once = removeAppleHabits({ [scope]: twice, other }, thread)
  assert.equal(once[scope].patterns[0].count, 1)
  assert.equal(once[scope].revision, twice.revision + 1)
  assert.equal(once.other, other)
  const removed = removeAppleHabits(once, thread, [turn])
  assert.deepEqual(removed[scope].patterns, [])
  assert.equal(removed[scope].custom, twice.custom)
  assert.equal(appleHabit(removed[scope], turn), undefined)
  assert.equal(twice.patterns[0].count, 2)
})

test('the iOS loader calls only the current light role, coalesces work and drops hidden responses', async (t) => {
  const modules = new Map<string, NodeJS.Module | undefined>()
  const stub = (name: string, exports: unknown) => {
    const path = require.resolve(name)
    modules.set(path, require.cache[path])
    require.cache[path] = { exports, loaded: true } as NodeJS.Module
  }
  let changed: ((state: string) => void) | undefined
  const app = {
    currentState: 'active',
    addEventListener: (name: string, listener: (state: string) => void) => {
      if (name === 'change') changed = listener
      return { remove() {} }
    },
  }
  t.after(() => {
    changed?.('background')
    for (const [path, saved] of modules) {
      if (saved) require.cache[path] = saved
      else delete require.cache[path]
    }
  })
  const actions = ['把这段文字翻译成英文', '按原文整理三条结论', '列出文中有分歧的观点']
  let current = profile
  let visible = true
  let hideWhileRunning = false
  const calls: { input: string; expected: AppleProfile }[] = []
  stub('react-native', { Platform: { OS: 'ios' }, AppState: app })
  stub('expo-crypto', {})
  stub('../../modules/kivio-agent', {})
  stub('../../modules/kivio-transport', {})
  stub('../system', { appleDevice: {
    profile: async () => current,
    starterPrompts: async (input: string, expected: AppleProfile) => {
      calls.push({ input, expected })
      if (hideWhileRunning) visible = false
      return JSON.stringify({ actions })
    },
  } })
  const service = require.resolve('./briefService')
  modules.set(service, require.cache[service])
  delete require.cache[service]
  const { loadStarters } = require('./briefService') as typeof import('./briefService')
  const { key, input } = run().request!
  const load = () => loadStarters(key, input, () => visible)
  app.currentState = 'inactive'
  assert.equal(await load(), undefined)
  app.currentState = 'active'
  assert.deepEqual(await Promise.all([load(), load()]), [actions, actions])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { input, expected: { ...profile, effort: 'low', nested: 'yes' } })
  current = { ...profile, revision: 'different-account' }
  assert.equal(await load(), undefined)
  assert.equal(calls.length, 1)
  current = profile
  changed?.('background')
  hideWhileRunning = true
  assert.equal(await load(), undefined)
  assert.equal(calls.length, 2)
})
