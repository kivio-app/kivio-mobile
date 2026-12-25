import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhoneSession, readDraft, writeDraft } from './phoneDrafts'
import { createArtSelection } from './phoneArtState'
import { extractQuotablePassages } from './followUpQueue'
import { replyActions, readReplyLayout } from './replyStats'
import {
  canReviseReply, displayedPrompt, messageActions, messageDraft, messageDraftBlock,
  messageValue, phoneReplyKeys, type MessageTarget,
} from './phoneTextActions'

const access = { canRevise: true, canHandoff: true }
const turn = { prompt: 'question + merged context', originalPrompt: 'question', recordId: 'r', text: 'answer' }
const question: MessageTarget = { role: 'user', text: turn.originalPrompt, turn }
const answer: MessageTarget = { role: 'assistant', text: turn.text, turn }

test('both roles share text actions, while only answers offer the full reply bar', () => {
  assert.deepEqual(messageActions(question, access), {
    main: ['copy', 'selectText', 'quote', 'repeat'], extra: ['branch', 'deleteTurn'],
  })
  const { main, extra } = messageActions(answer, access)
  assert.deepEqual(main, ['copy', 'selectText', 'quote', 'regenerate', 'branch'])
  assert.deepEqual(extra, ['speak', 'repeat', 'share', 'save', 'handoff', 'deleteTurn'])
  const bar = replyActions(phoneReplyKeys(turn, access))
  assert.deepEqual(main.filter((key) => key !== 'selectText' && key !== 'quote'), bar.main)
  assert.deepEqual(extra, bar.extra)
})

test('selection, editing and quoting read exactly the pressed bubble or guidance', () => {
  const guidance = { ...question, text: 'new instruction', guidance: true }
  assert.equal(messageValue(answer, 'repeat'), 'question')
  assert.equal(messageValue(answer, 'quote'), 'answer')
  assert.equal(messageValue(question, 'copy'), 'question')
  assert.equal(messageValue(guidance, 'repeat'), 'new instruction')
  assert.deepEqual(messageActions(guidance, access).extra, [])
  const parts = extractQuotablePassages('a\n\nb\n\n```ts\nconst n = 1\n```')
  assert.deepEqual(messageDraft('quote', parts[1].text), { input: '> b\n\n' })
  assert.deepEqual(messageDraft('quote', parts[2].text), { input: '> ```ts\n> const n = 1\n> ```\n\n' })
})

test('custom ordering and overflow respect the same action permissions as the bar', () => {
  const layout = readReplyLayout({ main: ['share', 'speak', 'save'], extra: ['copy', 'repeat'] })
  const custom = messageActions(answer, access, layout, 2)
  assert.deepEqual(custom.main, ['selectText', 'quote', 'share', 'speak'])
  assert.deepEqual(custom.extra.slice(0, 3), ['save', 'copy', 'repeat'])
  const restricted = messageActions({ ...answer, allowed: ['copy'] }, access)
  assert.deepEqual(restricted, { main: ['copy', 'selectText'], extra: [] })
  assert.deepEqual(messageActions(answer, { ...access, canHandoff: false }).extra, ['speak', 'repeat', 'share', 'save', 'deleteTurn'])
  const pinned = readReplyLayout({ main: ['deleteTurn', 'copy'], extra: ['branch', 'regenerate'] })
  assert.equal(messageActions(answer, access, pinned).main[0], 'deleteTurn')
  assert.equal(messageActions(answer, { ...access, canRevise: false }, pinned).main.includes('deleteTurn'), false)
  const user = messageActions(question, access, layout)
  assert.deepEqual(user.main.concat(user.extra).sort(), ['branch', 'copy', 'deleteTurn', 'quote', 'repeat', 'selectText'])
})

test('pending or unbound turns never expose whole-turn changes', () => {
  const scope = { id: 'a', queueAnchor: 'r', queueScope: 's' }
  assert.equal(canReviseReply(scope), true)
  assert.equal(canReviseReply({ ...scope, queue: [{ id: 'x', text: 'queued' }] }), false)
  assert.equal(canReviseReply({ ...scope, queueScope: undefined }), false)
  assert.equal(canReviseReply({ ...scope, queueAnchor: '' }), false)
  for (const keys of [
    phoneReplyKeys(turn, { ...access, block: 'draft' }),
    phoneReplyKeys(turn, { ...access, canRevise: false }),
    phoneReplyKeys({ ...turn, recordId: undefined }, access),
    phoneReplyKeys({ ...turn, task: 'unfinished' }, access),
  ]) {
    assert.equal(keys.some((key) => ['branch', 'deleteTurn', 'regenerate'].includes(key)), false)
  }
})

test('busy and read-only chats keep copy and selection without mutating actions', () => {
  for (const block of ['readonly', 'busy'] as const) {
    for (const target of [question, answer])
      assert.deepEqual(messageActions(target, { ...access, block }), { main: ['copy', 'selectText'], extra: [] })
  }
})

test('editing uses exactly the visible question without appended task context', () => {
  const originalPrompt = '  重新整理下面这段文字\n保留换行'
  const prompt = originalPrompt + '\n[expanded instructions]'
  assert.equal(displayedPrompt({ prompt }), prompt)
  assert.equal(displayedPrompt({ prompt, originalPrompt: '' }), '')
  assert.deepEqual(messageDraft('repeat', displayedPrompt({ prompt, originalPrompt })), { input: originalPrompt })
})

test('a quote leaves room for a follow-up and treats every line as quoted data', () => {
  assert.equal(messageDraft('quote', 'a\rb\u2028c\u2029d').input, '> a\n> b\n> c\n> d\n\n')
  const body = '/command\r\n\r\n[link](https://example.invalid)\n```ts\n  const n = 1\n```'
  assert.deepEqual(messageDraft('quote', body), {
    input: '> /command\n> \n> [link](https://example.invalid)\n> ```ts\n>   const n = 1\n> ```\n\n',
  })
})

test('empty or oversized edits are declined rather than truncated', () => {
  assert.deepEqual(messageDraft('repeat', ' \n'), { error: 'empty' })
  assert.equal(messageDraft('repeat', 'x'.repeat(8000)).input?.length, 8000)
  assert.deepEqual(messageDraft('repeat', 'x'.repeat(8001)), { error: 'length' })
  assert.equal(messageDraft('quote', 'x'.repeat(7996)).input?.length, 8000)
  assert.deepEqual(messageDraft('quote', 'x'.repeat(7997)), { error: 'length' })
})

test('existing text, attachments and pending composer content block both actions', () => {
  const block = messageDraftBlock
  assert.equal(block(false, false, undefined, false), undefined)
  for (const action of ['repeat', 'quote'] as const) {
    assert.deepEqual(messageDraft(action, 'x', block(true, false, undefined, false)), { error: 'readonly' })
    assert.deepEqual(messageDraft(action, 'x', block(false, true, undefined, false)), { error: 'busy' })
    assert.deepEqual(messageDraft(action, 'x', block(false, false, undefined, true)), { error: 'draft' })
    for (const existing of [{ input: ' ' }, { input: 'draft' }, { input: '', attachment: { text: 'file' } }])
      assert.deepEqual(messageDraft(action, 'x', block(false, false, existing, false)), { error: 'draft' })
  }
})

test('task review cannot fill an empty read-only composer or an image-only draft', () => {
  const references = createArtSelection(() => {})
  const block = (readonly = false) => messageDraftBlock(readonly, false, undefined, !!references.snapshot())
  assert.equal(block(true), 'readonly')
  references.replace({ scope: 'a', staged: true, image: { id: 'image', uri: 'file:///photo.png', width: 32, height: 32 } })
  assert.equal(block(), 'draft')
  references.replace()
  assert.equal(block(), undefined)
})

test('a draft arriving before dismissal is protected and remains scoped to its own chat', () => {
  const session = createPhoneSession()
  const here = { id: 'a', bot: '', profile: 'offline', draftGroup: '' }
  const there = { ...here, id: 'b' }
  const blocked = (chat: typeof here) => messageDraftBlock(false, false, readDraft(session.snapshot(), chat), false)
  assert.equal(blocked(here), undefined)
  session.update((old) => writeDraft(old, here, { input: 'newer' }))
  assert.deepEqual(messageDraft('repeat', 'older', blocked(here)), { error: 'draft' })
  assert.deepEqual(messageDraft('repeat', 'older', blocked(there)), { input: 'older' })
  assert.equal(readDraft(session.snapshot(), here)?.input, 'newer')
})
