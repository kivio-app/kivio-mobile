// Comprehensive headless `nsh/test` suite for `kivio-ai-chat` (Track C).
import { describe, expect, open, test } from 'nsh/test'
import {
  applyComposerToken,
  buildMentionSuggestions,
  buildSlashSuggestions,
  canAnswer,
  extractQuotablePassages,
  findActiveComposerToken,
  formatComposerConversationMention,
  formatQuotedMarkdown,
  goalStatusInfo,
  insertTriggerAtCursor,
  isSystemOrSubagentNotice,
  parseFileLinkTarget,
  parsePatch,
  parseSubagentNotice,
  prettifyConversationMentions,
  reviewQuote,
  segmentUserMessageTokens,
  stripUserRuntimeEnvelope,
  summarizeSubagentNotice,
} from './index'

const HARNESS = './testHarness.tsx'

describe('composerTokens & Desktop wire mentions', () => {
  test('formats, prettifies, and segments @[Title](chat:<id>) mentions accurately', () => {
    const wire = formatComposerConversationMention('Auth Refactor [v2]', 'conv_auth_42')
    expect(wire).toBe('@[Auth Refactor [v2)](chat:conv_auth_42)')

    const raw = `Compare ${wire} with @src/core/chat.ts and \`${wire}\``
    const pretty = prettifyConversationMentions(raw)
    expect(pretty).toBe(`Compare @Auth Refactor [v2) with @src/core/chat.ts and \`${wire}\``)

    const segments = segmentUserMessageTokens(`Check ${wire} and @src/app.ts /review $tdd-flow`)
    const convSeg = segments.find((s) => s.kind === 'mention' && s.conversationId)
    const fileSeg = segments.find((s) => s.kind === 'mention' && s.filePath)
    const cmdSeg = segments.find((s) => s.kind === 'command')
    const skillSeg = segments.find((s) => s.kind === 'skill')

    expect(convSeg).toEqual({
      kind: 'mention',
      text: wire,
      display: '@Auth Refactor [v2)',
      conversationId: 'conv_auth_42',
    })
    expect(fileSeg).toEqual({
      kind: 'mention',
      text: '@src/app.ts',
      display: '@app.ts',
      filePath: 'src/app.ts',
    })
    expect(cmdSeg).toEqual({ kind: 'command', text: '/review' })
    expect(skillSeg).toEqual({ kind: 'skill', text: '$tdd-flow' })
  })

  test('scans active tokens, applies replacements, and builds slash/mention suggestions', () => {
    const inserted = insertTriggerAtCursor('hello', '@')
    expect(inserted).toEqual({ text: 'hello @', cursor: 7 })

    const active = findActiveComposerToken('please review @arch', 19)
    expect(active).toEqual({ trigger: '@', start: 14, end: 19, query: 'arch' })

    const applied = applyComposerToken(
      'please review @arch',
      active!,
      formatComposerConversationMention('Architecture Notes', 'conv_9'),
    )
    expect(applied.text).toBe('please review @[Architecture Notes](chat:conv_9) ')

    const slashItems = buildSlashSuggestions({
      trigger: '/',
      query: 'rev',
      zh: false,
      canDock: true,
      canTerminal: true,
      canUpload: true,
      skills: [{ id: 's1', name: 'Code Review Helper' }],
      externalCommands: [],
    })
    expect(slashItems.some((i) => i.slash === '/review')).toBe(true)

    const mentionItems = buildMentionSuggestions({
      query: 'arch',
      zh: false,
      bots: [],
      plugins: [],
      files: [{ path: 'docs/architecture.md', dir: false }],
      threads: [
        {
          id: 'conv_9',
          title: 'Architecture Notes',
          updatedAt: 100,
          createdAt: 50,
        },
      ],
    })
    const threadSug = mentionItems.find((m) => m.kind === 'thread')
    expect(threadSug?.insert).toBe('@[Architecture Notes](chat:conv_9)')
  })

  test('extracts quotable passages and formats markdown blockquotes', () => {
    const md = '# Heading\n\nFirst paragraph.\n\n```ts\nconst x = 1\n```\n\nFinal note.'
    const passages = extractQuotablePassages(md)
    expect(passages.length).toBe(4)
    expect(passages[2]).toEqual({
      id: 'c_2',
      kind: 'code',
      label: 'ts',
      text: '```ts\nconst x = 1\n```',
    })
    expect(formatQuotedMarkdown('Line 1\nLine 2')).toBe('> Line 1\n> Line 2')
  })
})

describe('subagentParser XML stripping & summaries', () => {
  test('parses <system-notice> with <task-result> without leaking XML', () => {
    const xml = `<system-notice>Background job job_1 has completed.\n<task-result id="verifier" status="completed" duration="4.2s"><output>All 12 tests passed.</output></task-result></system-notice>`
    const parsed = parseSubagentNotice(xml)
    expect(parsed?.kind).toBe('task_results')
    if (parsed?.kind === 'task_results') {
      expect(parsed.results[0]?.id).toBe('verifier')
      expect(parsed.results[0]?.status).toBe('completed')
      expect(parsed.results[0]?.duration).toBe('4.2s')
      expect(parsed.results[0]?.output).toBe('All 12 tests passed.')
    }
    expect(summarizeSubagentNotice(xml, false)).toBe('verifier · Completed: All 12 tests passed.')
  })

  test('parses <delegated_task_result>, <irc>, <kivio_runtime_context>, <todo-reminder>, <progress-check>', () => {
    const delegated = `Kivio task completion notification. Delegated task task_42 has ended.\n\nDelegated task task_42 (Diff Audit) in child thread th_42 [completed]:\n<delegated_task_result task_id="task_42">No regressions found.</delegated_task_result>`
    const pDel = parseSubagentNotice(delegated)
    expect(pDel?.kind).toBe('task_results')
    if (pDel?.kind === 'task_results') {
      expect(pDel.results[0]?.label).toBe('Diff Audit')
      expect(pDel.results[0]?.output).toBe('No regressions found.')
    }

    const irc = parseSubagentNotice('<irc>Incoming IRC message from agent `Builder`:\nBuild green!</irc>')
    expect(irc).toEqual({ kind: 'irc_message', from: 'Builder', body: 'Build green!' })

    const hidden = parseSubagentNotice('<kivio_runtime_context>{"env":"prod"}</kivio_runtime_context>')
    expect(hidden).toEqual({ kind: 'system_notice', variant: 'hidden_context', body: '{"env":"prod"}' })
    expect(summarizeSubagentNotice('<kivio_runtime_context>secret</kivio_runtime_context>')).toBe('')

    const todoRem = parseSubagentNotice('<todo-reminder>Finish remaining 2 items</todo-reminder>')
    expect(todoRem).toEqual({ kind: 'system_notice', variant: 'reminder', body: 'Finish remaining 2 items' })

    const prog = parseSubagentNotice('<progress-check>Verify acceptance criteria</progress-check>')
    expect(prog).toEqual({ kind: 'system_notice', variant: 'notice', body: 'Verify acceptance criteria' })

    expect(
      stripUserRuntimeEnvelope('<kivio_instructions>internal</kivio_instructions>\n<user_request>Hello!</user_request>'),
    ).toBe('Hello!')

    expect(
      isSystemOrSubagentNotice({ id: 'm1', role: 'system', content: '<todo-reminder>Check</todo-reminder>' }),
    ).toBe(true)
  })
})

describe('domain helpers (canAnswer, goalStatusInfo, parsePatch, file links)', () => {
  test('validates question answers, localized goal statuses, and unified diff patches', () => {
    const multiQ = {
      id: 'q1',
      prompt: 'Pick 2',
      options: [
        { id: 'a', label: 'A', description: null },
        { id: 'b', label: 'B', description: null },
        { id: 'c', label: 'C', description: null },
      ],
      allowMultiple: true,
      allowCustom: false,
      valueSchema: { type: 'array', minItems: 2, maxItems: 2 },
    }
    expect(canAnswer(multiQ, { selectedOptionIds: ['a'] })).toBe(false)
    expect(canAnswer(multiQ, { selectedOptionIds: ['a', 'b'] })).toBe(true)
    expect(canAnswer(multiQ, { selectedOptionIds: ['a', 'b', 'c'] })).toBe(false)

    for (const st of ['active', 'verifying', 'waiting', 'paused', 'blocked', 'completed', 'cancelled']) {
      expect(goalStatusInfo(st, true).label.length).toBeGreaterThan(0)
      expect(goalStatusInfo(st, false).label.length).toBeGreaterThan(0)
    }

    const parsed = parsePatch(
      'diff --git a/foo.ts b/foo.ts\n--- a/foo.ts\n+++ b/foo.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx',
    )
    expect(parsed.length).toBe(1)
    expect(parsed[0]?.adds).toBe(1)
    expect(parsed[0]?.deletes).toBe(1)
    expect(reviewQuote('foo.ts', parsed[0]!.lines, new Set([0]))).toContain('+new')

    expect(parseFileLinkTarget('file:///repo/src/app.ts#L10-L20')).toEqual({
      path: '/repo/src/app.ts',
      lineStart: 10,
      lineEnd: 20,
    })
  })
})

describe('headless UI component tests', () => {
  test('UserMessageCard and AssistantMessageCard render mentions, streaming markdown, tools, delegation, and diff', async () => {
    const app = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'messages' } })
    await app.waitFor('id:test-user')

    // Clickable @file and @[Title](chat:id) chips in UserMessageCard
    await app.press('text:@app.ts')
    expect(app.texts()).toContain('EVENT:openFile:src/app.ts')

    await app.press('text:↗ @Architecture Discussion')
    expect(app.texts()).toContain('EVENT:openConv:conv_arch_42')

    // Delivery issue strip Reconcile action
    await app.press('text:Reconcile')
    expect(app.texts()).toContain('EVENT:reconcile:del1')

    // AssistantMessageCard streaming Markdown, ReasoningFold, TurnWorkLog, DelegationCard, DeliverableDiffCard
    expect(app.shows('id:test-assistant-markdown')).toBe(true)
    expect(app.shows('id:test-assistant-reasoning')).toBe(true)
    expect(app.shows('id:test-assistant-worklog')).toBe(true)

    await app.press('text:Open child thread ↗')
    expect(app.texts()).toContain('EVENT:openThread:child_thread_7')

    await app.press('text:Inspect turn changes')
    expect(app.texts()).toContain('EVENT:openDiff:diff_turn_9')
  })

  test('ApprovalCard approves & locks; QuestionCard selects option, fills text, and submits', async () => {
    const app = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'interactions' } })
    await app.waitFor('id:test-approval')

    await app.press('id:test-approval-approve')
    expect(app.texts()).toContain('EVENT:approval:true')
    expect(app.shows('id:test-approval-locked')).toBe(true)

    // Submit starts disabled until required single-select question is answered
    expect(app.enabled('id:test-question-submit')).toBe(false)
    await app.press('id:test-question-opt-q_env-staging')
    expect(app.enabled('id:test-question-submit')).toBe(true)

    await app.type('id:test-question-input-q_note', 'Ship v1')
    await app.press('id:test-question-submit')
    expect(app.shows('id:test-question-locked')).toBe(true)
    const ev = app.texts().find((t) => t.startsWith('EVENT:question:')) ?? ''
    expect(ev).toContain('"staging"')
    expect(ev).toContain('Ship v1')
  })

  test('WorkProgressStrip, ContextUsageCard, and CompactionDivider work interactively', async () => {
    const app = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'workstate' } })
    await app.waitFor('id:test-workstrip')

    expect(app.shows('id:test-workstrip-todos-pill')).toBe(true)
    expect(app.shows('id:test-workstrip-goal-pill')).toBe(true)
    expect(app.shows('id:test-workstrip-plan-pill')).toBe(true)

    // Open Plan sheet and tap Copy plan
    await app.press('id:test-workstrip-plan-pill')
    await app.waitFor('id:test-workstrip-copy-plan')
    await app.press('id:test-workstrip-copy-plan')
    expect(app.texts()).toContain('EVENT:copiedPlan')

    // ContextUsageCard displays token usage & triggers Compact/Clear
    const app2 = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'workstate' } })
    await app2.waitFor('id:test-context')
    expect(app2.texts().some((t) => t.includes('42.0K / 200K · 21%'))).toBe(true)
    expect(app2.texts().some((t) => t.includes('Rate limited'))).toBe(true)

    await app2.press('id:test-context-compact')
    expect(app2.texts()).toContain('EVENT:compact')

    await app2.press('id:test-context-clear')
    expect(app2.texts()).toContain('EVENT:clear')
  })

  test('AiComposer handles / and @ autocomplete popovers, thread mention wire syntax, and send', async () => {
    const app = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'composer' } })
    await app.waitFor('id:test-composer')

    // Quote dismiss
    expect(app.shows('id:test-composer-quote-bar')).toBe(true)
    await app.press('id:test-composer-quote-dismiss')
    expect(app.texts()).toContain('EVENT:quoteCleared')

    // Trigger `/` slash popover & pick `/review`
    await app.press('id:test-composer-slash-btn')
    await app.waitFor('id:test-composer-popover')
    await app.press('id:test-composer-sug-cli:review')
    expect(app.value('id:test-composer-input')).toBe('/review ')

    // Trigger `@` mention popover & pick a thread -> inserts `@[Title](chat:id)`
    await app.press('id:test-composer-mention-btn')
    await app.waitFor('id:test-composer-sug-thread:conv_prev_99')
    await app.press('id:test-composer-sug-thread:conv_prev_99')
    expect(app.value('id:test-composer-input')).toBe('/review @[NSH Architecture](chat:conv_prev_99) ')

    // Press Send button
    await app.press('id:test-composer-send')
    expect(app.texts()).toContain('EVENT:sent:/review @[NSH Architecture](chat:conv_prev_99)')
  })

  test('UnifiedDiffViewer, FileExplorerView, and NativeTerminalView render & respond', async () => {
    const diffApp = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'diff' } })
    await diffApp.waitFor('id:test-diff')
    expect(diffApp.shows('id:test-diff-native-diff')).toBe(true)
    expect(diffApp.shows('id:test-diff-file-0')).toBe(true)
    expect(diffApp.shows('id:test-diff-file-1')).toBe(true)
    await diffApp.press('id:test-diff-quote')
    expect(diffApp.texts().some((t) => t.startsWith('EVENT:diffQuote:src/app.ts'))).toBe(true)

    const fileApp = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'files' } })
    await fileApp.waitFor('id:test-files')
    await fileApp.press('id:test-files-entry-src/app.ts')
    expect(fileApp.texts()).toContain('EVENT:selectFile:src/app.ts')

    const termApp = await open(HARNESS, { width: 390, height: 844, storage: { 'harness:scene': 'terminal' } })
    await termApp.waitFor('id:test-terminal')
    expect(termApp.shows('id:test-terminal-emulator')).toBe(true)
    await termApp.press('id:test-terminal-key-ctrl-c')
    expect(termApp.texts()).toContain('EVENT:termData:"\\u0003"')
    await termApp.press('id:test-terminal-end')
    expect(termApp.texts()).toContain('EVENT:termClosed')
  })
})
