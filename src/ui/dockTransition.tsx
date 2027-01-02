import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { Animated, Easing, StyleSheet } from 'react-native'
import { useKit, usePresence } from './kit'
import type { PhonePage } from './phoneSelection'

type Phase = {
  visible: boolean
  progress: Animated.Value
  destination?: PhonePage
}

const PhaseContext = createContext<Phase | undefined>(undefined)

// Keep the outgoing surface in place only for its visual exit. The destination
// gets layout, input and accessibility immediately, including on a reversal.
export function DockScene({ visible, children, keepMounted, destination, raised }: {
  visible: boolean
  children: ReactNode
  keepMounted?: boolean
  destination?: PhonePage
  raised?: boolean
}) {
  const { reduceMotion, c } = useKit()
  const parent = useContext(PhaseContext)
  const [mounted, keep] = useState(visible)
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0))
  useLayoutEffect(() => {
    if (visible || reduceMotion) keep(visible)
    if (reduceMotion) {
      progress.setValue(Number(visible))
      return
    }
    // Retarget in flight. Avoid resetting a partially closed bar on a quick back.
    const tween = Animated.timing(progress, {
      toValue: Number(visible), duration: visible ? 395 : 340,
      easing: Easing.bezier(0.31, 0, 0.43, 1), useNativeDriver: true, isInteraction: false,
    })
    tween.start(({ finished }) => { if (finished && !visible) keep(false) })
    return () => tween.stop()
  }, [visible, progress, reduceMotion])
  const phase = useMemo(() => parent && !parent.visible ? parent : {
    visible, progress, destination,
  }, [parent, visible, progress, destination])
  if (!keepMounted && !visible && (!mounted || reduceMotion)) return null
  return (
    <PhaseContext.Provider value={phase}>
      <Animated.View
        pointerEvents={visible ? 'auto' : 'none'}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!visible}
        style={[
          visible ? styles.active : styles.exiting,
          raised && styles.raised,
          // On a root switch paint the new screen under the outgoing one from
          // frame one. Fading both roots would expose the empty window below.
          !visible && { backgroundColor: c.bg },
          { opacity: visible && !keepMounted ? 1 : reduceMotion ? Number(visible) : progress },
          !visible && (!mounted || reduceMotion) && styles.off,
        ]}
      >
        {children}
      </Animated.View>
    </PhaseContext.Provider>
  )
}

export function useDockVisible() {
  return useContext(PhaseContext)?.visible ?? true
}

// A project conversation has a different tab order. Let the previous glass
// surface finish folding before revealing the new one at the same anchor.
export function useDockHandoff() {
  const phase = useContext(PhaseContext)
  const { reduceMotion } = useKit()
  return useMemo(() => ({
    leavingFor: phase && !phase.visible ? phase.destination : undefined,
    reveal: phase?.visible && !reduceMotion ? phase.progress.interpolate({
      inputRange: [0, 0.55, 0.88, 1], outputRange: [0, 0, 0.95, 1],
    }) : 1,
  }), [phase, reduceMotion])
}

// The bar retracts toward the button on its actual side. Move only the
// rendered surface, never change TextInput width/selection during the sweep.
export function useComposerMotion(left: boolean) {
  const phase = useContext(PhaseContext)
  const { reduceMotion } = useKit()
  const entry = usePresence(true, reduceMotion, { animateOnMount: true, enterDuration: 350 })
  const progress = useMemo(() => Animated.multiply(phase?.progress ?? 1, entry.progress), [phase?.progress, entry.progress])
  return useMemo(() => {
    if (reduceMotion) return undefined
    return {
      opacity: progress.interpolate({ inputRange: [0, 0.24, 0.65, 1], outputRange: [0, 0.06, 1, 1] }),
      transformOrigin: left ? 'left center' : 'right center',
      transform: [
        { translateY: progress.interpolate({ inputRange: [0, 0.58, 1], outputRange: [10, -2, 0] }) },
        { scaleX: progress.interpolate({ inputRange: [0, 0.54, 0.86, 1], outputRange: [0.24, 0.78, 1.012, 1] }) },
        { scaleY: progress.interpolate({ inputRange: [0, 0.64, 1], outputRange: [0.84, 1.035, 1] }) },
      ],
    }
  }, [left, progress, reduceMotion])
}

const styles = StyleSheet.create({
  active: { flex: 1 },
  exiting: { ...StyleSheet.absoluteFill, zIndex: 1 },
  raised: { zIndex: 26 },
  off: { display: 'none' },
})
