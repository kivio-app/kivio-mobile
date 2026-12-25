import test from 'node:test'
import assert from 'node:assert/strict'
import type { AppleProfile } from '../system'
import { appleModelRequest, applePlanningStep, deviceChoices, deviceSelection, planningOnly } from './appleDecision'
import { appleModelRows, type ApplePlanningRoute } from './appleModelLibrary'
import { isLuna } from './modelRoles'
import { AppleSteering } from './appleFollowUps'
import { ModelIssue } from './modelIssue'

const shortcuts = [
  {id: '9d81f197-540c-45fe-b356-641a82b65524', name: '文件夹', purpose: '保存指定文字', input: true},
  {id: 'd91bc441-8825-4806-bbea-a5e80f7278d9', name: '到家', purpose: '灯光和场景', input: false},
]
const skills = [
  {id: 'on-my-phone', name: 'Draft', brief: 'Rewrite', instructions: 'private rules', starter: 'draft text'},
]
test('dedicated Apple selection proposes only an existing shortcut without an argument', () => {
  const choices = deviceChoices(skills,shortcuts)
  assert.deepEqual(choices.map(o=>o.value), ['plan','project','shortcut_2','skill_0'])
  const wire = JSON.stringify(choices)
  assert.doesNotMatch(wire, /9d81f197|d91bc441|文件夹|on-my-phone|private rules|draft text/)
  const select = (id:string) => deviceSelection(id, choices, skills, shortcuts, '打开到家')
  assert.deepEqual(select('shortcut_2').reply?.actions, [
    {kind:'shortcut',binding:shortcuts[1].id,name:'到家',text:''},
  ])
  assert.deepEqual(select('project').reply?.actions, [{kind:'project'}])
  assert.equal(select('skill_0').skill, skills[0])
  for (const bad of ['shortcut_1','shortcut_22','tool','submit','plan','{"actions":[]}','skill_1']) {
    assert.equal(select(bad).reply, undefined)
    assert.equal(select(bad).skill, undefined)
  }
})
test('Apple decision menu respects bridge limits and omits instruction bodies', () => {
  const rows = deviceChoices(Array(64).fill({...skills[0], brief:'🦉'.repeat(160)}), shortcuts)
  assert.ok(rows.length>4 && rows.length<32)
  assert.ok(Buffer.byteLength(JSON.stringify(rows))<=8100)
  const model='OpenAI/gpt-6-luna:service'
  assert.ok(isLuna(model))
  assert.deepEqual(appleModelRows(['saved'],[model,'chat'],'decision'),[model])
  assert.deepEqual(appleModelRows([],['chat',model],'决策'),[model])
  assert.deepEqual(appleModelRows([],['chat',model],'轻量'),[model])
  assert.deepEqual(appleModelRows([],['chat',model],'对话'),[model])
})

const profile: AppleProfile = {
  support: 'rust', enabled: 'yes', planningMode: 'v2',
  chatId: 'a', model: 'chat', decisionId: 'b', decision: 'gpt-6-luna',
}
const always = () => true
const never = () => false
const policy = { system: 'text policy', choices: skills, shortcuts }

test('the native operation depends on the requested protocol and never sends prior turns to another account', () => {
  for (const route of ['chat', 'shared', 'planner', 'classifier'] as const) {
    const request = appleModelRequest(route, 'this request', 'PRIVATE prior turn', policy)
    assert.equal(request.decision, route !== 'chat')
    assert.equal(request.operation, route === 'classifier' ? 'choice' : 'text')
    assert.equal(planningOnly(route), route === 'planner' || route === 'classifier')
    assert.equal(request.text, planningOnly(route) ? 'this request' : 'PRIVATE prior turn')
    if (route === 'classifier') {
      assert.deepEqual(JSON.parse(request.system), deviceChoices(skills, shortcuts))
      assert.doesNotMatch(request.system, /text policy|private rules|draft text/)
    } else assert.equal(request.system, 'text policy')
  }
})

test('classification can request ordinary planning or fail, then Luna gets a text attempt before chat', async () => {
  for (const first of ['plan', 'invalid', 'unsupported', 'unavailable']) {
    const calls: ApplePlanningRoute[] = []
    const step = await applePlanningStep(profile, 'classifier', async route => {
      calls.push(route)
      if (route === 'classifier') {
        if (first === 'unsupported' || first === 'unavailable') throw new ModelIssue('service')
        return deviceSelection(first, deviceChoices(skills, shortcuts), skills, shortcuts, 'question')
      }
      if (route === 'planner' && first === 'unavailable') throw new ModelIssue('network')
      return { reply: { text: 'ok', actions: [] } }
    }, always, never, always)
    assert.deepEqual(calls, first === 'unavailable' ? ['classifier', 'planner', 'chat'] : ['classifier', 'planner'])
    assert.ok(step && !step.again)
    assert.equal(step.planned, first !== 'unavailable')
    assert.equal(step.usedFallback, first === 'unavailable')
  }
})

test('a shared Luna retries text once, a valid choice needs no second plan, and older bridges fall back to chat', async () => {
  for (const v of ['plan', 'project', 'shortcut_2', 'skill_0', 'legacy']) {
    const current = v === 'legacy' ? { ...profile, planningMode: undefined }
      : { ...profile, chatId: profile.decisionId, model: profile.decision }
    const calls: ApplePlanningRoute[] = []
    const step = await applePlanningStep(current, 'classifier', async route => {
      calls.push(route)
      return deviceSelection(v, deviceChoices(skills, shortcuts), skills, shortcuts, 'question')
    }, always, never, always)
    assert.ok(step && !step.again)
    assert.deepEqual(calls, v === 'plan' ? ['classifier', 'shared'] :
      v === 'legacy' ? ['classifier', 'chat'] : ['classifier'])
    assert.equal(step.planned, calls.length === 1)
  }
})

test('a cancelled, superseded, edited or backgrounded choice cannot launch a text retry', async () => {
  for (const reason of ['cancelled', 'superseded', 'edited', 'background']) {
    let current = true
    const calls: ApplePlanningRoute[] = []
    const request = applePlanningStep(profile, 'classifier', async route => {
      calls.push(route)
      if (reason === 'cancelled') throw new ModelIssue('cancelled')
      if (reason === 'superseded') current = false
      return { reply: undefined }
    }, () => current, () => reason === 'edited', () => reason !== 'background')
    if (reason === 'cancelled') await assert.rejects(request, /cancelled/)
    else assert.deepEqual(await request, reason === 'edited' ? { again: true } : undefined)
    assert.deepEqual(calls, ['classifier'])
  }
  const calls: ApplePlanningRoute[] = []
  const steering = new AppleSteering(async () => {})
  const request = applePlanningStep(profile, 'classifier', route => {
    calls.push(route)
    return new Promise<{reply: undefined}>(() => {})
  }, always, always, always, steering)
  assert.equal(steering.guide(), true)
  assert.deepEqual(await request, { again: true })
  assert.deepEqual(calls, ['classifier'])
})
