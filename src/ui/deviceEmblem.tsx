import { memo } from 'react'
import { View } from 'react-native'
import Svg, { Circle, Path, Rect } from 'react-native-svg'
import { resolveDeviceVisual } from './deviceEmblemModel'
export { DEVICE_PALETTE, resolveDeviceVisual, type DeviceVisual } from './deviceEmblemModel'

function DevicePatternSvg({ pattern, size, color }: { pattern: number; size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      {pattern === 0 ? (
        <Path
          d="M8 1.75L10.05 5.95L14.25 8L10.05 10.05L8 14.25L5.95 10.05L1.75 8L5.95 5.95L8 1.75Z"
          fill={color}
        />
      ) : pattern === 1 ? (
        <>
          <Path
            d="M8 1.75L13.2 4.75V11.25L8 14.25L2.8 11.25V4.75L8 1.75Z"
            stroke={color}
            strokeWidth={1.65}
            strokeLinejoin="round"
          />
          <Circle cx={8} cy={8} r={2.2} fill={color} />
        </>
      ) : pattern === 2 ? (
        <>
          <Rect x={2.5} y={2.5} width={4.6} height={4.6} rx={1.4} fill={color} />
          <Rect x={8.9} y={2.5} width={4.6} height={4.6} rx={1.4} fill={color} fillOpacity={0.45} />
          <Rect x={2.5} y={8.9} width={4.6} height={4.6} rx={1.4} fill={color} fillOpacity={0.45} />
          <Rect x={8.9} y={8.9} width={4.6} height={4.6} rx={1.4} fill={color} />
        </>
      ) : pattern === 3 ? (
        <>
          <Circle cx={8} cy={8} r={5.25} stroke={color} strokeWidth={1.65} />
          <Circle cx={8} cy={8} r={2.15} fill={color} />
        </>
      ) : pattern === 4 ? (
        <Path
          d="M8 2.95L13.45 12.45C13.76 13 13.36 13.7 12.72 13.7H3.28C2.64 13.7 2.24 13 2.55 12.45L8 2.95Z"
          fill={color}
        />
      ) : pattern === 5 ? (
        <>
          <Circle cx={8} cy={4.4} r={2.4} fill={color} />
          <Circle cx={8} cy={11.6} r={2.4} fill={color} />
          <Circle cx={4.4} cy={8} r={2.4} fill={color} fillOpacity={0.65} />
          <Circle cx={11.6} cy={8} r={2.4} fill={color} fillOpacity={0.65} />
        </>
      ) : pattern === 6 ? (
        <>
          <Rect x={2.2} y={3.2} width={11.6} height={3.4} rx={1.7} fill={color} />
          <Rect x={2.2} y={9.4} width={11.6} height={3.4} rx={1.7} fill={color} fillOpacity={0.55} />
        </>
      ) : (
        <>
          <Rect x={2.5} y={2.5} width={11} height={11} rx={3.2} stroke={color} strokeWidth={1.65} />
          <Rect x={6} y={6} width={4} height={4} rx={1.1} fill={color} />
        </>
      )}
    </Svg>
  )
}

/** Tinted squircle badge showing a device's unique deterministic color & geometric pattern. */
export const DeviceEmblem = memo(function DeviceEmblem({
  environmentId,
  allIds,
  online = true,
  size = 22,
}: {
  environmentId: string
  allIds?: readonly string[]
  online?: boolean
  size?: number
}) {
  const { color, pattern } = resolveDeviceVisual(environmentId, allIds)
  const iconSize = Math.max(10, Math.round(size * 0.62))
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        borderCurve: 'continuous',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: `${color}${online ? '20' : '12'}`,
        borderWidth: 1,
        borderColor: `${color}${online ? '44' : '28'}`,
        opacity: online ? 1 : 0.58,
      }}
    >
      <DevicePatternSvg pattern={pattern} size={iconSize} color={color} />
    </View>
  )
})

/** Compact device color dot (solid online, hollow ring offline). */
export const DeviceColorDot = memo(function DeviceColorDot({
  environmentId,
  allIds,
  online = true,
  size = 7,
}: {
  environmentId: string
  allIds?: readonly string[]
  online?: boolean
  size?: number
}) {
  const { color } = resolveDeviceVisual(environmentId, allIds)
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: online ? color : 'transparent',
        borderWidth: online ? 0 : 1.5,
        borderColor: color,
        opacity: online ? 1 : 0.72,
      }}
    />
  )
})
