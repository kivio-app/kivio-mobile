import type { Host, State } from './types'

export interface DiagnosticEntry {
  at: string
  category: 'session' | 'rpc' | 'transport'
  event: string
  hostKind?: 'link' | 'direct'
  code?: string
  detail?: string
}

const MAX_ENTRIES = 120
const entries: DiagnosticEntry[] = []

function redactUrl(raw: string): string {
  try {
    const u = new URL(raw)
    return `${u.protocol}//${u.host}`
  } catch {
    return '[redacted-url]'
  }
}

function sanitizeToken(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  // Strip any bearer tokens, query strings, or paths that might contain secrets.
  if (/bearer\s+|dpop\s+|token=|code=|#pair=|data:|sk-[a-zA-Z0-9_-]{20,}|gh[pousr]_[\w-]{24,}|eyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(trimmed))
    return '[redacted]'
  return trimmed.slice(0, 120)
}

export function recordDiagnostic(entry: Omit<DiagnosticEntry, 'at'>): void {
  entries.push({
    at: new Date().toISOString(),
    category: entry.category,
    event: entry.event.slice(0, 48),
    ...(entry.hostKind ? { hostKind: entry.hostKind } : {}),
    ...(entry.code ? { code: sanitizeToken(entry.code) } : {}),
    ...(entry.detail ? { detail: sanitizeToken(entry.detail) } : {}),
  })
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES)
  }
}

export function getDiagnosticEntries(): readonly DiagnosticEntry[] {
  return entries
}

export function clearDiagnosticEntries(): void {
  entries.length = 0
}

export function formatDiagnosticsReport(
  state: Pick<State, 'hosts' | 'routes' | 'account' | 'error'>,
  appInfo: { version: string; os: string; osVersion?: string | number; proxyMode?: string },
): string {
  const routes: readonly Host[] = state.routes?.length ? state.routes : state.hosts
  const lines: string[] = [
    '# Kivio Mobile Diagnostics (Sanitized)',
    `generatedAt: ${new Date().toISOString()}`,
    `appVersion: ${appInfo.version}`,
    `platform: ${appInfo.os}${appInfo.osVersion !== undefined ? ` ${appInfo.osVersion}` : ''}`,
    `proxyMode: ${appInfo.proxyMode ?? 'unknown'}`,
    `linkSignedIn: ${state.account ? 'yes' : 'no'}`,
    ...(state.account ? [`linkRelay: ${redactUrl(state.account.relay)}`] : []),
    ...(state.error ? [`lastStateError: ${sanitizeToken(state.error)}`] : []),
    '',
    `## Routes (${routes.length})`,
  ]
  for (const h of routes) {
    lines.push(
      `- kind=${h.kind} status=${h.status} os=${h.os} machine=${h.machine}` +
        ` base=${redactUrl(h.base)}` +
        ` full=${h.full ? '1' : '0'} writable=${h.writable ? '1' : '0'}` +
        ` threads=${h.threads.length} chatsCached=${Object.keys(h.chats).length}` +
        ` deliveries=${h.deliveries.length}` +
        (h.serverVersion ? ` server=${h.serverVersion}` : '') +
        (h.error ? ` err=${sanitizeToken(h.error)}` : ''),
    )
  }
  lines.push('', `## Recent Events (${entries.length})`)
  for (const e of entries.slice(-60)) {
    const parts = [
      e.at,
      `${e.category}:${e.event}`,
      e.hostKind ? `kind=${e.hostKind}` : '',
      e.code ? `code=${e.code}` : '',
      e.detail ? `detail=${e.detail}` : '',
    ].filter(Boolean)
    lines.push(`- ${parts.join(' ')}`)
  }
  return lines.join('\n')
}
