import test from 'node:test'
import assert from 'node:assert/strict'
import {
  pillDisplacement,
  navOnLeft,
  dockOrderFor,
  compactEffort,
  effortPicker,
  effortStops,
  slideIndex,
  above,
  dockLabel,
  type PhonePage,
} from './phoneSelection'

test('computer conversations keep the current workspace at the base of the vertical phone dock', () => {
  assert.deepEqual(dockOrderFor(true), ['Workspace', 'Home', 'Bots', 'Settings'])
  assert.deepEqual(dockOrderFor(false), ['Home', 'Bots', 'Workspace', 'Settings'])
  assert.equal(dockLabel(dockOrderFor(true)[0], false), 'PC')
  assert.equal(dockLabel(dockOrderFor(true)[0], true), '电脑')
})

test('the first option sits directly above the active page and every destination is reachable', () => {
  for (const page of ['Home', 'Bots', 'Workspace', 'Settings'] as PhonePage[]) {
    const targets = above(page)
    assert.equal(dockLabel('Workspace',false),'PC')
    assert.equal(dockLabel('Workspace',true),'电脑')
    assert.equal(dockLabel('Workspace',false,true),'Computers')
    assert.equal(new Set([...targets, page]).size, 4)
    assert.equal(targets.length, 3)
    if (page !== 'Home') assert.equal(targets[0], 'Home')
  }
  assert.deepEqual(
    [-25, -79, -135].map((y) => slideIndex('up', y, 54, 3)),
    [0, 1, 2],
  )
  assert.equal(slideIndex('up', 3, 54, 3), -1)
  assert.equal(slideIndex('up', -165, 54, 3), -1)
})
test('drag picking respects menu padding, row size, scroll and the visible bounds', () => {
  assert.equal(slideIndex('down', 7, 48, 3, 8), -1)
  assert.equal(slideIndex('down', 10, 48, 3, 8), 0)
  assert.equal(slideIndex('down', 61, 48, 3, 8), 1)
  assert.equal(slideIndex('down', 80, 60, 10, 8, 180, 120), 3)
  assert.equal(slideIndex('down', 201, 60, 10, 8, 180, 120), -1)
  assert.equal(slideIndex('down', 200, 60, 3, 8), -1)
})

test('effort picker keeps the exact wire token and always offers a neutral model default', () => {
  const sent: string[] = []
  const change = (v: string) => sent.push(v)
  const basic = effortPicker({ values: [], selected: 'high' }, change)
  assert.equal(basic.title, 'DEFAULT')
  assert.equal(basic.rows.length, 1)
  assert.equal(basic.rows[0].checked, true)
  basic.rows[0].run()
  const list = effortPicker(
    { values: ['MAX', 'Ultra', 'super_fast', 'default', 'MAX'], selected: 'MAX', default: 'Ultra' },
    change,
  )
  assert.equal(list.title, 'MAX')
  assert.deepEqual(
    list.rows.map((r) => r.key),
    ['MAX', 'Ultra', 'super_fast', 'default'],
  )
  for (const row of list.rows) row.run()
  assert.deepEqual(sent, ['Ultra', 'super_fast', ''])
  assert.deepEqual(
    ['x_high', 'extra-high', 'max', 'ultra', 'ULTRA_HIGH', 'none', 'auto', '', 'DEFAULT', 'constructor'].map(
      compactEffort,
    ),
    ['XH', 'XH', 'MAX', 'ULT', 'UH', 'OFF', 'A', 'D', 'D', 'constructor'],
  )
})

test('compact reasoning labels preserve distinct strengths and unknown provider names', () => {
  assert.deepEqual(
    ['low', 'Medium', 'HIGH', 'XHIGH', 'x-high', 'minimal', 'max', '默认', 'custom'].map(compactEffort),
    ['L', 'M', 'H', 'XH', 'XH', 'MIN', 'MAX', 'D', 'custom'],
  )
})

test('thumb follows each pixel, clamps beyond the ends and retains an explicit right-side preference', () => {
  assert.ok(navOnLeft())
  assert.ok(navOnLeft('left'))
  assert.equal(navOnLeft('right'), false)
  assert.deepEqual(
    [40, 27, 26, 25, 24, 23, 0, -40, -140].map((y) => pillDisplacement(y, 54, 3)),
    [0, 0, -1, -2, -3, -4, -27, -67, -162],
  )
})

test('switch-only controls resume the provider default without inventing a wire level', () => {
  const sent: string[] = []
  const picker = (selected: string) => effortStops(effortPicker({ values: ['none'], selected }, v => sent.push(v)).rows)
  const on = picker('')
  assert.deepEqual(on.map(s => s.key), ['none', 'on'])
  assert.equal(on[1].checked, true)
  on[0].run()
  picker('none')[1].run()
  assert.deepEqual(sent, ['none', ''])
})

test('a declared default anchors the lens without writing or suppressing a later explicit selection', () => {
  const sent: string[] = []
  const { rows } = effortPicker({ values: ['off', 'high'], selected: 'obsolete', default: 'high' }, v => sent.push(v))
  const [off, high] = effortStops(rows)
  assert.equal('suggested' in high && high.suggested, true)
  assert.equal(high.checked, false)
  assert.deepEqual(sent, [])
  high.run()
  off.run()
  rows.at(-1)?.run()
  assert.deepEqual(sent, ['high', 'off', ''])
})
