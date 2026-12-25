export type BatchSelection = { ids: string[]; previous?: string[] }
export type BatchRow = { y: number; height: number }
type Viewport = { x: number; y: number; width: number; height: number }

// Swapping the footer can change the bottom edge during the initial hold.
// Once dragging, that edge also drives auto-scroll, so stop on a real resize.
export function batchLayoutShift(from: Viewport, to: Viewport, moved: boolean) {
  return from.x !== to.x || from.y !== to.y || from.width !== to.width ||
    (moved && from.height !== to.height)
}

/** A collapsed folder cannot leave invisible targets in either selection or undo. */
export function batchScope(selection: BatchSelection, visible: readonly string[]): BatchSelection {
  const allowed = new Set(visible)
  const ids = selection.ids.filter(id => allowed.has(id))
  const previous = selection.previous?.filter(id => allowed.has(id))
  if (ids.length === selection.ids.length && previous?.length === selection.previous?.length) return selection
  const current = new Set(ids)
  return { ids, previous: previous?.length === ids.length && previous.every(id => current.has(id)) ? undefined : previous }
}

/** The first row fixes the operation. Crossing a row twice never toggles it.
 * Store the starting set for cancellation and a single undo on release. */
export function beginBatch(visible: readonly string[], before: BatchSelection | undefined, start: string) {
  let last = visible.indexOf(start)
  if (last < 0) return
  const initialIds = before?.ids ?? []
  const ids = new Set(initialIds)
  const remove = ids.has(start)
  function visit(next: number) {
    if (next < 0 || next >= visible.length) return
    const count = ids.size
    for (let i = Math.min(last, next); i <= Math.max(last, next); ++i) {
      if (remove) ids.delete(visible[i])
      else ids.add(visible[i])
    }
    last = next
    if (ids.size !== count) return { ids: Array.from(ids), previous: initialIds }
  }
  const initial = visit(last)!
  function rollback(reason: 'cancel' | 'interrupt', remaining: readonly string[]) {
    // The first long press already entered selection. Only an explicit
    // cancellation can undo that transition when native touch ownership changes.
    const keep = before ?? (reason === 'interrupt' ? initial : undefined)
    return keep && batchScope(keep, remaining)
  }
  return { before, visible, initial, visit, rollback }
}

// Coordinates are in logical points in the content view. Ignore unmeasured
// rows and headers instead of extrapolating a fixed height through them.
export function batchHit(visible: readonly string[], rows: ReadonlyMap<string, BatchRow>, y: number) {
  for (const [id, row] of rows) {
    if (y >= row.y && y < row.y + row.height) return visible.indexOf(id)
  }
  return -1
}

/** Rate in points per second. Holding still on an edge must not start a scroll. */
export function batchVelocity(y: number, height: number, moved: boolean) {
  if (!moved || height <= 0) return 0
  const edge = Math.min(56, height * 0.2)
  const depth = 1 - Math.max(0, Math.min(y, height - y)) / edge
  if (depth <= 0) return 0
  return (y < height / 2 ? -1 : 1) * (72 + 480 * depth * depth)
}
