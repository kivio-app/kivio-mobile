import assert from 'node:assert/strict'
import test from 'node:test'
import { menuGesture, menuHit, menuInset, menuViewport, revealMenuRow, type MenuRect } from './slideMenuGesture'

const viewport = { x: 32, y: 98, width: 302, height: 130 }
const first = { x: menuInset, y: menuInset, width: 294, height: 60 }
const second = { ...first, y: 66 }
const frames = new Map<string, MenuRect>([
  ['all', first], ['pc', second], ['offline', { ...first, y: 128 }], ['last', { ...first, y: 190, height: 82 }],
])
const rows = Array.from(frames.keys(), key => ({ key, disabled: key === 'offline' }))
const hit = (x: number, y: number, top = 0) =>
  menuHit({ identifier: 0, pageX: viewport.x + x, pageY: viewport.y + y }, viewport, top, rows, frames)

test('all four outside insets are equal, and padding and gaps have no selection', () => {
  assert.equal(menuInset, 4)
  assert.deepEqual([first.x, first.y, viewport.width - first.x - first.width, viewport.height - second.y - second.height],
    [4, 4, 4, 4])
  assert.equal(hit(4, 4), 'all')
  assert.equal(hit(297, 125), 'pc')
  for (const [x, y] of [[3, 32], [298, 32], [100, 3], [100, 126], [100, 65]]) assert.equal(hit(x, y), undefined)
})

test('hit testing uses window position, scroll offset and measured variable heights', () => {
  assert.equal(hit(100, 5, 62), 'pc')
  assert.equal(hit(100, 85, 62), undefined)
  assert.equal(hit(100, 123, 146), 'last')
  assert.equal(hit(100, -10, 62), undefined)
  assert.equal(hit(100, 140, 62), undefined)
  assert.equal(menuHit({ identifier: 0, pageX: 100, pageY: 126 }, undefined, 0, rows, frames), undefined)
  assert.equal(menuHit({ identifier: 0, pageX: 100, pageY: 126 }, viewport, 0, rows.slice(1), frames), undefined)
})

test('a popup flip invalidates the old origin before the next frame, including delayed measurements', () => {
  const view = menuViewport()
  const point = { identifier: 0, pageX: 100, pageY: 125 }
  const target = () => menuHit(point, view.read(), 0, rows, frames)
  view.measure()(32, 98, 302, 130)
  assert.equal(target(), 'all')
  const late = view.measure()
  const flipped = view.measure(true)
  assert.equal(target(), undefined)
  flipped(32, 36, 302, 130)
  late(32, 98, 302, 130)
  assert.equal(target(), 'pc')
})

test('long menus reveal the chosen row once without displacing an already visible selection', () => {
  assert.equal(revealMenuRow(first, 130, 276, 0), 0)
  assert.equal(revealMenuRow(second, 130, 276, 32), 32)
  assert.equal(revealMenuRow(frames.get('last')!, 130, 276, 0), 146)
  assert.equal(revealMenuRow({ ...first, height: 200, y: 90 }, 100, 360, 0), 86)
  assert.equal(revealMenuRow(first, 130, 276, 146), 0)
})

test('plain swipes cannot select, held previews change once per row and release is consumed once', () => {
  const drag = menuGesture()
  assert.equal(drag.release(0, 'pc'), undefined)
  drag.start(0, 'all')
  assert.ok(drag.active())
  assert.equal(drag.move(0, 'all'), false)
  assert.equal(drag.move(0, 'pc'), true)
  assert.equal(drag.move(0, 'pc'), false)
  assert.equal(drag.release(0, 'pc'), 'pc')
  assert.equal(drag.release(0, 'pc'), undefined)
  assert.ok(!drag.active())
})

test('outside release, cancellation and a different finger never apply the last preview', () => {
  const drag = menuGesture()
  drag.start(0, 'all')
  drag.move(0, 'pc')
  assert.equal(drag.release(0, hit(310, 50)), undefined)
  drag.start(0, 'all')
  drag.move(1, 'pc')
  assert.equal(drag.release(0, 'pc'), undefined)
  drag.start(0, 'all')
  assert.equal(drag.release(1, 'pc'), undefined)
  drag.start(0, 'pc')
  drag.cancel()
  assert.equal(drag.release(0, 'pc'), undefined)
})
