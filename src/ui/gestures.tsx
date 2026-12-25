import { MotionPress } from './pressMotion'
import { ReservePaneSwipe } from './paneGesture'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Animated,
  Easing,
  LayoutAnimation,
  PanResponder,
  Platform,
  Pressable as NativePressable,
  UIManager,
  type GestureResponderEvent,
  type LayoutRectangle,
  type View,
} from 'react-native'
import { menuHold } from './slideMenuGesture'
import {
  CURVE_IN_OUT,
  CURVE_OUT,
  CURVE_SHEET,
  detent,
  direction,
  dismissDuration,
  heldSegment,
  moved,
  releaseTab,
  resist,
  shouldDismiss,
  sheetTravel,
  shouldDismissToast,
  type Axis,
} from './motion'

if (
  Platform.OS === 'android' &&
  !(globalThis as { nativeFabricUIManager?: unknown }).nativeFabricUIManager &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true)
}

// Emil Kowalski's canonical strong custom easing curves (never Easing.in on UI):
export const EASE_OUT = Easing.bezier(CURVE_OUT[0], CURVE_OUT[1], CURVE_OUT[2], CURVE_OUT[3])
export const EASE_IN_OUT = Easing.bezier(CURVE_IN_OUT[0], CURVE_IN_OUT[1], CURVE_IN_OUT[2], CURVE_IN_OUT[3])
export const EASE_SHEET = Easing.bezier(CURVE_SHEET[0], CURVE_SHEET[1], CURVE_SHEET[2], CURVE_SHEET[3])

// Critically-damped settle spring (dampingRatio ≈ 1.0, zero uninvited bounce).
const spring = { damping: 30, stiffness: 320, mass: 0.85, useNativeDriver: true, isInteraction: false }

export function animateLayout(reduce: boolean) {
  // React Native 0.88 Fabric's global LayoutAnimation.configureNext collides with
  // virtualized FlatList/ScrollView cell frames and drops FPS with overlapping ghost rows.
  // Use native-driver transitions (useRotation / RevealMotion) instead on Fabric.
  if (reduce || (globalThis as { nativeFabricUIManager?: unknown }).nativeFabricUIManager) return
  LayoutAnimation.configureNext({
    duration: 180,
    create: {
      type: LayoutAnimation.Types.easeInEaseOut,
      property: LayoutAnimation.Properties.opacity,
    },
    update: {
      type: LayoutAnimation.Types.easeInEaseOut,
    },
    delete: {
      type: LayoutAnimation.Types.easeInEaseOut,
      property: LayoutAnimation.Properties.opacity,
    },
  })
}

function RevealMotionAnimated({
  offset = -4,
  duration = 140,
  children,
}: {
  offset?: number
  duration?: number
  children: ReactNode
}) {
  const [progress] = useState(() => new Animated.Value(0))
  useEffect(() => {
    Animated.timing(progress, {
      toValue: 1,
      duration,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [duration, progress])
  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [offset, 0],
            }),
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  )
}

/**
 * 120fps native-driver micro-reveal for newly expanded rows or detail panels.
 * Allocates zero Animated.Value nodes when `animate` is false (e.g. during normal list scroll).
 */
export function RevealMotion({
  animate = true,
  reduce = false,
  offset = -4,
  duration = 140,
  children,
}: {
  animate?: boolean
  reduce?: boolean
  offset?: number
  duration?: number
  children: ReactNode
}) {
  const [shouldAnimate] = useState(() => animate && !reduce)
  if (!shouldAnimate) return <>{children}</>
  return (
    <RevealMotionAnimated offset={offset} duration={duration}>
      {children}
    </RevealMotionAnimated>
  )
}

// Crisp 120fps native-driver press feedback (110ms EASE_OUT press-in, 150ms EASE_OUT release, zero rubber overshoot).
export function useScalePress(reduce: boolean, pressedScale = 0.97, disabled = false) {
  const [scale] = useState(() => new Animated.Value(1))
  const clampedScale = Math.max(0.94, Math.min(0.99, pressedScale))
  const pressIn = useCallback(() => {
    if (reduce || disabled) return
    Animated.timing(scale, {
      toValue: clampedScale,
      duration: 110,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [reduce, disabled, clampedScale, scale])

  const pressOut = useCallback(() => {
    if (reduce) {
      scale.setValue(1)
      return
    }
    Animated.timing(scale, {
      toValue: 1,
      duration: 150,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [reduce, scale])

  useEffect(() => {
    if (disabled || reduce) scale.setValue(1)
  }, [disabled, reduce, scale])

  return useMemo(
    () => ({ scale, onPressIn: pressIn, onPressOut: pressOut }),
    [scale, pressIn, pressOut],
  )
}

// Interruptible native-driver chevron rotation without overshoot wobble.
export function useRotation(open: boolean, reduce: boolean, closedDeg = '-90deg', openDeg = '0deg') {
  const [progress] = useState(() => new Animated.Value(open ? 1 : 0))
  useEffect(() => {
    if (reduce) {
      progress.setValue(open ? 1 : 0)
      return
    }
    Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: 180,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [open, reduce, progress])
  return useMemo(
    () => ({
      transform: [
        {
          rotate: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [closedDeg, openDeg],
          }),
        },
      ],
    }),
    [progress, closedDeg, openDeg],
  )
}

// Keeps transient UI (floating pills, popovers, toasts) mounted through an asymmetric, interruptible exit.
// Never uses Easing.in; retargets smoothly from the current presentation value if re-opened mid-exit.
export function usePresence(
  visible: boolean,
  reduce: boolean,
  options?: { enterDuration?: number; exitDuration?: number; animateOnMount?: boolean },
) {
  const enterDuration = options?.enterDuration ?? 200
  const exitDuration = options?.exitDuration ?? 150
  const animateOnMount = Boolean(options?.animateOnMount)
  const [mounted, setMounted] = useState(visible)
  const mountedRef = useRef(visible && !animateOnMount)
  const [progress] = useState(() => new Animated.Value(visible && (!animateOnMount || reduce) ? 1 : 0))
  useEffect(() => {
    if (visible) {
      const wasMounted = mountedRef.current
      mountedRef.current = true
      setMounted(true)
      if (reduce) {
        progress.setValue(1)
        return
      }
      if (!wasMounted) {
        progress.setValue(0)
      }
      Animated.timing(progress, {
        toValue: 1,
        duration: enterDuration,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }).start()
    } else {
      if (!mountedRef.current) {
        progress.setValue(0)
        return
      }
      if (reduce) {
        progress.setValue(0)
        mountedRef.current = false
        setMounted(false)
        return
      }
      Animated.timing(progress, {
        toValue: 0,
        duration: exitDuration,
        easing: EASE_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }).start(({ finished }) => {
        if (finished) {
          mountedRef.current = false
          setMounted(false)
        }
      })
    }
  }, [visible, reduce, enterDuration, exitDuration, progress])
  const isMounted = visible || mounted
  return useMemo(() => ({ mounted: isMounted, progress }), [isMounted, progress])
}

// Native press retention handles leaving a small target. Also cancel drags
// inside a large row, even if the finger returns before lifting.
function useTap(onPress?: ((event: GestureResponderEvent) => unknown) | null) {
  const start = useRef<{ x: number; y: number; cancelled: boolean } | undefined>(undefined)
  const onPressRef = useRef(onPress)
  onPressRef.current = onPress
  return useMemo(() => {
    const move = ({ nativeEvent: e }: GestureResponderEvent) => {
      const origin = start.current
      if (origin && (e.touches?.length > 1 || moved(e.pageX - origin.x, e.pageY - origin.y)))
        origin.cancelled = true
    }
    return {
      pressRetentionOffset: 12,
      onTouchStart: ({ nativeEvent: e }: GestureResponderEvent) => {
        start.current = { x: e.pageX, y: e.pageY, cancelled: e.touches.length > 1 }
      },
      onTouchCancel: () => {
        start.current = undefined
      },
      onPressMove: move,
      onPress: (event: GestureResponderEvent) => {
        if (event.nativeEvent.changedTouches) {
          move(event)
          if (start.current?.cancelled) return
        }
        onPressRef.current?.(event)
      },
    }
  }, [])
}

export const FocusColor = createContext('#2457d6')
export function FocusablePressable({
  style,
  onFocus,
  onBlur,
  onPress,
  stationary = false,
  ...props
}: React.ComponentProps<typeof NativePressable> & { stationary?:boolean }) {
  const tap = useTap(onPress)
  // Preserve existing custom gestures (segments, drag handles and spring buttons).
  const Surface=stationary || props.onPressOut || (!onPress&&!props.onLongPress) ? NativePressable : MotionPress
  const outlineColor = useContext(FocusColor)
  const [focused, set] = useState(false)
  const onFocusRef = useRef(onFocus)
  const onBlurRef = useRef(onBlur)
  onFocusRef.current = onFocus
  onBlurRef.current = onBlur
  const handleFocus = useCallback((event: Parameters<NonNullable<typeof onFocus>>[0]) => {
    set(true)
    onFocusRef.current?.(event)
  }, [])
  const handleBlur = useCallback((event: Parameters<NonNullable<typeof onBlur>>[0]) => {
    set(false)
    onBlurRef.current?.(event)
  }, [])
  return (
    <Surface
      {...tap}
      {...props}
      onTouchStart={props.onTouchStart ? event => {
        tap.onTouchStart(event)
        props.onTouchStart?.(event)
      } : tap.onTouchStart}
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={
        focused
          ? (state) => [
              typeof style === 'function' ? style(state) : style,
              !state.pressed && { outlineWidth: 2, outlineOffset: -2, outlineColor },
            ]
          : style
      }
    />
  )
}

function useDragAxis() {
  const axis = useRef<Axis>('undecided')
  return useMemo(
    () => ({
      onStartShouldSetPanResponderCapture() {
        axis.current = 'undecided'
        return false
      },
      claim(dx: number, dy: number) {
        if (axis.current === 'undecided') axis.current = direction(dx, dy)
        return axis.current
      },
    }),
    [],
  )
}

export function useSegmentTrack(
  count: number,
  index: number,
  reduce: boolean,
  choose: (next: number) => void,
  onDetent?: () => void,
  vertical = false,
  holdToSelect = false,
  identity = '',
) {
  const reserveSwipe = useContext(ReservePaneSwipe)
  const [bounds, set] = useState<LayoutRectangle[]>([])
  const [track] = useState(() => new Animated.Value(0))
  const liveTrack = useRef(0)
  const first = useRef(true)
  const landing = useRef<number | undefined>(undefined)
  const live = useRef({ bounds, choose, count, index, reduce, onDetent })
  live.current = { bounds, choose, count, index, reduce, onDetent }

  useEffect(() => {
    const id = track.addListener(({ value }) => {
      if (Number.isFinite(value)) liveTrack.current = value
    })
    return () => track.removeListener(id)
  }, [track])

  const center = useCallback((r:LayoutRectangle) => vertical ? r.y + r.height/2 : r.x+r.width/2,[vertical])
  const previous = useRef({index,vertical})
  const rail = useRef<React.ComponentRef<typeof View>>(null)
  const origin = useRef<{ id: number; x: number; y: number } | undefined>(undefined)
  const armed = useRef<{id:number; hit:number} | undefined>(undefined)
  const consumed = useRef(false)
  const [hover, setHover] = useState<number>()
  const current = bounds[index]
  const target = current && center(current)
  useEffect(() => {
    if (target == null) return
    const before = previous.current
    previous.current = {index, vertical}
    // Rotation, wrapping and large text remeasure the track. Only animate an
    // actual choice, never a jump from stale horizontal to vertical geometry.
    if (first.current || reduce || before.index===index || before.vertical!==vertical) {
      liveTrack.current = target
      track.setValue(target)
    } else if (target !== landing.current) {
      // Discrete tap on a segment moves across screen with EASE_IN_OUT (no uninvited bounce).
      Animated.timing(track, {
        toValue: target,
        duration: 210,
        easing: EASE_IN_OUT,
        useNativeDriver: true,
        isInteraction: false,
      }).start()
    }
    landing.current = undefined
    first.current = false
  }, [target, reduce, track, index, vertical])

  const axis = useDragAxis()
  // The original Pressable owns a long press. Before it arms we preserve
  // the usual short swipe and leave vertical movement to the parent list.
  const preview = useCallback((i:number) => {
    const { bounds, index, reduce } = live.current
    const frame = bounds[i < 0 ? index : i]
    setHover(i < 0 ? undefined : i)
    if (!frame) return
    const toValue = center(frame)
    if (reduce) track.setValue(toValue)
    else Animated.spring(track, { ...spring, toValue }).start()
  }, [center, track])
  const abort = useCallback(() => {
    origin.current = undefined
    if (!armed.current) return
    armed.current = undefined
    preview(-1)
  }, [preview])
  useEffect(abort, [abort, bounds, index, count, holdToSelect, identity])
  const hold = (i:number) => !holdToSelect || count < 2 ? {} : {
    delayLongPress: menuHold,
    onLongPress: ({ nativeEvent: e }:GestureResponderEvent) => {
      if (consumed.current || e.touches.length !== 1 || !bounds[i] || origin.current?.id !== e.identifier) return
      consumed.current = true
      armed.current = { id: e.identifier, hit: i }
      preview(i)
      live.current.onDetent?.()
    },
  }
  const follow = useCallback(({nativeEvent:e}: GestureResponderEvent, end:boolean) => {
    const finger = armed.current
    const start = origin.current
    if (!finger || !start) return
    if (e.identifier !== finger.id || e.touches.length !== (end ? 0 : 1)) return abort()
    const { bounds, count, index } = live.current
    const hit = heldSegment(bounds, count, e.pageX-start.x, e.pageY-start.y, finger.hit)
    if (finger.hit !== hit) {
      finger.hit = hit
      preview(hit)
      if (hit >= 0) live.current.onDetent?.()
    }
    if (!end) return
    origin.current = undefined
    armed.current = undefined
    setHover(undefined)
    if (hit >= 0 && hit !== index) {
      landing.current = center(bounds[hit])
      live.current.choose(hit)
    }
  }, [abort, center, preview])
  const responder = useMemo(() => {
    let centers: number[] = []
    let minCenter = 0
    let maxCenter = 0
    let active = 0
    let origin = 0
    let cancelled = false
    let gesture = 0
    const settle = (next: number, velocity: number) => {
      ++gesture
      const { index, choose, bounds, reduce } = live.current
      if (!bounds[next] || next >= live.current.count) return
      const toValue = center(bounds[next])
      if (reduce) {
        liveTrack.current = toValue
        track.setValue(toValue)
      } else {
        // Momentum drag release hands off velocity to a critically-damped spring.
        Animated.spring(track, { ...spring, toValue, velocity: velocity * 1000 }).start()
      }
      if (next !== index) {
        landing.current = toValue
        choose(next)
      }
    }
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: axis.onStartShouldSetPanResponderCapture,
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (armed.current) return true
        if (holdToSelect && consumed.current) return false
        const { bounds, count } = live.current
        if (vertical || axis.claim(g.dx, g.dy) !== 'x' || g.numberActiveTouches !== 1 || count < 2) return false
        const line = Array.from({ length: count }, (_, i) => bounds[i])
        if (!line.every((r) => r && Math.abs(r.y - line[0].y) < 1)) return false
        centers = line.map(center)
        minCenter = centers[0]!
        maxCenter = centers[0]!
        for (let i = 1; i < centers.length; i++) {
          if (centers[i]! < minCenter) minCenter = centers[i]!
          if (centers[i]! > maxCenter) maxCenter = centers[i]!
        }
        return true
      },
      onPanResponderTerminationRequest: () => !armed.current,
      onPanResponderGrant: event => {
        if (armed.current) return follow(event, false)
        cancelled = false
        active = live.current.index
        const currentX = liveTrack.current
        origin = Number.isFinite(currentX) && currentX > 0 ? currentX : centers[active]
        active = detent(centers, active, origin)
        const turn = ++gesture
        track.stopAnimation((value) => {
          if (turn !== gesture || !Number.isFinite(value)) return
          origin = value
          liveTrack.current = value
          active = detent(centers, active, origin)
        })
      },
      onPanResponderMove: (event, g) => {
        if (holdToSelect && consumed.current) return follow(event, false)
        if (g.numberActiveTouches !== 1) cancelled = true
        if (cancelled) return
        const x = origin + g.dx
        const nextActive = detent(centers, active, x)
        if (nextActive !== active) {
          active = nextActive
          live.current.onDetent?.()
        }
        const near = centers[active]
        const offset = x - near
        if (live.current.reduce) track.setValue(near)
        else if (x < minCenter || x > maxCenter) track.setValue(near + resist(offset, 15))
        else {
          const attraction = Math.max(0, 1 - Math.abs(offset) / 16)
          track.setValue(x - 0.7 * attraction * offset)
        }
      },
      onPanResponderRelease: (event, g) => {
        if (holdToSelect && consumed.current) return follow(event, true)
        if (cancelled || !live.current.bounds[active]) return settle(live.current.index, 0)
        const next = releaseTab(centers, active, origin + g.dx, g.vx, live.current.index)
        settle(next, Math.max(-1, Math.min(1, g.vx)))
      },
      onPanResponderTerminate: () => holdToSelect && consumed.current ? abort() : settle(live.current.index, 0),
    })
  }, [track, axis, vertical, center, holdToSelect, abort, follow])
  const measure = useCallback((i: number, rect: LayoutRectangle) => {
    set((old) => {
      const last = old[i]
      if (
        last &&
        last.x === rect.x &&
        last.y === rect.y &&
        last.width === rect.width &&
        last.height === rect.height
      )
        return old
      const next = old.slice()
      next[i] = rect
      return next
    })
  }, [])
  return {
    handlers: holdToSelect ? {
      ...responder.panHandlers,
      ref:rail,
      onTouchStart: (e:GestureResponderEvent) => {
        if (count > 1) reserveSwipe?.()
        // A cancelled long press must not restart as a momentum swipe.
        consumed.current = e.nativeEvent.touches.length !== 1
        abort()
        if (consumed.current || count < 2 || !rail.current) return
        // Begin measuring before Pressability's delay. Ignore late replies
        // even if a new touch happens to reuse the same native identifier.
        const start = { id: e.nativeEvent.identifier, x: NaN, y: NaN }
        origin.current = start
        rail.current.measure((_x, _y, w, h, x, y) => {
          if (origin.current !== start || !w || !h) return
          start.x = x
          start.y = y
        })
      },
      onTouchMove: (e:GestureResponderEvent) => follow(e,false),
      onTouchEnd: (e:GestureResponderEvent) => follow(e,true),
      onTouchCancel: abort,
    } : { ...responder.panHandlers, onTouchStart: count > 1 && !vertical ? reserveSwipe : undefined },
    hold,
    highlighted: hover ?? index,
    measure,
    track,
    bottom: current ? current.y + current.height : undefined,
    frame: hover === undefined ? current : bounds[hover] ?? current,
  }
}

export function useSheetDrag(
  close: () => void,
  reduce: boolean,
  onThreshold?: () => void,
  dialog = false,
  options?: { instant?: boolean; windowHeight?: number },
) {
  const instant = Boolean(options?.instant)
  const skipMotion = reduce || instant
  const height = useRef(0)
  const [firstHeight, setFirstHeight] = useState(0)
  const measure=useCallback((h:number)=>{
    if (h>0 && Number.isFinite(h)) {
      if (!height.current) setFirstHeight(h)
      height.current=h
    }
  },[])
  const initialSheetOffset = sheetTravel(firstHeight,options?.windowHeight || 680)
  const mounted = useRef(true)
  const closing = useRef(false)
  const [isClosing, setIsClosing] = useState(false)
  const initialY = skipMotion ? 0 : dialog ? 12 : initialSheetOffset
  const [translateY] = useState(() => new Animated.Value(initialY))
  const liveY = useRef(initialY)
  const [scale] = useState(() => new Animated.Value(skipMotion || !dialog ? 1 : 0.96))
  const [scrim] = useState(() => new Animated.Value(skipMotion ? 1 : 0))
  const live = useRef({ close, skipMotion, reduce, onThreshold, dialog, initialSheetOffset })
  live.current = { close, skipMotion, reduce, onThreshold, dialog, initialSheetOffset }

  useEffect(() => {
    const id = translateY.addListener(({ value }) => {
      if (Number.isFinite(value)) liveY.current = value
    })
    return () => translateY.removeListener(id)
  }, [translateY])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  },[])
  const ready=dialog || skipMotion || firstHeight>0
  useEffect(() => {
    if(!ready || closing.current)return
    if (skipMotion) {
      liveY.current = 0
      translateY.setValue(0)
      scale.setValue(1)
      scrim.setValue(1)
    } else if (dialog) {
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: 0,
          duration: 200,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(scale, {
          toValue: 1,
          duration: 200,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(scrim, {
          toValue: 1,
          duration: 180,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]).start()
    } else {
      liveY.current=sheetTravel(height.current,live.current.initialSheetOffset)
      translateY.setValue(liveY.current)
      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          damping: 32,
          stiffness: 340,
          mass: 0.85,
          overshootClamping: true,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(scrim, {
          toValue: 1,
          duration: 220,
          easing: EASE_SHEET,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ], {stopTogether:false}).start()
    }
  }, [ready, skipMotion, dialog, translateY, scale, scrim])

  const dismissWith = useCallback(
    (currentY?: number, velocityY = 0) => {
      if (closing.current) return
      if (live.current.skipMotion) {
        live.current.close()
        return
      }
      const startY = currentY ?? liveY.current
      closing.current = true
      setIsClosing(true)
      const isDialog = live.current.dialog
      const distance = isDialog ? 10 : height.current ? sheetTravel(height.current, 0) : live.current.initialSheetOffset
      const duration = isDialog ? 145 : dismissDuration(distance, startY, velocityY)

      const sheetExit =
        !isDialog && velocityY > 0.25
          ? Animated.spring(translateY, {
              toValue: distance,
              velocity: velocityY * 1000,
              damping: 30,
              stiffness: 360,
              mass: 0.8,
              overshootClamping: true,
              useNativeDriver: true,
              isInteraction: false,
            })
          : Animated.timing(translateY, {
              toValue: distance,
              duration: isDialog ? duration : Math.max(duration, 122),
              easing: isDialog ? EASE_OUT : EASE_SHEET,
              useNativeDriver: true,
              isInteraction: false,
            })

      Animated.parallel([
        sheetExit,
        ...(isDialog
          ? [
              Animated.timing(scale, {
                toValue: 0.96,
                duration,
                easing: EASE_OUT,
                useNativeDriver: true,
                isInteraction: false,
              }),
            ]
          : []),
        Animated.timing(scrim, {
          toValue: 0,
          duration,
          easing: EASE_OUT,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]).start(() => {
        if (!mounted.current || !closing.current) return
        live.current.close()
        // If the sheet stayed mounted (e.g. a dirty form raised a confirmation alert), restore smoothly.
        setTimeout(() => {
          if (mounted.current) {
            closing.current = false
            setIsClosing(false)
            Animated.parallel([
              Animated.spring(translateY, { ...spring, overshootClamping: true, toValue: 0 }),
              Animated.spring(scale, { ...spring, overshootClamping: true, toValue: 1 }),
              Animated.timing(scrim, {
                toValue: 1,
                duration: 160,
                easing: EASE_OUT,
                useNativeDriver: true,
                isInteraction: false,
              }),
            ]).start()
          }
        }, 48)
      })
    },
    [translateY, scale, scrim],
  )
  const dismiss = useCallback(() => dismissWith(undefined, 0), [dismissWith])

  const axis = useDragAxis()
  const responder = useMemo(() => {
    let origin = 0
    let dragging = false
    let crossed = false
    const settle = (velocity: number) => {
      dragging = false
      crossed = false
      if (live.current.reduce) {
        liveY.current = 0
        translateY.setValue(0)
      } else {
        Animated.spring(translateY, { ...spring, toValue: 0, velocity: velocity * 1000 }).start()
      }
    }
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: axis.onStartShouldSetPanResponderCapture,
      onStartShouldSetPanResponder: (_, g) =>
        !live.current.dialog && g.numberActiveTouches === 1 && !closing.current,
      onMoveShouldSetPanResponderCapture: (_, g) =>
        !live.current.dialog && !closing.current && axis.claim(g.dx, g.dy) === 'y' && g.numberActiveTouches === 1,
      onPanResponderGrant: () => {
        origin = liveY.current
        dragging = true
        crossed = false
        translateY.stopAnimation((value) => {
          if (dragging && Number.isFinite(value)) {
            origin = value
            liveY.current = value
          }
        })
      },
      onPanResponderMove: (_, g) => {
        if (g.numberActiveTouches !== 1) dragging = false
        if (!dragging || live.current.reduce || axis.claim(g.dx, g.dy) !== 'y') return
        const y = g.dy + origin
        const over = y > Math.min(122, Math.max(60, height.current * 0.22))
        if (over !== crossed) {
          crossed = over
          if (over) live.current.onThreshold?.()
        }
        const clamped = y < 0 ? resist(y, 18) : y
        liveY.current = clamped
        translateY.setValue(clamped)
      },
      onPanResponderRelease: (_, g) => {
        if (!dragging) return settle(0)
        dragging = false
        const currentY = g.dy + origin
        if (axis.claim(g.dx, g.dy) === 'y' && shouldDismiss(height.current, currentY, g.vy)) {
          dismissWith(currentY, g.vy)
        } else settle(Math.max(-1, Math.min(1, g.vy)))
      },
      onPanResponderTerminate: () => settle(0),
    })
  }, [axis, translateY, dismissWith])

  const backdropOpacity = useMemo(
    () =>
      Animated.multiply(
        scrim,
        translateY.interpolate({
          inputRange: [0, initialSheetOffset],
          outputRange: [1, 0],
          extrapolate: 'clamp',
        }),
      ),
    [scrim, translateY, initialSheetOffset],
  )

  return {
    handlers: dialog ? {} : responder.panHandlers,
    height,
    measure,
    translateY,
    scale,
    backdropOpacity,
    contentOpacity: dialog ? scrim : 1,
    closing: isClosing,
    dismiss,
  }
}

/**
 * Top-anchored Toast 1:1 drag & upward flick-to-dismiss with downward rubber-banding.
 */
export function useToastDrag(
  dismiss: () => void,
  reduce: boolean,
  onSnapBack?: () => void,
) {
  const [dragY] = useState(() => new Animated.Value(0))
  const liveY = useRef(0)
  const [dragging, setDragging] = useState(false)
  const live = useRef({ dismiss, reduce, onSnapBack })
  live.current = { dismiss, reduce, onSnapBack }

  useEffect(() => {
    const id = dragY.addListener(({ value }) => {
      if (Number.isFinite(value)) liveY.current = value
    })
    return () => dragY.removeListener(id)
  }, [dragY])

  const reset = useCallback(() => {
    liveY.current = 0
    dragY.setValue(0)
  }, [dragY])

  const axis = useDragAxis()
  const responder = useMemo(() => {
    let origin = 0
    let active = false
    const settleBack = (vy: number) => {
      active = false
      setDragging(false)
      if (live.current.reduce) {
        liveY.current = 0
        dragY.setValue(0)
      } else {
        Animated.spring(dragY, {
          toValue: 0,
          velocity: vy * 1000,
          damping: 26,
          stiffness: 360,
          mass: 0.75,
          useNativeDriver: true,
          isInteraction: false,
        }).start()
      }
    }
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: axis.onStartShouldSetPanResponderCapture,
      onMoveShouldSetPanResponderCapture: (_, g) =>
        axis.claim(g.dx, g.dy) === 'y' && g.numberActiveTouches === 1,
      onPanResponderGrant: () => {
        origin = liveY.current
        active = true
        setDragging(true)
        dragY.stopAnimation((value) => {
          if (active && Number.isFinite(value)) {
            origin = value
            liveY.current = value
          }
        })
      },
      onPanResponderMove: (_, g) => {
        if (g.numberActiveTouches !== 1) active = false
        if (!active || live.current.reduce) return
        const raw = origin + g.dy
        // Upward drag moves 1:1 toward dismissal; downward pull rubber-bands softly.
        const next = raw <= 0 ? raw : resist(raw, 14)
        liveY.current = next
        dragY.setValue(next)
      },
      onPanResponderRelease: (_, g) => {
        if (!active) return settleBack(0)
        active = false
        setDragging(false)
        const currentY = origin + g.dy
        if (shouldDismissToast(currentY, g.vy)) {
          if (live.current.reduce) {
            live.current.dismiss()
          } else {
            Animated.timing(dragY, {
              toValue: -64,
              duration: 140,
              easing: EASE_OUT,
              useNativeDriver: true,
              isInteraction: false,
            }).start(() => live.current.dismiss())
          }
        } else {
          if (Math.abs(currentY) > 10) live.current.onSnapBack?.()
          settleBack(Math.max(-1.5, Math.min(1.5, g.vy)))
        }
      },
      onPanResponderTerminate: () => settleBack(0),
    })
  }, [axis, dragY])

  return { dragY, dragging, reset, handlers: responder.panHandlers }
}
