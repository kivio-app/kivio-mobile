import test from 'node:test'
import assert from 'node:assert/strict'
import { webSearchChoices, webSearchTitle } from './webSearch'
import { traceGroups } from './phoneTrace'
import { phoneActivity } from './phoneVisual'
import type { ToolEvent } from '../../modules/kivio-agent'

const zh = (s: string) => s
const en = (_: string, s: string) => s
const view = {
  profiles: [
    { id: '1', name: 'Account A', model: 'example', endpoint: 'https://provider.test' },
    { id: '2', model: 'example', endpoint: 'https://relay.test' },
    { id: '3', model: 'offline', endpoint: 'device' },
  ],
  prefs: { webSearch: 'auto' },
  regionalSearch: true,
  webServices: [
    { profile: '1', engine: 'DEEPSEEK' },
    { profile: '8', engine: 'KIMI' },
    { profile: '3', engine: 'QWEN' },
    { profile: '2', engine: 'PARALLEL' },
    { profile: '2', engine: 'server-supplied text' },
  ],
}

test('web services come from authorized native bindings and an absent binding selects keyless search', () => {
  const list = webSearchChoices(view, zh)
  assert.equal(list.current.value, 'auto')
  assert.equal(webSearchTitle(view, zh), '自动 · Parallel 优先，按需换源')
  assert.equal(webSearchTitle({ ...view, regionalSearch: false }, en), 'Automatic · Parallel first, with fallbacks')
  assert.deepEqual(list.services, [{ value: 'profile:1', title: 'DeepSeek', sub: 'Account A · example' }])
  assert.equal(webSearchTitle({ ...view, prefs: { webSearch: 'profile:1' } }, zh), 'DeepSeek')
  assert.equal(webSearchTitle({ ...view, prefs: { webSearch: 'profile:8' } }, en), 'Automatic · Parallel first, with fallbacks')
  assert.equal(webSearchTitle({ ...view, prefs: { webSearch: 'global' } }, zh), '全球搜索 · 优先使用 Parallel')
  assert.equal(webSearchTitle({ ...view, prefs: { webSearch: 'cn' } }, zh), '国内搜索 · 优先使用必应国内版')
  assert.doesNotMatch(JSON.stringify(list), /DuckDuckGo/)
  assert.doesNotMatch(JSON.stringify(list), /https:|relay|server-supplied/)
})

test('Exa first is a keyless preference in both regions and never creates an account binding', () => {
  for (const regionalSearch of [false, true]) {
    const chosen = {
      ...view, regionalSearch, prefs: { webSearch: 'exa' },
      webServices: [...view.webServices, { profile: '2', engine: 'EXA' }],
    }
    const list = webSearchChoices(chosen, zh)
    assert.deepEqual(list.defaults.map(item => item.value), ['auto', 'cn', 'global', 'exa'])
    assert.equal(list.current.value, 'exa')
    assert.equal(list.services.length, 1)
    assert.equal(list.services[0].value, 'profile:1')
    assert.equal(webSearchTitle(chosen, zh), 'Exa 优先 · 按需改用 Parallel 或必应国内版')
    assert.equal(webSearchTitle({ ...chosen, profiles: [], webServices: [] }, en),
      'Exa first · Fall back to Parallel or Bing China as needed')
    assert.equal(webSearchChoices({ ...chosen, prefs: { webSearch: 'profile:2' } }, zh).current.value, 'auto')
  }
})

function step(event: ToolEvent) {
  const activity = phoneActivity({ prompt: 'Fixture', activity: [event] })
  return traceGroups(activity.rows, zh).groups[0].items[0]
}

test('keyless search activity follows the actual engine order, including a Parallel fallback', () => {
  const event: ToolEvent = { kind: 'search', state: 'done', target: '网页', count: 1 }
  const first = step({ ...event, engines: [{ name: 'PARALLEL' }] })
  assert.match(first.title, /Parallel/)
  assert.doesNotMatch(first.title, /Exa|必应/)
  assert.match(step({ ...event, engines: [{ name: 'EXA' }, { name: 'PARALLEL' }] }).title, /Exa.*Parallel/)
  const retry = step({ ...event, engines: [
    { name: 'BING', issue: 'TIMEOUT' }, { name: 'PARALLEL', issue: 'SEARCH_LIMIT' }, { name: 'EXA' },
  ] })
  assert.match(retry.title, /必应国内版.*请求超时.*Parallel.*额度不足或请求过快.*Exa/)
  assert.equal(retry.failed, false)
})

test('activity names real services, partial reads and planner fallback without showing arbitrary reasons', () => {
  const row = step({
    kind: 'search', state: 'failed', target: '网页', issue: 'DOCUMENT_RESTRICTED',
    engines: [{ name: 'DEEPSEEK', issue: 'SEARCH_AUTH' }, { name: 'BING' }, { name: 'unknown_private', issue: 'private' }],
  })
  assert.match(row.title, /DeepSeek.*未通过搜索鉴权.*必应国内版/)
  assert.match(row.outcome, /原文访问受限/)
  assert.doesNotMatch(JSON.stringify(row), /private/)
  assert.match(step({ kind: 'plan', state: 'done', role: 'decision' }).title, /独立决策模型/)
  assert.match(step({ kind: 'plan', state: 'done', role: 'chat', fallback: 'no_tools' }).title, /文本规划/)
  assert.match(step({ kind: 'plan', state: 'done', role: 'chat', fallback: 'chat' }).title, /已改用对话模型/)
  assert.doesNotMatch(step({ kind: 'plan', state: 'done', role: 'secret', fallback: 'secret' }).title, /secret/)
})

test('a recovered search reports the failed index separately from incomplete verification', () => {
  const row = step({
    kind: 'search', state: 'partial', target: '网页', issue: 'DOCUMENT_DNS_BLOCKED', count: 3,
    engines: [{ name: 'DDG', issue: 'SEARCH_INCOMPLETE' }, { name: 'BING' }],
  })
  assert.match(row.title, /DuckDuckGo.*202.*必应国内版/)
  assert.match(row.outcome, /找到资料.*非公网/)
  assert.equal(row.failed, false)
})
