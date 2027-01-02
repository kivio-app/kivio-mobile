import { corners } from './corners'

// Layout in logical points. The phone, voice sheet and linked PC share the
// same reading column. A toolbar owns its own spacing, even in an inverted list.
export const chatFrame = {
  header: 54,
  gutter: 20,
  start: 16,
  turn: 30,
  answer: 17,
  actions: 7,
  bubbleWidth: '88%',
  prompt: { fontSize: 16.5, lineHeight: 24 },
  userBubble: { borderRadius: corners.card, paddingHorizontal: 17, paddingVertical: 12 },
  composer: { minHeight: 56, borderRadius: corners.card, paddingHorizontal: 6, paddingVertical: 6, borderWidth: 1 },
  composerMargin: 12,
  statusText: { fontSize: 13, lineHeight: 18, fontWeight: '500', includeFontPadding: false,
    fontVariant: ['tabular-nums'] as 'tabular-nums'[] },
  composerBottom: 10,
  field: { minHeight: 40, paddingHorizontal: 4, paddingVertical: 8, fontSize: 15.5, lineHeight: 22 },
  title: { fontSize: 16.5, fontWeight: '600' },
  chip: { height: 32, alignItems: 'center', flexDirection: 'row', borderRadius: corners.pill, marginRight: 2 },
} as const

// Keep the 56 point dock. Use its inner padding for a larger touch area,
// without making the send/stop glyphs or the visible circle any larger.
export const mobileEditor = {
  target: 48,
  disc: 40,
  inset: 3,
} as const

// Keep the status and the checklist readable before adding secondary text.
// A plan icon occupies a 44dp target plus the gap to its neighbour.
export function workStatusLayout(width: number, fontScale: number, hasRun: boolean, hasTodos: boolean, hasPlan: boolean) {
  const space = width / Math.min(1.35, Math.max(1, fontScale))
  const room = space - (hasPlan ? 52 : 0)
  const clock = room - (hasTodos ? 88 : 0)
  return {
    clock: clock >= 244 ? 'units' : clock >= 164 ? 'short' : 'hidden',
    showTodoTitle: !hasRun || room >= 288,
    showPlanTitle: !hasRun || room >= (hasTodos ? 366 : 278),
  } as const
}

export function queueLayout(count: number, folded: boolean, width: number, fontScale: number) {
  const scale = Math.max(1, fontScale)
  // A folded group must keep its disclosure control even if a line finishes.
  const single = count === 1 && !folded
  return {
    single,
    rowHeight: Math.max(mobileEditor.target, Math.ceil(20 * scale + 16)),
    compactAction: width < 345 || width / scale < 285,
  }
}

// The collapsed editor always fits beside the 56 point dock. Only the
// actual draft can grow, bounded by the usable height above the keyboard.
export function editorHeight(text: string, viewport = 0) {
  if (!text.length) return chatFrame.field.minHeight
  const limit = viewport > 0 ? Math.round(viewport * 0.34) : 132
  return Math.max(chatFrame.field.minHeight, Math.min(132, limit))
}

// Preserve a readable title, then spend remaining space on the middle-ellipsized model.
export function modelLabelWidth(width: number, title: string, fontScale: number, controls = 125) {
  const room = Math.max(0, width - controls)
  const preferred = 16 + Math.max(3, [...title].length) * chatFrame.title.fontSize * Math.max(1, fontScale)
  const minimum = Math.min(room * 0.57, Math.max(108, width * 0.35))
  return Math.round(Math.min(212, Math.max(minimum, room - preferred)))
}
