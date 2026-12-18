import type { NetworkProxyConfig, NetworkProxyMode } from './transport'

export interface ParsedProxyAddress {
  scheme: 'http' | 'https' | 'socks5' | 'socks5h'
  host: string
  port: number
  username?: string
  password?: string
}

export const DEFAULT_NETWORK_PROXY: NetworkProxyConfig = {
  mode: 'system',
  url: '',
  bypass: '',
}

const DEFAULT_PORTS: Record<ParsedProxyAddress['scheme'], number> = {
  http: 80,
  https: 443,
  socks5: 1080,
  socks5h: 1080,
}

const SCHEME_RE = /^(https?|socks5h?):\/\/([^\s/?#]+)\/?$/i

export function normalizeProxyConfig(raw: unknown): NetworkProxyConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_NETWORK_PROXY }
  const obj = raw as Record<string, unknown>
  const mode: NetworkProxyMode =
    obj.mode === 'none' || obj.mode === 'custom' || obj.mode === 'system' ? obj.mode : 'system'
  const url = typeof obj.url === 'string' ? obj.url.trim() : ''
  const bypass = typeof obj.bypass === 'string' ? obj.bypass.trim() : ''
  return { mode, url, bypass }
}

function decodeCred(part: string): string | null {
  try {
    return decodeURIComponent(part)
  } catch {
    return null
  }
}

export function parseProxyAddress(address: string): ParsedProxyAddress | null {
  const trimmed = address.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  const match = SCHEME_RE.exec(trimmed)
  if (!match) return null

  const scheme = match[1].toLowerCase() as ParsedProxyAddress['scheme']
  let authority = match[2]

  let username: string | undefined
  let password: string | undefined
  const atIndex = authority.lastIndexOf('@')
  if (atIndex >= 0) {
    const userInfo = authority.slice(0, atIndex)
    authority = authority.slice(atIndex + 1)
    if (!authority) return null
    const colon = userInfo.indexOf(':')
    if (colon >= 0) {
      const u = decodeCred(userInfo.slice(0, colon))
      const p = decodeCred(userInfo.slice(colon + 1))
      if (u === null || p === null) return null
      username = u
      password = p
    } else {
      const u = decodeCred(userInfo)
      if (u === null) return null
      username = u
    }
  }

  let host = ''
  let portStr = ''
  if (authority.startsWith('[')) {
    const endBracket = authority.indexOf(']')
    if (endBracket < 2) return null
    host = authority.slice(1, endBracket)
    const rest = authority.slice(endBracket + 1)
    if (rest.startsWith(':')) portStr = rest.slice(1)
    else if (rest !== '') return null
    if (!parseIpv6(host)) return null
  } else {
    const colon = authority.lastIndexOf(':')
    if (colon >= 0) {
      host = authority.slice(0, colon)
      portStr = authority.slice(colon + 1)
    } else {
      host = authority
    }
    if (!host || /[:@[\]]/.test(host)) return null
    if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null
    if (!/^[a-z0-9.-]+$/i.test(host)) return null
  }

  let port = DEFAULT_PORTS[scheme]
  if (portStr !== '') {
    if (!/^\d{1,5}$/.test(portStr)) return null
    port = Number(portStr)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  }

  return {
    scheme,
    host: host.toLowerCase(),
    port,
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
  }
}

export function isProxyAddressValid(address: string): boolean {
  return parseProxyAddress(address) !== null
}

/** Strips any embedded username/password before displaying a proxy URL in UI or summaries. */
export function redactProxyAddress(address: string): string {
  const parsed = parseProxyAddress(address)
  if (!parsed) return ''
  const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host
  return `${parsed.scheme}://${host}:${parsed.port}`
}

export function formatProxySummary(
  config: NetworkProxyConfig,
  t: (zh: string, en: string) => string,
): string {
  if (config.mode === 'none') return t('不使用代理', 'No proxy')
  if (config.mode === 'custom') {
    const safe = redactProxyAddress(config.url)
    return safe ? t(`自定义 · ${safe}`, `Custom · ${safe}`) : t('自定义代理', 'Custom proxy')
  }
  return t('系统代理', 'System proxy')
}

function parseIpv4(input: string): number | null {
  const parts = input.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return null
    const octet = Number(part)
    if (octet < 0 || octet > 255) return null
    value = (value * 256 + octet) >>> 0
  }
  return value
}

function parseIpv6(input: string): Uint16Array | null {
  let clean = input.trim().toLowerCase()
  if (clean.startsWith('[') && clean.endsWith(']')) clean = clean.slice(1, -1)
  const zoneIndex = clean.indexOf('%')
  if (zoneIndex >= 0) clean = clean.slice(0, zoneIndex)
  if (!clean) return null

  if (clean.includes('.')) {
    const lastColon = clean.lastIndexOf(':')
    if (lastColon < 0) return null
    const v4 = parseIpv4(clean.slice(lastColon + 1))
    if (v4 === null) return null
    const hi = ((v4 >>> 16) & 0xffff).toString(16)
    const lo = (v4 & 0xffff).toString(16)
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`
  }

  const halves = clean.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && left.length + right.length >= 8) return null

  const groups = new Uint16Array(8)
  const parseGroup = (g: string): number | null => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    return parseInt(g, 16)
  }
  for (let i = 0; i < left.length; i++) {
    const n = parseGroup(left[i])
    if (n === null) return null
    groups[i] = n
  }
  const offset = 8 - right.length
  for (let i = 0; i < right.length; i++) {
    const n = parseGroup(right[i])
    if (n === null) return null
    groups[offset + i] = n
  }
  return groups
}

function matchIpv4Cidr(ip: number, base: number, prefix: number): boolean {
  if (prefix === 0) return true
  const mask = (~0 << (32 - prefix)) >>> 0
  return ((ip & mask) >>> 0) === ((base & mask) >>> 0)
}

function matchIpv6Cidr(ip: Uint16Array, base: Uint16Array, prefix: number): boolean {
  let rem = prefix
  for (let i = 0; i < 8 && rem > 0; i++) {
    const bits = Math.min(16, rem)
    const mask = (0xffff << (16 - bits)) & 0xffff
    if ((ip[i] & mask) !== (base[i] & mask)) return false
    rem -= bits
  }
  return true
}

export function isLoopbackHost(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const v4 = parseIpv4(host)
  if (v4 !== null) return matchIpv4Cidr(v4, 0x7f000000, 8)
  const v6 = parseIpv6(host)
  if (v6 !== null) {
    const isV6Loopback =
      v6[0] === 0 &&
      v6[1] === 0 &&
      v6[2] === 0 &&
      v6[3] === 0 &&
      v6[4] === 0 &&
      v6[5] === 0 &&
      v6[6] === 0 &&
      v6[7] === 1
    if (isV6Loopback) return true
    const isMappedLoopback =
      v6[0] === 0 &&
      v6[1] === 0 &&
      v6[2] === 0 &&
      v6[3] === 0 &&
      v6[4] === 0 &&
      v6[5] === 0xffff &&
      (v6[6] >>> 8) === 127
    if (isMappedLoopback) return true
  }
  return false
}

export function shouldBypassProxy(rawHost: string, bypass: string): boolean {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host) return false
  if (isLoopbackHost(host)) return true

  const rules = bypass
    .split(/[\s,;]+/)
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean)
  if (!rules.length) return false

  const hostV4 = parseIpv4(host)
  const hostV6 = hostV4 === null ? parseIpv6(host) : null

  for (const rawRule of rules) {
    if (rawRule === '*') return true

    const slash = rawRule.indexOf('/')
    if (slash > 0) {
      const addr = rawRule.slice(0, slash)
      const prefixStr = rawRule.slice(slash + 1)
      if (!/^\d{1,3}$/.test(prefixStr)) continue
      const prefix = Number(prefixStr)
      if (hostV4 !== null) {
        const baseV4 = parseIpv4(addr)
        if (baseV4 !== null && prefix >= 0 && prefix <= 32 && matchIpv4Cidr(hostV4, baseV4, prefix)) {
          return true
        }
      } else if (hostV6 !== null) {
        const baseV6 = parseIpv6(addr)
        if (baseV6 !== null && prefix >= 0 && prefix <= 128 && matchIpv6Cidr(hostV6, baseV6, prefix)) {
          return true
        }
      }
      continue
    }

    let rule = rawRule
    if (rule.startsWith('[') && rule.endsWith(']')) {
      rule = rule.slice(1, -1)
    } else if (!rule.includes('::')) {
      const colon = rule.indexOf(':')
      if (colon > 0 && /^\d+$/.test(rule.slice(colon + 1))) rule = rule.slice(0, colon)
    }

    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1)
      if (suffix.length > 1 && host.endsWith(suffix)) return true
      continue
    }
    if (rule.startsWith('.')) {
      const bare = rule.slice(1)
      if (bare && (host === bare || host.endsWith(rule))) return true
      continue
    }
    if (host === rule) return true
  }

  return false
}
