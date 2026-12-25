import type { PhoneSkill } from '../../modules/kivio-agent'
import type { AppleProfile } from '../system'
import { appleModelStep, type AppleSteering } from './appleFollowUps'
import { appleTextRoute, type ApplePlanningRoute } from './appleModelLibrary'
import type { ShortcutBinding } from './appleShortcut'
import { appleReply } from './appleTask'

export function planningOnly(route: ApplePlanningRoute) {
  return route === 'planner' || route === 'classifier'
}

// Classification and generation are independent of which role owns the
// account. Only the chat account can receive a full turn or a private skill.
export function appleModelRequest(
  route: ApplePlanningRoute, instruction: string, input: string,
  policy: { system: string; choices: PhoneSkill[]; shortcuts: ShortcutBinding[] },
) {
  const options = route === 'classifier' ? deviceChoices(policy.choices, policy.shortcuts) : undefined
  return {
    decision: route !== 'chat',
    operation: options ? 'choice' as const : 'text' as const,
    text: planningOnly(route) ? instruction : input,
    system: options ? JSON.stringify(options) : policy.system,
    options,
  }
}

// The choice protocol is an explicit, optional first step. Normal planning
// on the same account precedes any retry on another model. Every boundary
// goes through the normal cancellation and in-flight correction checks.
export async function applePlanningStep<T extends { reply?: unknown; skill?: unknown }>(
  profile: AppleProfile,
  route: ApplePlanningRoute,
  invoke: (route: ApplePlanningRoute) => Promise<T>,
  current: () => boolean,
  integrate: () => boolean,
  foreground: () => boolean,
  steering?: AppleSteering,
) {
  if (route === 'classifier') {
    const choice = await appleModelStep<T | undefined>(() => invoke('classifier'), current, integrate,
      async () => undefined, steering)
    if (!choice || choice.again) return choice
    if (choice.value?.reply || choice.value?.skill) return { ...choice, value: choice.value, planned: true }
    if (!foreground()) return
    route = appleTextRoute(profile)
  }
  const step = await appleModelStep(() => invoke(route), current, integrate, route === 'planner' ? () => {
    if (!foreground()) throw Error('inactive')
    return invoke('chat')
  } : undefined, steering)
  if (!step || step.again) return step
  return { ...step, planned: route === 'planner' && !step.usedFallback }
}

// A decisions-only endpoint can choose among ready-made options. It cannot
// generate arguments for an action, approve it, or override the active thread.
export function deviceChoices(skills: PhoneSkill[], shortcuts: ShortcutBinding[]) {
  const rows = [
    {value: 'plan', description: 'Normal answer, prior context, unclear, multiple steps or any action that needs arguments.'},
    {value: 'project', description: 'Explicitly request work in a paired computer project. Show a draft.'},
  ]
  const add = (value: string, label: string) => {
    const description = [...label.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()].slice(0, 128).join('')
    if (!description || rows.length >= 32) return
    // The native bridge has an 8 KiB system limit. Never split a UTF-8 scalar.
    const candidate = {value, description}
    const bytes = encodeURIComponent(JSON.stringify([...rows, candidate])).replace(/%../g, '.').length
    if (bytes <= 8100) rows.push(candidate)
  }
  shortcuts.forEach((item, i) => {
    if (!item.input) add('shortcut_' + (i+1), item.name + ' · ' + item.purpose)
  })
  skills.forEach((skill, i) => add('skill_' + i, skill.brief || skill.name))
  return rows
}

export function deviceSelection(
  raw: string, rows: ReturnType<typeof deviceChoices>, skills: PhoneSkill[],
  shortcuts: ShortcutBinding[], question: string,
) {
  const empty = { reply: undefined, skill: undefined, format: undefined }
  if (!rows.some(option => option.value === raw)) return empty
  if (raw.startsWith('skill_')) {
    return { ...empty, skill: skills[Number(raw.slice(6))] }
  }
  const id = Number(raw.slice(9))
  if (raw.startsWith('shortcut_') && shortcuts[id - 1]?.input !== false) return empty
  if (raw !== 'project' && !raw.startsWith('shortcut_')) return empty
  const step = raw === 'project' ? {kind: 'project'} : {kind: 'shortcut', id, text: ''}
  return { ...empty, reply: appleReply(JSON.stringify({text:'',actions:[step]}), 'plan', false, shortcuts, question) }
}
