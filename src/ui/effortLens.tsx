import React, { memo, useEffect, useId, useState } from 'react'
import { Animated, Easing, View } from 'react-native'
import Svg, { Circle, Defs, LinearGradient, Path, RadialGradient, Stop } from 'react-native-svg'
import { effortPaint, mix } from './desktopPalette'
import { useKit } from './kit'
import { useAppActive, useScreenFocused } from './motionClock'

const Orbit = Animated.createAnimatedComponent(Path)
// Lucide Infinity, in its original 24-unit coordinate system. Dash lengths,
// phase and highlights match the desktop PersistentMark.
const loop = 'M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8'

function Trace() {
  const [offset] = useState(() => new Animated.Value(0))
  useEffect(() => {
    const trace = Animated.loop(Animated.timing(offset, {
      toValue: -56, duration: 1800, easing: Easing.linear, isInteraction: false, useNativeDriver: false,
    }))
    trace.start()
    return () => trace.stop()
  }, [offset])
  return <Orbit d={loop} stroke="#fff" fill="none" strokeWidth={2.6} strokeLinecap="round"
    strokeDasharray={[14, 42]} strokeDashoffset={offset} />
}

export const EffortLens = memo(function EffortLens({ level, size, running = false }: {
  level: string; size: number; running?: boolean
}) {
  const { dark, reduceMotion } = useKit()
  const visible = useScreenFocused(running)
  const active = useAppActive(running)
  const animate = running && visible && active && !reduceMotion
  const { depth, tint } = effortPaint(level)
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const mode = level === 'persistent'
  // Match the pearl and glass mix of the shader while its first frame loads.
  // The standalone Persistent badge keeps its opaque, high-contrast background.
  const pearl = dark ? '#302f42' : '#eee9f0'
  const glass = mix(pearl, tint, dark ? 0.57 : 0.52)
  const icon = size * 16 / 27
  return (
    <View pointerEvents="none" style={{ width: size, height: size, borderRadius: size / 2,
      alignItems: 'center', justifyContent: 'center', shadowColor: '#081530',
      shadowOpacity: 0.16, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } }}>
      <Svg width={size} height={size} viewBox="0 0 27 27" style={{ position: 'absolute' }}>
        <Defs>
          <LinearGradient id={id + 'body'} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0" stopColor={mode ? mix(depth, tint, 0.37) : mix(glass, '#ffffff', 0.14)} />
            <Stop offset="0.98" stopColor={mode ? tint : mix(glass, depth, 0.09)} />
          </LinearGradient>
          <RadialGradient id={id + 'key'} cx="29%" cy="11%" rx="31%" ry="31%">
            <Stop offset="0" stopColor="#fff" stopOpacity={0.41} /><Stop offset="1" stopColor="#fff" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={id + 'rim'} cx="74%" cy="98%" rx="34%" ry="34%">
            <Stop offset="0" stopColor="#e8dcff" stopOpacity={0.39} /><Stop offset="1" stopColor="#e8dcff" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx="13.5" cy="13.5" r="13.4" fill={'url(#' + id + 'body)'} />
        <Circle cx="13.5" cy="13.5" r="13" fill={'url(#' + id + 'key)'} />
        <Circle cx="13.5" cy="13.5" r="13" fill={'url(#' + id + 'rim)'} stroke="#fff" strokeOpacity={0.46} />
        <Path d="M1.7 12.5A12.1 12.1 0 0 1 13 1.6" stroke="#fff" strokeOpacity={0.52} strokeLinecap="round" fill="none" />
      </Svg>
      {mode && <Svg width={icon} height={icon} viewBox="0 0 24 24">
        <Path d={loop} stroke="#fff" strokeWidth={2.2} strokeLinecap="round" opacity={animate ? 0.48 : 1} fill="none" />
        {animate && <Trace />}
      </Svg>}
    </View>
  )
})

export function PersistentMark({ running, size = 27 }: { running?: boolean; size?: number }) {
  return <EffortLens level="persistent" running={running} size={size} />
}
