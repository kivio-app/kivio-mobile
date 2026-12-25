import { corners } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import { MotionPress as Pressable } from './phoneMotion'
import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View, type GestureResponderEvent } from 'react-native'
import { ChevronRight, Minus, Plus, RotateCcw } from 'lucide-react-native'
import { useKit } from './kit'
import { effortInk } from './desktopPalette'
import { compactEffort, EffortGrip, effortTitle, type EffortOption } from './phoneSelection'
import { LiquidTrack } from './liquidTrack'
import { EndImpact } from './liquidMotion'

export const railPadding = 12
export const railHeader = 48
export const railHeight = 54
type Grip = { gesture: EffortGrip; signature: string }
export function EffortSlider({
  steps,
  reset,
  model,
  switchModel,
  external,
  compact = false,
}: {
  steps: EffortOption[]
  reset: EffortOption | undefined
  model: string
  switchModel?: () => void
  external?: number
  compact?: boolean
}) {
  const { c, dark, t, feedback, reduceMotion } = useKit()
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const [width, measure] = useState(0)
  const [drag, preview] = useState<number>()
  const [burst, burstOnce] = useState(0)
  const touch = useRef<Grip | undefined>(undefined)
  const selected = steps.findIndex((s) => s.checked)
  const index = drag ?? external ?? selected
  const count = steps.length
  const nearest =
    drag !== undefined
      ? (touch.current?.gesture.hit ?? Math.round(index))
      : Math.min(count - 1, Math.round(index))
  const step = steps[nearest] ?? reset
  const signature = JSON.stringify([model, steps.map((s) => s.key)])
  const impact = useRef(new EndImpact(selected === count - 1))
  const held = drag !== undefined || external !== undefined
  const active = compactEffort(step?.key ?? 'default')
  const title = effortTitle(step?.key ?? 'default')
  const tone = effortInk(step?.key ?? 'default', c, dark)
  const ratio = count === 1 ? (index < 0 ? 0 : 1) : Math.max(0, index) / Math.max(1, count - 1)
  useEffect(() => {
    touch.current = undefined
    preview(undefined)
    impact.current = new EndImpact(selected === count - 1)
  }, [signature, count])
  useEffect(() => {
    if (!touch.current) impact.current = new EndImpact(selected === count - 1)
  }, [selected, count])
  function strike(x: number) {
    if (count < 2 || !impact.current.sample(x, Date.now())) return false
    if (!reduceMotion) burstOnce((v) => v + 1)
    feedback('confirm')
    return true
  }
  useEffect(() => {
    if (external !== undefined && count > 1) strike(external / (count - 1))
  }, [external, count])
  if (!count)
    return compact ? null : (
      <Pressable
        accessibilityRole="button"
        onPress={switchModel}
        style={({ pressed }) => [styles.only, { backgroundColor: pressed ? c.hover : 'transparent' }]}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: '600' }}>DEFAULT</Text>
          <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12 }}>
            {t('使用模型默认设置', 'Use the model default')}
          </Text>
        </View>
        <ChevronRight size={15} color={c.muted} />
      </Pressable>
    )
  const commit = (i: number, signal = true) => {
    const next = i < 0 ? reset : steps[i]
    if (!next) return
    if (signal && !strike(i / Math.max(1, count - 1))) feedback('select')
    if (next.checked) return
    next.run()
  }
  const move = (e: GestureResponderEvent) => {
    const point = touch.current
    if (!point || point.signature !== signature) return
    const { pageX, touches } = e.nativeEvent
    if (touches?.length > 1) {
      touch.current = undefined
      preview(undefined)
      return
    }
    const old = point.gesture.hit
    const hit = point.gesture.sample(pageX)
    const position = point.gesture.position
    const impactNow = strike(position / Math.max(1, count - 1))
    if (old !== hit && !impactNow && hit !== count - 1) feedback('select')
    preview(position)
  }
  const adjust = (delta: number) => commit(nearest + delta)
  const arrow = (delta: number) => {
    const I = delta < 0 ? Minus : Plus
    const disabled = !steps[nearest + delta]
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          delta < 0 ? t('降低思考强度', 'Decrease effort') : t('提高思考强度', 'Increase effort')
        }
        disabled={disabled}
        onPress={() => adjust(delta)}
        style={({ pressed }) => [
          styles.arrow,
          { opacity: disabled ? 0.27 : pressed ? 0.55 : 1, backgroundColor: pressed ? c.hover : 'transparent' },
        ]}
      >
        <I size={17} strokeWidth={1.8} color={c.muted} />
      </Pressable>
    )
  }
  const label = (
    <Pressable
      accessibilityRole="button"
      disabled={nearest < 0}
      accessibilityLabel={t('恢复模型默认强度', 'Restore model default')}
      onPress={() => commit(-1)}
      hitSlop={compact ? 4 : 3}
      style={({ pressed }) => [
        styles.label,
        { opacity: pressed ? 0.65 : 1, width: compact ? 75 : undefined, maxWidth: '100%' },
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.23}
        style={{
          fontWeight: '600',
          fontSize: compact ? 13 : 17,
          color: tone,
          flexShrink: 1,
          letterSpacing: -0.23,
        }}
      >
        {title}
      </Text>
      {nearest >= 0 && <RotateCcw size={compact ? 12 : 13} strokeWidth={1.85} color={c.muted} />}
    </Pressable>
  )
  const rail = (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t('思考强度', 'Reasoning effort')}
      accessibilityValue={
        nearest < 0
          ? { text: reset?.title ?? 'DEFAULT' }
          : { min: 0, max: count - 1, now: nearest, text: step?.title }
      }
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        const key = e.nativeEvent.actionName
        if (key === 'increment' || key === 'decrement') adjust(key === 'increment' ? 1 : -1)
      }}
      style={{
        height: railHeight,
        justifyContent: 'center',
        flex: compact ? 1 : undefined,
        opacity: width ? 1 : 0,
      }}
      onLayout={(e) => measure(e.nativeEvent.layout.width)}
      onTouchStart={reserveSwipe}
      onStartShouldSetResponder={() => width > 0}
      onResponderGrant={(e) => {
        const p = e.nativeEvent
        touch.current = { gesture: new EffortGrip(p.pageX, p.locationX, width, count, selected), signature }
        move(e)
      }}
      onResponderMove={move}
      onResponderTerminationRequest={() => false}
      onResponderTerminate={() => {
        touch.current = undefined
        preview(undefined)
      }}
      onResponderRelease={(e) => {
        move(e)
        const grip = touch.current
        touch.current = undefined
        preview(undefined)
        if (grip && grip.signature === signature) {
          if (grip.gesture.hit === count - 1) strike(1)
          commit(grip.gesture.hit, false)
        }
      }}
    >
      <LiquidTrack
        width={width}
        code={active}
        ratio={ratio}
        count={count}
        held={held}
        reduced={reduceMotion}
        burst={burst}
      />
    </View>
  )
  return compact ? (
    <View style={[styles.footer, { borderTopColor: c.glassBorder }]}>
      {label}
      {rail}
    </View>
  ) : (
    <View style={{ paddingHorizontal: railPadding, paddingBottom: 3, paddingTop: 4 }}>
      <View style={styles.header}>
        {arrow(-1)}
        <View style={{ flex: 1, alignItems: 'center', gap: 3 }}>
          {label}
          <Pressable
            style={{ flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 2 }}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={t('切换模型', 'Switch model')}
            onPress={switchModel}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              ellipsizeMode="middle"
              style={{ flexShrink: 1, fontSize: 12, color: c.muted }}
            >
              {model}
            </Text>
            <ChevronRight size={12} color={c.muted} />
          </Pressable>
        </View>
        {arrow(1)}
      </View>
      {rail}
    </View>
  )
}
const styles = StyleSheet.create({
  only: {
    paddingVertical: 11,
    paddingHorizontal: 13,
    gap: 12,
    borderRadius: corners.field,
    flexDirection: 'row',
    alignItems: 'center',
  },
  header: {
    height: railHeader,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: -7,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingHorizontal: 9,
    height: 60,
  },
  arrow: { width: 40, height: 40, borderRadius: corners.pill, alignItems: 'center', justifyContent: 'center' },
  label: { flexDirection: 'row', alignItems: 'center', gap: 5 },
})
