import type { FoldReader } from './foldInput'
import { chatFrame } from './chatLayout'
import React, { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  FlatList,
  StyleSheet,
  View,
  type FlatListProps,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import { JumpToLatest } from './jumpToLatest'
import type { PhoneView, Progress, ToolEvent, Turn } from '../../modules/kivio-agent'
import { Message } from './phoneKit'
import { ArtCard } from './phoneArt'
import { artCardState, type ArtCardState } from './phoneArtState'
import { phoneTaskTurn, taskActivity } from './phoneTaskTurn'
import { chatDisplayTurn } from './phoneChatMode'
import { useKit } from './kit'
import {
  readingHistory,
  readingPositions,
  phoneReadingStart,
  bookmarkAt,
  bookmarkOffset,
  type Frame,
} from './timeline'

type Action = (turn: Turn, key: string, value: string) => void
type Entry = { index: number; turn: Turn; source?: string; book?: PhoneView['skills'] }
const itemKey = (item: Entry) => item.turn.recordId || String(item.index)
const maintain = { minIndexForVisible: 0 } as const

const saved = readingPositions()

// Explicit expansion from the assistant supersedes only this conversation’s bookmark.
export function clearPhoneReading(state: PhoneView) {
  if (state.id) saved.save(state.id + ':' + state.turns.length)
}
const gap = chatFrame.turn
const inset = chatFrame.start

// The JS runtime survives an Android activity recreation (for example a move
// between foldable displays with different densities). Save geometry only.
// A new turn always starts at the latest position when a chat is reopened.
function usePhoneReading(id: string | undefined, size: number) {
  const key = id && id + ':' + size
  const list = useRef<FlatList<Entry>>(null)
  const frames = useRef(new Map<string, Frame>())
  const viewport = useRef({ width: 0, height: 0 })
  const offset = useRef(0)
  const limit = useRef(0)
  const [start] = useState(() => (key ? phoneReadingStart(size, saved.get(key)) : undefined))
  const pending = useRef(start?.point)
  // Restore a measured slice near a deep bookmark. An initialScrollIndex
  // would require a fixed getItemLayout, which is impossible for Markdown.
  const [skip, setSkip] = useState(start?.skip || 0)
  const user = useRef(false)
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const returning = useRef(false)
  const [reading, setReading] = useState(!!start)
  const active = useRef(!!start)
  const ticket = useRef<number | undefined>(undefined)
  const cancel = useCallback(() => {
    clearTimeout(settle.current)
    returning.current = false
    if (ticket.current != null) cancelAnimationFrame(ticket.current)
    ticket.current = undefined
    pending.current = undefined
  }, [])
  useLayoutEffect(() => cancel, [cancel])
  const restore = useCallback(() => {
    if (!pending.current || ticket.current != null) return
    ticket.current = requestAnimationFrame(() => {
      ticket.current = undefined
      const point = pending.current
      if (!point || !list.current || viewport.current.height <= 0) return
      const frame = frames.current.get(point.id)
      if (!frame || frame.height <= 0) return
      const offset = bookmarkOffset(frame, point.inside, viewport.current.height)
      list.current.scrollToOffset({ offset, animated: false })
      // Batches adjust the estimate and the bottom inset independently.
      // Follow those layouts until quiet, but give a drag priority immediately.
      clearTimeout(settle.current)
      settle.current = setTimeout(cancel, 230)
    })
  }, [cancel])
  const Cell = useMemo<NonNullable<FlatListProps<Entry>['CellRendererComponent']>>(
    () =>
      function Cell({ cellKey, style, onFocusCapture, onLayout, children }) {
        useLayoutEffect(
          () => () => {
            frames.current.delete(cellKey)
          },
          [cellKey],
        )
        return (
          <View
            style={style}
            onFocusCapture={onFocusCapture}
            onLayout={(e) => {
              onLayout?.(e)
              frames.current.set(cellKey, e.nativeEvent.layout)
              if (pending.current?.id === cellKey) restore()
            }}
          >
            {children}
          </View>
        )
      },
    [restore],
  )
  const layout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout
      if (!width || !height) return
      const prev = viewport.current
      viewport.current = { width, height }
      // A keyboard or a dock can change height repeatedly. Let native scrolling
      // handle those, and realign the centre only when the columns reflow.
      if (prev.width && Math.abs(prev.width - width) > 1 && key && active.current)
        pending.current = saved.get(key)
      restore()
    },
    [restore, key],
  )
  const move = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = Math.max(0, e.nativeEvent.contentOffset.y)
      limit.current = Math.max(0, e.nativeEvent.contentSize.height - e.nativeEvent.layoutMeasurement.height)
      if (pending.current) return
      const {
        contentOffset: { y },
        layoutMeasurement: { height, width },
      } = e.nativeEvent
      if (!height || !width || (viewport.current.width && Math.abs(viewport.current.width - width) > 1)) return
      const readingNow = skip > 0 || readingHistory(y, active.current)
      if (returning.current) {
        if (readingNow) return
        returning.current = false
      }
      if (active.current !== readingNow) {
        active.current = readingNow
        setReading(readingNow)
        if (!readingNow && key) saved.save(key)
      }
      if (skip && user.current && y < height * 1.05) {
        user.current = false
        setSkip(Math.max(0, skip - 10))
      } else if (y > height * 1.4) user.current = true
      if (readingNow && key) {
        const mark = bookmarkAt(frames.current, y, height, gap)
        if (mark) saved.save(key, mark)
      }
    },
    [key, skip],
  )
  const drag = useCallback(() => {
    cancel()
    user.current = true
  }, [cancel])
  const jump = useCallback(
    (animated: boolean) => {
      cancel()
      user.current = false
      setSkip(0)
      returning.current = animated
      if (key) saved.save(key)
      active.current = false
      setReading(false)
      list.current?.scrollToOffset({ offset: 0, animated })
    },
    [key, cancel],
  )
  return { list, Cell, layout, skip, resuming: !!start, drag, move, jump, reading, viewport, offset, limit }
}

// Only the running row subscribes. Streaming chunks can then reach that
// row without changing FlatList's renderItem or invalidating old images.
const LiveProgress = React.createContext<Progress | undefined>(undefined)
const Bubble = memo(
  function Bubble({
    item,
    artState, lastArt, refresh, chatOnly,
    mascot,portrait,reviewing,
    running,
    busy,
    click,
    stage,
    activity,
    paused,
  }: {
    stage?: React.ReactNode
    activity?: ToolEvent[]
    paused: boolean
    item: Entry
    artState?: ArtCardState
    lastArt?: boolean
    refresh?: () => Promise<void>
    chatOnly?: boolean
    reviewing:boolean
    mascot?:string
    portrait?:string
    running: boolean
    busy: boolean
    click: Action
  }) {
    return (
      <Message
        turn={item.turn} inReview={reviewing} mascot={mascot} portrait={portrait}
        book={item.book}
        source={item.source}
        live={running ? React.use(LiveProgress) : undefined}
        activity={activity}
        paused={paused}
        running={running}
        busy={busy}
        click={(key, text) => click(item.turn, key, text)}
      >
        {item.turn.art && artState ? (
          <ArtCard art={item.turn.art} state={artState} latest={!!lastArt} refresh={refresh}
            edit={id => click(item.turn, 'artEdit', id)}
            read={id => click(item.turn, 'artText', id)}
            locked={!!chatOnly || reviewing} busy={busy} />
        ) : stage}
      </Message>
    )
  },
  (a, b) =>
    a.artState === b.artState && a.lastArt === b.lastArt && a.refresh === b.refresh && a.chatOnly === b.chatOnly &&
    a.stage === b.stage && a.activity === b.activity && a.paused === b.paused && a.reviewing === b.reviewing &&
    a.item.turn === b.item.turn &&
    a.item.source === b.item.source &&
    a.item.book === b.item.book &&
    a.mascot === b.mascot && a.portrait === b.portrait &&
    a.running === b.running &&
    a.busy === b.busy &&
    a.click === b.click,
)

// A chat keeps one small native window. The newest turn is at offset zero so
// opening a long chat does not have to measure every preceding line first.
export function PhoneTimeline({
  reader, reviewing=false,
  chatOnly = false,
  state,
  live,
  busy,
  click,
  sent,
  refresh,
  stage,
}: {
  reviewing?:boolean
  chatOnly?:boolean
  reader?: React.RefObject<FoldReader | null>
  stage?: React.ReactNode
  state: PhoneView
  live?: Progress
  busy: boolean
  click: Action
  sent: number
  refresh?: () => Promise<void>
}) {
  const { reduceMotion, t } = useKit()
  const {
    list,
    reading,
    Cell,
    skip,
    resuming,
    layout: measure,
    move,
    drag,
    jump,
    viewport,
    offset,
    limit,
  } = usePhoneReading(state.id, state.turns.length)
  const latest = useRef(click)
  useLayoutEffect(() => {
    latest.current = click
  })
  const act = useCallback<Action>((...args) => latest.current(...args), [])
  const { turns, sources, active, device } = state
  const who=state.bots[state.bot]
  const { background, taskKey, taskPhase, taskStage } = device
  const { id, readonly, profileId, model, provider, disabled, latestReviewing } = artCardState(state)
  const artState = useMemo(() => ({ id, active, readonly, profileId, model, provider, disabled, latestReviewing }),
    [id, active, readonly, profileId, model, provider, disabled, latestReviewing])
  const data = useMemo(
    () =>
      turns
        .map((turn, index): Entry => ({
          index,
          turn: chatDisplayTurn(phoneTaskTurn(turn, { background, taskKey, taskPhase }, !!stage, t), chatOnly),
          source: sources?.[index],
          book: state.readonly || chatOnly ? undefined : state.skills,
        }))
        .reverse(),
    [turns, sources, taskKey, taskPhase, background, !!stage, state.skills, state.readonly, t, chatOnly],
  )

  const visible = useMemo(() => (skip ? data.slice(skip) : data), [data, skip])
  const render = useCallback(
    ({ item }: { item: Entry }) => {
      const running = !!active && item.index === turns.length - 1
      const activity = taskActivity(item.turn, { background, taskKey, taskPhase, taskStage })
      return (
        <Bubble
          artState={item.turn.art ? artState : undefined}
          lastArt={!!item.turn.art && item.index === turns.length - 1}
          refresh={item.turn.art ? refresh : undefined}
          chatOnly={chatOnly}
          reviewing={reviewing && item.index === turns.length-1}
          item={item} mascot={running?who?.mascot:undefined} portrait={running?who?.portrait:undefined}
          stage={taskKey && item.turn.task === taskKey && !item.turn.reported ? stage : undefined}
          activity={activity}
          paused={!!activity && taskPhase === 'paused'}
          running={running}
          busy={busy}
          click={act}
        />
      )
    },
    [active, busy, act, turns.length, stage, background, taskKey, taskPhase, taskStage,
      who?.mascot, who?.portrait, reviewing, artState, refresh, chatOnly],
  )
  const onJumpLatest = useCallback(() => jump(!reduceMotion), [jump, reduceMotion])
  const onContentSizeChange = useCallback((_: number, height: number) => {
    limit.current = Math.max(0, height - viewport.current.height)
  }, [limit, viewport])
  React.useImperativeHandle(reader, () => {
    let origin = 0
    // The list is inverted. Finger movement towards the user reveals older turns.
    const travel = (target: number, animated = false) => {
      const next = Math.max(0, Math.min(limit.current, target))
      list.current?.scrollToOffset({ offset: next, animated })
    }
    return {
      start() {
        drag()
        origin = offset.current
      },
      slide(distance: number) {
        travel(origin + distance)
      },
      page(older: boolean) {
        drag()
        travel(offset.current + (older ? 1 : -1) * viewport.current.height * 0.82, !reduceMotion)
      },
      latest: onJumpLatest,
    }
  }, [drag, limit, list, offset, viewport, onJumpLatest, reduceMotion])
  const tail = (active && live?.text) || turns.at(-1)?.text || ''
  const mark = useRef({ id, count: turns.length, size: tail.length })
  useLayoutEffect(() => {
    if (!reading || mark.current.id !== id) mark.current = { id, count: turns.length, size: tail.length }
  }, [id, reading, turns.length, tail.length])
  const same = mark.current.id === id
  const newer = same ? Math.max(0, turns.length - mark.current.count) : 0
  const grew = same && turns.length === mark.current.count && tail.length > mark.current.size
  const lastSend = useRef(sent)
  const latestRequest = turns[turns.length - 1]?.art?.ticket
  const lastRequest = useRef(latestRequest)
  useLayoutEffect(() => {
    const newRequest = !!latestRequest && lastRequest.current !== latestRequest
    lastRequest.current = latestRequest
    if (lastSend.current === sent && !newRequest) return
    lastSend.current = sent
    jump(false)
  }, [sent, latestRequest, jump])
  return (
    <View style={layout.fill}>
      <LiveProgress.Provider value={live}>
        <FlatList
          ref={list}
          style={layout.fill}
          data={visible}
          renderItem={render}
          inverted
          keyExtractor={itemKey}
          initialNumToRender={resuming ? 10 : 5}
          CellRendererComponent={Cell}
          onLayout={measure}
          onContentSizeChange={reader ? onContentSizeChange : undefined}
          onScrollBeginDrag={drag}
          maxToRenderPerBatch={3}
          updateCellsBatchingPeriod={42}
          windowSize={5}
          contentContainerStyle={layout.content}
          maintainVisibleContentPosition={reading ? maintain : undefined}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          scrollEventThrottle={48}
          onScroll={move}
        />
      </LiveProgress.Provider>
      <JumpToLatest
        visible={reading}
        added={newer}
        grew={grew}
        running={!!active}
        onJumpLatest={onJumpLatest}
      />
    </View>
  )
}
const layout = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: 'flex-end',
    gap,
    paddingHorizontal: chatFrame.gutter,
    paddingVertical: inset,
  },
})
