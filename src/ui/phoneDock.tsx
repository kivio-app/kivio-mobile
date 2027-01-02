import React, { startTransition, useEffect, useMemo, useOptimistic, useRef, useState } from 'react'
import {
  Animated,
  AppState,
  Platform,
  Easing,
  Pressable,
  processColor,
  StyleSheet,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewProps,
} from 'react-native'
import { requireNativeViewManager } from 'expo-modules-core'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { useDockHandoff } from './dockTransition'
import { PortableDock } from './portableDock'
import { ReservePaneSwipe } from './paneGesture'
import { phone } from '../../modules/kivio-agent'
import { useKit } from './kit'
import { navDrag, navWidth, dockOrderFor, dockLabel, type PhonePage } from './phoneSelection'

const normalTabs = dockOrderFor(false)
const remoteTabs = dockOrderFor(true)
const row = navWidth - 8
const Surface = phone
  ? requireNativeViewManager<
      ViewProps & {
        dockPalette: string
        dockLeft: boolean
        dockMode: number
        dockDrag: number
        dockComposePressed: boolean
        dockReduced: boolean
      }
    >('KivioAgent')
  : null
type DockProps = {
  computerChat?: boolean
  active: PhonePage
  open: boolean
  expand: (open: boolean) => void
  select: (v: PhonePage) => void
  hidden: boolean
  left: boolean
  compose: () => void
}
type Hold = {
  x: number
  y: number
  start: number
  cross: number
  index: number
  moved: boolean
  held: boolean
  beganOpen: boolean
  vertical: boolean
  hit: number
  size: number
}

// Keep the semantics and the original responder mounted through the transition.
// One native canvas, not a second stack of transparent/duplicate tab elements,
// handles shape, velocity, selected label and icon movement on every frame.
export function NavPill({ active, open, expand, select, hidden, left, compose, computerChat = false }: DockProps) {
  const tabs = computerChat ? remoteTabs : normalTabs
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { c, feedback, reduceMotion, t, zh } = useKit()
  const { width } = useWindowDimensions()
  const [available, measure] = useState(Math.min(width, 760) - 24)
  // Commit the small visual target immediately. The destination screen can
  // mount at transition priority. Navigation, hit regions and accessibility
  // continue to reflect the committed tab, including on interrupted changes.
  const [visual, preview] = useOptimistic(active)
  const [pressed, pressCompose] = useState(false)
  const [cursor, follow] = useState(-1)
  const hold = useRef<Hold | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clear = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = undefined
  }
  const cancel = () => {
    clear()
    hold.current = null
    pressCompose(false)
    follow(-1)
  }
  const home = active === tabs[0]
  const canCompose = available >= 268
  const bar = canCompose ? Math.min(available - 68, 430) : available
  const step = (bar - 8) / tabs.length
  const inset = Math.max(0, (available - bar - 68) / 2)
  const alpha = useRef(new Animated.Value(hidden ? 0 : 1)).current
  const bottom = useRef(new Animated.Value(home ? 0 : 1)).current
  useEffect(() => {
    if (hidden) cancel()
    const animation = Animated.timing(alpha, {
      toValue: hidden ? 0 : 1,
      duration: reduceMotion ? 0 : 170,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    })
    animation.start()
    return () => animation.stop()
  }, [alpha, hidden, reduceMotion])
  useEffect(() => {
    cancel()
    const fade = Animated.timing(bottom, {
      toValue: home ? 0 : 1,
      duration: reduceMotion ? 0 : 195,
      useNativeDriver: true,
    })
    fade.start()
    return () => fade.stop()
  }, [bottom, home, reduceMotion, available, left, active])
  useEffect(() => {
    const changes = AppState.addEventListener('change', (s) => {
      if (s !== 'active') cancel()
    })
    const blur = Platform.OS==='android'?AppState.addEventListener('blur', cancel):undefined
    return () => {
      clear()
      blur?.remove()
      changes.remove()
    }
  }, [])
  const palette = useMemo(
    () =>
      JSON.stringify([
        ...[c.glass, c.glassBorder, c.dockActive, c.text, c.secondary, c.shadowStrong].map((color) =>
          processColor(color),
        ),
        ...tabs.map((id) => dockLabel(id,zh)),
        ...tabs.map((id) => normalTabs.indexOf(id)),
      ]),
    [c.glass, c.glassBorder, c.dockActive, c.text, c.secondary, c.shadowStrong, zh, tabs],
  )
  const { leavingFor, reveal: handoff } = useDockHandoff()
  const opacity = useMemo(() => Animated.multiply(alpha, handoff), [alpha, handoff])
  const selectedMode = computerChat || visual === 'Home' ? (open && home ? -1 : 0) : tabs.indexOf(visual)
  // Let the outgoing native spring start the turn while its editor retracts.
  const mode = leavingFor ? (leavingFor === 'Home' ? 0 : Math.max(1, normalTabs.indexOf(leavingFor))) : selectedMode

  function reveal(s: Hold) {
    if (s.held) return
    clear()
    s.held = true
    follow(s.index)
    if (s.vertical && !s.beganOpen) expand(true)
    feedback('select')
  }
  function track(e: GestureResponderEvent) {
    const s = hold.current
    if (!s) return
    if (e.nativeEvent.touches.length > 1) {
      cancel()
      return
    }
    const dx = e.nativeEvent.pageX - s.x
    const dy = e.nativeEvent.pageY - s.y
    if (!s.moved && Math.hypot(dx, dy) < 5) return
    s.moved = true
    reveal(s)
    const t = navDrag(
      s.start + (s.vertical ? -dy : left ? dx : -dx),
      s.cross + (s.vertical ? dx : dy),
      row,
      s.size,
      tabs.length,
    )
    if (s.hit !== t.index && t.index >= 0) feedback('select')
    s.hit = t.index
    follow(t.index < 0 ? -1 : t.offset / s.size)
  }
  function choose(i: number) {
    const next = tabs[i]
    if (next === active || reduceMotion) return select(next)
    startTransition(() => {
      preview(next)
      select(next)
    })
  }
  function activate(i: number) {
    feedback('select')
    if (home && i === 0) expand(!open)
    else choose(i)
  }
  function events(i: number) {
    return {
      onTouchStart: reserveSwipe,
      onStartShouldSetResponder: () => true,
      onResponderGrant: (e: GestureResponderEvent) => {
        clear()
        const point = e.nativeEvent
        const size = home ? row : step
        // Start the glass highlight on contact, including short taps. The
        // screen still changes only on release, and a cancelled tap rolls back.
        if (!reduceMotion && (!home || open)) follow(i)
        const s = (hold.current = {
          x: point.pageX,
          y: point.pageY,
          start: i * size + (home ? row - point.locationY + (i === 0 ? 4 : 0) : left ? point.locationX : size - point.locationX),
          cross: home ? point.locationX - 4 : point.locationY - 4,
          index: i,
          moved: false,
          held: false,
          beganOpen: home && open,
          vertical: home,
          hit: i,
          size,
        })
        timer.current = setTimeout(() => {
          if (hold.current === s) reveal(s)
        }, 160)
      },
      onResponderMove: track,
      onResponderRelease: (event: GestureResponderEvent) => {
        track(event)
        const s = hold.current
        cancel()
        if (!s) return
        if (!s.held && !s.moved) return activate(s.index)
        if (s.vertical && !s.moved && s.index === 0) return
        if (s.hit >= 0) choose(s.hit)
        else if (s.vertical) expand(false)
      },
      onResponderTerminationRequest: () => false,
      onResponderTerminate: () => {
        cancel()
        if (home) expand(false)
      },
      onAccessibilityAction: () => activate(i),
      accessibilityActions: [{ name: 'activate' }],
    }
  }

  return (
    <>
      <NavFade background={c.bg} opacity={bottom} />
      {home && open && !hidden && (
        <Pressable accessibilityLabel={t('收起导航','Close navigation')} style={s.close} onPress={() => expand(false)} />
      )}
      <Animated.View
        pointerEvents={hidden ? 'none' : 'box-none'}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
        onLayout={(e) => measure(e.nativeEvent.layout.width)}
        style={[
          s.hitArea,
          {
            opacity,
            transform: [
              {
                translateY: alpha.interpolate({
                  inputRange: [0, 1],
                  outputRange: [reduceMotion ? 0 : 10, 0],
                }),
              },
            ],
          },
        ]}
      >
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          style={s.paint}
          collapsable={false}
        >
          {Surface ? (
            <Surface
              style={StyleSheet.absoluteFill}
              dockPalette={palette}
              dockMode={mode}
              dockLeft={left}
              dockDrag={cursor}
              dockComposePressed={pressed}
              dockReduced={reduceMotion}
            />
          ) : (
            <PortableDock computerChat={computerChat} width={available} mode={mode} left={left} drag={cursor} pressed={pressed} reduced={reduceMotion} />
          )}
        </View>
        {tabs.map((id, i) => {
          if (home && !open && i !== 0) return null
          const position = home
            ? {
                bottom: i === 0 ? 0 : i * row + 4,
                width: navWidth,
                height: i === 0 ? navWidth : row,
                ...(left ? { left: 0 } : { right: 0 }),
              }
            : { ...(left ? { left: inset + 4 + step * i } : { right: inset + 4 + step * i }), width: step, bottom: 0, height: navWidth }
          return (
            <View
              key={id}
              accessible
              accessibilityRole="tab"
              collapsable={false}
              accessibilityLabel={dockLabel(id,zh,true) + (home && i === 0 ? (open ? t('，收起导航',', close navigation') : t('，展开导航',', expand navigation')) : '')}
              accessibilityHint={home ? t('按住向上滑动，松开切换','Hold and slide up to switch') : t('按住左右滑动，松开切换','Hold and slide sideways to switch')}
              accessibilityState={{ selected: active === id, ...(home && i === 0 ? { expanded: open } : {}) }}
              style={[s.tab, position]}
              {...events(i)}
            />
          )
        })}
        {!home && canCompose && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('新建聊天','New chat')}
            style={[s.compose, left ? { right: inset } : { left: inset }]}
            onPressIn={() => pressCompose(true)}
            onPressOut={() => pressCompose(false)}
            onPress={() => {
              feedback('select')
              compose()
            }}
          />
        )}
      </Animated.View>
    </>
  )
}

const s = StyleSheet.create({
  close: { ...StyleSheet.absoluteFill, bottom: 72, zIndex: 22 },
  hitArea: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 10,
    height: row * normalTabs.length + 8,
    zIndex: 23,
    overflow: 'visible',
  },
  tab: { position: 'absolute' },
  compose: { position: 'absolute', bottom: 0, width: navWidth, height: navWidth },
  paint: { position: 'absolute', top: -16, bottom: -16, left: -16, right: -16 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 95 },
})

// The fade is constant while the finger moves across targets.
const NavFade = React.memo(function NavFade({
  background,
  opacity,
}: {
  background: string
  opacity: Animated.Value
}) {
  return (
    <Animated.View pointerEvents="none" style={[s.bottom, { opacity }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="navFade" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0" stopColor={background} stopOpacity={0} />
            <Stop offset="0.62" stopColor={background} stopOpacity={0.91} />
            <Stop offset="1" stopColor={background} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#navFade)" />
      </Svg>
    </Animated.View>
  )
})
