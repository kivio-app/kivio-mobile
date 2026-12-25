import { errorCode } from '../core/decode'
import type { Host, Mobile } from '../core/types'
import type { Page, Target } from './flow'
import { agentSessions, hostFor, place, workspaces, type Place } from './phonePlaces'

export type DesktopTool = 'terminal' | 'files' | 'diff'
// Bots use the same paired-host directory as desktop conversations. Keep
// the exact run and interaction when opening a pending decision from the list.
export function remoteBotTarget(page: Page): Target | { phonePair: true | 'scan' | 'link' } | undefined {
  switch (page.name) {
    case 'chat': {
      const { hostId, conversationId, interactionId, messageId, runId } = page
      return { hostId, conversationId, interactionId, messageId, runId }
    }
    case 'bot': return { hostId: page.hostId, phoneBotId: page.id }
    case 'item': return { hostId: page.hostId, phoneBotId: page.botId }
    case 'device': return { hostId: page.hostId }
    case 'pair': return { phonePair: page.scanNow ? 'scan' : true }
    case 'link': return { phonePair: 'link' }
  }
}

export type ComputerGoal = {
  tool: string
  prompt: string
  clientTurn?: string
  reportId?: string
  wakeHandoff?: boolean
  machine?: string
  entity?: 'bot' | 'thread' | 'project' | ''
  target?: string
  delivery?: DesktopTool | 'open' | 'request' | 'inspect' | ''
  objective?: string
}
export type Destination = {
  key: string
  environment: string
  peer?: string
  device: string
  id: string
  name: string
  kind: 'thread' | 'bot' | 'project' | 'workspace'
  workspace?: Place
  available: boolean
  project?: string
  detail?: string
  current?: boolean
}
export type Dispatch = {
  text: string
  matches: Destination[]
  direct: boolean
  tool?: DesktopTool
  reportId?: string
}
export type ReceiptOutcome = 'opened' | 'submitted' | 'missing' | 'changed' | 'failed' | 'cancelled' | 'unknown'

export type ComputerOrigin = { key: string; started: number; level: string }

export function mayHandoff(
  goal: ComputerGoal,
  current: ComputerOrigin | null,
  level: string,
  visible: boolean,
  time: number,
) {
  if (!visible || level === 'always' || !goal.clientTurn) return false
  if (goal.wakeHandoff === true) return true
  if (current?.key !== goal.clientTurn || current.level !== level) return false
  const elapsed = time - current.started
  return elapsed >= 0 && elapsed < 45000
}

function options(host: Host, tool?: DesktopTool, viewOnly = false): Destination[] {
  const online = host.status === 'online' && host.directoryReady !== false
  const base = {
    key: host.key,
    environment: host.environmentId,
    peer: host.hostKeyId,
    device: host.label || host.machine,
    available:
      online && (tool === 'terminal' ? host.writable && host.full : viewOnly || !!tool || host.writable),
  }
  const threads = host.threads
    .filter((t) => !t.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((t) => ({
      ...base,
      kind: 'thread' as const,
      id: t.id,
      name: t.title,
      project: t.projectId,
      detail: host.projects.find((p) => p.id === t.projectId)?.name,
    }))
  if (tool) return threads
  return [
    ...host.bots.map((b) => ({
      ...base,
      kind: 'bot' as const,
      id: b.id,
      name: b.name,
      available: base.available && !b.paused,
    })),
    ...host.projects.map((p) => ({ ...base, kind: 'project' as const, id: p.id, name: p.name })),
    ...threads,
  ]
}

/** During a cold launch, connection state precedes the first verified directory.
 * Never force the user to wait for a login, approval or a missing pairing. */
export function awaitingDirectory(ready: boolean, hosts: Host[]) {
  if (!ready) return true
  if (hosts.some((h) => h.status === 'connecting' || (h.status === 'online' && h.directoryReady === false)))
    return true
  return !hosts.some((h) => h.status === 'online') && hosts.some((h) => h.status === 'offline')
}

function workspaceDestination(host: Host, bookmark?: Place): Destination | undefined {
  const current = workspaces([host], bookmark)
  if (!current || current.missing) return
  return {
    key: host.key,
    environment: host.environmentId,
    peer: host.hostKeyId,
    device: host.label || host.machine,
    id: current.at.id,
    kind: 'workspace',
    workspace: place(host, current.at.kind, current.at.id),
    name: current.group?.name || '',
    available: current.ready,
  }
}

const rowKey = (d: Destination) =>
  JSON.stringify([d.key, d.environment, d.peer, d.kind, d.id, d.project, d.name, d.workspace?.kind])

/** A reconnect may re-enable the original choice. A renamed, moved or replaced
 * target must never inherit a previous choice or its grant. */
export function refreshDestinations(hosts: Host[], request: Dispatch): Destination[] {
  const available = new Set<string>()
  const original = new Map(request.matches.map((d) => [d.key, d]))
  for (const h of hosts) {
    const first = original.get(h.key)
    if (!first || first.environment !== h.environmentId || first.peer !== h.hostKeyId) continue
    if (first.kind === 'workspace') {
      const current = first.workspace && workspaceDestination(h, first.workspace)
      if (current?.available && !request.text && !request.tool) available.add(rowKey(current))
      continue
    }
    for (const item of options(h, request.tool, !request.text && !request.tool)) {
      if (item.available) available.add(rowKey(item))
    }
  }
  return request.matches.map((d) => ({ ...d, available: available.has(rowKey(d)) }))
}

const folded = (v: string) => v.trim().normalize('NFC').toLowerCase()

/** While the picker is visible, keep the original choices in place. Filtering
 * only changes visibility, never a destination, route grant, or prompt. */
export function visibleDestinations(destinations: Destination[], search: string) {
  const terms = folded(search).split(/\s+/).filter(Boolean)
  if (!terms.length) return destinations
  return destinations.filter((d) => {
    const label = folded([d.device, d.name, d.detail].filter(Boolean).join(' '))
    return terms.every((word) => label.includes(word))
  })
}

export function workspaceTarget(host: Host, id: string, tool: DesktopTool): Target {
  return {
    hostId: host.key,
    conversationId: id,
    phoneDock: tool,
    phoneEnvironment: host.environmentId,
    phonePeer: host.hostKeyId,
  }
}

export function resolveWorkspace(hosts: Host[], to: Destination, tool: DesktopTool): Target | undefined {
  const host = hosts.find(
    (h) => h.key === to.key && h.environmentId === to.environment && h.hostKeyId === to.peer,
  )
  if (
    !host ||
    !options(host, tool).some(
      (t) => t.available && t.id === to.id && t.project === to.project && t.name === to.name,
    )
  )
    return
  return workspaceTarget(host, to.id, tool)
}

/** Opening a project selects its existing workspace. It never invokes create/send
 * or the compose shortcut. Check identity again after any destination picker. */
export function resolveOpening(
  hosts: Host[],
  to: Destination,
): { at: Place; route?: never } | { route: Target; at?: never } | undefined {
  if (!to.available) return
  const h = hosts.find((h) => h.key === to.key && h.environmentId === to.environment && h.hostKeyId === to.peer)
  if (to.kind === 'workspace') {
    const current = h && to.workspace && workspaceDestination(h, to.workspace)
    if (current?.available && current.workspace && rowKey(to) === rowKey(current))
      return { at: current.workspace }
    return
  }
  if (
    !h ||
    !options(h, undefined, true).some(
      (d) =>
        d.available && d.id === to.id && d.name === to.name && d.kind === to.kind && d.project === to.project,
    )
  )
    return
  if (to.kind === 'project') return { at: place(h, 'project', to.id) }
  return {
    route: {
      hostId: h.key,
      phoneEnvironment: h.environmentId,
      phonePeer: h.hostKeyId,
      ...(to.kind === 'thread' ? { conversationId: to.id } : { phoneBotId: to.id }),
    },
  }
}

/** The planner has already read the entire request. Match only exact, user-supplied
 * names locally. The model never sees the computer directory, ids or terminal input. */
export function decideComputer(
  hosts: Host[],
  goal: ComputerGoal,
  displayed: Host[] = hosts,
  saved?: Place,
): Dispatch | undefined {
  if (!goal || goal.tool !== 'computer' || typeof goal.prompt !== 'string' || !goal.prompt.trim()) return
  const { prompt, machine = '', target = '', entity = '', objective = '', delivery = '' } = goal
  if (
    ![machine, target, entity, objective, delivery].every((s) => typeof s === 'string') ||
    !['', 'bot', 'thread', 'project'].includes(entity) ||
    !['', 'open', 'terminal', 'files', 'diff', 'inspect', 'request'].includes(delivery)
  )
    return
  const tool = delivery === 'terminal' || delivery === 'diff' || delivery === 'files' ? delivery : undefined
  const text = tool || delivery === 'open' ? '' : prompt.trim()
  const empty: Dispatch = { matches: [], direct: false, text, tool }
  const q = folded(prompt)
  if (!q.includes(folded(machine)) || !q.includes(folded(target))) return empty
  // The UI may disambiguate two machines with the same name. Accept the exact
  // displayed alias as well, without using that alias as a routing credential.
  const labels = new Map(displayed.map((h) => [h.key, h.label]))
  const peers = hosts.filter(
    (h) =>
      !machine ||
      [h.label, h.machine, labels.get(h.key) || ''].some((name) => folded(name) === folded(machine)),
  )
  // "Open my computer" resumes the Computer tab. With no saved choice, offer
  // at most one workspace per device. This path never opens a shell or sends.
  if (delivery === 'open' && !target && !entity && !objective.trim()) {
    const previous = saved && hostFor(peers, saved)
    if (saved && !previous && !machine) return empty
    const choices = !machine && previous ? [previous] : peers
    const matches: Destination[] = []
    for (const h of choices) {
      const dest = workspaceDestination(h, h === previous ? saved : undefined)
      if (dest) matches.push({ ...dest, device: labels.get(h.key) || dest.device })
    }
    return { text: '', matches, direct: choices.length === 1 && !!matches[0]?.available }
  }
  // For an unnamed desktop tool put the last verified workspace first.
  // A folder with several chats still needs a choice. Never promote a
  // send/approval, another machine, or a namesake to a direct action.
  if (tool && saved?.peer && !target && !entity && !objective.trim() && !machine) {
    const previous = workspaces(peers, saved)
    const host = previous?.host
    if (host && previous.ready && previous.chats.length && host.hostKeyId === saved.peer) {
      const choices = new Map(options(host, tool).map((t) => [t.id, t]))
      const current = agentSessions(host, previous.chats).flatMap(({ thread }) => {
        const dest = choices.get(thread.id)
        return dest ? [{ ...dest, current: true, device: labels.get(host.key) || dest.device }] : []
      })
      const group = new Set(current.map((d) => d.id))
      const rest = peers.flatMap((h) =>
        options({ ...h, label: labels.get(h.key) || h.label }, tool).filter(
          (t) => h !== host || !group.has(t.id),
        ),
      )
      return {
        matches: [...current, ...rest],
        text: '',
        tool,
        direct: saved.kind === 'project' && current.length === 1 && rest.length === 0 && current[0].available,
      }
    }
  }
  const matches: Destination[] = []
  for (const host of peers) {
    const label = labels.get(host.key)
    const all = options(label ? { ...host, label } : host, tool, delivery === 'open')
    if (tool && (entity === 'project' || entity === 'bot')) {
      if (entity === 'bot') {
        const ids = host.bots
          .filter((b) => !!target && folded(b.name) === folded(target) && !b.paused)
          .map((b) => b.homeConversationId)
        matches.push(...all.filter((t) => ids.includes(t.id)))
      } else {
        const projects = host.projects.filter((p) => !target || folded(p.name) === folded(target))
        matches.push(...all.filter((t) => projects.some((p) => t.project === p.id)))
      }
    } else if (tool && !entity && target) {
      const ids = new Set(host.projects.filter((p) => folded(p.name) === folded(target)).map((p) => p.id))
      matches.push(
        ...all.filter((t) => folded(t.name) === folded(target) || (!!t.project && ids.has(t.project))),
      )
    } else {
      matches.push(
        ...all.filter((t) => (!entity || entity === t.kind) && (!target || folded(t.name) === folded(target))),
      )
    }
  }
  // Never let a generated or shortened objective replace conditions in the user's
  // words. The remote Agent receives the complete original text, and only under
  // the computer's existing grant. Unknown or mutating requests stay in review.
  const explicit = !!target.trim() && !!entity && (!machine || peers.length === 1)
  const inspect = delivery === 'inspect' && !!objective.trim() && prompt.includes(objective)
  const direct =
    matches.length === 1 && matches[0].available && explicit && (!!tool || delivery === 'open' || inspect)
  return { text, matches, direct, tool }
}

/** Changed means the message did not go out, even if a new chat was already created. */
export function dispatchOutcome(error: unknown): 'changed' | 'failed' | 'unknown' {
  if (!(error instanceof Error)) return 'unknown'
  if (error.message === 'EXECUTION_FAILED') return 'failed'
  return ['SOURCE_CHANGED', 'DESTINATION_CHANGED', 'UNAVAILABLE', 'NOT_READY', 'NO_AGENT', 'NOT_SENT', 'REJECTED']
    .includes(error.message) ? 'changed' : 'unknown'
}

/** No fallback to a different computer or offline queue. Recheck after each async boundary. */
export async function dispatchComputer(
  api: Pick<Mobile, 'snapshot' | 'open' | 'create' | 'send' | 'agents' | 'botChat'>,
  to: Destination,
  text: string,
  isCurrent: () => boolean = () => true,
) {
  function check() {
    if (!isCurrent()) throw Error('SOURCE_CHANGED')
    const h = api
      .snapshot()
      .hosts.find(
        (host) => host.key === to.key && host.environmentId === to.environment && host.hostKeyId === to.peer,
      )
    if (
      !h ||
      !options(h).some(
        (d) =>
          d.available && d.id === to.id && d.kind === to.kind && d.name === to.name && d.project === to.project,
      )
    )
      throw Error('DESTINATION_CHANGED')
    return h
  }
  let id = to.id
  function ready() {
    const h = check()
    const chat = h.chats[id]
    if (
      !chat ||
      chat.archived ||
      chat.runId ||
      h.pending.some((p) => p.conversationId === id) ||
      h.drafts[id]?.trim() ||
      h.uploads[id]?.length
    )
      throw Error('NOT_READY')
  }
  let writing = false
  let received: boolean | undefined
  try {
    if (!text.trim() || !to.available || to.kind === 'workspace') throw Error('UNAVAILABLE')
    check()
    if (to.kind === 'project') {
      const agents = await api.agents(to.key, to.id)
      check()
      const agent = agents.find((a) => a.id === 'builtin' && !a.unavailable)
      if (!agent) throw Error('NO_AGENT')
      id = await api.create(to.key, { projectId: to.id, agentId: agent.id }, check)
    } else if (to.kind === 'bot') id = await api.botChat(to.key, to.id, undefined, check)
    check()
    await api.open(to.key, id)
    ready()
    await api.send(to.key, id, text.trim(), [], undefined, undefined, undefined, {
      beforeWrite() {
        ready()
        writing = true
      },
      received(success) {
        if (writing) received = success
      },
    })
  } catch (error) {
    if (errorCode(error) === 'REJECTED' || (error instanceof Error && error.message === 'REJECTED'))
      throw Error('REJECTED')
    if (writing) throw Error('UNKNOWN')
    if (!isCurrent()) throw Error('SOURCE_CHANGED')
    if (dispatchOutcome(error) === 'changed') throw error
    throw Error('NOT_SENT')
  }
  // Losing focus after the RPC cannot undo a matched receipt. The caller
  // reports it to the original turn and separately guards UI navigation.
  if (received === false) throw Error('EXECUTION_FAILED')
  if (received !== true) throw Error('UNKNOWN')
  return { hostId: to.key, conversationId: id, phoneEnvironment: to.environment, phonePeer: to.peer }
}
