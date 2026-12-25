import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appleBase, appleCatalog, appleContent, appleInstructions, appleMap, appleReply } from './appleTask'

const event = {
  kind: 'event',
  title: '设计评审',
  start: '2027-02-03T14:00',
  end: '2027-02-03T14:45',
  location: '苏州博物馆',
}
const maps = { kind: 'map', place: '北京 & 上海 #10' }
const plan = (actions: unknown[], enabled = true) =>
  appleReply(JSON.stringify({ text: '请确认', actions }), 'plan', enabled)
test('local time, event duration, order and map query are explicit', () => {
  const value = plan([event, maps, { kind: 'project' }])!
  assert.deepEqual(
    value.actions.map((a) => a.kind),
    ['event', 'map', 'project'],
  )
  const item = value.actions[0]
  assert.ok(item.kind === 'event')
  assert.equal(item.start, new Date(2027, 1, 3, 14, 0).getTime() / 1000)
  assert.equal(item.end - item.start, 45 * 60)
  const url = new URL(appleMap(maps.place))
  assert.equal(url.origin, 'https://maps.apple.com')
  assert.equal(url.searchParams.get('q'), maps.place)
  assert.equal(url.hash, '')
  assert.equal(url.searchParams.size, 1)
})
test('a rejected final step invalidates the whole proposal, not just the offending part', () => {
  for (const bad of [
    null,
    {},
    { kind: 'shell' },
    { kind: 'project', command: 'pwd' },
    { kind: 'project', text: 'another task' },
    { kind: 'map', place: 'app://untrusted' },
    { ...maps, url: 'file:///secret' },
    { ...maps, place: '\ud800' },
    { ...maps, place: 'a\nb' },
    { ...event, start: '2027-02-29T10:00' },
    { ...event, start: '2027-02-03T29:00' },
    { ...event, end: event.start },
    { ...event, location: 'X'.repeat(261) },
    { ...event, end: '2029-06-01T01:00' },
    { ...event, title: 'a\u202ec' },
    { ...event, start: '2027-02-03T12:45Z' },
    { ...event, send: true },
  ])
    assert.equal(plan([maps, bad]), undefined)
  assert.equal(plan([maps, event], false), undefined)
  assert.equal(plan([event, event]), undefined)
  assert.equal(appleReply('{"text":"ignored","actions":[],"command":"open"}', 'plan', true), undefined)
})
test('commands or action-shaped data in quoted answers cannot run in plain text modes', () => {
  const json = JSON.stringify({ text: 'review', actions: [event] })
  for (const mode of ['summary', 'actions', 'rewrite', 'ask'] as const) {
    assert.deepEqual(appleReply(json, mode, true), { text: json, actions: [] })
  }
  assert.equal(appleReply('81', 'plan', true)?.text, '81')
  assert.equal(appleReply('Tell me the time', 'plan', true)?.actions.length, 0)
  assert.equal(appleReply('{bad json', 'plan', true), undefined)
  assert.equal(appleReply('', 'plan', true), undefined)
  assert.equal(appleReply('x'.repeat(64001), 'plan', true), undefined)
})
test('local date and actual system capability reach the model independently of the query', () => {
  const now = new Date(2027, 1, 3, 5, 6)
  assert.ok(appleInstructions('plan', now, false).includes('2027-02-03T05:06'))
  assert.ok(!appleInstructions('plan', now, false).includes('"kind":"event"'))
  assert.ok(appleInstructions('plan', now, true).includes('"kind":"event"'))
})
test('bound model servers reject credentials in addresses, redirects in query strings and insecure URLs', () => {
  assert.equal(appleBase('https://open.test/v1/chat/completions/'), 'https://open.test/v1')
  assert.equal(appleBase(' https://open.test:8443/custom/v1/ '), 'https://open.test:8443/custom/v1')
  for (const raw of [
    'http://a.test/v1',
    'https://a.test/../b',
    'https://a.test/%2e',
    'https://a.test/./v1',
    'https://a.test/v1?key=hi',
    'https://a.test/#path',
    'https://user@a.test/v1',
    'file://test',
    'https://a.test:67890/',
  ]) {
    assert.equal(appleBase(raw), undefined)
  }
  assert.deepEqual(appleCatalog('{"models":["id1","id2","",3,"id injection"]}'), ['id1', 'id2'])
  assert.deepEqual(appleCatalog('{"models":["id"],"error":"auth"}'), [])
  assert.equal(appleContent('{"content":"ok"}'), 'ok')
  assert.equal(appleContent('{"content":"discard","error":"auth"}'), undefined)
})
test('native device permissions and profile stay separate from the assistant and widget', () => {
  const model = readFileSync('modules/kivio-system/ios/KivioPhoneModel.swift', 'utf8')
  const event = readFileSync('modules/kivio-system/ios/KivioCalendarDraft.swift', 'utf8')
  const shortcut = readFileSync('platform/apple/KivioIntents.swift', 'utf8')
  assert.match(model, /kSecAttrAccessibleWhenUnlockedThisDeviceOnly/)
  const library = readFileSync('modules/kivio-system/ios/KivioModelLibrary.swift', 'utf8')
  assert.match(model, /library\.connection\(input\)/)
  assert.match(library, /saved\.base == base/)
  assert.match(library, /groups\.first\(where: \{ \$0\.id == id \}\)/)
  assert.match(library, /input\["revision"\] == revision/)
  assert.match(library, /expected\["base"\] == primary\.group\.base/)
  assert.match(library, /expected\["chatId"\] == chat/)
  assert.match(library, /expected\["revision"\] == revision/)
  assert.match(model, /library\.selected\(decision \? \.decision : \.chat, expected: expected\)/)
  assert.match(model, /library\.selected\(\.light, expected: expected\)/)
  assert.match(library, /"planningMode": "v2"/)
  assert.match(library, /guard classifier, expected\["planningMode"\] == "v2"/)
  assert.match(model, /operation: target\.operation/)
  const review = model.slice(model.indexOf('func reviewSkill('), model.indexOf('private func request('))
  assert.match(review, /library\.selected\(\.chat, expected: expected\)/)
  assert.doesNotMatch(review, /\.decision|\.light/)
  assert.match(library, /Connection\(base: target\.group\.base, key: target\.group\.key\)/)
  const returned = library.slice(library.indexOf('func settings('), library.indexOf('func connection('))
  assert.match(returned, /JSONEncoder\(\)\.encode\(safe\)/)
  assert.match(returned, /PublicGroup\(/)
  assert.doesNotMatch(returned, /\.key\b/)
  assert.doesNotMatch(library, /UserDefaults|SecItem/)
  assert.match(model, /kivio_apple_cancel/)
  assert.doesNotMatch(model, /UserDefaults.*set\((key|profile|p\.|data)/)
  assert.doesNotMatch(shortcut, /phoneModel|kivio_apple|[Ss]ecItem/)
  assert.match(event, /EKEventEditViewController/)
  assert.doesNotMatch(event, /(\.save\(|requestAccess|requestFullAccess|events\(matching:)/)
})
