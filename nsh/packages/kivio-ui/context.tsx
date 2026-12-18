import {
  Overlay,
  Storage,
  Text,
  View,
  cleanup,
  colorScheme,
  computed,
  context,
  horizontalSizeClass,
  locale as systemLocale,
  platform,
  reduceMotion,
  setColorScheme,
  setTheme,
  signal,
  windowSize,
  type Accessor,
  type JSX,
} from 'nsh'
import { Button, Toast, ToastManager, ToastStack, type ToastEntry } from 'nsh/base'
import { Haptics, isAvailable as mobileAvailable } from 'nsh/mobile'
import type { LanguagePreference, ThemePreference } from '../../src/core/types'
import { darkPalette, kivioTheme, lightPalette, type Palette } from './tokens'

export type NoticeTone = 'default' | 'info' | 'success' | 'warning' | 'danger'
export type FeedbackKind = 'select' | 'confirm' | 'error'
export type ResolvedLocale = 'zh' | 'en'

export interface ToastPayload {
  message: string
  tone: NoticeTone
}

export interface KivioPreferences {
  theme: ThemePreference
  language: LanguagePreference
  haptics: boolean
  resume: boolean
}

export interface KivioKitContext {
  /** Reactive dark-mode boolean. */
  dark: Accessor<boolean>
  /** Reactive active palette (lightPalette or darkPalette). */
  palette: Accessor<Palette>
  /** Shorthand alias for `palette`. */
  c: Accessor<Palette>
  /** Reactive resolved locale (`"zh"` or `"en"`). */
  locale: Accessor<ResolvedLocale>
  /** Reactive language preference (`"system" | "zh" | "en"`). */
  languageMode: Accessor<LanguagePreference>
  /** Update & persist language preference. */
  setLocale: (next: LanguagePreference) => void
  /** Reactive bilingual helper: returns `zh` when locale is `"zh"`, otherwise `en`. */
  t: (zh: string, en: string) => string
  /** Reactive theme preference (`"system" | "light" | "dark"`). */
  themeMode: Accessor<ThemePreference>
  /** Update & persist theme preference. */
  setThemeMode: (mode: ThemePreference) => void
  /** Reactive compact layout check (`horizontalSizeClass() === "compact"` or width < 680). */
  compactMode: Accessor<boolean>
  /** Reactive window width in points. */
  windowWidth: Accessor<number>
  /** Reactive window height in points. */
  windowHeight: Accessor<number>
  /** Reactive reduced-motion preference. */
  reducedMotion: Accessor<boolean>
  /** Reactive haptics preference. */
  hapticsEnabled: Accessor<boolean>
  setHapticsEnabled: (enabled: boolean) => void
  /** Reactive auto-resume preference. */
  resumeEnabled: Accessor<boolean>
  setResumeEnabled: (enabled: boolean) => void
  /** Show a floating toast notification backed by NSH ToastManager. */
  notice: (message: string, tone?: NoticeTone) => void
  /** Dismiss a specific toast by id, or all toasts when omitted. */
  dismissNotice: (id?: string) => void
  /** Trigger platform haptic feedback (safe no-op on desktop/web/headless). */
  feedback: (kind: FeedbackKind) => void
  /** Reactive list of currently mounted toast entries. */
  toasts: Accessor<ToastEntry[]>
  /** Whether the toast stack is paused due to pointer/touch interaction. */
  setToastsPaused: (paused: boolean) => void
}

const PREFS_STORAGE_KEY = 'kivio.ui.preferences'
const TOAST_TIMEOUT_MS = 2800

function resolveSystemLocale(): ResolvedLocale {
  try {
    const tag = (systemLocale() || '').toLowerCase()
    return tag.startsWith('zh') ? 'zh' : 'en'
  } catch {
    return 'en'
  }
}

function triggerHaptic(kind: FeedbackKind): void {
  if (!mobileAvailable && platform.os !== 'ios' && platform.os !== 'android') return
  try {
    if (kind === 'select') {
      Haptics.selection()
    } else if (kind === 'confirm') {
      Haptics.notification('success')
    } else {
      Haptics.notification('error')
    }
  } catch {
    // Safe no-op on desktop, web, or headless test runner
  }
}

function createFallbackKit(): KivioKitContext {
  const dark = computed(() => colorScheme() === 'dark')
  const palette = computed<Palette>(() => (dark() ? darkPalette : lightPalette))
  const resolvedLocale = computed<ResolvedLocale>(() => resolveSystemLocale())
  const compact = computed(() => horizontalSizeClass() === 'compact' || windowSize().width < 680)
  return {
    dark,
    palette,
    c: palette,
    locale: resolvedLocale,
    languageMode: () => 'system',
    setLocale: () => {},
    t: (zh, en) => (resolvedLocale() === 'zh' ? zh : en),
    themeMode: () => 'system',
    setThemeMode: (mode) => {
      try {
        setColorScheme(mode)
      } catch {
        // ignore outside runtime
      }
    },
    compactMode: compact,
    windowWidth: () => windowSize().width,
    windowHeight: () => windowSize().height,
    reducedMotion: () => reduceMotion(),
    hapticsEnabled: () => true,
    setHapticsEnabled: () => {},
    resumeEnabled: () => true,
    setResumeEnabled: () => {},
    notice: () => {},
    dismissNotice: () => {},
    feedback: () => {},
    toasts: () => [],
    setToastsPaused: () => {},
  }
}

const KivioContext = context<KivioKitContext | null>(null)

export function useKivioKit(): KivioKitContext {
  return KivioContext() ?? createFallbackKit()
}

/** Convenience aliases matching RN kit.tsx & Track B checklist naming. */
export const useTheme = useKivioKit
export const useKit = useKivioKit

export interface KivioProviderProps {
  /** Initial theme preference before Storage hydrates (default `"system"`). */
  initialThemeMode?: ThemePreference
  /** Initial language preference before Storage hydrates (default `"system"`). */
  initialLocale?: LanguagePreference
  /** Disable reading/writing Storage (useful in isolated previews or tests). */
  disableStorage?: boolean
  /** Render the built-in `KivioToastHost` automatically (default `true`). */
  showToasts?: boolean
  children?: JSX.Element
}

let themeApplied = false
function ensureKivioTheme(): void {
  if (themeApplied) return
  themeApplied = true
  queueMicrotask(() => {
    try {
      setTheme(kivioTheme)
    } catch {
      // Safe fallback outside full render host
    }
  })
}

function applyNativeColorScheme(mode: ThemePreference): void {
  try {
    setColorScheme(mode)
  } catch {
    // Safe fallback outside full render host
  }
}

export function KivioProvider(props: KivioProviderProps) {
  ensureKivioTheme()

  const themeMode = signal<ThemePreference>(props.initialThemeMode ?? 'system')
  const languageMode = signal<LanguagePreference>(props.initialLocale ?? 'system')
  const hapticsEnabled = signal<boolean>(true)
  const resumeEnabled = signal<boolean>(true)

  if (props.initialThemeMode && props.initialThemeMode !== 'system') {
    const initial = props.initialThemeMode
    queueMicrotask(() => applyNativeColorScheme(initial))
  }

  let userMutatedPrefs = false

  const persistPrefs = () => {
    if (props.disableStorage) return
    const payload: KivioPreferences = {
      theme: themeMode(),
      language: languageMode(),
      haptics: hapticsEnabled(),
      resume: resumeEnabled(),
    }
    Storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload)).catch(() => {})
  }

  // Hydrate persisted preferences on startup without overwriting explicit user mutations.
  if (!props.disableStorage) {
    Storage.getItem(PREFS_STORAGE_KEY)
      .then((raw) => {
        if (!raw || userMutatedPrefs) return
        const parsed = JSON.parse(raw) as Partial<KivioPreferences>
        if (parsed.theme === 'system' || parsed.theme === 'light' || parsed.theme === 'dark') {
          themeMode.set(parsed.theme)
          applyNativeColorScheme(parsed.theme)
        }
        if (parsed.language === 'system' || parsed.language === 'zh' || parsed.language === 'en') {
          languageMode.set(parsed.language)
        }
        if (typeof parsed.haptics === 'boolean') {
          hapticsEnabled.set(parsed.haptics)
        }
        if (typeof parsed.resume === 'boolean') {
          resumeEnabled.set(parsed.resume)
        }
      })
      .catch(() => {})
  }

  const dark = computed(() => {
    const mode = themeMode()
    if (mode === 'dark') return true
    if (mode === 'light') return false
    return colorScheme() === 'dark'
  })

  const palette = computed<Palette>(() => (dark() ? darkPalette : lightPalette))

  const resolvedLocale = computed<ResolvedLocale>(() => {
    const lang = languageMode()
    if (lang === 'zh' || lang === 'en') return lang
    return resolveSystemLocale()
  })

  const compactMode = computed(() => {
    const size = windowSize()
    return horizontalSizeClass() === 'compact' || size.width < 680
  })

  // Toast manager backed by `nsh/base` ToastManager.
  const manager = new ToastManager()
  const toasts = signal<ToastEntry[]>([])
  const paused = signal<boolean>(false)
  let seq = 0
  let tickTimer: ReturnType<typeof setInterval> | null = null

  const syncToasts = () => {
    const current = manager.entries()
    toasts.set(current)
    if (current.length === 0 && tickTimer !== null) {
      clearInterval(tickTimer)
      tickTimer = null
    }
  }

  const ensureTick = () => {
    if (tickTimer !== null) return
    tickTimer = setInterval(() => {
      const res = manager.advance(paused())
      if (res.changed || manager.entries().length !== toasts().length) {
        syncToasts()
      }
    }, 120)
  }

  cleanup(() => {
    if (tickTimer !== null) {
      clearInterval(tickTimer)
      tickTimer = null
    }
  })

  const notice = (message: string, tone: NoticeTone = 'default') => {
    const trimmed = message.trim()
    if (!trimmed) return
    seq += 1
    const id = `kivio-toast-${seq}`
    // Keep the floating capsule calm: replace previous toast if stack grows beyond 3.
    const active = manager.entries().filter((e) => e.status !== 'ending')
    if (active.length >= 3) {
      manager.dismiss(active[0]!.id)
    }
    manager.push(id, { message: trimmed, tone } satisfies ToastPayload, {
      timeout: TOAST_TIMEOUT_MS,
    })
    manager.advance(paused())
    syncToasts()
    ensureTick()
  }

  const dismissNotice = (id?: string) => {
    if (id) {
      manager.dismiss(id)
    } else {
      manager.dismissAll()
    }
    manager.advance(false)
    syncToasts()
    if (manager.entries().length > 0) ensureTick()
  }

  const setThemeMode = (mode: ThemePreference) => {
    userMutatedPrefs = true
    themeMode.set(mode)
    applyNativeColorScheme(mode)
    persistPrefs()
  }

  const setLocale = (next: LanguagePreference) => {
    userMutatedPrefs = true
    languageMode.set(next)
    persistPrefs()
  }

  const setHapticsEnabled = (enabled: boolean) => {
    userMutatedPrefs = true
    hapticsEnabled.set(enabled)
    persistPrefs()
  }

  const setResumeEnabled = (enabled: boolean) => {
    userMutatedPrefs = true
    resumeEnabled.set(enabled)
    persistPrefs()
  }

  const feedback = (kind: FeedbackKind) => {
    if (!hapticsEnabled()) return
    triggerHaptic(kind)
  }

  const kit: KivioKitContext = {
    dark,
    palette,
    c: palette,
    locale: resolvedLocale,
    languageMode,
    setLocale,
    t: (zh, en) => (resolvedLocale() === 'zh' ? zh : en),
    themeMode,
    setThemeMode,
    compactMode,
    windowWidth: () => windowSize().width,
    windowHeight: () => windowSize().height,
    reducedMotion: () => reduceMotion(),
    hapticsEnabled,
    setHapticsEnabled,
    resumeEnabled,
    setResumeEnabled,
    notice,
    dismissNotice,
    feedback,
    toasts,
    setToastsPaused: (v) => paused.set(v),
  }

  return (
    <KivioContext.Provider value={kit}>
      <View
        class="flex-1"
        style={{
          flex: 1,
          backgroundColor: palette().bg,
        }}
      >
        {props.children}
        <If when={props.showToasts !== false}>
          <KivioToastHost />
        </If>
      </View>
    </KivioContext.Provider>
  )
}

/** Alias matching Track B checklist B1 naming. */
export const ThemeProvider = KivioProvider

function toneAccent(tone: NoticeTone, p: Palette): string | null {
  switch (tone) {
    case 'success':
      return p.success
    case 'warning':
      return p.warning
    case 'danger':
      return p.danger
    case 'info':
      return p.sky
    default:
      return null
  }
}

/** Floating toast stack built on `nsh/base` `ToastStack` + `Toast` (bottom-right on desktop, compact top-center on phone). */
export function KivioToastHost() {
  const kit = useKivioKit()
  const compact = () => kit.compactMode()

  return (
    <If when={kit.toasts().length > 0}>
      <Overlay
        margin={12}
        style={
          compact()
            ? {
                position: 'absolute',
                top: 12,
                left: 16,
                right: 16,
                paddingTop: 'env(safe-area-inset-top)',
                alignItems: 'center',
                pointerEvents: 'box-none',
              }
            : {
                position: 'absolute',
                bottom: 24,
                right: 24,
                alignItems: 'flex-end',
                pointerEvents: 'box-none',
              }
        }
      >
        <ToastStack
          placement={compact() ? 'topCenter' : 'bottomRight'}
          onExpandedChange={(e) => kit.setToastsPaused(e.expanded)}
          onCancel={() => {
            const list = kit.toasts()
            const newest = list[list.length - 1]
            if (newest) kit.dismissNotice(newest.id)
          }}
          style={{
            alignItems: compact() ? 'center' : 'flex-end',
            gap: 8,
            pointerEvents: 'box-none',
          }}
        >
          <Each of={kit.toasts()} key={(entry) => entry.id}>
            {(entry) => {
              const payload = (entry().value ?? { message: '', tone: 'default' }) as ToastPayload
              const dotColor = () => toneAccent(payload.tone, kit.palette())
              return (
                <Toast
                  testID={`kivio-toast-${entry().id}`}
                  transitionStatus={entry().status}
                  swipeDirection={compact() ? 'up' : 'right'}
                  swipeThreshold={32}
                  accessibilityLabel={payload.message}
                  onDismissRequest={() => {
                    kit.feedback('select')
                    kit.dismissNotice(entry().id)
                  }}
                  style={{
                    alignSelf: compact() ? 'center' : 'flex-end',
                    maxWidth: compact() ? 340 : 380,
                    minHeight: 38,
                    borderRadius: 999,
                    backgroundColor: kit.dark() ? '#24242b' : '#1c1c1e',
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.14)',
                    paddingVertical: 8,
                    paddingLeft: 14,
                    paddingRight: 10,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    boxShadow: `0 10px 24px -8px ${kit.palette().shadowStrong}`,
                  }}
                >
                  <If when={dotColor()}>
                    {(color) => (
                      <View
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: color(),
                          flexShrink: 0,
                        }}
                      />
                    )}
                  </If>
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: 14,
                      lineHeight: 20,
                      fontWeight: '500',
                      color: '#f5f5f7',
                      numberOfLines: 2,
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {payload.message}
                  </Text>
                  <Button
                    accessibilityLabel={kit.t('关闭通知', 'Dismiss notice')}
                    onPress={() => {
                      kit.feedback('select')
                      kit.dismissNotice(entry().id)
                    }}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 12,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 13, color: 'rgba(245, 245, 247, 0.72)', fontWeight: '600' }}>
                      ✕
                    </Text>
                  </Button>
                </Toast>
              )
            }}
          </Each>
        </ToastStack>
      </Overlay>
    </If>
  )
}
