import test from 'node:test'
import assert from 'node:assert/strict'
import type { AppleProfile } from '../system'
import { bytes, memoryExcerpt } from './appleContext'
import { appleModelRequest, applePlanningStep } from './appleDecision'
import { applePlanningRoute, type ApplePlanningRoute } from './appleModelLibrary'
import { prepareAppleChange, prepareAppleTurn, type AppleTurn } from './appleTurn'

const scope = 'sample'
const chat = (id: number, question: string, text: string): AppleTurn => ({
  id, question, reply: {text, actions: []}, scope, applied: [],
})
const setup: AppleProfile = {
  support: 'rust', enabled: 'yes', planningMode: 'v2', chatId: 'chat', model: 'chat-model',
  decisionId: '', decision: '', lightId: 'light', light: 'mini', lightBase: 'https://example.invalid',
}
const plain = {
  mode: 'plan' as const, attachment: false, manualSkill: false, revision: false, spoken: false,
}

test('iOS contextual plans use only the profile that can see a correction or previous turn', async () => {
  const prior = chat(1, 'Original label', 'PRIVATE earlier value')
  const request = 'Change the last digit to 9'
  const correction = prepareAppleChange({ previous: 'PRIVATE interrupted draft', request }, scope, prior)!
  for (const input of [prepareAppleTurn(request, undefined, scope, prior)!.input, correction.input]) {
    for (const profile of [setup, {...setup, decisionId: 'other', decision: 'planner'},
      {...setup, decisionId: 'other', decision: 'gpt-6-luna'},
      {...setup, decisionId: 'chat', decision: setup.model}]) {
      const calls: ApplePlanningRoute[] = []
      const requests: string[] = []
      const route = applePlanningRoute(profile, { ...plain, hasContext: input !== request })
      const step = await applePlanningStep(profile, route, async model => {
        calls.push(model)
        const sent = appleModelRequest(model, request, input, {system: 'policy', choices: [], shortcuts: []})
        requests.push(sent.text)
        return { reply: { text: 'ok', actions: [] } }
      }, () => true, () => false, () => true)
      assert.ok(step && !step.again && !step.planned)
      assert.deepEqual(calls, [profile.decisionId === 'chat' ? 'shared' : 'chat'])
      assert.deepEqual(requests, [input])
    }
  }
  assert.equal(applePlanningRoute(setup, { ...plain, hasContext: false }), 'planner')
})

test('iOS keeps a relevant exchange and its correction as the latest answer approaches the input ceiling', () => {
  const first = chat(1, 'Bluebird order reference K93.', 'Saved in this conversation.')
  const correction = chat(2, 'Correction, D41.', 'The corrected code is D41.')
  const question = 'What was the Bluebird order reference?'
  for (const size of [3700, 4030, 4100, 4350, 8000]) {
    const prior = chat(3, 'Give me the agenda', 'x'.repeat(size) + ' END')
    const turn = prepareAppleTurn(question, undefined, scope, prior, [first, correction, prior])!
    const message = JSON.parse(turn.input)
    assert.equal(message.request, question)
    assert.deepEqual(message.earlier?.map((item: { request: string }) => item.request),
      [first.question, correction.question])
    assert.ok(turn.input.length <= question.length + 4200)
    assert.match(message.previous.answer, /END$/)
    if (message.previous.answer !== prior.reply.text) assert.ok(turn.excerpt && message.previous.excerpt)
  }
  const prior = chat(3, 'Give me the agenda', 'x'.repeat(4060))
  const unrelated = prepareAppleTurn('Lighthouse?', undefined, scope, prior, [first, correction, prior])!
  assert.equal(JSON.parse(unrelated.input).previous.answer, prior.reply.text)
})

test('iOS keeps short notes verbatim when the original fits', () => {
  for (const value of [' A\n\n B ', '🎐', '  One short note.\r\n\tSecond line.  ']) {
    for (const budget of [bytes(value), 96, 360]) assert.equal(memoryExcerpt(value, budget, 'note'), value)
  }
})

test('iOS prefers whole names over repeated longer identifiers', () => {
  const noise = Array.from({length: 80}, (_, i) => 'SuperAtlas ' + i)
  const note = ['Atlas K47', ...noise, 'updated Friday'].join('\n')
  const excerpt = memoryExcerpt(note, 240, 'Ａｔｌａｓ')
  assert.match(excerpt, /Atlas K47[\s\S]+updated Friday/)
  assert.ok(bytes(excerpt) <= 240)
})

test('iOS preserves a name split across passages without duplicating it or dropping the last change', () => {
  for (const name of ['Atlas', '蓝鹭']) {
    // At 240 bytes, a passage fits 35 ASCII characters. Split the token.
    const note = 'x'.repeat(35 * 6 + 31) + ' ' + name + ' K47 ' + 'x'.repeat(900) + ' Friday.'
    const excerpt = memoryExcerpt(note, 240, name)
    assert.ok(excerpt.includes(name + ' K47'), excerpt)
    assert.equal(excerpt.indexOf(name), excerpt.lastIndexOf(name))
    assert.match(excerpt, /Friday\.$/)
    assert.ok(bytes(excerpt) <= 240)
  }
})

test('iOS marks an excerpt in an earlier answer even if the latest pair fits intact', () => {
  const rows = [chat(1, 'Museum room?', 'galleries '.repeat(300)), chat(2, 'Next?', 'Yes')]
  const turn = prepareAppleTurn('Museum?', undefined, scope, rows[1], rows)!
  const input = JSON.parse(turn.input)
  assert.equal(input.previous.answer, 'Yes')
  assert.equal(input.previous.excerpt, undefined)
  assert.equal(input.earlier[0].excerpt, true)
  assert.equal(turn.excerpt, true)
})
