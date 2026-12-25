import type { PhoneView, Progress, ToolEvent, Turn } from '../../modules/kivio-agent'
import type { Translate } from './kit'

type Task = Pick<PhoneView['device'], 'background' | 'taskKey' | 'taskPhase'>

function publishedWebResult(turn: Turn) {
  if (turn.privateResult || turn.error || typeof turn.webResult !== 'string') return
  return turn.webResult.trim() || undefined
}

// Only an active task can publish a trace. Keep it separate from the saved
// turn so stale polling responses cannot append to a finished record.
export function taskActivity(turn: Turn, device: Task & Pick<PhoneView['device'], 'taskStage'>) {
  const stage = device.taskStage
  if (
    !stage || !device.background || !turn.task || turn.reported ||
    turn.task !== device.taskKey || turn.task !== stage.key ||
    stage.protectedPage || device.taskPhase === 'permission' || device.taskPhase === 'finished'
  ) return
  return stage.activity
}

// A live question already has its own Continue and Cancel buttons. Keep the
// toolbar for other chats, unbound jobs and device permission requests.
export function taskSurface(task: Task, turns: Turn[], reviewing: boolean, stageKey?: string) {
  if (!task.background) return undefined
  const key = task.taskKey
  if (!key || !turns.some(turn => turn.task === key && !turn.reported)) return 'toolbar'
  if (reviewing) return task.taskPhase === 'paused' ? 'review' : 'toolbar'
  return stageKey === key ? 'inline' : 'toolbar'
}

// The native turn already includes the web answer and a generic progress line.
// Replace that line with the live display status without duplicating the answer.
export function phoneTaskTurn(turn: Turn, task: Task, hasStage: boolean, t: Translate): Turn {
  if (!task.background || !turn.task || turn.task !== task.taskKey || turn.reported) return turn
  const status = hasStage
    ? ''
    : task.taskPhase === 'permission'
      ? t('需要你允许使用当前模型。点任务通知继续。', 'Allow the current model from the task notification to continue.')
      : task.taskPhase === 'paused'
        ? t('已暂停，可从任务通知继续。', 'Paused. Resume from the task notification.')
        : t('正在后台处理…', 'Working in the background…')
  const text = [publishedWebResult(turn), status].filter(Boolean).join('\n\n')
  return { ...turn, text }
}

// The native card owns the question and its explanation. The host supplies
// the remaining evidence even after the device has stopped and reported.
export function reviewWebResult(turn: Turn, reviewing: boolean) {
  if (!reviewing || turn.privateResult || turn.error) return undefined
  if (turn.webResult != null) return publishedWebResult(turn)
  if (!turn.reported || !turn.task || !turn.text) return undefined

  // Older hosts joined one paragraph per source and a final device report.
  // Only split that layout when no earlier app result would be lost.
  const searches = turn.activity?.filter(event => event.kind === 'search' && event.target !== 'X').length
  if (!searches) return undefined
  const parts = turn.text.trim().split(/\r?\n\r?\n/)
  if (parts.length !== searches + 1 || turn.checklist?.slice(searches).some(goal => goal.state === 'done'))
    return turn.text
  return parts.slice(0, searches).join('\n\n')
}

/** A native question owns its prompt and controls. Its already published
 * evidence is a stable reply even while the app task is still active. */
export function phoneReplyContent(turn: Turn, inReview: boolean, running: boolean, live?: Progress) {
  const reviewing = inReview || turn.action?.kind === 'reviewMessage'
  const evidence = reviewing ? reviewWebResult(turn, true) : publishedWebResult(turn)
  const current = !live?.record || live.record === (turn.recordId || turn.task)
  const streaming = running && !turn.reported && !reviewing && !evidence
  const candidate = reviewing || (running && !turn.reported && evidence)
    ? evidence
    : streaming ? (current ? live?.text : undefined) : turn.text
  const actionOnly = !!turn.action && turn.action.label.trim() === candidate?.trim()
  const text = actionOnly || !candidate?.trim() ? evidence : candidate
  // The native retry card already shows the error and owns the controls.
  const inlineError = inReview ? undefined : turn.error
  // A completed planning receipt can precede a long search. Show the current
  // native phase between calls, without adding an event to the saved trace.
  // The iOS working bubble has no record on either side.
  const events = live?.activity?.length ? live.activity : turn.activity
  const waiting = streaming && !text && !turn.text?.trim() && !turn.error && !turn.art && !turn.action && !turn.draft &&
    !turn.task && !turn.receipt && turn.completed == null && !live?.calls?.length &&
    (!live || live.record === turn.recordId) && !events?.some(event => event?.state === 'running')
  const stage = waiting ? (typeof live?.stage === 'string' ? live.stage.trim() : '') : undefined
  return { text: text ?? '', reviewing, streaming, inlineError, hideActions: reviewing || actionOnly, stage }
}

// Older hosts publish the search event before committing its parent turn.
// Only use the current record's receipts. An explicit native list, including
// an empty list, always overrides the compatibility path.
export function citationTurn(turn: Turn, live?: Progress, stage?: ToolEvent[]): Turn {
  if ('citations' in turn || turn.privateResult || turn.error || turn.reported) return turn
  const current = turn.recordId || turn.task
  const progress = current && live?.record === current ? live.activity : undefined
  const display = turn.task ? stage : undefined
  if (!progress?.length && !display?.length) return turn
  return { ...turn, activity: [...(turn.activity ?? []), ...(progress ?? []), ...(display ?? [])] }
}
