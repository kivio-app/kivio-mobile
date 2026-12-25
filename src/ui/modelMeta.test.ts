import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectAgentBrand,
  detectModelBrand,
  groupModelsByProvider,
  isOpaqueProviderId,
  modelTags,
} from './modelMeta'

const zh = (z: string) => z

test('the selected provider and model stay visible above the fold without mutating the catalog', () => {
  const models = [
    { id: 'shared', name: 'One', providerId: 'p1' },
    ...Array.from({ length: 64 }, (_, i) => ({ id: 'm' + i, name: 'A' + i, providerId: 'p2' })),
    { id: 'shared', name: 'Two', providerId: 'p2' },
    { id: 'last', name: 'Last', providerId: 'p3' },
  ]
  const ordered = groupModelsByProvider(models, zh, undefined, { ...models[65]! })
  assert.deepEqual(ordered.map((g) => g.key), ['p2', 'p1', 'p3'])
  assert.equal(ordered[0]!.models[0], models[65])
  assert.deepEqual(ordered[0]!.models.slice(1), models.slice(1, 65))
  assert.equal(models[1]!.id, 'm0')
  assert.deepEqual(groupModelsByProvider(models, zh).flatMap((g) => g.models), models)
  const missing = groupModelsByProvider(models, zh, undefined, { ...models[65]!, providerId: 'unknown' })
  assert.deepEqual(missing.flatMap((g) => g.models), models)
})

test('detectAgentBrand maps builtin, chat, and external CLIs to distinct brands', () => {
  assert.equal(detectAgentBrand('builtin', 'Kivio Agent'), 'kivio-agent')
  assert.equal(detectAgentBrand('chat', 'Kivio Chat'), 'kivio-chat')
  assert.equal(detectAgentBrand('antigravity', 'Antigravity'), 'antigravity')
  assert.equal(detectAgentBrand('claude', 'Claude Code'), 'claude')
  assert.equal(detectAgentBrand('codex', 'Codex'), 'codex')
  assert.equal(detectAgentBrand('gemini', 'Gemini CLI'), 'gemini')
  assert.equal(detectAgentBrand('opencode', 'OpenCode'), 'opencode')
  assert.equal(detectAgentBrand('kimi', 'Kimi CLI'), 'kimi')
  assert.equal(detectAgentBrand('grok-cli', 'Grok CLI'), 'grok')
  assert.equal(detectAgentBrand('pi', 'Pi'), 'pi')
  assert.equal(detectAgentBrand('hermes'), 'hermes')
  assert.equal(detectAgentBrand('dsh'), 'dsh')
  assert.equal(detectAgentBrand('dsh_cli'), 'dsh')
  assert.equal(detectAgentBrand('custom-cli', 'Antigravity CLI'), 'antigravity')
  assert.equal(detectAgentBrand('custom-cli', 'Hermes Agent'), 'hermes')
  assert.equal(detectAgentBrand('custom-cli', 'DeepSeek Harness'), 'dsh')
  assert.equal(detectAgentBrand('headshots'), 'generic')
  assert.equal(detectAgentBrand('custom-cli', 'My Agent'), 'generic')
})

test('detectModelBrand and modelTags classify popular model families and badges', () => {
  assert.equal(detectModelBrand('deepseek-v4.1-flash'), 'deepseek')
  assert.equal(detectModelBrand('hy4-flash-free'), 'hunyuan')
  assert.equal(detectModelBrand('glm-5.4'), 'zhipu')
  assert.equal(detectModelBrand('gpt-6.1-sol'), 'openai')
  assert.equal(detectModelBrand('qwen3.8-flash-next'), 'qwen')
  assert.equal(detectModelBrand('sonnet[1m]'), 'claude')
  assert.equal(detectModelBrand('gemini-2.5-pro'), 'gemini')
  assert.equal(detectModelBrand('MiniMax-M1'), 'minimax')

  assert.deepEqual(
    modelTags('hy4-flash-free', zh).map((t) => t.label),
    ['免费', '高速'],
  )
  assert.deepEqual(
    modelTags('deepseek-reasoner', zh).map((t) => t.label),
    ['推理'],
  )
})

test('groupModelsByProvider groups opaque timestamp provider IDs into clean channel labels', () => {
  assert.equal(isOpaqueProviderId('provider-1794821694667'), true)
  assert.equal(isOpaqueProviderId('openai'), false)

  const groups = groupModelsByProvider(
    [
      { id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', providerId: 'provider-1794821694667' },
      { id: 'hy4-flash-free', name: 'hy4-flash-free', providerId: 'provider-1794821694667' },
      { id: 'glm-5.4', name: 'glm-5.4', providerId: 'provider-1795706822234' },
      { id: 'glm-5.3-flash', name: 'glm-5.3-flash', providerId: 'provider-1795706822234' },
      { id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6', providerId: 'anthropic', providerName: 'Anthropic 直连' },
    ],
    zh,
  )

  assert.equal(groups.length, 3)
  assert.equal(groups[0]?.label, '自定义通道 1')
  assert.equal(groups[0]?.models.length, 2)
  assert.equal(groups[1]?.label, '智谱 GLM · 通道 2')
  assert.equal(groups[1]?.brand, 'zhipu')
  assert.equal(groups[1]?.models.length, 2)
  assert.equal(groups[2]?.label, 'Anthropic 直连')
})
