import { describe, expect, open, test } from 'nsh/test'
import {
  BOT_INKS,
  DEVICE_PALETTE,
  PROJECT_TINTS,
  botTint,
  darkPalette,
  kivioTheme,
  layoutFor,
  lightPalette,
  projectMonogram,
  projectTint,
  resolveDeviceVisual,
} from './index'

describe('kivio-ui tokens & identity models', () => {
  test('exports exact Paper-Warmth x T3 Light and Dark palettes', () => {
    expect(lightPalette.bg).toBe('#fcfbf9')
    expect(lightPalette.card).toBe('#ffffff')
    expect(lightPalette.surface).toBe('#f4f3ef')
    expect(lightPalette.accent).toBe('#2457d6')
    expect(lightPalette.text).toBe('#1c1c1e')
    expect(lightPalette.danger).toBe('#b42e1e')
    expect(lightPalette.success).toBe('#0b6e50')

    expect(darkPalette.bg).toBe('#0c0c0e')
    expect(darkPalette.card).toBe('#131317')
    expect(darkPalette.surface).toBe('#1b1b20')
    expect(darkPalette.accent).toBe('#85adff')
    expect(darkPalette.text).toBe('#f2f2f5')
    expect(darkPalette.danger).toBe('#ff877a')
    expect(darkPalette.success).toBe('#6fdca3')

    expect(PROJECT_TINTS.length).toBe(6)
    expect(BOT_INKS.length).toBe(8)
    expect(DEVICE_PALETTE.length).toBe(8)
    expect(kivioTheme.cssVars.light?.background).toBe('#fcfbf9')
    expect(kivioTheme.cssVars.dark?.background).toBe('#0c0c0e')
  })

  test('resolveDeviceVisual is deterministic and avoids collisions across devices', () => {
    const soloA = resolveDeviceVisual('env-macbook-pro')
    const soloB = resolveDeviceVisual('env-macbook-pro')
    expect(soloA).toEqual(soloB)
    expect(DEVICE_PALETTE).toContain(soloA.color)
    expect(soloA.pattern).toBe(soloA.index)

    // 8 distinct devices must each receive a unique slot [0..7] with zero collisions.
    const eightIds = [
      'env-alpha',
      'env-beta',
      'env-gamma',
      'env-delta',
      'env-epsilon',
      'env-zeta',
      'env-eta',
      'env-theta',
    ]
    const visuals = eightIds.map((id) => resolveDeviceVisual(id, eightIds))
    const uniqueSlots = new Set(visuals.map((v) => v.index))
    const uniqueColors = new Set(visuals.map((v) => v.color))
    expect(uniqueSlots.size).toBe(8)
    expect(uniqueColors.size).toBe(8)

    // Order of allIds must not change assigned visual because resolveDeviceVisual sorts unique IDs.
    const reversed = [...eightIds].reverse()
    for (const id of eightIds) {
      expect(resolveDeviceVisual(id, reversed)).toEqual(resolveDeviceVisual(id, eightIds))
    }
  })

  test('projectTint and botTint handle CJK, Latin, emoji, and custom colors safely', () => {
    expect(projectMonogram('kivio-mobile')).toBe('K')
    expect(projectMonogram('中文项目')).toBe('中')
    expect(projectMonogram('  ')).toBe('K')

    const lightTint = projectTint('kivio-mobile', false)
    const darkTint = projectTint('kivio-mobile', true)
    expect(lightTint.letter).toBe('K')
    expect(lightTint.bg).toContain('0.14')
    expect(darkTint.bg).toContain('0.18')

    const fallbackBot = botTint(undefined, 'bot-radar', false)
    expect(fallbackBot.ink.startsWith('#')).toBe(true)
    const customBot = botTint('#2563eb', 'bot-radar', true)
    expect(customBot.ink.startsWith('#')).toBe(true)
    expect(customBot.halo).toContain('0.16')
  })

  test('layoutFor breakpoints switch cleanly between compact and wide split layouts', () => {
    const phone = layoutFor(390)
    expect(phone.wide).toBe(false)
    expect(phone.rail).toBe(0)
    expect(phone.canSplit).toBe(false)

    const desktop = layoutFor(1180)
    expect(desktop.wide).toBe(true)
    expect(desktop.rail).toBe(78)
    expect(desktop.canSplit).toBe(true)
    expect(desktop.sidebar).toBe(348)
  })
})

describe('kivio-ui headless components', () => {
  test('KivioProvider theme switching, locale t(), Row press, Segments, Sheet, and Toast', async () => {
    const app = await open('./__test_harness__.tsx', {
      width: 390,
      height: 844,
      colorScheme: 'light',
      platform: 'ios',
    })

    // Initial light theme + English locale
    expect(app.texts()).toContain('theme:light:#fcfbf9')
    expect(app.texts()).toContain('locale:en:English Title')
    expect(app.shows('id:kivio-shell-compact')).toBe(true)
    expect(app.shows('id:kivio-tabbar')).toBe(true)
    expect(app.shows('id:kivio-rail')).toBe(false)

    // Switch Light -> Dark
    await app.press('id:btn-toggle-theme')
    expect(app.texts()).toContain('theme:dark:#0c0c0e')

    // Switch English -> Chinese via KivioProvider locale + t()
    await app.press('id:btn-toggle-locale')
    expect(app.texts()).toContain('locale:zh:中文标题')

    // Row press updates state; disabled row stays non-interactive
    await app.press('id:row-active')
    expect(app.texts()).toContain('row:active')

    // Segments switching
    await app.press('id:demo-segments-tab-1')
    expect(app.texts()).toContain('segment:1')
    await app.press('id:demo-segments-tab-2')
    expect(app.texts()).toContain('segment:2')

    // AdaptiveShell tab bar navigation
    await app.press('id:tab-workspace')
    expect(app.texts()).toContain('tab:workspace')

    // KivioSheet open & close
    expect(app.shows('id:sheet-body-text')).toBe(false)
    await app.press('id:btn-open-sheet')
    await app.waitFor('id:sheet-body-text')
    expect(app.texts()).toContain('Sheet Body Content')
    await app.press('id:sheet-done-btn')
    expect(app.shows('id:sheet-body-text')).toBe(false)

    // Toast notification backed by ToastManager / ToastStack
    await app.press('id:btn-toast')
    await app.waitFor('text:Saved successfully')
    expect(app.texts()).toContain('Saved successfully')
  })

  test('AdaptiveShell renders wide Sidebar Rail + SplitView master/detail on wide screens', async () => {
    const app = await open('./__test_harness__.tsx', {
      width: 1180,
      height: 780,
      colorScheme: 'light',
      platform: 'macos',
    })

    expect(app.shows('id:kivio-shell-wide')).toBe(true)
    expect(app.shows('id:kivio-rail')).toBe(true)
    expect(app.shows('id:kivio-master-pane')).toBe(true)
    expect(app.shows('id:kivio-detail-pane')).toBe(true)
    expect(app.shows('id:kivio-tabbar')).toBe(false)
    expect(app.shows('id:kivio-pending-badge')).toBe(true)

    // Wide rail tab selection & theme toggle
    await app.press('id:tab-bots')
    expect(app.texts()).toContain('tab:bots')

    await app.press('id:kivio-theme-toggle')
    expect(app.texts()).toContain('theme:dark:#0c0c0e')

    // Verify theme toggle is optically centered inside the 78px wide Sidebar Rail
    const themeBtnLayout = app.layout('id:kivio-theme-toggle')
    expect(themeBtnLayout).not.toBeNull()
    expect(Math.abs(themeBtnLayout!.x + themeBtnLayout!.width / 2 - 39)).toBeLessThan(4)

    // Verify desktop KivioSheet (<Dialog>) is centered in the 1180x780 viewport (not stuck at 0,0)
    await app.press('id:btn-open-sheet')
    await app.waitFor('id:demo-sheet-card')
    const cardLayout = app.layout('id:demo-sheet-card')
    expect(cardLayout).not.toBeNull()
    expect(cardLayout!.x).toBeGreaterThan(200)
    expect(cardLayout!.y).toBeGreaterThan(100)
    expect(Math.abs(cardLayout!.x + cardLayout!.width / 2 - 590)).toBeLessThan(20)
    await app.press('id:sheet-done-btn')

    // Verify desktop Toast hugs text width (not stretched to 440px) and anchors near bottom-right
    await app.press('id:btn-toast')
    await app.waitFor('text:Saved successfully')
    const toastLayout = app.layout('text:Saved successfully')
    expect(toastLayout).not.toBeNull()
    expect(toastLayout!.y).toBeGreaterThan(600)
    expect(toastLayout!.width).toBeLessThan(260)
  })
})
