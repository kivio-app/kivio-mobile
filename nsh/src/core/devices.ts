import type { Host, State } from './types'

/** Route IDs are opaque authorization handles. Never derive one from a resource ID. */
export const routesOf = (state: State) => state.routes ?? state.hosts
export const routeFor = (state: State, key: string) =>
  state.hosts.find((h) => h.key === key) ?? state.routes?.find((h) => h.key === key)

export function resourceKey(host: Host, type: string, id: string) {
  // A pre-upgrade route has no authenticated identity until the first reconnect.
  return JSON.stringify([host.hostKeyId ? host.environmentId : [host.environmentId, host.key], type, id])
}

export function sameDevice(a: Host, b: Host) {
  return (
    a.key === b.key ||
    (!!a.hostKeyId &&
      a.hostKeyId === b.hostKeyId &&
      a.environmentId === b.environmentId &&
      a.status !== 'mismatch' &&
      b.status !== 'mismatch')
  )
}

function rank(h: Host) {
  if (h.status === 'online') return h.directoryReady === false ? 4 : 5
  if (h.lastSync) return 3
  return h.status === 'connecting' ? 2 : 1
}

export function devices(routes: Host[], previous: Host[] = []) {
  if (routes.length < 2) return routes
  const selected = new Map<string, Host>()
  const active = new Set(previous.map((h) => h.key))
  for (const h of routes) {
    const id =
      h.hostKeyId && h.status !== 'mismatch'
        ? JSON.stringify([h.environmentId, h.hostKeyId])
        : JSON.stringify([h.key])
    const old = selected.get(id)
    if (
      !old ||
      rank(h) > rank(old) ||
      (rank(h) === rank(old) &&
        (active.has(h.key) || (!active.has(old.key) && h.kind === 'link' && old.kind !== 'link')))
    )
      selected.set(id, h)
  }
  return selected.size === routes.length ? routes : [...selected.values()]
}
