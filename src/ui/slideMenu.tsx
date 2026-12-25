import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  Animated, ScrollView, StyleSheet, Text, View,
  type GestureResponderEvent, type LayoutRectangle,
} from 'react-native'
import { Check, type LucideIcon } from 'lucide-react-native'
import { corners, innerCorner } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { PopupPosition } from './phoneMotion'
import { FocusablePressable as Pressable } from './gestures'
import { useKit, useWindowMetrics } from './kit'
import {
  menuGesture, menuHit, menuHold, menuInset, menuViewport, revealMenuRow, type MenuPoint,
} from './slideMenuGesture'

type Receiver = { update: (point: MenuPoint, end: boolean) => void; cancel: () => void }

/** The initiating press may remain in the underlying window after the popup
 * opens. Forward only that finger. A platform cancellation leaves a tap menu. */
export function useMenuTrigger(open: () => void) {
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const receiver = useRef<Receiver | undefined>(undefined)
  const finger = useRef<number | undefined>(undefined)
  const cancel = () => {
    finger.current = undefined
    receiver.current?.cancel()
  }
  function forward({ nativeEvent: point }: GestureResponderEvent, end: boolean) {
    if (finger.current === undefined) return
    if (finger.current !== point.identifier || point.touches.length > (end ? 0 : 1)) return cancel()
    if (end) finger.current = undefined
    receiver.current?.update(point, end)
  }
  return {
    receiver,
    finger,
    handlers: {
      onTouchStart: reserveSwipe,
      delayLongPress: menuHold,
      onLongPress: ({ nativeEvent: point }: GestureResponderEvent) => {
        if (point.touches.length !== 1) return
        finger.current = point.identifier
        open()
      },
      onTouchMove: (event: GestureResponderEvent) => forward(event, false),
      onTouchEnd: (event: GestureResponderEvent) => forward(event, true),
      onTouchCancel: cancel,
    },
  }
}

export type SlideMenuItem = {
  key: string
  title: string
  subtitle?: string
  icon?: LucideIcon
  right?: React.ReactNode
  accessibilityLabel?: string
  disabled?: boolean
  selected: boolean
  run: () => void
}
type Props = {
  maxHeight: number
  label: string
  items: readonly SlideMenuItem[]
  close: (run?: () => void) => void
  trigger?: ReturnType<typeof useMenuTrigger>
  minHeight?: number
}

const radius = innerCorner(corners.card, menuInset)
function Highlight({ itemKey, frame }: { itemKey: string; frame: LayoutRectangle }) {
  const { c, reduceMotion } = useKit()
  const [top] = useState(() => new Animated.Value(frame.y))
  const previous = useRef(itemKey)
  useLayoutEffect(() => {
    const changed = previous.current !== itemKey
    previous.current = itemKey
    if (!changed || reduceMotion) {
      top.setValue(frame.y)
      return
    }
    const animation = Animated.spring(top, {
      toValue: frame.y, damping: 30, stiffness: 320, mass: 0.85, useNativeDriver: true, isInteraction: false,
    })
    animation.start()
    return () => animation.stop()
  }, [top, frame.y, itemKey, reduceMotion])
  return (
    <Animated.View pointerEvents="none" style={{
      position: 'absolute', top: 0, left: menuInset, right: menuInset, height: frame.height,
      transform: [{ translateY: top }], borderRadius: radius, borderCurve: 'continuous',
      backgroundColor: c.dockActive, borderWidth: StyleSheet.hairlineWidth, borderColor: c.glassBorder,
      boxShadow: '0 1px 3px ' + c.shadow,
    }} />
  )
}

/** Short swipe = native scroll. Hold a row to take over that gesture until
 * release. A touch outside the menu restores the committed selection. */
export function SlideMenu({ maxHeight, label, items, close, trigger, minHeight }: Props) {
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { c, t, feedback } = useKit()
  const { width, height, fontScale } = useWindowMetrics()
  const wrap = useRef<React.ElementRef<typeof View>>(null)
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null)
  const position = React.useContext(PopupPosition)
  const [viewport] = useState(menuViewport)
  const offset = useRef(0)
  const [frames, setFrames] = useState(() => new Map<string, LayoutRectangle>())
  const [viewportHeight, setViewportHeight] = useState(0)
  const [contentHeight, setContentHeight] = useState(0)
  const [gesture] = useState(menuGesture)
  const [dragging, drag] = useState(false)
  const [preview, show] = useState<string>()
  const closing = useRef(false)
  const consumed = useRef(false)
  const selected = items.find(item => item.selected)?.key
  const active = preview ?? selected
  const frame = active == null ? undefined : frames.get(active)
  const chosenFrame = selected == null ? undefined : frames.get(selected)
  const identity = JSON.stringify(items.map(({ key, disabled }) => [key, disabled]))
  const measure = (moved = false) => {
    const receive = viewport.measure(moved)
    wrap.current?.measureInWindow(receive)
  }
  function cancel() {
    gesture.cancel()
    drag(false)
    show(undefined)
  }
  useLayoutEffect(() => {
    cancel()
  }, [identity, selected, width, height, fontScale, maxHeight])
  useLayoutEffect(() => {
    measure(true)
    // AnchorPopup translates slightly during its entrance animation.
    const afterEnter = setTimeout(measure, 215)
    return () => clearTimeout(afterEnter)
  }, [position, identity, selected, width, height, fontScale, maxHeight])
  useLayoutEffect(() => {
    if (!chosenFrame || !viewportHeight || !contentHeight) return
    const y = revealMenuRow(chosenFrame, viewportHeight, contentHeight, offset.current)
    if (y !== offset.current) {
      scroll.current?.scrollTo({ y, animated: false })
      offset.current = y
    }
  }, [chosenFrame, viewportHeight, contentHeight])

  function commit(key: string, fromHold = false) {
    const item = items.find(row => row.key === key)
    if (!item || item.disabled || closing.current) return
    closing.current = true
    if (!item.selected && !fromHold) feedback('select')
    show(key)
    close(item.selected ? undefined : item.run)
  }
  function start(point: MenuPoint, key: string) {
    if (closing.current || consumed.current) return
    consumed.current = true
    measure()
    gesture.start(point.identifier, key)
    drag(true)
    show(key)
    feedback('select')
  }
  function update(point: MenuPoint, end: boolean, fromTrigger = false) {
    if (closing.current) return
    const key = menuHit(point, viewport.read(), offset.current, items, frames)
    if (!gesture.active()) {
      if (fromTrigger && !end && key != null) start(point, key)
      return
    }
    if (end) {
      const target = gesture.release(point.identifier, key)
      drag(false)
      if (target != null) commit(target, true)
      else show(undefined)
    } else if (gesture.move(point.identifier, key)) {
      show(key)
      if (key != null) feedback('select')
    } else if (!gesture.active()) cancel()
  }

  const receiver = trigger?.receiver
  const finger = trigger?.finger
  useLayoutEffect(() => {
    if (receiver) receiver.current = { update: (point, end) => update(point, end, true), cancel }
  })
  useLayoutEffect(() => () => {
    // A rotation or a changed list can put a different option under the same
    // finger. Ignore the rest of this touch, including a forwarded release.
    consumed.current = true
    if (receiver) receiver.current = undefined
    if (finger) finger.current = undefined
    gesture.cancel()
  }, [receiver, finger, gesture, identity, selected, width, height, fontScale])

  function abort() {
    consumed.current = true
    if (finger) finger.current = undefined
    cancel()
  }
  return (
    <View ref={wrap} collapsable={false}
      onLayout={event => {
        setViewportHeight(event.nativeEvent.layout.height)
        measure()
      }}
      onTouchStart={({ nativeEvent }) => {
        reserveSwipe?.()
        if (nativeEvent.touches.length !== 1) return abort()
        consumed.current = false
        if (finger) finger.current = undefined
        cancel()
      }}
      onTouchMove={({ nativeEvent }) => {
        if (nativeEvent.touches.length !== 1) return abort()
        if (gesture.active()) update(nativeEvent, false)
      }}
      onTouchEnd={({ nativeEvent }) => {
        if (nativeEvent.touches.length) return abort()
        if (gesture.active()) update(nativeEvent, true)
      }}
      onTouchCancel={abort}
      style={{ flexShrink: 1, maxHeight, backgroundColor: c.surface }}
    >
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" accessibilityLabel={label}
        scrollEnabled={!dragging} onScrollBeginDrag={abort} scrollEventThrottle={16}
        onScroll={event => { offset.current = event.nativeEvent.contentOffset.y }}
        onContentSizeChange={(_, h) => setContentHeight(h)}
        contentContainerStyle={{ padding: menuInset, gap: 2 }}
      >
        {active != null && frame && <Highlight itemKey={active} frame={frame} />}
        {items.map(item => {
          const { key, icon: Glyph, title, subtitle, disabled, selected: checked } = item
          const lit = key === active
          return (
            <Pressable key={key} stationary disabled={disabled} accessibilityRole="menuitem"
              accessibilityLabel={item.accessibilityLabel || [title, subtitle].filter(Boolean).join(' · ')}
              accessibilityState={{ selected: checked, disabled }}
              accessibilityHint={t('轻点选择，或长按后滑动选择', 'Tap to select or hold and slide')}
              onLayout={({ nativeEvent: { layout } }) => setFrames(previous => {
                const old = previous.get(key)
                if (old && old.x === layout.x && old.y === layout.y &&
                    old.width === layout.width && old.height === layout.height) return previous
                return new Map(previous).set(key, layout)
              })}
              delayLongPress={menuHold}
              onLongPress={({ nativeEvent }) => start(nativeEvent, key)}
              onPress={event => {
                if (!event.nativeEvent.changedTouches || !consumed.current) commit(key)
              }}
              style={({ pressed }) => ({
                minHeight: minHeight ?? (subtitle ? 60 : 46), borderRadius: radius, borderCurve: 'continuous',
                flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 9,
                backgroundColor: pressed && !dragging && !lit ? c.hover : 'transparent', opacity: disabled ? 0.5 : 1,
              })}
            >
              {Glyph && <Glyph size={19} strokeWidth={1.8} color={lit ? c.text : c.muted} />}
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={2} style={{ color: lit ? c.text : c.secondary,
                  fontSize: 15, lineHeight: 22, fontWeight: checked ? '600' : '500' }}>{title}</Text>
                {!!subtitle && <Text style={{ color: c.muted, fontSize: 13, lineHeight: 18 }}>{subtitle}</Text>}
              </View>
              {item.right}
              {checked && <Check size={18} strokeWidth={2} color={c.accent} />}
            </Pressable>
          )
        })}
      </ScrollView>
      <View pointerEvents="none" style={{ ...StyleSheet.absoluteFill, borderColor: c.glassBorder,
        borderRadius: corners.card, borderWidth: StyleSheet.hairlineWidth }} />
    </View>
  )
}
