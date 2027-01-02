import test from 'node:test'
import assert from 'node:assert/strict'
import type { Message, Pending } from '../core/types'
import { readCache } from '../core/cache'
import { applyEvent, delegationRows, readWindow, recover } from '../core/chat'
import {
  SHIMMER_CYCLE_MS,
  SHIMMER_SWEEP_MS,
  StreamPacer,
  buildInterleavedTurnBlocks,
  cleanToolArgumentsForDisplay,
  deriveTurnActivity,
  extractConciseToolDetail,
  extractConciseToolDetailForTool,
  formatRetryStatusLabel,
  friendlyToolLabel,
  isToolActive,
  reasoningSummary,
  reasoningTail,
  resolveToolDisplay,
  safeTextPrefix,
  sanitizeStatusText,
  sanitizeStreamingInlineMarkdown,
  shimmerProgressAt,
  shouldLoadOlderHistory,
  trimStreamingCodeBody,
} from './streamMotion'
import { partitionTimelineSubagents } from './optimisticTimeline'

const zh = (z: string, _e: string) => z
const en = (_z: string, e: string) => e

function msg(partial: Partial<Message> & Pick<Message, 'id' | 'role'>): Message {
  return {
    content: '',
    createdAt: 1_700_000_000_000,
    ...partial,
  }
}

test('safeTextPrefix never splits UTF-16 surrogate pairs', () => {
  // '🚀' is 2 UTF-16 code units (0xD83D 0xDE80)
  const text = 'Hi🚀世界'
  assert.equal(safeTextPrefix(text, 0), '')
  assert.equal(safeTextPrefix(text, 2), 'Hi')
  // Cutting at 3 would land between high and low surrogate -> backs off to 2
  assert.equal(safeTextPrefix(text, 3), 'Hi')
  assert.equal(safeTextPrefix(text, 4), 'Hi🚀')
  assert.equal(safeTextPrefix(text, 5), 'Hi🚀世')
  assert.equal(safeTextPrefix(text, 99), text)
})

test('StreamPacer smooths burst arrivals and catches up within maxLag', () => {
  const pacer = new StreamPacer(0, { maxLagSeconds: 0.35, minCharsPerSecond: 40 })
  const burst = 'A'.repeat(200)

  // First 32ms tick should reveal a smooth partial prefix, not dump all 200 chars at once
  const first = pacer.advance(burst, 0.032)
  assert.ok(first.length > 0 && first.length < burst.length, `expected partial slice, got ${first.length}`)
  assert.equal(pacer.caughtUp(burst), false)

  // After ~35 ticks (~1.1s), exponential catch-up + minRate finishes the entire burst smoothly
  let out = first
  for (let i = 0; i < 36; i++) {
    out = pacer.advance(burst, 0.032)
  }
  assert.equal(out, burst)
  assert.equal(pacer.caughtUp(burst), true)
})

test('StreamPacer supports mid-stream initialLength without replaying old buffer', () => {
  const initial = '已生成的历史流式内容'.repeat(20)
  const pacer = new StreamPacer(initial.length)
  assert.equal(pacer.caughtUp(initial), true)
  assert.equal(pacer.advance(initial, 0.032), initial)

  const extended = initial + '新增的一段流式回复内容在这里逐步展开'
  const stepped = pacer.advance(extended, 0.032)
  assert.ok(stepped.length >= initial.length)
  assert.ok(stepped.length < extended.length)
})

test('StreamPacer snaps immediately on shortened replacement and flush', () => {
  const pacer = new StreamPacer(0)
  pacer.flush('Hello world, long streaming reply')
  assert.equal(pacer.advance('Short', 0.032), 'Short')
  assert.equal(pacer.caughtUp('Short'), true)

  pacer.reset(0)
  assert.equal(pacer.caughtUp('abc'), false)
  assert.equal(pacer.flush('abc'), 'abc')
  assert.equal(pacer.caughtUp('abc'), true)
})

test('shimmerProgressAt follows sweep and pause cadence cleanly', () => {
  assert.equal(shimmerProgressAt(0), 0)
  const mid = shimmerProgressAt(SHIMMER_SWEEP_MS / 2)
  assert.ok(mid > 0 && mid < 1)
  assert.equal(shimmerProgressAt(SHIMMER_SWEEP_MS + 10), -1)
  assert.equal(shimmerProgressAt(SHIMMER_CYCLE_MS), 0)
})

test('isToolActive and friendlyToolLabel classify known and MCP tools cleanly', () => {
  assert.equal(isToolActive({ id: '1', name: 'read_file', status: 'running' }), true)
  assert.equal(isToolActive({ id: '2', name: 'read_file', status: 'in_progress' }), true)
  assert.equal(isToolActive({ id: '3', name: 'read_file', status: 'completed' }), false)
  assert.equal(isToolActive({ id: '4', name: 'read_file', status: 'running', error: 'boom' }), false)

  assert.equal(friendlyToolLabel('read_file', zh).zhVerb, '正在读取文件')
  assert.equal(friendlyToolLabel('mcp__github__grep_search', en).enVerb, 'Searching code')
  assert.equal(friendlyToolLabel('mcp__upseller__get_manual_order_list', zh).known, false)
  assert.equal(friendlyToolLabel('mcp__upseller__get_manual_order_list', zh).zhVerb, '正在调用 get manual order list')
})

test('deriveTurnActivity resolves priority phases and needsHeaderIndicator accurately', () => {
  // 1. Idle
  const idle = deriveTurnActivity({ messages: [], pending: [], t: zh })
  assert.equal(idle.phase, 'idle')
  assert.equal(idle.needsHeaderIndicator, false)

  // 2. Active runId before streaming message exists -> needsHeaderIndicator = true
  const preStream = deriveTurnActivity({ runId: 'r1', messages: [msg({ id: 'u1', role: 'user', content: 'hi' })], pending: [], t: zh })
  assert.equal(preStream.phase, 'thinking')
  assert.equal(preStream.label, '正在思考')
  assert.equal(preStream.needsHeaderIndicator, true)

  // 3. Active streaming message with empty content -> MessageRow owns indicator, so needsHeaderIndicator = false
  const emptyStream = deriveTurnActivity({
    runId: 'r1',
    messages: [msg({ id: 'a1', role: 'assistant', streaming: true, content: '' })],
    pending: [],
    t: zh,
  })
  assert.equal(emptyStream.phase, 'thinking')
  assert.equal(emptyStream.needsHeaderIndicator, false)

  // 4. Active tool execution
  const withTools = deriveTurnActivity({
    runId: 'r1',
    messages: [
      msg({
        id: 'a1',
        role: 'assistant',
        streaming: true,
        tools: [
          { id: 't1', name: 'list_dir', status: 'completed' },
          { id: 't2', name: 'read_file', status: 'running' },
        ],
      }),
    ],
    pending: [],
    t: zh,
  })
  assert.equal(withTools.phase, 'tool')
  assert.equal(withTools.label, '正在读取文件')
  assert.equal(withTools.activeToolCount, 1)
  assert.equal(withTools.totalToolCount, 2)

  // 5. Tools completed, awaiting final text synthesis
  const postTool = deriveTurnActivity({
    runId: 'r1',
    messages: [
      msg({
        id: 'a1',
        role: 'assistant',
        streaming: true,
        tools: [{ id: 't1', name: 'read_file', status: 'completed' }],
      }),
    ],
    pending: [],
    t: zh,
  })
  assert.equal(postTool.phase, 'thinking')
  assert.equal(postTool.label, '正在整理回复')

  // 6. Writing text
  const writing = deriveTurnActivity({
    runId: 'r1',
    messages: [msg({ id: 'a1', role: 'assistant', streaming: true, content: '已查到问题原因' })],
    pending: [],
    t: zh,
  })
  assert.equal(writing.phase, 'writing')
  assert.equal(writing.label, '正在回复')

  // 7. Approval / question / stopping priority
  const approvalPending: Pending[] = [
    { conversationId: 'c1', interactionId: 'i1', runId: 'r1', kind: 'approval', createdAt: 1 },
  ]
  const approval = deriveTurnActivity({ runId: 'r1', messages: [], pending: approvalPending, t: zh })
  assert.equal(approval.phase, 'approval')
  assert.equal(approval.needsHeaderIndicator, false)

  const stopping = deriveTurnActivity({ runId: 'r1', messages: [], pending: approvalPending, stopping: true, t: zh })
  assert.equal(stopping.phase, 'stopping')
})

test('shouldLoadOlderHistory guards cold opens, short lists, offline, and triggers near older edge', () => {
  // Cold open at bottom (offset = 0): do not auto-fetch even if list barely overflows
  assert.equal(
    shouldLoadOlderHistory({
      offset: 0,
      contentHeight: 900,
      viewportHeight: 800,
      hasMore: true,
      loading: false,
      online: true,
    }),
    false,
  )

  // Scrolled up near older edge (distance = 2200 - (1100 + 800) = 300 <= 600)
  assert.equal(
    shouldLoadOlderHistory({
      offset: 1100,
      contentHeight: 2200,
      viewportHeight: 800,
      hasMore: true,
      loading: false,
      online: true,
    }),
    true,
  )

  // Far from older edge (distance = 2200 - (400 + 800) = 1000 > 600)
  assert.equal(
    shouldLoadOlderHistory({
      offset: 400,
      contentHeight: 2200,
      viewportHeight: 800,
      hasMore: true,
      loading: false,
      online: true,
    }),
    false,
  )

  // Guards: offline / loading / no more / short content
  assert.equal(
    shouldLoadOlderHistory({ offset: 1100, contentHeight: 2200, viewportHeight: 800, hasMore: false, loading: false, online: true }),
    false,
  )
  assert.equal(
    shouldLoadOlderHistory({ offset: 1100, contentHeight: 2200, viewportHeight: 800, hasMore: true, loading: true, online: true }),
    false,
  )
  assert.equal(
    shouldLoadOlderHistory({ offset: 1100, contentHeight: 2200, viewportHeight: 800, hasMore: true, loading: false, online: false }),
    false,
  )
  assert.equal(
    shouldLoadOlderHistory({ offset: 50, contentHeight: 600, viewportHeight: 800, hasMore: true, loading: false, online: true }),
    false,
  )
})

test('deriveTurnActivity supports retry, compacting, connecting, and reasoning phases', () => {
  const retry = deriveTurnActivity({
    runId: 'r1',
    messages: [],
    pending: [],
    retryStatus: { attempt: 2, maxRetries: 5, retryAtMs: 2_000_000, reason: '429 rate limit' },
    t: zh,
  })
  assert.equal(retry.phase, 'retry')
  assert.equal(retry.label, '限流 · 重试 2/5')
  assert.equal(retry.detail, undefined)
  assert.equal(retry.retryAtMs, 2_000_000)

  // Host often appends `· retry 3/10` onto generic connection reasons — never duplicate or use parentheses
  const hostConnRetry = deriveTurnActivity({
    runId: 'r1',
    messages: [],
    pending: [],
    statusNote: 'Connection interrupted · retry 3/10',
    retryStatus: { attempt: 3, maxRetries: 10, retryAtMs: 3_000_000, reason: 'Connection interrupted · retry 3/10' },
    t: en,
  })
  assert.equal(hostConnRetry.phase, 'retry')
  assert.equal(hostConnRetry.label, 'Retrying 3/10')
  assert.equal(hostConnRetry.detail, undefined)
  assert.ok(!/[()（）]/.test(hostConnRetry.label))

  const zhConnRetry = deriveTurnActivity({
    runId: 'r1',
    messages: [],
    pending: [],
    statusNote: '请求中断（重试 3/10）',
    retryStatus: { attempt: 3, maxRetries: 10, retryAtMs: 3_000_000, reason: '请求中断（重试 3/10）' },
    t: zh,
  })
  assert.equal(zhConnRetry.label, '重试 3/10')
  assert.equal(zhConnRetry.detail, undefined)

  // Multi-tool label uses `· +N` without parentheses
  const multiTool = deriveTurnActivity({
    runId: 'r1',
    messages: [
      msg({
        id: 'a1',
        role: 'assistant',
        streaming: true,
        tools: [
          { id: 't1', name: 'read_file', status: 'running' },
          { id: 't2', name: 'grep_search', status: 'running' },
        ],
      }),
    ],
    pending: [],
    t: en,
  })
  assert.equal(multiTool.phase, 'tool')
  assert.equal(multiTool.label, 'Searching code · +1')
  assert.ok(!/[()（）]/.test(multiTool.label))

  const compacting = deriveTurnActivity({
    runId: 'r1',
    messages: [],
    pending: [],
    compacting: true,
    t: zh,
  })
  assert.equal(compacting.phase, 'compacting')
  assert.equal(compacting.label, '正在压缩上下文')

  const connecting = deriveTurnActivity({
    runId: 'r1',
    messages: [],
    pending: [],
    cliConnectingAgent: 'Claude Code',
    t: en,
  })
  assert.equal(connecting.phase, 'connecting')
  assert.equal(connecting.label, 'Starting Claude Code')

  const reasoning = deriveTurnActivity({
    runId: 'r1',
    messages: [msg({ id: 'a1', role: 'assistant', streaming: true, reasoning: '先检查类型定义\n再看调用点' })],
    pending: [],
    t: zh,
  })
  assert.equal(reasoning.phase, 'thinking')
  assert.equal(reasoning.hasReasoning, true)
  assert.equal(reasoning.needsHeaderIndicator, false)
})

test('sanitizeStatusText and formatRetryStatusLabel produce crisp single-line parenthesis-free labels', () => {
  assert.equal(sanitizeStatusText('Line 1\n  Line 2 (detail)'), 'Line 1 Line 2 · detail')
  assert.equal(sanitizeStatusText('重试中（3/10）'), '重试中 · 3/10')
  assert.equal(sanitizeStatusText('(429)  rate limit'), '429 rate limit')
  assert.equal(sanitizeStatusText('   '), undefined)

  assert.equal(
    formatRetryStatusLabel({ attempt: 3, maxRetries: 10, retryAtMs: 0, reason: 'Connection interrupted · retry 3/10' }, undefined, en),
    'Retrying 3/10',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 1, maxRetries: 5, retryAtMs: 0, reason: '429 Too Many Requests' }, undefined, en),
    'Rate limited · retry 1/5',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 2, maxRetries: 6, retryAtMs: 0, reason: '529 overloaded_error' }, undefined, en),
    'Overloaded · retry 2/6',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 2, maxRetries: 6, retryAtMs: 0, reason: '503 服务繁忙' }, undefined, zh),
    '服务繁忙 · 重试 2/6',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 1, maxRetries: 3, retryAtMs: 0, reason: 'Request timed out' }, undefined, en),
    'Timeout · retry 1/3',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 2, maxRetries: 4, retryAtMs: 0, reason: 'Upstream 502 (edge)' }, undefined, en),
    'Upstream 502 · edge · retry 2/4',
  )
  assert.equal(
    formatRetryStatusLabel({ attempt: 2, maxRetries: 4, retryAtMs: 0, reason: 'A very long raw upstream error message that should be dropped cleanly' }, undefined, en),
    'Retrying 2/4',
  )
})

test('reasoningTail and reasoningSummary format live and folded reasoning cleanly', () => {
  const raw = '\n\n# Step 1: check files\nLine 2\n\nLine 3\nLine 4\n'
  assert.equal(reasoningTail(raw, 3), 'Line 2\nLine 3\nLine 4')
  assert.equal(reasoningSummary(raw, zh), 'Step 1: check files')
  assert.equal(reasoningSummary('   \n  ', zh), '思考过程')
})

test('sanitizeStreamingInlineMarkdown prevents raw unfinished delimiters from flashing', () => {
  assert.equal(sanitizeStreamingInlineMarkdown('普通文本 **加粗中'), '普通文本 **加粗中**')
  assert.equal(sanitizeStreamingInlineMarkdown('已闭合 **加粗** 正常'), '已闭合 **加粗** 正常')
  assert.equal(sanitizeStreamingInlineMarkdown('调用 `usePacedText'), '调用 `usePacedText`')
  assert.equal(
    sanitizeStreamingInlineMarkdown('参考 [技术文档](https://kivio-desktop.xyz/docs'),
    '参考 技术文档',
  )
  assert.equal(
    sanitizeStreamingInlineMarkdown('完整 [技术文档](https://kivio-desktop.xyz/docs) 结束'),
    '完整 [技术文档](https://kivio-desktop.xyz/docs) 结束',
  )
  assert.equal(sanitizeStreamingInlineMarkdown('上一行 **正常**\n第二行 *'), '上一行 **正常**\n第二行 ')
  assert.equal(sanitizeStreamingInlineMarkdown('删除线 ~~未闭合'), '删除线 ~~未闭合~~')
  assert.equal(sanitizeStreamingInlineMarkdown('删除线 ~~已完成~~ 正常'), '删除线 ~~已完成~~ 正常')
})

test('applyEvent wires reasoning_delta, compaction, status_note retry, and cli_connection lifecycle', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 0,
      conversation: {
        id: 'c1',
        title: 'Test',
        revision: 1,
        updated_at: 1_700_000_000_000,
        messages: [],
      },
    },
    'c1',
  )

  const base = { protocolVersion: 1 as const, scope: 'run' as const, conversationId: 'c1', runId: 'r1', messageId: 'm1', baseRevision: 1 }

  assert.equal(applyEvent(win, { ...base, seq: 1, type: 'run_started', recovery: null }), 'changed')
  assert.equal(applyEvent(win, { ...base, seq: 2, type: 'cli_connection_updated', agent: 'Claude Code' }), 'changed')
  assert.equal(win.chat.cliConnectingAgent, 'Claude Code')

  assert.equal(applyEvent(win, { ...base, seq: 3, type: 'reasoning_delta', delta: '思考第一步', segment: null }), 'changed')
  assert.equal(win.chat.cliConnectingAgent, undefined)
  assert.equal(win.chat.messages[0]?.reasoning, '思考第一步')

  assert.equal(
    applyEvent(win, { ...base, seq: 4, type: 'compaction_updated', phase: 'running', trigger: 'auto', boundary: null }),
    'changed',
  )
  assert.equal(win.chat.compacting, true)

  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 5,
      type: 'status_note_updated',
      note: '触发速率限制',
      retry: { attempt: 1, maxRetries: 3, retryAtMs: 1_700_000_005_000, reason: '429' },
    }),
    'changed',
  )
  assert.equal(win.chat.statusNote, '触发速率限制')
  assert.equal(win.chat.retryStatus?.attempt, 1)

  assert.equal(
    applyEvent(win, { ...base, seq: 6, type: 'run_completed', full: '完成回复', conversationRevision: 2 }),
    'settled',
  )
  assert.equal(win.chat.messages[0]?.content, '完成回复')
  assert.equal(win.chat.messages[0]?.reasoning, '思考第一步')
  assert.equal(win.chat.compacting, false)
  assert.equal(win.chat.statusNote, undefined)
  assert.equal(win.chat.retryStatus, undefined)
})

test('readWindow and applyEvent parse html_render, artifacts, todos, plan, goal, contextUsage, and compaction markers', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 1,
      conversation: {
        id: 'c2',
        title: 'Rich Test',
        revision: 3,
        updated_at: 1_700_000_000_000,
        agent_runtime: { kind: 'external', externalAgentId: 'codex', externalModel: 'gpt-5', externalReasoning: 'high' },
        context_state: { reportedContextTokens: 48_200, contextWindowTokens: 200_000 },
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            content: '已为你生成可视化卡片和图表。',
            timestamp: 1_700_000_000_000,
            attachments: [{ name: 'preview.png', path: 'att-1.png', mime_type: 'image/png' }],
            artifacts: [{ id: 'art-1', name: 'chart.png', mime_type: 'image/png', path: '/data/artifacts/chart.png', size_bytes: 20480 }],
            tool_calls: [
              {
                id: 'tc-1',
                name: 'html_render',
                status: 'completed',
                structured_content: {
                  type: 'html_render',
                  attachmentId: 'htmlrender-12345678-1234-1234-1234-123456789abc',
                  title: '日度趋势看板',
                  height: 360,
                },
              },
              {
                id: 'tc-bad',
                name: 'html_render',
                status: 'completed',
                structured_content: {
                  type: 'html_render',
                  attachmentId: '../escape',
                  title: 'Blocked',
                },
              },
            ],
          },
        ],
      },
    },
    'c2',
  )

  assert.equal(win.chat.agentId, 'codex')
  assert.equal(win.chat.reasoningEffort, 'high')
  assert.equal(win.chat.contextUsage?.usedTokens, 48_200)
  assert.equal(win.chat.contextUsage?.contextWindowTokens, 200_000)
  assert.deepEqual(win.chat.messages[0]?.attachments?.[0], {
    name: 'preview.png',
    path: 'att-1.png',
    mimeType: 'image/png',
  })
  assert.equal(win.chat.messages[0]?.artifacts?.[0]?.name, 'chart.png')
  assert.deepEqual(win.chat.messages[0]?.tools?.[0]?.htmlRender, {
    attachmentId: 'htmlrender-12345678-1234-1234-1234-123456789abc',
    title: '日度趋势看板',
    height: 360,
  })
  assert.equal(win.chat.messages[0]?.tools?.[1]?.htmlRender, undefined)

  const base = { protocolVersion: 1 as const, scope: 'run' as const, conversationId: 'c2', runId: 'r2', messageId: 'm2', baseRevision: 3 }
  assert.equal(applyEvent(win, { ...base, seq: 1, type: 'run_started', recovery: null }), 'changed')
  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 2,
      type: 'todo_updated',
      todoState: {
        updatedAt: 1_700_000_001_000,
        items: [
          { id: 't1', content: '解析协议', description: null, status: 'completed', blocks: [], blockedBy: [], owner: null },
          { id: 't2', content: '渲染卡片', description: null, status: 'in_progress', blocks: [], blockedBy: [], owner: null },
        ],
      },
    }),
    'changed',
  )
  assert.equal(win.chat.todos?.length, 2)
  assert.equal(win.chat.todos?.[1]?.status, 'in_progress')

  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 3,
      type: 'plan_updated',
      planState: {
        mode: 'plan',
        status: 'draft',
        document: { id: 'doc-1', title: '实施方案', path: 'plan.md' },
        plan: '# 步骤一',
        updatedAt: 1_700_000_001_500,
      },
    }),
    'changed',
  )
  assert.equal(win.chat.plan?.title, '实施方案')
  assert.equal(win.chat.plan?.plan, '# 步骤一')

  assert.equal(
    applyEvent(win, {
      protocolVersion: 1,
      scope: 'conversation',
      conversationId: 'c2',
      revision: 4,
      type: 'goal_updated',
      goalState: {
        id: 'g1',
        version: 1,
        objective: '完成全端适配',
        status: 'active',
        criteria: [{ id: 'cr1', text: '类型检查通过', verified: true, evidence: 'tsc 0 errors', evidenceKind: null, evidenceRef: null }],
        statusReason: null,
        progressSummary: '1/1',
        progressRevision: 1,
        activeRunId: 'r2',
        automaticRuns: 1,
        noProgressRuns: 0,
        lastResponseFingerprint: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_002_000,
        completedAt: null,
        completedMessageId: null,
      },
    }),
    'changed',
  )
  assert.equal(win.chat.goal?.objective, '完成全端适配')
  assert.equal(win.chat.goal?.criteria[0]?.verified, true)

  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 4,
      type: 'context_usage_updated',
      usage: {
        usedTokens: 64_000,
        contextWindowTokens: 200_000,
        tokenCountSource: 'reported',
        cacheInputTokens: null,
        cacheReadTokens: 16_000,
        measurementSeq: 2,
        lifecycleId: 1,
      },
    }),
    'changed',
  )
  assert.equal(win.chat.contextUsage?.usedTokens, 64_000)
  assert.equal(win.chat.contextUsage?.cacheReadTokens, 16_000)

  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 5,
      type: 'compaction_updated',
      phase: 'completed',
      trigger: 'auto',
      boundary: {
        id: 'cmp-1',
        sourceUntilMessageId: 'm1',
        displayAfterMessageId: 'm1',
        tokenEstimateBefore: 120_000,
        tokenEstimateAfter: 34_000,
        summaryContent: '压缩了较早的工具输出',
        trigger: 'auto',
        createdAt: 1_700_000_003_000,
      },
    }),
    'changed',
  )
  assert.equal(win.chat.compacting, false)
  assert.equal(win.chat.compactions?.length, 1)
  assert.equal(win.chat.compactions?.[0]?.afterMessageId, 'm1')
  assert.equal(win.chat.compactions?.[0]?.afterTokens, 34_000)
})

test('readWindow parses real Host snake_case todo/plan/context/clear/attachment/runtime_locked and recover preserves artifacts & compaction', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 1,
      conversation: {
        id: 'c3',
        title: 'Snake Host',
        revision: 5,
        updated_at: 1_700_000_000_000,
        runtime_locked: true,
        agent_todo_state: {
          items: [{ id: 'td1', content: '核对协议', status: 'in_progress' }],
          updated_at: 1_700_000_000_000,
        },
        agent_plan_state: {
          mode: 'plan',
          status: 'draft',
          plan: '## 方案正文',
          updated_at: 1_700_000_000_000,
        },
        context_state: {
          reported_context_tokens: 91_500,
          context_window_tokens: 200_000,
          compaction_boundaries: [
            {
              id: 'cb-1',
              source_until_message_id: 'm1',
              display_after_message_id: 'm1',
              token_estimate_before: 140_000,
              token_estimate_after: 38_000,
              summary_content: '压缩早期上下文',
              trigger: 'auto',
              created_at: 1_700_000_000_000,
            },
          ],
          clear_boundaries: [
            {
              id: 'cl-1',
              source_until_message_id: 'm1',
              created_at: 1_700_000_010_000,
            },
          ],
        },
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            content: '已处理',
            timestamp: 1_700_000_000_000,
            attachments: [
              { id: 'a1', type: 'image', name: 'Clipboard', path: 'clip.png' },
              { id: 'a2', type: 'file', name: 'pasted.txt', path: 'memory://paste-1', content: '长文本正文' },
              { id: 'a3', type: 'folder', name: 'src', path: '/repo/src' },
            ],
            artifacts: [{ id: 'art-9', name: 'report.md', mime_type: 'text/markdown', path: '/data/artifacts/report.md' }],
          },
        ],
      },
    },
    'c3',
  )

  assert.equal(win.chat.runtimeLocked, true)
  assert.equal(win.chat.todos?.[0]?.content, '核对协议')
  assert.equal(win.chat.plan?.plan, '## 方案正文')
  assert.equal(win.chat.contextUsage?.usedTokens, 91_500)
  assert.equal(win.chat.contextUsage?.contextWindowTokens, 200_000)
  assert.equal(win.chat.compactions?.length, 2)
  assert.equal(win.chat.compactions?.[0]?.kind, 'compaction')
  assert.equal(win.chat.compactions?.[0]?.afterTokens, 38_000)
  assert.equal(win.chat.compactions?.[1]?.kind, 'clear')
  assert.equal(win.chat.compactions?.[1]?.afterMessageId, 'm1')
  assert.equal(win.chat.messages[0]?.attachments?.[1]?.content, '长文本正文')
  assert.equal(win.chat.messages[0]?.attachments?.[2]?.mimeType, 'folder')

  // Simulate reconnect snapshot recovery on an existing message with artifacts/attachments and a new compaction boundary
  const recovered = recover(win, {
    protocolVersion: 1,
    conversationRevision: 5,
    missingRunIds: [],
    runs: [
      {
        kind: 'snapshot',
        snapshot: {
          protocolVersion: 1,
          conversationId: 'c3',
          runId: 'r9',
          messageId: 'm1',
          lastSeq: 3,
          baseRevision: 5,
          recovery: null,
          status: 'running',
          content: '继续流式输出',
          reasoning: '',
          segments: [],
          tools: [],
          contextUsage: null,
          subagents: [],
          compaction: {
            type: 'compaction_updated',
            phase: 'completed',
            trigger: 'auto',
            boundary: {
              id: 'cb-2',
              sourceUntilMessageId: 'm1',
              displayAfterMessageId: 'm1',
              tokenEstimateBefore: 160_000,
              tokenEstimateAfter: 42_000,
              summaryContent: '二次压缩',
              trigger: 'auto',
              createdAt: 1_700_000_020_000,
            },
          },
          todoState: null,
          planState: null,
          pendingInteractions: [],
          warnings: [],
          statusNote: null,
          terminal: null,
        },
      },
    ],
  })
  assert.equal(recovered, true)
  assert.equal(win.chat.messages[0]?.artifacts?.[0]?.name, 'report.md')
  assert.equal(win.chat.messages[0]?.attachments?.[1]?.content, '长文本正文')
  assert.equal(win.chat.compactions?.some((c) => c.id === 'cb-2' && c.afterTokens === 42_000), true)
})

test('friendlyToolLabel and extractConciseToolDetail strip _meta envelopes and recognize CLI/OS paths', () => {
  // Reproduces Screenshots 2 & 3 (`Execute command`, `mnt/c/...`, `{"_meta":{"x.ai/tool":{"inpu...`)
  assert.equal(friendlyToolLabel('Execute command', zh).zhVerb, '正在执行命令')
  assert.equal(friendlyToolLabel('Execute command', en).enVerb, 'Running command')
  assert.equal(
    friendlyToolLabel('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile', zh).zhVerb,
    '正在执行命令',
  )
  assert.equal(friendlyToolLabel('mnt/c/Windows/System32/cmd.exe', zh).zhVerb, '正在执行命令')
  assert.equal(friendlyToolLabel('cua-driver', zh).zhVerb, '正在操作桌面')

  const grokWrapped = JSON.stringify({
    _meta: {
      'x.ai/tool': {
        input: {
          command: 'screencapture -x /tmp/desktop.png',
        },
      },
    },
  })
  assert.equal(extractConciseToolDetail(grokWrapped, 'Execute command'), 'screencapture -x /tmp/desktop.png')
  assert.equal(cleanToolArgumentsForDisplay(grokWrapped), 'screencapture -x /tmp/desktop.png')

  // Partial streaming JSON before target field arrives must NEVER leak raw `{"_meta":...` onto the header
  assert.equal(extractConciseToolDetail('{"_meta":{"x.ai/tool":{"inpu', 'Execute command'), undefined)
  assert.equal(cleanToolArgumentsForDisplay('{"_meta":{"x.ai/tool":{"inpu'), undefined)

  // Partial streaming JSON once `"command": "..."` starts streaming extracts the live command cleanly
  assert.equal(
    extractConciseToolDetail('{"_meta":{"x.ai/tool":{"input":{"command":"ls -la /Users', 'Execute command'),
    'ls -la /Users',
  )
})

test('builtin thinking_level, delegationRows parentMessageId, and goal criterion ID fallback round-trip through readCache', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 1,
      history_source: 'main',
      conversation: {
        id: 'conv_builtin',
        title: '内置对话',
        revision: 4,
        updated_at: 1_700_000_000,
        agent_runtime: { kind: 'builtin' },
        model: 'claude-sonnet-4-5',
        thinking_level: 'medium',
        goal_state: {
          id: 'goal_1',
          objective: '完成验证',
          status: 'active',
          updated_at: 1_700_000_000,
          criteria: [{ text: '无 id 的验收项也能安全落盘', verified: true }],
        },
        agent_plan_state: {
          mode: 'plan',
          status: 'approved',
          plan: '# Plan',
          document: { title: '方案', path: 'docs/plan.md' },
          updated_at: 1_700_000_000,
        },
        messages: [
          {
            id: 'msg_550e8400-e29b-41d4-a716-446655440000',
            role: 'assistant',
            content: '已完成',
            timestamp: 1_700_000_000,
          },
        ],
      },
    },
    'conv_builtin',
  )

  assert.equal(win.chat.agentId, 'builtin')
  assert.equal(win.chat.reasoningEffort, 'medium')
  assert.equal(win.chat.goal?.criteria[0]?.id, 'criterion_0')

  const subs = delegationRows(
    {
      children: [
        {
          taskId: 'task_1',
          currentTaskId: 'task_1',
          threadId: 'conv_child',
          parentMessageId: 'msg_550e8400-e29b-41d4-a716-446655440000',
          title: '子任务',
          status: 'completed',
          createdAt: 1_700_000_000,
        },
      ],
    },
    'conv_builtin',
  )
  assert.equal(subs[0]?.parentMessageId, 'msg_550e8400-e29b-41d4-a716-446655440000')
  assert.equal(subs[0]?.createdAt, 1_700_000_000_000)

  const cached = readCache(
    JSON.parse(
      JSON.stringify({
        schema: 1,
        key: 'host1',
        environmentId: 'env1',
        lastSync: 1_700_000_000_000,
        unread: 0,
        shell: { sequence: 1, projects: [], sets: [], bots: [], threads: [] },
        tasks: [],
        notices: [],
        pending: [],
        chats: {
          conv_builtin: {
            ...win.chat,
            subagents: subs,
          },
        },
      }),
    ),
    'host1',
    'env1',
  )
  assert.equal(cached.chats.conv_builtin?.subagents[0]?.parentMessageId, 'msg_550e8400-e29b-41d4-a716-446655440000')
  assert.equal(cached.chats.conv_builtin?.reasoningEffort, 'medium')
})

test('long reply (>512B) run_completed with empty full never wipes streamed body, settles tools/subagents, and keeps stable message id', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 1,
      conversation: {
        id: 'c_long',
        title: 'Long Stream',
        revision: 1,
        updated_at: 1_700_000_000_000,
        messages: [
          {
            id: 'msg_user_1',
            role: 'user',
            content: '请详细分析整套流式渲染管线',
            timestamp: 1_700_000_000,
          },
        ],
      },
    },
    'c_long',
  )

  const base = {
    protocolVersion: 1 as const,
    scope: 'run' as const,
    conversationId: 'c_long',
    runId: 'run_long',
    messageId: 'msg_assistant_1',
    baseRevision: 1,
  }

  assert.equal(applyEvent(win, { ...base, seq: 1, type: 'run_started', recovery: null }), 'changed')
  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 2,
      type: 'status_note_updated',
      note: '上游拥塞，正在重试',
      retry: { attempt: 1, maxRetries: 3, retryAtMs: 1_700_000_005_000, reason: '429' },
    }),
    'changed',
  )
  assert.equal(win.chat.retryStatus?.attempt, 1)

  // First non-empty delta clears stale retryStatus/statusNote automatically (matches Rust fold_snapshot)
  const longBody = '这是一段超过 512 字节的完整流式正文。'.repeat(24)
  assert.ok(Buffer.byteLength(longBody, 'utf8') > 512)
  assert.equal(
    applyEvent(win, { ...base, seq: 3, type: 'text_delta', delta: longBody, segment: null }),
    'changed',
  )
  assert.equal(win.chat.retryStatus, undefined)
  assert.equal(win.chat.statusNote, undefined)

  // Active tool and in-turn subagent during the run
  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 4,
      type: 'tool_updated',
      tool: {
        id: 'tc_1',
        name: 'read_file',
        source: 'native',
        serverId: null,
        status: 'running',
        argumentsPreview: '{"path":"src/core/chat.ts"}',
        resultPreview: null,
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
        round: 1,
        sensitive: false,
        artifacts: [],
        traceId: null,
        spanId: null,
        structuredContent: null,
      },
    }),
    'changed',
  )
  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 5,
      type: 'subagent_updated',
      parentToolCallId: 'tc_1',
      taskId: 'sub_1',
      name: 'Researcher',
      model: 'gpt-5',
      depth: 1,
      status: 'running',
      preview: 'Reading files',
      steps: ['Reading files'],
    }),
    'changed',
  )

  // Desktop `terminal_content` sends `full: ""` for answers > 512 bytes!
  assert.equal(
    applyEvent(win, { ...base, seq: 6, type: 'run_completed', full: '', conversationRevision: 2 }),
    'settled',
  )

  assert.equal(win.chat.messages.length, 2)
  const settledMsg = win.chat.messages[1]!
  assert.equal(settledMsg.id, 'msg_assistant_1')
  assert.equal(settledMsg.streaming, false)
  assert.equal(settledMsg.content, longBody)
  assert.equal(settledMsg.tools?.[0]?.status, 'completed')

  // In-turn subagent is settled and anchored to msg_assistant_1, never leaking to headerSubagents
  assert.equal(win.chat.subagents[0]?.parentMessageId, 'msg_assistant_1')
  assert.equal(win.chat.subagents[0]?.status, 'completed')
  const placement = partitionTimelineSubagents({
    subagents: win.chat.subagents,
    invertedMessages: win.chat.messages.slice().reverse(),
    activeRunId: win.chat.runId,
  })
  assert.equal(placement.headerSubagents.length, 0)
  assert.equal(placement.byMessageId.get('msg_assistant_1')?.length, 1)
})

test('recover preserves streamed body on terminal snapshot with empty full and stream_attempt_discarded truncates in-place', () => {
  const win = readWindow(
    {
      success: true,
      history_start: 0,
      history_total: 0,
      conversation: {
        id: 'c_rec',
        title: 'Recover',
        revision: 1,
        updated_at: 1_700_000_000_000,
        messages: [],
      },
    },
    'c_rec',
  )

  const base = {
    protocolVersion: 1 as const,
    scope: 'run' as const,
    conversationId: 'c_rec',
    runId: 'r_rec',
    messageId: 'm_rec',
    baseRevision: 1,
  }
  assert.equal(applyEvent(win, { ...base, seq: 1, type: 'run_started', recovery: null }), 'changed')
  assert.equal(applyEvent(win, { ...base, seq: 2, type: 'text_delta', delta: '保留前缀🚀丢弃尾部', segment: null }), 'changed')
  assert.equal(
    applyEvent(win, {
      ...base,
      seq: 3,
      type: 'stream_attempt_discarded',
      textChars: 4,
      reasoningChars: 0,
      segmentIds: [],
      toolIds: [],
    }),
    'changed',
  )
  assert.equal(win.chat.messages[0]?.content, '保留前缀🚀')
  assert.equal(applyEvent(win, { ...base, seq: 4, type: 'text_delta', delta: '重试成功正文', segment: null }), 'changed')
  assert.equal(win.chat.messages[0]?.content, '保留前缀🚀重试成功正文')

  // Snapshot recovery when terminal.full is "" (>512B contract) keeps snapshot/existing content
  const ok = recover(win, {
    protocolVersion: 1,
    conversationRevision: 2,
    missingRunIds: [],
    runs: [
      {
        kind: 'snapshot',
        snapshot: {
          protocolVersion: 1,
          conversationId: 'c_rec',
          runId: 'r_rec',
          messageId: 'm_rec',
          lastSeq: 5,
          baseRevision: 1,
          recovery: null,
          status: 'completed',
          content: '保留前缀🚀重试成功正文（完整快照）',
          reasoning: '',
          segments: [],
          tools: [],
          contextUsage: null,
          subagents: [],
          compaction: null,
          todoState: null,
          planState: null,
          pendingInteractions: [],
          warnings: [],
          statusNote: null,
          terminal: { type: 'run_completed', full: '', conversationRevision: 2 },
        },
      },
    ],
  })
  assert.equal(ok, true)
  assert.equal(win.chat.messages[0]?.content, '保留前缀🚀重试成功正文（完整快照）')
  assert.equal(win.chat.messages[0]?.streaming, false)
})

test('buildInterleavedTurnBlocks keeps layout stable when reasoning precedes [text, tool, text] across stream and settled', () => {
  const tools = [{ id: 'tool_1', name: 'read_file', status: 'completed' }]
  const segments = [
    { id: 'seg_r1', kind: 'reasoning' as const, phase: 'tool_loop', order: 1, text: '先检查配置文件' },
    { id: 'seg_t1', kind: 'text' as const, phase: 'tool_loop', order: 2, text: '我先读取配置看下。' },
    { id: 'seg_tool_1', kind: 'tool' as const, phase: 'tool_loop', order: 3, toolCallId: 'tool_1' },
    { id: 'seg_r2', kind: 'reasoning' as const, phase: 'synthesis', order: 4, text: '确认字段无误' },
    { id: 'seg_t2', kind: 'text' as const, phase: 'answer', order: 5, text: '检查完成，一切正常。' },
  ]
  const blocks = buildInterleavedTurnBlocks(segments, tools, '先检查配置文件\n确认字段无误')
  assert.ok(blocks)
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['work', 'text', 'work', 'work', 'text'],
  )
  assert.equal(blocks[0]?.kind === 'work' ? blocks[0].reasoning : '', '先检查配置文件')
  assert.equal(blocks[1]?.kind === 'text' ? blocks[1].text : '', '我先读取配置看下。')
  // One disclosure owns both groups. Opening it must not move the second
  // thought above the tool that produced the evidence it talks about.
  assert.equal(blocks[2]?.kind === 'work' ? blocks[2].tools[0]?.id : '', 'tool_1')
  assert.equal(blocks[3]?.kind === 'work' ? blocks[3].reasoning : '', '确认字段无误')
  assert.equal(blocks[4]?.kind === 'text' ? blocks[4].text : '', '检查完成，一切正常。')
  for (const streaming of [true, false]) {
    const replay = buildInterleavedTurnBlocks(segments, tools, undefined, {
      streaming, content: '检查完成，一切正常。',
    })
    assert.deepEqual(replay, blocks)
  }

  // Standard [work, text] turn without text-before-work stays non-interleaved (null)
  const simple = buildInterleavedTurnBlocks(
    [
      { id: 'seg_r1', kind: 'reasoning', phase: 'tool_loop', order: 1, text: '思考' },
      { id: 'seg_tool_1', kind: 'tool', phase: 'tool_loop', order: 2, toolCallId: 'tool_1' },
      { id: 'seg_t2', kind: 'text', phase: 'answer', order: 3, text: '直接给出最终结论。' },
    ],
    tools,
    '思考',
  )
  assert.equal(simple, null)
})

test('sanitizeStreamingInlineMarkdown and trimStreamingCodeBody suppress unfinished artifact links, images, italic/math, bare hashes, and partial closing fences', () => {
  assert.equal(
    sanitizeStreamingInlineMarkdown('已静默记录到 [inspections.md](artifact:art_b275c8ee'),
    '已静默记录到 inspections.md',
  )
  assert.equal(
    sanitizeStreamingInlineMarkdown('附图：![架构图](https://cdn.example.com/arch'),
    '附图：',
  )
  assert.equal(sanitizeStreamingInlineMarkdown('双下划线 __未闭合'), '双下划线 __未闭合__')
  assert.equal(sanitizeStreamingInlineMarkdown('斜体 *强调中'), '斜体 *强调中*')
  assert.equal(sanitizeStreamingInlineMarkdown('公式 \\(E = mc^2'), '公式 \\(E = mc^2\\)')
  assert.equal(sanitizeStreamingInlineMarkdown('第一段\n###'), '第一段')
  assert.equal(sanitizeStreamingInlineMarkdown('### 标题'), '### 标题')
  assert.equal(trimStreamingCodeBody('const a = 1;\n``'), 'const a = 1;')
  assert.equal(trimStreamingCodeBody('const a = 1;\n  ~ '), 'const a = 1;')
  assert.equal(trimStreamingCodeBody('const a = 1;\nreturn a;'), 'const a = 1;\nreturn a;')
})

test('friendlyToolLabel and extractConciseToolDetail suppress boilerplate MCP tool call detail', () => {
  const en = (_z: string, e: string) => e
  const zh = (z: string, _e: string) => z
  assert.equal(friendlyToolLabel('MCP Tool', en).noun, 'MCP tool')
  assert.equal(friendlyToolLabel('MCP Tool', zh).noun, 'MCP 工具')
  assert.equal(extractConciseToolDetail(JSON.stringify({ description: 'tool call' }), 'MCP Tool'), undefined)
  assert.equal(extractConciseToolDetail('tool call', 'MCP Tool'), undefined)
  assert.equal(extractConciseToolDetail(JSON.stringify({ query: 'health check' }), 'MCP Tool'), 'health check')
})

test('resolveToolDisplay unwraps agy 1.6.1 call_mcp_tool, classic Kivio MCP, third-party MCP, and htmlRender cleanly', () => {
  // 1. MCP Tool tool_search on Kivio-server matches mcp__Kivio-server__tool_search
  const agySearch = {
    id: 't_search',
    name: 'MCP Tool tool_search',
    source: 'external_cli',
    status: 'running',
    structured: {
      sessionUpdate: 'tool_call',
      name: 'call_mcp_tool',
      rawInput: {
        ServerName: 'Kivio-server',
        ToolName: 'tool_search',
        Arguments: { query: 'html_render' },
      },
    },
  }
  const classicSearch = {
    id: 't_classic_search',
    name: 'mcp__Kivio-server__tool_search',
    serverId: 'Kivio-server',
    status: 'completed',
    arguments: JSON.stringify({ query: 'html_render' }),
  }
  const agySearchRes = resolveToolDisplay(agySearch)
  const classicSearchRes = resolveToolDisplay(classicSearch)
  assert.equal(agySearchRes.effectiveName, 'tool_search')
  assert.equal(agySearchRes.isKivioMcp, true)
  assert.deepEqual(friendlyToolLabel(agySearchRes.effectiveName, zh), friendlyToolLabel(classicSearchRes.effectiveName, zh))
  assert.equal(friendlyToolLabel(agySearchRes.effectiveName, zh).zhVerb, '正在搜索工具')
  assert.equal(friendlyToolLabel(agySearchRes.effectiveName, en).enVerb, 'Searching tools')
  assert.equal(extractConciseToolDetailForTool(agySearch, agySearchRes), 'html_render')
  assert.equal(extractConciseToolDetailForTool(classicSearch, classicSearchRes), 'html_render')

  // 2. MCP Tool tool_call -> inner Kivio tool matches mcp__Kivio-server__*
  const agyToolCall = {
    id: 't_tc',
    name: 'MCP Tool tool_call',
    source: 'external_cli',
    status: 'running',
    structured: {
      sessionUpdate: 'tool_call',
      name: 'call_mcp_tool',
      rawInput: {
        ServerName: 'Kivio-server',
        ToolName: 'tool_call',
        Arguments: { name: 'kivio_web_search', arguments: { query: 'React Native 0.88' } },
      },
    },
  }
  const agyTcRes = resolveToolDisplay(agyToolCall)
  assert.equal(agyTcRes.effectiveName, 'kivio_web_search')
  assert.equal(agyTcRes.isKivioMcp, true)
  assert.deepEqual(friendlyToolLabel(agyTcRes.effectiveName, en), friendlyToolLabel('mcp__Kivio-server__kivio_web_search', en))
  assert.equal(extractConciseToolDetailForTool(agyToolCall, agyTcRes), 'React Native 0.88')

  // Live streaming activity uses the unwrapped tool label
  const liveActivity = deriveTurnActivity({
    runId: 'r_agy',
    messages: [msg({ id: 'a_agy', role: 'assistant', streaming: true, tools: [agyToolCall] })],
    pending: [],
    t: zh,
  })
  assert.equal(liveActivity.phase, 'tool')
  assert.equal(liveActivity.label, '正在检索网页')

  // 3. MCP Tool tool_call carrying htmlRender displays Render HTML + title even when structured was replaced
  const agyHtmlTool = {
    id: 't_html',
    name: 'MCP Tool tool_call',
    source: 'external_cli',
    status: 'completed',
    htmlRender: {
      attachmentId: 'htmlrender-12345678-1234-1234-1234-123456789abc',
      title: '季度趋势看板',
      height: 1360,
    },
  }
  const agyHtmlRes = resolveToolDisplay(agyHtmlTool)
  assert.equal(agyHtmlRes.effectiveName, 'html_render')
  assert.equal(agyHtmlRes.isKivioMcp, true)
  assert.equal(friendlyToolLabel(agyHtmlRes.effectiveName, zh).zhVerb, '正在渲染页面')
  assert.equal(friendlyToolLabel(agyHtmlRes.effectiveName, en).enVerb, 'Rendering HTML')
  assert.equal(extractConciseToolDetailForTool(agyHtmlTool, agyHtmlRes), '季度趋势看板')

  // 4. Third-party MCP call_mcp_tool unwraps cleanly from arguments without marking isKivioMcp
  const stitchTool = {
    id: 't_stitch',
    name: 'MCP Tool create_project',
    source: 'external_cli',
    status: 'completed',
    arguments: JSON.stringify({
      ServerName: 'stitch',
      ToolName: 'create_project',
      Arguments: { title: 'Dashboard Mockup' },
    }),
  }
  const stitchRes = resolveToolDisplay(stitchTool)
  assert.equal(stitchRes.effectiveName, 'create_project')
  assert.equal(stitchRes.serverName, 'stitch')
  assert.equal(stitchRes.isKivioMcp, false)
  assert.equal(friendlyToolLabel(stitchRes.effectiveName, en).noun, 'create project')
  assert.equal(extractConciseToolDetailForTool(stitchTool, stitchRes), 'Dashboard Mockup')
})
