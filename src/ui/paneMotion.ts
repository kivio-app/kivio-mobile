import { dockOrderFor, type PhonePage } from './phoneSelection'

export type PaneSide = 'drawer' | 'right'
export const direction = (side: PaneSide) => (side === 'drawer' ? 1 : -1)
export const paneWidth = (width: number) => Math.min(Math.round(width * 0.83), 368)

export function shouldPan(dx: number, dy: number) {
  return Math.abs(dx) > 7 && Math.abs(dx) > Math.abs(dy) * 1.65
}

// Use the logical dock order, independent of which hand holds the phone.
// A chat swiped right has no prior tab. Its existing drawer owns that drag.
const order = dockOrderFor(false)
export function adjacentTab(active: PhonePage, dx: number): PhonePage | undefined {
  if (!Number.isFinite(dx) || !dx) return
  return order[order.indexOf(active) + (dx < 0 ? 1 : -1)]
}

// A full-width Pressable can still fire after a horizontal drag. At the
// boundary, claim the gesture without moving or selecting the current tab.
// Only an unpinned chat drawer owns the opening rightward swipe.
export function tabDragTarget(active: PhonePage, dx: number, pinned: boolean) {
  if (!Number.isFinite(dx) || !dx || (active === 'Home' && dx > 0 && !pinned)) return
  return adjacentTab(active, dx) ?? active
}

export function tabTravel(from: PhonePage, to: PhonePage) {
  return Math.sign(order.indexOf(to) - order.indexOf(from))
}

// PanResponder starts measuring again when it wins the gesture. For a quick
// swipe the finger can already be well past the threshold at that point.
export function tabDisplacement(start: { x: number; y: number }, gesture: {
  x0?: number; y0?: number; dx: number; dy: number
}) {
  return {
    dx: gesture.dx + ((gesture.x0 ?? start.x) - start.x),
    dy: gesture.dy + ((gesture.y0 ?? start.y) - start.y),
  }
}

export function tabSwipe(active: PhonePage, target: PhonePage, dx: number, dy: number, vx: number, width: number) {
  if (width <= 0 || !shouldPan(dx, dy) || adjacentTab(active, dx) !== target) return false
  const speed = Math.sign(dx) * vx
  if (!Number.isFinite(speed) || speed < -0.35) return false
  return Math.abs(dx) >= Math.min(132, width * 0.27) || (Math.abs(dx) >= 26 && speed >= 0.52)
}

export function tabProgress(active: PhonePage, target: PhonePage, dx: number, width: number) {
  if (width <= 0 || adjacentTab(active, dx) !== target) return 0
  return Math.tanh(dx / Math.min(180, width * 0.4))
}

export function fraction(position: number, dx: number, side: PaneSide, width: number) {
  const sign = direction(side)
  return sign * Math.max(0, Math.min(1, (position + dx / Math.max(width, 1)) * sign))
}

// vx is in layout points per millisecond. Short, deliberate flings and slow
// drags have different end conditions, including after a reversal.
export function shouldReveal(value: number, vx: number, side: PaneSide) {
  return Math.abs(vx) >= 0.46 ? vx * direction(side) > 0 : value * direction(side) >= 0.5
}

export function canStartPane(
  x: number,
  y: number,
  dx: number,
  width: number,
  height: number,
  bottom: number,
) {
  // Keep even the outer tab hit areas available for sliding along the original dock.
  if (y >= height - bottom - 86) return false
  return dx > 0 ? x < 54 || y < height - bottom - 192 : x > width - 54
}
