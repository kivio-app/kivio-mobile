import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEvent, eventValue, readWindow } from '../core/chat'
import type { Message } from '../core/types'
import { buildSlashSuggestions } from './composerTokens'
import { canInjectFollowUp, enqueueFollowUp, removeQueuedFollowUp } from './followUpQueue'
import { projectOptimisticTimeline } from './optimisticTimeline'
import { effortPicker, effortStops } from './phoneSelection'
import {
  isPersistentCommand, linkEffort, linkMessage, persistentDuration, persistentRestriction, persistentTurn, removePersistentCommand, withPersistentStop,
} from './persistentMode'

const builtin = { agentId: 'builtin' }
const request = '/persistent 核对并运行测试'
const stamp = 1_785_300_000_000
const user: Message = { id: 'm1', role: 'user', content: request, createdAt: stamp }

test('Link normalizes only complete leading commands on the built-in agent', () => {
  for (const text of [' /GOAL   核对并运行测试 ', '\n/Persistent\t核对并运行测试', request]) {
    assert.deepEqual(linkMessage(builtin, text), { content: request })
    assert.deepEqual(linkMessage(builtin, text, true), { content: request })
    assert.equal(removePersistentCommand(text).trim(), '核对并运行测试')
    for (const agentId of ['chat', 'codex', 'claude', undefined]) {
      assert.deepEqual(linkMessage({ agentId }, text), { content: text })
    }
  }
  for (const text of ['讨论 /goal', '/goals x', '/goal/file', '/persistent.md', '> /goal x', '$goal', '\u0060/goal x\u0060']) {
    assert.equal(isPersistentCommand(text), false)
    assert.deepEqual(linkMessage(builtin, text), { content: text })
  }
})

test('a quote cannot opt in; typing or selecting the mode preserves the task and quote', () => {
  const quote = '> /goal 引用示例'
  assert.equal(linkMessage(builtin, '  说明  ', false, quote).content, quote + '\n\n说明')
  assert.equal(linkMessage(builtin, '说明', true, quote).content, '/persistent ' + quote + '\n\n说明')
  assert.equal(linkMessage(builtin, '/goal 说明', true, quote).content, '/persistent 说明\n\n' + quote)
  assert.equal(linkMessage(builtin, '', true, quote).issue, 'task')
  assert.equal(linkMessage(builtin, ' /GoAl ', false, quote).issue, 'alias')
  assert.equal(linkMessage(builtin, ' /persistent\n').issue, 'task')
  assert.deepEqual(linkMessage(builtin, ''), { content: '' }) // ordinary attachments
  assert.deepEqual(linkMessage(builtin, '下一轮'), { content: '下一轮' })
})

function windowFor(extra = {}) {
  return readWindow({
    success: true, history_total: 1, history_start: 0, history_source: 'local',
    conversation: {
      id: 'conv', revision: 2, agent_runtime: { kind: 'builtin' },
      messages: [{ ...user, timestamp: stamp }], ...extra,
    },
  }, 'conv')
}

test('Link reads both desktop wire spellings and explains temporary incompatibilities', () => {
  const models = [{ provider_id: 'a', model: 'first' }, { provider_id: 'a', model: 'second' }]
  for (const extra of [{ reply_models: models }, { replyModels: models, agent_runtime: undefined, agentRuntime: { kind: 'builtin' } }]) {
    const { chat } = windowFor(extra)
    assert.equal(chat.replyModelCount, 2)
    assert.equal(linkMessage(chat, request).issue, 'multiple')
    assert.equal(linkMessage(chat, '普通问题').issue, undefined)
  }
  const { chat } = windowFor({ agent_plan_state: { mode: 'plan', status: 'draft', updated_at: 1 } })
  assert.equal(linkMessage(chat, '检查', true).issue, 'plan')
  assert.equal(linkMessage({ ...builtin, botId: 'bot' }, '/goal task').issue, 'bot')
  assert.equal(persistentRestriction(windowFor({ reply_models: models.slice(0, 1) }).chat), undefined)
})

test('only the live turn starts the orbit; cancellation, older turns and delivery issues do not', () => {
  const w = windowFor()
  const event = { protocolVersion: 1, scope: 'run', conversationId: 'conv', runId: 'run', messageId: 'out', baseRevision: 2 }
  const current = () => persistentTurn(w.chat, w.chat.messages.slice().reverse(), new Map())
  assert.equal(current(), undefined)
  applyEvent(w, eventValue({ ...event, type: 'run_started', seq: 1, recovery: null }))
  assert.deepEqual(current(), { runId: 'run', startedAt: stamp })
  assert.equal(persistentTurn(w.chat, [{ ...user, content: '下一轮' }, user], new Map()), undefined)
  assert.equal(persistentTurn(w.chat, [user], new Map([[user.id, 'paused']])), undefined)
  assert.equal(persistentTurn(w.chat, [{ ...user, role: 'assistant' }, user], new Map()), undefined)
  assert.equal(persistentTurn({ ...w.chat, agentId: 'codex' }, [user], new Map()), undefined)
  applyEvent(w, eventValue({ ...event, type: 'run_cancelled', seq: 2, full: '', conversationRevision: 3 }))
  assert.equal(current(), undefined)
})

test('a desktop Persistent turn wins over reasoning and cannot edit the draft or leak to the next turn', () => {
  const draft = { scope: 'conv', active: true, toggle: () => assert.fail('display must never toggle') }
  for (const reasoning of ['xhigh', 'medium', undefined]) {
    const w = windowFor({ thinking_level: reasoning })
    const event = { protocolVersion: 1, scope: 'run', conversationId: 'conv', runId: 'a', messageId: 'out', baseRevision: 2 }
    applyEvent(w, eventValue({ ...event, type: 'run_started', seq: 1, recovery: null }))
    const turn = persistentTurn(w.chat, w.chat.messages.slice().reverse(), new Map())
    const live = linkEffort(w.chat.reasoningEffort, undefined, w.chat.runId, turn)
    assert.equal(live.display, 'persistent')
    assert.equal(live.turn?.runId, 'a')
    assert.equal(live.reasoning, reasoning)
    assert.equal(live.picker, undefined)
    assert.equal(live.running, true)
    applyEvent(w, eventValue({ ...event, type: 'run_cancelled', seq: 2, full: '', conversationRevision: 3 }))
    const idle = linkEffort(w.chat.reasoningEffort, undefined, w.chat.runId, turn)
    assert.equal(idle.display, reasoning)
    assert.equal(idle.turn, undefined)
    assert.equal(idle.running, false)
    const normal = linkEffort(reasoning, draft, 'b', turn)
    assert.equal(normal.display, reasoning)
    assert.equal(normal.picker, undefined)
    assert.equal(normal.turn, undefined)
    assert.equal(normal.running, true)
  }
  assert.equal(linkEffort('high', draft).display, 'persistent')
  assert.equal(linkEffort('high', draft).picker, draft)
})

test('optimistic send waits for a run ID and survives desktop echo with no duplicate', () => {
  const send = { messageId: user.id, text: request, uploads: [], createdAt: stamp }
  for (const serverMessages of [[], [user]]) {
    const timeline = projectOptimisticTimeline({ conversationId: 'c', serverMessages, localSends: [send] })
    assert.equal(timeline.invertedMessages.length, 1)
    assert.equal(persistentTurn(builtin, timeline.invertedMessages, timeline.issuesByMessageId), undefined)
    assert.equal(persistentTurn({ ...builtin, runId: 'r' }, timeline.invertedMessages, timeline.issuesByMessageId)?.startedAt, stamp)
  }
})

test('Persistent cannot be sent as a steering instruction or an injected follow-up', () => {
  const item = enqueueFollowUp('persistent-queue', { text: request, persistent: true })
  assert.equal(canInjectFollowUp('builtin', item), false)
  assert.equal(canInjectFollowUp('codex', item), false)
  assert.equal(removeQueuedFollowUp('persistent-queue', item.id)?.text, request)
  assert.equal(canInjectFollowUp('builtin', { uploads: [] }), true)
})

test('the infinity stop is local and does not change the current provider effort', () => {
  const writes: string[] = []
  const { rows } = effortPicker({ values: ['low', 'high'], selected: 'high' }, v => writes.push(v))
  const steps = effortStops(rows)
  const picker = { scope: 's', active: false, toggle: () => writes.push('toggle') }
  const initial = withPersistentStop(steps, rows.at(-1), picker)
  assert.equal(initial.levels.at(-1)?.key, 'persistent')
  initial.levels.at(-1)!.run()
  assert.deepEqual(writes, ['toggle'])
  const on = withPersistentStop(steps, rows.at(-1), { ...picker, active: true })
  assert.deepEqual(on.levels.map(s => s.checked), [false, false, true])
  on.levels[1]!.run()
  assert.deepEqual(writes, ['toggle', 'toggle'])
  on.levels[0]!.run()
  assert.deepEqual(writes, ['toggle', 'toggle', 'toggle', 'low'])
  assert.equal(steps[1]?.checked, true)
  assert.equal(withPersistentStop(steps, undefined, { ...picker, restriction: 'plan' }).levels, steps)
})

test('slash completion maps the built-in alias only at the start and keeps external commands', () => {
  const opts = { trigger: '/' as const, query: 'goal', canDock: true, canTerminal: false, canUpload: false,
    zh: true, persistent: true, skills: [], externalCommands: [] }
  assert.equal(buildSlashSuggestions(opts)[0]?.slash, '/persistent')
  assert.equal(buildSlashSuggestions({ ...opts, externalCommands: [{ name: 'goal', slash: '/goal' }] })[0]?.slash, '/persistent')
  assert.equal(buildSlashSuggestions({ ...opts, atMessageStart: false }).some(x => x.slash === '/persistent'), false)
  assert.equal(buildSlashSuggestions({ ...opts, persistent: false }).some(x => x.slash === '/goal'), false)
  assert.equal(buildSlashSuggestions({ ...opts, persistent: false, externalCommands: [{ name: 'goal', slash: '/goal' }] })[0]?.slash, '/goal')
})

test('Persistent uses the desktop time units across locales and clock boundaries', () => {
  assert.equal(persistentDuration(-500, false), '0\u2009s')
  assert.equal(persistentDuration(59_999, true), '59\u2009秒')
  assert.equal(persistentDuration(60_000, true), '1\u2009分钟\u20020\u2009秒')
  assert.equal(persistentDuration(2_525_000, false), '42\u2009m\u20025\u2009s')
  assert.equal(persistentDuration(3_601_000, false), '1\u2009h\u20020\u2009m\u20021\u2009s')
  assert.equal(persistentDuration(12_842_000, true), '3\u2009小时\u200234\u2009分钟\u20022\u2009秒')
})
