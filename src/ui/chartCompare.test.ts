import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareValues, tableValues, type Values } from './phoneVisual'

function series(unit: string, ...numbers: number[]): Values {
  return { type: 'bar', title: 'Choices', unit, items: numbers.map((value, i) => ({ label: 'item ' + i, value })) }
}

test('selecting two categories compares the chosen baseline without inventing a time order', () => {
  const chart = series('元', 1.1, 1.3, 0.99)
  assert.deepEqual(compareValues(chart, 2, 0), { label: 'item 0', value: 1.1, delta: '-0.11', percent: '-10%', points: false })
  assert.equal(compareValues(chart, 0, 2)?.percent, '+11.11%')
  assert.equal(compareValues(chart, 1, 1)?.delta, '0')
  assert.ok(tableValues(chart).every(row => row.change === '—'))
  for (const invalid of [1.5, NaN, -1, 3]) {
    assert.equal(compareValues(chart, 0, invalid), undefined)
    assert.equal(compareValues(chart, invalid, 0), undefined)
  }
})

test('percentage points and absolute differences avoid misleading growth rates', () => {
  for (const unit of ['%', '％', 'percent']) {
    const change = compareValues(series(unit, 2.21, 2.22), 1, 0)!
    assert.equal(change.delta, '+0.01')
    assert.equal(change.points, true)
    assert.equal(change.percent, undefined)
  }
  for (const unit of ['°C', '℃', '℉', '°F', '度', 'dB', '‰'])
    assert.equal(compareValues(series(unit, 5, 10), 1, 0)?.percent, undefined)
  for (const [from, to] of [[0, 9], [-1, 1], [1, -1]])
    assert.equal(compareValues(series('', from, to), 1, 0)?.percent, undefined)
  assert.equal(compareValues(series('$', 10, 0), 1, 0)?.percent, '-100%')
})
