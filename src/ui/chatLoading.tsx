import { corners } from './corners'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Circle } from 'react-native-svg'
import { ChevronRight, Sparkles } from 'lucide-react-native'
import { FocusablePressable as Pressable } from './gestures'
import {
  EASE_OUT,
  Logo,
  RevealMotion,
  SurfaceCard,
  Txt,
  styles,
  useDelayed,
  useKit,
  useLayoutMetrics,
  usePresence,
  useRotation,
  useScalePress,
  usePress,
} from './kit'
import { useAppActive, useElapsed, useScreenFocused, useSecondClock } from './motionClock'
import { SHIMMER_PAUSE_MS, SHIMMER_SWEEP_MS, reasoningSummary, reasoningTail, sanitizeStatusText } from './streamMotion'

/**
 * Pause decorative looping motion whenever the screen is blurred,
 * the app is backgrounded, or the user prefers reduced motion.
 * Registers zero listeners when `enabled` is false.
 */
export function useMotionActive(enabled = true): boolean {
  const { reduceMotion } = useKit()
  const active = enabled && !reduceMotion
  const focused = useScreenFocused(active)
  const appActive = useAppActive(active)
  return active && focused && appActive
}

/**
 * Precision rounded-cap arc spinner using 100% native-driver rotation.
 * Crisp from 12px inline labels up to 32px connection states.
 */
export const ThinkingOrb = memo(function ThinkingOrb({ size = 18, color }: { size?: number; color?: string }) {
  const { c } = useKit()
  const active = useMotionActive(true)
  const ink = color ?? c.accent
  const [spin] = useState(() => new Animated.Value(0))
  const rotateStyle = useMemo(
    () => [
      {
        rotate: spin.interpolate({
          inputRange: [0, 1],
          outputRange: ['0deg', '360deg'],
        }),
      },
    ],
    [spin],
  )

  useEffect(() => {
    if (!active) {
      spin.setValue(0)
      return
    }
    spin.setValue(0)
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 860,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [active, spin])

  const stroke = Math.max(1.5, Math.min(2.4, Number((size * 0.125).toFixed(2))))
  const radius = (size - stroke) / 2
  const center = size / 2
  const circumference = 2 * Math.PI * radius
  const arc = circumference * 0.3

  return (
    <View
      pointerEvents="none"
      style={[styles.centered, { width: size, height: size, flexShrink: 0 }]}
    >
      <Animated.View
        style={{
          width: size,
          height: size,
          transform: active ? rotateStyle : undefined,
        }}
      >
        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} accessible={false}>
          <Circle
            cx={center}
            cy={center}
            r={radius}
            stroke={ink}
            strokeOpacity={0.18}
            strokeWidth={stroke}
            fill="none"
          />
          <Circle
            cx={center}
            cy={center}
            r={radius}
            stroke={ink}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${arc} ${circumference}`}
            fill="none"
          />
        </Svg>
      </Animated.View>
    </View>
  )
})

/**
 * Soft native-driver shimmer label synchronized to T3 Code Mobile's
 * 1350ms sweep + 1450ms pause cadence. Preserves exact CJK/Latin kerning
 * and ellipsis without requiring native MaskedView.
 */
export const ShimmerLabel = memo(function ShimmerLabel({
  text,
  fontSize = 13.5,
  lineHeight = 19,
  color,
  highlightColor,
  weight = '500',
}: {
  text: string
  fontSize?: number
  lineHeight?: number
  color?: string
  highlightColor?: string
  weight?: '400' | '500' | '600'
}) {
  const { c } = useKit()
  const active = useMotionActive(true)
  const [sweep] = useState(() => new Animated.Value(0))
  const shimmerOpacity = useMemo(
    () =>
      sweep.interpolate({
        inputRange: [0, 1],
        outputRange: [0.16, 0.92],
      }),
    [sweep],
  )

  useEffect(() => {
    if (!active) {
      sweep.setValue(0)
      return
    }
    const half = Math.round(SHIMMER_SWEEP_MS / 2)
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sweep, {
          toValue: 1,
          duration: half,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(sweep, {
          toValue: 0,
          duration: SHIMMER_SWEEP_MS - half,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.delay(SHIMMER_PAUSE_MS),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [active, sweep])

  const baseInk = color ?? c.muted
  const brightInk = highlightColor ?? c.text
  const textStyle = {
    fontSize,
    lineHeight,
    fontWeight: weight,
  } as const

  return (
    <View style={{ flexShrink: 1, minWidth: 0, position: 'relative' }}>
      <Txt
        kind="meta"
        numberOfLines={1}
        ellipsizeMode="tail"
        style={[textStyle, { color: baseInk }]}
      >
        {text}
      </Txt>
      {active && (
        <Animated.Text
          pointerEvents="none"
          numberOfLines={1}
          ellipsizeMode="tail"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            StyleSheet.absoluteFill,
            styles.meta,
            textStyle,
            {
              color: brightInk,
              opacity: shimmerOpacity,
            },
          ]}
        >
          {text}
        </Animated.Text>
      )}
    </View>
  )
})

export type SyncPillTone = 'sync' | 'warning' | 'danger'

function SyncStatusPillInner({
  visible,
  label,
  tone,
  actionLabel,
  onAction,
  placement,
  bottomOffset = 16,
  onHidden,
}: {
  visible: boolean
  label: string
  tone: SyncPillTone
  actionLabel?: string
  onAction?: () => void
  placement: 'top' | 'bottom'
  bottomOffset?: number
  onHidden: () => void
}) {
  const { c, dark, reduceMotion } = useKit()
  const presence = usePresence(visible, reduceMotion, {
    enterDuration: 200,
    exitDuration: 150,
    animateOnMount: true,
  })

  useEffect(() => {
    if (!visible && !presence.mounted) onHidden()
  }, [visible, presence.mounted, onHidden])

  if (!presence.mounted) return null

  const translateY = presence.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [placement === 'top' ? -8 : 10, 0],
  })
  const scale = presence.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1],
  })
  const hasAction = Boolean(actionLabel && onAction)
  const borderColor =
    tone === 'danger' ? c.danger : tone === 'warning' ? c.warning : c.border

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        ...(placement === 'top' ? { top: 10 } : { bottom: bottomOffset }),
        left: 0,
        right: 0,
        zIndex: 20,
        alignItems: 'center',
      }}
    >
      <Animated.View
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        style={[
          styles.row,
          {
            height: 32,
            paddingLeft: 11,
            paddingRight: hasAction ? 4 : 13,
            gap: 8,
            borderRadius: corners.pill,
            borderCurve: 'continuous',
            backgroundColor: dark ? c.surface : c.elevated,
            borderWidth: 1,
            borderColor,
            shadowColor: '#000',
            shadowOpacity: dark ? 0.42 : 0.1,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
            opacity: presence.progress,
            transform: reduceMotion ? undefined : [{ translateY }, { scale }],
          },
        ]}
      >
        {tone === 'sync' ? (
          <ThinkingOrb size={13} color={c.muted} />
        ) : (
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: tone === 'danger' ? c.danger : c.warning,
            }}
          />
        )}
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{
            fontSize: 12,
            lineHeight: 15,
            fontWeight: '600',
            color: c.text,
          }}
        >
          {label}
        </Txt>
        {hasAction && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            onPress={onAction}
            hitSlop={6}
            style={({ pressed }) => ({
              height: 22,
              paddingHorizontal: 9,
              borderRadius: corners.pill,
              justifyContent: 'center',
              alignItems: 'center',
              backgroundColor: pressed ? c.hover : dark ? c.hover : c.surface,
            })}
          >
            <Txt
              kind="meta"
              numberOfLines={1}
              style={{ fontSize: 11.5, lineHeight: 14, fontWeight: '600', color: c.text }}
            >
              {actionLabel}
            </Txt>
          </Pressable>
        )}
      </Animated.View>
    </View>
  )
}

/**
 * Top-centered solid floating capsule pill for conversation sync and connection states.
 * Never shifts layout or blocks scrolling/reading cached messages underneath.
 */
export const ConversationSyncPill = memo(function ConversationSyncPill({
  visible,
  label,
  tone,
  paused = false,
  actionLabel,
  onAction,
  onRetry,
}: {
  visible: boolean
  label?: string
  tone?: SyncPillTone
  paused?: boolean
  actionLabel?: string
  onAction?: () => void
  onRetry?: () => void
}) {
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) setMounted(true)
  const handleHidden = useCallback(() => setMounted(false), [])
  if (!mounted) return null
  const resolvedTone: SyncPillTone = tone ?? (paused ? 'danger' : 'sync')
  const resolvedLabel = label ?? (paused ? 'Sync paused' : 'Syncing…')
  const resolvedAction = onAction ?? onRetry
  const resolvedActionLabel = actionLabel ?? (resolvedAction ? 'Retry' : undefined)
  return (
    <SyncStatusPillInner
      visible={visible}
      label={resolvedLabel}
      tone={resolvedTone}
      actionLabel={resolvedActionLabel}
      onAction={resolvedAction}
      placement="top"
      onHidden={handleHidden}
    />
  )
})

/**
 * Bottom-centered solid floating capsule pill for list/detail screen sync & reconnect states.
 * Sits cleanly above the floating tab dock (when `aboveDock` is true) or safe-area bottom inset.
 */
export const BottomSyncPill = memo(function BottomSyncPill({
  visible,
  label = 'Syncing…',
  tone = 'sync',
  aboveDock = false,
  actionLabel,
  onAction,
}: {
  visible: boolean
  label?: string
  tone?: SyncPillTone
  aboveDock?: boolean
  actionLabel?: string
  onAction?: () => void
}) {
  const insets = useSafeAreaInsets()
  const { rail } = useLayoutMetrics()
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) setMounted(true)
  const handleHidden = useCallback(() => setMounted(false), [])
  if (!mounted) return null
  const bottomOffset = (aboveDock && !rail ? 86 : 16) + insets.bottom
  return (
    <SyncStatusPillInner
      visible={visible}
      label={label}
      tone={tone}
      actionLabel={actionLabel}
      onAction={onAction}
      placement="bottom"
      bottomOffset={bottomOffset}
      onHidden={handleHidden}
    />
  )
})

function useSkeletonPulse(enabled: boolean): Animated.AnimatedInterpolation<number> | number {
  const active = useMotionActive(enabled)
  const [pulse] = useState(() => new Animated.Value(0))
  const opacity = useMemo(
    () => pulse.interpolate({ inputRange: [0, 1], outputRange: [0.34, 0.72] }),
    [pulse],
  )

  useEffect(() => {
    if (!active) {
      pulse.setValue(0)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 950,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 950,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [active, pulse])

  return active ? opacity : 0.52
}

function SkeletonBar({
  width,
  height = 13,
  radius = 7,
  color,
}: {
  width: `${number}%` | number
  height?: number
  radius?: number
  color: string
}) {
  return (
    <View
      style={{
        width,
        height,
        borderRadius: radius,
        borderCurve: 'continuous',
        backgroundColor: color,
      }}
    />
  )
}

/**
 * Cold-open chat skeleton: minimal, airy message silhouettes with a 110ms fade-in
 * so fast local cache hits never flash placeholders.
 */
export const ChatSkeleton = memo(function ChatSkeleton() {
  const { c, reduceMotion } = useKit()
  const visible = useDelayed(true, 110)
  const opacity = useSkeletonPulse(visible)
  const [enter] = useState(() => new Animated.Value(0))
  const tone = c.hover
  const softTone = c.surface

  useEffect(() => {
    if (!visible) {
      enter.setValue(0)
      return
    }
    if (reduceMotion) {
      enter.setValue(1)
      return
    }
    Animated.timing(enter, {
      toValue: 1,
      duration: 180,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [visible, reduceMotion, enter])

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ paddingHorizontal: 16, paddingVertical: 16, gap: 22, opacity: enter }}
    >
      <Animated.View style={{ gap: 22, opacity }}>
        {/* User bubble */}
        <View
          style={{
            alignSelf: 'flex-end',
            width: '56%',
            borderRadius: corners.card,
            borderCurve: 'continuous',
            backgroundColor: softTone,
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 7,
          }}
        >
          <SkeletonBar width="88%" height={11} radius={5.5} color={tone} />
          <SkeletonBar width="50%" height={11} radius={5.5} color={tone} />
        </View>

        {/* Assistant prose */}
        <View style={{ gap: 9, paddingRight: 18 }}>
          <SkeletonBar width="92%" height={11} radius={5.5} color={tone} />
          <SkeletonBar width="82%" height={11} radius={5.5} color={softTone} />
          <SkeletonBar width="60%" height={11} radius={5.5} color={softTone} />
        </View>

        {/* Second user bubble */}
        <View
          style={{
            alignSelf: 'flex-end',
            width: '44%',
            borderRadius: corners.card,
            borderCurve: 'continuous',
            backgroundColor: softTone,
            paddingHorizontal: 14,
            paddingVertical: 11,
          }}
        >
          <SkeletonBar width="78%" height={11} radius={5.5} color={tone} />
        </View>

        {/* Second assistant prose */}
        <View style={{ gap: 9, paddingRight: 28 }}>
          <SkeletonBar width="76%" height={11} radius={5.5} color={tone} />
          <SkeletonBar width="46%" height={11} radius={5.5} color={softTone} />
        </View>
      </Animated.View>
    </Animated.View>
  )
})

/**
 * Fixed-height (52px) older-history loader matching the exact slot height of
 * the "Load older messages" button so scrolling upward causes zero height jump.
 */
export const OlderHistorySkeleton = memo(function OlderHistorySkeleton() {
  const { c, t } = useKit()

  return (
    <View
      style={[
        styles.row,
        {
          height: 52,
          paddingHorizontal: 16,
          justifyContent: 'center',
          gap: 8,
        },
      ]}
    >
      <ThinkingOrb size={14} color={c.muted} />
      <Txt
        kind="meta"
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{ fontSize: 12.5, lineHeight: 17, color: c.muted, flexShrink: 1, minWidth: 0 }}
      >
        {t('正在加载更早消息…', 'Loading older messages…')}
      </Txt>
    </View>
  )
})

/**
 * Strictly single-line in-stream live activity indicator (ThinkingOrb + ShimmerLabel + timer).
 * Shown seamlessly in the assistant's slot before the first text token arrives or during retries.
 */
export const LiveTurnIndicator = memo(function LiveTurnIndicator({
  label,
  detail,
  since,
  retryAtMs,
  color,
  compact = false,
  leading,
  divider = false,
}: {
  label: string
  detail?: string
  since?: number
  retryAtMs?: number
  color?: string
  compact?: boolean
  leading?: ReactNode
  divider?: boolean
}) {
  const { c } = useKit()
  const elapsed = useElapsed(since, !retryAtMs)
  const retryNow = useSecondClock(Boolean(retryAtMs))
  const currentNow = retryNow > 0 ? retryNow : Date.now()
  const retrySecs = retryAtMs ? Math.max(0, Math.ceil((retryAtMs - currentNow) / 1000)) : 0
  const metaText = retryAtMs ? (retrySecs > 0 ? `· ${retrySecs}s` : undefined) : elapsed
  const ink = color ?? c.accent
  const cleanLabel = sanitizeStatusText(label) ?? label
  const cleanDetail = detail ? sanitizeStatusText(detail) : undefined
  const inlineLabel =
    cleanDetail && cleanDetail.toLowerCase() !== cleanLabel.toLowerCase()
      ? `${cleanLabel} · ${cleanDetail}`
      : cleanLabel

  const hasBotHeader = Boolean(leading || divider)

  const row = (
    <View
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
      style={[
        styles.row,
        {
          gap: leading ? 7 : compact ? 7 : 8,
          minHeight: hasBotHeader ? 30 : undefined,
          paddingVertical: hasBotHeader ? 3 : compact ? 3 : 6,
          alignSelf: hasBotHeader ? 'stretch' : 'flex-start',
          maxWidth: '100%',
        },
      ]}
    >
      {leading && (
        <View style={[styles.centered, { flexShrink: 0 }]}>
          {leading}
        </View>
      )}
      {hasBotHeader ? (
        <View style={[styles.centered, { width: 18, height: 18 }]}>
          <ThinkingOrb size={14} color={ink} />
        </View>
      ) : (
        <ThinkingOrb size={compact ? 15 : 17} color={ink} />
      )}
      <ShimmerLabel
        text={inlineLabel}
        fontSize={hasBotHeader ? 13.5 : compact ? 13 : 13.5}
        lineHeight={hasBotHeader ? 19 : compact ? 18 : 19}
        color={hasBotHeader ? c.secondary : c.muted}
        highlightColor={c.text}
      />
      {!!metaText && (
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{
            color: c.muted,
            fontSize: hasBotHeader ? 12 : compact ? 12 : 12.5,
            lineHeight: hasBotHeader ? 19 : compact ? 18 : 19,
            fontVariant: ['tabular-nums'],
            flexShrink: 0,
          }}
        >
          {metaText}
        </Txt>
      )}
    </View>
  )

  if (!divider) return row

  return (
    <View style={{ width: '100%', marginBottom: 2 }}>
      {row}
      <View
        pointerEvents="none"
        style={{
          height: 1,
          backgroundColor: c.border,
          marginTop: 5,
        }}
      />
    </View>
  )
})

/**
 * dsh-Go inspired 3-line fixed-height live reasoning window that seamlessly
 * folds into a single-line summary pill once main answer text starts or the
 * turn completes. Tap anytime to inspect the full thought process.
 */
export const ThinkingPill = memo(function ThinkingPill({
  reasoning,
  active,
  since,
  color,
}: {
  reasoning: string
  active: boolean
  since?: number
  color?: string
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const [expanded, setExpanded] = useState(false)
  const userToggledRef = useRef(false)
  const wasActiveRef = useRef(active)
  const elapsed = useElapsed(since, active)
  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.975)

  useEffect(() => {
    const prev = wasActiveRef.current
    wasActiveRef.current = active
    if (prev && !active) {
      if (!userToggledRef.current) setExpanded(false)
    }
  }, [active])

  const press = usePress(() => {
    feedback('select')
    userToggledRef.current = true
    setExpanded((v) => !v)
  })

  const ink = color ?? c.accent
  const tail = active && !expanded ? reasoningTail(reasoning, 3) : ''
  const summary = !active ? reasoningSummary(reasoning, t) : ''

  return (
    <View style={{ gap: 6, alignSelf: active || expanded ? 'stretch' : 'flex-start', maxWidth: '100%' }}>
      <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          {...press}
          onPressIn={() => {
            press.onPressIn?.()
            springPress.onPressIn()
          }}
          onPressOut={springPress.onPressOut}
          style={({ pressed }) => ({
            borderRadius: corners.inset,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: active ? c.softLine : c.border,
            paddingHorizontal: 11,
            paddingVertical: active ? 8 : 6,
            gap: active && !!tail ? 6 : 0,
          })}
        >
          <View style={[styles.row, { gap: 6, minHeight: 22 }]}>
            {active ? (
              <ThinkingOrb size={15} color={ink} />
            ) : (
              <Sparkles size={13.5} strokeWidth={1.75} color={c.muted} />
            )}
            {active ? (
              <ShimmerLabel
                text={t('正在思考', 'Thinking')}
                fontSize={13}
                lineHeight={18}
                color={c.secondary}
                highlightColor={c.text}
              />
            ) : (
              <Txt
                kind="meta"
                numberOfLines={1}
                style={{ fontSize: 13, lineHeight: 18, fontWeight: '500', color: c.secondary, flexShrink: 1 }}
              >
                {summary !== t('思考过程', 'Thought process')
                  ? `${t('思考过程', 'Thought')} · ${summary}`
                  : summary}
              </Txt>
            )}
            {active && !!elapsed && (
              <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted, fontVariant: ['tabular-nums'], flexShrink: 0 }}>
                {elapsed}
              </Txt>
            )}
            <View style={{ flex: active ? 1 : 0 }} />
            <Animated.View style={chevronStyle}>
              <ChevronRight size={14} strokeWidth={1.75} color={c.muted} />
            </Animated.View>
          </View>
          {active && !!tail && !expanded && (
            <Txt
              kind="meta"
              numberOfLines={3}
              style={{
                fontSize: 12.5,
                lineHeight: 18,
                color: c.muted,
                paddingLeft: 21,
              }}
            >
              {tail}
            </Txt>
          )}
        </Pressable>
      </Animated.View>
      {expanded && (
        <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
          <View
            style={{
              backgroundColor: c.surface,
              borderRadius: corners.card,
              borderCurve: 'continuous',
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.border,
              paddingHorizontal: 12,
              paddingVertical: 10,
            }}
          >
            <ScrollView nestedScrollEnabled style={{ maxHeight: 260 }}>
              <Txt kind="meta" selectable style={{ fontSize: 13, lineHeight: 19.5, color: c.secondary }}>
                {reasoning}
              </Txt>
            </ScrollView>
          </View>
        </RevealMotion>
      )}
    </View>
  )
})

function FirstTokenHandoffAnimated({ children }: { children: ReactNode }) {
  const [progress] = useState(() => new Animated.Value(0))

  useEffect(() => {
    Animated.timing(progress, {
      toValue: 1,
      duration: 140,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [progress])

  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [3, 0],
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
 * Gentle 140ms Thinking -> First-Token hand-off reveal (inspired by dsh-Go _handOff).
 * Keeps root wrapper stable once mounted so streaming never remounts Reply.
 * Allocates zero Animated.Value nodes for the 99% historical (`animate=false`) case.
 */
export function FirstTokenHandoff({
  animate,
  children,
}: {
  animate: boolean
  children: ReactNode
}) {
  const { reduceMotion } = useKit()
  const [shouldAnimate] = useState(() => animate && !reduceMotion)
  if (!shouldAnimate) return <>{children}</>
  return <FirstTokenHandoffAnimated>{children}</FirstTokenHandoffAnimated>
}

/**
 * Live active tool strip shown while a streaming turn is executing tools.
 * Tappable to expand full arguments/output; automatically transitions into
 * compact TurnFold when streaming ends.
 */
export const ActiveToolCard = memo(function ActiveToolCard({
  label,
  detail,
  countText,
  expanded,
  toggle,
}: {
  label: string
  detail?: string
  countText?: string
  expanded: boolean
  toggle: () => void
}) {
  const { c, feedback, reduceMotion } = useKit()
  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.975)
  const press = usePress(() => {
    feedback('select')
    toggle()
  })

  return (
    <Animated.View style={{ alignSelf: 'stretch', transform: [{ scale: springPress.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          {
            minHeight: 40,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: corners.pill,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.softLine,
            gap: 8,
          },
        ]}
      >
        <ThinkingOrb size={16} color={c.sky} />
        <View style={[styles.row, { flex: 1, minWidth: 0, gap: 6 }]}>
          <ShimmerLabel
            text={label}
            fontSize={13}
            lineHeight={18}
            color={c.secondary}
            highlightColor={c.text}
            weight="500"
          />
          {!!detail && !expanded && (
            <Txt
              kind="mono"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: c.muted }}
            >
              {detail}
            </Txt>
          )}
          {!!countText && (
            <Txt
              kind="meta"
              numberOfLines={1}
              style={{
                fontSize: 11.5,
                color: c.muted,
                fontVariant: ['tabular-nums'],
                flexShrink: 0,
              }}
            >
              {countText}
            </Txt>
          )}
        </View>
        <Animated.View style={chevronStyle}>
          <ChevronRight size={14} strokeWidth={1.75} color={c.muted} />
        </Animated.View>
      </Pressable>
    </Animated.View>
  )
})

const inlineCursorTextStyle = {
  fontWeight: '700' as const,
} as const

/**
 * Subtle breathing vertical streaming cursor attached to the trailing edge
 * of live assistant text while tokens are arriving.
 * Pass `inline` when rendering directly inside a `<Text>`/`<Txt>` span so it
 * sits right at the end of the active text line without jumping to a new line.
 */
export const StreamingCursor = memo(function StreamingCursor({ inline = false }: { inline?: boolean } = {}) {
  const { c } = useKit()
  const active = useMotionActive(true)
  const [opacity] = useState(() => new Animated.Value(0.85))

  useEffect(() => {
    if (!active) {
      opacity.setValue(0.8)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.22,
          duration: 460,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(opacity, {
          toValue: 0.92,
          duration: 460,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [active, opacity])

  if (inline) {
    // Pure Animated.Text inside <Text> inherits exact font metrics & baseline across iOS and Android Fabric,
    // avoiding inline-<View> line-height jitter while keeping native-driver opacity pulse.
    return (
      <Animated.Text
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[inlineCursorTextStyle, { color: c.accent, opacity }]}
      >
        {'\u2009▎'}
      </Animated.Text>
    )
  }

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 2.5,
        height: 15,
        borderRadius: corners.pill,
        backgroundColor: c.accent,
        opacity,
      }}
    />
  )
})

function StreamEntryAnimated({
  fromUser,
  children,
}: {
  fromUser: boolean
  children: ReactNode
}) {
  const [progress] = useState(() => new Animated.Value(0))

  useEffect(() => {
    Animated.timing(progress, {
      toValue: 1,
      duration: fromUser ? 180 : 200,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [fromUser, progress])

  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [fromUser ? 9 : 6, 0],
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
 * Lightweight entry motion ONLY for live messages arriving during the session.
 * Locks its wrapper choice on initial mount so changing `animate` after the TTL
 * never unmounts/remounts an active streaming MessageRow subtree, and allocates
 * zero Animated.Value nodes for historical messages during FlatList scrolling.
 */
export function StreamEntryMotion({
  animate,
  fromUser,
  children,
}: {
  animate: boolean
  fromUser: boolean
  children: ReactNode
}) {
  const { reduceMotion } = useKit()
  const [shouldAnimate] = useState(() => animate && !reduceMotion)
  // Always return a single root View so inverted VirtualizedListCellRenderer's
  // `flexDirection: 'column-reverse'` never reverses timestampDivider / bubble / compaction children!
  if (!shouldAnimate) return <View>{children}</View>
  return <StreamEntryAnimated fromUser={fromUser}>{children}</StreamEntryAnimated>
}

export type LoadingVariant = 'rows' | 'code' | 'cards' | 'inline'

/**
 * Quiet, height-stable section skeleton used across lists, code readers,
 * metric cards, and inline lookups. Keeps identical geometry before and after
 * the 130ms fade-in delay so sheets and sections never jump vertically.
 */
export function SectionSkeleton({
  variant = 'rows',
  label,
  inset = true,
}: {
  variant?: LoadingVariant
  label?: string
  inset?: boolean
}) {
  const { c, t, reduceMotion } = useKit()
  const visible = useDelayed(true, 130)
  const opacity = useSkeletonPulse(visible)
  const [enter] = useState(() => new Animated.Value(0))

  useEffect(() => {
    if (!visible) {
      enter.setValue(0)
      return
    }
    if (reduceMotion) {
      enter.setValue(1)
      return
    }
    Animated.timing(enter, {
      toValue: 1,
      duration: 180,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [visible, reduceMotion, enter])

  const statusLabel =
    label ??
    (variant === 'code'
      ? t('正在读取内容…', 'Reading content…')
      : variant === 'cards'
        ? t('正在加载数据…', 'Loading data…')
        : t('正在同步…', 'Syncing…'))
  const padX = inset ? 20 : 0

  if (variant === 'inline') {
    return (
      <Animated.View
        accessibilityRole="progressbar"
        accessibilityLabel={statusLabel}
        accessibilityLiveRegion="polite"
        style={[
          styles.row,
          {
            height: 36,
            paddingHorizontal: padX,
            gap: 8,
            opacity: enter,
          },
        ]}
      >
        <ThinkingOrb size={14} color={c.muted} />
        <Txt
          kind="meta"
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ fontSize: 13, lineHeight: 18, color: c.muted, flexShrink: 1, minWidth: 0 }}
        >
          {statusLabel}
        </Txt>
      </Animated.View>
    )
  }

  const tone = c.hover
  const softTone = c.surface

  return (
    <Animated.View
      accessibilityRole="progressbar"
      accessibilityLabel={statusLabel}
      accessibilityLiveRegion="polite"
      style={{
        paddingHorizontal: padX,
        paddingVertical: 10,
        opacity: enter,
      }}
    >
      {variant === 'code' ? (
        <Animated.View style={{ opacity }} pointerEvents="none">
          <SurfaceCard style={{ padding: 14, gap: 9, borderRadius: corners.field }}>
            <SkeletonBar width="34%" height={10} radius={5} color={tone} />
            <SkeletonBar width="86%" height={10} radius={5} color={softTone} />
            <SkeletonBar width="72%" height={10} radius={5} color={softTone} />
            <SkeletonBar width="90%" height={10} radius={5} color={tone} />
            <SkeletonBar width="60%" height={10} radius={5} color={softTone} />
          </SurfaceCard>
        </Animated.View>
      ) : variant === 'cards' ? (
        <Animated.View style={{ gap: 10, opacity }} pointerEvents="none">
          {(['68%', '54%'] as const).map((w, idx) => (
            <SurfaceCard key={idx} style={{ padding: 14, gap: 9, borderRadius: corners.field }}>
              <SkeletonBar width="32%" height={10} radius={5} color={softTone} />
              <SkeletonBar width={w} height={16} radius={6} color={tone} />
              <SkeletonBar width="80%" height={10} radius={5} color={softTone} />
            </SurfaceCard>
          ))}
        </Animated.View>
      ) : (
        <Animated.View style={{ opacity }} pointerEvents="none">
          {([
            ['58%', '76%'],
            ['46%', '62%'],
            ['54%', '44%'],
          ] as const).map(([titleW, subW], idx, arr) => (
            <View
              key={idx}
              style={[
                styles.row,
                {
                  gap: 10,
                  minHeight: 58,
                  paddingVertical: 11,
                  borderBottomWidth: idx < arr.length - 1 ? StyleSheet.hairlineWidth : 0,
                  borderColor: c.border,
                },
              ]}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  flexShrink: 0,
                  borderRadius: corners.icon,
                  borderCurve: 'continuous',
                  backgroundColor: softTone,
                }}
              />
              <View style={{ flex: 1, gap: 7 }}>
                <SkeletonBar width={titleW} height={13} radius={6} color={tone} />
                <SkeletonBar width={subW} height={10.5} radius={5} color={softTone} />
              </View>
            </View>
          ))}
        </Animated.View>
      )}
    </Animated.View>
  )
}

/**
 * Interactive card / image placeholder skeleton used inside RichMedia cards.
 */
export const MediaTileSkeleton = memo(function MediaTileSkeleton({
  height = 148,
  label,
  compact = false,
}: {
  height?: number
  label?: string
  compact?: boolean
}) {
  const { c } = useKit()
  const opacity = useSkeletonPulse(true)
  if (compact) {
    return (
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.centered,
          { backgroundColor: c.surface, opacity, padding: 12, gap: 8 },
        ]}
      >
        <View
          style={{
            width: 30,
            height: 30,
            borderRadius: corners.icon,
            borderCurve: 'continuous',
            backgroundColor: c.hover,
          }}
        />
        <SkeletonBar width="64%" height={9} radius={4} color={c.hover} />
      </Animated.View>
    )
  }
  return (
    <View style={{ minHeight: height, padding: 16, justifyContent: 'space-between', gap: 14 }}>
      <Animated.View pointerEvents="none" style={{ gap: 10, opacity }}>
        <SkeletonBar width="48%" height={13} radius={6} color={c.hover} />
        <SkeletonBar width="88%" height={11} radius={5} color={c.surface} />
        <SkeletonBar width="72%" height={11} radius={5} color={c.surface} />
      </Animated.View>
      {!!label && (
        <View style={[styles.row, { gap: 8 }]}>
          <ThinkingOrb size={15} color={c.accent} />
          <ShimmerLabel text={label} fontSize={12.5} lineHeight={17} />
        </View>
      )}
    </View>
  )
})

/**
 * Quiet cold-launch splash shown only when initial storage/route restoration
 * takes longer than 160ms, preventing blank white/dark flashes or raw spinners.
 */
export function LaunchSplash() {
  const { c, reduceMotion } = useKit()
  const visible = useDelayed(true, 160)
  const active = useMotionActive(visible)
  const [enter] = useState(() => new Animated.Value(0))
  const [breathe] = useState(() => new Animated.Value(0))

  useEffect(() => {
    if (!visible) return
    if (reduceMotion) {
      enter.setValue(1)
      return
    }
    Animated.timing(enter, {
      toValue: 1,
      duration: 210,
      easing: EASE_OUT,
      useNativeDriver: true,
      isInteraction: false,
    }).start()
  }, [visible, reduceMotion, enter])

  useEffect(() => {
    if (!active) {
      breathe.setValue(0)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, {
          toValue: 1,
          duration: 1300,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(breathe, {
          toValue: 0,
          duration: 1300,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [active, breathe])

  if (!visible) return <View style={[styles.page, { backgroundColor: c.bg }]} />

  return (
    <View style={[styles.page, styles.centered, { backgroundColor: c.bg }]}>
      <Animated.View
        style={[
          styles.centered,
          {
            width: 64,
            height: 64,
            opacity: enter,
            transform: [
              {
                scale: enter.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.95, 1],
                }),
              },
            ],
          },
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: 60,
            height: 60,
            borderRadius: corners.card,
            borderCurve: 'continuous',
            backgroundColor: c.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            opacity: active
              ? breathe.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] })
              : 0.8,
            transform: [
              {
                scale: active
                  ? breathe.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1.04] })
                  : 1,
              },
            ],
          }}
        />
        <Logo size={32} />
      </Animated.View>
    </View>
  )
}
