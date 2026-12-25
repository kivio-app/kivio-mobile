import assert from 'node:assert/strict'
import test from 'node:test'
import { batchHit, batchLayoutShift, batchScope, batchVelocity, beginBatch } from './phoneBatchSelection'

const visible = ['a', 'b', 'c', 'd', 'e']

test('the first long press selects its own row and continues the same stroke without a menu', () => {
  const drag = beginBatch(visible, undefined, 'b')!
  assert.equal(drag.before, undefined) // cancellation returns to the original, non-selecting drawer
  assert.deepEqual(drag.initial, { ids: ['b'], previous: [] })
  assert.deepEqual(drag.visit(3), { ids: ['b', 'c', 'd'], previous: [] })
  assert.equal(drag.visit(1), undefined)
  assert.equal(beginBatch(visible, undefined, 'remote'), undefined)
})

test('repeated layout and a footer resize while holding still leave the first stroke active', () => {
  const frame = { x: 0, y: 80, width: 320, height: 480 }
  const smaller = { ...frame, height: 462 }
  const drag = beginBatch(visible, undefined, 'b')!
  assert.equal(batchLayoutShift(frame, { ...frame }, false), false)
  assert.equal(batchLayoutShift(frame, smaller, false), false)
  assert.deepEqual(drag.visit(3)?.ids, ['b', 'c', 'd'])
  assert.equal(batchLayoutShift(smaller, { ...smaller }, true), false)
  assert.equal(batchLayoutShift(smaller, frame, true), true)
  assert.equal(batchLayoutShift(frame, { ...frame, y: 88 }, false), true)
  assert.equal(batchLayoutShift(frame, { ...frame, width: 240 }, false), true)
})

test('a native interruption or reorder keeps the long-pressed chat, but back can cancel it', () => {
  const drag = beginBatch(visible, undefined, 'b')!
  assert.deepEqual(drag.rollback('interrupt', visible), drag.initial)
  drag.visit(4)
  assert.deepEqual(drag.rollback('interrupt', ['e', 'a', 'b']), { ids: ['b'], previous: [] })
  assert.deepEqual(drag.rollback('interrupt', ['a', 'e']), { ids: [], previous: undefined })
  assert.equal(drag.rollback('cancel', visible), undefined)
})

test('when already selecting, an interruption rolls back only the pending stroke and trims undo', () => {
  const before = { ids: ['a', 'd'], previous: ['c', 'd'] }
  const drag = beginBatch(visible, before, 'd')!
  drag.visit(0)
  assert.equal(drag.rollback('interrupt', visible), before)
  assert.deepEqual(drag.rollback('interrupt', ['a', 'c']), { ids: ['a'], previous: ['c'] })
  assert.deepEqual(drag.rollback('cancel', ['a', 'c']), { ids: ['a'], previous: ['c'] })
})

test('a hold paints once across skipped rows, reversals and the original row', () => {
  const before = { ids: ['d'] }
  const drag = beginBatch(visible, before, 'b')!
  assert.deepEqual(drag.initial, { ids: ['d', 'b'], previous: ['d'] })
  assert.equal(drag.visit(1), undefined)
  assert.deepEqual(drag.visit(4)?.ids, ['d', 'b', 'c', 'e'])
  assert.equal(drag.visit(2), undefined)
  assert.equal(drag.visit(4), undefined)
  const last = drag.visit(0)!
  assert.deepEqual(new Set(last.ids), new Set(visible))
  assert.deepEqual(last.previous, ['d'])
  assert.deepEqual(before.ids, ['d'])
})

test('starting on a checked row clears in both directions and may leave an empty selection', () => {
  const before = { ids: ['b', 'c', 'e'], previous: ['d'] }
  const drag = beginBatch(visible, before, 'c')!
  assert.deepEqual(drag.initial.ids, ['b', 'e'])
  assert.deepEqual(drag.visit(0)?.ids, ['e'])
  assert.equal(drag.visit(2), undefined)
  assert.deepEqual(drag.visit(4), { ids: [], previous: before.ids })
  assert.equal(drag.visit(0), undefined)
  assert.deepEqual(drag.before, { ids: ['b', 'c', 'e'], previous: ['d'] })
})

test('ignore headers, unknown targets and events outside the list', () => {
  assert.equal(beginBatch(visible, { ids: [] }, 'folder'), undefined)
  assert.equal(beginBatch([], { ids: [] }, 'a'), undefined)
  const drag = beginBatch(visible, { ids: [] }, 'e')!
  assert.equal(drag.visit(-1), undefined)
  assert.equal(drag.visit(visible.length), undefined)
  assert.deepEqual(drag.visit(2)?.ids, ['e', 'c', 'd'])
})

test('scope changes prune hidden rows from both selection and undo', () => {
  const before = { ids: ['a', 'c', 'd'], previous: ['b', 'c', 'd'] }
  assert.equal(batchScope(before, visible), before)
  assert.deepEqual(batchScope(before, ['a', 'b']), { ids: ['a'], previous: ['b'] })
  assert.deepEqual(batchScope(before, ['c']), { ids: ['c'], previous: undefined })
  assert.deepEqual(batchScope(before, []), { ids: [], previous: undefined })
  assert.deepEqual(batchScope({ ids: [], previous: ['d'] }, visible), { ids: [], previous: ['d'] })
})

test('measured content coordinates support variable heights, group gaps and a scrolled viewport', () => {
  const rows = new Map([
    ['a', { y: 0, height: 46 }],
    ['b', { y: 46, height: 72 }],
    ['c', { y: 168, height: 52 }],
    ['stale', { y: 220, height: 46 }],
  ])
  assert.equal(batchHit(visible, rows, 0), 0)
  assert.equal(batchHit(visible, rows, 46), 1)
  assert.equal(batchHit(visible, rows, 117.5), 1)
  assert.equal(batchHit(visible, rows, 118), -1)
  assert.equal(batchHit(visible, rows, 160 + 10), 2)
  assert.equal(batchHit(visible, rows, 220), -1)
  assert.equal(batchHit(visible, rows, 270), -1)
})

test('edge motion requires intent and has symmetric bounded speed', () => {
  for (const height of [100, 320, 1200]) {
    assert.equal(batchVelocity(0, height, false), 0)
    assert.equal(batchVelocity(height, height, false), 0)
    assert.equal(batchVelocity(height / 2, height, true), 0)
    const slow = batchVelocity(10, height, true)
    assert.ok(slow < 0 && slow > batchVelocity(0, height, true))
    assert.equal(-slow, batchVelocity(height - 10, height, true))
    assert.equal(batchVelocity(-20, height, true), batchVelocity(0, height, true))
  }
  assert.equal(batchVelocity(0, 0, true), 0)
})
