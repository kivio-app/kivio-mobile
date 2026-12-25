import assert from 'node:assert/strict'
import test from 'node:test'
import type { PhoneView } from '../../modules/kivio-agent'
import { chatGPTAccountName, chatGPTBlock, chatGPTMessage, chatGPTResult, chatGPTUsageNotice } from './phoneChatGPTState'

test('a limit notice owns only its own account, independent of other accounts and filters', () => {
  assert.deepEqual(chatGPTUsageNotice('A', true), { id: 'A', active: true })
  assert.deepEqual(chatGPTUsageNotice('A', true, 'B'), { id: 'B', active: false })
  assert.deepEqual(chatGPTUsageNotice(undefined, false, 'B'), { id: 'B', active: false })
  assert.equal(chatGPTUsageNotice('A', false), undefined)
})

const model = { name: 'Chat model', slug: 'model-1' }
const data = { status: 'ok', id: 'a', welcome: true, models: [model] }

test('sign-in keeps only the native account ID and public catalog, never provider response details', () => {
  const raw = JSON.stringify({ ...data, extra: 'private', models: [{ ...model, metadata: 'private' }] })
  assert.deepEqual(chatGPTResult(raw, 'login', ''), data)
  assert.deepEqual(chatGPTResult(raw, 'models', 'a'), data)
  assert.deepEqual(chatGPTResult(raw, 'select', 'a'), { status: 'ok' })
  assert.deepEqual(chatGPTResult(raw, 'usage', ''), { status: 'ok' })
  assert.equal(chatGPTResult(JSON.stringify({ ...data, welcome: 'true' }), 'login', '').welcome, false)
})

test('an account catalog cannot cross a registration or appear for an unidentified sign-in', () => {
  for (const op of ['login', 'models'] as const)
    assert.deepEqual(chatGPTResult(JSON.stringify(data), op, 'b'), { status: 'stale' })
  for (const id of [null, undefined, 4, 'a\nb', ' ', '']) {
    assert.equal(chatGPTResult(JSON.stringify({ ...data, id }), 'login', '').status, 'stale')
  }
  assert.deepEqual(chatGPTResult('{"status":"ok","models":[]}', 'models', 'a'),
    { status: 'ok', id: 'a', models: [], welcome: false })
})

test('a refreshed model list retains distinct native slugs, skips invalid values and is bounded', () => {
  const models = [null, {}, { slug: 8 }, { slug: 'bad slug' }, { slug: 'https://invalid.example' },
    { slug: 'a'.repeat(161) }, model, { ...model, name: 'duplicate' }, { slug: 'two', name: '  ' },
    { slug: 'three', name: '\u202econtrol' }]
  const catalog = chatGPTResult(JSON.stringify({ ...data, models }), 'models', 'a')
  assert.deepEqual(catalog.models, [model, { slug: 'two', name: 'two' }, { slug: 'three', name: 'three' }])
  const large = Array.from({ length: 300 }, (_, i) => ({ slug: 'm' + i }))
  assert.equal(chatGPTResult(JSON.stringify({ ...data, models: large }), 'models', 'a').models?.length, 256)
})

test('native errors are translated locally and unconfirmed revocation applies only to disconnect', () => {
  for (const status of ['network', 'timeout', 'auth', 'permission', 'error', 'browser', 'limit', 'cancelled', 'busy', 'stale', 'region']) {
    const result = chatGPTResult(JSON.stringify({ status, error: 'private' }), 'login', '')
    assert.deepEqual(result, { status })
    const en = chatGPTMessage(result.status, (_, english) => english)
    assert.ok(en && en !== chatGPTMessage(result.status, zh => zh))
    assert.doesNotMatch(en, /private/)
  }
  const unconfirmed = '{"status":"unconfirmed"}'
  assert.equal(chatGPTResult(unconfirmed, 'logout', 'a').status, 'unconfirmed')
  for (const raw of [unconfirmed, 'null', '{', '{}', '{"status":"unknown"}'])
    assert.deepEqual(chatGPTResult(raw, 'login', ''), { status: 'error' })
})

test('a catalog failure after sign-in still identifies the account to refresh without signing in again', () => {
  const raw = JSON.stringify({ ...data, status: 'network' })
  assert.deepEqual(chatGPTResult(raw, 'login', ''), { status: 'network', id: 'a' })
  assert.deepEqual(chatGPTResult(raw, 'login', 'b'), { status: 'network' })
  assert.deepEqual(chatGPTResult(JSON.stringify(data), 'models', 'a'), data)
})

test('a region error keeps a verified account for catalog retry and never infers a block from a timeout', () => {
  const raw = JSON.stringify({ status: 'region', id: 'a', details: 'private' })
  assert.deepEqual(chatGPTResult(raw, 'login', ''), { status: 'region', id: 'a' })
  assert.deepEqual(chatGPTResult(raw, 'login', 'b'), { status: 'region' })
  assert.match(chatGPTMessage('region', zh => zh), /国家或地区/)
  assert.doesNotMatch(chatGPTMessage('timeout', zh => zh), /地区/)
})

test('duplicate account labels are distinguishable without exposing local account IDs', () => {
  const accounts = ['account-a', 'account-b', 'account-c'].map((id, i) => ({ id, label: i < 2 ? 'demo' : '', connected: i === 0 }))
  assert.deepEqual(accounts.map(a => chatGPTAccountName(a, accounts, 'Account')), ['demo · 1', 'demo · 2', 'Account'])
})

test('a conversation cannot switch to a subscription model during a task, queue or attachment', () => {
  const en = (_: string, value: string) => value
  const state = { active: false, device: {} as PhoneView['device'] }
  assert.equal(chatGPTBlock(state, false, en), undefined)
  assert.match(chatGPTBlock(state, true, en)!, /attachment/)
  for (const value of [{ active: true }, { device: { ...state.device, background: 'work' } },
    { queue: [{ id: 'one', text: 'first' }] }])
    assert.match(chatGPTBlock({ ...state, ...value }, false, en)!, /task/)
})
