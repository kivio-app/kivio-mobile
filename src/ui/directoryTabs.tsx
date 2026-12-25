import React, { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Animated, I18nManager, ScrollView, StyleSheet, Text, View } from 'react-native'
import { corners } from './corners'
import { directoryOrder, directoryTrack } from './directoryTabsLayout'
import { FocusablePressable, useSegmentTrack } from './gestures'
import { useKit } from './kit'
import { row } from './phoneKit'
import { ReservePaneSwipe } from './phonePane'
import type { DirectoryTab } from './phonePlaces'

export type { DirectoryTab } from './phonePlaces'

/** Shared by local and remote histories. Only the category is switched here.
 * The computer picker and the workspace target have separate lifetimes. */
export function DirectoryTabs({
  value,
  onChange,
  compact = false,
  children,
}: {
  value: DirectoryTab
  onChange: (next: DirectoryTab) => void
  compact?: boolean
  children?: React.ReactNode
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const reserveSwipe = useContext(ReservePaneSwipe)
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null)
  const [viewport, setViewport] = useState(0)
  const [content, setContent] = useState(0)
  const { slide, scroll: overflow, reveal } = directoryTrack(viewport, content)
  const labels = { recent: t('最近', 'Recent'), set: t('集', 'Sets'), project: t('项目', 'Projects') }
  const fontSize = compact ? 15 : 16
  function choose(i: number) {
    const next = directoryOrder[i]
    if (next && next !== value) onChange(next)
  }
  const slider = useSegmentTrack(
    directoryOrder.length, directoryOrder.indexOf(value), reduceMotion,
    i => { if (slide) choose(i) }, () => feedback('select'), false, slide, String(viewport),
  )
  const frame = slider.frame
  const offset = reveal(frame)
  useLayoutEffect(() => {
    if (offset !== undefined) scroll.current?.scrollTo({ x: offset, animated: overflow && !reduceMotion })
  }, [offset, overflow, reduceMotion, value, viewport, content])
  return (
    <View style={[row, { minHeight: 46, paddingHorizontal: 10 }]}>
      <ScrollView
        ref={scroll}
        horizontal
        scrollEnabled={overflow}
        disableScrollViewPanResponder={slide}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        bounces={false}
        style={{ flex: 1, minWidth: 0 }}
        contentContainerStyle={row}
        onLayout={({ nativeEvent }) => setViewport(nativeEvent.layout.width)}
      >
        <View onTouchStart={reserveSwipe} onLayout={({ nativeEvent }) => setContent(nativeEvent.layout.width)}>
          <View
            {...(slide && slider.handlers)}
            style={[row, { paddingHorizontal: 4, borderRadius: corners.pill, backgroundColor: c.surface }]}
          >
            {frame && (
              <Animated.View pointerEvents="none" style={{
                position: 'absolute', ...(I18nManager.isRTL ? { end: 0 } : { start: 0 }),
                top: frame.y + 4, width: frame.width, height: frame.height - 8,
                borderRadius: corners.pill, borderCurve: 'continuous', backgroundColor: c.dockActive,
                borderColor: c.glassBorder, borderWidth: StyleSheet.hairlineWidth,
                boxShadow: '0 1px 3px ' + c.shadow,
                transform: [{ translateX: Animated.subtract(slider.track, frame.width / 2) }],
              }} />
            )}
            {directoryOrder.map((id, i) => (
              <FocusablePressable
                key={id}
                {...(slide && slider.hold(i))}
                accessibilityRole="tab"
                accessibilityLabel={labels[id]}
                accessibilityHint={slide ? t('按住左右滑动，松开切换', 'Hold and slide sideways to switch') : undefined}
                accessibilityState={{ selected: id === value }}
                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                onAccessibilityAction={({ nativeEvent }) => {
                  if (nativeEvent.actionName === 'increment') choose(i + 1)
                  if (nativeEvent.actionName === 'decrement') choose(i - 1)
                }}
                onPress={() => choose(i)}
                onLayout={({ nativeEvent }) => slider.measure(i, nativeEvent.layout)}
                style={({ pressed }) => ({
                  paddingHorizontal: compact ? 8 : 10, paddingVertical: 8,
                  minWidth: 44, minHeight: 46, alignItems: 'center', justifyContent: 'center',
                  opacity: pressed ? 0.5 : 1,
                })}
              >
                {/* The widest label in both languages keeps all three stops
                    equal as the active title changes weight or text scales. */}
                <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                  style={{ fontSize, fontWeight: '700', height: 0, opacity: 0 }}>{labels.project}</Text>
                <Text numberOfLines={1} style={{
                  fontSize,
                  fontWeight: i === slider.highlighted ? '700' : '500',
                  color: i === slider.highlighted ? c.text : c.muted,
                }}>
                  {labels[id]}
                </Text>
              </FocusablePressable>
            ))}
          </View>
        </View>
      </ScrollView>
      {children}
    </View>
  )
}
