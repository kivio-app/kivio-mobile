import { strict as assert } from 'node:assert'
import test from 'node:test'
import { AppleFollowUps, AppleSteering, appleModelStep, followUpRoute } from './appleFollowUps'
import { ModelIssue, modelIssue } from './modelIssue'

const route = followUpRoute('thread', 'model-bot', 'sensitive')

test('a correction interrupts a still-pending model, waits for native cancellation, and absorbs consecutive edits', async () => {
  const q = new AppleFollowUps()
  let draft = 'Map of the station'
  let old!: (value: string) => void
  let ack!: () => void
  let stops = 0, finished = false
  const control = new AppleSteering(() => new Promise<void>((resolve) => { stops++; ack = resolve }))
  const change = () => {
    const next = q.integrateChange(route, draft)
    if (!next) return false
    draft = next.draft
    return true
  }
  const task = appleModelStep(() => new Promise<string>((resolve) => { old = resolve }),
    () => true, change, async () => assert.fail('unexpected fallback'), control)
  void task.then(() => { finished = true })
  q.offer(route, 'Another question')
  assert.equal(control.guide(), false)
  assert.equal(stops, 0)
  q.offer(route, 'No map, just the street', true)
  assert.equal(control.guide(), true)
  q.offer(route, 'In French', true)
  assert.equal(control.guide(), true)
  assert.equal(stops, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(finished, false)
  ack()
  assert.deepEqual(await task, { again: true })
  assert.equal(draft, 'Map of the station\n\nNo map, just the street\n\nIn French')
  assert.deepEqual(q.lines.map((row) => row.text), ['Another question'])
  assert.equal(control.guide(), false)
  old('obsolete map card')
  assert.deepEqual(await appleModelStep(async () => 'street', () => true, change, undefined, control),
    { again: false, value: 'street', usedFallback: false })
})

test('an edit during fallback stops that attempt and a late native error cannot start another request', async () => {
  let reject!: (reason: unknown) => void
  let started!: () => void
  let edits = 0, stops = 0, fallback = 0
  const ready = new Promise<void>((resolve) => { started = resolve })
  const control = new AppleSteering(async () => { stops++; throw Error('native cancellation unavailable') })
  const task = appleModelStep(async () => { throw Error('selector unavailable') }, () => true, () => edits > 0,
    () => new Promise<string>((_, fail) => { fallback++; reject = fail; started() }), control)
  await ready
  edits++
  assert.equal(control.guide(), true)
  assert.deepEqual(await task, { again: true })
  reject(modelIssue('cancelled'))
  assert.equal(fallback, 1)
  assert.equal(stops, 1)
})

test('a changed route, a stopped turn and an oversized edit cannot cancel an unrelated request', async () => {
  const q = new AppleFollowUps()
  q.offer(route, 'full correction', true)
  let active = true
  let resolve!: (value: string) => void
  let stops = 0
  const control = new AppleSteering(async () => { stops++ })
  const task = appleModelStep(() => new Promise<string>((done) => { resolve = done }), () => active,
    () => !!q.integrateChange(route, 'a'.repeat(11999)), undefined, control)
  assert.equal(control.guide(), false)
  active = false
  assert.equal(control.guide(), false)
  resolve('ignored')
  assert.equal(await task, undefined)
  assert.equal(stops, 0)
  assert.equal(q.lines[0].text, 'full correction')
})

test('stop during the cancellation barrier prevents the corrected turn from being automatically replayed', async () => {
  let active = true
  let ack!: () => void
  const control = new AppleSteering(() => new Promise<void>((done) => { ack = done }))
  const task = appleModelStep(() => new Promise<string>(() => {}), () => active, () => true, undefined, control)
  assert.equal(control.guide(), true)
  active = false
  ack()
  assert.equal(await task, undefined)
})

test('cancelling a native request cannot start a fallback or consume a new draft', async () => {
  const q = new AppleFollowUps()
  q.offer(route, '改为只提供文字', true)
  const interrupted = async () => { throw modelIssue('cancelled') }
  await assert.rejects(
    appleModelStep(interrupted, () => true, () => !!q.integrate(route, '打开地图'),
      async () => assert.fail('sent after cancellation')),
    (err: unknown) => err instanceof ModelIssue && err.code === 'cancelled',
  )
  assert.equal(q.lines[0].text, '改为只提供文字')
})

test('model messages contain only local labels and distinguish outages, network, quota and timeouts', () => {
  const codes = ['auth', 'model', 'service', 'network', 'timeout', 'limit', 'context', 'cancelled']
  for (const t of [(zh: string) => zh, (_: string, en: string) => en]) {
    const labels = codes.map(code => modelIssue(code)?.label(t))
    assert.ok(labels.every(Boolean))
    assert.equal(new Set(labels).size, codes.length)
  }
  assert.doesNotMatch(modelIssue('service')!.label(zh => zh), /网络/)
  for (const value of ['private server text', 'toString', '__proto__', ['auth'], null, undefined])
    assert.equal(modelIssue(value), undefined)
})

test('a mid-turn correction wins even if the first model fails, before fallback or card dispatch', async () => {
  for (const failed of [true, false]) {
    const q = new AppleFollowUps()
    const calls: string[] = []
    let request = '查地图'
    const result = await appleModelStep(async () => {
      calls.push(request)
      q.offer(route, '改成仅给我地址', true)
      if (failed) throw Error('503')
      return 'old map'
    }, () => true, () => {
      const next = q.integrate(route, request)
      if (next) request = next
      return !!next
    }, async () => { calls.push('stale fallback'); return 'old map' })
    assert.deepEqual(result, { again: true })
    assert.deepEqual(calls, ['查地图'])
    assert.equal(request, '查地图\n\n改成仅给我地址')
    assert.equal(q.lines.length, 0)
  }
})

test('fallback runs once, stale requests cannot consume edits, late corrections supersede fallback', async () => {
  let calls = 0
  const fail = async () => { ++calls; throw Error('failed') }
  assert.deepEqual(await appleModelStep(fail, () => true, () => false, async () => 42),
    { again: false, value: 42, usedFallback: true })
  await assert.rejects(appleModelStep(fail, () => true, () => false, fail), /failed/)
  assert.equal(calls, 3)
  let alive = true
  assert.equal(await appleModelStep(async () => { alive = false; return fail() }, () => alive,
    () => assert.fail('obsolete response consumed an edit'), fail), undefined)
  assert.equal(calls, 4)
  let steer = false
  assert.deepEqual(await appleModelStep(fail, () => true, () => steer, async () => {
    steer = true
    return 'stale'
  }), { again: true })
})

test('incoming shortcut never overwrites a busy draft or rides along with a queued turn', () => {
  const q = new AppleFollowUps()
  assert.equal(q.receiveDraft(route, '手机草稿', false), '手机草稿')
  q.offer(route, '排队')
  q.finish(route, true)
  assert.equal(q.receiveDraft(route, '快捷指令', false), undefined)
  assert.equal(q.next(route, true), undefined)
  assert.equal(q.receiveDraft(route, '另一条', true), undefined)
  assert.deepEqual(q.lines.map((line) => line.text), ['另一条', '快捷指令', '排队'])
  assert.equal(q.promote(q.lines[0].id, route), false)
  assert.equal(q.integrate(route, '提问'), undefined)
})

test('a shortcut arriving after a correction cannot block it or join the replanned request', async () => {
  for (const failed of [false, true]) {
    const q = new AppleFollowUps()
    q.begin(false)
    q.offer(route, '稍后再问')
    let prompt = '打开地图'
    const result = await appleModelStep(async () => {
      q.offer(route, '不要打开，只给地名', true)
      q.offer(route, '不需要解释', true)
      q.receiveDraft(route, '私人快捷指令', true)
      if (failed) throw Error('503')
      return 'old map'
    }, () => true, () => {
      const next = q.integrate(route, prompt)
      if (next) prompt = next
      return !!next
    }, async () => assert.fail('fallback received the old request'))
    assert.deepEqual(result, { again: true })
    assert.equal(prompt, '打开地图\n\n不要打开，只给地名\n\n不需要解释')
    assert.deepEqual(q.lines.map((v) => v.text), ['私人快捷指令', '稍后再问'])
    q.finish(route, true)
    assert.equal(q.next(route, true), undefined)
    assert.ok(q.lines[0].held)
  }
})

test('a change preserves paragraph boundaries and the complete recovery draft', () => {
  const queue = new AppleFollowUps()
  queue.begin(false)
  queue.offer(route, 'unrelated question')
  queue.offer(route, 'first change', true)
  queue.offer(route, 'Stop.\n\nOnly give me an address.', true)
  assert.deepEqual(queue.integrateChange(route, 'old task'), {
    draft: 'old task\n\nfirst change\n\nStop.\n\nOnly give me an address.',
    previous: 'old task\n\nfirst change',
    request: 'Stop.\n\nOnly give me an address.',
  })
  assert.deepEqual(queue.lines.map(row => row.text), ['unrelated question'])
})

test('one successful plain turn releases at most one follow-up in submission order', () => {
  const q = new AppleFollowUps()
  assert.ok(q.offer(route, '  Where?  '))
  assert.ok(q.offer(route, 'When?'))
  assert.equal(q.next(route, true), undefined)
  q.finish(route, true)
  const line = q.next(route, true)!
  assert.equal(line.text, 'Where?')
  assert.equal(q.next(route, true), undefined)
  assert.equal(q.remove(line.id), line)
  assert.equal(q.remove(line.id), undefined)
  q.finish(route, true)
  assert.equal(q.next(route, true)?.text, 'When?')
})

test('stopping, leaving the chat, a failed save or an action proposal never advances automatically', () => {
  const q = new AppleFollowUps()
  q.offer(route, 'Next')
  q.finish(route, false)
  assert.equal(q.next(route, true), undefined)
  q.finish(route, true)
  q.pause()
  assert.equal(q.next(route, true), undefined)
  q.finish(route, true)
  assert.equal(q.next(route, false), undefined)
  assert.equal(q.next(route, true), undefined)
  assert.equal(q.lines.length, 1)
})

test('a successful new task cannot revive guidance or leftovers from a cancelled one', () => {
  const q = new AppleFollowUps()
  q.begin(false)
  q.offer(route, 'the old instruction', true)
  q.pause()
  q.begin(false)
  assert.equal(q.integrate(route, 'new'), undefined)
  q.finish(route, true)
  assert.equal(q.next(route, true), undefined)
  assert.equal(q.lines[0].priority, false)
  assert.ok(q.promote(q.lines[0].id, route))
  assert.equal(q.integrate(route, 'new'), 'new\n\nthe old instruction')
})
test('no automatic sends or guidance after changing conversation, Bot, model or confirmation policy', () => {
  for (const other of [
    followUpRoute('next', 'model-bot', 'sensitive'),
    followUpRoute('thread', 'different', 'sensitive'),
    followUpRoute('thread', 'model-bot', 'always'),
    followUpRoute('thread', 'model-bot', 'sensitive', 'new-light-planner'),
  ]) {
    const q = new AppleFollowUps()
    q.offer(route, 'private')
    assert.equal(q.promote(q.lines[0].id, other), false)
    assert.equal(q.promote(q.lines[0].id, route), true)
    assert.equal(q.integrate(other, 'base'), undefined)
    q.finish(route, true)
    assert.equal(q.next(other, true), undefined)
    assert.equal(q.next(route, true), undefined)
    assert.equal(q.lines[0].text, 'private')
  }
})

test('multiple corrections re-plan one unsaved request, preserve their order and leave unrelated work queued', () => {
  const q = new AppleFollowUps()
  q.offer(route, '普通问题')
  q.offer(route, '改为周二')
  q.offer(route, '只看下午', true)
  const id = q.lines.at(-1)!.id
  assert.ok(q.promote(id, route))
  assert.equal(q.promote(id, route), false)
  assert.equal(q.integrate(route, '查会场'), '查会场\n\n只看下午\n\n改为周二')
  assert.equal(q.integrate(route, '查会场'), undefined)
  assert.deepEqual(
    q.lines.map((x) => x.text),
    ['普通问题'],
  )
})

test('an oversized correction is never cropped or folded into a partial prompt', () => {
  const q = new AppleFollowUps()
  assert.equal(q.offer(route, ' '.repeat(10)), false)
  assert.equal(q.offer(route, 'a'.repeat(12001)), false)
  assert.ok(q.offer(route, 'Correction', true))
  assert.equal(q.integrate(route, 'x'.repeat(11999)), undefined)
  assert.equal(q.lines[0].text, 'Correction')
  for (let i = 0; i < 11; i++) assert.ok(q.offer(route, 'text'))
  assert.equal(q.offer(route, 'overflow'), false)
  q.clear()
  for (let i = 0; i < 4; i++) assert.ok(q.offer(route, 'a'.repeat(12000)))
  assert.equal(q.offer(route, 'a'), false)
})

test('a draft recovered after cancellation never becomes a command, even with auto guide enabled', () => {
  const q = new AppleFollowUps()
  q.retainDraft(route, 'keep my half-written draft')
  q.finish(route, true)
  assert.equal(q.next(route, true), undefined)
  assert.equal(q.promote(q.lines[0].id, route), false)
  assert.equal(q.integrate(route, 'before'), undefined)
  assert.equal(q.lines[0].held, true)
  q.clear()
  assert.equal(q.lines.length, 0)
})
test('an edit interrupts an in-flight correction and discards its late action', async () => {
  let old!: (answer:string) => void
  let cancels = 0
  const control = new AppleSteering(async () => { cancels++ })
  const queue = new AppleFollowUps()
  queue.begin(false)
  const task = appleModelStep(() => new Promise<string>((resolve) => { old=resolve }), () => true,
    () => !!queue.integrateChange('current','Show a map'), undefined, control)
  queue.offer('current','Stop, answer in text',true)
  assert.equal(control.guide(),true)
  assert.deepEqual(await task,{again:true})
  old('{"text":"Map","actions":[{"kind":"map","place":"Old place"}]}')
  assert.equal(cancels,1)
})
