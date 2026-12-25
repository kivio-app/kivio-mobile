import assert from 'node:assert/strict'
import test from 'node:test'
import { chartFit } from './chartLayout'
import { enabledSkills, emptyBook, toggleSkill } from './phoneSkills'
import { chartFocus, compareValues, present, tableValues } from './phoneVisual'

test('a checked time series preserves the report, original timestamps, differences and chosen baseline', () => {
  const report = '12 月 25 日下午 2 点 48°F；12 月 25 日晚上 10 点 42°F；12 月 26 日凌晨 4 点 38°F'
  const items = [['12 月 25 日下午 2 点', 48], ['12 月 25 日晚上 10 点', 42], ['12 月 26 日凌晨 4 点', 38]]
  const data = { type: 'line', title: '分时读数', axis: '时刻', metric: '读数', unit: '°F', items }
  const raw = report + '\n\n```kivio\n' + JSON.stringify(data) + '\n```'
  const result = present(raw)
  assert.deepEqual(present(raw, true), result)
  assert.equal(result.body, report)
  const chart = result.visual
  assert.ok(chart?.type === 'line')
  assert.deepEqual(chart.items.map(point => point.label), items.map(row => row[0]))
  assert.equal(chartFocus(chart), 2)
  assert.equal(compareValues(chart, 2, 0)?.delta, '-10')
  assert.equal(compareValues(chart, 2, 1)?.delta, '-4')
  assert.equal(compareValues(chart, 2, 0)?.percent, undefined)
  const changes = tableValues(chart).map(row => row.change)
  assert.deepEqual(changes, ['—', '-6', '-4'])
  assert.equal(chartFit(chart, changes, 232, 1.65, '表格').stack, true)
})

test('data overview can be disabled and restored independently per project', () => {
  const first = emptyBook('first')
  const second = emptyBook('second')
  const enabled = (book: typeof first) => enabledSkills(book).some(row => row.id === 'numbers')
  const off = toggleSkill(first, 'numbers')
  assert.equal(enabled(first), true)
  assert.equal(enabled(off), false)
  assert.equal(enabled(second), true)
  assert.equal(enabled(toggleSkill(off, 'numbers')), true)
})
