import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Image, View, type GestureResponderEvent } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { File } from 'expo-file-system'
import { Check, Copy, ZoomIn, ZoomOut } from 'lucide-react-native'
import { extractBase64FromImageDataUrl } from './attachmentFlow'
import { Button, IconButton, useKit } from './kit'
import { MediaFrame, type DismissMedia } from './mediaFrame'
import {
  cropPhoto,
  fitPhoto,
  doubleTapPhoto,
  resting,
  zoomPhoto,
  type PhotoPose,
  type Point,
} from './photoGeometry'

type Contact = { point: Point; span: number; count: number }
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export function ImageLightBox({ uri, title, onClose, footer }: {
  uri: string
  title?: string
  onClose: () => void
  footer?: (dismiss: DismissMedia) => ReactNode
}) {
  const { t, feedback, reduceMotion, notice } = useKit()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const copyImage = async () => {
    try {
      let base64 = extractBase64FromImageDataUrl(uri)
      if (!base64 && uri.startsWith('file://')) {
        base64 = (await new File(uri).base64()).replace(/\s+/g, '')
      }
      if (!base64) {
        notice(t('此图片暂不支持直接复制', 'Cannot copy this image directly'))
        return
      }
      await Clipboard.setImageAsync(base64)
      setCopied(true)
      feedback('confirm')
      notice(t('已复制图片', 'Image copied'))
    } catch {
      notice(t('复制图片失败', 'Could not copy image'))
    }
  }
  const [room, resize] = useState({ width: 0, height: 0 })
  const [ratio, aspect] = useState(0)
  const [magnified, mark] = useState(false)
  const [failed, fail] = useState(false)
  const [version, retry] = useState(0)
  const [values] = useState(() => ({
    x: new Animated.Value(0),
    y: new Animated.Value(0),
    scale: new Animated.Value(1),
  }))
  const pose = useRef<PhotoPose>({ ...resting })
  const origin = useRef<{ touch: Contact; pose: PhotoPose; at: number; tap: boolean; down: number } | null>(
    null,
  )
  const pinched = useRef(false)
  const previous = useRef<{ at: number; point: Point } | null>(null)
  const frame = fitPhoto(room, ratio)
  const resetGesture = () => {
    previous.current = null
    origin.current = null
  }
  function display(next: PhotoPose, animate = false) {
    const changed = pose.current.scale > 1.02 !== next.scale > 1.02
    pose.current = next
    for (const key of ['scale', 'x', 'y'] as const) {
      const value = values[key]
      if (reduceMotion || !animate) value.setValue(next[key])
      else
        Animated.spring(value, {
          toValue: next[key],
          useNativeDriver: true,
          stiffness: 320,
          damping: 30,
          mass: 0.86,
          overshootClamping: true,
          isInteraction: false,
        }).start()
    }
    if (changed) mark(next.scale > 1.02)
  }
  useEffect(() => {
    resetGesture()
    display(resting)
    return () => Object.values(values).forEach((v) => v.stopAnimation())
  }, [room.width, room.height, uri])
  useEffect(() => {
    aspect(0)
    fail(false)
  }, [uri])
  function contact(event: GestureResponderEvent): Contact {
    const { touches } = event.nativeEvent
    const first = touches[0] || event.nativeEvent
    const a = { x: first.locationX - room.width / 2, y: first.locationY - room.height / 2 }
    if (touches.length < 2) return { point: a, span: 1, count: 1 }
    const b = { x: touches[1].locationX - room.width / 2, y: touches[1].locationY - room.height / 2 }
    return { point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, span: Math.max(1, apart(a, b)), count: 2 }
  }
  function start(touch: Contact, first = false) {
    if (first) pinched.current = false
    if (touch.count === 2) pinched.current = true
    if (!first || touch.count === 2) previous.current = null
    origin.current = { touch, pose: pose.current, at: Date.now(), tap: first && touch.count === 1, down: 0 }
  }
  function move(event: GestureResponderEvent) {
    const base = origin.current
    const touch = contact(event)
    if (!base || touch.count !== base.touch.count) return start(touch)
    const { point } = touch
    if (touch.count > 1 || apart(point, base.touch.point) > 6) base.tap = false
    if (base.tap) return
    if (touch.count === 2) {
      display(
        zoomPhoto(
          room,
          frame,
          base.pose,
          (base.pose.scale * touch.span) / base.touch.span,
          base.touch.point,
          point,
        ),
      )
      return
    }
    const dx = point.x - base.touch.point.x,
      dy = point.y - base.touch.point.y
    if (base.pose.scale <= 1.02) {
      if (pinched.current) return
      base.down = Math.abs(dy) > Math.abs(dx) ? Math.max(0, dy) : 0
      if (!reduceMotion) values.y.setValue(base.down * 0.72)
    } else display(cropPhoto(room, frame, { ...base.pose, x: base.pose.x + dx, y: base.pose.y + dy }))
  }
  function toggle(point = { x: 0, y: 0 }) {
    resetGesture()
    feedback('select')
    display(doubleTapPhoto(room, frame, pose.current, point), true)
  }
  const abandon = () => {
    resetGesture()
    display(cropPhoto(room, frame, pose.current), true)
  }
  const label = title || t('图片预览', 'Image preview')
  return (
    <MediaFrame
      title={label}
      photo
      onClose={onClose}
      actions={
        !failed ? (<>
          {(uri.startsWith('data:image/') || uri.startsWith('file://')) && (
            <IconButton
              icon={copied ? Check : Copy}
              color={copied ? '#4ade80' : '#f5f5f7'}
              label={copied ? t('已复制图片', 'Image copied') : t('复制图片', 'Copy image')}
              onPress={() => void copyImage()}
            />
          )}
          <IconButton
            icon={magnified ? ZoomOut : ZoomIn}
            color="#fafafa"
            label={magnified ? t('还原尺寸', 'Reset zoom') : t('放大查看', 'Zoom in')}
            onPress={() => toggle()}
          />
        </>) : null
      }
    >
      {(dismiss) =>
        failed ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Button
              label={t('重新加载图片', 'Reload image')}
              onPress={() => {
                retry((v) => v + 1)
                fail(false)
              }}
            />
          </View>
        ) : (
          <>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
            accessibilityHint={t(
              '双击放大或还原，双指缩放，下拉关闭',
              'Double-tap to zoom or reset. Pinch to zoom. Swipe down to close.',
            )}
            accessibilityActions={[{ name: 'activate' }, { name: 'escape' }]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === 'escape') dismiss()
              else toggle()
            }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout
              resize((old) => (old.width === width && old.height === height ? old : { width, height }))
            }}
            // The responder can be revoked by the second contact in a native
            // modal. Read the full touch stream from this untransformed surface.
            onTouchStart={(event) => start(contact(event), origin.current === null)}
            onTouchMove={move}
            onTouchEnd={(event) => {
              if (event.nativeEvent.touches.length) {
                start(contact(event))
                return
              }
              const base = origin.current
              if (!base) return
              origin.current = null
              const now = Date.now()
              if (base.tap && now - base.at < 320) {
                const prior = previous.current
                if (prior && now - prior.at < 320 && apart(prior.point, base.touch.point) < 38)
                  return toggle(base.touch.point)
                previous.current = { at: now, point: base.touch.point }
                return
              }
              previous.current = null
              if (base.down > Math.min(125, room.height * 0.17) || (base.down > 50 && now - base.at < 210))
                return dismiss()
              if (pose.current.scale <= 1.02) display(resting, true)
            }}
            onTouchCancel={abandon}
          >
            <Animated.View
              pointerEvents="none"
              style={{
                width: frame.width,
                height: frame.height,
                transform: [{ translateX: values.x }, { translateY: values.y }, { scale: values.scale }],
              }}
            >
              <Image
                key={version}
                resizeMode="contain"
                source={{ uri }}
                style={{ width: '100%', height: '100%' }}
                onLoad={(e) => {
                  const { width, height } = e.nativeEvent.source
                  if (width > 0 && height > 0) aspect(width / height)
                }}
                onError={() => fail(true)}
              />
            </Animated.View>
          </View>
          {footer?.(dismiss)}
          </>
        )
      }
    </MediaFrame>
  )
}
