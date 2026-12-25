import assert from 'node:assert/strict'
import test from 'node:test'
import type { Progress, ToolEvent, Turn } from '../../modules/kivio-agent'
import { chatDisplayTurn } from './phoneChatMode'
import { directCitation } from './phoneCitations'
import { citedReply, referenceText } from './phoneCitedReply'
import { citationTurn, phoneReplyContent, phoneTaskTurn } from './phoneTaskTurn'
import { phoneActivity, present } from './phoneVisual'

const pending: Turn = { prompt: 'Compare two releases', recordId: 'search' }
const planned: ToolEvent = { id: 'plan', kind: 'plan', state: 'done' }
const searching: Progress = { record: 'search', text: '', calls: [], activity: [planned], stage: '正在检索 网页' }

test('a finished plan keeps the current native search phase visible without adding tool receipts', () => {
  const phases = ['正在检索 网页', '查询公开资料 · 1/2', '正在核对查询结果', '正在补查并核对来源', '正在核对其他查阅途径']
  const checked: ToolEvent = { id: 'web', kind: 'search', state: 'partial', target: '网页' }
  for (const stage of phases) {
    const activity = stage === phases.at(-1) ? [planned, checked] : [planned]
    const frame = { ...searching, stage, activity }
    for (let i = 0; i < 2; i++) {
      const reply = phoneReplyContent(pending, false, true, frame)
      assert.equal(reply.stage, stage)
      assert.equal(reply.text, '')
      assert.deepEqual(phoneActivity(pending, frame).receipts, activity)
    }
  }
  const answer = phoneReplyContent(pending, false, true, { ...searching, text: 'The first release' })
  assert.equal(answer.text, 'The first release')
  assert.equal(answer.stage, undefined)
  assert.equal(pending.activity, undefined)
})

test('a late phase cannot revive a stopped, answered or replaced turn', () => {
  for (const row of [
    { ...pending, reported: true }, { ...pending, completed: true }, { ...pending, completed: false },
    { ...pending, text: 'Already answered' }, { ...pending, error: 'Cancelled' },
    { ...pending, recordId: 'new' }, { ...pending, receipt: true },
  ]) assert.equal(phoneReplyContent(row, false, true, searching).stage, undefined)
  assert.equal(phoneReplyContent(pending, false, false, searching).stage, undefined)
  assert.equal(phoneReplyContent(pending, false, true, { ...searching, record: undefined }).stage, undefined)
  const next = { ...pending, recordId: 'new' }
  assert.equal(phoneReplyContent(next, false, true).stage, '')
  assert.equal(phoneReplyContent(next, false, true, { ...searching, record: 'new', stage: 'Checking results' }).stage,
    'Checking results')
})

test('running tools, device stages, approval and published results own their progress', () => {
  const reading: ToolEvent = { id: 'read', kind: 'search', state: 'running' }
  const frame = { ...searching, activity: [planned, reading] }
  assert.equal(phoneReplyContent(pending, false, true, frame).stage, undefined)
  assert.equal(phoneReplyContent(pending, false, true, { ...searching, calls: ['read_document'] }).stage, undefined)
  assert.equal(phoneReplyContent(pending, true, true, searching).stage, undefined)
  for (const row of [
    { ...pending, task: 'phone' }, { ...pending, webResult: 'Already checked' },
    { ...pending, action: { kind: 'reviewMessage', label: 'Send?', value: '' } },
    { ...pending, draft: { name: 'Notes', text: 'Saved' } },
    { ...pending, art: { status: 'running' as const, profile: 'image', provider: 'test', model: 'm', size: '', prompt: 'A', count: 1 } },
  ]) assert.equal(phoneReplyContent(row, false, true, searching).stage, undefined)
  const done = { ...reading, state: 'done' as const }
  assert.equal(phoneReplyContent(pending, false, true, { ...frame, activity: [planned, done], stage: 'Checking' }).stage,
    'Checking')
})

test('the ordinary thinking placeholder and unbound iOS working bubble remain available', () => {
  assert.equal(phoneReplyContent(pending, false, true).stage, '')
  assert.equal(phoneReplyContent(pending, false, true, { ...searching, stage: '   ' }).stage, '')
  const ios = { prompt: 'Hello' }
  assert.equal(phoneReplyContent(ios, false, true, { text: '', calls: [], stage: 'Working…' }).stage, 'Working…')
  assert.equal(phoneReplyContent(ios, false, true, searching).stage, undefined)
})

test('a native retry card owns the error until dismissed', () => {
  const row = { prompt: 'Draw the readings', error: 'I could not verify the plan.' }
  assert.equal(phoneReplyContent(row, true, false).inlineError, undefined)
  assert.equal(phoneReplyContent(row, false, false).inlineError, row.error)
})

const url = 'https://docs.aside.com/changelog/native'
const status = '网页 · 未核实 · 只取到搜索摘要，尚未核实正文'
const webResult = status + '\n' + url
const question = '接下来去哪里查？'
const turn: Turn = {
  prompt: '查一下 Aside 版本，也可以用 X 一起查',
  recordId: 'a',
  task: 'task-a',
  webResult,
  text: webResult + '\n\n' + question,
  completed: false,
  reported: true,
  citations: [{ url, title: 'Changelog for Aside Browser', kind: 'snippet' }],
}
const search: ToolEvent = {
  kind: 'search', state: 'failed', target: '网页', links: [{ url, label: 'ignored' }],
}
const live: Progress = { record: 'a', calls: [], text: 'checking…', activity: [search] }

function render(row: Turn, review: boolean, running: boolean, progress?: Progress, stage?: ToolEvent[]) {
  const view = phoneReplyContent(row, review, running, progress)
  const rich = present(view.text, view.streaming)
  const refs = !view.text || row.error ? undefined
    : citedReply(rich.body, rich.suffix, citationTurn(row, progress, stage))
  return { ...view, rich, refs }
}

test('a live citation contracts only a matching trace and leaves the plain reply unmodified', () => {
  const pending = { prompt: turn.prompt, recordId: 'a' }
  const current = { ...live, text: 'Read ' + url + ' for more.' }
  const shown = render(pending, false, true, current)
  assert.equal(shown.streaming, true)
  assert.ok(shown.refs)
  assert.equal(shown.refs.body.includes(url), false)
  assert.equal(shown.rich.plain, current.text)
  assert.equal(directCitation(shown.refs.sources[0]), false)
  assert.deepEqual(referenceText(shown.refs.body, shown.refs.references, source => source.url),
    ['Read ', url, ' for more.'])
  assert.equal(render(pending, false, true, { ...current, record: 'old' }).refs, undefined)
  assert.equal(render({ ...pending, citations: [] }, false, true, current).refs, undefined)
  const finished = render({ ...pending, text: current.text, citations: turn.citations }, false, false)
  assert.ok(finished.refs)
  assert.equal(directCitation(finished.refs.sources[0]), true)
  assert.equal(finished.refs.body, shown.refs.body)
  assert.equal(finished.rich.plain, current.text)
})

test('an unfinished app search keeps the one public snippet above the separate clarification', () => {
  for (const running of [true, false]) {
    const current = render(turn, true, running, live)
    assert.equal(current.text, webResult)
    assert.equal(current.streaming, false)
    assert.equal(current.hideActions, true)
    assert.ok(current.refs)
    assert.deepEqual(referenceText(current.refs.body, current.refs.references, source => source.url),
      [status, url, ''])
    assert.equal(current.refs.sources.length, 1)
    assert.equal(current.refs.sources[0].kind, 'snippet')
  }
  const history = render(chatDisplayTurn(turn, true), false, false)
  assert.equal(history.text, turn.text)
  assert.equal(history.refs?.sources.length, 1)
  assert.equal(history.refs?.body.split(question).length, 2)
  assert.equal(history.refs?.body.includes(url), false)
})

test('a question before launch and a pending action both expose just the approved evidence', () => {
  const ask: Turn = { ...turn, task: undefined, reported: undefined, receipt: true }
  assert.equal(render(ask, true, false).text, webResult)
  const action = { kind: 'reviewMessage', label: question, value: 'not a link' }
  assert.equal(render({ ...ask, action }, false, false).text, webResult)
  const duplicate = { ...ask, action: { ...action, kind: 'ask' }, text: question }
  assert.equal(render(duplicate, false, false).text, webResult)
  assert.equal(render({ ...duplicate, webResult: undefined }, false, false).text, '')
  assert.equal(render({ ...ask, text: '' }, false, false).text, webResult)
  for (const blocked of [{ privateResult: true }, { error: 'stopped' }, { webResult: '' }]) {
    const result = render({ ...ask, ...blocked }, true, true, live)
    assert.equal(result.text, '')
    assert.equal(result.refs, undefined)
  }
})

test('a running task keeps a completed public result stable, then renders the full transcript once', () => {
  const pending = { ...turn, reported: false }
  const device = { background: 'X', taskKey: turn.task, taskPhase: 'paused' as const }
  const shown = phoneTaskTurn(pending, device, true, (zh) => zh)
  const interim = render(shown, false, true, live)
  assert.equal(interim.text, webResult)
  assert.equal(interim.streaming, false)
  assert.equal(interim.refs?.sources.length, 1)
  const finished = render(turn, false, true, live)
  assert.equal(finished.text, turn.text)
  assert.equal(finished.refs?.sources.length, 1)
  assert.equal(render({ ...pending, webResult: undefined }, false, true, live).text, live.text)
  assert.equal(render({ ...pending, webResult: undefined }, false, true, { ...live, record: 'old' }).text, '')
})

test('legacy links only follow matching task receipts and never override native exclusions', () => {
  const legacy: Turn = { recordId: 'a', task: 'task-a', prompt: turn.prompt, webResult }
  assert.equal(render(legacy, true, true, live).refs?.sources[0].kind, 'unknown')
  assert.equal(render(legacy, true, true, { ...live, record: 'old' }).refs, undefined)
  assert.equal(render({ ...legacy, reported: true }, true, false, live, [search]).refs, undefined)
  assert.equal(render({ ...legacy, citations: [] }, true, true, live, [search]).refs, undefined)
  assert.equal(render({ ...legacy, task: undefined }, true, false, undefined, [search]).refs, undefined)
  assert.equal(render(legacy, true, false, undefined, [search]).refs?.sources[0].url, url)
})

test('the stable question body uses the same interactive visual and references as an ordinary reply', () => {
  const data = { type: 'checklist', title: 'Update', items: [['Read the notes'], ['Check version']] }
  const publicPart = [webResult, '```kivio', JSON.stringify(data), '```', '', 'Details ' + url].join('\n')
  const result = render({ ...turn, webResult: publicPart, reported: false }, true, true)
  assert.equal(result.rich.visual?.type, 'checklist')
  assert.ok(result.refs?.body.includes('[1]'))
  assert.ok(result.refs?.suffix?.includes('[1]'))
  assert.equal(result.refs?.sources.length, 1)
  assert.equal(result.rich.plain.includes(question), false)
  assert.equal(result.rich.plain.includes(url), true)
})

test('numeric cards keep cited paragraphs and never promote missing data or unverified sources', () => {
  const source = { url, title: 'Sample', kind: 'snippet' as const }
  const data = { type: 'line', title: 'Price', unit: '$', items: [['Jan', -2.5], ['Feb', 0]] }
  const text = ['Example ' + url, '', '```kivio', JSON.stringify(data), '```', '', 'March unavailable.'].join('\n')
  const result = render({ prompt: 'Compare', text, citations: [source] }, false, false)
  assert.equal(result.rich.visual?.type, 'line')
  assert.equal(result.rich.visual?.items.length, 2)
  assert.ok(result.rich.plain.includes('Jan  -$2.5'))
  assert.ok(result.rich.plain.includes('Feb  $0'))
  assert.equal(result.refs?.sources.length, 1)
  assert.equal(result.refs?.sources[0].kind, 'snippet')
  assert.equal(result.refs?.suffix, 'March unavailable.')
  assert.equal(render({ prompt: 'Compare', text, citations: [] }, false, false).refs, undefined)
  assert.equal(present(text.replace('["Feb",0]', '["Feb",null]')).visual, undefined)
})
