import {libraryReads} from './libraryRemote'
import { deviceIdentityKey, devices, sameDevice } from './devices'
import type { Catalog, Transport, Host as Registration } from '../../modules/kivio-transport'
import { check, errorCode, id, integer, object, record, rows, str, time, unique } from './decode'
import type { Mobile, State, Task, Upload } from './types'
import { pendingRows, sameRequest } from './chat'
import { isPlain, messageReceipt } from './journal'
import { Session } from './session'
import * as work from './work'
import { desktopEffort } from './modelEffort'
import * as team from './collaboration'

const readDevelopment = new Set([
  'dock_capabilities',
  'dock_resolve_cwd',
  'dock_project_repositories',
  'dock_project_icon',
  'dock_fs_list',
  'dock_fs_search',
  'dock_fs_read',
  'dock_fs_page',
  'dock_git_status',
  'dock_git_snapshot',
  'dock_git_diff',
  'dock_git_log',
  'dock_git_commit_diff',
  'dock_git_branches',
  'dock_git_diff_stat',
  'dock_project_preview',
  'chat_get_turn_diff',
  'dock_terminal_read',
])
const transient = new Set(['dock_terminal_write', 'dock_terminal_resize'])
const terminal = new Set(['dock_terminal_create', 'dock_terminal_close'])
const ignored = () => {}
function validCatalog(catalog: Catalog) {
  unique(catalog.hosts)
  for (const h of catalog.hosts) {
    id(h.id)
    id(h.environmentId)
    id(h.label)
    check(h.kind === 'link' || h.kind === 'direct')
    check((h.kind === 'direct' && !h.learned) || catalog.account)
  }
  return catalog
}

// Match Desktop Kivio's `normalize_pasted_image_mime` allowlist so SVG / AVIF / exotic
// `image/*` files route to `chat_save_pasted_attachment` instead of being rejected.
const SUPPORTED_PASTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
])

export function isSupportedPastedImageMime(mimeType: string): boolean {
  return SUPPORTED_PASTED_IMAGE_MIMES.has(mimeType.trim().toLowerCase())
}

export function createMobile(native: Transport, uuid: () => string, stage: number): Mobile {
  let state: State = { ready: false, hosts: [], account: null, ignoredCount: 0 }
  let epoch = 0
  let foreground = true
  let connected = true
  let network: string | undefined
  let detach: (() => void) | undefined
  let detachLinkEvents: (() => void) | undefined
  let sseDesired = false
  let sseConnected = false
  let sseUnsupported = false
  let sseDebounceTimer: ReturnType<typeof setTimeout> | undefined
  let pendingFollowUpSync = false
  let lastDirectorySyncAt: number | undefined
  let inFlightCloudRefresh: { epoch: number; resetIgnored: boolean; promise: Promise<void> } | undefined
  let discovering: { epoch: number; work: Promise<void> } | undefined
  let discoveryTimer: ReturnType<typeof setTimeout> | undefined
  let discoveryIntervalMs = 0
  const hosts = new Map<string, Session>()
  const closing = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  const preferredByDevice = new Map<string, string>()
  const flapCooldownUntilByRoute = new Map<string, number>()
  const wasOnlineByRoute = new Map<string, boolean>()
  const lastPresenceByEnv = new Map<string, 'online' | 'offline'>()
  const revocationRefreshAt = new Map<string, number>()
  let primaryRouteKeys = new Set<string>()
  const ROUTE_FLAP_COOLDOWN_MS = 60_000
  const DIRECTORY_RESUME_DEBOUNCE_MS = 5_000
  const DIRECTORY_POLL_EMPTY_MS = 10_000
  const DIRECTORY_POLL_IDLE_MS = 30_000
  const DIRECTORY_POLL_SSE_MS = 120_000
  const SSE_COALESCE_MS = 200
  const REVOCATION_REFRESH_COOLDOWN_MS = 10_000
  const isCloudManaged = (s: Session) => s.state.kind === 'link' || s.state.learned === true

  function clearDiscoveryTimer() {
    if (discoveryTimer !== undefined) {
      clearTimeout(discoveryTimer)
      discoveryTimer = undefined
      discoveryIntervalMs = 0
    }
  }

  function clearSseDebounceTimer() {
    if (sseDebounceTimer !== undefined) {
      clearTimeout(sseDebounceTimer)
      sseDebounceTimer = undefined
    }
  }

  function shouldWatchLinkEvents() {
    return Boolean(detach && foreground && connected && state.account && state.error !== 'LOGIN')
  }

  function syncLinkEventsWatcher(forceDisable = false) {
    const shouldWatch = !forceDisable && shouldWatchLinkEvents()
    if (shouldWatch === sseDesired) return
    sseDesired = shouldWatch
    if (!shouldWatch) {
      sseConnected = false
      clearSseDebounceTimer()
      pendingFollowUpSync = false
    }
    void native.setLinkEventsActive?.(shouldWatch)?.catch(ignored)
  }

  function scheduleSseRefresh() {
    if (!detach || !foreground || !connected || !state.account || state.error === 'LOGIN') return
    if (sseDebounceTimer !== undefined) return
    const currentEpoch = epoch
    sseDebounceTimer = setTimeout(() => {
      sseDebounceTimer = undefined
      if (
        currentEpoch !== epoch ||
        !detach ||
        !foreground ||
        !connected ||
        !state.account ||
        state.error === 'LOGIN'
      ) {
        return
      }
      if (inFlightCloudRefresh && inFlightCloudRefresh.epoch === currentEpoch) {
        pendingFollowUpSync = true
        return
      }
      void syncCloudDirectory(currentEpoch, { force: true }).catch(ignored)
    }, SSE_COALESCE_MS)
  }

  function scheduleDiscovery() {
    syncLinkEventsWatcher()
    if (!detach || !foreground || !connected || !state.account || state.error === 'LOGIN') {
      clearDiscoveryTimer()
      return
    }
    const desired = sseConnected
      ? DIRECTORY_POLL_SSE_MS
      : hosts.size === 0
        ? DIRECTORY_POLL_EMPTY_MS
        : DIRECTORY_POLL_IDLE_MS
    if (discoveryTimer !== undefined && discoveryIntervalMs === desired) return
    clearDiscoveryTimer()
    discoveryIntervalMs = desired
    discoveryTimer = setTimeout(() => {
      discoveryTimer = undefined
      discoveryIntervalMs = 0
      if (!detach || !foreground || !connected || !state.account || state.error === 'LOGIN') return
      const currentEpoch = epoch
      void syncCloudDirectory(currentEpoch, { force: true })
        .catch(ignored)
        .finally(() => {
          scheduleDiscovery()
        })
    }, desired)
  }

  function update(patch: Partial<State> = {}) {
    const now = Date.now()
    const routes = Array.from(hosts.values(), (s) => s.view())
    for (const r of routes) {
      const prevOnline = wasOnlineByRoute.get(r.key) === true
      const nowOnline = r.status === 'online'
      wasOnlineByRoute.set(r.key, nowOnline)
      if (
        prevOnline &&
        !nowOnline &&
        routes.some((peer) => peer.key !== r.key && sameDevice(r, peer) && peer.status === 'online')
      ) {
        flapCooldownUntilByRoute.set(r.key, now + ROUTE_FLAP_COOLDOWN_MS)
      }
    }
    const nextHosts = devices(routes, state.hosts, {
      preferredByDevice,
      flapCooldownUntilByRoute,
      now,
    })
    const nextPrimaryKeys = new Set(nextHosts.map((h) => h.key))
    const promoted = [...nextPrimaryKeys].filter((k) => !primaryRouteKeys.has(k))
    primaryRouteKeys = nextPrimaryKeys
    state = { ...state, ...patch, routes, hosts: nextHosts }
    scheduleDiscovery()
    for (const listener of listeners) listener()
    for (const k of promoted) hosts.get(k)?.onPromotedToPrimary()
  }
  function session(key: string) {
    const current = hosts.get(key)
    check(current, 'REVOKED')
    return current
  }
  function task(key: string, t: Task) {
    const s = session(key)
    check(!t.ownerKey || t.ownerKey === key, 'STALE')
    check(
      s.state.tasks.some((r) => r.id === t.id && r.kind === t.kind),
      'STALE',
    )
    return s
  }
  function retire(s: Session, clear: boolean) {
    const barrier = s.close(clear, closing.get(s.key))
    closing.set(s.key, barrier)
    const release = () => {
      if (closing.get(s.key) === barrier) closing.delete(s.key)
    }
    void barrier.then(release, release)
    return barrier
  }
  async function drop(key: string) {
    const s = hosts.get(key)
    if (!s) return
    const devKey = deviceIdentityKey(s.state)
    if (preferredByDevice.get(devKey) === key) preferredByDevice.delete(devKey)
    for (const [k, v] of preferredByDevice) if (v === key) preferredByDevice.delete(k)
    flapCooldownUntilByRoute.delete(key)
    wasOnlineByRoute.delete(key)
    primaryRouteKeys.delete(key)
    hosts.delete(key)
    update()
    await retire(s, true)
  }
  function attach(r: Registration) {
    const s: Session = new Session(
      r,
      native,
      uuid,
      update,
      () => {
        if (hosts.get(r.id) !== s) return
        const cloud = r.kind === 'link' || r.learned === true
        const env = r.environmentId
        const siblingKeys = cloud
          ? [...hosts.values()]
              .filter((peer) => peer !== s && isCloudManaged(peer) && peer.state.environmentId === env)
              .map((peer) => peer.key)
          : []
        void Promise.all([drop(r.id), ...siblingKeys.map((k) => drop(k))])
          .then(() => {
            if (!cloud || !state.account || !foreground || !connected) return
            const now = Date.now()
            const last = revocationRefreshAt.get(env) ?? 0
            if (now - last < REVOCATION_REFRESH_COOLDOWN_MS) return
            revocationRefreshAt.set(env, now)
            const currentEpoch = epoch
            void syncCloudDirectory(currentEpoch, { force: true }).catch(ignored)
          })
          .catch(() => update({ error: '无法清除旧数据' }))
      },
      (pin) =>
        ![...hosts.values()].some(
          (peer) =>
            peer !== s &&
            peer.state.environmentId === r.environmentId &&
            !!peer.state.hostKeyId &&
            peer.state.hostKeyId !== pin &&
            peer.state.status !== 'mismatch',
        ),
      (job) =>
        [...hosts.values()].some((peer) => peer !== s && sameDevice(s.state, peer.state) && peer.blocks(job)),
      () =>
        primaryRouteKeys.size === 0 ||
        primaryRouteKeys.has(r.id) ||
        ![...hosts.values()].some(
          (peer) => peer !== s && sameDevice(s.state, peer.state) && peer.state.status === 'online',
        ),
    )
    hosts.set(r.id, s)
    if (!foreground || !connected) s.setActive(foreground, connected)
    const previous = closing.get(r.id)
    // Keep one on-disk writer even if React remounts before an old RPC settles.
    void (previous ? previous.then(() => s.start()) : s.start()).catch(() =>
      update({ error: '旧授权分区仍在清理，请重新连接' }),
    )
  }
  function sameAccount(next: Catalog['account']) {
    const current = state.account
    return current?.relay === next?.relay && (
      current?.userId && next?.userId ? current.userId === next.userId : current?.email === next?.email
    )
  }
  async function apply(c: Catalog, refresh: boolean, source: 'local' | 'checking' | 'cloud') {
    const fromCloudRefresh = source === 'cloud'
    const accountChanged = !sameAccount(c.account)
    if (accountChanged) {
      lastPresenceByEnv.clear()
      revocationRefreshAt.clear()
      if (!fromCloudRefresh) lastDirectorySyncAt = undefined
      sseConnected = false
      sseUnsupported = false
      clearSseDebounceTimer()
      pendingFollowUpSync = false
    }
    const nextPresenceByEnv = new Map<string, 'online' | 'offline'>()
    for (const r of c.hosts) {
      if ((r.kind === 'link' || r.learned === true) && (r.presence === 'online' || r.presence === 'offline')) {
        if (!nextPresenceByEnv.has(r.environmentId) || r.presence === 'online') {
          nextPresenceByEnv.set(r.environmentId, r.presence)
        }
      }
    }
    const wokenEnvs = new Set<string>()
    if (fromCloudRefresh) {
      for (const [env, nextPresence] of nextPresenceByEnv) {
        if (nextPresence === 'online' && lastPresenceByEnv.get(env) === 'offline') {
          wokenEnvs.add(env)
        }
      }
    }
    for (const [env, nextPresence] of nextPresenceByEnv) {
      lastPresenceByEnv.set(env, nextPresence)
    }
    for (const env of [...lastPresenceByEnv.keys()]) {
      if (
        !nextPresenceByEnv.has(env) &&
        !c.hosts.some((h) => h.environmentId === env && (h.kind === 'link' || h.learned === true))
      ) {
        lastPresenceByEnv.delete(env)
      }
    }
    const stale = [...hosts.values()].filter(
      (s) =>
        (isCloudManaged(s) && accountChanged) ||
        !c.hosts.some(
          (h) =>
            h.id === s.key &&
            h.environmentId === s.state.environmentId &&
            h.kind === s.state.kind &&
            Boolean(h.learned) === Boolean(s.state.learned) &&
            h.subjectId === s.subjectId,
        ),
    )
    const cleared = stale.map((s) => drop(s.key))
    for (const r of c.hosts) {
      const s = hosts.get(r.id)
      if (!s) {
        attach(r)
        if (fromCloudRefresh && c.account && (r.kind === 'link' || r.learned === true)) {
          hosts.get(r.id)?.clearLoginRestrictionAndConnect()
        }
      } else {
        if (r.kind === 'direct') s.updateAddress(r.lanAddress)
        else if (fromCloudRefresh) s.updateRelay(r)
        if (r.label !== s.state.label) s.updateLabel(r.label)
        if (r.presence !== s.state.presence) s.updatePresence(r.presence)
        if (r.tlsFingerprint !== s.state.tlsFingerprint) s.updateTlsFingerprint(r.tlsFingerprint)
        if (fromCloudRefresh && c.account && isCloudManaged(s)) {
          s.clearLoginRestrictionAndConnect()
          if (wokenEnvs.has(r.environmentId)) s.wakeIfOffline()
        } else if (refresh) {
          if (s.state.status === 'online') {
            void s.resync()
            void s.tasks().catch(ignored)
            void s.inbox().catch(ignored)
          } else if (s.state.status !== 'connecting') void s.connect()
        }
      }
    }
    const ignoredCount =
      typeof c.ignoredCount === 'number'
        ? c.ignoredCount
        : c.account && !accountChanged
          ? (state.ignoredCount ?? 0)
          : 0
    let linkDirectory: State['linkDirectory']
    if (c.account) {
      if (!connected) linkDirectory = 'offline'
      else if (fromCloudRefresh) linkDirectory = 'ready'
      else if (source === 'checking' && foreground) linkDirectory = 'checking'
      else if (!accountChanged) linkDirectory = state.linkDirectory
    }
    update({
      account: c.account, ignoredCount, ready: true, linkDirectory,
      error: linkDirectory === 'failed' ? state.error : undefined,
    })
    await Promise.all(cleared)
  }
  function directoryFailure(error: unknown) {
    const code = errorCode(error) ?? 'NETWORK'
    if (code === 'LOGIN') {
      for (const s of hosts.values()) if (isCloudManaged(s)) s.lock()
    }
    update({
      ready: true,
      linkDirectory: state.account ? (connected ? 'failed' : 'offline') : undefined,
      error: code,
    })
  }
  async function syncCloudDirectory(
    currentEpoch: number,
    options?: { force?: boolean; resetIgnored?: boolean },
  ) {
    const force = options?.force ?? false
    const resetIgnored = options?.resetIgnored ?? false
    if (currentEpoch !== epoch) return
    if (!force && (!foreground || !connected)) return
    if (
      inFlightCloudRefresh &&
      inFlightCloudRefresh.epoch === currentEpoch &&
      (!resetIgnored || inFlightCloudRefresh.resetIgnored)
    ) {
      return inFlightCloudRefresh.promise
    }
    const prior = inFlightCloudRefresh && inFlightCloudRefresh.epoch === currentEpoch
      ? inFlightCloudRefresh.promise
      : undefined
    const run = (async () => {
      if (prior) {
        await prior.catch(ignored)
        if (currentEpoch !== epoch) return
      }
      if (connected && state.account && state.linkDirectory !== 'checking') update({ linkDirectory: 'checking' })
      const cloud = validCatalog(await native.refreshLink(resetIgnored))
      if (currentEpoch !== epoch) return
      lastDirectorySyncAt = Date.now()
      await apply(cloud, false, 'cloud')
    })()
    const entry = { epoch: currentEpoch, resetIgnored, promise: run }
    inFlightCloudRefresh = entry
    try {
      await run
    } catch (error) {
      if (currentEpoch !== epoch) return
      directoryFailure(error)
      throw error
    } finally {
      if (inFlightCloudRefresh === entry) inFlightCloudRefresh = undefined
      if (
        pendingFollowUpSync &&
        currentEpoch === epoch &&
        detach &&
        foreground &&
        connected &&
        state.account &&
        state.error !== 'LOGIN'
      ) {
        pendingFollowUpSync = false
        void syncCloudDirectory(currentEpoch, { force: true }).catch(ignored)
      }
    }
  }
  type RefreshOptions = { forceCloud?: boolean; resetIgnored?: boolean; localOnly?: boolean; join?: boolean }
  function refresh(refreshSessions = true, options?: RefreshOptions) {
    // The Computer tab can mount while the first local catalog is still loading.
    // Reuse that whole lookup, in addition to coalescing cloud calls below.
    if (options?.join && discovering?.epoch === epoch) return discovering.work
    const current = epoch
    const work = syncDirectory(refreshSessions, options).finally(() => {
      if (discovering?.work === work) discovering = undefined
    })
    if (!options?.localOnly) discovering = { epoch: current, work }
    return work
  }
  async function syncDirectory(
    refreshSessions = true,
    options?: RefreshOptions,
  ) {
    let currentEpoch = epoch
    const forceCloud = options?.forceCloud ?? refreshSessions
    const resetIgnored = options?.resetIgnored ?? false
    try {
      const local = validCatalog(await native.catalog())
      if (currentEpoch !== epoch) return
      // Signing into a different Link account can replace the catalog without
      // a logout. Don't coalesce with, or publish, the previous account's call.
      if (state.account && !sameAccount(local.account)) {
        currentEpoch = ++epoch
        inFlightCloudRefresh = undefined
      }
      await apply(local, refreshSessions, options?.localOnly ? 'local' : 'checking')
      if (options?.localOnly || !local.account || currentEpoch !== epoch) return
    } catch (error) {
      if (currentEpoch !== epoch) return
      directoryFailure(error)
      throw error
    }
    await syncCloudDirectory(currentEpoch, { force: forceCloud, resetIgnored })
  }
  const uploadAttachments = async (
    s: Session,
    rpc: ReturnType<Session['request']>,
    uploads: Upload[],
    onUploaded?: (count: number) => void,
  ): Promise<string[]> => {
    const attachments: string[] = []
    for (const file of uploads) {
      check(
        stage >= 2 &&
          s.state.capabilities.attachmentUploads === true &&
          file.base64.length > 0 &&
          file.base64.length + file.name.length * 4 + 4096 <= 16 * 1024 * 1024,
        'INVALID',
      )
      const args = { name: file.name, dataBase64: file.base64 }
      const uploaded = object(
        isSupportedPastedImageMime(file.mimeType)
          ? await rpc('chat_save_pasted_image', { ...args, mimeType: file.mimeType }, uuid())
          : await rpc('chat_save_pasted_attachment', args, uuid()),
      )
      check(uploaded.success === true, 'REJECTED')
      attachments.push(id(uploaded.path))
      onUploaded?.(attachments.length)
    }
    return attachments
  }

  async function injectFollowUp(
    command: 'chat_steer_message' | 'chat_follow_up_message',
    key: string,
    cid: string,
    text: string,
    uploads: Upload[] = [],
    injectionId?: string,
  ) {
    const s = session(key)
    id(cid)
    check(text.trim() || uploads.length, 'INVALID')
    const { environmentId, hostKeyId, chats } = s.state
    const { runId, agentId } = chats[cid] ?? {}
    // The desktop RPC addresses a conversation, not a particular turn. Keep
    // queued entries bound to the original turn across every attachment I/O.
    const verifyTurn = () => check(
      runId && hosts.get(key) === s && s.state.environmentId === environmentId &&
      s.state.hostKeyId === hostKeyId && s.canInjectFollowUp(cid, runId, agentId),
      'FOLLOW_UP_TURN_CHANGED',
    )
    if (injectionId || uploads.length || runId) verifyTurn()
    if (s.state.status !== 'online' || !s.state.writable) return false
    const rpc = s.request(true)
    const attachments = uploads.length ? await uploadAttachments(s, rpc, uploads, verifyTurn) : []
    if (uploads.length) verifyTurn()
    const accepted = await rpc(command, {
      conversationId: cid,
      ...(command === 'chat_steer_message'
        ? { steerId: injectionId ? id(injectionId) : 'steer_' + uuid() }
        : { followUpId: injectionId ? id(injectionId) : 'fup_' + uuid() }),
      content: text,
      attachments,
    }, uuid())
    check(typeof accepted === 'boolean', 'UNKNOWN')
    if (accepted) void s.open(cid, undefined, true, false).catch(ignored)
    return accepted
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => state,
    async start() {
      if (detach) return
      detach = native.onEvent((e) => hosts.get(e.id)?.event(e))
      detachLinkEvents = native.onLinkDirectoryChanged?.((ev) => {
        const wasConnected = sseConnected
        if (ev?.unsupported) {
          sseUnsupported = true
          sseConnected = false
        } else if (ev?.type === 'disconnected') {
          sseConnected = false
        } else if (ev?.type === 'connected' || ev?.type === 'directory_changed') {
          sseUnsupported = false
          sseConnected = ev.connected !== false
        } else {
          sseConnected = Boolean(ev?.connected)
        }
        if (wasConnected !== sseConnected) scheduleDiscovery()
        if (ev?.type !== 'disconnected' && ev?.reason && ev.reason !== 'connected') {
          scheduleSseRefresh()
        }
      })
      await refresh(true, { forceCloud: false }).catch(ignored)
      scheduleDiscovery()
    },
    stop() {
      ++epoch
      inFlightCloudRefresh = undefined
      clearDiscoveryTimer()
      clearSseDebounceTimer()
      pendingFollowUpSync = false
      sseConnected = false
      sseUnsupported = false
      detachLinkEvents?.()
      detachLinkEvents = undefined
      detach?.()
      detach = undefined
      syncLinkEventsWatcher(true)
      for (const s of hosts.values()) void retire(s, false)
      hosts.clear()
      preferredByDevice.clear()
      flapCooldownUntilByRoute.clear()
      wasOnlineByRoute.clear()
      lastPresenceByEnv.clear()
      revocationRefreshAt.clear()
      primaryRouteKeys.clear()
      update({ ready: false, account: null, ignoredCount: 0, linkDirectory: undefined, error: undefined })
    },
    setActive(active, reachable = true, networkType) {
      const route = reachable && networkType && networkType !== 'unknown' && networkType !== 'none'
        ? networkType : undefined
      const changed = route && network && route !== network
      if (route || !reachable) network = route
      if (foreground === active && connected === reachable) {
        if (active && reachable && changed) hosts.forEach((s) => s.checkRoute())
        return
      }
      foreground = active
      connected = reachable
      hosts.forEach((s) => s.setActive(active, reachable))
      if (!reachable && state.account) update({ linkDirectory: 'offline' })
      scheduleDiscovery()
      // setActive already initiated exactly one attempt per eligible session.
      if (active && reachable && detach) void refresh(false, { forceCloud: false }).catch(ignored)
    },
    prepareBackground() {
      hosts.forEach((s) => s.flushPendingCache())
    },
    probe() {
      if (!foreground || !connected) return
      hosts.forEach((s) => s.checkRoute())
    },
    refresh: (options) => {
      if (options === 'discovery') return refresh(false, { forceCloud: false, join: true })
      if (options === 'local') return refresh(true, { localOnly: true })
      return refresh(true, { forceCloud: true, resetIgnored: options?.resetIgnored })
    },
    async refreshDirectory(options) {
      const force = options?.force ?? false
      const resetIgnored = options?.resetIgnored ?? false
      if (!detach || !foreground || !connected || !state.account) return
      // Re-arm native SSE on every foreground return (including short-background grace windows
      // where setActive(false) was skipped) if native paused/disconnected the stream.
      if (shouldWatchLinkEvents() && !sseConnected && !sseUnsupported) {
        sseDesired = true
        void native.setLinkEventsActive?.(true)?.catch(ignored)
      }
      if (
        !force &&
        !resetIgnored &&
        lastDirectorySyncAt !== undefined &&
        Date.now() - lastDirectorySyncAt < DIRECTORY_RESUME_DEBOUNCE_MS
      ) {
        return
      }
      await syncCloudDirectory(epoch, { force: true, resetIgnored })
    },
    loadAll: (key) => session(key).resync(true),
    selectRoute(key) {
      const next = session(key).view()
      check(next.hostKeyId && next.status === 'online' && next.directoryReady, 'OFFLINE')
      flapCooldownUntilByRoute.delete(key)
      preferredByDevice.set(deviceIdentityKey(next), key)
      // Change only the directory preference. Existing pages and operations keep their handles.
      state = { ...state, hosts: state.hosts.map((h) => (sameDevice(h, next) ? next : h)) }
      update()
    },
    retry: (key) => session(key).connect(),
    async logout() {
      ++epoch
      inFlightCloudRefresh = undefined
      clearDiscoveryTimer()
      clearSseDebounceTimer()
      pendingFollowUpSync = false
      sseConnected = false
      sseUnsupported = false
      state = { ...state, account: null, error: undefined, ignoredCount: 0, linkDirectory: undefined }
      syncLinkEventsWatcher(true)
      lastPresenceByEnv.clear()
      revocationRefreshAt.clear()
      const clear = [...hosts.values()].filter(isCloudManaged).map((s) => drop(s.key))
      update({ account: null, error: undefined, ignoredCount: 0, linkDirectory: undefined })
      await Promise.all([native.logout(), ...clear])
    },
    async remove(key, revoke) {
      const target = session(key)
      const currentEpoch = ++epoch
      inFlightCloudRefresh = undefined
      if (state.linkDirectory === 'checking') update({ linkDirectory: undefined })
      const env = target.state.environmentId
      const cloud = isCloudManaged(target)
      const toDrop = cloud
        ? [...hosts.values()]
            .filter((s) => s.key === key || (isCloudManaged(s) && s.state.environmentId === env))
            .map((s) => s.key)
        : [key]
      const clears = toDrop.map((k) => drop(k))
      const [confirmed] = await Promise.all([native.remove(key, revoke), ...clears])
      if (currentEpoch === epoch) {
        try {
          const local = validCatalog(await native.catalog())
          if (currentEpoch === epoch) await apply(local, false, 'local')
        } catch {
          // Best-effort catalog sync after removal
        }
      }
      return confirmed
    },
    prefetch(key, cid) {
      hosts.get(key)?.prefetch(cid)
    },
    setViewing(key, cid) {
      const target = hosts.get(key)
      if (!target) return
      if (cid !== null) {
        for (const peer of hosts.values()) {
          if (peer !== target && sameDevice(peer.state, target.state)) peer.setViewing(null)
        }
        target.setViewing(cid)
      } else {
        target.setViewing(null)
        for (const peer of hosts.values()) {
          if (peer !== target && sameDevice(peer.state, target.state)) peer.setViewing(null)
        }
      }
    },
    async open(key, cid, anchor) {
      await session(key).open(id(cid), anchor)
    },
    async older(key, cid) {
      await session(key).older(id(cid))
    },
    async draft(key, cid, text) {
      await session(key).journal.draft(cid, text)
    },
    async draftUploads(key, cid, uploads, expected) {
      await session(key).journal.draftUploads(cid, uploads, expected)
    },
    async cancel(key, deliveryId, restore) {
      await session(key).journal.cancel(deliveryId, restore)
    },
    async reconcile(key, commandId) {
      await session(key).reconcile(commandId)
    },
    canReleaseFollowUp(key, environmentId, cid) {
      const s = hosts.get(key)
      return !!s && s.state.environmentId === environmentId && s.canReleaseFollowUp(cid)
    },
    async send(key, cid, text, uploads = [], skillId, onUploaded, clientMessageId, handoff) {
      const s = session(key)
      check(text.trim() || uploads.length, 'INVALID')
      id(cid)
      const validClientMsgId =
        clientMessageId && /^msg_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id(clientMessageId))
          ? id(clientMessageId)
          : undefined
      const userMessageId = validClientMsgId ?? 'msg_' + uuid()
      const host = s.state
      if (host.status !== 'online') {
        check(!handoff, 'OFFLINE')
        check(
          stage >= 2 &&
            (host.status === 'offline' || host.status === 'connecting') &&
            !uploads.length &&
            !skillId &&
            isPlain(text),
          'OFFLINE',
        )
        return s.exclusive('send:' + cid, () => s.queue(cid, text, userMessageId))
      }
      return s.exclusive('send:' + cid, async () => {
        check(host.writable, 'DENIED')
        const context = s.ensureSendable(cid)
        const rpc = s.request(true)
        const draftVersion = s.journal.draftVersion(cid)
        const uploadVersion = s.journal.uploadVersion(cid, uploads)
        const attachments = await uploadAttachments(s, rpc, uploads, onUploaded)
        if (uploads.length) check(s.ensureSendable(cid) === context, 'STALE')
        const args = {
          conversationId: cid,
          content: text,
          attachments,
          userMessageId,
          activeSkillId: skillId,
        }
        try {
          if (isPlain(text)) {
            const result = await s.write({
              command: 'chat_send_message',
              args,
              conversationId: cid,
              text,
              draftVersion,
              uploadVersion,
            }, undefined, handoff?.beforeWrite)
            // write() verifies the exact userMessageId before committing the receipt.
            handoff?.received(object(result.value).success === true)
          } else {
            // Sensitive or signed inputs have no local retry path.
            handoff?.beforeWrite()
            const value = object(await rpc('chat_send_message', args, uuid()).catch(error => {
              // Same explicit rejection as a journalled message. A local
              // STALE or a lost reply does not tell us whether it arrived.
              if (handoff && errorCode(error) === 'STALE_RUN') throw new Error('REJECTED')
              throw error
            }))
            if (handoff) {
              messageReceipt(cid, userMessageId, value)
              handoff.received(value.success === true)
            } else check(value.success === true && object(value.conversation).id === cid, 'UNKNOWN')
            if (s.state.drafts[cid] === text && draftVersion === s.journal.draftVersion(cid))
              await s.journal.draft(cid, '')
            if (uploadVersion) await s.journal.draftUploads(cid, [], uploadVersion)
          }
        } finally {
          void s.open(cid, undefined, true, false).catch(ignored)
          void s.inbox().catch(ignored)
        }
      })
    },
    builtinAgents(key) {
      return hosts.get(key)?.builtinAgents() ?? []
    },
    async agents(key, projectId) {
      return session(key).agents(projectId)
    },
    async createWorkspace(key, kind, name) {
      return session(key).createWorkspace(kind, name)
    },
    async create(key, input, beforeWrite) {
      const s = session(key)
      const { projectId, setId, agentId, model, providerId, reasoning } = input
      check(
        !!projectId !== !!setId &&
          (projectId ? s.state.projects : s.state.sets).some((x) => x.id === (projectId ?? setId)),
        'STALE',
      )
      const target = 'new:' + JSON.stringify([projectId, setId])
      return s.exclusive(target, async () => {
        const remote = agentId !== 'builtin' && agentId !== 'chat'
        const args = { projectId, setId, ...(!remote ? { model, providerId } : {}) }
        const result = await s.write({ command: 'chat_create_conversation', args, conversationId: target }, undefined, beforeWrite)
        const cid = result.target
        const c = object(object(result.value).conversation)
        check(projectId ? c.project_id === projectId : c.set_id === setId, 'STALE')
        const current = record(c.agent_runtime) ? c.agent_runtime : {}
        const kind = remote ? 'external' : agentId
        if (remote || current.kind !== kind) {
          const agentRuntime = remote
            ? {
                kind,
                externalAgentId: id(agentId),
                externalModel: model,
                ...(reasoning ? { externalReasoning: reasoning } : {}),
              }
            : { kind }
          const set = await s.write({
            command: 'chat_set_agent_runtime',
            args: { conversationId: cid, agentRuntime },
            conversationId: cid,
          }, undefined, beforeWrite)
          const runtime = object(object(object(set.value).conversation).agent_runtime)
          check(
            runtime.kind === kind &&
              (!remote ||
                (runtime.externalAgentId === agentId &&
                  (!model || model === 'default' || runtime.externalModel === model))),
            'STALE',
          )
        }
        if (reasoning || (model && model !== 'default') || providerId) {
          // Older desktops ignore thinkingLevel during creation. Confirm the
          // selected provider/model even at default effort, before moving a draft.
          if (!remote && reasoning) {
            beforeWrite?.()
            await s.request(true)(
              'chat_update_conversation',
              { conversationId: cid, thinkingLevel: reasoning },
              s.uuid(),
            )
          }
          await s.open(cid, undefined, true, false)
          const confirmed = s.state.chats[cid]
          check(
            confirmed &&
              confirmed.agentId === agentId &&
              (!model || model === 'default' || confirmed.model === model) &&
              (remote || !providerId || confirmed.providerId === providerId) &&
              (!reasoning || confirmed.reasoningEffort === reasoning),
            'STALE',
          )
        }
        void s.resync()
        return cid
      })
    },
    async botChat(key, botId, title, beforeWrite) {
      const s = session(key)
      const bot = s.state.bots.find((b) => b.id === botId)
      check(bot, 'STALE')
      if (title === undefined && bot.homeConversationId) return bot.homeConversationId
      return s.exclusive('bot:' + botId, async () => {
        const op = title === undefined ? 'bots_open_home_chat' : 'bots_create_topic_chat'
        const out = await s.write({ command: op, conversationId: botId, args: { botId, title } }, undefined, beforeWrite)
        const c = object(object(out.value).conversation)
        check((c.bot_id ?? c.botId) === botId, 'STALE')
        void s.resync()
        return out.target
      })
    },
    async answer(key, p, answers) {
      check(!p.ownerKey || p.ownerKey === key, 'STALE')
      const s = session(key)
      const job =
        p.kind === 'consent'
          ? 'consent:' + JSON.stringify([p.conversationId, p.runId])
          : 'request:' + p.interactionId
      await s.exclusive(job, async () => {
        const rpc = s.request(true)
        try {
          const current = pendingRows(
            await rpc('device_pending_interactions'),
            s.state.pending,
            Date.now(),
            s.state.environmentId,
          )
          check(
            current.some((q) => sameRequest(q, p)),
            'STALE',
          )
          if (p.kind === 'approval' && typeof answers === 'boolean') {
            await s.verifyApproval(p)
            await s.write({
              command: 'chat_confirm_tool_call',
              args: { interactionId: p.interactionId, approved: answers, always: false },
              conversationId: p.conversationId,
            })
          } else if (p.kind === 'input' && typeof answers === 'object') {
            const command = 'chat_submit_user_choice'
            const args = { interactionId: p.interactionId, answers, skipped: false }
            // Only selected IDs can enter the durable receipt payload. Free
            // text, secret responses and unknown prompts are one-shot.
            const choices =
              p.questions?.length &&
              !p.sensitivity &&
              !p.questions.some((q) => q.isSecret) &&
              Object.entries(answers).every(([key, answer]) => {
                const question = p.questions?.find((q) => q.id === key)
                return (
                  question &&
                  answer.customText == null &&
                  answer.selectedOptionIds?.every((option) => question.options.some((o) => o.id === option))
                )
              })
            if (choices && isPlain(JSON.stringify(args)))
              await s.write({ command, args, conversationId: p.conversationId })
            else await rpc(command, args, uuid())
          } else if (
            p.kind === 'consent' &&
            typeof answers === 'boolean' &&
            s.state.full &&
            s.state.capabilities.conditionalChatConsent === true
          )
            await s.write({
              command: 'chat_consent_run',
              args: { conversationId: p.conversationId, expectedRunId: p.runId, granted: answers },
              conversationId: p.conversationId,
            })
          else throw new Error('DENIED')
        } finally {
          if (p.kind === 'consent') void s.open(p.conversationId, undefined, true, false).catch(ignored)
          await s.inbox().catch(ignored)
        }
      })
    },
    async stopRun(key, cid, runId) {
      const s = session(key)
      check(s.state.canStop && s.state.chats[cid]?.runId === runId, 'STALE')
      return s.exclusive('stop:' + JSON.stringify([cid, runId]), async () => {
        try {
          const { value } = await s.write({
            command: 'chat_stop_run',
            args: { conversationId: cid, expectedRunId: runId },
            conversationId: cid,
          })
          return !!str(object(value).warning)
        } finally {
          void s.open(cid, undefined, true, false).catch(ignored)
        }
      })
    },
    async cancelDelegation(key, cid, taskId) {
      const s = session(key)
      check(stage >= 2 && s.state.writable, 'DENIED')
      await s.exclusive('delegation:' + taskId, async () => {
        const latest = await s.delegations(cid)
        check(
          latest.some((a) => a.currentTaskId === taskId && a.cancellable),
          'STALE',
        )
        try {
          await s.write({
            command: 'chat_cancel_delegated_task',
            conversationId: cid,
            args: { conversationId: cid, taskId },
          })
        } finally {
          await s.delegations(cid).catch(ignored)
        }
      })
    },
    async refreshInbox(key) {
      await session(key).verifyInbox()
    },
    async markRead(key, noticeId) {
      await session(key).markRead(noticeId)
    },
    async runs(key, t) {
      return work.runs(task(key, t).request(), t)
    },
    async runDetail(key, t, runId) {
      return work.runDetail(task(key, t).request(), t, runId)
    },
    async control(key, t, action) {
      check(stage >= 2, 'DENIED')
      const s = task(key, t)
      await s.exclusive(t.kind + ':' + t.id, async () => {
        const schedule = t.kind === 'schedule'
        try {
          if (typeof action === 'object') return await work.editDaily(s.request(true), t, action, uuid())
          const args: Record<string, unknown> = { id: t.id }
          let command: string
          if (action === 'cancel') {
            check(
              t.runId && s.state.tasks.some((x) => x.kind === t.kind && x.id === t.id && x.runId === t.runId),
              'STALE',
            )
            if (schedule) {
              command = 'scheduled_task_cancel_run'
              delete args.id
              args.taskId = t.id
              args.runId = t.runId
            } else {
              check(s.state.full && s.state.capabilities.conditionalAutomationCancel === true, 'DENIED')
              command = 'automation_cancel_run'
              args.expectedRunId = t.runId
            }
          } else if (action === 'run') command = schedule ? 'scheduled_task_run_now' : 'automation_run'
          else {
            command = schedule ? 'scheduled_task_set_enabled' : 'automation_set_enabled'
            args.enabled = action === 'enable'
          }
          await s.write({ command, args, conversationId: t.id })
        } finally {
          await s.tasks().catch(ignored)
        }
      })
    },
    async items(key, botId) {
      return work
        .items(await session(key).request()('bots_list_items', { botId, includeClosed: true }), botId)
        .map((item) => ({ ...item, ownerKey: key }))
    },
    async comment(key, botId, number, text) {
      const requestId = uuid()
      await session(key).request(true)(
        'bots_comment_item',
        { botId, number, body: text, wakeBot: true, requestId },
        requestId,
      )
    },
    async decide(key, item, answers, note) {
      check(!item.ownerKey || item.ownerKey === key, 'STALE')
      const requestId = uuid()
      await session(key).request(true)(
        'bots_answer_needs_you',
        {
          botId: item.ownerBotId,
          number: item.number,
          expectedVersion: item.version,
          answers,
          note,
          requestId,
        },
        requestId,
      )
    },
    library(key) {
      const s = session(key)
      check(s.state.status==='online' && s.state.full,'DENIED')
      const rpc=s.request()
      return {
        read:(cmd,args={})=>{
          check(session(key)===s && s.state.full && libraryReads.includes(cmd),'DENIED')
          if(cmd==='chat_get_conversation_window'||cmd==='chat_get_conversation_page'){
            const conversationId=id(args.conversationId)
            check(s.state.threads.some(th=>th.id===conversationId && !th.archived),'DENIED')
            // Imports cannot mark threads viewed, request workspace side effects,
            // or hydrate tool results. Re-check membership on every page.
            if(cmd==='chat_get_conversation_window')
              return rpc(cmd,{conversationId,deferToolResults:true,markViewed:false})
            return rpc(cmd,{conversationId,deferToolResults:true,before:args.before,after:args.after})
          }
          return rpc(cmd,args)
        },
        file:(args)=>{
          check(stage>=2,'DENIED')
          check(session(key)===s,'STALE')
          return s.development('dock_fs_page',args,false,false)
        }
      }
    },
    async copyNote(key,title,content) {
      const s=session(key)
      check(s.state.full && s.state.writable && !!title.trim(),'DENIED')
      const created=object(await s.request(true)('notes_create',{title,content,folder:'',origin:'user'},uuid()))
      return id(created.id)
    },
    async memory(key, botId) {
      const result = object(
        await session(key).request()('bots_read_home_doc', { botId, fileName: 'MEMORY.md' }),
      )
      check(typeof result.content === 'string' && typeof result.signature === 'string')
      const uploadAttachments = async (
    s: Session,
    rpc: ReturnType<Session['request']>,
    uploads: Upload[],
    onUploaded?: (count: number) => void,
  ): Promise<string[]> => {
    const attachments: string[] = []
    for (const file of uploads) {
      check(
        stage >= 2 &&
          s.state.capabilities.attachmentUploads === true &&
          file.base64.length > 0 &&
          file.base64.length + file.name.length * 4 + 4096 <= 16 * 1024 * 1024,
        'INVALID',
      )
      const args = { name: file.name, dataBase64: file.base64 }
      const uploaded = object(
        isSupportedPastedImageMime(file.mimeType)
          ? await rpc('chat_save_pasted_image', { ...args, mimeType: file.mimeType }, uuid())
          : await rpc('chat_save_pasted_attachment', args, uuid()),
      )
      check(uploaded.success === true, 'REJECTED')
      attachments.push(id(uploaded.path))
      onUploaded?.(attachments.length)
    }
    return attachments
  }

  return { content: result.content, signature: result.signature }
    },
    async saveMemory(key, botId, { content, signature }) {
      await session(key).request(true)(
        'bots_write_home_doc',
        { botId, fileName: 'MEMORY.md', content, expectedSignature: signature },
        uuid(),
      )
    },
    async connectors(key, botId) {
      return work.connectors(await session(key).request()('im_snapshot'), botId)
    },
    async reconnect(key, channelId, botId) {
      const s = session(key)
      check(stage >= 3 && s.state.full, 'DENIED')
      const rpc = s.request(true)
      if (botId)
        check(
          work.connectors(await rpc('im_snapshot'), botId).some((c) => c.id === channelId && c.enabled),
          'STALE',
        )
      await rpc('im_reconnect_channel', { id: channelId }, uuid())
    },
    async channelEnabled(key, botId, channelId, enabled) {
      const s = session(key)
      check(stage >= 3 && s.state.full, 'DENIED')
      await s.exclusive('channel:' + channelId, async () => {
        const rpc = s.request(true)
        const channel = work.connectors(await rpc('im_snapshot'), botId).find((c) => c.id === channelId)
        check(channel && channel.platform !== 'imessage', 'STALE')
        if (channel.enabled === enabled) return
        const changed = object(await rpc('im_update_channel', { id: channelId, patch: { enabled } }, uuid()))
        check(changed.id === channelId && changed.botId === botId && changed.enabled === enabled, 'UNKNOWN')
      })
    },
    async usage(key, range) {
      const s = session(key)
      check(s.state.full, 'DENIED')
      const result = object(await s.request()('usage_get_stats', { query: { range, limit: 0 } }))
      const summary = object(result.summary)
      const uploadAttachments = async (
    s: Session,
    rpc: ReturnType<Session['request']>,
    uploads: Upload[],
    onUploaded?: (count: number) => void,
  ): Promise<string[]> => {
    const attachments: string[] = []
    for (const file of uploads) {
      check(
        stage >= 2 &&
          s.state.capabilities.attachmentUploads === true &&
          file.base64.length > 0 &&
          file.base64.length + file.name.length * 4 + 4096 <= 16 * 1024 * 1024,
        'INVALID',
      )
      const args = { name: file.name, dataBase64: file.base64 }
      const uploaded = object(
        isSupportedPastedImageMime(file.mimeType)
          ? await rpc('chat_save_pasted_image', { ...args, mimeType: file.mimeType }, uuid())
          : await rpc('chat_save_pasted_attachment', args, uuid()),
      )
      check(uploaded.success === true, 'REJECTED')
      attachments.push(id(uploaded.path))
      onUploaded?.(attachments.length)
    }
    return attachments
  }

  return {
        sampledAt: time(result.sampledAt),
        totalRequests: integer(summary.totalRequests),
        failedRequests: integer(summary.failedRequests),
        totalTokens: integer(summary.totalTokens),
        inputTokens: integer(summary.inputTokens),
        outputTokens: integer(summary.outputTokens),
      }
    },
    async collaborations(key, botId) {
      const s = session(key),
        rpc = s.request()
      const [local, remote] = await Promise.all([
        work.collaborations(rpc, botId),
        s.state.full ? team.history(rpc, botId) : [],
      ])
      return [...local, ...remote].sort((a, b) => b.createdAt - a.createdAt)
    },
    async directMessages(key, input) {
      const s = hosts.get(key)
      if (!s || s.state.status !== 'online') return []
      try {
        return await work.directMessages(s.request(), input)
      } catch {
        return []
      }
    },
    async retryDirectMessage(key, botId, messageId) {
      const s = session(key)
      id(botId)
      id(messageId)
      check(s.state.writable, 'DENIED')
      await s.request(true)('bot_dm_retry', { botId, messageId }, uuid())
    },
    async groups(key, botId) {
      check(stage >= 3, 'DENIED')
      return team.groups(session(key), botId)
    },
    async postGroup(key, botId, input) {
      check(stage >= 3, 'DENIED')
      await team.postGroup(session(key), botId, input)
    },
    async transferable(key, botId, targetKey, toBotId) {
      return stage >= 2 && team.transferable(session(key), botId, session(targetKey), toBotId)
    },
    async transfer(key, botId, targetKey, toBotId, body, purpose) {
      check(stage >= 2, 'DENIED')
      await team.transfer(session(key), botId, session(targetKey), toBotId, body, purpose)
    },
    async skills(key, projectCwd) {
      const body = object(
        await session(key).request()(
          'chat_skills_list',
          projectCwd ? { projectCwd } : undefined,
        ),
      )
      return rows(body.skills)
        .filter((s) => s.enabled !== false)
        .map((r) => ({
          id: id(r.id),
          name: str(r.name) ?? id(r.id),
          description: str(r.description),
          argumentHint: str(r.argumentHint),
        }))
    },
    async slashCommands(key, agentId, conversationId, projectId) {
      try {
        const body = object(
          await session(key).request()('chat_list_external_cli_slash_commands', {
            agentId,
            conversationId: conversationId ?? null,
            projectId: projectId ?? null,
          }),
        )
        return rows(body.commands).flatMap((r) => {
          const name = str(r.name)?.trim()
          const slash = str(r.slash)?.trim()
          if (!name || !slash) return []
          return [
            {
              name,
              slash,
              description: str(r.description),
              argumentHint: str(r.argumentHint),
              isSkill: r.isSkill === true,
            },
          ]
        })
      } catch {
        return []
      }
    },
    async composerPlugins(key, agentId, conversationId, projectId) {
      try {
        const raw = await session(key).request()('chat_list_composer_plugins', {
          agentId: agentId ?? null,
          conversationId: conversationId ?? null,
          projectId: projectId ?? null,
        })
        return rows(raw).flatMap((r) => {
          const itemId = str(r.id)?.trim()
          const name = str(r.name)?.trim()
          if (!itemId || !name) return []
          return [
            {
              id: itemId,
              name,
              slug: str(r.slug),
              kind: r.kind === 'mcp' ? ('mcp' as const) : ('plugin' as const),
              status:
                r.status === 'needs_auth'
                  ? ('needs_auth' as const)
                  : r.status === 'disabled'
                    ? ('disabled' as const)
                    : ('connected' as const),
              description: str(r.description),
            },
          ]
        })
      } catch {
        return []
      }
    },
    watchFiles(key, location, show) {
      const s = hosts.get(key)
      if (stage < 2 || !s || s.state.status !== 'online') {
        show({ error: new Error(stage < 2 ? 'DENIED' : 'OFFLINE') })
        return ignored
      }
      return s.watchFiles(location, show)
    },
    async development(key, cmd, args) {
      const s = session(key)
      check(stage >= 2, 'DENIED')
      check(readDevelopment.has(cmd) || terminal.has(cmd) || transient.has(cmd), 'DENIED')
      if (cmd.startsWith('dock_terminal_') || cmd === 'dock_project_preview') check(stage >= 3, 'DENIED')
      return s.development(cmd, args, terminal.has(cmd), transient.has(cmd))
    },
    async readAttachment(key, args) {
      const body = object(
        await session(key).request()('chat_read_attachment', {
          conversationId: args.conversationId ?? null,
          path: args.path,
          ...(args.thumbnail ? { thumbnail: true } : {}),
          ...(args.workspaceRelative ? { workspaceRelative: true } : {}),
        }),
      )
      check(body.success === true && typeof body.data === 'string')
      const uploadAttachments = async (
    s: Session,
    rpc: ReturnType<Session['request']>,
    uploads: Upload[],
    onUploaded?: (count: number) => void,
  ): Promise<string[]> => {
    const attachments: string[] = []
    for (const file of uploads) {
      check(
        stage >= 2 &&
          s.state.capabilities.attachmentUploads === true &&
          file.base64.length > 0 &&
          file.base64.length + file.name.length * 4 + 4096 <= 16 * 1024 * 1024,
        'INVALID',
      )
      const args = { name: file.name, dataBase64: file.base64 }
      const uploaded = object(
        isSupportedPastedImageMime(file.mimeType)
          ? await rpc('chat_save_pasted_image', { ...args, mimeType: file.mimeType }, uuid())
          : await rpc('chat_save_pasted_attachment', args, uuid()),
      )
      check(uploaded.success === true, 'REJECTED')
      attachments.push(id(uploaded.path))
      onUploaded?.(attachments.length)
    }
    return attachments
  }

  return { data: body.data, ...(str(body.path) ? { path: str(body.path) } : {}) }
    },
    async botPages(key, botId) {
      const raw = await session(key).request()('bots_list_pages', { botId })
      return rows(raw).flatMap((r) => {
        const pageId = str(r.id)
        const slug = str(r.slug)
        if (!pageId || !slug) return []
        return [
          {
            id: pageId,
            botId: str(r.botId ?? r.bot_id) ?? botId,
            slug,
            title: str(r.title)?.trim() || slug,
            height:
              typeof r.height === 'number' && Number.isFinite(r.height)
                ? Math.min(2000, Math.max(120, Math.round(r.height)))
                : 420,
            revision: typeof r.revision === 'number' ? Math.round(r.revision) : 1,
            sourceConversationId: str(r.sourceConversationId ?? r.source_conversation_id),
            updatedAt: typeof (r.updatedAt ?? r.updated_at) === 'number' ? time(r.updatedAt ?? r.updated_at) : 0,
          },
        ]
      })
    },
    async readBotPageHtml(key, botId, pageId) {
      const s = session(key)
      id(botId)
      id(pageId)
      const rpc = s.request()
      const preview = object(await rpc('bots_open_page_preview', { botId, pageId }))
      const previewId = str(preview.id)
      check(previewId && previewId.length > 0)
      try {
        const signed = object(
          await rpc('remote_sign_asset_url', { path: `preview:${previewId}`, download: false }),
        )
        const rel = str(signed.relativeUrl ?? signed.relative_url)
        check(rel && rel.startsWith('/api/v1/preview/signed/'))
        if (native.fetchPreview) {
          return await native.fetchPreview(s.state.base, rel, s.state.tlsFingerprint)
        }
        const target = s.state.base.replace(/\/+$/, '') + rel
        const resp = await fetch(target)
        check(resp.ok, 'NETWORK')
        return await resp.text()
      } finally {
        void rpc('release_html_preview', { id: previewId }).catch(ignored)
      }
    },
    async modelEffort(key, model, providerId) {
      const raw = await session(key).request()('chat_thinking_capabilities_for_model', {
        model: id(model),
        ...(providerId ? { providerId: id(providerId) } : {}),
      })
      return desktopEffort(raw)
    },
    async setRuntime(key, cid, input) {
      const s = session(key)
      id(cid)
      return s.exclusive('runtime:' + cid, async () => {
        const before = s.state.chats[cid]
        check(before && !before.runId && (!before.runtimeLocked || before.agentId === input.agentId), 'STALE')
        const remote = input.agentId !== 'builtin' && input.agentId !== 'chat'
        const kind = remote ? 'external' : input.agentId
        const agentRuntime = remote
          ? {
              kind,
              externalAgentId: id(input.agentId),
              ...(input.model ? { externalModel: input.model } : {}),
              ...(input.reasoning ? { externalReasoning: input.reasoning } : {}),
            }
          : { kind }
        // Changing effort on a bound built-in conversation must not rebind the agent.
        const changeAgent = before.agentId !== input.agentId
        if (remote || changeAgent) {
          await s.write({
            command: 'chat_set_agent_runtime',
            args: { conversationId: cid, agentRuntime },
            conversationId: cid,
          })
        }
        if (!remote && (input.model || input.providerId || input.reasoning !== undefined)) {
          await s.request(true)(
            'chat_update_conversation',
            {
              conversationId: cid,
              ...(input.model ? { model: input.model } : {}),
              ...(input.providerId ? { providerId: input.providerId } : {}),
              ...(input.reasoning !== undefined ? { thinkingLevel: input.reasoning } : {}),
            },
            s.uuid(),
          )
        }
        // Read back from the same host, without stealing focus if the user moved on.
        // Don't show the optimistic choice as persisted if an older host silently ignored it.
        await s.open(cid, undefined, true, false)
        const confirmed = s.state.chats[cid]
        check(confirmed && confirmed.agentId === input.agentId &&
          (!input.model || input.model === 'default' || confirmed.model === input.model) &&
          (remote || !input.providerId || confirmed.providerId === input.providerId) &&
          (input.reasoning === undefined || (confirmed.reasoningEffort || '') === input.reasoning), 'STALE')
        void s.resync()
      })
    },
    steer(key, cid, text, uploads, steerId) {
      return injectFollowUp('chat_steer_message', key, cid, text, uploads, steerId)
    },
    followUp(key, cid, text, uploads, followUpId) {
      return injectFollowUp('chat_follow_up_message', key, cid, text, uploads, followUpId)
    },
    drainRestoredQueuedTexts(key, cid) {
      const s = hosts.get(key)
      return s ? s.drainRestoredQueuedTexts(id(cid)) : []
    },
    async renameConversation(key, cid, title) {
      const s = session(key)
      id(cid)
      const clean = title.trim()
      check(clean.length > 0 && clean.length <= 240, 'INVALID')
      check(s.state.writable, 'DENIED')
      const res = object(
        await s.request(true)('chat_update_conversation', { conversationId: cid, title: clean }, uuid()),
      )
      check(res.success === true, 'REJECTED')
      s.patchLocalConversation(cid, { title: clean })
      void s.resync()
    },
    async archiveConversation(key, cid, archived) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      check(!s.state.bots.some((b) => b.homeConversationId === cid), 'DENIED')
      const res = object(
        await s.request(true)('chat_update_conversation', { conversationId: cid, archived }, uuid()),
      )
      check(res.success === true, 'REJECTED')
      s.patchLocalConversation(cid, { archived })
      void s.resync()
    },
    async pinConversation(key, cid, pinned) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      const th = s.state.threads.find((t) => t.id === cid)
      const ch = s.state.chats[cid]
      check(Boolean(th?.projectId || th?.setId || ch?.projectId || ch?.setId), 'DENIED')
      const res = object(
        await s.request(true)('chat_update_conversation', { conversationId: cid, pinned }, uuid()),
      )
      check(res.success === true, 'REJECTED')
      s.patchLocalConversation(cid, { pinned })
      void s.resync()
    },
    async deleteConversation(key, cid) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      check(!s.state.bots.some((b) => b.homeConversationId === cid), 'DENIED')
      const res = object(
        await s.request(true)('chat_delete_conversation', { conversationId: cid }, uuid()),
      )
      check(res.success === true, 'REJECTED')
      s.removeLocalConversation(cid)
      void s.resync()
    },
    async setPlanMode(key, cid, mode) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      const cleanMode = mode === 'plan' ? 'plan' : 'act'
      const res = object(
        await s.request(true)('chat_set_agent_plan_mode', { conversationId: cid, mode: cleanMode }, uuid()),
      )
      check(res.success === true, 'REJECTED')
      await s.open(cid, undefined, true, false)
    },
    async executePlan(key, cid, messageId) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      const res = object(
        await s.request(true)(
          'chat_execute_agent_plan',
          { conversationId: cid, ...(messageId ? { messageId: id(messageId) } : {}) },
          uuid(),
        ),
      )
      check(res.success === true, 'REJECTED')
      void s.open(cid, undefined, true, false).catch(ignored)
      void s.resync()
    },
    async goalControl(key, cid, action) {
      const s = session(key)
      id(cid)
      check(s.state.writable, 'DENIED')
      let cmd: string
      let args: Record<string, unknown> = { conversationId: cid }
      switch (action.kind) {
        case 'start':
        case 'edit': {
          const objective = action.objective.trim()
          check(objective.length > 0 && objective.length <= 4000, 'INVALID')
          cmd = action.kind === 'start' ? 'chat_start_goal' : 'chat_edit_goal'
          args = { conversationId: cid, objective }
          break
        }
        case 'pause':
          cmd = 'chat_pause_goal'
          break
        case 'resume':
          cmd = 'chat_resume_goal'
          break
        case 'cancel':
          cmd = 'chat_cancel_goal'
          break
      }
      await s.request(true)(cmd, args, uuid())
      await s.open(cid, undefined, true, false)
      void s.resync()
    },
    async subagentRoster(key, cid) {
      const s = session(key)
      id(cid)
      const res = object(await s.request()('chat_subagent_snapshot', { conversationId: cid }))
      return {
        agents: rows(res.agents).flatMap((r) => {
          const agentId = str(r.id)?.trim()
          if (!agentId) return []
          return [
            {
              id: agentId,
              displayName: str(r.displayName ?? r.display_name)?.trim() || agentId,
              status: str(r.status) ?? 'idle',
              generation: typeof r.generation === 'number' && Number.isFinite(r.generation) ? r.generation : 0,
              ...(str(r.activity) ? { activity: str(r.activity) } : {}),
              ...(str(r.model) ? { model: str(r.model) } : {}),
              ...(typeof r.revivable === 'boolean' ? { revivable: r.revivable } : {}),
            },
          ]
        }),
      }
    },
    async subagentTranscript(key, cid, agentId, expectedGeneration) {
      const s = session(key)
      id(cid)
      id(agentId)
      const res = object(
        await s.request()('chat_subagent_transcript', {
          conversationId: cid,
          agentId,
          expectedGeneration,
          cursor: null,
        }),
      )
      return {
        entries: rows(res.entries).flatMap((r) => {
          const entryId = str(r.id)?.trim()
          const content = typeof r.content === 'string' ? r.content : ''
          if (!entryId || !content.trim()) return []
          const rawTs = r.timestamp
          return [
            {
              id: entryId,
              kind: str(r.kind) ?? 'message',
              role: str(r.role) ?? 'assistant',
              content,
              ...(typeof rawTs === 'number' && Number.isFinite(rawTs) ? { timestamp: time(rawTs) } : {}),
            },
          ]
        }),
        hasMore: res.hasMore === true,
      }
    },
    async sendSubagent(key, cid, agentId, content) {
      const s = session(key)
      id(cid)
      id(agentId)
      const clean = content.trim()
      check(clean.length > 0 && clean.length <= 8000, 'INVALID')
      check(s.state.writable, 'DENIED')
      const rpc = s.request(true)
      const snap = object(await rpc('chat_subagent_snapshot', { conversationId: cid }))
      const target = rows(snap.agents).find((a) => str(a.id) === agentId)
      const expectedGeneration =
        target && typeof target.generation === 'number' && Number.isFinite(target.generation)
          ? target.generation
          : 0
      await rpc(
        'chat_subagent_send',
        { conversationId: cid, agentId, expectedGeneration, content: clean },
        uuid(),
      )
      void s.open(cid, undefined, true, false).catch(ignored)
    },
    async killSubagent(key, cid, agentId, expectedGeneration) {
      const s = session(key)
      id(cid)
      id(agentId)
      check(s.state.writable, 'DENIED')
      const rpc = s.request(true)
      let gen = expectedGeneration
      if (gen === undefined) {
        const snap = object(await rpc('chat_subagent_snapshot', { conversationId: cid }))
        const target = rows(snap.agents).find((a) => str(a.id) === agentId)
        gen = target && typeof target.generation === 'number' && Number.isFinite(target.generation) ? target.generation : 0
      }
      await rpc('chat_subagent_kill', { conversationId: cid, agentId, expectedGeneration: gen }, uuid())
      void s.open(cid, undefined, true, false).catch(ignored)
    },
  }
}
