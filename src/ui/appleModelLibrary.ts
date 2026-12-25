import type { AppleProfile } from '../system'
import type { AppleMode } from './appleTask'
import { isLuna, type ModelChoices, type ModelSource } from './modelRoles'

export type AppleGroup = ModelSource & { entries: { id: string; model: string; levels: string }[] }

export function appleGroups(profile: AppleProfile): AppleGroup[] {
  const groups: AppleGroup[] = []
  const ids = new Set(['device', 'off'])
  try {
    const raw: unknown = JSON.parse(profile.catalog || '[]')
    if (!Array.isArray(raw)) return []
    for (const g of raw) {
      if (
        !g ||
        typeof g.id !== 'string' ||
        !g.id ||
        ids.has(g.id) ||
        typeof g.name !== 'string' ||
        typeof g.base !== 'string' ||
        !Array.isArray(g.entries)
      )
        return []
      ids.add(g.id)
      const entries: AppleGroup['entries'] = []
      for (const entry of g.entries) {
        if (
          !entry ||
          typeof entry.id !== 'string' ||
          !entry.id ||
          ids.has(entry.id) ||
          typeof entry.model !== 'string' ||
          !entry.model
        )
          return []
        ids.add(entry.id)
        entries.push({
          id: entry.id,
          model: entry.model,
          levels: typeof entry.levels === 'string' ? entry.levels : '',
        })
      }
      groups.push({
        id: g.id,
        name: g.name,
        endpoint: g.base,
        models: entries.map((row) => row.model),
        entries,
      })
    }
  } catch {
    return []
  }
  return groups
}

export function appleModels(profile: AppleProfile, groups: AppleGroup[], deviceLabel: string): ModelChoices {
  return {
    installed: true,
    legacyApple: profile.planningMode !== 'v2',
    profiles: [
      { id: 'device', model: deviceLabel, endpoint: 'device' },
      ...groups.flatMap((g) =>
        g.entries.map(({ id, model }) => ({
          id,
          model,
          name: g.name,
          service: g.id,
          endpoint: g.endpoint,
        })),
      ),
    ],
    assignments: {
      chat: profile.enabled === 'yes' ? profile.chatId || '' : 'device',
      decision: profile.decisionId || '',
      light: profile.lightOff === 'yes' ? 'off' : profile.lightId || '',
    },
  }
}

// Native settings supply IDs for individual accounts. Sharing a model name
// or an endpoint never grants a planner access to conversation history.
export function applePlanner(p: AppleProfile) {
  if (p.support !== 'rust' || p.enabled !== 'yes' || !p.model) return
  if (p.decisionId && p.decision) {
    const shared = p.decisionId === p.chatId
    if (shared && p.decision !== p.model) return
    return { id: p.decisionId, model: p.decision, role: 'decision' as const, shared }
  }
  if (p.planningMode !== 'v2') {
    // A few older bridges provided only a name. Never infer an explicit
    // choice operation, or send text to an implicit Decisions endpoint.
    if (p.decisionId === undefined && p.decision && p.decision !== p.model && !isLuna(p.decision))
      return { id: '', model: p.decision, role: 'decision' as const, shared: false }
    return
  }
  if (p.decisionId === '' && p.lightOff !== 'yes' && p.lightId && p.lightId !== 'off' &&
      p.lightId !== p.chatId && p.light && p.lightBase)
    return { id: p.lightId, model: p.light, role: 'light' as const, shared: false }
}

export function separatePlanner(profile: AppleProfile) {
  return applePlanner(profile)?.shared === false
}

export function appleReviewProfile(p: AppleProfile, allowModel = true): AppleProfile {
  // Older native builds could send a private skill to the planning account.
  if (!allowModel || p.support !== 'rust' || p.enabled !== 'yes' || !p.model ||
      (p.planningMode !== 'v2' && separatePlanner(p) && !isLuna(p.decision || '')))
    return { support: p.support, enabled: 'no' }
  return p
}

export type ApplePlanningRoute = 'chat' | 'shared' | 'planner' | 'classifier'

export function appleTextRoute(profile: AppleProfile): Exclude<ApplePlanningRoute, 'classifier'> {
  const target = applePlanner(profile)
  if (!target || (profile.planningMode !== 'v2' && isLuna(target.model))) return 'chat'
  return target.shared ? 'shared' : 'planner'
}

/** Resolve every new request, including a correction. An uploaded document,
 * a rewrite or an explicitly selected private skill stays on the chat path.
 * A classifier gets only plain standalone text and a closed choice list. */
export function applePlanningRoute(profile: AppleProfile, input: {
  mode: AppleMode
  attachment: boolean
  revision: boolean
  manualSkill: boolean
  spoken: boolean
  hasContext: boolean
}): ApplePlanningRoute {
  if (input.mode !== 'plan' || input.attachment || input.revision || input.manualSkill) return 'chat'
  const target = applePlanner(profile)
  // A separate planner sees only the current words. Its proposal for a
  // contextual follow-up would always have to be re-planned by the owner.
  if (input.hasContext && !target?.shared) return 'chat'
  if (target?.role === 'decision' && isLuna(target.model) && !input.spoken && !input.hasContext &&
      (!target.shared || profile.planningMode === 'v2')) return 'classifier'
  return appleTextRoute(profile)
}

// Keep manually entered IDs and saved models when a provider returns only a partial list.
export function groupSelection(selected: string[], manual: string) {
  const tokens = manual.split(/[\s,，]+/).filter(Boolean)
  return [...new Set([...selected, ...tokens])]
}
export function appleModelRows(selected: string[], fetched: string[], query: string) {
  const match = query.trim().toLowerCase()
  return [...new Set([...fetched, ...selected])].filter((model) =>
    model.toLowerCase().includes(match) || (isLuna(model) && 'openai chat 对话模型 lightweight 轻量模型 decisions 决策模型'.includes(match)))
}
