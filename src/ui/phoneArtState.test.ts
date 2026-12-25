import assert from 'node:assert/strict'
import test from 'node:test'
import type { ArtImage, PhoneArt, Turn } from '../../modules/kivio-agent'
import { phoneStartRequest } from './phoneChatMode'
import { emptyBook } from './phoneSkills'
import {
  artDecisionGate, artPlanKind, artReference, artResultImage, artReview, artScope, artTextPreview, createArtSelection,
  artCardState, artTokens, callArt, imageProfile, localImage, readArtResponse, referenceIssue,
} from './phoneArtState'

const image: ArtImage = { id: 'one', uri: 'file:///images/one.png', width: 1536, height: 1024 }
const profile = { id: 'images', name: 'Example', model: 'image-test' }
const state = { id: 'chat', prefs: { imageProfile: profile.id }, artModels: [profile], active: false, readonly: false }
const art: PhoneArt = {
  status: 'review', ticket: 'ticket', profile: profile.id, model: profile.model, provider: profile.name, prompt: 'draw',
  size: '1024x1024', count: 2, reference: image,
}

test('OCR returns only editable attachment text and a locally assigned title', () => {
  const raw = JSON.stringify({ status: 'ok', action: 'send', name: 'remote', text: 'A useful caption' })
  assert.deepEqual(artTextPreview(raw, 'Image text'), { name: 'Image text', text: 'A useful caption' })
  for (const value of [null, { status: 'stale', text: 'old' }, { status: 'ok', text: ' ' },
    { status: 'ok', text: 'x'.repeat(8001) }, { status: 'ok', text: 'a\0b' }])
    assert.equal(artTextPreview(JSON.stringify(value), 'Image text'), undefined)
})

const second = { ...image, id: 'two', uri: 'file:///images/two.png' }
const turns: Turn[] = [{ prompt: 'draw', art: { ...art, status: 'done', images: [image, second] } }]
const chat = { ...state, bot: 'assistant', profile: 'chat-model', endpoint: 'online', draftGroup: '',
  queueAnchor: 'turn', skills: emptyBook('scope'), turns }
const prior = { image: second, staged: false, scope: artScope(chat) }
const staged = { image, staged: true, scope: artScope(chat) }

test('image cards depend on the active provider, chat and review state, not streaming content', () => {
  const view = artCardState(chat)
  assert.deepEqual(artCardState({ ...chat, turns: [{ prompt: 'next', text: 'partial' }] }), view)
  assert.deepEqual(artReview(view, art, true), artReview(chat, art, true))
  for (const field of ['model', 'name', 'id']) {
    const updated = artCardState({ ...chat, artModels: [{ ...profile, [field]: 'changed' }] })
    assert.equal(artReview(updated, art, true)?.canConfirm, false)
  }
  assert.equal(artCardState({ ...chat, turns: [{ prompt: 'review', art }] }).latestReviewing, true)
})

test('legacy bridges report unavailable and synchronous native throws reject the promise', async () => {
  for (const op of ['discard', 'read', 'pick', 'confirm'] as const)
    assert.equal(readArtResponse(await callArt({}, op, {})).status, 'unavailable')
  await assert.rejects(callArt({ art() { throw Error('offline') } }, 'discard', {}), /offline/)
})

test('image token aliases are counted once and a returned total takes precedence', () => {
  assert.equal(artTokens(undefined), 0)
  assert.equal(artTokens({ prompt_tokens: 3, completion_tokens: 4 }), 7)
  assert.equal(artTokens({ input_tokens: 8, prompt_tokens: 5, completion_tokens: 1 }), 9)
  assert.equal(artTokens({ total_tokens: 21, input_tokens: 7, output_tokens: 8 }), 21)
})

test('one approval covers either one request for variants or two distinct single-image requests', () => {
  assert.equal(artPlanKind({ ...art, count: 1 }), 'single')
  assert.equal(artPlanKind(art), 'variants')
  const separate = { ...art, secondPrompt: 'x'.repeat(4000) }
  assert.equal(artPlanKind(separate), 'separate')
  assert.equal(artPlanKind({ ...separate, secondPrompt: '🍊' }), 'separate')
  assert.deepEqual(artReview(chat, separate, true), {
    request: { chat: chat.id, ticket: art.ticket }, canConfirm: true,
  })
  assert.equal(artReview(chat, { ...separate, images: [image] }, true)?.canConfirm, false)
  assert.equal(artReview(chat, { ...separate, images: [] }, true)?.canConfirm, false)
  assert.equal(artReview(chat, separate, false), undefined)
  assert.equal(artReview({ ...chat, active: true }, separate, true)?.canConfirm, false)
})

test('a second prompt must be distinct, valid and provided only for two images', () => {
  const separate = { ...art, secondPrompt: 'another' }
  for (const invalid of [
    { ...separate, count: 1 }, { ...separate, count: 3 }, { ...separate, prompt: ' another\n' },
    ...['', ' \n ', '。\u200b！', 'a\0b', 'x'.repeat(4001), null, 5, {}].flatMap(value => [
      { ...separate, secondPrompt: value } as PhoneArt, { ...separate, prompt: value } as PhoneArt,
    ]),
  ]) {
    assert.equal(artPlanKind(invalid), undefined)
    assert.equal(artReview(chat, invalid, true)?.canConfirm, false)
  }
})

test('only the first local result of a partial pair is available for OCR and editing', () => {
  const pair: PhoneArt = { ...art, status: 'partial', secondPrompt: 'another', images: [image, second] }
  const history = (value: PhoneArt) => ({ ...chat, turns: [{ prompt: 'draw', art: value }] })
  const first = { ...prior, image }
  assert.equal(artResultImage(pair, image.id), image)
  assert.equal(artResultImage(pair, second.id), undefined)
  assert.equal(artReference(history(pair), first)?.id, image.id)
  assert.equal(artReference(history(pair), prior), undefined)
  assert.equal(artReference(history(pair), { ...first, image: { ...image, uri: second.uri } }), undefined)
  assert.equal(artResultImage({ ...pair, images: [{ ...image, uri: 'https://example.org/a.png' }] }, image.id), undefined)
  for (const status of ['review', 'running', 'failed', 'cancelled'] as const) {
    const unavailable = { ...pair, status }
    assert.equal(artResultImage(unavailable, image.id), undefined)
    assert.equal(artReference(history(unavailable), first), undefined)
  }
})

test('image generation starts as ordinary language and an edit passes only the chosen local ID and scope', () => {
  const prompt = '请画两张不同的横版明信片'
  const options = { deviceOnly: false }
  const natural = phoneStartRequest(false, prompt, chat.endpoint, undefined, options)
  assert.deepEqual(JSON.parse(JSON.stringify(natural)), { prompt, endpoint: 'online', deviceOnly: false })
  const chosen = artReference(chat, prior)!
  assert.deepEqual(chosen, { chat: chat.id, profile: profile.id, id: second.id, staged: false })
  const edit = phoneStartRequest(false, '  改为竖版  ', chat.endpoint, undefined, {
    ...options, artReference: Object.assign({ uri: second.uri, count: 2, approved: true }, chosen),
  })
  assert.deepEqual(JSON.parse(JSON.stringify(edit)), {
    prompt: '改为竖版', endpoint: chat.endpoint, deviceOnly: false, artReference: chosen,
  })
  const empty = { ...chat, id: undefined, turns: [] }
  assert.deepEqual(artReference(empty, { ...staged, scope: artScope(empty) }),
    { chat: '', profile: profile.id, id: image.id, staged: true })
  assert.equal(artReference(empty, { ...prior, scope: artScope(empty) }), undefined)
})

test('disabled skill, missing model, previous review, deleted image and changed scope prevent reuse', () => {
  const disabled = { ...chat.skills, disabled: ['image-studio'] }
  assert.equal(referenceIssue({ ...chat, skills: disabled }), 'skill')
  assert.equal(artReview({ ...chat, skills: disabled }, art, true)?.canConfirm, false)
  assert.equal(referenceIssue({ ...chat, endpoint: 'device' }), 'offline')
  assert.equal(referenceIssue({ ...chat, artModels: [] }), 'model')
  assert.equal(referenceIssue({ ...chat, turns: [{ prompt: 'draw', art }] }), 'review')
  for (const change of [{ id: 'another' }, { profile: 'other' }, { bot: 'other' }, { draftGroup: 'other' },
    { endpoint: 'other' }, { queueAnchor: 'other' }, { active: true }, { readonly: true }, { skills: disabled },
    { skills: undefined }, { skills: emptyBook('other') }, { artModels: [{ ...profile, model: 'other' }] },
    { artModels: [{ ...profile, name: 'Other' }] }, { prefs: { imageProfile: '' } }]) {
    assert.equal(artReference({ ...chat, ...change }, prior), undefined)
    assert.equal(artReference({ ...chat, ...change }, staged), undefined)
  }
  assert.equal(artReference({ ...chat, turns: [] }, prior), undefined)
  assert.equal(artReference(chat, { ...prior, image: { ...image, id: second.id } }), undefined)
  assert.equal(artReference(chat, { ...staged, image: { ...image, uri: 'https://example.org/a.png' } }), undefined)
})

test('chat-only, device commands, another skill, a document or a wake grant cannot silently take an image', () => {
  const options = { deviceOnly: false, artReference: artReference(chat, staged)! }
  const send = (overrides = {}, only = false, endpoint = 'online', text = 'edit') =>
    phoneStartRequest(only, text, endpoint, undefined, { ...options, ...overrides })
  assert.throws(() => send({}, true))
  assert.throws(() => send({}, false, 'device'))
  assert.throws(() => send({}, false, 'online', '  '))
  for (const change of [{ deviceOnly: true }, { ticket: 'wake' }, { skill: 'other' }]) assert.throws(() => send(change))
  assert.throws(() => phoneStartRequest(false, 'edit', 'online', { name: 'file', text: 'other' }, options))
  assert.doesNotThrow(() => send({ skill: 'image-studio' }))
})

test('failed start keeps the image, late or repeated callbacks cannot delete an accepted image', () => {
  const deleted: string[] = []
  const refs = createArtSelection(id => deleted.push(id))
  refs.replace(staged)
  const reject = refs.begin(staged)!
  assert.equal(refs.begin(staged), undefined)
  reject(false)
  assert.equal(refs.snapshot(), staged)
  const accepted = refs.begin(staged)!
  reject(true)
  assert.equal(refs.snapshot(), staged)
  refs.replace()
  assert.deepEqual(deleted, [])
  accepted(true)
  accepted(false)
  assert.equal(refs.snapshot(), undefined)
  assert.deepEqual(deleted, [])
})

test('only temporary picker files are discarded on replacement, unmount or a late failed handoff', () => {
  const deleted: string[] = []
  const refs = createArtSelection(id => deleted.push(id))
  refs.replace(staged)
  refs.replace(prior)
  refs.remove(staged)
  assert.equal(refs.snapshot(), prior)
  assert.equal(refs.begin(staged), undefined)
  refs.remove(prior)
  assert.deepEqual(deleted, [image.id])
  const next = { ...staged, image: second }
  refs.replace(next)
  const finish = refs.begin(next)!
  refs.replace()
  assert.deepEqual(deleted, [image.id])
  finish(false)
  finish(false)
  assert.deepEqual(deleted, [image.id, second.id])
})

test('only a current, complete ticket for the selected provider and model can be confirmed', () => {
  const expected = { chat: 'chat', ticket: 'ticket' }
  assert.deepEqual(artReview(state, art, true), { request: expected, canConfirm: true })
  assert.equal(artReview(state, art, false), undefined)
  assert.equal(artReview({ ...state, readonly: true }, art, true), undefined)
  assert.equal(artReview({ ...state, id: undefined }, art, true), undefined)
  for (const status of ['running', 'done', 'partial', 'failed', 'cancelled'] as const)
    assert.equal(artReview(state, { ...art, status }, true), undefined)
  assert.equal(artReview(state, { ...art, ticket: '  ' }, true), undefined)
  for (const replace of [{ profile: 'other' }, { model: 'other' }, { provider: 'another' }, { count: 3 }, { size: '512x512' },
    { reference: { ...image, uri: 'https://example.org/remote.png' } }])
    assert.equal(artReview(state, { ...art, ...replace }, true)?.canConfirm, false)
  const off = { ...state, prefs: { imageProfile: '' } }
  assert.equal(imageProfile(off), undefined)
  assert.deepEqual(artReview(off, art, true), { request: expected, canConfirm: false })
})

test('duplicate approval or decline is blocked while pending and after a potentially billed response', () => {
  for (const status of ['ok', 'failed', 'stale', 'cancelled', 'busy', 'unavailable'] as const) {
    const gate = artDecisionGate()
    assert.ok(gate.claim())
    assert.equal(gate.claim(), false)
    gate.settle(status)
    assert.equal(gate.claim(), status === 'busy' || status === 'unavailable')
  }
})

test('only local image metadata from the picker can be displayed', () => {
  const remote = { ...image, uri: 'https://example.org/remote.png' }
  assert.equal(localImage({ ...image, height: 0 }), false)
  assert.equal(readArtResponse(JSON.stringify({ status: 'ok', image: remote })).image, undefined)
  assert.deepEqual(readArtResponse(JSON.stringify({ status: 'ok', image })), { status: 'ok', image })
  assert.deepEqual(readArtResponse('null'), { status: 'failed' })
  assert.deepEqual(readArtResponse('{"status":"cancelled"}'), { status: 'cancelled' })
})
