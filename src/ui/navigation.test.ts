import assert from 'node:assert/strict'
import test from 'node:test'
import type { Host } from '../core/types'
import { readPlace, rememberPlace, resumePage } from './resume'
import { findCommands } from './commandSearch'
import {
  CURVE_IN_OUT,
  CURVE_OUT,
  CURVE_SHEET,
  detent,
  direction,
  dismissDuration,
  heldSegment,
  moved,
  pluralEn,
  project,
  releaseTab,
  resist,
  shouldDismiss,
  shouldDismissToast,
} from './motion'

test('held segments select the actual item, even in RTL, and ignore gutters or removed stops',()=>{
  const boxes=[{x:94,y:4,width:108,height:44},{x:4,y:4,width:90,height:44}]
  assert.equal(heldSegment(boxes,2,94,26),0)
  assert.equal(heldSegment(boxes,2,93,26),1)
  assert.equal(heldSegment(boxes,1,93,26),-1)
  assert.equal(heldSegment(boxes,2,101,48),-1)
  assert.equal(heldSegment(boxes,2,3,10),-1)
  assert.equal(heldSegment(boxes,2,202,31),-1)
  assert.equal(heldSegment(boxes,2,NaN,31,1),1)
  assert.equal(heldSegment(boxes,2,94,Infinity,1),1)
  assert.equal(heldSegment(boxes,2,202,31,1),-1)
  assert.equal(heldSegment(boxes,2,94,26,1),0)
  assert.equal(heldSegment([{...boxes[0],y:48},boxes[0]],2,108,90),0)
})

function device(key: string): Host {
  return {
    key,
    label: 'Mac ' + key,
    status: 'offline',
    environmentId: 'environment-' + key,
    machine: 'laptop',
    os: 'darwin',
    kind: 'direct',
    base: 'https://localhost',
    full: true,
    writable: false,
    canStop: false,
    capabilities: {},
    notices: [],
    unread: 0,
    notificationsEnabled: false,
    pending: [],
    chats: {},
    drafts: {},
    uploads: {},
    deliveries: [],
    projects: [{ id: 'project', name: 'Studio' }],
    sets: [],
    threads: [{ id: 'collision', title: '整理邮件', projectId: 'project', createdAt: 1, updatedAt: 1 }],
    tasks: [{ id: 'collision', name: 'Weekly', kind: 'automation', enabled: false, trigger: 'daily' }],
    bots: [{ id: 'collision', name: 'Bot', updatedAt: 1 }],
  }
}
const chat = { name: 'chat', hostId: 'A', conversationId: 'collision' } as const

test('restart uses cached identities only on the same authorization and environment', () => {
  const a = device('A'),
    b = device('B')
  const saved = rememberPlace('Workspace', chat, [a, b])
  const place = readPlace(JSON.stringify(saved))
  assert.deepEqual(resumePage(place, [b, a]), chat)
  assert.equal(resumePage(place, [b]), undefined)
  assert.equal(resumePage(place, [{ ...a, environmentId: b.environmentId }]), undefined)
  for (const status of ['approval', 'login', 'revoked', 'upgrade'] as const)
    assert.equal(resumePage(place, [{ ...a, status }]), undefined)
  a.threads[0].archived = true
  assert.equal(resumePage(place, [a]), undefined)
})

test('saved location cannot replay approvals, launch tools or navigate to a different task kind', () => {
  const a = device('A')
  for (const raw of ['invalid', '{}', '{"tab":"terminal"}', null])
    assert.deepEqual(readPlace(raw), { tab: 'Home' })
  assert.deepEqual(rememberPlace('Home', { ...chat, interactionId: 'pending' }, [a]), { tab: 'Home' })
  assert.deepEqual(
    rememberPlace('Workspace', { name: 'tools', hostId: 'A', id: 'collision', initial: 'terminal' }, [a]),
    { tab: 'Workspace' },
  )
  assert.deepEqual(rememberPlace('Home', { ...chat, conversationId: 'token=unsafe' }, [a]), { tab: 'Home' })
  const page = { name: 'task', hostId: 'A', kind: 'automation', id: 'collision' } as const
  const place = rememberPlace('Tasks', { ...page, runId: 'old' }, [a])
  assert.deepEqual(resumePage(place, [a]), page)
  assert.equal(JSON.stringify(place).includes('old'), false)
  a.tasks[0].kind = 'schedule'
  assert.equal(resumePage(place, [a]), undefined)
  assert.deepEqual(
    readPlace('{"tab":"Home","detail":{"kind":"pair","key":"A","id":"a","environment":"b"}}'),
    { tab: 'Home' },
  )
})

test('command search is bilingual, limits work shown and cannot expose a revoked directory', () => {
  const a = device('A'),
    b = device('B')
  const search = (q: string) => findCommands([a, b], q, (zh, _en) => zh, true)
  assert.equal(search('ＴＨＥＭＥ')[0].title, '设置')
  assert.equal(search('邮件 studio').length, 2)
  assert.deepEqual(search('mac a 邮件')[0].destination, chat)
  a.status = 'revoked'
  assert.equal(search('邮件').length, 1)
  assert.equal(search('weekly').length, 1)
  b.threads = Array.from({ length: 10000 }, (_, i) => ({ ...b.threads[0], id: String(i) }))
  assert.ok(search('邮件').length <= 24)
  assert.deepEqual(search('not-a-name'), [])
})

test('tap tolerance, axis lock and resistance distinguish a drag from jitter', () => {
  assert.equal(moved(6, 7), false)
  assert.equal(direction(5, 7), 'undecided')
  assert.equal(direction(-26, 11), 'x')
  assert.equal(direction(8, -19), 'y')
  assert.equal(direction(20, 21), 'diagonal')
  assert.ok(resist(10, 18) > 0 && resist(200, 18) < 18)
  assert.equal(resist(-100, 18), -resist(100, 18))
})

test('magnetic stops keep the current side in the dead band and mirror flicks in RTL', () => {
  const centers = [24, 104, 184]
  assert.equal(detent(centers, 0, 68), 0)
  assert.equal(detent(centers, 0, 70), 1)
  assert.equal(detent(centers, 1, 61), 1)
  assert.equal(detent(centers, 1, 58), 0)
  assert.equal(releaseTab(centers, 1, 115, 0.7, 0), 1)
  assert.equal(releaseTab(centers, 1, 118, 0.7), 2)
  assert.equal(releaseTab([...centers].reverse(), 1, 118, 0.7), 0)
  assert.equal(releaseTab(centers, 0, 1, -0.8), 0)
})

test('a short pull rebounds, sustained pulls and flings dismiss, reversing cancels', () => {
  assert.equal(shouldDismiss(500, 30, 0.1), false)
  assert.equal(shouldDismiss(500, 30, 1.1), true)
  assert.equal(shouldDismiss(500, 120, 0.1), true)
  assert.equal(shouldDismiss(500, 135, -0.5), false)
  assert.equal(dismissDuration(500, 0, 0), 165)
  assert.ok(dismissDuration(500, 260, 0) < dismissDuration(500, 0, 0))
  assert.ok(dismissDuration(500, 120, 2.2) < dismissDuration(500, 120, 0.1))
  assert.ok(dismissDuration(500, 480, 3.0) >= 85)
})

test('canonical curves, momentum projection, toast flick dismissal and English pluralization', () => {
  assert.deepEqual(CURVE_OUT, [0.23, 1, 0.32, 1])
  assert.deepEqual(CURVE_IN_OUT, [0.77, 0, 0.175, 1])
  assert.deepEqual(CURVE_SHEET, [0.32, 0.72, 0, 1])
  assert.ok(project(-0.4) < -150)
  assert.equal(project(0), 0)
  // Upward flick or sustained upward swipe dismisses top toast; downward drag cancels.
  assert.equal(shouldDismissToast(-8, -0.25), true)
  assert.equal(shouldDismissToast(-26, 0), true)
  assert.equal(shouldDismissToast(-5, 0), false)
  assert.equal(shouldDismissToast(18, 0.3), false)
  assert.equal(shouldDismissToast(-28, 0.25), false)
  assert.equal(pluralEn(0, 'computer'), '0 computers')
  assert.equal(pluralEn(1, 'computer'), '1 computer')
  assert.equal(pluralEn(2, 'computer'), '2 computers')
  assert.equal(pluralEn(1, 'Bot'), '1 Bot')
  assert.equal(pluralEn(3, 'Bot'), '3 Bots')
})

test('a late exact command match outranks thousands of partial titles, development context stays in the chat', () => {
  const h = device('A')
  h.threads = Array.from({ length: 10000 }, (_, i) => ({
    ...h.threads[0],
    title: 'Release ' + i,
    id: String(i),
  }))
  h.threads.push({ ...h.threads[0], id: 'collision', title: 'Release' })
  const search = (q: string) => findCommands([h], q, (_zh, en) => en, true, chat)
  assert.deepEqual(search('release')[0].destination, chat)
  assert.deepEqual(search('diff')[0].destination, {
    name: 'tools',
    hostId: 'A',
    id: 'collision',
    initial: 'diff',
  })
  h.status = 'login'
  assert.deepEqual(search('diff'), [])
})

test('in-app inbox taps revalidate the original host, conversation, run, interaction and message', async () => {
  const { currentInboxEntry } = await import('./inbox')
  const question = {
    conversationId: 'c',
    interactionId: 'q',
    runId: 'r',
    kind: 'input' as const,
    createdAt: 1,
  }
  const event = { ...question, kind: 'question' as const, id: 'notice', read: false, messageId: 'm' }
  const h = {
    key: 'key',
    environmentId: 'env',
    status: 'online' as const,
    inboxReady: true,
    pending: [question],
    notices: [event],
  }
  assert.ok(currentInboxEntry(h, h, event, question))
  for (const changed of [
    { key: 'other' },
    { environmentId: 'other' },
    { inboxReady: false },
    { pending: [] },
    { notices: [] },
    { status: 'offline' as const },
  ])
    assert.equal(currentInboxEntry({ ...h, ...changed }, h, event, question), false)
  for (const key of ['id', 'interactionId', 'messageId', 'runId', 'conversationId'])
    assert.equal(currentInboxEntry(h, h, { ...event, [key]: 'other' }), false)
  assert.equal(currentInboxEntry({ ...h, pending: [] }, h, event), false)
  assert.ok(currentInboxEntry(h, h, undefined, question))
})
