import assert from 'node:assert/strict'
import test from 'node:test'
import { adjacentTab, canStartPane, direction, fraction, paneWidth, shouldPan, shouldReveal, tabDisplacement, tabDragTarget, tabProgress, tabSwipe, tabTravel } from './paneMotion'
import { dockOrderFor } from './phoneSelection'
import { homeFor, rootTab } from './phonePlaces'

test('left and right step through the visible dock once with no wraparound', () => {
  const order = dockOrderFor(false)
  assert.deepEqual(order, ['Home', 'Bots', 'Workspace', 'Settings'])
  order.forEach((active, i) => {
    assert.equal(rootTab(homeFor[active]), active)
    assert.equal(adjacentTab(active, -100), order[i + 1])
    assert.equal(adjacentTab(active, 100), order[i - 1])
    assert.equal(adjacentTab(active, 0), undefined)
    if (i + 1 < order.length) {
      const next = order[i + 1]
      assert.equal(tabTravel(active, next), 1)
      assert.equal(tabTravel(next, active), -1)
      assert.equal(tabSwipe(active, next, -150, 13, 0, 397), true)
      assert.equal(tabSwipe(next, active, 30, -11, 0.6, 397), true)
      assert.ok(tabProgress(active, next, -152, 397) < 0)
      assert.equal(tabProgress(active, next, 123, 397), 0)
    }
  })
})

test('outward swipes cancel a full-width row press without reselecting the last tab', () => {
  for (const pinned of [false, true]) {
    assert.equal(tabDragTarget('Settings', -261, pinned), 'Settings')
    assert.equal(tabProgress('Settings', 'Settings', -261, 390), 0)
    assert.equal(tabSwipe('Settings', 'Settings', -261, 0, -1, 390), false)
    assert.equal(tabDragTarget('Settings', 150, pinned), 'Workspace')
    assert.equal(tabDragTarget('Home', -150, pinned), 'Bots')
  }
  assert.equal(tabDragTarget('Home', 210, false), undefined)
  assert.equal(tabDragTarget('Home', 210, true), 'Home')
  assert.equal(tabDragTarget('Settings', 0, false), undefined)
})

test('short drag, reverse, vertical, stale routes and an interrupted layout do not switch pages', () => {
  for (const [x, y, vx, width] of [[-14, 0, -1.1, 390], [-96, 2, 0, 390], [-145, 117, -1, 394],
    [-146, 5, 0.8, 390], [150, 0, 2, 390], [-210, 0, -1, 0], [-99, 0, NaN, 390]]) {
    assert.equal(tabSwipe('Bots', 'Workspace', x, y, vx, width), false)
  }
  assert.equal(tabSwipe('Home', 'Settings', -1200, 1, -2, 390), false)
  assert.equal(tabSwipe('Settings', 'Home', -160, 1, -2, 390), false)
})

test('a quick swipe keeps the movement before PanResponder granted the touch', () => {
  const start = { x: 322, y: 226 }
  const grant = { x0: 195, y0: 230, dx: 0, dy: 0 }
  const first = tabDisplacement(start, grant)
  assert.deepEqual(first, { dx: -127, dy: 4 })
  assert.equal(tabSwipe('Home', 'Bots', first.dx, first.dy, 0, 390), true)
  assert.equal(tabProgress('Home', 'Bots', first.dx, 390), tabProgress('Home', 'Bots', -127, 390))
  const retreat = tabDisplacement(start, { ...grant, dx: 100, dy: -2 })
  assert.deepEqual(retreat, { dx: -27, dy: 2 })
  assert.equal(tabSwipe('Home', 'Bots', retreat.dx, retreat.dy, 0, 390), false)
  const diagonal = tabDisplacement(start, { ...grant, dx: -8, dy: 96 })
  assert.equal(tabSwipe('Home', 'Bots', diagonal.dx, diagonal.dy, -0.7, 390), false)
})

test('right swipe progress stays continuous across grant and after moving again', () => {
  const start = { x: 72, y: 204 }
  const grant = { x0: 93, y0: 209 }
  const withExtra = (dx: number) => tabDisplacement(start, { ...grant, dx, dy: 0 })
  assert.equal(withExtra(0).dx, 21)
  assert.equal(withExtra(1).dx, 22)
  assert.equal(withExtra(60).dx, 81)
  const flick = withExtra(9)
  assert.equal(tabSwipe('Bots', 'Home', flick.dx, flick.dy, 0.85, 390), true)
  const turned = withExtra(-151)
  assert.equal(tabSwipe('Bots', 'Home', turned.dx, turned.dy, -0.95, 390), false)
})

test('menus leave part of the chat visible on phones and tablets', () => {
  assert.equal(paneWidth(400), 332)
  assert.equal(paneWidth(860), 368)
  assert.equal(shouldPan(6, 1), false)
  assert.equal(shouldPan(-28, 44), false)
  assert.equal(shouldPan(-25, 3), true)
})

test('both sides clamp drags, close on inward flings and support interrupted drags', () => {
  for (const side of ['drawer', 'right'] as const) {
    const sign = direction(side)
    const width = 320
    assert.equal(fraction(sign, -80 * sign, side, width), sign * 0.75)
    assert.equal(fraction(sign * 0.75, 800 * sign, side, width), sign)
    assert.equal(Math.abs(fraction(sign * 0.5, -680 * sign, side, width)), 0)
    assert.equal(shouldReveal(sign * 0.75, -0.85 * sign, side), false)
    assert.equal(shouldReveal(sign * 0.27, 0.85 * sign, side), true)
    assert.equal(shouldReveal(sign * 0.48, 0, side), false)
    assert.equal(shouldReveal(sign * 0.62, 0, side), true)
  }
})

test('a horizontal tab slide cannot steal the drawer gesture on either edge', () => {
  assert.equal(canStartPane(44, 770, 100, 395, 855, 48), false)
  assert.equal(canStartPane(377, 770, -100, 395, 855, 48), false)
  assert.equal(canStartPane(140, 698, 30, 395, 855, 48), false)
  assert.equal(canStartPane(140, 300, 30, 395, 855, 48), true)
  assert.equal(canStartPane(377, 300, -30, 395, 855, 48), true)
})
