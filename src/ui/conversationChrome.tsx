import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Animated, Platform, ScrollView, StyleSheet, View } from 'react-native'
import { ArrowDown, ArrowUp, ChevronDown, ListPlus, Pencil } from 'lucide-react-native'
import type { Bot, Message } from '../core'
import { join } from './flow'
import type { QueuedFollowUp } from './followUpQueue'
import { FocusablePressable as Pressable } from './gestures'
import { BotFace } from './home'
import { ProjectBadge, Txt, styles, useKit, usePresence, useScalePress } from './kit'

const MissedAnchorBannerInner = memo(function MissedAnchorBannerInner({
  missed,
  anchor,
  onRetry,
  onHidden,
}: {
  missed: boolean
  anchor?: string
  onRetry: () => void
  onHidden: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const missedPill = usePresence(missed, reduceMotion)
  const missedPillSpring = useScalePress(reduceMotion, 0.97)
  const translateY = useMemo(
    () =>
      missedPill.progress.interpolate({
        inputRange: [0, 1],
        outputRange: [-8, 0],
      }),
    [missedPill.progress],
  )
  const scale = useMemo(
    () =>
      Animated.multiply(
        missedPill.progress.interpolate({
          inputRange: [0, 1],
          outputRange: [0.96, 1],
        }),
        missedPillSpring.scale,
      ),
    [missedPill.progress, missedPillSpring.scale],
  )

  useEffect(() => {
    if (!missed && !missedPill.mounted) onHidden()
  }, [missed, missedPill.mounted, onHidden])

  if (!missedPill.mounted) return null
  const label = anchor
    ? t('重新定位原消息', 'Locate original message')
    : t('恢复上次阅读位置', 'Restore reading position')
  return (
    <Animated.View
      pointerEvents={missed ? 'box-none' : 'none'}
      style={{
        position: 'absolute',
        top: 8,
        left: 0,
        right: 0,
        zIndex: 14,
        alignItems: 'center',
        opacity: missedPill.progress,
        transform: [{ translateY }, { scale }],
      }}
    >
      <Pressable
        accessibilityRole="button"
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        accessibilityLabel={label}
        onPressIn={missedPillSpring.onPressIn}
        onPressOut={missedPillSpring.onPressOut}
        onPress={() => {
          feedback('select')
          onRetry()
        }}
        style={({ pressed }) => [
          styles.row,
          {
            height: 34,
            paddingHorizontal: 14,
            borderRadius: 999,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.elevated,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            boxShadow: `0 2px 10px ${c.shadow}`,
          },
        ]}
      >
        <Txt kind="meta" style={{ fontSize: 12.5, fontWeight: '600', color: c.accent }}>
          {label}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

export const MissedAnchorBanner = memo(function MissedAnchorBanner({
  missed,
  anchor,
  onRetry,
}: {
  missed: boolean
  anchor?: string
  onRetry: () => void
}) {
  const [active, setActive] = useState(missed)
  if (missed && !active) setActive(true)
  const handleHidden = useCallback(() => setActive(false), [])
  if (!active) return null
  return <MissedAnchorBannerInner missed={missed} anchor={anchor} onRetry={onRetry} onHidden={handleHidden} />
})

const JumpToLatestOverlayInner = memo(function JumpToLatestOverlayInner({
  mark,
  messages,
  answeringInput,
  hasActiveRun,
  onJumpLatest,
  onHidden,
}: {
  mark?: { id?: string; size: number }
  messages: Message[]
  answeringInput: boolean
  hasActiveRun: boolean
  onJumpLatest: () => void
  onHidden: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const visible = Boolean(mark && !answeringInput)
  const presence = usePresence(visible, reduceMotion)
  const spring = useScalePress(reduceMotion, 0.94)

  useEffect(() => {
    if (!mark && !presence.mounted) onHidden()
  }, [mark, presence.mounted, onHidden])

  const added = mark ? messages.findIndex((m) => m.id === mark.id) : 0
  const grew = Boolean(mark && added === 0 && (messages[0]?.content.length ?? 0) > mark.size)
  const hasUnread = added > 0 || grew || hasActiveRun
  const jumpLabel = join(
    t('回到最新', 'Jump to latest'),
    added > 0 ? t(added + ' 条新消息', added + ' new') : grew && t('有新内容', 'Updated'),
  )

  const handlePress = useCallback(() => {
    feedback('select')
    onJumpLatest()
  }, [feedback, onJumpLatest])

  const translateY = useMemo(
    () => presence.progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
    [presence.progress],
  )
  const scale = useMemo(
    () =>
      Animated.multiply(
        presence.progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }),
        spring.scale,
      ),
    [presence.progress, spring.scale],
  )

  if (!presence.mounted) return null

  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={{
        position: 'absolute',
        bottom: 10,
        alignSelf: 'center',
        zIndex: 12,
        opacity: presence.progress,
        transform: [{ translateY }, { scale }],
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={jumpLabel}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        onPressIn={spring.onPressIn}
        onPressOut={spring.onPressOut}
        onPress={handlePress}
        style={({ pressed }) => [
          styles.centered,
          {
            width: 36,
            height: 36,
            borderRadius: 18,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.elevated,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
            boxShadow: `0 2px 10px ${c.shadow}`,
          },
        ]}
      >
        <ArrowDown size={17} strokeWidth={2.05} color={c.text} />
        {hasUnread && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 5,
              right: 5,
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: c.accent,
            }}
          />
        )}
      </Pressable>
    </Animated.View>
  )
})

export const JumpToLatestOverlay = memo(function JumpToLatestOverlay({
  mark,
  messages,
  answeringInput,
  hasActiveRun,
  onJumpLatest,
}: {
  mark?: { id?: string; size: number }
  messages: Message[]
  answeringInput: boolean
  hasActiveRun: boolean
  onJumpLatest: () => void
}) {
  const [active, setActive] = useState(Boolean(mark))
  if (mark && !active) setActive(true)
  const handleHidden = useCallback(() => setActive(false), [])
  if (!active) return null
  return (
    <JumpToLatestOverlayInner
      mark={mark}
      messages={messages}
      answeringInput={answeringInput}
      hasActiveRun={hasActiveRun}
      onJumpLatest={onJumpLatest}
      onHidden={handleHidden}
    />
  )
})

const StarterPromptChip = memo(function StarterPromptChip({
  prompt,
  onPress,
}: {
  prompt: string
  onPress: (prompt: string) => void
}) {
  const { c, reduceMotion } = useKit()
  const spring = useScalePress(reduceMotion, 0.97)
  return (
    <Animated.View style={{ transform: [{ scale: spring.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={prompt}
        onPressIn={spring.onPressIn}
        onPressOut={spring.onPressOut}
        onPress={() => onPress(prompt)}
        style={({ pressed }) => [
          styles.row,
          {
            minHeight: 36,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 999,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.hover : c.card,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          },
        ]}
      >
        <Txt kind="meta" style={{ fontSize: 13.5, lineHeight: 18, fontWeight: '500', color: c.secondary }}>
          {prompt}
        </Txt>
      </Pressable>
    </Animated.View>
  )
})

export const ChatEmptyCanvas = memo(function ChatEmptyCanvas({
  bot,
  tintHalo,
  title,
  projectName,
  botSubtitle,
  runtimeLabel,
  canSwitchRuntime,
  archived,
  extraPad,
  onOpenRuntime,
  onSelectPrompt,
}: {
  bot?: Bot
  tintHalo?: string
  title: string
  projectName?: string
  botSubtitle?: string
  runtimeLabel?: string
  canSwitchRuntime: boolean
  archived: boolean
  extraPad: number
  onOpenRuntime: () => void
  onSelectPrompt: (prompt: string) => void
}) {
  const { c, dark, t, feedback, reduceMotion } = useKit()
  const modelSpring = useScalePress(reduceMotion, 0.97, !canSwitchRuntime)
  const starters = useMemo(
    () =>
      bot
        ? [
            t('你现在能帮我做什么？', 'What can you help me with?'),
            t('整理一下当前进展', 'Summarize current progress'),
            t('列出待处理事项', 'List pending action items'),
          ]
        : [
            t('总结最近的代码改动', 'Summarize recent code changes'),
            t('梳理当前项目结构', 'Walk through the project structure'),
            t('帮我排查一个问题', 'Help me debug an issue'),
          ],
    [bot, t],
  )
  const haloBorder = dark ? 'rgba(255,255,255,0.08)' : 'rgba(28,28,30,0.06)'

  return (
    <ScrollView
      style={StyleSheet.absoluteFill}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 24 + extraPad,
        paddingTop: 20,
        paddingBottom: 34,
        gap: 12,
      }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
    >
      {bot ? (
        <View
          style={[
            styles.centered,
            {
              width: 68,
              height: 68,
              borderRadius: 24,
              borderCurve: 'continuous',
              backgroundColor: tintHalo ?? c.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: haloBorder,
              marginBottom: 2,
            },
          ]}
        >
          <BotFace bot={bot} size={52} />
        </View>
      ) : (
        <View style={{ marginBottom: 2 }}>
          <ProjectBadge name={projectName || title} size={44} />
        </View>
      )}
      <View style={{ alignItems: 'center', gap: 6, maxWidth: 320 }}>
        <Txt
          kind="title"
          numberOfLines={2}
          style={{
            fontSize: bot ? 19 : 18,
            lineHeight: bot ? 25 : 24,
            fontWeight: '600',
            letterSpacing: -0.25,
            textAlign: 'center',
          }}
        >
          {title}
        </Txt>
        {bot ? (
          !!botSubtitle && (
            <Txt kind="meta" numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, textAlign: 'center' }}>
              {botSubtitle}
            </Txt>
          )
        ) : (
          (!!runtimeLabel || canSwitchRuntime) && (
            <Animated.View style={{ transform: [{ scale: modelSpring.scale }] }}>
              <Pressable
                disabled={!canSwitchRuntime}
                accessibilityRole={canSwitchRuntime ? 'button' : 'text'}
                accessibilityLabel={runtimeLabel || t('默认模型', 'Default model')}
                onPressIn={modelSpring.onPressIn}
                onPressOut={modelSpring.onPressOut}
                onPress={() => {
                  if (!canSwitchRuntime) return
                  feedback('select')
                  onOpenRuntime()
                }}
                style={({ pressed }) => [
                  styles.row,
                  {
                    gap: 4,
                    paddingHorizontal: 11,
                    paddingVertical: 5,
                    borderRadius: 999,
                    borderCurve: 'continuous',
                    backgroundColor: pressed ? c.hover : c.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: c.border,
                  },
                ]}
              >
                <Txt kind="meta" numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '500', color: c.secondary }}>
                  {runtimeLabel || t('默认模型', 'Default model')}
                </Txt>
                {canSwitchRuntime && <ChevronDown size={12.5} strokeWidth={2} color={c.muted} />}
              </Pressable>
            </Animated.View>
          )
        )}
      </View>
      {!archived && (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: 8,
            maxWidth: 340,
            marginTop: 8,
          }}
        >
          {starters.map((prompt) => (
            <StarterPromptChip key={prompt} prompt={prompt} onPress={onSelectPrompt} />
          ))}
        </View>
      )}
    </ScrollView>
  )
})

export const QueuedFollowUpBar = memo(function QueuedFollowUpBar({
  items,
  running,
  waitingOnPrompt,
  interrupting,
  canInterrupt,
  onInterrupt,
  onEditFirst,
  onOpenQueue,
}: {
  items: readonly QueuedFollowUp[]
  running: boolean
  waitingOnPrompt: boolean
  interrupting: boolean
  canInterrupt: boolean
  onInterrupt: () => void
  onEditFirst: () => void
  onOpenQueue: () => void
}) {
  const { c, t, feedback, reduceMotion } = useKit()
  const pillSpring = useScalePress(reduceMotion, 0.98)
  const first = items[0]
  if (!first) return null
  const preview =
    first.text.replace(/\s+/g, ' ').trim() ||
    (first.uploads.length ? t(`${first.uploads.length} 个附件`, `${first.uploads.length} attachments`) : '')
  const countBadge =
    items.length > 1
      ? t(`${items.length} 条待发`, `${items.length} queued`)
      : t('待发', 'Queued')
  const subtitle = interrupting
    ? t('正在停止本轮并准备发送…', 'Stopping turn to send now…')
    : waitingOnPrompt
      ? t('处理上方确认后继续发送', 'Waiting for prompt above')
      : running
        ? preview
        : t('正在发送…', 'Sending…')

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 2 }}>
      <Animated.View style={{ transform: [{ scale: pillSpring.scale }] }}>
        <View
          style={[
            styles.row,
            {
              minHeight: 40,
              paddingLeft: 12,
              paddingRight: 6,
              paddingVertical: 5,
              gap: 8,
              borderRadius: 16,
              borderCurve: 'continuous',
              backgroundColor: c.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('管理待发队列', 'Manage queued messages')}
            onPressIn={pillSpring.onPressIn}
            onPressOut={pillSpring.onPressOut}
            onPress={() => {
              feedback('select')
              onOpenQueue()
            }}
            style={[styles.row, { flex: 1, minWidth: 0, gap: 7 }]}
          >
            <ListPlus size={14} strokeWidth={2} color={c.accent} />
            <Txt kind="meta" style={{ fontSize: 12, fontWeight: '700', color: c.accent, flexShrink: 0 }}>
              {countBadge}
            </Txt>
            <Txt
              kind="meta"
              numberOfLines={1}
              style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: c.secondary }}
            >
              {subtitle}
            </Txt>
          </Pressable>
          {canInterrupt && !interrupting && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('立即打断并发送', 'Interrupt and send now')}
              onPress={onInterrupt}
              style={({ pressed }) => [
                styles.row,
                {
                  height: 28,
                  paddingHorizontal: 10,
                  gap: 4,
                  borderRadius: 14,
                  borderCurve: 'continuous',
                  backgroundColor: pressed ? c.text : c.prominent,
                },
              ]}
            >
              <ArrowUp size={12} strokeWidth={2.4} color={c.onProminent} />
              <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.onProminent }}>
                {t('立即发', 'Send now')}
              </Txt>
            </Pressable>
          )}
          {items.length === 1 && !interrupting && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('撤回并编辑', 'Edit queued message')}
              onPress={onEditFirst}
              style={({ pressed }) => [
                styles.centered,
                {
                  width: 30,
                  height: 30,
                  borderRadius: 15,
                  backgroundColor: pressed ? c.hover : 'transparent',
                },
              ]}
            >
              <Pencil size={13.5} strokeWidth={1.9} color={c.muted} />
            </Pressable>
          )}
        </View>
      </Animated.View>
    </View>
  )
})
