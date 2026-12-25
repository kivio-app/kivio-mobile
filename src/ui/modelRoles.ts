import type { Profile } from '../../modules/kivio-agent'
import type { Translate } from './kit'

export type ModelRole = 'chat' | 'decision' | 'light'
export type Assignments = Record<ModelRole, string>
export type ModelGroup = { id: string; name: string; models: Profile[] }
export type ModelSource = { id: string; name: string; endpoint: string; models: string[] }
export type ModelChoices = {
  profiles: Profile[]
  assignments: Assignments
  installed: boolean
  android?: boolean
  // Older iOS binaries choose the operation from the model name.
  legacyApple?: boolean
  taskRunning?: boolean
  // iOS hides the device in the dedicated picker even when Apple
  // Intelligence is the active chat model. Availability is independent.
  appleIntelligence?: boolean
}

export function isLuna(id: string) {
  return id.split('/').at(-1)?.split(':')[0]?.trim().toLowerCase() === 'gpt-6-luna'
}

export function groupName(profile: Profile) {
  return profile.name?.trim() || profile.endpoint.replace(/^https?:\/\//i, '').split('/')[0]
}

/** The canonical id is a saved profile, never a display name. Different
 * services can provide the very same model name with different credentials. */
export function roleGroups(
  { profiles, installed, legacyApple }: Pick<ModelChoices, 'profiles' | 'installed' | 'legacyApple'>,
  role: ModelRole,
  query = '',
): ModelGroup[] {
  const match = query.trim().toLowerCase()
  const byService = new Map<string, ModelGroup>()
  for (const p of profiles) {
    if (!p.model || !p.id || (p.endpoint === 'device' && (!installed || role === 'light'))) continue
    const luna = isLuna(p.model)
    if (luna && legacyApple && role !== 'decision') continue
    const name = groupName(p)
    const alias = !luna ? '' : role === 'light' ? 'openai lightweight 轻量模型'
      : role === 'chat' ? 'openai chat 对话模型' : 'openai decisions 决策模型'
    if (match && ![name, p.model, p.endpoint, alias].some((k) => k.toLowerCase().includes(match))) continue
    const id = p.service || p.id
    let group = byService.get(id)
    if (!group) {
      group = { id, name, models: [] }
      byService.set(id, group)
    }
    group.models.push(p)
  }
  return [...byService.values()]
}

export function assignmentValue(choices: ModelChoices, role: ModelRole) {
  const id = choices.assignments[role]
  // Empty planning ID disables just the extra model. Only the light role
  // defaults to an automatic assignment and uses an explicit “off” value.
  if ((role === 'decision' && !id) || (role === 'light' && id === 'off')) return { mode: 'off' as const }
  const auto = !id && role === 'light'
  const item = choices.profiles.find((p) => p.id === (auto ? choices.assignments.chat : id))
  if (item?.endpoint === 'device' && (!choices.installed || role === 'light'))
    return { mode: auto ? ('auto' as const) : ('tools' as const) }
  if (!item?.model?.trim() || (choices.legacyApple && isLuna(item.model) && role !== 'decision'))
    return { mode: auto ? ('auto' as const) : ('missing' as const) }
  return { mode: auto ? ('auto' as const) : ('fixed' as const), item }
}

/** Preview automatic selection independently of a pinned light profile. */
export function automaticLightLabel(choices: ModelChoices, t: Translate) {
  const chat = assignmentValue(choices, 'chat').item
  if (!chat || chat.endpoint === 'device') return t('本机整理', 'On-device processing')
  const duplicate = choices.profiles.some((p) => p.id !== chat.id && p.model === chat.model)
  return duplicate ? [chat.model, groupName(chat)].join(' · ') : chat.model
}

export function lightPlanningNote(choices: ModelChoices, t: Translate) {
  if (choices.legacyApple) return
  const chat = assignmentValue(choices, 'chat').item
  if (!chat || chat.endpoint === 'device')
    return t('本机对话不会自动调用在线轻量模型规划任务。', 'Local chats never automatically use an online lightweight planner.')
  if (!choices.android)
    return t('独立决策模型优先。未指定时，选定的轻量模型会收到当前请求和可用工具、技能的简要说明。自动或关闭时由对话模型规划。',
      'A separate planner takes priority. Otherwise the chosen lightweight model receives the current request and brief tool and skill descriptions. Automatic and Off leave planning to chat.')
  return t('独立决策模型优先。未指定时，选定的轻量模型会接收规划所需的任务内容并选择工具。自动跟随对话模型，关闭后由对话模型规划。',
    'A separate planner takes priority. Otherwise the selected lightweight model receives task context and chooses tools. Automatic follows chat. Off leaves planning to chat.')
}

/** The saved role stays independent from the model handling the next task.
 * Resolve saved IDs, including the service for identically named models. */
export function planningLabels(choices: ModelChoices, t: Translate) {
  const { profiles, assignments, appleIntelligence } = choices
  const name = (p: Profile) => {
    if (!profiles.some(other => other.id !== p.id && other.model === p.model)) return p.model
    return [p.model, p.endpoint === 'device' ? t('本机', 'On device') : groupName(p)].filter(Boolean).join(' · ')
  }
  const device = profiles.find(p => p.id === assignments.chat && p.endpoint === 'device')
  const appleLocal = !!device && appleIntelligence !== undefined
  const chat = appleLocal ? (appleIntelligence ? device : undefined) : assignmentValue(choices, 'chat').item
  const android = choices.android && appleIntelligence === undefined
  const textPlanning = !choices.legacyApple
  const light = textPlanning && chat && chat.endpoint !== 'device' && assignments.light && assignments.light !== chat.id
    ? assignmentValue(choices, 'light').item : undefined
  const whenOff = light
    ? t(`由轻量模型 ${name(light)} 规划`, `Lightweight model ${name(light)} handles planning`)
    : chat
    ? t(`由对话模型 ${name(chat)} 规划`, `Chat handles planning · ${name(chat)}`)
    : t('暂无可用对话模型', 'No chat model available')
  if (!chat) {
    return {
      whenOff,
      summary: assignments.decision ? t('已选择 · 当前无法规划', 'Selected · Planning unavailable')
        : t('关闭 · 暂无可用对话模型', 'Off · No chat model available'),
      detail: appleLocal
        ? t('要规划任务，请启用 Apple 智能或选择在线对话模型。', 'Enable Apple Intelligence or choose an online chat model to plan tasks.')
        : t('要规划任务，请先选择可用的对话模型。', 'Choose an available chat model to plan tasks.'),
    }
  }
  const main = name(chat)
  const off = t(`关闭 · 由 ${main} 规划`, `Off · ${main} handles planning`)
  if (android && chat.endpoint === 'device') {
    return {
      whenOff,
      summary: assignments.decision ? t(`当前由 ${main} 在本机规划`, `${main} plans locally`) : off,
      detail: t(`本机对话由 ${main} 规划，不会自动联网。切换到在线对话后，独立决策和轻量模型的设置才会生效。`,
        `${main} plans locally. Separate and lightweight planners apply only to online chats.`),
    }
  }
  if (appleLocal) {
    return {
      whenOff,
      summary: assignments.decision ? t(`仅在线生效 · 当前由 ${main} 规划`, `Online only · ${main} plans locally`) : off,
      detail: t(`当前由 ${main} 在本机规划。下方选择仅在使用在线对话时生效。`,
        `${main} plans on this device. A separate model only applies to online chats.`),
    }
  }
  if (!assignments.decision) {
    if (textPlanning) {
      const status = assignments.light === 'off' ? t('轻量模型已关闭', 'The lightweight model is off')
        : assignments.light === chat.id ? t('轻量模型与当前对话共用同一模型', 'The lightweight model matches the current chat model')
        : assignments.light ? t('已选轻量模型不可用', 'The selected lightweight model is unavailable')
        : t('轻量模型自动跟随对话模型', 'The lightweight model follows chat')
      return {
        whenOff,
        summary: light ? t(`关闭 · ${whenOff}`, `Off · ${whenOff}`) : off,
        detail: light
            ? t(`当前${whenOff}。切换轻量模型也会改变规划模型。选择独立决策模型后，优先由它规划和选择工具。`,
              `${whenOff}. Switching the lightweight model changes the planner. A separate planner takes priority for planning and tool selection.`)
            : t(`${status}，当前由 ${main} 规划和选择工具。选定独立决策模型后优先使用它。`,
              `${status}. ${main} plans and chooses tools. A separate planner takes priority when selected.`),
      }
    }
    return {
      whenOff,
      summary: off,
      detail: t('选择模型即可启用。独立模型负责规划和选择工具，规划失败时可由对话模型重试。',
        'Select a model to enable it for planning and tool selection. The chat model can retry a failed plan.'),
    }
  }
  const chosen = assignmentValue(choices, 'decision').item
  if (!chosen) {
    return {
      whenOff,
      summary: textPlanning ? t(`已选模型不可用 · ${whenOff}`, `Unavailable · ${whenOff}`) : t('已选模型不可用', 'Selected model unavailable'),
      detail: textPlanning ? t(`已选模型不可用，当前${whenOff}。请重新选择独立决策模型或关闭此设置。`,
        `Select another planner or turn this setting off. ${whenOff}.`)
        : t('请重新选择，或关闭独立决策模型，改由对话模型规划。', 'Select another model or turn this off to let chat handle planning.'),
    }
  }
  const selected = name(chosen)
  if (isLuna(chosen.model)) {
    if (textPlanning) {
      const fallback = chosen.id === chat.id ? '' : t(`规划失败且允许重试时，由 ${main} 接手。`,
        ` On a recoverable planning failure, ${main} can retry.`)
      return {
        whenOff,
        summary: t(`已启用 · ${selected} 规划`, `On · ${selected} plans`),
        detail: t(`${selected} 可通过 Decisions 从已有选项中选择操作。任务复杂或接口不可用时，仍由它通过普通文本接口规划。`,
          `${selected} can choose actions with Decisions. It uses its text endpoint for complex tasks or when Decisions is unavailable.`) + fallback,
      }
    }
    return {
      whenOff,
      summary: t(`已启用分类 · ${selected}，由 ${main} 规划`, `Classifier on · ${selected} · Planner · ${main}`),
      detail: t(`${selected} 只从预设选项中分类。任务规划和回复由对话模型 ${main} 负责。`,
        `${selected} only classifies requests using preset choices. The chat model ${main} handles plans and replies.`),
    }
  }
  if (chosen.id === chat.id) {
    return {
      whenOff,
      summary: t(`已启用 · 固定使用 ${selected}`, `On · Pinned to ${selected}`),
      detail: t('当前与对话共用模型。切换对话模型后，此处仍使用已选模型。',
        'The selected model also handles chat. Switching chat models keeps this planner in place.'),
    }
  }
  return {
    whenOff,
    summary: t(`已启用 · ${selected}`, `On · ${selected}`),
    detail: t(`${selected} 负责规划和选择工具。若规划失败且允许重试，由对话模型 ${main} 接手。`,
      `${selected} plans and chooses tools. For recoverable failures, the chat model ${main} can retry.`),
  }
}

export function phoneModels(state: {
  profile: string
  profiles: Profile[]
  decisionOnly?: Profile[]
  prefs: { lightProfile?: string; decisionProfile?: string }
  modelInstalled: boolean
  active?: boolean
  device?: { background?: string }
}): ModelChoices {
  return {
    android: true,
    taskRunning: !!(state.active || state.device?.background),
    profiles: state.decisionOnly?.length
      ? [...new Map([...state.profiles, ...state.decisionOnly].map((p) => [p.id, p])).values()]
      : state.profiles,
    installed: state.modelInstalled,
    assignments: {
      chat: state.profile,
      decision: state.prefs.decisionProfile || '',
      light: state.prefs.lightProfile || '',
    },
  }
}
