import { corners } from './corners'
import React, { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { ArrowLeft, ChevronDown, Ellipsis, PanelLeft } from 'lucide-react-native'
import { useFlow } from './flow'
import { DetailAtRoot, useKit, useLayoutMetrics } from './kit'
import { useKeyboardOpen, useTypingViewport } from './keyboardView'
import { chatFrame, modelLabelWidth } from './chatLayout'
import { LocalTabs, usePhoneSwitch } from './phoneContext'
import { NavPill } from './phoneDock'
import { useComposerMotion } from './dockTransition'
import { ActionMenu, MotionPress, type MenuActions } from './phoneMotion'
import type { AnchorRect } from './popupPlacement'
import { effortBadgeWidth, compactEffort, effortTitle, navOnLeft, navWidth, type PhonePage } from './phoneSelection'
import { PersistentMark } from './effortLens'
import { effortInk } from './desktopPalette'

type RuntimeControl = { anchor?: AnchorRect; effortOnly?: boolean; initialAgents?: boolean }

// The header, overflow menu and /model action all use the same control.
// Remeasure on each invocation so fold/unfold and split views stay anchored.
export function useComputerRuntime() {
  const target = useRef<React.ComponentRef<typeof View>>(null)
  const agentTarget = useRef<React.ComponentRef<typeof View>>(null)
  const [visible, setVisible] = useState<RuntimeControl>()
  const close = useCallback(() => setVisible(undefined), [])
  const present = useCallback((effortOnly = false, initialAgents = false) => {
    Keyboard.dismiss()
    const from = initialAgents && agentTarget.current ? agentTarget : target
    const chip = from.current
    if (!chip) return
    chip.measureInWindow((x, y, width, height) => {
      if (from.current !== chip) return
      setVisible({
        anchor: width > 0 && height > 0 ? { x, y, width, height } : undefined,
        effortOnly,
        initialAgents,
      })
    })
  }, [])
  const open = useCallback((effortOnly = false) => present(effortOnly, false), [present])
  const agents = useCallback(() => present(false, true), [present])
  const models = useCallback(() => open(false), [open])
  return { target, agentTarget, visible, close, open, models, agents }
}

// A connected conversation keeps its own back stack and permissions. Only
// the shared mobile navigation switches between local and PC destinations.
export function useComputerDock(blocked: boolean, extraPad: number) {
  const { settings } = useKit()
  const { rail } = useLayoutMetrics()
  const local = usePhoneSwitch()
  const apple = useContext(LocalTabs)
  const flow = useFlow()
  const active = useIsFocused()
  const [typing, focus] = useState(false)
  const [open, expand] = useState(false)
  const keyboard = useKeyboardOpen()
  const previousKeyboard = useRef(keyboard)
  const enabled = !rail && !!(local || apple)
  const hidden = !active || typing || keyboard || blocked
  useEffect(() => {
    if (hidden) expand(false)
  }, [hidden])
  useEffect(() => {
    // Android can close its IME with Back without blurring the editor.
    // Only handle a visible-to-hidden transition in this conversation.
    const closed = previousKeyboard.current && !keyboard
    previousKeyboard.current = keyboard
    if (Platform.OS === 'android' && active && typing && closed) {
      Keyboard.dismiss()
      focus(false)
    }
  }, [keyboard, active, typing])
  useEffect(() => {
    if (!open || !active) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      expand(false)
      return true
    })
    return () => back.remove()
  }, [open, active])
  function select(tab: PhonePage) {
    expand(false)
    if (!flow.isVisible() || blocked || tab === 'Workspace') return
    if (local) return local(undefined, tab)
    if (apple?.current) {
      apple.current(tab)
      flow.root()
    }
  }
  return {
    reserve: enabled && !hidden,
    focus,
    leaveEditor: typing ? Keyboard.dismiss : undefined,
    overlay: enabled && (
      <View
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, { left: extraPad, right: extraPad, zIndex: 15 }]}
      >
        <NavPill
          active="Workspace"
          computerChat
          left={navOnLeft(settings.navSide)}
          hidden={hidden}
          open={open}
          expand={expand}
          select={select}
          compose={() => select('Home')}
        />
      </View>
    ),
  }
}

export function ComputerEditorRow({ reserve, children }: { reserve: boolean; children: ReactNode }) {
  const { settings, reduceMotion } = useKit()
  const motion = useComposerMotion(navOnLeft(settings.navSide))
  const space = useRef(new Animated.Value(reserve ? 1 : 0)).current
  useEffect(() => {
    const transition = Animated.timing(space, {
      toValue: reserve ? 1 : 0,
      duration: reduceMotion ? 0 : 190,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    })
    transition.start()
    return () => transition.stop()
  }, [reserve, reduceMotion, space])
  return (
    <Animated.View
      style={{ ...motion, flexDirection: navOnLeft(settings.navSide) ? 'row' : 'row-reverse', alignItems: 'flex-end' }}
    >
      <Animated.View pointerEvents="none" style={{ width: Animated.multiply(space, navWidth + 8) }} />
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </Animated.View>
  )
}

export function ComputerChatHeader({
  title,
  onTitle,
  model,
  effort,
  target,
  pick,
  status,
  alert,
  quick,
  more,
  onBack,
  hideEffort = false,
}: {
  title: string
  onTitle?: () => void
  model: string
  effort?: string
  target: React.RefObject<React.ComponentRef<typeof View> | null>
  pick?: (effortOnly: boolean) => void
  status?: string
  alert?: boolean
  quick?: ReactNode
  more?: MenuActions
  onBack: () => void
  hideEffort?: boolean
}) {
  const { c, dark, t, feedback } = useKit()
  const { top } = useSafeAreaInsets()
  const { fontScale } = useWindowDimensions()
  const { toggleSidebar, detailWidth, gap, sidebarCollapsed } = useLayoutMetrics()
  const split = useContext(DetailAtRoot)
  const [width, measure] = useState(detailWidth)
  const {hideHeader} = useTypingViewport()
  if(hideHeader) return <View style={{height:top,backgroundColor:c.bg}}/>
  const left = !split || !gap
  const available = modelLabelWidth(
    width,
    title,
    fontScale,
    14 + (left ? 36 : 0) + (more ? 36 : 0) + (quick ? 41 : 0),
  )
  const open = (effortOnly: boolean) => {
    if (!pick) return
    feedback('select')
    pick(effortOnly)
  }
  const value = effort || 'default'
  const Back = split ? PanelLeft : ArrowLeft
  return (
    <View style={{ paddingTop: top, backgroundColor: c.bg }} onTouchStart={Keyboard.dismiss}>
      <View
        onLayout={(e) => measure(e.nativeEvent.layout.width)}
        style={{
          height: chatFrame.header,
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 7,
          borderBottomColor: c.border,
          borderBottomWidth: StyleSheet.hairlineWidth,
        }}
      >
        {left && (
          <MotionPress
            accessibilityRole="button"
            onPress={split ? toggleSidebar : onBack}
            hitSlop={4}
            accessibilityLabel={
              split
                ? sidebarCollapsed
                  ? t('展开侧栏', 'Open sidebar')
                  : t('收起侧栏', 'Close sidebar')
                : t('返回', 'Back')
            }
            style={({ pressed }) => [styles.side, { backgroundColor: pressed ? c.hover : 'transparent' }]}
          >
            <Back size={19} strokeWidth={1.85} color={c.text} />
          </MotionPress>
        )}
        <MotionPress
          disabled={!onTitle}
          accessibilityRole={onTitle ? 'button' : 'header'}
          onPress={onTitle}
          accessibilityLabel={status ? title + ' · ' + status : title}
          style={{ height: 44, justifyContent: 'center', flex: 1, paddingLeft: 4, paddingRight: 10 }}
        >
          <Text numberOfLines={1} style={[chatFrame.title, { color: c.text }]}>
            {title}
          </Text>
          {!!status && (
            <Text numberOfLines={1} style={{ fontSize: 11.5, color: c.warning }}>
              {status}
            </Text>
          )}
        </MotionPress>
        <View
          ref={target}
          collapsable={false}
          style={[
            chatFrame.chip,
            { maxWidth: available || '35%', backgroundColor: alert ? c.dangerSoft : c.surface },
          ]}
        >
          <MotionPress
            accessibilityRole={pick ? 'button' : 'text'}
            accessibilityLabel={t('代理与模型', 'Agent and model') + ' · ' + model}
            disabled={!pick}
            onPress={() => open(false)}
            style={[
              styles.choice,
              { flexShrink: 1, paddingLeft: 10, paddingRight: hideEffort ? 10 : 5, gap: 4 },
            ]}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              maxFontSizeMultiplier={1.2}
              style={{ fontSize: 13, fontWeight: '500', color: alert ? c.danger : c.text, flexShrink: 1 }}
            >
              {model}
            </Text>
            {!!pick && available >= 128 && <ChevronDown size={12} color={c.muted} />}
          </MotionPress>
          {!hideEffort && (
            <MotionPress
              accessibilityRole={pick ? 'button' : 'text'}
              disabled={!pick}
              onPress={() => open(true)}
              accessibilityLabel={t('思考强度', 'Reasoning effort') + ' · ' + effortTitle(value)}
              style={[styles.choice, { width: effortBadgeWidth, flexShrink: 0, paddingLeft: 6, paddingRight: 8, gap: 4 }]}
            >
              <View style={{ height: 15, width: StyleSheet.hairlineWidth, backgroundColor: c.border }} />
              {value === 'persistent' ? <PersistentMark size={22} /> : <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '700', color: effortInk(value, c, dark) }}
              >
                {compactEffort(value)}
              </Text>}
            </MotionPress>
          )}
        </View>
        {quick}
        {more && <ActionMenu icon={Ellipsis} label={t('更多', 'More')} actions={more} />}
      </View>
    </View>
  )
}
const styles = StyleSheet.create({
  side: { width: 36, height: 40, justifyContent: 'center', alignItems: 'center', borderRadius: corners.pill },
  choice: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
})
