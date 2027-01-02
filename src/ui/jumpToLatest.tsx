import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Animated, Easing, StyleSheet, View } from 'react-native'
import { ArrowDown } from 'lucide-react-native'
import Svg, { Circle } from 'react-native-svg'
import { FocusablePressable as Pressable } from './gestures'
import { useKit, usePresence, useScalePress } from './kit'
import { useAppActive, useScreenFocused } from './motionClock'
import { useDockVisible } from './dockTransition'

function RunArc({ spin }: { spin: boolean }) {
  const { c } = useKit()
  const [phase] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (!spin) return
    const loop = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration: 2150, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }))
    loop.start()
    return () => { loop.stop(); phase.setValue(0) }
  }, [phase, spin])
  const rotate = phase.interpolate({ inputRange: [0, 1], outputRange: ['-90deg', '270deg'] })
  return (
    <Animated.View pointerEvents="none" style={[s.arc, { transform: [{ rotate }] }]}>
      <Svg width={44} height={44} viewBox="0 0 44 44">
        <Circle cx={22} cy={22} r={20.5} fill="none" stroke={c.accent} strokeOpacity={0.16} />
        <Circle cx={22} cy={22} r={20.5} fill="none" stroke={c.accent} strokeWidth={1.6}
          strokeLinecap="round" strokeDasharray={[34, 96]} />
      </Svg>
    </Animated.View>
  )
}

// Run activity and unread content are independent. Neither moves the arrow
// off centre, changes the touch target, or takes over the user's scroll.
export const JumpToLatest = memo(function JumpToLatest({
  visible, added, grew, running, onJumpLatest, onHidden,
}: {
  visible: boolean
  added: number
  grew: boolean
  running: boolean
  onJumpLatest: () => void
  onHidden?: () => void
}) {
  const { c, feedback, reduceMotion, t } = useKit()
  const presence = usePresence(visible, reduceMotion, { animateOnMount: true, enterDuration: 240, exitDuration: 155 })
  const spring = useScalePress(reduceMotion, 0.91)
  const foreground = useAppActive()
  const focused = useScreenFocused()
  const onStage = useDockVisible()
  const unread = added > 0 || grew
  const [highlight] = useState(() => new Animated.Value(Number(unread)))
  useEffect(() => {
    if (!visible && !presence.mounted) onHidden?.()
  }, [visible, presence.mounted, onHidden])
  useEffect(() => {
    if (!visible || reduceMotion) {
      highlight.setValue(Number(unread))
      return
    }
    const fade = Animated.timing(highlight, {
      toValue: Number(unread), duration: 180, useNativeDriver: true, isInteraction: false,
    })
    fade.start()
    return () => fade.stop()
  }, [unread, highlight, visible, reduceMotion])

  const handlePress = useCallback(() => {
    feedback('select')
    onJumpLatest()
  }, [feedback, onJumpLatest])

  const motion = useMemo(() => {
    const p = presence.progress
    const scale = Animated.multiply(
      p.interpolate({ inputRange: [0, 0.82, 1], outputRange: [0.84, 1.025, 1] }), spring.scale,
    )
    const translateY = p.interpolate({ inputRange: [0, 1], outputRange: [12, 0] })
    const arrowY = p.interpolate({ inputRange: [0, 0.8, 1], outputRange: [-6, 1, 0] })
    return { transform: [{ translateY }, { scale }], arrow: { transform: [{ translateY: arrowY }] } }
  }, [presence.progress, spring.scale])

  if (!presence.mounted) return null
  const hint = added > 0
    ? t(`${added} 条新消息`, `${added} new ${added === 1 ? 'message' : 'messages'}`)
    : grew && t('有新内容', 'New content')
  const label = [t('回到最新', 'Jump to latest'), hint, running && t('正在运行', 'In progress')].filter(Boolean).join(' · ')

  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={[s.position, { opacity: presence.progress }, !reduceMotion && { transform: motion.transform }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPressIn={spring.onPressIn}
        onPressOut={spring.onPressOut}
        onPress={handlePress}
        style={s.target}
      >
        {({ pressed }) => (
          <>
            <View style={[s.disc, { backgroundColor: pressed ? c.hover : c.elevated, borderColor: c.border,
              boxShadow: `0 2px 9px ${c.shadow}` }]}>
              <Animated.View pointerEvents="none" style={[s.fill, { opacity: highlight, backgroundColor: c.soft }]} />
              <Animated.View style={!reduceMotion && motion.arrow}>
                <ArrowDown size={19} strokeWidth={2.1} color={unread ? c.accent : c.text} />
              </Animated.View>
            </View>
            {running && <RunArc spin={visible && onStage && foreground && focused && !reduceMotion} />}
          </>
        )}
      </Pressable>
    </Animated.View>
  )
})

const s = StyleSheet.create({
  position: { position: 'absolute', bottom: 6, alignSelf: 'center', zIndex: 12 },
  target: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth },
  fill: { ...StyleSheet.absoluteFill, borderRadius: 19 },
  arc: { position: 'absolute', width: 44, height: 44, top: 2, left: 2 },
})
