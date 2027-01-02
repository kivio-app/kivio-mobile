import type { Chat, Message } from '../core/types'
import type { EffortOption } from './phoneSelection'

type Runtime = Pick<Chat, 'agentId' | 'botId' | 'plan' | 'replyModelCount'>
type Restriction = 'plan' | 'multiple' | 'bot'
export type PersistentIssue = Restriction | 'task' | 'alias'

const prefix = /^\s*\/(persistent|goal)(?:\s+|$)/i
export const persistentCommand = '/persistent '

export function isPersistentCommand(text: string) {
  return prefix.test(text)
}

export function removePersistentCommand(text: string) {
  return text.replace(prefix, '')
}

export function persistentRestriction(runtime: Runtime): Restriction | undefined {
  if (runtime.botId) return 'bot'
  if (runtime.plan?.mode === 'plan') return 'plan'
  if ((runtime.replyModelCount ?? 0) > 1) return 'multiple'
}

// Only the built-in agent understands this envelope. Keep quotes out of the
// command position and leave native CLI commands, skills and ordinary text alone.
export function linkMessage(
  runtime: Runtime,
  text: string,
  selected = false,
  quote = '',
): { content: string; issue?: PersistentIssue } {
  const body = text.trim()
  const command = runtime.agentId === 'builtin' && body.match(prefix)
  const ordinary = quote ? [quote, body].filter(Boolean).join('\n\n') : text
  if (!command && !selected) return { content: ordinary }
  if (runtime.agentId !== 'builtin') return { content: ordinary }
  const restriction = persistentRestriction(runtime)
  if (restriction) return { content: ordinary, issue: restriction }
  const task = command ? body.slice(command[0].length) : body
  if (!task) {
    return { content: ordinary, issue: command && command[1].toLowerCase() === 'goal' ? 'alias' : 'task' }
  }
  const parts = command ? [task, quote] : [quote, task]
  return { content: persistentCommand + parts.filter(Boolean).join('\n\n') }
}

// Link's run event has no start timestamp. Use the initiating message (also
// present optimistically) and never promote a queued/failed send to a live run.
export function persistentTurn(
  chat: Pick<Chat, 'agentId' | 'runId' | 'botId'> | undefined,
  newestFirst: readonly Message[],
  issues: ReadonlyMap<string, unknown>,
) {
  if (!chat?.runId || chat.agentId !== 'builtin' || chat.botId) return
  for (const item of newestFirst) {
    if (item.role === 'assistant' && !item.streaming) return
    if (item.role !== 'user' || issues.has(item.id)) continue
    if (isPersistentCommand(item.content) && removePersistentCommand(item.content).trim()) {
      return { runId: chat.runId, startedAt: item.createdAt }
    }
    return
  }
}

export type PersistentPicker = {
  scope: string
  active: boolean
  restriction?: Restriction
  toggle: () => void
}

// A live turn is read-only, but its presentation outlives the draft that
// started it. Keep the model preference separate from the visible mode.
export function linkEffort(
  reasoning: string | undefined,
  draft?: PersistentPicker,
  runId?: string,
  active?: ReturnType<typeof persistentTurn>,
) {
  const turn = active?.runId === runId ? active : undefined
  const picker = runId ? undefined : draft
  const display = turn || picker?.active ? 'persistent' : reasoning
  return { reasoning, display, picker, running: !!runId, turn }
}

export type LinkEffort = ReturnType<typeof linkEffort>

// The final stop is a local composer choice. It never reaches setRuntime,
// saved defaults or provider reasoning parameters.
export function withPersistentStop(
  levels: EffortOption[],
  reset: EffortOption | undefined,
  mode?: PersistentPicker,
) {
  if (!mode || mode.restriction || !levels.length) return { levels, reset }
  const wrap = (option: EffortOption): EffortOption => ({
    ...option,
    checked: false,
    run: () => {
      mode.toggle()
      option.run()
    },
  })
  const stops = mode.active ? levels.map(wrap) : levels.slice()
  stops.push({ key: 'persistent', title: 'Persistent', checked: mode.active, run: mode.toggle })
  return { levels: stops, reset: mode.active && reset ? wrap(reset) : reset }
}

// Desktop uses 2px between the value and unit and 7px between clock parts.
// Keep each number with its unit, including when a minute or hour rolls over.
export function persistentDuration(ms: number, zh: boolean) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const parts: string[] = []
  if (seconds >= 3600) parts.push(Math.floor(seconds / 3600) + (zh ? '\u2009小时' : '\u2009h'))
  if (seconds >= 60) parts.push(Math.floor(seconds / 60) % 60 + (zh ? '\u2009分钟' : '\u2009m'))
  parts.push(seconds % 60 + (zh ? '\u2009秒' : '\u2009s'))
  return parts.join('\u2002')
}
