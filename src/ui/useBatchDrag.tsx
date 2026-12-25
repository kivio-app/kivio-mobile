import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppState, FlatList, View, type GestureResponderEvent, type LayoutChangeEvent, type LayoutRectangle, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import type { CellRendererProps } from '@react-native/virtualized-lists'
import { ReservePaneSwipe } from './paneGesture'
import { batchHit, batchLayoutShift, batchScope, batchVelocity, beginBatch, type BatchRow, type BatchSelection } from './phoneBatchSelection'

type Stroke = NonNullable<ReturnType<typeof beginBatch>> & {
  start: number
  y: number
  moved: boolean
  frame?: number
  time?: number
}

/** Use the same list throughout a gesture. An individual row may be recycled
 * long before the user's finger reaches the end of a tall list. */
export function useBatchDrag<Item extends { key: string }>(
  shelf: string, visible: string[], selection: BatchSelection | undefined,
  change: (next: BatchSelection | undefined) => void, pulse: () => void,
) {
  const reserve = React.useContext(ReservePaneSwipe)
  const list = useRef<FlatList<Item>>(null)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  const layout = useRef<LayoutRectangle | undefined>(undefined)
  const box = useRef({ left: 0, top: 0, width: 0, height: 0, offset: 0, content: 0 })
  const rows = useRef(new Map<string, BatchRow>())
  const current = useRef<Stroke | undefined>(undefined)
  const [dragging, drag] = useState(false)
  const multi = useRef(false)
  useLayoutEffect(() => {
    // FlatList remounts at the top on a change of shelf.
    box.current.offset = 0
  }, [shelf])

  const Cell = useMemo(() => function Cell({ item, onLayout, children, style, onFocusCapture }: CellRendererProps<Item>) {
    const id = item.key.slice(1)
    const chat = item.key.startsWith('t')
    useLayoutEffect(() => () => { if (chat) rows.current.delete(id) }, [chat, id])
    return (
      <View style={style} onFocusCapture={onFocusCapture} onLayout={event => {
        if (chat) rows.current.set(id, event.nativeEvent.layout)
        onLayout?.(event)
      }}>
        {children}
      </View>
    )
  }, [])

  function finish(reason: 'release' | 'interrupt' | 'cancel') {
    const stroke = current.current
    if (!stroke) return false
    if (stroke.frame !== undefined) cancelAnimationFrame(stroke.frame)
    current.current = undefined
    list.current?.setNativeProps({ scrollEnabled: true })
    drag(false)
    if (reason !== 'release') change(stroke.rollback(reason, visible))
    return true
  }

  useLayoutEffect(() => {
    const stroke = current.current
    if (stroke && (!selection || stroke.visible.length !== visible.length ||
        visible.some((id, i) => id !== stroke.visible[i]))) {
      finish(selection ? 'interrupt' : 'release')
    } else if (selection) {
      const trimmed = batchScope(selection, visible)
      if (trimmed !== selection) change(trimmed)
    }
  })
  useEffect(() => {
    if (!dragging) return
    const state = AppState.addEventListener('change', value => { if (value !== 'active') finish('interrupt') })
    return () => state.remove()
  }, [dragging])
  useLayoutEffect(() => () => {
    const stroke = current.current
    if (stroke?.frame !== undefined) cancelAnimationFrame(stroke.frame)
    current.current = undefined
  }, [])

  function measure() {
    viewport.current?.measure((_x, _y, width, height, left, top) => {
      Object.assign(box.current, { left, top, width, height })
    })
  }
  function begin(id: string, event: GestureResponderEvent) {
    if (multi.current || current.current) return
    const stroke = beginBatch(visible, selection, id)
    if (!stroke) return
    reserve?.()
    // On a slow first render the native list can intercept a MOVE before
    // React commits the checkboxes. Lock it at the long-press boundary.
    list.current?.setNativeProps({ scrollEnabled: false })
    measure()
    const start = event.nativeEvent.pageY
    current.current = { ...stroke, start, y: start, moved: false }
    drag(true)
    change(stroke.initial)
    pulse()
  }
  function hit(stroke: Stroke) {
    const { top, height, offset } = box.current
    if (!height) return
    const y = Math.max(0, Math.min(height - 1, stroke.y - top))
    const next = stroke.visit(batchHit(stroke.visible, rows.current, offset + y))
    if (next) change(next)
  }
  function scroll(time: number) {
    const stroke = current.current
    if (!stroke) return
    stroke.frame = undefined
    const { height, top, offset, content } = box.current
    const speed = batchVelocity(stroke.y - top, height, stroke.moved)
    const dt = stroke.time === undefined ? 16 : Math.min(40, time - stroke.time)
    const next = Math.min(Math.max(0, content - height), Math.max(0, offset + speed * dt / 1000))
    if (!speed || Math.abs(next - offset) < 0.25) {
      stroke.time = undefined
      return
    }
    // Paint rows only after onScroll reports the resulting native offset.
    list.current?.scrollToOffset({ offset: next, animated: false })
    stroke.time = time
    stroke.frame = requestAnimationFrame(scroll)
  }
  function move({ nativeEvent: e }: GestureResponderEvent) {
    const stroke = current.current
    if (!stroke) return
    const { left, width, top, height } = box.current
    if (!width || !height) return
    if (e.touches.length > 1 ||
        e.pageX < left - 12 || e.pageX > left + width + 12 ||
        e.pageY < top - 24 || e.pageY > top + height + 24) {
      finish('cancel')
      return
    }
    stroke.y = e.pageY
    if (!stroke.moved && Math.abs(stroke.y - stroke.start) < 8) return
    stroke.moved = true
    hit(stroke)
    if (stroke.frame === undefined && batchVelocity(stroke.y - top, height, true)) {
      stroke.frame = requestAnimationFrame(scroll)
    }
  }
  function end(event: GestureResponderEvent) {
    if (current.current?.moved) move(event)
    finish('release')
  }
  return {
    begin, dragging, cancel: () => finish('cancel'),
    touchStart: ({ nativeEvent: e }: GestureResponderEvent) => {
      multi.current = e.touches.length > 1
      if (multi.current) finish('cancel')
    },
    area: {
      ref: viewport, collapsable: false,
      onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
        const stroke = current.current
        if (stroke && layout.current && batchLayoutShift(layout.current, nativeEvent.layout, stroke.moved)) {
          finish('interrupt')
        }
        layout.current = nativeEvent.layout
        measure()
      },
      onMoveShouldSetResponderCapture: () => !!current.current,
      onResponderGrant: move,
      onResponderMove: move,
      onResponderRelease: end,
      onResponderTerminate: () => finish('interrupt'),
      onResponderTerminationRequest: () => false,
      onTouchCancel: () => finish('interrupt'),
      // A hold without movement leaves the responder on its Pressable.
      onTouchEnd: end,
    },
    list: {
      ref: list, CellRendererComponent: Cell, scrollEnabled: !dragging,
      onContentSizeChange: (_: number, height: number) => { box.current.content = height },
      scrollEventThrottle: 16,
      onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        box.current.offset = nativeEvent.contentOffset.y
        const stroke = current.current
        if (stroke?.moved) hit(stroke)
      },
    },
  }
}
