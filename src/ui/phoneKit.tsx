import { corners, innerCorner } from './corners'
import { ReservePaneSwipe } from './paneGesture'
import * as Clipboard from 'expo-clipboard'
import { EditKeys, FoldControls, type FoldTools } from './foldControls'
import { foldPaste, foldStep, type FoldInputPlan, type Selection } from './foldInput'
import { useTypingViewport } from './keyboardView'
import { StarterList, useProjectCard, useStarterPrompts } from './projectSuggestions'
import type { ProjectSeed } from './projectBrief'
import type { StarterSeed } from './starterPrompts'
import { starterPresentation } from './starterMotion'
import { projectWelcome, welcomeLayout } from './adaptive'
import { chatFrame, editorHeight, mobileEditor } from './chatLayout'
import { ComposerHint } from './composerHint'
import { useComposerMotion } from './dockTransition'
import { usePhoneShortcutBar } from './phoneShortcutBar'
import type { ComposerShortcuts } from './phoneComposerShortcuts'
import React, { useEffect, useRef, useState } from 'react'
import {
  Animated,
  Easing,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ViewStyle,
} from 'react-native'
import {
  AppWindow,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  ListChecks,
  ListPlus,
  CornerUpLeft,
  CircleStop,
  MessageSquare,
  Mic,
  Monitor,
  Plus,
  RefreshCw,
  Bot,
  Sparkles,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import { ChatPaper, ChatGreeting, LivingBot } from './chatWelcome'
import { useKit } from './kit'
import { Reply } from './reply'
import { usePacedText } from './usePacedText'
import { citedReply, pacedReplyText } from './phoneCitedReply'
import { PhoneSources } from './phoneSources'
import { ReplyBar } from './replyBar'
import { ActionMenu, type MenuActions, MotionPress as Pressable } from './phoneMotion'
import { ToolCards, VisualCard } from './phoneCards'
import { canRetryTask, present } from './phoneVisual'
import { citationTurn, memorySources, phoneReplyContent, remainingDraft, resultFirst } from './phoneTaskTurn'
import { displayedPrompt } from './phoneTextActions'
import { useMessageText } from './phoneTextMenu'
import { savedRecipe } from './phoneSkills'
import type { Document, PhoneView, Progress, ToolEvent, Turn, SkillBook } from '../../modules/kivio-agent'

import { navWidth, navOnLeft } from './phoneSelection'

export function useColors() {
  const { c, dark } = useKit()
  return {
    dark,
    bg: c.bg,
    paper: c.card,
    surface: c.surface,
    text: c.text,
    sub: c.muted,
    line: c.border,
    mute: c.strong,
    bubble: c.bubble,
    tint: c.soft,
    pill: c.hover,
    blue: c.accent,
    active: c.softDeep,
    onAccent: c.onAccent,
    danger: c.danger,
    success:c.success,warning:c.warning,secondary:c.secondary,
  }
}

export type Action = () => void
export const row = { flexDirection: 'row', alignItems: 'center' } as const
export function Icon({
  icon: I,
  label,
  onPress,
  onLongPress,
  disabled,
  color,
  circle,
  size = 19,
  width = 41,
  fill,
  disc,
}: {
  icon: LucideIcon
  label: string
  onPress: Action
  onLongPress?: Action
  disabled?: boolean
  color?: string
  circle?: boolean
  size?: number
  width?: number
  fill?: string
  disc?: number
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      hitSlop={width < mobileEditor.target ? 4 : 0}
      disabled={disabled}
      onLongPress={onLongPress}
      onPress={onPress}
      style={({ pressed }) => [
        {
          width,
          height: width,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: fill || circle ? width / 2 : corners.inset,
          opacity: disabled ? 0.35 : pressed ? 0.55 : 1,
        },
        circle && pressed ? { backgroundColor: c.pill } : undefined,
        fill && !disc ? { backgroundColor: fill } : undefined,
      ]}
    >
      {fill && !!disc && (
        <View pointerEvents="none" style={{
          position: 'absolute', backgroundColor: fill, width: disc, height: disc, borderRadius: disc / 2,
        }} />
      )}
      <I size={size} color={color ?? c.text} strokeWidth={1.8} />
    </Pressable>
  )
}

export function Top({ title, back, right }: { title: string; back: Action; right?: React.ReactNode }) {
  const c = useColors()
  const { t } = useKit()
  return (
    <View
      style={[
        row,
        {
          height: 54,
          paddingHorizontal: 8,
          gap: 1,
          backgroundColor: c.bg,
        },
      ]}
    >
      <Icon icon={ArrowLeft} label={t("返回","Back")} onPress={back} circle />
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={{ color: c.text, fontSize: 17, fontWeight: '600', flex: 1, paddingLeft: 5 }}
      >
        {title}
      </Text>
      {right}
    </View>
  )
}

export const settingsColumn = {
  width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 4,
} as const
const FlatRows = React.createContext(false)
export function PlainList({ children }: { children: React.ReactNode }) {
  return <FlatRows.Provider value={true}>{children}</FlatRows.Provider>
}
export function Group({
  title,
  children,
  style,
}: {
  title?: string
  children: React.ReactNode
  style?: ViewStyle
}) {
  const plain = React.useContext(FlatRows)
  const c = useColors()
  return (
    <View style={[{ marginBottom: 13 }, style]}>
      {title && (
        <Text
          style={{
            color: c.sub,
            paddingHorizontal: plain ? 0 : 6,
            marginTop: plain ? 13 : 10,
            marginBottom: plain ? 13 : 8,
            fontSize: 13,
            fontWeight: '500',
          }}
        >
          {title}
        </Text>
      )}
      <View
        style={
          plain
            ? undefined
            : {
                backgroundColor: c.paper,
                borderColor: c.line,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: corners.card,
                borderCurve: 'continuous',
                overflow: 'hidden',
              }
        }
      >
        {children}
      </View>
    </View>
  )
}

export function Item({
  leading,
  icon: I,
  title,
  middle,
  sub,
  value,
  color,
  onPress,
  right,
  selected,
  disabled,
  long,
  slide,
}: {
  leading?: React.ReactNode
  icon?: LucideIcon
  title: string
  middle?: boolean
  sub?: string
  value?: string
  color?: string
  onPress?: Action
  right?: React.ReactNode
  selected?: boolean
  disabled?: boolean
  long?: Action
  slide?: Pick<React.ComponentProps<typeof Pressable>, 'delayLongPress' | 'onLongPress' | 'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel'>
}) {
  const plain = React.useContext(FlatRows)
  const c = useColors()
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={title}
      accessibilityState={{ disabled, selected }}
      disabled={!onPress || disabled}
      onPress={onPress}
      onLongPress={long}
      {...(disabled ? undefined : slide)}
      style={({ pressed }) => [
        row,
        {
          gap: 11,
          marginHorizontal: plain ? -8 : 5,
          paddingLeft: plain ? 8 : 10,
          borderRadius: plain ? corners.inset : innerCorner(corners.card, 5),
          borderCurve: 'continuous',
          opacity: disabled ? 0.45 : 1,
          backgroundColor: pressed ? c.active : selected ? c.tint : 'transparent',
        },
      ]}
    >
      {leading}
      {I && <I size={18} strokeWidth={1.8} color={color ?? (selected ? c.blue : c.sub)} />}
      <View
        style={[
          row,
          {
            flex: 1,
            gap: 8,
            paddingVertical: 9,
            minHeight: 48,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: c.line,
            paddingRight: plain ? 8 : 10,
          },
        ]}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={2} style={{ fontSize: 15.5, color: color ?? (selected ? c.blue : c.text), fontWeight: '500' }}>
            {title}
          </Text>
          {!!sub && (
            <Text numberOfLines={2} style={{ color: c.sub, fontSize: 12.5, lineHeight: 18 }}>
              {sub}
            </Text>
          )}
        </View>
        {value && (
          <Text
            style={{ color: c.sub, fontSize: 14, maxWidth: '46%' }}
            numberOfLines={1}
            ellipsizeMode={middle ? 'middle' : 'tail'}
          >
            {value}
          </Text>
        )}
        {right ??
          (selected ? (
            <Check size={18} color={c.blue} />
          ) : onPress ? (
            <ChevronRight size={16} color={plain ? c.line : c.mute} />
          ) : null)}
      </View>
    </Pressable>
  )
}

function StarterFrame({ motion, children }: {
  motion: ReturnType<typeof starterPresentation>
  children: React.ReactNode
}) {
  const { target, duration } = motion
  const [progress] = useState(() => new Animated.Value(0))
  const [height, measure] = useState(0)
  const ready = height > 0
  const frame = React.useMemo(() => ({
    height: Animated.multiply(progress, height),
    opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
  }), [progress, height])
  React.useLayoutEffect(() => {
    if (!ready) return
    if (!duration) {
      progress.setValue(target)
      return
    }
    // Keep the current fraction when an IME transition reverses mid-gesture.
    const animation = Animated.timing(progress, {
      toValue: target, duration, easing: Easing.out(Easing.cubic),
      useNativeDriver: false, isInteraction: false,
    })
    animation.start()
    return () => animation.stop()
  }, [progress, target, duration, ready])
  return (
    <Animated.View
      pointerEvents={ready ? motion.pointerEvents : 'none'}
      accessibilityElementsHidden={!ready || motion.accessibilityElementsHidden}
      importantForAccessibility={ready ? motion.importantForAccessibility : 'no-hide-descendants'}
      style={[{ overflow: 'hidden', width: '100%' }, frame]}
    >
      {/* Measure at the final width even when the keyboard has collapsed the frame. */}
      <View
        collapsable={false}
        style={{ position: 'absolute', left: 0, right: 0, top: 0 }}
        onLayout={e => measure(Math.ceil(e.nativeEvent.layout.height))}
      >
        {children}
      </View>
    </Animated.View>
  )
}

export function Start({
  onSelect,
  keyboard,
  bot, mascot, portrait,
  visible = true,
  covered = false,
  project,
  starters,
}: {
  project?: { seed: ProjectSeed | undefined; fill: (value: string) => void; resume?:(id:string)=>void }
  starters?: { seed: StarterSeed | undefined; fill: (value: string) => void }
  onSelect?: (key: string) => void
  keyboard: boolean
  bot?: string
  mascot?: string
  portrait?: string
  visible?: boolean
  covered?: boolean
}) {
  const c = useColors()
  const { t, reduceMotion } = useKit()
  const { fontScale } = useWindowDimensions()
  const [pane, measure] = useState<{ width: number; height: number }>()
  const plan = projectWelcome(pane, fontScale)
  const motion = starterPresentation(keyboard, covered || !visible, reduceMotion)
  const projectCard = useProjectCard(project?.seed, project?.fill, plan.compact, undefined, project?.resume, motion.paused)
  const prompts = useStarterPrompts(projectCard ? undefined : starters?.seed, motion.paused)
  const card = projectCard ?? (prompts && starters && (
    <StarterList prompts={prompts} fill={starters.fill} compact={plan.compact} />
  ))
  const columns = !!card && plan.columns
  const layout = card ? plan.greeting : welcomeLayout(pane?.height, fontScale, keyboard)
  const inline = layout !== 'regular'
  const compactActions = columns || (!!pane && pane.width < 350 * fontScale)
  const shortcuts: [LucideIcon, string, string][] = [
    [FileText, t('图文处理', 'Files'), 'background'],
    [Bot, t('数字员工', 'Bots'), 'bots'],
    [Monitor, t('电脑', 'Computer'), 'computers'],
  ]
  const actions = !keyboard && onSelect && (
    <View
      style={[
        row,
        {
          gap: 5,
          marginTop: layout === 'hidden' ? 5 : inline || columns ? 14 : 23,
          flexWrap: 'wrap',
          justifyContent: 'center',
          paddingHorizontal: 8,
        },
      ]}
    >
      {shortcuts.map(([I, label, id]) => (
        <Pressable
          key={id}
          onPress={() => onSelect(id)}
          style={({ pressed }) => [
            row,
            {
              backgroundColor: pressed ? c.active : c.paper,
              borderWidth: 0.85,
              borderColor: c.line,
              borderRadius: corners.field,
              gap: compactActions ? 4 : 6,
              minHeight: 44,
              paddingVertical: 10,
              paddingHorizontal: compactActions ? 9 : 12,
            },
          ]}
          hitSlop={2}
        >
          <I size={16} color={c.sub} />
          <Text style={{ fontSize: 13, color: c.text }}>{label}</Text>
        </Pressable>
      ))}
    </View>
  )
  const greeting = layout !== 'hidden' && <ChatGreeting bot={bot} mascot={mascot} portrait={portrait} inline={inline} visible={visible} />
  return (
    <View
      style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      onLayout={({
        nativeEvent: {
          layout: { width, height },
        },
      }) => measure(old => {
        // Prevent a short IME viewport from replacing the entire card layout
        // midway through collapse. Rotation still takes effect immediately.
        if (old?.width === width && (old.height === height || (keyboard && !!card))) return old
        return { width, height }
      })}
    >
      <ChatPaper />
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          alignItems: 'center',
          justifyContent: 'center',
          paddingBottom: (keyboard && !card) || inline || columns ? 0 : 12,
        }}
        keyboardShouldPersistTaps="handled"
        bounces={false}
        showsVerticalScrollIndicator={false}
      >
        {columns ? (
          <View
            style={{
              width: '100%',
              maxWidth: 852,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 12,
              gap: 12,
            }}
          >
            <View style={{ width: '45%', alignItems: 'center' }}>
              {greeting}
              {actions}
            </View>
            <View style={{ flex: 1 }}><StarterFrame motion={motion}>{card}</StarterFrame></View>
          </View>
        ) : (
          <>
            {greeting}
            {card && (
              <View style={{ width: '100%', maxWidth: 466, paddingHorizontal: 16 }}>
                <StarterFrame motion={motion}>
                  <View style={{ paddingTop: inline ? 3 : 13 }}>{card}</View>
                </StarterFrame>
              </View>
            )}
            {actions}
          </>
        )}
      </ScrollView>
    </View>
  )
}

export function Message({
  mascot, portrait, turn, inReview=false,
  source,
  live,
  activity,
  paused,
  running,
  busy,
  click,
  actions,
  book,
  children,
}: {
  book?: SkillBook
  actions?: readonly string[]
  children?: React.ReactNode
  mascot?: string
  portrait?: string
  inReview?:boolean
  turn: Turn
  source?: string
  live?: Progress
  activity?: ToolEvent[]
  paused?: boolean
  running: boolean
  busy: boolean
  click: (action: string, text: string) => void
}) {
  const c = useColors()
  const { t } = useKit()
  const { text: replyText, reviewing, streaming, inlineError, hideActions, stage } = phoneReplyContent(turn, inReview, running, live)
  // The image card supplies its own progress and status. Preserve the more
  // detailed native explanations for cancellation and failure.
  const text = turn.art && children && ['review', 'running', 'done'].includes(turn.art.status) ? '' : replyText
  const pacedText = pacedReplyText(usePacedText(text, streaming), text, streaming)
  const entered = useRef(running)
  const presentation = React.useMemo(
    () => present(pacedText, streaming, turn.marked, turn.servings),
    [pacedText, streaming, turn.marked, turn.servings],
  )
  // A compact card may be complete while the rest of the answer is streaming.
  // Only commit its final interaction once a matching record has been persisted.
  const pendingView = useRef<{ record?: string; data: string; key: string; patch: string } | undefined>(
    undefined,
  )
  const changeView = (key: 'replyView' | 'mark', patch: string) => {
    if (!running) return click(key, patch)
    if (turn.recordId && presentation.visual)
      pendingView.current = { record: turn.recordId, data: JSON.stringify(presentation.visual), key, patch }
  }
  useEffect(() => {
    if (running) return
    const last = pendingView.current
    pendingView.current = undefined
    if (
      last &&
      last.record === turn.recordId &&
      !turn.error &&
      presentation.visual &&
      JSON.stringify(presentation.visual) === last.data
    )
      click(last.key, last.patch)
  }, [running, turn.recordId, turn.error, presentation.visual, click])
  const currentMetrics = useRef(turn.metrics)
  useEffect(() => {
    currentMetrics.current = turn.metrics
  }, [turn.metrics])
  const onTableAction = useRef(click)
  React.useLayoutEffect(() => {
    onTableAction.current = click
  }, [click])
  const tableViews = React.useMemo(() => {
    const save =
      running || !turn.recordId
        ? undefined
        : (id: string, choice?: [number, number]) => {
            const metrics = { ...currentMetrics.current }
            if (choice) metrics[id] = choice
            else delete metrics[id]
            currentMetrics.current = metrics
            onTableAction.current('replyView', JSON.stringify({ metrics }))
          }
    const table = (part: 'a' | 'b') => ({ part, picks: turn.metrics, save })
    return { a: table('a'), b: table('b') }
  }, [running, turn.recordId, turn.metrics])
  const result = turn.draft?.text || presentation.plain
  const cited = React.useMemo(
    () => !text || turn.error ? undefined
      : citedReply(presentation.body, presentation.suffix, citationTurn(turn, live, activity)),
    [text, presentation.body, presentation.suffix, turn, live, activity],
  )
  const replyBody = cited?.body ?? presentation.body
  const replySuffix = cited?.suffix ?? presentation.suffix
  const appAction = turn.action?.kind === 'visibleApp'
  const { textActions, barActions } = useMessageText(click, turn, actions)
  const prompt = displayedPrompt(turn)
  const question = textActions('user', prompt)
  const reply = React.useMemo(
    () => running || hideActions || (turn.task && !turn.reported)
      ? undefined
      : textActions('assistant', presentation.plain),
    [running, hideActions, turn.task, turn.reported, textActions, presentation.plain],
  )
  const [showSource, toggleSource] = useState(false)
  const [showMemory, toggleMemory] = useState(false)
  const sources = running || reviewing ? '' : memorySources(turn, t)
  const completeAnswer = resultFirst(turn, running, reviewing)
  // A conversation keeps its work header in one slot from first activity
  // through commit. A separate device task still puts its receipt last.
  const after = completeAnswer && !!(turn.task || turn.reported)
  const missingDraft = completeAnswer && remainingDraft(turn, t)
  const tools = !inReview && (!turn.task || turn.reported || !children || (activity && !!(activity.length || turn.activity?.length))) && (
    <ToolCards
      key={'tools:' + (turn.recordId || turn.task || '')}
      turn={turn}
      mascot={mascot}
      portrait={portrait}
      activity={activity}
      stage={!activity?.length ? stage : undefined}
      replying={!!(replyBody || replySuffix || presentation.visual)}
      paused={paused}
      onView={running || (turn.task && !turn.reported) ? undefined : (v) => click('replyView', JSON.stringify(v))}
      saved={!!savedRecipe(book, turn.procedure)}
      live={live}
      running={running}
      save={book && (!actions || actions.includes('skill')) ? () => click('skill', '') : undefined}
    />
  )
  return (
    <View>
      <View style={{ gap: chatFrame.answer }}>
        <Pressable
          accessible={question ? false : undefined}
          onLongPress={question?.onLongPress ?? (() => click('repeat', prompt))}
          style={{
            alignSelf: 'flex-end',
            maxWidth: chatFrame.bubbleWidth,
            ...chatFrame.userBubble,
            gap: 5,
            backgroundColor: c.bubble,
          }}
        >
          {!!turn.file && (
            <Pressable disabled={!source} style={[row, { gap: 5 }]} onPress={() => toggleSource(!showSource)}>
              <FileText size={15} color={source ? c.blue : c.sub} />
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, color: c.sub }}>
                {turn.file}
              </Text>
              {!!source && (
                <Text style={{ fontSize: 13, color: c.blue }}>
                  {showSource ? t('收起原文', 'Hide original') : t('查看原文', 'Show original')}
                </Text>
              )}
            </Pressable>
          )}
          <Text selectable={!question} {...question} style={{ ...chatFrame.prompt, color: c.text }}>
            {prompt}
          </Text>
        </Pressable>
        {turn.guidance?.map((text, index) => (
          <View
            key={index}
            style={[
              row,
              {
                alignSelf: 'flex-end',
                maxWidth: '93%',
                gap: 7,
                paddingVertical: 9,
                paddingHorizontal: 14,
                backgroundColor: c.tint,
                borderRadius: corners.card,
              },
            ]}
          >
            <CornerUpLeft size={15} color={c.blue} />
            <Text {...textActions('user', text, true)} style={{ fontSize: 15, lineHeight: 22, color: c.text, flexShrink: 1 }}>{text}</Text>
          </View>
        ))}
        {!!source && showSource && (
          <View style={{ padding: 15, borderRadius: corners.field, backgroundColor: c.paper }}>
            <Text selectable style={{ fontSize: 15, color: c.text, lineHeight: 23 }}>
              {source}
            </Text>
          </View>
        )}
        {!after && tools}
        {inlineError && (
          <Pressable onPress={() => click('repeat', prompt)}>
            <Text style={{ color: c.sub, lineHeight: 22 }}>{inlineError}</Text>
            <Text style={{ color: c.blue, paddingTop: 8 }}>{t('重新编辑', 'Edit')}</Text>
          </Pressable>
        )}
        {!!replyBody && (
          <Reply
            body={replyBody}
            references={cited?.references}
            textActions={reply}
            tables={tableViews.a}
            streaming={streaming && !presentation.visual && !presentation.loading}
          />
        )}
        {!!presentation.loading && (
          <View style={[row, { gap: 9 }]}>
            <LivingBot size={26} working mascot={mascot} portrait={portrait} />
            <Text style={{ color: c.sub }}>{t('正在整理数据…', 'Preparing data…')}</Text>
          </View>
        )}
        {presentation.visual && (
          <VisualCard
            visual={presentation.visual}
            animate={entered.current}
            servings={turn.servings}
            onServe={(servings) => changeView('replyView', JSON.stringify({ servings }))}
            focus={turn.chartIndex}
            table={turn.chartTable}
            baseline={turn.chartBase}
            onPlot={(index, table, base) =>
              changeView('replyView', JSON.stringify({ chartIndex: index, chartTable: table, chartBase: base }))
            }
            initial={turn.marked}
            onMark={(items) => changeView('mark', JSON.stringify(items))}
          />
        )}
        {!!replySuffix && (
          <Reply
            body={replySuffix}
            references={cited?.references}
            textActions={reply}
            tables={tableViews.b}
            streaming={streaming}
          />
        )}
        {after && tools}
        {cited && !streaming && <PhoneSources
          key={'sources:' + (turn.recordId || turn.task || '')}
          sources={cited.sources}
          showSingle={reviewing || turn.completed === false}
        />}
        {!!sources && (
          <View>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: showMemory }}
              onPress={() => toggleMemory(value => !value)} style={[row, { minHeight: 44, gap: 8 }]}>
              <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 19, color: c.secondary }}>
                {t('本轮提供给模型的记忆', 'Memory provided this turn')} · {sources}
              </Text>
              <Text style={{ color: c.blue, fontSize: 13 }}>{showMemory ? t('收起', 'Hide') : t('选项', 'Options')}</Text>
            </Pressable>
            {showMemory && (
              <View style={[row, { gap: 16, flexWrap: 'wrap' }]}>
                <Pressable accessibilityRole="button" onPress={() => click('skipRecall', '')} style={{ paddingVertical: 12 }}>
                  <Text style={{ color: c.blue }}>{t('下次跳过记忆', 'Skip memory next time')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => click('manageRecall', '')} style={{ paddingVertical: 12 }}>
                  <Text style={{ color: c.blue }}>{t('查看、修改或删除', 'Review, edit or forget')}</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
        {turn.draft && (
          <Pressable
            onPress={() => click('save', result)}
            style={{ backgroundColor: c.paper, gap: 10, padding: 16, borderRadius: corners.field }}
          >
            <View style={[row, { gap: 9 }]}>
              <FileText color={c.blue} size={19} />
              <Text numberOfLines={1} style={{ color: c.text, fontWeight: '600', flex: 1, fontSize: 16 }}>
                {turn.draft.name}
              </Text>
              <ChevronRight color={c.mute} size={18} />
            </View>
            <Text numberOfLines={5} style={{ color: c.sub, lineHeight: 21 }}>
              {turn.draft.text}
            </Text>
            <Text style={{ color: c.blue, fontWeight: '500' }}>
              {t('编辑并保存副本', 'Edit and save a copy')}
            </Text>
          </Pressable>
        )}
        {turn.action && !reviewing && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={turn.action.label}
            disabled={busy}
            onPress={() => click('execute', '')}
            style={({ pressed }) => [
              row,
              {
                alignSelf: 'flex-start',
                maxWidth: '100%',
                gap: 9,
                minHeight: 46,
                paddingVertical: 10,
                paddingHorizontal: 15,
                borderRadius: corners.card,
                backgroundColor: c.tint,
                opacity: busy || pressed ? 0.65 : 1,
              },
            ]}
          >
            {appAction && <AppWindow size={18} color={c.blue} />}
            <Text style={{ color: c.blue, flexShrink: 1, fontSize: 15, fontWeight: '500' }}>
              {turn.action.sent && appAction
                ? t(`再次${turn.action.label}`, `${turn.action.label} again`)
                : turn.action.label}
            </Text>
            <ChevronRight size={16} color={c.blue} />
          </Pressable>
        )}
        {children}
        {!!missingDraft && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => click('repeat', missingDraft)}
            style={[row, { minHeight: 44, alignSelf: 'flex-start', paddingHorizontal: 12, backgroundColor: c.tint, borderRadius: corners.field }]}>
            <Text style={{ color: c.blue }}>{t('编辑缺项补查请求', 'Edit follow-up for missing item')}</Text>
          </Pressable>
        )}
        {!inReview && canRetryTask(turn) && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => click('retryTask', turn.prompt)}
            style={[
              row,
              {
                alignSelf: 'flex-start',
                minHeight: 44,
                paddingHorizontal: 14,
                borderRadius: corners.field,
                backgroundColor: c.tint,
                gap: 8,
              },
            ]}
          >
            <RefreshCw size={16} color={c.blue} />
            <Text style={{ color: c.blue }}>{t('重试', 'Retry')}</Text>
          </Pressable>
        )}
      </View>
      {!!result && !running && !hideActions && (!turn.task || turn.reported) && (
        <ReplyBar turn={turn} result={result} click={click} busy={busy} actions={barActions} />
      )}
    </View>
  )
}

// While a follow-up is being written the primary action queues it. Keep the
// cancel control reachable without destroying or submitting that draft.

function DraftStop({ visible, stop }: { visible: boolean; stop: Action }) {
  const { c, t, reduceMotion } = useKit()
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current
  useEffect(() => {
    const motion = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: reduceMotion ? 0 : visible ? 145 : 105,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    })
    motion.start()
    return () => motion.stop()
  }, [visible, reduceMotion, progress])
  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={{
        width: Animated.multiply(progress, mobileEditor.target),
        height: mobileEditor.target,
        alignItems: 'center',
        overflow: 'hidden',
        opacity: progress,
        transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }],
      }}
    >
      <Icon
        icon={CircleStop}
        width={mobileEditor.target}
        size={21}
        color={c.text}
        label={t('停止当前任务', 'Stop current task')}
        onPress={stop}
        disabled={!visible}
      />
    </Animated.View>
  )
}

export function Composer({
  fold,
  shortcuts,
  keyboard,
  inputRef,
  state,
  input,
  set,
  doc,
  imageAttachment,
  remove,
  edit,
  add,
  focusChanged,
  send,
  voice,
  recording,
  locked,
  stop,
  followUp,
  alternate,
  allowDocument = false,
  clearChatOnly,
  skill,
  clearSkill,
  changeSkill,
  maxLength = 8000,
}: {
  fold?: Pick<FoldTools, 'reader' | 'tools'> & { plan: FoldInputPlan; chat?: string }
  shortcuts?: ComposerShortcuts
  followUp?: 'queue' | 'guide'
  alternate?: Action
  allowDocument?: boolean
  clearChatOnly?: Action
  skill?: string
  clearSkill?: Action
  changeSkill?: Action
  maxLength?: number
  keyboard: boolean
  inputRef: React.RefObject<React.ElementRef<typeof TextInput> | null>
  state: Pick<PhoneView, 'active' | 'prefs'>
  input: string
  set: (v: string) => void
  doc?: Document
  imageAttachment?: React.ReactNode
  remove: Action
  edit: Action
  add: MenuActions
  focusChanged: (focused: boolean) => void
  send: Action
  voice: Action
  recording: boolean
  locked: boolean
  stop: Action
}) {
  const c = useColors()
  const { width, fontScale } = useWindowDimensions()
  const { usable } = useTypingViewport()
  const reserveSwipe = React.useContext(ReservePaneSwipe)
  const active = state.active
  const canSend = (!!input.trim() || (allowDocument && !!doc)) && !locked && !recording
  const sendingLater = !!followUp && canSend
  const stopping = active && !sendingLater
  const small = width < 366 || fontScale > 1.18
  const { reduceMotion, t, notice } = useKit()
  const [focused, focus] = useState(false)
  const selection = useRef<Selection | undefined>(undefined)
  const current = useRef(fold?.chat)
  const latest = useRef(input)
  const [editor, measureEditor] = useState(56)
  React.useLayoutEffect(() => {
    if (current.current !== fold?.chat) selection.current = undefined
    current.current = fold?.chat
    latest.current = input
    if (!input) selection.current = undefined
  }, [fold?.chat, input])
  const dock = fold?.plan.dock || 0
  const editing = !!fold && (keyboard || focused)
  const isRow = editing && fold.plan.keys === 'row'
  const isInline = editing && fold.plan.keys === 'inline'
  const { bar, move } = usePhoneShortcutBar(
    focused && !active && !locked && !recording && !followUp ? shortcuts : undefined,
    input, set, selectRange,
  )
  const area = dock - editor - 16 - (isRow ? 49 : 0) - (bar ? 60 : 0)
  function selectRange(start: number, end = start) {
    selection.current = { start, end }
    move(selection.current)
    inputRef.current?.setSelection(start, end)
  }
  async function paste() {
    const field = inputRef.current
    try {
      const clip = await Clipboard.getStringAsync()
      if (!field || field !== inputRef.current || current.current !== fold?.chat || latest.current !== input)
        return
      const result = foldPaste(input, selection.current, clip, maxLength)
      if (!result) {
        notice(clip ? t('输入已达上限', 'Message limit reached') : t('剪贴板里没有文字', 'No text to paste'))
        return
      }
      set(result.text)
      requestAnimationFrame(() => {
        if (current.current === fold?.chat && field === inputRef.current && latest.current === result.text)
          selectRange(result.caret)
      })
    } catch {
      notice(t('未能粘贴', 'Could not paste'))
    }
  }
  const editKeys = {
    text: !!input,
    move: (step: number) => selectRange(foldStep(input, selection.current, step)),
    select: () => selectRange(0, input.length),
    paste: () => void paste(),
    close: () => inputRef.current?.blur(),
  }
  const expanded = focused || keyboard
  const space = useRef(new Animated.Value(expanded ? 0 : 1)).current
  const entrance = useComposerMotion(navOnLeft(state.prefs.navSide))
  useEffect(() => {
    const animation = Animated.timing(space, {
      toValue: expanded ? 0 : 1,
      duration: reduceMotion ? 0 : 190,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    })
    animation.start()
    return () => animation.stop()
  }, [expanded, space, reduceMotion])
  function updateFocus(value: boolean) {
    focus(value)
    focusChanged(value)
  }
  const hint = recording
    ? t('正在聆听…', 'Listening…')
    : followUp === 'guide'
      ? t('补充任务要求', 'Guide task…')
      : followUp
        ? t('排队发送…', 'Queue…')
        : clearChatOnly
          ? t('发消息', 'Message')
          : small && !keyboard
            ? t('说点什么', 'Ask…')
            : t('说说要做的事', 'Ask Kivio')
  const action = sendingLater
    ? followUp === 'guide'
      ? t('引导', 'Guide')
      : t('排队', 'Queue')
    : stopping
      ? t('停止任务', 'Stop')
      : recording
        ? t('停止听写', 'Stop dictation')
        : canSend
          ? t('发送', 'Send')
          : t('语音输入', 'Dictate')
  return (
    <View
      style={
        dock && fold
          ? {
              height: dock + fold.plan.gap,
              paddingTop: fold.plan.gap,
              backgroundColor: c.surface,
              borderTopLeftRadius: corners.sheet,
              borderTopRightRadius: corners.sheet,
              justifyContent: 'flex-end',
            }
          : undefined
      }
    >
      {fold && area >= 64 && (
        <FoldControls
          area={area}
          width={fold.plan.width}
          tools={fold.tools}
          reader={fold.reader}
          paste={editKeys.paste}
          voice={voice}
          edit={() => inputRef.current?.focus()}
          recording={recording}
          blocked={locked || active}
        />
      )}
      {isRow && !fold.plan.shelf && <EditKeys side="both" {...editKeys} />}
      {bar}
      <Animated.View
        onLayout={fold ? (e) => measureEditor(Math.ceil(e.nativeEvent.layout.height)) : undefined}
        style={[
          row,
          {
            ...entrance,
            flexDirection: editing || navOnLeft(state.prefs.navSide) ? 'row' : 'row-reverse',
            alignItems: editing ? 'center' : 'flex-end',
            marginTop: 6,
            marginBottom: keyboard ? 7 : chatFrame.composerBottom,
            marginHorizontal: chatFrame.composerMargin,
          },
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={{ width: space.interpolate({ inputRange: [0, 1], outputRange: [0, navWidth + 8] }) }}
        />
        {isInline && <EditKeys side="before" {...editKeys} />}
        <View
          style={[
            styles.composer,
            styles.float,
            { backgroundColor: c.paper, borderColor: c.line },
            isInline && { marginHorizontal: 9 },
          ]}
        >
          {clearChatOnly && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('仅聊天，切换为自动', 'Chat only, switch to Auto')}
              onPress={clearChatOnly}
              hitSlop={4}
              style={({ pressed }) => [
                row,
                {
                  alignSelf: 'flex-start', maxWidth: '96%', margin: 6, marginBottom: 0, gap: 6,
                  minHeight: 34, paddingHorizontal: 10, borderRadius: corners.field,
                  backgroundColor: pressed ? c.active : c.tint,
                },
              ]}
            >
              <MessageSquare size={15} color={c.blue} />
              <Text numberOfLines={1} style={{ fontSize: 13, color: c.blue, fontWeight: '500', flexShrink: 1 }}>
                {t('仅聊天', 'Chat only')}
              </Text>
              <X size={15} color={c.blue} />
            </Pressable>
          )}
          {!clearChatOnly && !!skill && clearSkill && (
            <View
              style={[
                row,
                {
                  alignSelf: 'flex-start',
                  maxWidth: '96%',
                  borderRadius: corners.field,
                  margin: 6,
                  marginBottom: 1,
                  backgroundColor: c.tint,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('切换技能，', 'Switch skill, ') + skill}
                onPress={changeSkill}
                style={[row, { flexShrink: 1, paddingLeft: 12, gap: 6, minHeight: 37 }]}
              >
                <Sparkles size={15} color={c.blue} />
                <Text numberOfLines={1} style={{ fontSize: 14, color: c.blue, flexShrink: 1 }}>
                  {skill}
                </Text>
              </Pressable>
              <Icon
                icon={X}
                label={t('取消指定技能', 'Clear skill')}
                width={37}
                size={15}
                onPress={clearSkill}
              />
            </View>
          )}
          {imageAttachment}
          {!!doc && (
            <View
              style={[row, { backgroundColor: c.pill, paddingLeft: 12, borderRadius: innerCorner(corners.card, 5), gap: 8, margin: 5 }]}
            >
              <FileText color={c.blue} size={18} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('核对附件，', 'Review attachment, ') + doc.name}
                onPress={edit}
                style={{ flex: 1, minHeight: 42, justifyContent: 'center' }}
              >
                <Text numberOfLines={1} style={{ color: c.text }}>
                  {doc.name}
                </Text>
                <Text style={{ fontSize: 12, color: c.sub }}>
                  {t(doc.text.length + ' 字 · 点按核对', doc.text.length + ' characters · Review')}
                </Text>
              </Pressable>
              <Icon icon={X} label={t('移除附件', 'Remove attachment')} onPress={remove} />
            </View>
          )}
          <View style={[row, { alignItems: 'flex-end' }]}>
            {add.some(Boolean) ? (
              <ActionMenu
                icon={Plus}
                label={t('添加', 'Add')}
                actions={add}
                glyphSize={21}
                size={mobileEditor.target}
                nearKeyboard
              />
            ) : (
              <View style={{ width: 10 }} />
            )}
            <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
              <TextInput
                ref={inputRef}
                onTouchStart={reserveSwipe}
                onSelectionChange={(e) => {
                  selection.current = e.nativeEvent.selection
                  move(selection.current)
                }}
                disableFullscreenUI
                onFocus={() => updateFocus(true)}
                onBlur={() => updateFocus(false)}
                multiline
                value={input}
                onChangeText={set}
                maxLength={maxLength}
                rows={Platform.OS === 'web' ? 1 : undefined}
                accessibilityLabel={hint}
                selectionColor={c.blue}
                style={{
                  ...chatFrame.field,
                  minHeight: mobileEditor.target,
                  maxHeight: Math.max(mobileEditor.target, editorHeight(input, dock ? Math.min(dock, usable ?? dock) : usable)),
                  textAlignVertical: 'center',
                  color: c.text,
                }}
              />
              {!input.length && <ComposerHint label={hint} color={c.sub} />}
            </View>
            {active && !!followUp && <DraftStop visible={!!sendingLater} stop={stop} />}
            {/* Remount on an action change so releasing a long press can never
              activate the Stop button that just replaced Send. */}
            <Icon
              key={
                recording
                  ? 'dictation'
                  : sendingLater
                    ? followUp
                    : stopping
                      ? 'stop'
                      : canSend
                        ? 'send'
                        : 'speak'
              }
              icon={
                sendingLater
                  ? followUp === 'guide'
                    ? CornerUpLeft
                    : ListPlus
                  : stopping || recording
                    ? Square
                    : canSend
                      ? ArrowUp
                      : Mic
              }
              label={action}
              size={stopping || recording ? 16 : 20}
              width={mobileEditor.target}
              disc={mobileEditor.disc}
              fill={active || canSend ? c.blue : recording ? c.danger : undefined}
              color={active || canSend || recording ? c.onAccent : c.text}
              disabled={locked && (!active || !!followUp) && !recording}
              onPress={stopping ? stop : recording ? voice : canSend ? send : voice}
              onLongPress={sendingLater ? alternate : undefined}
            />
          </View>
        </View>
        {isInline && <EditKeys side="after" {...editKeys} />}
        {editing && fold.plan.keys === 'compact' && <EditKeys side="compact" {...editKeys} />}
      </Animated.View>
      {!!fold?.plan.shelf && (
        <View style={{ height: fold.plan.shelf, paddingTop: fold.plan.gap, justifyContent: 'center' }}>
          <EditKeys side="both" {...editKeys} />
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  float: { boxShadow: '0 2px 6px rgba(10,20,40,0.05)' },
  composer: {
    flex: 1,
    ...chatFrame.composer,
    paddingHorizontal: mobileEditor.inset,
    paddingVertical: mobileEditor.inset,
  },
})
