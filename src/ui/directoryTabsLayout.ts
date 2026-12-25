import type { DirectoryTab } from './phonePlaces'

export const directoryOrder = ['recent', 'set', 'project'] as const satisfies readonly DirectoryTab[]

/** Use the actual space left by the trailing buttons and the scaled labels.
 * A half-point of layout rounding shouldn't make a fitted strip scroll. */
export function directoryTrack(viewport: number, content: number) {
  const ready = viewport > 0 && content > 0 && Number.isFinite(viewport + content)
  const overflow = ready && content - viewport > 0.5
  return {
    slide: ready && !overflow,
    scroll: overflow,
    reveal(frame?: { x: number; width: number }) {
      if (!ready || !frame || !(frame.width > 0)) return
      if (!overflow) return 0
      return Math.max(0, Math.min(content - viewport, frame.x + (frame.width - viewport) / 2))
    },
  }
}
