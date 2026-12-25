import assert from 'node:assert/strict'
import test from 'node:test'
import type { PhoneArt, Turn } from '../../modules/kivio-agent'
import { artDecisionGate, artResultImage, artReview } from './phoneArtState'
import { citedReply } from './phoneCitedReply'
import { citationTurn, phoneReplyContent, phoneTaskTurn, reviewWebResult, taskActivity } from './phoneTaskTurn'
import { canRetryTask, imageAfterInspection, incompleteTask, phoneActivity } from './phoneVisual'

const profile = { id: 'images', model: 'test-model', name: 'Example' }
const state = { id: 'chat', prefs: { imageProfile: profile.id }, artModels: [profile], active: false, readonly: false }
const image = { id: 'one', uri: 'file:///images/one.png', width: 1024, height: 1024 }
const request: PhoneArt = {
  status: 'review', ticket: 'review-token', prompt: 'Use the two verified readings 8 °C and 11 °C.',
  size: '1024x1024', count: 1, profile: profile.id, model: profile.model, provider: profile.name,
}
const turn: Turn = {
  prompt: 'Check two readings and draw a chart', task: 'read', recordId: 'turn', reported: true,
  completed: false, receipt: true, privateResult: true, art: request, text: 'Review the image request.',
  checklist: ['First reading', 'Second reading'].map(goal => ({ app: 'Weather', goal, state: 'done' })),
  activity: [{ kind: 'scroll', state: 'failed' }, { kind: 'nodes', state: 'done', target: 'private text' }],
}

test('a reported inspection cannot finish or obscure an image request on the same turn', () => {
  const device = { taskKey: 'read', background: 'old display', taskPhase: 'finished' as const }
  const live = { record: 'turn', text: 'Task complete', calls: ['read_document'] }
  for (const status of ['review', 'running', 'cancelled', 'done'] as const) {
    const art = { ...request, status, ticket: status === 'review' ? request.ticket : undefined,
      images: status === 'done' ? [image] : undefined }
    const row = { ...turn, art, completed: status === 'done' }
    const shown = phoneTaskTurn(row, device, true, text => text)
    assert.equal(shown, row)
    assert.equal(shown.art, art)
    assert.equal(shown.art?.prompt, request.prompt)
    assert.equal(taskActivity(shown, device), undefined)
    assert.equal(phoneReplyContent(shown, false, status === 'running', live).streaming, false)
    const { receipts } = phoneActivity(shown, live)
    assert.deepEqual(receipts.map(e => e.kind), ['scroll', 'nodes'])
    assert.equal(receipts[1].target, undefined)
    assert.equal(imageAfterInspection(shown), true)
    assert.equal(incompleteTask(shown, receipts), false)
    assert.equal(shown.completed, status === 'done')
    assert.equal(artResultImage(shown.art, 'one'), status === 'done' ? image : undefined)
    assert.equal(canRetryTask({ ...shown, retryTask: true }), false)
  }
})

test('the inspection receipt supplies no consent and cannot authorize a second submission', () => {
  const reviewed = artReview(state, request, true)
  assert.deepEqual(reviewed, { request: { chat: state.id, ticket: request.ticket }, canConfirm: true })
  assert.equal(artReview(state, request, false), undefined)
  assert.equal(artReview({ ...state, active: true }, request, true)?.canConfirm, false)
  assert.equal(artReview(state, { ...request, model: 'other' }, true)?.canConfirm, false)
  for (const status of ['running', 'done', 'cancelled', 'partial', 'failed'] as const)
    assert.equal(artReview(state, { ...request, status }, true), undefined)
  const gate = artDecisionGate()
  assert.equal(gate.claim(), true)
  assert.equal(gate.claim(), false)
  assert.equal(gate.settle('ok'), true)
  assert.equal(gate.claim(), false)
})

test('a stale or incomplete inspection, a failed image and an unconfirmed message still need attention', () => {
  for (const row of [
    { ...turn, error: 'stopped' },
    { ...turn, reported: false },
    { ...turn, privateResult: false },
    { ...turn, art: { ...request, ticket: '' } },
    { ...turn, messageOutcome: 'unverified' as const },
    { ...turn, activity: [{ kind: 'submit_text', state: 'sent' as const }] },
    { ...turn, checklist: [{ app: 'Weather', goal: 'Tomorrow', state: 'pending' as const }] },
    ...(['failed', 'partial', 'done'] as const).map(status => ({ ...turn, art: { ...request, status } })),
  ]) assert.equal(incompleteTask(row, []), true)
  assert.equal(imageAfterInspection({ ...turn, art: undefined }), false)
  assert.equal(imageAfterInspection({ ...turn, reported: false }), false)
  assert.equal(imageAfterInspection({ ...turn, task: undefined }), false)
})

test('device results remain private and the adjacent public answer keeps its citations', () => {
  const url = 'https://example.org/weather'
  const content = 'Reading ' + url
  const citations = [{ url, kind: 'body' as const, title: 'Weather' }]
  const stale = { ...turn, citations, webResult: content }
  assert.equal(reviewWebResult(stale, true), undefined)
  assert.equal(citedReply(content, '', citationTurn(stale)), undefined)
  const publicTurn = { prompt: 'Weather', reported: true, completed: true, citations }
  assert.equal(citedReply(content, '', citationTurn(publicTurn))?.sources[0].url, url)
})
