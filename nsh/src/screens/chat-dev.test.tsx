// Comprehensive headless `nsh/test` suite for ConversationScreen & DevelopmentScreen against Demo Mode.
import { describe, expect, open, test } from 'nsh/test'
import { DEMO_CONV_BOT_XIAOD, DEMO_CONV_MAIN, DEMO_HOST_MAC } from '../core/demo'
import { quoteIntoConversation } from './conversation'

const CONV_ENTRY = './conversation.tsx'
const DEV_ENTRY = './development.tsx'

describe('ConversationScreen (Demo Mode)', () => {
  test('renders DEMO_CONV_MAIN timeline, WorkProgressStrip, approval resolution, and live streamed reply', async () => {
    const app = await open(CONV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `conversation:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:conversation-screen')
    await app.waitFor('id:conv-timeline')

    // Header title + WorkProgressStrip (Todos, Goal, Plan)
    expect(app.texts().some((t) => t.includes('NSH 0.10 核心引擎与协议迁移'))).toBe(true)
    expect(app.shows('id:conv-work-strip-todos-pill')).toBe(true)
    expect(app.shows('id:conv-work-strip-goal-pill')).toBe(true)
    expect(app.shows('id:conv-work-strip-plan-pill')).toBe(true)

    // Messages, compaction divider, subagent delegation card, turn diff card, and pending approval card
    expect(app.shows('id:user-msg-demo-msg-1')).toBe(true)
    expect(app.shows('id:assistant-msg-demo-msg-2')).toBe(true)
    expect(app.shows('id:compaction-divider-cmp-demo-1')).toBe(true)
    expect(app.shows('id:delegation-sub-verifier-1')).toBe(true)
    expect(app.shows('id:diff-card-diff-turn-1')).toBe(true)
    expect(app.shows('id:approval-card-demo-approval-cargo-test')).toBe(true)

    // Resolve inline ApprovalCard (Approve) -> confirmation assistant message lands
    await app.press('id:approval-approve-demo-approval-cargo-test')
    await app.waitUntil(() => app.texts().some((t) => t.includes('已批准 bash')))
    expect(app.shows('id:approval-card-demo-approval-cargo-test')).toBe(false)

    // Send a new message via AiComposer and verify live streamed reply finishes
    await app.type('id:conv-composer-input', '检查 NSH 聊天流式渲染')
    await app.press('id:conv-composer-send')
    await app.waitUntil(() => app.texts().some((t) => t.includes('检查 NSH 聊天流式渲染')))
    await app.waitUntil(() => app.texts().some((t) => t.includes('Kivio NSH Demo OK')), { timeout: 5000 })
    expect(app.texts().some((t) => t.includes('已在离线体验环境完成分析'))).toBe(true)
  })

  test('resolves multi-question QuestionCard on DEMO_CONV_BOT_XIAOD', async () => {
    const app = await open(CONV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `conversation:${DEMO_HOST_MAC}:${DEMO_CONV_BOT_XIAOD}`,
      },
    })

    await app.waitFor('id:question-card-demo-question-release')
    // Submit disabled until required question is answered
    expect(app.enabled('id:question-submit-demo-question-release')).toBe(false)

    // Pick single-choice + multi-choice options and submit
    await app.press('id:question-opt-q-channel-internal')
    await app.press('id:question-opt-q-checks-size')
    expect(app.enabled('id:question-submit-demo-question-release')).toBe(true)

    await app.press('id:question-submit-demo-question-release')
    await app.waitUntil(() => app.texts().some((t) => t.includes('已收到你的确认选项')))
    expect(app.shows('id:question-card-demo-question-release')).toBe(false)
  })

  test('More sheet supports Compact, Pin/Unpin, Rename, Runtime switch, and Fork with Worktree', async () => {
    const app = await open(CONV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `conversation:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:conv-more-btn')

    // 1. Open More Sheet & trigger Compact
    await app.press('id:conv-more-btn')
    await app.waitFor('id:more-context-usage-compact')
    await app.press('id:more-context-usage-compact')
    await app.waitUntil(() => app.texts().some((t) => t.includes('64.2K → 20.5K')))

    // 2. Toggle Pin (DEMO_CONV_MAIN starts pinned -> Unpin)
    await app.press('id:more-action-pin')
    await app.waitUntil(() => app.texts().some((t) => t.includes('已取消置顶')))

    // 3. Open More Sheet -> Rename
    await app.press('id:conv-more-btn')
    await app.waitFor('id:more-action-rename')
    await app.press('id:more-action-rename')
    await app.waitFor('id:rename-input')
    await app.clear('id:rename-input')
    await app.type('id:rename-input', 'NSH 重构终版对话')
    await app.press('id:rename-save-btn')
    await app.waitFor('text:NSH 重构终版对话')

    // 4. Open More Sheet -> RuntimePickerSheet -> switch model to GPT-5.2
    await app.press('id:conv-more-btn')
    await app.waitFor('id:more-action-runtime')
    await app.press('id:more-action-runtime')
    await app.waitFor('id:runtime-model-gpt-5.2')
    await app.press('id:runtime-model-gpt-5.2')
    await app.press('id:runtime-apply-btn')
    await app.waitUntil(() => app.texts().some((t) => t.includes('gpt-5.2')))

    // 5. Open More Sheet -> Fork with Worktree -> switches into forked chat
    await app.press('id:conv-more-btn')
    await app.waitFor('id:more-action-fork')
    await app.press('id:more-action-fork')
    await app.waitFor('id:fork-confirm-btn')
    await app.press('id:fork-worktree-toggle')
    await app.press('id:fork-confirm-btn')
    await app.waitFor('text:NSH 重构终版对话 (Fork)')
    expect(app.texts().some((t) => t.includes('EVENT:openChat:demo-fork-'))).toBe(true)
  })

  test('tapping @file mention opens FilePreviewSheet and memory:// attachment opens MemoryAttachmentSheet', async () => {
    const app = await open(CONV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `conversation:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:user-msg-demo-msg-1')

    // Tap @chat.ts mention -> opens FilePreviewSheet with file contents
    await app.press('text:@chat.ts')
    await app.waitFor('id:conv-file-preview-sheet-close')
    await app.waitUntil(() => app.texts().some((t) => t.includes('readWindow')))
    await app.press('id:conv-file-preview-sheet-close')

    // Tap memory:// attachment -> opens MemoryAttachmentSheet with architecture notes
    await app.press('text:✦ architecture-notes.md')
    await app.waitFor('id:conv-memory-sheet-close')
    await app.waitUntil(() => app.texts().some((t) => t.includes('Architecture Notes')))
  })

  test('quoteIntoConversation helper accepts code/diff quotes cleanly', () => {
    expect(() => quoteIntoConversation(DEMO_HOST_MAC, DEMO_CONV_MAIN, '> demo quote')).not.toThrow()
  })
})

describe('DevelopmentScreen (Demo Mode)', () => {
  test('diff mode shows working changes, switches to Commits -> commit diff, and switches to Branches', async () => {
    const app = await open(DEV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `development:diff:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:dev-unified-diff')
    expect(app.shows('id:dev-unified-diff-native-diff')).toBe(true)
    expect(app.shows('id:dev-unified-diff-file-0')).toBe(true)
    expect(app.shows('id:dev-unified-diff-file-1')).toBe(true)

    // Switch to Commits segment
    await app.press('id:dev-seg-commits')
    await app.waitFor('id:dev-commits-list')
    await app.waitFor('id:dev-commit-f39b014')

    // Tap first commit -> opens commit diff in UnifiedDiffViewer
    await app.press('id:dev-commit-f39b014')
    await app.waitFor('id:dev-commit-banner')
    await app.waitFor('id:dev-unified-diff-native-diff')

    // Nested back closes commit diff back to commit list
    await app.press('id:header-back-btn')
    await app.waitFor('id:dev-commits-list')

    // Switch to Branches segment
    await app.press('id:dev-seg-branches')
    await app.waitFor('id:dev-branches-list')
    expect(app.shows('id:dev-branch-feat/nsh-rebuild')).toBe(true)
    expect(app.shows('id:dev-branch-main')).toBe(true)
    expect(app.shows('id:dev-branch-release/v4.1')).toBe(true)
  })

  test('diff mode with diffId loads turn diff via chat_get_turn_diff', async () => {
    const app = await open(DEV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `development:diff:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}:diff-turn-1`,
      },
    })

    await app.waitFor('id:dev-unified-diff-native-diff')
    expect(app.texts().some((t) => t.includes('cache.ts'))).toBe(true)
    expect(app.shows('id:dev-diff-segments')).toBe(false)
  })

  test('files mode lists directory entries and reads selected file content', async () => {
    const app = await open(DEV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `development:files:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:dev-files-explorer')
    await app.waitFor('id:dev-files-explorer-entry-README.md')

    // Tap README.md -> loads and previews file content
    await app.press('id:dev-files-explorer-entry-README.md')
    await app.waitUntil(() => app.texts().some((t) => t.includes('Kivio Mobile (NSH Edition)')))
  })

  test('output mode lists read-only tool call outputs from the conversation', async () => {
    const app = await open(DEV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `development:output:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:dev-output-list')
    expect(app.texts().some((t) => t.includes('read_file'))).toBe(true)
    expect(app.texts().some((t) => t.includes('edit_file'))).toBe(true)
  })

  test('terminal mode starts native <Terminal> session, runs a command, and displays output', async () => {
    const app = await open(DEV_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'dark',
      platform: 'ios',
      storage: {
        __kivio_screen_test__: `development:terminal:${DEMO_HOST_MAC}:${DEMO_CONV_MAIN}`,
      },
    })

    await app.waitFor('id:dev-native-terminal')
    await app.waitFor('id:dev-native-terminal-emulator')
    await app.waitFor('id:dev-terminal-output-mirror')

    // Run `git status` and verify simulated shell output appears
    await app.type('id:dev-terminal-cmd-input', 'git status')
    await app.press('id:dev-terminal-cmd-run')
    await app.waitUntil(() => app.texts().some((t) => t.includes('On branch feat/nsh-rebuild')))
    expect(app.texts().some((t) => t.includes('modified: nsh/src/core/chat.ts'))).toBe(true)
  })
})
