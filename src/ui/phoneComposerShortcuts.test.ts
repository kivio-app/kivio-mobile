import test from 'node:test'
import assert from 'node:assert/strict'
import { composerToken, resolveShortcut, shortcutChoices, shortcutKey, type ShortcutScope } from './phoneComposerShortcuts'
import { phoneStartRequest } from './phoneChatMode'
import { emptyBook } from './phoneSkills'
import { assistantPolicy } from './appleAssistant'

const custom = { id: 'mine-summary', name: '周报提炼', brief: '归纳交付内容', instructions: '只列出已核实的交付物', starter: '' }
const book = { ...emptyBook('work'), custom: [custom] }
const scope: ShortcutScope = { owner: 'work/thread/0', zh: true, book, commands: true, references: true }
const at = (cursor: number) => ({ start: cursor, end: cursor })
const choices = (text: string, state = scope) => shortcutChoices(state, text, composerToken(text)!)
const keys = (text: string, state = scope) => choices(text, state).map(shortcutKey)

test('completion uses the caret, replaces only the current token and preserves text around it', () => {
  const text = '📂 请用/周报提炼，整理 @文件'
  const cursor = at(text.indexOf('提炼'))
  const token = composerToken(text, cursor)!
  assert.equal(token.query, '周报')
  const pick = resolveShortcut(scope, text, cursor, { owner: scope.owner, text, token, key: 'skill:mine-summary' })
  assert.equal(pick?.draft, '📂 请用，整理 @文件')
  assert.equal(pick?.caret, '📂 请用'.length)
  const reference = composerToken(text)!
  assert.equal(reference.trigger, '@')
  assert.equal(resolveShortcut(scope, text, undefined, { owner: scope.owner, text, token: reference,
    key: 'reference:document' })?.draft, '📂 请用/周报提炼，整理 ')
  assert.equal(composerToken('hello\n/rese')?.query, 'rese')
  assert.equal(composerToken(text, { start: 2, end: text.length }), undefined)
})

test('addresses, file paths, code and quoted instructions do not offer actions', () => {
  for (const text of ['user@host', 'me@example.net', '中文@host.com', 'https://host/path', 'https://x.com/@foo',
    'https://example.net/中文@文件', '/tmp/notes', 'C:/tools', 'D:\\work\\@file', '@../secret',
    '/data.json', '\x60/research', '\x60\x60\x60js\n@file', '~~~\n/file', '> /skills', '   > @项目', '$25']) {
    assert.equal(composerToken(text), undefined, text)
  }
  assert.equal(composerToken('a@b.com', at(3)), undefined)
  assert.equal(composerToken('@notes.txt', at(2)), undefined)
  assert.equal(composerToken('~~~\nplain\n~~~\n@照片')?.query, '照片')
})

test('manual skill selection reaches the actual Android request and iOS policy without exposing instructions in the menu', () => {
  const text = '请用/周报'
  const token = composerToken(text)!
  const item = resolveShortcut(scope, text, undefined, { owner: scope.owner, text, token, key: 'skill:mine-summary' })!
  assert.ok(item.item.kind === 'skill')
  const skill = item.item.skill
  assert.equal(skill.id, custom.id)
  assert.ok(!item.item.detail.includes(custom.instructions))
  const request = phoneStartRequest(false, item.draft, 'device', undefined, { deviceOnly: false, skill: skill.id })
  assert.equal(request.prompt, '请用')
  assert.ok('skill' in request && request.skill === custom.id)
  assert.ok(assistantPolicy('plan', false, book, undefined, skill, true).system.includes(custom.instructions))
  assert.ok(!keys('/周报', { ...scope, book: { ...book, disabled: [custom.id] } }).includes('skill:mine-summary'))
  assert.ok(keys('/RESEARCH', { ...scope, zh: false }).includes('skill:research'))
  assert.ok(keys('/交付').includes('skill:mine-summary'))
})

test('only full composer commands navigate, with no Android-only controls on iOS', () => {
  const apple = { ...scope, apple: true }
  assert.ok(keys('/').includes('command:linux'))
  assert.ok(keys('/').includes('skill:phone'))
  assert.ok(!keys('/').includes('skill:image-studio'))
  assert.ok(keys('/', { ...scope, allowImageSkill: true }).includes('skill:image-studio'))
  assert.ok(!keys('看看 /new').some(key => key.startsWith('command:')))
  assert.deepEqual(keys('/', apple).filter(key => key.startsWith('command:')), ['command:skills'])
  assert.ok(keys('/', apple).includes('skill:mine-summary'))
  assert.ok(!keys('/', apple).some(key => ['skill:phone', 'skill:screen', 'skill:image-studio'].includes(key)))
  assert.deepEqual(keys('/', { ...scope, commands: false, book: undefined }), [])
  assert.deepEqual(keys('/missing-xyz'), [])
})

test('references offer explicit pickers and cannot overwrite a pending attachment or cross a conversation', () => {
  assert.deepEqual(keys('@'), ['reference:document', 'reference:image', 'reference:library', 'reference:project'])
  assert.deepEqual(keys('引用@项目'), ['reference:project'])
  assert.deepEqual(keys('@ocr', { ...scope, apple: true }), ['reference:image'])
  assert.deepEqual(keys('@', { ...scope, references: false }), [])
  assert.deepEqual(keys('@nosuchsource'), [])
  const text = '总结 @document'
  const offer = { owner: scope.owner, text, token: composerToken(text)!, key: 'reference:document' }
  assert.equal(resolveShortcut({ ...scope, owner: 'other' }, text, undefined, offer), undefined)
  assert.equal(resolveShortcut({ ...scope, references: false }, text, undefined, offer), undefined)
  assert.equal(resolveShortcut(scope, text + '!', undefined, offer), undefined)
  assert.equal(resolveShortcut(scope, text, at(5), offer), undefined)
  const selected = resolveShortcut(scope, text, undefined, offer)!
  assert.equal(selected.draft, '总结 ')
  const attachment = { name: 'readme.md', text: 'selected only' }
  const request = phoneStartRequest(true, selected.draft, 'device', attachment, { deviceOnly: false })
  assert.equal(request.file, attachment.name)
  assert.equal(request.document, attachment.text)
  assert.equal(request.prompt, '总结')
})

test('only typed names surface local files and notes, and preview is tied to one device and version', () => {
  const file = { kind: 'file', key: 'report', name: '周报.md', blob: 'one' } as const
  const hidden = [
    { current: file, archived: true },
    { current: file, pending: file },
    { current: { ...file, botId: 'bot' } },
    { current: { ...file, kind: 'memory' } },
    { current: { ...file, kind: 'bot' } },
    { current: { ...file, blob: '' } },
  ] as const
  const shelves = [
    { device: 'a', label: '家', records: [{ current: file }, ...hidden] },
    { device: 'b', label: '办公室', records: [
      { current: file }, { current: { ...file, key: 'note', kind: 'note', name: '周报' } },
    ] },
  ] as const
  assert.deepEqual(shortcutChoices(scope, '@', composerToken('@')!, shelves).map(shortcutKey), keys('@'))
  const text = '整理 @周报'
  const token = composerToken(text)!
  const items = shortcutChoices(scope, text, token, shelves)
  assert.deepEqual(items.map(row => row.detail), ['办公室 · 笔记', '家 · 项目文件', '办公室 · 项目文件'])
  assert.notEqual(shortcutKey(items[1]), shortcutKey(items[2]))
  const offer = { owner: scope.owner, text, token, key: shortcutKey(items[1]) }
  const result = resolveShortcut(scope, text, undefined, offer, shelves)!
  assert.equal(result.draft, '整理 ')
  assert.ok(result.item.kind === 'copy' && result.item.device === 'a' && result.item.key === 'report')
  assert.equal(resolveShortcut(scope, text, undefined, offer, [shelves[1]]), undefined)
  const changed = { ...shelves[0], records: [{ current: { ...file, blob: 'two' } }] }
  assert.equal(resolveShortcut(scope, text, undefined, offer, [changed]), undefined)
  assert.equal(resolveShortcut({ ...scope, references: false }, text, undefined, offer, shelves), undefined)
})
