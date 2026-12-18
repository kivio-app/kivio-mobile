import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearDiagnosticEntries,
  formatDiagnosticsReport,
  getDiagnosticEntries,
  recordDiagnostic,
} from './diagnostics'

test('diagnostics ring buffer bounds size and redacts URLs and secret-like strings', () => {
  clearDiagnosticEntries()
  for (let i = 0; i < 140; i++) {
    recordDiagnostic({
      category: 'session',
      event: `evt_${i}`,
      hostKind: 'link',
      code: i === 139 ? 'Bearer supersecret' : 'NETWORK',
    })
  }
  assert.equal(getDiagnosticEntries().length, 120)
  assert.equal(getDiagnosticEntries().at(-1)?.code, '[redacted]')

  const report = formatDiagnosticsReport(
    {
      account: { email: 'private@example.com', relay: 'https://link.kivio-desktop.xyz/secret?token=abc' },
      hosts: [],
      routes: [
        {
          key: 'k1',
          environmentId: 'env-1',
          label: 'Private Mac',
          base: 'https://mac.tail123.ts.net/api?code=9999',
          kind: 'direct',
          machine: 'laptop',
          os: 'darwin',
          status: 'online',
          full: true,
          writable: true,
          canStop: true,
          capabilities: {},
          projects: [],
          sets: [],
          threads: [],
          bots: [],
          pending: [],
          notices: [],
          unread: 0,
          notificationsEnabled: false,
          tasks: [],
          chats: {},
          drafts: {},
          uploads: {},
          deliveries: [],
        },
      ],
    },
    { version: '1.0.11', os: 'ios', osVersion: '18.2', proxyMode: 'system' },
  )

  assert.ok(report.includes('https://link.kivio-desktop.xyz'))
  assert.ok(report.includes('https://mac.tail123.ts.net'))
  assert.equal(report.includes('private@example.com'), false)
  assert.equal(report.includes('token=abc'), false)
  assert.equal(report.includes('code=9999'), false)
  assert.equal(report.includes('supersecret'), false)
})
