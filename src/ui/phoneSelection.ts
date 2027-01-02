export type Direction = 'up' | 'down'

// y is relative to the edge of the button that the menu grows from.
// Always cancel a release outside the list instead of clamping it to an action.
export function slideIndex(
  direction: Direction,
  y: number,
  step: number,
  count: number,
  gap = 0,
  viewport = step * count,
  offset = 0,
) {
  const position = (direction === 'up' ? -y : y) - gap
  if (position < 0 || position >= viewport || step <= 0) return -1
  const index = Math.floor((position + offset) / step)
  return index >= count || index < 0 ? -1 : index
}

export const pages = {
  Home: '对话',
  Bots: 'Bots',
  Workspace: '电脑',
  Settings: '设置',
}
export type PhonePage = keyof typeof pages
export function dockLabel(key: PhonePage, zh: boolean, accessible = false) {
  if(zh)return pages[key]
  return { Home:'Chat', Bots:'Bots', Workspace:accessible?'Computers':'PC', Settings:'Settings' }[key]
}
export function dockOrderFor(computerChat: boolean): PhonePage[] {
  return computerChat ? ['Workspace', 'Home', 'Bots', 'Settings'] : (Object.keys(pages) as PhonePage[])
}
export function above(active: PhonePage) {
  return (Object.keys(pages) as PhonePage[]).filter((id) => id !== active)
}

// Compact labels belong only in the header. Preserve the provider's token for
// requests, accessibility labels and the full picker.
const labels: Record<string, string> = {
  on: 'ON',
  off: 'OFF',
  none: 'OFF',
  disabled: 'OFF',
  minimal: 'MIN',
  min: 'MIN',
  verylow: 'VL',
  xlow: 'XL',
  low: 'L',
  medium: 'M',
  med: 'M',
  high: 'H',
  xhigh: 'XH',
  extrahigh: 'XH',
  veryhigh: 'VH',
  max: 'MAX',
  maximum: 'MAX',
  xmax: 'XM',
  persistent: '∞',
  ultra: 'ULT',
  ultrahigh: 'UH',
  adaptive: 'AD',
  auto: 'A',
  default: 'D',
  默认: 'D',
  模型默认: 'D',
}

export function compactEffort(value: string) {
  const name = value.trim()
  const id = name.toLowerCase().replace(/[-_ ]/g, '')
  return name ? (Object.prototype.hasOwnProperty.call(labels, id) ? labels[id] : name) : 'D'
}

// The badge is an anchor, so its size cannot depend on the currently
// displayed abbreviation (L, MAX, OFF, or the Persistent icon).
export const effortBadgeWidth = 56
export const effortThumb = 16
export const effortValueWidth = 72
export const effortGap = 12
export const effortLabelInset = 14
export const effortEndInset = 12
export const effortRailStart = effortLabelInset + effortValueWidth + effortGap
export const effortRailWidth = (card: number) => Math.max(0, card - effortRailStart - effortEndInset)
export type EffortOption = { key: string; checked?: boolean; suggested?: boolean; title: string; display?: string; run: () => void }
const scale = ['OFF', 'MIN', 'XL', 'VL', 'L', 'M', 'H', 'VH', 'XH', 'MAX', 'XM', 'ULT', 'UH', '∞']
export function effortStops<T extends EffortOption>(options: T[]) {
  const levels = options.filter((o) => o.key !== 'default')
  // Respect provider order for custom scales. Some APIs return known scales descending.
  const rank = (step: T) => scale.indexOf(compactEffort(step.key))
  if (levels.every((o) => rank(o) >= 0)) levels.sort((a, b) => rank(a) - rank(b))
  return levels
}
export function effortPosition(x: number, width: number, count: number, first = 'off') {
  if (count <= 1 || width <= 2 * effortThumb) return 0
  const start = compactEffort(first) === 'OFF' ? 0 : 0.15
  const ratio = (x - effortThumb) / (width - 2 * effortThumb)
  return Math.min(1, Math.max(0, (ratio - start) / (1 - start))) * (count - 1)
}
// The finger may drift well outside a thin horizontal rail while the user
// can still see the thumb. Once captured, only X chooses the nearest stop.
export class EffortGrip {
  private readonly origin: number
  position: number
  hit: number
  private direction = 1
  constructor(pageX: number, localX: number, private width: number, private count: number, selected: number) {
    this.origin = pageX - localX
    this.position = selected
    this.hit = selected
  }
  sample(pageX: number) {
    if (!Number.isFinite(pageX)) return this.hit
    const next = effortPosition(pageX - this.origin, this.width, this.count)
    if (next !== this.position) this.direction = Math.sign(next - this.position)
    this.position = next
    // Exactly halfway between two stops, continue the user's last direction.
    this.hit = nearestEffort(next, this.direction)
    return this.hit
  }
}
export function nearestEffort(position: number, direction: number) {
  return Math.max(0, direction < 0 ? Math.ceil(position - 0.5) : Math.round(position))
}

export function effortTitle(value: string) {
  const id = compactEffort(value)
  const name: Record<string, string> = {
    D: 'Default',
    OFF: 'Off',
    ON: 'On',
    L: 'Low',
    M: 'Medium',
    H: 'High',
    XH: 'XHigh',
    VH: 'Very High',
    MAX: 'Max',
    ULT: 'Ultra',
    MIN: 'Minimal',
    '∞': 'Persistent',
    A: 'Auto',
  }
  if (Object.prototype.hasOwnProperty.call(name, id)) return name[id]
  return value.length ? value[0].toUpperCase() + value.slice(1) : 'Default'
}

export type EffortList = { values: string[]; selected: string; default?: string }

export function effortPicker(effort: EffortList, change: (value: string) => void, zh = true) {
  const levels = [...new Set(effort.values.filter((v) => v.trim() && v.toLowerCase() !== 'default'))]
  const selected = levels.includes(effort.selected) ? effort.selected : ''
  // A provider that only declares a disable switch resumes by dropping the override.
  // The visual On stop must never send a made-up effort to the model.
  const switchOnly = levels.length === 1 && compactEffort(levels[0]) === 'OFF'
  const canReset = levels.length > 0 && !!effort.selected
  return {
    title: selected.toUpperCase() || (switchOnly ? 'ON' : 'DEFAULT'),
    rows: [
      ...levels.map((value) => ({
        key: value,
        title: value.toUpperCase(),
        checked: selected === value,
        suggested: !selected && effort.default === value,
        display: levels.length === 2 && levels.includes('off') && value === 'high' ? 'On' : undefined,
        run: () => {
          if (selected !== value) change(value)
        },
      })),
      ...(switchOnly ? [{ key: 'on', title: 'On', checked: !selected, run: () => {
        if (selected) change('')
      } }] : []),
      {
        key: 'default',
        title:
          'DEFAULT' +
          (zh ? ' · 模型默认' : '') +
          (effort.default && levels.includes(effort.default) ? ' · ' + effort.default.toUpperCase() : ''),
        checked: !canReset && !switchOnly,
        run: () => {
          if (canReset) change('')
        },
      },
    ],
  }
}

// Keep a continuous displacement for drawing. Only the release target uses an integer index.
export function pillDisplacement(y: number, row: number, count: number) {
  return Math.min(0, Math.max(-count * row, y - row / 2))
}
// Finger coordinates stay continuous. Round only the cell committed on release.
export function navDrag(position: number, cross: number, span: number, step: number, count: number) {
  const end = step * (count - 1)
  const raw = position - step / 2
  const clamped = Math.max(0, Math.min(end, raw))
  const offset = clamped + Math.sign(raw - clamped) * Math.min(3, Math.abs(raw - clamped) * 0.11)
  const valid = cross >= -32 && cross <= span + 32 && position >= -12 && position < step * count + 12
  return { offset, index: valid ? Math.round(clamped / step) : -1 }
}
export const navWidth = 56
export function navOnLeft(side?: string) {
  return side !== 'right'
}
