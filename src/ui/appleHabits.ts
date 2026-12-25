import type { SkillBook } from '../../modules/kivio-agent'
import type { ApplePrefs, AppleThread } from './applePreferences'
import type { AppleTurn } from './appleTurn'
import { builtins, emptyBook, learned } from './phoneSkills'
import { recipeIdentity, recipeMatches } from './skillRecipes'

// Only procedures that the iOS host actually completes can be learned. Never
// infer a task from the question, the answer, a file name or a tool target.
function completed(turn: AppleTurn) {
  const codes = turn.procedure
  if (turn.imported || turn.privateResult || turn.shortcut || turn.project || turn.localRuns || turn.habitExcluded ||
      !Array.isArray(codes) || !codes.length || codes.some((c) => typeof c !== 'string' || c.includes('|')) ||
      !Array.isArray(turn.reply?.actions) || !Array.isArray(turn.applied) ||
      (turn.activity != null && !Array.isArray(turn.activity))) return
  if (codes[0] === 'document' || codes[0] === 'photo') {
    if (codes.length > 2 || (codes.length === 2 && !codes[1].startsWith(':')) ||
        turn.reply.actions.length || turn.applied.length ||
        turn.activity?.some((a) => a?.state !== 'done' || a.kind !== (codes[0] === 'photo' ? 'ocr' : 'document'))) return
  } else if (codes.length !== 1 || codes[0] !== 'reminders' || !turn.applied.length ||
      turn.applied.length !== turn.reply.actions.length ||
      turn.reply.actions.some((a) => a?.kind !== 'event' || !turn.applied.includes(a)) ||
      turn.activity?.some((a) => a?.state !== 'done' || a.kind !== 'calendar_saved')) return
  return recipeIdentity(codes.join('|'))
}

function belongsTo(scope: string, bot: string) {
  try {
    const parts: unknown = JSON.parse(scope)
    return Array.isArray(parts) && parts.length === 2 && typeof parts[0] === 'string' && parts[1] === bot
  } catch {
    return false
  }
}

// Skill books are shared across folders. A book entry on its own is never
// evidence for an ordinary conversation. Require a surviving matching turn.
export function appleHabit(book: SkillBook, turn: AppleTurn) {
  if (!book.remember || turn.scope !== book.scope) return
  const id = turn.skill?.id
  if (id && (book.disabled.includes(id) ||
      (!book.custom.some((s) => s.id === id) && !builtins.some((s) => s.id === id)))) return
  const key = completed(turn)
  if (!key) return
  if (key !== 'reminders' && book.disabled.includes('document')) return
  const pattern = book.patterns.slice(0, 12).find((item) => item.key === key)
  if (!pattern || pattern.review || !Number.isSafeInteger(pattern.count) || pattern.count < 1 || pattern.count > 9999) return
  if (pattern.made && !book.custom.some((s) => !book.disabled.includes(s.id) && recipeMatches(s, key))) return
  return key
}

// A calendar card may belong to an earlier turn. Identify the newly verified
// procedure itself rather than attributing it to the last message.
export function recordAppleHabit(
  state: ApplePrefs, book: SkillBook, old: AppleThread | undefined, thread: AppleThread, verified: string[],
) {
  const active = state.books[book.scope] ?? emptyBook(book.scope)
  if (!active.remember || !book.remember || active.scope !== book.scope || active.revision !== book.revision ||
      !belongsTo(book.scope, thread.bot) || old?.copied ||
      (old && (old.id !== thread.id || old.bot !== thread.bot || old.folder !== thread.folder)) ||
      thread.copied || (thread.bot && (!state.bots[thread.bot] || state.bots[thread.bot].paused))) return
  const key = recipeIdentity(verified.join('|'))
  if (!key || verified.some((code) => code.includes('|'))) return
  const fresh = thread.turns.filter((turn, i) => {
    const previous = old?.turns[i]
    return turn !== previous && turn.scope === active.scope &&
      (!previous || (previous.id === turn.id && !previous.procedure)) &&
      completed(turn) === key
  })
  if (fresh.length !== 1 || (fresh[0].skill && active.disabled.includes(fresh[0].skill.id))) return
  return learned(active, verified, fresh[0].skill?.id)
}

// Clearing the book must also retire its local evidence. A later identical
// procedure in another folder cannot make a forgotten turn eligible again.
export function excludeAppleHabits(row: AppleThread, scope?: string, previous?: AppleThread) {
  let changed = false
  const turns = row.turns.map((turn, i) => {
    if ((scope && turn.scope !== scope) || previous?.turns[i]?.procedure ||
        !turn.procedure?.length || turn.habitExcluded) return turn
    changed = true
    return { ...turn, habitExcluded: true as const }
  })
  return changed ? { ...row, turns } : row
}

// Deleting a local turn or thread also removes its contribution. Preserve
// explicitly saved skills and every unrelated model's or bot's book.
export function removeAppleHabits(books: ApplePrefs['books'], row: AppleThread, removed = row.turns) {
  if (row.copied) return books
  let next = books
  for (const turn of removed) {
    const book = next[turn.scope]
    if (!book || book.scope !== turn.scope || !belongsTo(turn.scope, row.bot)) continue
    const key = completed(turn)
    if (!key || !book.patterns.some((p) => p.key === key)) continue
    const patterns = book.patterns.flatMap((p) =>
      p.key !== key ? [p] : p.count > 1 ? [{ ...p, count: p.count - 1 }] : [])
    if (next === books) next = { ...books }
    next[turn.scope] = { ...book, revision: book.revision + 1, patterns }
  }
  return next
}
