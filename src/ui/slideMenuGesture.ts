export const menuInset = 4
export const menuHold = 320
export type MenuRect = { x: number; y: number; width: number; height: number }
export type MenuPoint = { identifier: number; pageX: number; pageY: number }

// Native measurements may arrive out of order, including after a flip.
export function menuViewport() {
  let version = 0
  let frame: MenuRect | undefined
  return {
    read: () => frame,
    measure(moved = false) {
      const request = ++version
      if (moved) frame = undefined
      return (x: number, y: number, width: number, height: number) => {
        if (request === version && width > 0 && height > 0 && Number.isFinite(x) && Number.isFinite(y))
          frame = { x, y, width, height }
      }
    },
  }
}

/** All row rectangles are in scroll content coordinates. The finger may be
 * over a partially visible row, or over a different window (the trigger). */
export function menuHit(point: MenuPoint, window: MenuRect | undefined, offset: number,
  rows: readonly { key: string; disabled?: boolean }[], frames: ReadonlyMap<string, MenuRect>) {
  if (!window) return
  const x = point.pageX - window.x
  const y = point.pageY - window.y
  if (x < 0 || x >= window.width || y < 0 || y >= window.height) return
  const hit = rows.find(({ key, disabled }) => {
    const rect = frames.get(key)
    return !disabled && rect && x >= rect.x && x < rect.x + rect.width &&
      y + offset >= rect.y && y + offset < rect.y + rect.height
  })
  return hit?.key
}

export function revealMenuRow(row: MenuRect, viewport: number, content: number, top: number) {
  if (row.y >= top + menuInset && row.y + row.height <= top + viewport - menuInset) return top
  return Math.max(0, Math.min(content - viewport, row.y - Math.max(menuInset, (viewport - row.height) / 2)))
}

/** A gesture may publish many previews but its release can be consumed once.
 * Re-check the final hit instead of falling back to the last preview. */
export function menuGesture() {
  let finger: number | undefined
  let preview: string | undefined
  const cancel = () => { finger = preview = undefined }
  return {
    cancel,
    active: () => finger !== undefined,
    start(id: number, initial: string) {
      finger = id
      preview = initial
    },
    move(id: number, key?: string) {
      if (finger !== id) return cancel()
      const changed = key !== preview
      preview = key
      return changed
    },
    release(id: number, key?: string) {
      const chosen = finger === id ? key : undefined
      cancel()
      return chosen
    },
  }
}
