import { corners, innerCorner } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { validGrants } from './projectBrief'
import { launchPhone, readDirectory, readPlace, type DirectoryTab, type PhoneRoot, type Place } from './phonePlaces'
import { desktopPalette } from './desktopPalette'
import { phone as localDevice } from '../../modules/kivio-agent'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ElementRef,
  type RefObject,
  type ReactNode,
} from 'react'
import {
  AccessibilityInfo,
  BackHandler,
  ActivityIndicator,
  Dimensions,
  Keyboard,
  Modal,
  Platform,
  Animated,
  I18nManager,
  type ActivityIndicatorProps,
  type PressableProps,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
  type StyleProp,
  type SwitchProps,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from 'react-native'
import { SafeAreaInsetsContext, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { windowObserver, type WindowFold } from '../../modules/kivio-agent'
import { appLanguage, chineseUi, type AppLanguage } from './appLanguage'
import { fitWindow, modalInsets, type Divider } from './adaptive'
import { KeyboardBottomSpacer, enterKeyboardModalScope, useKeyboardOpen } from './keyboardView'
import { useLocales } from 'expo-localization'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import { momo } from '../generated/momo'
import {
  EASE_IN_OUT,
  EASE_OUT,
  EASE_SHEET,
  FocusColor,
  FocusablePressable as Pressable,
  RevealMotion,
  animateLayout,
  usePresence,
  useRotation,
  useScalePress,
  useSegmentTrack,
  useSheetDrag,
  useToastDrag,
} from './gestures'
import { phoneLayoutVersion, readReplyLayout, savedPhoneLayout, type ReplyLayout } from './replyStats'
import {ReducePressMotion} from './pressMotion'
import { switchAxis, switchLevel, switchTravel, releaseSwitch, type Axis } from './motion'
import { useAppActive, useScreenFocused } from './motionClock'
import { haptic, observeEscape, setActivityLanguage, setNavigationAppearance } from '../system'
import { transport } from '../../modules/kivio-transport'

import { botTint, easedBackdropGradient, light, night, projectTint } from './palette'
import { rowLayout, type DirectoryKind } from './rowLayout'
export { botTint, easedBackdropGradient, light, night, projectMonogram, projectTint } from './palette'
export { EASE_IN_OUT, EASE_OUT, EASE_SHEET, RevealMotion, animateLayout, usePresence, useRotation, useScalePress }

// Active dock tab re-tap bus: tapping an already-focused tab scrolls its root list to top.
const tabReselectListeners = new Map<string, Set<() => void>>()
export function emitTabReselect(tab: string) {
  tabReselectListeners.get(tab)?.forEach((fn) => fn())
}
export function useTabReselect(tab: string, callback: () => void) {
  const saved = useRef(callback)
  saved.current = callback
  useEffect(() => {
    const fn = () => saved.current()
    let set = tabReselectListeners.get(tab)
    if (!set) {
      set = new Set()
      tabReselectListeners.set(tab, set)
    }
    set.add(fn)
    return () => {
      set?.delete(fn)
    }
  }, [tab])
}

type Preferences = {
  briefGrants?:string[]
  replyLayout?:ReplyLayout
  computerReplyLayout?:ReplyLayout
  phoneHome?: PhoneRoot
  workspace?: Place
  localDirectory?: DirectoryTab
  computerDirectory?: DirectoryTab
  navSide?: 'left' | 'right'
  followUp?: 'queue' | 'guide'
  skin?: string
  theme: 'system' | 'light' | 'dark'
  language: AppLanguage
  taskTab: 0 | 1
  haptics: boolean
  resume: boolean
}
const defaults: Preferences = {
  theme: 'light',
  language: 'system',
  taskTab: 0,
  haptics: true,
  resume: true,
}
export type Translate = (zh: string, en: string) => string
type Kit = {
  c: typeof light
  t: Translate
  dark: boolean
  zh: boolean
  reduceMotion: boolean
  preferencesReady: boolean
  feedback: typeof haptic
  settings: Preferences
  change: (patch: Partial<Preferences>) => void
  notice: (message: string) => void
}
type PressTarget = RefObject<ElementRef<typeof View> | null>
const FocusReturn = createContext<RefObject<PressTarget | null> | null>(null)
export function useCommandOrigin() {
  const source = useContext(FocusReturn)
  return useCallback(
    (button: ElementRef<typeof View> | null) => {
      if (source) source.current = { current: button ?? TextInput.State.currentlyFocusedInput() ?? null }
    },
    [source],
  )
}

export type WindowMetrics = {
  frame?: ReturnType<typeof fitWindow>
  width: number
  height: number
  fontScale: number
  divider?: Divider
  tray?: { height: number; gap: number; bottom: number }
}
const WindowMetricsContext = createContext<WindowMetrics | null>(null)
function WindowMetricsProvider({ children }: { children: ReactNode }) {
  const { width, height, fontScale } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [fold, changeFold] = useState<WindowFold>({ axis: 'none' })
  useEffect(() => {
    if (!windowObserver?.windowFold) return
    const subscription = windowObserver.addListener('onWindowFold', changeFold)
    changeFold(windowObserver.windowFold())
    return () => subscription.remove()
  }, [])
  const frame = useMemo(() => fitWindow(width, height, insets, fold), [width, height, insets, fold])
  const value = useMemo(() => ({
    width: frame.width, height: frame.height, fontScale, divider: frame.divider, tray: frame.tray, frame,
  }), [frame, fontScale])
  const { left, right, bottom } = frame.margin
  const visibleInsets = useMemo(() => ({
    left: left ? 0 : insets.left, right: right ? 0 : insets.right, top: insets.top,
    bottom: bottom ? 0 : insets.bottom,
  }), [left, right, bottom, insets])
  const { c } = useKit()
  return (
    <WindowMetricsContext.Provider value={value}>
      <SafeAreaInsetsContext.Provider value={visibleInsets}>
        <View style={{ flex: 1, backgroundColor: c.bg, paddingLeft: left, paddingRight: right }}>
          {children}
        </View>
      </SafeAreaInsetsContext.Provider>
    </WindowMetricsContext.Provider>
  )
}
export function useWindowMetrics(): WindowMetrics {
  const ctx = useContext(WindowMetricsContext)
  if (ctx) return ctx
  const win = Dimensions.get('window')
  return { width: win.width, height: win.height, fontScale: win.fontScale }
}

export function useModalRoom(point?: {x:number;y:number}) {
  const {frame} = useWindowMetrics()
  const safe = useSafeAreaInsets()
  const {width,height,fontScale} = useWindowDimensions()
  const insets = frame ? modalInsets(frame,safe,point) : safe
  return {width,height,fontScale,insets,
    paneWidth:width-insets.left-insets.right, paneHeight:height-insets.top-insets.bottom,
    left:insets.left===safe.left?0:insets.left, right:insets.right===safe.right?0:insets.right,
    top:insets.top===safe.top?0:insets.top,bottom:insets.bottom===safe.bottom?0:insets.bottom}
}

export function usePress(press?: () => void, intent?: () => void) {
  const source = useContext(FocusReturn)
  const ref = useRef<ElementRef<typeof View>>(null)
  const pressRef = useRef(press)
  pressRef.current = press
  const intentRef = useRef(intent)
  intentRef.current = intent
  const hasIntent = Boolean(intent)
  return useMemo(() => {
    const onIntent = hasIntent ? () => intentRef.current?.() : undefined
    return {
      ref,
      onPress: () => {
        if (source) source.current = ref
        pressRef.current?.()
      },
      // Let scrolling claim a touch before starting speculative reads.
      delayHoverIn: 180,
      onHoverIn: onIntent,
      onPressIn: onIntent,
      unstable_pressDelay: hasIntent ? 65 : undefined,
    }
  }, [source, hasIntent])
}

const Context = createContext<Kit | null>(null)
export function useKit() {
  const value = useContext(Context)
  if (!value) throw new Error('KitProvider missing')
  return value
}

export function KitProvider({ children }: { children: ReactNode }) {
  const source = useRef<PressTarget | null>(null)
  const system = useColorScheme()
  const languages = useLocales()
  const initial = useRef({ ...defaults }).current
  const [settings, set] = useState(initial)
  const save = useRef(Promise.resolve())
  const live = useRef(initial)
  const [message, notice] = useState('')
  const [preferencesReady, loaded] = useState(false)
  const [reduceMotion, reduce] = useState(true)
  useEffect(() => {
    let changed = false
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (!changed) reduce(value)
      })
      .catch(() => {})
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      changed = true
      reduce(value)
    })
    transport
      .read('ui-settings')
      .then((raw) => {
        if (!raw || live.current !== initial) return
        const data = JSON.parse(raw)
        set(
          (live.current = {
            phoneHome: launchPhone(true, data?.phoneHome),
            briefGrants:validGrants(data?.briefGrants),
            replyLayout:savedPhoneLayout(data?.replyLayout, data?.phoneLayoutVersion),
            computerReplyLayout:readReplyLayout(data?.computerReplyLayout,true),
            workspace: data?.resume === false ? undefined : readPlace(data?.workspace),
            localDirectory: readDirectory(data?.resume !== false && data?.localDirectory),
            computerDirectory: readDirectory(data?.resume !== false && data?.computerDirectory),
            navSide: data?.navSide === 'right' ? 'right' : 'left',
            followUp: data?.followUp === 'guide' ? 'guide' : 'queue',
            skin: typeof data?.skin === 'string' ? data.skin : undefined,
            theme: data?.theme === 'system' || data?.theme === 'dark' ? data.theme : 'light',
            language: appLanguage(data?.language).code,
            taskTab: data?.taskTab === 1 ? 1 : 0,
            haptics: data?.haptics !== false,
            resume: data?.resume !== false,
          }),
        )
      })
      .catch(() => {})
      .finally(() => loaded(true))
    return () => {
      changed = true
      sub.remove()
    }
  }, [])
  const followSystem = settings.theme === 'system'
  const dark = followSystem ? system === 'dark' : settings.theme === 'dark'
  useEffect(() => setNavigationAppearance(dark, followSystem), [dark, followSystem])
  const zh = chineseUi(settings.language, languages[0]?.languageCode)
  useEffect(() => setActivityLanguage(zh), [zh])
  const t: Translate = useCallback((a, b) => (zh ? a : b), [zh])
  const change = useCallback(
    (patch: Partial<Preferences>) => {
      set((live.current = { ...live.current, ...patch }))
      // The current workspace is shared by the drawer, phone tab and connection manager.
      // With resume disabled it lives only until this process exits.
      const next = JSON.stringify({
        ...live.current,
        phoneLayoutVersion,
        ...(!live.current.resume && {
          workspace: undefined, phoneHome: undefined, localDirectory: undefined, computerDirectory: undefined,
        }),
      })
      save.current = save.current
        .then(() => transport.write('ui-settings', next))
        .catch(() => notice(t('未能保存偏好设置', 'Could not save preferences')))
    },
    [t],
  )
  const c = useMemo(() => localDevice || Platform.OS === 'ios' ? desktopPalette(dark,settings.skin ?? 'neutral') : dark ? night : light, [dark,settings.skin])
  const feedback = useCallback<typeof haptic>((kind) => {
    if (live.current.haptics) haptic(kind)
  }, [])
  const kit = useMemo(
    () => ({
      c,
      t,
      dark,
      zh,
      settings,
      change,
      notice,
      reduceMotion,
      preferencesReady,
      feedback,
    }),
    [c, t, dark, zh, settings, change, reduceMotion, preferencesReady, feedback],
  )
  const dismissToast = useCallback(() => notice(''), [])
  const rootBg = useMemo(() => ({ flex: 1, backgroundColor: c.bg }), [c.bg])
  return (
    <FocusReturn.Provider value={source}>
      <Context.Provider value={kit}>
        <WindowMetricsProvider>
          <ReducePressMotion.Provider value={reduceMotion}>
          <FocusColor.Provider value={c.accent}>
            <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
            {/* True edge-to-edge root: NavigationContainer and RNSScreenStack occupy the full physical
                screen (0..W, 0..H) without an outer KeyboardAvoidingView resizing UITabBarController /
                UINavigationController. Active screens track the keyboard directly via KeyboardBottomSpacer. */}
            <View style={rootBg}>
              <View style={rootBg}>{children}</View>
              <Toast message={message} dismiss={dismissToast} />
            </View>
          </FocusColor.Provider>
          </ReducePressMotion.Provider>
        </WindowMetricsProvider>
      </Context.Provider>
    </FocusReturn.Provider>
  )
}

// Thin shell so idle state (message === '') mounts zero safe-area, PanResponder, or Animated hooks.
function Toast({ message, dismiss }: { message: string; dismiss: () => void }) {
  const [active, setActive] = useState(() => Boolean(message))
  useEffect(() => {
    if (message) setActive(true)
  }, [message])
  const handleExited = useCallback(() => setActive(false), [])
  if (!message && !active) return null
  return <ToastOverlay message={message} dismiss={dismiss} onExited={handleExited} />
}

// Compact floating capsule seated just below the 58px header so back navigation stays reachable.
// Follows Sonner principles: stays mounted through asymmetric exit, retargets without jumping to 0
// when a newer notice arrives, pauses auto-dismiss while dragging or backgrounded, and swipes up to dismiss.
function ToastOverlay({
  message,
  dismiss,
  onExited,
}: {
  message: string
  dismiss: () => void
  onExited: () => void
}) {
  const { c, dark, feedback, reduceMotion } = useKit()
  const insets = useSafeAreaInsets()
  const visible = Boolean(message)
  const [shownMessage, setShownMessage] = useState(message)
  const presence = usePresence(visible, reduceMotion, {
    enterDuration: 220,
    exitDuration: 170,
    animateOnMount: true,
  })
  const [pulse] = useState(() => new Animated.Value(1))
  const prevMessage = useRef('')
  const appActive = useAppActive(presence.mounted)
  const drag = useToastDrag(
    () => {
      feedback('select')
      dismiss()
    },
    reduceMotion,
  )
  const pressScale = useScalePress(reduceMotion, 0.975)

  useEffect(() => {
    if (!visible && !presence.mounted) onExited()
  }, [visible, presence.mounted, onExited])

  useEffect(() => {
    if (message) {
      const wasActive = Boolean(prevMessage.current)
      setShownMessage(message)
      drag.reset()
      if (wasActive && prevMessage.current !== message && !reduceMotion) {
        // Already on-screen: subtle pulse in place instead of teleporting back to opacity 0.
        pulse.setValue(0.975)
        Animated.timing(pulse, {
          toValue: 1,
          duration: 130,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }).start()
      }
    }
    prevMessage.current = message
  }, [message, reduceMotion, pulse, drag])

  useEffect(() => {
    if (!message || drag.dragging || !appActive) return
    const timer = setTimeout(dismiss, 4800)
    return () => clearTimeout(timer)
  }, [message, drag.dragging, appActive, dismiss])

  if (!presence.mounted || !shownMessage) return null
  const ink = '#f5f5f7'
  const combinedScale = Animated.multiply(
    Animated.multiply(
      presence.progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }),
      pulse,
    ),
    pressScale.scale,
  )
  const combinedY = Animated.add(
    presence.progress.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }),
    drag.dragY,
  )
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={{
        position: 'absolute',
        top: insets.top + 56,
        left: 16 + insets.left,
        right: 16 + insets.right,
        zIndex: 40,
        alignItems: 'center',
        opacity: presence.progress,
        transform: [{ translateY: combinedY }, { scale: combinedScale }],
      }}
    >
      <View {...drag.handlers}>
        <Pressable
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          hitSlop={8}
          onPressIn={pressScale.onPressIn}
          onPressOut={pressScale.onPressOut}
          onPress={dismiss}
          style={[
            kitStyles.toastPill,
            {
              backgroundColor: dark ? '#24242b' : '#1c1c1e',
              boxShadow: `0 10px 24px -8px ${c.shadowStrong}`,
            },
          ]}
        >
          <Text style={[styles.label, kitStyles.toastText]}>{shownMessage}</Text>
          <X color={ink} opacity={0.72} size={16} strokeWidth={1.85} />
        </Pressable>
      </View>
    </Animated.View>
  )
}

// The action locks immediately. Only the progress decoration waits.
export function useDelayed(active: boolean, delay = 160) {
  const [visible, set] = useState(false)
  useEffect(() => {
    if (!active) {
      set(false)
      return
    }
    const timer = setTimeout(() => set(true), delay)
    return () => clearTimeout(timer)
  }, [active, delay])
  return active && visible
}
export function DelayedSpinner(props: ActivityIndicatorProps) {
  const visible = useDelayed(true)
  return (
    <ActivityIndicator {...props} animating={visible} style={[props.style, !visible && { opacity: 0 }]} />
  )
}

const forward = I18nManager.isRTL ? { transform: [{ scaleX: -1 }] } : undefined
export const touch = Platform.OS === 'ios' ? 44 : 48
// Global 20px horizontal baseline + relaxed CJK line-heights & 500 medium weights.
export const styles = StyleSheet.create({
  page: { flex: 1 },
  pad: { paddingHorizontal: 20, paddingVertical: 16, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  headline: { fontSize: 23, lineHeight: 30, fontWeight: '600', letterSpacing: -0.4 },
  title: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.15 },
  body: { fontSize: 15.5, lineHeight: 23 },
  label: { fontSize: 14.5, lineHeight: 20, fontWeight: '500' },
  meta: { fontSize: 12.5, lineHeight: 17, fontVariant: ['tabular-nums'] },
  mono: { fontSize: 12.5, lineHeight: 19, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  centered: { justifyContent: 'center', alignItems: 'center' },
})
const androidFontFix = Platform.OS === 'android' ? ({ includeFontPadding: false } as const) : undefined
const androidRipple = (color: string, borderless = false, radius?: number) =>
  Platform.OS === 'android' ? { color, borderless, radius } : undefined

const kitStyles = StyleSheet.create({
  toastPill: {
    maxWidth: 440,
    minHeight: 40,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingVertical: 10,
    paddingStart: 18,
    paddingEnd: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  toastText: { flexShrink: 1, color: '#f5f5f7' },
  surfaceCard: {
    borderRadius: corners.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  filterPillWrap: { borderRadius: corners.pill },
  filterPillBase: {
    gap: 4,
    minHeight: 32,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  headerActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 36,
    height: 36,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
    paddingHorizontal: 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  headerPillBtn: {
    width: 36,
    height: 36,
    borderRadius: corners.pill,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  headerContent: { flexDirection: 'row', alignItems: 'center', gap: 9, flexShrink: 1 },
  headerLeading: { flexShrink: 0 },
  headerTitleCol: { flexShrink: 1, gap: 1 },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  headerTitleDetail: { fontSize: 15.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25 },
  headerSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  headerSubDot: { width: 6, height: 6, borderRadius: corners.pill },
  headerSubTxt: { fontSize: 12, lineHeight: 16, fontWeight: '500', flexShrink: 1 },
  headerTitlePress: { flex: 1, minHeight: 40, justifyContent: 'center' },
  flex1: { flex: 1 },
  shrink1: { flexShrink: 1 },
  sectionBar: { paddingLeft: 20, paddingRight: 10, marginTop: 14, minHeight: 36 },
  sectionHeading: { flex: 1, flexWrap: 'wrap', paddingVertical: 5, gap: 6 },
  sectionTitle: { fontSize: 13, lineHeight: 18, fontWeight: '500', flexShrink: 1, letterSpacing: 0 },
  sectionCount: { fontSize: 12.5, lineHeight: 18, fontWeight: '500', fontVariant: ['tabular-nums'] },
  sectionAction: {
    gap: 2,
    minHeight: 36,
    minWidth: touch,
    maxWidth: '44%',
    justifyContent: 'flex-end',
    paddingHorizontal: 8,
  },
  rowRelative: { position: 'relative' },
  rowFrameBase: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 1,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  rowFrameInset: { marginHorizontal: 8, borderRadius: corners.field },
  rowFrameCompact: { marginHorizontal: 4, borderRadius: corners.inset },
  rowFrameSecondary: { paddingEnd: 2 },
  rowFrameSelected: { borderWidth: StyleSheet.hairlineWidth },
  rowPressBase: { flex: 1, gap: 10, borderCurve: 'continuous' },
  rowPressRadiusInset: { borderRadius: corners.field },
  rowPressRadiusCompact: { borderRadius: corners.inset },
  rowPressTop: { alignItems: 'flex-start' },
  rowPressCenter: { alignItems: 'center' },
  rowLeadingTop: { marginTop: 1 },
  rowIconTop: { marginTop: 2 },
  rowCol: { flex: 1, gap: 3 },
  rowMeta: { gap: 5 },
  rowMetaIcon: { opacity: 0.75 },
  rowTitleBase: { flex: 1, fontSize: 15, lineHeight: 22 },
  rowTitleBold: { fontWeight: '600' },
  rowTitleMed: { fontWeight: '500' },
  rowPreviewBase: { fontSize: 13.5, lineHeight: 20 },
  rowRightDir: { maxWidth: '42%', alignItems: 'flex-end', justifyContent: 'center' },
  rowRightDefault: { maxWidth: '36%', alignItems: 'flex-end', justifyContent: 'center' },
  rowRightTop: { paddingTop: 3 },
  rowChevron: { opacity: 0.48 },
  rowChevronTop: { marginTop: 3 },
  rowDivider: { position: 'absolute', height: StyleSheet.hairlineWidth, bottom: 0 },
  emptyBox: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 400,
    paddingVertical: 44,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyIcon: {
    width: 60,
    height: 60,
    borderRadius: corners.card,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 6,
  },
})

const paletteTxtColorCache = new WeakMap<typeof light, { text: { color: string }; muted: { color: string } }>()
function paletteTxtColors(c: typeof light) {
  let cached = paletteTxtColorCache.get(c)
  if (!cached) {
    cached = { text: { color: c.text }, muted: { color: c.muted } }
    paletteTxtColorCache.set(c, cached)
  }
  return cached
}

export function Txt({
  kind = 'body',
  style,
  ...rest
}: TextProps & { kind?: 'headline' | 'title' | 'body' | 'label' | 'meta' | 'mono' }) {
  const { c } = useKit()
  const title = kind === 'headline' || kind === 'title'
  const colors = paletteTxtColors(c)
  return (
    <Text
      textBreakStrategy={title ? 'balanced' : undefined}
      lineBreakStrategyIOS={title ? 'standard' : undefined}
      {...rest}
      style={[styles[kind], androidFontFix, kind === 'meta' ? colors.muted : colors.text, style]}
    />
  )
}
// Kivio website/assets/kivio-mark.svg, viewBox 0 0 100 100.
const markPath =
  'M58.95 24.69L55.38 25.45L52.2 26.58L49.0 28.25L46.31 30.16L44.12 32.05L40.08 36.14L31.11 45.61L30.9 45.92L30.96 46.28L32.43 48.05L33.7 48.95L35.33 49.41L37.1 49.14L37.99 48.7L39.05 47.86L44.2 42.7L47.29 40.1L48.96 39.06L50.82 38.22L52.45 37.69L54.27 37.34L56.17 37.26L58.07 37.36L61.26 38.21L64.65 39.95L68.04 42.54L73.43 47.46L76.15 49.62L78.69 51.13L81.22 52.12L82.75 52.47L85.46 52.73L97.65 52.72L98.0 52.58L97.92 52.25L88.95 41.16L83.91 35.35L80.56 31.91L77.41 29.37L75.27 27.98L73.14 26.87L71.02 26.01L68.33 25.2L64.31 24.57L61.87 24.51ZM2.04 46.95L1.94 47.15L2.1 47.45L11.18 59.8L15.38 65.09L18.44 68.27L21.12 70.49L24.78 72.78L28.59 74.37L32.07 75.2L35.84 75.49L39.32 75.19L43.13 74.16L46.83 72.44L49.74 70.48L52.09 68.49L54.91 65.61L62.42 57.4L66.44 53.0L67.04 52.13L65.93 50.62L64.45 49.39L62.95 48.94L61.35 49.04L60.39 49.4L59.43 50.07L52.2 57.49L50.18 59.27L48.27 60.6L45.88 61.76L43.35 62.43L40.99 62.62L38.87 62.45L36.94 61.95L35.41 61.33L32.21 59.4L29.55 57.16L22.92 50.78L21.05 49.4L18.76 48.15L16.57 47.39L13.82 46.93Z'
export const Logo = memo(function Logo({ size = 28 }: { size?: number }) {
  const { c } = useKit()
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" accessible={false} style={{ flexShrink: 0 }}>
      <Path d={markPath} fill={c.text} />
    </Svg>
  )
})
export const Avatar = memo(function Avatar({ id, size = 36, color }: { id: string; size?: number; color?: string }) {
  const { dark } = useKit()
  const shape = Object.hasOwn(momo, id) ? momo[id] : momo.seahorse
  const raw = color && /^#[a-f0-9]{6}$/i.test(color) ? color : shape.defaultColor
  const { ink } = botTint(raw, id, dark)
  const veryLight =
    [1, 3, 5].reduce(
      (l, pos, index) => l + [0.2126, 0.7152, 0.0722][index] * parseInt(ink.slice(pos, pos + 2), 16),
      0,
    ) >
    0.72 * 255
  return (
    <Svg width={size} height={size} viewBox="16 16 208 208" accessible={false} style={{ flexShrink: 0 }}>
      <Path
        d={shape.bodyD}
        fill={ink}
        stroke={veryLight ? '#c4cbd6' : undefined}
        strokeWidth={veryLight ? 4 : 0}
      />
      {shape.eyes.map((eye, i) => (
        <Path key={i} d={eye} fill={veryLight ? '#1e293b' : '#f7f4ee'} />
      ))}
    </Svg>
  )
})

// T3 projectIcon.ts 14% micro-tint monogram or geometric circular badge (fades to 42% when settled).
export const ProjectBadge = memo(function ProjectBadge({
  name,
  size = 20,
  round = false,
  faded = false,
  icon: Icon,
  tintColor,
  tintBg,
}: {
  name: string
  size?: number
  round?: boolean
  faded?: boolean
  icon?: LucideIcon
  tintColor?: string
  tintBg?: string
}) {
  const { dark } = useKit()
  const tint = projectTint(name, dark)
  const fg = tintColor ?? tint.fg
  const bg = tintBg ?? tint.bg
  return (
    <View
      style={[
        styles.centered,
        {
          width: size,
          height: size,
          flexShrink: 0,
          borderRadius: round ? size / 2 : Math.round(size * 0.275),
          borderCurve: 'continuous',
          backgroundColor: bg,
          opacity: faded ? 0.42 : 1,
        },
      ]}
    >
      {Icon ? (
        <Icon size={Math.round(size * 0.64)} color={fg} strokeWidth={1.85} />
      ) : (
        <Text
          allowFontScaling={false}
          style={{
            fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
            fontSize: Math.round(size * 0.58),
            lineHeight: size,
            fontWeight: '600',
            color: fg,
            textAlign: 'center',
            includeFontPadding: false,
          }}
        >
          {tint.letter}
        </Text>
      )}
    </View>
  )
})

// Single-layer clean container (zero nested boxitis).
export function SurfaceCard({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { c } = useKit()
  return (
    <View
      style={[
        kitStyles.surfaceCard,
        { backgroundColor: c.card, borderColor: c.border },
        style,
      ]}
    >
      {children}
    </View>
  )
}

// Quiet top-bar filter chip ("全部电脑 ▾", "2 台在线 ▾").
export const FilterPill = memo(function FilterPill({
  label,
  accessibilityLabel,
  expanded,
  anchorRef,
  icon: Icon,
  active,
  chevron = true,
  maxWidth,
  slide,
  onPress,
}: {
  label: string
  accessibilityLabel?: string
  expanded?: boolean
  anchorRef?: RefObject<ElementRef<typeof View> | null>
  icon?: LucideIcon
  active?: boolean
  chevron?: boolean
  maxWidth?: number
  slide?: Pick<PressableProps, 'delayLongPress' | 'onLongPress' | 'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel'>
  onPress: () => void
}) {
  const { c, feedback, reduceMotion } = useKit()
  const { width } = useWindowMetrics()
  const textMax = maxWidth ?? (width < 380 ? 104 : 128)
  const press = usePress(() => {
    feedback('select')
    onPress()
  })
  const springPress = useScalePress(reduceMotion, 0.97)
  const fg = active ? c.accent : c.secondary
  return (
    <Animated.View
      ref={anchorRef}
      collapsable={anchorRef ? false : undefined}
      style={[kitStyles.filterPillWrap, { transform: [{ scale: springPress.scale }] }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityValue={accessibilityLabel ? { text: label } : undefined}
        accessibilityState={{ selected: active, expanded }}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        android_ripple={androidRipple(c.hover)}
        {...press}
        {...slide}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          kitStyles.filterPillBase,
          {
            backgroundColor: active ? c.soft : pressed && Platform.OS !== 'android' ? c.hover : c.surface,
            borderColor: active ? c.softLine : c.border,
          },
        ]}
      >
        {Icon && <Icon size={13} color={fg} strokeWidth={1.75} />}
        <Txt kind="meta" numberOfLines={1} style={{ color: fg, fontWeight: '500', maxWidth: textMax }}>
          {label}
        </Txt>
        {chevron && <ChevronDown size={12} color={fg} strokeWidth={1.75} style={expanded ? { transform: [{ rotate: '180deg' }] } : undefined} />}
      </Pressable>
    </Animated.View>
  )
})

type Action = { label: string; onPress: () => void; disabled?: boolean; busy?: boolean }
export function Button({
  label,
  onPress,
  disabled,
  busy,
  selected,
  variant = 'primary',
  expanded,
  icon: Icon,
}: Action & {
  selected?: boolean
  expanded?: boolean
  variant?: 'primary' | 'secondary' | 'danger' | 'plain'
  icon?: LucideIcon
}) {
  const { c, reduceMotion } = useKit()
  const press = usePress(onPress)
  const springPress = useScalePress(
    reduceMotion,
    variant === 'plain' ? 0.985 : 0.968,
    Boolean(disabled || busy),
  )
  const progress = useDelayed(!!busy)
  const outline = selected === false && !disabled
  const framed = !outline && !disabled && variant === 'secondary'
  const fg = disabled
    ? c.muted
    : variant === 'primary'
      ? c.onProminent
      : variant === 'danger'
        ? c.danger
        : variant === 'plain'
          ? c.accent
          : c.text
  const bg = disabled
    ? c.hover
    : variant === 'primary'
      ? c.prominent
      : variant === 'danger'
        ? c.dangerSoft
        : variant === 'plain'
          ? 'transparent'
          : selected === false
            ? c.card
            : c.surface
  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }], borderRadius: corners.field, overflow: 'hidden' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: disabled || busy, busy, selected, expanded }}
        android_ripple={disabled || busy ? undefined : androidRipple(variant === 'primary' ? c.highlight : c.hover)}
        disabled={disabled || busy}
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          styles.centered,
          {
            minHeight: touch,
            minWidth: touch,
            maxWidth: '100%',
            paddingHorizontal: variant === 'plain' ? 12 : 18,
            paddingVertical: 10,
            backgroundColor: pressed && variant === 'plain' ? c.surface : bg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: outline ? c.strong : framed ? c.border : 'transparent',
            borderRadius: corners.field,
            borderCurve: 'continuous',
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        {Icon &&
          (progress ? (
            <ActivityIndicator size="small" color={fg} />
          ) : (
            <Icon size={17} color={fg} strokeWidth={1.75} />
          ))}
        {!Icon && progress && <ActivityIndicator style={{ position: 'absolute' }} color={fg} />}
        <Txt
          kind="label"
          style={{
            color: fg,
            textAlign: 'center',
            flexShrink: 1,
            fontWeight: variant === 'primary' ? '600' : '500',
            opacity: progress && !Icon ? 0 : 1,
          }}
        >
          {label}
        </Txt>
      </Pressable>
    </Animated.View>
  )
}
function CompactIconButton({
  icon: Icon,
  label,
  onPress,
  disabled,
  busy,
  color,
  size = 20,
}: Action & { icon: LucideIcon; color?: string; size?: number }) {
  const { c, reduceMotion } = useKit()
  const press = usePress(onPress)
  const progress = useDelayed(!!busy)
  const hit = 32
  const inner = 30
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      hitSlop={Platform.OS === 'android' ? 8 : 6}
      android_ripple={disabled || busy ? undefined : androidRipple(c.hover, true, Math.round(hit / 2))}
      disabled={disabled || busy}
      {...press}
      style={({ pressed }) => [
        styles.centered,
        {
          width: hit,
          height: hit,
          borderRadius: hit / 2,
          backgroundColor: pressed ? c.hover : 'transparent',
          transform: pressed && !reduceMotion ? [{ scale: 0.94 }] : undefined,
        },
      ]}
    >
      {progress ? (
        <ActivityIndicator color={c.accent} />
      ) : (
        <View style={[styles.centered, { width: inner, height: inner, borderRadius: inner / 2 }]}>
          <Icon color={disabled ? c.muted : color || c.text} strokeWidth={1.75} size={size} />
        </View>
      )}
    </Pressable>
  )
}

function AnimatedIconButton({
  icon: Icon,
  label,
  onPress,
  disabled,
  busy,
  color,
  fill,
  size = 20,
  compact = false,
}: Action & { icon: LucideIcon; color?: string; fill?: string; size?: number; compact?: boolean }) {
  const { c, reduceMotion } = useKit()
  const press = usePress(onPress)
  const springPress = useScalePress(reduceMotion, fill ? 0.95 : 0.96, Boolean(disabled || busy))
  const progress = useDelayed(!!busy)
  const hit = compact ? 32 : touch
  const inner = compact ? 30 : fill ? 34 : 36
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      hitSlop={compact ? (Platform.OS === 'android' ? 8 : 6) : undefined}
      android_ripple={disabled || busy ? undefined : androidRipple(c.hover, true, Math.round(hit / 2))}
      disabled={disabled || busy}
      {...press}
      onPressIn={() => {
        press.onPressIn?.()
        springPress.onPressIn()
      }}
      onPressOut={springPress.onPressOut}
      style={({ pressed }) => [
        styles.centered,
        {
          width: hit,
          height: hit,
          borderRadius: hit / 2,
          backgroundColor: pressed && !fill ? c.hover : 'transparent',
        },
      ]}
    >
      {progress ? (
        <ActivityIndicator color={c.accent} />
      ) : (
        <Animated.View
          style={[
            styles.centered,
            {
              width: inner,
              height: inner,
              borderRadius: inner / 2,
              backgroundColor: disabled && fill ? c.hover : fill,
              transform: [{ scale: springPress.scale }],
            },
          ]}
        >
          <Icon color={disabled ? c.muted : color || c.text} strokeWidth={fill ? 2.1 : 1.75} size={size} />
        </Animated.View>
      )}
    </Pressable>
  )
}

export function IconButton(
  props: Action & { icon: LucideIcon; color?: string; fill?: string; size?: number; compact?: boolean },
) {
  if (props.compact && !props.fill) {
    return <CompactIconButton {...props} />
  }
  return <AnimatedIconButton {...props} />
}

// Split-view root detail panes suppress redundant Back chevrons next to the persistent sidebar.
export const DetailAtRoot = createContext(false)

export const READING_MAX_WIDTH = 720

export type LayoutMetrics = {
  gap: number
  rail: number
  sidebar: number
  wide: boolean
  canSplit: boolean
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  detailWidth: number
}

const defaultLayoutMetrics: LayoutMetrics = {
  gap: 0,
  rail: 0,
  sidebar: 0,
  wide: false,
  canSplit: false,
  sidebarCollapsed: false,
  toggleSidebar: () => {},
  detailWidth: 0,
}

export const LayoutMetricsContext = createContext<LayoutMetrics>(defaultLayoutMetrics)

export function useLayoutMetrics(): LayoutMetrics {
  const ctx = useContext(LayoutMetricsContext)
  const { width } = useWindowMetrics()
  return useMemo(
    () => (ctx.detailWidth > 0 ? ctx : { ...ctx, detailWidth: width }),
    [ctx, width],
  )
}

/** Extra horizontal inset beyond `basePad` to center reading panes at READING_MAX_WIDTH on tablets. */
export function useReadingExtraPad(maxWidth = READING_MAX_WIDTH, basePad = 20): number {
  const { detailWidth } = useLayoutMetrics()
  const target = maxWidth + basePad * 2
  return detailWidth > target ? Math.floor((detailWidth - target) / 2) : 0
}

export function HeaderActionPill({ children }: { children: ReactNode }) {
  const { c, dark } = useKit()
  return (
    <View
      style={[
        kitStyles.headerActionPill,
        {
          backgroundColor: dark ? c.surface : c.card,
          borderColor: c.border,
          boxShadow: dark ? undefined : `0 1px 3px ${c.shadow}`,
        },
      ]}
    >
      {children}
    </View>
  )
}

// Choreography rule ("One entrance per container"): children inside a Sheet skip redundant nested entrances.
export const InsideSheet = createContext(false)

export type HeaderSearchConfig = {
  value: string | null
  onChange: (value: string | null) => void
  placeholder: string
  autoFocus?: boolean
  onSubmit?: () => void
}

function SearchClearBadge({
  visible,
  label,
  onClear,
}: {
  visible: boolean
  label: string
  onClear: () => void
}) {
  const { c, feedback } = useKit()
  if (!visible) return null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={10}
      onPress={() => {
        feedback('select')
        onClear()
      }}
      style={({ pressed }) => [
        styles.centered,
        {
          width: 19,
          height: 19,
          borderRadius: corners.pill,
          backgroundColor: pressed ? c.secondary : c.muted,
          opacity: pressed ? 0.9 : 0.72,
          marginHorizontal: 6,
        },
      ]}
    >
      <X size={11.5} strokeWidth={2.4} color={c.bg} />
    </Pressable>
  )
}

function InlineHeaderSearch({
  value,
  onChange,
  placeholder,
  autoFocus = true,
  onSubmit,
  topInset,
  detail,
}: {
  value: string
  onChange: (value: string | null) => void
  placeholder: string
  autoFocus?: boolean
  onSubmit?: () => void
  topInset: number
  detail: boolean
}) {
  const { c, dark, t, feedback, reduceMotion } = useKit()
  const atRoot = useContext(ListAtRoot)
  const reserveSwipe = useContext(ReservePaneSwipe)
  const [focused, setFocused] = useState(false)
  const inputRef = useRef<ElementRef<typeof TextInput>>(null)
  const [enter] = useState(() => new Animated.Value(reduceMotion ? 1 : 0))

  useEffect(() => {
    if (reduceMotion) {
      enter.setValue(1)
      return
    }
    Animated.timing(enter, {
      toValue: 1,
      duration: 160,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [reduceMotion, enter])

  const close = useCallback(() => {
    feedback('select')
    Keyboard.dismiss()
    onChange(null)
  }, [feedback, onChange])

  const searchFocused = useScreenFocused(atRoot)
  useEffect(() => {
    if (!atRoot || !searchFocused) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => back.remove()
  }, [atRoot, searchFocused, close])

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 16,
        paddingRight: 12,
        minHeight: topInset + (detail ? 54 : 58),
        paddingTop: topInset + 6,
        paddingBottom: 6,
        backgroundColor: c.bg,
        borderBottomWidth: detail ? StyleSheet.hairlineWidth : 0,
        borderColor: c.border,
      }}
    >
      <Animated.View
        style={{
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          opacity: enter,
          transform: [
            {
              translateX: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
          ],
        }}
      >
        <View
          style={[
            styles.row,
            {
              flex: 1,
              height: 38,
              paddingLeft: 11,
              paddingRight: 3,
              borderRadius: corners.inset,
              borderCurve: 'continuous',
              backgroundColor: focused ? c.card : c.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: focused ? c.softLine : c.border,
            },
          ]}
        >
          <Search color={focused ? c.accent : c.muted} size={16} strokeWidth={1.85} />
          <TextInput
            ref={inputRef}
            onTouchStart={reserveSwipe}
            autoFocus={autoFocus}
            value={value}
            onChangeText={onChange}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSubmitEditing={() => {
              if (onSubmit) onSubmit()
              else Keyboard.dismiss()
            }}
            cursorColor={c.accent}
            selectionColor={c.accent}
            underlineColorAndroid="transparent"
            accessibilityLabel={placeholder}
            placeholder={placeholder}
            placeholderTextColor={c.muted}
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="never"
            keyboardAppearance={dark ? 'dark' : 'light'}
            returnKeyType="search"
            style={[
              styles.body,
              {
                color: c.text,
                flex: 1,
                fontSize: 15,
                lineHeight: 20,
                height: 36,
                paddingVertical: 0,
              },
            ]}
          />
          <SearchClearBadge
            visible={!!value}
            label={t('清空搜索', 'Clear search')}
            onClear={() => {
              onChange('')
              inputRef.current?.focus()
            }}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('取消搜索', 'Cancel search')}
          hitSlop={6}
          onPress={close}
          style={({ pressed }) => [
            styles.centered,
            {
              minHeight: 38,
              paddingHorizontal: 6,
              opacity: pressed ? 0.55 : 1,
            },
          ]}
        >
          <Txt
            kind="label"
            style={{
              fontSize: 15,
              lineHeight: 20,
              fontWeight: '500',
              color: c.accent,
            }}
          >
            {t('取消', 'Cancel')}
          </Txt>
        </Pressable>
      </Animated.View>
    </View>
  )
}

function HeaderBackButton({ onBack }: { onBack: () => void }) {
  const { t, c, dark, reduceMotion } = useKit()
  const backSpring = useScalePress(reduceMotion, 0.95)
  const pillColor = {
    backgroundColor: dark ? c.surface : c.card,
    borderColor: c.border,
    boxShadow: dark ? undefined : `0 1px 3px ${c.shadow}`,
  }
  return (
    <Animated.View style={[kitStyles.headerLeading, { transform: [{ scale: backSpring.scale }] }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('返回', 'Back')}
        hitSlop={6}
        onPressIn={backSpring.onPressIn}
        onPressOut={backSpring.onPressOut}
        onPress={onBack}
        style={({ pressed }) => [
          styles.centered,
          kitStyles.headerPillBtn,
          pillColor,
          pressed && { backgroundColor: c.hover },
        ]}
      >
        {I18nManager.isRTL ? (
          <ChevronRight size={19} strokeWidth={2} color={c.text} />
        ) : (
          <ChevronLeft size={19} strokeWidth={2} color={c.text} style={{ marginRight: 1 }} />
        )}
      </Pressable>
    </Animated.View>
  )
}

function HeaderSidebarButton() {
  const { t, c, dark, reduceMotion } = useKit()
  const layout = useLayoutMetrics()
  const sidebarSpring = useScalePress(reduceMotion, 0.95)
  if (!layout.canSplit) return null
  const pillColor = {
    backgroundColor: dark ? c.surface : c.card,
    borderColor: c.border,
    boxShadow: dark ? undefined : `0 1px 3px ${c.shadow}`,
  }
  return (
    <Animated.View style={[kitStyles.headerLeading, { transform: [{ scale: sidebarSpring.scale }] }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          layout.sidebarCollapsed
            ? t('展开侧边栏', 'Show sidebar')
            : t('收起侧边栏', 'Hide sidebar')
        }
        hitSlop={6}
        onPressIn={sidebarSpring.onPressIn}
        onPressOut={sidebarSpring.onPressOut}
        onPress={layout.toggleSidebar}
        style={({ pressed }) => [
          styles.centered,
          kitStyles.headerPillBtn,
          pillColor,
          pressed && { backgroundColor: c.hover },
        ]}
      >
        {layout.sidebarCollapsed ? (
          <PanelLeftOpen size={17} strokeWidth={1.85} color={c.secondary} />
        ) : (
          <PanelLeftClose size={17} strokeWidth={1.85} color={c.secondary} />
        )}
      </Pressable>
    </Animated.View>
  )
}

export function Header({
  title,
  subtitle,
  subtitleDot,
  subtitleEllipsizeMode,
  onBack,
  right,
  left,
  leading,
  onTitle,
  compact,
  borderless,
  noTopInset,
  search,
}: {
  title: string
  subtitle?: string
  subtitleDot?: string
  subtitleEllipsizeMode?: TextProps['ellipsizeMode']
  onBack?: () => void
  right?: ReactNode
  left?: ReactNode
  leading?: ReactNode
  onTitle?: () => void
  compact?: boolean
  borderless?: boolean
  noTopInset?: boolean
  search?: HeaderSearchConfig
}) {
  const { c } = useKit()
  const { fontScale } = useWindowMetrics()
  const insets = useSafeAreaInsets()
  const inSheet = useContext(InsideSheet)
  const topInset = inSheet || noTopInset ? 0 : insets.top
  const splitRoot = useContext(DetailAtRoot)
  const showBack = !!onBack && !splitRoot
  const showSidebarToggle = !!onBack && splitRoot
  const titlePress = usePress(onTitle)
  const detail = !!onBack || compact
  if (search && search.value !== null) {
    return (
      <InlineHeaderSearch
        value={search.value}
        onChange={search.onChange}
        placeholder={search.placeholder}
        autoFocus={search.autoFocus}
        onSubmit={search.onSubmit}
        topInset={topInset}
        detail={!!detail}
      />
    )
  }
  const content = (
    <View style={kitStyles.headerContent}>
      {leading && <View style={kitStyles.headerLeading}>{leading}</View>}
      <View style={kitStyles.headerTitleCol}>
        <View style={kitStyles.headerTitleRow}>
          <Txt
            accessibilityRole="header"
            kind={detail ? 'title' : 'headline'}
            style={[kitStyles.shrink1, detail && kitStyles.headerTitleDetail]}
            numberOfLines={fontScale > 1.3 && !subtitle ? 2 : 1}
          >
            {title}
          </Txt>
          {!!onTitle && <ChevronRight size={14} strokeWidth={2} color={c.muted} style={forward} />}
        </View>
        {!!subtitle && (
          <View style={kitStyles.headerSubRow}>
            {!!subtitleDot && (
              <View style={[kitStyles.headerSubDot, { backgroundColor: subtitleDot }]} />
            )}
            <Txt
              kind="meta"
              numberOfLines={1}
              ellipsizeMode={subtitleEllipsizeMode}
              style={kitStyles.headerSubTxt}
            >
              {subtitle}
            </Txt>
          </View>
        )}
      </View>
    </View>
  )
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: detail ? 10 : 6,
        paddingLeft: showBack || showSidebarToggle ? 12 : 20,
        paddingRight: detail ? 12 : 10,
        minHeight: topInset + (detail ? 54 : 58),
        paddingTop: topInset + 6,
        paddingBottom: 6,
        backgroundColor: c.bg,
        borderBottomWidth: detail && !borderless ? StyleSheet.hairlineWidth : 0,
        borderColor: c.border,
      }}
    >
      {showBack && <HeaderBackButton onBack={onBack} />}
      {showSidebarToggle && <HeaderSidebarButton />}
      {left}
      {onTitle ? (
        <Pressable
          accessibilityRole="button"
          {...titlePress}
          style={({ pressed }) => [kitStyles.headerTitlePress, pressed && { opacity: 0.65 }]}
        >
          {content}
        </Pressable>
      ) : (
        <View style={kitStyles.flex1}>{content}</View>
      )}
      {right}
    </View>
  )
}

function SectionChevron({ open, reduceMotion, color }: { open: boolean; reduceMotion: boolean; color: string }) {
  const chevronRotation = useRotation(
    open,
    reduceMotion,
    I18nManager.isRTL ? '90deg' : '-90deg',
    '0deg',
  )
  return (
    <Animated.View style={chevronRotation}>
      <ChevronDown size={13} strokeWidth={1.75} color={color} />
    </Animated.View>
  )
}

export const Section = memo(function Section({
  title,
  count,
  action,
  highlight,
  collapsed,
  onToggle,
}: {
  title: string
  count?: number
  action?: Action & { compactIcon?: LucideIcon }
  highlight?: boolean
  collapsed?: boolean
  onToggle?: () => void
}) {
  const { c, feedback, reduceMotion } = useKit()
  const { fontScale, width } = useWindowMetrics()
  const pane = useContext(ListPaneWidth)
  const compact = (pane ?? width) / fontScale < 300
  const more = usePress(action?.onPress)
  const togglePress = usePress(
    onToggle
      ? () => {
          feedback('select')
          onToggle()
        }
      : undefined,
  )
  const heading = (
    <View
      accessible
      accessibilityRole={onToggle ? 'button' : 'header'}
      accessibilityState={onToggle ? { expanded: !collapsed } : undefined}
      style={[styles.row, kitStyles.sectionHeading]}
    >
      <Txt
        kind="meta"
        style={[kitStyles.sectionTitle, { color: highlight ? c.warning : c.muted }]}
      >
        {title}
      </Txt>
      {count !== undefined && (
        <Txt
          kind="meta"
          style={[
            kitStyles.sectionCount,
            { color: highlight ? c.warning : c.muted, opacity: highlight ? 0.95 : 0.78 },
          ]}
        >
          {count}
        </Txt>
      )}
      {onToggle && <SectionChevron open={!collapsed} reduceMotion={reduceMotion} color={c.muted} />}
    </View>
  )
  return (
    <View style={[styles.row, kitStyles.sectionBar]}>
      {onToggle ? (
        <Pressable {...togglePress} style={({ pressed }) => [kitStyles.flex1, pressed && { opacity: 0.6 }]}>
          {heading}
        </Pressable>
      ) : (
        heading
      )}
      {action &&
        (compact && action.compactIcon ? (
          <IconButton
            label={action.label}
            icon={action.compactIcon}
            onPress={action.onPress}
            color={c.muted}
          />
        ) : (
          <Pressable
            {...more}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            disabled={action.disabled || action.busy}
            style={({ pressed }) => [
              styles.row,
              kitStyles.sectionAction,
              pressed && { opacity: 0.55 },
            ]}
          >
            <Txt kind="meta" style={kitStyles.shrink1}>
              {action.label}
            </Txt>
            <ChevronRight color={c.muted} size={14} strokeWidth={1.75} style={forward} />
          </Pressable>
        ))}
    </View>
  )
})

// A split view can have a compact list beside a roomy conversation.
export const ListPaneWidth = createContext<number | null>(null)
export const ListAtRoot = createContext(true)
export const SheetPresence = createContext<(delta: 1 | -1) => void>(() => {})

export const Row = memo(function Row({
  title,
  titleLines = 1,
  context,
  preview,
  previewLines = 2,
  directory,
  metaIcon: MetaIcon,
  subtitle,
  icon: Icon,
  iconColor,
  chevron,
  onPress,
  onLongPress,
  onIntent,
  right,
  leading,
  leadingWidth,
  secondary,
  disabled,
  selected,
  accessibilityLabel,
  unread,
  full,
  inset = true,
  hideBorder = false,
}: {
  title: string
  titleLines?: number
  context?: string
  preview?: string
  previewLines?: number
  /** Directory results open in full. Keep their source and any action ahead of the excerpt. */
  directory?: DirectoryKind
  metaIcon?: LucideIcon
  subtitle?: string
  icon?: LucideIcon
  iconColor?: string
  chevron?: boolean
  onPress?: () => void
  onLongPress?: () => void
  onIntent?: () => void
  right?: ReactNode
  leading?: ReactNode
  /** Pixel width of `leading` so the hairline divider aligns cleanly with the title column. */
  leadingWidth?: number
  secondary?: ReactNode
  disabled?: boolean
  selected?: boolean
  accessibilityLabel?: string
  unread?: boolean
  full?: boolean
  /** Set false when already placed inside a 20px-padded card or container. */
  inset?: boolean
  hideBorder?: boolean
}) {
  const { c } = useKit()
  const { fontScale, width } = useWindowMetrics()
  const press = usePress(onPress, onIntent)
  const pane = useContext(ListPaneWidth) ?? width
  const padH = inset ? 20 : 14
  const outerInset = inset ? 8 : 4
  const innerPadH = padH - outerInset
  const dividerStart = leading
    ? padH + (leadingWidth ?? 24) + 10
    : Icon
      ? padH + 19 + 10
      : padH
  const available = pane - (secondary ? touch + 8 : padH) - dividerStart
  const { stacked, actionFirst, bounded, unlimited, compactPreview } = rowLayout(
    directory,
    available,
    fontScale,
    pane < 350 && !!secondary,
    !!full,
  )
  const detail = !!(subtitle || context || preview)
  const topAlign = !!(directory || detail)
  const meta = subtitle && context ? `${subtitle} · ${context}` : subtitle || context || ''
  const metadata = !!meta && (
    <View style={[styles.row, kitStyles.rowMeta]}>
      {MetaIcon && <MetaIcon size={13} color={c.muted} strokeWidth={1.75} style={kitStyles.rowMetaIcon} />}
      <Txt
        kind="meta"
        numberOfLines={bounded ? 1 : unlimited || context ? undefined : 2}
        ellipsizeMode={bounded ? 'middle' : 'tail'}
        style={kitStyles.shrink1}
      >
        {meta}
      </Txt>
    </View>
  )
  const pressPadStyle = {
    minHeight: detail ? 60 : touch,
    paddingStart: innerPadH,
    paddingEnd: secondary ? 0 : innerPadH,
    paddingVertical: directory ? 10 : detail ? 11 : 9,
  }
  return (
    <View style={kitStyles.rowRelative}>
      <View
        style={[
          kitStyles.rowFrameBase,
          inset ? kitStyles.rowFrameInset : kitStyles.rowFrameCompact,
          secondary ? kitStyles.rowFrameSecondary : undefined,
          selected ? [kitStyles.rowFrameSelected, { backgroundColor: c.soft, borderColor: c.softLine }] : undefined,
        ]}
      >
        <Pressable
          accessible
          accessibilityLabel={accessibilityLabel}
          accessibilityRole={onPress ? 'button' : undefined}
          accessibilityState={{ disabled, selected }}
          android_ripple={disabled || (!onPress && !onLongPress) ? undefined : androidRipple(c.hover)}
          disabled={disabled || (!onPress && !onLongPress)}
          delayLongPress={360}
          onLongPress={onLongPress}
          {...press}
          style={({ pressed }) => [
            styles.row,
            kitStyles.rowPressBase,
            inset ? kitStyles.rowPressRadiusInset : kitStyles.rowPressRadiusCompact,
            topAlign ? kitStyles.rowPressTop : kitStyles.rowPressCenter,
            pressPadStyle,
            pressed && Platform.OS !== 'android'
              ? { backgroundColor: selected ? c.softDeep : c.hover }
              : undefined,
          ]}
        >
        {leading ? (
          <View style={topAlign ? kitStyles.rowLeadingTop : undefined}>{leading}</View>
        ) : (
          Icon && (
            <Icon
              size={19}
              color={iconColor || (selected ? c.accent : c.muted)}
              strokeWidth={1.75}
              style={topAlign ? kitStyles.rowIconTop : undefined}
            />
          )
        )}
        <View style={kitStyles.rowCol}>
          {actionFirst && right}
          <View style={[styles.row, topAlign ? kitStyles.rowPressTop : kitStyles.rowPressCenter]}>
            <Txt
              numberOfLines={unlimited ? undefined : titleLines}
              style={[
                kitStyles.rowTitleBase,
                selected || unread || directory === 'attention' ? kitStyles.rowTitleBold : kitStyles.rowTitleMed,
                disabled ? { color: c.muted } : undefined,
              ]}
            >
              {title}
            </Txt>
            {!stacked && !!right && (
              <View
                style={[
                  directory ? kitStyles.rowRightDir : kitStyles.rowRightDefault,
                  topAlign ? kitStyles.rowRightTop : undefined,
                ]}
              >
                {right}
              </View>
            )}
          </View>
          {!!directory && metadata}
          {!!preview && (
            <Txt
              numberOfLines={compactPreview ? 1 : unlimited ? undefined : previewLines}
              style={[kitStyles.rowPreviewBase, { color: c.secondary }]}
            >
              {preview}
            </Txt>
          )}
          {!directory && metadata}
          {stacked && !actionFirst && (!bounded || !meta) && right}
        </View>
        {(chevron ?? (!right && !secondary)) && onPress && (
          <ChevronRight
            size={15}
            strokeWidth={1.75}
            color={c.muted}
            style={[forward, kitStyles.rowChevron, topAlign && kitStyles.rowChevronTop]}
          />
        )}
        </Pressable>
        {secondary}
      </View>
      {!hideBorder && !selected && (
        <View
          pointerEvents="none"
          style={[
            kitStyles.rowDivider,
            { backgroundColor: c.border, start: dividerStart, end: padH },
          ]}
        />
      )}
    </View>
  )
})
export function Field({ label, style, fillHeight, ...props }: TextInputProps & { label?: string; fillHeight?:boolean }) {
  const { c, dark, reduceMotion } = useKit()
  // Android may reset TextInput's horizontal padding on focus or a text update.
  // Keep spacing and focus treatment on the stable container for all fields.
  const [ring] = useState(() => new Animated.Value(0))
  useEffect(() => () => ring.stopAnimation(), [ring])
  const focus = (yes: boolean) => {
    if (reduceMotion) return ring.setValue(yes ? 1 : 0)
    Animated.timing(ring, {
      toValue: yes ? 1 : 0,
      duration: yes ? 125 : 160,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }
  const input = useRef<ElementRef<typeof TextInput>>(null)
  return (
    <View style={{ gap: 7, flex:fillHeight?1:undefined }}>
      {!!label && <Txt kind="label">{label}</Txt>}
      <Pressable
        accessible={false}
        onPress={() => input.current?.focus()}
        disabled={props.editable === false}
        stationary
        style={{
          flex:fillHeight?1:undefined,
          paddingHorizontal: 14,
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: corners.field,
          borderCurve: 'continuous',
        }}
      >
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: -1,
            right: -1,
            bottom: -1,
            left: -1,
            borderRadius: corners.field,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: c.accent,
            backgroundColor: c.card,
            boxShadow: `0 0 0 3px ${c.soft}`,
            opacity: ring,
          }}
        />
        <TextInput
          {...props}
          accessibilityLabel={props.accessibilityLabel || label || props.placeholder}
          placeholderTextColor={c.muted}
          cursorColor={c.accent}
          selectionColor={c.accent}
          underlineColorAndroid="transparent"
          keyboardAppearance={dark ? 'dark' : 'light'}
          onFocus={(e) => {
            focus(true)
            props.onFocus?.(e)
          }}
          onBlur={(e) => {
            focus(false)
            props.onBlur?.(e)
          }}
          ref={input}
          style={[
            styles.body,
            {
              color: c.text,
              flex:fillHeight?1:undefined,
              minHeight: fillHeight?0:touch - 2,
              paddingHorizontal: 0,
              paddingVertical: 11,
              backgroundColor: 'transparent',
            },
            style,
          ]}
        />
      </Pressable>
    </View>
  )
}
export function Toggle({
  value,
  onValueChange,
  accessibilityLabel,
  accessibilityHint,
  hitSlop,
  disabled,
  testID,
}: SwitchProps) {
  const reserveSwipe = useContext(ReservePaneSwipe)
  const { c, feedback, reduceMotion } = useKit()
  const on = !!value
  const blocked = !!disabled || !onValueChange
  const [slide] = useState(() => new Animated.Value(on ? 1 : 0))
  const [pressure] = useState(() => new Animated.Value(0))
  const origin = useRef<{ x: number; y: number; on: boolean; axis: Axis } | undefined>(undefined)
  const settle = useCallback(
    (checked: boolean) => {
      if (reduceMotion) return slide.setValue(checked ? 1 : 0)
      Animated.spring(slide, {
        toValue: checked ? 1 : 0,
        stiffness: 530,
        damping: 31,
        mass: 0.64,
        overshootClamping: true,
        isInteraction: false,
        useNativeDriver: true,
      }).start()
    },
    [slide, reduceMotion],
  )
  const pulse = useCallback(
    (down: boolean) => {
      if (reduceMotion) return pressure.setValue(0)
      Animated.timing(pressure, {
        toValue: down ? 1 : 0,
        duration: down ? 85 : 145,
        easing: EASE_OUT,
        isInteraction: false,
        useNativeDriver: true,
      }).start()
    },
    [pressure, reduceMotion],
  )
  useLayoutEffect(() => {
    origin.current = undefined
    settle(on)
    pressure.setValue(0)
    return () => {
      slide.stopAnimation()
      pressure.stopAnimation()
    }
  }, [on, blocked, settle, slide, pressure])
  const cancel = () => {
    origin.current = undefined
    pulse(false)
    settle(on)
  }
  const update = (next: boolean) => {
    if (blocked || next === on) return
    feedback('select')
    onValueChange?.(next)
  }
  return (
    <View
      pointerEvents={!onValueChange ? 'none' : 'auto'}
      onTouchStart={blocked ? undefined : reserveSwipe}
      onStartShouldSetResponderCapture={({ nativeEvent: e }) => {
        origin.current =
          !blocked && e.touches.length === 1 ? { x: e.pageX, y: e.pageY, on, axis: 'undecided' } : undefined
        return false
      }}
      onMoveShouldSetResponderCapture={({ nativeEvent: e }) => {
        const from = origin.current
        if (!from || blocked || e.touches.length !== 1) return false
        if (from.axis === 'undecided') from.axis = switchAxis(e.pageX - from.x, e.pageY - from.y)
        return from.axis === 'x'
      }}
      onResponderGrant={() => pulse(true)}
      onResponderMove={({ nativeEvent: e }) => {
        const from = origin.current
        if (e.touches.length !== 1) return cancel()
        if (from && !blocked) slide.setValue(switchLevel(from.on, e.pageX - from.x))
      }}
      onResponderTerminationRequest={() => false}
      onResponderTerminate={cancel}
      onResponderRelease={({ nativeEvent: e }) => {
        const from = origin.current
        cancel()
        if (from && from.on === on && from.axis === 'x' && Math.abs(e.pageY - from.y) < 35)
          update(releaseSwitch(on, e.pageX - from.x))
      }}
    >
      <Pressable
        testID={testID}
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled: blocked }}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        disabled={blocked}
        hitSlop={hitSlop}
        style={{ minHeight: 44, justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}
        onPressIn={() => pulse(true)}
        onPressOut={() => pulse(false)}
        onPress={() => {
          if (!origin.current || origin.current.axis === 'undecided') update(!on)
        }}
      >
        <View style={{ width: 46, height: 27, borderRadius: corners.pill, padding: 3, backgroundColor: c.border }}>
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { borderRadius: corners.pill, backgroundColor: c.accent, opacity: slide }]}
          />
          <Animated.View
            pointerEvents="none"
            style={{
              width: 21,
              height: 21,
              borderRadius: corners.pill,
              backgroundColor: on ? c.onAccent : '#fff',
              boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
              transform: [
                { translateX: Animated.multiply(slide, switchTravel) },
                { scaleX: pressure.interpolate({ inputRange: [0, 1], outputRange: [1, 1.13] }) },
                { scaleY: pressure.interpolate({ inputRange: [0, 1], outputRange: [1, 0.97] }) },
              ],
            }}
          />
        </View>
      </Pressable>
    </View>
  )
}

export function SearchToggle({
  value,
  change,
}: {
  value: string | null
  change: (value: string | null) => void
}) {
  const { t, feedback } = useKit()
  const atRoot = useContext(ListAtRoot)
  const searching = value !== null
  const toggle = useCallback(
    (next: string | null) => {
      feedback('select')
      if (next === null) Keyboard.dismiss()
      change(next)
    },
    [feedback, change],
  )
  const toggleFocused = useScreenFocused(searching && atRoot)
  useEffect(() => {
    if (!searching || !atRoot || !toggleFocused) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      toggle(null)
      return true
    })
    return () => back.remove()
  }, [searching, toggle, atRoot, toggleFocused])
  return (
    <IconButton
      icon={searching ? X : Search}
      label={searching ? t('关闭搜索', 'Close search') : t('搜索', 'Search')}
      onPress={() => toggle(searching ? null : '')}
    />
  )
}

export function SearchBar({
  value,
  onChange,
  onFocus,
  autoFocus,
  onSubmit,
  onKeyPress,
  placeholder,
  noMargin = false,
}: {
  value: string
  onChange: (v: string) => void
  onFocus?: () => void
  placeholder: string
  autoFocus?: boolean
  onSubmit?: () => void
  onKeyPress?: TextInputProps['onKeyPress']
  noMargin?: boolean
}) {
  const { c, dark, t, reduceMotion } = useKit()
  const inSheet = useContext(InsideSheet)
  const reserveSwipe = useContext(ReservePaneSwipe)
  const [focused, focus] = useState(false)
  const inputRef = useRef<ElementRef<typeof TextInput>>(null)
  const skipEnter = reduceMotion || inSheet
  const [enter] = useState(() => new Animated.Value(skipEnter ? 1 : 0))
  useEffect(() => {
    if (skipEnter) {
      enter.setValue(1)
      return
    }
    Animated.timing(enter, {
      toValue: 1,
      duration: 160,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [skipEnter, enter])
  const { width, fontScale } = useWindowMetrics()
  const short = ((useContext(ListPaneWidth) ?? width) - 80) / fontScale < 204
  return (
    <Animated.View
      style={[
        styles.row,
        {
          marginHorizontal: noMargin ? 0 : 20,
          marginBottom: 8,
          paddingLeft: 14,
          paddingRight: 4,
          height: touch,
          borderRadius: corners.field,
          borderCurve: 'continuous',
          backgroundColor: focused ? c.card : c.surface,
          borderColor: focused ? c.accent : c.border,
          borderWidth: 1,
          boxShadow: focused ? `0 0 0 3px ${c.soft}` : undefined,
          opacity: enter,
          transform: [
            {
              translateY: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [-4, 0],
              }),
            },
          ],
        },
      ]}
    >
      <Search color={focused ? c.accent : c.muted} size={17} strokeWidth={1.75} />
      <TextInput
        ref={inputRef}
        onTouchStart={reserveSwipe}
        disableFullscreenUI
        autoFocus={autoFocus}
        onSubmitEditing={onSubmit ?? (() => Keyboard.dismiss())}
        onKeyPress={onKeyPress}
        onFocus={() => {
          focus(true)
          onFocus?.()
        }}
        onBlur={() => focus(false)}
        cursorColor={c.accent}
        selectionColor={c.accent}
        underlineColorAndroid="transparent"
        accessibilityLabel={placeholder}
        placeholder={short ? t('搜索', 'Search') : placeholder}
        value={value}
        autoCorrect={false}
        autoCapitalize="none"
        clearButtonMode="never"
        onChangeText={onChange}
        placeholderTextColor={c.muted}
        keyboardAppearance={dark ? 'dark' : 'light'}
        returnKeyType="search"
        style={[styles.body, { color: c.text, flex: 1, height: touch - 2, paddingVertical: 0 }]}
      />
      <SearchClearBadge
        visible={!!value}
        label={t('清空搜索', 'Clear search')}
        onClear={() => {
          onChange('')
          inputRef.current?.focus()
        }}
      />
    </Animated.View>
  )
}
export function Segments({
  items,
  index,
  onChange,
  variant = 'tabs',
  noMargin = false,
  preference,
}: {
  items: string[]
  index: number
  onChange: (n: number) => void
  /** Tabs switch between content. A pill picks one value, such as a preference. */
  variant?: 'tabs' | 'pill'
  noMargin?: boolean
  preference?: {label:string;width:number; minWidth:number}
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const choose = (i: number) => {
    if (i === index || i < 0 || i >= items.length) return
    feedback('select')
    onChange(i)
  }
  const { width, fontScale } = useWindowMetrics()
  const column = useContext(ListPaneWidth)
  const paneWidth = preference?.width ?? column ?? width
  const perPill = (paneWidth - (noMargin ? 0 : 40) - 8) / Math.max(1, items.length)
  const compact = preference
    ? perPill < preference.minWidth * fontScale
    : paneWidth / fontScale < 290 || (items.length >= 3 && perPill / fontScale < 96)
  const vertical = compact
  const slider = useSegmentTrack(items.length,index,reduceMotion,choose,() => feedback('select'),vertical,true,JSON.stringify(items))
  const round = !compact
  return (
    <View
      {...slider.handlers}
      style={{
        marginHorizontal: noMargin ? 0 : 20,
        marginVertical: preference ? 0 : 4,
        padding: 4,
        borderRadius: round ? corners.pill : corners.field,
        borderCurve: 'continuous',
        backgroundColor: c.surface,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: preference ? 'transparent' : c.border,
        flexDirection: 'row',
        flexWrap: 'wrap',
      }}
    >
      {slider.frame && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            ...(I18nManager.isRTL ? { end: vertical ? slider.frame.x : 0 } : { start: vertical ? slider.frame.x : 0 }),
            top: vertical ? 0 : slider.frame.y,
            width: slider.frame.width,
            height: slider.frame.height,
            borderRadius: round ? corners.pill : innerCorner(corners.field, 4),
            borderCurve: 'continuous',
            backgroundColor: c.dockActive,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.glassBorder,
            boxShadow: `0 1px 3px ${c.shadow}`,
            transform: vertical
              ? [{ translateY: Animated.subtract(slider.track,slider.frame.height/2) }]
              : [{ translateX: Animated.subtract(slider.track, slider.frame.width / 2) }],
          }}
        />
      )}
      {items.map((label, i) => (
        <Pressable
          key={label}
          {...slider.hold(i)}
          accessibilityHint={t('长按滑动，松开选择', 'Hold and slide to select')}
          accessibilityRole={preference?'radio':'tab'}
          accessibilityLabel={preference?preference.label+' '+label:undefined}
          accessibilityState={preference?{ checked:index===i }:{selected:index===i}}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === 'increment') choose(i + 1)
            if (e.nativeEvent.actionName === 'decrement') choose(i - 1)
          }}
          onLayout={(e) => slider.measure(i, e.nativeEvent.layout)}
          onPress={() => choose(i)}
          style={({ pressed }) => [
            styles.centered,
            {
              flex: compact ? undefined : 1,
              flexGrow: 1,
              flexBasis: compact ? '100%' : 0,
              minWidth: touch,
              minHeight: preference ? 40 : variant === 'tabs' ? touch - 2 : touch - 8,
              paddingHorizontal: compact ? 10 : preference ? 3 : 6,
              paddingVertical: 7,
              borderRadius: round ? corners.pill : innerCorner(corners.field, 4),
              borderCurve: 'continuous',
              backgroundColor:
                !slider.frame && index === i ? c.dockActive : 'transparent',
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Txt
            kind="label"
            numberOfLines={compact ? 2 : 1}
            adjustsFontSizeToFit={!compact}
            minimumFontScale={0.82}
            style={{
              textAlign: 'center',
              fontWeight: slider.highlighted === i ? '600' : '500',
              ...(preference && {fontSize:13.5}),
              color: slider.highlighted === i ? c.text : c.muted,
            }}
          >
            {label}
          </Txt>
        </Pressable>
      ))}
    </View>
  )
}
export function Empty({
  icon: Icon,
  title,
  body,
  children,
}: {
  icon?: LucideIcon
  title: string
  body?: string
  children?: ReactNode
}) {
  const { c } = useKit()
  return (
    <View style={[styles.centered, kitStyles.emptyBox]}>
      {Icon && (
        <View
          style={[
            styles.centered,
            kitStyles.emptyIcon,
            { backgroundColor: c.surface, borderColor: c.border },
          ]}
        >
          <Icon color={c.secondary} strokeWidth={1.75} size={27} />
        </View>
      )}
      <Txt kind="title" style={{ textAlign: 'center', fontSize: 17, lineHeight: 24 }}>
        {title}
      </Txt>
      {!!body && (
        <Txt textBreakStrategy="balanced" style={{ textAlign: 'center', color: c.muted, marginBottom: 6 }}>
          {body}
        </Txt>
      )}
      {children}
    </View>
  )
}
export function Sheet({
  title,
  close,
  children,
  toolbar,
  pinned,
  side,
  footer,
  pageKey,
  onBack,
  restoreFocus,
  tall = false,
  instant = false,
  visible = true,
  onDismiss,
}: {
  title: string
  close: () => void
  children: ReactNode
  toolbar?: ReactNode
  /** A persistent control above the scrollable page, e.g. a section selector. */
  pinned?: ReactNode
  /** Independent controls beside the scrollable list in a wide pane. */
  side?: ReactNode
  footer?: ReactNode | ((dismiss: () => void) => ReactNode)
  pageKey?: string | number
  onBack?: () => void
  restoreFocus?: RefObject<boolean>
  /** Keep a fixed tall height on mobile so searching or switching groups inside the sheet never causes height bounce. */
  tall?: boolean | number
  /** Skip open/close motion for keyboard-triggered surfaces (e.g. ⌘K command palette). */
  instant?: boolean
  /** Allows keeping `<Modal>` mounted while transitioning `visible` to `false` so iOS `onDismiss` fires cleanly. */
  visible?: boolean
  /** Fires on iOS once UIKit has finished dismissing the native modal view controller. */
  onDismiss?: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const room=useModalRoom()
  const {paneWidth:width,paneHeight:height} = room
  const asDialog = !!side || (width >= 680 && height >= 520)
  const presence = useContext(SheetPresence)
  const switcher = !!toolbar
  const fixedHeight = switcher || !!tall || !!side
  const shortPane = height < 380
  const targetHeight = typeof tall === 'number'
    ? Math.min(tall, shortPane ? height + room.insets.bottom : Math.round(height * 0.87))
    : undefined
  const keyboardOpen = useKeyboardOpen()
  useLayoutEffect(() => {
    if (!visible) return
    const leaveKeyboardModal = enterKeyboardModalScope()
    if (switcher) return leaveKeyboardModal
    presence(1)
    return () => {
      leaveKeyboardModal()
      presence(-1)
    }
  }, [presence, switcher, visible])
  const drag = useSheetDrag(close, reduceMotion, () => feedback('select'), asDialog, {
    instant,
    windowHeight: height,
  })
  useEffect(() => (visible ? observeEscape(onBack ?? drag.dismiss) : undefined), [onBack, drag.dismiss, visible])
  const heading = useRef<ElementRef<typeof Text>>(null)
  const lastPress = useContext(FocusReturn)
  const [trigger] = useState(() => lastPress?.current)
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (restoreFocus && !restoreFocus.current) return
        const node = trigger?.current
        if (node)
          node.measureInWindow((_, __, width, height) => {
            if (width > 0 && height > 0 && trigger?.current === node) {
              node.focus()
              AccessibilityInfo.sendAccessibilityEvent(node, 'focus')
            }
          })
      })
    },
    [trigger, restoreFocus],
  )
  return (
    <Modal
      visible={visible}
      onDismiss={onDismiss}
      onRequestClose={onBack ?? drag.dismiss}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
      supportedOrientations={[
        'portrait',
        'portrait-upside-down',
        'landscape',
        'landscape-left',
        'landscape-right',
      ]}
      animationType="none"
      accessibilityViewIsModal
      onAccessibilityEscape={drag.dismiss}
      onShow={() => {
        if (!toolbar && heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus')
      }}
    >
      <View
        style={{
          flex: 1,
          justifyContent: asDialog ? (switcher ? 'flex-start' : 'center') : 'flex-end',
          paddingLeft:room.left+(asDialog ? corners.dialog : 0),
          paddingRight:room.right+(asDialog ? corners.dialog : 0),
          paddingTop: room.insets.top + (asDialog
            ? keyboardOpen
              ? 12
              : switcher
                ? Math.min(84, Math.round(height * 0.1))
                : 18
            : 5),
          paddingBottom: room.bottom+(asDialog ? (keyboardOpen ? 12 : 24) : 0),
        }}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim, opacity: drag.backdropOpacity }]}
        />
        <Pressable
          pointerEvents={drag.closing || !visible ? 'none' : 'auto'}
          style={StyleSheet.absoluteFill}
          accessible={false}
          focusable={false}
          importantForAccessibility="no"
          onPress={drag.dismiss}
        />
        <Animated.View
          pointerEvents={drag.closing || !visible ? 'none' : 'auto'}
          onLayout={(e) => {
            drag.measure(e.nativeEvent.layout.height)
          }}
          accessibilityViewIsModal
          onAccessibilityEscape={drag.dismiss}
          style={{
            backgroundColor: c.elevated,
            height: side ? '100%' : fixedHeight
              ? asDialog
                ? switcher
                  ? '100%'
                  : (targetHeight ?? Math.min(640, Math.round(height * 0.8)))
                : switcher
                  ? '86%'
                  : (targetHeight ?? '84%')
              : undefined,
            maxHeight: side ? Math.min(630, height - 24) : asDialog
              ? switcher
                ? Math.min(540, Math.round(height * 0.72))
                : keyboardOpen
                  ? '100%'
                  : Math.min(680, Math.round(height * 0.84))
              : shortPane
                ? '100%'
                : keyboardOpen
                  ? '96%'
                  : '92%',
            flexShrink: 1,
            borderTopLeftRadius: asDialog ? corners.dialog : corners.sheet,
            borderTopRightRadius: asDialog ? corners.dialog : corners.sheet,
            borderBottomLeftRadius: asDialog ? corners.dialog : 0,
            borderBottomRightRadius: asDialog ? corners.dialog : 0,
            borderCurve: 'continuous',
            borderWidth: asDialog ? StyleSheet.hairlineWidth : 0,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            width: '100%',
            maxWidth: side ? 776 : asDialog ? (switcher ? 580 : 540) : 600,
            alignSelf: 'center',
            overflow: asDialog ? 'hidden' : undefined,
            boxShadow: asDialog
              ? `0 20px 50px -14px ${c.shadowStrong}`
              : `0 -10px 30px -12px ${c.shadowStrong}`,
            opacity: drag.contentOpacity,
            transform: [{ translateY: drag.translateY }, { scale: drag.scale }],
          }}
        >
          {!asDialog && (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: '100%',
                marginTop: -1,
                height: 640,
                backgroundColor: c.elevated,
              }}
            />
          )}
          <SafeAreaView
            edges={asDialog ? [] : keyboardOpen ? ['left', 'right'] : ['bottom', 'left', 'right']}
            style={fixedHeight ? styles.page : { flexShrink: 1 }}
          >
            <View {...drag.handlers}>
              {!asDialog && (
                <View
                  style={{
                    alignSelf: 'center',
                    marginTop: 8,
                    marginBottom: 2,
                    width: 36,
                    height: 4,
                    borderRadius: corners.pill,
                    backgroundColor: c.strong,
                    opacity: 0.38,
                  }}
                />
              )}
              <View
                style={[
                  styles.row,
                  {
                    paddingLeft: onBack ? 6 : 20,
                    paddingRight: 10,
                    paddingTop: asDialog ? 10 : 0,
                    paddingBottom: asDialog ? 6 : 2,
                    borderBottomColor: c.border,
                    borderBottomWidth: StyleSheet.hairlineWidth,
                  },
                ]}
              >
                {onBack && <IconButton icon={ChevronLeft} label={t("返回","Back")} onPress={onBack}/>}
                <Text
                  ref={heading}
                  accessibilityRole="header"
                  style={[styles.title, { color: c.text, flex: 1 }]}
                  numberOfLines={2}
                >
                  {title}
                </Text>
                <IconButton icon={X} label={t('关闭', 'Close')} onPress={drag.dismiss} />
              </View>
            </View>
            <InsideSheet.Provider value={true}>
              {toolbar}
              {pinned}
              {side ? (
                <View style={{flex:1,minHeight:0,flexDirection:'row'}}>
                  <ScrollView
                    style={{width:'39%',flexGrow:0,borderRightWidth:StyleSheet.hairlineWidth,borderColor:c.border}}
                    contentContainerStyle={{paddingHorizontal:14,paddingVertical:10}}
                    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
                    {side}
                  </ScrollView>
                  <ScrollView
                    key={pageKey} style={{flex:1}} keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="on-drag" directionalLockEnabled
                    contentContainerStyle={{paddingBottom:12}}>{children}</ScrollView>
                </View>
              ) : (
                <ScrollView
                  key={pageKey}
                  // A content-sized sheet has no remaining height to distribute with flex: 1.
                  // Let short results measure themselves and keep a long body scrollable above the footer.
                  style={footer ? (fixedHeight ? { flex: 1 } : { flexGrow: 0, flexShrink: 1 }) : undefined}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                  automaticallyAdjustKeyboardInsets={false}
                  directionalLockEnabled
                  overScrollMode="never"
                  contentContainerStyle={{ paddingBottom: 16 }}
                >
                  {children}
                </ScrollView>
              )}
              {typeof footer === 'function' ? footer(drag.dismiss) : footer}
            </InsideSheet.Provider>
          </SafeAreaView>
        </Animated.View>
        <KeyboardBottomSpacer baseInset={0} inModal reduceMotion={reduceMotion} />
      </View>
    </Modal>
  )
}
