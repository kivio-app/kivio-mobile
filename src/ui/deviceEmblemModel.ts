export interface DeviceVisual {
  color: string
  pattern: number
  index: number
}

// Mirrors Desktop Kivio `src/components/DeviceGlyph.tsx` (8 balanced, distinct device accent colors).
export const DEVICE_PALETTE = [
  '#3B82F6', // cobalt blue
  '#10B981', // emerald teal
  '#F59E0B', // amber ochre
  '#8B5CF6', // violet indigo
  '#EC4899', // rose pink
  '#06B6D4', // cyan sky
  '#F97316', // warm tangerine
  '#6366F1', // periwinkle
] as const

function hashEnvironmentId(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Deterministically assigns a unique color + geometric emblem slot for each device.
 * Matches Desktop Kivio `resolveDeviceVisual()` so the same computer shows the exact
 * same emblem & accent color on Desktop and Mobile.
 */
export function resolveDeviceVisual(
  environmentId: string,
  allIds?: readonly string[],
): DeviceVisual {
  const n = DEVICE_PALETTE.length
  const cleanId = environmentId.trim() || 'local'
  if (!allIds || allIds.length <= 1) {
    const idx = hashEnvironmentId(cleanId) % n
    return { color: DEVICE_PALETTE[idx]!, pattern: idx, index: idx }
  }
  const unique = Array.from(new Set(allIds.map((id) => id.trim() || 'local'))).sort()
  if (!unique.includes(cleanId)) unique.push(cleanId)
  const used = new Set<number>()
  let assigned = hashEnvironmentId(cleanId) % n
  for (const id of unique) {
    let slot = hashEnvironmentId(id) % n
    if (used.size < n) {
      while (used.has(slot)) slot = (slot + 1) % n
      used.add(slot)
    }
    if (id === cleanId) {
      assigned = slot
      break
    }
  }
  return { color: DEVICE_PALETTE[assigned]!, pattern: assigned, index: assigned }
}
