import { corners } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import React, { useEffect, useRef, useState } from 'react'
import { useTypingViewport } from './keyboardView'
import { chatFrame, modelLabelWidth } from './chatLayout'
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewStyle,
} from 'react-native'
import {
  Check,
  PanelLeft,
  Ellipsis,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ShieldAlert,
  Shield,
  type LucideIcon,
} from 'lucide-react-native'
import { useKit } from './kit'
import { Icon } from './phoneKit'
import {ActionMenu, type MenuActions,usePressPulse, MotionPress, usePopupTransition} from './phoneMotion'
import { effortInk } from './desktopPalette'
import { EffortSlider, railHeader, railHeight } from './effortSlider'
import { compactEffort, slideIndex, effortStops, effortPosition, effortBadgeWidth, effortRailStart, effortRailWidth } from './phoneSelection'

type Slot = 'mode' | 'model' | 'access'
export type MenuChoice = {
  key: string
  title: string
  detail?: string
  icon?: LucideIcon
  checked?: boolean
  run: () => void
}
type PickProps = {
  label: string
  expanded: boolean
  style: ViewStyle
  children: React.ReactNode
  reveal: () => void
  dismiss: () => void
  hover: (i: number) => void
  impactIndex?: number
  choose: (i: number) => void
  index: (x: number, y: number, width: number, captured: boolean) => number
}

// Keep the original touch target mounted until release. A native Modal would steal the gesture.
export function SlideButton({
  label,
  expanded,
  style,
  children,
  reveal,
  dismiss,
  hover,
  impactIndex,
  choose,
  index,
}: PickProps) {
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const { feedback, t: labelFor } = useKit()
  const pulse=usePressPulse()
  const delay = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const start = useRef({ x: 0, y: 0, localX: 0, localY: 0, shown: false, moved: false, hit: -1 })
  const size = useRef({ width: 0, height: 0 })
  const clear = () => {
    if (delay.current) clearTimeout(delay.current)
    delay.current = undefined
  }
  useEffect(() => clear, [])
  function show() {
    clear()
    if (start.current.shown) return
    start.current.shown = true
    feedback('select')
    if (!expanded) reveal()
  }
  function track(e: GestureResponderEvent) {
    const t = e.nativeEvent,
      s = start.current
    const dy = t.pageY - s.y,
      dx = t.pageX - s.x
    if (!s.moved && Math.abs(dy) < 7 && Math.abs(dx) < 9) return
    s.moved = true
    if (!s.shown && dy >= 6) show()
    const hit = s.shown ? index(s.localX + dx, s.localY + dy - size.current.height, size.current.width, s.hit >= 0) : -1
    if (s.hit !== hit) {
      s.hit = hit
      hover(hit)
      if (hit >= 0 && hit !== impactIndex) feedback('select')
    }
  }
  const toggle = () => {
    feedback('select')
    expanded ? dismiss() : reveal()
  }
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={label}
      accessibilityHint={labelFor('轻点展开，或按住向下滑动选择','Tap to open or drag down to choose')}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={toggle}
      onLayout={(e) => {
        size.current = e.nativeEvent.layout
      }}
      style={style}
      onTouchStart={reserveSwipe}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        pulse.down()
        clear()
        const t = e.nativeEvent
        start.current = {
          x: t.pageX,
          y: t.pageY,
          localX: t.locationX,
          localY: t.locationY,
          shown: false,
          moved: false,
          hit: -1,
        }
        delay.current = setTimeout(show, 175)
      }}
      onResponderMove={track}
      onResponderRelease={(e) => {
        pulse.up()
        clear()
        track(e)
        const s = start.current
        hover(-1)
        if (!s.moved) {
          if (!s.shown) toggle()
          return
        }
        if (s.hit >= 0) choose(s.hit)
        else if (s.shown) dismiss()
      }}
      onResponderTerminationRequest={() => false}
      onResponderTerminate={() => {
        pulse.up()
        clear()
        hover(-1)
        dismiss()
      }}
    >
      <Animated.View pointerEvents="none" style={[styles.inline,{transform:[{scale:pulse.press.interpolate({inputRange:[0,1],outputRange:[1,.9]})}]}]}>
        {children}
      </Animated.View>
    </View>
  )
}

const barHeight = chatFrame.header
const hitHeight = 44
const padding = 6
export function ChatHeader({
  onTouch,
  sidebar,
  title,
  pinned,
  manage,
  more,
  menu,
  setMenu,
  titles,
  choices,
  room,
}: {
  onTouch?: () => void
  sidebar?: () => void
  title: string
  pinned?: boolean
  manage?: () => void
  more: MenuActions
  menu: Slot | null
  setMenu: (key: Slot | null) => void
  titles: Record<Slot, string>
  choices: Record<Slot, MenuChoice[]>
  room: number
}) {
  const { c, dark, reduceMotion, t } = useKit()
  const { fontScale } = useWindowDimensions()
  const [width, setWidth] = useState(0)
  // Let short conversation names give the model the rest of the line.
  const modelWidth = modelLabelWidth(width, title, fontScale)
  const [hover, setHover] = useState(-1)
  const frames = useRef<Record<string, { x: number; width: number }>>({})
  const [railPreview, setPreview] = useState<number>()
  const stops = effortStops(choices.mode)
  const reset = choices.mode.find((s) => s.key === 'default')
  const footer = stops.length > 0 && room - barHeight > 164
  const scroll = useRef(0)
  const modelX = useRef(0)
  const startX = (k: Slot) => (frames.current[k]?.x ?? 0) + (k === 'access' ? 0 : modelX.current)
  const {progress:appear,shown} = usePopupTransition(menu,reduceMotion)
  const leaving = useRef<Animated.CompositeAnimation | undefined>(undefined)
  const cancelExit = () => {
    const a = leaving.current
    if (!a) return
    leaving.current = undefined
    a.stop()
    appear.setValue(1)
  }
  const step = (key: Slot) =>
    Math.ceil((key === 'model' ? 55 : key === 'access' ? 59 : 44) * Math.max(1, fontScale))
  const maxHeight = Math.max(52, room - barHeight - 30)
  const w = (key: Slot) =>
    Math.min(Math.max(1, width - 20), key === 'mode' ? 344 : key === 'access' ? 286 : 318)
  function left(key: Slot) {
    const x = startX(key)
    const button = frames.current[key]?.width ?? 100
    const origin = x + (button - w(key)) / 2
    return Math.max(10, Math.min(origin, width - w(key) - 10))
  }
  useEffect(() => {
    scroll.current = 0
    setPreview(undefined)
    setHover(-1)
    return () => cancelExit()
  }, [menu, reduceMotion, appear])
  const close = () => {
    cancelExit()
    setHover(-1)
    setMenu(null)
  }
  const select = (k: Slot, i: number) => {
    const picked = (k === 'mode' ? stops : choices[k])[i]
    if (k !== 'mode' || !picked || reduceMotion || menu !== k) {
      close()
      picked?.run()
      return
    }
    // One-stroke selection from the header. Commit immediately, keep the
    // last preview through the ripple and let a new touch interrupt the exit.
    const impact = i === stops.length - 1 && !picked.checked
    setPreview(i)
    if (!picked.checked) picked.run()
    const a = Animated.sequence([
      Animated.delay(impact ? 270 : 44),
      Animated.timing(appear, {
        toValue: 0,
        easing: Easing.in(Easing.quad),
        duration: impact ? 166 : 125,
        useNativeDriver: true,
      }),
    ])
    leaving.current = a
    a.start(({ finished }) => {
      if (!finished || leaving.current !== a) return
      leaving.current = undefined
      setMenu(null)
    })
  }
  function trigger(k: Slot, label: string) {
    const on = menu === k
    const badge = k === 'mode'
    const access = k === 'access'
    const Guard =
      choices.access.find((v) => v.checked)?.key === 'full'
        ? ShieldAlert
        : choices.access.find((v) => v.checked)?.key === 'always'
          ? ShieldCheck
          : Shield

    return (
      <View
        key={k}
        onLayout={(e) => {
          frames.current[k] = e.nativeEvent.layout
        }}
        style={{
          flexShrink: k === 'model' ? 1 : 0,
          width: badge ? effortBadgeWidth : undefined,
          alignSelf: 'center',
        }}
      >
        <SlideButton
          label={label + t('，', ', ') + titles[k]}
          expanded={on}
          reveal={() => setMenu(k)}
          dismiss={close}
          hover={setHover}
          impactIndex={badge && stops.length > 1 ? stops.length - 1 : undefined}
          choose={(i) => select(k, i)}
          index={(x, y, _width, captured) => {
            const local = startX(k) + x - left(k)
            const above = padding + 4 + (barHeight - hitHeight) / 2
            if (k === 'mode') {
              const over = captured
                ? y >= above && y <= above + railHeader + railHeight + 132
                : local >= -9 && local <= w(k) + 9 &&
                  y >= above + railHeader - 5 && y <= above + railHeader + railHeight + 16
              const pos =
                over && stops.length > 0
                  ? effortPosition(
                      local - padding - effortRailStart,
                      effortRailWidth(w(k) - 2 * padding),
                      stops.length,
                      stops[0].key,
                    )
                  : undefined
              setPreview(pos)
              return pos === undefined ? -1 : Math.round(pos)
            }
            if (local < -9 || local > w(k) + 9) return -1
            return slideIndex(
              'down',
              y,
              step(k),
              choices[k].length,
              padding + 4 + (barHeight - hitHeight) / 2,
              k === 'model' && footer ? maxHeight - 64 : maxHeight,
              menu === k ? scroll.current : 0,
            )
          }}
          style={{
            height: hitHeight,
            width: badge ? effortBadgeWidth : undefined,
            minWidth: access ? 44 : undefined,
            justifyContent: 'center',
            alignItems: 'center',
            paddingHorizontal: access ? 8 : badge ? 8 : 0,
            paddingLeft: access ? 8 : badge ? 7 : 10,
            paddingRight: access ? 8 : badge ? 10 : 5,
          }}
        >
          {access ? (
            <Guard
              size={19}
              strokeWidth={1.9}
              color={Guard === ShieldAlert ? '#d07726' : on ? c.accent : c.text}
            />
          ) : (
            <>
              {badge && (
                <View
                  style={{
                    width: StyleSheet.hairlineWidth,
                    backgroundColor: c.border,
                    height: 15,
                    marginRight: 3,
                  }}
                />
              )}
              <Text
                numberOfLines={1}
                ellipsizeMode="middle"
                maxFontSizeMultiplier={1.2}
                style={{
                  flexShrink: 1,
                  ...(badge ? { flex: 1, textAlign: 'center' as const } : {}),
                  fontSize: badge ? 12 : 13,
                  fontWeight: badge ? '700' : '500',
                  color: badge ? effortInk(titles.mode, c, dark) : on ? c.accent : c.text,
                }}
              >
                {badge ? compactEffort(titles.mode) : titles.model}
              </Text>
              {!badge &&
                (on ? <ChevronUp size={12} color={c.accent} /> : <ChevronDown size={12} color={c.muted} />)}
            </>
          )}
        </SlideButton>
      </View>
    )
  }
  const {hideHeader} = useTypingViewport()
  if(hideHeader && !menu) return null
  return (
    <>
      <View style={{ height: barHeight }} />
      <View
        pointerEvents="box-none"
        accessibilityViewIsModal={!!menu}
        onTouchStart={() => {
          onTouch?.()
          if (leaving.current) {
            cancelExit()
            setPreview(undefined)
          }
        }}
        style={[StyleSheet.absoluteFill, { zIndex: 20 }]}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      >
        <View
          style={{
            height: barHeight,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 7,
            backgroundColor: c.bg,
            borderBottomColor: c.border,
            borderBottomWidth: StyleSheet.hairlineWidth,
          }}
        >
          {sidebar && (
            <Icon
              icon={PanelLeft}
              label={pinned ? t('收起侧栏', 'Close sidebar') : t('侧栏', 'Sidebar')}
              circle
              width={44}
              onPress={sidebar}
            />
          )}
          <MotionPress
            accessibilityRole={manage ? 'button' : 'header'}
            disabled={!manage}
            style={{ flex: 1, paddingLeft: 4, paddingRight: 10, height: 44, justifyContent: 'center' }}
            onPress={manage}
          >
            <Text numberOfLines={1} style={{ ...chatFrame.title, color: c.text }}>
              {title}
            </Text>
          </MotionPress>
          <View
            style={{
              ...chatFrame.chip,
              backgroundColor: c.surface,
              maxWidth: width ? modelWidth : '35%',
            }}
            onLayout={(e) => {
              modelX.current = e.nativeEvent.layout.x
            }}
          >
            {trigger('model', t('切换模型', 'Model'))}
            {stops.length > 0 && trigger('mode', t('思考强度', 'Reasoning effort'))}
          </View>
          {trigger('access', t('操作等级', 'Permissions'))}
          <ActionMenu icon={Ellipsis} size={44} label={t('更多','More')} actions={more} beforeOpen={menu?close:undefined}/>
        </View>
        {shown && (
          <>
            <Pressable
              pointerEvents={menu?'auto':'none'}
              accessibilityElementsHidden={!menu}
              accessibilityLabel={t('收起菜单','Close menu')}
              style={[StyleSheet.absoluteFill, { top: barHeight }]}
              onPress={close}
            />
            <Animated.View
              key={shown}
              pointerEvents={menu?'auto':'none'}
              accessibilityElementsHidden={!menu}
              importantForAccessibility={menu?'auto':'no-hide-descendants'}
              style={{
                position: 'absolute',
                top: barHeight + 4,
                left: left(shown),
                width: w(shown),
                opacity: appear,
                backgroundColor: c.elevated,
                borderRadius: corners.card,
                borderColor: c.glassBorder,
                borderWidth: StyleSheet.hairlineWidth,
                boxShadow: '0 8px 32px -5px ' + c.shadowStrong,
                transform: [
                  { translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) },
                  { scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.975, 1] }) },
                ],
                transformOrigin: [Math.max(0,Math.min(w(shown),startX(shown)+(frames.current[shown]?.width??100)/2-left(shown))),0,0],
                padding,
                overflow: 'hidden',
              }}
            >
              {shown === 'mode' ? (
                <EffortSlider
                  steps={stops}
                  reset={reset}
                  model={titles.model}
                  switchModel={() => setMenu('model')}
                  external={railPreview}
                />
              ) : (
                <>
                  <ScrollView
                    bounces={false}
                    style={{ maxHeight: shown === 'model' && footer ? maxHeight - 64 : maxHeight }}
                    keyboardShouldPersistTaps="handled"
                    onScroll={(e) => {
                      scroll.current = e.nativeEvent.contentOffset.y
                    }}
                    scrollEventThrottle={16}
                  >
                    {choices[shown].map(({ key, icon: Symbol, title, detail, checked }, i) => {
                      return (
                        <MotionPress
                          key={key}
                          accessibilityRole="button"
                          accessibilityState={{ selected: !!checked }}
                          onPress={() => select(shown, i)}
                          style={({ pressed }) => ({
                            height: step(shown),
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 10,
                            borderRadius: corners.field,
                            paddingHorizontal: 12,
                            backgroundColor:
                              hover === i || pressed ? c.hover : checked ? c.soft : 'transparent',
                          })}
                        >
                          {Symbol && <Symbol size={17} color={checked ? c.accent : c.muted} />}
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              numberOfLines={1}
                              ellipsizeMode={shown === 'model' ? 'middle' : 'tail'}
                              style={{
                                fontSize: 14,
                                fontWeight: '500',
                                color: checked ? c.accent : c.text,
                              }}
                            >
                              {title}
                            </Text>
                            {!!detail && (
                              <Text numberOfLines={1} style={{ fontSize: 11.5, color: c.muted }}>
                                {detail}
                              </Text>
                            )}
                          </View>
                          {checked && <Check size={16} color={c.accent} />}
                        </MotionPress>
                      )
                    })}
                  </ScrollView>
                  {shown === 'model' && footer && (
                    <EffortSlider
                      compact
                      steps={stops}
                      reset={reset}
                      model={titles.model}
                      switchModel={() => setMenu('mode')}
                    />
                  )}
                </>
              )}
            </Animated.View>
          </>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({ inline: { flexDirection: 'row', alignItems: 'center', gap: 4 } })
