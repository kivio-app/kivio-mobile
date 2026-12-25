import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  AppState,
  Easing,
  Keyboard,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useKit, useWindowMetrics } from './kit'
import type { PhonePage } from './phoneSelection'
import { ReservePaneSwipe } from './paneGesture'
export { ReservePaneSwipe } from './paneGesture'
import {
  canStartPane,
  direction,
  fraction,
  paneWidth,
  shouldPan,
  shouldReveal,
  tabDisplacement,
  tabDragTarget,
  tabProgress,
  tabSwipe,
  tabTravel,
  type PaneSide,
} from './paneMotion'

type TabNavigation = { active?: PhonePage | null; enabled: boolean; select: (name: PhonePage) => void }

const pageEase = Easing.bezier(0.2, 0.72, 0.25, 1)
function glidePage(value: Animated.Value, toValue: number, duration: number) {
  Animated.timing(value, {
    toValue, duration, easing: pageEase, useNativeDriver: true, isInteraction: false,
  }).start()
}

export function usePhonePane(enabled: boolean, onReveal: (side: PaneSide) => void, pinned = 0, tabs?: TabNavigation) {
  const { reduceMotion, feedback } = useKit()
  const { width, height } = useWindowMetrics()
  const distance = paneWidth(Math.max(0, width - pinned))
  const insets = useSafeAreaInsets()
  const offset = useRef(new Animated.Value(0)).current
  const pageOffset = useRef(new Animated.Value(0)).current
  const active = tabs?.active
  const previous = useRef(active)
  const moving = useRef<{ from: PhonePage; to: PhonePage; grab: number } | undefined>(undefined)
  const contentWidth = Math.min(760, Math.max(1, width - pinned - insets.left - insets.right))
  const [visible, display] = useState<PaneSide>()
  const slot = useRef<PaneSide | undefined>(undefined)
  const reserved = useRef(false)
  const reserveSwipe = React.useCallback(() => { reserved.current = true }, [])
  const motion = useRef({ value: 0, from: 0, epoch: 0, dragging: false, target: 0, revealLeft: true, x: 0, y: 0 })
  const live = motion.current
  // Only the committed page mounts. Dragging toward a connected computer
  // must not start a connection or change the restored route.
  const center = React.useCallback(() => {
    moving.current = undefined
    if (reduceMotion) return pageOffset.setValue(0)
    glidePage(pageOffset, 0, 150)
  }, [pageOffset, reduceMotion])
  useLayoutEffect(() => {
    const from = previous.current
    previous.current = active
    moving.current = undefined
    reserved.current = true
    pageOffset.stopAnimation()
    if (!reduceMotion && from && active && from !== active && !slot.current) {
      // Only the newly mounted view enters. A short travel avoids bouncing
      // from the old page's far edge all the way across the new one.
      pageOffset.setValue(0.6 * tabTravel(from, active))
      center()
    } else pageOffset.setValue(0)
  }, [active, width, height, pinned, center, pageOffset, reduceMotion])
  useLayoutEffect(() => {
    if (moving.current && (!tabs?.enabled || visible)) {
      reserved.current = true
      center()
    }
  }, [tabs?.enabled, visible, center])
  useEffect(() => {
    if (!tabs || !AppState?.addEventListener) return
    const sub = AppState.addEventListener('change', status => {
      if (status === 'active') return
      reserved.current = true
      if (moving.current) center()
    })
    return () => sub.remove()
  }, [!!tabs, center])
  useEffect(() => {
    const id = offset.addListener(({ value }) => {
      if (!live.dragging) live.value = value
    })
    return () => {
      live.epoch++
      offset.removeListener(id)
      offset.stopAnimation()
    }
  }, [offset, live])

  function show(side: PaneSide) {
    if (slot.current === side) return
    Keyboard.dismiss()
    slot.current = side
    display(side)
    onReveal(side)
  }
  function settle(to: number, vx = 0) {
    const epoch = ++live.epoch
    live.dragging = false
    live.target = to
    const done = ({ finished }: { finished: boolean }) => {
      if (!finished || live.epoch !== epoch) return
      live.value = to
      if (!to) {
        slot.current = undefined
        display(undefined)
      }
    }
    if (reduceMotion) {
      offset.setValue(to)
      done({ finished: true })
      return
    }
    Animated.spring(offset, {
      toValue: to,
      velocity: Math.max(-5, Math.min(5, (vx * 1000) / distance)),
      stiffness: 400,
      damping: 40,
      mass: 1,
      overshootClamping: true,
      restDisplacementThreshold: 0.0015,
      restSpeedThreshold: 0.012,
      useNativeDriver: true,
    }).start(done)
  }
  function close() {
    if (!slot.current) return false
    Keyboard.dismiss()
    settle(0)
    return true
  }
  function open(side: PaneSide) {
    show(side)
    settle(direction(side))
  }
  useLayoutEffect(() => {
    if (!pinned || slot.current !== 'drawer') return
    live.epoch++
    live.dragging = false
    live.value = live.target = 0
    slot.current = undefined
    offset.stopAnimation()
    offset.setValue(0)
    display(undefined)
  }, [pinned, live, offset])
  useLayoutEffect(() => {
    if (!enabled && slot.current) close()
  }, [enabled])
  // The responder must survive child renders while a history list is scrolling.
  const config = { enabled, distance, height, show, settle, tabs, feedback, reduceMotion }
  const latest = useRef(config)
  latest.current = config
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: ({ nativeEvent }) => {
          // Descendants can reserve this sequence in onTouchStart. Reset
          // before dispatch, even if the previous sequence was cancelled.
          reserved.current = nativeEvent.touches.length !== 1
          if (moving.current) center()
          // PanResponder's x0/y0 are still zero until the responder is granted.
          live.x = nativeEvent.pageX
          live.y = nativeEvent.pageY
          return false
        },
        onMoveShouldSetPanResponderCapture: (_, g) => {
          if (g.numberActiveTouches !== 1 || (Math.abs(g.dy) > 9 && Math.abs(g.dy) >= Math.abs(g.dx))) reserved.current = true
          if (reserved.current || !shouldPan(g.dx, g.dy)) return false
          const { tabs, enabled } = latest.current
          if (slot.current) return enabled
          if (tabs && !tabs.active) return false
          const to = tabs?.active && tabDragTarget(tabs.active, g.dx, pinned > 0)
          if (tabs?.active && to) {
            if (!tabs.enabled || Math.abs(g.dx) < 12 ||
                live.y >= latest.current.height - insets.bottom - (tabs.active === 'Home' ? 104 : 86)) return false
            moving.current = { from: tabs.active, to, grab: g.dx }
            return true
          }
          if (!enabled) return false
          if (pinned && g.dx > 0) return false
          live.revealLeft = g.dx > 0
          return canStartPane(live.x, live.y, g.dx, width, latest.current.height, insets.bottom)
        },
        onPanResponderGrant: () => {
          const route = moving.current
          if (route) {
            if (route.from !== route.to && !latest.current.reduceMotion) {
              pageOffset.setValue(tabProgress(route.from, route.to, route.grab, contentWidth))
            }
            return
          }
          ++live.epoch
          live.dragging = true
          offset.stopAnimation()
          live.from = live.value
          if (!slot.current) latest.current.show(live.revealLeft ? 'drawer' : 'right')
          else Keyboard.dismiss()
        },
        onPanResponderMove: (_, g) => {
          const route = moving.current
          if (route) {
            if (g.numberActiveTouches !== 1 || reserved.current) return center()
            if (route.from !== route.to && !latest.current.reduceMotion) {
              const { dx } = tabDisplacement(live, g)
              pageOffset.setValue(tabProgress(route.from, route.to, dx, contentWidth))
            }
            return
          }
          if (!live.dragging || !slot.current) return
          live.value = fraction(live.from, g.dx, slot.current, latest.current.distance)
          offset.setValue(live.value)
        },
        onPanResponderRelease: (_, g) => {
          const route = moving.current
          if (route) {
            moving.current = undefined
            const { tabs, feedback, reduceMotion } = latest.current
            const { dx, dy } = tabDisplacement(live, g)
            if (reserved.current || slot.current || !tabs?.enabled || tabs.active !== route.from ||
                !tabSwipe(route.from, route.to, dx, dy, g.vx, contentWidth)) return center()
            feedback('select')
            if (reduceMotion) return tabs.select(route.to)
            // Keep the outgoing page moving on the UI thread while React
            // mounts the destination. No animation callback changes routes.
            glidePage(pageOffset, -1.3 * tabTravel(route.from, route.to), 110)
            React.startTransition(() => tabs.select(route.to))
            return
          }
          if (!live.dragging || !slot.current) return
          const side = slot.current
          const end = fraction(live.from, g.dx, side, latest.current.distance)
          latest.current.settle(shouldReveal(end, g.vx, side) ? direction(side) : 0, g.vx)
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderTerminate: () => {
          if (moving.current) return center()
          if (live.dragging) latest.current.settle(live.target)
        },
      }),
    [offset, live, width, pinned, insets.bottom, pageOffset, center, contentWidth],
  )
  const positions = useMemo(() => {
    const translate = (start: number, end: number) =>
      offset.interpolate({
        inputRange: [-1, 1],
        outputRange: [start, end],
        extrapolate: 'clamp',
      })
    return {
      chat: translate(-distance, distance),
      page: {
        transform: [{ translateX: pageOffset.interpolate({ inputRange: [-1, 1], outputRange: [-36, 36] }) }],
        opacity: pageOffset.interpolate({
          inputRange: [-1.3, -1, -0.2, 0.2, 1, 1.3],
          outputRange: [0.62, 0.86, 1, 1, 0.86, 0.62], extrapolate: 'clamp',
        }),
      },
      drawer: translate(-distance * 2, 0),
      right: translate(0, distance * 2),
      shade: offset.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.16, 0, 0.16] }),
    }
  }, [offset, distance, pageOffset])
  return { visible, distance, open, close, positions, handlers: pan.panHandlers, reserveSwipe }
}

export function PhonePane({
  pane,
  children,
  keyboard,
  intercept,
}: {
  pane: ReturnType<typeof usePhonePane>
  children: React.ReactNode
  keyboard: number
  intercept?: () => boolean
}) {
  const { c, t } = useKit()
  const insets = useSafeAreaInsets()
  const side = pane.visible
  if (!side) return null
  const left = side === 'drawer'
  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("收起侧栏","Close sidebar")}
        style={StyleSheet.absoluteFill}
        onPress={()=>{if(!intercept?.())pane.close()}}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { opacity: pane.positions.shade, backgroundColor: '#0b111d' }]}
        />
      </Pressable>
      <Animated.View
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          width: pane.distance,
          backgroundColor: c.surface,
          ...(left
            ? { left: 0, borderRightWidth: StyleSheet.hairlineWidth }
            : { right: 0, borderLeftWidth: StyleSheet.hairlineWidth }),
          paddingTop: insets.top + 7,
          paddingBottom: Math.max(insets.bottom, keyboard) + 8,
          paddingLeft: left ? insets.left : 0,
          paddingRight: left ? 0 : insets.right,
          borderColor: c.border,
          transform: [{ translateX: pane.positions[side] }],
        }}
      >
        <ReservePaneSwipe.Provider value={pane.reserveSwipe}>{children}</ReservePaneSwipe.Provider>
      </Animated.View>
    </View>
  )
}
