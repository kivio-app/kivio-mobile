import test from 'node:test'
import assert from 'node:assert/strict'
import { beginEffortDrag, effortStops } from './effortDrag'
import { effortPosition, effortThumb } from './phoneSelection'
import { effortPaint } from './desktopPalette'
import { withPersistentStop } from './persistentMode'

const choices = (keys: string[]) => keys.map(value => ({ value, disabled: false }))

test('the header swipe and the slider hit the same provider stops at phone and tablet widths', () => {
  for (const keys of [['low'], ['off', 'high'], ['low', 'medium', 'high', 'max'], ['off', 'a', 'b', 'c', 'd']]) {
    for (const width of [145, 240, 320, 480]) {
      for (const mode of [false, true]) {
        const { stops, end } = effortStops(choices(keys), mode, false)
        const travel = width - 2 * effortThumb
        assert.equal(stops[keys.length - 1].ratio, end)
        assert.equal(stops.at(-1)?.ratio, 1)
        const grip = beginEffortDrag(stops, mode ? keys.length : -1, effortThumb, travel, width, 0, -1)!
        for (const [i, stop] of [...stops.entries()].reverse()) {
          const x = effortThumb + stop.ratio * travel
          const result = grip.sample(x, 300 * (stops.length - i))
          assert.equal(result.index, i)
          assert.ok(Math.abs(result.ratio - stop.ratio) < 0.0001)
          if (!mode) assert.equal(Math.round(effortPosition(x, width, keys.length, keys[0])), i)
        }
      }
    }
  }
})

const options = choices(['off', 'low', 'high', 'max'])
const { stops } = effortStops(options, true, false)
const grip = () => beginEffortDrag(stops, 4, 0, 300, 80, 0, 1)!

test('a moving release predicts direction but a pause and a reversal cancel momentum', () => {
  const fast = grip(), paused = grip(), reversed = grip()
  for (const g of [fast, paused, reversed]) {
    g.sample(100, 22)
    assert.equal(g.sample(117.6, 38).index, 1)
  }
  assert.equal(fast.sample(117.6, 40, true).index, 2)
  assert.equal(paused.sample(117.6, 158, true).index, 1)
  assert.equal(reversed.sample(113.6, 50, true).index, 1)
})

test('a flick to maximum cannot spill into the independent persistent switch', () => {
  const g = grip()
  g.sample(240, 18)
  assert.equal(g.sample(277, 30, true).index, 3)
  assert.equal(g.sample(285, 40, true).index, 4)
  assert.equal(g.sample(270, 45, true).index, 4)
  assert.equal(g.sample(260, 50, true).index, 3)
  const locked = effortStops(options, true, true)
  assert.equal(beginEffortDrag(locked.stops, 4, 0, 300, 0, 0, -1)?.sample(400, 24, true).index, 3)
})

test('a direct mode tap selects only this turn and does not write a reasoning setting', () => {
  const writes: string[] = []
  const mode = { scope: 'link', active: false, toggle: () => writes.push('toggle') }
  const values = options.map(({ value }) => ({ key: value, title: value, run: () => writes.push(value) }))
  const { levels } = withPersistentStop(values, undefined, mode)
  const tap = beginEffortDrag(stops, 4, 0, 300, 299, 0, -1)!.sample(299, 100, true)
  levels[tap.index].run()
  assert.deepEqual(writes, ['toggle'])
  assert.equal(effortPaint('extra high'), effortPaint('xhigh'))
  assert.equal(effortPaint('persistent').glow, '#92edff')
  assert.equal(effortPaint('toString'), effortPaint('unknown'))
})
