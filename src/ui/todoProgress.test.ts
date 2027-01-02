import assert from 'node:assert/strict'
import test from 'node:test'
import type { TodoItem } from '../core/types'
import { workStatusLayout } from './chatLayout'
import { todoProgress } from './todoProgress'

const list = (...statuses: TodoItem['status'][]) =>
  statuses.map((status, i) => ({ id: String(i), content: 'Step ' + i, status }))

test('the composer and checklist share a count that excludes cancelled steps', () => {
  const items = list('completed', 'in_progress', 'pending', 'cancelled')
  assert.deepEqual(todoProgress(items), { completed: 1, total: 3, resolved: false })
  assert.equal(items.length, 4)
  assert.deepEqual(todoProgress(list('completed', 'completed', 'cancelled')),
    { completed: 2, total: 2, resolved: true })
})

test('an empty queue has no finished indicator, cancelled rows remain available for inspection', () => {
  assert.deepEqual(todoProgress([]), { completed: 0, total: 0, resolved: false })
  assert.deepEqual(todoProgress(list('cancelled')), { completed: 0, total: 0, resolved: true })
})

test('the status row gives up the clock before shrinking the text or wrapping the controls', () => {
  assert.equal(workStatusLayout(412, 1, true, true, false).clock, 'units')
  assert.deepEqual(workStatusLayout(448, 1, true, true, true),
    { clock: 'units', showTodoTitle: true, showPlanTitle: true })
  assert.deepEqual(workStatusLayout(412, 1, true, true, true),
    { clock: 'units', showTodoTitle: true, showPlanTitle: false })
  assert.deepEqual(workStatusLayout(304, 1, true, true, true),
    { clock: 'short', showTodoTitle: false, showPlanTitle: false })
  assert.deepEqual(workStatusLayout(304, 1.35, true, true, true),
    { clock: 'hidden', showTodoTitle: false, showPlanTitle: false })
  assert.equal(workStatusLayout(304, 1.35, false, true, true).showTodoTitle, true)
})
