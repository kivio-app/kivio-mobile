import { Canvas, Image, Path2D, Text, View, type CanvasRenderingContext2D } from 'nsh'
import { useKivioKit } from './context'
import { DEVICE_PALETTE, botTint, projectTint } from './tokens'

export interface DeviceVisual {
  color: string
  pattern: number
  index: number
}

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
 * same emblem & accent color on Desktop and Mobile, avoiding collisions across `allIds`.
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

function drawRoundedRect(
  cx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2)
  cx.beginPath()
  cx.moveTo(x + rad, y)
  cx.lineTo(x + w - rad, y)
  cx.quadraticCurveTo(x + w, y, x + w, y + rad)
  cx.lineTo(x + w, y + h - rad)
  cx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
  cx.lineTo(x + rad, y + h)
  cx.quadraticCurveTo(x, y + h, x, y + h - rad)
  cx.lineTo(x, y + rad)
  cx.quadraticCurveTo(x, y, x + rad, y)
  cx.closePath()
}

function drawDevicePattern(
  cx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pattern: number,
  color: string,
): void {
  cx.save()
  cx.clearRect(0, 0, w, h)
  cx.scale(w / 16, h / 16)
  cx.fillStyle = color
  cx.strokeStyle = color
  cx.lineCap = 'round'
  cx.lineJoin = 'round'

  if (pattern === 0) {
    // 4-point star / diamond
    const p = new Path2D(
      'M8 1.75L10.05 5.95L14.25 8L10.05 10.05L8 14.25L5.95 10.05L1.75 8L5.95 5.95L8 1.75Z',
    )
    cx.fill(p)
  } else if (pattern === 1) {
    // Hexagon + core dot
    const p = new Path2D('M8 1.75L13.2 4.75V11.25L8 14.25L2.8 11.25V4.75L8 1.75Z')
    cx.lineWidth = 1.65
    cx.stroke(p)
    cx.beginPath()
    cx.arc(8, 8, 2.2, 0, Math.PI * 2)
    cx.fill()
  } else if (pattern === 2) {
    // 2x2 rounded grid
    drawRoundedRect(cx, 2.5, 2.5, 4.6, 4.6, 1.4)
    cx.fill()
    drawRoundedRect(cx, 8.9, 8.9, 4.6, 4.6, 1.4)
    cx.fill()
    cx.globalAlpha = 0.45
    drawRoundedRect(cx, 8.9, 2.5, 4.6, 4.6, 1.4)
    cx.fill()
    drawRoundedRect(cx, 2.5, 8.9, 4.6, 4.6, 1.4)
    cx.fill()
  } else if (pattern === 3) {
    // Orbital bullseye ring
    cx.lineWidth = 1.65
    cx.beginPath()
    cx.arc(8, 8, 5.25, 0, Math.PI * 2)
    cx.stroke()
    cx.beginPath()
    cx.arc(8, 8, 2.15, 0, Math.PI * 2)
    cx.fill()
  } else if (pattern === 4) {
    // Rounded delta triangle
    const p = new Path2D(
      'M8 2.95L13.45 12.45C13.76 13 13.36 13.7 12.72 13.7H3.28C2.64 13.7 2.24 13 2.55 12.45L8 2.95Z',
    )
    cx.fill(p)
  } else if (pattern === 5) {
    // 4-petal clover
    cx.beginPath()
    cx.arc(8, 4.4, 2.4, 0, Math.PI * 2)
    cx.fill()
    cx.beginPath()
    cx.arc(8, 11.6, 2.4, 0, Math.PI * 2)
    cx.fill()
    cx.globalAlpha = 0.65
    cx.beginPath()
    cx.arc(4.4, 8, 2.4, 0, Math.PI * 2)
    cx.fill()
    cx.beginPath()
    cx.arc(11.6, 8, 2.4, 0, Math.PI * 2)
    cx.fill()
  } else if (pattern === 6) {
    // Twin stacked pills
    drawRoundedRect(cx, 2.2, 3.2, 11.6, 3.4, 1.7)
    cx.fill()
    cx.globalAlpha = 0.55
    drawRoundedRect(cx, 2.2, 9.4, 11.6, 3.4, 1.7)
    cx.fill()
  } else {
    // Rounded shield-square + core
    cx.lineWidth = 1.65
    drawRoundedRect(cx, 2.5, 2.5, 11, 11, 3.2)
    cx.stroke()
    drawRoundedRect(cx, 6, 6, 4, 4, 1.1)
    cx.fill()
  }
  cx.restore()
}

export interface DeviceEmblemProps {
  environmentId: string
  allIds?: readonly string[]
  online?: boolean
  size?: number
  testID?: string
}

/** Tinted squircle badge showing a device's unique deterministic color & geometric pattern via Canvas. */
export function DeviceEmblem(props: DeviceEmblemProps) {
  const size = () => props.size ?? 24
  const online = () => props.online !== false
  const visual = () => resolveDeviceVisual(props.environmentId, props.allIds)
  const iconSize = () => Math.max(10, Math.round(size() * 0.62))

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: Math.round(size() * 0.3),
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: `${visual().color}${online() ? '20' : '12'}`,
        borderWidth: 1,
        borderColor: `${visual().color}${online() ? '44' : '28'}`,
        opacity: online() ? 1 : 0.58,
        flexShrink: 0,
      }}
    >
      <Canvas
        style={{ width: iconSize(), height: iconSize() }}
        draw={(cx, dim) => {
          const v = visual()
          drawDevicePattern(cx, dim.width, dim.height, v.pattern, v.color)
        }}
      />
    </View>
  )
}

export interface DeviceColorDotProps {
  environmentId: string
  allIds?: readonly string[]
  online?: boolean
  size?: number
  testID?: string
}

/** Compact device color dot (solid online, hollow ring offline). */
export function DeviceColorDot(props: DeviceColorDotProps) {
  const size = () => props.size ?? 7
  const online = () => props.online !== false
  const visual = () => resolveDeviceVisual(props.environmentId, props.allIds)

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: online() ? visual().color : 'transparent',
        borderWidth: online() ? 0 : 1.5,
        borderColor: visual().color,
        opacity: online() ? 1 : 0.72,
        flexShrink: 0,
      }}
    />
  )
}

// Kivio website/assets/kivio-mark.svg, viewBox 0 0 100 100.
const KIVIO_MARK_PATH =
  'M58.95 24.69L55.38 25.45L52.2 26.58L49.0 28.25L46.31 30.16L44.12 32.05L40.08 36.14L31.11 45.61L30.9 45.92L30.96 46.28L32.43 48.05L33.7 48.95L35.33 49.41L37.1 49.14L37.99 48.7L39.05 47.86L44.2 42.7L47.29 40.1L48.96 39.06L50.82 38.22L52.45 37.69L54.27 37.34L56.17 37.26L58.07 37.36L61.26 38.21L64.65 39.95L68.04 42.54L73.43 47.46L76.15 49.62L78.69 51.13L81.22 52.12L82.75 52.47L85.46 52.73L97.65 52.72L98.0 52.58L97.92 52.25L88.95 41.16L83.91 35.35L80.56 31.91L77.41 29.37L75.27 27.98L73.14 26.87L71.02 26.01L68.33 25.2L64.31 24.57L61.87 24.51ZM2.04 46.95L1.94 47.15L2.1 47.45L11.18 59.8L15.38 65.09L18.44 68.27L21.12 70.49L24.78 72.78L28.59 74.37L32.07 75.2L35.84 75.49L39.32 75.19L43.13 74.16L46.83 72.44L49.74 70.48L52.09 68.49L54.91 65.61L62.42 57.4L66.44 53.0L67.04 52.13L65.93 50.62L64.45 49.39L62.95 48.94L61.35 49.04L60.39 49.4L59.43 50.07L52.2 57.49L50.18 59.27L48.27 60.6L45.88 61.76L43.35 62.43L40.99 62.62L38.87 62.45L36.94 61.95L35.41 61.33L32.21 59.4L29.55 57.16L22.92 50.78L21.05 49.4L18.76 48.15L16.57 47.39L13.82 46.93Z'

export interface LogoProps {
  size?: number
  color?: string
  testID?: string
}

/** Crisp Kivio brand mark drawn via NSH Canvas + Path2D. */
export function Logo(props: LogoProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 28
  const fill = () => props.color ?? kit.palette().text

  return (
    <Canvas
      testID={props.testID}
      style={{ width: size(), height: size(), flexShrink: 0 }}
      draw={(cx, dim) => {
        cx.save()
        cx.clearRect(0, 0, dim.width, dim.height)
        cx.scale(dim.width / 100, dim.height / 100)
        cx.fillStyle = fill()
        cx.fill(new Path2D(KIVIO_MARK_PATH))
        cx.restore()
      }}
    />
  )
}

function isVeryLightHex(hex: string): boolean {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return false
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.72 * 255
}

function hashMomoVariant(seed: string): number {
  const clean = seed.trim().toLowerCase() || 'momo'
  let h = 5381
  for (let i = 0; i < clean.length; i++) {
    h = ((h << 5) + h + clean.charCodeAt(i)) >>> 0
  }
  return h % 6
}

/** Draws a charming, expressive Momo companion silhouette & eyes onto a square Canvas (viewBox 0..40). */
function drawMomoFace(
  cx: CanvasRenderingContext2D,
  w: number,
  h: number,
  ink: string,
  variant: number,
): void {
  cx.save()
  cx.clearRect(0, 0, w, h)
  cx.scale(w / 40, h / 40)

  const lightBody = isVeryLightHex(ink)
  const eyeColor = lightBody ? '#1e293b' : '#f7f4ee'

  cx.fillStyle = ink
  cx.strokeStyle = lightBody ? '#c4cbd6' : ink

  // Organic Momo body shapes: soft pebble, rounded ears, sprout tuft, cat-fox ears, cloud, oval-blob
  cx.beginPath()
  if (variant === 0) {
    // Classic rounded squircle-pebble (seahorse/penguin feel)
    drawRoundedRect(cx, 4.5, 5.5, 31, 30, 13.5)
    cx.fill()
  } else if (variant === 1) {
    // Otter-style soft ears + plump face
    cx.arc(10.5, 10, 4.5, 0, Math.PI * 2)
    cx.arc(29.5, 10, 4.5, 0, Math.PI * 2)
    cx.fill()
    drawRoundedRect(cx, 4.5, 7.5, 31, 28, 13.5)
    cx.fill()
  } else if (variant === 2) {
    // Fox-style soft triangular ears + warm face
    cx.moveTo(8, 16)
    cx.quadraticCurveTo(7, 4.5, 15.5, 9.5)
    cx.lineTo(24.5, 9.5)
    cx.quadraticCurveTo(33, 4.5, 32, 16)
    cx.closePath()
    cx.fill()
    drawRoundedRect(cx, 5, 8.5, 30, 27, 13)
    cx.fill()
  } else if (variant === 3) {
    // Bunny-style tall soft ears
    drawRoundedRect(cx, 11, 3, 6.2, 14, 3.1)
    cx.fill()
    drawRoundedRect(cx, 22.8, 3, 6.2, 14, 3.1)
    cx.fill()
    drawRoundedRect(cx, 5, 10.5, 30, 25.5, 12.5)
    cx.fill()
  } else if (variant === 4) {
    // Sprout-style gentle top crest + plump body
    cx.arc(20, 9.5, 6.5, 0, Math.PI * 2)
    cx.fill()
    drawRoundedRect(cx, 4.5, 8.5, 31, 27.5, 13.5)
    cx.fill()
  } else {
    // Sunbird-style wide rounded cushion
    drawRoundedRect(cx, 3.5, 7, 33, 27.5, 13.5)
    cx.fill()
  }

  if (lightBody) {
    cx.lineWidth = 1.2
    cx.stroke()
  }

  // Expressive Momo eyes slightly offset right-of-center (matching Kivio's signature Momo gaze!)
  cx.fillStyle = eyeColor
  if (variant === 1 || variant === 4) {
    // Happy curved blink-arc left eye + round right eye
    cx.strokeStyle = eyeColor
    cx.lineWidth = 2.4
    cx.lineCap = 'round'
    cx.beginPath()
    cx.arc(17.5, 19.8, 2.7, Math.PI * 1.1, Math.PI * 1.9)
    cx.stroke()
    cx.beginPath()
    cx.ellipse(27.2, 18.8, 2.3, 3.1, 0, 0, Math.PI * 2)
    cx.fill()
  } else if (variant === 3) {
    // Cheerful twin oval eyes, slightly lower under bunny ears
    cx.beginPath()
    cx.ellipse(17.2, 22, 2.2, 3.1, -0.06, 0, Math.PI * 2)
    cx.fill()
    cx.beginPath()
    cx.ellipse(27.2, 22, 2.2, 3.1, 0.06, 0, Math.PI * 2)
    cx.fill()
  } else {
    // Signature lively slightly-tilted Momo eyes
    cx.beginPath()
    cx.ellipse(17.2, 18.8, 2.25, 3.25, -0.08, 0, Math.PI * 2)
    cx.fill()
    cx.beginPath()
    cx.ellipse(27.4, 18.8, 2.25, 3.25, 0.08, 0, Math.PI * 2)
    cx.fill()
  }

  cx.restore()
}

function isImageUrl(raw?: string): boolean {
  if (!raw) return false
  const s = raw.trim()
  return (
    s.startsWith('data:image/') ||
    s.startsWith('https://') ||
    s.startsWith('http://') ||
    s.startsWith('file://')
  )
}

function isEmojiAvatar(raw?: string): boolean {
  if (!raw) return false
  const s = raw.trim()
  if (!s || isImageUrl(s)) return false
  // Known Momo preset keys use ASCII words; emoji or CJK/symbol 1–2 graphemes render as text badge.
  if (/^[a-z0-9_-]+$/i.test(s)) return false
  return Array.from(s).length <= 3
}

export interface BotFaceProps {
  /** Deterministic seed (typically bot id or name). */
  id?: string
  name?: string
  /** Optional custom avatar: `data:image/...`, `https://...`, emoji, or Momo preset name (`seahorse`, `otter`, `fox`, etc.). */
  avatar?: string
  /** Optional raw hex color; softened via `botTint()`. */
  color?: string
  /** Outer size in points (default `36`). */
  size?: number
  /** Show soft tinted halo frame around the avatar (default `true`). */
  halo?: boolean
  /** Dim slightly when bot is paused. */
  paused?: boolean
  testID?: string
}

/** Momo-style rounded squircle bot badge with deterministic 8-tint halo and expressive Canvas face (or Image/Emoji). */
export function BotFace(props: BotFaceProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 36
  const seed = () => props.avatar || props.id || props.name || 'kivio-bot'
  const tint = () => botTint(props.color, props.id || props.name || 'bot', kit.dark())
  const showHalo = () => props.halo !== false
  const innerSize = () => (showHalo() ? Math.round(size() * 0.78) : size())
  const radius = () => Math.round(size() * 0.3)

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: radius(),
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: showHalo() ? tint().halo : 'transparent',
        opacity: props.paused ? 0.56 : 1,
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <If
        when={isImageUrl(props.avatar)}
        else={
          <If
            when={isEmojiAvatar(props.avatar)}
            else={
              <Canvas
                style={{ width: innerSize(), height: innerSize() }}
                draw={(cx, dim) => {
                  const t = tint()
                  const variant = hashMomoVariant(seed())
                  drawMomoFace(cx, dim.width, dim.height, t.ink, variant)
                }}
              />
            }
          >
            <Text
              style={{
                fontSize: Math.round(size() * 0.54),
                lineHeight: Math.round(size() * 0.72),
                textAlign: 'center',
              }}
            >
              {props.avatar?.trim()}
            </Text>
          </If>
        }
      >
        <Image
          src={props.avatar!}
          style={{
            width: size(),
            height: size(),
            borderRadius: radius(),
            objectFit: 'cover',
          }}
        />
      </If>
    </View>
  )
}

export interface AvatarProps {
  id: string
  size?: number
  color?: string
  avatar?: string
  halo?: boolean
  testID?: string
}

/** Alias wrapper around `BotFace` matching RN `Avatar` prop shape (`id`, `size`, `color`). */
export function Avatar(props: AvatarProps) {
  return (
    <BotFace
      id={props.id}
      avatar={props.avatar ?? props.id}
      color={props.color}
      size={props.size ?? 36}
      halo={props.halo ?? false}
      testID={props.testID}
    />
  )
}

export interface ProjectBadgeProps {
  name: string
  size?: number
  round?: boolean
  faded?: boolean
  glyph?: GlyphName
  tintColor?: string
  tintBg?: string
  testID?: string
}

/** T3-inspired 14%/18% micro-tint monogram squircle (CJK, Latin & emoji safe; fades to 42% when settled). */
export function ProjectBadge(props: ProjectBadgeProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 24
  const tint = () => projectTint(props.name, kit.dark())
  const fg = () => props.tintColor ?? tint().fg
  const bg = () => props.tintBg ?? tint().bg

  return (
    <View
      testID={props.testID}
      style={{
        width: size(),
        height: size(),
        borderRadius: props.round ? size() / 2 : Math.round(size() * 0.28),
        backgroundColor: bg(),
        opacity: props.faded ? 0.42 : 1,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <If
        when={props.glyph}
        else={
          <Text
            style={{
              fontFamily: 'Menlo, ui-monospace, monospace',
              fontSize: Math.max(10, Math.round(size() * 0.54)),
              lineHeight: size(),
              fontWeight: '600',
              color: fg(),
              textAlign: 'center',
            }}
          >
            {tint().letter}
          </Text>
        }
      >
        {(g) => <Glyph name={g()} size={Math.round(size() * 0.6)} color={fg()} strokeWidth={1.85} />}
      </If>
    </View>
  )
}

export type GlyphName =
  | 'home'
  | 'bots'
  | 'workspace'
  | 'tasks'
  | 'settings'
  | 'compose'
  | 'back'
  | 'chevronRight'
  | 'chevronDown'
  | 'chevronUp'
  | 'close'
  | 'search'
  | 'plus'
  | 'more'
  | 'check'
  | 'copy'
  | 'trash'
  | 'edit'
  | 'pin'
  | 'archive'
  | 'refresh'
  | 'send'
  | 'stop'
  | 'paperclip'
  | 'sliders'
  | 'sidebarOpen'
  | 'sidebarClose'
  | 'command'
  | 'laptop'
  | 'folder'
  | 'file'
  | 'fileCode'
  | 'terminal'
  | 'gitBranch'
  | 'gitCommit'
  | 'gitDiff'
  | 'globe'
  | 'wrench'
  | 'spark'
  | 'bell'
  | 'clock'
  | 'calendar'
  | 'shield'
  | 'lock'
  | 'wifi'
  | 'sun'
  | 'moon'
  | 'link'
  | 'warning'
  | 'info'
  | 'checkCircle'
  | 'xCircle'
  | 'arrowUp'
  | 'arrowDown'
  | 'externalLink'
  | 'play'
  | 'pause'
  | 'eye'
  | 'filter'
  | 'google'
  | 'github'

interface GlyphSpec {
  paths?: readonly string[]
  filledPaths?: readonly string[]
  circles?: readonly [cx: number, cy: number, r: number, filled?: boolean][]
  rects?: readonly [x: number, y: number, w: number, h: number, rx: number][]
}

const GLYPHS: Record<GlyphName, GlyphSpec> = {
  home: {
    paths: [
      'M20.25 14.25a2.75 2.75 0 0 1-2.75 2.75H8.1l-4.35 3.5V6.5A2.75 2.75 0 0 1 6.5 3.75h11a2.75 2.75 0 0 1 2.75 2.75z',
      'M8.5 9.5h7',
      'M8.5 13h4.5',
    ],
  },
  bots: {
    paths: ['M12 3.5v3'],
    rects: [[3.5, 6.5, 17, 13, 4.5]],
    circles: [
      [9.25, 13, 1.25, true],
      [14.75, 13, 1.25, true],
    ],
  },
  workspace: {
    rects: [
      [3.5, 3.5, 7, 7, 2],
      [3.5, 13.5, 7, 7, 2],
      [13.5, 13.5, 7, 7, 2],
    ],
    paths: ['M17 2.75L21.25 7L17 11.25L12.75 7Z'],
  },
  tasks: {
    circles: [[12, 12, 8.5, false]],
    paths: ['M8.6 12.2l2.3 2.3 4.6-4.8'],
  },
  settings: {
    paths: ['M4 7.5h9.5M17.5 7.5H20M4 16.5h3.5M11.5 16.5H20'],
    circles: [
      [15.5, 7.5, 2.1, false],
      [9.5, 16.5, 2.1, false],
    ],
  },
  compose: {
    paths: [
      'M11 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V13',
      'M17.2 3.3a1.9 1.9 0 0 1 2.7 2.7L12 13.9l-3.4.7.7-3.4z',
    ],
  },
  back: { paths: ['M15 18l-6-6 6-6'] },
  chevronRight: { paths: ['M9 18l6-6-6-6'] },
  chevronDown: { paths: ['M6 9l6 6 6-6'] },
  chevronUp: { paths: ['M18 15l-6-6-6 6'] },
  close: { paths: ['M18 6L6 18', 'M6 6l12 12'] },
  search: {
    circles: [[11, 11, 7, false]],
    paths: ['M20 20l-3.8-3.8'],
  },
  plus: { paths: ['M12 5v14', 'M5 12h14'] },
  more: {
    circles: [
      [6, 12, 1.4, true],
      [12, 12, 1.4, true],
      [18, 12, 1.4, true],
    ],
  },
  check: { paths: ['M5 13l4.5 4.5L19 7'] },
  copy: {
    rects: [[9, 9, 11, 11, 2]],
    paths: ['M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  },
  trash: {
    paths: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14', 'M10 11v6', 'M14 11v6'],
  },
  edit: {
    paths: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  },
  pin: {
    paths: ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a1 1 0 0 0 0-2H8a1 1 0 0 0 0 2h1z'],
  },
  archive: {
    rects: [[3, 4, 18, 4.5, 1.2]],
    paths: ['M5 8.5v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-10', 'M10 13h4'],
  },
  refresh: {
    paths: ['M20 11a8 8 0 0 0-14.5-4.5L3 9', 'M3 4v5h5', 'M4 13a8 8 0 0 0 14.5 4.5L21 15', 'M21 20v-5h-5'],
  },
  send: {
    paths: ['M12 19V5', 'M6 11l6-6 6 6'],
  },
  stop: {
    rects: [[6.5, 6.5, 11, 11, 2.2]],
  },
  paperclip: {
    paths: ['M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48'],
  },
  sliders: {
    paths: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
  },
  sidebarOpen: {
    rects: [[3, 4, 18, 16, 2.5]],
    paths: ['M9 4v16', 'M13.5 9.5L16 12l-2.5 2.5'],
  },
  sidebarClose: {
    rects: [[3, 4, 18, 16, 2.5]],
    paths: ['M9 4v16', 'M15.5 9.5L13 12l2.5 2.5'],
  },
  command: {
    paths: [
      'M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z',
    ],
  },
  laptop: {
    rects: [[4, 5, 16, 11, 2]],
    paths: ['M2 19h20'],
  },
  folder: {
    paths: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  },
  file: {
    paths: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'],
  },
  fileCode: {
    paths: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6', 'M10 13l-2 2 2 2', 'M14 13l2 2-2 2'],
  },
  terminal: {
    rects: [[3, 4, 18, 16, 2.5]],
    paths: ['M7.5 10l3 2.5-3 2.5', 'M12.5 15h4'],
  },
  gitBranch: {
    circles: [
      [6, 6, 2.2, false],
      [18, 6, 2.2, false],
      [6, 18, 2.2, false],
    ],
    paths: ['M6 8.2v7.6', 'M18 8.2a6 6 0 0 1-6 6H6'],
  },
  gitCommit: {
    circles: [[12, 12, 3, false]],
    paths: ['M3 12h6', 'M15 12h6'],
  },
  gitDiff: {
    paths: ['M8 6h8', 'M12 2v8', 'M8 18h8'],
  },
  globe: {
    circles: [[12, 12, 9, false]],
    paths: ['M3 12h18', 'M12 3a13 13 0 0 1 0 18', 'M12 3a13 13 0 0 0 0 18'],
  },
  wrench: {
    paths: ['M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5.5 5.5 0 0 1-7.4 7.4l-6.6 6.6a2 2 0 0 1-2.8-2.8l6.6-6.6a5.5 5.5 0 0 1 7.4-7.4z'],
  },
  spark: {
    paths: ['M12 3l2.2 6.2L20.5 11.5l-6.3 2.3L12 20l-2.2-6.2L3.5 11.5l6.3-2.3z'],
  },
  bell: {
    paths: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  },
  clock: {
    circles: [[12, 12, 9, false]],
    paths: ['M12 7v5l3 2'],
  },
  calendar: {
    rects: [[3, 5, 18, 16, 2.5]],
    paths: ['M16 3v4', 'M8 3v4', 'M3 10h18'],
  },
  shield: {
    paths: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  },
  lock: {
    rects: [[5, 11, 14, 10, 2.2]],
    paths: ['M8 11V7a4 4 0 0 1 8 0v4'],
  },
  wifi: {
    paths: ['M5 12.55a11 11 0 0 1 14.08 0', 'M8.53 16.11a6 6 0 0 1 6.95 0'],
    circles: [[12, 19.5, 1.1, true]],
  },
  sun: {
    circles: [[12, 12, 4, false]],
    paths: ['M12 2v2', 'M12 20v2', 'M4.93 4.93l1.41 1.41', 'M17.66 17.66l1.41 1.41', 'M2 12h2', 'M20 12h2', 'M6.34 17.66l-1.41 1.41', 'M19.07 4.93l-1.41 1.41'],
  },
  moon: {
    paths: ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'],
  },
  link: {
    paths: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  },
  warning: {
    paths: ['M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4'],
    circles: [[12, 17, 1, true]],
  },
  info: {
    circles: [
      [12, 12, 9, false],
      [12, 8, 0.9, true],
    ],
    paths: ['M12 11.5v5'],
  },
  checkCircle: {
    circles: [[12, 12, 9, false]],
    paths: ['M8.5 12.5l2.5 2.5 4.8-5'],
  },
  xCircle: {
    circles: [[12, 12, 9, false]],
    paths: ['M15 9l-6 6', 'M9 9l6 6'],
  },
  arrowUp: { paths: ['M12 19V5', 'M5 12l7-7 7 7'] },
  arrowDown: { paths: ['M12 5v14', 'M19 12l-7 7-7-7'] },
  externalLink: {
    paths: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14L21 3'],
  },
  play: {
    paths: ['M7 5.5v13l11-6.5z'],
  },
  pause: {
    rects: [
      [6.5, 5, 3.8, 14, 1.2],
      [13.7, 5, 3.8, 14, 1.2],
    ],
  },
  eye: {
    paths: ['M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7z'],
    circles: [[12, 12, 3, false]],
  },
  filter: {
    paths: ['M3 5h18l-7 8v6l-4-2v-4z'],
  },
  google: {
    filledPaths: [
      'M21.35 11.1H12v2.98h5.36c-.24 1.38-1.02 2.55-2.19 3.33v2.77h3.55c2.08-1.91 3.28-4.73 3.28-8.1 0-.65-.06-1.32-.19-1.98zM12 22c2.97 0 5.46-.98 7.28-2.66l-3.55-2.77c-.98.66-2.24 1.06-3.73 1.06-2.87 0-5.3-1.94-6.17-4.54H2.18v2.85A9.996 9.996 0 0 0 12 22zm-6.17-8.91A6.01 6.01 0 0 1 5.51 11c0-.69.12-1.36.32-1.99V6.16H2.18A9.996 9.996 0 0 0 1 11c0 1.61.39 3.14 1.18 4.49l3.65-2.4zM12 4.98c1.62 0 3.07.56 4.21 1.65l3.15-3.15C17.45 1.69 14.97.6 12 .6 7.7.6 3.98 3.07 2.18 6.66l3.65 2.85C6.7 6.91 9.13 4.98 12 4.98z',
    ],
  },
  github: {
    filledPaths: [
      'M12 .5A11.5 11.5 0 0 0 .5 12.3c0 5.22 3.29 9.64 7.86 11.2.58.11.79-.26.79-.57v-2.02c-3.2.71-3.88-1.58-3.88-1.58-.52-1.36-1.28-1.72-1.28-1.72-1.05-.73.08-.72.08-.72 1.16.08 1.77 1.22 1.77 1.22 1.03 1.81 2.7 1.29 3.36.98.1-.76.4-1.29.73-1.59-2.56-.3-5.25-1.31-5.25-5.84 0-1.29.45-2.34 1.19-3.17-.12-.3-.52-1.51.11-3.15 0 0 .97-.32 3.18 1.21a10.8 10.8 0 0 1 5.8 0c2.2-1.53 3.17-1.21 3.17-1.21.63 1.64.23 2.85.11 3.15.74.83 1.19 1.88 1.19 3.17 0 4.54-2.7 5.54-5.27 5.83.41.37.78 1.09.78 2.2v3.26c0 .31.21.68.8.57A11.52 11.52 0 0 0 23.5 12.3 11.5 11.5 0 0 0 12 .5z',
    ],
  },
}

export interface GlyphProps {
  name: GlyphName
  size?: number
  color?: string
  strokeWidth?: number
  filled?: boolean
  testID?: string
}

/** Crisp 24x24 geometric vector icon drawn natively via NSH `<Canvas>` (razor-sharp on macOS, iOS, Android & Web). */
export function Glyph(props: GlyphProps) {
  const kit = useKivioKit()
  const size = () => props.size ?? 18
  const ink = () => props.color ?? kit.palette().text
  const sw = () => props.strokeWidth ?? 1.85

  return (
    <Canvas
      testID={props.testID}
      style={{ width: size(), height: size(), flexShrink: 0 }}
      draw={(cx, dim) => {
        const spec = GLYPHS[props.name]
        if (!spec) return
        const color = ink()
        cx.save()
        cx.clearRect(0, 0, dim.width, dim.height)
        cx.scale(dim.width / 24, dim.height / 24)
        cx.strokeStyle = color
        cx.fillStyle = color
        cx.lineWidth = sw()
        cx.lineCap = 'round'
        cx.lineJoin = 'round'

        if (spec.filledPaths) {
          for (const d of spec.filledPaths) {
            cx.fill(new Path2D(d))
          }
        }
        if (spec.paths) {
          for (const d of spec.paths) {
            const p = new Path2D(d)
            if (props.filled && props.name !== 'settings') {
              cx.fill(p)
            }
            cx.stroke(p)
          }
        }
        if (spec.rects) {
          for (const [x, y, w, h, rx] of spec.rects) {
            drawRoundedRect(cx, x, y, w, h, rx)
            if (props.filled || props.name === 'stop') cx.fill()
            cx.stroke()
          }
        }
        if (spec.circles) {
          for (const [x, y, r, isFilled] of spec.circles) {
            cx.beginPath()
            cx.arc(x, y, r, 0, Math.PI * 2)
            if (isFilled || props.filled) {
              cx.fill()
            } else {
              cx.stroke()
            }
          }
        }
        cx.restore()
      }}
    />
  )
}
