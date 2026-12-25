import type { Turn } from '../../modules/kivio-agent'

type Display = Pick<
  Turn,
  'marked' | 'metrics' | 'servings' | 'chartIndex' | 'chartTable' | 'chartBase' | 'toolsExpanded' | 'toolDetails'
>

function indices(value: unknown, cap: number) {
  if (
    !Array.isArray(value) ||
    value.length > cap ||
    !value.every((n) => Number.isInteger(n) && n >= 0 && n < cap)
  )
    return
  return [...new Set<number>(value)].sort((a, b) => a - b)
}

// Only these fields travel between the compact assistant and the full transcript.
// The UI cannot replace the text, owner, receipts or actions of a previous turn.
export function displayChange(key: 'mark' | 'replyView', raw: string): Display | undefined {
  if (raw.length > 1024) return
  try {
    const v = JSON.parse(raw)
    if (key === 'mark') {
      const marked = indices(v, 10)
      return marked && { marked }
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return
    const patch: Display = {}
    if ('metrics' in v) {
      if (!v.metrics || typeof v.metrics !== 'object' || Array.isArray(v.metrics)) return
      const metrics: NonNullable<Turn['metrics']> = {}
      for (const [table, selection] of Object.entries(v.metrics)) {
        if (!/^[ab][0-7]$/.test(table) || !Array.isArray(selection) || selection.length !== 2) return
        const [column, row] = selection
        if (
          !Number.isInteger(column) ||
          column < 1 ||
          column > 7 ||
          !Number.isInteger(row) ||
          row < 0 ||
          row > 9
        )
          return
        metrics[table] = [column, row]
      }
      patch.metrics = metrics
    }
    if ('servings' in v) {
      if (!Number.isSafeInteger(v.servings) || v.servings < 1 || v.servings > 99) return
      patch.servings = v.servings
    }
    if ('chartIndex' in v || 'chartTable' in v || 'chartBase' in v) {
      if (!Number.isInteger(v.chartIndex) || v.chartIndex < 0 || v.chartIndex >= 10 || typeof v.chartTable !== 'boolean') return
      patch.chartIndex = v.chartIndex
      patch.chartTable = v.chartTable
      if ('chartBase' in v) {
        if (!Number.isInteger(v.chartBase) || v.chartBase < -1 || v.chartBase >= 10) return
        patch.chartBase = v.chartBase
      }
    }
    if (typeof v.toolsExpanded === 'boolean') patch.toolsExpanded = v.toolsExpanded
    if ('toolDetails' in v) {
      const details = indices(v.toolDetails, 72)
      if (!details) return
      patch.toolDetails = details
    }
    return Object.keys(patch).length ? patch : undefined
  } catch {
    return
  }
}

export function applyDisplay<T extends { id?: string; turns: Turn[] }>(
  state: T | undefined,
  chat: string,
  record: string,
  patch: Display,
): T | undefined {
  if (!state || !chat || !record || state.id !== chat) return state
  const index = state.turns.findIndex((t) => t.recordId === record)
  if (index === -1) return state
  const turns = state.turns.slice()
  turns[index] = { ...turns[index], ...patch }
  return { ...state, turns }
}
