import assert from 'node:assert/strict'
import test from 'node:test'
import type { Progress, ToolEvent } from '../../modules/kivio-agent'
import { progressDelay, searchHistoryTitle, workDisclosure } from './phoneWork'
import { traceGroups } from './phoneTrace'
import { incompleteTask, phoneActivity } from './phoneVisual'
import { phoneReplyContent } from './phoneTaskTurn'
import { safeTextPrefix, streamFrame, StreamPacer } from './streamMotion'

const zh = (cn: string) => cn
const turn = { prompt: 'Compare the two articles', recordId: 'r' }
const plan: ToolEvent = { id: 'p', kind: 'plan', state: 'done' }
const lookup: ToolEvent = { id: 's', kind: 'search', state: 'running' }
const done: ToolEvent = { ...lookup, state: 'done', count: 2 }
const groups = (...activity: ToolEvent[]) => traceGroups(phoneActivity({ ...turn, activity }).rows, zh).groups
const work = { busy: true, replying: false, groups: groups(plan) }

test('a web answer has one neutral history title and retains the actual evidence receipts', () => {
  for (const state of ['done', 'partial', 'failed'] as const) {
    const item = { ...done, state }
    const answer = { ...turn, text: 'A supported result', completed: state === 'done', activity: [plan, item] }
    const { receipts } = phoneActivity(answer)
    assert.equal(searchHistoryTitle(answer, receipts, zh), '搜索记录')
    assert.equal(searchHistoryTitle(answer, receipts, (_, en) => en), 'Search activity')
    assert.equal(incompleteTask(answer, receipts), state !== 'done')
    assert.equal(item.state, state)
  }
})

test('web receipts never hide missing output, a failed action or unconfirmed delivery', () => {
  const reply = { ...turn, text: 'Some text' }
  assert.equal(searchHistoryTitle(turn, [done], zh), '')
  assert.equal(searchHistoryTitle(reply, [plan], zh), '')
  for (const kind of ['tap', 'submit_text', 'message_verified', 'app_search', 'verify']) {
    assert.equal(searchHistoryTitle(reply, [done, { kind, state: 'failed' }], zh), '')
  }
})

test('the work header follows a live search without closing between actions', () => {
  for (const stage of ['正在搜索网页', '正在读取原文', '正在读取网页副本', '正在核对原文依据']) {
    const frame = { record: 'r', stage, calls: [], activity: [plan], text: '' }
    const reply = phoneReplyContent(turn, false, true, frame)
    assert.deepEqual(workDisclosure({ ...work, stage: reply.stage }, zh), { open: true, label: stage })
  }
  const completed = { ...work, groups: groups(plan, done) }
  assert.deepEqual(workDisclosure(completed, zh), { open: true, label: '正在整理结果' })
  assert.deepEqual(workDisclosure({ ...completed, replying: true }, zh), { open: false, label: '正在回复' })
  assert.deepEqual(workDisclosure({ ...completed, busy: false }, zh), { open: false, label: '' })
})

test('live work, pause, user choice and persisted expansion take priority over auto folding', () => {
  assert.deepEqual(workDisclosure({ ...work, replying: true, groups: groups(plan, lookup) }, zh),
    { open: true, label: '公开检索' })
  assert.deepEqual(workDisclosure({ ...work, replying: true, paused: true }, zh),
    { open: true, label: '已暂停' })
  assert.equal(workDisclosure({ ...work, manual: false, groups: groups(plan, lookup) }, zh).open, false)
  assert.equal(workDisclosure({ ...work, manual: true, replying: true, busy: false, saved: false }, zh).open, true)
  assert.equal(workDisclosure({ ...work, saved: true, busy: false }, zh).open, true)
  assert.equal(workDisclosure({ ...work, busy: false, stage: 'old search' }, zh).label, '')
})

test('busy sampling reacts to delivered text and backs off during quiet, tool and background periods', () => {
  const frame: Progress = { record: 'r', text: '', calls: [] }
  const first = { ...frame, text: 'First' }
  assert.ok(progressDelay(first, true, 0) < progressDelay(frame, true, 0))
  assert.ok(progressDelay(first, true, 4) > progressDelay(first, true, 0))
  assert.ok(progressDelay(first, false, 0) > progressDelay(frame, true, 0))
  assert.equal(progressDelay({ ...frame, activity: [lookup] }, true, 0), 220)
  assert.equal(progressDelay({ ...frame, calls: ['read_document'] }, true, 0), 220)
  assert.equal(progressDelay(undefined, true, 1), 100)
  assert.ok(progressDelay(undefined, true, 3) > 220)
  assert.equal(progressDelay(undefined, true, 100), 800)
})

test('an append never retreats after the first visible phrase, replacements invalidate the prior frame', () => {
  const text = 'A somewhat longer sentence for a burst of text.'
  assert.equal(streamFrame('', '答案'), '答案')
  assert.equal(streamFrame('', text), 'A some')
  assert.equal(streamFrame('A', text), 'A some')
  assert.equal(streamFrame('updated', 'changed'), 'changed')
  assert.equal(streamFrame('old', 'entirely different text'), 'entirely different text')
  assert.equal(streamFrame('撤回', ''), '')
})

test('completed graphemes stay intact around the moving boundary', () => {
  for (const cluster of ['e\u0301', '🤝🏿', '👩🏽‍🔧', '👨‍👩‍👦‍👦', '🇨🇳', '©️', '\r\n', '1️⃣']) {
    for (const prefix of ['', '前文', 'abc'.repeat(28)]) {
      const target = prefix + cluster + '好'
      for (let n = 1; n < cluster.length; n++) {
        assert.equal(safeTextPrefix(target, prefix.length + n), prefix)
      }
      assert.equal(safeTextPrefix(target, prefix.length + cluster.length), prefix + cluster)
    }
  }
})

test('a long cluster or run of flags crossing the local window stays whole', () => {
  const prefix = '正文'.repeat(100)
  for (const long of ['e' + '\u0301'.repeat(98), '👩‍'.repeat(28) + '👧']) {
    const text = prefix + long + '。'
    for (let n = 1; n < long.length; n++) assert.equal(safeTextPrefix(text, prefix.length + n), prefix)
  }
  const flags = '🇨🇳'.repeat(31)
  for (let n = 0; n < flags.length; n++) {
    assert.equal(safeTextPrefix(prefix + flags, prefix.length + n), prefix + flags.slice(0, n - n % 4))
  }
})

test('each burst reaches the reader within one scheduling interval of the lag bound', () => {
  for (const length of [22, 240, 2400, 12_000]) {
    const pacer = new StreamPacer(0, { maxLagSeconds: 0.18 })
    const target = '文'.repeat(length)
    let shown = ''
    for (let frame = 1; frame <= 6; frame++) {
      const next = pacer.advance(target, 0.032)
      assert.ok(next.startsWith(shown))
      if (frame === 1) assert.ok(next.length < length && next.length > 0)
      shown = next
    }
    assert.equal(shown, target)
    assert.ok(pacer.caughtUp(target))
    assert.equal(pacer.flush('revised'), 'revised')
    assert.equal(pacer.caughtUp('revised'), true)
  }
})
