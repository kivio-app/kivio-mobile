import assert from 'node:assert/strict'
import test from 'node:test'
import { providerChoices, providerGrid } from './phoneProviderChoices'

const presets = [
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { id: 'qwen', name: '阿里云百炼 · 通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
]
const en = (_: string, english: string) => english
const zh = (chinese: string) => chinese
const ids = (term = '', sort = false, login = true) =>
  providerChoices(presets, login, term, sort, en).map(row => row.id)

test('one picker offers exactly native presets, a custom service and optional ChatGPT login', () => {
  assert.deepEqual(ids(), ['custom', 'chatgpt', 'openai', 'deepseek', 'qwen', 'openrouter'])
  assert.deepEqual(ids('', false, false), ['custom', 'openai', 'deepseek', 'qwen', 'openrouter'])
  assert.deepEqual(providerChoices([], false, '', false, zh), [{ name: '自定义配置', id: 'custom', kind: 'custom' }])
  const single = providerChoices([presets[0]], true, '', false, zh)
  assert.equal(single[1].name, 'ChatGPT 登录')
  assert.equal(single[1].kind, 'chatgpt')
  assert.equal(single[2].kind, 'preset')
})

test('search covers localized provider names, IDs, aliases and URLs without losing custom setup', () => {
  for (const term of ['  QwEn  ', '阿里云', '百炼', '通义', 'Alibaba', 'DASHSCOPE.ALIYUNCS'])
    assert.deepEqual(ids(term), ['custom', 'qwen'])
  for (const term of ['订阅', '登录', 'chatgpt', 'Sign in', '套餐'])
    assert.deepEqual(ids(term), ['custom', 'chatgpt'])
  assert.deepEqual(ids('openai'), ['custom', 'chatgpt', 'openai'])
  assert.deepEqual(ids('api.openai.com'), ['custom', 'openai'])
  assert.deepEqual(ids('not available'), ['custom'])
})

test('alphabetic sort pins custom setup and leaves the original preset ordering available', () => {
  const before = ids()
  assert.deepEqual(ids('', true), ['custom', 'deepseek', 'openai', 'openrouter', 'qwen', 'chatgpt'])
  assert.deepEqual(ids(), before)
  assert.deepEqual(ids('open', true), ['custom', 'openai', 'openrouter', 'chatgpt'])
})

test('Chinese aliases match only available native entries and keep regional and plan IDs distinct', () => {
  const entries = ['moonshot', 'moonshot-intl', 'doubao', 'mimo', 'mimo-plan', 'siliconflow', 'siliconflow-intl',
    'glm', 'glm-coding'].map(id => ({ id, name: id, url: 'https://example.com' }))
  const found = (term: string) => providerChoices(entries, false, term, false, en).slice(1).map(row => row.id)
  assert.deepEqual(found('月之暗面'), ['moonshot', 'moonshot-intl'])
  assert.deepEqual(found('国际版'), ['moonshot-intl', 'siliconflow-intl'])
  assert.deepEqual(found('小米'), ['mimo', 'mimo-plan'])
  assert.deepEqual(found('豆包'), ['doubao'])
  assert.deepEqual(found('硅基流动'), ['siliconflow', 'siliconflow-intl'])
  assert.deepEqual(found('智谱'), ['glm', 'glm-coding'])
  assert.deepEqual(found('阶跃星辰'), [])
})

test('grid respects actual sheet width and font scale with up to three columns and no overflow', () => {
  assert.equal(providerGrid(224, 1).columns, 1)
  assert.equal(providerGrid(328, 1).columns, 2)
  assert.equal(providerGrid(328, 1.7).columns, 1)
  assert.equal(providerGrid(560, 1).columns, 3)
  for (const width of [180, 268, 287, 328, 366, 402, 559, 681, 944]) {
    for (const scale of [0.85, 1, 1.4, 2]) {
      const { tileWidth, columns, gap } = providerGrid(width, scale)
      assert.ok(tileWidth >= 142)
      assert.ok(columns * tileWidth + (columns - 1) * gap <= width)
    }
  }
})
