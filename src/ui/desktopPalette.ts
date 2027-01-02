import { compactEffort } from './phoneSelection'
import themes from './desktopThemes.json'
import { light, night } from './palette'

export { themes }

const englishNames: Record<string, string> = {
  neutral: 'Neutral', warm: 'Warm white', cool: 'Cool white', graphite: 'Graphite',
  blossom: 'Blossom', grove: 'Forest', ocean: 'Bay', ember: 'Ember', iris: 'Iris',
  white: 'Pure white', nord: 'Nord', solarized: 'Solarized',
}
export function skinName(skin: string | undefined, t: (cn:string,en:string)=>string) {
  const theme = themes.find(entry => entry.id === skin) ?? themes[0]
  return t(theme.name, englishNames[theme.id] ?? theme.name)
}

export function mix(a: string, b: string, weight: number) {
  const parts = [1, 3, 5].map((i) => {
    const from = parseInt(a.slice(i, i + 2), 16)
    return Math.round(from + (parseInt(b.slice(i, i + 2), 16) - from) * weight)
      .toString(16)
      .padStart(2, '0')
  })
  return '#' + parts.join('')
}
function luminance(v: string) {
  const values = [1, 3, 5]
    .map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2]
}
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function readable(ink: string, text: string, ...surfaces: string[]) {
  for (let i = 0; i <= 20; i++) {
    const color = mix(ink, text, i / 20)
    if (surfaces.every((bg) => contrast(color, bg) >= 4.5)) return color
  }
  return text
}

// Use the same hue in the compact control and the expanded menu, even on a tinted skin.
// Same colour channels as the desktop effort surface. Pick legible text
// independently of the gradients used by the track and the glass lens.
function palette(index: number, depth: string, base: string, tint: string, glow: string, ink: string, night: string) {
  return { index, depth, base, tint, glow, ink, night }
}

const palettes = {
  neutral: palette(0, '#404452', '#68728a', '#9ca6b6', '#d7dbe4', '#565c6c', '#b3bfd7'),
  low: palette(1, '#064543', '#008274', '#29d2b3', '#beffef', '#086b60', '#78e0c9'),
  medium: palette(2, '#102e66', '#1555b4', '#36b6ee', '#ace7ff', '#1b5898', '#80caff'),
  high: palette(3, '#151548', '#37329b', '#9155df', '#e6bdff', '#3c197f', '#c2a8ff'),
  xhigh: palette(4, '#431545', '#8d2563', '#ee6598', '#ffc6d2', '#902355', '#ff9fc1'),
  max: palette(5, '#78261c', '#d45118', '#ff9626', '#ffe090', '#974109', '#ffb86f'),
  ultra: palette(6, '#0b174c', '#304bc9', '#82bdff', '#edfaff', '#21429a', '#b5d4ff'),
  persistent: palette(7, '#141344', '#41389a', '#986ce7', '#92edff', '#412281', '#c5b6ff'),
}
const aliases: Record<string, keyof typeof palettes> = {
  on: 'high', min: 'low', minimal: 'low', xlow: 'low', verylow: 'low', med: 'medium',
  veryhigh: 'xhigh', extrahigh: 'xhigh', maximum: 'max', xmax: 'max', ultrahigh: 'ultra',
}
export function effortPaint(level?: string) {
  const key = level?.toLowerCase().replace(/[-_ ]/g, '') ?? ''
  const name = Object.hasOwn(aliases, key) ? aliases[key] : key
  return Object.hasOwn(palettes, name) ? palettes[name as keyof typeof palettes] : palettes.neutral
}

export function effortInk(value: string, c: typeof light, dark: boolean) {
  const code = compactEffort(value)
  const neutral = code === 'D' || code === 'OFF'
  const paint = effortPaint(value)
  const ink = neutral ? c.muted : dark ? paint.night : paint.ink
  return readable(ink, c.text, c.bg, c.surface, c.elevated, c.soft, c.hover)
}

export function desktopPalette(dark: boolean, id: string) {
  const choice = themes.find((t) => t.id === id) ?? themes[0]
  const p = dark ? choice.dark : choice.light
  const original = dark ? night : light
  const base = p.surface
  const hue = choice.id === 'warm' ? (dark ? '#efbc88' : '#93562e') : p.accent
  const elevated = mix(base, dark ? p.text : '#ffffff', dark ? 0.053 : 0.55)
  const surface = mix(base, p.text, dark ? 0.06 : 0.036)
  const soft = mix(base, hue, dark ? 0.15 : 0.095)
  const accent = readable(hue, p.text, soft, base, elevated, surface)
  const muted = readable(p.textMuted, p.text, base, elevated, soft, surface)
  const onAccent = contrast(accent, '#ffffff') >= 4.5 ? '#ffffff' : '#000000'
  const active = mix(base, dark ? p.text : '#ffffff', dark ? 0.125 : 0.82)
  return {
    ...original,
    bg: p.surface,
    bgZero: p.surface + '00',
    surface,
    card: p.surface,
    elevated,
    text: p.text,
    secondary: muted,
    muted,
    hover: mix(base, hue, dark ? 0.125 : 0.07),
    border: p.border,
    bubble: p.surfaceMuted,
    softLine: p.borderStrong,
    strong: p.textFaint,
    accent,
    danger: p.danger,
    soft,
    prominent: accent,
    onProminent: onAccent,
    onAccent,
    softDeep: mix(base, hue, dark ? 0.18 : 0.13),
    accentTop: accent,
    glass: mix(base, p.text, dark ? 0.056 : 0.038) + 'f6',
    glassBorder: mix(base, p.text, dark ? 0.16 : 0.105),
    dockActive: active,
  }
}
