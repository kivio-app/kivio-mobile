// Full-app headless E2E test suite for Kivio NSH (`App.tsx`).
import { describe, expect, open, test } from 'nsh/test'

const APP_ENTRY = './App.tsx'

describe('Kivio NSH Full-App E2E', () => {
  test('cold launch Welcome -> enter Demo Mode -> Home shows Needs You, Favorite Bots, Working & Recent Results', async () => {
    const app = await open(APP_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'ios',
    })

    await app.waitFor('id:welcome-view')
    expect(app.shows('id:welcome-demo-btn')).toBe(true)
    expect(app.shows('id:welcome-link-btn')).toBe(true)
    expect(app.shows('id:welcome-pair-btn')).toBe(true)

    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:home-section-pending')

    expect(app.shows('id:home-screen')).toBe(true)
    expect(app.shows('id:kivio-tabbar')).toBe(true)
    expect(app.shows('id:home-section-pending')).toBe(true)
    expect(app.shows('id:home-section-bots')).toBe(true)
    expect(app.shows('id:home-section-running')).toBe(true)
    expect(app.shows('id:home-section-results')).toBe(true)
  })

  test('phone layout (390x844) switches cleanly across Home, Bots, Workspace, Tasks, and Settings tabs', async () => {
    const app = await open(APP_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'ios',
    })

    await app.waitFor('id:welcome-demo-btn')
    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:kivio-tabbar')

    await app.press('id:tab-bots')
    await app.waitFor('id:bots-screen')
    expect(app.shows('id:bots-screen')).toBe(true)

    await app.press('id:tab-workspace')
    await app.waitFor('id:workspace-screen')
    expect(app.shows('id:workspace-screen')).toBe(true)

    await app.press('id:tab-tasks')
    await app.waitFor('id:tasks-screen')
    expect(app.shows('id:tasks-screen')).toBe(true)

    await app.press('id:tab-settings')
    await app.waitFor('id:settings-screen')
    expect(app.shows('id:settings-screen')).toBe(true)

    await app.press('id:tab-home')
    await app.waitFor('id:home-screen')
    expect(app.shows('id:home-screen')).toBe(true)
  })

  test('wide SplitView layout (1180x780) renders Sidebar Rail + Master-Detail split and opens chat beside master', async () => {
    const app = await open(APP_ENTRY, {
      width: 1180,
      height: 780,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'macos',
    })

    await app.waitFor('id:welcome-demo-btn')
    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:kivio-shell-wide')

    expect(app.shows('id:kivio-rail')).toBe(true)
    expect(app.shows('id:kivio-split-view')).toBe(true)
    expect(app.shows('id:kivio-master-pane')).toBe(true)
    expect(app.shows('id:kivio-detail-pane')).toBe(true)
    expect(app.shows('id:kivio-detail-empty')).toBe(true)

    // Open a conversation from Home into the detail pane while master stays visible
    await app.press('id:home-pending-0')
    await app.waitFor('id:conversation-screen')
    expect(app.shows('id:kivio-master-pane')).toBe(true)
    expect(app.shows('id:conversation-screen')).toBe(true)

    // Switch sidebar tab to Workspace -> master updates while SplitView remains intact
    await app.press('id:tab-workspace')
    await app.waitFor('id:workspace-screen')
    expect(app.shows('id:workspace-screen')).toBe(true)
    expect(app.shows('id:kivio-split-view')).toBe(true)
  })

  test('Home -> Conversation -> streaming reply -> Development Diff/Commits/Branches -> Quote back to Conversation', async () => {
    const app = await open(APP_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'ios',
    })

    await app.waitFor('id:welcome-demo-btn')
    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:home-section-pending')
    if (app.shows('text:✕')) {
      await app.press('text:✕')
    }

    // Open the primary demo conversation (DEMO_CONV_MAIN) from Workspace to guarantee diff card presence
    await app.press('id:tab-workspace')
    await app.waitFor('id:workspace-screen')
    await app.press('id:thread-row-demo-conv-nsh-rebuild')
    await app.waitFor('id:conversation-screen')

    // Bottom tab bar hides on compact detail screens
    expect(app.shows('id:kivio-tabbar')).toBe(false)

    // Send a message and wait for Demo Mode's streamed reply
    await app.type('id:conv-composer-input', '端到端验证流式回复')
    await app.press('id:conv-composer-send')
    await app.waitUntil(() => app.texts().some((t) => t.includes('端到端验证流式回复')))
    await app.waitUntil(() => app.texts().some((t) => t.includes('Kivio NSH Demo OK')), { timeout: 5000 })

    // Open Development tools (Diff -> Commits -> Branches) via More sheet
    await app.press('id:conv-more-btn')
    await app.waitFor('id:more-tool-diff')
    await app.press('id:more-tool-diff')
    await app.waitFor('id:dev-unified-diff')
    expect(app.shows('id:dev-unified-diff-native-diff')).toBe(true)

    // Switch diff sub-segments (Commits & Branches)
    await app.press('id:dev-seg-commits')
    await app.waitFor('id:dev-commits-list')
    await app.press('id:dev-seg-branches')
    await app.waitFor('id:dev-branches-list')

    // Switch back to working diff and quote back into Conversation
    await app.press('id:dev-seg-changes')
    await app.waitFor('id:dev-unified-diff-quote')
    await app.press('id:dev-unified-diff-quote')
    await app.waitFor('id:conversation-screen')
    await app.waitUntil(() => app.texts().some((t) => t.includes('引用') || t.includes('diff')))
  })

  test('Settings switches Dark Mode & English/Chinese live and copies/previews Sanitized Diagnostics', async () => {
    const app = await open(APP_ENTRY, {
      width: 390,
      height: 844,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'ios',
    })

    await app.waitFor('id:welcome-demo-btn')
    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:kivio-tabbar')

    await app.press('id:tab-settings')
    await app.waitFor('id:settings-screen')

    // Toggle Dark Mode via theme segment
    await app.press('text:深色')
    await app.waitUntil(() => {
      const style = app.viewStyle('id:settings-screen')
      return style?.backgroundColor?.toLowerCase().startsWith('#0c0c0e') ?? false
    })

    // Switch language to English and verify reactive copy updates
    await app.press('text:English')
    await app.waitUntil(() => app.texts().some((t) => t === 'Settings'))
    expect(app.texts()).toContain('Appearance')

    // Switch back to Chinese
    await app.press('text:中文')
    await app.waitUntil(() => app.texts().some((t) => t === '设置'))

    // Copy & preview sanitized diagnostics
    await app.press('id:settings-copy-diag-row')
    await app.press('id:settings-preview-diag-row')
    await app.waitFor('id:diagnostics-dialog')
    expect(app.texts().some((t) => t.includes('Kivio Mobile Diagnostics'))).toBe(true)
  })

  test('Quick Switcher (⌘K button) filters and jumps directly to a conversation or bot', async () => {
    const app = await open(APP_ENTRY, {
      width: 1180,
      height: 780,
      colorScheme: 'light',
      locale: 'zh-CN',
      platform: 'macos',
    })

    await app.waitFor('id:welcome-demo-btn')
    await app.press('id:welcome-demo-btn')
    await app.waitFor('id:kivio-quick-switcher-btn')

    await app.press('id:kivio-quick-switcher-btn')
    await app.waitFor('id:quick-switcher-dialog')

    await app.type('id:quick-switcher-search', 'NSH 0.10')
    await app.waitUntil(() => app.texts().some((t) => t.includes('NSH 0.10 核心引擎与协议迁移')))
    await app.press('text:NSH 0.10 核心引擎与协议迁移')

    await app.waitFor('id:conversation-screen')
    expect(app.shows('id:conversation-screen')).toBe(true)
  })
})
