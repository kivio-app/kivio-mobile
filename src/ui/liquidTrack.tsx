import React, { memo, useEffect, useId, useLayoutEffect, useState } from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import { Infinity as InfinityIcon } from 'lucide-react-native'
import Svg, { Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg'
import { effortPaint, mix } from './desktopPalette'
import { EffortLens } from './effortLens'
import { EffortMaterial } from './effortMaterial'
import { useKit } from './kit'
import { useAppActive, useScreenFocused } from './motionClock'
import { effortThumb as inset } from './phoneSelection'

const lens = 27
const radius = 11.15
const height = radius * 2

// Static fallback while the desktop canvas is starting or GPU support is unavailable.
const Pigment = memo(function Pigment({ width: span, level }: { width: number; level: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const paint = effortPaint(level)
  return (
      <Svg width={span} height={height}>
        <Defs>
          <LinearGradient id={id + 'band'} x1="0%" x2="93%" y1="30%" y2="70%">
            <Stop offset="0" stopColor={paint.depth} />
            <Stop offset="0.55" stopColor={paint.base} />
            <Stop offset="1" stopColor={paint.tint} />
          </LinearGradient>
          <RadialGradient id={id + 'cloud'} cx="50%" cy="50%" rx="50%" ry="50%">
            <Stop offset="0" stopColor={paint.glow} stopOpacity={0.92} />
            <Stop offset="0.38" stopColor={paint.tint} stopOpacity={0.72} />
            <Stop offset="1" stopColor={paint.tint} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width={span} height={height} fill={'url(#' + id + 'band)'} />
        <Ellipse cx="25%" cy="98%" rx="32%" ry="88%" fill={'url(#' + id + 'cloud)'} />
        <Ellipse cx="59%" cy="5%" rx="30%" ry="90%" fill={'url(#' + id + 'cloud)'} />
        <Ellipse cx="85%" cy="90%" rx="22%" ry="80%" fill={'url(#' + id + 'cloud)'} />
      </Svg>
  )
})

export const EffortTrack = memo(function EffortTrack({ width, stops, end, ratio, level, held, mode }: {
  width: number; stops: readonly { ratio: number }[]; end: number; ratio: number; level: string
  held: boolean; mode: boolean
}) {
  const { c, dark, reduceMotion } = useKit()
  const visible = useScreenFocused()
  const active = useAppActive()
  const [painted, setPainted] = useState(false)
  const automatic = level === 'default'
  const render = visible && active && width > 2 * inset && !automatic
  const material = render && painted
  useLayoutEffect(() => { if (!render) setPainted(false) }, [render])
  const [progress] = useState(() => new Animated.Value(ratio))
  const [pressure] = useState(() => new Animated.Value(0))
  useLayoutEffect(() => {
    if (material || held || reduceMotion) return progress.setValue(ratio)
    const spring = Animated.spring(progress, {
      toValue: ratio, stiffness: 900, damping: 36, mass: 1, useNativeDriver: true, isInteraction: false,
    })
    spring.start()
    return () => spring.stop()
  }, [progress, held, ratio, reduceMotion, material])
  useEffect(() => {
    if (material || reduceMotion) return pressure.setValue(0)
    const press = Animated.timing(pressure, { toValue: Number(held), duration: 125, useNativeDriver: true, isInteraction: false })
    press.start()
    return () => press.stop()
  }, [held, pressure, reduceMotion, material])
  if (width <= inset * 2) return null
  const travel = width - inset * 2
  const length = travel * end + 24
  const x = progress.interpolate({ inputRange: [0, 1], outputRange: [0, travel], extrapolate: 'clamp' })
  const fill = progress.interpolate({ inputRange: [0, end], outputRange: [-length, 0], extrapolate: 'clamp' })
  const ink = effortPaint('persistent')
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ width, height: 30, justifyContent: 'center' }}>
      <View style={[styles.bed, { width: length, backgroundColor: mix(mix(c.bg, c.text, dark ? 0.14 : 0.1), '#9976ef', 0.058) }]}>
        {!material && <Animated.View style={[styles.clip, automatic ? { opacity: 0.32 } : { transform: [{ translateX: fill }] }]}>
          <Pigment width={length} level={level} />
        </Animated.View>}
      </View>
      {render && <EffortMaterial level={level} ratio={ratio} held={held} end={end} dark={dark}
        reduced={reduceMotion} onReady={setPainted} />}
      {stops.map((stop, i) => stop.ratio <= end && (automatic || Math.abs(stop.ratio - ratio) >= 0.045) && (
        <View key={i} style={[styles.dot, { left: inset + travel * stop.ratio - 1.4,
          backgroundColor: !automatic && stop.ratio < ratio ? '#ffffff' : mix(c.bg, c.muted, 0.68) }]} />
      ))}
      {mode && level !== 'persistent' && <View style={[styles.mode, {
        backgroundColor: mix(c.bg, ink.base, 0.09), borderColor: ink.base + '30',
      }]}>
        <InfinityIcon size={18} color={dark ? ink.night : ink.ink} strokeWidth={2.2} />
      </View>}
      {!automatic && !material && <Animated.View style={{ position: 'absolute', left: inset - lens / 2,
        transform: [{ translateX: x }, { scale: pressure.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] }) }] }}>
        <EffortLens level={level} size={lens} />
      </Animated.View>}
    </View>
  )
})

const styles = StyleSheet.create({
  bed: { height, marginLeft: inset - 12, borderRadius: radius, overflow: 'hidden',
    boxShadow: 'inset 0 1px 2px rgba(14,24,48,0.06)' },
  clip: { ...StyleSheet.absoluteFill, borderRadius: radius, overflow: 'hidden' },
  dot: { position: 'absolute', width: 2.8, height: 2.8, borderRadius: 1.4 },
  mode: { position: 'absolute', right: inset - lens / 2, width: lens, height: lens, borderRadius: lens / 2,
    borderWidth: 1, boxShadow: 'inset 1px 1px 2px rgba(255,255,255,0.38), 0 2px 5px rgba(20,25,46,0.08)',
    alignItems: 'center', justifyContent: 'center' },
})
