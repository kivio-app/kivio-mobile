import test from 'node:test'
import assert from 'node:assert/strict'
import { chatChoices, chatLink, matchingChat, pastedChat } from './chatReference'
import { offeredToken, resolveShortcut, shortcutChoices, shortcutKey, type ShortcutScope } from './phoneComposerShortcuts'

const id = '6cf4bbf5-a706-4822-8df1-e0da1dfa3cc0'
const row = { id, title: 'Demo plan', folder: 'other', profile: 'a', bot: '', updated: 1762379375452,
  model: 'model', archived: false, pinned: false }
const state = { profile: 'a', id: 'current', history: [row],
  groups: [{ id: 'other', name: '松林', kind: 'project' as const, instructions: 'hidden instructions', pinned: false, collapsed: false }] }
const scope: ShortcutScope = { owner: 'a.current', zh: true, references: true, linked: key => matchingChat(state, key),
  chats: query => chatChoices(state, query, true) }

test('local chat links contain only the identifier and preserve surrounding draft text', () => {
  const url = chatLink(id)
  assert.equal(url, 'kivio://chat/' + id)
  assert.throws(() => chatLink('../db'))
  for (const input of ['继续看：' + url + '，保留原格式', '🟡 ' + url + ' follow up', url]) {
    const token = offeredToken(scope, input)!
    const item = shortcutChoices(scope, input, token)[0]
    assert.equal(item.kind, 'chat')
    const offer = { owner: scope.owner, text: input, token, key: shortcutKey(item) }
    assert.equal(resolveShortcut(scope, input, undefined, offer)?.draft, input.replace(url, ''))
    assert.equal(resolveShortcut({ ...scope, owner: 'changed' }, input, undefined, offer), undefined)
    assert.equal(resolveShortcut({ ...scope, linked: () => ({id, updated: row.updated + 1, folder: row.folder}) }, input, undefined, offer), undefined)
  }
  assert.equal(pastedChat(url + ' ' + url)?.multiple, true)
  for (const text of ['> ' + url, '    ' + url, '`' + url + '`', '~~~\n' + url + '\n~~~', 'https://site/' + url,
    url + '?token=unsafe', url + '/share', url + 'z', url + '#fragment']) assert.equal(pastedChat(text), undefined, text)
})

test('at sign uses current metadata and explicit selection across projects without sharing project rules', () => {
  const items = (input: string) => shortcutChoices(scope, input, offeredToken(scope, input)!)
  assert.equal(items('@')[0].kind, 'chat-list')
  assert.equal(items('@').some(item => item.title === row.title), false)
  for (const query of ['@对话', '@Demo', '@松林']) {
    const item = items(query)[0]
    assert.equal(item.kind, 'chat')
    assert.match(item.detail, /松林/)
    assert.doesNotMatch(JSON.stringify(item), /instructions/)
  }
  for (const patch of [{ archived: true }, { bot: 'legacy' }, { profile: 'b' }, { id: state.id }]) {
    const changed = { ...state, history: [{ ...row, ...patch }] }
    assert.equal(matchingChat(changed, id), undefined)
    assert.deepEqual(chatChoices(changed, 'demo', true), [])
  }
  assert.equal(matchingChat(state, id, row.updated - 1), undefined)
  assert.equal(matchingChat({ ...state, id }, id), undefined)
})

test('a moved conversation needs a fresh explicit choice even when its timestamp did not change', () => {
  const stale = { ...state, groups: [] }
  assert.equal(matchingChat(stale, id), undefined)
  assert.deepEqual(chatChoices(stale, 'demo', true), [])
  const moved = { ...stale, history: [{ ...row, folder: '', starterEligible: false }] }
  assert.equal(matchingChat(moved, id, row.updated, row.folder), undefined)
  assert.equal(matchingChat(moved, id)?.id, id)
  const next = { ...scope, linked: (key: string) => matchingChat(moved, key),
    chats: (query: string) => chatChoices(moved, query, true) }
  for (const text of ['@Demo', chatLink(id)]) {
    const token = offeredToken(scope, text)!
    const item = shortcutChoices(scope, text, token)[0]
    const offer = { owner: scope.owner, text, token, key: shortcutKey(item) }
    assert.equal(resolveShortcut(next, text, undefined, offer), undefined)
    const fresh = shortcutChoices(next, text, token)[0]
    assert.equal(resolveShortcut(next, text, undefined, { ...offer, key: shortcutKey(fresh) })?.item.kind, 'chat')
  }
})
