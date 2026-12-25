// RN reports layout and touch positions in logical pixels, velocity in points/ms.
// Canonical Emil Kowalski design-engineering cubic-bezier tuples:
export const CURVE_OUT = [0.23, 1, 0.32, 1] as const
export const CURVE_IN_OUT = [0.77, 0, 0.175, 1] as const
export const CURVE_SHEET = [0.32, 0.72, 0, 1] as const

export const tapSlop = 12
export function moved(dx: number, dy: number) {
  return dx * dx + dy * dy > tapSlop * tapSlop
}

export type Axis = 'x' | 'y' | 'undecided' | 'diagonal'
export function direction(dx: number, dy: number): Axis {
  if (!moved(dx, dy)) return 'undecided'
  const x = Math.abs(dx),
    y = Math.abs(dy)
  return x > 1.35 * y ? 'x' : y > 1.35 * x ? 'y' : 'diagonal'
}

// Keep a small amount of travel at either edge without moving off the control.
export function resist(distance: number, limit: number) {
  return (limit * distance) / (limit + Math.abs(distance))
}

/**
 * Apple WWDC "Designing Fluid Interfaces" exponential-decay momentum projection.
 * `velocity` is in points/ms (React Native PanResponder `vx` / `vy`).
 */
export function project(velocity: number, decelerationRate = 0.998) {
  return (velocity * decelerationRate) / (1 - decelerationRate)
}

export function detent(centers: number[], current: number, x: number, margin = 5) {
  let next = current
  let distance = Math.abs(centers[current] - x)
  for (let i = 0; i < centers.length; i++) {
    const d = Math.abs(centers[i] - x)
    if (d < distance) {
      next = i
      distance = d
    }
  }
  return distance + 2 * margin < Math.abs(centers[current] - x) ? next : current
}

export function releaseTab(centers: number[], current: number, x: number, velocity: number, start = current) {
  // A short flick advances a single stop, never skipping the middle tab.
  if (current === start && Math.abs(velocity) >= 0.45) {
    const toward = velocity * (centers[1] - centers[0]) > 0 ? 1 : -1
    if ((x - centers[current]) * velocity > 0)
      return Math.max(0, Math.min(centers.length - 1, current + toward))
  }
  return detent(centers, current, x)
}

/** Hold selection uses the finger's actual position, including in RTL.
 * Never project a fling onto an item when the release is outside the rail. */
export function heldSegment(
  bounds: readonly {x:number; y:number; width:number; height:number}[],
  count: number, x: number, y: number, unmeasured = -1,
) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return unmeasured
  for (let i = 0; i < count; i++) {
    const r = bounds[i]
    if (r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return i
  }
  return -1
}

export function sheetTravel(height: number, viewport: number) {
  // Clear the shadow as well as the body. During the first layout keep the
  // whole sheet outside the visible area, even for a full-height editor.
  return Math.ceil(Number.isFinite(height) && height > 0 ? height : Math.max(1, viewport)) + 14
}

export function shouldDismiss(height: number, dy: number, vy: number) {
  return vy > -0.35 && (dy > Math.min(122, Math.max(60, height * 0.22)) || (dy > 28 && vy > 0.9))
}

/**
 * Top-anchored toast dismissal: enters from top (-Y), so an upward swipe or
 * quick upward flick dismisses along the exact same spatial axis.
 */
export function shouldDismissToast(dy: number, vy: number) {
  if (vy > 0.15) return false
  return dy < -20 || (dy < -6 && vy < -0.14) || dy + project(vy, 0.992) < -32
}

/**
 * Scales sheet exit timing to remaining travel and downward fling velocity
 * so fast flicks feel physically connected to the user's thumb.
 */
export function dismissDuration(height: number, currentY = 0, vy = 0) {
  const total = Math.max(height || 0, 360)
  const remaining = Math.max(0, total - Math.max(0, currentY))
  const ratio = remaining / total
  const base = 90 + 75 * ratio
  const speedFactor = vy > 0.3 ? 1 + (vy - 0.3) * 0.4 : 1
  return Math.max(85, Math.min(170, Math.round(base / speedFactor)))
}

// Hysteresis near the midpoint keeps the existing permission state when a
// user brushes the switch while scrolling. A vertical move never arms it.
export const switchTravel = 19
export function switchAxis(dx: number, dy: number): Axis {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 'diagonal'
  if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return 'undecided'
  if (Math.abs(dx) > 1.45 * Math.abs(dy)) return 'x'
  return 'y'
}
export function switchLevel(on: boolean, distance: number) {
  return Math.max(0, Math.min(1, (on ? 1 : 0) + distance / switchTravel))
}
export function releaseSwitch(on: boolean, distance: number) {
  const level = switchLevel(on, distance)
  return on ? level >= 0.45 : level > 0.55
}

export function pluralEn(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}
