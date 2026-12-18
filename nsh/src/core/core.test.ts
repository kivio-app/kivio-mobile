import { describe, expect, test } from 'nsh/test'
import {
  applyDirectory,
  applyEvent,
  clearDiagnosticEntries,
  createBridgeTransport,
  createMobileStore,
  DEMO_CONV_BOT_XIAOD,
  DEMO_CONV_MAIN,
  DEMO_HOST_GPU,
  DEMO_HOST_MAC,
  DEMO_HOST_MAC_LINK,
  devices,
  formatDiagnosticsReport,
  getDiagnosticEntries,
  getNetworkProxy,
  getTransport,
  isNativeTransportAvailable,
  isPlain,
  Journal,
  orderThreads,
  parsePairingUrl,
  pins,
  readCache,
  readChatCache,
  readWindow,
  recordDiagnostic,
  redactProxyAddress,
  shouldBypassProxy,
  submit,
  type Host,
  type Thread,
} from './index'

function makeMemoryFiles() {
  const store = new Map<string, string>()
  return {
    store,
    files: {
      read: async (k: string) => store.get(k) ?? null,
      write: async (k: string, v: string) => {
        store.set(k, v)
      },
      removeFile: async (k: string) => {
        store.delete(k)
      },
    },
  }
}

describe('chat.ts (Desktop v4.0.9+ protocol)', () => {
  test('readWindow decodes snake_case todo/plan/goal/context/boundaries/runtime_locked/attachments', () => {
    const win = readWindow(
      {
        success: true,
        history_start: 0,
        history_total: 2,
        history_source: 'sqlite:v1',
        conversation: {
          id: 'c1',
          title: 'V409 Compat',
          revision: 5,
          updated_at: 1730000000,
          runtime_locked: true,
          agent_runtime: {
            kind: 'external',
            external_agent_id: 'claude-code',
            external_model: 'claude-sonnet-4-5',
            external_reasoning: 'high',
          },
          agent_todo_state: {
            items: [{ id: 't1', content: 'Check snake_case', status: 'in_progress' }],
            updated_at: 1730000000,
          },
          agent_plan_state: {
            mode: 'plan',
            status: 'approved',
            plan: '# Ship NSH',
            document: { id: 'doc1', title: 'Plan Doc', path: 'plan.md' },
            updated_at: 1730000000,
          },
          goal_state: {
            id: 'g1',
            objective: 'Reach 95% parity',
            status: 'active',
            progress_summary: 'On track',
            criteria: [{ id: 'cr1', text: 'nsh test green', verified: true, evidence: 'passed' }],
            updated_at: 1730000000,
          },
          context_state: {
            reported_context_tokens: 42000,
            context_window_tokens: 200000,
            cache_read_tokens: 18000,
            compaction_boundaries: [
              {
                id: 'cmp1',
                source_until_message_id: 'm1',
                token_estimate_before: 90000,
                token_estimate_after: 21000,
                summary_content: 'Compacted early notes',
                created_at: 1730000000,
              },
            ],
            clear_boundaries: [
              {
                id: 'clr1',
                source_until_message_id: 'm2',
                created_at: 1730000100,
              },
            ],
          },
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: 'Inspect attachments',
              timestamp: 1730000000,
              attachments: [
                { path: 'memory://notes.md' },
                { name: 'shot.png', type: 'image', path: '/tmp/shot.png' },
                { name: 'src', type: 'folder', path: '/repo/src' },
              ],
            },
            {
              id: 'm2',
              role: 'assistant',
              content: 'Done',
              timestamp: 1730000010,
              artifacts: [{ id: 'a1', name: 'report.txt', mime_type: 'text/plain', size_bytes: 120 }],
              tool_calls: [
                {
                  id: 'tc1',
                  name: 'render_html',
                  status: 'completed',
                  result_preview: 'ok',
                  structured_content: {
                    type: 'html_render',
                    attachment_id: 'htmlrender-11223344-5566-7788-99aa-bbccddeeff00',
                    title: 'Live Chart',
                    height: 320,
                  },
                },
              ],
            },
          ],
        },
      },
      'c1',
    )

    expect(win.chat.runtimeLocked).toBe(true)
    expect(win.chat.agentId).toBe('claude-code')
    expect(win.chat.model).toBe('claude-sonnet-4-5')
    expect(win.chat.reasoningEffort).toBe('high')
    expect(win.chat.todos?.length).toBe(1)
    expect(win.chat.plan?.title).toBe('Plan Doc')
    expect(win.chat.goal?.criteria[0]?.verified).toBe(true)
    expect(win.chat.contextUsage?.usedTokens).toBe(42000)
    expect(win.chat.compactions?.length).toBe(2)
    expect(win.chat.compactions?.[0]?.kind).toBe('compaction')
    expect(win.chat.compactions?.[1]?.kind).toBe('clear')
    expect(win.chat.messages[0]?.attachments?.[0]).toEqual({ name: 'notes.md', path: 'memory://notes.md' })
    expect(win.chat.messages[0]?.attachments?.[1]?.mimeType).toBe('image')
    expect(win.chat.messages[0]?.attachments?.[2]?.mimeType).toBe('folder')
    expect(win.chat.messages[1]?.tools?.[0]?.htmlRender?.title).toBe('Live Chart')
    expect(win.chat.messages[1]?.artifacts?.[0]?.name).toBe('report.txt')
  })

  test('applyEvent handles compaction_updated error and clears on completion', () => {
    const win = readWindow(
      {
        success: true,
        history_start: 0,
        history_total: 0,
        conversation: { id: 'c1', title: 'T', revision: 1, updated_at: 1000, messages: [] },
      },
      'c1',
    )
    expect(
      applyEvent(win, {
        protocolVersion: 1,
        scope: 'run',
        conversationId: 'c1',
        runId: 'r1',
        messageId: 'm1',
        seq: 1,
        baseRevision: 1,
        type: 'run_started',
        recovery: null,
      }),
    ).toBe('changed')

    expect(
      applyEvent(win, {
        protocolVersion: 1,
        scope: 'run',
        conversationId: 'c1',
        runId: 'r1',
        messageId: 'm1',
        seq: 2,
        baseRevision: 1,
        type: 'compaction_updated',
        phase: 'failed',
        trigger: 'manual',
        boundary: null,
        error: 'Context window overflow',
      }),
    ).toBe('changed')
    expect(win.chat.compacting).toBe(false)
    expect(win.chat.compactionError).toBe('Context window overflow')

    expect(
      applyEvent(win, {
        protocolVersion: 1,
        scope: 'run',
        conversationId: 'c1',
        runId: 'r1',
        messageId: 'm1',
        seq: 3,
        baseRevision: 1,
        type: 'compaction_updated',
        phase: 'completed',
        trigger: 'manual',
        boundary: {
          id: 'cmp-ok',
          sourceUntilMessageId: 'm1',
          displayAfterMessageId: null,
          tokenEstimateBefore: 100000,
          tokenEstimateAfter: 25000,
          summaryContent: 'Summary',
          trigger: 'manual',
          createdAt: 2000,
        },
      }),
    ).toBe('changed')
    expect(win.chat.compactionError).toBeUndefined()
    expect(win.chat.compactions?.some((c) => c.id === 'cmp-ok')).toBe(true)
  })
})

describe('directory.ts (partitionPinnedFirst & shellReducer)', () => {
  test('orderThreads puts pinned threads first while preserving drag pins and recency', () => {
    const threads: Thread[] = [
      { id: 't-new', title: 'New', projectId: 'p1', updatedAt: 300, createdAt: 100, pinned: false },
      { id: 't-mid', title: 'Mid', projectId: 'p1', updatedAt: 200, createdAt: 100, pinned: false },
      { id: 't-old-pinned', title: 'Old Pinned', projectId: 'p1', updatedAt: 100, createdAt: 50, pinned: true },
    ]
    const pos = pins({ pins: { p1: [{ id: 't-mid', row: 0 }] } })
    const ordered = orderThreads(threads, pos)
    expect(ordered.map((t) => t.id)).toEqual(['t-old-pinned', 't-mid', 't-new'])
  })

  test('applyDirectory rejects sequence gap on incremental shell_events', () => {
    const base = applyDirectory(undefined, {
      type: 'shell_snapshot',
      snapshot: {
        snapshotSequence: 10,
        projects: [{ id: 'p1', name: 'App', workspaceRoot: '/app' }],
        sets: [],
        bots: [],
        threads: [{ id: 't1', title: 'Hello', projectId: 'p1', createdAt: 100, updatedAt: 100 }],
      },
    })
    expect(base.sequence).toBe(10)
    expect(() =>
      applyDirectory(base, {
        type: 'shell_events',
        events: [{ kind: 'thread.removed', sequence: 12, threadId: 't1' }],
      }),
    ).toThrow()
  })
})

describe('cache.ts (schema 2 incremental cache & corruption isolation)', () => {
  test('validates schema-2 shell envelope and per-chat file independently', () => {
    const envelope = {
      schema: 2,
      key: 'auth-1',
      environmentId: 'env-1',
      lastSync: 1730000000,
      unread: 0,
      shell: {
        sequence: 5,
        projects: [{ id: 'p1', name: 'Proj' }],
        sets: [],
        bots: [],
        threads: [{ id: 'c1', title: 'Chat 1', updatedAt: 100, createdAt: 90 }],
      },
      tasks: [],
      notices: [],
      pending: [],
      chatIds: ['c1'],
    }
    const parsed = readCache(envelope, 'auth-1', 'env-1')
    expect(parsed.chatIds).toEqual(['c1'])

    const validChat = readChatCache(
      {
        schema: 2,
        key: 'auth-1',
        environmentId: 'env-1',
        chat: {
          id: 'c1',
          title: 'Chat 1',
          messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 100 }],
          hasMore: false,
          subagents: [],
          revision: 1,
          updatedAt: 100,
        },
      },
      'auth-1',
      'env-1',
      'c1',
    )
    expect(validChat.messages[0]?.content).toBe('hi')

    // Corrupted chat entry (mismatched id) throws without corrupting envelope validation
    expect(() =>
      readChatCache(
        { schema: 2, key: 'auth-1', environmentId: 'env-1', chat: { id: 'wrong', title: 'X' } },
        'auth-1',
        'env-1',
        'c1',
      ),
    ).toThrow()
  })
})

describe('journal.ts (idempotent receipts, restart safety, secret stripping)', () => {
  test('isPlain strips secrets, tokens, and signed URLs', () => {
    expect(isPlain('hello normal message')).toBe(true)
    expect(isPlain('Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb')).toBe(false)
    expect(isPlain('api_key: supersecret')).toBe(false)
    expect(isPlain('https://example.com/file?sig=abc')).toBe(false)
    expect(isPlain('sk-1234567890abcdefghijklmno')).toBe(false)
  })

  test('reconciles unknown command via kivio_command_status and pauses queued on reload', async () => {
    const { files } = makeMemoryFiles()
    let idSeq = 1
    const uuid = () => `cmd-${idSeq++}`
    const published: Partial<Host>[] = []

    const j1 = new Journal('auth-1', files, (p) => published.push(p), uuid, {
      environmentId: 'env-1',
      subjectId: 'sub-1',
    })
    await j1.load()

    const entry = await j1.begin({
      command: 'chat_send_message',
      conversationId: 'c1',
      text: 'ping',
      args: { conversationId: 'c1', content: 'ping', userMessageId: 'msg_1', attachments: [] },
    })

    // First submit fails with network error -> moves to 'unknown'
    let threwUnknown = false
    try {
      await submit(j1, entry, async () => {
        throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' })
      })
    } catch (e) {
      threwUnknown = (e as Error).message === 'UNKNOWN'
    }
    expect(threwUnknown).toBe(true)
    expect(j1.entries[0]?.state).toBe('unknown')

    // Reconcile via kivio_command_status -> transitions to 'accepted'
    const lookedUp: string[] = []
    await submit(
      j1,
      j1.entries[0],
      async (cmd) => {
        lookedUp.push(cmd)
        return { success: true, conversation: { id: 'c1', messages: [{ id: 'msg_1', role: 'user' }] } }
      },
      true,
    )
    expect(lookedUp).toEqual(['kivio_command_status'])
    expect(j1.entries[0]?.state).toBe('accepted')

    // Queued entry becomes paused after restart (reload)
    await j1.begin({
      command: 'chat_send_message',
      conversationId: 'c1',
      text: 'offline queued',
      queued: true,
      args: { conversationId: 'c1', content: 'offline queued', userMessageId: 'msg_2', attachments: [] },
    })

    const j2 = new Journal('auth-1', files, () => {}, uuid, {
      environmentId: 'env-1',
      subjectId: 'sub-1',
    })
    await j2.load()
    const reloadedQueued = j2.entries.find((e) => e.messageId === 'msg_2')
    expect(reloadedQueued?.state).toBe('paused')
  })
})

describe('diagnostics.ts, devices.ts, networkProxy.ts & transportBridge.ts', () => {
  test('diagnostics redacts bearer tokens, pair codes, and query strings', () => {
    clearDiagnosticEntries()
    recordDiagnostic({
      category: 'transport',
      event: 'pair_failed',
      hostKind: 'direct',
      code: 'NETWORK',
      detail: 'https://host.local:8443#pair=abcdefghijklmnop',
    })
    recordDiagnostic({
      category: 'rpc',
      event: 'auth_err',
      detail: 'Bearer secret-token-value',
    })
    expect(getDiagnosticEntries().every((e) => e.detail === '[redacted]')).toBe(true)

    const report = formatDiagnosticsReport(
      {
        hosts: [],
        account: { email: 'user@example.com', relay: 'https://link.kivio-desktop.xyz/path?token=123' },
        error: 'token=secret',
      },
      { version: '1.0.0', os: 'macos', proxyMode: 'system' },
    )
    expect(report).toContain('linkRelay: https://link.kivio-desktop.xyz')
    expect(report).not.toContain('token=123')
    expect(report).not.toContain('secret-token-value')
    expect(report).not.toContain('abcdefghijklmnop')
  })

  test('proxy helpers redact credentials, match CIDR/wildcard bypass, and parse pairing URL', () => {
    expect(redactProxyAddress('http://alice:supersecret@proxy.corp:8080')).toBe('http://proxy.corp:8080')
    expect(shouldBypassProxy('127.0.0.1', '')).toBe(true)
    expect(shouldBypassProxy('api.corp.local', '*.corp.local, 10.0.0.0/8')).toBe(true)
    expect(shouldBypassProxy('10.20.30.40', '10.0.0.0/8')).toBe(true)
    expect(shouldBypassProxy('link.kivio-desktop.xyz', '*.corp.local')).toBe(false)

    expect(parsePairingUrl('https://Mac.Local:8443/kivio/#pair=AbCdEfGh12345678')).toEqual({
      base: 'https://mac.local:8443/kivio',
      code: 'AbCdEfGh12345678',
    })
    expect(parsePairingUrl('http://insecure.local#pair=AbCdEfGh12345678')).toBeNull()
  })

  test('devices deduplicates multi-route hosts sharing environmentId and hostKeyId', () => {
    const baseHost = {
      environmentId: 'env-1',
      hostKeyId: 'p256:abc',
      label: 'Mac',
      machine: 'M4',
      os: 'macos',
      base: 'https://mac.local',
      full: true,
      writable: true,
      canStop: true,
      capabilities: {},
      projects: [],
      sets: [],
      bots: [],
      threads: [],
      tasks: [],
      notices: [],
      unread: 0,
      notificationsEnabled: false,
      pending: [],
      chats: {},
      drafts: {},
      uploads: {},
      deliveries: [],
    }
    const directOffline: Host = { ...baseHost, key: 'k-direct', kind: 'direct', status: 'offline' }
    const linkOnline: Host = { ...baseHost, key: 'k-link', kind: 'link', status: 'online', directoryReady: true }
    const projected = devices([directOffline, linkOnline])
    expect(projected.length).toBe(1)
    expect(projected[0]?.key).toBe('k-link')
  })
})

describe('demo.ts & mobile.ts reactive NSH Signals store', () => {
  test('demo mode streams replies, resolves approvals/questions, forks/renames/deletes, and drives signals', async () => {
    const store = createMobileStore({ demoOptions: { streamIntervalMs: 4 } })
    expect(store.demoMode()).toBe(false)

    store.enterDemoMode()
    expect(store.demoMode()).toBe(true)
    expect(store.hosts().length).toBe(2) // MacBook Pro + GPU Workstation
    expect(store.routes().length).toBe(3) // MacBook Direct + MacBook Link + GPU Link
    expect(store.totalPendingCount()).toBe(2)

    const macHost = store.hostByKey(DEMO_HOST_MAC)
    const mainChat = store.chatById(DEMO_HOST_MAC, DEMO_CONV_MAIN)
    expect(macHost()?.label).toBe('MacBook Pro')
    expect(mainChat()?.todos?.length).toBe(4)
    expect(mainChat()?.plan?.status).toBe('approved')
    expect(mainChat()?.goal?.criteria.length).toBe(3)
    expect(mainChat()?.compactions?.length).toBe(1)

    // Outbox follow-up queue signals
    const f1 = store.enqueueFollowUp(DEMO_HOST_MAC, DEMO_CONV_MAIN, 'First follow-up')
    const f2 = store.enqueueFollowUp(DEMO_HOST_MAC, DEMO_CONV_MAIN, 'Second follow-up')
    const queue = store.followUpsFor(DEMO_HOST_MAC, DEMO_CONV_MAIN)
    expect(queue().map((x) => x.id)).toEqual([f1.id, f2.id])
    store.reorderFollowUp(DEMO_HOST_MAC, DEMO_CONV_MAIN, f2.id, 'up')
    expect(queue().map((x) => x.id)).toEqual([f2.id, f1.id])
    expect(store.shiftFollowUp(DEMO_HOST_MAC, DEMO_CONV_MAIN)?.id).toBe(f2.id)

    // Approve pending tool approval card
    const approval = macHost()!.pending.find((p) => p.kind === 'approval')!
    await store.answer(DEMO_HOST_MAC, approval, true)
    expect(store.totalPendingCount()).toBe(1)

    // Answer multi-choice question card
    const question = macHost()!.pending.find((p) => p.kind === 'input')!
    await store.answer(DEMO_HOST_MAC, question, {
      'q-channel': { selectedOptionIds: ['internal'] },
      'q-checks': { selectedOptionIds: ['size', 'symbols'] },
    })
    expect(store.totalPendingCount()).toBe(0)

    // Send a message and verify chunked streaming reply completes reactively
    const beforeCount = mainChat()!.messages.length
    await store.send(DEMO_HOST_MAC, DEMO_CONV_MAIN, '验证流式回复')
    expect(mainChat()!.messages.length).toBe(beforeCount + 2)
    expect(mainChat()!.runId).toBeTruthy()

    // Wait for streaming steps to finish
    await new Promise((resolve) => setTimeout(resolve, 160))
    expect(mainChat()!.runId).toBeUndefined()
    const lastMsg = mainChat()!.messages.at(-1)!
    expect(lastMsg.role).toBe('assistant')
    expect(lastMsg.streaming).toBe(false)
    expect(lastMsg.content).toContain('验证流式回复')
    expect(lastMsg.tools?.[0]?.status).toBe('completed')

    // Rename & pin conversation
    await store.updateConversation!(DEMO_HOST_MAC, DEMO_CONV_BOT_XIAOD, {
      title: '小D · 已重命名',
      pinned: true,
    })
    expect(macHost()!.threads.find((t) => t.id === DEMO_CONV_BOT_XIAOD)?.title).toBe('小D · 已重命名')
    expect(macHost()!.threads.find((t) => t.id === DEMO_CONV_BOT_XIAOD)?.pinned).toBe(true)

    // Fork conversation & delete fork
    const forked = await store.forkConversation!(DEMO_HOST_MAC, DEMO_CONV_MAIN, lastMsg.id, {
      createWorktree: true,
    })
    expect(forked.id).toBeTruthy()
    expect(macHost()!.chats[forked.id]).toBeTruthy()
    await store.deleteConversation!(DEMO_HOST_MAC, forked.id)
    expect(macHost()!.chats[forked.id]).toBeUndefined()

    // Context compact & clear
    await store.compressContext!(DEMO_HOST_MAC, DEMO_CONV_MAIN)
    expect(mainChat()!.compactions!.length).toBeGreaterThanOrEqual(2)
    await store.clearContext!(DEMO_HOST_MAC, DEMO_CONV_MAIN)
    expect(mainChat()!.contextUsage?.usedTokens).toBe(0)

    // Task toggle + run now
    const task = macHost()!.tasks[0]!
    await store.control(DEMO_HOST_MAC, task, 'disable')
    expect(macHost()!.tasks[0]?.enabled).toBe(false)
    await store.control(DEMO_HOST_MAC, task, 'run')
    const taskRuns = await store.runs(DEMO_HOST_MAC, task)
    expect(taskRuns[0]?.trigger).toBe('manual')

    // Development mock diff, commits, branches, terminal
    const diffRes = (await store.development(DEMO_HOST_MAC, 'dock_git_diff', {})) as { patch: string }
    expect(diffRes.patch).toContain('diff --git')
    const term = (await store.development(DEMO_HOST_MAC, 'dock_terminal_create', {
      workdir: '/Users/demo/code/kivio-mobile',
    })) as { sessionId: string }
    await store.development(DEMO_HOST_MAC, 'dock_terminal_write', { sessionId: term.sessionId, data: 'nsh test\n' })
    const termRead = (await store.development(DEMO_HOST_MAC, 'dock_terminal_read', {
      sessionId: term.sessionId,
    })) as { output: string }
    expect(termRead.output).toContain('PASS')

    // Route switching between Direct and Link routes of MacBook Pro
    store.selectRoute(DEMO_HOST_MAC_LINK)
    expect(store.hosts().some((h) => h.key === DEMO_HOST_MAC_LINK)).toBe(true)
    expect(store.hostByKey(DEMO_HOST_GPU)()?.os).toBe('linux')

    // Exit demo mode cleanly
    store.exitDemoMode()
    expect(store.demoMode()).toBe(false)
  })

  test('transportBridge binds to Rust KivioTransport and reads catalog + proxy config', async () => {
    expect(isNativeTransportAvailable()).toBe(true)
    const t = getTransport()
    const cat = await t.catalog()
    expect(Array.isArray(cat.hosts)).toBe(true)
    const proxy = await getNetworkProxy()
    expect(['system', 'none', 'custom']).toContain(proxy.mode)
  })

  test('demo diffs have mathematically exact unified hunk counts for native DiffView', async () => {
    const store = createMobileStore({ demoOptions: { streamIntervalMs: 4 } })
    store.enterDemoMode()
    const working = (await store.development(DEMO_HOST_MAC, 'dock_git_diff', {})) as { patch: string }
    const turn = (await store.development(DEMO_HOST_MAC, 'chat_get_turn_diff', {})) as { patch: string }

    function assertValidUnifiedPatch(patch: string) {
      const lines = patch.split('\n')
      let i = 0
      let hunkCount = 0
      while (i < lines.length) {
        const line = lines[i++]
        const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
        if (!m) continue
        hunkCount++
        const expectedOld = m[2] === undefined ? 1 : Number(m[2])
        const expectedNew = m[4] === undefined ? 1 : Number(m[4])
        let oldCount = 0
        let newCount = 0
        while (i < lines.length && !lines[i].startsWith('diff --git ') && !lines[i].startsWith('@@ ')) {
          const body = lines[i++]
          if (body.startsWith('-')) oldCount++
          else if (body.startsWith('+')) newCount++
          else if (body.startsWith(' ')) {
            oldCount++
            newCount++
          }
        }
        expect(oldCount).toBe(expectedOld)
        expect(newCount).toBe(expectedNew)
      }
      expect(hunkCount).toBeGreaterThan(0)
    }

    assertValidUnifiedPatch(working.patch)
    assertValidUnifiedPatch(turn.patch)
    store.exitDemoMode()
  })

  test('createBridgeTransport supports async onFrame and early unsubscribe before resolution', async () => {
    let resolveSub!: (id: number) => void
    const unsubscribed: number[] = []
    let capturedListener: ((id: string, gen: string, raw: string) => void) | undefined
    const received: unknown[] = []

    const bridge = {
      request: async () => JSON.stringify({ value: null }),
      onFrame: (fn: (id: string, gen: string, raw: string) => void) => {
        capturedListener = fn
        return new Promise<number>((res) => {
          resolveSub = res
        })
      },
      offFrame: (id: number) => {
        unsubscribed.push(id)
      },
    }

    const t = createBridgeTransport(bridge)
    const detach = t.onEvent((ev) => received.push(ev))
    // Unsubscribe BEFORE onFrame promise resolves
    detach()
    capturedListener?.('h1', 'g1', JSON.stringify({ type: 'disconnected' }))
    expect(received.length).toBe(0)
    resolveSub(42)
    await Promise.resolve()
    await Promise.resolve()
    expect(unsubscribed).toEqual([42])
  })
})
