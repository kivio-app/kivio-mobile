import type { TodoItem } from '../core/types'

export function todoProgress(items: readonly TodoItem[]) {
  let total = 0
  let completed = 0
  for (const item of items) {
    if (item.status === 'cancelled') continue
    total++
    if (item.status === 'completed') completed++
  }
  return { total, completed, resolved: items.length > 0 && total === completed }
}
