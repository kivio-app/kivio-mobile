import { corners, innerCorner } from './corners'
import React, { useEffect, useRef, useState } from 'react'
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  ScrollView,
  Text,
  Keyboard,
  useWindowDimensions,
  type ViewStyle,
} from 'react-native'
import { type LucideIcon } from 'lucide-react-native'
import { useKit, useModalRoom } from './kit'
import { catalogWidth, pickerRoom, popupPlacement, type AnchorRect, type PopupIntent } from './popupPlacement'
import { isShortLandscape } from './adaptive'
import { usePopupKeyboard } from './keyboardView'

import { enterCurve, leaveCurve, MotionPress } from './pressMotion'
export { MotionPress, usePressPulse } from './pressMotion'

/**
 * Keep the last card alive only until it returns to its trigger. A new touch
 * reverses the in-flight exit instead of unmounting and reopening the card.
 */
export function usePopupTransition<T>(value: T | null | undefined, reduce: boolean) {
  const [progress] = useState(() => new Animated.Value(reduce && value != null ? 1 : 0))
  const [held, hold] = useState<T>()
  const opened = value != null
  React.useLayoutEffect(() => {
    if (value != null) hold(value)
  }, [value])
  React.useLayoutEffect(() => {
    if (reduce) {
      progress.setValue(opened ? 1 : 0)
      if (!opened) hold(undefined)
      return
    }
    if (!opened && held === undefined) return
    const animation = Animated.timing(progress, {
      toValue: opened ? 1 : 0,
      duration: opened ? 195 : 120,
      easing: opened ? enterCurve : leaveCurve,
      useNativeDriver: true,
      isInteraction: false,
    })
    animation.start(({ finished }) => {
      if (finished && !opened) hold(undefined)
    })
    return () => animation.stop()
  }, [opened, progress, reduce])
  return { progress, shown: value ?? (reduce ? undefined : held) }
}

type Finish = (run?: () => void) => void
type AnchorProps = {
  anchor: AnchorRect
  intent: PopupIntent
  cardWidth: number
  estimatedHeight: number
  onClose: () => void
  onStepBack?: () => void
  children: (close: Finish, maxHeight: number, keyboardOpen: boolean, landscape:boolean) => React.ReactNode
}

// A child's local layout can stay fixed while the popup moves from one
// side of its anchor to the other. Window-relative hit tests must update.
export const PopupPosition = React.createContext('')

/** Move a short distance from the trigger. Keep the surface, content and
 * corners in one coordinate system as the keyboard changes the available area. */
export function AnchorPopup({
  anchor,
  intent,
  cardWidth,
  estimatedHeight,
  onClose,
  onStepBack,
  children,
}: AnchorProps) {
  const { c, reduceMotion, t } = useKit()
  const room = useModalRoom({ x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2 })
  const [measured, setHeight] = useState(0)
  const [visible, show] = useState(true)
  const progress = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current
  const closing = useRef(false)
  const didOpen = useRef(false)
  const next = useRef<(() => void) | undefined>(undefined)
  const keyboard = usePopupKeyboard()
  const frame = intent === 'picker' || intent === 'above' ? pickerRoom(room, keyboard) : room
  const catalog = intent === 'picker' && estimatedHeight > 175
  // A shallow phone window gets its own opaque surface. Keep the field and
  // the results mounted while the IME resizes it, even if one row remains.
  const landscape = catalog && isShortLandscape(room.paneWidth, room.paneHeight) && room.paneWidth >= 482
  const available = frame.height - (frame.insets?.top ?? 0) - (frame.insets?.bottom ?? 0)
  const placement = popupPlacement(
    frame,
    anchor,
    intent,
    landscape ? room.paneWidth : catalog ? catalogWidth(frame, keyboard.open, cardWidth) : cardWidth,
    landscape ? available : intent === 'picker' ? estimatedHeight : measured || estimatedHeight,
    landscape ? 0 : 10,
  )
  if (landscape) {
    placement.maxHeight = Math.max(1, available)
    placement.edge = { top: frame.insets?.top ?? 0 }
    placement.line = frame.insets?.top ?? 0
    placement.flip = false
  }
  const ready = measured > 0
  React.useLayoutEffect(() => {
    if (!ready || closing.current) return
    if (reduceMotion) {
      didOpen.current = true
      progress.stopAnimation()
      progress.setValue(1)
      return
    }
    if (didOpen.current) return
    didOpen.current = true
    Animated.timing(progress, {
      toValue: 1,
      duration: 195,
      easing: enterCurve,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [ready, progress, reduceMotion])
  useEffect(() => () => progress.stopAnimation(), [progress])
  function finish() {
    onClose()
    const run = next.current
    next.current = undefined
    run?.()
  }
  const close: Finish = (run) => {
    if (closing.current) return
    closing.current = true
    next.current = run
    const dismiss = () => {
      if (Platform.OS === 'ios') show(false)
      else finish()
    }
    if (reduceMotion || !ready) {
      dismiss()
      return
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 120,
      easing: leaveCurve,
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished) dismiss()
    })
  }
  const fromY = placement.sourceY - (placement.line + (placement.flip ? -measured : measured) / 2)
  const from = (n: number, dest = 0) => progress.interpolate({ inputRange: [0, 1], outputRange: [n, dest] })
  const surface: ViewStyle = {
    ...StyleSheet.absoluteFill,
    backgroundColor: c.card,
    borderColor: c.glassBorder,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: corners.card,
    boxShadow: '0 8px 25px -5px ' + c.shadowStrong,
  }
  const fade = progress.interpolate({ inputRange: [0, 0.65, 1], outputRange: [0, 0.95, 1] })
  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={onStepBack ?? (() => close())}
      onAccessibilityEscape={onStepBack ?? (() => close())}
      supportedOrientations={[
        'portrait',
        'portrait-upside-down',
        'landscape',
        'landscape-left',
        'landscape-right',
      ]}
      onDismiss={Platform.OS === 'ios' ? finish : undefined}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={{ flex: 1 }}>
        {catalog && (
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundColor: landscape ? c.card : c.scrim,
                opacity: landscape ? fade : Animated.multiply(fade, 0.42),
              },
            ]}
          />
        )}
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityLabel={t('关闭', 'Close')}
          accessibilityRole="button"
          onPress={() => close()}
        />
        <Animated.View
          accessibilityViewIsModal
          style={{
            position: 'absolute',
            left: placement.left,
            ...placement.edge,
            width: placement.width,
            maxHeight: placement.maxHeight,
            opacity: ready ? fade : 0,
            transform: landscape
              ? [{ translateY: from(8) }]
              : [
                  { translateX: from(Math.min(8, Math.max(-8, placement.fromX))) },
                  { translateY: from(Math.min(10, Math.max(-10, fromY))) },
                  { scale: from(0.975, 1) },
                ],
          }}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height
            if (h > 0) setHeight(h)
          }}
        >
          {!landscape && <View pointerEvents="none" style={surface} />}
          <View
            style={{
              borderRadius: landscape ? 0 : corners.card,
              overflow: 'hidden',
              flexShrink: 1,
            }}
          >
            <PopupPosition.Provider value={[placement.left, placement.line, placement.flip, measured].join('/')}>
              {children(close, placement.maxHeight, keyboard.open, landscape)}
            </PopupPosition.Provider>
          </View>
        </Animated.View>
      </View>
    </Modal>
  )
}

export type MenuItem = {
  icon: LucideIcon
  label: string
  run: () => void
  detail?: string
  divider?: boolean
  disabled?: boolean
  danger?: boolean
  keepOpen?: boolean
}
export type MenuActions = (MenuItem | false | null | undefined)[]

export function ActionMenu({
  icon: Glyph,
  label,
  actions,
  beforeOpen,
  size = 36,
  glyphSize = 19,
  nearKeyboard = false,
}: {
  icon: LucideIcon
  label: string
  actions: MenuActions
  beforeOpen?: () => void
  size?: number
  glyphSize?: number
  nearKeyboard?: boolean
}) {
  const { c, feedback } = useKit()
  const ref = useRef<React.ComponentRef<typeof View>>(null)
  const [anchor, set] = useState<AnchorRect>()
  const { width, height } = useWindowDimensions()
  const openId = useRef(0)
  const cancelWait = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    set(undefined)
  }, [width, height])
  useEffect(
    () => () => {
      openId.current++
      cancelWait.current?.()
    },
    [],
  )
  const open = () => {
    beforeOpen?.()
    cancelWait.current?.()
    const key = ++openId.current
    const measure = () =>
      ref.current?.measureInWindow((x, y, w, h) => {
        if (openId.current !== key || !w || !h) return
        feedback('select')
        set({ x, y, width: w, height: h })
      })
    if (nearKeyboard && Keyboard.isVisible()) {
      // Height may change while the software keyboard is leaving. A resize
      // should dismiss a stale popover but must not cancel the pending tap.
      const settled = () => {
        cancelWait.current?.()
        requestAnimationFrame(measure)
      }
      const wait = Keyboard.addListener('keyboardDidHide', settled)
      const timer = setTimeout(settled, 440)
      cancelWait.current = () => {
        clearTimeout(timer)
        wait.remove()
        cancelWait.current = undefined
      }
      Keyboard.dismiss()
    } else {
      Keyboard.dismiss()
      measure()
    }
  }
  return (
    <>
      <MotionPress
        ref={ref}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: !!anchor }}
        hitSlop={3}
        onPress={open}
        style={({ pressed }) => ({
          alignItems: 'center',
          justifyContent: 'center',
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: pressed || anchor ? c.hover : 'transparent',
        })}
      >
        <Glyph color={nearKeyboard ? c.secondary : c.text} size={glyphSize} strokeWidth={1.85} />
      </MotionPress>
      {anchor && <ActionPopup anchor={anchor} actions={actions} onClose={() => set(undefined)} />}
    </>
  )
}

export function ActionPopup({ anchor, actions, onClose, onStepBack }: {
  anchor: AnchorRect
  actions: MenuActions
  onClose: () => void
  onStepBack?: () => void
}) {
  const { c, feedback } = useKit()
  const { fontScale } = useWindowDimensions()
  const items = actions.filter((v): v is MenuItem => !!v)
  const compact = items.every((item) => !item.detail)
  const expected =
    12 + items.reduce((a, i) => a + Math.max(1, fontScale) * (i.detail ? 62 : 44) + (i.divider ? 9 : 0), 0)
  return (
    <AnchorPopup
      anchor={anchor}
      intent="actions"
      cardWidth={Math.min(320, (compact ? 218 : 241) * Math.max(1, fontScale))}
      estimatedHeight={expected}
      onClose={onClose}
      onStepBack={onStepBack}
    >
      {(close, maxHeight) => (
        <ScrollView
          key={onStepBack ? 'extra' : 'main'}
          style={{ maxHeight }}
          contentContainerStyle={{ padding: 6 }}
          keyboardShouldPersistTaps="handled"
          bounces={false}
        >
          {items.map(({ label: title, icon: Icon, run, divider, disabled, danger, detail, keepOpen }, i) => {
            const color = disabled ? c.muted : danger ? c.danger : c.text
            return (
              <React.Fragment key={title + i}>
                {divider && i > 0 && (
                  <View
                    style={{
                      height: StyleSheet.hairlineWidth,
                      backgroundColor: c.border,
                      marginHorizontal: 10,
                      marginVertical: 4,
                    }}
                  />
                )}
                <MotionPress
                  onPress={() => {
                    feedback('select')
                    if (keepOpen) run()
                    else close(run)
                  }}
                  disabled={disabled}
                  accessibilityState={{ disabled }}
                  accessibilityRole="menuitem"
                  accessibilityLabel={title}
                  accessibilityHint={detail}
                  style={({ pressed }) => ({
                    minHeight: 44,
                    borderRadius: innerCorner(corners.card, 6),
                    paddingVertical: 9,
                    paddingHorizontal: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 11,
                    backgroundColor: pressed ? c.hover : 'transparent',
                  })}
                >
                  <Icon size={18} strokeWidth={1.8} color={color} />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ fontSize: 15, fontWeight: '500', color }}>{title}</Text>
                    {!!detail && (
                      <Text numberOfLines={2} style={{ fontSize: 12, color: c.secondary }}>
                        {detail}
                      </Text>
                    )}
                  </View>
                </MotionPress>
              </React.Fragment>
            )
          })}
        </ScrollView>
      )}
    </AnchorPopup>
  )
}
