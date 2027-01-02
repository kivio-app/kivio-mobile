import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogWidth, compactSearch, pickerRoom, popupPlacement, type PopupIntent } from './popupPlacement'
const room = { width: 420, height: 840, insets: { left: 1, right: 1, top: 36, bottom: 30 } }
test('model search above the keyboard respects folded windows without subtracting safe insets twice', () => {
  const button = { x: 290, y: 51, width: 99, height: 36 }
  const keyboard = { open: true, screenY: 450, height: 0 }
  const fitted = pickerRoom(room, keyboard)
  assert.equal(fitted.insets?.bottom, 390)
  assert.deepEqual(fitted, pickerRoom(room, { open: true, height: 390 }))
  const p = popupPlacement(fitted, button, 'picker', 386, 520)
  assert.equal(p.top, 91)
  assert.equal(p.top + p.maxHeight, 440)
  const folded = { ...room, insets: { ...room.insets, bottom: 440 } }
  assert.equal(pickerRoom(folded, keyboard), folded)
  assert.equal(pickerRoom(room, { open: false, height: 390 }), room)
})

test('a model list may cover its trigger, but never a keyboard or hinge', () => {
  const mid = { x: 32, y: 185, width: 300, height: 52 }
  const fitted = pickerRoom(room, { open: true, screenY: 426, height: 414 })
  const p = popupPlacement(fitted, mid, 'picker', 378, 515)
  assert.equal(p.maxHeight, 316)
  assert.ok(p.top >= 46 && p.top + p.maxHeight <= 416)
  assert.equal(p.sourceY, 211)
  const less = popupPlacement({ ...room, height: 248 }, mid, 'picker', 378, 515)
  assert.equal(less.top, 46)
  assert.equal(less.maxHeight, 162)
  const slider = popupPlacement(fitted, mid, 'picker', 378, 94)
  assert.equal(slider.top, mid.y + mid.height + 4)
})

test('very short landscape panels can show search and a result together, within one pane', () => {
  const flat = { ...room, width: 760, height: 368 }
  const frame = pickerRoom(flat, { open: true, screenY: 126, height: 242 })
  const width = catalogWidth(frame, true, 378)
  const button = { x: 180, y: 150, width: 540, height: 56 }
  const p = popupPlacement(frame, button, 'picker', width, 515)
  assert.equal(compactSearch(p.maxHeight), true)
  assert.ok(p.width >= 540 && p.top + p.maxHeight <= 126)
  assert.equal(catalogWidth(flat, false, 378), 378)
  assert.equal(catalogWidth(room, true, 378), 378)
  const pane = popupPlacement({ ...frame, width: 314 }, button, 'picker', width, 515)
  assert.ok(pane.left >= 11 && pane.left + pane.width <= 303)
})

test('actions open diagonally out from the ellipsis in all four corners', () => {
  for (const x of [48, 345])
    for (const y of [100, 733]) {
      const p = popupPlacement(room, { x, y, width: 27, height: 35 }, 'actions', 194, 250)
      assert.equal(p.towardsLeft, x > 300)
      assert.equal(p.flip, y > 600)
      assert.equal(p.left, x > 300 ? x + 5 - 194 : x + 22)
      assert.equal(p.top, y > 600 ? y - 254 : y + 39)
      assert.equal(p.left + p.width / 2 + p.fromX, x + 13.5)
    }
})
test('usage is directly below its trigger even in the lower half, unless it cannot fit', () => {
  const a = { x: 151, y: 470, width: 128, height: 31 }
  const p = popupPlacement(room, a, 'details', 250, 250)
  assert.equal(p.left, 90)
  assert.equal(p.edge.top, 505)
  const up = popupPlacement(room, { ...a, y: 699 }, 'details', 250, 250)
  assert.equal(up.left, 90)
  assert.equal(up.edge.bottom, 145)
})

test('the Bots computer list drops below its header pill and scrolls inside the available pane', () => {
  for (const { width, height, top, right, y } of [
    { width: 320, height: 568, top: 26, right: 0, y: 39 },
    { width: 430, height: 932, top: 59, right: 0, y: 117 },
    { width: 844, height: 390, top: 0, right: 47, y: 64 },
    { width: 1194, height: 834, top: 24, right: 620, y: 84 },
  ]) {
    const frame = { width, height, insets: { left: 0, right, top, bottom: 24 } }
    const pill = { x: width - right - 174, y, width: 118, height: 32 }
    const placement = popupPlacement(frame, pill, 'details', 400, 22 * 64)
    assert.equal(placement.flip, false)
    assert.equal(placement.edge.top, y + pill.height + 4)
    assert.ok(placement.left >= 10 && placement.left + placement.width <= width - right - 10)
    assert.ok(placement.top + placement.maxHeight <= height - 34)
    assert.ok(placement.maxHeight >= 2 * 64 && placement.maxHeight < 22 * 64)
  }
})

test('insets, split widths and oversized scrolling content stay clear of the edges', () => {
  for (const width of [260, 320, 393, 840, 1024])
    for (const height of [212, 340, 640, 885])
      for (const x of [0, width / 2, width - 25])
        for (const y of [0, 69, height / 2, height - 20])
          for (const kind of ['details', 'actions', 'picker'] as PopupIntent[]) {
            const p = popupPlacement(
              { ...room, width, height },
              { x, y, width: 25, height: 36 },
              kind,
              330,
              960,
            )
            assert.ok(p.left >= 11 && p.left + p.width <= width - 11)
            assert.ok(p.top >= 46 && p.top + p.maxHeight <= height - 40)
            assert.ok(p.pivotX >= 0 && p.pivotX <= p.width)
          }
})

test('composer checklists grow upward even when a short list fits below', () => {
  const button = { x: 201, y: 506, width: 92, height: 42 }
  for (const listHeight of [84, 212, 600]) {
    const card = popupPlacement(room, button, 'above', 336, listHeight)
    assert.equal(card.flip, true)
    assert.equal(card.top + Math.min(listHeight, card.maxHeight), button.y - 4)
    assert.ok(card.top >= 46)
  }
  assert.equal(popupPlacement(room, button, 'details', 336, 84).flip, false)
})

test('a narrow checklist stays in its safe pane when the keyboard is open', () => {
  const available = pickerRoom({ ...room, width: 304 }, { open: true, screenY: 386, height: 454 })
  const button = { x: 230, y: 274, width: 64, height: 42 }
  const card = popupPlacement(available, button, 'above', 336, 330)
  assert.equal(card.flip, true)
  assert.ok(card.left >= 11 && card.left + card.width <= 293)
  assert.ok(card.top >= 46 && card.top + card.maxHeight < button.y)
})
