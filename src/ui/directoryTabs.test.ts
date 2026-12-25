import assert from 'node:assert/strict'
import test from 'node:test'
import { directoryOrder, directoryTrack } from './directoryTabsLayout'
import { releaseTab } from './motion'

test('directory strip waits for the viewport and scaled labels before claiming a drag', () => {
  for (const [viewport, content] of [[0, 0], [0, 176], [185, 0], [NaN, 176], [185, Infinity]]) {
    const track = directoryTrack(viewport, content)
    assert.equal(track.slide, false)
    assert.equal(track.scroll, false)
    assert.equal(track.reveal({ x: 60, width: 56 }), undefined)
  }
  assert.equal(directoryTrack(176, 176.25).slide, true)
  assert.equal(directoryTrack(176, 177).slide, false)
})

test('large text or trailing controls can switch a fitted strip to scrolling and back', () => {
  const row = 320 - 20
  const width = 244
  const last = { x: 164, width: 80 }
  const withArchive = directoryTrack(row - 40, width)
  assert.equal(withArchive.slide, true)
  assert.equal(withArchive.scroll, false)
  assert.equal(withArchive.reveal(last), 0)

  const withAddAndCollapse = directoryTrack(row - 2 * 42, width)
  assert.equal(withAddAndCollapse.slide, false)
  assert.equal(withAddAndCollapse.scroll, true)
  assert.equal(withAddAndCollapse.reveal(last), 28)
  assert.equal(directoryTrack(row, 350).scroll, true)
  assert.equal(directoryTrack(394, 350).reveal(last), 0)
})

test('revealing the selected tab uses its measured position and clamps both ends', () => {
  const track = directoryTrack(160, 320)
  assert.equal(track.reveal(), undefined)
  assert.equal(track.reveal({ x: 4, width: 0 }), undefined)
  const frames = [4, 108, 212].map(x => ({ x, width: 104 }))
  assert.deepEqual(frames.map(track.reveal), [0, 80, 160])
  assert.deepEqual(frames.reverse().map(track.reveal), [160, 80, 0])
  assert.equal(directoryTrack(80, 320).reveal(frames[1]), 120)
})

test('horizontal releases follow recent, sets and projects in either direction', () => {
  assert.deepEqual(directoryOrder, ['recent', 'set', 'project'])
  for (const centers of [[32, 88, 144], [144, 88, 32]]) {
    const direction = Math.sign(centers[1] - centers[0])
    assert.equal(directoryOrder[releaseTab(centers, 0, centers[0] + 16 * direction, 0.6 * direction)], 'set')
    assert.equal(directoryOrder[releaseTab(centers, 1, centers[2], 0, 0)], 'project')
    assert.equal(directoryOrder[releaseTab(centers, 2, centers[0], 0)], 'recent')
  }
})
