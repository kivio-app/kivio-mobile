import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyComposerToken,
  buildMentionSuggestions,
  buildSlashSuggestions,
  findActiveComposerToken,
  formatComposerConversationMention,
  formatComposerFileMention,
  formatComposerPluginMention,
  inferExternalAgentId,
  insertTriggerAtCursor,
  isTokenAtMessageStart,
  popoverGroupLabel,
  prettifyConversationMentions,
  scoreQueryMatch,
  segmentUserMessageTokens,
} from './composerTokens'

test('detects /, $, and @ tokens at start, after whitespace, and after Chinese text without false URL or code matches', () => {
  assert.deepEqual(findActiveComposerToken('/pla', 4), {
    trigger: '/',
    start: 0,
    end: 4,
    query: 'pla',
  })
  assert.deepEqual(findActiveComposerToken('请使用/review 检查', 10), {
    trigger: '/',
    start: 3,
    end: 10,
    query: 'review',
  })
  assert.deepEqual(findActiveComposerToken('看看@src/ui/composer.tsx', 22), {
    trigger: '@',
    start: 2,
    end: 22,
    query: 'src/ui/composer.tsx',
  })
  assert.deepEqual(findActiveComposerToken('试试$ui-audit', 11), {
    trigger: '$',
    start: 2,
    end: 11,
    query: 'ui-audit',
  })
  assert.equal(findActiveComposerToken('https://kivio.app/docs', 22), null)
  assert.equal(findActiveComposerToken('zmair@kivio.app', 15), null)
  assert.equal(findActiveComposerToken('预算 $100', 7), null)
  assert.equal(findActiveComposerToken('`/plan`', 5), null)
})

test('enforces T3 prompt-start rule for provider CLI commands while keeping skills and /model mid-sentence', () => {
  const midToken = findActiveComposerToken('顺便 /', 4)!
  assert.equal(isTokenAtMessageStart('顺便 /', midToken), false)

  const midItems = buildSlashSuggestions({
    trigger: '/',
    query: '',
    atMessageStart: false,
    zh: true,
    canDock: true,
    canTerminal: false,
    canUpload: false,
    skills: [{ id: 'ui-audit', name: 'ui-audit', description: '前端巡检' }],
    externalCommands: [{ name: 'compact', slash: '/compact' }],
  })
  // Provider `/compact` is suppressed mid-sentence, while `/model`, `/files`, and `skill:ui-audit` remain
  assert.equal(midItems.some((i) => i.slash === '/compact'), false)
  assert.equal(midItems.some((i) => i.slash === '/model'), true)
  assert.equal(midItems.some((i) => i.slash === '/ui-audit' && i.isSlashSkill), true)
})

test('scores exact, prefix, and word-boundary matches and switches group label between FILES and MENTIONS', () => {
  assert.ok((scoreQueryMatch('ui-audit', 'audit') ?? 99) < (scoreQueryMatch('myaudittool', 'audit') ?? 99))
  assert.equal(formatComposerFileMention('src/ui/composer.tsx'), '@src/ui/composer.tsx')
  assert.equal(formatComposerFileMention('src/测试 file/文档/goal'), '@`src/测试 file/文档/goal`')
  assert.equal(formatComposerPluginMention('Google Drive'), '@`Google Drive`')

  const onlyFiles = buildMentionSuggestions({
    query: 'composer',
    zh: false,
    bots: [],
    plugins: [],
    files: [{ path: 'src/ui/composer.tsx', dir: false }],
  })
  assert.equal(popoverGroupLabel('@', onlyFiles, false), 'FILES')

  const mixed = buildMentionSuggestions({
    query: '',
    zh: false,
    bots: [{ id: 'b1', name: 'Reviewer', updatedAt: 1 }],
    plugins: [{ id: 'p1', name: 'GitHub', kind: 'plugin', status: 'connected' }],
    threads: [{ id: 't1', title: 'Refactor dock', createdAt: 1, updatedAt: 2 }],
    files: [{ path: 'src/ui/composer.tsx', dir: false }],
  })
  assert.equal(popoverGroupLabel('@', mixed, false), 'MENTIONS')
})

test('replaces active token and segments sent user messages into command, skill, and file mention chips', () => {
  const tok = findActiveComposerToken('请先 /pl 再执行', 6)!
  const replaced = applyComposerToken('请先 /pl 再执行', tok, '/plan')
  assert.equal(replaced.text, '请先 /plan 再执行')
  assert.equal(replaced.cursor, 9)

  const inserted = insertTriggerAtCursor('check', '@', 5)
  assert.equal(inserted.text, 'check @')

  assert.equal(inferExternalAgentId('Claude Opus 4.6'), 'claude')

  const segs = segmentUserMessageTokens('/plan 请结合 $ui-audit 检查 @src/ui/composer.tsx 和 @`src/测试 file/a.ts`')
  assert.deepEqual(
    segs.filter((s) => s.kind !== 'text'),
    [
      { kind: 'command', text: '/plan' },
      { kind: 'skill', text: '$ui-audit' },
      { kind: 'mention', text: '@src/ui/composer.tsx', display: '@composer.tsx', filePath: 'src/ui/composer.tsx' },
      { kind: 'mention', text: '@`src/测试 file/a.ts`', display: '@a.ts', filePath: 'src/测试 file/a.ts' },
    ],
  )
})

test('formats, parses, and prettifies @[Title](chat:id) historical conversation mentions matching Desktop protocol', () => {
  assert.equal(formatComposerConversationMention('Refactor dock', 'conv_123'), '@[Refactor dock](chat:conv_123)')
  assert.equal(formatComposerConversationMention('Fix [bug]\nnow', 'conv-42'), '@[Fix [bug) now](chat:conv-42)')

  const suggestions = buildMentionSuggestions({
    query: 'Refactor',
    zh: true,
    bots: [],
    plugins: [],
    threads: [{ id: 'conv_123', title: 'Refactor dock', createdAt: 1, updatedAt: 2 }],
    files: [],
  })
  assert.equal(suggestions[0]?.kind, 'thread')
  assert.equal(suggestions[0]?.insert, '@[Refactor dock](chat:conv_123)')

  const text = '请参考@[Refactor dock](chat:conv_123) 继续排查，忽略 `@[Code](chat:conv_999)`'
  const segs = segmentUserMessageTokens(text)
  assert.deepEqual(
    segs.filter((s) => s.kind !== 'text'),
    [
      {
        kind: 'mention',
        text: '@[Refactor dock](chat:conv_123)',
        display: '@Refactor dock',
        conversationId: 'conv_123',
      },
    ],
  )
  assert.equal(
    prettifyConversationMentions(text),
    '请参考@Refactor dock 继续排查，忽略 `@[Code](chat:conv_999)`',
  )
  // Already-inserted conversation mention should not re-trigger the composer popover
  assert.equal(findActiveComposerToken('参考 @[Refactor dock](chat:conv_123) 后面', 10), null)
})
