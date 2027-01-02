export type AnchorRect = { x: number; y: number; width: number; height: number }
export type PopupRoom = {
  width: number
  height: number
  insets?: { left: number; right: number; top: number; bottom: number }
}
export type PopupIntent = 'actions' | 'details' | 'picker' | 'above'
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

/** Phone keyboards report either a top edge (Android) or overlap (iOS).
 * Combine, rather than sum, keyboard and fold/safe-area exclusions. */
export function pickerRoom(
  room: PopupRoom,
  keyboard: { open: boolean; screenY?: number; height: number },
): PopupRoom {
  if (!keyboard.open) return room
  const insets = room.insets ?? { left: 0, right: 0, top: 0, bottom: 0 }
  const height = keyboard.screenY == null ? keyboard.height : room.height - keyboard.screenY
  if (!Number.isFinite(height) || height <= insets.bottom) return room
  return {
    ...room,
    insets: { ...insets, bottom: Math.max(insets.bottom, Math.min(height, room.height - insets.top - 68)) },
  }
}

/** In landscape a docked keyboard can leave less than one row below search.
 * Use the width for a fixed query beside a still vertically scrolling list. */
export function catalogWidth(room: PopupRoom, keyboard: boolean, desired: number) {
  const available = room.height - (room.insets?.bottom || 0) - (room.insets?.top || 0) - 20
  return keyboard && compactSearch(available) ? Math.max(desired, 620) : desired
}

export function compactSearch(available: number) {
  return available < 154
}

/** Origin follows the control even when the final card has to shift to fit.
 * Action menus grow outwards. Detail cards stay centred over their readout.
 * When neither side fits, use the larger side and scroll inside the card. */
export function popupPlacement(
  room: PopupRoom,
  anchor: AnchorRect,
  goal: PopupIntent,
  desiredWidth: number,
  desiredHeight: number,
  margin = 10,
  gap = 4,
) {
  const { width, height, insets } = room
  const leftBound = margin + (insets?.left || 0),
    rightBound = width - margin - (insets?.right || 0)
  const topBound = margin + (insets?.top || 0),
    bottomBound = height - margin - (insets?.bottom || 0)
  const cardWidth = Math.min(desiredWidth, Math.max(1, rightBound - leftBound))
  const x = anchor.x + anchor.width * 0.5
  const y = anchor.y + anchor.height * 0.5
  const above = anchor.y - topBound - gap
  const below = bottomBound - anchor.y - anchor.height - gap
  // A composer popup stays above the trigger even when a short list
  // would fit below it. Prefer scrolling in place to covering the editor.
  const flip = goal === 'above' ? above >= Math.min(96, desiredHeight) || above > below
    : below < desiredHeight && above > below
  // A keyboard can leave half a list row next to a mid-screen control.
  // In this case let the picker overlap its trigger. Keep the original
  // pivot so that the animation still comes from the tapped control.
  const readable = goal === 'picker' ? Math.min(316, desiredHeight) : 0
  const maxHeight = Math.max(1, Math.min(bottomBound - topBound, Math.max(48, readable, flip ? above : below)))
  const edge = goal === 'actions'
  const start = anchor.x + anchor.width - 5,
    end = anchor.x + 5
  const towardsLeft =
    edge && start + cardWidth > rightBound && (end - cardWidth >= leftBound || x > (leftBound + rightBound) / 2)
  const preferred = edge ? (towardsLeft ? end - cardWidth : start) : x - cardWidth / 2
  const left = clamp(preferred, leftBound, rightBound - cardWidth)
  const line = clamp(
    flip ? anchor.y - gap : anchor.y + anchor.height + gap,
    topBound + (flip ? maxHeight : 0),
    bottomBound - (flip ? 0 : maxHeight),
  )
  return {
    left,
    width: cardWidth,
    maxHeight,
    flip,
    towardsLeft,
    top: flip ? line - Math.min(maxHeight, desiredHeight) : line,
    edge: flip ? { bottom: height - line } : { top: line },
    // Position relative to the centre, so an animated scale + translation
    // lands exactly on the button for every corner and a shifted centre.
    fromX: x - (left + cardWidth / 2),
    sourceY: y,
    line,
    pivotX: clamp(x - left, 0, cardWidth),
  }
}
