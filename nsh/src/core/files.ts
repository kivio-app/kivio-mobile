import type { FileLocation, FileResult } from './types'
import type { RPC } from './journal'
import { check, errorCode, object, rows } from './decode'

async function list(rpc: RPC, { workdir, conversationId, path, search }: FileLocation) {
  const scope = { workdir, conversationId }
  const response = object(
    await (search
      ? rpc('dock_fs_search', { ...scope, query: search, maxResults: 300 })
      : rpc('dock_fs_list', { ...scope, path, maxResults: 1000 })),
  )
  const entries = rows(response.entries).map((r) => {
    check(typeof r.path === 'string' && (r.kind === 'file' || r.kind === 'dir'))
    return { path: r.path, title: r.path.slice(r.path.lastIndexOf('/') + 1), dir: r.kind === 'dir' }
  })
  if (!search) entries.sort((a, b) => Number(b.dir) - Number(a.dir))
  return { more: !!(response.hasMore || response.truncated), entries }
}

// The socket supplies invalidations only. Always obtain content and authority
// from the original route's RPC, including when a previously live watch is lost.
export function observeFiles(
  rpc: RPC,
  location: FileLocation,
  show: (result: FileResult) => void,
  id: number,
  track: boolean,
  control?: (enabled: boolean) => void,
) {
  let previous: FileResult['data']
  let retry = false
  let stopped = false
  let ready = false
  let reading = false
  let dirty = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let scheduled: ReturnType<typeof setTimeout> | undefined

  function detach() {
    clearTimeout(timeout)
    control?.(false)
    control = undefined
  }

  function stop() {
    stopped = true
    clearTimeout(scheduled)
    detach()
  }

  function schedule(delay: number) {
    if (reading) dirty = true
    else scheduled ??= setTimeout(read, delay)
  }

  async function read() {
    scheduled = undefined
    reading = true
    dirty = false
    let data
    try {
      data = await list(rpc, location)
    } catch (error) {
      reading = false
      if (stopped) return
      if (!retry && errorCode(error) === 'NETWORK') {
        retry = true
        return schedule(1200)
      }
      stop()
      return show({ error })
    }
    reading = false
    retry = false
    if (stopped) return
    const old = previous
    if (
      !old ||
      old.more !== data.more ||
      old.entries.length !== data.entries.length ||
      data.entries.some((e, i) => old.entries[i].path !== e.path || old.entries[i].dir !== e.dir)
    ) {
      previous = data
      show({ data })
    }
    if (stopped) return
    if (dirty) schedule(350)
    else if (track && !control) schedule(30_000)
  }

  function receive(watchId: unknown, state: unknown) {
    if (stopped || !control || id !== watchId) return
    if (state === 'ready' && !ready) {
      clearTimeout(timeout)
      ready = true
      schedule(350)
    } else if (state === 'changed' && ready) schedule(350)
    else {
      detach()
      schedule(ready ? 350 : 30_000)
    }
  }

  if (control) {
    timeout = setTimeout(() => receive(id, 'unavailable'), 6000)
    control(true)
  }
  void read()
  return { receive, stop }
}
