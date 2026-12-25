import React, { useState } from 'react'
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { trendCells, trendRange } from './chartLayout'
import { ReservePaneSwipe } from './paneGesture'
import { useKit } from './kit'
import { chartValue, type Values } from './phoneVisual'
import { MotionPress as Pressable } from './pressMotion'

export function PhoneTrend({ chart, index, select, available }: {
  chart: Values
  index: number
  select: (index: number) => void
  available: number
}) {
  const { c, t } = useKit()
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { fontScale } = useWindowDimensions()
  const [width, setWidth] = useState(0)
  const { low, high, points, zero } = trendRange(chart.items)
  const cells = trendCells(width, points.length)
  const dense = width > 0 && cells.some(cell => cell.width < 44)
  const h = Math.max(114, Math.ceil(78 + 28 * fontScale))
  const y = (n: number) => h - 13 - n * (h - 26)
  const line = points.map((v, i) => (i ? 'L' : 'M') + cells[i].x + ' ' + y(v)).join(' ')
  const guide = (n: number) => 'M0 ' + y(n) + ' H' + width
  const ticks = low === high ? [low] : [high, low]
  const wide = ticks.some(n => String(n).length * 8 * fontScale > available * 0.26)
  const last = chart.items.length - 1
  const step = (by: -1 | 1) => {
    const Icon = by < 0 ? ChevronLeft : ChevronRight
    const disabled = index + by < 0 || index + by > last
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={by < 0 ? t('上一项', 'Previous point') : t('下一项', 'Next point')}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => select(index + by)}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon size={19} color={disabled ? c.muted : c.accent} opacity={disabled ? 0.35 : 1} />
      </Pressable>
    )
  }
  return (
    <>
      {wide && low !== high && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14 }}>
          {[low, high].map((n, i) => (
            <Text key={i} style={{ color: c.muted, fontSize: 12 }}>
              {(i ? t('最高 ', 'Max ') : t('最低 ', 'Min ')) + chartValue(n, chart.unit)}
            </Text>
          ))}
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {!wide && (
          <View style={{ justifyContent: ticks.length === 1 ? 'center' : 'space-between', paddingVertical: 4 }}>
            {ticks.map(n => (
              <Text key={n} style={{ textAlign: 'right', fontSize: 12, color: c.muted, fontVariant: ['tabular-nums'] }}>
                {n}
              </Text>
            ))}
          </View>
        )}
        <View style={{ flex: 1, height: h }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
          {width > 24 && (
            <Svg width={width} height={h}>
              {(low === high ? [0.5] : [0, 1]).map(n => (
                <Path key={n} d={guide(n)} stroke={c.border} strokeWidth={1} strokeDasharray="3 5" />
              ))}
              {zero !== undefined && <Path d={guide(zero)} stroke={c.strong} strokeWidth={0.8} />}
              <Path d={line} stroke={c.accent} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" fill="none" />
              <Path d={'M' + cells[index].x + ' 5 V' + (h - 5)} stroke={c.accent} strokeWidth={1} strokeOpacity={0.35} />
              <Circle cx={cells[index].x} cy={y(points[index])} r={11} fill={c.accent} fillOpacity={0.13} />
              {points.map((n, i) => (
                <Circle key={i} cx={cells[i].x} cy={y(n)} r={i === index ? 5.5 : 3.1}
                  fill={i === index ? c.accent : c.card} stroke={i === index ? c.card : c.accent} strokeWidth={1.7} />
              ))}
            </Svg>
          )}
          <View style={StyleSheet.absoluteFill} onTouchStart={reserveSwipe}>
            {chart.items.map((item, i) => (
              <Pressable key={i} accessibilityRole="button" accessibilityState={{ selected: i === index }}
                accessibilityLabel={item.label + ' ' + chartValue(item.value, chart.unit)}
                onPress={() => select(i)} pressScale={1}
                style={{ position: 'absolute', left: cells[i].left, width: cells[i].width, height: h }} />
            ))}
          </View>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {dense && step(-1)}
        {[0, last].map(i => (
          <Text numberOfLines={1} key={i} style={{ flex: 1, textAlign: i ? 'right' : 'left', color: c.muted, fontSize: 12 }}>
            {chart.items[i].label}
          </Text>
        ))}
        {dense && step(1)}
      </View>
    </>
  )
}
