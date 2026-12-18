import { Storage } from 'nsh'
import * as kivioNative from 'kivio-native'
import {
  createBridgeTransport,
  TransportError,
  type Catalog,
  type DiscoveredLanHost,
  type NativeTransportBridge,
  type NetworkProxyConfig,
  type NetworkProxyTestResult,
  type Transport,
} from './transport'
import { DEFAULT_NETWORK_PROXY, normalizeProxyConfig } from './networkProxy'

const FALLBACK_PROXY_KEY = 'kivio.fallback.networkProxy'
const FALLBACK_STORE_PREFIX = 'kivio.fallback.vault.'

function resolveNativeBridge(): NativeTransportBridge | null {
  const candidate = (kivioNative as Record<string, unknown>).KivioTransport
  if (!candidate || typeof candidate !== 'object') return null
  const bridge = candidate as Partial<NativeTransportBridge>
  if (
    typeof bridge.request === 'function' &&
    typeof bridge.onFrame === 'function' &&
    typeof bridge.offFrame === 'function'
  ) {
    return bridge as NativeTransportBridge
  }
  return null
}

/** In-memory + NSH Storage fallback transport for pure-mock/web/headless environments without Rust KivioTransport. */
export function createFallbackStorageTransport(): Transport {
  const memory = new Map<string, string>()

  async function safeRead(key: string): Promise<string | null> {
    try {
      const value = await Storage.getItem(FALLBACK_STORE_PREFIX + key)
      if (value !== null) return value
    } catch {
      // Storage may be unavailable in pure unit tests
    }
    return memory.get(key) ?? null
  }

  async function safeWrite(key: string, value: string): Promise<void> {
    memory.set(key, value)
    try {
      await Storage.setItem(FALLBACK_STORE_PREFIX + key, value)
    } catch {
      // keep in-memory fallback
    }
  }

  async function safeRemove(key: string): Promise<void> {
    memory.delete(key)
    try {
      await Storage.removeItem(FALLBACK_STORE_PREFIX + key)
    } catch {
      // keep in-memory fallback
    }
  }

  const emptyCatalog: Catalog = { hosts: [], account: null }

  return {
    async catalog() {
      return emptyCatalog
    },
    async refreshLink() {
      return emptyCatalog
    },
    async linkStatus() {
      throw new TransportError('NETWORK')
    },
    async startDeviceAuth() {
      throw new TransportError('NETWORK')
    },
    async pollDeviceAuth() {
      throw new TransportError('NETWORK')
    },
    async cancelDeviceAuth() {},
    async login() {
      throw new TransportError('NETWORK')
    },
    async logout() {},
    async probe() {
      throw new TransportError('NETWORK')
    },
    async pair() {
      throw new TransportError('NETWORK')
    },
    async remove() {
      return false
    },
    async connect() {
      throw new TransportError('NETWORK')
    },
    async disconnect() {},
    async checkConnection() {},
    async subscribe() {},
    async workspaceWatch() {},
    async ack() {},
    onEvent() {
      return () => {}
    },
    async shell() {
      throw new TransportError('NETWORK')
    },
    async rpc() {
      throw new TransportError('NETWORK')
    },
    read: safeRead,
    write: safeWrite,
    removeFile: safeRemove,
    async fetchPreview() {
      throw new TransportError('NETWORK')
    },
    async discoverLanHosts() {
      return []
    },
    async getNetworkProxy() {
      const raw = await safeRead(FALLBACK_PROXY_KEY)
      if (!raw) return { ...DEFAULT_NETWORK_PROXY }
      try {
        return normalizeProxyConfig(JSON.parse(raw))
      } catch {
        return { ...DEFAULT_NETWORK_PROXY }
      }
    },
    async setNetworkProxy(config) {
      const normalized = normalizeProxyConfig(config)
      await safeWrite(FALLBACK_PROXY_KEY, JSON.stringify(normalized))
      return normalized
    },
    async testNetworkProxy() {
      return { latencyMs: 0 }
    },
  }
}

let cachedTransport: Transport | undefined

export function isNativeTransportAvailable(): boolean {
  return resolveNativeBridge() !== null
}

export function getTransport(): Transport {
  if (!cachedTransport) {
    const bridge = resolveNativeBridge()
    cachedTransport = bridge ? createBridgeTransport(bridge) : createFallbackStorageTransport()
  }
  return cachedTransport
}

export function resetTransportCache(): void {
  cachedTransport = undefined
}

export async function discoverLanHosts(timeoutMs = 1600): Promise<DiscoveredLanHost[]> {
  const t = getTransport()
  if (!t.discoverLanHosts) return []
  return t.discoverLanHosts(timeoutMs)
}

export async function getNetworkProxy(): Promise<NetworkProxyConfig> {
  const t = getTransport()
  if (!t.getNetworkProxy) return { ...DEFAULT_NETWORK_PROXY }
  return normalizeProxyConfig(await t.getNetworkProxy())
}

export async function setNetworkProxy(config: NetworkProxyConfig): Promise<NetworkProxyConfig> {
  const t = getTransport()
  const normalized = normalizeProxyConfig(config)
  if (!t.setNetworkProxy) return normalized
  return normalizeProxyConfig(await t.setNetworkProxy(normalized))
}

export async function testNetworkProxy(
  config: NetworkProxyConfig,
  target?: string,
  targetKind?: 'link' | 'direct',
): Promise<NetworkProxyTestResult> {
  const t = getTransport()
  const normalized = normalizeProxyConfig(config)
  if (!t.testNetworkProxy) return { latencyMs: 0 }
  return t.testNetworkProxy(normalized, target, targetKind)
}

/**
 * Parses a Desktop Kivio pairing URL: `https://<host>[:port][/subpath]#pair=<code-16-or-24-b64url>`.
 * Rejects non-HTTPS URLs, userinfo, query parameters, path traversal, and invalid codes.
 */
export function parsePairingUrl(raw: string): { base: string; code: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.search) return null
  if (parsed.pathname.includes('..') || parsed.pathname.includes('//')) return null
  const hash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : ''
  const match = /^pair=([A-Za-z0-9_-]{16}|[A-Za-z0-9_-]{24})$/.exec(hash)
  if (!match) return null
  const host = parsed.hostname.toLowerCase()
  const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : ''
  const path = parsed.pathname.replace(/\/+$/, '')
  return { base: `https://${host}${port}${path}`, code: match[1] }
}
