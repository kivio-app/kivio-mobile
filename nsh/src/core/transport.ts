// Shared Transport contract between `nsh/ext/kivio-native` (Rust nshm) and `nsh/src/core`.

export const defaultLink = 'https://link.kivio-desktop.xyz'

export class TransportError extends Error {
  readonly code: string
  readonly status?: number
  readonly retryAfter?: number

  constructor(code: string, status?: number, retryAfter?: number) {
    super(code)
    this.name = 'TransportError'
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

export interface Descriptor {
  environmentId: string
  /** Native pin of the Host's stable public key, after an authenticated lookup. */
  hostKeyId?: string
  /** Thumbprint of this route's DPoP key. Never used as a device identifier. */
  subjectId?: string
  label: string
  serverVersion: string
  protocolVersion: number
  platform: { os: string; arch: string; machine?: string | null }
  capabilities: Record<string, unknown>
  scopes?: string[]
  /** Negotiated on this socket's verified hello only. */
  workspaceWatch?: boolean
}

/** Rotates on re-pair, not on reconnection or token renewal. Use `id` as storage partition. */
export interface TransportHost {
  id: string
  environmentId: string
  hostKeyId?: string
  subjectId?: string
  label: string
  kind: 'direct' | 'link'
  base: string
  platform?: Descriptor['platform']
  verificationCode?: string
}

export interface Catalog {
  hosts: TransportHost[]
  account: { email: string; relay: string } | null
}

export interface DeviceAuth {
  id: string
  userCode: string
  verificationUriComplete: string
  interval: number
  expiresIn: number
}

export interface TransportEvent {
  id: string
  generation: string
  /** Server JSON frame, or `{ type: 'disconnected' | 'session_revoked' }`. */
  frame: Record<string, unknown>
}

export type NetworkProxyMode = 'system' | 'none' | 'custom'

export interface NetworkProxyConfig {
  mode: NetworkProxyMode
  url: string
  bypass: string
}

export interface NetworkProxyTestResult {
  latencyMs: number
}

export interface DiscoveredLanHost {
  environmentId: string
  label: string
  source: 'lan' | 'lan+tailscale' | string
  tailscaleHttpsUrl?: string
  lanAddress?: string
  os?: string
  machine?: string
  version?: string
}

export interface PushState {
  distributors: string[]
  permitted: boolean
  asked: boolean
  leaseUntil?: Record<string, number>
  removalUnconfirmed?: Record<string, boolean>
  hosts: Record<string, 'off' | 'pending' | 'enabled' | 'failed' | 'unavailable'>
}

export interface Transport {
  verificationCode?(id: string): Promise<string>
  catalog(): Promise<Catalog>
  refreshLink(): Promise<Catalog>
  linkStatus(base: string): Promise<{ passwordAuthEnabled: boolean; providers: string[] }>
  startDeviceAuth(base: string): Promise<DeviceAuth>
  pollDeviceAuth(id: string): Promise<'pending' | 'slow_down' | 'approved'>
  cancelDeviceAuth(id: string): Promise<void>
  login(base: string, email: string, password: string): Promise<void>
  logout(): Promise<void>
  probe(base: string): Promise<Descriptor>
  pair(base: string, code: string, expectedEnvironmentId: string): Promise<TransportHost>
  remove(id: string, revoke: boolean): Promise<boolean>
  /** Resolves after verified hello. Caller chooses unique generation per connection attempt. */
  connect(id: string, generation: string): Promise<Descriptor>
  disconnect(id: string, generation: string): Promise<void>
  checkConnection?(id: string, generation: string): Promise<void>
  subscribe(id: string, generation: string, resumeFrom?: number, includeAll?: boolean): Promise<void>
  workspaceWatch?(id: string, generation: string, watchId: number, workdir: string, paths: string[]): Promise<void>
  ack(id: string, generation: string, sequence: number): Promise<void>
  onEvent(listener: (event: TransportEvent) => void): () => void
  shell(id: string, generation: string, resumeFrom?: number, includeAll?: boolean): Promise<unknown>
  rpc(id: string, generation: string, cmd: string, args: Record<string, unknown>, commandId?: string): Promise<unknown>
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  removeFile(key: string): Promise<void>
  fetchPreview?(base: string, path: string): Promise<string>
  discoverLanHosts?(timeoutMs?: number): Promise<DiscoveredLanHost[]>
  getNetworkProxy?(): Promise<NetworkProxyConfig>
  setNetworkProxy?(config: NetworkProxyConfig): Promise<NetworkProxyConfig>
  testNetworkProxy?(
    config: NetworkProxyConfig,
    target?: string,
    targetKind?: 'link' | 'direct',
  ): Promise<NetworkProxyTestResult>
}

/**
 * Low-level JSON bridge contract implemented by `KivioTransport` in `nsh/ext/kivio-native`.
 * JSON-as-string preserves exact wire field names and structured error codes across QuickJS <-> Rust.
 */
export interface NativeTransportBridge {
  request(action: string, input: string): Promise<string>
  onFrame(listener: (id: string, generation: string, frame: string) => void): number | Promise<number>
  offFrame(subscriptionId: number): void | Promise<void>
}

/** Wraps the Rust `KivioTransport` native module into the typed `Transport` interface. */
export function createBridgeTransport(bridge: NativeTransportBridge): Transport {
  async function call<T>(action: string, input: object = {}): Promise<T> {
    const response = await bridge.request(action, JSON.stringify(input))
    let result: { value?: T; raw?: string; error?: string; status?: number; retryAfter?: number }
    try {
      result = JSON.parse(response)
      if (result && typeof result.raw === 'string') return JSON.parse(result.raw) as T
      if (!result || (!('value' in result) && !('error' in result))) throw new Error()
    } catch {
      throw new TransportError('INVALID')
    }
    if (result.error) {
      const retryAfter =
        typeof result.retryAfter === 'number' && Number.isFinite(result.retryAfter) && result.retryAfter > 0
          ? result.retryAfter
          : undefined
      throw new TransportError(result.error, result.status, retryAfter)
    }
    return result.value as T
  }

  return {
    verificationCode: (id) => call('verificationCode', { id }),
    catalog: () => call('catalog'),
    refreshLink: () => call('refreshLink'),
    linkStatus: (base) => call('linkStatus', { base }),
    startDeviceAuth: (base) => call('startDeviceAuth', { base }),
    pollDeviceAuth: (id) => call('pollDeviceAuth', { id }),
    cancelDeviceAuth: (id) => call('cancelDeviceAuth', { id }),
    login: (base, email, password) => call('login', { base, email, password }),
    logout: () => call('logout'),
    probe: (base) => call('probe', { base }),
    pair: (base, code, expectedEnvironmentId) => call('pair', { base, code, expectedEnvironmentId }),
    remove: (id, revoke) => call('remove', { id, revoke }),
    connect: (id, generation) => call('connect', { id, generation }),
    disconnect: (id, generation) => call('disconnect', { id, generation }),
    checkConnection: (id, generation) => call('checkConnection', { id, generation }),
    subscribe: (id, generation, resumeFrom, includeAll) => call('subscribe', { id, generation, resumeFrom, includeAll }),
    workspaceWatch: (id, generation, watchId, workdir, paths) =>
      call('workspaceWatch', { id, generation, watchId, workdir, paths }),
    ack: (id, generation, sequence) => call('ack', { id, generation, sequence }),
    shell: (id, generation, resumeFrom, includeAll) => call('shell', { id, generation, resumeFrom, includeAll }),
    rpc: (id, generation, cmd, args, commandId) => call('rpc', { id, generation, cmd, args, commandId }),
    read: (key) => call('read', { key }),
    write: (key, value) => call('write', { key, value }),
    removeFile: (key) => call('removeFile', { key }),
    fetchPreview: (base, path) => call('fetchPreview', { base, path }),
    discoverLanHosts: (timeoutMs = 1600) => call('discoverLanHosts', { timeoutMs }),
    getNetworkProxy: () => call('networkProxyGet'),
    setNetworkProxy: (config) => call('networkProxySet', config),
    testNetworkProxy: (config, target, targetKind) =>
      call('networkProxyTest', {
        ...config,
        ...(target ? { target } : {}),
        ...(targetKind ? { targetKind } : {}),
      }),
    onEvent(listener) {
      let disposed = false
      let subId: number | undefined
      const pending = bridge.onFrame((id, generation, rawFrame) => {
        if (disposed) return
        let frame: Record<string, unknown>
        try {
          frame = JSON.parse(rawFrame) as Record<string, unknown>
        } catch {
          frame = { type: 'disconnected' }
        }
        listener({ id, generation, frame })
      })
      if (typeof pending === 'number') {
        subId = pending
      } else {
        void Promise.resolve(pending)
          .then((resolved) => {
            if (disposed) {
              void Promise.resolve(bridge.offFrame(resolved)).catch(() => {})
            } else {
              subId = resolved
            }
          })
          .catch(() => {})
      }
      return () => {
        disposed = true
        if (subId !== undefined) {
          const idToOff = subId
          subId = undefined
          void Promise.resolve(bridge.offFrame(idToOff)).catch(() => {})
        }
      }
    },
  }
}
