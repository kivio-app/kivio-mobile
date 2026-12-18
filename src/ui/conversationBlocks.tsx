import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import {
  Check,
  ChevronRight,
  Copy,
  Cpu,
  FileDiff,
  Info,
  MessageCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react-native'
import { mobile, type CompactionMarker } from '../core'
import { routesOf } from '../core/devices'
import { stripPreviewMarkdown } from './catalog'
import { StreamEntryMotion, ThinkingOrb } from './chatLoading'
import { CompactionDivider } from './conversationWorkState'
import { flushLiveDraft, replaceLiveDraft } from './draft'
import { join, useAction } from './flow'
import { FocusablePressable as Pressable } from './gestures'
import { BotGlyph as BotIcon } from './glyphs'
import { Button, IconButton, RevealMotion, Txt, styles, useKit, usePress, useRotation, useScalePress } from './kit'
import type { MessageDeliveryIssue } from './optimisticTimeline'
import { Reply } from './reply'
import {
  formatDurationMs,
  formatSubagentStatus,
  type ParsedSubagentNotice,
  type ParsedTaskResult,
  type SubagentTaskStatus,
} from './subagentNotice'

export const InlineDeliveryIssue = memo(function InlineDeliveryIssue({
  hostKey,
  writable,
  issue,
}: {
  hostKey: string
  writable: boolean
  issue: MessageDeliveryIssue
}) {
  const { c, t, feedback } = useKit()
  const { busy, run } = useAction()
  const restoreToComposer = () =>
    run(async () => {
      const preHost = routesOf(mobile.snapshot()).find((x) => x.key === hostKey)
      if (preHost) await flushLiveDraft(preHost, issue.delivery.conversationId)
      await mobile.cancel(hostKey, issue.delivery.id, true)
      const latestHost = routesOf(mobile.snapshot()).find((x) => x.key === hostKey)
      if (latestHost) {
        const cid = issue.delivery.conversationId
        replaceLiveDraft(latestHost, cid, latestHost.drafts[cid] || '', true)
      }
    })
  if (issue.kind === 'queued') {
    return (
      <View style={[styles.row, { alignSelf: 'flex-end', gap: 8, paddingTop: 4, minHeight: 24 }]}>
        <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted }}>
          {t('等待连接后自动发送', 'Will send when connected')}
        </Txt>
        {writable && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            onPress={() => {
              feedback('select')
              restoreToComposer()
            }}
            style={({ pressed }) => ({ opacity: busy ? 0.45 : pressed ? 0.65 : 1 })}
          >
            <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.accent }}>
              {t('撤回', 'Undo')}
            </Txt>
          </Pressable>
        )}
      </View>
    )
  }
  return (
    <View style={[styles.row, { alignSelf: 'flex-end', flexWrap: 'wrap', gap: 10, paddingTop: 4, minHeight: 24 }]}>
      <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '500', color: c.danger }}>
        {t('未送达', 'Not delivered')}
      </Txt>
      {writable && (
        <>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            onPress={() => {
              feedback('select')
              restoreToComposer()
            }}
            style={({ pressed }) => ({ opacity: busy ? 0.45 : pressed ? 0.65 : 1 })}
          >
            <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.accent }}>
              {t('移回输入框', 'Edit in input')}
            </Txt>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            onPress={() => {
              feedback('select')
              run(() => mobile.cancel(hostKey, issue.delivery.id, false))
            }}
            style={({ pressed }) => ({ opacity: busy ? 0.45 : pressed ? 0.65 : 1 })}
          >
            <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted }}>
              {t('移除', 'Dismiss')}
            </Txt>
          </Pressable>
        </>
      )}
    </View>
  )
})

// T3 Turn-Fold style compact expandable pill row with elastic press & smooth chevron rotation.
export const TurnFold = memo(function TurnFold({
  icon: Icon,
  title,
  expanded,
  toggle,
  warning,
}: {
  icon: LucideIcon
  title: string
  expanded: boolean
  toggle: () => void
  warning?: boolean
}) {
  const { c, feedback, reduceMotion } = useKit()
  const chevronStyle = useRotation(expanded, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.968)
  const press = usePress(() => {
    feedback('select')
    toggle()
  })
  return (
    <Animated.View style={{ alignSelf: 'flex-start', maxWidth: '100%', transform: [{ scale: springPress.scale }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        style={({ pressed }) => [
          styles.row,
          {
            minHeight: 28,
            maxWidth: '100%',
            paddingHorizontal: 4,
            paddingVertical: 3,
            marginHorizontal: -4,
            borderRadius: 6,
            backgroundColor: pressed ? c.surface : 'transparent',
            gap: 6,
          },
        ]}
      >
        <Icon size={13.5} strokeWidth={1.75} color={warning ? c.danger : c.muted} />
        <Txt
          kind="meta"
          numberOfLines={1}
          style={{
            color: warning ? c.danger : c.muted,
            fontSize: 13.5,
            lineHeight: 19,
            fontWeight: '500',
            flexShrink: 1,
          }}
        >
          {title}
        </Txt>
        <Animated.View style={chevronStyle}>
          <ChevronRight size={13.5} strokeWidth={2} color={c.muted} />
        </Animated.View>
      </Pressable>
    </Animated.View>
  )
})

export const DeliverableDiffCard = memo(function DeliverableDiffCard({ onPress }: { onPress: () => void }) {
  const { c, t, feedback, reduceMotion } = useKit()
  const springPress = useScalePress(reduceMotion, 0.975)
  const press = usePress(() => {
    feedback('select')
    onPress()
  })
  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <Pressable
        {...press}
        onPressIn={() => {
          press.onPressIn?.()
          springPress.onPressIn()
        }}
        onPressOut={springPress.onPressOut}
        accessibilityRole="button"
        accessibilityLabel={t('查看本轮代码改动', 'View changes for this turn')}
        style={({ pressed }) => [
          styles.row,
          {
            gap: 10,
            padding: 10,
            borderRadius: 14,
            borderCurve: 'continuous',
            backgroundColor: pressed ? c.surface : c.card,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.border,
          },
        ]}
      >
        <View
          style={[
            styles.centered,
            {
              width: 32,
              height: 32,
              borderRadius: 8,
              borderCurve: 'continuous',
              backgroundColor: c.surface,
            },
          ]}
        >
          <FileDiff size={16} strokeWidth={1.75} color={c.secondary} />
        </View>
        <View style={{ flex: 1, gap: 1 }}>
          <Txt kind="label" style={{ fontSize: 13.5, lineHeight: 18 }}>
            {t('查看本轮改动', 'View turn changes')}
          </Txt>
          <Txt kind="meta" style={{ fontSize: 11.5, lineHeight: 15 }}>
            {t('打开代码差异对比视图', 'Open code diff viewer')}
          </Txt>
        </View>
        <ChevronRight size={15} strokeWidth={1.75} color={c.muted} />
      </Pressable>
    </Animated.View>
  )
})

export const CopyFeedbackButton = memo(function CopyFeedbackButton({ text, label }: { text: string; label: string }) {
  const { c, t, feedback, notice } = useKit()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const handleCopy = useCallback(() => {
    Clipboard.setStringAsync(text)
      .then(() => {
        setCopied(true)
        feedback('confirm')
        notice(t('已复制', 'Copied'))
      })
      .catch(() => notice(t('复制失败', 'Could not copy')))
  }, [text, feedback, notice, t])
  return (
    <IconButton
      icon={copied ? Check : Copy}
      size={14}
      compact
      color={copied ? c.success : c.muted}
      label={label}
      onPress={handleCopy}
    />
  )
})

export function subagentStatusVisual(
  status: SubagentTaskStatus,
  c: ReturnType<typeof useKit>['c'],
  dark: boolean,
  waitingForInput = false,
) {
  if (waitingForInput) {
    return {
      color: c.warning,
      badgeBg: dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.11)',
      iconBg: dark ? 'rgba(251, 191, 36, 0.14)' : 'rgba(217, 119, 6, 0.09)',
      isLive: true,
      isFailed: false,
    }
  }
  switch (status) {
    case 'running':
      return {
        color: c.sky,
        badgeBg: c.soft,
        iconBg: c.soft,
        isLive: true,
        isFailed: false,
      }
    case 'completed':
      return {
        color: c.success,
        badgeBg: dark ? 'rgba(52, 211, 153, 0.14)' : 'rgba(22, 163, 74, 0.10)',
        iconBg: dark ? 'rgba(52, 211, 153, 0.12)' : 'rgba(22, 163, 74, 0.08)',
        isLive: false,
        isFailed: false,
      }
    case 'failed':
      return {
        color: c.danger,
        badgeBg: c.dangerSoft,
        iconBg: c.dangerSoft,
        isLive: false,
        isFailed: true,
      }
    default:
      return {
        color: c.muted,
        badgeBg: c.surface,
        iconBg: c.surface,
        isLive: false,
        isFailed: false,
      }
  }
}

export const subagentCardStyles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  iconBox: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 1,
  },
  headerMain: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  title: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: '600',
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    borderCurve: 'continuous',
    flexShrink: 0,
  },
  badgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
    paddingTop: 2,
  },
  duration: {
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  preview: {
    fontSize: 13,
    lineHeight: 18,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 12,
  },
  body: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 8,
  },
  errorBox: {
    borderRadius: 10,
    borderCurve: 'continuous',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
  },
  batchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingBottom: 2,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  cancelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 26,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
  openThreadPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 26,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderCurve: 'continuous',
  },
})

export const SubagentResultCard = memo(function SubagentResultCard({ result }: { result: ParsedTaskResult }) {
  const { c, dark, t, zh, feedback, reduceMotion } = useKit()
  const [open, setOpen] = useState(false)
  const st = subagentStatusVisual(result.status, c, dark)
  const displayName = result.label || result.id
  const showRoleTag = Boolean(
    result.agent &&
      result.agent !== 'task' &&
      result.agent.toLowerCase() !== displayName.toLowerCase(),
  )
  const previewSource = result.error || result.abortReason || result.output || result.mergeSummary
  const previewText = useMemo(
    () => (previewSource ? stripPreviewMarkdown(previewSource) : ''),
    [previewSource],
  )
  const previewIsError = Boolean((result.error || result.abortReason) && !result.output)
  const hasDetails = Boolean(
    result.output || result.error || result.abortReason || result.mergeSummary || result.agentRef,
  )
  const copyPayload = result.output || result.error || result.abortReason || result.mergeSummary || ''
  const refLine = join(
    result.agentRef,
    result.jobId && result.jobId !== displayName ? result.jobId : undefined,
  )

  const chevronStyle = useRotation(open, reduceMotion, '0deg', '90deg')
  const springPress = useScalePress(reduceMotion, 0.985)
  const toggle = useCallback(() => {
    if (!hasDetails) return
    feedback('select')
    setOpen((v) => !v)
  }, [hasDetails, feedback])
  const press = usePress(toggle)

  return (
    <Animated.View style={{ transform: [{ scale: springPress.scale }] }}>
      <View
        style={[
          subagentCardStyles.card,
          {
            backgroundColor: c.card,
            borderColor: st.isFailed ? c.dangerSoft : c.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole={hasDetails ? 'button' : 'text'}
          accessibilityState={hasDetails ? { expanded: open } : undefined}
          disabled={!hasDetails}
          {...(hasDetails ? press : {})}
          onPressIn={
            hasDetails
              ? () => {
                  press.onPressIn?.()
                  springPress.onPressIn()
                }
              : undefined
          }
          onPressOut={hasDetails ? springPress.onPressOut : undefined}
          style={({ pressed }) => [
            subagentCardStyles.header,
            pressed && hasDetails ? { backgroundColor: c.surface } : undefined,
          ]}
        >
          <View style={[subagentCardStyles.iconBox, { backgroundColor: st.iconBg }]}>
            {st.isLive ? (
              <ThinkingOrb size={13} color={st.color} />
            ) : (
              <Cpu size={13.5} strokeWidth={1.85} color={st.color} />
            )}
          </View>
          <View style={subagentCardStyles.headerMain}>
            <View style={subagentCardStyles.titleRow}>
              <Txt kind="label" numberOfLines={1} style={[subagentCardStyles.title, { color: c.text }]}>
                {displayName}
              </Txt>
              {showRoleTag && (
                <Txt kind="meta" numberOfLines={1} style={{ fontSize: 11.5, color: c.muted }}>
                  {result.agent}
                </Txt>
              )}
              <View style={[subagentCardStyles.badge, { backgroundColor: st.badgeBg }]}>
                <Txt kind="meta" style={[subagentCardStyles.badgeText, { color: st.color }]}>
                  {formatSubagentStatus(result.status, zh)}
                </Txt>
              </View>
            </View>
            {!open && !!previewText && (
              <Txt
                kind="meta"
                numberOfLines={2}
                style={[subagentCardStyles.preview, { color: previewIsError ? c.danger : c.secondary }]}
              >
                {previewText}
              </Txt>
            )}
          </View>
          <View style={subagentCardStyles.trailing}>
            {!!result.duration && (
              <Txt kind="meta" style={[subagentCardStyles.duration, { color: c.muted }]}>
                {result.duration}
              </Txt>
            )}
            {hasDetails && (
              <Animated.View style={chevronStyle}>
                <ChevronRight size={14} strokeWidth={2} color={c.muted} />
              </Animated.View>
            )}
          </View>
        </Pressable>
        {open && hasDetails && (
          <RevealMotion animate reduce={reduceMotion} offset={-4} duration={150}>
            <View style={[subagentCardStyles.divider, { backgroundColor: c.border }]} />
            <View style={subagentCardStyles.body}>
              {!!(result.error || result.abortReason) && (
                <View style={[subagentCardStyles.errorBox, { backgroundColor: c.dangerSoft }]}>
                  <Txt selectable style={{ fontSize: 13, lineHeight: 19, color: c.danger }}>
                    {result.error || result.abortReason}
                  </Txt>
                </View>
              )}
              {!!result.output && <Reply body={result.output} streaming={false} />}
              {!!result.mergeSummary && (
                <View style={{ gap: 4 }}>
                  <Txt kind="meta" style={{ fontSize: 11.5, fontWeight: '600', color: c.muted }}>
                    {t('合并摘要', 'Merge summary')}
                  </Txt>
                  <Reply body={result.mergeSummary} streaming={false} />
                </View>
              )}
              {result.truncated && (
                <Txt kind="meta" style={{ fontSize: 11.5, color: c.muted }}>
                  {join(
                    t('输出已截断', 'Output truncated'),
                    result.meta?.lines ? t(`${result.meta.lines} 行`, `${result.meta.lines} lines`) : undefined,
                    result.meta?.size,
                  )}
                </Txt>
              )}
              {(!!refLine || !!copyPayload) && (
                <View style={subagentCardStyles.footer}>
                  <Txt
                    kind="mono"
                    numberOfLines={1}
                    style={{ fontSize: 11, color: c.muted, flexShrink: 1 }}
                  >
                    {refLine || ''}
                  </Txt>
                  {!!copyPayload && (
                    <CopyFeedbackButton text={copyPayload} label={t('复制结果', 'Copy result')} />
                  )}
                </View>
              )}
            </View>
          </RevealMotion>
        )}
      </View>
    </Animated.View>
  )
})

export const SubagentNoticeRow = memo(function SubagentNoticeRow({
  parsed,
  highlight,
  gap,
  timestampDivider,
  hasTimestamp,
  animateEntry,
  fromUser,
  deliveryIssue,
  hostId,
  writable,
  compaction,
}: {
  parsed: ParsedSubagentNotice
  highlight: boolean
  gap: number
  timestampDivider: ReactNode
  hasTimestamp: boolean
  animateEntry: boolean
  fromUser: boolean
  deliveryIssue?: MessageDeliveryIssue
  hostId: string
  writable: boolean
  compaction?: CompactionMarker
}) {
  const { c, t, zh, reduceMotion } = useKit()
  const [expanded, setExpanded] = useState(false)
  const toggle = useCallback(() => setExpanded((v) => !v), [])

  if (parsed.kind === 'system_notice' && parsed.variant === 'hidden_context') {
    return null
  }

  const rowContainerStyle = {
    marginHorizontal: highlight ? 8 : 0,
    paddingHorizontal: highlight ? 8 : 16,
    paddingTop: hasTimestamp ? 0 : gap,
    paddingBottom: highlight ? 8 : 0,
    gap: 8,
    borderRadius: highlight ? 16 : 0,
    borderCurve: 'continuous' as const,
    backgroundColor: highlight ? c.soft : undefined,
  }

  let content: ReactNode
  if (parsed.kind === 'task_results') {
    content = (
      <View style={{ gap: 8 }}>
        {parsed.results.length > 1 && (
          <View style={subagentCardStyles.batchHeader}>
            <Cpu size={13} strokeWidth={1.85} color={c.muted} />
            <Txt kind="meta" style={{ fontSize: 12, fontWeight: '500', color: c.muted }}>
              {zh
                ? `${parsed.results.length} 个后台任务结果`
                : `${parsed.results.length} background job results`}
            </Txt>
          </View>
        )}
        {parsed.results.map((res, idx) => (
          <SubagentResultCard key={`${res.jobId ?? res.id}-${idx}`} result={res} />
        ))}
        {!!parsed.note && (
          <Txt kind="meta" selectable style={{ color: c.muted, fontSize: 12.5, lineHeight: 18 }}>
            {parsed.note}
          </Txt>
        )}
      </View>
    )
  } else if (parsed.kind === 'irc_message') {
    const preview = stripPreviewMarkdown(parsed.body)
    const pillTitle = join(
      zh ? `来自 ${parsed.from}` : `From ${parsed.from}`,
      parsed.progress ? t('进度', 'Progress') : undefined,
      !expanded && preview ? preview : undefined,
    )
    content = (
      <View style={{ gap: 6 }}>
        <TurnFold icon={MessageCircle} title={pillTitle} expanded={expanded} toggle={toggle} />
        {expanded && (
          <RevealMotion animate reduce={reduceMotion} offset={-4} duration={140}>
            <View
              style={[
                subagentCardStyles.card,
                {
                  backgroundColor: c.card,
                  borderColor: c.border,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                },
              ]}
            >
              <Reply body={parsed.body} streaming={false} />
            </View>
          </RevealMotion>
        )}
      </View>
    )
  } else if (parsed.kind === 'delegation_wake') {
    const pillTitle = join(t('委派任务已结束', 'Delegated task ended'), parsed.taskId)
    content = (
      <View style={{ gap: 6 }}>
        <TurnFold icon={Zap} title={pillTitle} expanded={expanded} toggle={toggle} />
        {expanded && (
          <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
            <Txt kind="meta" selectable style={{ color: c.muted, fontSize: 12.5, lineHeight: 18 }}>
              {parsed.body}
            </Txt>
          </RevealMotion>
        )}
      </View>
    )
  } else {
    const label =
      parsed.variant === 'reminder' ? t('系统提醒', 'System reminder') : t('系统提示', 'System notice')
    const preview = stripPreviewMarkdown(parsed.body)
    const pillTitle = join(label, !expanded && preview ? preview : undefined)
    content = (
      <View style={{ gap: 6 }}>
        <TurnFold icon={Info} title={pillTitle} expanded={expanded} toggle={toggle} />
        {expanded && (
          <RevealMotion animate reduce={reduceMotion} offset={-4} duration={135}>
            <Txt kind="meta" selectable style={{ color: c.secondary, fontSize: 12.5, lineHeight: 18 }}>
              {parsed.body}
            </Txt>
          </RevealMotion>
        )}
      </View>
    )
  }

  return (
    <StreamEntryMotion animate={animateEntry} fromUser={fromUser}>
      {timestampDivider}
      <View style={rowContainerStyle}>
        {content}
        {deliveryIssue && (
          <InlineDeliveryIssue hostKey={hostId} writable={writable} issue={deliveryIssue} />
        )}
      </View>
      {compaction && <CompactionDivider marker={compaction} />}
    </StreamEntryMotion>
  )
})

