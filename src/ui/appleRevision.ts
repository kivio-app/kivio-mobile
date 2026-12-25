import type { AppleThread } from './applePreferences'
import { appleRequest, prepareAppleTurn, privateAppleTurn, type AppleTurn } from './appleTurn'

export type AppleRevision = 'branch' | 'deleteTurn' | 'regenerate'
export const usesAnswer = (turn: AppleTurn) =>
  privateAppleTurn(turn) || !!(turn.reply.actions.length || turn.applied.length)
export function appleRevisionInput(items: AppleTurn[], row: AppleTurn, scope: string) {
  const at = items.findIndex((item) => item.id === row.id)
  if (at < 0 || items[at] !== row || row.scope !== scope) return
  if (usesAnswer(row)) {
    const input = row.reply.text.trim()
    if (input && input.length <= 12000) return { input, mode: 'rewrite' as const }
    return
  }
  const request = prepareAppleTurn(appleRequest(row), undefined, scope, items[at - 1], items.slice(0, at))
  return request && { input: request.input, mode: 'ask' as const }
}

/** A fork is passive text. Tapping a prior answer must not re-issue a map,
 * reminder or hand-off, nor re-use an import's deduplication identity. */
export function reviseAppleThread(
  old: AppleThread,
  record: number,
  op: AppleRevision,
  freshId: string,
  prefix: string,
  answer?: AppleTurn,
): AppleThread | null | undefined {
  const index = old.turns.findIndex((item) => item.id === record)
  if (index < 0) return
  if (op === 'deleteTurn') {
    const rest = old.turns.filter((item) => item.id !== record)
    if (!rest.length) return null
    const title =
      index === 0 && old.title === old.turns[0].question.slice(0, 38)
        ? rest[0].question.slice(0, 38) || rest[0].attachment || 'Kivio'
        : old.title
    return { ...old, title, turns: rest }
  }
  const row = old.turns[index]
  if (
    op === 'regenerate' &&
    (!answer || answer.scope !== row.scope || answer.reply.actions.length || answer.applied.length)
  )
    return
  const branch = op === 'branch' || index !== old.turns.length - 1 || usesAnswer(row)
  const turns = old.turns.slice(0, index + Number(op === 'branch'))
  if (!branch) return { ...old, turns: [...turns, answer!] }
  if (!freshId || freshId === old.id) return
  const copied = turns.map(
    ({
      id,
      scope,
      question,
      currentRequest,
      reply,
      duration,
      performance,
      marked,
      metrics,
      chartIndex,
      chartTable,
      chartBase,
      servings,
    }, i): AppleTurn => ({
      id,
      scope,
      question,
      ...(currentRequest ? { currentRequest } : {}),
      ...(turns[i].imported ? { imported: true } : {}),
      reply: { text: reply.text, actions: [] },
      applied: [],
      ...(usesAnswer(turns[i]) || turns[i].activity?.length || turns[i].procedure?.length
        ? { privateResult: true } : {}),
      duration,
      performance,
      marked,
      metrics,
      chartIndex,
      chartTable,
      chartBase,
      servings,
    }),
  )
  if (op === 'regenerate') copied.push(privateAppleTurn(row) ? { ...answer!, privateResult: true } : answer!)
  const title = old.title.startsWith(prefix) ? old.title : prefix + old.title
  return { id: freshId, title, folder: old.folder, bot: old.bot, turns: copied }
}
