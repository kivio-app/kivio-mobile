import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayChange, applyDisplay } from './replyState'
import {
  blankSkill,
  emptyBook,
  learned,
  skillDraft,
  updateSkill,
  dropSkill,
  savedRecipe,
  toggleSkill,
  builtins,
} from './phoneSkills'
import { inspectSkills, applyReview, type ReviewHandler } from './skillReview'
import { recipeIdentity, makeRecipe, withFormat } from './skillRecipes'

test('card changes are scoped, serializable and cannot change transcript data', () => {
  const a = { recordId: 'one', prompt: 'q', text: 'answer' },
    b = { recordId: 'two', prompt: 'next', marked: [0] }
  const state = { id: 'chat', turns: [a, b] }
  const input = displayChange(
    'replyView',
    JSON.stringify({
      chartIndex: 0,
      chartTable: false,
      text: 'replacement',
      toolDetails: [3, 0, 3],
      prompt: 'no',
    }),
  )!
  const view = applyDisplay(state, 'chat', 'one', input)!
  assert.equal(view.turns[1], b)
  assert.deepEqual(view.turns[0], { ...a, chartIndex: 0, chartTable: false, toolDetails: [0, 3] })
  assert.equal(applyDisplay(state, 'other', 'one', input), state)
  assert.equal(applyDisplay(state, 'chat', 'wrong', input), state)
  for (const v of [
    'null',
    '{}',
    '{"toolsExpanded":"false"}',
    '{"chartIndex":1}',
    '{"chartIndex":10,"chartTable":false}',
    '{"chartIndex":-1,"chartTable":true}',
    '{"chartBase":1}',
    '{"chartIndex":1,"chartTable":true,"chartBase":10}',
    '{"chartIndex":1,"chartTable":true,"chartBase":0.5}',
    '{"toolDetails":[72]}',
    '[]',
    'bad',
  ])
    assert.equal(displayChange('replyView', v), undefined)
  assert.deepEqual(displayChange('replyView', '{"chartIndex":9,"chartTable":true}'), { chartIndex: 9, chartTable: true })
  for (const chartBase of [-1, 0, 9]) {
    const value = { chartIndex: 1, chartTable: true, chartBase }
    assert.deepEqual(displayChange('replyView', JSON.stringify(value)), value)
  }
  assert.deepEqual(displayChange('mark', '[3,1,3]'), { marked: [1, 3] })
  assert.deepEqual(displayChange('mark', '[]'), { marked: [] })
  assert.equal(displayChange('mark', '[10]'), undefined)
})

test('routine identities distinguish outcomes, not once-only inputs', () => {
  const a = skillDraft(['storage', 'battery'])!
  const b = skillDraft(['battery', 'storage'])!
  assert.equal(a.name, b.name)
  assert.equal(a.from, b.from)
  assert.notEqual(
    recipeIdentity('files.downloads|files.inspect'),
    recipeIdentity('files.inspect|files.downloads'),
  )
  assert.notEqual(
    makeRecipe(withFormat(['search'], 'release'))?.from,
    makeRecipe(withFormat(['search'], 'fact'))?.from,
  )
  for (const bad of [
    [],
    ['secret'],
    [':unknown'],
    [':release', 'search'],
    ['search|open'],
    ['__proto__'],
    Array(9).fill('open'),
  ])
    assert.equal(makeRecipe(bad), undefined)
  assert.deepEqual(withFormat(['calculate'], 'release'), ['calculate'])
  assert.deepEqual(withFormat(['search'], 'real search query'), ['search'])
})

const book = { ...emptyBook('scope'), auto: true, remember: true }
test('single steps remain compact until a distinct stage is verified twice', () => {
  for (const codes of [['clock.timers'], ['search'], ['battery', 'battery']]) {
    const history = learned(learned(book, codes), codes)
    assert.equal(history.custom.length, 0)
    assert.equal(history.patterns.length, 1)
    assert.equal(history.patterns[0].count, 2)
    assert.ok(skillDraft(codes))
  }
  assert.equal(skillDraft([':release']), undefined)
  assert.equal(skillDraft(['battery', ':release']), undefined)
  const path = ['search', ':release']
  const workflow = learned(learned(book, path), path)
  assert.equal(workflow.custom.length, 1)
  assert.equal(learned(workflow, path).custom.length, 1)
})
const first = { ...blankSkill(), name: '版本摘要', brief: '核对发布', instructions: '核对日期' }
const other = { ...blankSkill(), name: '发版速报', brief: '项目正式版', instructions: '标出版本号' }
test('opt-in habits reuse a previous workflow and keep uncertain cases for review', () => {
  const twice = learned(learned(book, ['storage', 'battery']), ['battery', 'storage'])
  assert.equal(twice.custom.length, 1)
  assert.equal(twice.patterns.length, 1)
  assert.equal(learned(twice, ['storage', 'battery']).custom.length, 1)
  const deleted = dropSkill(twice, twice.custom[0].id)
  assert.equal(learned(deleted, ['battery', 'storage']).custom.length, 0)
  const b = updateSkill(book, first)
  const reviewed = learned(learned(b, ['search'], first.id), ['search'], first.id)
  assert.equal(reviewed.custom.length, 1)
  assert.equal(reviewed.patterns[0].review, true)
  const old = updateSkill(book, skillDraft(['search'])!)
  assert.equal(learned(learned(old, ['search', ':release']), ['search', ':release']).custom.length, 1)
})

test('merge preserves identity, examples, both routes, disabled state and validates revision', async () => {
  const a = { ...first, from: 'search', starter: '查当前项目' },
    b = { ...other, from: 'search|:release' }
  const before = toggleSkill(toggleSkill(updateSkill(updateSkill(book, a), b), a.id), b.id)
  const proposed = { ...a, instructions: '核对日期\n标出版本号' }
  const review = await inspectSkills(before, { mode: 'tidy' }, async () =>
    JSON.stringify({ action: 'merge', target: a.id, other: b.id, proposal: proposed, via: 'model' }),
  )
  const next = applyReview(before, review)
  assert.equal(before.custom.length, 2)
  assert.deepEqual(next.disabled, [a.id])
  assert.equal(next.custom.length, 1)
  assert.equal(next.custom[0].starter, a.starter)
  assert.equal(savedRecipe(next, ['search', ':release'])?.id, a.id)
  assert.equal(savedRecipe(next, ['search'])?.id, a.id)
  assert.equal(learned(learned(next, ['search', ':release']), ['search', ':release']).custom.length, 1)
  assert.throws(() => applyReview({ ...before, revision: 32 }, review))
  assert.throws(() => applyReview({ ...before, scope: 'another' }, review))
  assert.throws(() => applyReview(toggleSkill(before, a.id), review))
})

test('review cannot silently delete, mutate built-ins or introduce an unselected row', async () => {
  const current = updateSkill(book, first)
  const fresh = await inspectSkills(current, { mode: 'save', draft: other })
  assert.equal(fresh.action, 'save')
  assert.equal(applyReview(current, fresh).custom.length, 2)
  const duplicate = await inspectSkills(current, { mode: 'save', draft: { ...first, id: 'mine-copy' } })
  assert.equal(duplicate.action, 'reuse')
  assert.throws(() => applyReview(current, duplicate))
  const api =
    (result: unknown): ReviewHandler =>
    async () =>
      JSON.stringify(result)
  for (const res of [
    { action: 'merge', target: builtins[0].id, proposal: builtins[0] },
    { action: 'merge', target: first.id, proposal: other },
    { action: 'merge', target: first.id, proposal: first, other: 'mine-victim' },
    { action: 'reuse', target: 'unseen' },
    { action: 'refine', proposal: first },
    { action: 'delete' },
    { error: 'auth' },
  ])
    await assert.rejects(inspectSkills(current, { mode: 'save', draft: other }, api(res)))
  assert.deepEqual(current.custom, [first])
})

test('table selection and servings carry only bounded display data', () => {
  const metrics = { a0: [1, 2], b0: [2, 0] }
  assert.deepEqual(displayChange('replyView', JSON.stringify({ metrics, servings: 6 })), {
    metrics,
    servings: 6,
  })
  for (const value of [
    { servings: 100 },
    { servings: 0 },
    { metrics: { c0: [1, 1] } },
    { metrics: { a0: [2, -1] } },
    { metrics: { b0: [1, 9.3] } },
    { metrics: { a0: [1, '4'] } },
  ])
    assert.equal(displayChange('replyView', JSON.stringify(value)), undefined)
})
